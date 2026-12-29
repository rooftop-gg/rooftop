package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.ui.forDock
import gg.rooftop.Rooftop.voice.LiveVoiceState
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Test

class VoiceDockTest {
    @Test
    fun speakerTrafficDoesNotRedrawTabsButControlsStayLive() {
        val call = LiveVoiceState(active = true, title = "Lobby", subtitle = "Group")
        assertEquals(call.forDock(), call.copy(speakingIds = setOf("a"), cameraOn = true).forDock())
        for (next in listOf(call.copy(muted = true), call.copy(deafened = true),
            call.copy(audioRoute = "headphones"), call.copy(active = false),
            call.copy(connecting = true), call.copy(reconnecting = true), call.copy(title = "Other"))) {
            assertNotEquals(call.forDock(), next.forDock())
        }
    }
}
