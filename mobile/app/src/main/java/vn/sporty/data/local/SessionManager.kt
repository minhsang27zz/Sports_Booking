package vn.sporty.data.local

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import androidx.core.content.edit
import com.google.gson.Gson
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import vn.sporty.domain.model.AuthSession
import vn.sporty.domain.model.CustomerProfile

class SessionManager(private val context: Context) {
    private val prefs = context.getSharedPreferences("sporty_secure_session", Context.MODE_PRIVATE)
    private val gson = Gson()
    private val alias = "sporty-session-v2"

    private fun getOrCreateKey(): SecretKey {
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        val existing = ks.getKey(alias, null) as? SecretKey
        if (existing != null) return existing
        val spec = KeyGenParameterSpec.Builder(
            alias,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build()
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        generator.init(spec)
        return generator.generateKey()
    }

    private fun encrypt(plain: String): String {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, getOrCreateKey())
        val iv = cipher.iv
        val ciphertext = cipher.doFinal(plain.toByteArray(Charsets.UTF_8))
        return Base64.encodeToString(iv + ciphertext, Base64.NO_WRAP)
    }

    private fun decrypt(encoded: String): String? {
        val bytes = Base64.decode(encoded, Base64.NO_WRAP)
        if (bytes.size <= 12) return null
        val iv = bytes.copyOfRange(0, 12)
        val body = bytes.copyOfRange(12, bytes.size)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, getOrCreateKey(), GCMParameterSpec(128, iv))
        return String(cipher.doFinal(body), Charsets.UTF_8)
    }

    @Synchronized
    fun saveSession(session: AuthSession) {
        val payload = gson.toJson(session)
        runCatching {
            prefs.edit { putString("session_blob", encrypt(payload)) }
        }.onFailure {
            clear()
        }
    }

    @Synchronized
    fun readSession(): AuthSession? {
        val blob = prefs.getString("session_blob", null) ?: return null
        val raw = runCatching { decrypt(blob) }.getOrNull() ?: return null
        return runCatching {
            val parsed = gson.fromJson(raw, AuthSession::class.java)
            if (parsed?.token.isNullOrBlank() || parsed?.user == null) null else parsed
        }.getOrNull()
    }

    @Synchronized
    fun updateProfile(profile: CustomerProfile) {
        val current = readSession() ?: return
        saveSession(current.copy(user = profile))
    }

    @Synchronized
    fun readToken(): String? = readSession()?.token

    @Synchronized
    fun clear() {
        prefs.edit { remove("session_blob") }
    }
}
