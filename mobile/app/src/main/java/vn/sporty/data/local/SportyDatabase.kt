package vn.sporty.data.local

import androidx.room.Dao
import androidx.room.Database
import androidx.room.Entity
import androidx.room.Index
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.PrimaryKey
import androidx.room.Query
import androidx.room.RoomDatabase
import androidx.room.migration.Migration
import androidx.sqlite.db.SupportSQLiteDatabase

@Entity(tableName = "cache_entries", primaryKeys = ["owner", "kind", "cacheKey"])
data class CacheEntryEntity(
    val owner: String,
    val kind: String,
    val cacheKey: String,
    val jsonValue: String,
    val updatedAt: Long,
)

@Entity(tableName = "recent_fields", primaryKeys = ["owner", "fieldId"])
data class RecentFieldEntity(
    val owner: String,
    val fieldId: Int,
    val viewedAt: Long,
)

@Entity(tableName = "favorite_fields", primaryKeys = ["owner", "fieldId"])
data class FavoriteFieldEntity(
    val owner: String,
    val fieldId: Int,
    val savedAt: Long,
)

@Entity(tableName = "search_history", primaryKeys = ["owner", "queryText"])
data class SearchHistoryEntity(
    val owner: String,
    val queryText: String,
    val searchedAt: Long,
)

@Entity(tableName = "ai_messages")
data class AiMessageEntity(
    @PrimaryKey val id: String,
    val owner: String,
    val sessionId: String,
    val isUser: Boolean,
    val text: String,
    val route: String,
    val proposalJson: String?,
    val optionsJson: String?,
    val suggestionsJson: String?,
    val holdToken: String?,
    val expiresAt: String?,
    val bookingId: Int?,
    val bookingCode: String?,
    val createdAt: Long,
)

@Dao
interface SportyCacheDao {
    @Query("SELECT * FROM cache_entries WHERE owner = :owner AND kind = :kind ORDER BY updatedAt DESC")
    suspend fun getCacheEntries(owner: String, kind: String): List<CacheEntryEntity>

    @Query("SELECT * FROM cache_entries WHERE owner = :owner AND kind = :kind AND cacheKey = :key LIMIT 1")
    suspend fun getCacheEntry(owner: String, kind: String, key: String): CacheEntryEntity?

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertCache(entry: CacheEntryEntity)

    @Query("DELETE FROM cache_entries WHERE owner = :owner AND kind = :kind")
    suspend fun clearCacheKind(owner: String, kind: String)

    @Query("SELECT * FROM recent_fields WHERE owner = :owner ORDER BY viewedAt DESC LIMIT :limit")
    suspend fun getRecentFields(owner: String, limit: Int = 10): List<RecentFieldEntity>

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertRecentField(item: RecentFieldEntity)

    @Query("DELETE FROM recent_fields WHERE owner = :owner AND fieldId NOT IN (SELECT fieldId FROM recent_fields WHERE owner = :owner ORDER BY viewedAt DESC LIMIT 10)")
    suspend fun trimRecentFields(owner: String)

    @Query("SELECT fieldId FROM favorite_fields WHERE owner = :owner ORDER BY savedAt DESC")
    suspend fun getFavoriteIds(owner: String): List<Int>

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun addFavorite(item: FavoriteFieldEntity)

    @Query("DELETE FROM favorite_fields WHERE owner = :owner AND fieldId = :fieldId")
    suspend fun removeFavorite(owner: String, fieldId: Int)

    @Query("SELECT queryText FROM search_history WHERE owner = :owner ORDER BY searchedAt DESC LIMIT :limit")
    suspend fun getSearchHistory(owner: String, limit: Int = 8): List<String>

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertSearchHistory(item: SearchHistoryEntity)

    @Query("DELETE FROM search_history WHERE owner = :owner")
    suspend fun clearSearchHistory(owner: String)

    @Query("SELECT * FROM ai_messages WHERE owner = :owner ORDER BY createdAt ASC")
    suspend fun getAiMessages(owner: String): List<AiMessageEntity>

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertAiMessage(item: AiMessageEntity)

    @Query("DELETE FROM ai_messages WHERE owner = :owner")
    suspend fun clearAiMessages(owner: String)
}

@Entity(
    tableName = "slot_watches",
    indices = [
        Index(
            value = ["serverUrl", "owner", "fieldId", "bookingDate", "startTime", "endTime"],
            unique = true,
        ),
    ],
)
data class SlotWatchEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0L,
    val serverUrl: String,
    val owner: String,
    val fieldId: Int,
    val fieldName: String,
    val branchName: String,
    val bookingDate: String,
    val startTime: String,
    val endTime: String,
    val lastKnownState: String,
    val status: String,
    val lastCheckedAt: Long,
    val notifiedAt: Long?,
    val createdAt: Long,
)

@Entity(tableName = "weather_cache", primaryKeys = ["coordKey", "dateStr"])
data class WeatherCacheEntity(
    val coordKey: String,
    val dateStr: String,
    val hourlyJson: String,
    val fetchedAt: Long,
    val cooldownUntil: Long,
)

