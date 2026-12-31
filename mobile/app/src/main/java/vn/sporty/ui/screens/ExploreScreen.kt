package vn.sporty.ui.screens

import android.Manifest
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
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
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.Directions
import androidx.compose.material.icons.rounded.FilterList
import androidx.compose.material.icons.rounded.FormatListBulleted
import androidx.compose.material.icons.rounded.LocationOn
import androidx.compose.material.icons.rounded.Map
import androidx.compose.material.icons.rounded.MyLocation
import androidx.compose.material.icons.rounded.Remove
import androidx.compose.material.icons.rounded.SportsSoccer
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import java.time.LocalDate
import org.osmdroid.tileprovider.tilesource.TileSourceFactory
import org.osmdroid.util.GeoPoint
import org.osmdroid.views.MapView
import org.osmdroid.views.overlay.Marker
import vn.sporty.device.ExternalActionsHelper
import vn.sporty.device.LocationHelper
import vn.sporty.device.VoiceAssistantHelper
import vn.sporty.domain.model.Branch
import vn.sporty.domain.model.SportCategory
import vn.sporty.domain.model.SportField
import vn.sporty.domain.model.vnToday
import vn.sporty.domain.util.Formatters
import vn.sporty.ui.components.SportyBottomSheet
import vn.sporty.ui.components.SportyButton
import vn.sporty.ui.components.SportyButtonStyle
import vn.sporty.ui.components.SportyEmptyState
import vn.sporty.ui.components.SportyErrorState
import vn.sporty.ui.components.SportyFieldCard
import vn.sporty.ui.components.SportyOfflineBanner
import vn.sporty.ui.components.SportySearchBar
import vn.sporty.ui.components.SportySkeletonCard
import vn.sporty.ui.components.SportySportFiveRow
import vn.sporty.ui.components.SportyStatusBadge
import vn.sporty.ui.theme.SportySpacing
import vn.sporty.ui.viewmodel.AppViewModel
import vn.sporty.ui.viewmodel.ExploreViewMode
import vn.sporty.ui.viewmodel.ExploreViewModel

