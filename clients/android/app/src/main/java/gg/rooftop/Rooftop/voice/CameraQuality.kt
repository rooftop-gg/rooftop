package gg.rooftop.Rooftop.voice

import io.livekit.android.room.track.VideoCaptureParameter
import io.livekit.android.room.track.VideoEncoding

/** How our camera goes out: the three choices of the web and the desktop (`CAM_PRESETS`, `src/runtime/voice/camera.ts`). */
enum class CameraQuality(val wire: String, val capture: VideoCaptureParameter, val encoding: VideoEncoding) {
    ECO("360", VideoCaptureParameter(640, 360, 24), VideoEncoding(650_000, 24)),
    HD("720", VideoCaptureParameter(1280, 720, 30), VideoEncoding(2_200_000, 30)),
    FULL_HD("1080", VideoCaptureParameter(1920, 1080, 30), VideoEncoding(4_000_000, 30));

    companion object {
        fun of(wire: String?): CameraQuality = entries.firstOrNull { it.wire == wire } ?: HD
    }
}
