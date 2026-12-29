package gg.rooftop.Rooftop.voice

import android.media.AudioFormat
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.abs
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sqrt

/** One channel of sound. */
internal class Samples(val mono: FloatArray, val rate: Int)

/** Gathers what a decoder gives as one channel, up to [seconds]; [above]: from the first moment one channel is that loud. */
internal class SoundGatherer(val rate: Int, private val channels: Int, private val encoding: Int, seconds: Double, private val above: Float?) {
    private val kept = FloatArray((seconds * rate).toInt())
    private var count = 0
    private val width = when (encoding) {
        AudioFormat.ENCODING_PCM_8BIT -> 1
        AudioFormat.ENCODING_PCM_24BIT_PACKED -> 3
        AudioFormat.ENCODING_PCM_32BIT, AudioFormat.ENCODING_PCM_FLOAT -> 4
        else -> 2
    }

    val full: Boolean get() = count == kept.size
    val empty: Boolean get() = count == 0

    fun take(bytes: ByteBuffer) {
        val from = bytes.slice().order(ByteOrder.LITTLE_ENDIAN)
        repeat(from.remaining() / (width * channels)) { frame ->
            if (full) return
            var sum = 0f
            var loudest = 0f
            for (channel in 0 until channels) {
                val one = sample(from, (frame * channels + channel) * width)
                sum += one
                loudest = maxOf(loudest, abs(one))
            }
            if (count > 0 || above == null || loudest >= above) kept[count++] = sum / channels
        }
    }

    fun samples() = Samples(kept.copyOf(count), rate)

    /** A float file may hold samples that are no number, or infinite: silence. */
    private fun sample(from: ByteBuffer, at: Int): Float = when (encoding) {
        AudioFormat.ENCODING_PCM_8BIT -> ((from.get(at).toInt() and 0xff) - 128) / 128f
        AudioFormat.ENCODING_PCM_24BIT_PACKED ->
            ((from.get(at + 2).toInt() shl 16) or ((from.get(at + 1).toInt() and 0xff) shl 8) or (from.get(at).toInt() and 0xff)) / 8_388_608f
        AudioFormat.ENCODING_PCM_32BIT -> from.getInt(at) / 2_147_483_648f
        AudioFormat.ENCODING_PCM_FLOAT -> from.getFloat(at).let { if (it.isFinite()) it.coerceIn(-8f, 8f) else 0f }
        else -> from.getShort(at) / 32_768f
    }
}

/**
 * The gain that brings a sound to about -18 dB where it sounds, never past its peak: a very loud one does not hurt, a very
 * soft one is heard. The same for everyone (`src/runtime/soundbox.ts`).
 */
internal fun soundGain(samples: FloatArray, least: Float = 0.25f, most: Float = 3f): Float {
    var sum = 0.0
    var heard = 0
    var peak = 0f
    for (sample in samples) {
        val level = abs(sample)
        peak = maxOf(peak, level)
        if (level >= 0.01f) {
            sum += level.toDouble() * level
            heard++
        }
    }
    if (heard == 0) return 1f
    return min((0.125 / sqrt(sum / heard)).toFloat().coerceIn(least, most), 0.95f / peak)
}

/** At another rate, each sample drawn between its two neighbours. */
internal fun Samples.at(next: Int): Samples {
    if (next == rate || mono.isEmpty()) return this
    val step = rate.toDouble() / next
    return Samples(
        FloatArray((mono.size / step).toInt()) {
            val place = it * step
            val before = place.toInt().coerceAtMost(mono.lastIndex)
            val after = (before + 1).coerceAtMost(mono.lastIndex)
            mono[before] + (mono[after] - mono[before]) * (place - before).toFloat()
        },
        next,
    )
}

/** A WAV file of 16 bits. [fade]: how many samples at the end go down to nothing. */
internal fun Samples.wav(gain: Float, fade: Int = 0): ByteArray {
    val size = mono.size * 2
    val out = ByteBuffer.allocate(44 + size).order(ByteOrder.LITTLE_ENDIAN)
    out.put("RIFF".toByteArray()).putInt(36 + size).put("WAVEfmt ".toByteArray()).putInt(16)
    out.putShort(1).putShort(1).putInt(rate).putInt(rate * 2).putShort(2).putShort(16)
    out.put("data".toByteArray()).putInt(size)
    mono.forEachIndexed { at, sample ->
        val left = mono.size - at
        val end = if (left <= fade) left.toFloat() / fade else 1f
        out.putShort(((sample * gain * end).coerceIn(-1f, 1f) * 32_767).roundToInt().toShort())
    }
    return out.array()
}
