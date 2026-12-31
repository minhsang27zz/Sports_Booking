package vn.sporty

import com.sun.net.httpserver.HttpServer
import java.net.InetSocketAddress
import java.time.LocalDate
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import vn.sporty.data.local.WeatherCacheDao
import vn.sporty.data.local.WeatherCacheEntity
import vn.sporty.data.repository.WeatherRepository

class WeatherRepositoryTest {

    private class InMemoryWeatherDao : WeatherCacheDao {
        private val store = ConcurrentHashMap<String, WeatherCacheEntity>()
        override suspend fun getWeather(coordKey: String, dateStr: String): WeatherCacheEntity? =
            store["$coordKey|$dateStr"]

        override suspend fun upsertWeather(item: WeatherCacheEntity) {
            store["${item.coordKey}|${item.dateStr}"] = item
        }

        override suspend fun pruneOlderThan(olderThanMillis: Long) {
            store.entries.removeIf { it.value.fetchedAt < olderThanMillis }
        }
    }

    private lateinit var server: HttpServer
    private lateinit var baseUrl: String
    private val hitCount = AtomicInteger(0)
    private var nextStatus = 200
    private val capturedHeaders = mutableListOf<Map<String, List<String>>>()
    private val capturedQueries = mutableListOf<String>()
    private val today = LocalDate.of(2026, 12, 21)

    @Before
    fun setup() {
        hitCount.set(0)
        nextStatus = 200
        capturedHeaders.clear()
        capturedQueries.clear()
        server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/forecast") { exchange ->
            hitCount.incrementAndGet()
            capturedHeaders.add(exchange.requestHeaders.entries.associate { it.key.lowercase() to it.value })
            capturedQueries.add(exchange.requestURI.rawQuery.orEmpty())
            val d = today.plusDays(1)
            val body = if (nextStatus == 200) {
                """
                {
                  "hourly": {
                    "time": [
                      "${d}T07:00", "${d}T12:00", "${d}T18:00", "${d}T19:00"
                    ],
                    "temperature_2m": [25.2, 34.8, 29.4, 27.6],
                    "precipitation_probability": [10, 85, 65, 25],
                    "weather_code": [1, 95, 61, 2]
                  }
                }
                """.trimIndent()
            } else {
                """{"error":true,"reason":"Too many requests"}"""
            }
            val bytes = body.toByteArray()
            exchange.sendResponseHeaders(nextStatus, bytes.size.toLong())
            exchange.responseBody.use { it.write(bytes) }
        }
        server.start()
        baseUrl = "http://127.0.0.1:${server.address.port}/forecast"
    }

    @After
    fun teardown() {
        server.stop(0)
    }

    @Test
    fun stripsSportyHeadersRoundsCoordsAndCoalescesConcurrentCalls() = runBlocking {
        val repo = WeatherRepository(
            dao = InMemoryWeatherDao(),
            baseUrl = baseUrl,
            clockMillis = { 1_000_000L },
            todayProvider = { today },
        )
        val targetDate = today.plusDays(1)
        val results = (1..3).map {
            async {
                repo.getForecastForBooking(
                    branchId = 2,
                    branchName = "SPORTY Q7",
                    lat = 10.72928888,
                    lng = 106.71987777,
                    date = targetDate,
                    slots = listOf("18:00", "19:00"),
                )
            }
        }.awaitAll()

        assertEquals(1, hitCount.get())
        val reqHeaders = capturedHeaders.first()
        assertFalse(reqHeaders.containsKey("authorization"))
        assertFalse(reqHeaders.containsKey("cookie"))
        val q = capturedQueries.first()
        assertTrue(q.contains("latitude=10.729"))
        assertTrue(q.contains("longitude=106.720"))

        val f = results.first()
        assertEquals(28, f.tempMinC)
        assertEquals(29, f.tempMaxC)
        assertEquals(65, f.maxPrecipitationProbability)
        assertEquals("18:00 – 19:00", f.hourRangeLabel)
        assertTrue(f.isHighRainRisk)
        assertTrue(f.advisoryText.contains("Tổng hợp 2 giờ"))
        assertTrue(f.attribution.contains("Open-Meteo"))
        assertFalse(f.advisoryText.contains("có mái che", ignoreCase = true))

        // Disconnected hours preserve comma-separated label and do not bridge midpoint (12:00)
        val dis = repo.getForecastForBooking(
            branchId = 2,
            branchName = "SPORTY Q7",
            lat = 10.7292,
            lng = 106.7198,
            date = targetDate,
            slots = listOf("07:00", "19:00"),
        )
        assertEquals("07:00, 19:00", dis.hourRangeLabel)
        assertEquals(25, dis.tempMinC)
        assertEquals(28, dis.tempMaxC)
        assertEquals(25, dis.maxPrecipitationProbability)
        assertFalse(dis.isHighRainRisk)
    }

    @Test
    fun rejectsPastOrBeyond16DaysWithoutHttpAndHandles429Cooldown() = runBlocking {
        val dao = InMemoryWeatherDao()
        var fakeClock = 1_000_000L
        val repo = WeatherRepository(
            dao = dao,
            baseUrl = baseUrl,
            clockMillis = { fakeClock },
            todayProvider = { today },
        )
        val past = repo.getForecastForBooking(1, "Q1", 10.77, 106.70, today.minusDays(1), listOf("18:00"))
        assertTrue(past.isUnavailable)
        val far = repo.getForecastForBooking(1, "Q1", 10.77, 106.70, today.plusDays(16), listOf("18:00"))
        assertTrue(far.isUnavailable)
        assertTrue(far.conditionLabel.contains("Chưa có dự báo"))
        assertEquals(0, hitCount.get())

        nextStatus = 429
        val r1 = repo.getForecastForBooking(1, "Q1", 10.77, 106.70, today.plusDays(2), listOf("18:00"))
        assertTrue(r1.isUnavailable)
        assertNull(r1.tempMaxC)
        assertEquals(1, hitCount.get())

        // Second call within 5 min cooldown must NOT hit Open-Meteo again
        fakeClock += 60_000L
        val r2 = repo.getForecastForBooking(1, "Q1", 10.77, 106.70, today.plusDays(2), listOf("18:00"))
        assertTrue(r2.isUnavailable)
        assertEquals(1, hitCount.get())
    }
}
