package gg.rooftop.Rooftop.core.net

import gg.rooftop.Rooftop.core.model.FileRef
import gg.rooftop.Rooftop.core.model.MediaUrls
import gg.rooftop.Rooftop.core.model.SOUND_BYTES
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runInterruptible
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.IOException
import java.io.InputStream
import java.util.concurrent.TimeUnit

private const val SOUND_WAIT_S = 20L

/** Someone's own sound. Given up as soon as it is heavier than a sound may be, whatever the server said of it. */
suspend fun RooftopHttp.downloadSound(file: String): ByteArray = runInterruptible(Dispatchers.IO) {
    val url = MediaUrls.fileUrl(frontUrl, true, file) ?: throw IOException("bad_url")
    val call = client.newCall(Request.Builder().url(url).header("User-Agent", "RooftopAndroid/$appVersion").build())
    call.timeout().timeout(SOUND_WAIT_S, TimeUnit.SECONDS)
    call.execute().use { res ->
        if (!res.isSuccessful) throw IOException("download_http_${res.code}")
        res.body?.byteStream()?.readAtMost(SOUND_BYTES) ?: throw IOException("download_empty")
    }
}

/** A sound of one's own. Only `?sound` lets it be one: the server then holds it to the weight of a sound. */
suspend fun RooftopHttp.uploadSound(wav: ByteArray, uploadToken: String): Result<FileRef> = runCatching {
    Request.Builder()
        .url("${frontUrl.trimEnd('/')}/api/home/files".toHttpUrl().newBuilder().addQueryParameter("sound", null).build())
        .header("Authorization", "Bearer $uploadToken")
        .post(wav.toRequestBody("audio/wav".toMediaType()))
        .build()
}.fold({ sendFile(it) }, { Result.failure(it) })

/** What comes, unless it is more than [max]. */
internal fun InputStream.readAtMost(max: Int): ByteArray {
    val kept = ByteArray(max + 1)
    var count = 0
    while (count <= max) {
        val some = read(kept, count, kept.size - count)
        if (some < 0) return kept.copyOf(count)
        count += some
    }
    throw IOException("sound_too_heavy")
}
