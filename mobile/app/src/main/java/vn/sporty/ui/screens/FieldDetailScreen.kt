package vn.sporty.ui.screens

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.rounded.AccessTime
import androidx.compose.material.icons.rounded.Directions
import androidx.compose.material.icons.rounded.Favorite
import androidx.compose.material.icons.rounded.FavoriteBorder
import androidx.compose.material.icons.rounded.LocationOn
import androidx.compose.material.icons.rounded.NotificationsActive
import androidx.compose.material.icons.rounded.NotificationsNone
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Share
import androidx.compose.material.icons.rounded.Star
import androidx.compose.material.icons.rounded.StarBorder
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import java.time.LocalDate
import org.osmdroid.tileprovider.tilesource.TileSourceFactory
import org.osmdroid.util.GeoPoint
import org.osmdroid.views.MapView
import org.osmdroid.views.overlay.Marker
import vn.sporty.device.ExternalActionsHelper
import vn.sporty.domain.model.SlotItem
import vn.sporty.domain.model.SlotWatchStatus
import vn.sporty.domain.model.vnToday
import vn.sporty.domain.util.Formatters
import vn.sporty.ui.components.SmartWeatherCard
import vn.sporty.ui.components.SportyButton
import vn.sporty.ui.components.SportyButtonStyle
import vn.sporty.ui.components.SportyDialog
import vn.sporty.ui.components.SportyErrorState
import vn.sporty.ui.components.SportyFieldImage
import vn.sporty.ui.components.SportySkeletonCard
import vn.sporty.ui.components.SportyStatusBadge
import vn.sporty.ui.components.SportyTextField
import vn.sporty.ui.theme.SportyColors
import vn.sporty.ui.theme.SportySpacing
import vn.sporty.ui.viewmodel.AppViewModel
import vn.sporty.ui.viewmodel.FieldDetailViewModel
import vn.sporty.ui.viewmodel.WaitlistViewModel
import vn.sporty.ui.viewmodel.WeatherViewModel

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun FieldDetailScreen(
    fieldId: Int,
    initialDate: LocalDate? = null,
    highlightSlot: String? = null,
    appViewModel: AppViewModel,
    fieldDetailViewModel: FieldDetailViewModel,
    weatherViewModel: WeatherViewModel,
    waitlistViewModel: WaitlistViewModel,
    onBack: () -> Unit,
    onBookSlots: (fieldId: Int, date: LocalDate, slots: List<String>) -> Unit,
    onRequireLogin: () -> Unit,
) {
    val ctx = LocalContext.current
    val ui by fieldDetailViewModel.uiState.collectAsState()
    val session by appViewModel.session.collectAsState()
    val weatherMap by weatherViewModel.forecasts.collectAsState()
    val weatherLoadingKeys by weatherViewModel.loadingKeys.collectAsState()
    val watches by waitlistViewModel.watches.collectAsState()
    val waitlistUi by waitlistViewModel.uiState.collectAsState()
    val days = remember { List(7) { vnToday().plusDays(it.toLong()) } }

    var reviewRating by remember { mutableIntStateOf(5) }
    var reviewComment by remember { mutableStateOf("") }
    var busySlotPrompt by remember { mutableStateOf<SlotItem?>(null) }

    LaunchedEffect(fieldId, initialDate) {
        val ll = appViewModel.effectiveLatLng
        fieldDetailViewModel.loadField(fieldId, ll?.first, ll?.second, initialDate = initialDate)
    }

    LaunchedEffect(highlightSlot, ui.slots.size) {
        if (!highlightSlot.isNullOrBlank() && ui.slots.isNotEmpty()) {
            val match = ui.slots.firstOrNull { it.startTime == highlightSlot.take(5) && it.isSelectable }
            if (match != null && match.startTime !in ui.selectedSlots) {
                fieldDetailViewModel.toggleSlot(match.startTime)
            }
        }
    }

    Scaffold(
        containerColor = MaterialTheme.colorScheme.background,
        bottomBar = {
            val f = ui.field
            if (f != null) {
                Surface(
                    color = MaterialTheme.colorScheme.surface,
                    shadowElevation = 10.dp,
                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                ) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .navigationBarsPadding()
                            .padding(horizontal = 16.dp, vertical = 12.dp),
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                if (ui.selectedSlots.isEmpty()) "Chọn khung giờ chơi"
                                else "${ui.selectedSlots.size} khung giờ (${Formatters.shortDate(ui.selectedDate)})",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                            Text(
                                if (ui.selectedSlots.isEmpty()) "${Formatters.vnd(f.pricePerHour)}/giờ"
                                else Formatters.vnd(ui.selectedTotalPrice),
                                style = MaterialTheme.typography.titleLarge,
                                color = MaterialTheme.colorScheme.primary,
                                fontWeight = FontWeight.Bold,
                            )
                        }
                        SportyButton(
                            text = "Đặt sân ngay",
                            enabled = ui.selectedSlots.isNotEmpty(),
                            onClick = {
                                if (session == null) {
                                    onRequireLogin()
                                } else {
                                    onBookSlots(f.id, ui.selectedDate, ui.selectedSlots.sorted())
                                }
                            },
                            modifier = Modifier.width(164.dp),
                        )
                    }
                }
            }
        },
    ) { padding ->
        when {
            ui.loading -> {
                Column(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(padding)
                        .padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    SportySkeletonCard()
                    SportySkeletonCard()
                }
            }
            !ui.error.isNullOrBlank() && ui.field == null -> {
                Box(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(padding)
                        .padding(16.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    SportyErrorState(
                        message = ui.error!!,
                        onRetry = {
                            val ll = appViewModel.effectiveLatLng
                            fieldDetailViewModel.loadField(fieldId, ll?.first, ll?.second)
                        },
                    )
                }
            }
            ui.field != null -> {
                val field = ui.field!!
                Column(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(padding)
                        .verticalScroll(rememberScrollState()),
                ) {
                    // Ảnh sân lớn + nút quay lại / chia sẻ / yêu thích
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(250.dp),
                    ) {
                        SportyFieldImage(
                            imageUrl = field.imageUrl,
                            category = field.category,
                            contentDescription = field.name,
                            modifier = Modifier.fillMaxSize(),
                        )
                        Box(
                            modifier = Modifier
                                .fillMaxSize()
                                .background(
                                    Brush.verticalGradient(
                                        listOf(Color.Black.copy(alpha = 0.45f), Color.Transparent, Color.Black.copy(alpha = 0.65f)),
                                    ),
                                ),
                        )

                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .statusBarsPadding()
                                .padding(horizontal = 12.dp, vertical = 10.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Surface(
                                onClick = onBack,
                                shape = CircleShape,
                                color = Color.Black.copy(alpha = 0.5f),
                                modifier = Modifier.size(44.dp),
                            ) {
                                Box(contentAlignment = Alignment.Center) {
                                    Icon(Icons.AutoMirrored.Rounded.ArrowBack, contentDescription = "Quay lại", tint = Color.White)
                                }
                            }
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                Surface(
                                    onClick = {
                                        ExternalActionsHelper.shareText(
                                            ctx,
                                            field.name,
                                            "Sân ${field.name} (${field.sportType}) tại ${field.branchName} • Giá ${Formatters.vnd(field.pricePerHour)}/giờ trên SPORTY",
                                        )
                                    },
                                    shape = CircleShape,
                                    color = Color.Black.copy(alpha = 0.5f),
                                    modifier = Modifier.size(44.dp),
                                ) {
                                    Box(contentAlignment = Alignment.Center) {
                                        Icon(Icons.Rounded.Share, contentDescription = "Chia sẻ sân", tint = Color.White)
                                    }
                                }
                                Surface(
                                    onClick = { fieldDetailViewModel.toggleFavorite() },
                                    shape = CircleShape,
                                    color = Color.Black.copy(alpha = 0.5f),
                                    modifier = Modifier.size(44.dp),
                                ) {
                                    Box(contentAlignment = Alignment.Center) {
                                        Icon(
                                            if (ui.isFavorite) Icons.Rounded.Favorite else Icons.Rounded.FavoriteBorder,
                                            contentDescription = "Yêu thích",
                                            tint = if (ui.isFavorite) Color(0xFFFB7185) else Color.White,
                                        )
                                    }
                                }
                            }
                        }

                        Row(
                            modifier = Modifier
                                .align(Alignment.BottomStart)
                                .padding(14.dp),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            SportyStatusBadge(
                                text = field.sportType,
                                containerColor = SportyColors.PrimaryGreen,
                                contentColor = Color(0xFF042214),
                            )
                            if (field.reviewCount > 0 && field.rating != null) {
                                SportyStatusBadge(
                                    text = "★ ${String.format(java.util.Locale.US, "%.1f", field.rating)} (${field.reviewCount} đánh giá)",
                                    containerColor = Color.Black.copy(alpha = 0.68f),
                                    contentColor = Color.White,
                                )
                            }
                        }
                    }

                    Column(
                        modifier = Modifier.padding(SportySpacing.screenHorizontal),
                        verticalArrangement = Arrangement.spacedBy(16.dp),
                    ) {
                        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            Text(field.name, style = MaterialTheme.typography.headlineSmall)
                            Text(
                                "${Formatters.vnd(field.pricePerHour)}/giờ (giá niêm yết)",
                                style = MaterialTheme.typography.titleMedium,
                                color = MaterialTheme.colorScheme.primary,
                            )
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                Icon(Icons.Rounded.LocationOn, contentDescription = null, tint = MaterialTheme.colorScheme.primary, modifier = Modifier.size(18.dp))
                                Text(
                                    listOf(field.branchName, field.branchAddress).filter { it.isNotBlank() }.joinToString(" • "),
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                Icon(Icons.Rounded.AccessTime, contentDescription = null, tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(16.dp))
                                Text(
                                    "Hoạt động: 06:00 – 23:00 hằng ngày",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                        }

                        if (field.description.isNotBlank()) {
                            Surface(
                                shape = RoundedCornerShape(16.dp),
                                color = MaterialTheme.colorScheme.surface,
                                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                                modifier = Modifier.fillMaxWidth(),
                            ) {
                                Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                    Text("Mô tả & Tiện ích", style = MaterialTheme.typography.titleSmall)
                                    Text(
                                        field.description,
                                        style = MaterialTheme.typography.bodyMedium,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    )
                                }
                            }
                        }

                        // Bản đồ thu nhỏ + Khoảng cách + Nút Chỉ đường
                        if (field.branchLat != null && field.branchLng != null) {
                            MiniBranchMapCard(
                                lat = field.branchLat,
                                lng = field.branchLng,
                                title = field.branchName,
                                address = field.branchAddress,
                                distanceMeters = field.distanceMeters,
                                onDirections = {
                                    ExternalActionsHelper.openDirections(
                                        ctx,
                                        field.branchLat,
                                        field.branchLng,
                                        "${field.branchName} - ${field.branchAddress}",
                                    )
                                },
                            )
                        }

                        // Dự báo thời tiết khu vực chi nhánh theo ngày & khung giờ đang chọn
                        val weatherHours = remember(ui.selectedSlots, ui.selectedDate, ui.slots) {
                            if (ui.selectedSlots.isNotEmpty()) {
                                ui.selectedSlots.sorted()
                            } else if (ui.selectedDate == vnToday()) {
                                val nextPlayable = ui.slots.firstOrNull { !it.isElapsed }?.startTime
                                    ?: vn.sporty.domain.model.vnNow().plusHours(1).let { "%02d:00".format(it.hour.coerceIn(6, 22)) }
                                listOf(nextPlayable)
                            } else {
                                listOf("18:00")
                            }
                        }
                        val weatherKey = "fd_${field.id}_${ui.selectedDate}_${weatherHours.joinToString(",")}"
                        LaunchedEffect(weatherKey, field.branchLat, field.branchLng) {
                            weatherViewModel.loadForecast(
                                key = weatherKey,
                                branchId = field.branchId,
                                branchName = field.branchName,
                                lat = field.branchLat,
                                lng = field.branchLng,
                                date = ui.selectedDate,
                                slots = weatherHours,
                            )
                        }
                        SmartWeatherCard(
                            forecast = weatherMap[weatherKey],
                            loading = weatherKey in weatherLoadingKeys,
                            onRetry = {
                                weatherViewModel.loadForecast(
                                    key = weatherKey,
                                    branchId = field.branchId,
                                    branchName = field.branchName,
                                    lat = field.branchLat,
                                    lng = field.branchLng,
                                    date = ui.selectedDate,
                                    slots = weatherHours,
                                )
                            },
                        )

                        // Lịch sân trống Real-time
                        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text("Chọn ngày & khung giờ", style = MaterialTheme.typography.titleLarge)
                                IconButton(onClick = { fieldDetailViewModel.reloadSlots(silent = false) }) {
                                    Icon(Icons.Rounded.Refresh, contentDescription = "Tải lại khung giờ")
                                }
                            }

                            AnimatedVisibility(visible = !ui.liveNotice.isNullOrBlank()) {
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
                                            ui.liveNotice.orEmpty(),
                                            style = MaterialTheme.typography.bodySmall,
                                            color = MaterialTheme.colorScheme.onPrimaryContainer,
                                            modifier = Modifier.weight(1f),
                                        )
                                        TextButton(onClick = { fieldDetailViewModel.clearLiveNotice() }) {
                                            Text("Đã hiểu")
                                        }
                                    }
                                }
                            }

                            LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                items(days, key = { it.toString() }) { d ->
                                    val selected = d == ui.selectedDate
                                    Surface(
                                        onClick = { fieldDetailViewModel.selectDate(d) },
                                        shape = RoundedCornerShape(14.dp),
                                        color = if (selected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.surface,
                                        border = BorderStroke(
                                            1.dp,
                                            if (selected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outlineVariant,
                                        ),
                                    ) {
                                        Column(
                                            modifier = Modifier.padding(horizontal = 14.dp, vertical = 8.dp),
                                            horizontalAlignment = Alignment.CenterHorizontally,
                                        ) {
                                            Text(
                                                if (d == vnToday()) "Hôm nay" else Formatters.shortDate(d),
                                                style = MaterialTheme.typography.labelLarge,
                                                color = if (selected) MaterialTheme.colorScheme.onPrimary else MaterialTheme.colorScheme.onSurface,
                                            )
                                            Text(
                                                d.dayOfWeek.getDisplayName(java.time.format.TextStyle.SHORT, java.util.Locale("vi", "VN")),
                                                style = MaterialTheme.typography.labelSmall,
                                                color = if (selected) MaterialTheme.colorScheme.onPrimary else MaterialTheme.colorScheme.onSurfaceVariant,
                                            )
                                        }
                                    }
                                }
                            }

                            // Chú thích trạng thái khung giờ
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.spacedBy(12.dp),
                            ) {
                                LegendDot(MaterialTheme.colorScheme.surface, MaterialTheme.colorScheme.outline, "Còn trống")
                                LegendDot(MaterialTheme.colorScheme.primary, MaterialTheme.colorScheme.primary, "Đang chọn")
                                LegendDot(SportyColors.WarningContainerLight, SportyColors.Warning, "Đang giữ")
                                LegendDot(MaterialTheme.colorScheme.surfaceVariant, MaterialTheme.colorScheme.outlineVariant, "Đã đặt")
                            }

                            if (ui.slotsLoading && ui.slots.isEmpty()) {
                                Box(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .padding(vertical = 20.dp),
                                    contentAlignment = Alignment.Center,
                                ) {
                                    CircularProgressIndicator(modifier = Modifier.size(28.dp))
                                }
                            } else {
                                val watchedTimes = watches
                                    .filter { it.fieldId == field.id && it.bookingDate == ui.selectedDate && it.status == SlotWatchStatus.WATCHING }
                                    .map { it.startTime }
                                    .toSet()

                                AnimatedVisibility(visible = !waitlistUi.message.isNullOrBlank()) {
                                    Surface(
                                        shape = RoundedCornerShape(12.dp),
                                        color = MaterialTheme.colorScheme.secondaryContainer,
                                        modifier = Modifier.fillMaxWidth(),
                                    ) {
                                        Row(
                                            modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
                                            verticalAlignment = Alignment.CenterVertically,
                                        ) {
                                            Text(waitlistUi.message.orEmpty(), style = MaterialTheme.typography.bodySmall, modifier = Modifier.weight(1f))
                                            TextButton(onClick = { waitlistViewModel.clearMessage() }) { Text("Đóng") }
                                        }
                                    }
                                }

                                FlowRow(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                                    verticalArrangement = Arrangement.spacedBy(8.dp),
                                    maxItemsInEachRow = 3,
                                ) {
                                    ui.slots.forEach { slot ->
                                        val busyWatchEligible = slot.isBooked || slot.isHeld
                                        val isWatched = slot.startTime in watchedTimes
                                        SlotGridTile(
                                            slot = slot,
                                            selected = slot.startTime in ui.selectedSlots,
                                            isWatched = isWatched,
                                            busyWatchEligible = busyWatchEligible,
                                            onClick = {
                                                if (slot.isSelectable) {
                                                    fieldDetailViewModel.toggleSlot(slot.startTime)
                                                } else if (busyWatchEligible) {
                                                    if (session == null) {
                                                        onRequireLogin()
                                                    } else {
                                                        busySlotPrompt = slot
                                                    }
                                                }
                                            },
                                            modifier = Modifier.weight(1f),
                                        )
                                    }
                                }

                                if (watchedTimes.isNotEmpty()) {
                                    Surface(
                                        shape = RoundedCornerShape(14.dp),
                                        color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.65f),
                                        modifier = Modifier.fillMaxWidth(),
                                    ) {
                                        Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                            Text(
                                                "Đang theo dõi ${watchedTimes.size} khung giờ bận: ${watchedTimes.sorted().joinToString(", ")}",
                                                style = MaterialTheme.typography.labelLarge,
                                                color = MaterialTheme.colorScheme.primary,
                                            )
                                            Text(
                                                "Theo dõi cục bộ trên thiết bị và không giữ chỗ trước; chạm lại vào khung giờ đang theo dõi để hủy.",
                                                style = MaterialTheme.typography.bodySmall,
                                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                            )
                                        }
                                    }
                                } else {
                                    Text(
                                        "Mẹo: Chạm vào khung giờ \"Đã đặt\" hoặc \"Đang giữ\" để bật Báo khi sân trống.",
                                        style = MaterialTheme.typography.bodySmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    )
                                }
                            }
                        }

                        // Đánh giá từ khách hàng
                        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                            Text(
                                "Đánh giá khách hàng (${ui.reviews.size})",
                                style = MaterialTheme.typography.titleLarge,
                            )

                            if (session != null) {
                                Surface(
                                    shape = RoundedCornerShape(16.dp),
                                    color = MaterialTheme.colorScheme.surface,
                                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                                    modifier = Modifier.fillMaxWidth(),
                                ) {
                                    Column(
                                        modifier = Modifier.padding(14.dp),
                                        verticalArrangement = Arrangement.spacedBy(10.dp),
                                    ) {
                                        Text("Gửi đánh giá của bạn", style = MaterialTheme.typography.titleSmall)
                                        Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                                            (1..5).forEach { star ->
                                                IconButton(
                                                    onClick = { reviewRating = star },
                                                    modifier = Modifier.size(40.dp),
                                                ) {
                                                    Icon(
                                                        if (star <= reviewRating) Icons.Rounded.Star else Icons.Rounded.StarBorder,
                                                        contentDescription = "$star sao",
                                                        tint = SportyColors.Warning,
                                                    )
                                                }
                                            }
                                        }
                                        SportyTextField(
                                            value = reviewComment,
                                            onValueChange = { reviewComment = it },
                                            label = "Cảm nhận về mặt sân, ánh sáng, dịch vụ...",
                                            singleLine = false,
                                            maxLines = 3,
                                        )
                                        ui.reviewMessage?.let { msg ->
                                            Text(
                                                msg,
                                                style = MaterialTheme.typography.bodySmall,
                                                color = MaterialTheme.colorScheme.primary,
                                            )
                                        }
                                        SportyButton(
                                            text = "Gửi đánh giá",
                                            loading = ui.submittingReview,
                                            style = SportyButtonStyle.SECONDARY,
                                            onClick = {
                                                fieldDetailViewModel.submitReview(reviewRating, reviewComment)
                                                reviewComment = ""
                                            },
                                            modifier = Modifier.fillMaxWidth(),
                                        )
                                    }
                                }
                            }

                            if (ui.reviews.isEmpty()) {
                                Text(
                                    "Chưa có đánh giá nào cho sân này.",
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            } else {
                                ui.reviews.take(10).forEach { rev ->
                                    Surface(
                                        shape = RoundedCornerShape(16.dp),
                                        color = MaterialTheme.colorScheme.surface,
                                        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                                        modifier = Modifier.fillMaxWidth(),
                                    ) {
                                        Column(
                                            modifier = Modifier.padding(14.dp),
                                            verticalArrangement = Arrangement.spacedBy(4.dp),
                                        ) {
                                            Row(
                                                modifier = Modifier.fillMaxWidth(),
                                                horizontalArrangement = Arrangement.SpaceBetween,
                                                verticalAlignment = Alignment.CenterVertically,
                                            ) {
                                                Text(rev.authorName, style = MaterialTheme.typography.titleSmall)
                                                Text("★ ${rev.rating}/5", style = MaterialTheme.typography.labelMedium, color = SportyColors.Warning)
                                            }
                                            if (rev.comment.isNotBlank()) {
                                                Text(rev.comment, style = MaterialTheme.typography.bodyMedium)
                                            }
                                            Text(
                                                Formatters.relativeTimeAgo(rev.createdAt),
                                                style = MaterialTheme.typography.labelSmall,
                                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                            )
                                        }
                                    }
                                }
                            }
                        }

                        Spacer(Modifier.height(12.dp))
                    }
                }
            }
        }
    }

    val promptSlot = busySlotPrompt
    val promptField = ui.field
    if (promptSlot != null && promptField != null) {
        val alreadyWatched = watches.any {
            it.fieldId == promptField.id &&
                it.bookingDate == ui.selectedDate &&
                it.startTime == promptSlot.startTime &&
                it.status == SlotWatchStatus.WATCHING
        }
        SportyDialog(
            title = if (alreadyWatched) "Hủy theo dõi ${promptSlot.startTime}" else "Báo khi sân trống • ${promptSlot.startTime}",
            message = if (alreadyWatched) {
                "Bạn muốn dừng nhận thông báo cho khung ${promptSlot.startTime}–${promptSlot.endTime} ngày ${Formatters.dateDisplay(ui.selectedDate)}?"
            } else {
                "Hệ thống sẽ theo dõi cục bộ trên thiết bị và thông báo một lần nếu khung ${promptSlot.startTime}–${promptSlot.endTime} ngày ${Formatters.dateDisplay(ui.selectedDate)} trống trở lại. Lưu ý: tính năng này không giữ chỗ trước và kiểm tra nền có thể trễ hoặc bỏ lỡ khoảng trống ngắn."
            },
            confirmText = if (alreadyWatched) "Bỏ theo dõi" else "Theo dõi ngay",
            onConfirm = {
                waitlistViewModel.toggleWatch(promptField, ui.selectedDate, promptSlot)
                busySlotPrompt = null
            },
            onDismiss = { busySlotPrompt = null },
        )
    }
}

