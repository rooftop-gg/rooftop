package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.core.model.MessageKey
import gg.rooftop.Rooftop.core.model.mayLeaveInClear
import gg.rooftop.Rooftop.core.model.messageKeyOf
import gg.rooftop.Rooftop.core.net.PushRoute
import gg.rooftop.Rooftop.core.net.PushRouteParser
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class MessageKeyTest {

    @Test
    fun aKeyNamesItsConversationAndItsMessage() {
        assertEquals(MessageKey(true, "abc", 12), messageKeyOf("dm:abc:12"))
        assertEquals(MessageKey(true, "g:abc", 12), messageKeyOf("dm:g:abc:12"))
        assertEquals(MessageKey(false, "room1", 12), messageKeyOf("ch:room1:12"))
        for (key in listOf("", "dm:", "dm:abc", "dm::12", "dm:g:abc:", "dm:abc:x", "ch:room1", "room:abc:12", "abc")) {
            assertNull(key, messageKeyOf(key))
        }
    }

    @Test
    fun onlyWordsThatCameInClearGoToTheTranslator() {
        val encrypted = setOf("abc", "g:abc", "room1")
        fun may(key: String, message: Boolean? = false) = mayLeaveInClear(key, { it.target in encrypted }, { message })
        assertFalse(may("dm:abc:12"))
        assertFalse("An encrypted group's words never leave", may("dm:g:abc:12"))
        assertFalse(may("ch:room1:12"))
        assertTrue(may("dm:other:12"))
        assertTrue(may("dm:g:other:12"))
        assertTrue(may("ch:room2:12"))
        assertFalse("Encrypted when it was written", may("dm:g:other:12", message = true))
        assertFalse("A message we do not hold", may("dm:g:other:12", message = null))
        assertFalse("A key not understood", may("group:other:12"))
        assertFalse(may("dm:other"))
    }

    @Test
    fun theCallOfAGroupOpensThatGroup() {
        assertEquals(PushRoute.Call("abc", autoAnswer = false), PushRouteParser.parse("call:abc"))
        assertEquals(PushRoute.Call("g:abc", autoAnswer = false), PushRouteParser.parse("call:g:abc"))
        assertEquals(PushRoute.Call("g:abc", autoAnswer = true), PushRouteParser.parse("call_answer:g:abc"))
    }
}
