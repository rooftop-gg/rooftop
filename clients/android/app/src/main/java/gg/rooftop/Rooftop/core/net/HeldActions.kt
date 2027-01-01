package gg.rooftop.Rooftop.core.net

/** A server update is over in seconds: shorter than this, a cut is not shown. */
internal const val SHORT_CUT_MS = 8_000L

/**
 * What someone did while the server was away for a few seconds (an update): it goes once the server is back, as messages
 * do. Only what means the same a moment later, and not what was done longer ago (the same rule on the web,
 * `held-actions.ts`, and on the desktop, `net.rs`).
 */
internal class HeldActions(private val now: () -> Long = { System.nanoTime() / 1_000_000 }) {
    private val held = ArrayDeque<Pair<Long, String>>()

    /** True when it waits here. */
    @Synchronized
    fun keep(type: String, payload: String): Boolean {
        if (type !in WAITS) return false
        if (held.size >= MOST) held.removeFirst()
        held.addLast(now() to payload)
        return true
    }

    @Synchronized
    fun take(): List<String> {
        val at = now()
        return held.filter { at - it.first < HELD_FOR_MS }.map { it.second }.also { held.clear() }
    }

    @Synchronized
    fun clear() = held.clear()

    private companion object {
        const val HELD_FOR_MS = 15_000L
        const val MOST = 48
        val WAITS = setOf("react", "unsay", "read", "readall")
    }
}
