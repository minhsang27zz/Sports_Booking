package vn.sporty.widget

import java.time.LocalDateTime
import java.time.LocalTime
import vn.sporty.domain.model.BookingStatusGroup
import vn.sporty.domain.model.BookingTicket
import vn.sporty.domain.model.WidgetDisplayState
import vn.sporty.domain.model.WidgetSnapshot
import vn.sporty.domain.model.vnNow
import vn.sporty.domain.util.Formatters

object WidgetBookingSelector {
    private val clockRegex = Regex("\\b([01]?\\d|2[0-3]):([0-5]\\d)\\b")

    fun selectSnapshot(
        isSignedIn: Boolean,
        owner: String,
        bookings: List<BookingTicket>,
        isCacheFallback: Boolean,
        hideFieldName: Boolean,
        now: LocalDateTime = vnNow(),
    ): WidgetSnapshot {
        if (!isSignedIn || owner == "guest") {
            return WidgetSnapshot(
                state = WidgetDisplayState.SIGNED_OUT,
                owner = "guest",
                bookingId = null,
                fieldId = null,
                title = "Chưa đăng nhập tài khoản",
                dateTimeText = "Nhấn để đăng nhập SPORTY",
                locationText = "Lịch cá nhân được bảo vệ theo phiên",
                badgeText = "Chưa đăng nhập",
                subtitleNote = "Widget tự ẩn mọi đơn khi đăng xuất.",
                isCacheFallback = false,
            )
        }

        val today = now.toLocalDate()
        val curTime = now.toLocalTime()

        val eligible = bookings
            .filter { b ->
                if (b.isCancelled) return@filter false
                if (b.group == BookingStatusGroup.COMPLETED) return@filter false
                when {
                    b.date.isAfter(today) -> true
                    b.date.isBefore(today) -> false
                    else -> {
                        val endTime = parseClock(b.endTime) ?: parseClock(b.startTime)?.plusHours(1)
                        endTime == null || endTime.isAfter(curTime)
                    }
                }
            }
            .sortedWith(
                compareBy<BookingTicket> { it.date }
                    .thenBy { parseClock(it.startTime)?.let { t -> t.hour * 60 + t.minute } ?: Int.MAX_VALUE }
                    .thenBy { it.id },
            )

        val nearest = eligible.firstOrNull()
        if (nearest == null) {
            return WidgetSnapshot(
                state = WidgetDisplayState.EMPTY,
                owner = owner,
                bookingId = null,
                fieldId = null,
                title = "Chưa có lịch chơi sắp tới",
                dateTimeText = "Khám phá & đặt sân nhanh",
                locationText = if (isCacheFallback) "Đang ngoại tuyến (đệm cục bộ)" else "Sẵn sàng đặt lịch mới",
                badgeText = "Trống",
                subtitleNote = "Nhấn để mở ứng dụng SPORTY.",
                isCacheFallback = isCacheFallback,
            )
        }

        val isPending = nearest.isPendingPayment || nearest.paymentStatus.equals("pending_payment", ignoreCase = true)
        val displayTitle = if (hideFieldName) {
            val sport = nearest.fieldType.ifBlank { "Thể thao" }
            "Lịch đặt sân ($sport)"
        } else {
            nearest.fieldName.ifBlank { "Sân thể thao" }
        }
        val dateText = Formatters.dateDisplay(nearest.date)
        val timeRange = "${nearest.startTime.take(5)} – ${nearest.endTime.take(5)}"
        val branch = nearest.branchName.ifBlank { "Chi nhánh SPORTY" }
        val badgeText = if (isPending) {
            "Chờ thanh toán — chưa phải vé vào sân"
        } else {
            "Sắp tới • Đã xác nhận"
        }
        val note = buildString {
            if (isPending) {
                append("Thanh toán để nhận QR check-in")
            } else {
                append("Nhấn để mở chi tiết lịch & QR trong app")
            }
            if (isCacheFallback) append(" • ngoại tuyến")
        }

        return WidgetSnapshot(
            state = if (isPending) WidgetDisplayState.PENDING_PAYMENT else WidgetDisplayState.UPCOMING,
            owner = owner,
            bookingId = nearest.id,
            fieldId = nearest.fieldId,
            title = displayTitle,
            dateTimeText = "$timeRange • $dateText",
            locationText = branch,
            badgeText = badgeText,
            subtitleNote = note,
            isCacheFallback = isCacheFallback,
        )
    }

    private fun parseClock(raw: String?): LocalTime? {
        if (raw.isNullOrBlank()) return null
        val m = clockRegex.find(raw) ?: return null
        val h = m.groupValues[1].toIntOrNull() ?: return null
        val min = m.groupValues[2].toIntOrNull() ?: return null
        return runCatching { LocalTime.of(h, min) }.getOrNull()
    }
}
