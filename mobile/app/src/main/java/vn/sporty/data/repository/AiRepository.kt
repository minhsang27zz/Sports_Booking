package vn.sporty.data.repository

import com.google.gson.JsonArray
import com.google.gson.JsonObject
import com.google.gson.reflect.TypeToken
import java.util.UUID
import vn.sporty.data.local.AiMessageEntity
import vn.sporty.data.local.SportyCacheDao
import vn.sporty.data.remote.ApiClient
import vn.sporty.data.remote.ApiException
import vn.sporty.data.remote.JsonMappers
import vn.sporty.data.remote.getArrayOrNull
import vn.sporty.data.remote.getBooleanOrNull
import vn.sporty.data.remote.getIntOrNull
import vn.sporty.data.remote.getObjectOrNull
import vn.sporty.data.remote.getStringList
import vn.sporty.data.remote.getStringOrNull
import vn.sporty.domain.model.AiChatMessage
import vn.sporty.domain.model.AiOption
import vn.sporty.domain.model.AiProposal

data class OllamaHealthStatus(
    val healthy: Boolean,
    val model: String,
    val latencyMs: Int?,
)

class AiRepository(
    private val api: ApiClient,
    private val dao: SportyCacheDao,
    private val authRepository: AuthRepository,
) {
    private fun ownerKey(): String = authRepository.ownerKey

    suspend fun loadHistory(): Pair<String, List<AiChatMessage>> {
        val rows = dao.getAiMessages(ownerKey())
        val sid = rows.lastOrNull { it.sessionId.isNotBlank() }?.sessionId ?: ""
        val listType = object : TypeToken<List<String>>() {}.type
        val optType = object : TypeToken<List<AiOption>>() {}.type
        val messages = rows.map { e ->
            AiChatMessage(
                id = e.id,
                isUser = e.isUser,
                text = e.text,
                route = e.route,
                proposal = e.proposalJson?.let {
                    runCatching { JsonMappers.gson.fromJson(it, AiProposal::class.java) }.getOrNull()
                },
                options = e.optionsJson?.let {
                    runCatching { JsonMappers.gson.fromJson<List<AiOption>>(it, optType) }.getOrNull()
                } ?: emptyList(),
                suggestions = e.suggestionsJson?.let {
                    runCatching { JsonMappers.gson.fromJson<List<String>>(it, listType) }.getOrNull()
                } ?: emptyList(),
                holdToken = e.holdToken,
                expiresAt = e.expiresAt,
                bookingId = e.bookingId,
                bookingCode = e.bookingCode,
                createdAt = e.createdAt,
            )
        }
        return sid to messages
    }

    suspend fun clearHistory() = dao.clearAiMessages(ownerKey())

    suspend fun checkHealth(): OllamaHealthStatus {
        return runCatching {
            val res = api.getJson("ai/health-ollama")
            OllamaHealthStatus(
                healthy = res.getBooleanOrNull("healthy") ?: res.getBooleanOrNull("ok") ?: true,
                model = res.getStringOrNull("configured_model") ?: "sporty-booking-agent",
                latencyMs = res.getIntOrNull("latency_ms"),
            )
        }.getOrElse {
            OllamaHealthStatus(healthy = false, model = "sporty-booking-agent", latencyMs = null)
        }
    }

    suspend fun sendMessage(
        message: String,
        sessionId: String,
        userLat: Double? = null,
        userLng: Double? = null,
    ): Pair<String, AiChatMessage> {
        val clean = message.trim()
        val userMsg = AiChatMessage(
            id = UUID.randomUUID().toString(),
            isUser = true,
            text = clean,
        )
        persistMessage(sessionId, userMsg)

        val body = JsonObject().apply {
            addProperty("message", clean)
            if (sessionId.isNotBlank()) addProperty("session_id", sessionId)
            if (userLat != null && userLng != null) {
                addProperty("lat", userLat)
                addProperty("lng", userLng)
            }
        }
        val res = api.postJson("ai/chat", body, token = authRepository.currentToken)
        val nextSid = res.getStringOrNull("session_id") ?: sessionId
        val replyMsg = parseAssistantResponse(res)
        persistMessage(nextSid, replyMsg)
        return nextSid to replyMsg
    }

    suspend fun confirmHold(sessionId: String, proposalId: String): Pair<String, AiChatMessage> {
        val tok = authRepository.currentToken ?: throw ApiException(401, "Vui lòng đăng nhập để giữ chỗ qua trợ lý AI.")
        val body = JsonObject().apply {
            addProperty("session_id", sessionId)
            addProperty("proposal_id", proposalId)
        }
        val res = api.postJson("ai/agent/confirm-hold", body, token = tok)
        val nextSid = res.getStringOrNull("session_id") ?: sessionId
        val msg = parseAssistantResponse(res)
        persistMessage(nextSid, msg)
        return nextSid to msg
    }

    suspend fun checkoutProposal(sessionId: String, proposalId: String): CheckoutAiResult {
        val tok = authRepository.currentToken ?: throw ApiException(401, "Vui lòng đăng nhập để tạo đơn thanh toán.")
        val body = JsonObject().apply {
            addProperty("session_id", sessionId)
            addProperty("proposal_id", proposalId)
        }
        val res = api.postJson("ai/agent/checkout", body, token = tok)
        val nextSid = res.getStringOrNull("session_id") ?: sessionId
        val msg = parseAssistantResponse(res)
        persistMessage(nextSid, msg)
        val bookingId = res.getIntOrNull("bookingId") ?: res.getObjectOrNull("booking")?.getIntOrNull("id") ?: msg.bookingId ?: 0
        val bookingCode = res.getStringOrNull("bookingCode") ?: msg.bookingCode ?: ""
        return CheckoutAiResult(nextSid, msg, bookingId, bookingCode)
    }

    suspend fun cancelHold(sessionId: String, proposalId: String): Pair<String, AiChatMessage> {
        val tok = authRepository.currentToken ?: throw ApiException(401, "Vui lòng đăng nhập để hủy giữ chỗ.")
        val body = JsonObject().apply {
            addProperty("session_id", sessionId)
            addProperty("proposal_id", proposalId)
        }
        val res = api.postJson("ai/agent/cancel-hold", body, token = tok)
        val nextSid = res.getStringOrNull("session_id") ?: sessionId
        val msg = parseAssistantResponse(res)
        persistMessage(nextSid, msg)
        return nextSid to msg
    }

    private fun parseAssistantResponse(res: JsonObject): AiChatMessage {
        val reply = res.getStringOrNull("reply_message")
            ?: res.getStringOrNull("message")
            ?: "Tôi đã xử lý yêu cầu của bạn."
        val route = res.getStringOrNull("route") ?: ""
        val prop = res.getObjectOrNull("proposal")?.let { JsonMappers.parseAiProposal(it) }
        val optsArr = res.getArrayOrNull("options") ?: JsonArray()
        val options = optsArr.mapNotNull { if (it.isJsonObject) JsonMappers.parseAiOption(it.asJsonObject) else null }
        val suggestions = res.getStringList("suggestions")
        val holdObj = res.getObjectOrNull("hold")
        val holdToken = res.getStringOrNull("holdToken") ?: holdObj?.getStringOrNull("holdToken")
        val expiresAt = holdObj?.getStringOrNull("expiresAt") ?: res.getStringOrNull("expiresAt")
        val bookingId = res.getIntOrNull("bookingId")
        val bookingCode = res.getStringOrNull("bookingCode")
        return AiChatMessage(
            id = UUID.randomUUID().toString(),
            isUser = false,
            text = reply,
            route = route,
            proposal = prop,
            options = options,
            suggestions = suggestions,
            holdToken = holdToken,
            expiresAt = expiresAt,
            bookingId = bookingId,
            bookingCode = bookingCode,
        )
    }

    private suspend fun persistMessage(sessionId: String, msg: AiChatMessage) {
        dao.upsertAiMessage(
            AiMessageEntity(
                id = msg.id,
                owner = ownerKey(),
                sessionId = sessionId,
                isUser = msg.isUser,
                text = msg.text,
                route = msg.route,
                proposalJson = msg.proposal?.let { JsonMappers.gson.toJson(it) },
                optionsJson = if (msg.options.isEmpty()) null else JsonMappers.gson.toJson(msg.options),
                suggestionsJson = if (msg.suggestions.isEmpty()) null else JsonMappers.gson.toJson(msg.suggestions),
                holdToken = msg.holdToken,
                expiresAt = msg.expiresAt,
                bookingId = msg.bookingId,
                bookingCode = msg.bookingCode,
                createdAt = msg.createdAt,
            ),
        )
    }

    data class CheckoutAiResult(
        val sessionId: String,
        val message: AiChatMessage,
        val bookingId: Int,
        val bookingCode: String,
    )
}
