package gg.rooftop.Rooftop.voice

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** A cut that heals sooner is not shown: the screen would only blink. */
const val CUT_SHOWN_MS = 2_000L

/** On a network just found, a call where nothing arrives for this long is cut, however short the time without any network. */
const val SILENT_SHOWN_MS = 5_000L

/**
 * Whether the call that was on is cut: the phone has no network, the sound finds its way again, or a room's server
 * is out of reach, as on the web. [show] hears it once the cut lasts, and hears its end at once. A call still on its way is no cut one.
 * [soundIsBack] returns once something is heard again on the network just found.
 */
class VoiceCut(private val scope: CoroutineScope, private val soundIsBack: suspend () -> Unit, private val show: (Boolean) -> Unit) {
    private var on = false
    private var line = false
    private var sound = false
    private var network = false
    private var shown = false
    private var later: Job? = null
    private var landing: Job? = null

    /** Its sound is on, for the first time or again. */
    @Synchronized
    fun opened() {
        on = true
        sound = false
        landed()
        settle()
    }

    /** The server takes the call up where it was: that says nothing of its sound, when the network has just changed. */
    @Synchronized
    fun goesOn() {
        on = true
        sound = false
        settle()
    }

    /** Another call starts, or this one ended. */
    @Synchronized
    fun reset() {
        on = false
        line = false
        sound = false
        landed()
        settle()
    }

    /** The connection to the server of the room is down, or back. */
    @Synchronized
    fun line(down: Boolean) {
        line = down
        settle()
    }

    /**
     * The phone lost its network, long before anything carried by it is known to be gone, or found one, maybe without a
     * moment between the two. The sound starts over on the new one, at first without a word, and may stay gone one way
     * for 20 s: nothing is said to be back before it is.
     */
    @Synchronized
    fun network(down: Boolean) {
        landing?.cancel()
        landing = null
        if (down || !shown) network = down
        if (!down && on) landing = scope.launch {
            val silent = launch {
                delay(SILENT_SHOWN_MS)
                silent()
            }
            soundIsBack()
            silent.cancel()
            over()
        }
        settle()
    }

    @Synchronized
    private fun silent() {
        if (!on || landing == null) return
        network = true
        tell(true)
    }

    @Synchronized
    private fun over() {
        landed()
        settle()
    }

    private fun landed() {
        if (landing == null) return
        landing?.cancel()
        landing = null
        network = false
    }

    /** The sound finds its way again by itself, or found it. */
    @Synchronized
    fun sound(down: Boolean) {
        sound = down
        if (!down) landed()
        settle()
    }

    /** The sound is gone until a new pass opens it: nothing is left to wait for. */
    @Synchronized
    fun lost() {
        sound = true
        if (on) tell(true)
    }

    private fun settle() {
        if (!on || !(line || sound || network)) {
            later?.cancel()
            later = null
            tell(false)
        } else if (!shown && later == null) {
            later = scope.launch {
                delay(CUT_SHOWN_MS)
                lasted()
            }
        }
    }

    @Synchronized
    private fun lasted() {
        later = null
        if (on && (line || sound || network)) tell(true)
    }

    private fun tell(cut: Boolean) {
        if (shown == cut) return
        shown = cut
        show(cut)
    }
}
