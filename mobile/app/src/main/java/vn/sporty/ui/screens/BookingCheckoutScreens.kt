package vn.sporty.ui.screens

import android.app.Activity
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.BrightnessHigh
import androidx.compose.material.icons.rounded.CalendarMonth
import androidx.compose.material.icons.rounded.CheckCircle
import androidx.compose.material.icons.rounded.ContentCopy
import androidx.compose.material.icons.rounded.Directions
import androidx.compose.material.icons.rounded.Download
import androidx.compose.material.icons.rounded.CardGiftcard
import androidx.compose.material.icons.rounded.LocalOffer
import androidx.compose.material.icons.rounded.Lock
import androidx.compose.material.icons.rounded.Share
import androidx.compose.material3.CircularProgressIndicator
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
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import coil.compose.AsyncImage
import java.time.LocalDate
import kotlinx.coroutines.launch
import vn.sporty.device.ExternalActionsHelper
import vn.sporty.device.QrBitmapGenerator
import vn.sporty.domain.model.PromotionBanner
import vn.sporty.domain.util.Formatters
import vn.sporty.ui.components.BookingStatusBadge
import vn.sporty.ui.components.SportyBottomSheet
import vn.sporty.ui.components.SportyButton
import vn.sporty.ui.components.SportyButtonStyle
import vn.sporty.ui.components.SportyDialog
import vn.sporty.ui.components.SportyErrorState
import vn.sporty.ui.components.SportyStatusBadge
import vn.sporty.ui.components.SportyTextField
import vn.sporty.ui.components.SportyTopBar
import vn.sporty.ui.theme.SportyColors
import vn.sporty.ui.theme.SportySpacing
import vn.sporty.ui.viewmodel.CheckoutFlowViewModel
import vn.sporty.ui.viewmodel.FieldDetailViewModel
import vn.sporty.ui.viewmodel.PaymentAndQrViewModel

