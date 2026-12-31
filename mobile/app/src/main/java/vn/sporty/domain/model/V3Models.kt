package vn.sporty.domain.model

import java.time.LocalDate

enum class WrappedPeriodType {
    MONTH,
    YEAR,
}

data class WrappedMetricComparison(
    val currentDisplay: String,
    val deltaText: String,
    val hasPercent: Boolean = false,
)

data class WrappedSportBreakdown(
    val sportName: String,
    val bookingCount: Int,
    val bookedMinutes: Int,
) {
    val bookedHoursDisplay: String
        get() {
            val h = bookedMinutes / 60
            val m = bookedMinutes % 60
            return if (m == 0) "${h} giờ" else "${h}g ${m}p"
        }
}

data class WrappedSeriesPoint(
    val label: String,
    val valueMinutes: Int,
    val bookingCount: Int,
)

data class WrappedPeriodScope(
    val loadedCount: Int,
    val totalReported: Int?,
    val isComplete: Boolean,
)

data class WrappedReport(
    val periodType: WrappedPeriodType,
    val periodLabel: String,
    val previousLabel: String,
    val bookingCount: Int,
    val bookedMinutes: Int,
    val playedCount: Int,
    val paidOrderValueVnd: Long,
    val previousBookingCount: Int,
    val previousBookedMinutes: Int,
    val previousPlayedCount: Int,
    val previousPaidOrderValueVnd: Long,
    val bookingComparison: WrappedMetricComparison,
    val hoursComparison: WrappedMetricComparison,
    val playedComparison: WrappedMetricComparison,
    val paidComparison: WrappedMetricComparison,
    val sportBreakdowns: List<WrappedSportBreakdown>,
    val trendSeries: List<WrappedSeriesPoint>,
    val trendUnitLabel: String,
    val topSport: String?,
    val topBranch: String?,
    val favoriteHourBucket: String?,
    val insights: List<String>,
    val paidSpendNote: String,
    val playedEvidenceNote: String,
    val scope: WrappedPeriodScope,
)

data class WrappedShareOptions(
    val hideMoney: Boolean = false,
    val hideName: Boolean = false,
)

enum class VoucherFilter(val label: String) {
    AVAILABLE("Khả dụng"),
    USED("Đã dùng"),
    EXPIRED("Hết hạn"),
    NEEDS_CHECK("Cần kiểm tra"),
}

data class LoyaltyPointTransaction(
    val id: Int,
    val pointsDelta: Int,
    val reasonType: String,
    val description: String,
    val balanceAfter: Int?,
    val tierAfter: String?,
    val createdAt: String?,
)

data class LoyaltySummary(
    val userId: Int,
    val points: Int,
    val tier: String,
    val nextTier: String?,
    val nextTierThreshold: Int?,
    val pointsToNextTier: Int?,
    val referralCode: String,
    val referredByCode: String?,
    val favoriteSports: List<String>,
    val preferredBranchId: Int?,
    val transactions: List<LoyaltyPointTransaction>,
    val authenticBenefits: List<String>,
)

data class CourtCreditItem(
    val id: Int,
    val code: String,
    val description: String,
    val creditAmountVnd: Long,
    val endAt: String?,
    val statusLabel: String,
)

data class PersonalVoucherItem(
    val id: Int,
    val code: String,
    val title: String,
    val description: String,
    val sourceType: String,
    val discountPercent: Int?,
    val maxDiscountVnd: Long?,
    val sportTypes: List<String>,
    val bonusPerks: List<String>,
    val branchLabel: String?,
    val timeWindowLabel: String?,
    val usageLimit: Int?,
    val usedCount: Int?,
    val startAt: String?,
    val endAt: String?,
    val filterState: VoucherFilter,
    val stateLabel: String,
)

data class PublicPromotionItem(
    val id: Int,
    val code: String,
    val title: String,
    val description: String,
    val discountPercent: Int?,
    val maxDiscountVnd: Long?,
    val minOrderVnd: Long?,
    val branchId: Int?,
    val branchName: String?,
    val sportTypes: List<String>,
    val timeWindowLabel: String?,
    val playDateFrom: String?,
    val playDateTo: String?,
    val startAt: String?,
    val endAt: String?,
    val remainingCount: Int?,
    val bonusPerks: List<String>,
)

data class MonthlyChallengeSummary(
    val active: Boolean,
    val title: String,
    val currentValue: Int?,
    val targetValue: Int?,
    val unitLabel: String,
    val rewardText: String?,
)

data class PassportSnapshot(
    val loyalty: LoyaltySummary?,
    val credits: List<CourtCreditItem>,
    val personalVouchers: List<PersonalVoucherItem>,
    val publicPromotions: List<PublicPromotionItem>,
    val challenge: MonthlyChallengeSummary?,
    val walletAvailable: Boolean,
    val walletNotice: String?,
    val fetchedAtMillis: Long,
)

data class WeatherForecastUi(
    val branchId: Int?,
    val branchName: String,
    val date: LocalDate,
    val hourRangeLabel: String,
    val tempMinC: Int?,
    val tempMaxC: Int?,
    val maxPrecipitationProbability: Int?,
    val representativeWeatherCode: Int?,
    val conditionLabel: String,
    val isHighRainRisk: Boolean,
    val advisoryText: String,
    val attribution: String = "Open-Meteo.com (CC BY 4.0)",
    val fetchedAtMillis: Long?,
    val isFromCache: Boolean = false,
    val isUnavailable: Boolean = false,
    val unavailableReason: String? = null,
) {
    val temperatureDisplay: String
        get() = when {
            tempMinC == null && tempMaxC == null -> "--°C"
            tempMinC != null && tempMaxC != null && tempMinC != tempMaxC -> "$tempMinC–$tempMaxC°C"
            else -> "${tempMaxC ?: tempMinC}°C"
        }

    val rainProbDisplay: String
        get() = maxPrecipitationProbability?.let { "Xác suất mưa: $it%" } ?: "Chưa có xác suất mưa"
}

enum class SlotWatchStatus {
    WATCHING,
    AVAILABLE_NOTIFIED,
    EXPIRED,
}

enum class ObservedSlotState {
    BUSY_HELD,
    BUSY_BOOKED,
    TOURNAMENT_BLOCKED,
    ELAPSED,
    AVAILABLE,
    UNKNOWN,
}

data class SlotWatchRecord(
    val id: Long,
    val serverUrl: String,
    val owner: String,
    val fieldId: Int,
    val fieldName: String,
    val branchName: String,
    val bookingDate: LocalDate,
    val startTime: String,
    val endTime: String,
    val lastKnownState: ObservedSlotState,
    val status: SlotWatchStatus,
    val lastCheckedAt: Long,
    val notifiedAt: Long?,
    val createdAt: Long,
)

enum class WidgetDisplayState {
    SIGNED_OUT,
    EMPTY,
    UPCOMING,
    PENDING_PAYMENT,
}

data class WidgetSnapshot(
    val state: WidgetDisplayState,
    val owner: String,
    val bookingId: Int?,
    val fieldId: Int?,
    val title: String,
    val dateTimeText: String,
    val locationText: String,
    val badgeText: String,
    val subtitleNote: String,
    val isCacheFallback: Boolean = false,
)
