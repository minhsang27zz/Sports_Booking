package vn.sporty.data.local

import android.content.Context
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map
import vn.sporty.domain.model.ThemeMode

private val Context.sportyDataStore: DataStore<Preferences> by preferencesDataStore("sporty_preferences_v2")

data class UserPreferences(
    val themeMode: ThemeMode = ThemeMode.SYSTEM,
    val onboardingSeen: Boolean = false,
    val manualAreaId: String = "",
    val ttsEnabled: Boolean = false,
    val reminderEnabled: Boolean = true,
    val widgetHideFieldName: Boolean = false,
)

class PreferencesManager(private val context: Context) {
    private object Keys {
        val THEME_MODE = stringPreferencesKey("theme_mode")
        val ONBOARDING_SEEN = booleanPreferencesKey("onboarding_seen")
        val MANUAL_AREA_ID = stringPreferencesKey("manual_area_id")
        val TTS_ENABLED = booleanPreferencesKey("tts_enabled")
        val REMINDER_ENABLED = booleanPreferencesKey("reminder_enabled")
        val WIDGET_HIDE_FIELD_NAME = booleanPreferencesKey("widget_hide_field_name")
    }

    val preferencesFlow: Flow<UserPreferences> = context.sportyDataStore.data.map { prefs ->
        UserPreferences(
            themeMode = ThemeMode.fromKey(prefs[Keys.THEME_MODE]),
            onboardingSeen = prefs[Keys.ONBOARDING_SEEN] ?: false,
            manualAreaId = prefs[Keys.MANUAL_AREA_ID] ?: "",
            ttsEnabled = prefs[Keys.TTS_ENABLED] ?: false,
            reminderEnabled = prefs[Keys.REMINDER_ENABLED] ?: true,
            widgetHideFieldName = prefs[Keys.WIDGET_HIDE_FIELD_NAME] ?: false,
        )
    }

    suspend fun setThemeMode(mode: ThemeMode) {
        context.sportyDataStore.edit { it[Keys.THEME_MODE] = mode.storageKey }
    }

    suspend fun setOnboardingSeen(seen: Boolean) {
        context.sportyDataStore.edit { it[Keys.ONBOARDING_SEEN] = seen }
    }

    suspend fun setManualAreaId(areaId: String) {
        context.sportyDataStore.edit { it[Keys.MANUAL_AREA_ID] = areaId }
    }

    suspend fun setTtsEnabled(enabled: Boolean) {
        context.sportyDataStore.edit { it[Keys.TTS_ENABLED] = enabled }
    }

    suspend fun setReminderEnabled(enabled: Boolean) {
        context.sportyDataStore.edit { it[Keys.REMINDER_ENABLED] = enabled }
    }

    suspend fun setWidgetHideFieldName(hide: Boolean) {
        context.sportyDataStore.edit { it[Keys.WIDGET_HIDE_FIELD_NAME] = hide }
    }
}
