package gg.rooftop.Rooftop.voice

import kotlinx.coroutines.delay
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/** Our camera as it is wanted: how it goes out, and which side of the phone it looks from. */
data class CameraWish(val quality: CameraQuality, val front: Boolean)

/** Our own picture before the camera is on: it is in no room, and only this screen shows it. */
interface CameraPreview {
    /** Opens it as wished, in place of the one before. */
    fun look(wish: CameraWish)

    /** Closes it: the camera is then off. */
    fun lookAway()
}

/** What a room does with our camera ([RoomCamera]). */
interface CameraLine : CameraPreview {
    /** Connected: while the way is being found again, nothing is opened. */
    val open: Boolean

    /** Our picture is still one of the room's: starting the connection over takes it off. */
    val published: Boolean

    /** What we send of it goes through its encryption, or this call has none. */
    val covered: Boolean

    /** Gives the picture its place in the room, the camera still closed. False when the room did not take it. */
    suspend fun publish(wish: CameraWish): Boolean

    /** The other side of the phone, once it films. False when it did not follow. */
    suspend fun turn(front: Boolean): Boolean

    /** Opens the camera. */
    fun film()

    /** Closes the camera and says it is off. */
    fun rest()

    /** Closes the camera and takes the picture out of the room. */
    fun drop()
}

/**
 * Our camera, one change at a time: on, off, its quality, its side. What is wanted is read when its turn comes, so the last
 * choice wins. It films only once its place in the room is encrypted: never a picture in clear, better none.
 */
class CameraTurns {
    private val turn = Mutex()
    private var held: CameraWish? = null

    /**
     * Puts the camera as [wanted], off when null. While the connection is being found again it rests, and the choice is
     * kept: this is called once more when it is back.
     */
    suspend fun settle(line: CameraLine, wanted: () -> CameraWish?) = turn.withLock {
        // One camera at a time: the preview gives its place.
        if (wanted() != null) line.lookAway()
        var tries = 0
        while (true) {
            val wish = wanted()
            if (!line.open) return@withLock line.rest()
            // Out of the room, as on the web: one that only rests stays on the others' screens, black.
            if (wish == null) return@withLock forget(line)
            if (!put(line, wish)) {
                // A short cut is not told to us: the choice is tried again for a while before the camera is said off.
                delay(RETRIES.getOrNull(tries++) ?: throw IllegalStateException("camera not published at ${wish.quality.wire}"))
                continue
            }
            if (wanted() != wish || !line.open) continue
            if (!line.covered) {
                forget(line)
                throw IllegalStateException("camera without its encryption")
            }
            return@withLock line.film()
        }
    }

    /** The preview as [wanted], closed when null. */
    suspend fun preview(line: CameraPreview, wanted: () -> CameraWish?) = turn.withLock {
        wanted()?.let(line::look) ?: line.lookAway()
    }

    private suspend fun put(line: CameraLine, wish: CameraWish): Boolean {
        val now = held?.takeIf { line.published && it.quality == wish.quality }
        if (now == wish) return true
        // Another quality is another picture: the bitrate and the lighter copies are set when it is published, never after.
        if (now == null || !line.turn(wish.front)) {
            forget(line)
            if (!line.publish(wish)) {
                line.drop()
                return false
            }
        }
        held = wish
        return true
    }

    private fun forget(line: CameraLine) {
        held = null
        line.drop()
    }

    private companion object {
        val RETRIES = listOf(1_000L, 2_000L, 4_000L, 8_000L)
    }
}
