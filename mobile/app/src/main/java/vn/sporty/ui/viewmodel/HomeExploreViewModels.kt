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
import vn.sporty.device.BookingReminderWorker
import vn.sporty.widget.UpcomingBookingWidgetUpdater
import vn.sporty.domain.model.BookingStatusGroup
import vn.sporty.domain.model.BookingTicket
import vn.sporty.domain.model.Branch
import vn.sporty.domain.model.PromotionBanner
import vn.sporty.domain.model.SportCategory
import vn.sporty.domain.model.SportField
import vn.sporty.domain.model.normalizeAscii
import vn.sporty.domain.model.vnToday

data class AuthUiState(
    val loading: Boolean = false,
    val error: String? = null,
    val info: String? = null,
)

class AuthViewModel(application: Application) : AndroidViewModel(application) {
    private val container = (application as SportyApplication).container
    private val _uiState = MutableStateFlow(AuthUiState())
    val uiState: StateFlow<AuthUiState> = _uiState.asStateFlow()

    fun clearMessages() {
        _uiState.value = _uiState.value.copy(error = null, info = null)
    }

    fun login(usernameOrEmail: String, password: String, onSuccess: () -> Unit) {
        if (usernameOrEmail.isBlank() || password.isBlank()) {
            _uiState.value = AuthUiState(error = "Vui lòng nhập đầy đủ tên đăng nhập và mật khẩu.")
            return
        }
        viewModelScope.launch {
            _uiState.value = AuthUiState(loading = true)
            try {
                container.authRepository.login(usernameOrEmail, password)
                _uiState.value = AuthUiState(loading = false)
                onSuccess()
            } catch (e: ApiException) {
                _uiState.value = AuthUiState(loading = false, error = e.message)
            } catch (e: Throwable) {
                _uiState.value = AuthUiState(loading = false, error = e.message ?: "Đăng nhập thất bại.")
            }
        }
    }

    fun register(
        username: String,
        fullName: String,
        phone: String,
        email: String,
        password: String,
        confirmPassword: String,
        onRegistered: () -> Unit,
    ) {
        val cleanPhone = phone.trim()
        when {
            username.isBlank() || fullName.isBlank() || cleanPhone.isBlank() || email.isBlank() -> {
                _uiState.value = AuthUiState(error = "Vui lòng điền đầy đủ thông tin tài khoản.")
                return
            }
            !Regex("^0\\d{8,10}$").matches(cleanPhone) -> {
                _uiState.value = AuthUiState(error = "Số điện thoại chưa đúng định dạng (bắt đầu bằng 0, 9-11 số).")
                return
            }
            !email.contains("@") -> {
                _uiState.value = AuthUiState(error = "Email chưa đúng định dạng.")
                return
            }
            password.length < 6 -> {
                _uiState.value = AuthUiState(error = "Mật khẩu cần ít nhất 6 ký tự.")
                return
            }
            password != confirmPassword -> {
                _uiState.value = AuthUiState(error = "Mật khẩu xác nhận không khớp.")
                return
            }
        }
        viewModelScope.launch {
            _uiState.value = AuthUiState(loading = true)
            try {
                val msg = container.authRepository.register(username, password, fullName, cleanPhone, email)
                _uiState.value = AuthUiState(loading = false, info = msg)
                onRegistered()
            } catch (e: ApiException) {
                _uiState.value = AuthUiState(loading = false, error = e.message)
            } catch (e: Throwable) {
                _uiState.value = AuthUiState(loading = false, error = e.message ?: "Đăng ký thất bại.")
            }
        }
    }
}

data class HomeUiState(
    val loading: Boolean = true,
    val error: String? = null,
    val isFromCache: Boolean = false,
    val cacheUpdatedAtMillis: Long? = null,
    val branches: List<Branch> = emptyList(),
    val fields: List<SportField> = emptyList(),
    val nearestFields: List<SportField> = emptyList(),
    val recommendedFields: List<SportField> = emptyList(),
    val recentFields: List<SportField> = emptyList(),
    val banners: List<PromotionBanner> = emptyList(),
    val upcomingBooking: BookingTicket? = null,
    val favoriteIds: Set<Int> = emptySet(),
    val searchHistory: List<String> = emptyList(),
    val selectedSport: SportCategory = SportCategory.ALL,
)

class HomeViewModel(application: Application) : AndroidViewModel(application) {
    private val container = (application as SportyApplication).container
    private val _uiState = MutableStateFlow(HomeUiState())
    val uiState: StateFlow<HomeUiState> = _uiState.asStateFlow()

    private var lastLat: Double? = null
    private var lastLng: Double? = null

