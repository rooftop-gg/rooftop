package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.core.net.HeldActions
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class HeldActionsTest {
    private var now = 0L
    private val held = HeldActions { now }

    @Test
    fun whatMeansTheSameAMomentLaterWaitsInOrder() {
        assertTrue(held.keep("react", "a"))
        assertTrue(held.keep("unsay", "b"))
        for (type in listOf("voice", "say", "edit", "typing", "e2ee", "mls")) assertFalse(type, held.keep(type, type))
        assertEquals(listOf("a", "b"), held.take())
        assertEquals(emptyList<String>(), held.take())
    }

    @Test
    fun whatWasDoneTooLongAgoIsForgottenAndTheListIsBounded() {
        held.keep("unsay", "old")
        now = 14_000
        held.keep("unsay", "new")
        now = 16_000
        assertEquals(listOf("new"), held.take())
        repeat(100) { held.keep("read", "$it") }
        assertEquals(48, held.take().size)
    }
}
