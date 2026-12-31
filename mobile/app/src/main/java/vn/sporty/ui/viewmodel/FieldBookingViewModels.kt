package vn.sporty.ui.viewmodel

import android.app.Application
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import java.time.LocalDate
import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import vn.sporty.SportyApplication
import vn.sporty.data.remote.ApiException
import vn.sporty.data.remote.SportySocketEvent
import vn.sporty.domain.model.BookingTicket
import vn.sporty.domain.model.CheckInQrInfo
import vn.sporty.domain.model.HoldSession
import vn.sporty.domain.model.PromotionBanner
import vn.sporty.domain.model.ReviewItem
import vn.sporty.domain.model.SlotItem
import vn.sporty.domain.model.SportField
import vn.sporty.domain.model.VietQrInfo
import vn.sporty.domain.model.VoucherPreview
import vn.sporty.domain.model.remainingSecondsUntilIso
import vn.sporty.domain.model.vnToday
import vn.sporty.domain.util.Formatters
import vn.sporty.widget.UpcomingBookingWidgetUpdater

data class FieldDetailUiState(
    val loading: Boolean = true,
    val error: String? = null,
    val field: SportField? = null,
    val selectedDate: LocalDate = vnToday(),
    val slots: List<SlotItem> = emptyList(),
    val slotsLoading: Boolean = false,
    val selectedSlots: Set<String> = emptySet(),
    val reviews: List<ReviewItem> = emptyList(),
    val isFavorite: Boolean = false,
    val liveNotice: String? = null,
    val submittingReview: Boolean = false,
    val reviewMessage: String? = null,
) {
    val selectedTotalPrice: Long
        get() = slots.filter { it.startTime in selectedSlots }.sumOf { it.effectivePrice }
}

class FieldDetailViewModel(application: Application) : AndroidViewModel(application) {
    private val container = (application as SportyApplication).container
    private val _uiState = MutableStateFlow(FieldDetailUiState())
    val uiState: StateFlow<FieldDetailUiState> = _uiState.asStateFlow()

    private var currentFieldId: Int = 0

    init {
        viewModelScope.launch {
            container.socketManager.events.collect { evt ->
                val fid = currentFieldId
                if (fid <= 0) return@collect
                when (evt) {
                    is SportySocketEvent.SlotChanged -> {
                        if ((evt.fieldId == 0 || evt.fieldId == fid) &&
                            (evt.date.isBlank() || evt.date == _uiState.value.selectedDate.toString())
                        ) {
                            reloadSlots(silent = true, showLiveBanner = true)
                        }
                    }
                    is SportySocketEvent.PricingUpdated -> {
                        val matchField = evt.fieldIds.isEmpty() || fid in evt.fieldIds
                        val matchDate = evt.date == null || evt.date == _uiState.value.selectedDate.toString()
                        if (matchField && matchDate) {
                            reloadSlots(silent = true)
                            _uiState.value = _uiState.value.copy(
                                liveNotice = "Bảng giá khung giờ vừa được cập nhật theo thời gian thực.",
                            )
                        }
                    }
                    is SportySocketEvent.BookingChanged -> {
                        if (evt.fieldId == 0 || evt.fieldId == fid) {
                            reloadSlots(silent = true)
                        }
                    }
                    is SportySocketEvent.Reconnected -> reloadSlots(silent = true)
                    else -> Unit
                }
            }
        }
    }

