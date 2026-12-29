package gg.rooftop.Rooftop.core.media

import android.content.Context
import android.media.MediaCodecInfo
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMetadataRetriever
import android.net.Uri
import androidx.annotation.OptIn
import androidx.media3.common.Effect
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.util.UnstableApi
import androidx.media3.effect.FrameDropEffect
import androidx.media3.effect.Presentation
import androidx.media3.transformer.AudioEncoderSettings
import androidx.media3.transformer.Composition
import androidx.media3.transformer.DefaultEncoderFactory
import androidx.media3.transformer.EditedMediaItem
import androidx.media3.transformer.EditedMediaItemSequence
import androidx.media3.transformer.Effects
import androidx.media3.transformer.ExportException
import androidx.media3.transformer.ExportResult
import androidx.media3.transformer.ProgressHolder
import androidx.media3.transformer.Transformer
import androidx.media3.transformer.VideoEncoderSettings
import java.io.File
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * A video too heavy for the server, made again at the best picture that fits: same length, H.264 and AAC, which every
 * app and browser plays. The rules are the iPhone's (`VideoFitter.swift`).
 */
object VideoFitter {
    data class Plan(val width: Int, val height: Int, val fps: Int, val videoBitrate: Int, val audioBitrate: Int)

    class TooLong : Exception("video_too_long")
    class Unreadable(cause: Throwable? = null) : Exception("read_failed", cause)
    class NotWanted : Exception("not_wanted")

    private class Source(val width: Int, val height: Int, val fps: Double, val seconds: Double, val hasAudio: Boolean)

    /** Below this the picture is mush: better to say the video is too long. */
    private const val LOWEST_BITRATE = 300_000.0

    fun plan(width: Int, height: Int, fps: Double, seconds: Double, hasAudio: Boolean, limit: Long): Plan? {
        if (width <= 0 || height <= 0 || !(seconds > 0) || seconds.isInfinite()) return null
        // What the encoder overshoots and the file's own tables take.
        val budget = limit * 8 * 0.9 / seconds
        val audio = if (!hasAudio) 0 else if (budget > 1_000_000) 128_000 else 64_000
        val video = min(budget - audio, 8_000_000.0)
        if (video < LOWEST_BITRATE) return null
        val longest = if (video >= 5_000_000) 1920 else if (video >= 2_000_000) 1280 else if (video >= 900_000) 960 else 640
        val scale = min(1.0, longest.toDouble() / max(width, height))
        fun even(side: Int) = max(2, (side * scale / 2).roundToInt() * 2)
        val ceiling = if (video >= 5_000_000) 60.0 else 30.0
        return Plan(even(width), even(height), min(if (fps > 0) fps else 30.0, ceiling).roundToInt(), video.toInt(), audio)
    }

    /** Writes the lighter copy in [out]. [wanted] is asked all along: a file taken off stops there. */
    suspend fun fit(context: Context, uri: Uri, out: File, limit: Long, wanted: () -> Boolean, onProgress: (Float) -> Unit) {
        val source = withContext(Dispatchers.IO) { read(context, uri) }
        val part = File(out.path + ".part")
        try {
            // The encoder aims at a rate, it does not promise one: a scene that overshoots is made again, lower by as much.
            var share = 1.0
            repeat(3) { round ->
                val plan = plan(source.width, source.height, source.fps, source.seconds, source.hasAudio, (limit * share).toLong())
                    ?: throw TooLong()
                encode(context, uri, part, source, plan, strict = round > 0, wanted, onProgress)
                val size = part.length()
                if (size in 1..limit && part.renameTo(out)) return
                share *= min(0.75, limit * 0.9 / max(1, size))
            }
            throw TooLong()
        } finally {
            part.delete()
        }
    }

