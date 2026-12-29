package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.voice.VoiceSeat
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** The keys of a call leave only from a seat, and always once we have one. */
class VoiceSeatTest {
    private val seat = VoiceSeat()

    private fun says(waiting: Boolean, offline: Boolean) = assertEquals(waiting to offline, seat.waiting to seat.offline)

    @Test
    fun aLineCutWhileWeAreLetInDoesNotHoldTheKeysBackForGood() {
        seat.asked()
        seat.cut()
        says(waiting = true, offline = true)
        seat.given()
        says(waiting = false, offline = false)
    }

    @Test
    fun theKeysWaitForTheSeatAskedForAgain() {
        seat.asked()
        seat.given()
        seat.cut()
        seat.asked()
        says(waiting = true, offline = false)
        seat.given()
        assertFalse(seat.waiting)
        seat.cut()
        seat.left()
        says(waiting = false, offline = false)
    }

    @Test
    fun aRoomEnteredOnASecondLineIsAskedForLikeOnTheFirst() {
        val vm = listOf("src/main", "app/src/main").map { File("$it/java/gg/rooftop/Rooftop/ui/RooftopViewModel.kt") }.first { it.isFile }.readText()
        val pending = vm.substringAfter("} else if (pending != null && !activeVoiceInHome) {").substringBefore("resumeVoiceAfterReconnect()")
        assertTrue(pending.indexOf("voiceSeat.asked()") in 0 until pending.indexOf("voicePlaceSocket.setVoice("))
    }
}
