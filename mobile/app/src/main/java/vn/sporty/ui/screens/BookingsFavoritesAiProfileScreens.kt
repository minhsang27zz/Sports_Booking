package vn.sporty.ui.screens

import android.Manifest
import android.appwidget.AppWidgetManager
import android.content.ComponentName
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.animateFloatAsState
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
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.Logout
import androidx.compose.material.icons.automirrored.rounded.Send
import androidx.compose.material.icons.rounded.Assessment
import androidx.compose.material.icons.rounded.AutoAwesome
import androidx.compose.material.icons.rounded.CalendarMonth
import androidx.compose.material.icons.rounded.CardMembership
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.ConfirmationNumber
import androidx.compose.material.icons.rounded.DarkMode
import androidx.compose.material.icons.rounded.DeleteOutline
import androidx.compose.material.icons.rounded.Directions
import androidx.compose.material.icons.rounded.DoneAll
import androidx.compose.material.icons.rounded.Edit
import androidx.compose.material.icons.rounded.FavoriteBorder
import androidx.compose.material.icons.rounded.Mic
import androidx.compose.material.icons.rounded.Notifications
import androidx.compose.material.icons.rounded.NotificationsActive
import androidx.compose.material.icons.rounded.Person
import androidx.compose.material.icons.rounded.QrCode2
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Stop
import androidx.compose.material.icons.rounded.VolumeOff
import androidx.compose.material.icons.rounded.VolumeUp
import androidx.compose.material.icons.rounded.Widgets
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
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
import androidx.compose.ui.draw.scale
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import vn.sporty.data.remote.SocketConnectionState
import vn.sporty.device.ExternalActionsHelper
import vn.sporty.domain.model.AiChatMessage
import vn.sporty.domain.model.AiProposal
import vn.sporty.domain.model.BookingStatusGroup
import vn.sporty.domain.model.SlotWatchRecord
import vn.sporty.domain.model.SlotWatchStatus
import vn.sporty.domain.model.ThemeMode
import vn.sporty.domain.util.Formatters
import vn.sporty.ui.components.BookingStatusBadge
import vn.sporty.ui.components.SportyBookingCard
import vn.sporty.ui.components.SportyBottomSheet
import vn.sporty.ui.components.SportyButton
import vn.sporty.ui.components.SportyButtonStyle
import vn.sporty.ui.components.SportyDialog
import vn.sporty.ui.components.SportyEmptyState
import vn.sporty.ui.components.SportyErrorState
import vn.sporty.ui.components.SportyFieldCard
import vn.sporty.ui.components.SportyOfflineBanner
import vn.sporty.ui.components.SportySkeletonCard
import vn.sporty.ui.components.SportyStatusBadge
import vn.sporty.ui.components.SportyTextField
import vn.sporty.ui.components.SportyTopBar
import vn.sporty.ui.theme.SportyColors
import vn.sporty.ui.theme.SportySpacing
import vn.sporty.ui.viewmodel.AiAssistantViewModel
import vn.sporty.ui.viewmodel.AppViewModel
import vn.sporty.ui.viewmodel.BookingsViewModel
import vn.sporty.ui.viewmodel.FavoritesViewModel
import vn.sporty.ui.viewmodel.ProfileViewModel
import vn.sporty.ui.viewmodel.WaitlistViewModel
import vn.sporty.widget.UpcomingBookingWidgetProvider

