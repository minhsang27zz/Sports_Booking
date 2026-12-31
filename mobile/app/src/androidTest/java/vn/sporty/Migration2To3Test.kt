package vn.sporty

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import androidx.room.Room
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import vn.sporty.data.local.SlotWatchEntity
import vn.sporty.data.local.SportyDatabase
import vn.sporty.data.local.WeatherCacheEntity

class Migration2To3Test {
    private val dbName = "migration_test_sporty_v2_to_v3.db"
    private lateinit var context: Context

    @Before
    fun setUp() {
        context = InstrumentationRegistry.getInstrumentation().targetContext
        context.deleteDatabase(dbName)
    }

    @After
    fun tearDown() {
        context.deleteDatabase(dbName)
    }

    @Test
    fun migrate2To3PreservesAllV2TablesAndEnablesV3Entities() = runBlocking {
        // 1. Seed a genuine SQLite database at exact V2.0 schema version
        val helper = object : SQLiteOpenHelper(context, dbName, null, 2) {
            override fun onCreate(db: SQLiteDatabase) {
                db.execSQL(
                    "CREATE TABLE IF NOT EXISTS `cache_entries` (`owner` TEXT NOT NULL, `kind` TEXT NOT NULL, `cacheKey` TEXT NOT NULL, `jsonValue` TEXT NOT NULL, `updatedAt` INTEGER NOT NULL, PRIMARY KEY(`owner`, `kind`, `cacheKey`))",
                )
                db.execSQL(
                    "CREATE TABLE IF NOT EXISTS `recent_fields` (`owner` TEXT NOT NULL, `fieldId` INTEGER NOT NULL, `viewedAt` INTEGER NOT NULL, PRIMARY KEY(`owner`, `fieldId`))",
                )
                db.execSQL(
                    "CREATE TABLE IF NOT EXISTS `favorite_fields` (`owner` TEXT NOT NULL, `fieldId` INTEGER NOT NULL, `savedAt` INTEGER NOT NULL, PRIMARY KEY(`owner`, `fieldId`))",
                )
                db.execSQL(
                    "CREATE TABLE IF NOT EXISTS `search_history` (`owner` TEXT NOT NULL, `queryText` TEXT NOT NULL, `searchedAt` INTEGER NOT NULL, PRIMARY KEY(`owner`, `queryText`))",
                )
                db.execSQL(
                    "CREATE TABLE IF NOT EXISTS `ai_messages` (`id` TEXT NOT NULL, `owner` TEXT NOT NULL, `sessionId` TEXT NOT NULL, `isUser` INTEGER NOT NULL, `text` TEXT NOT NULL, `route` TEXT NOT NULL, `proposalJson` TEXT, `optionsJson` TEXT, `suggestionsJson` TEXT, `holdToken` TEXT, `expiresAt` TEXT, `bookingId` INTEGER, `bookingCode` TEXT, `createdAt` INTEGER NOT NULL, PRIMARY KEY(`id`))",
                )
            }

            override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) = Unit
        }
        helper.writableDatabase.use { db ->
            db.insert("favorite_fields", null, ContentValues().apply {
                put("owner", "user:7")
                put("fieldId", 3)
                put("savedAt", 1700000000L)
            })
            db.insert("recent_fields", null, ContentValues().apply {
                put("owner", "user:7")
                put("fieldId", 4)
                put("viewedAt", 1700000100L)
            })
            db.insert("search_history", null, ContentValues().apply {
                put("owner", "user:7")
                put("queryText", "san bong q7")
                put("searchedAt", 1700000200L)
            })
            db.insert("cache_entries", null, ContentValues().apply {
                put("owner", "user:7")
                put("kind", "catalog")
                put("cacheKey", "branches")
                put("jsonValue", "[]")
                put("updatedAt", 1700000300L)
            })
            db.insert("ai_messages", null, ContentValues().apply {
                put("id", "msg-1")
                put("owner", "user:7")
                put("sessionId", "s1")
                put("isUser", 1)
                put("text", "tim san")
                put("route", "search")
                put("createdAt", 1700000400L)
            })
        }
        helper.close()

        // 2. Open with Room using explicit MIGRATION_2_3 (schema validation will fail immediately if mismatched)
        val roomDb = Room.databaseBuilder(context, SportyDatabase::class.java, dbName)
            .addMigrations(SportyDatabase.MIGRATION_2_3)
            .build()

        try {
            val cacheDao = roomDb.cacheDao()
            assertEquals(listOf(3), cacheDao.getFavoriteIds("user:7"))
            assertEquals(1, cacheDao.getRecentFields("user:7").size)
            assertEquals(listOf("san bong q7"), cacheDao.getSearchHistory("user:7"))
            assertNotNull(cacheDao.getCacheEntry("user:7", "catalog", "branches"))
            assertEquals(1, cacheDao.getAiMessages("user:7").size)

            // 3. Verify V3 tables + unique index
            val watchDao = roomDb.slotWatchDao()
            watchDao.upsertWatch(
                SlotWatchEntity(
                    serverUrl = "http://10.0.2.2:5000",
                    owner = "user:7",
                    fieldId = 2,
                    fieldName = "Sân B",
                    branchName = "Q7",
                    bookingDate = "2026-12-22",
                    startTime = "18:00",
                    endTime = "19:00",
                    lastKnownState = "BUSY_BOOKED",
                    status = "WATCHING",
                    lastCheckedAt = 1000L,
                    notifiedAt = null,
                    createdAt = 1000L,
                ),
            )
            // Insert same unique key again -> REPLACE keeps 1 row
            watchDao.upsertWatch(
                SlotWatchEntity(
                    serverUrl = "http://10.0.2.2:5000",
                    owner = "user:7",
                    fieldId = 2,
                    fieldName = "Sân B",
                    branchName = "Q7",
                    bookingDate = "2026-12-22",
                    startTime = "18:00",
                    endTime = "19:00",
                    lastKnownState = "BUSY_HELD",
                    status = "WATCHING",
                    lastCheckedAt = 2000L,
                    notifiedAt = null,
                    createdAt = 1000L,
                ),
            )
            val watches = watchDao.getWatchesForOwner("http://10.0.2.2:5000", "user:7")
            assertEquals(1, watches.size)
            assertEquals("BUSY_HELD", watches.first().lastKnownState)

            val weatherDao = roomDb.weatherCacheDao()
            weatherDao.upsertWeather(
                WeatherCacheEntity("10.772,106.701", "2026-12-22", "{\"time\":[]}", 1000L, 0L),
            )
            val cachedWeather = weatherDao.getWeather("10.772,106.701", "2026-12-22")
            assertTrue(cachedWeather != null)
        } finally {
            roomDb.close()
        }
    }
}
