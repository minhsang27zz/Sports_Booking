package vn.sporty.ui.viewmodel

import android.app.Application
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import vn.sporty.SportyApplication
import vn.sporty.data.remote.ApiException
import vn.sporty.data.remote.SportySocketEvent
import vn.sporty.data.repository.OllamaHealthStatus
import vn.sporty.device.BookingReminderWorker
import vn.sporty.device.VoiceAssistantHelper
import vn.sporty.device.VoiceUiState
import vn.sporty.widget.UpcomingBookingWidgetUpdater
import vn.sporty.domain.model.AiChatMessage
import vn.sporty.domain.model.BookingStatusGroup
import vn.sporty.domain.model.BookingTicket
import vn.sporty.domain.model.NotificationItem
import vn.sporty.domain.model.SportField

data class BookingsUiState(
    val loading: Boolean = true,
    val error: String? = null,
    val isFromCache: Boolean = false,
    val cacheUpdatedAtMillis: Long? = null,
    val selectedTab: BookingStatusGroup = BookingStatusGroup.ALL,
    val allBookings: List<BookingTicket> = emptyList(),
    val selectedDetail: BookingTicket? = null,
    val cancellingId: Int? = null,
    val actionMessage: String? = null,
) {
    val visibleBookings: List<BookingTicket>
        get() = if (selectedTab == BookingStatusGroup.ALL) allBookings else allBookings.filter { it.group == selectedTab }

    fun countFor(tab: BookingStatusGroup): Int =
        if (tab == BookingStatusGroup.ALL) allBookings.size else allBookings.count { it.group == tab }
}

class BookingsViewModel(application: Application) : AndroidViewModel(application) {
    private val container = (application as SportyApplication).container
    private val _uiState = MutableStateFlow(BookingsUiState())
    val uiState: StateFlow<BookingsUiState> = _uiState.asStateFlow()

    init {
        viewModelScope.launch {
            container.socketManager.events.collect { evt ->
                when (evt) {
                    is SportySocketEvent.BookingChanged,
                    is SportySocketEvent.CheckInCompleted,
                    is SportySocketEvent.Reconnected -> refresh(silent = true)
                    else -> Unit
                }
            }
        }
    }

    fun selectTab(tab: BookingStatusGroup) {
        _uiState.value = _uiState.value.copy(selectedTab = tab)
    }

    fun refresh(silent: Boolean = false) {
        val reqOwner = container.authRepository.ownerKey
        viewModelScope.launch {
            if (container.authRepository.currentToken.isNullOrBlank()) {
                _uiState.value = BookingsUiState(loading = false, allBookings = emptyList())
                return@launch
            }
            if (!silent && _uiState.value.allBookings.isEmpty()) {
                _uiState.value = _uiState.value.copy(loading = true, error = null)
            }
            try {
                val snap = container.bookingRepository.getMyBookings()
                if (reqOwner != container.authRepository.ownerKey) return@launch
                _uiState.value = _uiState.value.copy(
                    loading = false,
                    error = null,
                    isFromCache = snap.isFromCache,
                    cacheUpdatedAtMillis = snap.updatedAtMillis,
                    allBookings = snap.bookings,
                )
                BookingReminderWorker.scheduleForUpcoming(getApplication(), snap.bookings)
                UpcomingBookingWidgetUpdater.refreshFromCacheOrNetwork(getApplication(), fetchNetwork = false)
            } catch (e: ApiException) {
                _uiState.value = _uiState.value.copy(
                    loading = false,
                    error = if (_uiState.value.allBookings.isEmpty()) e.message else null,
                )
            } catch (e: Throwable) {
                _uiState.value = _uiState.value.copy(
                    loading = false,
                    error = if (_uiState.value.allBookings.isEmpty()) (e.message ?: "Không tải được lịch đặt.") else null,
                )
            }
        }
    }

    fun loadBookingDetail(bookingId: Int) {
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(error = null)
            try {
                val detail = container.bookingRepository.getBookingDetail(bookingId)
                _uiState.value = _uiState.value.copy(selectedDetail = detail)
            } catch (e: ApiException) {
                val fromList = _uiState.value.allBookings.firstOrNull { it.id == bookingId }
                _uiState.value = _uiState.value.copy(
                    selectedDetail = fromList,
                    actionMessage = if (fromList == null) e.message else null,
                )
            }
        }
    }

    fun cancelBooking(bookingId: Int) {
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(cancellingId = bookingId, actionMessage = null)
            try {
                container.bookingRepository.cancelPendingBooking(bookingId)
                _uiState.value = _uiState.value.copy(
                    cancellingId = null,
                    actionMessage = "Đã hủy đơn đặt sân thành công.",
                )
                UpcomingBookingWidgetUpdater.refreshFromCacheOrNetwork(getApplication(), fetchNetwork = true)
                refresh(silent = true)
            } catch (e: ApiException) {
                _uiState.value = _uiState.value.copy(cancellingId = null, actionMessage = e.message)
            }
        }
    }

    fun clearActionMessage() {
        _uiState.value = _uiState.value.copy(actionMessage = null)
    }
}

