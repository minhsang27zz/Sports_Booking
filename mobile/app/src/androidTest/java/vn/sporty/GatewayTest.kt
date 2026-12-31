package vn.sporty

import com.google.gson.JsonObject
import java.time.LocalDate
import kotlinx.coroutines.runBlocking
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import vn.sporty.data.remote.ApiClient
import vn.sporty.data.remote.ApiException
import vn.sporty.data.remote.JsonMappers
import vn.sporty.domain.model.isCustomerRole
import vn.sporty.domain.model.vnToday

class GatewayTest {
    private fun clientFor(respond: (Request) -> Pair<Int, String>): ApiClient =
        ApiClient(
            baseUrl = "http://127.0.0.1:5000",
            okHttpClient = OkHttpClient.Builder()
                .addInterceptor { chain ->
                    val request = chain.request()
                    val (status, text) = respond(request)
                    Response.Builder()
                        .request(request)
                        .protocol(Protocol.HTTP_1_1)
                        .code(status)
                        .message("test")
                        .body(text.toResponseBody("application/json".toMediaType()))
                        .build()
                }
                .build(),
        )

    @Test
    fun restrictedAccountsBlocked() = runBlocking {
        for (role in listOf("admin", "staff", "unknown")) {
            val api = clientFor { 200 to """{"success":true,"user":{"id":8,"role":"$role"},"token":"test"}""" }
            val res = api.postJson("auth/login", JsonObject())
            val profile = JsonMappers.parseProfile(res.getAsJsonObject("user"))
            assertFalse(isCustomerRole(profile.role, profile.roleId))
        }
    }

    @Test
    fun conflictHasNoRetry() = runBlocking {
        var requests = 0
        val api = clientFor {
            requests++
            409 to """{"success":false,"message":"Slot held"}"""
        }
        val err = runCatching { api.postJson("booking-holds/hold", JsonObject(), token = "tok") }
            .exceptionOrNull() as ApiException
        assertEquals(409, err.code)
        assertEquals(1, requests)
    }

    @Test
    fun checkoutAndBookingsMeContract() = runBlocking {
        val day = vnToday().plusDays(1)
        val calls = mutableListOf<String>()
        val api = clientFor { req ->
            calls.add(req.url.encodedPath)
            val data = when (req.url.encodedPath) {
                "/api/bookings/me" ->
                    """{"success":true,"data":[{"id":5,"booking_code":"S5","booking_date":"$day","start_time":"18:00","end_time":"19:00","payment_status":"pending_payment","total_price":90000}]}"""
                "/api/payment/request" ->
                    """{"success":true,"qrUrl":"/qr","accountNo":"0123","accountName":"SPORTY","bookingCode":"S5","amount":90000}"""
                else -> """{"success":true}"""
            }
            if (req.header("Authorization") == "Bearer sample") 200 to data else 401 to """{"message":"Unauthorized"}"""
        }
        val mine = api.getJson("bookings/me", token = "sample").getAsJsonArray("data")
        val ticket = JsonMappers.parseBookingTicket(mine[0].asJsonObject)
        assertEquals("S5", ticket.bookingCode)
        val qr = JsonMappers.parseVietQr(api.postJson("payment/request", JsonObject(), token = "sample"))
        assertEquals(90000L, qr.amount)
        assertTrue(calls.contains("/api/bookings/me"))
    }
}
