package vn.sporty

import java.time.LocalDate
import java.time.LocalDateTime
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import vn.sporty.domain.model.BookingTicket
import vn.sporty.domain.model.WidgetDisplayState
import vn.sporty.widget.WidgetBookingSelector

class WidgetSelectorTest {
    private val now = LocalDateTime.of(2026, 12, 21, 14, 0)

    private fun ticket(
        id: Int,
        date: String,
        start: String,
        end: String,
        fieldName: String = "Sân Số 1",
        paymentStatus: String = "paid",
        rawStatus: String = "confirmed",
        bookingStatus: String = "Đã xác nhận",
        isCheckedIn: Boolean = false,
    ) = BookingTicket(
        id = id,
        bookingCode = "SECRET_CODE_$id",
        userId = 5,
        fieldId = 2,
        fieldName = fieldName,
        fieldType = "Bóng đá",
        branchName = "Chi nhánh Q7",
        date = LocalDate.parse(date),
        startTime = start,
        endTime = end,
        slots = listOf("$start - $end"),
        totalPrice = 200_000L,
        bookingStatus = bookingStatus,
        rawStatus = rawStatus,
        paymentStatus = paymentStatus,
        isCheckedIn = isCheckedIn,
    )

    @Test
    fun signedOutWipesAllBookingInfo() {
        val snap = WidgetBookingSelector.selectSnapshot(
            isSignedIn = false,
            owner = "guest",
            bookings = listOf(ticket(1, "2026-12-22", "18:00", "19:00")),
            isCacheFallback = false,
            hideFieldName = false,
            now = now,
        )
        assertEquals(WidgetDisplayState.SIGNED_OUT, snap.state)
        assertNull(snap.bookingId)
        assertFalse(snap.title.contains("Sân Số 1"))
    }

    @Test
    fun excludesCancelledCompletedEndedAndPicksNearestWithSafePrivacy() {
        val bookings = listOf(
            ticket(1, "2026-12-21", "11:00", "12:00"), // ended today
            ticket(2, "2026-12-22", "17:00", "18:00", bookingStatus = "Đã hủy", rawStatus = "cancelled", paymentStatus = "cancelled"),
            ticket(3, "2026-12-22", "18:00", "19:00", isCheckedIn = true),
            ticket(4, "2026-12-23", "19:00", "20:00", fieldName = "Sân Ưu Tiên", paymentStatus = "pending_payment", bookingStatus = "Chờ thanh toán"),
            ticket(5, "2026-12-24", "20:00", "21:00", fieldName = "Sân Muộn Hơn"),
        )
        val snap = WidgetBookingSelector.selectSnapshot(
            isSignedIn = true,
            owner = "user:5",
            bookings = bookings,
            isCacheFallback = true,
            hideFieldName = true,
            now = now,
        )
        assertEquals(WidgetDisplayState.PENDING_PAYMENT, snap.state)
        assertEquals(4, snap.bookingId)
        assertTrue(snap.badgeText.contains("chưa phải vé vào sân"))
        assertFalse(snap.title.contains("Sân Ưu Tiên"))
        assertFalse(snap.subtitleNote.contains("SECRET_CODE"))
    }
}