    fun loadField(fieldId: Int, userLat: Double? = null, userLng: Double? = null, initialDate: LocalDate? = null) {
        currentFieldId = fieldId
        container.socketManager.joinFieldRoom(fieldId)
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(
                loading = true,
                error = null,
                selectedDate = initialDate ?: _uiState.value.selectedDate,
                selectedSlots = emptySet(),
                liveNotice = null,
            )
            try {
                val rawField = container.catalogRepository.getFieldDetail(fieldId)
                val withDistance = container.catalogRepository.applyDistances(listOf(rawField), userLat, userLng).first()
                val favs = container.catalogRepository.getFavoriteIds()
                val reviews = runCatching { container.catalogRepository.getFieldReviews(fieldId) }.getOrDefault(emptyList())
                container.catalogRepository.recordRecentField(fieldId)

                _uiState.value = _uiState.value.copy(
                    loading = false,
                    field = withDistance,
                    isFavorite = fieldId in favs,
                    reviews = reviews,
                )
                reloadSlots(silent = false)
            } catch (e: ApiException) {
                val cached = container.catalogRepository.readCachedCatalog(userLat, userLng)
                    ?.fields?.firstOrNull { it.id == fieldId }
                if (cached != null) {
                    _uiState.value = _uiState.value.copy(
                        loading = false,
                        field = cached,
                        liveNotice = "Đang xem thông tin sân từ bộ nhớ đệm offline.",
                    )
                } else {
                    _uiState.value = _uiState.value.copy(loading = false, error = e.message)
                }
            } catch (e: Throwable) {
                _uiState.value = _uiState.value.copy(loading = false, error = e.message ?: "Không tải được chi tiết sân.")
            }
        }
    }

    fun selectDate(date: LocalDate) {
        _uiState.value = _uiState.value.copy(selectedDate = date, selectedSlots = emptySet(), liveNotice = null)
        reloadSlots(silent = false)
    }

    fun reloadSlots(silent: Boolean = false, showLiveBanner: Boolean = false) {
        val field = _uiState.value.field ?: return
        val date = _uiState.value.selectedDate
        viewModelScope.launch {
            if (!silent) {
                _uiState.value = _uiState.value.copy(slotsLoading = true)
            }
            try {
                val slots = container.catalogRepository.getFieldSlots(field.id, date, field.pricePerHour)
                val unavailableNow = slots.filter { !it.isSelectable }.map { it.startTime }.toSet()
                val prevSelected = _uiState.value.selectedSlots
                val remainingSelected = prevSelected - unavailableNow
                val notice = when {
                    remainingSelected.size < prevSelected.size ->
                        "Một khung giờ bạn vừa chọn đã được người khác giữ/đặt. Hệ thống đã cập nhật lại."
                    showLiveBanner ->
                        "Lịch trống vừa được đồng bộ trực tiếp."
                    else -> _uiState.value.liveNotice
                }
                _uiState.value = _uiState.value.copy(
                    slotsLoading = false,
                    slots = slots,
                    selectedSlots = remainingSelected,
                    liveNotice = notice,
                )
            } catch (e: ApiException) {
                _uiState.value = _uiState.value.copy(
                    slotsLoading = false,
                    liveNotice = if (!silent) e.message else _uiState.value.liveNotice,
                )
            }
        }
    }

    fun toggleSlot(startTime: String) {
        val slot = _uiState.value.slots.firstOrNull { it.startTime == startTime } ?: return
        if (!slot.isSelectable) return
        val current = _uiState.value.selectedSlots
        val next = if (startTime in current) current - startTime else current + startTime
        _uiState.value = _uiState.value.copy(selectedSlots = next, liveNotice = null)
    }

    fun clearLiveNotice() {
        _uiState.value = _uiState.value.copy(liveNotice = null)
    }

    fun toggleFavorite() {
        val fid = _uiState.value.field?.id ?: return
        viewModelScope.launch {
            val favs = container.catalogRepository.toggleFavorite(fid)
            _uiState.value = _uiState.value.copy(isFavorite = fid in favs)
        }
    }

    fun submitReview(rating: Int, comment: String) {
        val fid = _uiState.value.field?.id ?: return
        if (comment.isBlank()) {
            _uiState.value = _uiState.value.copy(reviewMessage = "Vui lòng nhập nhận xét của bạn.")
            return
        }
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(submittingReview = true, reviewMessage = null)
            try {
                container.catalogRepository.submitReview(fid, rating, comment)
                val refreshed = container.catalogRepository.getFieldReviews(fid)
                val refreshedField = runCatching { container.catalogRepository.getFieldDetail(fid) }.getOrNull()
                _uiState.value = _uiState.value.copy(
                    submittingReview = false,
                    reviews = refreshed,
                    field = refreshedField?.copy(distanceMeters = _uiState.value.field?.distanceMeters)
                        ?: _uiState.value.field,
                    reviewMessage = "Cảm ơn bạn đã đánh giá sân (+15 điểm Loyalty)!",
                )
            } catch (e: ApiException) {
                _uiState.value = _uiState.value.copy(submittingReview = false, reviewMessage = e.message)
            }
        }
    }
}

data class CheckoutFlowUiState(
    val holding: Boolean = false,
    val confirming: Boolean = false,
    val validatingVoucher: Boolean = false,
    val holdSession: HoldSession? = null,
    val holdRemainingSec: Long = 0L,
    val availablePromos: List<PromotionBanner> = emptyList(),
    val appliedVoucher: VoucherPreview? = null,
    val notes: String = "",
    val error: String? = null,
    val conflictDetected: Boolean = false,
)

class CheckoutFlowViewModel(application: Application) : AndroidViewModel(application) {
    private val container = (application as SportyApplication).container
    private val _uiState = MutableStateFlow(CheckoutFlowUiState())
    val uiState: StateFlow<CheckoutFlowUiState> = _uiState.asStateFlow()

