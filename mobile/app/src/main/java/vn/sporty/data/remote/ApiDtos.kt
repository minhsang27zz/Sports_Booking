package vn.sporty.data.remote

import com.google.gson.Gson
import com.google.gson.GsonBuilder
import com.google.gson.JsonArray
import com.google.gson.JsonDeserializer
import com.google.gson.JsonElement
import com.google.gson.JsonObject
import com.google.gson.JsonPrimitive
import com.google.gson.JsonSerializer
import com.google.gson.reflect.TypeToken
import java.time.LocalDate
import vn.sporty.domain.model.AiOption
import vn.sporty.domain.model.AiProposal
import vn.sporty.domain.model.BookingTicket
import vn.sporty.domain.model.Branch
import vn.sporty.domain.model.CheckInQrInfo
import vn.sporty.domain.model.CustomerProfile
import vn.sporty.domain.model.HoldSession
import vn.sporty.domain.model.NotificationItem
import vn.sporty.domain.model.PromotionBanner
import vn.sporty.domain.model.ReviewItem
import vn.sporty.domain.model.SlotItem
import vn.sporty.domain.model.SportField
import vn.sporty.domain.model.VietQrInfo
import vn.sporty.domain.model.VoucherPreview
import vn.sporty.domain.model.endTimeOfSlot
import vn.sporty.domain.model.isSlotElapsed
import vn.sporty.domain.model.vnToday
import vn.sporty.domain.util.Formatters

class ApiException(
    val code: Int,
    override val message: String,
    val isNetworkError: Boolean = false,
) : Exception(message)

object JsonMappers {
    val gson: Gson = GsonBuilder()
        .registerTypeAdapter(
            LocalDate::class.java,
            JsonSerializer<LocalDate> { src, _, _ -> JsonPrimitive(src.toString()) },
        )
        .registerTypeAdapter(
            LocalDate::class.java,
            JsonDeserializer { json, _, _ ->
                when {
                    json == null || json.isJsonNull -> vnToday()
                    json.isJsonPrimitive -> runCatching { LocalDate.parse(json.asString.take(10)) }.getOrDefault(vnToday())
                    json.isJsonObject -> {
                        val o = json.asJsonObject
                        val y = o.getIntOrNull("year")
                        val m = o.getIntOrNull("month")
                        val d = o.getIntOrNull("day")
                        if (y != null && y > 1900 && m != null && d != null) {
                            runCatching { LocalDate.of(y, m, d) }.getOrDefault(vnToday())
                        } else {
                            vnToday()
                        }
                    }
                    else -> vnToday()
                }
            },
        )
        .create()

    private val clockHmRegex = Regex("(?:^|[^0-9:])([01]?\\d|2[0-3]):([0-5]\\d)")

    fun extractClockHm(raw: String?): String? {
        if (raw.isNullOrBlank()) return null
        val match = clockHmRegex.find(raw.trim()) ?: return null
        val h = match.groupValues[1].toIntOrNull() ?: return null
        val m = match.groupValues[2].toIntOrNull() ?: return null
        return "%02d:%02d".format(h, m)
    }

    private fun normalizeSlotLabel(raw: String): String {
        val matches = clockHmRegex.findAll(raw).toList()
        return when {
            matches.size >= 2 -> {
                val s = "%02d:%02d".format(matches[0].groupValues[1].toInt(), matches[0].groupValues[2].toInt())
                val e = "%02d:%02d".format(matches[1].groupValues[1].toInt(), matches[1].groupValues[2].toInt())
                "$s - $e"
            }
            matches.size == 1 -> "%02d:%02d".format(matches[0].groupValues[1].toInt(), matches[0].groupValues[2].toInt())
            else -> raw.trim()
        }
    }

    fun extractErrorMessage(raw: String?, fallback: String): String {
        if (raw.isNullOrBlank()) return fallback
        return runCatching {
            val obj = gson.fromJson(raw, JsonObject::class.java)
            val detail = obj.get("detail")
            val detailMsg = when {
                detail == null || detail.isJsonNull -> null
                detail.isJsonObject -> detail.asJsonObject.getStringOrNull("message")
                detail.isJsonPrimitive -> detail.asString
                else -> null
            }
            detailMsg
                ?: obj.getStringOrNull("message")
                ?: obj.getStringOrNull("error")
                ?: fallback
        }.getOrDefault(fallback)
    }