@Composable
fun BookingHoldConfirmScreen(
    fieldId: Int,
    date: LocalDate,
    slots: List<String>,
    pendingVoucherCode: String? = null,
    onConsumePendingVoucher: () -> Unit = {},
    fieldDetailViewModel: FieldDetailViewModel,
    checkoutViewModel: CheckoutFlowViewModel,
    onBack: () -> Unit,
    onBookedSuccess: (bookingId: Int, paidImmediately: Boolean) -> Unit,
) {
    val detailState by fieldDetailViewModel.uiState.collectAsState()
    val ui by checkoutViewModel.uiState.collectAsState()
    var showVoucherSheet by remember { mutableStateOf(false) }

    LaunchedEffect(fieldId) {
        if (detailState.field?.id != fieldId) {
            fieldDetailViewModel.loadField(fieldId)
        }
    }

    LaunchedEffect(detailState.field?.id, date, slots) {
        val f = detailState.field?.takeIf { it.id == fieldId } ?: return@LaunchedEffect
        val codeToApply = pendingVoucherCode?.takeIf { it.isNotBlank() }
        checkoutViewModel.startOrRefreshHold(
            field = f,
            date = date,
            slots = slots,
            voucherCode = codeToApply,
            forceNew = codeToApply != null,
        )
        if (codeToApply != null) {
            onConsumePendingVoucher()
        }
    }

    DisposableEffect(Unit) {
        onDispose {
            // Giữ hold nếu người dùng mới chỉ chuyển bước? Khi bấm Back tường minh mới releaseHold.
        }
    }

    Scaffold(
        containerColor = MaterialTheme.colorScheme.background,
        topBar = {
            SportyTopBar(
                title = "Xác nhận & Giữ chỗ",
                subtitle = "Khóa giá tự động khi đang thanh toán",
                onBack = {
                    checkoutViewModel.releaseActiveHold()
                    onBack()
                },
            )
        },
        bottomBar = {
            val f = detailState.field
            if (f != null) {
                val totalPay = ui.holdSession?.lockedPrice
                    ?: detailState.slots.filter { it.startTime in slots }.sumOf { it.effectivePrice }
                Surface(
                    color = MaterialTheme.colorScheme.surface,
                    shadowElevation = 10.dp,
                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                ) {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .navigationBarsPadding()
                            .padding(16.dp),
                        verticalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text("Tổng thanh toán", style = MaterialTheme.typography.titleMedium)
                            Text(
                                Formatters.vnd(totalPay),
                                style = MaterialTheme.typography.headlineSmall,
                                color = MaterialTheme.colorScheme.primary,
                            )
                        }
                        SportyButton(
                            text = "Xác nhận đặt sân & Thanh toán",
                            loading = ui.confirming,
                            enabled = !ui.holding && ui.holdSession != null,
                            onClick = {
                                checkoutViewModel.confirmBooking(f, date, slots) { bid, paidNow ->
                                    onBookedSuccess(bid, paidNow)
                                }
                            },
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }
                }
            }
        },
    ) { padding ->
        val field = detailState.field
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .verticalScroll(rememberScrollState())
                .padding(SportySpacing.screenHorizontal),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            if (ui.holding) {
                Surface(
                    shape = RoundedCornerShape(16.dp),
                    color = MaterialTheme.colorScheme.primaryContainer,
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Row(
                        modifier = Modifier.padding(14.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        CircularProgressIndicator(modifier = Modifier.size(20.dp), strokeWidth = 2.dp)
                        Text("Đang giữ khung giờ và khóa giá cho bạn...", style = MaterialTheme.typography.bodyMedium)
                    }
                }
            } else if (ui.holdSession != null) {
                val hold = ui.holdSession!!
                Surface(
                    shape = RoundedCornerShape(16.dp),
                    color = MaterialTheme.colorScheme.primaryContainer,
                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.primary.copy(alpha = 0.4f)),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Row(
                        modifier = Modifier.padding(14.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        Icon(Icons.Rounded.Lock, contentDescription = null, tint = MaterialTheme.colorScheme.primary)
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                "Đang giữ sân & khóa giá an toàn",
                                style = MaterialTheme.typography.titleSmall,
                                color = MaterialTheme.colorScheme.onPrimaryContainer,
                            )
                            Text(
                                "Giá ${Formatters.vnd(hold.lockedPrice)} được bảo vệ trong ${Formatters.countdown(ui.holdRemainingSec)}",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onPrimaryContainer,
                            )
                        }
                        SportyStatusBadge(
                            text = Formatters.countdown(ui.holdRemainingSec),
                            containerColor = MaterialTheme.colorScheme.primary,
                            contentColor = MaterialTheme.colorScheme.onPrimary,
                        )
                    }
                }
            }

            if (!ui.error.isNullOrBlank()) {
                Surface(
                    shape = RoundedCornerShape(16.dp),
                    color = MaterialTheme.colorScheme.errorContainer,
                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.error.copy(alpha = 0.4f)),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text(
                            ui.error!!,
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onErrorContainer,
                        )
                        if (ui.conflictDetected) {
                            SportyButton(
                                text = "Chọn lại khung giờ khác",
                                style = SportyButtonStyle.SECONDARY,
                                onClick = {
                                    fieldDetailViewModel.reloadSlots(silent = false)
                                    checkoutViewModel.releaseActiveHold()
                                    onBack()
                                },
                            )
                        }
                    }
                }
            }

            if (field != null) {
                Surface(
                    shape = RoundedCornerShape(18.dp),
                    color = MaterialTheme.colorScheme.surface,
                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text(field.name, style = MaterialTheme.typography.titleLarge)
                        Text("${field.sportType} • ${field.branchName}", style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        HorizontalDivider()
                        InfoRow("Ngày chơi", Formatters.dateDisplay(date))
                        InfoRow("Khung giờ", Formatters.slotRangeLabel(slots, slots.firstOrNull().orEmpty(), ""))
                        ui.holdSession?.let { h ->
                            InfoRow("Giá theo khung giờ", Formatters.vnd(h.dynamicTotalPrice))
                            if (h.voucherDiscountAmount > 0) {
                                InfoRow("Giảm giá ưu đãi", "-${Formatters.vnd(h.voucherDiscountAmount)}", highlight = true)
                            }
                            if (h.bonusPerks.isNotEmpty()) {
                                InfoRow("Quà tặng kèm", h.bonusPerks.joinToString(", "), highlight = true)
                            }
                        }
                    }
                }

                // Mã ưu đãi & Bottom Sheet chọn voucher
                Surface(
                    onClick = { showVoucherSheet = true },
                    shape = RoundedCornerShape(18.dp),
                    color = MaterialTheme.colorScheme.surface,
                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Row(
                        modifier = Modifier.padding(16.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        Icon(Icons.Rounded.LocalOffer, contentDescription = null, tint = MaterialTheme.colorScheme.primary)
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                ui.appliedVoucher?.code?.let { "Đang áp dụng mã $it" }
                                    ?: ui.holdSession?.appliedVoucherCode?.let { "Đang áp dụng mã $it" }
                                    ?: "Mã giảm giá & Quà tặng",
                                style = MaterialTheme.typography.titleSmall,
                            )
                            Text(
                                if (ui.availablePromos.isNotEmpty()) "${ui.availablePromos.size} ưu đãi khả dụng • Nhấn để chọn hoặc nhập mã"
                                else "Nhấn để nhập mã khuyến mãi SPORTY",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                        val activeVoucher = ui.appliedVoucher?.code ?: ui.holdSession?.appliedVoucherCode
                        if (!activeVoucher.isNullOrBlank()) {
                            TextButton(onClick = { checkoutViewModel.clearVoucher(field, date, slots) }) { Text("Gỡ mã") }
                        }
                        TextButton(onClick = { showVoucherSheet = true }) { Text("Chọn mã") }
                    }
                }

                SportyTextField(
                    value = ui.notes,
                    onValueChange = { checkoutViewModel.updateNotes(it) },
                    label = "Ghi chú cho sân (tùy chọn)",
                    placeholder = "Ví dụ: Thuê thêm 2 áo bib, nước suối...",
                    singleLine = false,
                    maxLines = 3,
                )
            }
        }

        if (showVoucherSheet && field != null) {
            VoucherPickerSheet(
                promos = ui.availablePromos,
                validating = ui.validatingVoucher,
                appliedCode = ui.holdSession?.appliedVoucherCode ?: ui.appliedVoucher?.code,
                onApplyCode = { code ->
                    checkoutViewModel.applyVoucher(field, date, slots, code)
                    showVoucherSheet = false
                },
                onRemoveCode = {
                    checkoutViewModel.clearVoucher(field, date, slots)
                    showVoucherSheet = false
                },
                onDismiss = { showVoucherSheet = false },
            )
        }
    }
}