@Composable
fun BookingsScreen(
    appViewModel: AppViewModel,
    bookingsViewModel: BookingsViewModel,
    waitlistViewModel: WaitlistViewModel,
    onOpenLogin: () -> Unit,
    onOpenExplore: () -> Unit,
    onOpenBookingDetail: (Int) -> Unit,
    onOpenPayment: (Int) -> Unit,
    onOpenCheckInQr: (Int) -> Unit,
    onOpenFieldWithDate: (Int, String, String) -> Unit,
) {
    val ctx = LocalContext.current
    val session by appViewModel.session.collectAsState()
    val socketState by appViewModel.socketState.collectAsState()
    val ui by bookingsViewModel.uiState.collectAsState()
    val watches by waitlistViewModel.watches.collectAsState()
    val waitlistUi by waitlistViewModel.uiState.collectAsState()
    var showWaitlistTab by remember { mutableStateOf(false) }

    LaunchedEffect(session?.token) {
        bookingsViewModel.refresh(silent = ui.allBookings.isNotEmpty())
        waitlistViewModel.refresh()
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.background)
            .statusBarsPadding(),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = SportySpacing.screenHorizontal, vertical = 12.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(modifier = Modifier.weight(1f)) {
                Text("Lịch đặt của bạn", style = MaterialTheme.typography.headlineSmall)
                Text(
                    if (socketState == SocketConnectionState.CONNECTED) {
                        "Đồng bộ thời gian thực với Website"
                    } else {
                        "Chạm Làm mới để cập nhật từ máy chủ"
                    },
                    style = MaterialTheme.typography.bodySmall,
                    color = if (socketState == SocketConnectionState.CONNECTED) MaterialTheme.colorScheme.primary
                    else MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            if (session != null) {
                IconButton(onClick = { bookingsViewModel.refresh(silent = false) }) {
                    Icon(Icons.Rounded.Refresh, contentDescription = "Làm mới lịch đặt")
                }
            }
        }

        if (session == null) {
            Box(modifier = Modifier.padding(SportySpacing.screenHorizontal)) {
                SportyEmptyState(
                    icon = Icons.Rounded.ConfirmationNumber,
                    title = "Đăng nhập để xem lịch đặt",
                    subtitle = "Lịch đặt sân từ Mobile và Website sẽ tự động đồng bộ theo tài khoản của bạn.",
                    actionText = "Đăng nhập ngay",
                    onAction = onOpenLogin,
                )
            }
            return
        }

        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = SportySpacing.screenHorizontal, vertical = 4.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            FilterChip(
                selected = !showWaitlistTab,
                onClick = { showWaitlistTab = false },
                label = { Text("Đơn đã đặt (${ui.allBookings.size})") },
            )
            FilterChip(
                selected = showWaitlistTab,
                onClick = { showWaitlistTab = true },
                label = { Text("Giờ đang theo dõi (${watches.size})") },
            )
        }

        if (!showWaitlistTab) {
            LazyRow(
                contentPadding = PaddingValues(horizontal = SportySpacing.screenHorizontal),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                items(BookingStatusGroup.entries) { tab ->
                    val count = ui.countFor(tab)
                    val label = if (count > 0) "${tab.label} ($count)" else tab.label
                    FilterChip(
                        selected = ui.selectedTab == tab,
                        onClick = { bookingsViewModel.selectTab(tab) },
                        label = { Text(label) },
                    )
                }
            }
        }

        Spacer(Modifier.height(8.dp))

        if (showWaitlistTab) {
            WaitlistTrackingSection(
                watches = watches,
                checking = waitlistUi.checking,
                feedback = waitlistUi.message,
                onCheckNow = { waitlistViewModel.checkNow() },
                onClearFeedback = { waitlistViewModel.clearMessage() },
                onOpenField = { w -> onOpenFieldWithDate(w.fieldId, w.bookingDate.toString(), w.startTime) },
                onRemove = { id -> waitlistViewModel.removeWatch(id) },
                onOpenExplore = onOpenExplore,
            )
            return
        }

        if (ui.isFromCache) {
            Box(modifier = Modifier.padding(horizontal = SportySpacing.screenHorizontal)) {
                SportyOfflineBanner(
                    updatedAtMillis = ui.cacheUpdatedAtMillis,
                    onRetry = { bookingsViewModel.refresh(silent = false) },
                )
            }
            Spacer(Modifier.height(8.dp))
        }

        AnimatedVisibility(visible = !ui.actionMessage.isNullOrBlank()) {
            Surface(
                shape = RoundedCornerShape(14.dp),
                color = MaterialTheme.colorScheme.primaryContainer,
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = SportySpacing.screenHorizontal, vertical = 4.dp),
            ) {
                Row(
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(ui.actionMessage.orEmpty(), style = MaterialTheme.typography.bodySmall, modifier = Modifier.weight(1f))
                    TextButton(onClick = { bookingsViewModel.clearActionMessage() }) { Text("Đóng") }
                }
            }
        }

        when {
            ui.loading && ui.allBookings.isEmpty() -> {
                Column(
                    modifier = Modifier.padding(horizontal = SportySpacing.screenHorizontal),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    SportySkeletonCard()
                    SportySkeletonCard()
                }
            }
            !ui.error.isNullOrBlank() && ui.allBookings.isEmpty() -> {
                Box(modifier = Modifier.padding(horizontal = SportySpacing.screenHorizontal)) {
                    SportyErrorState(
                        message = ui.error!!,
                        onRetry = { bookingsViewModel.refresh(silent = false) },
                    )
                }
            }
            ui.visibleBookings.isEmpty() -> {
                Box(modifier = Modifier.padding(horizontal = SportySpacing.screenHorizontal)) {
                    SportyEmptyState(
                        icon = Icons.Rounded.ConfirmationNumber,
                        title = "Chưa có đơn trong mục ${ui.selectedTab.label}",
                        subtitle = "Khám phá hệ thống sân gần bạn để đặt khung giờ đẹp ngay hôm nay.",
                        actionText = "Tìm sân ngay",
                        onAction = onOpenExplore,
                    )
                }
            }
            else -> {
                LazyColumn(
                    modifier = Modifier.fillMaxSize(),
                    contentPadding = PaddingValues(horizontal = SportySpacing.screenHorizontal, vertical = 8.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    items(ui.visibleBookings, key = { it.id }) { ticket ->
                        SportyBookingCard(
                            ticket = ticket,
                            onOpenDetail = { onOpenBookingDetail(ticket.id) },
                            onPayNow = if (ticket.isPendingPayment) ({ onOpenPayment(ticket.id) }) else null,
                            onViewQr = if (ticket.isPaid && !ticket.isCancelled) ({ onOpenCheckInQr(ticket.id) }) else null,
                            onDirections = if (ticket.branchLat != null && ticket.branchLng != null) {
                                {
                                    ExternalActionsHelper.openDirections(
                                        ctx,
                                        ticket.branchLat,
                                        ticket.branchLng,
                                        "${ticket.branchName} - ${ticket.branchAddress}",
                                    )
                                }
                            } else null,
                            onAddCalendar = if (ticket.group == BookingStatusGroup.UPCOMING) {
                                { ExternalActionsHelper.addBookingToCalendar(ctx, ticket) }
                            } else null,
                        )
                    }
                }
            }
        }
    }
}