    fun parseProfile(obj: JsonObject): CustomerProfile {
        val id = obj.getIntOrNull("id") ?: obj.getIntOrNull("user_id") ?: obj.getIntOrNull("userId") ?: 0
        val roleId = obj.getIntOrNull("role_id") ?: obj.getIntOrNull("roleId") ?: when (obj.getStringOrNull("role")?.lowercase()) {
            "admin" -> 1
            "staff" -> 2
            else -> 3
        }
        val role = obj.getStringOrNull("role") ?: obj.getStringOrNull("role_name")?.lowercase() ?: when (roleId) {
            1 -> "admin"
            2 -> "staff"
            else -> "user"
        }
        val name = obj.getStringOrNull("full_name")
            ?: obj.getStringOrNull("fullname")
            ?: obj.getStringOrNull("name")
            ?: obj.getStringOrNull("username")
            ?: "Khách hàng"
        val rawFav = obj.get("favorite_sports") ?: obj.get("favoriteSports")
        val favList = parseStringArrayOrCsv(rawFav)
        return CustomerProfile(
            id = id,
            username = obj.getStringOrNull("username") ?: "",
            name = name,
            email = obj.getStringOrNull("email") ?: "",
            phone = obj.getStringOrNull("phone") ?: "",
            avatar = obj.getStringOrNull("avatar"),
            role = role,
            roleId = roleId,
            favoriteSports = favList,
            preferredBranchId = obj.getIntOrNull("preferred_branch_id") ?: obj.getIntOrNull("preferredBranchId"),
            loyaltyPoints = obj.getIntOrNull("loyalty_points") ?: 0,
            loyaltyTier = obj.getStringOrNull("loyalty_tier") ?: "BRONZE",
            referralCode = obj.getStringOrNull("referral_code") ?: "",
        )
    }

    fun parseBranch(obj: JsonObject): Branch = Branch(
        id = obj.getIntOrNull("id") ?: 0,
        name = obj.getStringOrNull("name") ?: "Chi nhánh SPORTY",
        address = obj.getStringOrNull("address") ?: "",
        phone = obj.getStringOrNull("phone") ?: "",
        lat = obj.getDoubleOrNull("lat"),
        lng = obj.getDoubleOrNull("lng"),
        status = obj.getStringOrNull("status") ?: "active",
    )

    fun parseField(obj: JsonObject, branchesById: Map<Int, Branch> = emptyMap()): SportField {
        val branchId = obj.getIntOrNull("branch_id") ?: obj.getIntOrNull("branchId")
        val branch = branchId?.let { branchesById[it] }
        val rawImg = obj.getStringOrNull("image_url") ?: obj.getStringOrNull("image")
        val pricePerHour = (obj.getDoubleOrNull("price_per_hour") ?: obj.getDoubleOrNull("price") ?: 180000.0).toLong()
        return SportField(
            id = obj.getIntOrNull("id") ?: 0,
            branchId = branchId,
            name = obj.getStringOrNull("name") ?: "Sân thể thao",
            sportType = obj.getStringOrNull("type") ?: obj.getStringOrNull("sport_type") ?: "Bóng Đá",
            pricePerHour = pricePerHour,
            imageUrl = Formatters.resolveAssetUrl(rawImg),
            status = obj.getStringOrNull("status") ?: "active",
            description = obj.getStringOrNull("description") ?: "",
            branchName = obj.getStringOrNull("branch_name") ?: branch?.name ?: "Chi nhánh SPORTY",
            branchAddress = obj.getStringOrNull("address") ?: branch?.address ?: "",
            branchLat = obj.getDoubleOrNull("branch_lat") ?: branch?.lat,
            branchLng = obj.getDoubleOrNull("branch_lng") ?: branch?.lng,
            rating = obj.getDoubleOrNull("rating"),
            reviewCount = obj.getIntOrNull("review_count") ?: 0,
        )
    }

