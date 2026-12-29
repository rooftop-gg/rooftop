package gg.rooftop.Rooftop.voice

/**
 * Our seat in the call, as its server knows it. One state, never two flags: a line cut while we were still let in used to
 * leave « out of reach » behind, and the keys of the call were held back for good.
 */
class VoiceSeat {
    private enum class At { ANSWERED, ASKED, CUT }

    @Volatile
    private var at = At.ANSWERED

    /** Asked for, and no answer yet: a new line always answers with the call's media, or with a refusal. */
    val waiting: Boolean get() = at != At.ANSWERED

    /** The server that holds the call is out of reach, and our seat not asked for again yet. */
    val offline: Boolean get() = at == At.CUT

    fun asked() { at = At.ASKED }

    fun cut() { at = At.CUT }

    /** The call's media came: we are in, whatever the line went through before. */
    fun given() { at = At.ANSWERED }

    fun left() { at = At.ANSWERED }
}
