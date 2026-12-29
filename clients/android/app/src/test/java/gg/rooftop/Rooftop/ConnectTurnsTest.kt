package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.voice.ConnectTurns
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

@OptIn(ExperimentalCoroutinesApi::class)
class ConnectTurnsTest {

    /** After a short cut the server gives a new pass for a call that never stopped: its listeners must keep hearing. */
    @Test
    fun aPassForACallStillGoingLeavesItsListenersTheirTurn() = runTest {
        val turns = ConnectTurns()
        val main = StandardTestDispatcher(testScheduler)
        var opened = 0L
        turns.pass(this, main, goesOn = { false }) { opened = it }
        runCurrent()
        assertEquals(opened, turns.get())

        val found = CompletableDeferred<Boolean>()
        turns.pass(this, main, goesOn = { found.await() }) { throw AssertionError("The call was started over") }
        runCurrent()
        assertEquals("Heard while the call is finding its way again", opened, turns.get())
        found.complete(true)
        runCurrent()
        assertEquals("Heard once it went on", opened, turns.get())
    }

    @Test
    fun aPassThatStartsOverTakesTheTurnAndStopsTheEarlierOne() = runTest {
        val turns = ConnectTurns()
        val main = StandardTestDispatcher(testScheduler)
        var first = 0L
        var stopped = false
        turns.pass(this, main, goesOn = { false }) {
            first = it
            try { awaitCancellation() } finally { stopped = true }
        }
        runCurrent()
        var second = 0L
        turns.pass(this, main, goesOn = { false }) { second = it }
        runCurrent()
        assertTrue(stopped)
        assertNotEquals(first, turns.get())
        assertEquals(second, turns.get())
    }

    @Test
    fun nothingAskedForOpensOnceTheCallIsLeft() = runTest {
        val turns = ConnectTurns()
        val main = StandardTestDispatcher(testScheduler)
        var opened = false
        turns.pass(this, main, goesOn = { false }) { opened = true }
        turns.pass(this, main, goesOn = { false }) { opened = true }
        turns.end()
        runCurrent()
        assertFalse(opened)
    }

    @Test
    fun theCallOpensAndEndsThroughItsTurns() {
        val root = listOf(File("src/main"), File("app/src/main")).first { it.isDirectory }
        val engine = File(root, "java/gg/rooftop/Rooftop/voice/LiveKitVoiceEngine.kt").readText()
        assertTrue(engine.substringAfter("fun connectMedia(").contains("connectGeneration.pass("))
        for (start in listOf("fun startConnecting(", "fun leave()")) {
            assertTrue(start, engine.substringAfter(start).substringBefore("\n    }\n").contains("connectGeneration.end()"))
        }
    }
}