    fun parseSlotItems(bookedPayload: JsonObject?, slotPricesPayload: JsonObject?, date: LocalDate, fallbackBasePrice: Long): List<SlotItem> {
        val standardHours = (6..22).map { "%02d:00".format(it) }
        val heldSet = bookedPayload?.getStringList("heldSlots")?.map { it.take(5) }?.toSet() ?: emptySet()
        val bookedSet = bookedPayload?.getStringList("bookedSlots")?.map { it.take(5) }?.toSet() ?: emptySet()
        val tournamentMap = bookedPayload?.getObjectOrNull("tournamentBlockedSlots")
        val priceMap = mutableMapOf<String, JsonObject>()
        bookedPayload?.getObjectOrNull("slotPriceMap")?.entrySet()?.forEach { (k, v) ->
            if (v.isJsonObject) priceMap[k.take(5)] = v.asJsonObject
        }
        slotPricesPayload?.getObjectOrNull("slotMap")?.entrySet()?.forEach { (k, v) ->
            if (v.isJsonObject) priceMap[k.take(5)] = v.asJsonObject
        }
        slotPricesPayload?.getArrayOrNull("slots")?.forEach { el ->
            if (el.isJsonObject) {
                val o = el.asJsonObject
                val hour = (o.getStringOrNull("startTime") ?: o.getStringOrNull("start_time") ?: "").take(5)
                if (hour.isNotBlank()) priceMap[hour] = o
            }
        }

        return standardHours.map { start ->
            val pObj = priceMap[start]
            val end = pObj?.getStringOrNull("endTime")?.take(5)?.ifBlank { null } ?: endTimeOfSlot(start)
            val base = (pObj?.getDoubleOrNull("basePrice") ?: pObj?.getDoubleOrNull("base_price") ?: fallbackBasePrice.toDouble()).toLong()
            val eff = (pObj?.getDoubleOrNull("effectivePrice") ?: pObj?.getDoubleOrNull("effective_price") ?: pObj?.getDoubleOrNull("appliedPrice") ?: base.toDouble()).toLong()
            val pct = pObj?.getIntOrNull("changePercent") ?: if (base > 0) (((eff - base).toDouble() / base) * 100).toInt() else 0
            val isDyn = pObj?.getBooleanOrNull("isDynamicPrice") ?: (eff != base)
            val tObj = tournamentMap?.getObjectOrNull(start)
            val isTourn = (pObj?.getBooleanOrNull("isTournamentBlocked") == true) || tObj != null
            val tTitle = pObj?.getStringOrNull("tournamentTitle") ?: tObj?.getStringOrNull("title")
            val isHeld = start in heldSet
            val isBooked = !isHeld && !isTourn && (start in bookedSet)
            SlotItem(
                startTime = start,
                endTime = end,
                basePrice = base,
                effectivePrice = eff,
                changePercent = pct,
                isDynamicPrice = isDyn,
                isBooked = isBooked,
                isHeld = isHeld,
                isTournamentBlocked = isTourn,
                tournamentTitle = tTitle,
                isElapsed = isSlotElapsed(date, start),
            )
        }
    }

