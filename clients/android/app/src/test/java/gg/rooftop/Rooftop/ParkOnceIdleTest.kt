package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.core.net.sentTrail
import gg.rooftop.Rooftop.ui.parkOnceIdle
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class ParkOnceIdleTest {
    /** Looked at only once, the connections of an account not ready at 30 s stayed open until Android stopped the app. */
    @Test
    fun notIdleAtFirstItIsLookedAtAgain() = runTest {
        var idle = false
        var parked = 0
        launch { parkOnceIdle({ idle }, { parked++ }) }
        advanceTimeBy(100_000)
        assertEquals(0, parked)
        idle = true
        advanceTimeBy(30_000)
        runCurrent()
        assertEquals(1, parked)
        advanceTimeBy(600_000)
        assertEquals("Once", 1, parked)
    }

    @Test
    fun backOnTheScreenNothingIsClosed() = runTest {
        var parked = 0
        val job = launch { parkOnceIdle({ true }, { parked++ }) }
        advanceTimeBy(29_000)
        job.cancel()
        advanceTimeBy(60_000)
        assertEquals(0, parked)
    }

    @Test
    fun whatTheEncryptionAsksDoesNotHideWhatWasDone() {
        assertEquals("say", sentTrail("", "say", ""))
        assertEquals("say+e2ee/kt_proof", sentTrail("say", "e2ee", "kt_proof"))
        assertEquals("say+e2ee/sync", sentTrail("say+e2ee/kt_proof", "e2ee", "sync"))
        assertEquals("room/edit", sentTrail("say+e2ee/sync", "room", "edit"))
        assertEquals("e2ee/kt_proof", sentTrail("", "e2ee", "kt_proof"))
        assertEquals("e2ee/sync", sentTrail("e2ee/kt_proof", "e2ee", "sync"))
    }
}