data class FavoritesUiState(
    val loading: Boolean = true,
    val fields: List<SportField> = emptyList(),
)

class FavoritesViewModel(application: Application) : AndroidViewModel(application) {
    private val container = (application as SportyApplication).container
    private val _uiState = MutableStateFlow(FavoritesUiState())
    val uiState: StateFlow<FavoritesUiState> = _uiState.asStateFlow()

    fun refresh(userLat: Double? = null, userLng: Double? = null) {
        viewModelScope.launch {
            val favIds = container.catalogRepository.getFavoriteIds()
            if (favIds.isEmpty()) {
                _uiState.value = FavoritesUiState(loading = false, fields = emptyList())
                return@launch
            }
            val snap = runCatching { container.catalogRepository.loadCatalog(userLat = userLat, userLng = userLng) }
                .getOrNull()
                ?: container.catalogRepository.readCachedCatalog(userLat, userLng)
            val favFields = snap?.fields?.filter { it.id in favIds } ?: emptyList()
            _uiState.value = FavoritesUiState(loading = false, fields = favFields)
        }
    }

    fun removeFavorite(fieldId: Int) {
        viewModelScope.launch {
            container.catalogRepository.toggleFavorite(fieldId)
            _uiState.value = _uiState.value.copy(
                fields = _uiState.value.fields.filterNot { it.id == fieldId },
            )
        }
    }
}

data class AiAssistantUiState(
    val sessionId: String = "",
    val messages: List<AiChatMessage> = emptyList(),
    val sending: Boolean = false,
    val health: OllamaHealthStatus = OllamaHealthStatus(false, "sporty-booking-agent", null),
    val error: String? = null,
)

class AiAssistantViewModel(application: Application) : AndroidViewModel(application) {
    private val container = (application as SportyApplication).container
    val voiceHelper = VoiceAssistantHelper(application)
    val voiceState: StateFlow<VoiceUiState> = voiceHelper.state

    private val _uiState = MutableStateFlow(AiAssistantUiState())
    val uiState: StateFlow<AiAssistantUiState> = _uiState.asStateFlow()

    init {
        loadSavedHistory()
        checkOllamaHealth()
    }

    fun loadSavedHistory() {
        viewModelScope.launch {
            val (sid, history) = container.aiRepository.loadHistory()
            _uiState.value = _uiState.value.copy(sessionId = sid, messages = history)
        }
    }

    fun checkOllamaHealth() {
        viewModelScope.launch {
            val status = container.aiRepository.checkHealth()
            _uiState.value = _uiState.value.copy(health = status)
        }
    }

