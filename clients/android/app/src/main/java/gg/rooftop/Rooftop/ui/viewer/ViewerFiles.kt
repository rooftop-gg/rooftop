package gg.rooftop.Rooftop.ui.viewer

import android.content.ClipData
import android.content.ClipboardManager
import android.content.ComponentName
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.webkit.MimeTypeMap
import androidx.annotation.RequiresApi
import androidx.core.content.FileProvider
import gg.rooftop.Rooftop.MainActivity
import gg.rooftop.Rooftop.core.model.FileRef
import gg.rooftop.Rooftop.core.model.MediaUrls
import java.io.File
import java.io.IOException
import java.util.Locale
import java.util.UUID
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

enum class ViewerKind { IMAGE, VIDEO, AUDIO, PDF, TEXT, OTHER }

/** A file as the viewer shows it. [url] is what the server keeps: locked when [encrypted]. */
data class ViewerItem(
    val id: String,
    val name: String,
    val type: String,
    val url: String,
    val size: Long? = null,
    val width: Int = 0,
    val height: Int = 0,
    val alt: String? = null,
    val poster: String? = null,
    val encrypted: Boolean = false,
    /** Whether [name] is the one it was sent with, or one made up to write it on the phone. */
    val named: Boolean = true,
) {
    val kind: ViewerKind = viewerKindOf(name, type)
    val isMarkdown: Boolean = isMarkdownFile(name, type)
}

/** What was opened: the pictures and videos of one message, or one document alone. */
data class ViewerAlbum(val items: List<ViewerItem>, val start: Int = 0)

/** Same list as on the web (`PREVIEW_TEXT_EXTS`). */
private val TEXT_ENDS = setOf("txt", "md", "markdown", "json", "csv", "log", "yaml", "yml", "toml", "xml", "ini")
internal const val VIEWER_TEXT_MAX_BYTES = 512L * 1024L

internal fun viewerKindOf(name: String, type: String): ViewerKind {
    val mime = type.substringBefore(';').trim().lowercase(Locale.ROOT)
    val end = name.substringAfterLast('.', "").lowercase(Locale.ROOT)
    return when {
        mime.startsWith("image/") -> ViewerKind.IMAGE
        mime.startsWith("video/") -> ViewerKind.VIDEO
        mime.startsWith("audio/") -> ViewerKind.AUDIO
        mime == "application/pdf" || end == "pdf" -> ViewerKind.PDF
        mime.startsWith("text/") || mime == "application/json" || end in TEXT_ENDS -> ViewerKind.TEXT
        else -> ViewerKind.OTHER
    }
}

internal fun viewerItemOf(file: FileRef, baseUrl: String, isHome: Boolean): ViewerItem? {
    val url = MediaUrls.fileUrl(baseUrl, isHome, file.id) ?: return null
    return ViewerItem(file.id, viewerFileName(file.name, file.type), file.type, url, file.size, file.width, file.height, file.alt, MediaUrls.fileUrl(baseUrl, isHome, file.poster), file.encrypted, !file.name.isNullOrBlank())
}

/**
 * The album of a message, open on [opened]. A picture its sender covered, and that was not uncovered, is not in it: turning
 * the pages would show it.
 */
internal fun viewerAlbumOf(files: List<FileRef>, opened: String, uncovered: Collection<String>, baseUrl: String, isHome: Boolean): ViewerAlbum? {
    val one = files.firstOrNull { it.id == opened }?.let { viewerItemOf(it, baseUrl, isHome) } ?: return null
    if (one.kind != ViewerKind.IMAGE && one.kind != ViewerKind.VIDEO) return ViewerAlbum(listOf(one))
    val all = files.filter { it.id == opened || !it.isCovered || it.id in uncovered }
        .mapNotNull { viewerItemOf(it, baseUrl, isHome) }
        .filter { it.kind == ViewerKind.IMAGE || it.kind == ViewerKind.VIDEO }
        .distinctBy { it.id }
    return ViewerAlbum(all, all.indexOfFirst { it.id == opened }.coerceAtLeast(0))
}

/** A GIF of the picker is an address written in the message, not a file of the server. */
internal fun viewerAlbumOfGif(url: String): ViewerAlbum =
    ViewerAlbum(listOf(ViewerItem(id = url, name = "Rooftop.gif", type = "image/gif", url = url, named = false)))

