package vn.sporty.widget

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.view.View
import android.widget.RemoteViews
import androidx.core.content.ContextCompat
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withContext
import vn.sporty.MainActivity
import vn.sporty.R
import vn.sporty.SportyApplication
import vn.sporty.di.FeatureFlags
import vn.sporty.domain.model.WidgetDisplayState
import vn.sporty.domain.model.WidgetSnapshot

object UpcomingBookingWidgetUpdater {
    const val ACTION_WIDGET_REFRESH = "vn.sporty.widget.ACTION_REFRESH"
    const val EXTRA_WIDGET_BOOKING_ID = "widgetBookingId"
    const val EXTRA_WIDGET_OWNER = "widgetOwner"
    const val EXTRA_WIDGET_STATE = "widgetState"

    suspend fun refreshFromCacheOrNetwork(context: Context, fetchNetwork: Boolean = false) {
        val app = context.applicationContext as? SportyApplication ?: return
        val auth = app.container.authRepository
        val owner = auth.ownerKey
        val signedIn = !auth.currentToken.isNullOrBlank() && owner != "guest"
        val prefs = runCatching { app.container.preferencesManager.preferencesFlow.first() }.getOrNull()
        val hideFieldName = prefs?.widgetHideFieldName ?: false

        val snapshot = if (!signedIn || !FeatureFlags.widgetEnabled) {
            WidgetBookingSelector.selectSnapshot(
                isSignedIn = false,
                owner = "guest",
                bookings = emptyList(),
                isCacheFallback = false,
                hideFieldName = hideFieldName,
            )
        } else {
            val loaded = if (fetchNetwork) {
                runCatching { app.container.bookingRepository.getMyBookings("all") }.getOrNull()
            } else {
                null
            } ?: runCatching { app.container.bookingRepository.readCachedBookings() }.getOrNull()

            WidgetBookingSelector.selectSnapshot(
                isSignedIn = true,
                owner = owner,
                bookings = loaded?.bookings ?: emptyList(),
                isCacheFallback = loaded?.isFromCache ?: false,
                hideFieldName = hideFieldName,
            )
        }

        withContext(Dispatchers.Main) {
            renderSnapshot(context, snapshot)
        }
    }

    /**
     * Immediately resets all widget views to signed-out state synchronously (even offline).
     */
    fun wipeForLogout(context: Context) {
        val signedOut = WidgetBookingSelector.selectSnapshot(
            isSignedIn = false,
            owner = "guest",
            bookings = emptyList(),
            isCacheFallback = false,
            hideFieldName = false,
        )
        renderSnapshot(context, signedOut)
        WidgetRefreshWorker.cancel(context)
    }

    fun renderSnapshot(context: Context, snapshot: WidgetSnapshot) {
        val mgr = AppWidgetManager.getInstance(context)
        val ids = mgr.getAppWidgetIds(ComponentName(context, UpcomingBookingWidgetProvider::class.java))
        if (ids.isEmpty()) return

        for (appWidgetId in ids) {
            val options: Bundle = mgr.getAppWidgetOptions(appWidgetId)
            val minWidthDp = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, 180)
            val isWide = minWidthDp >= 230
            val layoutId = if (isWide) R.layout.widget_upcoming_wide else R.layout.widget_upcoming_compact
            val views = RemoteViews(context.packageName, layoutId)

            views.setTextViewText(R.id.widget_title, snapshot.title)
            views.setTextViewText(R.id.widget_datetime, snapshot.dateTimeText)
            views.setTextViewText(R.id.widget_location, snapshot.locationText)
            views.setTextViewText(R.id.widget_badge, snapshot.badgeText)
            if (isWide) {
                views.setTextViewText(R.id.widget_note, snapshot.subtitleNote)
                views.setViewVisibility(
                    R.id.widget_note,
                    if (snapshot.subtitleNote.isBlank()) View.GONE else View.VISIBLE,
                )
            }

            if (snapshot.state == WidgetDisplayState.PENDING_PAYMENT) {
                views.setTextColor(R.id.widget_badge, ContextCompat.getColor(context, R.color.widget_warn_text))
                if (!isWide) {
                    views.setInt(R.id.widget_badge, "setBackgroundResource", R.drawable.widget_warn_badge_bg)
                }
            } else {
                views.setTextColor(R.id.widget_badge, ContextCompat.getColor(context, R.color.widget_badge_text))
                if (!isWide) {
                    views.setInt(R.id.widget_badge, "setBackgroundResource", R.drawable.widget_badge_bg)
                }
            }

            val openIntent = Intent(context, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
                putExtra(EXTRA_WIDGET_BOOKING_ID, snapshot.bookingId ?: -1)
                putExtra(EXTRA_WIDGET_OWNER, snapshot.owner)
                putExtra(EXTRA_WIDGET_STATE, snapshot.state.name)
            }
            val openPi = PendingIntent.getActivity(
                context,
                50_000 + appWidgetId,
                openIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
            views.setOnClickPendingIntent(R.id.widget_root, openPi)

            val refreshIntent = Intent(context, UpcomingBookingWidgetProvider::class.java).apply {
                action = ACTION_WIDGET_REFRESH
            }
            val refreshPi = PendingIntent.getBroadcast(
                context,
                60_000 + appWidgetId,
                refreshIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
            views.setOnClickPendingIntent(R.id.widget_refresh_btn, refreshPi)

            mgr.updateAppWidget(appWidgetId, views)
        }
    }
}

class WidgetRefreshWorker(
    context: Context,
    params: WorkerParameters,
) : CoroutineWorker(context, params) {

    override suspend fun doWork(): Result {
        runCatching {
            UpcomingBookingWidgetUpdater.refreshFromCacheOrNetwork(applicationContext, fetchNetwork = true)
        }
        return Result.success()
    }

    companion object {
        private const val WORK_NAME = "sporty_widget_periodic_refresh"

        fun schedule(context: Context) {
            val req = PeriodicWorkRequestBuilder<WidgetRefreshWorker>(30, TimeUnit.MINUTES)
                .setConstraints(
                    Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build(),
                )
                .build()
            WorkManager.getInstance(context).enqueueUniquePeriodicWork(
                WORK_NAME,
                ExistingPeriodicWorkPolicy.KEEP,
                req,
            )
        }

        fun cancel(context: Context) {
            WorkManager.getInstance(context).cancelUniqueWork(WORK_NAME)
        }
    }
}
