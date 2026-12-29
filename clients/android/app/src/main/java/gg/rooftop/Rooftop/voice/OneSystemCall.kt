package gg.rooftop.Rooftop.voice

/**
 * Which of our calls the system is told of, by their numbers. One at a time: asked for a second one before it has answered
 * for the first, it warns the person that one call ends the other. The last one asked for wins.
 */
class OneSystemCall {
    private var asked = 0
    private var known = 0
    private var next = 0

    /** Whether to tell the system of [call] now. Otherwise it knows it, or [answered] gives it back. */
    @Synchronized
    fun wants(call: Int): Boolean {
        next = 0
        if (call == asked || call == known) return false
        if (asked != 0) {
            next = call
            return false
        }
        asked = call
        return true
    }

    /** The system took [call], or not. Gives the call to tell it of now, 0 when there is none. */
    @Synchronized
    fun answered(call: Int, taken: Boolean): Int {
        if (call != asked) return 0
        known = if (taken) call else 0
        asked = next
        next = 0
        return asked
    }

    @Synchronized
    fun ended(call: Int) {
        if (known == call) known = 0
        if (next == call) next = 0
    }
}
