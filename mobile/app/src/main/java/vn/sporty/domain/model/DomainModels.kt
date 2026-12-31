package vn.sporty.domain.model

import java.time.Instant
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.LocalTime
import java.time.ZoneId

val VN_ZONE: ZoneId = ZoneId.of("Asia/Ho_Chi_Minh")

fun vnToday(): LocalDate = LocalDate.now(VN_ZONE)
fun vnNow(): LocalDateTime = LocalDateTime.now(VN_ZONE)

enum class ThemeMode(val storageKey: String, val label: String) {
    SYSTEM("system", "Theo hệ thống"),
    LIGHT("light", "Sáng"),
    DARK("dark", "Tối");

    companion object {
        fun fromKey(raw: String?): ThemeMode =
            entries.firstOrNull { it.storageKey.equals(raw, ignoreCase = true) } ?: SYSTEM
    }
}

enum class SportCategory(
    val apiType: String?,
    val label: String,
    val shortLabel: String,
) {
    ALL(null, "Tất cả", "Tất cả"),
    FOOTBALL("Bóng Đá", "Bóng đá", "Bóng đá"),
    BADMINTON("Cầu Lông", "Cầu lông", "Cầu lông"),
    PICKLEBALL("Pickleball", "Pickleball", "Pickleball"),
    TENNIS("Tennis", "Tennis", "Tennis"),
    BASKETBALL("Bóng Rổ", "Bóng rổ", "Bóng rổ");

    companion object {
        fun fromRaw(raw: String?): SportCategory {
            val s = normalizeAscii(raw)
            return when {
                s.isBlank() || s == "all" || s.contains("tat ca") -> ALL
                s.contains("bong da") || s.contains("football") || s.contains("soccer") -> FOOTBALL
                s.contains("cau long") || s.contains("badminton") -> BADMINTON
                s.contains("pickleball") -> PICKLEBALL
                s.contains("tennis") || s.contains("quan vot") -> TENNIS
                s.contains("bong ro") || s.contains("basketball") -> BASKETBALL
                else -> ALL
            }
        }
    }
}

enum class BookingStatusGroup(val label: String) {
    ALL("Tất cả"),
    UPCOMING("Sắp tới"),
    PENDING_PAYMENT("Chờ thanh toán"),
    COMPLETED("Hoàn thành"),
    CANCELLED("Đã hủy"),
}

data class CustomerProfile(
    val id: Int,
    val username: String,
    val name: String,
    val email: String = "",
    val phone: String = "",
    val avatar: String? = null,
    val role: String = "user",
    val roleId: Int = 3,
    val favoriteSports: List<String> = emptyList(),
    val preferredBranchId: Int? = null,
    val loyaltyPoints: Int = 0,
    val loyaltyTier: String = "BRONZE",
    val referralCode: String = "",
)

data class AuthSession(
    val token: String,
    val user: CustomerProfile,
)

data class Branch(
    val id: Int,
    val name: String,
    val address: String,
    val phone: String = "",
    val lat: Double? = null,
    val lng: Double? = null,
    val status: String = "active",
)

data class SportField(
    val id: Int,
    val branchId: Int?,
    val name: String,
    val sportType: String,
    val pricePerHour: Long,
    val imageUrl: String?,
    val status: String = "active",
    val description: String = "",
    val branchName: String = "",
    val branchAddress: String = "",
    val branchLat: Double? = null,
    val branchLng: Double? = null,
    val rating: Double? = null,
    val reviewCount: Int = 0,
    val minEffectivePrice: Long? = null,
    val maxEffectivePrice: Long? = null,
    val hasDynamicPricing: Boolean = false,
    val maxDiscountPercent: Int = 0,
    val availableCount: Int? = null,
    val totalSlots: Int = 17,
    val distanceMeters: Double? = null,
) {
    val displayPrice: Long
        get() = minEffectivePrice?.takeIf { it > 0 } ?: pricePerHour

    val category: SportCategory
        get() = SportCategory.fromRaw(sportType)
}

data class SlotItem(
    val startTime: String,
    val endTime: String,
    val basePrice: Long,
    val effectivePrice: Long,
    val changePercent: Int = 0,
    val isDynamicPrice: Boolean = false,
    val isBooked: Boolean = false,
    val isHeld: Boolean = false,
    val isTournamentBlocked: Boolean = false,
    val tournamentTitle: String? = null,
    val isElapsed: Boolean = false,
) {
    val isSelectable: Boolean
        get() = !isBooked && !isHeld && !isTournamentBlocked && !isElapsed

    val blockedReason: String
        get() = when {
            isTournamentBlocked -> "Giải đấu"
            isHeld -> "Đang giữ"
            isBooked -> "Đã đặt"
            isElapsed -> "Đã qua"
            else -> ""
        }
}

