package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.core.model.VoiceHold
import gg.rooftop.Rooftop.core.model.isOurRoomCall
import gg.rooftop.Rooftop.core.net.PlaceEvent
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class VoiceHoldTest {

    @Test
    fun aSanctionOnlyTouchesTheRoomWeAreIn() {
        val here = "https://hub.rooftop.gg"
        assertTrue(isOurRoomCall(false, here, "v1", here, "v1"))
        assertFalse("Another room of this server", isOurRoomCall(false, here, "v1", here, "v2"))
        assertFalse("The same room id on another server", isOurRoomCall(false, here, "v1", "https://raid.rooftop.gg", "v1"))
        assertFalse("A private call", isOurRoomCall(true, here, "v1", here, "v1"))
        assertFalse("No call", isOurRoomCall(false, null, null, here, "v1"))
        assertFalse(isOurRoomCall(false, here, "", here, ""))
    }

    @Test
    fun theLiftOpensOnlyWhatTheModeratorClosed() {
        val open = VoiceHold().cutMic(muted = false)
        assertTrue(open.holdsMic)
        assertTrue(open.micComesBack(deafened = false))
        assertFalse("Their own sound is off", open.micComesBack(deafened = true))
        assertFalse("Their mic was already off", VoiceHold().cutMic(muted = true).micComesBack(deafened = false))
        assertFalse("They cut it themselves since", open.mutedByOneself().micComesBack(deafened = false))
        assertFalse("Still deafened by a moderator", open.cutSound(deafened = false).micComesBack(deafened = false))
        assertFalse("Nothing was held", VoiceHold(micWasOn = true).micComesBack(deafened = false))
        assertTrue(VoiceHold().cutSound(deafened = false).soundComesBack())
        assertFalse(VoiceHold().cutSound(deafened = true).soundComesBack())
    }

    @Test
    fun aSanctionToldTwiceKeepsWhatWasOpenBefore() {
        val once = VoiceHold().cutMic(muted = false).cutSound(deafened = false)
        assertEquals(once, once.cutMic(muted = true).cutSound(deafened = true))
    }

    /** Cut off then back: the server tells the sanction again while all is already off. */
    @Test
    fun aReconnectionDoesNotForgetWhatWasOpen() {
        val back = VoiceHold().cutMic(muted = false).cutSound(deafened = false).reconnected()
        assertFalse("Lifted while we were away, nothing is held", back.holdsMic)
        assertTrue(back.cutMic(muted = true).micComesBack(deafened = false))
        assertTrue(back.cutSound(deafened = true).soundComesBack())
        assertFalse(VoiceHold().cutMic(muted = true).reconnected().cutMic(muted = true).micComesBack(deafened = false))
        assertFalse(VoiceHold().cutSound(deafened = true).reconnected().cutSound(deafened = true).soundComesBack())
    }

    /** Lifted while the line was down, then cut again later with the mic off: that lift must not open what they left closed. */
    @Test
    fun aLiftMissedWhileAwayIsForgotten() {
        val held = VoiceHold().cutMic(muted = false).cutSound(deafened = false)
        val lifted = held.reconnected().allTold()
        assertEquals(VoiceHold(), lifted)
        assertFalse(lifted.cutMic(muted = true).micComesBack(deafened = false))
        assertFalse(lifted.cutSound(deafened = true).soundComesBack())
        assertEquals("Told again, it is still known", held, held.reconnected().cutMic(muted = true).cutSound(deafened = true).allTold())
        val micOnly = held.reconnected().cutMic(muted = true).allTold()
        assertTrue(micOnly.micComesBack(deafened = false))
        assertFalse(micOnly.soundLifted().cutSound(deafened = true).soundComesBack())
        assertEquals("Nothing changes on any other day", held, held.allTold())
    }

    @Test
    fun theSanctionsOfAWelcomeAreAllToldBeforeItsReads() {
        val base = "https://hub.test"
        assertTrue(PlaceEvent.Reads(base, emptyList()).endsWelcome)
        assertFalse(PlaceEvent.RoomMuted(base, "v1").endsWelcome)
        assertFalse(PlaceEvent.RoomDeafened(base, "v1").endsWelcome)
        assertFalse(PlaceEvent.Disconnected(base).endsWelcome)
        val root = listOf(File("src/main"), File("app/src/main")).first { it.isDirectory }
        val vm = File(root, "java/gg/rooftop/Rooftop/ui/RooftopViewModel.kt").readText()
        assertTrue(vm.contains("if (evt.endsWelcome) voiceEngine.holdAllTold()"))
    }

    @Test
    fun whatOneCutOneselfNeverOpensByItself() {
        val held = VoiceHold().cutMic(muted = false).cutSound(deafened = false)
        for (own in listOf(held.mutedByOneself().reconnected(), held.reconnected().mutedByOneself(), held.reconnected().deafenedByOneself())) {
            assertFalse(own.cutMic(muted = true).micComesBack(deafened = false))
        }
        assertFalse(held.reconnected().deafenedByOneself().cutSound(deafened = true).soundComesBack())
        val lifted = held.soundLifted().micLifted()
        assertEquals("Once lifted, nothing is left for the next time", VoiceHold(), lifted)
        assertFalse(lifted.cutMic(muted = true).micComesBack(deafened = false))
    }

    @Test
    fun bothConnectionsLookAtTheRoomFirst() {
        val root = listOf(File("src/main"), File("app/src/main")).first { it.isDirectory }
        val vm = File(root, "java/gg/rooftop/Rooftop/ui/RooftopViewModel.kt").readText()
        val places = vm.substringAfter("private fun collectPlaceEvents(").substringBefore("private fun onSanction(")
        assertFalse(places.contains("is PlaceEvent.RoomKicked -> leaveVoice()"))
        assertFalse(places.contains("voiceEngine.setMuted(true)"))
        assertEquals(2, Regex("is PlaceEvent.Sanction -> onSanction\\(evt\\)").findAll(places).count())
        assertTrue(vm.substringAfter("private fun onSanction(").substringBefore("private fun ").contains("if (!isOurRoomCall("))
    }
}
