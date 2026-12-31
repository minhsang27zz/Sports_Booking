package vn.sporty.data.repository

import com.google.gson.JsonArray
import com.google.gson.JsonObject
import com.google.gson.reflect.TypeToken
import java.time.LocalDate
import vn.sporty.data.local.CacheEntryEntity
import vn.sporty.data.local.SportyCacheDao
import vn.sporty.data.remote.ApiClient
import vn.sporty.data.remote.ApiException
import vn.sporty.data.remote.JsonMappers
import vn.sporty.data.remote.getArrayOrNull
import vn.sporty.data.remote.getBooleanOrNull
import vn.sporty.data.remote.getDoubleOrNull
import vn.sporty.data.remote.getIntOrNull
import vn.sporty.data.remote.getObjectOrNull
import vn.sporty.data.remote.getStringOrNull
import vn.sporty.domain.model.BookingTicket
import vn.sporty.domain.model.CheckInQrInfo
import vn.sporty.domain.model.HoldSession
import vn.sporty.domain.model.NotificationItem
import vn.sporty.domain.model.PromotionBanner
import vn.sporty.domain.model.SportField
import vn.sporty.domain.model.VietQrInfo
import vn.sporty.domain.model.VoucherPreview

data class BookingListSnapshot(
    val bookings: List<BookingTicket>,
    val isFromCache: Boolean,
    val updatedAtMillis: Long?,
)

data class PaginatedBookingsResult(
    val bookings: List<BookingTicket>,
    val totalReported: Int?,
    val isComplete: Boolean,
    val isFromCache: Boolean,
    val updatedAtMillis: Long?,
)

