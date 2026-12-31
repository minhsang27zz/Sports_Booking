package vn.sporty.ui.components

import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.rounded.CalendarMonth
import androidx.compose.material.icons.rounded.CheckCircle
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.Directions
import androidx.compose.material.icons.rounded.ErrorOutline
import androidx.compose.material.icons.rounded.Explore
import androidx.compose.material.icons.rounded.Favorite
import androidx.compose.material.icons.rounded.FavoriteBorder
import androidx.compose.material.icons.rounded.Home
import androidx.compose.material.icons.rounded.LocalOffer
import androidx.compose.material.icons.rounded.LocationOn
import androidx.compose.material.icons.rounded.Mic
import androidx.compose.material.icons.rounded.Person
import androidx.compose.material.icons.rounded.QrCode2
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material.icons.rounded.SportsBasketball
import androidx.compose.material.icons.rounded.SportsSoccer
import androidx.compose.material.icons.rounded.SportsTennis
import androidx.compose.material.icons.rounded.Star
import androidx.compose.material.icons.rounded.Tune
import androidx.compose.material.icons.rounded.Visibility
import androidx.compose.material.icons.rounded.VisibilityOff
import androidx.compose.material.icons.rounded.WifiOff
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Badge
import androidx.compose.material3.BadgedBox
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationBarItemDefaults
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import coil.compose.AsyncImage
import kotlinx.coroutines.delay
import vn.sporty.R
import vn.sporty.domain.model.BookingStatusGroup
import vn.sporty.domain.model.BookingTicket
import vn.sporty.domain.model.PromotionBanner
import vn.sporty.domain.model.SportCategory
import vn.sporty.domain.model.SportField
import vn.sporty.domain.util.Formatters
import vn.sporty.ui.theme.SportyColors
import vn.sporty.ui.theme.SportySpacing

fun sportDrawableForCategory(category: SportCategory): Int = when (category) {
    SportCategory.FOOTBALL -> R.drawable.soccer_bg
    SportCategory.BADMINTON -> R.drawable.badminton_bg
    SportCategory.PICKLEBALL -> R.drawable.pickleball_bg
    SportCategory.TENNIS -> R.drawable.tennis_bg
    SportCategory.BASKETBALL -> R.drawable.basketball_bg
    SportCategory.ALL -> R.drawable.soccer_bg
}

@Composable
fun SportCategoryIcon(
    category: SportCategory,
    tint: Color,
    modifier: Modifier = Modifier,
) {
    when (category) {
        SportCategory.FOOTBALL -> Icon(Icons.Rounded.SportsSoccer, contentDescription = category.label, tint = tint, modifier = modifier)
        SportCategory.TENNIS -> Icon(Icons.Rounded.SportsTennis, contentDescription = category.label, tint = tint, modifier = modifier)
        SportCategory.BASKETBALL -> Icon(Icons.Rounded.SportsBasketball, contentDescription = category.label, tint = tint, modifier = modifier)
        SportCategory.BADMINTON -> Icon(painterResource(R.drawable.ic_sport_badminton), contentDescription = category.label, tint = tint, modifier = modifier)
        SportCategory.PICKLEBALL -> Icon(painterResource(R.drawable.ic_sport_pickleball), contentDescription = category.label, tint = tint, modifier = modifier)
        SportCategory.ALL -> Icon(Icons.Rounded.SportsSoccer, contentDescription = category.label, tint = tint, modifier = modifier)
    }
}

@Composable
fun SportyFieldImage(
    imageUrl: String?,
    category: SportCategory,
    contentDescription: String,
    modifier: Modifier = Modifier,
) {
    val fallbackRes = sportDrawableForCategory(category)
    if (imageUrl.isNullOrBlank()) {
        Image(
            painter = painterResource(fallbackRes),
            contentDescription = contentDescription,
            contentScale = ContentScale.Crop,
            modifier = modifier,
        )
    } else {
        AsyncImage(
            model = imageUrl,
            contentDescription = contentDescription,
            placeholder = painterResource(fallbackRes),
            error = painterResource(fallbackRes),
            contentScale = ContentScale.Crop,
            modifier = modifier,
        )
    }
}

enum class SportyButtonStyle {
    PRIMARY,
    SECONDARY,
    OUTLINE,
    DANGER,
}

