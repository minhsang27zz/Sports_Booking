package vn.sporty.ui.screens

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.KeyboardArrowLeft
import androidx.compose.material.icons.automirrored.rounded.KeyboardArrowRight
import androidx.compose.material.icons.rounded.Assessment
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
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import vn.sporty.domain.analytics.WrappedCalculator
import vn.sporty.domain.model.WrappedMetricComparison
import vn.sporty.domain.model.WrappedPeriodType
import vn.sporty.domain.model.WrappedReport
import vn.sporty.domain.model.WrappedSeriesPoint
import vn.sporty.ui.components.SportyButton
import vn.sporty.ui.components.SportyButtonStyle
import vn.sporty.ui.components.SportyEmptyState
import vn.sporty.ui.components.SportyErrorState
import vn.sporty.ui.components.SportyStatusBadge
import vn.sporty.ui.components.SportyTopBar
import vn.sporty.ui.theme.SportyColors
import vn.sporty.ui.theme.SportySpacing
import vn.sporty.ui.viewmodel.AppViewModel
import vn.sporty.ui.viewmodel.WrappedViewModel

@Composable
fun WrappedScreen(
    appViewModel: AppViewModel,
    wrappedViewModel: WrappedViewModel,
    onBack: () -> Unit,
    onOpenLogin: () -> Unit,
    onOpenExplore: () -> Unit,
) {
    val session by appViewModel.session.collectAsState()
    val ui by wrappedViewModel.uiState.collectAsState()

    LaunchedEffect(session?.token) {
        if (session != null) {
            wrappedViewModel.refresh()
        }
    }

    Scaffold(
        containerColor = MaterialTheme.colorScheme.background,
        topBar = {
            SportyTopBar(
                title = "Thống kê của tôi",
                subtitle = "SPORTY Wrapped • Tổng kết theo kỳ",
                onBack = onBack,
                actions = {
                    if (session != null) {
                        IconButton(onClick = { wrappedViewModel.refresh() }) {
                            Icon(Icons.Rounded.Refresh, contentDescription = "Làm mới thống kê")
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
                    icon = Icons.Rounded.Assessment,
                    title = "Đăng nhập để xem SPORTY Wrapped",
                    subtitle = "Hệ thống tổng hợp lượt đặt, giờ đã đặt và tổng chi tiêu hợp lệ của riêng tài khoản bạn.",
                    actionText = "Đăng nhập ngay",
                    onAction = onOpenLogin,
                )
            }
            return@Scaffold
        }

        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = SportySpacing.screenHorizontal, vertical = 14.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            // Period switcher (Month / Year) + Prev / Next controls
            Surface(
                shape = RoundedCornerShape(18.dp),
                color = MaterialTheme.colorScheme.surface,
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        FilterChip(
                            selected = ui.periodType == WrappedPeriodType.MONTH,
                            onClick = { wrappedViewModel.selectPeriodType(WrappedPeriodType.MONTH) },
                            label = { Text("Theo tháng") },
                        )
                        FilterChip(
                            selected = ui.periodType == WrappedPeriodType.YEAR,
                            onClick = { wrappedViewModel.selectPeriodType(WrappedPeriodType.YEAR) },
                            label = { Text("Theo năm") },
                        )
                    }
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        IconButton(
                            onClick = { wrappedViewModel.shiftPeriod(-1) },
                            modifier = Modifier.size(48.dp),
                        ) {
                            Icon(Icons.AutoMirrored.Rounded.KeyboardArrowLeft, contentDescription = "Kỳ trước")
                        }
                        Text(
                            ui.report?.periodLabel ?: "Tháng %02d/%d".format(ui.selectedMonth, ui.selectedYear),
                            style = MaterialTheme.typography.titleMedium,
                            fontWeight = FontWeight.Bold,
                        )
                        IconButton(
                            onClick = { wrappedViewModel.shiftPeriod(1) },
                            modifier = Modifier.size(48.dp),
                        ) {
                            Icon(Icons.AutoMirrored.Rounded.KeyboardArrowRight, contentDescription = "Kỳ sau")
                        }
                    }
                }
            }

            when {
                ui.loading && ui.report == null -> {
                    Box(modifier = Modifier.fillMaxWidth().padding(32.dp), contentAlignment = Alignment.Center) {
                        CircularProgressIndicator()
                    }
                }
                !ui.error.isNullOrBlank() && ui.report == null -> {
                    SportyErrorState(message = ui.error!!, onRetry = { wrappedViewModel.refresh() })
                }
                ui.report != null -> {
                    val report = ui.report!!
                    WrappedReportContent(
                        report = report,
                        hideMoney = ui.shareOptions.hideMoney,
                        hideName = ui.shareOptions.hideName,
                        sharing = ui.sharing,
                        shareError = ui.shareMessage,
                        onToggleHideMoney = { wrappedViewModel.setHideMoney(it) },
                        onToggleHideName = { wrappedViewModel.setHideName(it) },
                        onShare = { wrappedViewModel.shareSummary() },
                        onOpenExplore = onOpenExplore,
                    )
                }
            }
        }
    }
}

