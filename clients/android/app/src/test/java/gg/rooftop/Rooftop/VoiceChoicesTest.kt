package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.voice.VoiceChoices
import gg.rooftop.Rooftop.voice.VoiceChoicesKept
import gg.rooftop.Rooftop.ui.components.stillHolds
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class VoiceChoicesTest {
    @Test
    fun theGeneralVolumeGoesOverTheOneOfEachPerson() {
        assertEquals(1.0, VoiceChoices(volume = 0.5f).loudness(2.0), 0.0)
        assertEquals(0.0, VoiceChoices(volume = 0f).loudness(2.0), 0.0)
        // Someone muted, or one's own sound cut, stays so.
        assertEquals(0.0, VoiceChoices().loudness(0.0), 0.0)
    }

    @Test
    fun whatIsChosenIsKeptFromOneCallToTheNext() {
        var kept: String? = "broken"
        val choices = VoiceChoicesKept({ kept }, { kept = it })
        assertEquals(VoiceChoices(), choices.now.value)
        val quiet = VoiceChoices(volume = 0.25f)
        choices.choose(quiet)
        assertEquals(quiet, VoiceChoicesKept({ kept }, {}).now.value)
        choices.choose(VoiceChoices())
        assertNull(kept)
    }

    @Test
    fun heldToTalkOneIsHeardOnlyWhilePressingAndNeverOnceCut() {
        assertTrue(VoiceChoices().opensMic(cut = false, held = false))
        val hold = VoiceChoices(holdToTalk = true)
        assertFalse(hold.opensMic(cut = false, held = false))
        assertTrue(hold.opensMic(cut = false, held = true))
        assertFalse(hold.opensMic(cut = true, held = true))
    }

    @Test
    fun aFingerWellOutOfTheButtonLetsItGo() {
        fun holds(x: Float, y: Float) = stillHolds(x, y, width = 300f, height = 56f, margin = 40f)
        assertTrue(holds(150f, 28f))
        assertTrue(holds(-10f, 80f))
        assertFalse(holds(150f, -60f))
        assertFalse(holds(150f, 120f))
        assertFalse(holds(360f, 28f))
    }
}