@Composable
fun VietQrPaymentScreen(
    bookingId: Int,
    paymentViewModel: PaymentAndQrViewModel,
    onBack: () -> Unit,
    onPaid: (bookingId: Int) -> Unit,
    onCancelled: () -> Unit,
) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    val ui by paymentViewModel.uiState.collectAsState()
    var showCancelConfirm by remember { mutableStateOf(false) }
    var promoCodeInput by remember { mutableStateOf("") }

    LaunchedEffect(bookingId) {
        paymentViewModel.loadBookingPayment(bookingId)
    }

    LaunchedEffect(ui.ticket?.isPaid) {
        if (ui.ticket?.isPaid == true) {
            onPaid(bookingId)
        }
    }

    DisposableEffect(Unit) {
        onDispose { paymentViewModel.clearWatchers() }
    }

    Scaffold(
        containerColor = MaterialTheme.colorScheme.background,
        topBar = {
            SportyTopBar(
                title = "Thanh toán VietQR",
                subtitle = ui.ticket?.bookingCode?.takeIf { it.isNotBlank() } ?: "Đơn #$bookingId",
                onBack = onBack,
            )
        },
    ) { padding ->
        when {
            ui.loading && ui.ticket == null -> {
                Box(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(padding),
                    contentAlignment = Alignment.Center,
                ) {
                    CircularProgressIndicator()
                }
            }
            !ui.error.isNullOrBlank() && ui.ticket == null -> {
                Box(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(padding)
                        .padding(16.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    SportyErrorState(
                        message = ui.error!!,
                        onRetry = { paymentViewModel.loadBookingPayment(bookingId) },
                    )
                }
            }
            ui.ticket != null -> {
                val ticket = ui.ticket!!
                val qr = ui.vietQr
                val amount = qr?.amount?.takeIf { it > 0 } ?: ticket.totalPrice
                val code = qr?.bookingCode?.ifBlank { ticket.bookingCode } ?: ticket.bookingCode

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
                        shape = RoundedCornerShape(18.dp),
                        color = MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.7f),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Row(
                            modifier = Modifier.padding(14.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Column(modifier = Modifier.weight(1f)) {
                                Text("Đang chờ chuyển khoản VietQR", style = MaterialTheme.typography.titleSmall)
                                Text(
                                    "Tự động đối soát & đồng bộ hai chiều với Web",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                            SportyStatusBadge(
                                text = Formatters.countdown(ui.remainingSec),
                                containerColor = MaterialTheme.colorScheme.primary,
                                contentColor = MaterialTheme.colorScheme.onPrimary,
                            )
                        }
                    }

                    AnimatedVisibility(visible = !ui.actionMessage.isNullOrBlank()) {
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
                                Text(ui.actionMessage.orEmpty(), style = MaterialTheme.typography.bodySmall, modifier = Modifier.weight(1f))
                                TextButton(onClick = { paymentViewModel.setActionMessage(null) }) { Text("Đóng") }
                            }
                        }
                    }

                    if (!ui.error.isNullOrBlank()) {
                        Surface(
                            shape = RoundedCornerShape(12.dp),
                            color = MaterialTheme.colorScheme.errorContainer,
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Text(
                                ui.error!!,
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onErrorContainer,
                                modifier = Modifier.padding(12.dp),
                            )
                        }
                    }

                    // Thẻ QR VietQR Napas 24/7
                    Surface(
                        shape = RoundedCornerShape(22.dp),
                        color = MaterialTheme.colorScheme.surface,
                        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Column(
                            modifier = Modifier.padding(18.dp),
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            Text(ticket.fieldName, style = MaterialTheme.typography.titleMedium)
                            Text(
                                "${Formatters.dateDisplay(ticket.date)} • ${Formatters.slotRangeLabel(ticket.slots, ticket.startTime, ticket.endTime)}",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )

                            if (!qr?.qrUrl.isNullOrBlank()) {
                                Surface(
                                    shape = RoundedCornerShape(18.dp),
                                    color = Color.White,
                                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                                ) {
                                    AsyncImage(
                                        model = qr!!.qrUrl,
                                        contentDescription = "Mã thanh toán VietQR",
                                        contentScale = ContentScale.Fit,
                                        modifier = Modifier
                                            .size(238.dp)
                                            .padding(10.dp),
                                    )
                                }

                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                                ) {
                                    SportyButton(
                                        text = "Lưu ảnh QR",
                                        leadingIcon = Icons.Rounded.Download,
                                        style = SportyButtonStyle.SECONDARY,
                                        onClick = {
                                            scope.launch {
                                                val res = ExternalActionsHelper.saveQrToGallery(ctx, qr.qrUrl, "SPORTY_${code}")
                                                paymentViewModel.setActionMessage(
                                                    res.getOrElse { it.message ?: "Không lưu được ảnh." },
                                                )
                                            }
                                        },
                                        modifier = Modifier.weight(1f),
                                    )
                                    SportyButton(
                                        text = "Chia sẻ QR",
                                        leadingIcon = Icons.Rounded.Share,
                                        style = SportyButtonStyle.OUTLINE,
                                        onClick = {
                                            scope.launch {
                                                ExternalActionsHelper.shareQrImage(
                                                    ctx,
                                                    qr.qrUrl,
                                                    "Thanh toán SPORTY mã $code số tiền ${Formatters.vnd(amount)}",
                                                )
                                            }
                                        },
                                        modifier = Modifier.weight(1f),
                                    )
                                }
                            } else {
                                Text(
                                    "Chưa tải được ảnh VietQR. Vui lòng chuyển khoản thủ công theo thông tin bên dưới.",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    textAlign = TextAlign.Center,
                                )
                            }

                            HorizontalDivider()
                            CopyableBankRow(
                                label = "Ngân hàng",
                                value = qr?.bank ?: "Theo cấu hình VietQR",
                                onCopy = null,
                            )
                            CopyableBankRow(
                                label = "Số tài khoản",
                                value = qr?.accountNo ?: "—",
                                onCopy = qr?.accountNo?.takeIf { it.isNotBlank() }?.let { acc ->
                                    {
                                        ExternalActionsHelper.copyToClipboard(ctx, "Số tài khoản", acc)
                                        paymentViewModel.setActionMessage("Đã sao chép số tài khoản.")
                                    }
                                },
                            )
                            if (!qr?.accountName.isNullOrBlank()) {
                                CopyableBankRow(label = "Chủ tài khoản", value = qr!!.accountName, onCopy = null)
                            }
                            CopyableBankRow(
                                label = "Số tiền",
                                value = Formatters.vnd(amount),
                                highlight = true,
                                onCopy = {
                                    ExternalActionsHelper.copyToClipboard(ctx, "Số tiền", amount.toString())
                                    paymentViewModel.setActionMessage("Đã sao chép số tiền thanh toán.")
                                },
                            )
                            CopyableBankRow(
                                label = "Nội dung CK",
                                value = code,
                                highlight = true,
                                onCopy = {
                                    ExternalActionsHelper.copyToClipboard(ctx, "Nội dung CK", code)
                                    paymentViewModel.setActionMessage("Đã sao chép nội dung chuyển khoản.")
                                },
                            )
                        }
                    }

                    // Áp dụng / gỡ mã giảm giá tại bước thanh toán nếu chưa thanh toán
                    if (ticket.isPendingPayment) {
                        Surface(
                            shape = RoundedCornerShape(18.dp),
                            color = MaterialTheme.colorScheme.surface,
                            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                Text("Mã khuyến mãi", style = MaterialTheme.typography.titleSmall)
                                if (!ticket.appliedVoucherCode.isNullOrBlank()) {
                                    Row(
                                        modifier = Modifier.fillMaxWidth(),
                                        horizontalArrangement = Arrangement.SpaceBetween,
                                        verticalAlignment = Alignment.CenterVertically,
                                    ) {
                                        Text(
                                            "Đang dùng mã ${ticket.appliedVoucherCode} (-${Formatters.vnd(ticket.discountAmount)})",
                                            style = MaterialTheme.typography.bodyMedium,
                                            color = MaterialTheme.colorScheme.primary,
                                        )
                                        TextButton(
                                            enabled = !ui.applyingPromo,
                                            onClick = { paymentViewModel.removeVoucher() },
                                        ) { Text("Gỡ mã") }
                                    }
                                } else {
                                    Row(
                                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                    ) {
                                        SportyTextField(
                                            value = promoCodeInput,
                                            onValueChange = { promoCodeInput = it.uppercase() },
                                            label = "Nhập mã ưu đãi",
                                            modifier = Modifier.weight(1f),
                                        )
                                        SportyButton(
                                            text = "Áp dụng",
                                            loading = ui.applyingPromo,
                                            onClick = { paymentViewModel.applyVoucher(promoCodeInput) },
                                        )
                                    }
                                }
                            }
                        }

                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            SportyButton(
                                text = "Hủy đơn",
                                style = SportyButtonStyle.DANGER,
                                loading = ui.canceling,
                                onClick = { showCancelConfirm = true },
                                modifier = Modifier.weight(1f),
                            )
                            SportyButton(
                                text = "Kiểm tra đã chuyển",
                                style = SportyButtonStyle.PRIMARY,
                                onClick = { paymentViewModel.syncStatusOnly() },
                                modifier = Modifier.weight(1f),
                            )
                        }
                    }
                }
            }
        }
    }

    if (showCancelConfirm) {
        SportyDialog(
            title = "Xác nhận hủy đơn",
            message = "Khung giờ sẽ được mở khóa ngay cho người chơi khác đặt lại. Bạn chắc chắn muốn hủy đơn này?",
            confirmText = "Xác nhận hủy",
            isDanger = true,
            onConfirm = {
                showCancelConfirm = false
                paymentViewModel.cancelBooking(onCancelled)
            },
            onDismiss = { showCancelConfirm = false },
        )
    }
}