    private val confirmLock = AtomicBoolean(false)
    private var timerJob: Job? = null
    private var holdJob: Job? = null

    fun startOrRefreshHold(
        field: SportField,
        date: LocalDate,
        slots: List<String>,
        voucherCode: String? = null,
        forceNew: Boolean = false,
    ) {
        if (slots.isEmpty()) return
        val existing = _uiState.value.holdSession
        if (!forceNew &&
            existing != null &&
            existing.fieldId == field.id &&
            existing.date == date &&
            existing.slots.sorted() == slots.sorted() &&
            remainingSecondsUntilIso(existing.expiresAt) > 15L &&
            voucherCode == existing.appliedVoucherCode
        ) {
            return
        }

        holdJob?.cancel()
        holdJob = viewModelScope.launch {
            _uiState.value = _uiState.value.copy(holding = true, error = null, conflictDetected = false)
            if (existing != null && existing.holdToken.isNotBlank()) {
                container.bookingRepository.releaseHold(existing.holdToken)
            }
            try {
                val hold = container.bookingRepository.holdSlots(field, date, slots, voucherCode)
                _uiState.value = _uiState.value.copy(
                    holding = false,
                    holdSession = hold,
                    holdRemainingSec = remainingSecondsUntilIso(hold.expiresAt),
                )
                startCountdownLoop(hold.expiresAt)
                loadPromos(field.branchId, field.sportType)
            } catch (e: ApiException) {
                _uiState.value = _uiState.value.copy(
                    holding = false,
                    holdSession = null,
                    error = e.message,
                    conflictDetected = e.code == 409,
                )
            } catch (e: Throwable) {
                _uiState.value = _uiState.value.copy(holding = false, error = e.message ?: "Không giữ được khung giờ.")
            }
        }
    }

    fun loadPromos(branchId: Int?, sportType: String?) {
        viewModelScope.launch {
            val promos = runCatching { container.bookingRepository.getAvailablePromotions(branchId, sportType) }
                .getOrDefault(emptyList())
            _uiState.value = _uiState.value.copy(availablePromos = promos)
        }
    }

    fun applyVoucher(field: SportField, date: LocalDate, slots: List<String>, rawCode: String) {
        val code = rawCode.trim().uppercase()
        if (code.isBlank()) {
            _uiState.value = _uiState.value.copy(error = "Vui lòng nhập mã khuyến mãi.")
            return
        }
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(validatingVoucher = true, error = null)
            try {
                val currentTotal = _uiState.value.holdSession?.dynamicTotalPrice ?: field.pricePerHour
                val preview = container.bookingRepository.validateVoucher(code, field.id, date, slots, currentTotal)
                if (!preview.valid) {
                    _uiState.value = _uiState.value.copy(
                        validatingVoucher = false,
                        error = preview.message.ifBlank { "Mã giảm giá không hợp lệ." },
                    )
                    return@launch
                }
                _uiState.value = _uiState.value.copy(validatingVoucher = false, appliedVoucher = preview)
                startOrRefreshHold(field, date, slots, code, forceNew = true)
            } catch (e: ApiException) {
                _uiState.value = _uiState.value.copy(validatingVoucher = false, error = e.message)
            }
        }
    }

    fun clearVoucher(field: SportField, date: LocalDate, slots: List<String>) {
        _uiState.value = _uiState.value.copy(appliedVoucher = null, error = null)
        startOrRefreshHold(field, date, slots, voucherCode = null, forceNew = true)
    }

    fun updateNotes(notes: String) {
        _uiState.value = _uiState.value.copy(notes = notes)
    }

    fun releaseActiveHold() {
        holdJob?.cancel()
        timerJob?.cancel()
        val tok = _uiState.value.holdSession?.holdToken
        _uiState.value = CheckoutFlowUiState()
        if (!tok.isNullOrBlank()) {
            viewModelScope.launch { container.bookingRepository.releaseHold(tok) }
        }
    }

    fun confirmBooking(
        field: SportField,
        date: LocalDate,
        slots: List<String>,
        onSuccess: (bookingId: Int, paidImmediately: Boolean) -> Unit,
    ) {
        if (!confirmLock.compareAndSet(false, true)) return
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(confirming = true, error = null, conflictDetected = false)
            try {
                val result = container.bookingRepository.confirmBooking(
                    field = field,
                    date = date,
                    slots = slots,
                    hold = _uiState.value.holdSession,
                    voucherCode = _uiState.value.appliedVoucher?.code,
                    notes = _uiState.value.notes,
                )
                timerJob?.cancel()
                _uiState.value = CheckoutFlowUiState()
                UpcomingBookingWidgetUpdater.refreshFromCacheOrNetwork(getApplication(), fetchNetwork = true)
                onSuccess(result.bookingId, result.paid)
            } catch (e: ApiException) {
                _uiState.value = _uiState.value.copy(
                    confirming = false,
                    error = e.message,
                    conflictDetected = e.code == 409,
                )
            } catch (e: Throwable) {
                _uiState.value = _uiState.value.copy(confirming = false, error = e.message ?: "Không tạo được đơn.")
            } finally {
                confirmLock.set(false)
            }
        }
    }

    private fun startCountdownLoop(expiresAt: String) {
        timerJob?.cancel()
        timerJob = viewModelScope.launch {
            while (true) {
                val left = remainingSecondsUntilIso(expiresAt)
                _uiState.value = _uiState.value.copy(holdRemainingSec = left)
                if (left <= 0L) break
                delay(1000L)
            }
        }
    }

    override fun onCleared() {
        holdJob?.cancel()
        timerJob?.cancel()
        super.onCleared()
    }
}

