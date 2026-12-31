package vn.sporty.ui.components

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Cloud
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Umbrella
import androidx.compose.material.icons.rounded.WbSunny
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import vn.sporty.domain.model.WeatherForecastUi
import vn.sporty.domain.util.Formatters
import vn.sporty.ui.theme.SportyColors

@Composable
fun SmartWeatherCard(
    forecast: WeatherForecastUi?,
    loading: Boolean,
    onRetry: () -> Unit,
    compact: Boolean = false,
    modifier: Modifier = Modifier,
) {
    if (forecast == null && !loading) return

    val icon = when {
        forecast?.isHighRainRisk == true -> Icons.Rounded.Umbrella
        forecast?.representativeWeatherCode == 0 -> Icons.Rounded.WbSunny
        else -> Icons.Rounded.Cloud
    }

    val containerColor = when {
        forecast?.isHighRainRisk == true -> MaterialTheme.colorScheme.secondaryContainer
        else -> MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.55f)
    }

    val a11ySummary = if (forecast == null) {
        "Đang tải dự báo thời tiết khu vực sân"
    } else if (forecast.isUnavailable) {
        "Thời tiết tại ${forecast.branchName}: ${forecast.unavailableReason ?: forecast.conditionLabel}"
    } else {
        "Thời tiết ${forecast.branchName} khung ${forecast.hourRangeLabel}: ${forecast.conditionLabel}, nhiệt độ ${forecast.temperatureDisplay}, ${forecast.rainProbDisplay}. Nguồn Open-Meteo"
    }

    Surface(
        shape = RoundedCornerShape(if (compact) 14.dp else 18.dp),
        color = containerColor,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        modifier = modifier
            .fillMaxWidth()
            .semantics(mergeDescendants = true) {
                contentDescription = a11ySummary
            },
    ) {
        if (loading && forecast == null) {
            Row(
                modifier = Modifier.padding(12.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                CircularProgressIndicator(modifier = Modifier.size(16.dp), strokeWidth = 2.dp)
                Text(
                    "Đang lấy dự báo thời tiết theo tọa độ chi nhánh...",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        } else if (forecast != null) {
            Column(
                modifier = Modifier.padding(if (compact) 10.dp else 14.dp),
                verticalArrangement = Arrangement.spacedBy(if (compact) 4.dp else 6.dp),
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Row(
                        modifier = Modifier.weight(1f),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Icon(
                            icon,
                            contentDescription = null,
                            tint = if (forecast.isHighRainRisk) SportyColors.Warning else MaterialTheme.colorScheme.primary,
                            modifier = Modifier.size(if (compact) 18.dp else 20.dp),
                        )
                        if (forecast.isUnavailable) {
                            Text(
                                "${forecast.conditionLabel} • ${forecast.branchName}",
                                style = MaterialTheme.typography.labelLarge,
                                color = MaterialTheme.colorScheme.onSurface,
                            )
                        } else {
                            Text(
                                "${forecast.temperatureDisplay} • ${forecast.conditionLabel}",
                                style = if (compact) MaterialTheme.typography.labelLarge else MaterialTheme.typography.titleSmall,
                                fontWeight = FontWeight.SemiBold,
                            )
                        }
                    }
                    if (!compact) {
                        IconButton(onClick = onRetry, modifier = Modifier.size(36.dp)) {
                            Icon(Icons.Rounded.Refresh, contentDescription = "Cập nhật dự báo thời tiết", modifier = Modifier.size(18.dp))
                        }
                    }
                }

                if (!forecast.isUnavailable) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Text(
                            forecast.rainProbDisplay,
                            style = MaterialTheme.typography.labelMedium,
                            color = if (forecast.isHighRainRisk) SportyColors.Warning else MaterialTheme.colorScheme.primary,
                            fontWeight = FontWeight.Medium,
                        )
                        Text("•", color = MaterialTheme.colorScheme.onSurfaceVariant)
                        Text(
                            "Khung ${forecast.hourRangeLabel}",
                            style = MaterialTheme.typography.labelMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }

                if (!compact || forecast.isHighRainRisk || forecast.isUnavailable) {
                    Text(
                        forecast.advisoryText,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }

                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        "Nguồn: ${forecast.attribution}",
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    forecast.fetchedAtMillis?.let { ts ->
                        Spacer(Modifier.width(6.dp))
                        Text(
                            "• ${Formatters.relativeUpdatedLabel(ts)}",
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
            }
        }
    }
}
