package gg.rooftop.Rooftop.voice

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.async

/** The sounds being made ready: a few of the others' at a time, each once however many play it. From one thread only. */
internal class SoundLoads(private val scope: CoroutineScope, private val now: () -> Long) {
    private val going = HashMap<String, Deferred<ByteArray>>()

    /**
     * Null when it is no longer worth playing: too many of the others' are on their way, or it came too late. [mine]: one's
     * own is never turned away, the others hear it already.
     */
    suspend fun get(key: String, mine: Boolean, make: suspend () -> ByteArray): ByteArray? {
        val asked = now()
        val load = going[key] ?: if (!mine && going.size >= AT_ONCE) return null else begin(key, make)
        return load.await().takeIf { now() - asked <= LATE_MS }
    }

    private fun begin(key: String, make: suspend () -> ByteArray): Deferred<ByteArray> {
        // Whoever asked may be gone before it is there: it goes on for the others.
        val load = scope.async(start = CoroutineStart.LAZY) {
            try {
                make()
            } finally {
                going.remove(key)
            }
        }
        going[key] = load
        load.start()
        return load
    }

    fun cancel() {
        val all = going.values.toList()
        going.clear()
        all.forEach { it.cancel() }
    }

    companion object {
        const val AT_ONCE = 4
        /** Past that, a sound answers nothing that is still being said. */
        const val LATE_MS = 3_000L
    }
}
