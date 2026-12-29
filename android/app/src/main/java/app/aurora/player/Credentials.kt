package app.aurora.player

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** The chosen server, and the player's app key for the account signed in there. The key is encrypted with one that never leaves Android's key store. */
class Credentials(context: Context) {
    private val prefs = context.getSharedPreferences("pairing", Context.MODE_PRIVATE)

    val server: String? get() = prefs.getString("server", null)

    val appKey: String? get() = cached ?: read().also { cached = it }

    /** The key's own name on the server, to remove it by. Not a secret. */
    val appKeyId: String? get() = prefs.getString("keyId", null)

    /** Whose key it is. */
    val account: String? get() = prefs.getString("account", null)

    fun useServer(address: String) {
        clear()
        prefs.edit().putString("server", address).commit()
    }

    fun saveKey(appKey: String, id: String, account: String) {
        val cipher = Cipher.getInstance(TRANSFORMATION).apply { init(Cipher.ENCRYPT_MODE, secret()) }
        val sealed = cipher.iv + cipher.doFinal(appKey.toByteArray())
        prefs.edit().putString("key", Base64.encodeToString(sealed, Base64.NO_WRAP)).putString("keyId", id).putString("account", account).commit()
        cached = appKey
    }

    /** Signed out. The server stays chosen. */
    fun clearKey() {
        prefs.edit().remove("key").remove("keyId").remove("account").commit()
        cached = null
    }

    fun clear() {
        prefs.edit().clear().commit()
        cached = null
    }

    private fun read(): String? = runCatching {
        val sealed = Base64.decode(prefs.getString("key", null) ?: return null, Base64.NO_WRAP)
        Cipher.getInstance(TRANSFORMATION)
            .apply { init(Cipher.DECRYPT_MODE, secret(), GCMParameterSpec(128, sealed, 0, IV_BYTES)) }
            .doFinal(sealed, IV_BYTES, sealed.size - IV_BYTES)
            .decodeToString()
    }.getOrNull() // a restored or damaged key reads as "not paired"

    private fun secret(): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getKey(ALIAS, null) as? SecretKey)?.let { return it }
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").apply {
            init(
                KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .build(),
            )
        }.generateKey()
    }

    private companion object {
        /** Shared by every instance: decrypting on each request would be wasteful. */
        @Volatile var cached: String? = null
        const val ALIAS = "aurora-app-key"
        const val TRANSFORMATION = "AES/GCM/NoPadding"
        const val IV_BYTES = 12
    }
}
