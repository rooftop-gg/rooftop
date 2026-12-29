package gg.rooftop.Rooftop.voice

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import java.util.concurrent.atomic.AtomicLong
import kotlin.coroutines.CoroutineContext

/**
 * Whose turn it is to hold the sound of a call. A pass takes the turn only when it opens the sound anew: one that finds
 * it still going leaves the turn, and all that listens under it, to the pass that opened it.
 */
internal class ConnectTurns {
    private val turn = AtomicLong(0L)
    private val calls = AtomicLong(0L)
    private var asked: Job? = null

    fun get(): Long = turn.get()

    /** [goesOn] says whether the sound is left as it is; otherwise [open] starts it over, with its turn. */
    fun pass(
        scope: CoroutineScope,
        context: CoroutineContext,
        goesOn: suspend CoroutineScope.() -> Boolean,
        open: suspend CoroutineScope.(Long) -> Unit,
    ) {
        val call = calls.get()
        val earlier = asked
        asked = scope.launch(context) {
            if (calls.get() != call || goesOn()) return@launch
            if (calls.get() != call || !isActive) return@launch
            val mine = turn.incrementAndGet()
            earlier?.cancel()
            open(mine)
        }
    }

    /** The call is left, or another one starts: nothing asked for before opens any more. */
    fun end() {
        calls.incrementAndGet()
        turn.incrementAndGet()
        asked?.cancel()
        asked = null
    }
}
