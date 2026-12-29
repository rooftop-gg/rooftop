package gg.rooftop.Rooftop.voice

import io.livekit.android.room.Room
import io.livekit.android.room.participant.VideoTrackPublishOptions
import io.livekit.android.room.track.CustomVideoPreset
import io.livekit.android.room.track.LocalTrackPublication
import io.livekit.android.room.track.LocalVideoTrack
import io.livekit.android.room.track.LocalVideoTrackOptions
import io.livekit.android.room.track.Track
import io.livekit.android.room.track.VideoCaptureParameter
import io.livekit.android.room.track.VideoEncoding
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import livekit.org.webrtc.HardwareVideoEncoderFactory

/** Our screen [shown] in one LiveKit room, given its place there by [place]. */
internal class RoomShare(
    val room: Room,
    val shown: ScreenShare,
    private val place: suspend (LocalVideoTrack, VideoTrackPublishOptions) -> Boolean,
    private val covers: (sid: String) -> Boolean,
) : ShareLine {
    private val me get() = room.localParticipant
    private var track: LocalVideoTrack? = null
    private var publication: LocalTrackPublication? = null
    private var filming = false

    override val open: Boolean get() = room.state == Room.State.CONNECTED || room.state == Room.State.CONNECTING
    override val published: Boolean get() = publication?.let { me.trackPublications[it.sid] === it } ?: false
    override val covered: Boolean get() = publication?.let { covers(it.sid) } ?: false

    override suspend fun publish(): Boolean {
        val (width, height) = shown.size
        val made = me.createVideoTrack(
            name = "screen",
            capturer = shown.capturer(),
            options = LocalVideoTrackOptions(
                isScreencast = true,
                captureParams = VideoCaptureParameter(width, height, SHARE_FPS, adaptOutputToDimensions = false),
            ),
        )
        track = made
        // The chip encodes H.264 on nearly every phone, and every app we have reads it: the processor stays free for the game.
        val chip = withContext(Dispatchers.Default) {
            HardwareVideoEncoderFactory(null, false, false).supportedCodecs.any { it.name.equals("H264", ignoreCase = true) }
        }
        made.start()
        val placed = place(
            made,
            VideoTrackPublishOptions(
                name = "screen",
                videoEncoding = VideoEncoding(5_000_000, SHARE_FPS),
                videoCodec = if (chip) "h264" else "vp8",
                source = Track.Source.SCREEN_SHARE,
                simulcastLayers = listOf(
                    CustomVideoPreset(
                        VideoCaptureParameter(width / SHARE_SMALL, height / SHARE_SMALL, SHARE_FPS),
                        VideoEncoding(500_000, SHARE_FPS),
                    )
                ),
            ),
        )
        if (!placed) return false
        publication = me.trackPublications.values.firstOrNull { it.track === made } as? LocalTrackPublication
        return publication != null
    }

    override fun film() {
        publication?.muted = false
        if (filming) return
        track?.startCapture()
        filming = true
    }

    override fun rest() {
        if (filming) runCatching { track?.stopCapture() }
        filming = false
        // Muted, LiveKit does not publish it again by itself after a cut.
        runCatching { publication?.muted = true }
    }

    override fun drop() {
        rest()
        track?.let {
            runCatching { me.unpublishTrack(it) }
            runCatching { it.dispose() }
        }
        track = null
        publication = null
    }
}
