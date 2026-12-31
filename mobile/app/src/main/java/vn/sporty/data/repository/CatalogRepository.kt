package vn.sporty.data.repository

import com.google.gson.JsonArray
import com.google.gson.JsonObject
import com.google.gson.reflect.TypeToken
import java.net.URLEncoder
import java.time.Instant
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.ZoneId
import vn.sporty.data.local.CacheEntryEntity
import vn.sporty.data.local.FavoriteFieldEntity
import vn.sporty.data.local.RecentFieldEntity
import vn.sporty.data.local.SearchHistoryEntity
import vn.sporty.data.local.SportyCacheDao
import vn.sporty.data.remote.ApiClient
import vn.sporty.data.remote.ApiException
import vn.sporty.data.remote.JsonMappers
import vn.sporty.data.remote.getArrayOrNull
import vn.sporty.data.remote.getObjectOrNull
import vn.sporty.domain.model.Branch
import vn.sporty.domain.model.PromotionBanner
import vn.sporty.domain.model.ReviewItem
import vn.sporty.domain.model.SlotItem
import vn.sporty.domain.model.SportField
import vn.sporty.domain.model.vnToday
import vn.sporty.domain.util.Formatters

data class CatalogSnapshot(
    val branches: List<Branch>,
    val fields: List<SportField>,
    val banners: List<PromotionBanner>,
    val isFromCache: Boolean,
    val updatedAtMillis: Long?,
)