    fun parseHoldSession(obj: JsonObject, fieldName: String, branchName: String): HoldSession {
        val slots = obj.getStringList("slots").ifEmpty {
            listOfNotNull(obj.getStringOrNull("startTime")?.take(5))
        }
        val dateStr = obj.getStringOrNull("date")?.take(10) ?: vnToday().toString()
        val locked = (obj.getDoubleOrNull("lockedPrice") ?: obj.getDoubleOrNull("finalLockedAmount") ?: 0.0).toLong()
        return HoldSession(
            holdToken = obj.getStringOrNull("holdToken") ?: obj.getStringOrNull("hold_token") ?: "",
            lockToken = obj.getStringOrNull("lockToken") ?: obj.getStringOrNull("lock_token"),
            fieldId = obj.getIntOrNull("fieldId") ?: 0,
            fieldName = fieldName,
            branchName = branchName,
            date = runCatching { LocalDate.parse(dateStr) }.getOrDefault(vnToday()),
            slots = slots,
            expiresAt = obj.getStringOrNull("expiresAt") ?: "",
            baseTotalPrice = (obj.getDoubleOrNull("baseTotalPrice") ?: locked.toDouble()).toLong(),
            dynamicTotalPrice = (obj.getDoubleOrNull("dynamicTotalPrice") ?: locked.toDouble()).toLong(),
            voucherDiscountAmount = (obj.getDoubleOrNull("voucherDiscountAmount") ?: 0.0).toLong(),
            lockedPrice = locked,
            floorClamped = obj.getBooleanOrNull("floorClamped") ?: false,
            appliedVoucherCode = obj.getStringOrNull("appliedVoucherCode"),
            appliedCampaignCode = obj.getStringOrNull("appliedCampaignCode"),
            bonusPerks = parseStringArrayOrCsv(obj.get("bonusPerks") ?: obj.get("bonus_perks_json")),
        )
    }

    fun parseVoucherPreview(obj: JsonObject, fallbackCode: String): VoucherPreview {
        val code = obj.getStringOrNull("appliedVoucherCode") ?: obj.getStringOrNull("code") ?: obj.getStringOrNull("voucherCode") ?: fallbackCode
        return VoucherPreview(
            code = code,
            valid = obj.getBooleanOrNull("valid") ?: obj.getBooleanOrNull("success") ?: false,
            title = obj.getStringOrNull("campaignTitle") ?: obj.getStringOrNull("title") ?: obj.getStringOrNull("description") ?: code,
            discountPercent = obj.getDoubleOrNull("discountPercent") ?: obj.getDoubleOrNull("discount_percent") ?: obj.getDoubleOrNull("discountPercentage") ?: 0.0,
            discountAmount = (obj.getDoubleOrNull("voucherDiscountAmount") ?: obj.getDoubleOrNull("discountAmount") ?: 0.0).toLong(),
            finalPrice = (obj.getDoubleOrNull("finalPrice") ?: obj.getDoubleOrNull("final_price") ?: obj.getDoubleOrNull("lockedPrice") ?: 0.0).toLong(),
            floorClamped = obj.getBooleanOrNull("floorClamped") ?: false,
            bonusPerks = parseStringArrayOrCsv(obj.get("bonusPerks") ?: obj.get("bonus_perks_json")),
            message = obj.getStringOrNull("message") ?: "",
        )
    }