@Composable
fun CheckInTicketScreen(
    bookingId: Int,
    justPaid: Boolean,
    paymentViewModel: PaymentAndQrViewModel,
    onBack: () -> Unit,
) {
    val ctx = LocalContext.current
    val activity = ctx as? Activity
    val ui by paymentViewModel.uiState.collectAsState()
    var brightScreen by remember { mutableStateOf(false) }

    val celebScale = remember { Animatable(if (justPaid) 0.72f else 1f) }
    LaunchedEffect(justPaid) {
        if (justPaid) {
            celebScale.animateTo(1f, animationSpec = tween(320))
        }
    }

    LaunchedEffect(bookingId) {
        paymentViewModel.loadCheckInQr(bookingId)
    }

    DisposableEffect(brightScreen) {
        val window = activity?.window
        val prev = window?.attributes?.screenBrightness
        if (window != null && brightScreen) {
            val lp = window.attributes
            lp.screenBrightness = 1f
            window.attributes = lp
        }
        onDispose {
            if (window != null && prev != null && brightScreen) {
                val lp = window.attributes
                lp.screenBrightness = prev
                window.attributes = lp
            }
        }
    }

    Scaffold(
        containerColor = MaterialTheme.colorScheme.background,
        topBar = {
            SportyTopBar(
                title = "Vé QR Check-in",
                subtitle = ui.ticket?.bookingCode ?: "Đơn #$bookingId",
                onBack = onBack,
            )
        },
    ) { padding ->
        when {
            ui.loading && ui.checkInQr == null -> {
                Box(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(padding),
                    contentAlignment = Alignment.Center,
                ) {
                    CircularProgressIndicator()
                }
            }
            !ui.error.isNullOrBlank() && ui.checkInQr == null -> {
                Box(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(padding)
                        .padding(16.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    SportyErrorState(
                        message = ui.error!!,
                        onRetry = { paymentViewModel.loadCheckInQr(bookingId) },
                    )
                }
            }
            else -> {
                val qr = ui.checkInQr
                val ticket = ui.ticket
                val qrContent = qr?.qrPayload.orEmpty().ifBlank {
                    qr?.token?.let { "SPORTY-CHECKIN:$it" }.orEmpty()
                }
                val qrBitmap = remember(qrContent) {
                    QrBitmapGenerator.createQrBitmap(qrContent, 620)
                }

                Column(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(padding)
                        .navigationBarsPadding()
                        .verticalScroll(rememberScrollState())
                        .padding(SportySpacing.screenHorizontal),
                    verticalArrangement = Arrangement.spacedBy(14.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    if (justPaid) {
                        Surface(
                            modifier = Modifier
                                .fillMaxWidth()
                                .scale(celebScale.value),
                            shape = RoundedCornerShape(18.dp),
                            color = MaterialTheme.colorScheme.primaryContainer,
                        ) {
                            Row(
                                modifier = Modifier.padding(14.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                            ) {
                                Icon(Icons.Rounded.CheckCircle, contentDescription = null, tint = MaterialTheme.colorScheme.primary, modifier = Modifier.size(30.dp))
                                Column {
                                    Text("Thanh toán thành công!", style = MaterialTheme.typography.titleMedium)
                                    Text(
                                        "Vé QR check-in đã sẵn sàng. Hãy xuất trình mã này tại quầy lễ tân khi đến sân.",
                                        style = MaterialTheme.typography.bodySmall,
                                    )
                                }
                            }
                        }
                    }

                    Surface(
                        shape = RoundedCornerShape(24.dp),
                        color = MaterialTheme.colorScheme.surface,
                        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Column(
                            modifier = Modifier.padding(18.dp),
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            ticket?.let { BookingStatusBadge(it) }
                            Text(
                                ticket?.fieldName ?: qr?.fieldName.orEmpty(),
                                style = MaterialTheme.typography.titleLarge,
                                textAlign = TextAlign.Center,
                            )
                            Text(
                                listOfNotNull(
                                    ticket?.date?.let { Formatters.dateDisplay(it) } ?: qr?.date,
                                    ticket?.let { Formatters.slotRangeLabel(it.slots, it.startTime, it.endTime) } ?: qr?.time,
                                ).filter { it.isNotBlank() }.joinToString(" • "),
                                style = MaterialTheme.typography.bodyMedium,
                                color = MaterialTheme.colorScheme.primary,
                            )

                            if (qrBitmap != null) {
                                Surface(
                                    shape = RoundedCornerShape(20.dp),
                                    color = Color.White,
                                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                                ) {
                                    Image(
                                        bitmap = qrBitmap.asImageBitmap(),
                                        contentDescription = "Mã QR Check-in SPORTY",
                                        modifier = Modifier
                                            .size(240.dp)
                                            .padding(12.dp),
                                    )
                                }
                            }

                            if (!qr?.token.isNullOrBlank()) {
                                Surface(
                                    shape = RoundedCornerShape(12.dp),
                                    color = MaterialTheme.colorScheme.surfaceVariant,
                                ) {
                                    Text(
                                        qr!!.token,
                                        style = MaterialTheme.typography.labelLarge,
                                        modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
                                    )
                                }
                            }

                            val checkedIn = qr?.isUsed == true || ticket?.isCheckedIn == true
                            SportyStatusBadge(
                                text = if (checkedIn) "Đã điểm danh vào sân" else "Chưa sử dụng • Dùng 1 lần",
                                containerColor = if (checkedIn) SportyColors.EmeraldSoft else MaterialTheme.colorScheme.primaryContainer,
                                contentColor = if (checkedIn) SportyColors.DeepGreen else MaterialTheme.colorScheme.onPrimaryContainer,
                            )

                            val perks = (qr?.bonusPerks ?: emptyList()).ifEmpty { ticket?.bonusPerks ?: emptyList() }
                            if (perks.isNotEmpty()) {
                                Surface(
                                    shape = RoundedCornerShape(14.dp),
                                    color = SportyColors.WarningContainerLight,
                                    modifier = Modifier.fillMaxWidth(),
                                ) {
                                    Row(
                                        modifier = Modifier.padding(12.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                                    ) {
                                        Icon(Icons.Rounded.CardGiftcard, contentDescription = null, tint = Color(0xFF92400E))
                                        Text(
                                            "Quà tặng chiến dịch: ${perks.joinToString(", ")}",
                                            style = MaterialTheme.typography.bodySmall,
                                            color = Color(0xFF78350F),
                                        )
                                    }
                                }
                            }

                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Icon(Icons.Rounded.BrightnessHigh, contentDescription = null, tint = MaterialTheme.colorScheme.primary)
                                Spacer(Modifier.width(8.dp))
                                Text("Tăng độ sáng màn hình khi quét", modifier = Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium)
                                Switch(checked = brightScreen, onCheckedChange = { brightScreen = it })
                            }
                        }
                    }

                    ticket?.let { t ->
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            SportyButton(
                                text = "Thêm vào Lịch",
                                leadingIcon = Icons.Rounded.CalendarMonth,
                                style = SportyButtonStyle.SECONDARY,
                                onClick = { ExternalActionsHelper.addBookingToCalendar(ctx, t) },
                                modifier = Modifier.weight(1f),
                            )
                            SportyButton(
                                text = "Chỉ đường",
                                leadingIcon = Icons.Rounded.Directions,
                                style = SportyButtonStyle.OUTLINE,
                                onClick = {
                                    ExternalActionsHelper.openDirections(
                                        ctx,
                                        t.branchLat,
                                        t.branchLng,
                                        listOf(t.branchName, t.branchAddress).filter { it.isNotBlank() }.joinToString(" - "),
                                    )
                                },
                                modifier = Modifier.weight(1f),
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun InfoRow(label: String, value: String, highlight: Boolean = false) {
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(label, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Text(
            value,
            style = MaterialTheme.typography.bodyMedium,
            fontWeight = if (highlight) FontWeight.Bold else FontWeight.SemiBold,
            color = if (highlight) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface,
        )
    }
}

@Composable
private fun CopyableBankRow(
    label: String,
    value: String,
    highlight: Boolean = false,
    onCopy: (() -> Unit)?,
) {
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(label, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(
                value,
                style = MaterialTheme.typography.bodyMedium,
                fontWeight = if (highlight) FontWeight.Bold else FontWeight.SemiBold,
                color = if (highlight) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface,
            )
            if (onCopy != null) {
                IconButton(onClick = onCopy, modifier = Modifier.size(34.dp)) {
                    Icon(Icons.Rounded.ContentCopy, contentDescription = "Sao chép $label", modifier = Modifier.size(16.dp))
                }
            }
        }
    }
}

@Composable
private fun VoucherPickerSheet(
    promos: List<PromotionBanner>,
    validating: Boolean,
    appliedCode: String?,
    onApplyCode: (String) -> Unit,
    onRemoveCode: () -> Unit,
    onDismiss: () -> Unit,
) {
    var inputCode by remember { mutableStateOf(appliedCode.orEmpty()) }
    SportyBottomSheet(onDismiss = onDismiss, title = "Mã giảm giá SPORTY") {
        Row(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            SportyTextField(
                value = inputCode,
                onValueChange = { inputCode = it.uppercase() },
                label = "Nhập mã ưu đãi",
                modifier = Modifier.weight(1f),
            )
            SportyButton(
                text = "Áp dụng",
                loading = validating,
                onClick = { onApplyCode(inputCode) },
            )
        }
        if (!appliedCode.isNullOrBlank()) {
            SportyButton(
                text = "Gỡ mã $appliedCode",
                style = SportyButtonStyle.OUTLINE,
                onClick = onRemoveCode,
                modifier = Modifier.fillMaxWidth(),
            )
        }
        if (promos.isNotEmpty()) {
            Text("Ưu đãi đang hoạt động:", style = MaterialTheme.typography.titleSmall)
            promos.forEach { p ->
                val code = p.voucherCode ?: return@forEach
                Surface(
                    onClick = { onApplyCode(code) },
                    shape = RoundedCornerShape(14.dp),
                    color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.55f),
                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Row(
                        modifier = Modifier.padding(12.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(code, style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.primary)
                            Text(p.title, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                        if (p.discountPercent > 0) {
                            SportyStatusBadge(
                                text = "-${p.discountPercent}%",
                                containerColor = MaterialTheme.colorScheme.primaryContainer,
                                contentColor = MaterialTheme.colorScheme.onPrimaryContainer,
                            )
                        }
                    }
                }
            }
        }
    }
}