    fun sendMessage(
        text: String,
        ttsEnabled: Boolean,
        userLat: Double? = null,
        userLng: Double? = null,
    ) {
        val clean = text.trim()
        if (clean.isBlank() || _uiState.value.sending) return
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(sending = true, error = null)
            try {
                val (nextSid, _) = container.aiRepository.sendMessage(clean, _uiState.value.sessionId, userLat, userLng)
                val (_, allMsgs) = container.aiRepository.loadHistory()
                _uiState.value = _uiState.value.copy(
                    sessionId = nextSid,
                    messages = allMsgs,
                    sending = false,
                )
                if (ttsEnabled) {
                    allMsgs.lastOrNull()?.text?.let { voiceHelper.speak(it) }
                }
            } catch (e: ApiException) {
                val (_, allMsgs) = container.aiRepository.loadHistory()
                _uiState.value = _uiState.value.copy(
                    messages = allMsgs,
                    sending = false,
                    error = e.message,
                )
            }
        }
    }

    fun confirmProposalHold(proposalId: String, ttsEnabled: Boolean) {
        if (proposalId.isBlank() || _uiState.value.sending) return
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(sending = true, error = null)
            try {
                val (nextSid, reply) = container.aiRepository.confirmHold(_uiState.value.sessionId, proposalId)
                val (_, allMsgs) = container.aiRepository.loadHistory()
                _uiState.value = _uiState.value.copy(sessionId = nextSid, messages = allMsgs, sending = false)
                if (ttsEnabled) voiceHelper.speak(reply.text)
            } catch (e: ApiException) {
                _uiState.value = _uiState.value.copy(sending = false, error = e.message)
            }
        }
    }

    fun checkoutProposal(proposalId: String, onBooked: (Int) -> Unit) {
        if (proposalId.isBlank() || _uiState.value.sending) return
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(sending = true, error = null)
            try {
                val res = container.aiRepository.checkoutProposal(_uiState.value.sessionId, proposalId)
                val (_, allMsgs) = container.aiRepository.loadHistory()
                _uiState.value = _uiState.value.copy(sessionId = res.sessionId, messages = allMsgs, sending = false)
                if (res.bookingId > 0) {
                    onBooked(res.bookingId)
                }
            } catch (e: ApiException) {
                _uiState.value = _uiState.value.copy(sending = false, error = e.message)
            }
        }
    }

    fun cancelProposalHold(proposalId: String, ttsEnabled: Boolean) {
        if (proposalId.isBlank() || _uiState.value.sending) return
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(sending = true, error = null)
            try {
                val (nextSid, reply) = container.aiRepository.cancelHold(_uiState.value.sessionId, proposalId)
                val (_, allMsgs) = container.aiRepository.loadHistory()
                _uiState.value = _uiState.value.copy(sessionId = nextSid, messages = allMsgs, sending = false)
                if (ttsEnabled) voiceHelper.speak(reply.text)
            } catch (e: ApiException) {
                _uiState.value = _uiState.value.copy(sending = false, error = e.message)
            }
        }
    }

    fun resetConversation() {
        viewModelScope.launch {
            voiceHelper.stopSpeaking()
            container.aiRepository.clearHistory()
            _uiState.value = _uiState.value.copy(sessionId = "", messages = emptyList(), error = null)
        }
    }

    fun clearError() {
        _uiState.value = _uiState.value.copy(error = null)
    }

    override fun onCleared() {
        voiceHelper.release()
        super.onCleared()
    }
}

data class ProfileUiState(
    val saving: Boolean = false,
    val message: String? = null,
    val error: String? = null,
    val notifications: List<NotificationItem> = emptyList(),
    val notificationsLoading: Boolean = false,
)

class ProfileViewModel(application: Application) : AndroidViewModel(application) {
    private val container = (application as SportyApplication).container
    private val _uiState = MutableStateFlow(ProfileUiState())
    val uiState: StateFlow<ProfileUiState> = _uiState.asStateFlow()

    fun refreshProfile() {
        viewModelScope.launch {
            runCatching { container.authRepository.refreshProfile() }
        }
    }

    fun saveProfile(fullName: String, phone: String, email: String, favoriteSports: List<String>) {
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(saving = true, error = null, message = null)
            try {
                container.authRepository.updateProfile(fullName, phone, email, favoriteSports)
                _uiState.value = _uiState.value.copy(saving = false, message = "Đã cập nhật hồ sơ cá nhân.")
            } catch (e: ApiException) {
                _uiState.value = _uiState.value.copy(saving = false, error = e.message)
            }
        }
    }

    fun loadNotifications() {
        viewModelScope.launch {
            if (container.authRepository.currentToken.isNullOrBlank()) {
                _uiState.value = _uiState.value.copy(notifications = emptyList(), notificationsLoading = false)
                return@launch
            }
            _uiState.value = _uiState.value.copy(notificationsLoading = true)
            runCatching {
                val (items, _) = container.bookingRepository.getNotifications("all")
                _uiState.value = _uiState.value.copy(notifications = items, notificationsLoading = false)
            }.onFailure {
                _uiState.value = _uiState.value.copy(notificationsLoading = false)
            }
        }
    }

    fun markRead(id: Int, onDone: () -> Unit) {
        viewModelScope.launch {
            container.bookingRepository.markNotificationRead(id)
            _uiState.value = _uiState.value.copy(
                notifications = _uiState.value.notifications.map { if (it.id == id) it.copy(isRead = true) else it },
            )
            onDone()
        }
    }

    fun markAllRead(onDone: () -> Unit) {
        viewModelScope.launch {
            container.bookingRepository.markAllNotificationsRead()
            _uiState.value = _uiState.value.copy(
                notifications = _uiState.value.notifications.map { it.copy(isRead = true) },
            )
            onDone()
        }
    }

    fun clearFeedback() {
        _uiState.value = _uiState.value.copy(message = null, error = null)
    }
}