    fun parseBookingTicket(obj: JsonObject): BookingTicket {
        val dateRaw = (obj.getStringOrNull("booking_date") ?: obj.getStringOrNull("date") ?: "").take(10)
        val parsedDate = runCatching { LocalDate.parse(dateRaw) }.getOrDefault(vnToday())
        val start = extractClockHm(obj.getStringOrNull("start_time") ?: obj.getStringOrNull("startTime")) ?: "08:00"
        val end = extractClockHm(obj.getStringOrNull("end_time") ?: obj.getStringOrNull("endTime")) ?: endTimeOfSlot(start)
        val rawSlots = parseStringArrayOrCsv(obj.get("slots")).map { normalizeSlotLabel(it) }
        val itemSlots = obj.getArrayOrNull("items")?.mapNotNull { el ->
            if (!el.isJsonObject) null else {
                val itObj = el.asJsonObject
                val st = extractClockHm(itObj.getStringOrNull("startTime") ?: itObj.getStringOrNull("start_time")) ?: ""
                val et = extractClockHm(itObj.getStringOrNull("endTime") ?: itObj.getStringOrNull("end_time")) ?: endTimeOfSlot(st)
                if (st.isBlank()) null else "$st - $et"
            }
        } ?: emptyList()
        val timeSlotsCsv = obj.getStringOrNull("time_slots") ?: obj.getStringOrNull("timeSlots")
        val slots = when {
            rawSlots.isNotEmpty() -> rawSlots
            itemSlots.isNotEmpty() -> itemSlots
            !timeSlotsCsv.isNullOrBlank() -> timeSlotsCsv.split(",").map { normalizeSlotLabel(it) }.filter { it.isNotBlank() }
            else -> listOf("$start - $end")
        }
        val total = (obj.getDoubleOrNull("total_price") ?: obj.getDoubleOrNull("totalPrice") ?: obj.getDoubleOrNull("finalPrice") ?: 0.0).toLong()
        val orig = (obj.getDoubleOrNull("original_price") ?: total.toDouble()).toLong()
        val disc = (obj.getDoubleOrNull("discount_amount") ?: obj.getDoubleOrNull("voucher_discount_amount") ?: 0.0).toLong()
        val rawImg = obj.getStringOrNull("field_image_url") ?: obj.getStringOrNull("image_url")
        val isChecked = (obj.getBooleanOrNull("is_checked_in") == true) ||
            (obj.getIntOrNull("checkin_is_used") == 1) ||
            (obj.getStringOrNull("checkin_status").equals("checked_in", ignoreCase = true))

        return BookingTicket(
            id = obj.getIntOrNull("id") ?: obj.getIntOrNull("bookingId") ?: 0,
            bookingCode = obj.getStringOrNull("booking_code") ?: obj.getStringOrNull("bookingCode") ?: "",
            userId = obj.getIntOrNull("user_id") ?: obj.getIntOrNull("userId") ?: 0,
            fieldId = obj.getIntOrNull("field_id") ?: obj.getIntOrNull("fieldId") ?: 0,
            fieldName = obj.getStringOrNull("fieldName") ?: obj.getStringOrNull("field_name") ?: "Sân thể thao",
            fieldType = obj.getStringOrNull("field_type") ?: obj.getStringOrNull("sport_type") ?: "",
            fieldImageUrl = Formatters.resolveAssetUrl(rawImg),
            branchId = obj.getIntOrNull("branch_id") ?: obj.getIntOrNull("branchId"),
            branchName = obj.getStringOrNull("branch_name") ?: obj.getStringOrNull("branchName") ?: "",
            branchAddress = obj.getStringOrNull("branch_address") ?: obj.getStringOrNull("address") ?: "",
            branchLat = obj.getDoubleOrNull("branch_lat"),
            branchLng = obj.getDoubleOrNull("branch_lng"),
            date = parsedDate,
            startTime = start,
            endTime = end,
            slots = slots,
            totalHours = obj.getIntOrNull("total_hours") ?: slots.size.coerceAtLeast(1),
            originalPrice = orig,
            discountAmount = disc,
            totalPrice = total,
            bookingStatus = obj.getStringOrNull("booking_status") ?: obj.getStringOrNull("status") ?: "Chờ thanh toán",
            rawStatus = obj.getStringOrNull("raw_status") ?: obj.getStringOrNull("status") ?: "pending",
            paymentStatus = obj.getStringOrNull("payment_status") ?: obj.getStringOrNull("paymentStatus") ?: "pending_payment",
            paymentMethod = obj.getStringOrNull("payment_method") ?: "QR_BANKING",
            paidAt = obj.getStringOrNull("paid_at"),
            appliedVoucherCode = obj.getStringOrNull("applied_voucher_code") ?: obj.getStringOrNull("promo_code"),
            appliedCampaignCode = obj.getStringOrNull("applied_campaign_code"),
            bonusPerks = parseStringArrayOrCsv(obj.get("bonusPerks") ?: obj.get("bonus_perks_json")),
            notes = obj.getStringOrNull("notes") ?: "",
            isPriceLocked = obj.getBooleanOrNull("is_price_locked") ?: obj.getBooleanOrNull("isPriceLocked") ?: false,
            checkinStatus = obj.getStringOrNull("checkin_status"),
            isCheckedIn = isChecked,
            checkinTime = obj.getStringOrNull("checkin_time"),
            createdAt = obj.getStringOrNull("created_at"),
        )
    }

