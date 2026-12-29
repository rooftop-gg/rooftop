package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.core.model.Channel
import gg.rooftop.Rooftop.core.model.voiceTimerStart
import gg.rooftop.Rooftop.core.model.voiceTimerText
import gg.rooftop.Rooftop.ui.ActiveSpaceState
import gg.rooftop.Rooftop.ui.RooftopUiState
import gg.rooftop.Rooftop.ui.components.voiceStart
import gg.rooftop.Rooftop.voice.LiveVoiceState
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** The same cases as `shared/voice-timer.test.ts`. */
class VoiceTimerTest {
    @Test
    fun readsAsOnTheWebAndNeverBelowZero() {
        assertEquals("00:00", voiceTimerText(1_000, 1_999))
        assertEquals("59:59", voiceTimerText(1_000, 3_600_999))
        assertEquals("1:00:00", voiceTimerText(1_000, 3_601_000))
        assertEquals("00:00", voiceTimerText(90_000, 1_000))
    }

    @Test
    fun theServerSaysWhenItBegan() {
        assertEquals(5L, voiceTimerStart(5, 9))
        assertEquals(9L, voiceTimerStart(null, 9))
        assertEquals(9L, voiceTimerStart(0, 9))
        assertNull(voiceTimerStart(null, 0))
    }

    @Test
    fun followsOurOwnCallWhateverIsOnScreen() {
        val looked = ActiveSpaceState(baseUrl = "b", channels = listOf(Channel("v", "v", "voice", voiceStartedAt = 1)))
        val ui = RooftopUiState(
            activeSpace = looked,
            voiceSpaceChannels = listOf(Channel("v", "v", "voice", voiceStartedAt = 7)),
            dmCallStarts = mapOf("ada" to 8L),
        )
        val room = LiveVoiceState(active = true, joinedAt = 20, targetId = "v", serverBase = "a")
        assertEquals(7L, ui.voiceStart(room))
        assertEquals(20L, ui.copy(voiceSpaceChannels = emptyList()).voiceStart(room))
        assertEquals(1L, ui.copy(voiceSpaceChannels = emptyList()).voiceStart(room.copy(serverBase = "b")))
        assertEquals(8L, ui.voiceStart(room.copy(isDmCall = true, targetId = "ada")))
        assertNull(ui.voiceStart(LiveVoiceState()))
    }
}
