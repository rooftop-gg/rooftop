package dev.zenhook.feedback

import kotlin.math.sqrt

/** How loud a voice starts, and goes on. A phone at arm's length hears a quiet one at 0.01. */
private const val VOICE = 0.008f
private const val STILL_VOICE = 0.005f

/** A sentence, being said or finished: its number in the order said, and its sound. */
internal class Said(val turn: Int, val sound: List<FloatArray>)

/** What one block of sound changed: how loud it was, the sentence so far when asked for, the one it ended. */
internal class Heard(val level: Float, val soFar: Said? = null, val finished: Said? = null)

/**
 * Where sentences start and end in a stream of sound. No clock and no microphone:
 * time is counted in samples, so the same sound always cuts the same way. The first
 * sentence is number [first].
 */
internal class Sentences(private val rate: Int, first: Int = 0) {
    private var talking = false
    private var talk = ArrayList<FloatArray>()
    private var size = 0
    private var quiet = 0
    private val before = ArrayDeque<FloatArray>()
    private var noise = 0.004f
    private var turn = first

    /** [wanted]: the sentence so far may be sent now, once half a second of it is there. */
    fun hear(block: FloatArray, wanted: Boolean): Heard {
        if (block.isEmpty()) return Heard(0f)
        var sum = 0f
        for (v in block) sum += v * v
        val rms = sqrt(sum / block.size)
        val level = (rms * 9).coerceAtMost(1f)
        if (!talking) {
            if (rms > maxOf(VOICE, noise * 2.6f)) {
                talking = true
                talk = ArrayList(before)
                before.clear()
                talk.add(block)
                size = talk.sumOf { it.size }
                quiet = 0
            } else {
                noise = noise * 0.96f + rms * 0.04f
                before.addLast(block)
                // Whole blocks, never less than the 0.35 s promised.
                while (before.sumOf { it.size } - before.first().size >= rate * 0.35) before.removeFirst()
            }
            return Heard(level)
        }
        talk.add(block)
        size += block.size
        quiet = if (rms > maxOf(STILL_VOICE, noise * 1.8f)) 0 else quiet + block.size
        if (quiet > rate * 0.7 || size > rate * 15) return Heard(level, finished = end())
        return Heard(level, soFar = if (wanted && size > rate / 2) Said(turn, talk.toList()) else null)
    }

    /** The microphone goes off: the sentence being said, if there is one. */
    fun end(): Said? {
        if (!talking) return null
        val said = Said(turn++, talk)
        talking = false
        talk = ArrayList()
        size = 0
        quiet = 0
        return said
    }
}
