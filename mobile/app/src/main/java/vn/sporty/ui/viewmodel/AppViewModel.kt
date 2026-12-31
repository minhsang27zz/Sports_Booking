package vn.sporty.ui.viewmodel

import android.app.Application
import android.content.Context
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.distinctUntilChangedBy
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import vn.sporty.SportyApplication
import vn.sporty.data.local.UserPreferences
import vn.sporty.data.remote.SocketConnectionState
import vn.sporty.data.remote.SportySocketEvent
import vn.sporty.device.BookingReminderWorker
import vn.sporty.device.LocationHelper
import vn.sporty.device.LocationResult
import vn.sporty.domain.model.AreaPreset
import vn.sporty.domain.model.AuthSession
import vn.sporty.domain.model.DEFAULT_AREA_PRESETS
import vn.sporty.domain.model.ThemeMode
import vn.sporty.widget.UpcomingBookingWidgetUpdater
import vn.sporty.widget.WidgetRefreshWorker

sealed interface LocationDisplayState {
    data object Unset : LocationDisplayState
    data object Detecting : LocationDisplayState
    data class Gps(val lat: Double, val lng: Double, val label: String = "Vị trí GPS hiện tại") : LocationDisplayState
    data class Manual(val preset: AreaPreset) : LocationDisplayState
    data class PermissionRequired(val permanentlyDenied: Boolean = false) : LocationDisplayState
    data object GpsDisabled : LocationDisplayState
}

class AppViewModel(application: Application) : AndroidViewModel(application) {
    val container = (application as SportyApplication).container
    val session: StateFlow<AuthSession?> = container.authRepository.session
    val preferences: StateFlow<UserPreferences> = container.preferencesManager.preferencesFlow
        .stateIn(viewModelScope, SharingStarted.Eagerly, UserPreferences())
    val socketState: StateFlow<SocketConnectionState> = container.socketManager.connectionState

    private val _splashReady = MutableStateFlow(false)
    val splashReady: StateFlow<Boolean> = _splashReady.asStateFlow()

    private val _unreadNotifications = MutableStateFlow(0)
    val unreadNotifications: StateFlow<Int> = _unreadNotifications.asStateFlow()

    private val _locationState = MutableStateFlow<LocationDisplayState>(LocationDisplayState.Unset)
    val locationState: StateFlow<LocationDisplayState> = _locationState.asStateFlow()

    private val _liveToast = MutableStateFlow<String?>(null)
    val liveToast: StateFlow<String?> = _liveToast.asStateFlow()

    private val _pendingVoucherCode = MutableStateFlow<String?>(null)
    val pendingVoucherCode: StateFlow<String?> = _pendingVoucherCode.asStateFlow()

    val effectiveLatLng: Pair<Double, Double>?
        get() = when (val st = _locationState.value) {
            is LocationDisplayState.Gps -> st.lat to st.lng
            is LocationDisplayState.Manual -> st.preset.lat to st.preset.lng
            else -> null
        }

    val currentAreaLabel: String
        get() = when (val st = _locationState.value) {
            is LocationDisplayState.Gps -> st.label
            is LocationDisplayState.Manual -> st.preset.label
            is LocationDisplayState.Detecting -> "Đang xác định vị trí..."
            is LocationDisplayState.GpsDisabled -> "GPS đang tắt • Chọn khu vực"
            is LocationDisplayState.PermissionRequired -> "Chưa cấp vị trí • Chọn khu vực"
            LocationDisplayState.Unset -> "TP. Hồ Chí Minh • Chọn vị trí"
        }

    init {
        bootstrap()
        observeSocketGlobalEvents()
        observePreferencesForManualArea()
        observeSessionForWidgetAndWaitlist()
    }

    private fun observeSessionForWidgetAndWaitlist() {
        viewModelScope.launch {
            session
                .distinctUntilChangedBy { it?.user?.id to it?.token }
                .collect { activeSession ->
                    val ctx = getApplication<Application>()
                    if (activeSession == null) {
                        UpcomingBookingWidgetUpdater.wipeForLogout(ctx)
                        _pendingVoucherCode.value = null
                    } else {
                        UpcomingBookingWidgetUpdater.refreshFromCacheOrNetwork(ctx, fetchNetwork = true)
                        WidgetRefreshWorker.schedule(ctx)
                    }
                    container.waitlistRepository.refreshWatches()
                }
        }
    }

    private fun bootstrap() {
        viewModelScope.launch {
            container.authRepository.restoreAndConnectSocket()
            if (container.authRepository.currentToken != null) {
                runCatching { container.authRepository.refreshProfile() }
                refreshUnreadNotifications()
            }
            if (LocationHelper.hasLocationPermission(getApplication())) {
                refreshGpsLocation()
            }
            _splashReady.value = true
        }
    }

    private fun observePreferencesForManualArea() {
        viewModelScope.launch {
            container.preferencesManager.preferencesFlow.collect { prefs ->
                if (_locationState.value is LocationDisplayState.Unset && prefs.manualAreaId.isNotBlank()) {
                    DEFAULT_AREA_PRESETS.firstOrNull { it.id == prefs.manualAreaId }?.let { preset ->
                        _locationState.value = LocationDisplayState.Manual(preset)
                    }
                }
            }
        }
    }

