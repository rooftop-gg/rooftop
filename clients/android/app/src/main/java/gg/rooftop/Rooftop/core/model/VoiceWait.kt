package gg.rooftop.Rooftop.core.model

/** How long a voice room asked for waits for its server. Entered later, with the microphone, it would come by surprise. */
const val VOICE_WAIT_MS = 20_000L

/** A voice room to enter once the server at [base] answers, asked for at [at] with the microphone off or not ([muted]). */
class VoiceWait(val base: String, val at: Long, val room: String = "", val muted: Boolean = true, val retry: () -> Unit = {}) {
    fun enters(there: String, now: Long): Boolean = there == base && now - at < VOICE_WAIT_MS
}

/** Whether the microphone starts off in [room] of [channels] (« mute on join »): yes when the room is not known. */
fun mutedOnArrival(room: String, channels: List<Channel>): Boolean = channels.firstOrNull { it.id == room }?.muteOnJoin != false

/** Who cut the microphone. Off for any other reason (a room not known yet, a moderator), it is not theirs. */
enum class CutBy { HAND, PHONE }

/**
 * Who holds the microphone cut once it is [muted] or not, held until then by [before]. Only [byHand] says it was the person:
 * a room that lets nobody in with it open settles nothing for later.
 */
fun cutAfter(before: CutBy?, muted: Boolean, byHand: Boolean): CutBy? = when {
    !muted -> null
    byHand -> before ?: CutBy.HAND
    else -> before
}

/**
 * The same once the server told its rooms. Cut by the person or by a phone call ([cut]), no room opens it, nor a new try.
 * Else, asked with it off or not ([asked]), what was done since ([now]) stands.
 */
fun mutedOnArrival(room: String, channels: List<Channel>, asked: Boolean, now: Boolean, cut: CutBy? = null): Boolean = when {
    cut != null -> true
    now != asked -> now
    else -> mutedOnArrival(room, channels)
}

/** A voice room asked for from the widget: entered once the microphone is allowed, and cut whatever the room says. */
data class VoiceAsked(val slug: String, val room: String)

/** A call answered from its notification, joined once the microphone is allowed. Refused, it goes on ringing under [notification]. */
data class CallAsked(val withId: String, val title: String, val notification: String)
