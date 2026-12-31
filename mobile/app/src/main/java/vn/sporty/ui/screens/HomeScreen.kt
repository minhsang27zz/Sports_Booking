package vn.sporty.ui.screens

import android.Manifest
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowForward
import androidx.compose.material.icons.rounded.Assessment
import androidx.compose.material.icons.rounded.AutoAwesome
import androidx.compose.material.icons.rounded.Directions
import androidx.compose.material.icons.rounded.LocationOn
import androidx.compose.material.icons.rounded.Map
import androidx.compose.material.icons.rounded.Mic
import androidx.compose.material.icons.rounded.MyLocation
import androidx.compose.material.icons.rounded.Notifications
import androidx.compose.material.icons.rounded.QrCode2
import androidx.compose.material.icons.rounded.SportsSoccer
import androidx.compose.material3.Badge
import androidx.compose.material3.BadgedBox
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import vn.sporty.R
import vn.sporty.device.ExternalActionsHelper
import vn.sporty.device.LocationHelper
import vn.sporty.domain.model.AreaPreset
import vn.sporty.domain.model.BookingTicket
import vn.sporty.domain.model.DEFAULT_AREA_PRESETS
import vn.sporty.domain.model.PromotionBanner
import vn.sporty.domain.model.SportCategory
import vn.sporty.domain.model.SportField
import vn.sporty.domain.util.Formatters
import vn.sporty.ui.components.BookingStatusBadge
import vn.sporty.ui.components.SmartWeatherCard
import vn.sporty.ui.components.SportyBannerCarousel
import vn.sporty.ui.components.SportyBottomSheet
import vn.sporty.ui.components.SportyButton
import vn.sporty.ui.components.SportyButtonStyle
import vn.sporty.ui.components.SportyDialog
import vn.sporty.ui.components.SportyEmptyState
import vn.sporty.ui.components.SportyErrorState
import vn.sporty.ui.components.SportyFieldCard
import vn.sporty.ui.components.SportyFieldImage
import vn.sporty.ui.components.SportyOfflineBanner
import vn.sporty.ui.components.SportySearchBar
import vn.sporty.ui.components.SportySkeletonCard
import vn.sporty.ui.components.SportySportFiveRow
import vn.sporty.ui.theme.SportyColors
import vn.sporty.ui.theme.SportySpacing
import vn.sporty.ui.viewmodel.AppViewModel
import vn.sporty.ui.viewmodel.HomeViewModel
import vn.sporty.ui.viewmodel.LocationDisplayState
import vn.sporty.ui.viewmodel.WeatherViewModel

