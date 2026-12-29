package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.core.model.Group
import gg.rooftop.Rooftop.core.model.GroupMember
import gg.rooftop.Rooftop.core.model.Person
import gg.rooftop.Rooftop.core.net.sendNow
import gg.rooftop.Rooftop.ui.WizzBlock
import gg.rooftop.Rooftop.ui.dmWizzBlock
import gg.rooftop.Rooftop.ui.i18n.APP_LANGUAGES
import gg.rooftop.Rooftop.ui.i18n.stringsFor
import gg.rooftop.Rooftop.ui.i18n.voiceBarWordsFor
import gg.rooftop.Rooftop.ui.i18n.dmWordsFor
import gg.rooftop.Rooftop.ui.i18n.wizzBy
import gg.rooftop.Rooftop.ui.i18n.wizzWhy
import kotlinx.serialization.json.JsonObject
import okhttp3.Request
import okhttp3.WebSocket
import okio.ByteString
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class WizzTest {
    @Test
    fun theToolsAreSaidInEveryLanguage() {
        for (lang in APP_LANGUAGES) {
            val strings = stringsFor(lang.code)
            assertTrue(lang.code, voiceBarWordsFor(strings).tools.isNotBlank() && voiceBarWordsFor(strings).room.isNotBlank())
            if (lang.code != "en" && lang.code != "fr") assertNotEquals(lang.code, voiceBarWordsFor(stringsFor("en")).phoneCut, voiceBarWordsFor(strings).phoneCut)
        }
    }

    @Test
    fun aWizzSaysWhoSentIt() {
        assertEquals("Ana t'a envoyé un wizz", dmWordsFor(stringsFor("fr")).wizzBy("Ana", direct = true))
        assertEquals("Ana a envoyé un wizz", dmWordsFor(stringsFor("fr")).wizzBy("Ana", direct = false))
        assertEquals("Ana sent a nudge", dmWordsFor(stringsFor("en")).wizzBy("Ana", direct = false))
    }

    @Test
    fun aWizzThatCannotBeSentSaysWhy() {
        fun pal(id: String, online: Boolean, status: String = "online") = Person(id = id, name = id, online = online, status = status)
        val friends = listOf(pal("on", true), pal("busy", true, "busy"), pal("off", false))
        fun dm(id: String, until: Long? = null, people: List<String> = emptyList(), connected: Boolean = true) =
            dmWizzBlock(id, connected, friends, listOf(Group(id = "g:1", people = people.map { GroupMember(id = it, name = it) })), until, nowMs = 1_000L)
        assertEquals(null, dm("on"))
        assertEquals(WizzBlock.OFFLINE, dm("off"))
        assertEquals(WizzBlock.BUSY, dm("busy"))
        assertEquals(WizzBlock.RESTING, dm("on", until = 2_000L))
        assertEquals("Oneself", WizzBlock.OFFLINE, dm("on", connected = false))
        assertEquals("Someone here can still be shaken", null, dm("g:1", people = listOf("off", "busy", "on")))
        assertEquals(WizzBlock.BUSY, dm("g:1", people = listOf("off", "busy")))
        assertEquals(WizzBlock.OFFLINE, dm("g:1", people = listOf("off")))

        for (lang in APP_LANGUAGES) {
            val strings = stringsFor(lang.code)
            val said = listOf(WizzBlock.OFFLINE, WizzBlock.BUSY, WizzBlock.RESTING, WizzBlock.LISTEN_ONLY).map { wizzWhy(strings, it).orEmpty() }
            assertTrue(lang.code, said.none(String::isBlank) && said.distinct().size == said.size)
            assertEquals(null, wizzWhy(strings, WizzBlock.OTHER))
        }
    }

    @Test
    fun aWizzThatDidNotLeaveIsNotSaidSent() {
        val line = Line()
        val wizz = JsonObject(emptyMap())
        assertFalse(sendNow(null, true, wizz))
        assertFalse(sendNow(line, false, wizz))
        assertEquals(0, line.asked)
        // The connection just fell, and nobody told us yet.
        assertFalse(sendNow(line, true, wizz))
        line.up = true
        assertTrue(sendNow(line, true, wizz))
    }

    private class Line(var up: Boolean = false, var asked: Int = 0) : WebSocket {
        override fun send(text: String): Boolean = up.also { asked++ }
        override fun send(bytes: ByteString): Boolean = error("words only")
        override fun request(): Request = error("not asked")
        override fun queueSize(): Long = 0
        override fun close(code: Int, reason: String?): Boolean = true
        override fun cancel() = Unit
    }
}