    fun parseVietQr(obj: JsonObject): VietQrInfo = VietQrInfo(
        bookingId = obj.getIntOrNull("bookingId") ?: 0,
        bookingCode = obj.getStringOrNull("bookingCode") ?: "",
        amount = (obj.getDoubleOrNull("amount") ?: 0.0).toLong(),
        qrUrl = obj.getStringOrNull("qrUrl") ?: "",
        bank = obj.getStringOrNull("bank") ?: obj.getStringOrNull("bankCode") ?: "",
        accountNo = obj.getStringOrNull("accountNo") ?: obj.getStringOrNull("accountNumber") ?: "",
        accountName = obj.getStringOrNull("accountName") ?: "",
        paymentId = obj.getIntOrNull("paymentId"),
    )

    fun parseCheckInQr(obj: JsonObject, fallbackBookingId: Int): CheckInQrInfo {
        val dataObj = obj.getObjectOrNull("data") ?: obj.getObjectOrNull("checkIn")
        val bookingObj = obj.getObjectOrNull("booking")
        val token = dataObj?.getStringOrNull("qr_checkin_token")
            ?: obj.getStringOrNull("token")
            ?: obj.getStringOrNull("qr_checkin_token")
            ?: ""
        val payload = obj.getStringOrNull("qrPayload")
            ?: dataObj?.getStringOrNull("qrPayload")
            ?: if (token.isNotBlank()) "SPORTY-CHECKIN:$token" else ""
        val start = extractClockHm(dataObj?.getStringOrNull("start_time")) ?: ""
        val end = extractClockHm(dataObj?.getStringOrNull("end_time")) ?: ""
        val timeRange = bookingObj?.getStringOrNull("time")
            ?: if (start.isNotBlank()) "$start - $end" else ""
        return CheckInQrInfo(
            bookingId = bookingObj?.getIntOrNull("bookingId") ?: dataObj?.getIntOrNull("booking_id") ?: fallbackBookingId,
            bookingCode = bookingObj?.getStringOrNull("bookingCode") ?: dataObj?.getStringOrNull("booking_code") ?: "",
            token = token,
            qrPayload = payload,
            appliedCampaignCode = dataObj?.getStringOrNull("appliedCampaignCode")
                ?: dataObj?.getStringOrNull("applied_campaign_code")
                ?: obj.getStringOrNull("appliedCampaignCode"),
            bonusPerks = parseStringArrayOrCsv(
                dataObj?.get("bonusPerks") ?: obj.get("bonusPerks") ?: dataObj?.get("bonus_perks_json"),
            ),
            isUsed = (dataObj?.getBooleanOrNull("is_used") == true) ||
                (dataObj?.getIntOrNull("is_used") == 1) ||
                (dataObj?.getStringOrNull("status").equals("checked_in", ignoreCase = true)),
            perksDelivered = dataObj?.getBooleanOrNull("perksDelivered")
                ?: dataObj?.getBooleanOrNull("perks_delivered")
                ?: false,
            checkinTime = dataObj?.getStringOrNull("checkin_time"),
            fieldName = bookingObj?.getStringOrNull("fieldName") ?: dataObj?.getStringOrNull("field_name") ?: "",
            branchName = dataObj?.getStringOrNull("branch_name") ?: "",
            date = bookingObj?.getStringOrNull("date") ?: dataObj?.getStringOrNull("booking_date")?.take(10) ?: "",
            time = timeRange,
        )
    }

