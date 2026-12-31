package vn.sporty.ui.viewmodel

import android.app.Application
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import java.time.LocalDate
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.distinctUntilChangedBy
import kotlinx.coroutines.launch
import vn.sporty.SportyApplication
import vn.sporty.data.remote.ApiException
import vn.sporty.data.remote.SportySocketEvent
import vn.sporty.data.repository.WaitlistActionOutcome
import vn.sporty.device.WrappedShareHelper
import vn.sporty.di.FeatureFlags
import vn.sporty.domain.analytics.WrappedCalculator
import vn.sporty.domain.model.PassportSnapshot
import vn.sporty.domain.model.SlotItem
import vn.sporty.domain.model.SlotWatchRecord
import vn.sporty.domain.model.SportField
import vn.sporty.domain.model.VoucherFilter
import vn.sporty.domain.model.WeatherForecastUi
import vn.sporty.domain.model.WrappedPeriodScope
import vn.sporty.domain.model.WrappedPeriodType
import vn.sporty.domain.model.WrappedReport
import vn.sporty.domain.model.WrappedShareOptions
import vn.sporty.domain.model.vnToday

data class WrappedUiState(
    val loading: Boolean = false,
    val error: String? = null,
    val periodType: WrappedPeriodType = WrappedPeriodType.MONTH,
    val selectedYear: Int = vnToday().year,
    val selectedMonth: Int = vnToday().monthValue,
    val report: WrappedReport? = null,
    val shareOptions: WrappedShareOptions = WrappedShareOptions(),
    val sharing: Boolean = false,
    val shareMessage: String? = null,
)

class WrappedViewModel(application: Application) : AndroidViewModel(application) {
    private val container = (application as SportyApplication).container
    private val _uiState = MutableStateFlow(WrappedUiState())
    val uiState: StateFlow<WrappedUiState> = _uiState.asStateFlow()

    private var cachedRawBookings: List<vn.sporty.domain.model.BookingTicket> = emptyList()
    private var cachedScope: WrappedPeriodScope = WrappedPeriodScope(0, 0, true)
    private var cachedOwner: String = "guest"

    init {
        viewModelScope.launch {
            container.authRepository.session
                .distinctUntilChangedBy { it?.user?.id to it?.token }
                .collect { session ->
                    if (session == null) {
                        cachedRawBookings = emptyList()
                        cachedOwner = "guest"
                        _uiState.value = WrappedUiState()
                    } else if (cachedOwner != container.authRepository.ownerKey) {
                        cachedRawBookings = emptyList()
                        refresh()
                    }
                }
        }
    }

