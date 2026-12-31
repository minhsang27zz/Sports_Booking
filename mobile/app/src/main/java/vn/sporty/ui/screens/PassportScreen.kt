package vn.sporty.ui.screens

import android.content.Intent
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.CardMembership
import androidx.compose.material.icons.rounded.ContentCopy
import androidx.compose.material.icons.rounded.LocalOffer
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Share
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import vn.sporty.device.ExternalActionsHelper
import vn.sporty.domain.model.LoyaltySummary
import vn.sporty.domain.model.PassportSnapshot
import vn.sporty.domain.model.PersonalVoucherItem
import vn.sporty.domain.model.VoucherFilter
import vn.sporty.domain.util.Formatters
import vn.sporty.ui.components.SportyButton
import vn.sporty.ui.components.SportyButtonStyle
import vn.sporty.ui.components.SportyEmptyState
import vn.sporty.ui.components.SportyErrorState
import vn.sporty.ui.components.SportyStatusBadge
import vn.sporty.ui.components.SportyTopBar
import vn.sporty.ui.theme.SportyColors
import vn.sporty.ui.theme.SportySpacing
import vn.sporty.ui.viewmodel.AppViewModel
import vn.sporty.ui.viewmodel.PassportViewModel

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun PassportScreen(
    appViewModel: AppViewModel,
    passportViewModel: PassportViewModel,
    onBack: () -> Unit,
    onOpenLogin: () -> Unit,
    onUsePromoInBookingFlow: (code: String) -> Unit,
) {
    val ctx = LocalContext.current
    val session by appViewModel.session.collectAsState()
    val ui by passportViewModel.uiState.collectAsState()

    LaunchedEffect(session?.token) {
        if (session != null) {
            passportViewModel.refresh(silent = ui.snapshot != null)
        }
    }

    Scaffold(
        containerColor = MaterialTheme.colorScheme.background,
        topBar = {
            SportyTopBar(
                title = "SPORTY Passport",
                subtitle = "Thẻ thành viên & Ví ưu đãi",
                onBack = onBack,
                actions = {
                    if (session != null) {
                        IconButton(onClick = { passportViewModel.refresh(silent = false) }) {
                            Icon(Icons.Rounded.Refresh, contentDescription = "Làm mới Passport")
                        }
                    }
                },
            )
        },
    ) { padding ->
        if (session == null) {
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(padding)
                    .padding(SportySpacing.screenHorizontal),
            ) {
                SportyEmptyState(
                    icon = Icons.Rounded.CardMembership,
                    title = "Đăng nhập để mở SPORTY Passport",
                    subtitle = "Theo dõi hạng thành viên, điểm tích lũy, tín dụng sân và voucher cá nhân của bạn.",
                    actionText = "Đăng nhập ngay",
                    onAction = onOpenLogin,
                )
            }
            return@Scaffold
        }

        val user = session!!.user
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = SportySpacing.screenHorizontal, vertical = 14.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            if (!ui.notice.isNullOrBlank()) {
                Surface(
                    shape = RoundedCornerShape(12.dp),
                    color = MaterialTheme.colorScheme.primaryContainer,
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(ui.notice!!, style = MaterialTheme.typography.bodySmall, modifier = Modifier.weight(1f))
                        TextButton(onClick = { passportViewModel.showNotice(null) }) { Text("Đóng") }
                    }
                }
            }

            when {
                ui.loading && ui.snapshot == null -> {
                    Box(modifier = Modifier.fillMaxWidth().padding(32.dp), contentAlignment = Alignment.Center) {
                        CircularProgressIndicator()
                    }
                }
                !ui.error.isNullOrBlank() && ui.snapshot == null -> {
                    SportyErrorState(message = ui.error!!, onRetry = { passportViewModel.refresh(false) })
                }
                else -> {
                    val snap = ui.snapshot
                    val loyalty = snap?.loyalty
                    MembershipCardSection(
                        memberName = user.name,
                        tier = loyalty?.tier ?: user.loyaltyTier,
                        points = loyalty?.points ?: user.loyaltyPoints,
                        loyalty = loyalty,
                    )

                    if (snap != null) {
                        PassportBodyContent(
                            snap = snap,
                            selectedFilter = ui.selectedFilter,
                            onSelectFilter = { passportViewModel.selectFilter(it) },
                            onCopyReferral = { code ->
                                ExternalActionsHelper.copyToClipboard(ctx, "SPORTY Referral", code)
                                passportViewModel.showNotice("Đã sao chép mã giới thiệu $code.")
                            },
                            onShareReferral = { code ->
                                val share = Intent(Intent.ACTION_SEND).apply {
                                    type = "text/plain"
                                    putExtra(Intent.EXTRA_TEXT, "Tham gia đặt sân thể thao trên SPORTY và nhập mã giới thiệu của mình: $code")
                                }
                                ctx.startActivity(Intent.createChooser(share, "Chia sẻ mã giới thiệu SPORTY").apply {
                                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                                })
                            },
                            onUseVoucher = { code ->
                                onUsePromoInBookingFlow(code)
                            },
                        )
                    }
                }
            }
            Spacer(Modifier.height(16.dp))
        }
    }
}

