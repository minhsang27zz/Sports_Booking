package vn.sporty.device

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.location.Location
import android.location.LocationManager
import android.net.Uri
import android.provider.Settings
import androidx.core.content.ContextCompat
import androidx.core.location.LocationManagerCompat
import com.google.android.gms.location.LocationServices
import com.google.android.gms.location.Priority
import com.google.android.gms.tasks.CancellationTokenSource
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeoutOrNull
import kotlin.coroutines.resume

sealed interface LocationResult {
    data class Success(val lat: Double, val lng: Double, val accuracyMeters: Float?) : LocationResult
    data object PermissionDenied : LocationResult
    data object GpsDisabled : LocationResult
    data class Unavailable(val reason: String) : LocationResult
}

object LocationHelper {
    fun hasLocationPermission(context: Context): Boolean {
        val fine = ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
        val coarse = ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED
        return fine || coarse
    }

    fun isLocationEnabled(context: Context): Boolean {
        val lm = context.getSystemService(Context.LOCATION_SERVICE) as? LocationManager ?: return false
        return LocationManagerCompat.isLocationEnabled(lm)
    }

    fun openLocationSettings(context: Context) {
        val intent = Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        runCatching { context.startActivity(intent) }
    }

    fun openAppSettings(context: Context) {
        val intent = Intent(
            Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
            Uri.fromParts("package", context.packageName, null),
        ).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        runCatching { context.startActivity(intent) }
    }

    @SuppressLint("MissingPermission")
    suspend fun fetchOneShotLocation(context: Context): LocationResult {
        if (!hasLocationPermission(context)) return LocationResult.PermissionDenied
        if (!isLocationEnabled(context)) return LocationResult.GpsDisabled

        val lm = context.getSystemService(Context.LOCATION_SERVICE) as? LocationManager
        val fused = LocationServices.getFusedLocationProviderClient(context)

        // Ưu tiên lấy GPS/Fused hiện hành trong 4 giây
        val current = withTimeoutOrNull(4000L) {
            suspendCancellableCoroutine<Location?> { cont ->
                val cts = CancellationTokenSource()
                cont.invokeOnCancellation { cts.cancel() }
                fused.getCurrentLocation(Priority.PRIORITY_BALANCED_POWER_ACCURACY, cts.token)
                    .addOnSuccessListener { loc ->
                        if (cont.isActive) cont.resume(loc)
                    }
                    .addOnFailureListener {
                        if (cont.isActive) cont.resume(null)
                    }
            }
        }
        if (current != null && (current.latitude != 0.0 || current.longitude != 0.0)) {
            return LocationResult.Success(current.latitude, current.longitude, current.accuracy)
        }

        // Fallback LocationManager GPS/Network provider (đảm bảo hỗ trợ `adb emu geo fix`)
        val providerCandidates = listOf(
            LocationManager.GPS_PROVIDER,
            LocationManager.NETWORK_PROVIDER,
            LocationManager.PASSIVE_PROVIDER,
        )
        val bestLast = providerCandidates.mapNotNull { provider ->
            runCatching { lm?.getLastKnownLocation(provider) }.getOrNull()
        }.maxByOrNull { it.time }

        if (bestLast != null && (bestLast.latitude != 0.0 || bestLast.longitude != 0.0)) {
            return LocationResult.Success(bestLast.latitude, bestLast.longitude, bestLast.accuracy)
        }

        val fusedLast = withTimeoutOrNull(1500L) {
            suspendCancellableCoroutine<Location?> { cont ->
                fused.lastLocation
                    .addOnSuccessListener { if (cont.isActive) cont.resume(it) }
                    .addOnFailureListener { if (cont.isActive) cont.resume(null) }
            }
        }
        if (fusedLast != null && (fusedLast.latitude != 0.0 || fusedLast.longitude != 0.0)) {
            return LocationResult.Success(fusedLast.latitude, fusedLast.longitude, fusedLast.accuracy)
        }

        return LocationResult.Unavailable(
            "Chưa xác định được tọa độ GPS hiện tại. Bạn có thể chọn nhanh khu vực gần bạn.",
        )
    }
}
