package gg.rooftop.Rooftop.voice

import io.livekit.android.room.Room
import io.livekit.android.room.participant.AudioTrackPublishOptions
import io.livekit.android.room.track.LocalAudioTrack
import io.livekit.android.room.track.LocalTrackPublication
import io.livekit.android.room.track.Track
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/** What a room answered to [publish]. One that fails is a no, and [failed] tells why: only being called off ourselves is not. */
internal suspend fun tried(failed: (Throwable) -> Unit, publish: suspend () -> Boolean): Boolean = try {
    publish()
} catch (err: Exception) {
    currentCoroutineContext().ensureActive()
    failed(err)
    false
}

/** What a room does with our microphone ([RoomMic]). */
interface MicLine {
    /** False while the way is being found again: nothing is opened then. */
    val open: Boolean

    /** Our sound has its place in the room: starting the connection over takes it off. */
    val published: Boolean

    /** What we send of it goes through its encryption, or this call has none. */
    val sealed: Boolean

    /** Gives the sound its place in the room, silent. False when the room did not take it. */
    suspend fun publish(): Boolean

    /** Lets the voice through. */
    suspend fun speak()

    /** Silences it. */
    suspend fun hush()
}

/**
 * Our microphone, one change at a time: what is wanted is read when its turn comes, so the last wish wins. The voice only
 * goes through once its place in the room is encrypted. One that cannot be opened is told ([settle] throws), never left
 * silent behind a microphone shown as open.
 */
class MicTurns {
    private val turn = Mutex()

    /** Puts the microphone as [wanted]. While the connection is being found again it is silent: called once more when it is back. */
    suspend fun settle(line: MicLine, wanted: () -> Boolean) = turn.withLock {
        var tries = 0
        var why: Throwable? = null
        while (true) {
            if (!wanted() || !line.open) return@withLock line.hush()
            val placed = line.published || tried({ why = it }, line::publish)
            if (!wanted() || !line.open) continue
            if (placed && line.sealed) return@withLock line.speak()
            delay(RETRIES.getOrNull(tries++) ?: throw IllegalStateException(if (placed) "microphone without its encryption" else "microphone not published", why))
        }
    }

    private companion object {
        val RETRIES = listOf(300L, 700L, 1_500L, 3_000L)
    }
}

/**
 * Our microphone in one LiveKit room. LiveKit publishes its own already open, a moment before its encryption is there: ours
 * takes its place silent. [say] opens or cuts what is published.
 */
class RoomMic(
    private val room: Room,
    private val say: suspend (open: Boolean) -> Unit,
    private val seals: (sid: String) -> Boolean,
) : MicLine {
    private val me get() = room.localParticipant
    private var track: LocalAudioTrack? = null
    private val publication get() = track?.let { ours -> me.trackPublications.values.firstOrNull { it.track === ours } }

    // Connecting, a track may already be published: LiveKit waits for the way itself.
    override val open: Boolean get() = room.state == Room.State.CONNECTED || room.state == Room.State.CONNECTING
    override val published: Boolean get() = publication != null
    override val sealed: Boolean get() = publication?.let { seals(it.sid) } ?: false

    override suspend fun publish(): Boolean {
        // A new one each time: LiveKit stops the one it had once it is back, however open it is again.
        track?.let {
            runCatching { me.unpublishTrack(it) }
            runCatching { it.dispose() }
        }
        val ours = me.createAudioTrack().also { track = it }
        ours.prewarm()
        ours.enabled = false
        val taken = me.publishAudioTrack(ours, AudioTrackPublishOptions(null, me.audioTrackPublishDefaults, Track.Source.MICROPHONE, null))
        if (!published) ours.stopPrewarm()
        return taken && published
    }

    override suspend fun speak() {
        say(true)
        track?.enabled = true
    }

    /** Muted, LiveKit does not publish it again by itself after a cut. */
    override suspend fun hush() = say(false)

    /** At once, without waiting for its turn: the connection starts over. */
    fun rest() {
        (publication as? LocalTrackPublication)?.muted = true
    }
}
