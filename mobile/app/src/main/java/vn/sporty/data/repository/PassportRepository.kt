package vn.sporty.data.repository

import com.google.gson.JsonArray
import com.google.gson.JsonElement
import com.google.gson.JsonObject
import java.time.Instant
import java.time.LocalDate
import java.time.LocalDateTime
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
import vn.sporty.domain.model.CourtCreditItem
import vn.sporty.domain.model.LoyaltyPointTransaction
import vn.sporty.domain.model.LoyaltySummary
import vn.sporty.domain.model.MonthlyChallengeSummary
import vn.sporty.domain.model.PassportSnapshot
import vn.sporty.domain.model.PersonalVoucherItem
import vn.sporty.domain.model.PublicPromotionItem
import vn.sporty.domain.model.VN_ZONE
import vn.sporty.domain.model.VoucherFilter

class PassportRepository(
    private val api: ApiClient,
    private val dao: SportyCacheDao,
    private val authRepository: AuthRepository,
) {
    private fun ownerKey(): String = authRepository.ownerKey

    suspend fun loadPassport(allowWalletCall: Boolean = true): PassportSnapshot {
        val reqOwner = ownerKey()
        val token = authRepository.currentToken
            ?: throw ApiException(401, "Vui lòng đăng nhập để xem Thẻ thành viên và Ví ưu đãi.")

        var loyalty: LoyaltySummary? = null
        var loyaltyError: Throwable? = null
        try {
            val loyaltyRes = api.getJson("users/me/loyalty", token = token)
            if (reqOwner != ownerKey()) throw ApiException(409, "Tài khoản đã thay đổi.")
            loyalty = PassportJsonParser.parseLoyaltyResponse(loyaltyRes)
        } catch (err: Throwable) {
            loyaltyError = err
        }

        var credits = emptyList<CourtCreditItem>()
        var personalVouchers = emptyList<PersonalVoucherItem>()
        var challenge: MonthlyChallengeSummary? = null
        var walletAvailable = false
        var walletNotice: String? = null

        if (allowWalletCall) {
            try {
                val walletRes = api.getJson("wallet/me", token = token)
                if (reqOwner != ownerKey()) throw ApiException(409, "Tài khoản đã thay đổi.")
                val walletParsed = PassportJsonParser.parseSanitizedWalletResponse(walletRes)
                credits = walletParsed.credits
                personalVouchers = walletParsed.personalVouchers
                challenge = walletParsed.challenge
                if (loyalty == null && walletParsed.fallbackLoyalty != null) {
                    loyalty = walletParsed.fallbackLoyalty
                }
                walletAvailable = true
            } catch (err: Throwable) {
                if (err is ApiException && err.code == 401) throw err
                walletAvailable = false
                walletNotice = "Ví ưu đãi cá nhân tạm thời chưa tải được; thông tin Thẻ thành viên và ưu đãi công khai vẫn hiển thị."
            }
        } else {
            walletNotice = "Chế độ chỉ đọc thẻ thành viên."
        }

        val publicPromotions = runCatching {
            val promoRes = api.getJson("promotions/available", token = token)
            PassportJsonParser.parsePublicPromotions(promoRes)
        }.getOrElse { emptyList() }

        if (loyalty == null && !walletAvailable) {
            val cached = readCachedPassport(reqOwner)
            if (cached != null) return cached
            val apiErr = loyaltyError as? ApiException
            throw apiErr ?: ApiException(500, loyaltyError?.message ?: "Không thể tải SPORTY Passport.")
        }

        val now = System.currentTimeMillis()
        val snapshot = PassportSnapshot(
            loyalty = loyalty,
            credits = credits,
            personalVouchers = personalVouchers,
            publicPromotions = publicPromotions,
            challenge = challenge,
            walletAvailable = walletAvailable,
            walletNotice = walletNotice,
            fetchedAtMillis = now,
        )
        if (reqOwner == ownerKey()) {
            runCatching {
                dao.upsertCache(
                    CacheEntryEntity(reqOwner, "passport", "sanitized_v1", JsonMappers.gson.toJson(snapshot), now),
                )
            }
        }
        return snapshot
    }

    suspend fun readCachedPassport(targetOwner: String = ownerKey()): PassportSnapshot? {
        val entry = dao.getCacheEntry(targetOwner, "passport", "sanitized_v1") ?: return null
        return runCatching {
            JsonMappers.gson.fromJson(entry.jsonValue, PassportSnapshot::class.java)
        }.getOrNull()
    }
}

