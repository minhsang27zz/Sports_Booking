package vn.sporty.widget

import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.Context
import android.content.Intent
import android.os.Bundle
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

class UpcomingBookingWidgetProvider : AppWidgetProvider() {

    override fun onUpdate(
        context: Context,
        appWidgetManager: AppWidgetManager,
        appWidgetIds: IntArray,
    ) {
        val pending = goAsync()
        CoroutineScope(SupervisorJob() + Dispatchers.IO).launch {
            try {
                UpcomingBookingWidgetUpdater.refreshFromCacheOrNetwork(context, fetchNetwork = false)
            } finally {
                pending.finish()
            }
        }
        WidgetRefreshWorker.schedule(context)
    }

    override fun onAppWidgetOptionsChanged(
        context: Context,
        appWidgetManager: AppWidgetManager,
        appWidgetId: Int,
        newOptions: Bundle,
    ) {
        val pending = goAsync()
        CoroutineScope(SupervisorJob() + Dispatchers.IO).launch {
            try {
                UpcomingBookingWidgetUpdater.refreshFromCacheOrNetwork(context, fetchNetwork = false)
            } finally {
                pending.finish()
            }
        }
    }

    override fun onReceive(context: Context, intent: Intent) {
        super.onReceive(context, intent)
        if (intent.action == UpcomingBookingWidgetUpdater.ACTION_WIDGET_REFRESH) {
            val pending = goAsync()
            CoroutineScope(SupervisorJob() + Dispatchers.IO).launch {
                try {
                    UpcomingBookingWidgetUpdater.refreshFromCacheOrNetwork(context, fetchNetwork = true)
                } finally {
                    pending.finish()
                }
            }
        }
    }

    override fun onDisabled(context: Context) {
        WidgetRefreshWorker.cancel(context)
    }
}