    fun refresh() {
        if (!FeatureFlags.wrappedEnabled) {
            _uiState.value = _uiState.value.copy(loading = false, error = "Tính năng SPORTY Wrapped đang tạm tắt.")
            return
        }
        val reqOwner = container.authRepository.ownerKey
        if (reqOwner == "guest" || container.authRepository.currentToken.isNullOrBlank()) {
            _uiState.value = WrappedUiState()
            return
        }
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(loading = true, error = null)
            try {
                val res = container.bookingRepository.getAllBookingsForAnalytics()
                if (reqOwner != container.authRepository.ownerKey) return@launch
                cachedOwner = reqOwner
                cachedRawBookings = res.bookings
                cachedScope = WrappedPeriodScope(
                    loadedCount = res.bookings.size,
                    totalReported = res.totalReported,
                    isComplete = res.isComplete,
                )
                rebuildReport()
            } catch (e: ApiException) {
                if (reqOwner != container.authRepository.ownerKey) return@launch
                _uiState.value = _uiState.value.copy(loading = false, error = e.message)
            } catch (e: Throwable) {
                if (reqOwner != container.authRepository.ownerKey) return@launch
                _uiState.value = _uiState.value.copy(loading = false, error = e.message ?: "Không tải được thống kê.")
            }
        }
    }

    fun selectPeriodType(type: WrappedPeriodType) {
        _uiState.value = _uiState.value.copy(periodType = type)
        rebuildReport()
    }

    fun shiftPeriod(delta: Int) {
        val cur = _uiState.value
        when (cur.periodType) {
            WrappedPeriodType.MONTH -> {
                var ym = java.time.YearMonth.of(cur.selectedYear, cur.selectedMonth).plusMonths(delta.toLong())
                val maxYm = java.time.YearMonth.from(vnToday())
                if (ym.isAfter(maxYm)) ym = maxYm
                _uiState.value = cur.copy(selectedYear = ym.year, selectedMonth = ym.monthValue)
            }
            WrappedPeriodType.YEAR -> {
                val maxY = vnToday().year
                val nextY = (cur.selectedYear + delta).coerceIn(2020, maxY)
                _uiState.value = cur.copy(selectedYear = nextY)
            }
        }
        rebuildReport()
    }

    private fun rebuildReport() {
        val st = _uiState.value
        val report = WrappedCalculator.buildReport(
            rawBookings = cachedRawBookings,
            periodType = st.periodType,
            year = st.selectedYear,
            month = st.selectedMonth,
            scope = cachedScope,
        )
        _uiState.value = st.copy(loading = false, error = null, report = report)
    }

    fun setHideMoney(hide: Boolean) {
        _uiState.value = _uiState.value.copy(shareOptions = _uiState.value.shareOptions.copy(hideMoney = hide))
    }

    fun setHideName(hide: Boolean) {
        _uiState.value = _uiState.value.copy(shareOptions = _uiState.value.shareOptions.copy(hideName = hide))
    }

    fun shareSummary() {
        val report = _uiState.value.report ?: return
        val displayName = container.authRepository.currentUser?.name
        val opts = _uiState.value.shareOptions
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(sharing = true, shareMessage = null)
            val result = WrappedShareHelper.shareWrappedSummary(getApplication(), report, displayName, opts)
            _uiState.value = _uiState.value.copy(
                sharing = false,
                shareMessage = if (result.isSuccess) null else (result.exceptionOrNull()?.message ?: "Không tạo được ảnh chia sẻ."),
            )
        }
    }

    fun clearShareMessage() {
        _uiState.value = _uiState.value.copy(shareMessage = null)
    }
}

data class PassportUiState(
    val loading: Boolean = false,
    val error: String? = null,
    val snapshot: PassportSnapshot? = null,
    val selectedFilter: VoucherFilter = VoucherFilter.AVAILABLE,
    val notice: String? = null,
)

class PassportViewModel(application: Application) : AndroidViewModel(application) {
    private val container = (application as SportyApplication).container
    private val _uiState = MutableStateFlow(PassportUiState())
    val uiState: StateFlow<PassportUiState> = _uiState.asStateFlow()

    init {
        viewModelScope.launch {
            container.authRepository.session
                .distinctUntilChangedBy { it?.user?.id to it?.token }
                .collect { session ->
                    if (session == null) {
                        _uiState.value = PassportUiState()
                    } else {
                        refresh(silent = _uiState.value.snapshot != null)
                    }
                }
        }
        viewModelScope.launch {
            container.socketManager.events.collect { evt ->
                if (container.authRepository.currentToken.isNullOrBlank()) return@collect
                when (evt) {
                    is SportySocketEvent.BookingChanged,
                    is SportySocketEvent.CheckInCompleted,
                    is SportySocketEvent.MarketingUpdated -> refresh(silent = true)
                    else -> Unit
                }
            }
        }
    }

    fun refresh(silent: Boolean = false) {
        if (!FeatureFlags.passportEnabled) {
            _uiState.value = _uiState.value.copy(loading = false, error = "Tính năng SPORTY Passport đang tạm tắt.")
            return
        }
        val reqOwner = container.authRepository.ownerKey
        if (reqOwner == "guest" || container.authRepository.currentToken.isNullOrBlank()) {
            _uiState.value = PassportUiState()
            return
        }
        viewModelScope.launch {
            if (!silent || _uiState.value.snapshot == null) {
                _uiState.value = _uiState.value.copy(loading = true, error = null)
            }
            try {
                val snap = container.passportRepository.loadPassport(allowWalletCall = true)
                if (reqOwner != container.authRepository.ownerKey) return@launch
                _uiState.value = _uiState.value.copy(loading = false, error = null, snapshot = snap)
            } catch (e: ApiException) {
                if (reqOwner != container.authRepository.ownerKey) return@launch
                _uiState.value = _uiState.value.copy(loading = false, error = e.message)
            } catch (e: Throwable) {
                if (reqOwner != container.authRepository.ownerKey) return@launch
                _uiState.value = _uiState.value.copy(loading = false, error = e.message ?: "Không tải được SPORTY Passport.")
            }
        }
    }

