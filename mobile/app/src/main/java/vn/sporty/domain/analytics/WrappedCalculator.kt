package vn.sporty.domain.analytics

import java.time.Instant
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.YearMonth
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlin.math.roundToInt
import vn.sporty.domain.model.BookingTicket
import vn.sporty.domain.model.SportCategory
import vn.sporty.domain.model.VN_ZONE
import vn.sporty.domain.model.WrappedMetricComparison
import vn.sporty.domain.model.WrappedPeriodScope
import vn.sporty.domain.model.WrappedPeriodType
import vn.sporty.domain.model.WrappedReport
import vn.sporty.domain.model.WrappedSeriesPoint
import vn.sporty.domain.model.WrappedSportBreakdown
import vn.sporty.domain.model.normalizeAscii
import vn.sporty.domain.util.Formatters

object WrappedCalculator {
    private val timeRegex = Regex("\\b([01]?\\d|2[0-3]):([0-5]\\d)\\b")

    fun deduplicateBookings(raw: List<BookingTicket>): List<BookingTicket> {
        val seen = LinkedHashSet<String>()
        val result = ArrayList<BookingTicket>(raw.size)
        for (item in raw) {
            val key = if (item.id > 0) {
                "id:${item.id}"
            } else {
                val slotsKey = item.slots.map { it.trim() }.sorted().joinToString(",")
                "sig:${item.fieldId}|${item.date}|${item.startTime.take(5)}|$slotsKey|${item.bookingCode}"
            }
            if (seen.add(key)) {
                result.add(item)
            }
        }
        return result
    }

    /**
     * Computes actual booked minutes across real slot intervals of a single booking.
     * Overlapping/duplicate slot entries are merged, while disconnected gaps
     * (e.g. 07:00-08:00 and 19:00-20:00) are NEVER bridged.
     */
    fun calculateBookingMinutes(booking: BookingTicket): Int {
        val intervals = mutableListOf<Pair<Int, Int>>()
        for (slotRaw in booking.slots) {
            val matches = timeRegex.findAll(slotRaw).toList()
            when {
                matches.size >= 2 -> {
                    val s = toMinutes(matches[0])
                    var e = toMinutes(matches[1])
                    if (e <= s) e = (s + 60).coerceAtMost(24 * 60)
                    intervals.add(s to e)
                }
                matches.size == 1 -> {
                    val s = toMinutes(matches[0])
                    intervals.add(s to (s + 60).coerceAtMost(24 * 60))
                }
            }
        }
        if (intervals.isEmpty()) {
            val startMin = parseClockMinutes(booking.startTime)
            val endMin = parseClockMinutes(booking.endTime)
            if (startMin != null && endMin != null && endMin > startMin) {
                val span = endMin - startMin
                if (booking.totalHours > 0 && span > booking.totalHours * 60) {
                    return booking.totalHours * 60
                }
                return span
            }
            return booking.totalHours.coerceAtLeast(1) * 60
        }

        val sorted = intervals.sortedWith(compareBy<Pair<Int, Int>> { it.first }.thenBy { it.second })
        var total = 0
        var curStart = sorted.first().first
        var curEnd = sorted.first().second
        for (i in 1 until sorted.size) {
            val next = sorted[i]
            if (next.first <= curEnd) {
                curEnd = maxOf(curEnd, next.second)
            } else {
                total += (curEnd - curStart).coerceAtLeast(0)
                curStart = next.first
                curEnd = next.second
            }
        }
        total += (curEnd - curStart).coerceAtLeast(0)
        return total
    }

    /**
     * Attendance ("lượt đã chơi") requires explicit check-in or completion evidence.
     * Never inferred merely because paymentStatus == paid or play date is in the past.
     */
    fun hasPlayedEvidence(booking: BookingTicket): Boolean {
        if (booking.isCancelled) return false
        if (booking.isCheckedIn) return true
        if (booking.checkinStatus.equals("checked_in", ignoreCase = true)) return true
        if (!booking.checkinTime.isNullOrBlank()) return true
        val rawNorm = normalizeAscii(booking.rawStatus)
        if (rawNorm == "completed" || rawNorm == "checked_in") return true
        val labelNorm = normalizeAscii(booking.bookingStatus)
        return labelNorm.contains("hoan thanh") || labelNorm.contains("da check-in") || labelNorm.contains("da check in")
    }

