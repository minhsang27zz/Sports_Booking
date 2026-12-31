package vn.sporty.data.remote

import io.socket.client.IO
import io.socket.client.Socket
import java.net.URI
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import org.json.JSONObject
import vn.sporty.BuildConfig

enum class SocketConnectionState {
    DISCONNECTED,
    CONNECTING,
    CONNECTED,
    RECONNECTING,
}

sealed interface SportySocketEvent {
    data class SlotChanged(
        val eventName: String,
        val fieldId: Int,
        val date: String,
        val startTime: String,
    ) : SportySocketEvent

    data class BookingChanged(
        val eventName: String,
        val bookingId: Int,
        val bookingCode: String,
        val fieldId: Int,
        val paymentStatus: String?,
        val bookingStatus: String?,
    ) : SportySocketEvent

    data class PricingUpdated(
        val date: String?,
        val fieldIds: List<Int>,
        val action: String,
        val updatedCount: Int,
    ) : SportySocketEvent

    data class CheckInCompleted(
        val bookingId: Int,
        val bookingCode: String,
    ) : SportySocketEvent

    data class MarketingUpdated(
        val eventName: String,
    ) : SportySocketEvent

    data class NotificationReceived(
        val unreadCount: Int?,
        val title: String?,
    ) : SportySocketEvent

    data object Reconnected : SportySocketEvent
}

class SocketManager(private val serverUrl: String = BuildConfig.SERVER) {
    private var socket: Socket? = null
    private var currentToken: String? = null
    private var currentSports: List<String> = emptyList()
    private var hasConnectedOnce = false
    private val dedupeCache = LinkedHashMap<String, Long>()

    private val _connectionState = MutableStateFlow(SocketConnectionState.DISCONNECTED)
    val connectionState: StateFlow<SocketConnectionState> = _connectionState.asStateFlow()

    private val _events = MutableSharedFlow<SportySocketEvent>(extraBufferCapacity = 64)
    val events: SharedFlow<SportySocketEvent> = _events.asSharedFlow()

    @Synchronized
    fun connect(token: String?, favoriteSports: List<String> = emptyList()) {
        currentToken = token?.takeIf { it.isNotBlank() }
        currentSports = favoriteSports
        if (socket != null) {
            subscribeIfConnected()
            if (socket?.connected() == false) {
                socket?.connect()
            }
            return
        }

        _connectionState.value = SocketConnectionState.CONNECTING
        val options = IO.Options().apply {
            path = "/socket.io"
            transports = arrayOf("websocket", "polling")
            reconnection = true
            reconnectionAttempts = Int.MAX_VALUE
            reconnectionDelay = 1500
            reconnectionDelayMax = 10000
            timeout = 10000
            auth = currentToken?.let { mapOf("token" to it) } ?: emptyMap()
        }

        val instance = runCatching { IO.socket(URI.create(serverUrl.trimEnd('/')), options) }.getOrNull()
        if (instance == null) {
            _connectionState.value = SocketConnectionState.DISCONNECTED
            return
        }

        registerListeners(instance)
        socket = instance
        instance.connect()
    }

    @Synchronized
    fun updateAuth(token: String?, favoriteSports: List<String> = emptyList()) {
        val cleanToken = token?.takeIf { it.isNotBlank() }
        val changedToken = cleanToken != currentToken
        currentToken = cleanToken
        currentSports = favoriteSports
        val active = socket
        if (active == null) {
            connect(cleanToken, favoriteSports)
            return
        }
        if (changedToken) {
            active.disconnect()
            active.off()
            socket = null
            hasConnectedOnce = false
            connect(cleanToken, favoriteSports)
        } else {
            subscribeIfConnected()
        }
    }

    @Synchronized
    fun disconnect() {
        socket?.disconnect()
        socket?.off()
        socket = null
        hasConnectedOnce = false
        _connectionState.value = SocketConnectionState.DISCONNECTED
    }

    fun joinFieldRoom(fieldId: Int) {
        if (fieldId <= 0) return
        val s = socket ?: return
        if (s.connected()) {
            s.emit("join_field_room", JSONObject().put("fieldId", fieldId))
        }
    }

    private fun subscribeIfConnected() {
        val s = socket ?: return
        val token = currentToken ?: return
        if (!s.connected()) return
        val payload = JSONObject().put("token", token)
        if (currentSports.isNotEmpty()) {
            payload.put("favoriteSports", currentSports.joinToString(","))
        }
        s.emit("notifications:subscribe", payload)
    }

    private fun isDuplicate(key: String): Boolean {
        val now = System.currentTimeMillis()
        synchronized(dedupeCache) {
            val prev = dedupeCache[key]
            if (prev != null && now - prev < 400L) return true
            dedupeCache[key] = now
            if (dedupeCache.size > 80) {
                val cutoff = now - 2000L
                dedupeCache.entries.removeAll { it.value < cutoff }
            }
            return false
        }
    }

