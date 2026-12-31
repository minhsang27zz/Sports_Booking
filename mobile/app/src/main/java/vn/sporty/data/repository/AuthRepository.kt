package vn.sporty.data.repository

import com.google.gson.JsonObject
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import vn.sporty.data.local.SessionManager
import vn.sporty.data.remote.ApiClient
import vn.sporty.data.remote.ApiException
import vn.sporty.data.remote.JsonMappers
import vn.sporty.data.remote.SocketManager
import vn.sporty.data.remote.getObjectOrNull
import vn.sporty.data.remote.getStringOrNull
import vn.sporty.domain.model.AuthSession
import vn.sporty.domain.model.CustomerProfile
import vn.sporty.domain.model.isCustomerRole

class AuthRepository(
    private val api: ApiClient,
    private val sessionManager: SessionManager,
    private val socketManager: SocketManager,
) {
    private val _session = MutableStateFlow(sessionManager.readSession())
    val session: StateFlow<AuthSession?> = _session.asStateFlow()

    val currentToken: String?
        get() = _session.value?.token

    val currentUser: CustomerProfile?
        get() = _session.value?.user

    val ownerKey: String
        get() = _session.value?.user?.id?.let { "user:$it" } ?: "guest"

    fun restoreAndConnectSocket() {
        val current = _session.value
        if (current != null && isCustomerRole(current.user.role, current.user.roleId)) {
            socketManager.connect(current.token, current.user.favoriteSports)
        } else {
            if (current != null) {
                sessionManager.clear()
                _session.value = null
            }
            socketManager.connect(null)
        }
    }

    suspend fun login(usernameOrEmail: String, password: String): AuthSession {
        val body = JsonObject().apply {
            addProperty("username", usernameOrEmail.trim())
            addProperty("password", password)
        }
        val res = api.postJson("auth/login", body)
        val token = res.getStringOrNull("token").orEmpty()
        val userObj = res.getObjectOrNull("user")
            ?: throw ApiException(500, "Máy chủ không trả về thông tin tài khoản.")
        val profile = JsonMappers.parseProfile(userObj)
        if (!isCustomerRole(profile.role, profile.roleId)) {
            throw ApiException(
                403,
                "Ứng dụng SPORTY Mobile chỉ dành cho Khách hàng đặt sân. Vui lòng sử dụng cổng Website Quản trị cho tài khoản Nhân viên / Admin.",
            )
        }
        if (token.isBlank()) {
            throw ApiException(500, "Thiếu mã phiên đăng nhập từ máy chủ.")
        }
        val newSession = AuthSession(token = token, user = profile)
        sessionManager.saveSession(newSession)
        _session.value = newSession
        socketManager.updateAuth(token, profile.favoriteSports)
        return newSession
    }

    suspend fun register(
        username: String,
        password: String,
        fullName: String,
        phone: String,
        email: String,
    ): String {
        val body = JsonObject().apply {
            addProperty("username", username.trim())
            addProperty("password", password)
            addProperty("full_name", fullName.trim())
            addProperty("fullname", fullName.trim())
            addProperty("phone", phone.trim())
            addProperty("email", email.trim())
        }
        val res = api.postJson("auth/register", body)
        return res.getStringOrNull("message") ?: "Đăng ký thành công! Vui lòng đăng nhập."
    }

    suspend fun refreshProfile(): CustomerProfile? {
        val tok = currentToken ?: return null
        val res = api.getJson("auth/profile", token = tok)
        val userObj = res.getObjectOrNull("user") ?: res.getObjectOrNull("data") ?: return _session.value?.user
        val profile = JsonMappers.parseProfile(userObj)
        if (!isCustomerRole(profile.role, profile.roleId)) {
            logout()
            throw ApiException(403, "Tài khoản không thuộc quyền khách hàng.")
        }
        val updated = AuthSession(token = tok, user = profile)
        sessionManager.saveSession(updated)
        _session.value = updated
        socketManager.updateAuth(tok, profile.favoriteSports)
        return profile
    }

    suspend fun updateProfile(
        fullName: String,
        phone: String,
        email: String,
        favoriteSports: List<String>? = null,
    ): CustomerProfile {
        val tok = currentToken ?: throw ApiException(401, "Vui lòng đăng nhập.")
        val body = JsonObject().apply {
            addProperty("full_name", fullName.trim())
            addProperty("fullname", fullName.trim())
            addProperty("phone", phone.trim())
            addProperty("email", email.trim())
            if (favoriteSports != null) {
                addProperty("favorite_sports", favoriteSports.joinToString(","))
            }
        }
        val res = api.putJson("auth/profile", body, token = tok)
        val userObj = res.getObjectOrNull("user") ?: return refreshProfile()
            ?: throw ApiException(500, "Không cập nhật được hồ sơ.")
        val profile = JsonMappers.parseProfile(userObj)
        val updated = AuthSession(token = tok, user = profile)
        sessionManager.saveSession(updated)
        _session.value = updated
        socketManager.updateAuth(tok, profile.favoriteSports)
        return profile
    }

    fun logout() {
        sessionManager.clear()
        _session.value = null
        socketManager.updateAuth(null, emptyList())
    }
}
