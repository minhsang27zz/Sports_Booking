package vn.sporty.data.repository

import com.google.gson.JsonParser
import java.time.LocalDate
import java.time.temporal.ChronoUnit
import java.util.Locale
import java.util.concurrent.TimeUnit
import kotlin.math.roundToInt
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import okhttp3.CookieJar
import okhttp3.OkHttpClient
import okhttp3.Request
import vn.sporty.data.local.WeatherCacheDao
import vn.sporty.data.local.WeatherCacheEntity
import vn.sporty.domain.model.VN_ZONE
import vn.sporty.domain.model.WeatherForecastUi
import vn.sporty.domain.model.vnToday

/**
 * Isolated Open-Meteo weather repository.
 * - Uses dedicated OkHttpClient with ZERO SPORTY JWT / cookies / custom headers.
 * - Sends ONLY rounded branch coordinates (never user GPS or personal identifiers).
 * - Preserves CC BY 4.0 attribution for Open-Meteo.com.
 */
class WeatherRepository(
    private val dao: WeatherCacheDao,
    private val httpClient: OkHttpClient = defaultOpenMeteoClient(),
    private val baseUrl: String = OPEN_METEO_ENDPOINT,
    private val clockMillis: () -> Long = { System.currentTimeMillis() },
    private val todayProvider: () -> LocalDate = { vnToday() },
) {
    private val inFlightMutex = Mutex()
    private val inFlight = LinkedHashMap<String, CompletableDeferred<FetchOutcome>>()

    init {
        val isHttps = baseUrl.startsWith("https://", ignoreCase = true)
        val isLocalTest = baseUrl.startsWith("http://127.0.0.1") || baseUrl.startsWith("http://localhost")
        require(isHttps || isLocalTest) { "Weather endpoint must use HTTPS." }
    }

    suspend fun getForecastForBooking(
        branchId: Int?,
        branchName: String,
        lat: Double?,
        lng: Double?,
        date: LocalDate,
        slots: List<String>,
        hasReliableRoofInfo: Boolean = false,
        isIndoorConfirmed: Boolean? = null,
    ): WeatherForecastUi {
        val hourLabel = buildHourRangeLabel(slots)
        if (lat == null || lng == null || (lat == 0.0 && lng == 0.0)) {
            return WeatherForecastUi(
                branchId = branchId,
                branchName = branchName,
                date = date,
                hourRangeLabel = hourLabel,
                tempMinC = null,
                tempMaxC = null,
                maxPrecipitationProbability = null,
                representativeWeatherCode = null,
                conditionLabel = "Chưa có tọa độ chi nhánh",
                isHighRainRisk = false,
                advisoryText = "Chi nhánh chưa có tọa độ để lấy dự báo thời tiết.",
                fetchedAtMillis = null,
                isUnavailable = true,
                unavailableReason = "Chưa có tọa độ chi nhánh.",
            )
        }

        val today = todayProvider()
        val daysAhead = ChronoUnit.DAYS.between(today, date)
        if (daysAhead < 0L) {
            return WeatherForecastUi(
                branchId = branchId,
                branchName = branchName,
                date = date,
                hourRangeLabel = hourLabel,
                tempMinC = null,
                tempMaxC = null,
                maxPrecipitationProbability = null,
                representativeWeatherCode = null,
                conditionLabel = "Đã qua ngày chơi",
                isHighRainRisk = false,
                advisoryText = "Lịch chơi thuộc ngày đã qua nên không hiển thị dự báo.",
                fetchedAtMillis = null,
                isUnavailable = true,
                unavailableReason = "Lịch chơi thuộc ngày đã qua.",
            )
        }
        if (daysAhead > 15L) {
            return WeatherForecastUi(
                branchId = branchId,
                branchName = branchName,
                date = date,
                hourRangeLabel = hourLabel,
                tempMinC = null,
                tempMaxC = null,
                maxPrecipitationProbability = null,
                representativeWeatherCode = null,
                conditionLabel = "Chưa có dự báo",
                isHighRainRisk = false,
                advisoryText = "Chưa có dự báo cho ngày quá xa (Open-Meteo hỗ trợ tối đa 16 ngày tới).",
                fetchedAtMillis = null,
                isUnavailable = true,
                unavailableReason = "Vượt quá phạm vi dự báo 16 ngày.",
            )
        }

        val rLat = String.format(Locale.US, "%.3f", lat)
        val rLng = String.format(Locale.US, "%.3f", lng)
        val coordKey = "$rLat,$rLng"
        val dateStr = date.toString()
        val now = clockMillis()

        val cached = dao.getWeather(coordKey, dateStr)
        if (cached != null) {
            if (cached.hourlyJson.isNotBlank() && now - cached.fetchedAt <= FRESH_TTL_MS) {
                return buildForecastFromJson(
                    hourlyJson = cached.hourlyJson,
                    branchId = branchId,
                    branchName = branchName,
                    date = date,
                    slots = slots,
                    hourLabel = hourLabel,
                    fetchedAtMillis = cached.fetchedAt,
                    isFromCache = true,
                    hasReliableRoofInfo = hasReliableRoofInfo,
                    isIndoorConfirmed = isIndoorConfirmed,
                )
            }
            if (cached.cooldownUntil > now) {
                if (cached.hourlyJson.isNotBlank() && now - cached.fetchedAt <= STALE_FALLBACK_MS) {
                    return buildForecastFromJson(
                        hourlyJson = cached.hourlyJson,
                        branchId = branchId,
                        branchName = branchName,
                        date = date,
                        slots = slots,
                        hourLabel = hourLabel,
                        fetchedAtMillis = cached.fetchedAt,
                        isFromCache = true,
                        hasReliableRoofInfo = hasReliableRoofInfo,
                        isIndoorConfirmed = isIndoorConfirmed,
                    )
                }
                return unavailableUi(branchId, branchName, date, hourLabel, "Nguồn dự báo đang giới hạn tần suất (HTTP 429). Vui lòng thử lại sau ít phút.")
            }
        }

        val outcome = fetchCoalesced(coordKey, rLat, rLng, dateStr, now, cached)
        if (outcome.hourlyJson != null) {
            return buildForecastFromJson(
                hourlyJson = outcome.hourlyJson,
                branchId = branchId,
                branchName = branchName,
                date = date,
                slots = slots,
                hourLabel = hourLabel,
                fetchedAtMillis = outcome.fetchedAt,
                isFromCache = outcome.fromCache,
                hasReliableRoofInfo = hasReliableRoofInfo,
                isIndoorConfirmed = isIndoorConfirmed,
            )
        }
        return unavailableUi(branchId, branchName, date, hourLabel, outcome.errorMessage ?: "Không thể tải dự báo thời tiết lúc này.")
    }

    private suspend fun fetchCoalesced(
        coordKey: String,
        rLat: String,
        rLng: String,
        dateStr: String,
        now: Long,
        cached: WeatherCacheEntity?,
    ): FetchOutcome {
        val flightKey = "$coordKey|$dateStr"
        var isOwner = false
        val deferred = inFlightMutex.withLock {
            inFlight[flightKey] ?: CompletableDeferred<FetchOutcome>().also {
                inFlight[flightKey] = it
                isOwner = true
            }
        }
        if (!isOwner) return deferred.await()

        return try {
            val res = withContext(Dispatchers.IO) { executeFetch(coordKey, rLat, rLng, dateStr, now, cached) }
            deferred.complete(res)
            res
        } catch (t: Throwable) {
            val fail = FetchOutcome(null, now, false, "Không thể kết nối Open-Meteo.")
            deferred.complete(fail)
            fail
        } finally {
            inFlightMutex.withLock { inFlight.remove(flightKey) }
        }
    }

    private suspend fun executeFetch(
        coordKey: String,
        rLat: String,
        rLng: String,
        dateStr: String,
        now: Long,
        cached: WeatherCacheEntity?,
    ): FetchOutcome {
        val sep = if (baseUrl.contains("?")) "&" else "?"
        val url = "${baseUrl}${sep}latitude=$rLat&longitude=$rLng&hourly=temperature_2m,precipitation_probability,weather_code&timezone=Asia%2FHo_Chi_Minh&forecast_days=16"
        val request = Request.Builder()
            .url(url)
            .get()
            .header("Accept", "application/json")
            .build()

        val respResult = runCatching {
            httpClient.newCall(request).execute().use { resp ->
                resp.code to resp.body?.string().orEmpty()
            }
        }
        val (code, body) = respResult.getOrElse {
            if (cached != null && cached.hourlyJson.isNotBlank() && now - cached.fetchedAt <= STALE_FALLBACK_MS) {
                return FetchOutcome(cached.hourlyJson, cached.fetchedAt, true, null)
            }
            return FetchOutcome(null, now, false, "Mất kết nối tới Open-Meteo; đặt sân vẫn hoạt động bình thường.")
        }

        if (code == 429) {
            val cooldownUntil = now + RATE_LIMIT_COOLDOWN_MS
            dao.upsertWeather(
                WeatherCacheEntity(
                    coordKey = coordKey,
                    dateStr = dateStr,
                    hourlyJson = cached?.hourlyJson.orEmpty(),
                    fetchedAt = cached?.fetchedAt ?: now,
                    cooldownUntil = cooldownUntil,
                ),
            )
            if (cached != null && cached.hourlyJson.isNotBlank() && now - cached.fetchedAt <= STALE_FALLBACK_MS) {
                return FetchOutcome(cached.hourlyJson, cached.fetchedAt, true, null)
            }
            return FetchOutcome(null, now, false, "Open-Meteo đang giới hạn tần suất (HTTP 429). Vui lòng thử lại sau.")
        }

        if (code !in 200..299 || body.isBlank()) {
            if (cached != null && cached.hourlyJson.isNotBlank() && now - cached.fetchedAt <= STALE_FALLBACK_MS) {
                return FetchOutcome(cached.hourlyJson, cached.fetchedAt, true, null)
            }
            return FetchOutcome(null, now, false, "Open-Meteo phản hồi mã $code.")
        }

        val parsedHourly = extractHourlyPayload(body)
        if (parsedHourly == null) {
            if (cached != null && cached.hourlyJson.isNotBlank()) {
                return FetchOutcome(cached.hourlyJson, cached.fetchedAt, true, null)
            }
            return FetchOutcome(null, now, false, "Dữ liệu dự báo chưa hợp lệ.")
        }

        dao.upsertWeather(
            WeatherCacheEntity(
                coordKey = coordKey,
                dateStr = dateStr,
                hourlyJson = parsedHourly,
                fetchedAt = now,
                cooldownUntil = 0L,
            ),
        )
        return FetchOutcome(parsedHourly, now, false, null)
    }

    private fun extractHourlyPayload(rawBody: String): String? = runCatching {
        val root = JsonParser.parseString(rawBody).asJsonObject
        val hourly = root.getAsJsonObject("hourly") ?: return null
        if (!hourly.has("time")) return null
        hourly.toString()
    }.getOrNull()

    private fun buildForecastFromJson(
        hourlyJson: String,
        branchId: Int?,
        branchName: String,
        date: LocalDate,
        slots: List<String>,
        hourLabel: String,
        fetchedAtMillis: Long,
        isFromCache: Boolean,
        hasReliableRoofInfo: Boolean,
        isIndoorConfirmed: Boolean?,
    ): WeatherForecastUi {
        val hourlyObj = runCatching { JsonParser.parseString(hourlyJson).asJsonObject }.getOrNull()
            ?: return unavailableUi(branchId, branchName, date, hourLabel, "Không đọc được dữ liệu giờ từ bộ nhớ đệm.")

        val times = hourlyObj.getAsJsonArray("time")?.map { it.asString } ?: emptyList()
        val temps = hourlyObj.getAsJsonArray("temperature_2m")?.map {
            if (it.isJsonNull) null else it.asDouble
        } ?: emptyList()
        val probs = hourlyObj.getAsJsonArray("precipitation_probability")?.map {
            if (it.isJsonNull) null else it.asInt
        } ?: emptyList()
        val codes = hourlyObj.getAsJsonArray("weather_code")?.map {
            if (it.isJsonNull) null else it.asInt
        } ?: emptyList()

        val targetHours = expandSlotHours(date, slots)
        val matchedTemps = mutableListOf<Double>()
        val matchedProbs = mutableListOf<Int>()
        val matchedCodes = mutableListOf<Int>()

        for (idx in times.indices) {
            val stamp = times[idx].take(16)
            if (stamp in targetHours) {
                temps.getOrNull(idx)?.let { matchedTemps.add(it) }
                probs.getOrNull(idx)?.let { matchedProbs.add(it) }
                codes.getOrNull(idx)?.let { matchedCodes.add(it) }
            }
        }

        if (matchedTemps.isEmpty() && matchedProbs.isEmpty()) {
            return unavailableUi(branchId, branchName, date, hourLabel, "Chưa có dữ liệu dự báo đúng khung giờ đã chọn.")
        }

        val minC = matchedTemps.minOrNull()?.roundToInt()
        val maxC = matchedTemps.maxOrNull()?.roundToInt()
        val maxProb = matchedProbs.maxOrNull()?.coerceIn(0, 100)
        val worstCode = selectWorstWeatherCode(matchedCodes)
        val condLabel = wmoToVietnameseLabel(worstCode)
        val highRainRisk = (maxProb != null && maxProb >= 50) || isRainyWmo(worstCode)
        val multiHourNote = if (targetHours.size > 1) {
            " Tổng hợp ${targetHours.size} giờ: nhiệt độ thấp–cao nhất & xác suất mưa cao nhất."
        } else {
            ""
        }

        val advisory = when {
            highRainRisk && hasReliableRoofInfo && isIndoorConfirmed == true ->
                "Khu vực $branchName có khả năng mưa ($maxProb%). Sân này có mái che theo hồ sơ.$multiHourNote"
            highRainRisk && hasReliableRoofInfo && isIndoorConfirmed == false ->
                "Khu vực $branchName có xác suất mưa cao (${maxProb ?: 0}%). Sân ngoài trời có thể bị ảnh hưởng — bạn nên cân nhắc khung giờ khác.$multiHourNote"
            highRainRisk ->
                "Dự báo khu vực $branchName có xác suất mưa ${maxProb ?: 0}%. Hiện hệ thống chưa có dữ liệu mái che của sân này, bạn nên kiểm tra thêm với chi nhánh.$multiHourNote"
            else ->
                "Thời tiết khu vực $branchName tương đối thuận lợi theo dự báo giờ đã chọn.$multiHourNote"
        }

        return WeatherForecastUi(
            branchId = branchId,
            branchName = branchName,
            date = date,
            hourRangeLabel = hourLabel,
            tempMinC = minC,
            tempMaxC = maxC,
            maxPrecipitationProbability = maxProb,
            representativeWeatherCode = worstCode,
            conditionLabel = condLabel,
            isHighRainRisk = highRainRisk,
            advisoryText = advisory,
            fetchedAtMillis = fetchedAtMillis,
            isFromCache = isFromCache,
            isUnavailable = false,
        )
    }

    private fun unavailableUi(
        branchId: Int?,
        branchName: String,
        date: LocalDate,
        hourLabel: String,
        reason: String,
    ) = WeatherForecastUi(
        branchId = branchId,
        branchName = branchName,
        date = date,
        hourRangeLabel = hourLabel,
        tempMinC = null,
        tempMaxC = null,
        maxPrecipitationProbability = null,
        representativeWeatherCode = null,
        conditionLabel = "Chưa có dự báo",
        isHighRainRisk = false,
        advisoryText = reason,
        fetchedAtMillis = null,
        isUnavailable = true,
        unavailableReason = reason,
    )

    private fun expandSlotHours(date: LocalDate, slots: List<String>): Set<String> {
        val cleanHours = if (slots.isEmpty()) listOf("18:00") else slots
        val result = LinkedHashSet<String>()
        val timePattern = Regex("\\b([01]?\\d|2[0-3]):([0-5]\\d)\\b")
        for (raw in cleanHours) {
            val matches = timePattern.findAll(raw).toList()
            if (matches.size >= 2) {
                val sH = matches[0].groupValues[1].toIntOrNull() ?: continue
                var eH = matches[1].groupValues[1].toIntOrNull() ?: (sH + 1)
                if (eH <= sH) eH = sH + 1
                for (h in sH until eH.coerceAtMost(24)) {
                    result.add("%sT%02d:00".format(date.toString(), h))
                }
            } else if (matches.size == 1) {
                val sH = matches[0].groupValues[1].toIntOrNull() ?: continue
                result.add("%sT%02d:00".format(date.toString(), sH.coerceIn(0, 23)))
            }
        }
        return result
    }

    private fun buildHourRangeLabel(slots: List<String>): String {
        if (slots.isEmpty()) return "Trong ngày"
        val clean = slots.map { it.trim().take(5) }.filter { it.isNotBlank() }.distinct().sorted()
        if (clean.size == 1) return clean.first()
        val hours = clean.mapNotNull { it.substringBefore(":").toIntOrNull() }
        val isContiguous = hours.size == clean.size && hours.zipWithNext().all { (a, b) -> b - a == 1 }
        return if (isContiguous) {
            "${clean.first()} – ${clean.last()}"
        } else {
            clean.joinToString(", ")
        }
    }

    private fun selectWorstWeatherCode(codes: List<Int>): Int? {
        if (codes.isEmpty()) return null
        return codes.maxByOrNull { severityRank(it) }
    }

    private fun severityRank(code: Int): Int = when (code) {
        95, 96, 99 -> 6
        65, 82 -> 5
        63, 81 -> 4
        51, 53, 55, 61, 80 -> 3
        45, 48 -> 2
        1, 2, 3 -> 1
        else -> 0
    }

    private fun isRainyWmo(code: Int?): Boolean = code != null && code in setOf(51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82, 95, 96, 99)

    private fun wmoToVietnameseLabel(code: Int?): String = when (code) {
        0 -> "Trời quang"
        1, 2 -> "Ít mây"
        3 -> "Nhiều mây"
        45, 48 -> "Có sương mù"
        51, 53, 55 -> "Mưa phùn"
        61, 80 -> "Mưa nhẹ / mưa rào"
        63, 81 -> "Mưa vừa"
        65, 82 -> "Mưa to"
        95, 96, 99 -> "Có dông"
        null -> "Chưa rõ"
        else -> "Có biến động thời tiết"
    }

    private data class FetchOutcome(
        val hourlyJson: String?,
        val fetchedAt: Long,
        val fromCache: Boolean,
        val errorMessage: String?,
    )

    companion object {
        const val OPEN_METEO_ENDPOINT = "https://api.open-meteo.com/v1/forecast"
        const val FRESH_TTL_MS = 30L * 60L * 1000L
        const val STALE_FALLBACK_MS = 6L * 60L * 60L * 1000L
        const val RATE_LIMIT_COOLDOWN_MS = 5L * 60L * 1000L

        fun defaultOpenMeteoClient(): OkHttpClient = OkHttpClient.Builder()
            .cookieJar(CookieJar.NO_COOKIES)
            .connectTimeout(8, TimeUnit.SECONDS)
            .readTimeout(10, TimeUnit.SECONDS)
            .build()
    }
}