@Composable
fun SportyButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    style: SportyButtonStyle = SportyButtonStyle.PRIMARY,
    enabled: Boolean = true,
    loading: Boolean = false,
    leadingIcon: ImageVector? = null,
) {
    val shape = RoundedCornerShape(SportySpacing.buttonRadius)
    val btnModifier = modifier.heightIn(min = 50.dp)
    val content: @Composable RowScope.() -> Unit = {
        if (loading) {
            CircularProgressIndicator(
                modifier = Modifier.size(18.dp),
                strokeWidth = 2.dp,
                color = if (style == SportyButtonStyle.PRIMARY || style == SportyButtonStyle.DANGER) {
                    MaterialTheme.colorScheme.onPrimary
                } else {
                    MaterialTheme.colorScheme.primary
                },
            )
            Spacer(Modifier.width(8.dp))
        } else if (leadingIcon != null) {
            Icon(leadingIcon, contentDescription = null, modifier = Modifier.size(18.dp))
            Spacer(Modifier.width(8.dp))
        }
        Text(text, style = MaterialTheme.typography.labelLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
    when (style) {
        SportyButtonStyle.PRIMARY -> Button(
            onClick = onClick,
            enabled = enabled && !loading,
            shape = shape,
            modifier = btnModifier,
            colors = ButtonDefaults.buttonColors(
                containerColor = MaterialTheme.colorScheme.primary,
                contentColor = MaterialTheme.colorScheme.onPrimary,
            ),
            content = content,
        )
        SportyButtonStyle.SECONDARY -> FilledTonalButton(
            onClick = onClick,
            enabled = enabled && !loading,
            shape = shape,
            modifier = btnModifier,
            content = content,
        )
        SportyButtonStyle.OUTLINE -> OutlinedButton(
            onClick = onClick,
            enabled = enabled && !loading,
            shape = shape,
            modifier = btnModifier,
            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outline),
            content = content,
        )
        SportyButtonStyle.DANGER -> Button(
            onClick = onClick,
            enabled = enabled && !loading,
            shape = shape,
            modifier = btnModifier,
            colors = ButtonDefaults.buttonColors(
                containerColor = MaterialTheme.colorScheme.error,
                contentColor = MaterialTheme.colorScheme.onError,
            ),
            content = content,
        )
    }
}

@Composable
fun SportyTextField(
    value: String,
    onValueChange: (String) -> Unit,
    label: String,
    modifier: Modifier = Modifier,
    placeholder: String? = null,
    leadingIcon: ImageVector? = null,
    isPassword: Boolean = false,
    keyboardType: KeyboardType = KeyboardType.Text,
    imeAction: ImeAction = ImeAction.Done,
    onImeAction: (() -> Unit)? = null,
    singleLine: Boolean = true,
    maxLines: Int = if (singleLine) 1 else 4,
    isError: Boolean = false,
    supportingText: String? = null,
) {
    var passwordVisible by remember { mutableStateOf(false) }
    OutlinedTextField(
        value = value,
        onValueChange = onValueChange,
        modifier = modifier.fillMaxWidth(),
        label = { Text(label) },
        placeholder = placeholder?.let { { Text(it) } },
        leadingIcon = leadingIcon?.let { { Icon(it, contentDescription = null) } },
        trailingIcon = if (isPassword) {
            {
                IconButton(onClick = { passwordVisible = !passwordVisible }) {
                    Icon(
                        if (passwordVisible) Icons.Rounded.VisibilityOff else Icons.Rounded.Visibility,
                        contentDescription = "Ẩn/Hiện mật khẩu",
                    )
                }
            }
        } else if (value.isNotEmpty() && singleLine) {
            {
                IconButton(onClick = { onValueChange("") }) {
                    Icon(Icons.Rounded.Close, contentDescription = "Xóa", modifier = Modifier.size(18.dp))
                }
            }
        } else null,
        visualTransformation = if (isPassword && !passwordVisible) PasswordVisualTransformation() else VisualTransformation.None,
        keyboardOptions = KeyboardOptions(keyboardType = keyboardType, imeAction = imeAction),
        keyboardActions = KeyboardActions(
            onDone = { onImeAction?.invoke() },
            onSearch = { onImeAction?.invoke() },
        ),
        singleLine = singleLine,
        maxLines = maxLines,
        isError = isError,
        supportingText = supportingText?.let { { Text(it) } },
        shape = RoundedCornerShape(16.dp),
        colors = OutlinedTextFieldDefaults.colors(
            focusedBorderColor = MaterialTheme.colorScheme.primary,
            unfocusedBorderColor = MaterialTheme.colorScheme.outline,
        ),
    )
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SportyTopBar(
    title: String,
    subtitle: String? = null,
    onBack: (() -> Unit)? = null,
    actions: @Composable RowScope.() -> Unit = {},
) {
    TopAppBar(
        title = {
            Column {
                Text(
                    title,
                    style = MaterialTheme.typography.titleLarge,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                if (!subtitle.isNullOrBlank()) {
                    Text(
                        subtitle,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
        },
        navigationIcon = {
            if (onBack != null) {
                IconButton(onClick = onBack, modifier = Modifier.size(48.dp)) {
                    Icon(Icons.AutoMirrored.Rounded.ArrowBack, contentDescription = "Quay lại")
                }
            }
        },
        actions = actions,
        colors = TopAppBarDefaults.topAppBarColors(
            containerColor = MaterialTheme.colorScheme.background,
            titleContentColor = MaterialTheme.colorScheme.onBackground,
        ),
    )
}

data class BottomNavDestination(
    val route: String,
    val label: String,
    val icon: ImageVector,
    val badgeCount: Int = 0,
)

@Composable
fun SportyBottomNavigation(
    currentRoute: String?,
    upcomingCount: Int,
    onSelectRoute: (String) -> Unit,
) {
    val destinations = remember(upcomingCount) {
        listOf(
            BottomNavDestination("home", "Trang chủ", Icons.Rounded.Home),
            BottomNavDestination("explore", "Khám phá", Icons.Rounded.Explore),
            BottomNavDestination("bookings", "Lịch đặt", Icons.Rounded.CalendarMonth, upcomingCount),
            BottomNavDestination("favorites", "Yêu thích", Icons.Rounded.Favorite),
            BottomNavDestination("profile", "Cá nhân", Icons.Rounded.Person),
        )
    }

    NavigationBar(
        modifier = Modifier.navigationBarsPadding(),
        containerColor = MaterialTheme.colorScheme.surface,
        tonalElevation = 4.dp,
    ) {
        destinations.forEach { dest ->
            val selected = currentRoute == dest.route
            val scale by animateFloatAsState(
                targetValue = if (selected) 1.08f else 1f,
                animationSpec = tween(200),
                label = "nav-scale",
            )
            NavigationBarItem(
                selected = selected,
                onClick = { onSelectRoute(dest.route) },
                icon = {
                    val iconContent: @Composable () -> Unit = {
                        Icon(
                            dest.icon,
                            contentDescription = dest.label,
                            modifier = Modifier.scale(scale),
                        )
                    }
                    if (dest.badgeCount > 0) {
                        BadgedBox(
                            badge = {
                                Badge {
                                    Text(if (dest.badgeCount > 9) "9+" else dest.badgeCount.toString())
                                }
                            },
                        ) { iconContent() }
                    } else {
                        iconContent()
                    }
                },
                label = {
                    Text(
                        dest.label,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        style = MaterialTheme.typography.labelSmall,
                    )
                },
                colors = NavigationBarItemDefaults.colors(
                    selectedIconColor = MaterialTheme.colorScheme.primary,
                    selectedTextColor = MaterialTheme.colorScheme.primary,
                    indicatorColor = MaterialTheme.colorScheme.primaryContainer,
                    unselectedIconColor = MaterialTheme.colorScheme.onSurfaceVariant,
                    unselectedTextColor = MaterialTheme.colorScheme.onSurfaceVariant,
                ),
            )
        }
    }
}

@Composable
fun SportySearchBar(
    query: String,
    onQueryChange: (String) -> Unit,
    onSubmit: () -> Unit,
    onVoiceClick: () -> Unit,
    onFilterClick: (() -> Unit)? = null,
    placeholder: String = "Tìm sân, môn thể thao, chi nhánh...",
    modifier: Modifier = Modifier,
) {
    Surface(
        modifier = modifier.fillMaxWidth(),
        shape = RoundedCornerShape(18.dp),
        color = MaterialTheme.colorScheme.surface,
        tonalElevation = 2.dp,
        shadowElevation = 2.dp,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 12.dp, vertical = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(
                Icons.Rounded.Search,
                contentDescription = null,
                tint = MaterialTheme.colorScheme.primary,
                modifier = Modifier.size(22.dp),
            )
            androidx.compose.foundation.text.BasicTextField(
                value = query,
                onValueChange = onQueryChange,
                singleLine = true,
                textStyle = MaterialTheme.typography.bodyMedium.copy(
                    color = MaterialTheme.colorScheme.onSurface,
                ),
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                keyboardActions = KeyboardActions(onSearch = { onSubmit() }),
                modifier = Modifier
                    .weight(1f)
                    .padding(horizontal = 10.dp, vertical = 12.dp),
                decorationBox = { inner ->
                    if (query.isEmpty()) {
                        Text(
                            placeholder,
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                    inner()
                },
            )
            if (query.isNotEmpty()) {
                IconButton(onClick = { onQueryChange("") }, modifier = Modifier.size(40.dp)) {
                    Icon(Icons.Rounded.Close, contentDescription = "Xóa tìm kiếm", modifier = Modifier.size(18.dp))
                }
            }
            IconButton(onClick = onVoiceClick, modifier = Modifier.size(44.dp)) {
                Icon(
                    Icons.Rounded.Mic,
                    contentDescription = "Tìm kiếm bằng giọng nói",
                    tint = MaterialTheme.colorScheme.primary,
                )
            }
            if (onFilterClick != null) {
                IconButton(onClick = onFilterClick, modifier = Modifier.size(44.dp)) {
                    Icon(
                        Icons.Rounded.Tune,
                        contentDescription = "Bộ lọc nâng cao",
                        tint = MaterialTheme.colorScheme.onSurface,
                    )
                }
            }
        }
    }
}

@Composable
fun SportyStatusBadge(
    text: String,
    containerColor: Color,
    contentColor: Color,
    modifier: Modifier = Modifier,
) {
    Surface(
        modifier = modifier,
        shape = RoundedCornerShape(999.dp),
        color = containerColor,
    ) {
        Text(
            text = text,
            color = contentColor,
            style = MaterialTheme.typography.labelSmall,
            fontWeight = FontWeight.SemiBold,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
        )
    }
}

@Composable
fun BookingStatusBadge(ticket: BookingTicket, modifier: Modifier = Modifier) {
    val (bg, fg, label) = when (ticket.group) {
        BookingStatusGroup.COMPLETED -> Triple(
            if (ticket.isCheckedIn) SportyColors.EmeraldSoft else MaterialTheme.colorScheme.surfaceVariant,
            if (ticket.isCheckedIn) SportyColors.DeepGreen else MaterialTheme.colorScheme.onSurfaceVariant,
            if (ticket.isCheckedIn) "Đã check-in" else "Hoàn thành",
        )
        BookingStatusGroup.UPCOMING -> Triple(
            MaterialTheme.colorScheme.primaryContainer,
            MaterialTheme.colorScheme.onPrimaryContainer,
            "Sắp tới • Đã thanh toán",
        )
        BookingStatusGroup.PENDING_PAYMENT -> Triple(
            SportyColors.WarningContainerLight,
            Color(0xFF92400E),
            "Chờ thanh toán",
        )
        BookingStatusGroup.CANCELLED -> Triple(
            SportyColors.ErrorContainerLight,
            Color(0xFF991B1B),
            "Đã hủy",
        )
        BookingStatusGroup.ALL -> Triple(
            MaterialTheme.colorScheme.surfaceVariant,
            MaterialTheme.colorScheme.onSurfaceVariant,
            ticket.bookingStatus,
        )
    }
    SportyStatusBadge(text = label, containerColor = bg, contentColor = fg, modifier = modifier)
}

@Composable
fun SportyFieldCard(
    field: SportField,
    isFavorite: Boolean,
    onClick: () -> Unit,
    onToggleFavorite: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val favScale by animateFloatAsState(
        targetValue = if (isFavorite) 1.15f else 1f,
        animationSpec = tween(200),
        label = "fav-scale",
    )

    Surface(
        modifier = modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(SportySpacing.cardRadius))
            .clickable(onClick = onClick),
        shape = RoundedCornerShape(SportySpacing.cardRadius),
        color = MaterialTheme.colorScheme.surface,
        tonalElevation = 2.dp,
        shadowElevation = 2.dp,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
    ) {
        Column {
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(164.dp),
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
                                listOf(Color.Black.copy(alpha = 0.2f), Color.Transparent, Color.Black.copy(alpha = 0.55f)),
                            ),
                        ),
                )

                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(12.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.Top,
                ) {
                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        SportyStatusBadge(
                            text = field.sportType,
                            containerColor = Color.Black.copy(alpha = 0.62f),
                            contentColor = Color.White,
                        )
                        if (field.maxDiscountPercent > 0) {
                            SportyStatusBadge(
                                text = "-${field.maxDiscountPercent}%",
                                containerColor = SportyColors.Warning,
                                contentColor = Color(0xFF1F1300),
                            )
                        }
                    }

                    Surface(
                        onClick = onToggleFavorite,
                        shape = CircleShape,
                        color = Color.Black.copy(alpha = 0.45f),
                        modifier = Modifier.size(40.dp),
                    ) {
                        Box(contentAlignment = Alignment.Center) {
                            Icon(
                                if (isFavorite) Icons.Rounded.Favorite else Icons.Rounded.FavoriteBorder,
                                contentDescription = "Yêu thích",
                                tint = if (isFavorite) Color(0xFFFB7185) else Color.White,
                                modifier = Modifier
                                    .size(20.dp)
                                    .scale(favScale),
                            )
                        }
                    }
                }

                Row(
                    modifier = Modifier
                        .align(Alignment.BottomStart)
                        .fillMaxWidth()
                        .padding(12.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    if (field.distanceMeters != null) {
                        Surface(
                            shape = RoundedCornerShape(999.dp),
                            color = MaterialTheme.colorScheme.primary,
                        ) {
                            Row(
                                modifier = Modifier.padding(horizontal = 9.dp, vertical = 4.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(4.dp),
                            ) {
                                Icon(
                                    Icons.Rounded.LocationOn,
                                    contentDescription = null,
                                    tint = MaterialTheme.colorScheme.onPrimary,
                                    modifier = Modifier.size(13.dp),
                                )
                                Text(
                                    Formatters.distanceShortLabel(field.distanceMeters),
                                    style = MaterialTheme.typography.labelSmall,
                                    color = MaterialTheme.colorScheme.onPrimary,
                                )
                            }
                        }
                    } else {
                        Spacer(Modifier.width(1.dp))
                    }

                    if (field.availableCount != null) {
                        val availText = if (field.availableCount > 0) "Còn ${field.availableCount} khung giờ" else "Hết khung giờ hôm nay"
                        SportyStatusBadge(
                            text = availText,
                            containerColor = if (field.availableCount > 0) SportyColors.DeepGreen.copy(alpha = 0.92f) else SportyColors.Error,
                            contentColor = Color.White,
                        )
                    }
                }
            }

            Column(
                modifier = Modifier.padding(14.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        field.name,
                        style = MaterialTheme.typography.titleMedium,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                    if (field.reviewCount > 0 && field.rating != null) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(3.dp),
                        ) {
                            Icon(
                                Icons.Rounded.Star,
                                contentDescription = null,
                                tint = SportyColors.Warning,
                                modifier = Modifier.size(16.dp),
                            )
                            Text(
                                "${String.format(java.util.Locale.US, "%.1f", field.rating)} (${field.reviewCount})",
                                style = MaterialTheme.typography.labelMedium,
                                color = MaterialTheme.colorScheme.onSurface,
                            )
                        }
                    }
                }

                Text(
                    listOf(field.branchName, field.branchAddress).filter { it.isNotBlank() }.joinToString(" • "),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )

                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column {
                        Text(
                            if (field.hasDynamicPricing && field.displayPrice != field.pricePerHour) {
                                "Từ ${Formatters.vnd(field.displayPrice)}/giờ"
                            } else {
                                "${Formatters.vnd(field.pricePerHour)}/giờ"
                            },
                            style = MaterialTheme.typography.titleMedium,
                            color = MaterialTheme.colorScheme.primary,
                            fontWeight = FontWeight.Bold,
                        )
                        if (field.distanceMeters != null) {
                            Text(
                                "Cách bạn ${Formatters.distanceStraightLineNote(field.distanceMeters)}",
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                    }

                    Surface(
                        shape = RoundedCornerShape(12.dp),
                        color = MaterialTheme.colorScheme.primaryContainer,
                    ) {
                        Text(
                            "Đặt sân",
                            style = MaterialTheme.typography.labelMedium,
                            color = MaterialTheme.colorScheme.onPrimaryContainer,
                            modifier = Modifier.padding(horizontal = 12.dp, vertical = 7.dp),
                        )
                    }
                }
            }
        }
    }
}

@Composable
fun SportyBookingCard(
    ticket: BookingTicket,
    onOpenDetail: () -> Unit,
    onPayNow: (() -> Unit)? = null,
    onViewQr: (() -> Unit)? = null,
    onDirections: (() -> Unit)? = null,
    onAddCalendar: (() -> Unit)? = null,
    modifier: Modifier = Modifier,
) {
    Surface(
        modifier = modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(SportySpacing.cardRadius))
            .clickable(onClick = onOpenDetail),
        shape = RoundedCornerShape(SportySpacing.cardRadius),
        color = MaterialTheme.colorScheme.surface,
        tonalElevation = 2.dp,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
    ) {
        Column(
            modifier = Modifier.padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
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
                Column(
                    modifier = Modifier.weight(1f),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            ticket.bookingCode.ifBlank { "#${ticket.id}" },
                            style = MaterialTheme.typography.labelMedium,
                            color = MaterialTheme.colorScheme.primary,
                            fontWeight = FontWeight.Bold,
                        )
                        BookingStatusBadge(ticket)
                    }
                    Text(
                        ticket.fieldName,
                        style = MaterialTheme.typography.titleMedium,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    if (ticket.branchName.isNotBlank()) {
                        Text(
                            ticket.branchName,
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
            }

            Surface(
                shape = RoundedCornerShape(14.dp),
                color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.5f),
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 12.dp, vertical = 8.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            Formatters.dateDisplay(ticket.date),
                            style = MaterialTheme.typography.labelLarge,
                        )
                        Text(
                            Formatters.slotRangeLabel(ticket.slots, ticket.startTime, ticket.endTime),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    Text(
                        Formatters.vnd(ticket.totalPrice),
                        style = MaterialTheme.typography.titleMedium,
                        color = MaterialTheme.colorScheme.primary,
                        fontWeight = FontWeight.Bold,
                    )
                }
            }

            if (ticket.bonusPerks.isNotEmpty() || !ticket.appliedVoucherCode.isNullOrBlank()) {
                Row(
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    if (!ticket.appliedVoucherCode.isNullOrBlank()) {
                        SportyStatusBadge(
                            text = "Mã ${ticket.appliedVoucherCode}",
                            containerColor = MaterialTheme.colorScheme.primaryContainer,
                            contentColor = MaterialTheme.colorScheme.onPrimaryContainer,
                        )
                    }
                    if (ticket.bonusPerks.isNotEmpty()) {
                        SportyStatusBadge(
                            text = ticket.bonusPerks.first(),
                            containerColor = SportyColors.WarningContainerLight,
                            contentColor = Color(0xFF92400E),
                        )
                    }
                }
            }

            if (onPayNow != null || onViewQr != null || onDirections != null || onAddCalendar != null) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    if (onPayNow != null && ticket.isPendingPayment) {
                        SportyButton(
                            text = "Thanh toán VietQR",
                            onClick = onPayNow,
                            leadingIcon = Icons.Rounded.QrCode2,
                            modifier = Modifier.weight(1f),
                        )
                    }
                    if (onViewQr != null && ticket.isPaid && !ticket.isCancelled) {
                        SportyButton(
                            text = if (ticket.isCheckedIn) "Vé đã check-in" else "Mở mã QR",
                            onClick = onViewQr,
                            leadingIcon = Icons.Rounded.QrCode2,
                            style = if (ticket.isCheckedIn) SportyButtonStyle.SECONDARY else SportyButtonStyle.PRIMARY,
                            modifier = Modifier.weight(1f),
                        )
                    }
                    if (onDirections != null) {
                        IconButton(onClick = onDirections, modifier = Modifier.size(48.dp)) {
                            Icon(Icons.Rounded.Directions, contentDescription = "Chỉ đường", tint = MaterialTheme.colorScheme.primary)
                        }
                    }
                    if (onAddCalendar != null && ticket.group == BookingStatusGroup.UPCOMING) {
                        IconButton(onClick = onAddCalendar, modifier = Modifier.size(48.dp)) {
                            Icon(Icons.Rounded.CalendarMonth, contentDescription = "Thêm vào Lịch", tint = MaterialTheme.colorScheme.primary)
                        }
                    }
                }
            }
        }
    }
}