@Composable
fun HomeScreen(
    appViewModel: AppViewModel,
    homeViewModel: HomeViewModel,
    weatherViewModel: WeatherViewModel,
    onOpenExplore: (sport: SportCategory?, query: String?, mapMode: Boolean, voiceStart: Boolean) -> Unit,
    onOpenFieldDetail: (Int) -> Unit,
    onOpenAiAssistant: (voiceImmediate: Boolean) -> Unit,
    onOpenNotifications: () -> Unit,
    onOpenLogin: () -> Unit,
    onOpenPayment: (Int) -> Unit,
    onOpenCheckInQr: (Int) -> Unit,
    onOpenBookingDetail: (Int) -> Unit,
    onOpenWrapped: () -> Unit,
) {
    val ctx = LocalContext.current
    val session by appViewModel.session.collectAsState()
    val unread by appViewModel.unreadNotifications.collectAsState()
    val locationState by appViewModel.locationState.collectAsState()
    val ui by homeViewModel.uiState.collectAsState()
    val weatherMap by weatherViewModel.forecasts.collectAsState()
    val weatherLoadingKeys by weatherViewModel.loadingKeys.collectAsState()

    var quickQuery by remember { mutableStateOf("") }
    var showLocationSheet by remember { mutableStateOf(false) }
    var showLocationRationale by remember { mutableStateOf(false) }

    val locPermissionLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions(),
    ) { grants ->
        val granted = grants[Manifest.permission.ACCESS_FINE_LOCATION] == true ||
            grants[Manifest.permission.ACCESS_COARSE_LOCATION] == true
        if (granted) {
            appViewModel.refreshGpsLocation {
                val latLng = appViewModel.effectiveLatLng
                homeViewModel.updateDistances(latLng?.first, latLng?.second)
            }
        } else {
            appViewModel.markLocationPermissionDenied(permanentlyDenied = false)
            showLocationSheet = true
        }
    }

    LaunchedEffect(locationState) {
        val latLng = appViewModel.effectiveLatLng
        homeViewModel.updateDistances(latLng?.first, latLng?.second)
    }

    LaunchedEffect(session?.token) {
        val latLng = appViewModel.effectiveLatLng
        homeViewModel.refresh(latLng?.first, latLng?.second, silent = ui.fields.isNotEmpty())
    }

    val filteredCatalog = remember(ui.fields, ui.selectedSport) {
        if (ui.selectedSport == SportCategory.ALL) ui.fields
        else ui.fields.filter { it.category == ui.selectedSport }
    }

    LazyColumn(
        modifier = Modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.background)
            .statusBarsPadding(),
        contentPadding = PaddingValues(
            start = SportySpacing.screenHorizontal,
            end = SportySpacing.screenHorizontal,
            top = 12.dp,
            bottom = 28.dp,
        ),
        verticalArrangement = Arrangement.spacedBy(18.dp),
    ) {
        // A. Header: logo, vị trí, thông báo, avatar & lời chào theo giờ
        item {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        Surface(
                            shape = RoundedCornerShape(14.dp),
                            color = MaterialTheme.colorScheme.primaryContainer,
                            modifier = Modifier.size(42.dp),
                        ) {
                            Box(contentAlignment = Alignment.Center) {
                                Image(
                                    painter = painterResource(R.drawable.mark),
                                    contentDescription = "SPORTY",
                                    modifier = Modifier.size(26.dp),
                                )
                            }
                        }
                        Column {
                            Text(
                                "${Formatters.greetingByHour()}, ${session?.user?.name ?: "Bạn"}",
                                style = MaterialTheme.typography.titleMedium,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            Surface(
                                onClick = { showLocationSheet = true },
                                shape = RoundedCornerShape(999.dp),
                                color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.7f),
                            ) {
                                Row(
                                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                                ) {
                                    Icon(
                                        Icons.Rounded.LocationOn,
                                        contentDescription = null,
                                        tint = MaterialTheme.colorScheme.primary,
                                        modifier = Modifier.size(14.dp),
                                    )
                                    Text(
                                        appViewModel.currentAreaLabel,
                                        style = MaterialTheme.typography.labelSmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                            }
                        }
                    }

                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        IconButton(
                            onClick = {
                                if (session == null) onOpenLogin() else onOpenNotifications()
                            },
                            modifier = Modifier.size(44.dp),
                        ) {
                            BadgedBox(
                                badge = {
                                    if (unread > 0) {
                                        Badge {
                                            Text(if (unread > 9) "9+" else unread.toString())
                                        }
                                    }
                                },
                            ) {
                                Icon(Icons.Rounded.Notifications, contentDescription = "Thông báo")
                            }
                        }

                        if (session == null) {
                            Surface(
                                onClick = onOpenLogin,
                                shape = RoundedCornerShape(14.dp),
                                color = MaterialTheme.colorScheme.primary,
                            ) {
                                Text(
                                    "Đăng nhập",
                                    style = MaterialTheme.typography.labelMedium,
                                    color = MaterialTheme.colorScheme.onPrimary,
                                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
                                )
                            }
                        } else {
                            Surface(
                                shape = CircleShape,
                                color = MaterialTheme.colorScheme.primary,
                                modifier = Modifier.size(38.dp),
                            ) {
                                Box(contentAlignment = Alignment.Center) {
                                    Text(
                                        session!!.user.name.take(1).uppercase(),
                                        style = MaterialTheme.typography.titleSmall,
                                        color = MaterialTheme.colorScheme.onPrimary,
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }

        // B. Thanh tìm kiếm nổi bật + lịch sử tìm kiếm gần đây
        item {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                SportySearchBar(
                    query = quickQuery,
                    onQueryChange = { quickQuery = it },
                    onSubmit = {
                        onOpenExplore(ui.selectedSport, quickQuery, false, false)
                    },
                    onVoiceClick = {
                        onOpenExplore(ui.selectedSport, null, false, true)
                    },
                    onFilterClick = {
                        onOpenExplore(ui.selectedSport, quickQuery, false, false)
                    },
                )

                if (ui.searchHistory.isNotEmpty()) {
                    LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        items(ui.searchHistory.take(5)) { term ->
                            Surface(
                                onClick = { onOpenExplore(null, term, false, false) },
                                shape = RoundedCornerShape(999.dp),
                                color = MaterialTheme.colorScheme.surface,
                                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                            ) {
                                Text(
                                    term,
                                    style = MaterialTheme.typography.labelSmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
                                )
                            }
                        }
                    }
                }
            }
        }

        // Banner Offline Cache (nếu đang dùng dữ liệu lưu đệm)
        if (ui.isFromCache) {
            item {
                SportyOfflineBanner(
                    updatedAtMillis = ui.cacheUpdatedAtMillis,
                    onRetry = {
                        val ll = appViewModel.effectiveLatLng
                        homeViewModel.refresh(ll?.first, ll?.second)
                    },
                )
            }
        }

        // C. Banner khuyến mãi đang hoạt động (tự thu gọn nếu trống)
        if (ui.banners.isNotEmpty()) {
            item {
                SportyBannerCarousel(
                    banners = ui.banners,
                    onBannerClick = { banner ->
                        val cat = SportCategory.fromRaw(banner.sportType)
                        onOpenExplore(if (cat != SportCategory.ALL) cat else null, null, false, false)
                    },
                )
            }
        }

        // D. Danh mục 5 môn thể thao (hiển thị trọn vẹn cả 5 trên cùng 1 hàng)
        item {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                SectionHeader(
                    title = "Bộ môn thể thao",
                    actionLabel = "Xem tất cả",
                    onAction = { onOpenExplore(SportCategory.ALL, null, false, false) },
                )
                SportySportFiveRow(
                    selected = ui.selectedSport,
                    onSelect = { cat ->
                        homeViewModel.selectSport(cat)
                    },
                )
            }
        }

        // E. Lịch chơi sắp tới (chỉ hiển thị khi có đơn phù hợp) + Dự báo thời tiết chi nhánh
        ui.upcomingBooking?.let { ticket ->
            item {
                val matchedField = ui.fields.firstOrNull { it.id == ticket.fieldId }
                val matchedBranch = ui.branches.firstOrNull { it.id == (ticket.branchId ?: matchedField?.branchId) }
                val wLat = ticket.branchLat ?: matchedField?.branchLat ?: matchedBranch?.lat
                val wLng = ticket.branchLng ?: matchedField?.branchLng ?: matchedBranch?.lng
                val wKey = "home_${ticket.id}_${ticket.date}"
                LaunchedEffect(wKey, wLat, wLng) {
                    if (wLat != null && wLng != null) {
                        weatherViewModel.loadForecast(
                            key = wKey,
                            branchId = ticket.branchId ?: matchedField?.branchId,
                            branchName = ticket.branchName.ifBlank { matchedBranch?.name ?: "Chi nhánh" },
                            lat = wLat,
                            lng = wLng,
                            date = ticket.date,
                            slots = ticket.slots.ifEmpty { listOf(ticket.startTime) },
                        )
                    }
                }
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    SectionHeader(title = "Lịch chơi sắp tới")
                    UpcomingBookingHomeCard(
                        ticket = ticket,
                        onOpenDetail = { onOpenBookingDetail(ticket.id) },
                        onOpenQr = { onOpenCheckInQr(ticket.id) },
                        onPayNow = { onOpenPayment(ticket.id) },
                        onDirections = {
                            ExternalActionsHelper.openDirections(
                                ctx,
                                wLat,
                                wLng,
                                listOf(ticket.branchName, ticket.branchAddress).filter { it.isNotBlank() }.joinToString(" - "),
                            )
                        },
                    )
                    if (wLat != null && wLng != null) {
                        SmartWeatherCard(
                            forecast = weatherMap[wKey],
                            loading = wKey in weatherLoadingKeys,
                            compact = true,
                            onRetry = {
                                weatherViewModel.loadForecast(
                                    key = wKey,
                                    branchId = ticket.branchId ?: matchedField?.branchId,
                                    branchName = ticket.branchName.ifBlank { "Chi nhánh" },
                                    lat = wLat,
                                    lng = wLng,
                                    date = ticket.date,
                                    slots = ticket.slots.ifEmpty { listOf(ticket.startTime) },
                                )
                            },
                        )
                    }
                }
            }
        }

        // Lối tắt gọn SPORTY Wrapped khi người dùng đã đăng nhập và có dữ liệu đặt sân
        if (session != null && ui.upcomingBooking != null) {
            item {
                Surface(
                    onClick = onOpenWrapped,
                    shape = RoundedCornerShape(16.dp),
                    color = MaterialTheme.colorScheme.surface,
                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.primary.copy(alpha = 0.28f)),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 14.dp, vertical = 12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        Icon(Icons.Rounded.Assessment, contentDescription = null, tint = MaterialTheme.colorScheme.primary)
                        Column(modifier = Modifier.weight(1f)) {
                            Text("SPORTY Wrapped • Thống kê của tôi", style = MaterialTheme.typography.titleSmall)
                            Text("Xem số giờ đã đặt & chi tiêu tháng này", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                        Icon(Icons.AutoMirrored.Rounded.ArrowForward, contentDescription = "Mở thống kê", tint = MaterialTheme.colorScheme.primary)
                    }
                }
            }
        }

        // F. Sân gần bạn (GPS thực tế hoặc khu vực đã chọn)
        item {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                SectionHeader(
                    title = "Sân gần bạn",
                    actionLabel = if (ui.nearestFields.isNotEmpty()) "Mở bản đồ" else null,
                    onAction = { onOpenExplore(null, null, true, false) },
                )

                if (ui.nearestFields.isNotEmpty()) {
                    LazyRow(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        items(ui.nearestFields, key = { "near_${it.id}" }) { field ->
                            SportyFieldCard(
                                field = field,
                                isFavorite = field.id in ui.favoriteIds,
                                onClick = { onOpenFieldDetail(field.id) },
                                onToggleFavorite = { homeViewModel.toggleFavorite(field.id) },
                                modifier = Modifier.width(278.dp),
                            )
                        }
                    }
                } else {
                    Surface(
                        shape = RoundedCornerShape(SportySpacing.cardRadius),
                        color = MaterialTheme.colorScheme.surface,
                        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Column(
                            modifier = Modifier.padding(16.dp),
                            verticalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                            ) {
                                Icon(Icons.Rounded.MyLocation, contentDescription = null, tint = MaterialTheme.colorScheme.primary)
                                Text(
                                    "Bật vị trí hoặc chọn khu vực để sắp xếp các chi nhánh gần bạn nhất.",
                                    style = MaterialTheme.typography.bodyMedium,
                                    modifier = Modifier.weight(1f),
                                )
                            }
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                SportyButton(
                                    text = "Dùng vị trí GPS",
                                    leadingIcon = Icons.Rounded.MyLocation,
                                    onClick = {
                                        if (LocationHelper.hasLocationPermission(ctx)) {
                                            if (!LocationHelper.isLocationEnabled(ctx)) {
                                                LocationHelper.openLocationSettings(ctx)
                                            } else {
                                                appViewModel.refreshGpsLocation()
                                            }
                                        } else {
                                            showLocationRationale = true
                                        }
                                    },
                                    modifier = Modifier.weight(1f),
                                )
                                SportyButton(
                                    text = "Chọn khu vực",
                                    style = SportyButtonStyle.OUTLINE,
                                    onClick = { showLocationSheet = true },
                                    modifier = Modifier.weight(1f),
                                )
                            }
                        }
                    }
                }
            }
        }

        // G. Sân nổi bật & Gợi ý cá nhân (hoặc lọc theo bộ môn đang chọn)
        item {
            val sectionTitle = if (ui.selectedSport != SportCategory.ALL) {
                "Sân ${ui.selectedSport.label} nổi bật"
            } else {
                "Sân nổi bật & Gợi ý cho bạn"
            }
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                SectionHeader(
                    title = sectionTitle,
                    actionLabel = "Khám phá thêm",
                    onAction = { onOpenExplore(ui.selectedSport, null, false, false) },
                )

                when {
                    ui.loading && ui.fields.isEmpty() -> {
                        SportySkeletonCard()
                        Spacer(Modifier.height(8.dp))
                        SportySkeletonCard()
                    }
                    !ui.error.isNullOrBlank() && ui.fields.isEmpty() -> {
                        SportyErrorState(
                            message = ui.error!!,
                            onRetry = {
                                val ll = appViewModel.effectiveLatLng
                                homeViewModel.refresh(ll?.first, ll?.second)
                            },
                        )
                    }
                    else -> {
                        val displayList = if (ui.selectedSport != SportCategory.ALL) {
                            filteredCatalog
                        } else {
                            ui.recommendedFields.ifEmpty { ui.fields }
                        }
                        if (displayList.isEmpty()) {
                            SportyEmptyState(
                                icon = Icons.Rounded.SportsSoccer,
                                title = "Chưa có sân phù hợp",
                                subtitle = "Hãy chọn bộ môn khác hoặc xem toàn bộ hệ thống sân SPORTY.",
                                actionText = "Xem tất cả sân",
                                onAction = { homeViewModel.selectSport(SportCategory.ALL) },
                            )
                        } else {
                            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                                displayList.take(6).forEach { field ->
                                    SportyFieldCard(
                                        field = field,
                                        isFavorite = field.id in ui.favoriteIds,
                                        onClick = { onOpenFieldDetail(field.id) },
                                        onToggleFavorite = { homeViewModel.toggleFavorite(field.id) },
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }

        // H. Sân vừa xem (Room cache, tối đa 10 sân gần nhất)
        if (ui.recentFields.isNotEmpty()) {
            item {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    SectionHeader(title = "Sân bạn vừa xem")
                    LazyRow(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        items(ui.recentFields, key = { "rec_${it.id}" }) { field ->
                            SportyFieldCard(
                                field = field,
                                isFavorite = field.id in ui.favoriteIds,
                                onClick = { onOpenFieldDetail(field.id) },
                                onToggleFavorite = { homeViewModel.toggleFavorite(field.id) },
                                modifier = Modifier.width(268.dp),
                            )
                        }
                    }
                }
            }
        }

        // I. Lối tắt Trợ lý AI thông minh & Giọng nói (không che BottomNav)
        item {
            Surface(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(22.dp))
                    .clickable { onOpenAiAssistant(false) },
                shape = RoundedCornerShape(22.dp),
                color = SportyColors.DarkBackground,
            ) {
                Box(
                    modifier = Modifier.background(
                        Brush.horizontalGradient(
                            listOf(SportyColors.DarkBackground, SportyColors.DeepGreen),
                        ),
                    ),
                ) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(18.dp),
                        horizontalArrangement = Arrangement.spacedBy(14.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Surface(
                            shape = CircleShape,
                            color = SportyColors.PrimaryGreen.copy(alpha = 0.22f),
                            modifier = Modifier.size(52.dp),
                        ) {
                            Box(contentAlignment = Alignment.Center) {
                                Icon(
                                    Icons.Rounded.AutoAwesome,
                                    contentDescription = "Trợ lý AI SPORTY",
                                    tint = SportyColors.PrimaryGreen,
                                    modifier = Modifier.size(28.dp),
                                )
                            }
                        }
                        Column(
                            modifier = Modifier.weight(1f),
                            verticalArrangement = Arrangement.spacedBy(4.dp),
                        ) {
                            Text(
                                "Trợ lý AI Đặt sân SPORTY",
                                style = MaterialTheme.typography.titleMedium,
                                color = Color.White,
                            )
                            Text(
                                "Hỏi bằng tiếng Việt hoặc nói nhu cầu: tìm sân gần nhất, giữ khung giờ vàng & thanh toán nhanh.",
                                style = MaterialTheme.typography.bodySmall,
                                color = Color(0xFFD1FAE5),
                            )
                        }
                        Surface(
                            onClick = { onOpenAiAssistant(true) },
                            shape = CircleShape,
                            color = SportyColors.PrimaryGreen,
                            modifier = Modifier.size(46.dp),
                        ) {
                            Box(contentAlignment = Alignment.Center) {
                                Icon(
                                    Icons.Rounded.Mic,
                                    contentDescription = "Nói với trợ lý AI",
                                    tint = Color(0xFF042214),
                                )
                            }
                        }
                    }
                }
            }
        }
    }

    if (showLocationSheet) {
        LocationPickerSheet(
            locationState = locationState,
            onRequestGps = {
                showLocationSheet = false
                if (LocationHelper.hasLocationPermission(ctx)) {
                    if (!LocationHelper.isLocationEnabled(ctx)) {
                        LocationHelper.openLocationSettings(ctx)
                    } else {
                        appViewModel.refreshGpsLocation()
                    }
                } else {
                    showLocationRationale = true
                }
            },
            onSelectPreset = { preset ->
                appViewModel.selectManualArea(preset)
                showLocationSheet = false
            },
            onOpenSettings = {
                showLocationSheet = false
                LocationHelper.openLocationSettings(ctx)
            },
            onDismiss = { showLocationSheet = false },
        )
    }

    if (showLocationRationale) {
        SportyDialog(
            title = "Cho phép truy cập vị trí",
            message = "SPORTY sử dụng vị trí hiện tại (khi bạn dùng ứng dụng) để tính khoảng cách đến từng chi nhánh và gợi ý sân gần bạn nhất. Bạn vẫn có thể chọn khu vực thủ công bất cứ lúc nào.",
            confirmText = "Cấp quyền vị trí",
            dismissText = "Chọn khu vực",
            onConfirm = {
                showLocationRationale = false
                locPermissionLauncher.launch(
                    arrayOf(
                        Manifest.permission.ACCESS_FINE_LOCATION,
                        Manifest.permission.ACCESS_COARSE_LOCATION,
                    ),
                )
            },
            onDismiss = {
                showLocationRationale = false
                showLocationSheet = true
            },
        )
    }
}