    init {
        viewModelScope.launch {
            container.socketManager.events.collect { evt ->
                when (evt) {
                    is SportySocketEvent.BookingChanged,
                    is SportySocketEvent.PricingUpdated,
                    is SportySocketEvent.SlotChanged,
                    is SportySocketEvent.MarketingUpdated,
                    is SportySocketEvent.CheckInCompleted,
                    is SportySocketEvent.Reconnected -> refresh(lastLat, lastLng, silent = true)
                    else -> Unit
                }
            }
        }
    }

    fun refresh(userLat: Double? = lastLat, userLng: Double? = lastLng, silent: Boolean = false) {
        lastLat = userLat
        lastLng = userLng
        val reqOwner = container.authRepository.ownerKey
        viewModelScope.launch {
            if (!silent && _uiState.value.fields.isEmpty()) {
                _uiState.value = _uiState.value.copy(loading = true, error = null)
            }
            try {
                val snap = container.catalogRepository.loadCatalog(vnToday(), userLat, userLng)
                val favIds = container.catalogRepository.getFavoriteIds()
                val recentIds = container.catalogRepository.getRecentFieldIds()
                val history = container.catalogRepository.getSearchHistory()

                var myBookings: List<BookingTicket> = emptyList()
                if (!container.authRepository.currentToken.isNullOrBlank()) {
                    myBookings = runCatching { container.bookingRepository.getMyBookings().bookings }
                        .getOrDefault(emptyList())
                    if (myBookings.isNotEmpty()) {
                        BookingReminderWorker.scheduleForUpcoming(getApplication(), myBookings)
                    }
                    UpcomingBookingWidgetUpdater.refreshFromCacheOrNetwork(getApplication(), fetchNetwork = false)
                }
                if (reqOwner != container.authRepository.ownerKey) return@launch

                val upcoming = myBookings
                    .filter {
                        !it.date.isBefore(vnToday()) &&
                            (it.group == BookingStatusGroup.UPCOMING || it.group == BookingStatusGroup.PENDING_PAYMENT)
                    }
                    .sortedWith(compareBy<BookingTicket> { it.date }.thenBy { it.startTime })
                    .firstOrNull()

                val fieldById = snap.fields.associateBy { it.id }
                val recents = recentIds.mapNotNull { fieldById[it] }

                val nearest = snap.fields
                    .filter { it.distanceMeters != null }
                    .sortedBy { it.distanceMeters }
                    .take(8)

                val recommended = buildRecommendations(snap.fields, myBookings)

                _uiState.value = _uiState.value.copy(
                    loading = false,
                    error = null,
                    isFromCache = snap.isFromCache,
                    cacheUpdatedAtMillis = snap.updatedAtMillis,
                    branches = snap.branches,
                    fields = snap.fields,
                    nearestFields = nearest,
                    recommendedFields = recommended,
                    recentFields = recents,
                    banners = snap.banners,
                    upcomingBooking = upcoming,
                    favoriteIds = favIds,
                    searchHistory = history,
                )
            } catch (e: ApiException) {
                _uiState.value = _uiState.value.copy(
                    loading = false,
                    error = if (_uiState.value.fields.isEmpty()) e.message else null,
                )
            } catch (e: Throwable) {
                _uiState.value = _uiState.value.copy(
                    loading = false,
                    error = if (_uiState.value.fields.isEmpty()) (e.message ?: "Không thể tải trang chủ.") else null,
                )
            }
        }
    }

    fun selectSport(category: SportCategory) {
        _uiState.value = _uiState.value.copy(selectedSport = category)
    }

    fun updateDistances(lat: Double?, lng: Double?) {
        lastLat = lat
        lastLng = lng
        val currentFields = _uiState.value.fields
        if (currentFields.isEmpty()) {
            refresh(lat, lng, silent = true)
            return
        }
        val updated = container.catalogRepository.applyDistances(currentFields, lat, lng)
        val byId = updated.associateBy { it.id }
        _uiState.value = _uiState.value.copy(
            fields = updated,
            nearestFields = updated.filter { it.distanceMeters != null }.sortedBy { it.distanceMeters }.take(8),
            recommendedFields = _uiState.value.recommendedFields.mapNotNull { byId[it.id] },
            recentFields = _uiState.value.recentFields.mapNotNull { byId[it.id] },
        )
    }

    fun toggleFavorite(fieldId: Int) {
        viewModelScope.launch {
            val favs = container.catalogRepository.toggleFavorite(fieldId)
            _uiState.value = _uiState.value.copy(favoriteIds = favs)
        }
    }

