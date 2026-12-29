package gg.rooftop.Rooftop.core.model

/** A link touched before one was signed in and connected: it opens once one is, once, and never for the next account. */
class WaitingLink {
    var link: String? = null
        private set
    /** It came from our own notification or widget, and may walk into a voice room. Never kept once Android closed the app. */
    var entersVoice = false
        private set
    private var used = false

    fun keep(link: String, entersVoice: Boolean = false) {
        used = true
        this.link = link
        this.entersVoice = entersVoice
    }

    /** What the screen may write down: never the key of a room. */
    fun toSave(): String? = link?.let(::withoutRoomKey)

    /**
     * What the screen saved before Android closed the app. A screen drawn anew alone brings nothing back. When it is still
     * the link the screen was [opened] with, that one has its room's key.
     */
    fun restore(link: String?, opened: String? = null) {
        if (!used && link != null) keep(opened?.takeIf { withoutRoomKey(it) == link } ?: link)
    }

    fun take(): String? = link.also {
        used = true
        link = null
        entersVoice = false
    }

    /** [named]: an account was left. One still choosing its name only goes back to its address: the link is still theirs. */
    fun signedOut(named: Boolean) {
        if (named) take()
    }
}

/**
 * Android gives a screen it draws again, or opens from the recent apps, what it was first opened with: the link was followed
 * then, the call answered, the picture shared.
 */
fun isNewIntent(drawnAgain: Boolean, fromRecents: Boolean): Boolean = !drawnAgain && !fromRecents