@Composable
private fun MiniBranchMapCard(
    lat: Double,
    lng: Double,
    title: String,
    address: String,
    distanceMeters: Double?,
    onDirections: () -> Unit,
) {
    val ctx = LocalContext.current
    val mapView = remember(lat, lng) {
        MapView(ctx).apply {
            setTileSource(TileSourceFactory.MAPNIK)
            setMultiTouchControls(false)
            controller.setZoom(15.2)
            val point = GeoPoint(lat, lng)
            controller.setCenter(point)
            overlays.add(
                Marker(this).apply {
                    position = point
                    this.title = title
                    setAnchor(Marker.ANCHOR_CENTER, Marker.ANCHOR_BOTTOM)
                },
            )
        }
    }
    DisposableEffect(mapView) {
        mapView.onResume()
        onDispose {
            mapView.onPause()
            mapView.onDetach()
        }
    }

    Surface(
        shape = RoundedCornerShape(18.dp),
        color = MaterialTheme.colorScheme.surface,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column {
            AndroidView(
                factory = { mapView },
                modifier = Modifier
                    .fillMaxWidth()
                    .height(145.dp)
                    .clip(RoundedCornerShape(topStart = 18.dp, topEnd = 18.dp)),
            )
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(12.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        if (distanceMeters != null) "Cách bạn ${Formatters.distanceStraightLineNote(distanceMeters)}"
                        else "Vị trí chi nhánh",
                        style = MaterialTheme.typography.titleSmall,
                    )
                    Text(
                        address,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                Spacer(Modifier.width(8.dp))
                SportyButton(
                    text = "Chỉ đường",
                    leadingIcon = Icons.Rounded.Directions,
                    style = SportyButtonStyle.SECONDARY,
                    onClick = onDirections,
                )
            }
        }
    }
}

