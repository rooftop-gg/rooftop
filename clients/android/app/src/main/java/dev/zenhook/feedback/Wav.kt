package dev.zenhook.feedback

import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.abs

internal const val WAV_RATE = 16_000

/** A quiet voice made louder, up to six times, for the server to hear it. Near silence stays so. */
internal fun raised(blocks: List<FloatArray>): List<FloatArray> {
    val peak = blocks.maxOfOrNull { b -> b.maxOfOrNull(::abs) ?: 0f } ?: 0f
    if (peak <= 0.004f || peak >= 0.55f) return blocks
    val gain = minOf(0.55f / peak, 6f)
    return blocks.map { b -> FloatArray(b.size) { b[it] * gain } }
}

/**
 * The sound as the speech server reads it: 16 kHz, mono, 16-bit. Each sample is the
 * mean of the ones it stands for: picking one of three folds hiss into the voice.
 */
internal fun wav(blocks: List<FloatArray>, rate: Int): ByteArray {
    val all = FloatArray(blocks.sumOf { it.size })
    var at = 0
    for (b in blocks) { b.copyInto(all, at); at += b.size }
    val k = rate.toDouble() / WAV_RATE
    val count = (all.size / k).toInt()
    val out = ByteBuffer.allocate(44 + count * 2).order(ByteOrder.LITTLE_ENDIAN)
    out.put("RIFF".toByteArray()).putInt(36 + count * 2).put("WAVEfmt ".toByteArray()).putInt(16)
    out.putShort(1).putShort(1).putInt(WAV_RATE).putInt(WAV_RATE * 2).putShort(2).putShort(16)
    out.put("data".toByteArray()).putInt(count * 2)
    for (i in 0 until count) {
        val from = (i * k).toInt()
        val to = ((i + 1) * k).toInt().coerceIn(from + 1, maxOf(from + 1, all.size))
        var sum = 0f
        for (j in from until to) sum += all[j]
        out.putShort(((sum / (to - from)).coerceIn(-1f, 1f) * 32767).toInt().toShort())
    }
    return out.array()
}