@Composable
private fun MembershipCardSection(
    memberName: String,
    tier: String,
    points: Int,
    loyalty: LoyaltySummary?,
) {
    val brush = Brush.linearGradient(
        listOf(SportyColors.DarkBackground, SportyColors.DarkSurfaceElevated, SportyColors.DeepGreen),
    )
    Surface(
        shape = RoundedCornerShape(22.dp),
        color = Color.Transparent,
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(
            modifier = Modifier
                .background(brush)
                .padding(18.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                Text("SPORTY PASSPORT", style = MaterialTheme.typography.labelLarge, color = SportyColors.PrimaryGreen, fontWeight = FontWeight.Bold)
                SportyStatusBadge(
                    text = "HẠNG $tier",
                    containerColor = Color.White.copy(alpha = 0.16f),
                    contentColor = Color.White,
                )
            }
            Text(memberName, style = MaterialTheme.typography.headlineSmall, color = Color.White, fontWeight = FontWeight.Bold)
            Text(
                "$points điểm tích lũy",
                style = MaterialTheme.typography.titleMedium,
                color = Color(0xFFBFEAD3),
            )
            if (loyalty?.nextTier != null && loyalty.nextTierThreshold != null && loyalty.nextTierThreshold > 0) {
                val threshold = loyalty.nextTierThreshold
                val progress = (points.toFloat() / threshold.toFloat()).coerceIn(0f, 1f)
                LinearProgressIndicator(
                    progress = { progress },
                    color = SportyColors.PrimaryGreen,
                    trackColor = Color.White.copy(alpha = 0.2f),
                    modifier = Modifier.fillMaxWidth().height(8.dp),
                )
                val remain = loyalty.pointsToNextTier ?: (threshold - points).coerceAtLeast(0)
                Text(
                    "Còn $remain điểm để lên hạng ${loyalty.nextTier} (mốc $threshold điểm)",
                    style = MaterialTheme.typography.labelMedium,
                    color = Color.White.copy(alpha = 0.9f),
                )
            }
            val benefits = loyalty?.authenticBenefits.orEmpty()
            if (benefits.isNotEmpty()) {
                HorizontalDivider(color = Color.White.copy(alpha = 0.18f))
                benefits.forEach { benefit ->
                    Text("• $benefit", style = MaterialTheme.typography.bodySmall, color = Color.White.copy(alpha = 0.9f))
                }
            }
            Text(
                "Thẻ thành viên chỉ ghi nhận điểm & hạng, không thay thế vé QR check-in sân.",
                style = MaterialTheme.typography.labelSmall,
                color = Color(0xFFA7F3D0),
            )
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun PassportBodyContent(
    snap: PassportSnapshot,
    selectedFilter: VoucherFilter,
    onSelectFilter: (VoucherFilter) -> Unit,
    onCopyReferral: (String) -> Unit,
    onShareReferral: (String) -> Unit,
    onUseVoucher: (String) -> Unit,
) {
    if (!snap.walletAvailable && !snap.walletNotice.isNullOrBlank()) {
        Surface(
            shape = RoundedCornerShape(14.dp),
            color = MaterialTheme.colorScheme.secondaryContainer,
            modifier = Modifier.fillMaxWidth(),
        ) {
            Text(
                snap.walletNotice,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSecondaryContainer,
                modifier = Modifier.padding(12.dp),
            )
        }
    }

    // Monthly challenge if present
    snap.challenge?.takeIf { it.active }?.let { ch ->
        Surface(
            shape = RoundedCornerShape(18.dp),
            color = MaterialTheme.colorScheme.surface,
            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(ch.title, style = MaterialTheme.typography.titleMedium)
                if (ch.currentValue != null && ch.targetValue != null && ch.targetValue > 0) {
                    Text(
                        "${ch.currentValue}/${ch.targetValue} ${ch.unitLabel}",
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.primary,
                    )
                    LinearProgressIndicator(
                        progress = { (ch.currentValue.toFloat() / ch.targetValue.toFloat()).coerceIn(0f, 1f) },
                        modifier = Modifier.fillMaxWidth().height(8.dp),
                    )
                }
                ch.rewardText?.takeIf { it.isNotBlank() }?.let {
                    Text("Phần thưởng: $it", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
        }
    }

    // Referral code card (manual share only)
    val refCode = snap.loyalty?.referralCode.orEmpty()
    if (refCode.isNotBlank()) {
        Surface(
            shape = RoundedCornerShape(18.dp),
            color = MaterialTheme.colorScheme.surface,
            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("Mã giới thiệu bạn bè", style = MaterialTheme.typography.titleMedium)
                Text(
                    refCode,
                    style = MaterialTheme.typography.titleLarge,
                    color = MaterialTheme.colorScheme.primary,
                    fontWeight = FontWeight.Bold,
                )
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    SportyButton(
                        text = "Sao chép",
                        leadingIcon = Icons.Rounded.ContentCopy,
                        style = SportyButtonStyle.SECONDARY,
                        onClick = { onCopyReferral(refCode) },
                        modifier = Modifier.weight(1f),
                    )
                    SportyButton(
                        text = "Chia sẻ",
                        leadingIcon = Icons.Rounded.Share,
                        style = SportyButtonStyle.PRIMARY,
                        onClick = { onShareReferral(refCode) },
                        modifier = Modifier.weight(1f),
                    )
                }
            }
        }
    }

    // Court credits separated cleanly from points and vouchers
    Surface(
        shape = RoundedCornerShape(18.dp),
        color = MaterialTheme.colorScheme.surface,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Text("Tín dụng sân (${snap.credits.size})", style = MaterialTheme.typography.titleMedium)
            if (snap.credits.isEmpty()) {
                Text(
                    "Hiện bạn chưa có tín dụng hoàn sân nào.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            } else {
                snap.credits.forEach { credit ->
                    Surface(
                        shape = RoundedCornerShape(14.dp),
                        color = MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.45f),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                Text(credit.code, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold)
                                Text(Formatters.vnd(credit.creditAmountVnd), style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.primary)
                            }
                            Text(credit.description, style = MaterialTheme.typography.bodySmall)
                            credit.endAt?.let { Text("Hạn dùng: ${Formatters.dateDisplay(it)}", style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
                            SportyButton(
                                text = "Dùng tín dụng khi đặt sân",
                                style = SportyButtonStyle.SECONDARY,
                                onClick = { onUseVoucher(credit.code) },
                                modifier = Modifier.fillMaxWidth(),
                            )
                        }
                    }
                }
            }
        }
    }

    // Personal vouchers with filters
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Text("Voucher cá nhân (${snap.personalVouchers.size})", style = MaterialTheme.typography.titleMedium)
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            VoucherFilter.entries.forEach { filter ->
                val count = snap.personalVouchers.count { it.filterState == filter }
                FilterChip(
                    selected = selectedFilter == filter,
                    onClick = { onSelectFilter(filter) },
                    label = { Text("${filter.label} ($count)") },
                )
            }
        }
        val filtered = snap.personalVouchers.filter { it.filterState == selectedFilter }
        if (filtered.isEmpty()) {
            Text(
                "Không có voucher cá nhân ở mục ${selectedFilter.label.lowercase()}.",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        } else {
            filtered.forEach { v ->
                PersonalVoucherCard(voucher = v, onUse = { onUseVoucher(v.code) })
            }
        }
    }

    // Public promotions cleanly separated
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Text("Ưu đãi công khai đang mở (${snap.publicPromotions.size})", style = MaterialTheme.typography.titleMedium)
        if (snap.publicPromotions.isEmpty()) {
            Text(
                "Hiện chưa có chiến dịch công khai mới.",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        } else {
            snap.publicPromotions.take(8).forEach { promo ->
                Surface(
                    shape = RoundedCornerShape(16.dp),
                    color = MaterialTheme.colorScheme.surface,
                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                            Text(promo.title, style = MaterialTheme.typography.titleSmall, modifier = Modifier.weight(1f))
                            promo.discountPercent?.takeIf { it > 0 }?.let { pct ->
                                SportyStatusBadge(
                                    text = "-$pct%",
                                    containerColor = MaterialTheme.colorScheme.primaryContainer,
                                    contentColor = MaterialTheme.colorScheme.onPrimaryContainer,
                                )
                            }
                        }
                        if (promo.description.isNotBlank()) {
                            Text(promo.description, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                        val conditions = buildList {
                            promo.branchName?.let { add("Chi nhánh: $it") }
                            if (promo.sportTypes.isNotEmpty()) add("Môn: ${promo.sportTypes.joinToString(", ")}")
                            promo.timeWindowLabel?.let { add("Giờ: $it") }
                            promo.maxDiscountVnd?.takeIf { it > 0 }?.let { add("Giảm tối đa ${Formatters.vnd(it)}") }
                            promo.endAt?.let { add("HSD: ${Formatters.dateDisplay(it)}") }
                        }
                        if (conditions.isNotEmpty()) {
                            Text(conditions.joinToString(" • "), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                        SportyButton(
                            text = "Dùng ưu đãi (${promo.code})",
                            leadingIcon = Icons.Rounded.LocalOffer,
                            style = SportyButtonStyle.SECONDARY,
                            onClick = { onUseVoucher(promo.code) },
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }
                }
            }
        }
    }

    // Recent Loyalty Transactions
    val txs = snap.loyalty?.transactions.orEmpty()
    if (txs.isNotEmpty()) {
        Surface(
            shape = RoundedCornerShape(18.dp),
            color = MaterialTheme.colorScheme.surface,
            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("Lịch sử biến động điểm gần đây", style = MaterialTheme.typography.titleMedium)
                txs.take(8).forEach { tx ->
                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(tx.description.ifBlank { tx.reasonType }, style = MaterialTheme.typography.bodySmall)
                            tx.createdAt?.let { Text(Formatters.relativeTimeAgo(it), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
                        }
                        val sign = if (tx.pointsDelta >= 0) "+" else ""
                        Text(
                            "$sign${tx.pointsDelta} điểm",
                            style = MaterialTheme.typography.labelLarge,
                            color = if (tx.pointsDelta >= 0) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.error,
                        )
                    }
                    HorizontalDivider()
                }
            }
        }
    }
}

@Composable
private fun PersonalVoucherCard(
    voucher: PersonalVoucherItem,
    onUse: () -> Unit,
) {
    Surface(
        shape = RoundedCornerShape(16.dp),
        color = MaterialTheme.colorScheme.surface,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                Text(voucher.title, style = MaterialTheme.typography.titleSmall, modifier = Modifier.weight(1f))
                SportyStatusBadge(
                    text = voucher.stateLabel,
                    containerColor = if (voucher.filterState == VoucherFilter.AVAILABLE) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.surfaceVariant,
                    contentColor = if (voucher.filterState == VoucherFilter.AVAILABLE) MaterialTheme.colorScheme.onPrimaryContainer else MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            if (voucher.description.isNotBlank()) {
                Text(voucher.description, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            val meta = buildList {
                voucher.discountPercent?.takeIf { it > 0 }?.let { add("Giảm $it%") }
                voucher.maxDiscountVnd?.takeIf { it > 0 }?.let { add("Tối đa ${Formatters.vnd(it)}") }
                voucher.branchLabel?.let { add("Chi nhánh: $it") }
                if (voucher.sportTypes.isNotEmpty()) add("Môn: ${voucher.sportTypes.joinToString(", ")}")
                voucher.timeWindowLabel?.let { add("Khung giờ: $it") }
                voucher.endAt?.let { add("HSD: ${Formatters.dateDisplay(it)}") }
            }
            if (meta.isNotEmpty()) {
                Text(meta.joinToString(" • "), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            if (voucher.filterState == VoucherFilter.AVAILABLE || voucher.filterState == VoucherFilter.NEEDS_CHECK) {
                SportyButton(
                    text = "Dùng ưu đãi (${voucher.code})",
                    style = SportyButtonStyle.SECONDARY,
                    onClick = onUse,
                    modifier = Modifier.fillMaxWidth(),
                )
            }
        }
    }
}