object PassportJsonParser {
    private val defaultVerifiableNote = listOf(
        "Tích điểm thành viên khi hoàn thành đặt sân hoặc đánh giá hợp lệ.",
        "Ngưỡng hạng thực tế theo hệ thống SPORTY (BRONZE 0 • SILVER 300 • GOLD 1000 • PRO 2500).",
    )

    data class SanitizedWalletParts(
        val credits: List<CourtCreditItem>,
        val personalVouchers: List<PersonalVoucherItem>,
        val challenge: MonthlyChallengeSummary?,
        val fallbackLoyalty: LoyaltySummary?,
    )

    fun parseLoyaltyResponse(res: JsonObject): LoyaltySummary {
        val data = res.getObjectOrNull("data") ?: res
        return parseLoyaltyObject(data)
    }

    private fun parseLoyaltyObject(data: JsonObject): LoyaltySummary {
        val tier = (data.getStringOrNull("loyalty_tier") ?: data.getStringOrNull("loyaltyTier") ?: "BRONZE").uppercase()
        val rawBenefits = parseStrings(data.get("benefits") ?: data.get("tier_benefits"))
        val txArr = data.getArrayOrNull("transactions") ?: JsonArray()
        val transactions = txArr.mapNotNull { el ->
            if (!el.isJsonObject) null else {
                val o = el.asJsonObject
                LoyaltyPointTransaction(
                    id = o.getIntOrNull("id") ?: 0,
                    pointsDelta = o.getIntOrNull("points_delta") ?: o.getIntOrNull("pointsDelta") ?: 0,
                    reasonType = o.getStringOrNull("reason_type") ?: o.getStringOrNull("reasonType") ?: "",
                    description = o.getStringOrNull("description") ?: "",
                    balanceAfter = o.getIntOrNull("balance_after") ?: o.getIntOrNull("balanceAfter"),
                    tierAfter = o.getStringOrNull("tier_after") ?: o.getStringOrNull("tierAfter"),
                    createdAt = o.getStringOrNull("created_at") ?: o.getStringOrNull("createdAt"),
                )
            }
        }
        return LoyaltySummary(
            userId = data.getIntOrNull("user_id") ?: data.getIntOrNull("userId") ?: 0,
            points = data.getIntOrNull("loyalty_points") ?: data.getIntOrNull("loyaltyPoints") ?: 0,
            tier = tier,
            nextTier = (data.getStringOrNull("next_tier") ?: data.getStringOrNull("nextTier"))?.takeIf { it.isNotBlank() },
            nextTierThreshold = data.getIntOrNull("next_tier_threshold") ?: data.getIntOrNull("nextTierThreshold"),
            pointsToNextTier = data.getIntOrNull("points_to_next_tier") ?: data.getIntOrNull("pointsToNextTier"),
            referralCode = data.getStringOrNull("referral_code") ?: data.getStringOrNull("referralCode") ?: "",
            referredByCode = data.getStringOrNull("referred_by_code") ?: data.getStringOrNull("referredByCode"),
            favoriteSports = parseStrings(data.get("favorite_sports_list") ?: data.get("favoriteSportsList")),
            preferredBranchId = data.getIntOrNull("preferred_branch_id") ?: data.getIntOrNull("preferredBranchId"),
            transactions = transactions,
            authenticBenefits = rawBenefits.ifEmpty { defaultVerifiableNote },
        )
    }

