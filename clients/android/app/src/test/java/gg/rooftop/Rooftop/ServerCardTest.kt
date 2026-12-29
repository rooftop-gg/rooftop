package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.core.model.CardNumbers
import gg.rooftop.Rooftop.core.model.Member
import gg.rooftop.Rooftop.core.model.ServerInfo
import gg.rooftop.Rooftop.core.model.SiteParts
import gg.rooftop.Rooftop.core.model.VoiceState
import gg.rooftop.Rooftop.core.model.cardNumbers
import gg.rooftop.Rooftop.core.model.rulesOpenAt
import gg.rooftop.Rooftop.core.model.rulesReadKey
import gg.rooftop.Rooftop.core.model.rulesStamp
import gg.rooftop.Rooftop.core.model.runsServer
import gg.rooftop.Rooftop.core.model.showsLookedRoom
import gg.rooftop.Rooftop.core.model.showsRules
import gg.rooftop.Rooftop.core.model.siteParts
import gg.rooftop.Rooftop.ui.i18n.APP_LANGUAGES
import gg.rooftop.Rooftop.ui.i18n.memberCount
import gg.rooftop.Rooftop.ui.i18n.serverCardWordsFor
import gg.rooftop.Rooftop.ui.i18n.stringsFor
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The same cases as `shared/server-card.test.ts`. */
class ServerCardTest {
    private val rules = listOf("Respecte les gens", "Pas de pub")

    @Test
    fun aSiteReadsAsItsHostWholeThenTheRest() {
        assertEquals(SiteParts("https://rooftop.gg/", "rooftop.gg", ""), siteParts("https://rooftop.gg/"))
        assertEquals(SiteParts("https://www.Rooftop.gg/guilde/", "rooftop.gg", "/guilde"), siteParts("https://www.Rooftop.gg/guilde/"))
        assertEquals("rooftop.gg:8443", siteParts("https://rooftop.gg:8443/x")?.host)
        assertEquals("xn--pple-43d.com", siteParts("https://xn--pple-43d.com/")?.host)
        for (bad in listOf(null, "", "http://rooftop.gg", "javascript:alert(1)", "https://paypal.com@evil.example", "https://paypal.com:1@evil.example", "https://localhost", "https://a..gg", "https://rooftop.gg/a b", "https://rooftop.gg/a\n", "https://аpple.com/", "https://rooftop.gg/${"a".repeat(200)}")) {
            assertNull(bad, siteParts(bad))
        }
    }

    @Test
    fun rulesAreToldApartAsOnTheWeb() {
        assertEquals("8e3082cf", rulesStamp(rules))
        assertNotEquals(rulesStamp(listOf("a b", "c")), rulesStamp(listOf("a", "b c")))
        assertEquals("https://squad.rooftop.gg|m-lea", rulesReadKey("https://Squad.rooftop.gg/", "m-lea"))
    }

    @Test
    fun theRulesOpenOnceAgainWhenTheyChangeNeverForWhoeverWritesThem() {
        fun at(open: String?, rules: List<String>, read: String = "", runsIt: Boolean = false, connected: Boolean = true) = rulesOpenAt(open, "a", connected, rules, read, runsIt)
        assertEquals("a", at(null, rules))
        assertNull(at(null, emptyList()))
        assertNull(at(null, rules, rulesStamp(rules)))
        assertEquals("a", at(null, rules + "Le vocal", rulesStamp(rules)))
        assertNull(at(null, rules, runsIt = true))
        // What was kept from last time is not what the server says now.
        assertNull(at(null, rules, connected = false))
        // Open, read again from the card or cut off meanwhile: they stay. None left, or another server: they close.
        assertEquals("a", at("a", rules, rulesStamp(rules), runsIt = true))
        assertEquals("a", at("a", rules, connected = false))
        assertNull(at("a", emptyList()))
        assertNull(at("b", rules, rulesStamp(rules)))
        assertEquals("a", at("b", rules))
    }