class CatalogRepository(
    private val api: ApiClient,
    private val dao: SportyCacheDao,
    private val authRepository: AuthRepository,
) {
    private fun ownerKey(): String = authRepository.ownerKey

    suspend fun loadCatalog(
        date: LocalDate = vnToday(),
        userLat: Double? = null,
        userLng: Double? = null,
    ): CatalogSnapshot {
        return try {
            val branchesRes = api.getJson("branches")
            val fieldsRes = api.getJson("fields")
            val availRes = runCatching { api.getJson("fields/availability?date=$date") }.getOrNull()
            val bannersRes = runCatching { api.getJson("promotions/active-banners") }.getOrNull()

            val branches = parseBranches(branchesRes)
            val branchMap = branches.associateBy { it.id }
            val availMap = parseAvailabilityMap(availRes)
            val fields = parseFields(fieldsRes, branchMap, availMap, userLat, userLng)
            val banners = parseBanners(bannersRes).filter { !isBannerExpired(it.endAt) }

            val now = System.currentTimeMillis()
            dao.upsertCache(CacheEntryEntity(ownerKey(), "catalog", "branches", JsonMappers.gson.toJson(branches), now))
            dao.upsertCache(CacheEntryEntity(ownerKey(), "catalog", "fields", JsonMappers.gson.toJson(fields), now))
            dao.upsertCache(CacheEntryEntity(ownerKey(), "catalog", "banners", JsonMappers.gson.toJson(banners), now))

            CatalogSnapshot(branches, fields, banners, isFromCache = false, updatedAtMillis = now)
        } catch (err: ApiException) {
            if (!err.isNetworkError && err.code in 400..499) throw err
            val cached = readCachedCatalog(userLat, userLng)
            if (cached != null) cached else throw err
        }
    }

    suspend fun readCachedCatalog(userLat: Double? = null, userLng: Double? = null): CatalogSnapshot? {
        val branchesEntry = dao.getCacheEntry(ownerKey(), "catalog", "branches")
        val fieldsEntry = dao.getCacheEntry(ownerKey(), "catalog", "fields")
        val bannersEntry = dao.getCacheEntry(ownerKey(), "catalog", "banners")
        if (fieldsEntry == null) return null

        val branchType = object : TypeToken<List<Branch>>() {}.type
        val fieldType = object : TypeToken<List<SportField>>() {}.type
        val bannerType = object : TypeToken<List<PromotionBanner>>() {}.type

        val branches = branchesEntry?.let {
            runCatching { JsonMappers.gson.fromJson<List<Branch>>(it.jsonValue, branchType) }.getOrNull()
        } ?: emptyList()
        val rawFields = runCatching {
            JsonMappers.gson.fromJson<List<SportField>>(fieldsEntry.jsonValue, fieldType)
        }.getOrNull() ?: return null
        val fields = applyDistances(rawFields, userLat, userLng)
        val banners = bannersEntry?.let {
            runCatching { JsonMappers.gson.fromJson<List<PromotionBanner>>(it.jsonValue, bannerType) }.getOrNull()
        }?.filter { !isBannerExpired(it.endAt) } ?: emptyList()

        return CatalogSnapshot(
            branches = branches,
            fields = fields,
            banners = banners,
            isFromCache = true,
            updatedAtMillis = fieldsEntry.updatedAt,
        )
    }

    fun applyDistances(
        fields: List<SportField>,
        userLat: Double?,
        userLng: Double?,
    ): List<SportField> {
        if (userLat == null || userLng == null) return fields
        return fields.map { f ->
            val lat = f.branchLat
            val lng = f.branchLng
            val d = if (lat != null && lng != null) Formatters.haversineMeters(userLat, userLng, lat, lng) else null
            f.copy(distanceMeters = d)
        }
    }

    suspend fun getFieldDetail(fieldId: Int): SportField {
        val res = api.getJson("fields/$fieldId")
        val dataObj = res.getObjectOrNull("data") ?: res
        return JsonMappers.parseField(dataObj)
    }

    suspend fun searchFields(
        keyword: String? = null,
        branchId: Int? = null,
        sportType: String? = null,
        maxPrice: Long? = null,
    ): List<SportField> {
        val body = JsonObject().apply {
            if (!keyword.isNullOrBlank()) addProperty("keyword", keyword.trim())
            if (branchId != null && branchId > 0) addProperty("branchId", branchId)
            if (!sportType.isNullOrBlank()) addProperty("type", sportType)
            if (maxPrice != null && maxPrice > 0) addProperty("maxPrice", maxPrice)
        }
        val res = api.postJson("fields/search", body)
        return parseFields(res, emptyMap(), emptyMap(), null, null)
    }

    suspend fun getFieldSlots(fieldId: Int, date: LocalDate, fallbackBasePrice: Long): List<SlotItem> {
        val bookedRes = runCatching { api.getJson("fields/$fieldId/booked-slots?date=$date") }.getOrNull()
        val pricesRes = runCatching { api.getJson("bookings/slot-prices?date=$date&fieldId=$fieldId") }.getOrNull()
        if (bookedRes == null && pricesRes == null) {
            throw ApiException(0, "Không thể tải lịch sân lúc này.", isNetworkError = true)
        }
        return JsonMappers.parseSlotItems(bookedRes, pricesRes, date, fallbackBasePrice)
    }

    suspend fun getFieldReviews(fieldId: Int): List<ReviewItem> {
        val res = api.getJson("reviews/field/$fieldId")
        val arr = res.getArrayOrNull("data") ?: return emptyList()
        return arr.mapNotNull { if (it.isJsonObject) JsonMappers.parseReview(it.asJsonObject) else null }
    }

    suspend fun submitReview(fieldId: Int, rating: Int, comment: String): ReviewItem {
        val token = authRepository.currentToken ?: throw ApiException(401, "Vui lòng đăng nhập để đánh giá sân.")
        val userId = authRepository.currentUser?.id ?: 0
        val body = JsonObject().apply {
            addProperty("fieldId", fieldId)
            if (userId > 0) addProperty("userId", userId)
            addProperty("rating", rating.coerceIn(1, 5))
            addProperty("comment", comment.trim())
        }
        val res = api.postJson("reviews", body, token = token)
        val dataObj = res.getObjectOrNull("data") ?: throw ApiException(500, "Không lưu được đánh giá.")
        return JsonMappers.parseReview(dataObj)
    }

    suspend fun recordRecentField(fieldId: Int) {
        if (fieldId <= 0) return
        dao.upsertRecentField(RecentFieldEntity(ownerKey(), fieldId, System.currentTimeMillis()))
        dao.trimRecentFields(ownerKey())
    }

    suspend fun getRecentFieldIds(): List<Int> = dao.getRecentFields(ownerKey(), 10).map { it.fieldId }

    suspend fun getFavoriteIds(): Set<Int> = dao.getFavoriteIds(ownerKey()).toSet()

    suspend fun toggleFavorite(fieldId: Int): Set<Int> {
        val current = getFavoriteIds()
        if (fieldId in current) {
            dao.removeFavorite(ownerKey(), fieldId)
        } else {
            dao.addFavorite(FavoriteFieldEntity(ownerKey(), fieldId, System.currentTimeMillis()))
        }
        return getFavoriteIds()
    }

    suspend fun getSearchHistory(): List<String> = dao.getSearchHistory(ownerKey(), 8)

    suspend fun saveSearchQuery(query: String) {
        val clean = query.trim()
        if (clean.length < 2) return
        dao.upsertSearchHistory(SearchHistoryEntity(ownerKey(), clean, System.currentTimeMillis()))
    }

    suspend fun clearSearchHistory() = dao.clearSearchHistory(ownerKey())

    private fun parseBranches(res: JsonObject): List<Branch> {
        val arr = res.getArrayOrNull("data") ?: JsonArray()
        return arr.mapNotNull { el ->
            if (!el.isJsonObject) null else JsonMappers.parseBranch(el.asJsonObject)
        }.filter { it.status.equals("active", ignoreCase = true) || it.status.isBlank() }
    }

    private fun parseAvailabilityMap(res: JsonObject?): Map<Int, AvailabilityMeta> {
        val arr = res?.getArrayOrNull("data") ?: return emptyMap()
        val out = mutableMapOf<Int, AvailabilityMeta>()
        for (el in arr) {
            if (!el.isJsonObject) continue
            val o = el.asJsonObject
            val fid = o.get("fieldId")?.takeIf { !it.isJsonNull }?.asInt ?: continue
            val minEff = o.get("minEffectivePrice")?.takeIf { !it.isJsonNull }?.asDouble?.toLong()
            val maxEff = o.get("maxEffectivePrice")?.takeIf { !it.isJsonNull }?.asDouble?.toLong()
            val hasDyn = o.get("hasDynamicPricing")?.takeIf { !it.isJsonNull }?.asBoolean ?: false
            val maxDisc = o.get("maxDiscountPercent")?.takeIf { !it.isJsonNull }?.asInt ?: 0
            val availCnt = o.get("availableCount")?.takeIf { !it.isJsonNull }?.asInt
            val totalSlots = o.get("totalSlots")?.takeIf { !it.isJsonNull }?.asInt ?: 17
            out[fid] = AvailabilityMeta(minEff, maxEff, hasDyn, kotlin.math.abs(maxDisc), availCnt, totalSlots)
        }
        return out
    }

    private fun parseFields(
        res: JsonObject,
        branchesById: Map<Int, Branch>,
        availMap: Map<Int, AvailabilityMeta>,
        userLat: Double?,
        userLng: Double?,
    ): List<SportField> {
        val arr = res.getArrayOrNull("data") ?: JsonArray()
        val list = arr.mapNotNull { el ->
            if (!el.isJsonObject) null else {
                val parsed = JsonMappers.parseField(el.asJsonObject, branchesById)
                val av = availMap[parsed.id]
                parsed.copy(
                    minEffectivePrice = av?.minEffectivePrice ?: parsed.pricePerHour,
                    maxEffectivePrice = av?.maxEffectivePrice ?: parsed.pricePerHour,
                    hasDynamicPricing = av?.hasDynamicPricing ?: false,
                    maxDiscountPercent = av?.maxDiscountPercent ?: 0,
                    availableCount = av?.availableCount,
                    totalSlots = av?.totalSlots ?: 17,
                )
            }
        }.filter { it.status.equals("active", ignoreCase = true) || it.status.isBlank() }
        return applyDistances(list, userLat, userLng)
    }

    private fun parseBanners(res: JsonObject?): List<PromotionBanner> {
        if (res == null) return emptyList()
        val arr = res.getArrayOrNull("banners") ?: res.getArrayOrNull("data") ?: return emptyList()
        return arr.mapNotNull { if (it.isJsonObject) JsonMappers.parsePromotionBanner(it.asJsonObject) else null }
    }

    private fun isBannerExpired(endAt: String?): Boolean {
        if (endAt.isNullOrBlank()) return false
        val endMs = runCatching { Instant.parse(endAt).toEpochMilli() }.getOrNull()
            ?: runCatching {
                LocalDateTime.parse(endAt.take(19))
                    .atZone(ZoneId.of("Asia/Ho_Chi_Minh"))
                    .toInstant()
                    .toEpochMilli()
            }.getOrNull()
            ?: return false
        return endMs <= System.currentTimeMillis()
    }

    private data class AvailabilityMeta(
        val minEffectivePrice: Long?,
        val maxEffectivePrice: Long?,
        val hasDynamicPricing: Boolean,
        val maxDiscountPercent: Int,
        val availableCount: Int?,
        val totalSlots: Int,
    )

    companion object {
        fun encodeQuery(s: String): String = URLEncoder.encode(s, "UTF-8")
    }
}
