package vn.sporty

import java.time.LocalDate
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import vn.sporty.domain.analytics.WrappedCalculator
import vn.sporty.domain.model.BookingTicket
import vn.sporty.domain.model.WrappedPeriodScope
import vn.sporty.domain.model.WrappedPeriodType

class WrappedCalculatorTest {

    private fun ticket(
        id: Int,
        date: String,
        start: String = "18:00",
        end: String = "19:00",
        slots: List<String> = listOf("$start - $end"),
        totalHours: Int = 1,
        fieldType: String = "Bóng Đá",
        branchName: String = "SPORTY Thủ Đức",
        totalPrice: Long = 200_000L,
        discountAmount: Long = 0L,
        paymentStatus: String = "paid",
        bookingStatus: String = "Đã thanh toán",
        rawStatus: String = "confirmed",
        paidAt: String? = "${date}T10:00:00+07:00",
        isCheckedIn: Boolean = false,
        checkinStatus: String? = null,
    ) = BookingTicket(
        id = id,
        bookingCode = "SP-$id",
        userId = 7,
        fieldId = 1,
        fieldName = "Sân $id",
        fieldType = fieldType,
        branchId = 1,
        branchName = branchName,
        date = LocalDate.parse(date),
        startTime = start,
        endTime = end,
        slots = slots,
        totalHours = totalHours,
        originalPrice = totalPrice + discountAmount,
        discountAmount = discountAmount,
        totalPrice = totalPrice,
        bookingStatus = bookingStatus,
        rawStatus = rawStatus,
        paymentStatus = paymentStatus,
        paidAt = paidAt,
        checkinStatus = checkinStatus,
        isCheckedIn = isCheckedIn,
    )

    @Test
    fun excludesCancelledAndDeduplicatesIdsAndDiscontinuousSlots() {
        val list = listOf(
            // Valid with disconnected slots 07:00-08:00 and 19:00-20:00 (= 120m, NOT 13h)
            ticket(
                id = 1,
                date = "2026-12-10",
                start = "07:00",
                end = "20:00",
                slots = listOf("07:00 - 08:00", "19:00 - 20:00", "07:00 - 08:00"),
                totalHours = 2,
                totalPrice = 300_000L,
                isCheckedIn = true,
            ),
            // Duplicate booking record
            ticket(id = 1, date = "2026-12-10", totalPrice = 300_000L, isCheckedIn = true),
            // Cancelled must be excluded
            ticket(
                id = 2,
                date = "2026-12-12",
                totalPrice = 500_000L,
                bookingStatus = "Đã hủy",
                rawStatus = "cancelled",
                paymentStatus = "cancelled",
            ),
        )
        val report = WrappedCalculator.buildReport(list, WrappedPeriodType.MONTH, year = 2026, month = 12)
        assertEquals(1, report.bookingCount)
        assertEquals(120, report.bookedMinutes)
        assertEquals(1, report.playedCount)
        assertEquals(300_000L, report.paidOrderValueVnd)
    }

    @Test
    fun playedCountNeverInferredFromPaidOrPastDateOnly() {
        val list = listOf(
            // Paid & in past, but NO check-in / completed evidence
            ticket(id = 10, date = "2026-11-05", isCheckedIn = false, checkinStatus = null, rawStatus = "confirmed"),
            // Checked in -> counts as played
            ticket(id = 11, date = "2026-11-10", isCheckedIn = false, checkinStatus = "checked_in"),
            // Completed status -> counts as played
            ticket(id = 12, date = "2026-11-12", rawStatus = "completed", bookingStatus = "Hoàn thành"),
        )
        val report = WrappedCalculator.buildReport(list, WrappedPeriodType.MONTH, year = 2026, month = 11)
        assertEquals(3, report.bookingCount)
        assertEquals(2, report.playedCount)
    }

    @Test
    fun spendAttributedByPaidAtAndZeroPreviousOmitsPercent() {
        // Paid on 2026-12-28 for a match on 2027-01-03 -> Dec spend, Jan activity
        val crossMonth = ticket(
            id = 20,
            date = "2027-01-03",
            totalPrice = 420_000L,
            discountAmount = 50_000L,
            paidAt = "2026-12-28T15:30:00Z",
        )
        val decReport = WrappedCalculator.buildReport(listOf(crossMonth), WrappedPeriodType.MONTH, year = 2026, month = 12)
        assertEquals(0, decReport.bookingCount)
        assertEquals(420_000L, decReport.paidOrderValueVnd)
        assertFalse(decReport.paidComparison.hasPercent)

        val janReport = WrappedCalculator.buildReport(listOf(crossMonth), WrappedPeriodType.MONTH, year = 2027, month = 1)
        assertEquals(1, janReport.bookingCount)
        assertEquals(0L, janReport.paidOrderValueVnd)
        assertFalse(janReport.bookingComparison.hasPercent)
    }

    @Test
    fun handlesEmptyAccountAndIncompleteScopeNote() {
        val report = WrappedCalculator.buildReport(
            rawBookings = emptyList(),
            periodType = WrappedPeriodType.YEAR,
            year = 2026,
            scope = WrappedPeriodScope(loadedCount = 100, totalReported = 180, isComplete = false),
        )
        assertEquals(0, report.bookingCount)
        assertEquals(0, report.bookedMinutes)
        assertEquals(0, report.playedCount)
        assertEquals(0L, report.paidOrderValueVnd)
        assertNull(report.topSport)
        assertTrue(report.insights.any { it.contains("100") && it.contains("180") })
    }
}