class BookingRepository(
    private val api: ApiClient,
    private val dao: SportyCacheDao,
    private val authRepository: AuthRepository,
) {
    private fun requireToken(): String =
        authRepository.currentToken ?: throw ApiException(401, "Vui lòng đăng nhập để tiếp tục.")

    private fun ownerKey(): String = authRepository.ownerKey

    suspend fun getMyBookings(status: String? = null): BookingListSnapshot {
        val reqOwner = ownerKey()
        val tok = requireToken()
        return try {
            val querySuffix = if (!status.isNullOrBlank() && status != "all") "?status=$status" else ""
            val res = try {
                api.getJson("bookings/me$querySuffix", token = tok)
            } catch (e: ApiException) {
                if (e.code == 404) {
                    api.getJson("auth/bookings$querySuffix", token = tok)
                } else {
                    throw e
                }
            }
            val arr = res.getArrayOrNull("data") ?: JsonArray()
            val list = arr.mapNotNull { if (it.isJsonObject) JsonMappers.parseBookingTicket(it.asJsonObject) else null }
            val now = System.currentTimeMillis()
            if (reqOwner == ownerKey() && (status.isNullOrBlank() || status == "all")) {
                dao.upsertCache(
                    CacheEntryEntity(reqOwner, "bookings", "me_all", JsonMappers.gson.toJson(list), now),
                )
            }
            BookingListSnapshot(list, isFromCache = false, updatedAtMillis = now)
        } catch (err: ApiException) {
            if (!err.isNetworkError) throw err
            val cached = readCachedBookingsForOwner(reqOwner)
            if (cached != null) cached else throw err
        }
    }

    suspend fun getAllBookingsForAnalytics(): PaginatedBookingsResult {
        val reqOwner = ownerKey()
        val tok = requireToken()
        val limit = 100
        val maxPages = 20
        val all = LinkedHashMap<String, BookingTicket>()
        var totalReported: Int? = null
        var isComplete = false
        var useLegacyEndpoint = false

        return try {
            for (page in 1..maxPages) {
                val res = try {
                    val path = if (useLegacyEndpoint) {
                        "auth/bookings?page=$page&limit=$limit"
                    } else {
                        "bookings/me?page=$page&limit=$limit"
                    }
                    api.getJson(path, token = tok)
                } catch (e: ApiException) {
                    if (!useLegacyEndpoint && e.code == 404) {
                        useLegacyEndpoint = true
                        api.getJson("auth/bookings?page=$page&limit=$limit", token = tok)
                    } else {
                        throw e
                    }
                }
                if (reqOwner != ownerKey()) {
                    throw ApiException(409, "Tài khoản đã thay đổi trong lúc tải dữ liệu.")
                }

                val paginationObj = res.getObjectOrNull("pagination")
                val reported = paginationObj?.getIntOrNull("total") ?: res.getIntOrNull("total")
                if (reported != null && reported >= 0) totalReported = reported
                val totalPages = paginationObj?.getIntOrNull("totalPages")

                val arr = res.getArrayOrNull("data") ?: JsonArray()
                val pageItems = arr.mapNotNull {
                    if (it.isJsonObject) JsonMappers.parseBookingTicket(it.asJsonObject) else null
                }
                for (item in pageItems) {
                    val key = if (item.id > 0) "id:${item.id}" else "sig:${item.fieldId}|${item.date}|${item.startTime}|${item.bookingCode}"
                    all[key] = item
                }

                val reachedTotal = totalReported != null && all.size >= totalReported!!
                val reachedTotalPages = totalPages != null && page >= totalPages
                val shortPage = pageItems.size < limit && paginationObj == null
                if (pageItems.isEmpty() || reachedTotal || reachedTotalPages || shortPage) {
                    isComplete = true
                    break
                }
            }
            val list = all.values.toList()
            val now = System.currentTimeMillis()
            if (isComplete && reqOwner == ownerKey()) {
                dao.upsertCache(
                    CacheEntryEntity(reqOwner, "bookings", "me_all", JsonMappers.gson.toJson(list), now),
                )
            }
            PaginatedBookingsResult(
                bookings = list,
                totalReported = totalReported ?: list.size,
                isComplete = isComplete,
                isFromCache = false,
                updatedAtMillis = now,
            )
        } catch (err: ApiException) {
            if (!err.isNetworkError) throw err
            val cached = readCachedBookingsForOwner(reqOwner)
            if (cached != null) {
                PaginatedBookingsResult(
                    bookings = cached.bookings,
                    totalReported = null,
                    isComplete = false,
                    isFromCache = true,
                    updatedAtMillis = cached.updatedAtMillis,
                )
            } else {
                throw err
            }
        }
    }

    suspend fun readCachedBookings(): BookingListSnapshot? = readCachedBookingsForOwner(ownerKey())

    private suspend fun readCachedBookingsForOwner(targetOwner: String): BookingListSnapshot? {
        val entry = dao.getCacheEntry(targetOwner, "bookings", "me_all") ?: return null
        val type = object : TypeToken<List<BookingTicket>>() {}.type
        val list = runCatching {
            JsonMappers.gson.fromJson<List<BookingTicket>>(entry.jsonValue, type)
        }.getOrNull() ?: return null
        return BookingListSnapshot(list, isFromCache = true, updatedAtMillis = entry.updatedAt)
    }

    suspend fun getBookingDetail(bookingId: Int): BookingTicket {
        val tok = requireToken()
        val res = api.getJson("bookings/$bookingId", token = tok)
        val obj = res.getObjectOrNull("data") ?: res
        return JsonMappers.parseBookingTicket(obj)
    }

    suspend fun holdSlots(
        field: SportField,
        date: LocalDate,
        slots: List<String>,
        voucherCode: String? = null,
    ): HoldSession {
        val tok = requireToken()
        val userId = authRepository.currentUser?.id ?: 0
        val sortedSlots = slots.map { it.take(5) }.sorted()
        val body = JsonObject().apply {
            addProperty("fieldId", field.id)
            if (userId > 0) addProperty("userId", userId)
            addProperty("date", date.toString())
            add("slots", JsonMappers.gson.toJsonTree(sortedSlots))
            if (!voucherCode.isNullOrBlank()) {
                addProperty("voucherCode", voucherCode.trim().uppercase())
            }
        }
        val res = api.postJson("booking-holds/hold", body, token = tok)
        return JsonMappers.parseHoldSession(res, field.name, field.branchName)
    }

    suspend fun releaseHold(holdToken: String) {
        if (holdToken.isBlank()) return
        val tok = authRepository.currentToken
        runCatching {
            api.postJson(
                "booking-holds/release",
                JsonObject().apply { addProperty("holdToken", holdToken) },
                token = tok,
            )
        }
    }

    suspend fun getAvailablePromotions(branchId: Int? = null, sportType: String? = null): List<PromotionBanner> {
        val params = buildList {
            if (branchId != null && branchId > 0) add("branchId=$branchId")
            if (!sportType.isNullOrBlank()) add("sportType=${CatalogRepository.encodeQuery(sportType)}")
        }
        val path = if (params.isEmpty()) "promotions/available" else "promotions/available?${params.joinToString("&")}"
        val res = runCatching { api.getJson(path, token = authRepository.currentToken) }.getOrNull()
            ?: api.getJson("promotions", token = authRepository.currentToken)
        val arr = res.getArrayOrNull("data") ?: res.getArrayOrNull("promotions") ?: JsonArray()
        return arr.mapNotNull { if (it.isJsonObject) JsonMappers.parsePromotionBanner(it.asJsonObject) else null }
    }

    suspend fun validateVoucher(
        code: String,
        fieldId: Int,
        date: LocalDate,
        slots: List<String>,
        totalAmount: Long,
    ): VoucherPreview {
        val tok = requireToken()
        val normalized = code.trim().uppercase()
        val body = JsonObject().apply {
            addProperty("code", normalized)
            addProperty("voucherCode", normalized)
            addProperty("fieldId", fieldId)
            addProperty("date", date.toString())
            add("slots", JsonMappers.gson.toJsonTree(slots.map { it.take(5) }))
            addProperty("originalPrice", totalAmount)
            addProperty("price", totalAmount)
            addProperty("basePrice", totalAmount)
            addProperty("totalAmount", totalAmount)
        }
        val res = api.postJson("promotions/validate", body, token = tok)
        return JsonMappers.parseVoucherPreview(res, normalized)
    }

    suspend fun confirmBooking(
        field: SportField,
        date: LocalDate,
        slots: List<String>,
        hold: HoldSession?,
        voucherCode: String? = null,
        notes: String? = null,
    ): ConfirmResult {
        val tok = requireToken()
        val user = authRepository.currentUser
        val sortedSlots = slots.map { it.take(5) }.sorted()
        val body = JsonObject().apply {
            addProperty("fieldId", field.id)
            if (user != null && user.id > 0) addProperty("userId", user.id)
            addProperty("date", date.toString())
            add("slots", JsonMappers.gson.toJsonTree(sortedSlots))
            if (hold != null) {
                addProperty("holdToken", hold.holdToken)
                if (!hold.lockToken.isNullOrBlank()) addProperty("lockToken", hold.lockToken)
            }
            val effectiveVoucher = voucherCode?.takeIf { it.isNotBlank() } ?: hold?.appliedVoucherCode
            if (!effectiveVoucher.isNullOrBlank()) addProperty("voucherCode", effectiveVoucher)
            if (!user?.name.isNullOrBlank()) addProperty("customerName", user?.name)
            if (!user?.phone.isNullOrBlank()) addProperty("customerPhone", user?.phone)
            if (!notes.isNullOrBlank()) addProperty("notes", notes.trim())
        }
        val res = api.postJson("booking/confirm", body, token = tok)
        val bookingId = res.getIntOrNull("bookingId") ?: res.getObjectOrNull("booking")?.getIntOrNull("id") ?: 0
        val bookingCode = res.getStringOrNull("bookingCode") ?: res.getObjectOrNull("booking")?.getStringOrNull("booking_code") ?: ""
        val paid = res.getBooleanOrNull("paid") ?: false
        val finalPrice = (res.getDoubleOrNull("finalPrice") ?: res.getDoubleOrNull("finalLockedAmount") ?: (hold?.lockedPrice ?: 0L).toDouble()).toLong()
        return ConfirmResult(
            bookingId = bookingId,
            bookingCode = bookingCode,
            paid = paid,
            finalPrice = finalPrice,
            message = res.getStringOrNull("message") ?: "Đặt sân thành công!",
        )
    }

    suspend fun requestVietQr(bookingId: Int): VietQrInfo {
        val tok = requireToken()
        val res = api.postJson(
            "payment/request",
            JsonObject().apply { addProperty("bookingId", bookingId) },
            token = tok,
        )
        return JsonMappers.parseVietQr(res)
    }

    suspend fun getPaymentStatus(bookingId: Int): BookingTicket {
        val tok = requireToken()
        val res = api.getJson("bookings/$bookingId/payment-status", token = tok)
        val parsed = JsonMappers.parseBookingTicket(res)
        if (parsed.fieldName.isBlank() || parsed.fieldName == "Sân thể thao") {
            val detail = runCatching { getBookingDetail(bookingId) }.getOrNull()
            if (detail != null) {
                return parsed.copy(
                    fieldName = detail.fieldName.ifBlank { parsed.fieldName },
                    fieldType = detail.fieldType.ifBlank { parsed.fieldType },
                    branchName = detail.branchName.ifBlank { parsed.branchName },
                    branchAddress = detail.branchAddress.ifBlank { parsed.branchAddress },
                    branchLat = detail.branchLat ?: parsed.branchLat,
                    branchLng = detail.branchLng ?: parsed.branchLng,
                    bookingStatus = detail.bookingStatus.ifBlank { parsed.bookingStatus },
                    slots = if (detail.slots.isNotEmpty()) detail.slots else parsed.slots,
                )
            }
        }
        return parsed
    }

    suspend fun applyPromotionToBooking(bookingId: Int, code: String): JsonObject {
        val tok = requireToken()
        return api.postJson(
            "bookings/$bookingId/apply-promotion",
            JsonObject().apply { addProperty("code", code.trim().uppercase()) },
            token = tok,
        )
    }

    suspend fun removePromotionFromBooking(bookingId: Int): JsonObject {
        val tok = requireToken()
        return api.postJson("bookings/$bookingId/remove-promotion", JsonObject(), token = tok)
    }

    suspend fun cancelPendingBooking(bookingId: Int) {
        val tok = requireToken()
        api.postJson("payment/cancel-booking/$bookingId", JsonObject(), token = tok)
    }

    suspend fun getCheckInQr(bookingId: Int): CheckInQrInfo {
        val tok = requireToken()
        val res = api.getJson("check-ins/booking/$bookingId", token = tok)
        return JsonMappers.parseCheckInQr(res, bookingId)
    }

    suspend fun getNotifications(filter: String = "all"): Pair<List<NotificationItem>, Int> {
        val tok = requireToken()
        val res = api.getJson("notifications?filter=$filter&page=1&limit=30", token = tok)
        val arr = res.getArrayOrNull("data") ?: res.getArrayOrNull("notifications") ?: JsonArray()
        val list = arr.mapNotNull { if (it.isJsonObject) JsonMappers.parseNotification(it.asJsonObject) else null }
        val unread = res.getIntOrNull("unreadCount")
            ?: res.getIntOrNull("unread_count")
            ?: list.count { !it.isRead }
        return list to unread
    }

    suspend fun markNotificationRead(id: Int) {
        val tok = authRepository.currentToken ?: return
        runCatching { api.postJson("notifications/$id/read", JsonObject(), token = tok) }
    }

    suspend fun markAllNotificationsRead() {
        val tok = authRepository.currentToken ?: return
        runCatching { api.postJson("notifications/read-all", JsonObject(), token = tok) }
    }

    data class ConfirmResult(
        val bookingId: Int,
        val bookingCode: String,
        val paid: Boolean,
        val finalPrice: Long,
        val message: String,
    )
}
