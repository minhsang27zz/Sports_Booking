package vn.sporty

import android.app.Application
import java.io.File
import org.osmdroid.config.Configuration
import vn.sporty.data.repository.WaitlistRepository
import vn.sporty.device.BookingReminderWorker
import vn.sporty.di.AppContainer

class SportyApplication : Application() {
    lateinit var container: AppContainer
        private set

    override fun onCreate() {
        super.onCreate()
        Configuration.getInstance().apply {
            userAgentValue = "SPORTY-Mobile/${BuildConfig.VERSION_NAME} (Android)"
            osmdroidBasePath = File(filesDir, "osmdroid").apply { mkdirs() }
            osmdroidTileCache = File(cacheDir, "osmdroid_tiles").apply { mkdirs() }
        }
        BookingReminderWorker.ensureChannel(this)
        WaitlistRepository.ensureChannel(this)
        container = AppContainer(this)
    }
}