data class PaymentAndQrUiState(
    val loading: Boolean = true,
    val error: String? = null,
    val actionMessage: String? = null,
    val ticket: BookingTicket? = null,
    val vietQr: VietQrInfo? = null,
    val checkInQr: CheckInQrInfo? = null,
    val canceling: Boolean = false,
    val applyingPromo: Boolean = false,
    val remainingSec: Long = 300L,
)

class PaymentAndQrViewModel(application: Application) : AndroidViewModel(application) {
    private val container = (application as SportyApplication).container
    private val _uiState = MutableStateFlow(PaymentAndQrUiState())
    val uiState: StateFlow<PaymentAndQrUiState> = _uiState.asStateFlow()

    private var activeBookingId: Int = 0
    private var pollJob: Job? = null
    private var countdownJob: Job? = null

    init {
        viewModelScope.launch {
            container.socketManager.events.collect { evt ->
                val bid = activeBookingId
                if (bid <= 0) return@collect
                when (evt) {
                    is SportySocketEvent.BookingChanged -> {
                        if (evt.bookingId == 0 || evt.bookingId == bid) {
                            syncStatusOnly()
                        }
                    }
                    is SportySocketEvent.CheckInCompleted -> {
                        if (evt.bookingId == 0 || evt.bookingId == bid) {
                            loadCheckInQr(bid)
                            syncStatusOnly()
                        }
                    }
                    is SportySocketEvent.Reconnected -> syncStatusOnly()
                    else -> Unit
                }
            }
        }
    }

    fun loadBookingPayment(bookingId: Int) {
        activeBookingId = bookingId
        pollJob?.cancel()
        countdownJob?.cancel()
        viewModelScope.launch {
            _uiState.value = PaymentAndQrUiState(loading = true)
            try {
                val statusTicket = container.bookingRepository.getPaymentStatus(bookingId)
                var qrInfo: VietQrInfo? = null
                var checkInInfo: CheckInQrInfo? = null
                if (statusTicket.isPaid) {
                    checkInInfo = runCatching { container.bookingRepository.getCheckInQr(bookingId) }.getOrNull()
                } else if (statusTicket.isPendingPayment) {
                    qrInfo = runCatching { container.bookingRepository.requestVietQr(bookingId) }
                        .onFailure { err ->
                            _uiState.value = _uiState.value.copy(error = err.message)
                        }
                        .getOrNull()
                }
                _uiState.value = _uiState.value.copy(
                    loading = false,
                    ticket = statusTicket,
                    vietQr = qrInfo,
                    checkInQr = checkInInfo,
                )
                if (statusTicket.isPendingPayment) {
                    startPendingWatchers()
                }
            } catch (e: ApiException) {
                _uiState.value = PaymentAndQrUiState(loading = false, error = e.message)
            } catch (e: Throwable) {
                _uiState.value = PaymentAndQrUiState(loading = false, error = e.message ?: "Không tải được thông tin thanh toán.")
            }
        }
    }

    fun loadCheckInQr(bookingId: Int) {
        activeBookingId = bookingId
        viewModelScope.launch {
            if (_uiState.value.ticket == null) {
                _uiState.value = _uiState.value.copy(loading = true, error = null)
            }
            try {
                val ticket = runCatching { container.bookingRepository.getBookingDetail(bookingId) }
                    .getOrNull()
                    ?: container.bookingRepository.getPaymentStatus(bookingId)
                val qr = container.bookingRepository.getCheckInQr(bookingId)
                _uiState.value = _uiState.value.copy(
                    loading = false,
                    error = null,
                    ticket = ticket,
                    checkInQr = qr,
                )
            } catch (e: ApiException) {
                _uiState.value = _uiState.value.copy(loading = false, error = e.message)
            }
        }
    }

