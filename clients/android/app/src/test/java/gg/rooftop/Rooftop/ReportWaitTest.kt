package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.core.model.ReportAnswer
import gg.rooftop.Rooftop.core.model.ReportWait
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class ReportWaitTest {

    @Test
    fun aReportIsSaidSentOnlyOnceTheServerTookIt() {
        val wait = ReportWait()
        assertNull("Nothing was asked", wait.reported(true, null))
        val nonce = wait.asked(home = true)
        assertTrue("The server keeps 64 characters at most", nonce.length <= 64)
        assertNull("Another connection", wait.reported(false, nonce))
        assertNull(wait.reported(true, "rep-other"))
        assertEquals(ReportAnswer.Sent, wait.reported(true, nonce))
        assertNull("Only once", wait.reported(true, nonce))
        assertFalse("Answered: no longer waited for", wait.givenUp(nonce))
        assertTrue(wait.givenUp(wait.asked(home = false)))
    }

    @Test
    fun aRefusalSaysWhy() {
        val wait = ReportWait()
        assertEquals(ReportAnswer.Wait(12), wait.refused(false, wait.asked(false), "slow_down", 12))
        assertEquals(ReportAnswer.Enough, wait.refused(false, wait.asked(false), "slow_down", null))
        assertEquals(ReportAnswer.Enough, wait.refused(true, wait.asked(true), "slow", null))
        assertEquals(ReportAnswer.Unconfirmed, wait.refused(true, wait.asked(true), "bad", null))
    }

    @Test
    fun anOlderServerAnswersWithoutTheNonce() {
        val wait = ReportWait()
        wait.asked(home = false)
        assertNull("An error about something else", wait.refused(false, null, "bad", null))
        assertNull("A message refused, not the report", wait.refused(false, "say-1", "slow_down", null))
        assertEquals(ReportAnswer.Sent, wait.reported(false, null))
        assertNull(wait.refused(false, null, "slow_down", 5))
    }

    @Test
    fun askingIsNotSaidSent() {
        val root = listOf(File("src/main"), File("app/src/main")).first { it.isDirectory }
        val vm = File(root, "java/gg/rooftop/Rooftop/ui/RooftopViewModel.kt").readText()
        for (way in listOf("fun reportChannelMessage(", "fun reportDmMessage(")) {
            assertFalse(way, vm.substringAfter(way).substringBefore("\n    }\n").contains("reportSent"))
        }
        assertTrue(vm.contains("is HomeEvent.Reported -> reportWait.reported(true, evt.nonce)"))
        assertTrue(vm.contains("is PlaceEvent.Reported -> reportWait.reported(false, evt.nonce)"))
    }
}