@Composable
private fun LegendDot(fill: Color, border: Color, label: String) {
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        Surface(
            modifier = Modifier.size(10.dp),
            shape = CircleShape,
            color = fill,
            border = BorderStroke(1.dp, border),
        ) {}
        Text(label, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

@Composable
private fun SlotGridTile(
    slot: SlotItem,
    selected: Boolean,
    isWatched: Boolean = false,
    busyWatchEligible: Boolean = false,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val bgColor by animateColorAsState(
        targetValue = when {
            selected -> MaterialTheme.colorScheme.primary
            isWatched -> MaterialTheme.colorScheme.secondaryContainer
            slot.isHeld -> SportyColors.WarningContainerLight
            !slot.isSelectable -> MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.65f)
            else -> MaterialTheme.colorScheme.surface
        },
        animationSpec = tween(180),
        label = "slot-bg",
    )
    val fgColor = when {
        selected -> MaterialTheme.colorScheme.onPrimary
        isWatched -> MaterialTheme.colorScheme.onSecondaryContainer
        slot.isHeld -> Color(0xFF92400E)
        !slot.isSelectable -> MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.65f)
        else -> MaterialTheme.colorScheme.onSurface
    }
    val borderColor = when {
        selected -> MaterialTheme.colorScheme.primary
        isWatched -> MaterialTheme.colorScheme.primary
        slot.isHeld -> SportyColors.Warning
        slot.isDynamicPrice && slot.effectivePrice < slot.basePrice -> SportyColors.EmeraldMint
        else -> MaterialTheme.colorScheme.outlineVariant
    }

    Surface(
        modifier = modifier
            .clip(RoundedCornerShape(14.dp))
            .clickable(enabled = slot.isSelectable || busyWatchEligible, onClick = onClick),
        shape = RoundedCornerShape(14.dp),
        color = bgColor,
        border = BorderStroke(1.dp, borderColor),
    ) {
        Column(
            modifier = Modifier.padding(horizontal = 8.dp, vertical = 10.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                Text(
                    slot.startTime,
                    style = MaterialTheme.typography.titleSmall,
                    color = fgColor,
                    fontWeight = FontWeight.Bold,
                )
                if (isWatched) {
                    Icon(
                        Icons.Rounded.NotificationsActive,
                        contentDescription = "Đang theo dõi",
                        tint = MaterialTheme.colorScheme.primary,
                        modifier = Modifier.size(14.dp),
                    )
                }
            }
            if (!slot.isSelectable) {
                Text(
                    when {
                        isWatched -> "Đang theo dõi"
                        busyWatchEligible -> "${slot.blockedReason} • Báo"
                        else -> slot.blockedReason
                    },
                    style = MaterialTheme.typography.labelSmall,
                    color = fgColor,
                    maxLines = 1,
                )
            } else {
                Text(
                    "${slot.effectivePrice / 1000}k",
                    style = MaterialTheme.typography.labelMedium,
                    color = if (selected) MaterialTheme.colorScheme.onPrimary else MaterialTheme.colorScheme.primary,
                    fontWeight = FontWeight.SemiBold,
                )
                if (slot.isDynamicPrice && slot.effectivePrice != slot.basePrice) {
                    Text(
                        "${slot.basePrice / 1000}k",
                        style = MaterialTheme.typography.labelSmall.copy(textDecoration = TextDecoration.LineThrough),
                        color = fgColor.copy(alpha = 0.7f),
                    )
                }
            }
        }
    }
}
