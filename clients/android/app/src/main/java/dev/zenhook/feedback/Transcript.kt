package dev.zenhook.feedback

import java.util.TreeMap

/**
 * The text of one message while it is typed and dictated: what was there, then each
 * sentence in the order it was said, whichever answer comes first. It outlives the
 * panel and the microphone, so a sentence that ends late still finds its place.
 */
internal class Transcript(private var base: String) {
    private class Turn(var words: String = "", var ended: Boolean = false, var settled: Boolean = false)
    private val turns = TreeMap<Int, Turn>()
    private val taken = HashSet<Int>()
    private var presses = 0

    val text: String
        get() = turns.values.fold(base) { text, turn -> join(text, turn.words) }.take(MOST_TEXT)

    /** The words so far replace the ones shown. Too late once the sentence has ended. */
    fun live(turn: Int, words: String) {
        if (turn in taken || words.isBlank()) return
        val t = turns.getOrPut(turn) { Turn() }
        if (!t.ended) t.words = words.trim()
    }

    fun ended(turn: Int) {
        if (turn !in taken) turns.getOrPut(turn) { Turn() }.ended = true
    }

    /** The finished sentence. Null when the server did not answer: what was shown stays. */
    fun settled(turn: Int, words: String?) {
        if (turn in taken) return
        val t = turns.getOrPut(turn) { Turn() }
        t.ended = true
        t.settled = true
        if (words != null) t.words = words.trim()
        // Settled ones at the front are plain text from now on, and no late answer moves them.
        while (turns.isNotEmpty() && turns.firstEntry().value.settled) {
            val (said, done) = turns.pollFirstEntry()
            taken += said
            base = join(base, done.words)
        }
    }

    /**
     * Someone edited the field. Before the live words: they stay live, and their final
     * ones still replace them. Inside them: that text is the person's own, and nothing
     * more is written for those sentences.
     */
    fun typed(text: String) {
        val live = turns.values.fold("") { all, turn -> join(all, turn.words) }
        if (live.isNotEmpty() && text.endsWith(live)) { base = text.removeSuffix(live); return }
        val shown = turns.filterValues { it.words.isNotEmpty() }.keys.toSet()
        taken += shown
        shown.forEach(turns::remove)
        base = text
    }

    /** The number of the first sentence of a new press on Dictate: after every one before it. */
    fun session(): Int = PRESS * ++presses

    private fun join(a: String, b: String) = if (a.isEmpty() || b.isEmpty() || a.last().isWhitespace()) a + b else "$a $b"

    private companion object {
        /** More sentences than one press can hold. */
        const val PRESS = 1_000_000
    }
}