@Composable
private fun WrappedReportContent(
    report: WrappedReport,
    hideMoney: Boolean,
    hideName: Boolean,
    sharing: Boolean,
    shareError: String?,
    onToggleHideMoney: (Boolean) -> Unit,
    onToggleHideName: (Boolean) -> Unit,
    onShare: () -> Unit,
    onOpenExplore: () -> Unit,
) {
    if (!report.scope.isComplete) {
        Surface(
            shape = RoundedCornerShape(14.dp),
            color = MaterialTheme.colorScheme.secondaryContainer,
            modifier = Modifier.fillMaxWidth(),
        ) {
            Text(
                "Phạm vi đang thống kê: ${report.scope.loadedCount} đơn đã tải${report.scope.totalReported?.let { " / $it đơn" } ?: ""} (mạng ngoại tuyến hoặc tải chưa hết trang).",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSecondaryContainer,
                modifier = Modifier.padding(12.dp),
            )
        }
    }

    // 4 key KPI metrics with exact definitions
    WrappedKpiRow(
        leftTitle = "Lượt đặt hợp lệ",
        leftComp = report.bookingComparison,
        rightTitle = "Giờ đã đặt",
        rightComp = report.hoursComparison,
    )
    WrappedKpiRow(
        leftTitle = "Lượt đã chơi (check-in)",
        leftComp = report.playedComparison,
        rightTitle = "Giá trị đơn đã thanh toán",
        rightComp = report.paidComparison,
    )

    if (report.bookingCount == 0 && report.paidOrderValueVnd == 0L) {
        SportyEmptyState(
            icon = Icons.Rounded.Assessment,
            title = "Chưa có hoạt động trong ${report.periodLabel}",
            subtitle = "Hãy đặt lịch đầu tiên trong kỳ này hoặc chọn tháng/năm khác để đối chiếu.",
            actionText = "Đặt sân ngay",
            onAction = onOpenExplore,
        )
    }

    // Trend chart with units & TalkBack summary
    WrappedTrendChartCard(
        title = "Xu hướng hoạt động theo ${if (report.periodType == WrappedPeriodType.MONTH) "tuần" else "tháng"}",
        unitLabel = report.trendUnitLabel,
        series = report.trendSeries,
    )

    // Breakdown by sport
    if (report.sportBreakdowns.isNotEmpty()) {
        Surface(
            shape = RoundedCornerShape(18.dp),
            color = MaterialTheme.colorScheme.surface,
            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text("Phân bổ theo bộ môn", style = MaterialTheme.typography.titleMedium)
                val maxMin = (report.sportBreakdowns.maxOfOrNull { it.bookedMinutes } ?: 1).coerceAtLeast(1)
                report.sportBreakdowns.forEach { item ->
                    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                            Text(item.sportName, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium)
                            Text(
                                "${item.bookedHoursDisplay} (${item.bookingCount} lượt)",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.primary,
                            )
                        }
                        LinearProgressIndicator(
                            progress = { (item.bookedMinutes.toFloat() / maxMin.toFloat()).coerceIn(0f, 1f) },
                            modifier = Modifier.fillMaxWidth().height(8.dp),
                        )
                    }
                }
            }
        }
    }

    // Insights & favorites
    Surface(
        shape = RoundedCornerShape(18.dp),
        color = MaterialTheme.colorScheme.surface,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text("Tổng quan thói quen & Diễn giải", style = MaterialTheme.typography.titleMedium)
            report.topSport?.let { Text("• Môn thường đặt: $it", style = MaterialTheme.typography.bodyMedium) }
            report.topBranch?.let { Text("• Chi nhánh quen thuộc: $it", style = MaterialTheme.typography.bodyMedium) }
            report.favoriteHourBucket?.let { Text("• Khung giờ ưu tiên: $it", style = MaterialTheme.typography.bodyMedium) }
            report.insights.forEach { line ->
                Text("• $line", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            HorizontalDivider(modifier = Modifier.padding(vertical = 4.dp))
            Text(report.playedEvidenceNote, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Text(report.paidSpendNote, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }

    // Shareable wrapped card with privacy toggles
    Surface(
        shape = RoundedCornerShape(20.dp),
        color = MaterialTheme.colorScheme.surface,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.primary.copy(alpha = 0.35f)),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("Ảnh tổng kết SPORTY Wrapped", style = MaterialTheme.typography.titleMedium, modifier = Modifier.weight(1f))
                SportyStatusBadge(
                    text = "Ẩn QR & SĐT",
                    containerColor = MaterialTheme.colorScheme.primaryContainer,
                    contentColor = MaterialTheme.colorScheme.onPrimaryContainer,
                )
            }
            Text(
                "Ảnh xuất PNG tỷ lệ 4:5 luôn ẩn mã đơn, mã QR, số điện thoại và địa chỉ cá nhân.",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Surface(
                shape = RoundedCornerShape(14.dp),
                color = SportyColors.DarkBackground,
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text("SPORTY WRAPPED • ${report.periodLabel}", style = MaterialTheme.typography.labelMedium, color = SportyColors.PrimaryGreen)
                    Text(
                        if (hideName) "Tổng kết hoạt động của bạn" else "Hiển thị kèm tên tài khoản trên ảnh",
                        style = MaterialTheme.typography.bodySmall,
                        color = SportyColors.DarkText,
                    )
                    Text(
                        "${report.bookingCount} lượt đặt • ${WrappedCalculator.formatMinutes(report.bookedMinutes)} • ${if (hideMoney) "Chi tiêu: Đã ẩn" else report.paidComparison.currentDisplay}",
                        style = MaterialTheme.typography.bodySmall,
                        color = SportyColors.DarkSecondaryText,
                    )
                }
            }
            Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text("Ẩn số tiền khi chia sẻ", modifier = Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium)
                Switch(checked = hideMoney, onCheckedChange = onToggleHideMoney)
            }
            Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text("Ẩn tên tài khoản trên ảnh", modifier = Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium)
                Switch(checked = hideName, onCheckedChange = onToggleHideName)
            }
            if (!shareError.isNullOrBlank()) {
                Text(shareError, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
            }
            SportyButton(
                text = "Chia sẻ ảnh tổng kết",
                leadingIcon = Icons.Rounded.Share,
                loading = sharing,
                style = SportyButtonStyle.PRIMARY,
                onClick = onShare,
                modifier = Modifier.fillMaxWidth(),
            )
        }
    }
    Spacer(Modifier.height(16.dp))
}

