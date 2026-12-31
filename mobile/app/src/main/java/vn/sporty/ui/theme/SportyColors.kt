package vn.sporty.ui.theme

import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.ui.graphics.Color

object SportyColors {
    // Thương hiệu SPORTY
    val PrimaryGreen = Color(0xFF2ECC71)
    val DeepGreen = Color(0xFF087A4B)
    val EmeraldMint = Color(0xFF10B981)
    val EmeraldSoft = Color(0xFFDFF7E8)

    // Light Mode
    val LightBackground = Color(0xFFF5F8F6)
    val WhiteSurface = Color(0xFFFFFFFF)
    val LightSurfaceVariant = Color(0xFFEAF2ED)
    val MainText = Color(0xFF13251D)
    val SecondaryText = Color(0xFF64746B)
    val LightOutline = Color(0xFFD4E0D9)

    // Dark Mode
    val DarkBackground = Color(0xFF0B1511)
    val DarkSurface = Color(0xFF12211B)
    val DarkSurfaceElevated = Color(0xFF192D25)
    val DarkText = Color(0xFFF0F7F4)
    val DarkSecondaryText = Color(0xFF9CB4AA)
    val DarkOutline = Color(0xFF284237)

    // Trạng thái & Cảnh báo
    val Warning = Color(0xFFF59E0B)
    val WarningContainerLight = Color(0xFFFEF3C7)
    val WarningContainerDark = Color(0xFF3E2D0D)
    val Error = Color(0xFFEF4444)
    val ErrorContainerLight = Color(0xFFFEE2E2)
    val ErrorContainerDark = Color(0xFF421616)
    val Info = Color(0xFF0EA5E9)

    // Accent từng bộ môn
    val FootballAccent = Color(0xFF16A34A)
    val BadmintonAccent = Color(0xFF0284C7)
    val PickleballAccent = Color(0xFF0D9488)
    val TennisAccent = Color(0xFFD97706)
    val BasketballAccent = Color(0xFFEA580C)
}

val SportyLightColorScheme = lightColorScheme(
    primary = SportyColors.DeepGreen,
    onPrimary = Color.White,
    primaryContainer = SportyColors.EmeraldSoft,
    onPrimaryContainer = SportyColors.DeepGreen,
    secondary = SportyColors.PrimaryGreen,
    onSecondary = Color(0xFF062919),
    secondaryContainer = Color(0xFFE6F4EE),
    onSecondaryContainer = SportyColors.MainText,
    tertiary = SportyColors.Info,
    onTertiary = Color.White,
    background = SportyColors.LightBackground,
    onBackground = SportyColors.MainText,
    surface = SportyColors.WhiteSurface,
    onSurface = SportyColors.MainText,
    surfaceVariant = SportyColors.LightSurfaceVariant,
    onSurfaceVariant = SportyColors.SecondaryText,
    surfaceContainer = SportyColors.WhiteSurface,
    surfaceContainerLow = Color(0xFFF8FBF9),
    surfaceContainerHigh = Color(0xFFEBF3EE),
    outline = SportyColors.LightOutline,
    outlineVariant = Color(0xFFE3ECE7),
    error = SportyColors.Error,
    onError = Color.White,
    errorContainer = SportyColors.ErrorContainerLight,
    onErrorContainer = Color(0xFF991B1B),
)

val SportyDarkColorScheme = darkColorScheme(
    primary = SportyColors.PrimaryGreen,
    onPrimary = Color(0xFF052114),
    primaryContainer = Color(0xFF0E452E),
    onPrimaryContainer = Color(0xFFA7F3D0),
    secondary = SportyColors.EmeraldMint,
    onSecondary = Color(0xFF052114),
    secondaryContainer = Color(0xFF163528),
    onSecondaryContainer = SportyColors.DarkText,
    tertiary = Color(0xFF38BDF8),
    onTertiary = Color(0xFF042230),
    background = SportyColors.DarkBackground,
    onBackground = SportyColors.DarkText,
    surface = SportyColors.DarkSurface,
    onSurface = SportyColors.DarkText,
    surfaceVariant = SportyColors.DarkSurfaceElevated,
    onSurfaceVariant = SportyColors.DarkSecondaryText,
    surfaceContainer = SportyColors.DarkSurface,
    surfaceContainerLow = Color(0xFF0F1C17),
    surfaceContainerHigh = SportyColors.DarkSurfaceElevated,
    outline = SportyColors.DarkOutline,
    outlineVariant = Color(0xFF1F352C),
    error = Color(0xFFF87171),
    onError = Color(0xFF380909),
    errorContainer = SportyColors.ErrorContainerDark,
    onErrorContainer = Color(0xFFFECACA),
)
