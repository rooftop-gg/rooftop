package gg.rooftop.Rooftop.core.storage

import gg.rooftop.Rooftop.core.model.Outbox
import gg.rooftop.Rooftop.core.model.OutgoingMessage
import java.io.File
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.Json

/**
 * Where messages on their way wait with their files: a folder per account, out of any backup, everything in it sealed
 * (AES-256-GCM) with the key that already protects the account's encrypted conversations, itself kept by the phone's
 * keystore ([keyOf], 32 bytes). Without that key nothing is written: it waits in memory.
 */
class OutboxStore(private val root: File, private val keyOf: (account: String) -> ByteArray?) : Outbox.Store {
    /** Everything is written: a default left out is worked out again when read, and a message would change its time. */
    private val json = Json { ignoreUnknownKeys = true; encodeDefaults = true }
    private val list = ListSerializer(OutgoingMessage.serializer())
    private val turn = Mutex()
    private val inMemory = ConcurrentHashMap<String, ByteArray>()

    override suspend fun load(account: String): List<OutgoingMessage> = io {
        runCatching { read(account, QUEUE)?.let { json.decodeFromString(list, it.decodeToString()) } }.getOrNull().orEmpty()
    }

    override suspend fun save(account: String, messages: List<OutgoingMessage>) = io {
        if (messages.isEmpty()) File(folder(account), QUEUE).delete()
        else write(account, QUEUE, json.encodeToString(list, messages).encodeToByteArray())
        Unit
    }

    suspend fun keep(account: String, localId: String, bytes: ByteArray) = io {
        if (!write(account, localId, bytes)) inMemory[localId] = bytes
    }

    suspend fun bytes(account: String, localId: String): ByteArray? = io {
        inMemory[localId] ?: runCatching { read(account, localId) }.getOrNull()
    }

    /** Keeps a large public file (>= 16 MiB, up to 1100 MiB) on disk without loading it into RAM. */
    suspend fun keepRawFile(account: String, localId: String, populate: (File) -> Unit): File? = io {
        runCatching {
            val dir = folder(account).apply { mkdirs() }
            val part = File(dir, localId + RAW + PART)
            val dest = File(dir, localId + RAW)
            part.delete()
            populate(part)
            if (part.isFile && part.length() > 0L) {
                dest.delete()
                if (part.renameTo(dest)) dest else null
            } else {
                part.delete()
                null
            }
        }.getOrNull()
    }

    suspend fun rawFile(account: String, localId: String): File? = io {
        File(folder(account), localId + RAW).takeIf { it.isFile && it.length() > 0L }
    }

    suspend fun keepHdOrig(account: String, localId: String, bytes: ByteArray) = io {
        val key = localId + HD
        if (!write(account, key, bytes)) inMemory[key] = bytes
    }

    suspend fun hdOrigBytes(account: String, localId: String): ByteArray? = io {
        val key = localId + HD
        inMemory[key] ?: runCatching { read(account, key) }.getOrNull()
    }

    /** Files of messages written, taken off or never sent go. */
    suspend fun keepOnly(account: String, localIds: Set<String>) = io {
        inMemory.keys.retainAll { k -> k.removeSuffix(HD) in localIds }
        folder(account).listFiles()?.filter { f ->
            val base = f.name.removeSuffix(PART).removeSuffix(RAW).removeSuffix(HD)
            f.name != QUEUE && base !in localIds
        }?.forEach { it.delete() }
        Unit
    }

    suspend fun erase(account: String) = io {
        inMemory.clear()
        folder(account).deleteRecursively()
        Unit
    }

    private suspend fun <T> io(work: () -> T): T = withContext(Dispatchers.IO) { turn.withLock { work() } }

    private fun folder(account: String) =
        File(root, MessageDigest.getInstance("SHA-256").digest(account.toByteArray()).take(16).joinToString("") { "%02x".format(it) })

    private fun write(account: String, name: String, bytes: ByteArray): Boolean = runCatching {
        val key = keyOf(account) ?: return false
        val folder = folder(account).apply { mkdirs() }
        val cipher = Cipher.getInstance(CIPHER).apply { init(Cipher.ENCRYPT_MODE, SecretKeySpec(key, "AES")); updateAAD(name.toByteArray()) }
        // Whole or not at all: the app may be killed at any moment.
        val part = File(folder, name + PART)
        part.outputStream().use { it.write(cipher.iv); it.write(cipher.doFinal(bytes)); it.fd.sync() }
        part.renameTo(File(folder, name))
    }.getOrDefault(false)

    private fun read(account: String, name: String): ByteArray? {
        val sealed = File(folder(account), name).takeIf { it.isFile }?.readBytes() ?: return null
        val key = keyOf(account) ?: return null
        val cipher = Cipher.getInstance(CIPHER).apply { init(Cipher.DECRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, sealed, 0, IV)); updateAAD(name.toByteArray()) }
        return cipher.doFinal(sealed, IV, sealed.size - IV)
    }

    companion object {
        const val FOLDER = "outbox"
        private const val QUEUE = "queue"
        private const val PART = ".part"
        private const val RAW = ".raw"
        private const val HD = ".hd"
        private const val CIPHER = "AES/GCM/NoPadding"
        private const val IV = 12
    }
}