    /**
     * Resolves spending attribution date (VN timezone). Prefers paidAt; falls back cleanly
     * with flag so explanations stay transparent.
     */
    fun resolvePaymentDate(booking: BookingTicket): Pair<LocalDate, Boolean> {
        val rawPaidAt = booking.paidAt?.trim().orEmpty()
        if (rawPaidAt.isNotBlank()) {
            parseDateInVn(rawPaidAt)?.let { return it to false }
        }
        val rawCreatedAt = booking.createdAt?.trim().orEmpty()
        if (rawCreatedAt.isNotBlank()) {
            parseDateInVn(rawCreatedAt)?.let { return it to true }
        }
        return booking.date to true
    }

    fun buildReport(
        rawBookings: List<BookingTicket>,
        periodType: WrappedPeriodType,
        year: Int,
        month: Int? = null,
        scope: WrappedPeriodScope = WrappedPeriodScope(rawBookings.size, rawBookings.size, true),
    ): WrappedReport {
        val deduped = deduplicateBookings(rawBookings).filter { !it.isCancelled }

        val targetMonth = (month ?: 1).coerceIn(1, 12)
        val (curStart, curEnd, periodLabel) = when (periodType) {
            WrappedPeriodType.MONTH -> {
                val ym = YearMonth.of(year, targetMonth)
                Triple(ym.atDay(1), ym.atEndOfMonth(), "Tháng %02d/%d".format(targetMonth, year))
            }
            WrappedPeriodType.YEAR -> {
                Triple(LocalDate.of(year, 1, 1), LocalDate.of(year, 12, 31), "Năm $year")
            }
        }
        val (prevStart, prevEnd, prevLabel) = when (periodType) {
            WrappedPeriodType.MONTH -> {
                val prevYm = YearMonth.of(year, targetMonth).minusMonths(1)
                Triple(prevYm.atDay(1), prevYm.atEndOfMonth(), "Tháng %02d/%d".format(prevYm.monthValue, prevYm.year))
            }
            WrappedPeriodType.YEAR -> {
                val py = year - 1
                Triple(LocalDate.of(py, 1, 1), LocalDate.of(py, 12, 31), "Năm $py")
            }
        }

        val curActivity = deduped.filter { !it.date.isBefore(curStart) && !it.date.isAfter(curEnd) }
        val prevActivity = deduped.filter { !it.date.isBefore(prevStart) && !it.date.isAfter(prevEnd) }

        var missingPaidDateCount = 0
        var curPaidTotal = 0L
        var prevPaidTotal = 0L
        for (b in deduped) {
            if (!b.isPaid) continue
            val (payDate, usedFallback) = resolvePaymentDate(b)
            val amount = b.totalPrice.coerceAtLeast(0L)
            if (!payDate.isBefore(curStart) && !payDate.isAfter(curEnd)) {
                curPaidTotal += amount
                if (usedFallback) missingPaidDateCount++
            } else if (!payDate.isBefore(prevStart) && !payDate.isAfter(prevEnd)) {
                prevPaidTotal += amount
            }
        }

        val curMinutes = curActivity.sumOf { calculateBookingMinutes(it) }
        val prevMinutes = prevActivity.sumOf { calculateBookingMinutes(it) }
        val curPlayed = curActivity.count { hasPlayedEvidence(it) }
        val prevPlayed = prevActivity.count { hasPlayedEvidence(it) }

        val sportBreakdowns = curActivity
            .groupBy { SportCategory.fromRaw(it.fieldType).label.takeIf { l -> l != "Tất cả" } ?: it.fieldType.ifBlank { "Khác" } }
            .map { (sport, list) ->
                WrappedSportBreakdown(
                    sportName = sport,
                    bookingCount = list.size,
                    bookedMinutes = list.sumOf { calculateBookingMinutes(it) },
                )
            }
            .sortedWith(compareByDescending<WrappedSportBreakdown> { it.bookedMinutes }.thenByDescending { it.bookingCount })

        val topSport = sportBreakdowns.firstOrNull()?.sportName
        val topBranch = curActivity
            .map { it.branchName.trim() }
            .filter { it.isNotBlank() }
            .groupingBy { it }
            .eachCount()
            .maxByOrNull { it.value }
            ?.key

        val favoriteHourBucket = curActivity
            .mapNotNull { classifyHourBucket(it.startTime) }
            .groupingBy { it }
            .eachCount()
            .maxByOrNull { it.value }
            ?.key

        val trendSeries = buildTrendSeries(curActivity, periodType, year, targetMonth)

        val insights = buildList {
            if (curActivity.isEmpty()) {
                add("Chưa ghi nhận lượt đặt hợp lệ nào theo ngày chơi trong $periodLabel.")
            } else {
                topSport?.let { sp ->
                    val topMin = sportBreakdowns.firstOrNull()?.bookedHoursDisplay ?: ""
                    add("Bộ môn nổi bật nhất là $sp với $topMin đã đặt.")
                }
                if (topBranch != null) {
                    add("Chi nhánh bạn ưu tiên nhất là $topBranch.")
                }
                if (favoriteHourBucket != null) {
                    add("Khung giờ thường chọn rơi vào buổi $favoriteHourBucket.")
                }
                if (curPlayed < curActivity.size) {
                    add("Chỉ $curPlayed/${curActivity.size} lượt đặt có xác nhận check-in hoặc hoàn thành.")
                }
            }
            if (!scope.isComplete) {
                add("Thống kê đang tính trên ${scope.loadedCount} đơn đã tải${scope.totalReported?.let { " / $it đơn" } ?: ""}; làm mới khi có mạng để đầy đủ hơn.")
            }
        }

        val paidSpendNote = buildString {
            append("Dựa trên ngày thanh toán (paid_at) và totalPrice của đơn đã thanh toán, đã loại đơn hủy và không trừ trùng giảm giá hay cộng voucher thành khoản tiết kiệm. Chỉ phản ánh giá trị đơn, chưa tách riêng tiền cọc, tín dụng sân hoặc hoàn tiền.")
            if (missingPaidDateCount > 0) {
                append(" ($missingPaidDateCount đơn thiếu paid_at nên tạm tính theo ngày tạo/ngày chơi).")
            }
        }

        val playedEvidenceNote = "Lượt đã chơi chỉ tính các đơn có xác nhận check-in hoặc trạng thái hoàn thành từ hệ thống, không tự suy ra từ ngày đã qua."

        return WrappedReport(
            periodType = periodType,
            periodLabel = periodLabel,
            previousLabel = prevLabel,
            bookingCount = curActivity.size,
            bookedMinutes = curMinutes,
            playedCount = curPlayed,
            paidOrderValueVnd = curPaidTotal,
            previousBookingCount = prevActivity.size,
            previousBookedMinutes = prevMinutes,
            previousPlayedCount = prevPlayed,
            previousPaidOrderValueVnd = prevPaidTotal,
            bookingComparison = compareLong(curActivity.size.toLong(), prevActivity.size.toLong()) { "$it lượt" },
            hoursComparison = compareLong(curMinutes.toLong(), prevMinutes.toLong()) { formatMinutes(it.toInt()) },
            playedComparison = compareLong(curPlayed.toLong(), prevPlayed.toLong()) { "$it lượt" },
            paidComparison = compareLong(curPaidTotal, prevPaidTotal) { Formatters.vnd(it) },
            sportBreakdowns = sportBreakdowns,
            trendSeries = trendSeries,
            trendUnitLabel = "phút đã đặt",
            topSport = topSport,
            topBranch = topBranch,
            favoriteHourBucket = favoriteHourBucket,
            insights = insights,
            paidSpendNote = paidSpendNote,
            playedEvidenceNote = playedEvidenceNote,
            scope = scope,
        )
    }

