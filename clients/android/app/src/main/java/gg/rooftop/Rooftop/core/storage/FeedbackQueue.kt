package gg.rooftop.Rooftop.core.storage

import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import java.io.File
import java.io.FileOutputStream
import java.io.IOException

/** Only the submitted content. Authentication is obtained again on delivery. */
@Serializable
internal data class PendingFeedback(
    val owner: String, val id: String, val text: String, val shots: List<String>,
    val video: String?, val spoken: Boolean, val view: String, val size: String,
    val diagnostics: String, val language: String,
)

internal fun retryFeedback(error: Throwable): Boolean {
    if (error !is IOException) return false
    val code = error.message?.removePrefix("feedback_http_")?.toIntOrNull() ?: return true
    return code == 408 || code == 429 || code in 500..599
}

internal fun feedbackRetryMs(attempt: Int): Long =
    (60_000L shl attempt.coerceIn(0, 6)).coerceAtMost(3_600_000L)

internal fun feedbackPass(pass: String?): String =
    pass?.takeIf { it.isNotBlank() } ?: throw IOException("feedback_pass_unavailable")

/** One sealed file per report. Refuse overflow instead of silently evicting an older submission. */
internal class FeedbackQueue(
    private val dir: File,
    private val cipher: OutboxCipher = KeystoreOutboxCipher("rooftop_feedback_v1"),
    private val maxBytes: Long = 32L * 1024 * 1024,
) {
    @Volatile var generation = 0
        private set

    private fun files() = dir.listFiles()?.filter { it.extension == "queued" }?.sortedBy { it.lastModified() }.orEmpty()

    @Synchronized fun save(item: PendingFeedback, session: Int = generation) {
        check(session == generation)
        require(item.owner.isNotBlank())
        val name = java.util.UUID.fromString(item.id).toString()
        val files = files()
        if (files.size >= 5) throw IOException("feedback_full")
        val bytes = cipher.seal(Json.encodeToString(item).encodeToByteArray())
        if (files.sumOf { it.length() } + bytes.size > maxBytes) throw IOException("feedback_full")
        dir.mkdirs()
        val tmp = File(dir, "pending.tmp")
        try {
            FileOutputStream(tmp).use { it.write(bytes); it.fd.sync() }
            if (!tmp.renameTo(File(dir, "$name.queued"))) throw IOException("feedback_write")
        } finally {
            tmp.delete()
        }
    }

    @Synchronized fun next(owner: String): PendingFeedback? {
        if (owner.isBlank()) return null
        for (file in files()) {
            val item = try {
                Json.decodeFromString<PendingFeedback>(cipher.open(file.readBytes()).decodeToString())
            } catch (_: IOException) {
                // Storage may be temporarily inaccessible. Try it again on a later pass.
                continue
            } catch (_: Exception) {
                null
            }
            if (item == null || item.id != file.nameWithoutExtension || item.owner.isBlank()) {
                file.renameTo(File(dir, "${file.nameWithoutExtension}.invalid"))
                continue
            }
            if (item.owner == owner) return item
        }
        return null
    }

    @Synchronized fun remove(item: PendingFeedback) {
        val file = File(dir, "${java.util.UUID.fromString(item.id)}.queued")
        if (file.exists() && !file.delete()) throw IOException("feedback_remove")
    }

    @Synchronized fun clear() { generation++; dir.deleteRecursively() }
}