@Composable
fun ExploreScreen(
    appViewModel: AppViewModel,
    exploreViewModel: ExploreViewModel,
    initialStartVoice: Boolean = false,
    onConsumeVoiceRequest: () -> Unit = {},
    onOpenFieldDetail: (Int) -> Unit,
) {
    val ctx = LocalContext.current
    val ui by exploreViewModel.uiState.collectAsState()
    val locationState by appViewModel.locationState.collectAsState()

    val voiceHelper = remember { VoiceAssistantHelper(ctx.applicationContext) }
    val voiceState by voiceHelper.state.collectAsState()
    var showFilterSheet by remember { mutableStateOf(false) }

    val audioLauncher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { ok ->
        if (ok) {
            voiceHelper.startListening { spoken ->
                exploreViewModel.setQuery(spoken, saveHistory = true)
            }
        }
    }

    val locLauncher = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { grants ->
        val ok = grants[Manifest.permission.ACCESS_FINE_LOCATION] == true ||
            grants[Manifest.permission.ACCESS_COARSE_LOCATION] == true
        if (ok) {
            appViewModel.refreshGpsLocation {
                val ll = appViewModel.effectiveLatLng
                exploreViewModel.updateDistances(ll?.first, ll?.second)
            }
        }
    }

    DisposableEffect(Unit) {
        onDispose { voiceHelper.release() }
    }

    LaunchedEffect(locationState) {
        val ll = appViewModel.effectiveLatLng
        exploreViewModel.updateDistances(ll?.first, ll?.second)
    }

    LaunchedEffect(initialStartVoice) {
        if (initialStartVoice) {
            onConsumeVoiceRequest()
            if (voiceHelper.hasRecordAudioPermission()) {
                voiceHelper.startListening { spoken -> exploreViewModel.setQuery(spoken, saveHistory = true) }
            } else {
                audioLauncher.launch(Manifest.permission.RECORD_AUDIO)
            }
        }
    }

    LaunchedEffect(Unit) {
        val ll = appViewModel.effectiveLatLng
        exploreViewModel.refresh(ll?.first, ll?.second, silent = ui.allFields.isNotEmpty())
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.background)
            .statusBarsPadding(),
    ) {
        Column(
            modifier = Modifier.padding(horizontal = SportySpacing.screenHorizontal, vertical = 10.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text("Khám phá sân", style = MaterialTheme.typography.headlineSmall)
                    Text(
                        "${ui.filteredFields.size} sân phù hợp • ${appViewModel.currentAreaLabel}",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }

                // Nút chuyển chế độ Danh sách / Bản đồ
                Surface(
                    shape = RoundedCornerShape(14.dp),
                    color = MaterialTheme.colorScheme.surfaceVariant,
                ) {
                    Row(modifier = Modifier.padding(3.dp)) {
                        ModePillButton(
                            selected = ui.viewMode == ExploreViewMode.LIST,
                            icon = Icons.Rounded.FormatListBulleted,
                            label = "Danh sách",
                            onClick = { exploreViewModel.setViewMode(ExploreViewMode.LIST) },
                        )
                        ModePillButton(
                            selected = ui.viewMode == ExploreViewMode.MAP,
                            icon = Icons.Rounded.Map,
                            label = "Bản đồ",
                            onClick = { exploreViewModel.setViewMode(ExploreViewMode.MAP) },
                        )
                    }
                }
            }

            SportySearchBar(
                query = ui.query,
                onQueryChange = { exploreViewModel.setQuery(it) },
                onSubmit = { exploreViewModel.setQuery(ui.query, saveHistory = true) },
                onVoiceClick = {
                    if (voiceHelper.hasRecordAudioPermission()) {
                        voiceHelper.startListening { spoken ->
                            exploreViewModel.setQuery(spoken, saveHistory = true)
                        }
                    } else {
                        audioLauncher.launch(Manifest.permission.RECORD_AUDIO)
                    }
                },
                onFilterClick = { showFilterSheet = true },
            )

            if (voiceState.isListening) {
                Surface(
                    shape = RoundedCornerShape(12.dp),
                    color = MaterialTheme.colorScheme.primaryContainer,
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            voiceState.partialText.ifBlank { "Đang nghe tên sân hoặc môn thể thao..." },
                            style = MaterialTheme.typography.bodySmall,
                            modifier = Modifier.weight(1f),
                        )
                        TextButton(onClick = { voiceHelper.stopListening() }) { Text("Dừng") }
                    }
                }
            } else if (!voiceState.errorMessage.isNullOrBlank()) {
                Surface(
                    shape = RoundedCornerShape(12.dp),
                    color = MaterialTheme.colorScheme.errorContainer,
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            voiceState.errorMessage!!,
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onErrorContainer,
                            modifier = Modifier.weight(1f),
                        )
                        TextButton(onClick = { voiceHelper.clearError() }) { Text("Đóng") }
                    }
                }
            }

            SportySportFiveRow(
                selected = ui.selectedSport,
                onSelect = { exploreViewModel.setSport(it) },
            )

            if (ui.maxDistanceKm != null || ui.maxPrice != null || ui.selectedSlotHour != null || ui.onlyAvailable) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp), modifier = Modifier.weight(1f)) {
                        ui.maxDistanceKm?.let {
                            SportyStatusBadge(
                                text = "≤ ${it.toInt()} km",
                                containerColor = MaterialTheme.colorScheme.primaryContainer,
                                contentColor = MaterialTheme.colorScheme.onPrimaryContainer,
                            )
                        }
                        ui.maxPrice?.let {
                            SportyStatusBadge(
                                text = "≤ ${Formatters.vnd(it)}",
                                containerColor = MaterialTheme.colorScheme.primaryContainer,
                                contentColor = MaterialTheme.colorScheme.onPrimaryContainer,
                            )
                        }
                        ui.selectedSlotHour?.let {
                            SportyStatusBadge(
                                text = "Trống $it (${Formatters.shortDate(ui.selectedDate)})",
                                containerColor = MaterialTheme.colorScheme.primaryContainer,
                                contentColor = MaterialTheme.colorScheme.onPrimaryContainer,
                            )
                        }
                    }
                    TextButton(onClick = { exploreViewModel.clearFilters() }) { Text("Xóa lọc") }
                }
            }

            if (ui.isFromCache) {
                SportyOfflineBanner(
                    updatedAtMillis = ui.cacheUpdatedAtMillis,
                    onRetry = {
                        val ll = appViewModel.effectiveLatLng
                        exploreViewModel.refresh(ll?.first, ll?.second)
                    },
                )
            }
        }

        if (ui.viewMode == ExploreViewMode.LIST) {
            when {
                ui.loading && ui.allFields.isEmpty() -> {
                    Column(
                        modifier = Modifier.padding(horizontal = SportySpacing.screenHorizontal),
                        verticalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        SportySkeletonCard()
                        SportySkeletonCard()
                    }
                }
                !ui.error.isNullOrBlank() && ui.allFields.isEmpty() -> {
                    Box(modifier = Modifier.padding(horizontal = SportySpacing.screenHorizontal)) {
                        SportyErrorState(
                            message = ui.error!!,
                            onRetry = {
                                val ll = appViewModel.effectiveLatLng
                                exploreViewModel.refresh(ll?.first, ll?.second)
                            },
                        )
                    }
                }
                ui.filteredFields.isEmpty() -> {
                    Box(modifier = Modifier.padding(horizontal = SportySpacing.screenHorizontal)) {
                        SportyEmptyState(
                            icon = Icons.Rounded.SportsSoccer,
                            title = "Không tìm thấy sân phù hợp",
                            subtitle = "Thử thay đổi bộ lọc môn thể thao, khoảng cách hoặc khung giờ trống.",
                            actionText = "Đặt lại bộ lọc",
                            onAction = { exploreViewModel.clearFilters() },
                        )
                    }
                }
                else -> {
                    LazyColumn(
                        modifier = Modifier.fillMaxSize(),
                        contentPadding = PaddingValues(
                            horizontal = SportySpacing.screenHorizontal,
                            vertical = 8.dp,
                        ),
                        verticalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        items(ui.filteredFields, key = { it.id }) { field ->
                            SportyFieldCard(
                                field = field,
                                isFavorite = field.id in ui.favoriteIds,
                                onClick = { onOpenFieldDetail(field.id) },
                                onToggleFavorite = { exploreViewModel.toggleFavorite(field.id) },
                            )
                        }
                    }
                }
            }
        } else {
            ExploreOsmMapContent(
                branches = ui.branches,
                filteredFields = ui.filteredFields,
                userLatLng = appViewModel.effectiveLatLng,
                selectedBranch = ui.selectedBranchOnMap,
                onSelectBranch = { exploreViewModel.selectBranchOnMap(it) },
                onRecenterRequest = {
                    if (LocationHelper.hasLocationPermission(ctx)) {
                        appViewModel.refreshGpsLocation {
                            val ll = appViewModel.effectiveLatLng
                            exploreViewModel.updateDistances(ll?.first, ll?.second)
                        }
                    } else {
                        locLauncher.launch(
                            arrayOf(
                                Manifest.permission.ACCESS_FINE_LOCATION,
                                Manifest.permission.ACCESS_COARSE_LOCATION,
                            ),
                        )
                    }
                },
                onOpenFieldDetail = onOpenFieldDetail,
            )
        }
    }

    if (showFilterSheet) {
        ExploreFilterBottomSheet(
            currentSport = ui.selectedSport,
            currentDistanceKm = ui.maxDistanceKm,
            currentMaxPrice = ui.maxPrice,
            currentDate = ui.selectedDate,
            currentSlotHour = ui.selectedSlotHour,
            currentOnlyAvailable = ui.onlyAvailable,
            currentSortNearest = ui.sortByNearest,
            onApply = { sport, dist, price, date, slot, onlyAvail, sortNearest ->
                exploreViewModel.updateFilters(sport, dist, price, date, slot, onlyAvail, sortNearest)
                showFilterSheet = false
            },
            onReset = {
                exploreViewModel.clearFilters()
                showFilterSheet = false
            },
            onDismiss = { showFilterSheet = false },
        )
    }
}