    /**
     * Parses /api/wallet/me strictly extracting Credits, Personal Vouchers, Challenge and fallback Loyalty.
     * Deliberately strips & discards tournament registrations, QR payloads, tokens, and internal keys.
     * Deduplicates dual snake_case / camelCase payload aliases.
     */
    fun parseSanitizedWalletResponse(res: JsonObject): SanitizedWalletParts {
        val data = res.getObjectOrNull("data") ?: res

        val rawCredits = collectObjects(data, "court_credits", "courtCredits")
        val credits = rawCredits
            .mapNotNull { o ->
                val code = (o.getStringOrNull("code") ?: o.getStringOrNull("voucher_code") ?: o.getStringOrNull("voucherCode") ?: "").trim().uppercase()
                if (code.isBlank()) null else {
                    val amount = (
                        o.getDoubleOrNull("credit_amount")
                            ?: o.getDoubleOrNull("creditAmount")
                            ?: o.getDoubleOrNull("fixed_discount_amount")
                            ?: o.getDoubleOrNull("fixedDiscountAmount")
                            ?: 0.0
                        ).toLong()
                    val endAt = o.getStringOrNull("end_at") ?: o.getStringOrNull("endAt") ?: o.getStringOrNull("expires_at")
                    CourtCreditItem(
                        id = o.getIntOrNull("id") ?: 0,
                        code = code,
                        description = o.getStringOrNull("description") ?: "Tín dụng hoàn sân SPORTY",
                        creditAmountVnd = amount,
                        endAt = endAt,
                        statusLabel = if (isExpired(endAt)) "Hết hạn" else "Khả dụng",
                    )
                }
            }
            .distinctBy { if (it.id > 0) "id:${it.id}" else "code:${it.code}" }

        val rawVouchers = collectObjects(data, "personal_vouchers", "personalVouchers")
        val personalVouchers = rawVouchers
            .mapNotNull { o ->
                val code = (o.getStringOrNull("code") ?: o.getStringOrNull("voucher_code") ?: o.getStringOrNull("voucherCode") ?: "").trim().uppercase()
                if (code.isBlank()) null else {
                    val endAt = o.getStringOrNull("end_at") ?: o.getStringOrNull("endAt") ?: o.getStringOrNull("expires_at") ?: o.getStringOrNull("expiresAt")
                    val startAt = o.getStringOrNull("start_at") ?: o.getStringOrNull("startAt")
                    val usageLimit = o.getIntOrNull("usage_limit") ?: o.getIntOrNull("usageLimit")
                    val usedCount = o.getIntOrNull("used_count") ?: o.getIntOrNull("usedCount")
                    val isUsedBool = o.getBooleanOrNull("is_used") ?: o.getBooleanOrNull("isUsed")
                    val rawStatus = (o.getStringOrNull("status") ?: o.getStringOrNull("voucher_status") ?: "").trim()

                    val (filterState, stateLabel) = resolveVoucherFilterState(
                        rawStatus = rawStatus,
                        isUsedBool = isUsedBool,
                        usageLimit = usageLimit,
                        usedCount = usedCount,
                        endAt = endAt,
                    )
                    PersonalVoucherItem(
                        id = o.getIntOrNull("id") ?: 0,
                        code = code,
                        title = o.getStringOrNull("title") ?: o.getStringOrNull("campaign_title") ?: o.getStringOrNull("description") ?: code,
                        description = o.getStringOrNull("description") ?: "",
                        sourceType = o.getStringOrNull("source_type") ?: o.getStringOrNull("sourceType") ?: "",
                        discountPercent = (o.getDoubleOrNull("discount_percent") ?: o.getDoubleOrNull("discountPercent") ?: o.getDoubleOrNull("discount_percentage"))?.toInt(),
                        maxDiscountVnd = (o.getDoubleOrNull("max_discount_amount") ?: o.getDoubleOrNull("maxDiscountAmount"))?.toLong(),
                        sportTypes = parseStrings(o.get("sport_types") ?: o.get("sportTypes") ?: o.get("sport_types_json")),
                        bonusPerks = parseStrings(o.get("bonus_perks") ?: o.get("bonusPerks") ?: o.get("bonus_perks_json")),
                        branchLabel = o.getStringOrNull("branch_name") ?: o.getStringOrNull("branchName"),
                        timeWindowLabel = o.getStringOrNull("applicable_time_window") ?: o.getStringOrNull("applicableTimeWindow"),
                        usageLimit = usageLimit,
                        usedCount = usedCount,
                        startAt = startAt,
                        endAt = endAt,
                        filterState = filterState,
                        stateLabel = stateLabel,
                    )
                }
            }
            .distinctBy { if (it.id > 0) "id:${it.id}" else "code:${it.code}" }

        val chObj = data.getObjectOrNull("monthly_challenge") ?: data.getObjectOrNull("monthlyChallenge")
        val challenge = chObj?.let { o ->
            MonthlyChallengeSummary(
                active = o.getBooleanOrNull("active") ?: true,
                title = o.getStringOrNull("title") ?: o.getStringOrNull("name") ?: "Thử thách tháng",
                currentValue = o.getIntOrNull("current") ?: o.getIntOrNull("progress") ?: o.getIntOrNull("completedCount"),
                targetValue = o.getIntOrNull("target") ?: o.getIntOrNull("goal") ?: o.getIntOrNull("requiredCount"),
                unitLabel = o.getStringOrNull("unit") ?: "lượt",
                rewardText = o.getStringOrNull("reward") ?: o.getStringOrNull("rewardText"),
            )
        }

        val fallbackLoyalty = data.getObjectOrNull("loyalty")?.let { parseLoyaltyObject(it) }
        return SanitizedWalletParts(credits, personalVouchers, challenge, fallbackLoyalty)
    }