@Composable
fun BookingDetailScreen(
    bookingId: Int,
    bookingsViewModel: BookingsViewModel,
    onBack: () -> Unit,
    onOpenPayment: (Int) -> Unit,
    onOpenCheckInQr: (Int) -> Unit,
    onOpenFieldDetail: (Int) -> Unit,
) {
    val ctx = LocalContext.current
    val ui by bookingsViewModel.uiState.collectAsState()
    var showCancelConfirm by remember { mutableStateOf(false) }

    LaunchedEffect(bookingId) {
        bookingsViewModel.loadBookingDetail(bookingId)
    }

    val ticket = ui.selectedDetail?.takeIf { it.id == bookingId }
        ?: ui.allBookings.firstOrNull { it.id == bookingId }

    Scaffold(
        containerColor = MaterialTheme.colorScheme.background,
        topBar = {
            SportyTopBar(
                title = "Chi tiết đơn đặt sân",
                subtitle = ticket?.bookingCode ?: "Đơn #$bookingId",
                onBack = onBack,
            )
        },
    ) { padding ->
        if (ticket == null) {
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(padding),
                contentAlignment = Alignment.Center,
            ) {
                CircularProgressIndicator()
            }
        } else {
            Column(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(padding)
                    .navigationBarsPadding()
                    .verticalScroll(rememberScrollState())
                    .padding(SportySpacing.screenHorizontal),
                verticalArrangement = Arrangement.spacedBy(14.dp),
            ) {
                Surface(
                    shape = RoundedCornerShape(20.dp),
                    color = MaterialTheme.colorScheme.surface,
                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(ticket.bookingCode, style = MaterialTheme.typography.titleMedium, color = MaterialTheme.colorScheme.primary)
                            BookingStatusBadge(ticket)
                        }
                        Text(ticket.fieldName, style = MaterialTheme.typography.headlineSmall)
                        if (ticket.branchName.isNotBlank()) {
                            Text(
                                listOf(ticket.branchName, ticket.branchAddress).filter { it.isNotBlank() }.joinToString(" • "),
                                style = MaterialTheme.typography.bodyMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                        HorizontalDivider()
                        DetailLine("Ngày chơi", Formatters.dateDisplay(ticket.date))
                        DetailLine("Khung giờ", Formatters.slotRangeLabel(ticket.slots, ticket.startTime, ticket.endTime))
                        DetailLine("Tổng thời gian", "${ticket.totalHours} giờ")
                        DetailLine("Giá gốc", Formatters.vnd(ticket.originalPrice))
                        if (ticket.discountAmount > 0) {
                            DetailLine("Giảm giá", "-${Formatters.vnd(ticket.discountAmount)}")
                        }
                        DetailLine("Tổng thanh toán", Formatters.vnd(ticket.totalPrice), bold = true)
                        if (!ticket.appliedVoucherCode.isNullOrBlank()) {
                            DetailLine("Mã ưu đãi", ticket.appliedVoucherCode!!)
                        }
                        if (ticket.bonusPerks.isNotEmpty()) {
                            DetailLine("Quà tặng kèm", ticket.bonusPerks.joinToString(", "))
                        }
                        if (ticket.isCheckedIn) {
                            DetailLine("Check-in", "Đã quét mã QR vào sân")
                        }
                    }
                }

                if (ticket.isPendingPayment) {
                    SportyButton(
                        text = "Thanh toán VietQR ngay",
                        leadingIcon = Icons.Rounded.QrCode2,
                        onClick = { onOpenPayment(ticket.id) },
                        modifier = Modifier.fillMaxWidth(),
                    )
                    SportyButton(
                        text = "Hủy đơn đặt sân",
                        style = SportyButtonStyle.DANGER,
                        loading = ui.cancellingId == ticket.id,
                        onClick = { showCancelConfirm = true },
                        modifier = Modifier.fillMaxWidth(),
                    )
                }

                if (ticket.isPaid && !ticket.isCancelled) {
                    SportyButton(
                        text = "Mở vé QR Check-in",
                        leadingIcon = Icons.Rounded.QrCode2,
                        onClick = { onOpenCheckInQr(ticket.id) },
                        modifier = Modifier.fillMaxWidth(),
                    )
                }

                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    SportyButton(
                        text = "Chỉ đường",
                        leadingIcon = Icons.Rounded.Directions,
                        style = SportyButtonStyle.SECONDARY,
                        onClick = {
                            ExternalActionsHelper.openDirections(
                                ctx,
                                ticket.branchLat,
                                ticket.branchLng,
                                "${ticket.branchName} - ${ticket.branchAddress}",
                            )
                        },
                        modifier = Modifier.weight(1f),
                    )
                    SportyButton(
                        text = "Thêm vào Lịch",
                        leadingIcon = Icons.Rounded.CalendarMonth,
                        style = SportyButtonStyle.OUTLINE,
                        onClick = { ExternalActionsHelper.addBookingToCalendar(ctx, ticket) },
                        modifier = Modifier.weight(1f),
                    )
                }

                if (ticket.fieldId > 0) {
                    SportyButton(
                        text = "Xem chi tiết sân & Đánh giá",
                        style = SportyButtonStyle.OUTLINE,
                        onClick = { onOpenFieldDetail(ticket.fieldId) },
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
            }
        }
    }

    if (showCancelConfirm && ticket != null) {
        SportyDialog(
            title = "Xác nhận hủy đơn",
            message = "Khung giờ sẽ được giải phóng ngay. Bạn chắc chắn muốn hủy đơn ${ticket.bookingCode}?",
            confirmText = "Xác nhận hủy",
            isDanger = true,
            onConfirm = {
                showCancelConfirm = false
                bookingsViewModel.cancelBooking(ticket.id)
                onBack()
            },
            onDismiss = { showCancelConfirm = false },
        )
    }
}

@Composable
private fun DetailLine(label: String, value: String, bold: Boolean = false) {
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
    ) {
        Text(label, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Text(
            value,
            style = MaterialTheme.typography.bodyMedium,
            fontWeight = if (bold) FontWeight.Bold else FontWeight.SemiBold,
            color = if (bold) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface,
        )
    }
}

@Composable
fun FavoritesScreen(
    appViewModel: AppViewModel,
    favoritesViewModel: FavoritesViewModel,
    onOpenExplore: () -> Unit,
    onOpenFieldDetail: (Int) -> Unit,
) {
    val ui by favoritesViewModel.uiState.collectAsState()

    LaunchedEffect(Unit) {
        val ll = appViewModel.effectiveLatLng
        favoritesViewModel.refresh(ll?.first, ll?.second)
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.background)
            .statusBarsPadding(),
    ) {
        Text(
            "Sân yêu thích",
            style = MaterialTheme.typography.headlineSmall,
            modifier = Modifier.padding(horizontal = SportySpacing.screenHorizontal, vertical = 12.dp),
        )

        if (!ui.loading && ui.fields.isEmpty()) {
            Box(modifier = Modifier.padding(horizontal = SportySpacing.screenHorizontal)) {
                SportyEmptyState(
                    icon = Icons.Rounded.FavoriteBorder,
                    title = "Chưa có sân yêu thích",
                    subtitle = "Nhấn biểu tượng trái tim trên các thẻ sân để lưu nhanh địa điểm quen thuộc của bạn.",
                    actionText = "Khám phá sân ngay",
                    onAction = onOpenExplore,
                )
            }
        } else {
            LazyColumn(
                modifier = Modifier.fillMaxSize(),
                contentPadding = PaddingValues(horizontal = SportySpacing.screenHorizontal, vertical = 8.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                items(ui.fields, key = { it.id }) { field ->
                    SportyFieldCard(
                        field = field,
                        isFavorite = true,
                        onClick = { onOpenFieldDetail(field.id) },
                        onToggleFavorite = { favoritesViewModel.removeFavorite(field.id) },
                    )
                }
            }
        }
    }
}