    private fun compareLong(
        cur: Long,
        prev: Long,
        formatter: (Long) -> String,
    ): WrappedMetricComparison {
        val curText = formatter(cur)
        val delta = cur - prev
        if (prev <= 0L) {
            val deltaText = when {
                delta > 0L -> "+${formatter(delta)} so với kỳ trước (kỳ trước: 0)"
                else -> "Không đổi so với kỳ trước (0)"
            }
            return WrappedMetricComparison(curText, deltaText, hasPercent = false)
        }
        val pct = ((delta.toDouble() / prev.toDouble()) * 100.0).roundToInt()
        val deltaText = when {
            delta > 0L -> "+${formatter(delta)} (+$pct%) so với kỳ trước"
            delta < 0L -> "-${formatter(-delta)} ($pct%) so với kỳ trước"
            else -> "Không đổi (0%) so với kỳ trước"
        }
        return WrappedMetricComparison(curText, deltaText, hasPercent = true)
    }

    private fun buildTrendSeries(
        bookings: List<BookingTicket>,
        periodType: WrappedPeriodType,
        year: Int,
        month: Int,
    ): List<WrappedSeriesPoint> {
        return when (periodType) {
            WrappedPeriodType.MONTH -> {
                val ym = YearMonth.of(year, month)
                val maxBucket = if (ym.lengthOfMonth() > 28) 5 else 4
                (1..maxBucket).map { weekIdx ->
                    val startDay = (weekIdx - 1) * 7 + 1
                    val endDay = minOf(weekIdx * 7, ym.lengthOfMonth())
                    val matching = bookings.filter { it.date.dayOfMonth in startDay..endDay }
                    WrappedSeriesPoint(
                        label = "T$weekIdx",
                        valueMinutes = matching.sumOf { calculateBookingMinutes(it) },
                        bookingCount = matching.size,
                    )
                }
            }
            WrappedPeriodType.YEAR -> {
                (1..12).map { m ->
                    val matching = bookings.filter { it.date.monthValue == m }
                    WrappedSeriesPoint(
                        label = "T$m",
                        valueMinutes = matching.sumOf { calculateBookingMinutes(it) },
                        bookingCount = matching.size,
                    )
                }
            }
        }
    }

