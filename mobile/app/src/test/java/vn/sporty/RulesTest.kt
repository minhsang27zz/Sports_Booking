package vn.sporty

import com.google.gson.JsonParser
import java.time.LocalDate
import java.time.LocalDateTime
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import vn.sporty.data.remote.JsonMappers
import vn.sporty.domain.model.BookingStatusGroup
import vn.sporty.domain.model.BookingTicket
import vn.sporty.domain.model.SportCategory
import vn.sporty.domain.model.classifyBookingGroup
import vn.sporty.domain.model.endTimeOfSlot
import vn.sporty.domain.model.isCustomerRole
import vn.sporty.domain.model.isSlotElapsed
import vn.sporty.domain.model.vnToday
import vn.sporty.domain.util.Formatters

class RulesTest {
    private val date = LocalDate.of(2030, 1, 1)

    @Test
    fun customerRolesAcceptedAndStaffAdminRejected() {
        listOf("USER", "customer", "3").forEach { assertTrue("Expected customer role for $it", isCustomerRole(it, null)) }
        listOf("ADMIN", "staff", "1", "2", "manager", "", "user_admin").forEach {
            assertFalse("Expected rejected role for $it", isCustomerRole(it, null))
        }
        assertFalse(isCustomerRole("user", 1))
        assertFalse(isCustomerRole("user", 2))
        assertTrue(isCustomerRole("", 3))
    }

    @Test
    fun slotBoundariesAndWrapAround() {
        val now = LocalDateTime.of(2030, 1, 1, 8, 0)
        assertTrue(isSlotElapsed(date, "08:00", now))
        assertFalse(isSlotElapsed(date, "09:00", now))
        assertEquals("23:00", endTimeOfSlot("22:00"))
        assertEquals("00:00", endTimeOfSlot("23:00"))
    }

    @Test
    fun bookingStatusClassificationCoversAllFiveTabs() {
        val base = BookingTicket(
            id = 1,
            bookingCode = "SP203001011001",
            userId = 5,
            fieldId = 2,
            fieldName = "Sân A",
            date = vnToday().plusDays(1),
            startTime = "18:00",
            endTime = "19:00",
            slots = listOf("18:00 - 19:00"),
            totalPrice = 150000L,
            bookingStatus = "Đã duyệt",
            rawStatus = "confirmed",
            paymentStatus = "paid",
        )

        assertEquals(BookingStatusGroup.UPCOMING, base.group)
        assertEquals(BookingStatusGroup.PENDING_PAYMENT, base.copy(paymentStatus = "pending_payment").group)
        assertEquals(BookingStatusGroup.CANCELLED, base.copy(bookingStatus = "Đã huỷ").group)
        assertEquals(BookingStatusGroup.CANCELLED, base.copy(paymentStatus = "cancelled").group)
        assertEquals(BookingStatusGroup.COMPLETED, base.copy(isCheckedIn = true).group)
        assertEquals(BookingStatusGroup.COMPLETED, base.copy(date = vnToday().minusDays(1)).group)
    }

    @Test
    fun distanceFormattingMetersUnderOneKmAndKilometersOverOneKm() {
        val q1Lat = 10.7716
        val q1Lng = 106.7012
        val q7Lat = 10.7292
        val q7Lng = 106.7198
        val metersSame = Formatters.haversineMeters(q1Lat, q1Lng, 10.7730, 106.7012)
        assertTrue(metersSame < 1000.0)
        assertTrue(Formatters.distanceShortLabel(metersSame).endsWith(" m"))

        val metersQ1ToQ7 = Formatters.haversineMeters(q1Lat, q1Lng, q7Lat, q7Lng)
        assertTrue(metersQ1ToQ7 > 4000.0 && metersQ1ToQ7 < 6500.0)
        assertTrue(Formatters.distanceShortLabel(metersQ1ToQ7).endsWith(" km"))
        assertTrue(Formatters.distanceStraightLineNote(metersQ1ToQ7).contains("đường thẳng"))
    }

    @Test
    fun assetUrlAndSportCategoriesNormalizeCleanly() {
        assertNull(Formatters.resolveAssetUrl(null))
        val resolved = Formatters.resolveAssetUrl("/soccer_bg.png", "http://10.0.2.2:5000")
        assertEquals("http://10.0.2.2:5000/soccer_bg.png", resolved)
        assertEquals(
            "http://10.0.2.2:5000/badminton_bg.png",
            Formatters.resolveAssetUrl("http://localhost:5173/badminton_bg.png", "http://10.0.2.2:5000"),
        )
        assertEquals(SportCategory.PICKLEBALL, SportCategory.fromRaw("Pickleball"))
        assertEquals(SportCategory.FOOTBALL, SportCategory.fromRaw("Bóng Đá"))
        assertEquals(SportCategory.BADMINTON, SportCategory.fromRaw("Cầu Lông"))
    }