    private fun buildRecommendations(fields: List<SportField>, history: List<BookingTicket>): List<SportField> {
        val bookedCounts = history.groupingBy { it.fieldId }.eachCount()
        val favSports = container.authRepository.currentUser?.favoriteSports
            ?.map { normalizeAscii(it) }
            ?.toSet()
            ?: emptySet()
        val bookedSports = history.map { normalizeAscii(it.fieldType) }.filter { it.isNotBlank() }.toSet()
        val preferredSports = favSports + bookedSports

        return fields.sortedWith(
            compareByDescending<SportField> {
                var score = 0.0
                if (normalizeAscii(it.sportType) in preferredSports) score += 2.5
                score += (bookedCounts[it.id] ?: 0) * 1.2
                if (it.reviewCount > 0 && it.rating != null) score += it.rating
                if (it.maxDiscountPercent > 0) score += 1.0
                score
            }.thenBy { it.distanceMeters ?: Double.MAX_VALUE },
        ).take(8)
    }
}

enum class ExploreViewMode { LIST, MAP }

data class ExploreUiState(
    val loading: Boolean = true,
    val error: String? = null,
    val isFromCache: Boolean = false,
    val cacheUpdatedAtMillis: Long? = null,
    val viewMode: ExploreViewMode = ExploreViewMode.LIST,
    val query: String = "",
    val selectedSport: SportCategory = SportCategory.ALL,
    val maxDistanceKm: Float? = null,
    val maxPrice: Long? = null,
    val selectedDate: java.time.LocalDate = vnToday(),
    val selectedSlotHour: String? = null,
    val onlyAvailable: Boolean = false,
    val sortByNearest: Boolean = true,
    val branches: List<Branch> = emptyList(),
    val allFields: List<SportField> = emptyList(),
    val filteredFields: List<SportField> = emptyList(),
    val availableFieldIdsForSlot: Set<Int>? = null,
    val selectedBranchOnMap: Branch? = null,
    val favoriteIds: Set<Int> = emptySet(),
    val searchHistory: List<String> = emptyList(),
)

class ExploreViewModel(application: Application) : AndroidViewModel(application) {
    private val container = (application as SportyApplication).container
    private val _uiState = MutableStateFlow(ExploreUiState())
    val uiState: StateFlow<ExploreUiState> = _uiState.asStateFlow()

    private var lastLat: Double? = null
    private var lastLng: Double? = null

    init {
        viewModelScope.launch {
            container.socketManager.events.collect { evt ->
                when (evt) {
                    is SportySocketEvent.SlotChanged,
                    is SportySocketEvent.PricingUpdated,
                    is SportySocketEvent.BookingChanged,
                    is SportySocketEvent.Reconnected -> refresh(lastLat, lastLng, silent = true)
                    else -> Unit
                }
            }
        }
    }

    fun refresh(userLat: Double? = lastLat, userLng: Double? = lastLng, silent: Boolean = false) {
        lastLat = userLat
        lastLng = userLng
        viewModelScope.launch {
            if (!silent && _uiState.value.allFields.isEmpty()) {
                _uiState.value = _uiState.value.copy(loading = true, error = null)
            }
            try {
                val snap = container.catalogRepository.loadCatalog(_uiState.value.selectedDate, userLat, userLng)
                val favs = container.catalogRepository.getFavoriteIds()
                val history = container.catalogRepository.getSearchHistory()
                _uiState.value = _uiState.value.copy(
                    loading = false,
                    error = null,
                    isFromCache = snap.isFromCache,
                    cacheUpdatedAtMillis = snap.updatedAtMillis,
                    branches = snap.branches,
                    allFields = snap.fields,
                    favoriteIds = favs,
                    searchHistory = history,
                )
                applyFilters()
                if (!_uiState.value.selectedSlotHour.isNullOrBlank()) {
                    loadSlotAvailability(_uiState.value.selectedDate, _uiState.value.selectedSlotHour!!)
                }
            } catch (e: ApiException) {
                _uiState.value = _uiState.value.copy(
                    loading = false,
                    error = if (_uiState.value.allFields.isEmpty()) e.message else null,
                )
            } catch (e: Throwable) {
                _uiState.value = _uiState.value.copy(
                    loading = false,
                    error = if (_uiState.value.allFields.isEmpty()) (e.message ?: "Không tải được danh sách sân.") else null,
                )
            }
        }
    }

    fun setViewMode(mode: ExploreViewMode) {
        _uiState.value = _uiState.value.copy(viewMode = mode)
    }