/** A name the phone can write: the file's own, without what would take it to another folder. */
internal fun viewerFileName(name: String?, type: String): String {
    val end = endOf(type)
    val clean = name.orEmpty().substringAfterLast('/').substringAfterLast('\\')
        .filter { !it.isISOControl() && it !in "<>:\"|?*" }.trim().trimStart('.')
    if (clean.isEmpty()) return "Rooftop${end?.let { ".$it" }.orEmpty()}"
    val tail = clean.substringAfterLast('.', "").takeIf { it.length in 1..10 && '.' in clean }
    val head = (if (tail == null) clean else clean.dropLast(tail.length + 1)).take(100)
    return (tail ?: end)?.let { "$head.$it" } ?: head
}

private fun endOf(type: String): String? = when (val mime = type.substringBefore(';').trim().lowercase(Locale.ROOT)) {
    "image/jpeg" -> "jpg"
    "image/png", "image/gif", "image/webp", "video/mp4", "video/webm", "application/pdf" -> mime.substringAfter('/')
    "video/quicktime" -> "mov"
    "text/plain" -> "txt"
    else -> null
}

/** The bytes as words, whatever the mark at their start says. */
internal fun viewerText(bytes: ByteArray): String {
    fun at(i: Int) = bytes.getOrNull(i)?.toInt()?.and(0xFF)
    return when {
        at(0) == 0xEF && at(1) == 0xBB && at(2) == 0xBF -> String(bytes, 3, bytes.size - 3, Charsets.UTF_8)
        at(0) == 0xFF && at(1) == 0xFE -> String(bytes, 2, bytes.size - 2, Charsets.UTF_16LE)
        at(0) == 0xFE && at(1) == 0xFF -> String(bytes, 2, bytes.size - 2, Charsets.UTF_16BE)
        else -> String(bytes, Charsets.UTF_8)
    }
}

/** The lines a list draws one by one; one without end is cut, the screen would stop on it. */
internal fun viewerLines(text: String): List<String> =
    text.replace("\r\n", "\n").split('\n').flatMap { if (it.length <= 2000) listOf(it) else it.chunked(2000) }

/** What was handed to other apps, newest first: kept for a day, and never more than [most] bytes beside the last one. */
internal fun viewerSharedToDrop(kept: List<Triple<String, Long, Long>>, now: Long, most: Long = 200L * 1024 * 1024): List<String> {
    var held = 0L
    return kept.sortedByDescending { it.second }.filterIndexed { i, (_, at, bytes) ->
        held += bytes
        i > 0 && (now - at > 24 * 3600_000L || held > most)
    }.map { it.first }
}

/**
 * The files of one opening of the viewer, in clear, in a folder that goes with it. What another app is given is a copy in
 * `cache/shared`, the only folder it can read, since that app opens it long after the viewer is closed.
 */
class ViewerFiles(private val cache: File, private val fetch: suspend (ViewerItem, File) -> Boolean) {
    private val folder = File(File(cache, OPEN), UUID.randomUUID().toString())
    private val one = Mutex()

    /** The file itself, fetched and unlocked once; null when it cannot be had. */
    suspend fun file(item: ViewerItem): File? = one.withLock {
        withContext(Dispatchers.IO) {
            val place = File(folder, UUID.nameUUIDFromBytes(item.id.toByteArray()).toString())
            val whole = File(place, item.name)
            if (whole.isFile) return@withContext whole
            place.mkdirs()
            val part = File(place, "part")
            val had = runCatching { fetch(item, part) && part.isFile && part.renameTo(whole) }
            if (had.getOrDefault(false)) whole else {
                part.delete()
                had.exceptionOrNull()?.let { if (it is kotlinx.coroutines.CancellationException) throw it }
                null
            }
        }
    }

    /** A copy other apps can read, with the file's real name. */
    suspend fun handedOut(item: ViewerItem): File? {
        val from = file(item) ?: return null
        return withContext(Dispatchers.IO) {
            runCatching {
                val shared = File(cache, SHARED)
                val to = File(File(shared, UUID.randomUUID().toString()).apply { mkdirs() }, item.name)
                from.copyTo(to)
                tidy(cache)
                to
            }.getOrNull()
        }
    }

    fun close() {
        folder.deleteRecursively()
    }