    @Test
    fun theWindowWaitsForTheEndOfACallAndNeverHidesOneThatRings() {
        fun shows(open: Boolean = true, asked: Boolean = false, onServer: Boolean = true, ringing: Boolean = false, inCall: Boolean = false) =
            showsRules(open, asked, onServer, ringing, inCall)
        assertTrue(shows())
        assertFalse(shows(open = false) || shows(onServer = false))
        assertFalse(shows(ringing = true) || shows(asked = true, ringing = true))
        assertFalse(shows(inCall = true))
        assertTrue(shows(asked = true, inCall = true))
    }

    @Test
    fun theVoiceRoomLookedAtWaitsForTheRulesAndForACallThatRings() {
        assertTrue(showsLookedRoom(ringing = false, rules = false))
        assertFalse(showsLookedRoom(ringing = true, rules = false) || showsLookedRoom(ringing = false, rules = true))
    }

    @Test
    fun aServerFromBeforeItsNumbersIsCountedLive() {
        val json = Json { ignoreUnknownKeys = true }
        val lea = Member(id = "a", name = "Léa", online = true, voice = VoiceState(channel = "v"))
        val ben = Member(id = "b", name = "Ben")
        val old = json.decodeFromString<ServerInfo>("""{"name":"Guilde","online":9,"members":9}""")
        assertEquals(CardNumbers(1, 2, 1), cardNumbers(old, listOf(lea, ben)))
        assertNull(cardNumbers(old, emptyList()))
        val now = json.decodeFromString<ServerInfo>("""{"name":"Guilde","online":5,"members":8,"voice":0}""")
        assertEquals(CardNumbers(5, 8, 0), cardNumbers(now, listOf(lea, ben)))
    }

    @Test
    fun ownersAndAdminsRunTheServerModsDoNot() {
        val someone = Member(id = "m", name = "Léa")
        assertTrue(listOf(someone.copy(admin = true), someone.copy(platformOwner = true), someone.copy(roleIds = listOf("owner")), someone.copy(roleIds = listOf("admin"))).all { it.runsServer() })
        assertFalse(someone.runsServer() || someone.copy(mod = true, roleIds = listOf("mod")).runsServer())
    }

    @Test
    fun oneMemberIsCountedAsOne() {
        fun said(code: String, vararg counts: Int) = counts.map { memberCount(it, stringsFor(code)) }
        assertEquals(listOf("0 membre", "1 membre", "2 membres"), said("fr", 0, 1, 2))
        assertEquals(listOf("0 members", "1 member", "2 members"), said("en", 0, 1, 2))
        assertEquals(listOf("1 miembro", "2 miembros"), said("es", 1, 2))
        assertEquals(listOf("1 miembro", "2 miembros"), said("es-419", 1, 2))
        assertEquals(listOf("0 membro", "1 membro", "2 membros"), said("pt-BR", 0, 1, 2))
        assertEquals(listOf("0 membros", "1 membro", "2 membros"), said("pt-PT", 0, 1, 2))
        assertEquals(listOf("1 Mitglied", "2 Mitglieder"), said("de", 1, 2))
        assertEquals(listOf("メンバー1人", "メンバー2人"), said("ja", 1, 2))
        assertEquals(listOf("عضو واحد", "عضوان", "3 أعضاء", "11 عضوًا", "100 عضو", "103 أعضاء"), said("ar", 1, 2, 3, 11, 100, 103))
    }

    @Test
    fun itsWordsAreInEveryLanguage() {
        val en = serverCardWordsFor(stringsFor("en"))
        for (lang in APP_LANGUAGES) {
            val words = serverCardWordsFor(stringsFor(lang.code))
            assertTrue(lang.code, listOf(words.welcome, words.online, words.members, words.voice).all { "{0}" in it })
            if (lang.code != "en") assertNotEquals(lang.code, en.enter, words.enter)
        }
    }
}