@Composable
fun SportyBannerCarousel(
    banners: List<PromotionBanner>,
    onBannerClick: (PromotionBanner) -> Unit,
    modifier: Modifier = Modifier,
) {
    if (banners.isEmpty()) return
    val pagerState = rememberPagerState(pageCount = { banners.size })

    LaunchedEffect(banners.size) {
        if (banners.size <= 1) return@LaunchedEffect
        while (true) {
            delay(4200L)
            val next = (pagerState.currentPage + 1) % banners.size
            pagerState.animateScrollToPage(next)
        }
    }

    Column(modifier = modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        HorizontalPager(
            state = pagerState,
            contentPadding = PaddingValues(horizontal = 0.dp),
            pageSpacing = 12.dp,
            modifier = Modifier.fillMaxWidth(),
        ) { page ->
            val banner = banners[page]
            val imageUrl = banner.bannerWideUrl ?: banner.posterImageUrl
            Surface(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(148.dp)
                    .clip(RoundedCornerShape(22.dp))
                    .clickable { onBannerClick(banner) },
                shape = RoundedCornerShape(22.dp),
                color = SportyColors.DeepGreen,
            ) {
                Box(modifier = Modifier.fillMaxSize()) {
                    if (!imageUrl.isNullOrBlank()) {
                        AsyncImage(
                            model = imageUrl,
                            contentDescription = banner.title,
                            contentScale = ContentScale.Crop,
                            modifier = Modifier.fillMaxSize(),
                        )
                    }
                    Box(
                        modifier = Modifier
                            .fillMaxSize()
                            .background(
                                Brush.horizontalGradient(
                                    listOf(
                                        SportyColors.DarkBackground.copy(alpha = 0.88f),
                                        SportyColors.DeepGreen.copy(alpha = 0.58f),
                                    ),
                                ),
                            ),
                    )
                    Column(
                        modifier = Modifier
                            .fillMaxSize()
                            .padding(16.dp),
                        verticalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Row(
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            if (banner.discountPercent > 0) {
                                SportyStatusBadge(
                                    text = "Giảm ${banner.discountPercent}%",
                                    containerColor = SportyColors.PrimaryGreen,
                                    contentColor = Color(0xFF042214),
                                )
                            }
                            if (!banner.voucherCode.isNullOrBlank()) {
                                SportyStatusBadge(
                                    text = banner.voucherCode,
                                    containerColor = Color.White.copy(alpha = 0.2f),
                                    contentColor = Color.White,
                                )
                            }
                        }

                        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                            Text(
                                banner.headline.ifBlank { banner.title },
                                style = MaterialTheme.typography.titleMedium,
                                color = Color.White,
                                maxLines = 2,
                                overflow = TextOverflow.Ellipsis,
                            )
                            Text(
                                listOfNotNull(
                                    banner.branchName,
                                    banner.sportType,
                                    banner.ctaLabel ?: "Xem sân áp dụng",
                                ).filter { it.isNotBlank() }.joinToString(" • "),
                                style = MaterialTheme.typography.bodySmall,
                                color = Color(0xFFD1FAE5),
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }
                }
            }
        }

        if (banners.size > 1) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.Center,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                repeat(banners.size) { idx ->
                    val selected = pagerState.currentPage == idx
                    Box(
                        modifier = Modifier
                            .padding(horizontal = 3.dp)
                            .height(6.dp)
                            .width(if (selected) 18.dp else 6.dp)
                            .clip(CircleShape)
                            .background(
                                if (selected) MaterialTheme.colorScheme.primary
                                else MaterialTheme.colorScheme.outline,
                            ),
                    )
                }
            }
        }
    }
}