    fun setQuery(q: String, saveHistory: Boolean = false) {
        _uiState.value = _uiState.value.copy(query = q)
        applyFilters()
        if (saveHistory && q.trim().length >= 2) {
            viewModelScope.launch {
                container.catalogRepository.saveSearchQuery(q)
                _uiState.value = _uiState.value.copy(searchHistory = container.catalogRepository.getSearchHistory())
            }
        }
    }

    fun setSport(cat: SportCategory) {
        _uiState.value = _uiState.value.copy(selectedSport = cat)
        applyFilters()
    }

    fun updateFilters(
        sport: SportCategory,
        maxDistanceKm: Float?,
        maxPrice: Long?,
        date: java.time.LocalDate,
        slotHour: String?,
        onlyAvailable: Boolean,
        sortByNearest: Boolean,
    ) {
        val prevDate = _uiState.value.selectedDate
        val prevSlot = _uiState.value.selectedSlotHour
        _uiState.value = _uiState.value.copy(
            selectedSport = sport,
            maxDistanceKm = maxDistanceKm,
            maxPrice = maxPrice,
            selectedDate = date,
            selectedSlotHour = slotHour,
            onlyAvailable = onlyAvailable,
            sortByNearest = sortByNearest,
            availableFieldIdsForSlot = if (slotHour.isNullOrBlank()) null else _uiState.value.availableFieldIdsForSlot,
        )
        if (date != prevDate) {
            refresh(lastLat, lastLng, silent = true)
        } else if (slotHour != prevSlot && !slotHour.isNullOrBlank()) {
            loadSlotAvailability(date, slotHour)
        } else {
            applyFilters()
        }
    }

    private fun loadSlotAvailability(date: java.time.LocalDate, slotHour: String) {
        viewModelScope.launch {
            val fields = _uiState.value.allFields
            val matching = mutableSetOf<Int>()
            for (field in fields) {
                val slots = runCatching {
                    container.catalogRepository.getFieldSlots(field.id, date, field.pricePerHour)
                }.getOrNull() ?: continue
                if (slots.any { it.startTime == slotHour && it.isSelectable }) {
                    matching.add(field.id)
                }
            }
            _uiState.value = _uiState.value.copy(availableFieldIdsForSlot = matching)
            applyFilters()
        }
    }

    fun clearFilters() {
        _uiState.value = _uiState.value.copy(
            query = "",
            selectedSport = SportCategory.ALL,
            maxDistanceKm = null,
            maxPrice = null,
            selectedDate = vnToday(),
            selectedSlotHour = null,
            onlyAvailable = false,
            availableFieldIdsForSlot = null,
        )
        applyFilters()
    }

    fun selectBranchOnMap(branch: Branch?) {
        _uiState.value = _uiState.value.copy(selectedBranchOnMap = branch)
    }

    fun updateDistances(lat: Double?, lng: Double?) {
        lastLat = lat
        lastLng = lng
        val updated = container.catalogRepository.applyDistances(_uiState.value.allFields, lat, lng)
        _uiState.value = _uiState.value.copy(allFields = updated)
        applyFilters()
    }

    fun toggleFavorite(fieldId: Int) {
        viewModelScope.launch {
            val favs = container.catalogRepository.toggleFavorite(fieldId)
            _uiState.value = _uiState.value.copy(favoriteIds = favs)
        }
    }

    private fun applyFilters() {
        val s = _uiState.value
        val normQuery = normalizeAscii(s.query)
        val filtered = s.allFields.filter { field ->
            val sportOk = s.selectedSport == SportCategory.ALL || field.category == s.selectedSport
            val queryOk = normQuery.isBlank() ||
                normalizeAscii("${field.name} ${field.sportType} ${field.branchName} ${field.branchAddress}")
                    .contains(normQuery)
            val distOk = s.maxDistanceKm == null ||
                (field.distanceMeters != null && field.distanceMeters <= s.maxDistanceKm * 1000.0)
            val priceOk = s.maxPrice == null || field.displayPrice <= s.maxPrice
            val availCountOk = !s.onlyAvailable || (field.availableCount == null || field.availableCount > 0)
            val slotOk = s.availableFieldIdsForSlot == null || field.id in s.availableFieldIdsForSlot
            sportOk && queryOk && distOk && priceOk && availCountOk && slotOk
        }.let { list ->
            if (s.sortByNearest && list.any { it.distanceMeters != null }) {
                list.sortedWith(compareBy<SportField> { it.distanceMeters ?: Double.MAX_VALUE }.thenBy { it.displayPrice })
            } else {
                list.sortedBy { it.displayPrice }
            }
        }
        _uiState.value = s.copy(filteredFields = filtered)
    }
}