    private fun read(context: Context, uri: Uri): Source {
        val about = MediaMetadataRetriever()
        try {
            about.setDataSource(context, uri)
            fun number(key: Int) = about.extractMetadata(key)?.toDoubleOrNull() ?: 0.0
            val width = number(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH).toInt()
            val height = number(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT).toInt()
            val seconds = number(MediaMetadataRetriever.METADATA_KEY_DURATION) / 1000
            if (width <= 0 || height <= 0 || seconds <= 0) throw Unreadable()
            val sideways = number(MediaMetadataRetriever.METADATA_KEY_VIDEO_ROTATION).toInt() % 180 != 0
            val hasAudio = about.extractMetadata(MediaMetadataRetriever.METADATA_KEY_HAS_AUDIO) == "yes"
            return Source(if (sideways) height else width, if (sideways) width else height, pace(context, uri), seconds, hasAudio)
        } catch (e: Unreadable) {
            throw e
        } catch (e: Exception) {
            throw Unreadable(e)
        } finally {
            runCatching { about.release() }
        }
    }

    /** Pictures per second, 0 when the file does not say. */
    private fun pace(context: Context, uri: Uri): Double {
        val tracks = MediaExtractor()
        return try {
            tracks.setDataSource(context, uri, null)
            (0 until tracks.trackCount).map(tracks::getTrackFormat)
                .firstOrNull { it.getString(MediaFormat.KEY_MIME)?.startsWith("video/") == true }
                ?.getInteger(MediaFormat.KEY_FRAME_RATE)?.toDouble() ?: 0.0
        } catch (_: Exception) {
            0.0
        } finally {
            tracks.release()
        }
    }

    @OptIn(UnstableApi::class)
    private suspend fun encode(
        context: Context, uri: Uri, out: File, source: Source, plan: Plan, strict: Boolean, wanted: () -> Boolean, onProgress: (Float) -> Unit,
    ) = withContext(Dispatchers.Main) {
        val pictures = buildList<Effect> {
            if (source.fps <= 0 || source.fps > plan.fps + 1) add(FrameDropEffect.createDefaultFrameDropEffect(plan.fps.toFloat()))
            add(Presentation.createForWidthAndHeight(plan.width, plan.height, Presentation.LAYOUT_SCALE_TO_FIT))
        }
        val item = EditedMediaItem.Builder(MediaItem.fromUri(uri)).setEffects(Effects(emptyList(), pictures)).build()
        val whole = if (source.hasAudio) EditedMediaItemSequence.withAudioAndVideoFrom(listOf(item)) else EditedMediaItemSequence.withVideoFrom(listOf(item))
        // An HDR picture is brought to the colours every screen shows.
        val composition = Composition.Builder(whole).setHdrMode(Composition.HDR_MODE_TONE_MAP_HDR_TO_SDR_USING_OPEN_GL).build()
        val rate = VideoEncoderSettings.Builder().setBitrate(plan.videoBitrate)
        // Left free, a phone's encoder holds a least quality and goes over the rate on a busy picture.
        if (strict) rate.setBitrateMode(MediaCodecInfo.EncoderCapabilities.BITRATE_MODE_CBR)
        val encoders = DefaultEncoderFactory.Builder(context).setRequestedVideoEncoderSettings(rate.build())
        if (source.hasAudio) encoders.setRequestedAudioEncoderSettings(AudioEncoderSettings.Builder().setBitrate(plan.audioBitrate).build())
        val done = CompletableDeferred<Unit>()
        val transformer = Transformer.Builder(context)
            .setVideoMimeType(MimeTypes.VIDEO_H264)
            .setAudioMimeType(MimeTypes.AUDIO_AAC)
            .setEncoderFactory(encoders.build())
            .addListener(object : Transformer.Listener {
                override fun onCompleted(composition: Composition, exportResult: ExportResult) { done.complete(Unit) }
                override fun onError(composition: Composition, exportResult: ExportResult, exportException: ExportException) {
                    done.completeExceptionally(Unreadable(exportException))
                }
            })
            .build()
        coroutineScope {
            transformer.start(composition, out.path)
            val watch = launch {
                val at = ProgressHolder()
                while (true) {
                    delay(200)
                    if (!wanted()) done.completeExceptionally(NotWanted())
                    if (transformer.getProgress(at) == Transformer.PROGRESS_STATE_AVAILABLE) onProgress(at.progress / 100f)
                }
            }
            try {
                done.await()
            } finally {
                watch.cancel()
                transformer.cancel()
            }
        }
    }
}