@Composable
fun SportySportFiveRow(
    selected: SportCategory,
    onSelect: (SportCategory) -> Unit,
    modifier: Modifier = Modifier,
) {
    val fiveSports = remember {
        listOf(
            SportCategory.FOOTBALL,
            SportCategory.BADMINTON,
            SportCategory.PICKLEBALL,
            SportCategory.TENNIS,
            SportCategory.BASKETBALL,
        )
    }

    Row(
        modifier = modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        fiveSports.forEach { cat ->
            val isSelected = selected == cat
            val bgColor by animateColorAsState(
                targetValue = if (isSelected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.surface,
                animationSpec = tween(220),
                label = "sport-bg",
            )
            val contentColor by animateColorAsState(
                targetValue = if (isSelected) MaterialTheme.colorScheme.onPrimary else MaterialTheme.colorScheme.onSurface,
                animationSpec = tween(220),
                label = "sport-fg",
            )
            val accentTint = when (cat) {
                SportCategory.FOOTBALL -> SportyColors.FootballAccent
                SportCategory.BADMINTON -> SportyColors.BadmintonAccent
                SportCategory.PICKLEBALL -> SportyColors.PickleballAccent
                SportCategory.TENNIS -> SportyColors.TennisAccent
                SportCategory.BASKETBALL -> SportyColors.BasketballAccent
                SportCategory.ALL -> MaterialTheme.colorScheme.primary
            }

            Surface(
                modifier = Modifier
                    .weight(1f)
                    .clip(RoundedCornerShape(16.dp))
                    .clickable {
                        onSelect(if (isSelected) SportCategory.ALL else cat)
                    },
                shape = RoundedCornerShape(16.dp),
                color = bgColor,
                border = BorderStroke(
                    1.dp,
                    if (isSelected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outlineVariant,
                ),
            ) {
                Column(
                    modifier = Modifier.padding(horizontal = 4.dp, vertical = 10.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Surface(
                        shape = CircleShape,
                        color = if (isSelected) Color.White.copy(alpha = 0.22f) else accentTint.copy(alpha = 0.14f),
                        modifier = Modifier.size(36.dp),
                    ) {
                        Box(contentAlignment = Alignment.Center) {
                            SportCategoryIcon(
                                category = cat,
                                tint = if (isSelected) Color.White else accentTint,
                                modifier = Modifier.size(20.dp),
                            )
                        }
                    }
                    Text(
                        cat.shortLabel,
                        style = MaterialTheme.typography.labelSmall,
                        color = contentColor,
                        textAlign = TextAlign.Center,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
        }
    }
}

@Composable
fun SportySkeletonCard(modifier: Modifier = Modifier) {
    val transition = rememberInfiniteTransition(label = "skeleton")
    val alpha by transition.animateFloat(
        initialValue = 0.35f,
        targetValue = 0.75f,
        animationSpec = infiniteRepeatable(tween(800), RepeatMode.Reverse),
        label = "skeleton-alpha",
    )
    Surface(
        modifier = modifier.fillMaxWidth(),
        shape = RoundedCornerShape(SportySpacing.cardRadius),
        color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = alpha),
    ) {
        Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(120.dp)
                    .clip(RoundedCornerShape(14.dp))
                    .background(MaterialTheme.colorScheme.outline.copy(alpha = 0.25f)),
            )
            Box(
                modifier = Modifier
                    .fillMaxWidth(0.7f)
                    .height(18.dp)
                    .clip(RoundedCornerShape(6.dp))
                    .background(MaterialTheme.colorScheme.outline.copy(alpha = 0.25f)),
            )
            Box(
                modifier = Modifier
                    .fillMaxWidth(0.45f)
                    .height(14.dp)
                    .clip(RoundedCornerShape(6.dp))
                    .background(MaterialTheme.colorScheme.outline.copy(alpha = 0.2f)),
            )
        }
    }
}

@Composable
fun SportyEmptyState(
    icon: ImageVector,
    title: String,
    subtitle: String,
    actionText: String? = null,
    onAction: (() -> Unit)? = null,
    modifier: Modifier = Modifier,
) {
    Surface(
        modifier = modifier.fillMaxWidth(),
        shape = RoundedCornerShape(SportySpacing.cardRadius),
        color = MaterialTheme.colorScheme.surface,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(24.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Surface(
                shape = CircleShape,
                color = MaterialTheme.colorScheme.primaryContainer,
                modifier = Modifier.size(56.dp),
            ) {
                Box(contentAlignment = Alignment.Center) {
                    Icon(icon, contentDescription = null, tint = MaterialTheme.colorScheme.primary, modifier = Modifier.size(28.dp))
                }
            }
            Text(title, style = MaterialTheme.typography.titleMedium, textAlign = TextAlign.Center)
            Text(
                subtitle,
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                textAlign = TextAlign.Center,
            )
            if (!actionText.isNullOrBlank() && onAction != null) {
                Spacer(Modifier.height(4.dp))
                SportyButton(text = actionText, onClick = onAction)
            }
        }
    }
}

@Composable
fun SportyErrorState(
    message: String,
    onRetry: () -> Unit,
    modifier: Modifier = Modifier,
) {
    SportyEmptyState(
        icon = Icons.Rounded.ErrorOutline,
        title = "Không thể tải dữ liệu",
        subtitle = message,
        actionText = "Thử lại",
        onAction = onRetry,
        modifier = modifier,
    )
}

@Composable
fun SportyOfflineBanner(
    updatedAtMillis: Long?,
    onRetry: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Surface(
        modifier = modifier.fillMaxWidth(),
        shape = RoundedCornerShape(16.dp),
        color = SportyColors.WarningContainerLight,
        border = BorderStroke(1.dp, SportyColors.Warning.copy(alpha = 0.6f)),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 12.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Icon(Icons.Rounded.WifiOff, contentDescription = null, tint = Color(0xFF92400E))
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    "Đang xem dữ liệu lưu đệm",
                    style = MaterialTheme.typography.labelLarge,
                    color = Color(0xFF78350F),
                )
                Text(
                    Formatters.relativeUpdatedLabel(updatedAtMillis),
                    style = MaterialTheme.typography.bodySmall,
                    color = Color(0xFF92400E),
                )
            }
            TextButton(onClick = onRetry) {
                Icon(Icons.Rounded.Refresh, contentDescription = null, modifier = Modifier.size(16.dp))
                Spacer(Modifier.width(4.dp))
                Text("Thử lại")
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SportyBottomSheet(
    onDismiss: () -> Unit,
    title: String,
    content: @Composable ColumnScope.() -> Unit,
) {
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        shape = RoundedCornerShape(topStart = SportySpacing.sheetRadius, topEnd = SportySpacing.sheetRadius),
        containerColor = MaterialTheme.colorScheme.surface,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 20.dp)
                .padding(bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(title, style = MaterialTheme.typography.titleLarge)
                IconButton(onClick = onDismiss, modifier = Modifier.size(40.dp)) {
                    Icon(Icons.Rounded.Close, contentDescription = "Đóng")
                }
            }
            content()
        }
    }
}

@Composable
fun SportyDialog(
    title: String,
    message: String,
    confirmText: String,
    dismissText: String = "Đóng",
    isDanger: Boolean = false,
    onConfirm: () -> Unit,
    onDismiss: () -> Unit,
) {
    AlertDialog(
        onDismissRequest = onDismiss,
        icon = {
            Icon(
                if (isDanger) Icons.Rounded.ErrorOutline else Icons.Rounded.CheckCircle,
                contentDescription = null,
                tint = if (isDanger) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.primary,
            )
        },
        title = { Text(title, style = MaterialTheme.typography.titleLarge) },
        text = { Text(message, style = MaterialTheme.typography.bodyMedium) },
        confirmButton = {
            Button(
                onClick = onConfirm,
                colors = ButtonDefaults.buttonColors(
                    containerColor = if (isDanger) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.primary,
                ),
            ) { Text(confirmText) }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) { Text(dismissText) }
        },
    )
}