    fun parsePromotionBanner(obj: JsonObject): PromotionBanner {
        val rawPoster = obj.getStringOrNull("posterImageUrl") ?: obj.getStringOrNull("poster_image_url")
        val rawWide = obj.getStringOrNull("bannerWideUrl") ?: obj.getStringOrNull("banner_wide_url")
        return PromotionBanner(
            id = obj.getIntOrNull("promotionId") ?: obj.getIntOrNull("id") ?: 0,
            campaignCode = obj.getStringOrNull("campaignCode") ?: obj.getStringOrNull("campaign_code"),
            title = obj.getStringOrNull("campaignTitle")
                ?: obj.getStringOrNull("campaign_title")
                ?: obj.getStringOrNull("title")
                ?: "Ưu đãi SPORTY",
            headline = obj.getStringOrNull("bannerHeadline")
                ?: obj.getStringOrNull("headline")
                ?: obj.getStringOrNull("homepageBannerHeadline")
                ?: obj.getStringOrNull("description")
                ?: "",
            description = obj.getStringOrNull("description") ?: "",
            voucherCode = obj.getStringOrNull("voucherCode") ?: obj.getStringOrNull("voucher_code") ?: obj.getStringOrNull("code"),
            discountPercent = (obj.getDoubleOrNull("discountPercent") ?: obj.getDoubleOrNull("discount_percent") ?: 0.0).toInt(),
            branchId = obj.getIntOrNull("branchId") ?: obj.getIntOrNull("branch_id"),
            branchName = obj.getStringOrNull("branchName") ?: obj.getStringOrNull("branch_name"),
            sportType = obj.getStringOrNull("sportType") ?: obj.getStringOrNull("sport_type"),
            posterImageUrl = Formatters.resolveAssetUrl(rawPoster),
            bannerWideUrl = Formatters.resolveAssetUrl(rawWide),
            ctaLabel = obj.getStringOrNull("ctaLabel") ?: obj.getStringOrNull("cta_label"),
            endAt = obj.getStringOrNull("endAt") ?: obj.getStringOrNull("end_at"),
            displayStatus = obj.getStringOrNull("displayStatus") ?: obj.getStringOrNull("display_status") ?: "ACTIVE",
        )
    }

    fun parseReview(obj: JsonObject): ReviewItem = ReviewItem(
        id = obj.getIntOrNull("id") ?: 0,
        userId = obj.getIntOrNull("user_id") ?: 0,
        fieldId = obj.getIntOrNull("field_id") ?: 0,
        authorName = obj.getStringOrNull("author_name") ?: obj.getStringOrNull("username") ?: "Người chơi SPORTY",
        rating = obj.getIntOrNull("rating") ?: 5,
        comment = obj.getStringOrNull("comment") ?: "",
        createdAt = obj.getStringOrNull("created_at"),
    )

    fun parseNotification(obj: JsonObject): NotificationItem = NotificationItem(
        id = obj.getIntOrNull("id") ?: 0,
        type = obj.getStringOrNull("notification_type") ?: obj.getStringOrNull("notificationType") ?: "GENERAL",
        title = obj.getStringOrNull("title") ?: "Thông báo SPORTY",
        message = obj.getStringOrNull("message") ?: "",
        actionUrl = obj.getStringOrNull("action_url") ?: obj.getStringOrNull("actionUrl"),
        isRead = (obj.getBooleanOrNull("is_read") == true) ||
            (obj.getBooleanOrNull("isRead") == true) ||
            (obj.getIntOrNull("is_read") == 1),
        createdAt = obj.getStringOrNull("created_at") ?: obj.getStringOrNull("createdAt"),
    )

    fun parseAiProposal(obj: JsonObject?): AiProposal? {
        if (obj == null) return null
        val fieldId = obj.getIntOrNull("fieldId") ?: obj.getIntOrNull("field_id") ?: return null
        return AiProposal(
            id = obj.getStringOrNull("id") ?: obj.getStringOrNull("proposalId") ?: "",
            fieldId = fieldId,
            fieldName = obj.getStringOrNull("fieldName") ?: obj.getStringOrNull("field_name") ?: "Sân #$fieldId",
            branchName = obj.getStringOrNull("branchName") ?: obj.getStringOrNull("branch_name") ?: "",
            date = (obj.getStringOrNull("date") ?: "").take(10),
            startTime = (obj.getStringOrNull("startTime") ?: obj.getStringOrNull("start_time") ?: "").take(5),
            endTime = (obj.getStringOrNull("endTime") ?: obj.getStringOrNull("end_time") ?: "").take(5),
            total = (obj.getDoubleOrNull("total") ?: obj.getDoubleOrNull("lockedPrice") ?: 0.0).toLong(),
            baseTotal = (obj.getDoubleOrNull("base_total") ?: obj.getDoubleOrNull("baseTotal") ?: 0.0).toLong(),
            discountPercent = (obj.getDoubleOrNull("discount_percent") ?: 0.0).toInt(),
            expiresEpochSec = obj.getLongOrNull("expires") ?: 0L,
            voucherCode = obj.getStringOrNull("voucherCode") ?: obj.getStringOrNull("voucher_code"),
            bonusPerks = parseStringArrayOrCsv(obj.get("bonusPerks")),
        )
    }

