package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.voice.OneSystemCall
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class OneSystemCallTest {
    private val calls = OneSystemCall()

    @Test
    fun aRoomThenACallInTheSameBreathIsToldOnce() {
        assertTrue(calls.wants(1))
        assertFalse(calls.wants(1))
        assertEquals(0, calls.answered(1, taken = true))
        assertFalse(calls.wants(1))
    }

    @Test
    fun anotherCallWaitsForTheAnswerAndTheLastOneWins() {
        assertTrue(calls.wants(1))
        assertFalse(calls.wants(2))
        assertFalse(calls.wants(3))
        assertEquals(3, calls.answered(1, taken = false))
        assertEquals(0, calls.answered(1, taken = false))
        assertEquals(0, calls.answered(3, taken = true))
    }

    @Test
    fun leftWhileItWaitedItIsNotTold() {
        assertTrue(calls.wants(1))
        assertFalse(calls.wants(2))
        calls.ended(2)
        assertEquals(0, calls.answered(1, taken = false))
    }

    @Test
    fun leftBeforeTheSystemAnswersItMakesWayForTheNextOne() {
        assertTrue(calls.wants(1))
        calls.ended(1)
        assertFalse(calls.wants(2))
        calls.ended(2)
        assertFalse(calls.wants(3))
        assertEquals(3, calls.answered(1, taken = false))
        // Its turn came and it was left at once: the system is not told, and the next one is free to go.
        calls.ended(3)
        assertEquals(0, calls.answered(3, taken = false))
        assertTrue(calls.wants(4))
    }

    @Test
    fun refusedOrOverItMayBeToldAgain() {
        assertTrue(calls.wants(1))
        calls.answered(1, taken = false)
        assertTrue(calls.wants(1))
        calls.answered(1, taken = true)
        calls.ended(1)
        assertTrue(calls.wants(1))
    }
}