data class HoldSession(
    val holdToken: String,
    val lockToken: String?,
    val fieldId: Int,
    val fieldName: String,
    val branchName: String,
    val date: LocalDate,
    val slots: List<String>,
    val expiresAt: String,
    val baseTotalPrice: Long,
    val dynamicTotalPrice: Long,
    val voucherDiscountAmount: Long,
    val lockedPrice: Long,
    val floorClamped: Boolean = false,
    val appliedVoucherCode: String? = null,
    val appliedCampaignCode: String? = null,
    val bonusPerks: List<String> = emptyList(),
)

data class VoucherPreview(
    val code: String,
    val valid: Boolean,
    val title: String = "",
    val discountPercent: Double = 0.0,
    val discountAmount: Long = 0,
    val finalPrice: Long = 0,
    val floorClamped: Boolean = false,
    val bonusPerks: List<String> = emptyList(),
    val message: String = "",
)

data class BookingTicket(
    val id: Int,
    val bookingCode: String,
    val userId: Int,
    val fieldId: Int,
    val fieldName: String,
    val fieldType: String = "",
    val fieldImageUrl: String? = null,
    val branchId: Int? = null,
    val branchName: String = "",
    val branchAddress: String = "",
    val branchLat: Double? = null,
    val branchLng: Double? = null,
    val date: LocalDate,
    val startTime: String,
    val endTime: String,
    val slots: List<String>,
    val totalHours: Int = 1,
    val originalPrice: Long = 0,
    val discountAmount: Long = 0,
    val totalPrice: Long = 0,
    val bookingStatus: String = "Chờ thanh toán",
    val rawStatus: String = "pending",
    val paymentStatus: String = "pending_payment",
    val paymentMethod: String = "QR_BANKING",
    val paidAt: String? = null,
    val appliedVoucherCode: String? = null,
    val appliedCampaignCode: String? = null,
    val bonusPerks: List<String> = emptyList(),
    val notes: String = "",
    val isPriceLocked: Boolean = false,
    val checkinStatus: String? = null,
    val isCheckedIn: Boolean = false,
    val checkinTime: String? = null,
    val createdAt: String? = null,
) {
    val group: BookingStatusGroup
        get() = classifyBookingGroup(date, bookingStatus, rawStatus, paymentStatus, isCheckedIn, vnToday())

    val isPaid: Boolean
        get() = paymentStatus.equals("paid", ignoreCase = true)

    val isPendingPayment: Boolean
        get() = paymentStatus.equals("pending_payment", ignoreCase = true) &&
            group == BookingStatusGroup.PENDING_PAYMENT

    val isCancelled: Boolean
        get() = group == BookingStatusGroup.CANCELLED
}

data class VietQrInfo(
    val bookingId: Int,
    val bookingCode: String,
    val amount: Long,
    val qrUrl: String,
    val bank: String,
    val accountNo: String,
    val accountName: String,
    val paymentId: Int? = null,
)

data class CheckInQrInfo(
    val bookingId: Int,
    val bookingCode: String,
    val token: String,
    val qrPayload: String,
    val appliedCampaignCode: String? = null,
    val bonusPerks: List<String> = emptyList(),
    val isUsed: Boolean = false,
    val perksDelivered: Boolean = false,
    val checkinTime: String? = null,
    val fieldName: String = "",
    val branchName: String = "",
    val date: String = "",
    val time: String = "",
)

data class PromotionBanner(
    val id: Int,
    val campaignCode: String?,
    val title: String,
    val headline: String,
    val description: String,
    val voucherCode: String?,
    val discountPercent: Int,
    val branchId: Int? = null,
    val branchName: String? = null,
    val sportType: String? = null,
    val posterImageUrl: String? = null,
    val bannerWideUrl: String? = null,
    val ctaLabel: String? = null,
    val endAt: String? = null,
    val displayStatus: String = "ACTIVE",
)

data class ReviewItem(
    val id: Int,
    val userId: Int,
    val fieldId: Int,
    val authorName: String,
    val rating: Int,
    val comment: String,
    val createdAt: String? = null,
)

data class NotificationItem(
    val id: Int,
    val type: String,
    val title: String,
    val message: String,
    val actionUrl: String? = null,
    val isRead: Boolean = false,
    val createdAt: String? = null,
)

