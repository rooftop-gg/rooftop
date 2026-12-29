package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.voice.MicLine
import gg.rooftop.Rooftop.voice.MicTurns
import gg.rooftop.Rooftop.voice.ShareLine
import gg.rooftop.Rooftop.voice.ShareTurns
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Our voice and our screen through a connection that starts over: nothing before its encryption, and nobody left mute unknowingly. */
@OptIn(ExperimentalCoroutinesApi::class)
class ReconnectTurnsTest {
    private class Mic : MicLine {
        override var open = true
        override var published = false
        var refusals = 0
        var sealsAfter = 0
        var heard = false
        override val sealed get() = published && sealsAfter-- <= 0

        override suspend fun publish(): Boolean {
            assertFalse("published once at a time", published)
            delay(50)
            if (refusals-- > 0) error("no way yet")
            published = true
            return true
        }

        override suspend fun speak() {
            assertTrue("never in clear", published && open)
            heard = true
        }

        override suspend fun hush() {
            heard = false
        }

        fun cut() {
            heard = false
            published = false
            open = false
        }
    }

    private class Screen : ShareLine {
        override var open = true
        override var published = false
        var takes = true
        var encrypts = true
        var seen = false
        var drops = 0
        override val covered get() = published && encrypts

        override suspend fun publish(): Boolean {
            delay(50)
            published = takes
            return takes
        }

        override fun film() {
            assertTrue("never in clear", covered && open)
            seen = true
        }

        override fun rest() {
            seen = false
        }

        override fun drop() {
            rest()
            published = false
            drops++
        }
    }

    @Test
    fun theVoiceWaitsForItsEncryption() = runTest {
        val mic = Mic().apply { sealsAfter = 2 }
        MicTurns().settle(mic) { true }
        assertTrue(mic.heard)
    }

    @Test
    fun theVoiceComesBackAfterACutUnlessItWasCutMeanwhile() = runTest {
        val turns = MicTurns()
        val mic = Mic()
        var wanted = true
        turns.settle(mic) { wanted }
        mic.cut()
        turns.settle(mic) { wanted }
        assertFalse("nothing while the way is being found", mic.heard || mic.published)
        mic.open = true
        turns.settle(mic) { wanted }
        assertTrue(mic.heard)
        mic.cut()
        wanted = false
        mic.open = true
        turns.settle(mic) { wanted }
        assertFalse(mic.heard || mic.published)
    }

    @Test
    fun aMicrophoneThatFailsIsTriedAgainThenTold() = runTest {
        val turns = MicTurns()
        val late = Mic().apply { refusals = 2 }
        turns.settle(late) { true }
        assertTrue(late.heard)
        val never = Mic().apply { sealsAfter = Int.MAX_VALUE }
        assertTrue(runCatching { turns.settle(never) { true } }.isFailure)
        assertFalse(never.heard)
    }

    @Test
    fun aMicrophoneCutWhileItIsTriedAgainStaysCut() = runTest {
        val mic = Mic().apply { sealsAfter = 1 }
        var wanted = true
        val turn = launch { MicTurns().settle(mic) { wanted } }
        advanceTimeBy(100)
        wanted = false
        turn.join()
        assertFalse(mic.heard)
    }

    @Test
    fun theScreenRestsThroughACutAndComesBackEncrypted() = runTest {
        val turns = ShareTurns()
        val screen = Screen()
        assertTrue(turns.settle(screen) { true })
        screen.open = false
        screen.published = false
        assertFalse(turns.settle(screen) { true })
        assertFalse(screen.seen)
        screen.open = true
        assertTrue(turns.settle(screen) { true })
        assertTrue(screen.seen)
    }

    @Test
    fun aScreenWithoutItsEncryptionIsTakenOut() = runTest {
        val screen = Screen().apply { encrypts = false }
        assertTrue(runCatching { ShareTurns().settle(screen) { true } }.isFailure)
        assertFalse(screen.seen || screen.published)
    }

    @Test
    fun aRefusedScreenIsToldAtOnceButTriedAgainAfterACut() = runTest {
        val turns = ShareTurns()
        val screen = Screen().apply { takes = false }
        assertTrue(runCatching { turns.settle(screen) { true } }.isFailure)
        assertEquals("the person waits for it", 50L, testScheduler.currentTime)
        screen.takes = true
        turns.settle(screen) { true }
        screen.published = false
        screen.takes = false
        val back = launch { assertTrue(turns.settle(screen) { true }) }
        advanceTimeBy(500)
        screen.takes = true
        back.join()
        assertTrue(screen.seen)
    }

    @Test
    fun aScreenStoppedOnItsWayNeverShows() = runTest {
        val turns = ShareTurns()
        val screen = Screen()
        var wanted = true
        val turn = launch { turns.settle(screen) { wanted } }
        advanceTimeBy(10)
        wanted = false
        turns.end(screen)
        assertEquals("the turn that brings it takes it out", 1, screen.drops)
        turn.join()
        assertFalse(screen.seen || screen.published)
        turns.settle(screen) { true }
        turns.end(screen)
        assertFalse(screen.seen || screen.published)
    }
}
