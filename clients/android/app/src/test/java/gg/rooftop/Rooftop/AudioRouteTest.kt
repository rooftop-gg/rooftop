package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.voice.SystemUnmute
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AudioRouteTest {
    @Test
    fun aCutMicrophoneStaysSoWhenTheSoundMoves() {
        val wait = SystemUnmute.WAIT_MS
        // A headset that connects while the microphone opens: told just before, at the same time, or just after.
        assertFalse(SystemUnmute.obeyed(sinceMovedMs = wait + 1_000))
        assertFalse(SystemUnmute.obeyed(sinceMovedMs = wait))
        assertFalse(SystemUnmute.obeyed(sinceMovedMs = 200))
        // Its button once it is settled, even connected after the microphone was cut.
        assertTrue(SystemUnmute.obeyed(sinceMovedMs = 2 * wait))
        assertTrue(SystemUnmute.obeyed(sinceMovedMs = 60_000))
    }
}
