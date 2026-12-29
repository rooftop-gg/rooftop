package gg.rooftop.Rooftop.voice

import io.livekit.android.room.Room
import io.livekit.android.room.track.CameraPosition
import io.livekit.android.room.track.LocalTrackPublication
import io.livekit.android.room.track.LocalVideoTrack
import io.livekit.android.room.track.Track
import kotlinx.coroutines.delay
import kotlinx.coroutines.withTimeoutOrNull

/**
 * Our camera in one LiveKit room. Its track is ours, not the one `setCameraEnabled` keeps: that one films before its
 * encryption is there, and restarted it leaves its old sender in clear and our own picture frozen.
 */
class RoomCamera(
    private val room: Room,
    private val onPreview: (LocalVideoTrack?) -> Unit,
    private val covers: (sid: String) -> Boolean,
) : CameraLine {
    private val me get() = room.localParticipant
    private var track: LocalVideoTrack? = null
    private var publication: LocalTrackPublication? = null
    private var filming = false
    private var looked: Pair<LocalVideoTrack, CameraWish>? = null

    override val open: Boolean get() = room.state == Room.State.CONNECTED
    override val published: Boolean get() = publication?.let { me.trackPublications[it.sid] === it } ?: false
    override val covered: Boolean get() = publication?.let { covers(it.sid) } ?: false

    override suspend fun publish(wish: CameraWish): Boolean {
        me.videoTrackPublishDefaults = me.videoTrackPublishDefaults.copy(videoEncoding = wish.quality.encoding)
        val made = trackOf(wish)
        track = made
        made.start()
        if (!me.publishVideoTrack(made)) return false
        publication = me.trackPublications.values.firstOrNull { it.track === made } as? LocalTrackPublication
        return publication != null
    }

    override suspend fun turn(front: Boolean): Boolean {
        val current = track ?: return false
        if (!filming) return false
        current.switchCamera(position = sideOf(front))
        // Its options change with the first picture from the other side.
        return withTimeoutOrNull(TURN_MS) { while (current.options.position != sideOf(front)) delay(40) } != null
    }

    override fun film() {
        publication?.muted = false
        if (filming) return
        track?.startCapture()
        filming = true
    }

    override fun rest() {
        if (filming) track?.stopCapture()
        filming = false
        // Muted, LiveKit does not publish it again by itself after a cut.
        publication?.muted = true
    }

    override fun drop() {
        rest()
        track?.let {
            me.unpublishTrack(it)
            it.dispose()
        }
        track = null
        publication = null
    }

    override fun look(wish: CameraWish) {
        if (looked?.second == wish) return
        lookAway()
        val made = trackOf(wish)
        try {
            made.startCapture()
        } catch (failed: Throwable) {
            made.dispose()
            throw failed
        }
        looked = made to wish
        onPreview(made)
    }

    override fun lookAway() {
        val (shown) = looked ?: return
        looked = null
        onPreview(null)
        shown.stopCapture()
        shown.dispose()
    }

    private fun trackOf(wish: CameraWish) = me.createVideoTrack(
        options = me.videoTrackCaptureDefaults.copy(position = sideOf(wish.front), captureParams = wish.quality.capture),
    )

    /** One of our cameras that LiveKit published again by itself: ours alone goes out. */
    fun removeStray() {
        for (one in me.trackPublications.values.toList()) {
            val other = one.track
            if (one.source == Track.Source.CAMERA && other != null && other !== track) me.unpublishTrack(other)
        }
    }

    private fun sideOf(front: Boolean) = if (front) CameraPosition.FRONT else CameraPosition.BACK

    private companion object {
        const val TURN_MS = 3_000L
    }
}