    fun parsePublicPromotions(res: JsonObject): List<PublicPromotionItem> {
        val arr = res.getArrayOrNull("data") ?: res.getArrayOrNull("promotions") ?: JsonArray()
        return arr.mapNotNull { el ->
            if (!el.isJsonObject) null else {
                val o = el.asJsonObject
                val code = (o.getStringOrNull("code") ?: o.getStringOrNull("voucherCode") ?: o.getStringOrNull("voucher_code") ?: "").trim().uppercase()
                if (code.isBlank()) null else {
                    PublicPromotionItem(
                        id = o.getIntOrNull("id") ?: 0,
                        code = code,
                        title = o.getStringOrNull("campaignTitle") ?: o.getStringOrNull("title") ?: o.getStringOrNull("description") ?: code,
                        description = o.getStringOrNull("description") ?: "",
                        discountPercent = (o.getDoubleOrNull("discountPercent") ?: o.getDoubleOrNull("discount_percentage") ?: o.getDoubleOrNull("discount_percent"))?.toInt(),
                        maxDiscountVnd = (o.getDoubleOrNull("maxDiscountAmount") ?: o.getDoubleOrNull("max_discount_amount") ?: o.getDoubleOrNull("max_discount"))?.toLong(),
                        minOrderVnd = (o.getDoubleOrNull("minOrderAmount") ?: o.getDoubleOrNull("min_order_amount"))?.toLong(),
                        branchId = o.getIntOrNull("branchId") ?: o.getIntOrNull("branch_id"),
                        branchName = o.getStringOrNull("branchName") ?: o.getStringOrNull("branch_name"),
                        sportTypes = parseStrings(o.get("sportTypes") ?: o.get("sport_types") ?: o.get("sport_types_json")),
                        timeWindowLabel = o.getStringOrNull("applicableTimeWindow") ?: o.getStringOrNull("applicable_time_window"),
                        playDateFrom = o.getStringOrNull("playDateFrom") ?: o.getStringOrNull("play_date_from"),
                        playDateTo = o.getStringOrNull("playDateTo") ?: o.getStringOrNull("play_date_to"),
                        startAt = o.getStringOrNull("startAt") ?: o.getStringOrNull("start_at"),
                        endAt = o.getStringOrNull("endAt") ?: o.getStringOrNull("end_at"),
                        remainingCount = o.getIntOrNull("remainingCount") ?: o.getIntOrNull("remaining_count"),
                        bonusPerks = parseStrings(o.get("bonusPerks") ?: o.get("bonus_perks_json")),
                    )
                }
            }
        }.distinctBy { if (it.id > 0) "id:${it.id}" else "code:${it.code}" }
    }