    @Test
    fun jsonMappersHandleBackendFieldBookingAndSlotContracts() {
        val fieldJson = JsonParser.parseString(
            """{"id":7,"branch_id":2,"name":"Sân bóng đá Mini C","type":"Bóng Đá","price_per_hour":180000,"image_url":"/soccer_bg.png","branch_name":"SPORTY Quận 7","rating":4.8,"review_count":5}""",
        ).asJsonObject
        val field = JsonMappers.parseField(fieldJson)
        assertEquals(7, field.id)
        assertEquals(180000L, field.pricePerHour)
        assertEquals(4.8, field.rating ?: 0.0, 0.01)
        assertEquals(5, field.reviewCount)

        val bookedJson = JsonParser.parseString(
            """{"bookedSlots":["06:00","07:00"],"heldSlots":["06:00"],
                "slotPriceMap":{"06:00":{"effectivePrice":180000},"07:00":{"effectivePrice":200000},
                "08:00":{"effectivePrice":220000,"isTournamentBlocked":true},"09:00":{"effectivePrice":160000,"basePrice":200000,"isDynamicPrice":true}}}""",
        ).asJsonObject
        val slots = JsonMappers.parseSlotItems(bookedJson, null, vnToday().plusDays(1), 200000L)
        assertEquals("Đang giữ", slots.first { it.startTime == "06:00" }.blockedReason)
        assertEquals("Đã đặt", slots.first { it.startTime == "07:00" }.blockedReason)
        assertEquals("Giải đấu", slots.first { it.startTime == "08:00" }.blockedReason)
        val openSlot = slots.first { it.startTime == "09:00" }
        assertTrue(openSlot.isSelectable)
        assertEquals(160000L, openSlot.effectivePrice)

        val bookingJson = JsonParser.parseString(
            """{"id":42,"user_id":9,"field_id":7,"booking_code":"SP203001019999","booking_date":"2030-01-02","start_time":"19:00","end_time":"20:00","total_price":180000,"booking_status":"Chờ thanh toán","payment_status":"pending_payment"}""",
        ).asJsonObject
        val ticket = JsonMappers.parseBookingTicket(bookingJson)
        assertEquals(42, ticket.id)
        assertEquals("SP203001019999", ticket.bookingCode)
        assertEquals(BookingStatusGroup.PENDING_PAYMENT, ticket.group)
    }

    @Test
    fun bookingTicketLocalDateRoundTripInGsonCache() {
        val sampleDate = LocalDate.of(2026, 12, 23)
        val ticket = BookingTicket(
            id = 10,
            bookingCode = "SP202612218761",
            userId = 4,
            fieldId = 8,
            fieldName = "Sân Pickleball Arena Q1",
            date = sampleDate,
            startTime = "19:00",
            endTime = "20:00",
            slots = listOf("19:00 - 20:00"),
            totalPrice = 102000L,
            bookingStatus = "Chờ thanh toán",
            rawStatus = "pending",
            paymentStatus = "pending_payment",
        )
        val serialized = JsonMappers.gson.toJson(ticket)
        val restored = JsonMappers.gson.fromJson(serialized, BookingTicket::class.java)
        assertEquals(sampleDate, restored.date)
        assertEquals("23/12/2026", Formatters.dateDisplay(restored.date))
    }

    @Test
    fun parseBookingTicketExtractsClockFromIsoEpochTime() {
        val isoBookingJson = JsonParser.parseString(
            """{"id":99,"user_id":9,"field_id":5,"booking_code":"SP99","booking_date":"2026-12-25T00:00:00.000Z","start_time":"1970-01-01T18:00:00.000Z","end_time":"1970-01-01T19:00:00.000Z","time_slots":"1970-01-01T18:00:00.000Z - 1970-01-01T19:00:00.000Z","total_price":200000,"payment_status":"paid"}""",
        ).asJsonObject
        val ticket = JsonMappers.parseBookingTicket(isoBookingJson)
        assertEquals("18:00", ticket.startTime)
        assertEquals("19:00", ticket.endTime)
        assertEquals(listOf("18:00 - 19:00"), ticket.slots)
    }

    @Test
    fun formattingMatchesVietnameseExpectations() {
        assertEquals("150.000 ₫", Formatters.vnd(150000L))
        assertEquals("01/01/2030", Formatters.dateDisplay(date))
        assertEquals("05:00", Formatters.countdown(300L))
        assertEquals(BookingStatusGroup.CANCELLED, classifyBookingGroup(date, "Đã huỷ", "cancelled", "cancelled", false, date))
    }
}