@Dao
interface SlotWatchDao {
    @Query("SELECT * FROM slot_watches WHERE serverUrl = :serverUrl AND owner = :owner ORDER BY bookingDate ASC, startTime ASC")
    suspend fun getWatchesForOwner(serverUrl: String, owner: String): List<SlotWatchEntity>

    @Query("SELECT * FROM slot_watches WHERE serverUrl = :serverUrl AND owner = :owner AND status = 'WATCHING' ORDER BY bookingDate ASC, startTime ASC")
    suspend fun getActiveWatches(serverUrl: String, owner: String): List<SlotWatchEntity>

    @Query(
        "SELECT * FROM slot_watches WHERE serverUrl = :serverUrl AND owner = :owner AND fieldId = :fieldId AND bookingDate = :bookingDate AND startTime = :startTime AND endTime = :endTime LIMIT 1"
    )
    suspend fun findWatch(
        serverUrl: String,
        owner: String,
        fieldId: Int,
        bookingDate: String,
        startTime: String,
        endTime: String,
    ): SlotWatchEntity?

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertWatch(item: SlotWatchEntity): Long

    @Query("UPDATE slot_watches SET lastKnownState = :lastKnownState, lastCheckedAt = :checkedAt WHERE id = :id")
    suspend fun updateObservedState(id: Long, lastKnownState: String, checkedAt: Long)

    @Query(
        "UPDATE slot_watches SET status = 'AVAILABLE_NOTIFIED', lastKnownState = 'AVAILABLE', notifiedAt = :notifiedAt, lastCheckedAt = :notifiedAt WHERE id = :id AND status = 'WATCHING'"
    )
    suspend fun markNotifiedIfWatching(id: Long, notifiedAt: Long): Int

    @Query("UPDATE slot_watches SET status = 'EXPIRED', lastKnownState = :state, lastCheckedAt = :checkedAt WHERE id = :id")
    suspend fun markExpired(id: Long, state: String, checkedAt: Long)

    @Query("DELETE FROM slot_watches WHERE id = :id")
    suspend fun deleteById(id: Long)

    @Query("DELETE FROM slot_watches WHERE serverUrl = :serverUrl AND owner = :owner")
    suspend fun deleteAllForOwner(serverUrl: String, owner: String)
}

@Dao
interface WeatherCacheDao {
    @Query("SELECT * FROM weather_cache WHERE coordKey = :coordKey AND dateStr = :dateStr LIMIT 1")
    suspend fun getWeather(coordKey: String, dateStr: String): WeatherCacheEntity?

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertWeather(item: WeatherCacheEntity)

    @Query("DELETE FROM weather_cache WHERE fetchedAt < :olderThanMillis")
    suspend fun pruneOlderThan(olderThanMillis: Long)
}

@Database(
    entities = [
        CacheEntryEntity::class,
        RecentFieldEntity::class,
        FavoriteFieldEntity::class,
        SearchHistoryEntity::class,
        AiMessageEntity::class,
        SlotWatchEntity::class,
        WeatherCacheEntity::class,
    ],
    version = 3,
    exportSchema = false,
)
abstract class SportyDatabase : RoomDatabase() {
    abstract fun cacheDao(): SportyCacheDao
    abstract fun slotWatchDao(): SlotWatchDao
    abstract fun weatherCacheDao(): WeatherCacheDao

    companion object {
        val MIGRATION_2_3 = object : Migration(2, 3) {
            override fun migrate(db: SupportSQLiteDatabase) {
                db.execSQL(
                    """
                    CREATE TABLE IF NOT EXISTS `slot_watches` (
                        `id` INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
                        `serverUrl` TEXT NOT NULL,
                        `owner` TEXT NOT NULL,
                        `fieldId` INTEGER NOT NULL,
                        `fieldName` TEXT NOT NULL,
                        `branchName` TEXT NOT NULL,
                        `bookingDate` TEXT NOT NULL,
                        `startTime` TEXT NOT NULL,
                        `endTime` TEXT NOT NULL,
                        `lastKnownState` TEXT NOT NULL,
                        `status` TEXT NOT NULL,
                        `lastCheckedAt` INTEGER NOT NULL,
                        `notifiedAt` INTEGER,
                        `createdAt` INTEGER NOT NULL
                    )
                    """.trimIndent(),
                )
                db.execSQL(
                    "CREATE UNIQUE INDEX IF NOT EXISTS `index_slot_watches_serverUrl_owner_fieldId_bookingDate_startTime_endTime` ON `slot_watches` (`serverUrl`, `owner`, `fieldId`, `bookingDate`, `startTime`, `endTime`)",
                )
                db.execSQL(
                    """
                    CREATE TABLE IF NOT EXISTS `weather_cache` (
                        `coordKey` TEXT NOT NULL,
                        `dateStr` TEXT NOT NULL,
                        `hourlyJson` TEXT NOT NULL,
                        `fetchedAt` INTEGER NOT NULL,
                        `cooldownUntil` INTEGER NOT NULL,
                        PRIMARY KEY(`coordKey`, `dateStr`)
                    )
                    """.trimIndent(),
                )
            }
        }
    }
}