    private fun observeSocketGlobalEvents() {
        viewModelScope.launch {
            container.socketManager.events.collect { evt ->
                when (evt) {
                    is SportySocketEvent.SlotChanged -> {
                        container.waitlistRepository.onSocketEvent(evt)
                    }
                    is SportySocketEvent.NotificationReceived -> {
                        if (evt.unreadCount != null) {
                            _unreadNotifications.value = evt.unreadCount
                        } else {
                            _unreadNotifications.value = _unreadNotifications.value + 1
                        }
                        if (!evt.title.isNullOrBlank()) {
                            showLiveToast(evt.title)
                        }
                    }
                    is SportySocketEvent.CheckInCompleted -> {
                        showLiveToast("Đơn ${evt.bookingCode} đã check-in thành công!")
                        UpcomingBookingWidgetUpdater.refreshFromCacheOrNetwork(getApplication(), fetchNetwork = true)
                    }
                    is SportySocketEvent.BookingChanged -> {
                        when (evt.eventName) {
                            "payment:confirmed" -> showLiveToast("Đơn ${evt.bookingCode} đã xác nhận thanh toán!")
                            "booking:cancelled" -> showLiveToast("Đơn ${evt.bookingCode} vừa được cập nhật hủy.")
                        }
                        container.waitlistRepository.onSocketEvent(evt)
                        UpcomingBookingWidgetUpdater.refreshFromCacheOrNetwork(getApplication(), fetchNetwork = true)
                    }
                    is SportySocketEvent.Reconnected -> {
                        refreshUnreadNotifications()
                        container.waitlistRepository.onSocketEvent(evt)
                    }
                    else -> Unit
                }
            }
        }
    }

    fun setPendingVoucherCode(code: String?) {
        _pendingVoucherCode.value = code?.trim()?.uppercase()?.takeIf { it.isNotBlank() }
    }

    fun consumePendingVoucherCode() {
        _pendingVoucherCode.value = null
    }

    fun showLiveToast(message: String) {
        viewModelScope.launch {
            _liveToast.value = message
            delay(3600L)
            if (_liveToast.value == message) {
                _liveToast.value = null
            }
        }
    }

    fun dismissToast() {
        _liveToast.value = null
    }

    fun refreshUnreadNotifications() {
        viewModelScope.launch {
            if (container.authRepository.currentToken.isNullOrBlank()) {
                _unreadNotifications.value = 0
                return@launch
            }
            runCatching {
                val (_, unread) = container.bookingRepository.getNotifications("all")
                _unreadNotifications.value = unread
            }
        }
    }

    fun markOnboardingSeen() {
        viewModelScope.launch { container.preferencesManager.setOnboardingSeen(true) }
    }

    fun setThemeMode(mode: ThemeMode) {
        viewModelScope.launch { container.preferencesManager.setThemeMode(mode) }
    }

    fun setTtsEnabled(enabled: Boolean) {
        viewModelScope.launch { container.preferencesManager.setTtsEnabled(enabled) }
    }

    fun setReminderEnabled(enabled: Boolean) {
        viewModelScope.launch {
            container.preferencesManager.setReminderEnabled(enabled)
            if (!enabled) {
                BookingReminderWorker.cancelAll(getApplication())
            }
        }
    }

    fun setWidgetHideFieldName(hide: Boolean) {
        viewModelScope.launch {
            container.preferencesManager.setWidgetHideFieldName(hide)
            UpcomingBookingWidgetUpdater.refreshFromCacheOrNetwork(getApplication(), fetchNetwork = false)
        }
    }

    fun refreshGpsLocation(onReady: (() -> Unit)? = null) {
        viewModelScope.launch {
            val ctx: Context = getApplication()
            _locationState.value = LocationDisplayState.Detecting
            when (val res = LocationHelper.fetchOneShotLocation(ctx)) {
                is LocationResult.Success -> {
                    _locationState.value = LocationDisplayState.Gps(res.lat, res.lng)
                    onReady?.invoke()
                }
                LocationResult.PermissionDenied -> {
                    _locationState.value = LocationDisplayState.PermissionRequired(permanentlyDenied = false)
                }
                LocationResult.GpsDisabled -> {
                    _locationState.value = LocationDisplayState.GpsDisabled
                }
                is LocationResult.Unavailable -> {
                    val manualId = preferences.value.manualAreaId
                    val fallbackPreset = DEFAULT_AREA_PRESETS.firstOrNull { it.id == manualId }
                    if (fallbackPreset != null) {
                        _locationState.value = LocationDisplayState.Manual(fallbackPreset)
                    } else {
                        _locationState.value = LocationDisplayState.Unset
                        showLiveToast(res.reason)
                    }
                }
            }
        }
    }

    fun selectManualArea(preset: AreaPreset) {
        viewModelScope.launch {
            container.preferencesManager.setManualAreaId(preset.id)
            _locationState.value = LocationDisplayState.Manual(preset)
        }
    }

    fun markLocationPermissionDenied(permanentlyDenied: Boolean = false) {
        _locationState.value = LocationDisplayState.PermissionRequired(permanentlyDenied)
    }

    fun onForeground() {
        val current = session.value
        container.socketManager.connect(current?.token, current?.user?.favoriteSports ?: emptyList())
        if (current != null) {
            refreshUnreadNotifications()
            viewModelScope.launch {
                UpcomingBookingWidgetUpdater.refreshFromCacheOrNetwork(getApplication(), fetchNetwork = false)
                container.waitlistRepository.checkActiveWatches()
            }
        }
    }

    fun logout() {
        val prevOwner = container.authRepository.ownerKey
        BookingReminderWorker.cancelAll(getApplication())
        UpcomingBookingWidgetUpdater.wipeForLogout(getApplication())
        _pendingVoucherCode.value = null
        container.authRepository.logout()
        _unreadNotifications.value = 0
        viewModelScope.launch {
            container.waitlistRepository.clearAllForOwnerOnLogout(prevOwner)
        }
    }
}