data class AiProposal(
    val id: String,
    val fieldId: Int,
    val fieldName: String,
    val branchName: String,
    val date: String,
    val startTime: String,
    val endTime: String,
    val total: Long,
    val baseTotal: Long = 0,
    val discountPercent: Int = 0,
    val expiresEpochSec: Long = 0,
    val voucherCode: String? = null,
    val bonusPerks: List<String> = emptyList(),
)

data class AiOption(
    val fieldId: Int,
    val fieldName: String,
    val branchName: String,
    val date: String,
    val startTime: String,
    val endTime: String,
    val total: Long,
    val availableCount: Int = 0,
    val rating: Double? = null,
    val reviewCount: Int = 0,
)

data class AiChatMessage(
    val id: String,
    val isUser: Boolean,
    val text: String,
    val route: String = "",
    val proposal: AiProposal? = null,
    val options: List<AiOption> = emptyList(),
    val suggestions: List<String> = emptyList(),
    val holdToken: String? = null,
    val expiresAt: String? = null,
    val bookingId: Int? = null,
    val bookingCode: String? = null,
    val createdAt: Long = System.currentTimeMillis(),
)

data class AreaPreset(
    val id: String,
    val label: String,
    val lat: Double,
    val lng: Double,
)

val DEFAULT_AREA_PRESETS = listOf(
    AreaPreset("q1", "Quận 1, TP.HCM", 10.7716, 106.7012),
    AreaPreset("q7", "Quận 7, TP.HCM", 10.7292, 106.7198),
    AreaPreset("td", "TP. Thủ Đức", 10.8498, 106.7585),
)

fun normalizeAscii(raw: String?): String {
    if (raw.isNullOrBlank()) return ""
    val nfd = java.text.Normalizer.normalize(raw.trim(), java.text.Normalizer.Form.NFD)
    return nfd
        .replace(Regex("\\p{InCombiningDiacriticalMarks}+"), "")
        .replace('đ', 'd')
        .replace('Đ', 'D')
        .lowercase()
}

fun isCustomerRole(role: String?, roleId: Int? = null): Boolean {
    val cleanRole = role?.trim()?.lowercase().orEmpty()
    if (cleanRole in setOf("admin", "staff", "1", "2", "manager")) return false
    if (roleId != null && (roleId == 1 || roleId == 2)) return false
    return cleanRole in setOf("user", "customer", "3") || (cleanRole.isEmpty() && roleId == 3)
}

fun endTimeOfSlot(startHour: String): String {
    val parts = startHour.trim().split(":")
    val hour = parts.firstOrNull()?.toIntOrNull() ?: return startHour
    val nextHour = (hour + 1) % 24
    return "%02d:00".format(nextHour)
}

fun isSlotElapsed(date: LocalDate, startHour: String, now: LocalDateTime = vnNow()): Boolean {
    return when {
        date.isBefore(now.toLocalDate()) -> true
        date.isAfter(now.toLocalDate()) -> false
        else -> {
            val slotTime = runCatching { LocalTime.parse(startHour.take(5)) }.getOrNull() ?: return false
            !slotTime.isAfter(now.toLocalTime())
        }
    }
}

fun classifyBookingGroup(
    date: LocalDate,
    bookingStatus: String,
    rawStatus: String,
    paymentStatus: String,
    isCheckedIn: Boolean,
    today: LocalDate = vnToday(),
): BookingStatusGroup {
    val combinedStatus = normalizeAscii("$bookingStatus $rawStatus $paymentStatus")
    if (combinedStatus.contains("huy") || combinedStatus.contains("cancel") ||
        paymentStatus.equals("cancelled", ignoreCase = true) ||
        paymentStatus.equals("failed", ignoreCase = true) ||
        paymentStatus.equals("expired", ignoreCase = true)
    ) {
        return BookingStatusGroup.CANCELLED
    }
    if (isCheckedIn) {
        return BookingStatusGroup.COMPLETED
    }
    if (paymentStatus.equals("pending_payment", ignoreCase = true)) {
        return BookingStatusGroup.PENDING_PAYMENT
    }
    if (date.isBefore(today)) {
        return BookingStatusGroup.COMPLETED
    }
    return BookingStatusGroup.UPCOMING
}

fun remainingSecondsUntilIso(isoTimestamp: String?): Long {
    if (isoTimestamp.isNullOrBlank()) return 0L
    val target = runCatching { Instant.parse(isoTimestamp) }.getOrNull() ?: return 0L
    return (target.epochSecond - Instant.now().epochSecond).coerceAtLeast(0L)
}
