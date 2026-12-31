package vn.sporty.di

import android.content.Context
import androidx.room.Room
import vn.sporty.BuildConfig
import vn.sporty.data.local.PreferencesManager
import vn.sporty.data.local.SessionManager
import vn.sporty.data.local.SportyDatabase
import vn.sporty.data.remote.ApiClient
import vn.sporty.data.remote.SocketManager
import vn.sporty.data.repository.AiRepository
import vn.sporty.data.repository.AuthRepository
import vn.sporty.data.repository.BookingRepository
import vn.sporty.data.repository.CatalogRepository
import vn.sporty.data.repository.PassportRepository
import vn.sporty.data.repository.WaitlistRepository
import vn.sporty.data.repository.WeatherRepository

class AppContainer(context: Context) {
    val database: SportyDatabase = Room.databaseBuilder(
        context.applicationContext,
        SportyDatabase::class.java,
        "sporty_v2.db",
    )
        .addMigrations(SportyDatabase.MIGRATION_2_3)
        .build()

    val sessionManager = SessionManager(context.applicationContext)
    val preferencesManager = PreferencesManager(context.applicationContext)
    val apiClient = ApiClient(BuildConfig.SERVER)
    val socketManager = SocketManager(BuildConfig.SERVER)

    val authRepository = AuthRepository(apiClient, sessionManager, socketManager)
    val catalogRepository = CatalogRepository(apiClient, database.cacheDao(), authRepository)
    val bookingRepository = BookingRepository(apiClient, database.cacheDao(), authRepository)
    val aiRepository = AiRepository(apiClient, database.cacheDao(), authRepository)
    val passportRepository = PassportRepository(apiClient, database.cacheDao(), authRepository)
    val weatherRepository = WeatherRepository(database.weatherCacheDao())
    val waitlistRepository = WaitlistRepository(context.applicationContext, catalogRepository, authRepository, database.slotWatchDao())
}