@Composable
fun AiAssistantScreen(
    appViewModel: AppViewModel,
    aiViewModel: AiAssistantViewModel,
    startVoiceOnOpen: Boolean = false,
    onConsumeVoiceStart: () -> Unit = {},
    onBack: () -> Unit,
    onOpenFieldDetail: (Int) -> Unit,
    onOpenPayment: (Int) -> Unit,
    onRequireLogin: () -> Unit,
) {
    val session by appViewModel.session.collectAsState()
    val prefs by appViewModel.preferences.collectAsState()
    val ui by aiViewModel.uiState.collectAsState()
    val voiceState by aiViewModel.voiceState.collectAsState()

    var input by remember { mutableStateOf("") }
    val listState = rememberLazyListState()

    val audioLauncher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) {
            aiViewModel.voiceHelper.startListening { spoken ->
                val ll = appViewModel.effectiveLatLng
                aiViewModel.sendMessage(spoken, prefs.ttsEnabled, ll?.first, ll?.second)
            }
        }
    }

    LaunchedEffect(startVoiceOnOpen) {
        if (startVoiceOnOpen) {
            onConsumeVoiceStart()
            if (aiViewModel.voiceHelper.hasRecordAudioPermission()) {
                aiViewModel.voiceHelper.startListening { spoken ->
                    val ll = appViewModel.effectiveLatLng
                    aiViewModel.sendMessage(spoken, prefs.ttsEnabled, ll?.first, ll?.second)
                }
            } else {
                audioLauncher.launch(Manifest.permission.RECORD_AUDIO)
            }
        }
    }

    LaunchedEffect(ui.messages.size) {
        if (ui.messages.isNotEmpty()) {
            listState.animateScrollToItem(ui.messages.lastIndex)
        }
    }

    val micScale by animateFloatAsState(
        targetValue = if (voiceState.isListening) 1f + (voiceState.rmsLevel * 0.28f) else 1f,
        animationSpec = tween(120),
        label = "mic-scale",
    )

    val quickPrompts = remember {
        listOf(
            "Tìm sân bóng đá tối nay từ 19:00 đến 20:00",
            "Sân cầu lông còn trống sáng mai",
            "Gợi ý sân Pickleball giá tốt",
            "Tìm sân gần chi nhánh Quận 7",
        )
    }

    Scaffold(
        containerColor = MaterialTheme.colorScheme.background,
        topBar = {
            SportyTopBar(
                title = "Trợ lý AI SPORTY",
                subtitle = if (ui.health.healthy) "${ui.health.model} • Trực tuyến" else ui.health.model,
                onBack = {
                    aiViewModel.voiceHelper.stopSpeaking()
                    onBack()
                },
                actions = {
                    IconButton(onClick = {
                        val next = !prefs.ttsEnabled
                        appViewModel.setTtsEnabled(next)
                        if (!next) aiViewModel.voiceHelper.stopSpeaking()
                    }) {
                        Icon(
                            if (prefs.ttsEnabled) Icons.Rounded.VolumeUp else Icons.Rounded.VolumeOff,
                            contentDescription = "Bật/Tắt đọc phản hồi",
                            tint = if (prefs.ttsEnabled) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    IconButton(onClick = { aiViewModel.resetConversation() }) {
                        Icon(Icons.Rounded.DeleteOutline, contentDescription = "Cuộc trò chuyện mới")
                    }
                },
            )
        },
        bottomBar = {
            Surface(
                color = MaterialTheme.colorScheme.surface,
                shadowElevation = 8.dp,
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
            ) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .navigationBarsPadding()
                        .padding(horizontal = 12.dp, vertical = 10.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    if (voiceState.isListening) {
                        Surface(
                            shape = RoundedCornerShape(14.dp),
                            color = MaterialTheme.colorScheme.primaryContainer,
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Row(
                                modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                Icon(Icons.Rounded.Mic, contentDescription = null, tint = MaterialTheme.colorScheme.primary)
                                Text(
                                    voiceState.partialText.ifBlank { "Đang nghe giọng nói tiếng Việt..." },
                                    style = MaterialTheme.typography.bodySmall,
                                    modifier = Modifier.weight(1f),
                                )
                                TextButton(onClick = { aiViewModel.voiceHelper.stopListening() }) { Text("Dừng") }
                            }
                        }
                    }

                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Surface(
                            onClick = {
                                if (voiceState.isListening) {
                                    aiViewModel.voiceHelper.stopListening()
                                } else if (aiViewModel.voiceHelper.hasRecordAudioPermission()) {
                                    aiViewModel.voiceHelper.startListening { spoken ->
                                        val ll = appViewModel.effectiveLatLng
                                        aiViewModel.sendMessage(spoken, prefs.ttsEnabled, ll?.first, ll?.second)
                                    }
                                } else {
                                    audioLauncher.launch(Manifest.permission.RECORD_AUDIO)
                                }
                            },
                            shape = CircleShape,
                            color = if (voiceState.isListening) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.primaryContainer,
                            modifier = Modifier
                                .size(48.dp)
                                .scale(micScale),
                        ) {
                            Box(contentAlignment = Alignment.Center) {
                                Icon(
                                    if (voiceState.isListening) Icons.Rounded.Stop else Icons.Rounded.Mic,
                                    contentDescription = "Nhập bằng giọng nói",
                                    tint = if (voiceState.isListening) Color.White else MaterialTheme.colorScheme.primary,
                                )
                            }
                        }

                        SportyTextField(
                            value = input,
                            onValueChange = { input = it },
                            label = "Nhập yêu cầu tìm hoặc đặt sân...",
                            modifier = Modifier.weight(1f),
                            onImeAction = {
                                val text = input
                                input = ""
                                val ll = appViewModel.effectiveLatLng
                                aiViewModel.sendMessage(text, prefs.ttsEnabled, ll?.first, ll?.second)
                            },
                        )

                        Surface(
                            onClick = {
                                val text = input
                                input = ""
                                val ll = appViewModel.effectiveLatLng
                                aiViewModel.sendMessage(text, prefs.ttsEnabled, ll?.first, ll?.second)
                            },
                            shape = CircleShape,
                            color = if (input.isNotBlank() && !ui.sending) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.surfaceVariant,
                            modifier = Modifier.size(48.dp),
                        ) {
                            Box(contentAlignment = Alignment.Center) {
                                Icon(
                                    Icons.AutoMirrored.Rounded.Send,
                                    contentDescription = "Gửi",
                                    tint = if (input.isNotBlank() && !ui.sending) MaterialTheme.colorScheme.onPrimary else MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                        }
                    }
                }
            }
        },
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding),
        ) {
            if (!voiceState.errorMessage.isNullOrBlank() || !ui.error.isNullOrBlank()) {
                Surface(
                    shape = RoundedCornerShape(12.dp),
                    color = MaterialTheme.colorScheme.errorContainer,
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 14.dp, vertical = 6.dp),
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            voiceState.errorMessage ?: ui.error.orEmpty(),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onErrorContainer,
                            modifier = Modifier.weight(1f),
                        )
                        IconButton(onClick = {
                            aiViewModel.voiceHelper.clearError()
                            aiViewModel.clearError()
                        }) {
                            Icon(Icons.Rounded.Close, contentDescription = "Đóng", modifier = Modifier.size(16.dp))
                        }
                    }
                }
            }

            if (ui.messages.isEmpty()) {
                Column(
                    modifier = Modifier
                        .weight(1f)
                        .verticalScroll(rememberScrollState())
                        .padding(20.dp),
                    verticalArrangement = Arrangement.spacedBy(14.dp),
                ) {
                    Surface(
                        shape = RoundedCornerShape(20.dp),
                        color = MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.7f),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                Icon(Icons.Rounded.AutoAwesome, contentDescription = null, tint = MaterialTheme.colorScheme.primary)
                                Text("Xin chào! Tôi là Trợ lý Đặt sân SPORTY", style = MaterialTheme.typography.titleMedium)
                            }
                            Text(
                                "Bạn có thể nói hoặc gõ: môn thể thao, khu vực, ngày và khung giờ muốn chơi. Tôi sẽ kiểm tra giá theo thời gian thực và hỗ trợ giữ chỗ ngay.",
                                style = MaterialTheme.typography.bodyMedium,
                            )
                        }
                    }
                    Text("Gợi ý nhanh:", style = MaterialTheme.typography.titleSmall)
                    quickPrompts.forEach { suggestion ->
                        Surface(
                            onClick = {
                                val ll = appViewModel.effectiveLatLng
                                aiViewModel.sendMessage(suggestion, prefs.ttsEnabled, ll?.first, ll?.second)
                            },
                            shape = RoundedCornerShape(14.dp),
                            color = MaterialTheme.colorScheme.surface,
                            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Text(
                                suggestion,
                                style = MaterialTheme.typography.bodyMedium,
                                modifier = Modifier.padding(14.dp),
                            )
                        }
                    }
                }
            } else {
                LazyColumn(
                    state = listState,
                    modifier = Modifier
                        .weight(1f)
                        .fillMaxWidth(),
                    contentPadding = PaddingValues(14.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    items(ui.messages, key = { it.id }) { msg ->
                        AiMessageBubble(
                            msg = msg,
                            isAuthenticated = session != null,
                            busy = ui.sending,
                            onRequireLogin = onRequireLogin,
                            onConfirmHold = { pid -> aiViewModel.confirmProposalHold(pid, prefs.ttsEnabled) },
                            onCheckout = { pid ->
                                aiViewModel.checkoutProposal(pid) { bid -> onOpenPayment(bid) }
                            },
                            onCancelHold = { pid -> aiViewModel.cancelProposalHold(pid, prefs.ttsEnabled) },
                            onOpenFieldDetail = onOpenFieldDetail,
                            onOpenPayment = onOpenPayment,
                            onSuggestionClick = { q ->
                                val ll = appViewModel.effectiveLatLng
                                aiViewModel.sendMessage(q, prefs.ttsEnabled, ll?.first, ll?.second)
                            },
                        )
                    }
                    if (ui.sending) {
                        item {
                            Row(
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                CircularProgressIndicator(modifier = Modifier.size(18.dp), strokeWidth = 2.dp)
                                Text("Trợ lý đang kiểm tra sân...", style = MaterialTheme.typography.bodySmall)
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun AiMessageBubble(
    msg: AiChatMessage,
    isAuthenticated: Boolean,
    busy: Boolean,
    onRequireLogin: () -> Unit,
    onConfirmHold: (String) -> Unit,
    onCheckout: (String) -> Unit,
    onCancelHold: (String) -> Unit,
    onOpenFieldDetail: (Int) -> Unit,
    onOpenPayment: (Int) -> Unit,
    onSuggestionClick: (String) -> Unit,
) {
    Column(
        modifier = Modifier.fillMaxWidth(),
        horizontalAlignment = if (msg.isUser) Alignment.End else Alignment.Start,
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Surface(
            shape = RoundedCornerShape(
                topStart = 18.dp,
                topEnd = 18.dp,
                bottomStart = if (msg.isUser) 18.dp else 4.dp,
                bottomEnd = if (msg.isUser) 4.dp else 18.dp,
            ),
            color = if (msg.isUser) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.surface,
            border = if (msg.isUser) null else BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
            modifier = Modifier.fillMaxWidth(0.88f),
        ) {
            Text(
                msg.text,
                style = MaterialTheme.typography.bodyMedium,
                color = if (msg.isUser) MaterialTheme.colorScheme.onPrimary else MaterialTheme.colorScheme.onSurface,
                modifier = Modifier.padding(14.dp),
            )
        }

        msg.proposal?.let { prop ->
            AiProposalCard(
                proposal = prop,
                hasActiveHold = !msg.holdToken.isNullOrBlank(),
                bookingId = msg.bookingId,
                isAuthenticated = isAuthenticated,
                busy = busy,
                onRequireLogin = onRequireLogin,
                onHold = { onConfirmHold(prop.id) },
                onCheckout = { onCheckout(prop.id) },
                onCancelHold = { onCancelHold(prop.id) },
                onViewField = { onOpenFieldDetail(prop.fieldId) },
                onOpenPayment = onOpenPayment,
            )
        }

        if (msg.options.isNotEmpty()) {
            LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                items(msg.options, key = { "${it.fieldId}_${it.startTime}" }) { opt ->
                    Surface(
                        onClick = { onOpenFieldDetail(opt.fieldId) },
                        shape = RoundedCornerShape(16.dp),
                        color = MaterialTheme.colorScheme.surface,
                        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                        modifier = Modifier.width(220.dp),
                    ) {
                        Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                            Text(opt.fieldName, style = MaterialTheme.typography.titleSmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            Text(opt.branchName, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1)
                            Text("${opt.date} • ${opt.startTime} - ${opt.endTime}", style = MaterialTheme.typography.labelSmall)
                            Text(Formatters.vnd(opt.total), style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.primary)
                        }
                    }
                }
            }
        }

        if (msg.suggestions.isNotEmpty()) {
            LazyRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                items(msg.suggestions.take(4)) { sug ->
                    Surface(
                        onClick = { onSuggestionClick(sug) },
                        shape = RoundedCornerShape(999.dp),
                        color = MaterialTheme.colorScheme.surfaceVariant,
                    ) {
                        Text(
                            sug,
                            style = MaterialTheme.typography.labelMedium,
                            modifier = Modifier.padding(horizontal = 12.dp, vertical = 7.dp),
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun AiProposalCard(
    proposal: AiProposal,
    hasActiveHold: Boolean,
    bookingId: Int?,
    isAuthenticated: Boolean,
    busy: Boolean,
    onRequireLogin: () -> Unit,
    onHold: () -> Unit,
    onCheckout: () -> Unit,
    onCancelHold: () -> Unit,
    onViewField: () -> Unit,
    onOpenPayment: (Int) -> Unit,
) {
    Surface(
        shape = RoundedCornerShape(18.dp),
        color = MaterialTheme.colorScheme.surface,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.primary.copy(alpha = 0.5f)),
        modifier = Modifier.fillMaxWidth(0.92f),
    ) {
        Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text("Đề xuất sân phù hợp", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary)
                if (proposal.discountPercent > 0) {
                    SportyStatusBadge(
                        text = "-${proposal.discountPercent}%",
                        containerColor = SportyColors.Warning,
                        contentColor = Color(0xFF1F1300),
                    )
                }
            }
            Text(proposal.fieldName, style = MaterialTheme.typography.titleMedium)
            if (proposal.branchName.isNotBlank()) {
                Text(proposal.branchName, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            Text(
                "${Formatters.dateDisplay(proposal.date)} • ${proposal.startTime} - ${proposal.endTime}",
                style = MaterialTheme.typography.bodyMedium,
                fontWeight = FontWeight.SemiBold,
            )
            Text(
                Formatters.vnd(proposal.total),
                style = MaterialTheme.typography.titleLarge,
                color = MaterialTheme.colorScheme.primary,
            )

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                when {
                    bookingId != null && bookingId > 0 -> {
                        SportyButton(
                            text = "Mở VietQR",
                            onClick = { onOpenPayment(bookingId) },
                            modifier = Modifier.weight(1f),
                        )
                    }
                    !hasActiveHold -> {
                        SportyButton(
                            text = "Giữ chỗ ngay",
                            enabled = !busy,
                            onClick = { if (isAuthenticated) onHold() else onRequireLogin() },
                            modifier = Modifier.weight(1f),
                        )
                    }
                    else -> {
                        SportyButton(
                            text = "Thanh toán",
                            enabled = !busy,
                            onClick = { if (isAuthenticated) onCheckout() else onRequireLogin() },
                            modifier = Modifier.weight(1f),
                        )
                        SportyButton(
                            text = "Hủy giữ",
                            style = SportyButtonStyle.OUTLINE,
                            enabled = !busy,
                            onClick = onCancelHold,
                            modifier = Modifier.weight(1f),
                        )
                    }
                }
                SportyButton(
                    text = "Chi tiết",
                    style = SportyButtonStyle.SECONDARY,
                    onClick = onViewField,
                )
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun ProfileScreen(
    appViewModel: AppViewModel,
    profileViewModel: ProfileViewModel,
    onOpenLogin: () -> Unit,
    onOpenNotifications: () -> Unit,
    onOpenAiAssistant: () -> Unit,
    onOpenPassport: () -> Unit,
    onOpenWrapped: () -> Unit,
) {
    val ctx = LocalContext.current
    val session by appViewModel.session.collectAsState()
    val prefs by appViewModel.preferences.collectAsState()
    val unread by appViewModel.unreadNotifications.collectAsState()
    val ui by profileViewModel.uiState.collectAsState()

    var showEditSheet by remember { mutableStateOf(false) }
    var showWidgetGuideDialog by remember { mutableStateOf(false) }

    LaunchedEffect(session?.token) {
        if (session != null) {
            profileViewModel.refreshProfile()
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.background)
            .statusBarsPadding()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = SportySpacing.screenHorizontal, vertical = 14.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        Text("Cá nhân", style = MaterialTheme.typography.headlineSmall)

        if (session == null) {
            SportyEmptyState(
                icon = Icons.Rounded.Person,
                title = "Chưa đăng nhập tài khoản",
                subtitle = "Đăng nhập bằng tài khoản khách hàng SPORTY để quản lý hồ sơ, nhận nhắc lịch và đồng bộ đặt sân.",
                actionText = "Đăng nhập / Đăng ký",
                onAction = onOpenLogin,
            )
        } else {
            val user = session!!.user
            Surface(
                shape = RoundedCornerShape(22.dp),
                color = MaterialTheme.colorScheme.surface,
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        Surface(
                            shape = CircleShape,
                            color = MaterialTheme.colorScheme.primary,
                            modifier = Modifier.size(56.dp),
                        ) {
                            Box(contentAlignment = Alignment.Center) {
                                Text(
                                    user.name.take(1).uppercase(),
                                    style = MaterialTheme.typography.headlineSmall,
                                    color = MaterialTheme.colorScheme.onPrimary,
                                )
                            }
                        }
                        Column(modifier = Modifier.weight(1f)) {
                            Text(user.name, style = MaterialTheme.typography.titleLarge)
                            Text(
                                listOf(user.phone, user.email).filter { it.isNotBlank() }.joinToString(" • "),
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                            Row(
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                                modifier = Modifier.padding(top = 4.dp),
                            ) {
                                SportyStatusBadge(
                                    text = "Hạng ${user.loyaltyTier}",
                                    containerColor = MaterialTheme.colorScheme.primaryContainer,
                                    contentColor = MaterialTheme.colorScheme.onPrimaryContainer,
                                )
                                SportyStatusBadge(
                                    text = "${user.loyaltyPoints} điểm",
                                    containerColor = MaterialTheme.colorScheme.surfaceVariant,
                                    contentColor = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                        }
                        IconButton(onClick = { showEditSheet = true }) {
                            Icon(Icons.Rounded.Edit, contentDescription = "Chỉnh sửa hồ sơ")
                        }
                    }
                    if (user.favoriteSports.isNotEmpty()) {
                        Text(
                            "Môn yêu thích: ${user.favoriteSports.joinToString(", ")}",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
            }
        }

        if (!ui.message.isNullOrBlank()) {
            Surface(
                shape = RoundedCornerShape(12.dp),
                color = MaterialTheme.colorScheme.primaryContainer,
                modifier = Modifier.fillMaxWidth(),
            ) {
                Row(
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(ui.message!!, style = MaterialTheme.typography.bodySmall, modifier = Modifier.weight(1f))
                    TextButton(onClick = { profileViewModel.clearFeedback() }) { Text("Đóng") }
                }
            }
        }

        // Giao diện Sáng / Tối / Theo hệ thống
        Surface(
            shape = RoundedCornerShape(20.dp),
            color = MaterialTheme.colorScheme.surface,
            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text("SPORTY Passport & Wrapped", style = MaterialTheme.typography.titleMedium)
                Text(
                    "Xem thẻ thành viên, ví tín dụng sân, voucher cá nhân và tổng kết hoạt động tháng/năm.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    SportyButton(
                        text = "Passport",
                        leadingIcon = Icons.Rounded.CardMembership,
                        style = SportyButtonStyle.SECONDARY,
                        onClick = onOpenPassport,
                        modifier = Modifier.weight(1f),
                    )
                    SportyButton(
                        text = "Wrapped",
                        leadingIcon = Icons.Rounded.Assessment,
                        style = SportyButtonStyle.SECONDARY,
                        onClick = onOpenWrapped,
                        modifier = Modifier.weight(1f),
                    )
                }
            }
        }

        // Widget màn hình chính Android
        Surface(
            shape = RoundedCornerShape(20.dp),
            color = MaterialTheme.colorScheme.surface,
            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Icon(Icons.Rounded.Widgets, contentDescription = null, tint = MaterialTheme.colorScheme.primary)
                    Text("Widget Lịch sắp tới", style = MaterialTheme.typography.titleMedium)
                }
                Text(
                    "Hiển thị lịch đặt gần nhất ngoài màn hình chính (luôn ẩn QR, SĐT và tự xóa khi đăng xuất).",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Text("Ẩn tên sân trên Widget", modifier = Modifier.weight(1f))
                    Switch(
                        checked = prefs.widgetHideFieldName,
                        onCheckedChange = { appViewModel.setWidgetHideFieldName(it) },
                    )
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    SportyButton(
                        text = "Ghim Widget",
                        style = SportyButtonStyle.SECONDARY,
                        onClick = {
                            val mgr = AppWidgetManager.getInstance(ctx)
                            val provider = ComponentName(ctx, UpcomingBookingWidgetProvider::class.java)
                            if (mgr.isRequestPinAppWidgetSupported) {
                                val requested = mgr.requestPinAppWidget(provider, null, null)
                                if (!requested) showWidgetGuideDialog = true
                            } else {
                                showWidgetGuideDialog = true
                            }
                        },
                        modifier = Modifier.weight(1f),
                    )
                    SportyButton(
                        text = "Hướng dẫn",
                        style = SportyButtonStyle.OUTLINE,
                        onClick = { showWidgetGuideDialog = true },
                        modifier = Modifier.weight(1f),
                    )
                }
            }
        }

        // Giao diện Sáng / Tối / Theo hệ thống
        Surface(
            shape = RoundedCornerShape(20.dp),
            color = MaterialTheme.colorScheme.surface,
            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Icon(Icons.Rounded.DarkMode, contentDescription = null, tint = MaterialTheme.colorScheme.primary)
                    Text("Giao diện ứng dụng", style = MaterialTheme.typography.titleMedium)
                }
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    ThemeMode.entries.forEach { mode ->
                        FilterChip(
                            selected = prefs.themeMode == mode,
                            onClick = { appViewModel.setThemeMode(mode) },
                            label = { Text(mode.label) },
                        )
                    }
                }
            }
        }

        // Tùy chọn thông báo, nhắc lịch, AI Voice & Trợ lý AI
        Surface(
            shape = RoundedCornerShape(20.dp),
            color = MaterialTheme.colorScheme.surface,
            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                if (session != null) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Icon(Icons.Rounded.Notifications, contentDescription = null, tint = MaterialTheme.colorScheme.primary)
                        Spacer(Modifier.width(10.dp))
                        Text("Hộp thư thông báo ($unread chưa đọc)", modifier = Modifier.weight(1f))
                        TextButton(onClick = onOpenNotifications) { Text("Mở") }
                    }
                    HorizontalDivider()
                }
                Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Text("Nhắc lịch trước giờ ra sân 30 phút", modifier = Modifier.weight(1f))
                    Switch(checked = prefs.reminderEnabled, onCheckedChange = { appViewModel.setReminderEnabled(it) })
                }
                Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Text("Trợ lý AI đọc phản hồi tiếng Việt", modifier = Modifier.weight(1f))
                    Switch(checked = prefs.ttsEnabled, onCheckedChange = { appViewModel.setTtsEnabled(it) })
                }
                HorizontalDivider()
                SportyButton(
                    text = "Mở Trợ lý AI & Giọng nói",
                    leadingIcon = Icons.Rounded.AutoAwesome,
                    style = SportyButtonStyle.SECONDARY,
                    onClick = onOpenAiAssistant,
                    modifier = Modifier.fillMaxWidth(),
                )
            }
        }

        if (session != null) {
            SportyButton(
                text = "Đăng xuất",
                leadingIcon = Icons.AutoMirrored.Rounded.Logout,
                style = SportyButtonStyle.OUTLINE,
                onClick = { appViewModel.logout() },
                modifier = Modifier.fillMaxWidth(),
            )
        }
        Spacer(Modifier.height(16.dp))
    }

    if (showWidgetGuideDialog) {
        SportyDialog(
            title = "Thêm Widget SPORTY vào màn hình chính",
            message = "1. Nhấn giữ vùng trống trên màn hình chính Android.\n2. Chọn \"Tiện ích\" (Widgets) -> tìm SPORTY.\n3. Kéo \"SPORTY • Lịch sắp tới\" ra màn hình chính.\n\nLưu ý: Widget chỉ hiển thị đơn sắp tới hợp lệ, không chứa mã QR hay JWT và tự xóa ngay khi bạn đăng xuất.",
            confirmText = "Đã hiểu",
            onConfirm = { showWidgetGuideDialog = false },
            onDismiss = { showWidgetGuideDialog = false },
        )
    }

    if (showEditSheet && session != null) {
        val u = session!!.user
        EditProfileSheet(
            initialName = u.name,
            initialPhone = u.phone,
            initialEmail = u.email,
            initialSports = u.favoriteSports,
            saving = ui.saving,
            error = ui.error,
            onSave = { name, phone, email, sports ->
                profileViewModel.saveProfile(name, phone, email, sports)
                showEditSheet = false
            },
            onDismiss = { showEditSheet = false },
        )
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun EditProfileSheet(
    initialName: String,
    initialPhone: String,
    initialEmail: String,
    initialSports: List<String>,
    saving: Boolean,
    error: String?,
    onSave: (String, String, String, List<String>) -> Unit,
    onDismiss: () -> Unit,
) {
    var name by remember { mutableStateOf(initialName) }
    var phone by remember { mutableStateOf(initialPhone) }
    var email by remember { mutableStateOf(initialEmail) }
    var sports by remember { mutableStateOf(initialSports.toSet()) }
    val allSports = remember { listOf("Bóng đá", "Cầu lông", "Pickleball", "Tennis", "Bóng rổ") }

    SportyBottomSheet(onDismiss = onDismiss, title = "Cập nhật hồ sơ") {
        if (!error.isNullOrBlank()) {
            Text(error, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
        }
        SportyTextField(value = name, onValueChange = { name = it }, label = "Họ và tên")
        SportyTextField(value = phone, onValueChange = { phone = it }, label = "Số điện thoại")
        SportyTextField(value = email, onValueChange = { email = it }, label = "Email")
        Text("Bộ môn yêu thích", style = MaterialTheme.typography.titleSmall)
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            allSports.forEach { s ->
                FilterChip(
                    selected = s in sports,
                    onClick = { sports = if (s in sports) sports - s else sports + s },
                    label = { Text(s) },
                )
            }
        }
        SportyButton(
            text = "Lưu thay đổi",
            loading = saving,
            onClick = { onSave(name, phone, email, sports.toList()) },
            modifier = Modifier.fillMaxWidth(),
        )
    }
}

@Composable
fun NotificationsScreen(
    appViewModel: AppViewModel,
    profileViewModel: ProfileViewModel,
    onBack: () -> Unit,
) {
    val ui by profileViewModel.uiState.collectAsState()

    LaunchedEffect(Unit) {
        profileViewModel.loadNotifications()
        appViewModel.refreshUnreadNotifications()
    }

    Scaffold(
        containerColor = MaterialTheme.colorScheme.background,
        topBar = {
            SportyTopBar(
                title = "Thông báo",
                onBack = onBack,
                actions = {
                    if (ui.notifications.any { !it.isRead }) {
                        IconButton(onClick = {
                            profileViewModel.markAllRead { appViewModel.refreshUnreadNotifications() }
                        }) {
                            Icon(Icons.Rounded.DoneAll, contentDescription = "Đọc tất cả")
                        }
                    }
                },
            )
        },
    ) { padding ->
        when {
            ui.notificationsLoading && ui.notifications.isEmpty() -> {
                Box(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(padding),
                    contentAlignment = Alignment.Center,
                ) { CircularProgressIndicator() }
            }
            ui.notifications.isEmpty() -> {
                Box(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(padding)
                        .padding(SportySpacing.screenHorizontal),
                ) {
                    SportyEmptyState(
                        icon = Icons.Rounded.Notifications,
                        title = "Chưa có thông báo mới",
                        subtitle = "Khi có xác nhận đặt sân, thanh toán hoặc ưu đãi mới, bạn sẽ nhận thông báo ngay tại đây.",
                    )
                }
            }
            else -> {
                LazyColumn(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(padding),
                    contentPadding = PaddingValues(SportySpacing.screenHorizontal),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    items(ui.notifications, key = { it.id }) { item ->
                        Surface(
                            onClick = {
                                if (!item.isRead) {
                                    profileViewModel.markRead(item.id) { appViewModel.refreshUnreadNotifications() }
                                }
                            },
                            shape = RoundedCornerShape(16.dp),
                            color = if (item.isRead) MaterialTheme.colorScheme.surface else MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.45f),
                            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Text(item.title, style = MaterialTheme.typography.titleSmall, modifier = Modifier.weight(1f))
                                    if (!item.isRead) {
                                        Box(
                                            modifier = Modifier
                                                .size(8.dp)
                                                .background(MaterialTheme.colorScheme.primary, CircleShape),
                                        )
                                    }
                                }
                                Text(item.message, style = MaterialTheme.typography.bodyMedium)
                                Text(
                                    Formatters.relativeTimeAgo(item.createdAt),
                                    style = MaterialTheme.typography.labelSmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun WaitlistTrackingSection(
    watches: List<SlotWatchRecord>,
    checking: Boolean,
    feedback: String?,
    onCheckNow: () -> Unit,
    onClearFeedback: () -> Unit,
    onOpenField: (SlotWatchRecord) -> Unit,
    onRemove: (Long) -> Unit,
    onOpenExplore: () -> Unit,
) {
    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(horizontal = SportySpacing.screenHorizontal),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Surface(
            shape = RoundedCornerShape(14.dp),
            color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.55f),
            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp), modifier = Modifier.weight(1f)) {
                        Icon(Icons.Rounded.NotificationsActive, contentDescription = null, tint = MaterialTheme.colorScheme.primary, modifier = Modifier.size(18.dp))
                        Text("Theo dõi cục bộ trên thiết bị", style = MaterialTheme.typography.titleSmall)
                    }
                    TextButton(onClick = onCheckNow, enabled = !checking) {
                        Text(if (checking) "Đang kiểm tra..." else "Kiểm tra ngay")
                    }
                }
                Text(
                    "Không phải đơn đã đặt, không giữ chỗ trước và kiểm tra nền có thể trễ hoặc bỏ lỡ khoảng trống ngắn.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }

        AnimatedVisibility(visible = !feedback.isNullOrBlank()) {
            Surface(
                shape = RoundedCornerShape(12.dp),
                color = MaterialTheme.colorScheme.primaryContainer,
                modifier = Modifier.fillMaxWidth(),
            ) {
                Row(modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text(feedback.orEmpty(), style = MaterialTheme.typography.bodySmall, modifier = Modifier.weight(1f))
                    TextButton(onClick = onClearFeedback) { Text("Đóng") }
                }
            }
        }

        if (watches.isEmpty()) {
            SportyEmptyState(
                icon = Icons.Rounded.NotificationsActive,
                title = "Chưa có khung giờ nào đang theo dõi",
                subtitle = "Vào chi tiết sân và chạm vào một khung giờ Đã đặt hoặc Đang giữ để bật Báo khi sân trống.",
                actionText = "Tìm sân ngay",
                onAction = onOpenExplore,
            )
        } else {
            LazyColumn(
                modifier = Modifier.fillMaxSize(),
                verticalArrangement = Arrangement.spacedBy(10.dp),
                contentPadding = PaddingValues(bottom = 20.dp),
            ) {
                items(watches, key = { it.id }) { watch ->
                    val statusBadge = when (watch.status) {
                        SlotWatchStatus.WATCHING -> "Đang theo dõi"
                        SlotWatchStatus.AVAILABLE_NOTIFIED -> "Đã mở trống"
                        SlotWatchStatus.EXPIRED -> "Hết hạn"
                    }
                    val badgeBg = when (watch.status) {
                        SlotWatchStatus.AVAILABLE_NOTIFIED -> MaterialTheme.colorScheme.primaryContainer
                        SlotWatchStatus.WATCHING -> MaterialTheme.colorScheme.secondaryContainer
                        SlotWatchStatus.EXPIRED -> MaterialTheme.colorScheme.surfaceVariant
                    }
                    val badgeFg = when (watch.status) {
                        SlotWatchStatus.AVAILABLE_NOTIFIED -> MaterialTheme.colorScheme.onPrimaryContainer
                        SlotWatchStatus.WATCHING -> MaterialTheme.colorScheme.onSecondaryContainer
                        SlotWatchStatus.EXPIRED -> MaterialTheme.colorScheme.onSurfaceVariant
                    }
                    Surface(
                        shape = RoundedCornerShape(16.dp),
                        color = MaterialTheme.colorScheme.surface,
                        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                                Text(watch.fieldName, style = MaterialTheme.typography.titleSmall, modifier = Modifier.weight(1f))
                                SportyStatusBadge(text = statusBadge, containerColor = badgeBg, contentColor = badgeFg)
                            }
                            Text(
                                "${watch.startTime}–${watch.endTime} • ${Formatters.dateDisplay(watch.bookingDate)} (${watch.branchName})",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.primary,
                            )
                            Text(
                                "Kiểm tra gần nhất: ${Formatters.relativeUpdatedLabel(watch.lastCheckedAt)}",
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                SportyButton(
                                    text = if (watch.status == SlotWatchStatus.AVAILABLE_NOTIFIED) "Kiểm tra & Đặt ngay" else "Mở lịch sân",
                                    style = SportyButtonStyle.SECONDARY,
                                    onClick = { onOpenField(watch) },
                                    modifier = Modifier.weight(1f),
                                )
                                SportyButton(
                                    text = "Xóa",
                                    style = SportyButtonStyle.OUTLINE,
                                    onClick = { onRemove(watch.id) },
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}