    companion object {
        private const val OPEN = "viewer"
        internal const val SHARED = "shared"

        private fun tidy(cache: File) {
            val folders = File(cache, SHARED).listFiles().orEmpty().map { Triple(it.name, it.lastModified(), it.walkTopDown().filter(File::isFile).sumOf(File::length)) }
            viewerSharedToDrop(folders, System.currentTimeMillis()).forEach { File(File(cache, SHARED), it).deleteRecursively() }
        }

        /** When the app starts: an app closed by the system left its open files behind. */
        fun sweep(cache: File) {
            File(cache, OPEN).deleteRecursively()
            tidy(cache)
        }

        /** On sign-out: nothing of the account stays readable. */
        fun forget(cache: File) {
            File(cache, OPEN).deleteRecursively()
            File(cache, SHARED).deleteRecursively()
        }
    }
}

internal fun viewerMime(item: ViewerItem): String {
    val mime = item.type.substringBefore(';').trim().lowercase(Locale.ROOT)
    if (mime.isNotEmpty() && mime != "application/octet-stream") return mime
    return MimeTypeMap.getSingleton().getMimeTypeFromExtension(item.name.substringAfterLast('.', "").lowercase(Locale.ROOT)) ?: "application/octet-stream"
}

private fun addressOf(context: Context, file: File): Uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)

/** The real file goes to the app chosen, never its address on the server. */
internal fun viewerShareIntent(context: Context, item: ViewerItem, file: File): Intent {
    val uri = addressOf(context, file)
    val send = Intent(Intent.ACTION_SEND)
        .setType(viewerMime(item))
        .putExtra(Intent.EXTRA_STREAM, uri)
        .putExtra(Intent.EXTRA_TITLE, item.name)
        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    // The rights to read it follow the clip, through the system's list of apps.
    send.clipData = ClipData.newRawUri(item.name, uri)
    return Intent.createChooser(send, null)
        // Rooftop takes nothing from its own files: it has « Transfer » for that.
        .putExtra(Intent.EXTRA_EXCLUDE_COMPONENTS, arrayOf(ComponentName(context, MainActivity::class.java)))
}

/** The clipboard carries a million bytes at most, for all apps: a longer text goes as a file, read as text where it is pasted. */
private const val CLIP_TEXT_MAX = 100_000

internal fun viewerCopy(context: Context, item: ViewerItem, file: File, text: String?): Boolean = runCatching {
    val clip = if (text != null && text.length <= CLIP_TEXT_MAX) ClipData.newPlainText(item.name, text)
    else ClipData(item.name, arrayOf(viewerMime(item)), ClipData.Item(addressOf(context, file)))
    (context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager).setPrimaryClip(clip)
}.isSuccess

/** Into the gallery for a picture or a video, into Downloads for the rest. Asks for no permission: the phone's own store takes it. */
@RequiresApi(Build.VERSION_CODES.Q)
internal suspend fun viewerSave(context: Context, item: ViewerItem, file: File): Boolean = withContext(Dispatchers.IO) {
    val mime = viewerMime(item)
    val (table, folder) = when (item.kind) {
        ViewerKind.IMAGE -> MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY) to Environment.DIRECTORY_PICTURES
        ViewerKind.VIDEO -> MediaStore.Video.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY) to Environment.DIRECTORY_MOVIES
        else -> MediaStore.Downloads.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY) to Environment.DIRECTORY_DOWNLOADS
    }
    val store = context.contentResolver
    var made: Uri? = null
    runCatching {
        val row = ContentValues().apply {
            put(MediaStore.MediaColumns.DISPLAY_NAME, item.name)
            put(MediaStore.MediaColumns.MIME_TYPE, mime)
            put(MediaStore.MediaColumns.RELATIVE_PATH, "$folder/Rooftop")
            put(MediaStore.MediaColumns.IS_PENDING, 1)
        }
        val uri = store.insert(table, row) ?: throw IOException("no_row")
        made = uri
        viewerWrite(context, file, uri)
        store.update(uri, ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }, null, null)
    }.onFailure { made?.let { runCatching { store.delete(it, null, null) } } }.isSuccess
}

internal fun viewerWrite(context: Context, file: File, to: Uri) {
    (context.contentResolver.openOutputStream(to, "w") ?: throw IOException("no_stream")).use { out -> file.inputStream().use { it.copyTo(out) } }
}