    private fun registerListeners(s: Socket) {
        s.on(Socket.EVENT_CONNECT) {
            _connectionState.value = SocketConnectionState.CONNECTED
            subscribeIfConnected()
            if (hasConnectedOnce) {
                _events.tryEmit(SportySocketEvent.Reconnected)
            }
            hasConnectedOnce = true
        }
        s.on(Socket.EVENT_DISCONNECT) {
            _connectionState.value = SocketConnectionState.DISCONNECTED
        }
        s.on(Socket.EVENT_CONNECT_ERROR) {
            _connectionState.value = SocketConnectionState.RECONNECTING
        }

        val slotEvents = listOf("slot_held", "slot_released", "booking_confirmed")
        slotEvents.forEach { evtName ->
            s.on(evtName) { args ->
                val obj = args.firstOrNull() as? JSONObject ?: JSONObject()
                val fieldId = obj.optInt("fieldId", obj.optInt("field_id", 0))
                val date = obj.optString("date", obj.optString("bookingDate", "")).take(10)
                val startTime = obj.optString("startTime", obj.optString("start_time", "")).take(5)
                if (!isDuplicate("$evtName|$fieldId|$date|$startTime")) {
                    _events.tryEmit(SportySocketEvent.SlotChanged(evtName, fieldId, date, startTime))
                }
            }
        }

        val bookingEvents = listOf("booking:created", "booking:updated", "booking:cancelled", "payment:confirmed")
        bookingEvents.forEach { evtName ->
            s.on(evtName) { args ->
                val obj = args.firstOrNull() as? JSONObject ?: JSONObject()
                val bookingId = obj.optInt("bookingId", obj.optInt("booking_id", 0))
                val bookingCode = obj.optString("bookingCode", obj.optString("booking_code", ""))
                val fieldId = obj.optInt("fieldId", obj.optInt("field_id", 0))
                val paymentStatus = obj.optString("paymentStatus", obj.optString("payment_status", "")).ifBlank { null }
                val bookingStatus = obj.optString("bookingStatus", obj.optString("booking_status", "")).ifBlank { null }
                if (!isDuplicate("$evtName|$bookingId|$paymentStatus|$bookingStatus")) {
                    _events.tryEmit(
                        SportySocketEvent.BookingChanged(
                            eventName = evtName,
                            bookingId = bookingId,
                            bookingCode = bookingCode,
                            fieldId = fieldId,
                            paymentStatus = paymentStatus,
                            bookingStatus = bookingStatus,
                        ),
                    )
                }
            }
        }

        s.on("checkin:completed") { args ->
            val obj = args.firstOrNull() as? JSONObject ?: JSONObject()
            val bookingId = obj.optInt("bookingId", obj.optInt("booking_id", 0))
            val bookingCode = obj.optString("bookingCode", obj.optString("booking_code", ""))
            if (!isDuplicate("checkin|$bookingId")) {
                _events.tryEmit(SportySocketEvent.CheckInCompleted(bookingId, bookingCode))
            }
        }

        val pricingEvents = listOf("pricing:updated", "dynamic_prices_updated")
        pricingEvents.forEach { evtName ->
            s.on(evtName) { args ->
                val obj = args.firstOrNull() as? JSONObject ?: JSONObject()
                val date = obj.optString("bookingDate", obj.optString("date", "")).take(10).ifBlank { null }
                val action = obj.optString("action", "sync")
                val updatedCount = obj.optInt("updatedCount", 0)
                val fArr = obj.optJSONArray("fieldIds")
                val fieldIds = buildList {
                    if (fArr != null) {
                        for (i in 0 until fArr.length()) {
                            val fid = fArr.optInt(i, 0)
                            if (fid > 0) add(fid)
                        }
                    }
                }
                if (!isDuplicate("pricing|$date|$action|$updatedCount|${fieldIds.joinToString(",")}")) {
                    _events.tryEmit(SportySocketEvent.PricingUpdated(date, fieldIds, action, updatedCount))
                }
            }
        }

        listOf(
            "marketing:updated",
            "marketing:campaign_activated",
            "marketing:campaign_expired",
            "marketing:campaign_updated",
            "tournament:slots_updated",
        ).forEach { evtName ->
            s.on(evtName) {
                if (!isDuplicate("mkt|$evtName")) {
                    _events.tryEmit(SportySocketEvent.MarketingUpdated(evtName))
                }
            }
        }

        listOf("notification:new", "notification:unread_count").forEach { evtName ->
            s.on(evtName) { args ->
                val obj = args.firstOrNull() as? JSONObject
                val unread = obj?.let {
                    when {
                        it.has("unreadCount") -> it.optInt("unreadCount")
                        it.has("unread_count") -> it.optInt("unread_count")
                        else -> null
                    }
                }
                val title = obj?.optJSONObject("notification")?.optString("title")?.ifBlank { null }
                    ?: obj?.optString("title")?.ifBlank { null }
                _events.tryEmit(SportySocketEvent.NotificationReceived(unread, title))
            }
        }
    }
}