    private fun classifyHourBucket(startTime: String): String? {
        val hour = parseClockMinutes(startTime)?.div(60) ?: return null
        return when {
            hour < 11 -> "Sáng (06:00–11:00)"
            hour < 17 -> "Chiều (11:00–17:00)"
            else -> "Tối (17:00–23:00)"
        }
    }

    private fun parseClockMinutes(raw: String?): Int? {
        if (raw.isNullOrBlank()) return null
        val match = timeRegex.find(raw) ?: return null
        return toMinutes(match)
    }

    private fun toMinutes(match: MatchResult): Int {
        val h = match.groupValues[1].toIntOrNull() ?: 0
        val m = match.groupValues[2].toIntOrNull() ?: 0
        return h * 60 + m
    }

    private fun parseDateInVn(raw: String): LocalDate? {
        runCatching {
            return Instant.parse(raw).atZone(VN_ZONE).toLocalDate()
        }
        runCatching {
            val ldt = LocalDateTime.parse(raw.take(19), DateTimeFormatter.ISO_LOCAL_DATE_TIME)
            return ldt.atZone(ZoneId.systemDefault()).withZoneSameInstant(VN_ZONE).toLocalDate()
        }
        runCatching {
            return LocalDate.parse(raw.take(10))
        }
        return null
    }

    fun formatMinutes(minutes: Int): String {
        val safe = minutes.coerceAtLeast(0)
        val h = safe / 60
        val m = safe % 60
        return if (m == 0) "$h giờ" else "${h}g ${m}p"
    }
}
