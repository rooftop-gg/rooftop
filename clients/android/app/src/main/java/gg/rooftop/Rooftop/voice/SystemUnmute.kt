package gg.rooftop.Rooftop.voice

/**
 * A microphone cut here that the system opens. It is the button of a headset, or only the sound that moved: Android
 * opens the microphone by itself when a headset connects, before or after it says so. So it is given a while, and obeyed
 * only if no device came or left and the sound went nowhere else around it.
 */
object SystemUnmute {
    const val WAIT_MS = 1_500L

    /** Asked [WAIT_MS] after the system opened it. */
    fun obeyed(sinceMovedMs: Long): Boolean = sinceMovedMs >= 2 * WAIT_MS
}