@Composable
private fun SectionHeader(
    title: String,
    actionLabel: String? = null,
    onAction: (() -> Unit)? = null,
) {
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            title,
            style = MaterialTheme.typography.titleLarge,
            modifier = Modifier.weight(1f),
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        if (!actionLabel.isNullOrBlank() && onAction != null) {
            TextButton(onClick = onAction) {
                Text(actionLabel)
                Spacer(Modifier.width(2.dp))
                Icon(Icons.AutoMirrored.Rounded.ArrowForward, contentDescription = null, modifier = Modifier.size(16.dp))
            }
        }
    }
}

@Composable
private fun UpcomingBookingHomeCard(
    ticket: BookingTicket,
    onOpenDetail: () -> Unit,
    onOpenQr: () -> Unit,
    onPayNow: () -> Unit,
    onDirections: () -> Unit,
) {
    val countdownLabel = remember(ticket.date, ticket.startTime) {
        Formatters.remainingToMatchLabel(ticket.date, ticket.startTime)
    }
    Surface(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(22.dp))
            .clickable(onClick = onOpenDetail),
        shape = RoundedCornerShape(22.dp),
        color = MaterialTheme.colorScheme.surface,
        tonalElevation = 3.dp,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.primary.copy(alpha = 0.35f)),
    ) {
        Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Row(
                horizontalArrangement = Arrangement.spacedBy(12.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                SportyFieldImage(
                    imageUrl = ticket.fieldImageUrl,
                    category = SportCategory.fromRaw(ticket.fieldType),
                    contentDescription = ticket.fieldName,
                    modifier = Modifier
                        .size(72.dp)
                        .clip(RoundedCornerShape(14.dp)),
                )
                Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    BookingStatusBadge(ticket)
                    Text(
                        ticket.fieldName,
                        style = MaterialTheme.typography.titleMedium,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    Text(
                        "${Formatters.dateDisplay(ticket.date)} • ${Formatters.slotRangeLabel(ticket.slots, ticket.startTime, ticket.endTime)}",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.primary,
                        fontWeight = FontWeight.SemiBold,
                    )
                    if (ticket.branchAddress.isNotBlank() || ticket.branchName.isNotBlank()) {
                        Text(
                            listOf(ticket.branchName, ticket.branchAddress).filter { it.isNotBlank() }.joinToString(" • "),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                    if (countdownLabel.isNotBlank()) {
                        Text(
                            countdownLabel,
                            style = MaterialTheme.typography.labelSmall,
                            color = SportyColors.DeepGreen,
                        )
                    }
                }
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                if (ticket.isPaid) {
                    SportyButton(
                        text = "Xem mã QR",
                        leadingIcon = Icons.Rounded.QrCode2,
                        onClick = onOpenQr,
                        modifier = Modifier.weight(1f),
                    )
                } else if (ticket.isPendingPayment) {
                    SportyButton(
                        text = "Thanh toán VietQR",
                        leadingIcon = Icons.Rounded.QrCode2,
                        onClick = onPayNow,
                        modifier = Modifier.weight(1f),
                    )
                }
                SportyButton(
                    text = "Chỉ đường",
                    leadingIcon = Icons.Rounded.Directions,
                    style = SportyButtonStyle.OUTLINE,
                    onClick = onDirections,
                    modifier = Modifier.weight(1f),
                )
            }
        }
    }
}

@Composable
fun LocationPickerSheet(
    locationState: LocationDisplayState,
    onRequestGps: () -> Unit,
    onSelectPreset: (AreaPreset) -> Unit,
    onOpenSettings: () -> Unit,
    onDismiss: () -> Unit,
) {
    SportyBottomSheet(onDismiss = onDismiss, title = "Vị trí tìm sân gần bạn") {
        SportyButton(
            text = "Định vị bằng GPS hiện tại",
            leadingIcon = Icons.Rounded.MyLocation,
            onClick = onRequestGps,
            modifier = Modifier.fillMaxWidth(),
        )
        if (locationState is LocationDisplayState.GpsDisabled) {
            SportyButton(
                text = "Mở cài đặt bật GPS trên máy",
                style = SportyButtonStyle.SECONDARY,
                onClick = onOpenSettings,
                modifier = Modifier.fillMaxWidth(),
            )
        }
        Text(
            "Hoặc chọn khu vực thủ công:",
            style = MaterialTheme.typography.labelLarge,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        DEFAULT_AREA_PRESETS.forEach { preset ->
            val selected = (locationState as? LocationDisplayState.Manual)?.preset?.id == preset.id
            Surface(
                onClick = { onSelectPreset(preset) },
                shape = RoundedCornerShape(14.dp),
                color = if (selected) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.5f),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Row(
                    modifier = Modifier.padding(14.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Icon(Icons.Rounded.Map, contentDescription = null, tint = MaterialTheme.colorScheme.primary)
                    Text(preset.label, style = MaterialTheme.typography.bodyLarge, modifier = Modifier.weight(1f))
                    if (selected) {
                        Text("Đang chọn", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary)
                    }
                }
            }
        }
    }
}
