package vn.sporty

import com.google.gson.JsonParser
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Test
import vn.sporty.data.remote.JsonMappers
import vn.sporty.data.repository.PassportJsonParser
import vn.sporty.domain.model.VoucherFilter

class PassportParserTest {

    @Test
    fun parsesLoyaltyAndRealTierProgress() {
        val json = """
        {
          "success": true,
          "data": {
            "user_id": 15,
            "loyalty_points": 420,
            "loyalty_tier": "SILVER",
            "next_tier": "GOLD",
            "next_tier_threshold": 1000,
            "points_to_next_tier": 580,
            "referral_code": "REF_MINHSANG_15",
            "transactions": [
              {"id": 1, "points_delta": 50, "reason_type": "BOOKING", "description": "Đặt sân", "balance_after": 420}
            ]
          }
        }
        """.trimIndent()
        val parsed = PassportJsonParser.parseLoyaltyResponse(JsonParser.parseString(json).asJsonObject)
        assertEquals(15, parsed.userId)
        assertEquals(420, parsed.points)
        assertEquals("SILVER", parsed.tier)
        assertEquals("GOLD", parsed.nextTier)
        assertEquals(1000, parsed.nextTierThreshold)
        assertEquals(580, parsed.pointsToNextTier)
        assertEquals("REF_MINHSANG_15", parsed.referralCode)
        assertEquals(1, parsed.transactions.size)
    }

    @Test
    fun stripsTournamentsAndQrAndDeduplicatesSnakeCamelWallet() {
        val walletJson = """
        {
          "success": true,
          "data": {
            "court_credits": [
              {"id": 10, "code": "CRD-10", "description": "Hoàn sân", "credit_amount": 150000, "end_at": "2028-01-01T00:00:00Z"}
            ],
            "courtCredits": [
              {"id": 10, "code": "CRD-10", "description": "Hoàn sân", "creditAmount": 150000, "endAt": "2028-01-01T00:00:00Z"}
            ],
            "personal_vouchers": [
              {"id": 21, "voucher_code": "VIP20", "title": "Giảm 20%", "discount_percent": 20, "max_discount_amount": 50000, "end_at": "2028-01-01T00:00:00Z"},
              {"id": 22, "voucher_code": "USED10", "title": "Đã dùng", "usage_limit": 1, "used_count": 1},
              {"id": 23, "voucher_code": "OLD05", "title": "Hết hạn", "end_at": "2020-01-01T00:00:00Z"},
              {"id": 24, "voucher_code": "MYSTERY", "title": "Thiếu trạng thái"}
            ],
            "personalVouchers": [
              {"id": 21, "voucherCode": "VIP20", "title": "Giảm 20%", "discountPercent": 20, "maxDiscountAmount": 50000, "endAt": "2028-01-01T00:00:00Z"}
            ],
            "tournaments": [
              {"id": 999, "title": "Giải nội bộ bí mật", "qrPayload": "SECRET_TOURNAMENT_QR", "token": "SECRET_TOK"}
            ],
            "registered_tournaments": [
              {"id": 888, "qr_code": "ANOTHER_SECRET"}
            ]
          }
        }
        """.trimIndent()
        val parts = PassportJsonParser.parseSanitizedWalletResponse(JsonParser.parseString(walletJson).asJsonObject)
        assertEquals(1, parts.credits.size)
        assertEquals(150_000L, parts.credits.first().creditAmountVnd)
        assertEquals(4, parts.personalVouchers.size)

        val byCode = parts.personalVouchers.associateBy { it.code }
        assertEquals(VoucherFilter.AVAILABLE, byCode["VIP20"]?.filterState)
        assertEquals(VoucherFilter.USED, byCode["USED10"]?.filterState)
        assertEquals(VoucherFilter.EXPIRED, byCode["OLD05"]?.filterState)
        assertEquals(VoucherFilter.NEEDS_CHECK, byCode["MYSTERY"]?.filterState)
        assertEquals("Cần kiểm tra khi đặt sân", byCode["MYSTERY"]?.stateLabel)

        val serialized = JsonMappers.gson.toJson(parts)
        assertFalse(serialized.contains("SECRET_TOURNAMENT_QR"))
        assertFalse(serialized.contains("SECRET_TOK"))
        assertFalse(serialized.contains("ANOTHER_SECRET"))
    }

    @Test
    fun parsesPublicPromotionsSeparately() {
        val promoJson = """
        {
          "success": true,
          "data": [
            {"id": 5, "code": "MORNING15", "campaignTitle": "Ưu đãi sáng", "discountPercent": 15, "maxDiscountAmount": 40000, "branchName": "Quận 1"}
          ]
        }
        """.trimIndent()
        val promos = PassportJsonParser.parsePublicPromotions(JsonParser.parseString(promoJson).asJsonObject)
        assertEquals(1, promos.size)
        assertEquals("MORNING15", promos.first().code)
        assertNotNull(promos.first().maxDiscountVnd)
    }
}