    fun applyVoucher(code: String) {
        val bid = activeBookingId
        if (bid <= 0 || code.isBlank()) return
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(applyingPromo = true, error = null, actionMessage = null)
            try {
                container.bookingRepository.applyPromotionToBooking(bid, code)
                val updatedTicket = container.bookingRepository.getPaymentStatus(bid)
                val updatedQr = if (updatedTicket.isPendingPayment) {
                    runCatching { container.bookingRepository.requestVietQr(bid) }.getOrNull()
                } else null
                val checkInQr = if (updatedTicket.isPaid) {
                    pollJob?.cancel()
                    countdownJob?.cancel()
                    runCatching { container.bookingRepository.getCheckInQr(bid) }.getOrNull()
                } else null
                _uiState.value = _uiState.value.copy(
                    applyingPromo = false,
                    ticket = updatedTicket,
                    vietQr = updatedQr,
                    checkInQr = checkInQr,
                    actionMessage = "Đã cập nhật mã giảm giá $code!",
                )
            } catch (e: ApiException) {
                _uiState.value = _uiState.value.copy(applyingPromo = false, error = e.message)
            }
        }
    }

    fun removeVoucher() {
        val bid = activeBookingId
        if (bid <= 0) return
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(applyingPromo = true, error = null, actionMessage = null)
            try {
                container.bookingRepository.removePromotionFromBooking(bid)
                val updatedTicket = container.bookingRepository.getPaymentStatus(bid)
                val updatedQr = if (updatedTicket.isPendingPayment) {
                    runCatching { container.bookingRepository.requestVietQr(bid) }.getOrNull()
                } else null
                _uiState.value = _uiState.value.copy(
                    applyingPromo = false,
                    ticket = updatedTicket,
                    vietQr = updatedQr,
                    actionMessage = "Đã gỡ mã giảm giá.",
                )
            } catch (e: ApiException) {
                _uiState.value = _uiState.value.copy(applyingPromo = false, error = e.message)
            }
        }
    }

    fun cancelBooking(onCancelled: () -> Unit) {
        val bid = activeBookingId
        if (bid <= 0) return
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(canceling = true, error = null)
            try {
                container.bookingRepository.cancelPendingBooking(bid)
                pollJob?.cancel()
                countdownJob?.cancel()
                _uiState.value = _uiState.value.copy(canceling = false)
                UpcomingBookingWidgetUpdater.refreshFromCacheOrNetwork(getApplication(), fetchNetwork = true)
                onCancelled()
            } catch (e: ApiException) {
                _uiState.value = _uiState.value.copy(canceling = false, error = e.message)
            }
        }
    }

    fun setActionMessage(msg: String?) {
        _uiState.value = _uiState.value.copy(actionMessage = msg)
    }

    fun clearWatchers() {
        pollJob?.cancel()
        countdownJob?.cancel()
    }

    private fun startPendingWatchers() {
        pollJob?.cancel()
        pollJob = viewModelScope.launch {
            while (true) {
                delay(3000L)
                syncStatusOnly()
                val cur = _uiState.value.ticket
                if (cur != null && !cur.isPendingPayment) break
            }
        }
        countdownJob?.cancel()
        countdownJob = viewModelScope.launch {
            var left = 300L
            while (left > 0L) {
                _uiState.value = _uiState.value.copy(remainingSec = left)
                delay(1000L)
                left--
            }
            syncStatusOnly()
        }
    }

    fun syncStatusOnly() {
        val bid = activeBookingId
        if (bid <= 0) return
        viewModelScope.launch {
            val statusTicket = runCatching { container.bookingRepository.getPaymentStatus(bid) }.getOrNull() ?: return@launch
            var qr = _uiState.value.checkInQr
            if (statusTicket.isPaid) {
                pollJob?.cancel()
                countdownJob?.cancel()
                if (qr == null || !qr.isUsed) {
                    qr = runCatching { container.bookingRepository.getCheckInQr(bid) }.getOrNull() ?: qr
                }
            } else if (!statusTicket.isPendingPayment) {
                pollJob?.cancel()
                countdownJob?.cancel()
            }
            _uiState.value = _uiState.value.copy(
                ticket = statusTicket,
                checkInQr = qr,
            )
        }
    }

    override fun onCleared() {
        clearWatchers()
        super.onCleared()
    }
}
