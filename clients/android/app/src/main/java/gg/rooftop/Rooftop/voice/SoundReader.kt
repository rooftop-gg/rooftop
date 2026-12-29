package gg.rooftop.Rooftop.voice

import android.media.AudioFormat
import android.media.MediaCodec
import android.media.MediaDataSource
import android.media.MediaExtractor
import android.media.MediaFormat
import android.os.SystemClock
import gg.rooftop.Rooftop.core.model.SOUND_SECONDS
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import java.nio.Buffer

/** Why a file makes no sound. */
internal sealed class SoundTrouble(cause: Throwable? = null) : Exception(cause) {
    class Unreadable(cause: Throwable? = null) : SoundTrouble(cause)
    class Silent : SoundTrouble()
}

/** Bytes in memory, read as a file by the phone's own players. */
internal class SoundBytes(private val bytes: ByteArray) : MediaDataSource() {
    override fun getSize(): Long = bytes.size.toLong()
    override fun close() = Unit
    override fun readAt(position: Long, buffer: ByteArray, offset: Int, size: Int): Int {
        if (position >= bytes.size) return -1
        val count = minOf(size.toLong(), bytes.size - position).toInt()
        bytes.copyInto(buffer, offset, position.toInt(), position.toInt() + count)
        return count
    }
}

/** Turns a file into a sound of the soundbox, read piece by piece: a long recording never stands in memory. */
internal object SoundReader {
    private const val RATE = 48_000
    private const val WAIT_US = 10_000L
    /** A decoder that gives nothing for that long will not. */
    private const val STUCK_MS = 5_000L
    /** Hours of silence are not read to their end. */
    private const val READ_MS = 20_000L

    /** As it is heard: at the loudness of the others, and a little over five seconds whatever the file holds. */
    suspend fun levelled(open: (MediaExtractor) -> Unit): ByteArray {
        val sound = read(SOUND_SECONDS + 1, null, open).let { it.at(minOf(it.rate, RATE)) }
        if (sound.mono.isEmpty()) throw SoundTrouble.Unreadable()
        return sound.wav(soundGain(sound.mono))
    }

    /** A sound of one's own: five seconds at most from its first real moment, levelled, ending on nothing. */
    suspend fun make(open: (MediaExtractor) -> Unit): ByteArray {
        val found = read(SOUND_SECONDS, 0.003f, open).takeIf { it.mono.isNotEmpty() } ?: read(SOUND_SECONDS, 0.0015f, open)
        val sound = found.at(RATE)
        if (sound.mono.size < RATE / 10) throw SoundTrouble.Silent()
        return sound.wav(soundGain(sound.mono, 0f, Float.MAX_VALUE), fade = RATE / 50)
    }

    private suspend fun read(seconds: Double, above: Float?, open: (MediaExtractor) -> Unit): Samples {
        val extractor = MediaExtractor()
        var codec: MediaCodec? = null
        try {
            open(extractor)
            val track = (0 until extractor.trackCount).firstOrNull { mimeOf(extractor.getTrackFormat(it)).startsWith("audio/") }
                ?: throw SoundTrouble.Unreadable()
            extractor.selectTrack(track)
            val format = extractor.getTrackFormat(track)
            codec = MediaCodec.createDecoderByType(mimeOf(format))
            codec.configure(format, null, null, 0)
            codec.start()
            return decode(extractor, codec) { SoundGatherer(rateOf(it), channelsOf(it), encodingOf(it), seconds, above) }
        } catch (stopped: CancellationException) {
            throw stopped
        } catch (known: SoundTrouble) {
            throw known
        } catch (other: Exception) {
            throw SoundTrouble.Unreadable(other)
        } finally {
            codec?.release()
            extractor.release()
        }
    }

    private suspend fun decode(extractor: MediaExtractor, codec: MediaCodec, gather: (MediaFormat) -> SoundGatherer): Samples {
        val info = MediaCodec.BufferInfo()
        var heard: SoundGatherer? = null
        var given = false
        val began = SystemClock.elapsedRealtime()
        var moved = began
        while (heard?.full != true) {
            currentCoroutineContext().ensureActive()
            if (!given) {
                val slot = codec.dequeueInputBuffer(WAIT_US)
                if (slot >= 0) {
                    val size = codec.getInputBuffer(slot)?.let { extractor.readSampleData(it, 0) } ?: -1
                    given = size < 0
                    codec.queueInputBuffer(slot, 0, maxOf(size, 0), maxOf(extractor.sampleTime, 0), if (given) MediaCodec.BUFFER_FLAG_END_OF_STREAM else 0)
                    if (!given) extractor.advance()
                    moved = SystemClock.elapsedRealtime()
                }
            }
            val slot = codec.dequeueOutputBuffer(info, WAIT_US)
            if (slot == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                // Some decoders say their real rate late: what was heard before is kept as it is.
                if (heard?.empty == false) break
                heard = null
            } else if (slot >= 0) {
                moved = SystemClock.elapsedRealtime()
                val bytes = codec.getOutputBuffer(slot)
                if (bytes != null && info.size > 0) {
                    // As a plain Buffer: its own `position` came to ByteBuffer after the oldest phones we run on.
                    (bytes as Buffer).limit(info.offset + info.size).position(info.offset)
                    (heard ?: gather(codec.outputFormat).also { heard = it }).take(bytes)
                }
                codec.releaseOutputBuffer(slot, false)
                if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) break
            }
            val now = SystemClock.elapsedRealtime()
            if (now - moved > STUCK_MS || now - began > READ_MS) break
        }
        return (heard ?: throw SoundTrouble.Unreadable()).samples()
    }

    private fun mimeOf(format: MediaFormat): String = format.getString(MediaFormat.KEY_MIME).orEmpty()

    private fun rateOf(format: MediaFormat): Int =
        format.getInteger(MediaFormat.KEY_SAMPLE_RATE).also { if (it !in 4_000..384_000) throw SoundTrouble.Unreadable() }

    private fun channelsOf(format: MediaFormat): Int =
        format.getInteger(MediaFormat.KEY_CHANNEL_COUNT).also { if (it !in 1..32) throw SoundTrouble.Unreadable() }

    private fun encodingOf(format: MediaFormat): Int =
        if (format.containsKey(MediaFormat.KEY_PCM_ENCODING)) format.getInteger(MediaFormat.KEY_PCM_ENCODING) else AudioFormat.ENCODING_PCM_16BIT
}