@Composable
private fun ModePillButton(
    selected: Boolean,
    icon: androidx.compose.ui.graphics.vector.ImageVector,
    label: String,
    onClick: () -> Unit,
) {
    Surface(
        onClick = onClick,
        shape = RoundedCornerShape(11.dp),
        color = if (selected) MaterialTheme.colorScheme.primary else Color.Transparent,
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 10.dp, vertical = 7.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Icon(
                icon,
                contentDescription = label,
                tint = if (selected) MaterialTheme.colorScheme.onPrimary else MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.size(16.dp),
            )
            Text(
                label,
                style = MaterialTheme.typography.labelMedium,
                color = if (selected) MaterialTheme.colorScheme.onPrimary else MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}

@Composable
private fun ExploreOsmMapContent(
    branches: List<Branch>,
    filteredFields: List<SportField>,
    userLatLng: Pair<Double, Double>?,
    selectedBranch: Branch?,
    onSelectBranch: (Branch?) -> Unit,
    onRecenterRequest: () -> Unit,
    onOpenFieldDetail: (Int) -> Unit,
) {
    val ctx = LocalContext.current
    val mapView = remember {
        MapView(ctx).apply {
            setTileSource(TileSourceFactory.MAPNIK)
            setMultiTouchControls(true)
            controller.setZoom(12.2)
            val initPoint = userLatLng?.let { GeoPoint(it.first, it.second) }
                ?: branches.firstOrNull { it.lat != null && it.lng != null }
                    ?.let { GeoPoint(it.lat!!, it.lng!!) }
                ?: GeoPoint(10.7716, 106.7012)
            controller.setCenter(initPoint)
        }
    }

    DisposableEffect(mapView) {
        mapView.onResume()
        onDispose {
            mapView.onPause()
            mapView.onDetach()
        }
    }

    LaunchedEffect(branches, filteredFields, userLatLng) {
        mapView.overlays.clear()
        userLatLng?.let { (uLat, uLng) ->
            val userMarker = Marker(mapView).apply {
                position = GeoPoint(uLat, uLng)
                title = "Vị trí của bạn"
                setAnchor(Marker.ANCHOR_CENTER, Marker.ANCHOR_BOTTOM)
            }
            mapView.overlays.add(userMarker)
        }

        branches.forEach { branch ->
            val bLat = branch.lat
            val bLng = branch.lng
            if (bLat != null && bLng != null) {
                val matchingCount = filteredFields.count { it.branchId == branch.id }
                val marker = Marker(mapView).apply {
                    position = GeoPoint(bLat, bLng)
                    title = branch.name
                    snippet = "$matchingCount sân phù hợp"
                    setAnchor(Marker.ANCHOR_CENTER, Marker.ANCHOR_BOTTOM)
                    setOnMarkerClickListener { _, _ ->
                        mapView.controller.animateTo(GeoPoint(bLat, bLng))
                        if (mapView.zoomLevelDouble < 14.0) {
                            mapView.controller.setZoom(14.5)
                        }
                        onSelectBranch(branch)
                        true
                    }
                }
                mapView.overlays.add(marker)
            }
        }
        mapView.invalidate()
    }

    Box(modifier = Modifier.fillMaxSize().clipToBounds()) {
        AndroidView(
            factory = { mapView },
            modifier = Modifier.fillMaxSize(),
        )

        // Các nút điều khiển bản đồ: Zoom + / - & Định vị lại
        Column(
            modifier = Modifier
                .align(Alignment.TopEnd)
                .padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            MapControlButton(
                icon = Icons.Rounded.MyLocation,
                description = "Định vị lại",
                onClick = {
                    onRecenterRequest()
                    userLatLng?.let { (lat, lng) ->
                        mapView.controller.animateTo(GeoPoint(lat, lng))
                        mapView.controller.setZoom(13.8)
                    }
                },
            )
            MapControlButton(
                icon = Icons.Rounded.Add,
                description = "Phóng to",
                onClick = { mapView.controller.zoomIn() },
            )
            MapControlButton(
                icon = Icons.Rounded.Remove,
                description = "Thu nhỏ",
                onClick = { mapView.controller.zoomOut() },
            )
        }

        // Thẻ danh sách chi nhánh chọn nhanh trên bản đồ
        LazyRow(
            modifier = Modifier
                .align(Alignment.TopStart)
                .padding(top = 12.dp, end = 64.dp),
            contentPadding = PaddingValues(horizontal = 14.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            items(branches, key = { it.id }) { branch ->
                val count = filteredFields.count { it.branchId == branch.id }
                val isSelected = selectedBranch?.id == branch.id
                Surface(
                    onClick = {
                        if (branch.lat != null && branch.lng != null) {
                            mapView.controller.animateTo(GeoPoint(branch.lat, branch.lng))
                            mapView.controller.setZoom(14.5)
                        }
                        onSelectBranch(branch)
                    },
                    shape = RoundedCornerShape(14.dp),
                    color = if (isSelected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.surface,
                    shadowElevation = 4.dp,
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Icon(
                            Icons.Rounded.LocationOn,
                            contentDescription = null,
                            tint = if (isSelected) MaterialTheme.colorScheme.onPrimary else MaterialTheme.colorScheme.primary,
                            modifier = Modifier.size(16.dp),
                        )
                        Text(
                            "${branch.name} ($count)",
                            style = MaterialTheme.typography.labelMedium,
                            color = if (isSelected) MaterialTheme.colorScheme.onPrimary else MaterialTheme.colorScheme.onSurface,
                        )
                    }
                }
            }
        }

        // Bắt buộc ghi nhận nguồn bản đồ OpenStreetMap
        Surface(
            modifier = Modifier
                .align(Alignment.BottomStart)
                .padding(12.dp),
            shape = RoundedCornerShape(8.dp),
            color = MaterialTheme.colorScheme.surface.copy(alpha = 0.88f),
        ) {
            Text(
                "Bản đồ © OpenStreetMap contributors",
                style = MaterialTheme.typography.labelSmall,
                modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
            )
        }
    }

    if (selectedBranch != null) {
        val branchFields = filteredFields.filter { it.branchId == selectedBranch.id }
        val distanceMeters = if (userLatLng != null && selectedBranch.lat != null && selectedBranch.lng != null) {
            Formatters.haversineMeters(userLatLng.first, userLatLng.second, selectedBranch.lat, selectedBranch.lng)
        } else null

        SportyBottomSheet(
            onDismiss = { onSelectBranch(null) },
            title = selectedBranch.name,
        ) {
            Text(
                selectedBranch.address,
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Row(
                horizontalArrangement = Arrangement.spacedBy(10.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                if (distanceMeters != null) {
                    SportyStatusBadge(
                        text = Formatters.distanceStraightLineNote(distanceMeters),
                        containerColor = MaterialTheme.colorScheme.primaryContainer,
                        contentColor = MaterialTheme.colorScheme.onPrimaryContainer,
                    )
                }
                SportyStatusBadge(
                    text = "${branchFields.size} sân phù hợp",
                    containerColor = MaterialTheme.colorScheme.surfaceVariant,
                    contentColor = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }

            SportyButton(
                text = "Chỉ đường tới chi nhánh",
                leadingIcon = Icons.Rounded.Directions,
                style = SportyButtonStyle.SECONDARY,
                onClick = {
                    ExternalActionsHelper.openDirections(
                        ctx,
                        selectedBranch.lat,
                        selectedBranch.lng,
                        "${selectedBranch.name} - ${selectedBranch.address}",
                    )
                },
                modifier = Modifier.fillMaxWidth(),
            )

            if (branchFields.isEmpty()) {
                Text(
                    "Không có sân phù hợp bộ lọc hiện tại tại chi nhánh này.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            } else {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    branchFields.take(4).forEach { field ->
                        Surface(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(14.dp))
                                .clickable {
                                    onSelectBranch(null)
                                    onOpenFieldDetail(field.id)
                                },
                            shape = RoundedCornerShape(14.dp),
                            color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.5f),
                            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                        ) {
                            Row(
                                modifier = Modifier.padding(12.dp),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(field.name, style = MaterialTheme.typography.titleSmall)
                                    Text(
                                        "${field.sportType} • ${Formatters.vnd(field.displayPrice)}/giờ",
                                        style = MaterialTheme.typography.bodySmall,
                                        color = MaterialTheme.colorScheme.primary,
                                    )
                                }
                                Surface(
                                    shape = RoundedCornerShape(10.dp),
                                    color = MaterialTheme.colorScheme.primary,
                                ) {
                                    Text(
                                        "Đặt sân",
                                        style = MaterialTheme.typography.labelMedium,
                                        color = MaterialTheme.colorScheme.onPrimary,
                                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun MapControlButton(
    icon: androidx.compose.ui.graphics.vector.ImageVector,
    description: String,
    onClick: () -> Unit,
) {
    Surface(
        onClick = onClick,
        shape = CircleShape,
        color = MaterialTheme.colorScheme.surface,
        shadowElevation = 4.dp,
        modifier = Modifier.size(46.dp),
    ) {
        Box(contentAlignment = Alignment.Center) {
            Icon(icon, contentDescription = description, tint = MaterialTheme.colorScheme.onSurface)
        }
    }
}

@Composable
private fun ExploreFilterBottomSheet(
    currentSport: SportCategory,
    currentDistanceKm: Float?,
    currentMaxPrice: Long?,
    currentDate: LocalDate,
    currentSlotHour: String?,
    currentOnlyAvailable: Boolean,
    currentSortNearest: Boolean,
    onApply: (SportCategory, Float?, Long?, LocalDate, String?, Boolean, Boolean) -> Unit,
    onReset: () -> Unit,
    onDismiss: () -> Unit,
) {
    var sport by remember { mutableStateOf(currentSport) }
    var distKm by remember { mutableStateOf(currentDistanceKm) }
    var maxPrice by remember { mutableStateOf(currentMaxPrice) }
    var date by remember { mutableStateOf(currentDate) }
    var slotHour by remember { mutableStateOf(currentSlotHour) }
    var onlyAvail by remember { mutableStateOf(currentOnlyAvailable) }
    var sortNearest by remember { mutableStateOf(currentSortNearest) }

    val days = remember { List(5) { vnToday().plusDays(it.toLong()) } }
    val hours = remember { (6..21).map { "%02d:00".format(it) } }

    SportyBottomSheet(onDismiss = onDismiss, title = "Bộ lọc tìm sân") {
        Text("Môn thể thao", style = MaterialTheme.typography.titleSmall)
        LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            items(SportCategory.entries) { cat ->
                FilterChip(
                    selected = sport == cat,
                    onClick = { sport = cat },
                    label = { Text(cat.label) },
                )
            }
        }

        Text("Khoảng cách tối đa (km)", style = MaterialTheme.typography.titleSmall)
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            listOf(null to "Tất cả", 3f to "≤ 3 km", 5f to "≤ 5 km", 10f to "≤ 10 km").forEach { (km, label) ->
                FilterChip(
                    selected = distKm == km,
                    onClick = { distKm = km },
                    label = { Text(label) },
                )
            }
        }

        Text("Mức giá tối đa/giờ", style = MaterialTheme.typography.titleSmall)
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            listOf(null to "Mọi giá", 150_000L to "≤ 150k", 250_000L to "≤ 250k", 400_000L to "≤ 400k").forEach { (p, label) ->
                FilterChip(
                    selected = maxPrice == p,
                    onClick = { maxPrice = p },
                    label = { Text(label) },
                )
            }
        }

        Text("Ngày & khung giờ trống", style = MaterialTheme.typography.titleSmall)
        LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            items(days) { d ->
                FilterChip(
                    selected = date == d,
                    onClick = { date = d },
                    label = { Text(if (d == vnToday()) "Hôm nay" else Formatters.shortDate(d)) },
                )
            }
        }
        LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            item {
                FilterChip(
                    selected = slotHour == null,
                    onClick = { slotHour = null },
                    label = { Text("Mọi giờ") },
                )
            }
            items(hours) { h ->
                FilterChip(
                    selected = slotHour == h,
                    onClick = { slotHour = if (slotHour == h) null else h },
                    label = { Text(h) },
                )
            }
        }

        Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Text("Chỉ hiện sân còn khung giờ trống", modifier = Modifier.weight(1f))
            Switch(checked = onlyAvail, onCheckedChange = { onlyAvail = it })
        }
        Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Text("Ưu tiên sắp xếp gần nhất", modifier = Modifier.weight(1f))
            Switch(checked = sortNearest, onCheckedChange = { sortNearest = it })
        }

        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            SportyButton(
                text = "Đặt lại",
                style = SportyButtonStyle.OUTLINE,
                onClick = onReset,
                modifier = Modifier.weight(1f),
            )
            SportyButton(
                text = "Áp dụng bộ lọc",
                leadingIcon = Icons.Rounded.FilterList,
                onClick = { onApply(sport, distKm, maxPrice, date, slotHour, onlyAvail, sortNearest) },
                modifier = Modifier.weight(1f),
            )
        }
    }
}
