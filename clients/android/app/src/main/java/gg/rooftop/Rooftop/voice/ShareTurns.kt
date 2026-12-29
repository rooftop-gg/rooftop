package gg.rooftop.Rooftop.voice

import kotlinx.coroutines.delay
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/** What a room does with our screen ([RoomShare]). */
interface ShareLine {
    /** False while the way is being found again: nothing is shown then. */
    val open: Boolean

    /** Our screen is still one of the room's: starting the connection over takes it off. */
    val published: Boolean

    /** What we send of it goes through its encryption, or this call has none. */
    val covered: Boolean

    /** Gives the screen its place in the room, showing nothing yet. False when the room did not take it. */
    suspend fun publish(): Boolean

    /** Shows the screen. */
    fun film()

    /** Shows nothing, and says so. */
    fun rest()

    /** Takes the screen out of the room. */
    fun drop()
}

/** Our screen in one room, one change at a time, as our camera ([CameraTurns]): it shows only once its place is encrypted. */
class ShareTurns {
    private val turn = Mutex()
    private var shown = false

    /**
     * Shows the screen when [wanted], else takes it away. While the connection is being found again it rests: this is called
     * once more when it is back. True once it shows. Throws when the room refuses it: at once the first time, the person waits
     * for it; after a few tries when it was shown before the cut.
     */
    suspend fun settle(line: ShareLine, wanted: () -> Boolean): Boolean = turn.withLock {
        var tries = 0
        var why: Throwable? = null
        while (wanted()) {
            if (!line.open) {
                line.rest()
                return@withLock false
            }
            if (!line.published) {
                line.drop()
                if (!tried({ why = it }, line::publish)) {
                    line.drop()
                    if (!wanted() || !line.open) continue
                    delay(RETRIES.getOrNull(tries++)?.takeIf { shown } ?: throw IllegalStateException("screen not published", why))
                }
                continue
            }
            if (!line.covered) {
                line.drop()
                throw IllegalStateException("screen without its encryption")
            }
            line.film()
            shown = true
            return@withLock true
        }
        line.drop()
        false
    }

    /** Ends it at once. One on its way is taken out by the turn that brings it, once it is no longer wanted. */
    fun end(line: ShareLine) {
        line.rest()
        if (!turn.tryLock()) return
        try {
            line.drop()
        } finally {
            turn.unlock()
        }
    }

    private companion object {
        val RETRIES = listOf(1_000L, 2_000L, 4_000L)
    }
}
