package vn.sporty.data.remote

import com.google.gson.JsonElement
import com.google.gson.JsonObject
import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.RequestBody.Companion.toRequestBody
import retrofit2.Retrofit
import vn.sporty.BuildConfig

class ApiClient(
    baseUrl: String = BuildConfig.SERVER,
    okHttpClient: OkHttpClient = defaultOkHttpClient(),
) {
    private val api: SportyApi = Retrofit.Builder()
        .baseUrl(baseUrl.trimEnd('/') + "/api/")
        .client(okHttpClient)
        .build()
        .create(SportyApi::class.java)

    private val jsonMediaType = "application/json; charset=utf-8".toMediaType()

    suspend fun getJson(path: String, token: String? = null): JsonObject =
        execute(method = "GET", path = path, token = token, body = null)

    suspend fun postJson(path: String, body: JsonObject = JsonObject(), token: String? = null): JsonObject =
        execute(method = "POST", path = path, token = token, body = body)

    suspend fun putJson(path: String, body: JsonObject = JsonObject(), token: String? = null): JsonObject =
        execute(method = "PUT", path = path, token = token, body = body)

    private suspend fun execute(
        method: String,
        path: String,
        token: String?,
        body: JsonObject?,
    ): JsonObject = withContext(Dispatchers.IO) {
        val cleanPath = path.trimStart('/')
        val authHeader = token?.takeIf { it.isNotBlank() }?.let { "Bearer $it" }
        val response = try {
            when (method) {
                "GET" -> api.get(cleanPath, authHeader)
                "PUT" -> api.put(cleanPath, authHeader, (body?.toString() ?: "{}").toRequestBody(jsonMediaType))
                else -> api.post(cleanPath, authHeader, (body?.toString() ?: "{}").toRequestBody(jsonMediaType))
            }
        } catch (io: IOException) {
            throw ApiException(0, "Không thể kết nối tới máy chủ SPORTY. Vui lòng kiểm tra mạng.", isNetworkError = true)
        } catch (t: Throwable) {
            throw ApiException(0, t.message ?: "Lỗi kết nối máy chủ", isNetworkError = true)
        }

        val raw = (response.body() ?: response.errorBody())?.use { it.string() }.orEmpty()
        val parsedEl: JsonElement? = runCatching { JsonMappers.gson.fromJson(raw, JsonElement::class.java) }.getOrNull()
        val obj = when {
            parsedEl == null || parsedEl.isJsonNull -> null
            parsedEl.isJsonObject -> parsedEl.asJsonObject
            parsedEl.isJsonArray -> JsonObject().apply {
                addProperty("success", true)
                add("data", parsedEl.asJsonArray)
            }
            else -> null
        }

        if (!response.isSuccessful) {
            val defaultMsg = when (response.code()) {
                401 -> "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại."
                403 -> "Tài khoản không có quyền thực hiện thao tác này."
                404 -> "Không tìm thấy dữ liệu yêu cầu."
                409 -> "Khung giờ hoặc giao dịch vừa bị xung đột. Vui lòng tải lại."
                in 500..599 -> "Máy chủ đang bận, vui lòng thử lại sau."
                else -> "Yêu cầu thất bại (${response.code()})."
            }
            throw ApiException(response.code(), JsonMappers.extractErrorMessage(raw, defaultMsg))
        }

        if (obj == null) {
            throw ApiException(response.code(), "Phản hồi từ máy chủ không đúng định dạng JSON.")
        }

        val successField = obj.getBooleanOrNull("success")
        if (successField == false) {
            throw ApiException(
                response.code(),
                JsonMappers.extractErrorMessage(raw, "Yêu cầu không thành công."),
            )
        }

        obj
    }

    companion object {
        fun defaultOkHttpClient(): OkHttpClient = OkHttpClient.Builder()
            .retryOnConnectionFailure(true)
            .followRedirects(false)
            .connectTimeout(8, TimeUnit.SECONDS)
            .readTimeout(45, TimeUnit.SECONDS)
            .writeTimeout(30, TimeUnit.SECONDS)
            .build()
    }
}