@Composable
private fun WrappedKpiRow(
    leftTitle: String,
    leftComp: WrappedMetricComparison,
    rightTitle: String,
    rightComp: WrappedMetricComparison,
) {
    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        WrappedKpiCard(title = leftTitle, comp = leftComp, modifier = Modifier.weight(1f))
        WrappedKpiCard(title = rightTitle, comp = rightComp, modifier = Modifier.weight(1f))
    }
}

@Composable
private fun WrappedKpiCard(
    title: String,
    comp: WrappedMetricComparison,
    modifier: Modifier = Modifier,
) {
    Surface(
        shape = RoundedCornerShape(16.dp),
        color = MaterialTheme.colorScheme.surface,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        modifier = modifier,
    ) {
        Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(title, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Text(comp.currentDisplay, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold, color = MaterialTheme.colorScheme.primary)
            Text(comp.deltaText, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

@Composable
private fun WrappedTrendChartCard(
    title: String,
    unitLabel: String,
    series: List<WrappedSeriesPoint>,
) {
    val talkBackText = series.joinToString(", ") { "${it.label}: ${it.valueMinutes} $unitLabel (${it.bookingCount} lượt)" }
    val barColor = MaterialTheme.colorScheme.primary
    val trackColor = MaterialTheme.colorScheme.surfaceVariant
    val maxVal = (series.maxOfOrNull { it.valueMinutes } ?: 0).coerceAtLeast(60)

    Surface(
        shape = RoundedCornerShape(18.dp),
        color = MaterialTheme.colorScheme.surface,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        modifier = Modifier
            .fillMaxWidth()
            .semantics(mergeDescendants = true) {
                contentDescription = "$title. Đơn vị: $unitLabel. $talkBackText"
            },
    ) {
        Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                Text(title, style = MaterialTheme.typography.titleMedium, modifier = Modifier.weight(1f))
                Text(unitLabel, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            Canvas(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(120.dp),
            ) {
                val count = series.size.coerceAtLeast(1)
                val slotW = size.width / count.toFloat()
                val barW = (slotW * 0.56f).coerceIn(10f, 38f)
                series.forEachIndexed { idx, pt ->
                    val left = idx * slotW + (slotW - barW) / 2f
                    drawRoundRect(
                        color = trackColor,
                        topLeft = Offset(left, 0f),
                        size = Size(barW, size.height),
                        cornerRadius = CornerRadius(10f, 10f),
                    )
                    val hRatio = (pt.valueMinutes.toFloat() / maxVal.toFloat()).coerceIn(0f, 1f)
                    val barH = (size.height * hRatio).coerceAtLeast(if (pt.valueMinutes > 0) 8f else 0f)
                    if (barH > 0f) {
                        drawRoundRect(
                            color = barColor,
                            topLeft = Offset(left, size.height - barH),
                            size = Size(barW, barH),
                            cornerRadius = CornerRadius(10f, 10f),
                        )
                    }
                }
            }
            Row(modifier = Modifier.fillMaxWidth()) {
                series.forEach { pt ->
                    Column(modifier = Modifier.weight(1f), horizontalAlignment = Alignment.CenterHorizontally) {
                        Text(pt.label, style = MaterialTheme.typography.labelSmall, textAlign = TextAlign.Center)
                        if (series.size <= 6) {
                            Text("${pt.valueMinutes}p", style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                    }
                }
            }
        }
    }
}
