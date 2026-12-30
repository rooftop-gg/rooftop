package gg.rooftop.Rooftop.core.storage

import java.security.SecureRandom
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * The 32-byte keys that seal each account's encrypted states, wrapped with a key that never leaves the phone's keystore.
 *
 * A key that is lost, or replaced once something is sealed with it, locks those states for good. So a key is handed out
 * only once it is written to the disk, only one is ever made at a time, and nothing that may still open a state is
 * replaced.
 */
internal class E2eeStorageKeys(
    private val store: Store,
    private val keystore: Keystore,
    /** Whether anything was sealed on this phone. */
    private val hasStates: () -> Boolean,
) {
    interface Store {
        fun owners(): Set<String>
        fun wrapped(owner: String): ByteArray?
        /** Returns once it is on the disk, false when it could not be written. Null takes it away. */
        fun keep(owner: String, wrapped: ByteArray?): Boolean
    }

    interface Keystore {
        fun existing(): SecretKey?
        fun make(): SecretKey
    }

    /** The key of [owner] if there is one that opens. Never makes anything. */
    fun read(owner: String): ByteArray? = synchronized(TURN) {
        if (owner.isBlank()) return null
        runCatching {
            val wrapped = store.wrapped(owner) ?: return null
            keystore.existing()?.let { unwrap(it, wrapped) }
        }.getOrNull()
    }

    /** The key of [owner], made the first time. Null rather than a new one while an old one may still be needed. */
    fun readOrMake(owner: String): ByteArray? = synchronized(TURN) {
        if (owner.isBlank()) return null
        runCatching {
            val found = keystore.existing()
            val wrapped = store.wrapped(owner)
            // An error of the keystore ends here: only a key that is surely not the right one may be replaced.
            if (found != null && wrapped != null) unwrap(found, wrapped)?.let { return it }
            if (wrapped != null && hasStates()) return null
            // The keystore does not find its key: a new one under the same name would end what the others wrapped.
            if (found == null && store.owners().isNotEmpty() && hasStates()) return null
            val key = ByteArray(KEY_BYTES).also { SecureRandom().nextBytes(it) }
            if (store.keep(owner, wrap(found ?: keystore.make(), key))) key
            else {
                // It would be gone at the next start, with all it had sealed.
                store.keep(owner, null)
                null
            }
        }.getOrNull()
    }

    private fun wrap(master: SecretKey, key: ByteArray): ByteArray {
        val cipher = Cipher.getInstance(CIPHER).apply { init(Cipher.ENCRYPT_MODE, master) }
        return cipher.iv + cipher.doFinal(key)
    }

    /** Null when it was wrapped with another key. Throws when the keystore could not answer. */
    private fun unwrap(master: SecretKey, wrapped: ByteArray): ByteArray? {
        if (wrapped.size <= IV_BYTES) return null
        val cipher = Cipher.getInstance(CIPHER).apply { init(Cipher.DECRYPT_MODE, master, GCMParameterSpec(128, wrapped, 0, IV_BYTES)) }
        return try {
            cipher.doFinal(wrapped, IV_BYTES, wrapped.size - IV_BYTES).takeIf { it.size == KEY_BYTES }
        } catch (_: AEADBadTagException) {
            null
        }
    }

    private companion object {
        /** One for the whole app: the notifications open the same keys from their own [AppPrefs]. */
        val TURN = Any()
        const val CIPHER = "AES/GCM/NoPadding"
        const val IV_BYTES = 12
        const val KEY_BYTES = 32
    }
}