    fun selectFilter(filter: VoucherFilter) {
        _uiState.value = _uiState.value.copy(selectedFilter = filter)
    }

    fun showNotice(msg: String?) {
        _uiState.value = _uiState.value.copy(notice = msg)
    }
}

class WeatherViewModel(application: Application) : AndroidViewModel(application) {
    private val container = (application as SportyApplication).container
    private val _forecasts = MutableStateFlow<Map<String, WeatherForecastUi>>(emptyMap())
    val forecasts: StateFlow<Map<String, WeatherForecastUi>> = _forecasts.asStateFlow()

    private val _loadingKeys = MutableStateFlow<Set<String>>(emptySet())
    val loadingKeys: StateFlow<Set<String>> = _loadingKeys.asStateFlow()

    fun loadForecast(
        key: String,
        branchId: Int?,
        branchName: String,
        lat: Double?,
        lng: Double?,
        date: LocalDate,
        slots: List<String>,
    ) {
        if (!FeatureFlags.weatherEnabled) return
        viewModelScope.launch {
            _loadingKeys.value = _loadingKeys.value + key
            val result = runCatching {
                container.weatherRepository.getForecastForBooking(
                    branchId = branchId,
                    branchName = branchName,
                    lat = lat,
                    lng = lng,
                    date = date,
                    slots = slots,
                )
            }.getOrNull()
            if (result != null) {
                _forecasts.value = _forecasts.value + (key to result)
            }
            _loadingKeys.value = _loadingKeys.value - key
        }
    }
}

data class WaitlistUiState(
    val checking: Boolean = false,
    val message: String? = null,
)

class WaitlistViewModel(application: Application) : AndroidViewModel(application) {
    private val container = (application as SportyApplication).container
    val watches: StateFlow<List<SlotWatchRecord>> = container.waitlistRepository.watches
    private val _uiState = MutableStateFlow(WaitlistUiState())
    val uiState: StateFlow<WaitlistUiState> = _uiState.asStateFlow()

    init {
        refresh()
        viewModelScope.launch {
            container.authRepository.session
                .distinctUntilChangedBy { it?.user?.id to it?.token }
                .collect {
                    refresh()
                }
        }
    }

    fun refresh() {
        viewModelScope.launch {
            container.waitlistRepository.refreshWatches()
        }
    }

    fun toggleWatch(field: SportField, date: LocalDate, slot: SlotItem) {
        viewModelScope.launch {
            when (val res = container.waitlistRepository.toggleWatch(field, date, slot)) {
                is WaitlistActionOutcome.Added -> {
                    _uiState.value = _uiState.value.copy(
                        message = "Đã theo dõi khung ${res.record.startTime} (${res.record.fieldName}). Bạn sẽ được báo 1 lần nếu có người nhả chỗ.",
                    )
                }
                is WaitlistActionOutcome.Removed -> {
                    _uiState.value = _uiState.value.copy(
                        message = "Đã bỏ theo dõi khung ${res.startTime}.",
                    )
                }
                is WaitlistActionOutcome.Rejected -> {
                    _uiState.value = _uiState.value.copy(message = res.message)
                }
            }
        }
    }

    fun removeWatch(id: Long) {
        viewModelScope.launch {
            container.waitlistRepository.removeWatch(id)
        }
    }

    fun checkNow() {
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(checking = true)
            val notified = runCatching { container.waitlistRepository.checkActiveWatches() }.getOrDefault(0)
            _uiState.value = _uiState.value.copy(
                checking = false,
                message = if (notified > 0) "Phát hiện $notified khung giờ vừa trống lại!" else "Đã kiểm tra trạng thái mới nhất từ máy chủ.",
            )
        }
    }

    fun clearMessage() {
        _uiState.value = _uiState.value.copy(message = null)
    }
}