    fun parseAiOption(obj: JsonObject): AiOption = AiOption(
        fieldId = obj.getIntOrNull("fieldId") ?: obj.getIntOrNull("field_id") ?: 0,
        fieldName = obj.getStringOrNull("fieldName") ?: obj.getStringOrNull("field_name") ?: "Sân thể thao",
        branchName = obj.getStringOrNull("branchName") ?: obj.getStringOrNull("branch_name") ?: "",
        date = (obj.getStringOrNull("date") ?: "").take(10),
        startTime = (obj.getStringOrNull("startTime") ?: obj.getStringOrNull("start_time") ?: "").take(5),
        endTime = (obj.getStringOrNull("endTime") ?: obj.getStringOrNull("end_time") ?: "").take(5),
        total = (obj.getDoubleOrNull("total") ?: obj.getDoubleOrNull("price") ?: 0.0).toLong(),
        availableCount = obj.getIntOrNull("availableCount") ?: obj.getIntOrNull("available_count") ?: 0,
        rating = obj.getDoubleOrNull("rating"),
        reviewCount = obj.getIntOrNull("review_count") ?: 0,
    )

    fun parseStringArrayOrCsv(el: JsonElement?): List<String> {
        if (el == null || el.isJsonNull) return emptyList()
        if (el.isJsonArray) {
            return el.asJsonArray.mapNotNull { item ->
                if (item.isJsonNull) null else item.asString.trim().takeIf { it.isNotEmpty() }
            }
        }
        val raw = runCatching { el.asString.trim() }.getOrDefault("")
        if (raw.isEmpty()) return emptyList()
        if (raw.startsWith("[")) {
            val listType = object : TypeToken<List<String>>() {}.type
            val parsed = runCatching { gson.fromJson<List<String>>(raw, listType) }.getOrNull()
            if (parsed != null) return parsed.map { it.trim() }.filter { it.isNotEmpty() }
        }
        return raw.split(",", ";", "|").map { it.trim() }.filter { it.isNotEmpty() }
    }
}

fun JsonObject.getObjectOrNull(key: String): JsonObject? {
    val el = get(key) ?: return null
    if (el.isJsonNull || !el.isJsonObject) return null
    return el.asJsonObject
}

fun JsonObject.getArrayOrNull(key: String): JsonArray? {
    val el = get(key) ?: return null
    if (el.isJsonNull || !el.isJsonArray) return null
    return el.asJsonArray
}

fun JsonObject.getStringOrNull(key: String): String? {
    val el = get(key) ?: return null
    if (el.isJsonNull) return null
    return runCatching { el.asString }.getOrNull()
}

fun JsonObject.getIntOrNull(key: String): Int? {
    val el = get(key) ?: return null
    if (el.isJsonNull) return null
    return runCatching { el.asNumber.toInt() }.getOrNull()
}

fun JsonObject.getLongOrNull(key: String): Long? {
    val el = get(key) ?: return null
    if (el.isJsonNull) return null
    return runCatching { el.asNumber.toLong() }.getOrNull()
}

fun JsonObject.getDoubleOrNull(key: String): Double? {
    val el = get(key) ?: return null
    if (el.isJsonNull) return null
    return runCatching { el.asNumber.toDouble() }.getOrNull()
}

fun JsonObject.getBooleanOrNull(key: String): Boolean? {
    val el = get(key) ?: return null
    if (el.isJsonNull) return null
    return runCatching {
        when {
            el.asJsonPrimitive.isBoolean -> el.asBoolean
            el.asJsonPrimitive.isNumber -> el.asInt != 0
            el.asJsonPrimitive.isString -> el.asString.equals("true", ignoreCase = true) || el.asString == "1"
            else -> null
        }
    }.getOrNull()
}

fun JsonObject.getStringList(key: String): List<String> {
    val el = get(key) ?: return emptyList()
    return JsonMappers.parseStringArrayOrCsv(el)
}
