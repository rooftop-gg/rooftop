package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.core.model.Channel
import gg.rooftop.Rooftop.core.model.CutBy
import gg.rooftop.Rooftop.core.model.VOICE_WAIT_MS
import gg.rooftop.Rooftop.core.model.VoiceWait
import gg.rooftop.Rooftop.core.model.cutAfter
import gg.rooftop.Rooftop.core.model.mutedOnArrival
import gg.rooftop.Rooftop.voice.LiveVoiceState
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Test

/** A voice room asked for on a server that has not answered yet. */
class VoiceWaitTest {
    private val rooms = listOf(Channel(id = "quiet", name = "Quiet", kind = "voice", muteOnJoin = true), Channel(id = "open", name = "Open", kind = "voice"))

    @Test
    fun aRoomIsNeverEnteredLateNorElsewhere() {
        val wait = VoiceWait("https://den.rooftop.gg", at = 1_000L)
        assertEquals(true, wait.enters("https://den.rooftop.gg", 1_000L + VOICE_WAIT_MS - 1))
        assertEquals(false, wait.enters("https://den.rooftop.gg", 1_000L + VOICE_WAIT_MS))
        assertEquals(false, wait.enters("https://pub.rooftop.gg", 1_001L))
    }

    @Test
    fun theMicrophoneStaysOffUntilTheRoomIsKnown() {
        assertEquals(true, mutedOnArrival("quiet", rooms))
        assertEquals(false, mutedOnArrival("open", rooms))
        assertEquals(true, mutedOnArrival("elsewhere", rooms))
        assertEquals(true, mutedOnArrival("open", emptyList()))
    }

    @Test
    fun theServerSettlesItUnlessThePersonDid() {
        assertEquals("Off by doubt, the room lets it on", false, mutedOnArrival("open", rooms, asked = true, now = true))
        assertEquals("Told since that one comes in with it off", true, mutedOnArrival("quiet", rooms, asked = false, now = false))
        assertEquals("Cut by a phone call, no room opens it", true, mutedOnArrival("open", rooms, asked = true, now = true, cut = CutBy.PHONE))
        assertEquals("Turned on by hand", false, mutedOnArrival("quiet", rooms, asked = true, now = false))
        assertEquals("Turned off by hand", true, mutedOnArrival("open", rooms, asked = false, now = true))
    }

    @Test
    fun aMicrophoneCutByHandStaysCutWhateverTheRoomOrANewTry() {
        // Open on the way in, cut by hand, the server never answers: « Try again » asks with it off, and it was not by doubt.
        val cut = cutAfter(null, muted = true, byHand = true)
        assertEquals(CutBy.HAND, cut)
        assertEquals(true, mutedOnArrival("open", rooms, asked = true, now = true, cut = cut))

        // A room not known yet: off by doubt, opened by hand, then cut again while it waits. As when it was asked, but theirs.
        var held = cutAfter(null, muted = true, byHand = false)
        assertEquals("Off by doubt is nobody's", null, held)
        assertEquals(false, mutedOnArrival("open", rooms, asked = true, now = true, cut = held))
        held = cutAfter(held, muted = false, byHand = true)
        held = cutAfter(held, muted = true, byHand = true)
        assertEquals(true, mutedOnArrival("open", rooms, asked = true, now = true, cut = held))
    }

    @Test
    fun onlyOpeningItLetsGoOfACut() {
        assertEquals("A room that comes in cut changes nothing", CutBy.HAND, cutAfter(CutBy.HAND, muted = true, byHand = false))
        assertEquals("A phone call still holds it, tapped again or not", CutBy.PHONE, cutAfter(CutBy.PHONE, muted = true, byHand = true))
        assertEquals(null, cutAfter(CutBy.PHONE, muted = false, byHand = true))
        assertEquals(null, cutAfter(CutBy.HAND, muted = false, byHand = false))
    }

    @Test
    fun aCallAnsweredMeanwhileIsNotTheOneFromBefore() {
        val none = LiveVoiceState()
        val answered = LiveVoiceState(active = true, joinedAt = 5L)
        assertNotEquals(none.call, answered.call)
        assertNotEquals(answered.call, answered.copy(joinedAt = 9L).call)
        assertEquals("muted meanwhile, or moved by a moderator", answered.call, answered.copy(muted = true, targetId = "v2").call)
        assertEquals("left", none.call, LiveVoiceState(joinedAt = 5L).call)
    }
}