    private fun resolveVoucherFilterState(
        rawStatus: String,
        isUsedBool: Boolean?,
        usageLimit: Int?,
        usedCount: Int?,
        endAt: String?,
    ): Pair<VoucherFilter, String> {
        val st = rawStatus.lowercase()
        if (isUsedBool == true || st == "used" || st.contains("da dung")) {
            return VoucherFilter.USED to "Đã sử dụng"
        }
        if (usageLimit != null && usedCount != null && usageLimit > 0 && usedCount >= usageLimit) {
            return VoucherFilter.USED to "Đã dùng hết lượt"
        }
        if (st == "expired" || isExpired(endAt)) {
            return VoucherFilter.EXPIRED to "Đã hết hạn"
        }
        if (st == "active" || st == "available" || (endAt != null && !isExpired(endAt))) {
            return VoucherFilter.AVAILABLE to "Khả dụng"
        }
        if (usageLimit != null && (usedCount == null || usedCount < usageLimit)) {
            return VoucherFilter.AVAILABLE to "Khả dụng (cần đối chiếu khi đặt)"
        }
        return VoucherFilter.NEEDS_CHECK to "Cần kiểm tra khi đặt sân"
    }

    private fun collectObjects(root: JsonObject, snakeKey: String, camelKey: String): List<JsonObject> {
        val out = mutableListOf<JsonObject>()
        listOf(root.getArrayOrNull(snakeKey), root.getArrayOrNull(camelKey)).forEach { arr ->
            arr?.forEach { if (it.isJsonObject) out.add(it.asJsonObject) }
        }
        return out
    }

    private fun parseStrings(el: JsonElement?): List<String> {
        if (el == null || el.isJsonNull) return emptyList()
        if (el.isJsonArray) {
            return el.asJsonArray.mapNotNull { e ->
                if (e.isJsonPrimitive) e.asString.trim().takeIf { it.isNotBlank() } else null
            }
        }
        if (el.isJsonPrimitive) {
            val s = el.asString.trim()
            if (s.isBlank()) return emptyList()
            if (s.startsWith("[")) {
                val parsed = runCatching { JsonMappers.gson.fromJson(s, JsonArray::class.java) }.getOrNull()
                if (parsed != null) return parsed.mapNotNull { if (it.isJsonPrimitive) it.asString.trim() else null }
            }
            return s.split(",").map { it.trim() }.filter { it.isNotBlank() }
        }
        return emptyList()
    }

    private fun isExpired(iso: String?): Boolean {
        if (iso.isNullOrBlank()) return false
        val endMs = runCatching { Instant.parse(iso).toEpochMilli() }.getOrNull()
            ?: runCatching {
                LocalDateTime.parse(iso.take(19)).atZone(VN_ZONE).toInstant().toEpochMilli()
            }.getOrNull()
            ?: runCatching {
                LocalDate.parse(iso.take(10)).plusDays(1).atStartOfDay(VN_ZONE).toInstant().toEpochMilli()
            }.getOrNull()
            ?: return false
        return endMs <= System.currentTimeMillis()
    }
}
