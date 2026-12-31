package vn.sporty.domain.util

import java.text.NumberFormat
import java.time.Instant
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.LocalTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlin.math.asin
import kotlin.math.cos
import kotlin.math.pow
import kotlin.math.sin
import kotlin.math.sqrt
import vn.sporty.BuildConfig
import vn.sporty.domain.model.VN_ZONE
import vn.sporty.domain.model.endTimeOfSlot
import vn.sporty.domain.model.vnNow

object Formatters {
    private val vnLocale = Locale("vi", "VN")
    private val currencyFormat = NumberFormat.getIntegerInstance(vnLocale)
    private val dateDisplayFmt = DateTimeFormatter.ofPattern("dd/MM/yyyy", vnLocale)
    private val shortDateFmt = DateTimeFormatter.ofPattern("dd/MM", vnLocale)

    fun vnd(amount: Long): String = "${currencyFormat.format(amount)} ₫"

    fun dateDisplay(date: LocalDate): String = date.format(dateDisplayFmt)

    fun dateDisplay(isoDate: String?): String {
        if (isoDate.isNullOrBlank()) return ""
        val parsed = runCatching { LocalDate.parse(isoDate.take(10)) }.getOrNull()
        return parsed?.format(dateDisplayFmt) ?: isoDate.take(10)
    }

    fun shortDate(date: LocalDate): String = date.format(shortDateFmt)

    fun relativeUpdatedLabel(epochMillis: Long?): String {
        if (epochMillis == null || epochMillis <= 0L) return "Vừa cập nhật"
        val diffSec = ((System.currentTimeMillis() - epochMillis) / 1000L).coerceAtLeast(0L)
        return when {
            diffSec < 60L -> "Cập nhật vừa xong"
            diffSec < 3600L -> "Cập nhật ${diffSec / 60L} phút trước"
            diffSec < 86400L -> "Cập nhật ${diffSec / 3600L} giờ trước"
            else -> {
                val dt = Instant.ofEpochMilli(epochMillis).atZone(VN_ZONE).toLocalDateTime()
                "Cập nhật lúc ${dt.format(DateTimeFormatter.ofPattern("HH:mm dd/MM"))}"
            }
        }
    }

    fun relativeTimeAgo(iso: String?): String {
        if (iso.isNullOrBlank()) return "Vừa xong"
        val ms = runCatching { Instant.parse(iso).toEpochMilli() }.getOrNull()
            ?: runCatching {
                LocalDateTime.parse(iso.take(19)).atZone(ZoneId.systemDefault()).toInstant().toEpochMilli()
            }.getOrNull()
            ?: return iso.take(16)
        val diffSec = ((System.currentTimeMillis() - ms) / 1000L).coerceAtLeast(0L)
        return when {
            diffSec < 60L -> "Vừa xong"
            diffSec < 3600L -> "${diffSec / 60L} phút trước"
            diffSec < 86400L -> "${diffSec / 3600L} giờ trước"
            diffSec < 7 * 86400L -> "${diffSec / 86400L} ngày trước"
            else -> dateDisplay(iso)
        }
    }

    fun countdown(totalSeconds: Long): String {
        val safe = totalSeconds.coerceAtLeast(0L)
        val mins = safe / 60L
        val secs = safe % 60L
        return "%02d:%02d".format(mins, secs)
    }

    fun slotRangeLabel(slots: List<String>, startTime: String, endTime: String): String {
        if (slots.isEmpty()) {
            val s = startTime.take(5)
            val e = endTime.take(5).ifBlank { endTimeOfSlot(s) }
            return "$s - $e"
        }
        if (slots.size == 1 && !slots.first().contains("-")) {
            val s = slots.first().take(5)
            return "$s - ${endTimeOfSlot(s)}"
        }
        return slots.joinToString(", ") { raw ->
            val trimmed = raw.trim()
            if (trimmed.contains("-")) trimmed else "${trimmed.take(5)} - ${endTimeOfSlot(trimmed.take(5))}"
        }
    }

    fun remainingToMatchLabel(date: LocalDate, startTime: String, now: LocalDateTime = vnNow()): String {
        val time = runCatching { LocalTime.parse(startTime.take(5)) }.getOrNull() ?: return ""
        val target = date.atTime(time)
        val minutes = java.time.Duration.between(now, target).toMinutes()
        return when {
            minutes < 0 -> "Đang hoặc đã qua giờ chơi"
            minutes < 60 -> "Còn $minutes phút nữa"
            minutes < 24 * 60 -> {
                val h = minutes / 60
                val m = minutes % 60
                if (m > 0) "Còn ${h}g ${m}p nữa" else "Còn $h giờ nữa"
            }
            else -> {
                val days = minutes / (24 * 60)
                val hours = (minutes % (24 * 60)) / 60
                if (hours > 0) "Còn $days ngày ${hours}g nữa" else "Còn $days ngày nữa"
            }
        }
    }

    fun haversineMeters(lat1: Double, lng1: Double, lat2: Double, lng2: Double): Double {
        val earthRadiusMeters = 6_371_000.0
        val dLat = Math.toRadians(lat2 - lat1)
        val dLng = Math.toRadians(lng2 - lng1)
        val a = sin(dLat / 2.0).pow(2) +
            cos(Math.toRadians(lat1)) * cos(Math.toRadians(lat2)) * sin(dLng / 2.0).pow(2)
        val c = 2.0 * asin(sqrt(a.coerceIn(0.0, 1.0)))
        return earthRadiusMeters * c
    }

    fun distanceShortLabel(meters: Double?): String {
        if (meters == null || meters.isNaN() || meters < 0) return ""
        return if (meters < 1000.0) {
            "${meters.toInt()} m"
        } else {
            val km = meters / 1000.0
            String.format(Locale.US, "%.1f km", km)
        }
    }

    fun distanceStraightLineNote(meters: Double?): String {
        val short = distanceShortLabel(meters)
        return if (short.isBlank()) "" else "$short (đường thẳng)"
    }

    fun greetingByHour(hour: Int = vnNow().hour): String = when (hour) {
        in 5..10 -> "Chào buổi sáng"
        in 11..13 -> "Chào buổi trưa"
        in 14..17 -> "Chào buổi chiều"
        else -> "Chào buổi tối"
    }

    fun resolveAssetUrl(raw: String?, serverBase: String = BuildConfig.SERVER): String? {
        if (raw.isNullOrBlank()) return null
        val trimmed = raw.trim()
        val base = serverBase.trimEnd('/')
        return when {
            trimmed.startsWith("http://localhost:5000", ignoreCase = true) ->
                base + trimmed.removePrefix("http://localhost:5000")
            trimmed.startsWith("http://127.0.0.1:5000", ignoreCase = true) ->
                base + trimmed.removePrefix("http://127.0.0.1:5000")
            trimmed.startsWith("http://localhost:5173", ignoreCase = true) ->
                base + trimmed.removePrefix("http://localhost:5173")
            trimmed.startsWith("http://127.0.0.1:5173", ignoreCase = true) ->
                base + trimmed.removePrefix("http://127.0.0.1:5173")
            trimmed.startsWith("http://", ignoreCase = true) || trimmed.startsWith("https://", ignoreCase = true) ->
                trimmed
            trimmed.startsWith("/") -> base + trimmed
            else -> "$base/$trimmed"
        }
    }
}
