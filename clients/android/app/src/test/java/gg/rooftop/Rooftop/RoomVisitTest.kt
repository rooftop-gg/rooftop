package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.core.model.Channel
import gg.rooftop.Rooftop.core.model.RoomAsked
import gg.rooftop.Rooftop.core.model.RoomShown
import gg.rooftop.Rooftop.core.model.RoomStep
import gg.rooftop.Rooftop.core.model.WaitingLink
import gg.rooftop.Rooftop.core.model.isNewIntent
import gg.rooftop.Rooftop.core.model.nameOf
import gg.rooftop.Rooftop.core.model.opensHere
import gg.rooftop.Rooftop.core.model.parseInviteLinkOrCode
import gg.rooftop.Rooftop.core.model.parseSelfHostUrl
import gg.rooftop.Rooftop.core.model.roomLink
import gg.rooftop.Rooftop.core.model.shownFor
import gg.rooftop.Rooftop.core.model.stepTo
import gg.rooftop.Rooftop.core.model.withoutRoomKey
import gg.rooftop.Rooftop.ui.RooftopUiState
import gg.rooftop.Rooftop.ui.i18n.APP_LANGUAGES
import gg.rooftop.Rooftop.ui.i18n.roomWordsFor
import gg.rooftop.Rooftop.ui.i18n.stringsFor
import gg.rooftop.Rooftop.ui.leadsToRoom
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** A room's link leads to that room, with its key, and the room is never taken for the server's key. */
class RoomVisitTest {
    private fun read(link: String) = parseInviteLinkOrCode(link).let { listOf(it?.slug, it?.inviteCode, it?.channelId, it?.roomKey) }

    @Test
    fun `a link says its server, its keys and its room`() {
        assertEquals(listOf("guilde", null, "c1", null), read("https://rooftop.gg/i/guilde#r=c1"))
        assertEquals(listOf("guilde", null, "c1", "a/b"), read("https://rooftop.gg/i/guilde#r=c1&rk=a%2Fb"))
        assertEquals(listOf("guilde", "k", "c1", "s"), read("rooftop://i/guilde#i=k&r=c1&rk=s"))
        assertEquals(listOf("guilde", "k", "c1", null), read("https://guilde.rooftop.gg/join#r=c1&i=k"))
        assertEquals(listOf("guilde", "k+1", null, null), read("https://rooftop.gg/i/guilde#k+1"))
        assertEquals(listOf("guilde", null, "general", null), read("https://rooftop.gg/r/guilde/general"))
        assertNull(parseInviteLinkOrCode("https://example.org/i/guilde#r=c1&rk=s"))
    }

    @Test
    fun `what the app gives, it takes back`() {
        val room = Channel(id = "c1", name = "vip", inviteCode = "s&1")
        assertEquals(listOf("guilde", "k", "c1", "s&1"), read(roomLink("https://rooftop.gg/i/guilde#k", room)))
        assertEquals(listOf("guilde", null, "c1", "s&1"), read(roomLink("https://rooftop.gg/i/guilde", room)))
    }

    @Test
    fun `a voice room without a conversation is looked at, never read`() {
        val rooms = listOf(
            Channel(id = "lobby", name = "Lobby", kind = "voice"),
            Channel(id = "old", name = "Old", kind = "voice", textId = "old-text"),
            Channel(id = "general", name = "general", kind = "text"),
        )
        assertEquals(RoomShown(null, looked = "lobby"), rooms.shownFor("lobby"))
        assertEquals(RoomShown("old-text"), rooms.shownFor("old"))
        assertEquals(RoomShown("old-text"), rooms.shownFor("old-text"))
        assertEquals(RoomShown("general"), rooms.shownFor("general"))
        assertEquals(RoomShown("not-told-yet"), rooms.shownFor("not-told-yet"))
    }

    @Test
    fun `a room a link leads to is not left behind the call one is in`() {
        val inCall = RooftopUiState(voiceScreenOpen = true, lookedRoom = "v1")
        assertEquals(inCall.copy(voiceScreenOpen = false, ledSomewhere = 1), inCall.leadsToRoom())
        // On the server already on screen too, for a voice room as for one to read.
        val model = listOf("src/main", "app/src/main").map { File("$it/java/gg/rooftop/Rooftop/ui/RooftopViewModel.kt") }.first { it.isFile }.readText()
        val asked = model.substringAfter("private fun openAsked(").substringBefore("\n    }\n")
        assertTrue(asked.indexOf("leadsToRoom()") in 0 until asked.indexOf("lookAtRoom("))
    }

    @Test
    fun `no page of the settings stays over what a link or a notification leads to`() {
        assertEquals(2, RooftopUiState().leadsToRoom().leadsToRoom().ledSomewhere)
        val ui = listOf("src/main", "app/src/main").map { File("$it/java/gg/rooftop/Rooftop/ui") }.first { it.isDirectory }
        val model = File(ui, "RooftopViewModel.kt").readText()
        assertTrue(model.substringAfter("fun handleNotificationOpen(").substringBefore("when (route)").contains("ledSomewhere = it.ledSomewhere + 1"))
        assertTrue(model.substringAfter("    fun selectSpace(").substringBefore("\n    }\n").contains("ledSomewhere = if (shown != null) it.ledSomewhere + 1"))
        assertTrue(Regex("""LaunchedEffect\(ui\.ledSomewhere\) \{\s+if \(ui\.ledSomewhere > 0\) subScreen = ProfileSubScreen\.NONE""").containsMatchIn(File(ui, "RooftopApp.kt").readText()))
    }

    @Test
    fun `a room goes by its name, never by its id`() {
        val rooms = listOf(Channel(id = "bce9bfd7", name = "Vocal", kind = "voice", textId = "t1"), Channel(id = "59101a50", name = " "))
        assertEquals("Vocal", rooms.nameOf("bce9bfd7"))
        assertEquals("Vocal", rooms.nameOf("t1"))
        assertNull(rooms.nameOf("59101a50"))
        assertNull(emptyList<Channel>().nameOf("bce9bfd7"))
    }

    @Test
    fun `a room the server does not tell may only be locked`() {
        for (lang in APP_LANGUAGES) {
            val words = roomWordsFor(stringsFor(lang.code))
            assertTrue(lang.code, words.goneOrLocked.length > words.gone.length)
            if (lang.code != "en") assertNotEquals(lang.code, roomWordsFor(stringsFor("en")).goneOrLocked, words.goneOrLocked)
        }
    }

    @Test
    fun `the keys are never written in words`() {
        assertFalse(parseInviteLinkOrCode("https://rooftop.gg/i/guilde#i=secret&r=c1&rk=secret").toString().contains("secret"))
    }

    @Test
    fun `only our own invites open here`() {
        val site = "https://rooftop.gg"
        assertTrue(opensHere("https://rooftop.gg/i/guilde#r=c1", site))
        assertTrue(opensHere("https://guilde.rooftop.gg/join#k", site))
        assertFalse(opensHere("https://rooftop.gg/rules", site))
        assertFalse(opensHere("https://rooftop.gg.evil.example/i/guilde#k", site))
    }

    @Test
    fun `a link that waits never opens for the next account`() {
        val waiting = WaitingLink().apply { keep("a") }
        // Back to the address before the account had a name: still the first sign-in.
        waiting.signedOut(named = false)
        assertEquals("a", waiting.link)
        waiting.signedOut(named = true)
        assertNull(waiting.take())
    }

    @Test
    fun `only a link of ours walks into a voice room, and never once the app was closed`() {
        val waiting = WaitingLink().apply { keep("a", entersVoice = true) }
        assertTrue(waiting.entersVoice)
        waiting.keep("b")
        assertFalse(waiting.entersVoice)
        waiting.keep("a", entersVoice = true)
        waiting.take()
        assertFalse(waiting.entersVoice)
        assertFalse(WaitingLink().apply { restore("a") }.entersVoice)
    }

    @Test
    fun `a link is followed once, whatever draws the screen again`() {
        assertTrue(isNewIntent(drawnAgain = false, fromRecents = false))
        assertFalse(isNewIntent(drawnAgain = true, fromRecents = false))
        assertFalse(isNewIntent(drawnAgain = false, fromRecents = true))
        // Closed while one signed in: it still waits. Drawn again after it was followed: nothing comes back.
        val waiting = WaitingLink().apply { restore("a") }
        assertEquals("a", waiting.take())
        waiting.restore("a")
        assertNull(waiting.link)
    }

    @Test
    fun `the link of a server of one's own leads to its room`() {
        val own = parseSelfHostUrl("https://voice.example.com/join#i=k&r=c1&rk=a%2Fb")
        assertEquals("k", own?.inviteCode)
        assertEquals("https://voice.example.com", own?.base)
        assertEquals("c1" to "a/b", own?.channelId to own?.roomKey)
        assertNull(parseSelfHostUrl("http://voice.example.com/join#r=c1&rk=s"))
        assertNull(parseSelfHostUrl("https://guilde.rooftop.gg/join#r=c1&rk=s"))
    }

    @Test
    fun `the key of a room is never written down, and comes back with the link the screen was opened with`() {
        val link = "https://rooftop.gg/i/guilde#i=k&r=c1&rk=s%261&m=12"
        assertEquals("https://rooftop.gg/i/guilde#i=k&r=c1&m=12", withoutRoomKey(link))
        assertEquals("https://rooftop.gg/i/guilde", withoutRoomKey("https://rooftop.gg/i/guilde#key=s"))
        assertEquals("a server's own key stays", "https://rooftop.gg/i/guilde#k", withoutRoomKey("https://rooftop.gg/i/guilde#k"))
        assertEquals("https://rooftop.gg/i/guilde", withoutRoomKey("https://rooftop.gg/i/guilde"))

        val saved = WaitingLink().apply { keep(link) }.toSave()
        assertEquals(link, WaitingLink().apply { restore(saved, opened = link) }.link)
        assertEquals("another link since", saved, WaitingLink().apply { restore(saved, opened = "https://rooftop.gg/i/pub#rk=x") }.link)
        assertEquals(saved, WaitingLink().apply { restore(saved) }.link)
    }

    @Test
    fun `a link leads to its message`() {
        fun message(link: String) = parseInviteLinkOrCode(link)?.messageId
        assertEquals(42L, message("https://rooftop.gg/i/guilde#r=c1&m=42"))
        assertEquals(42L, message("rooftop://i/guilde#i=k&r=c1&rk=s&m=42"))
        assertNull(message("https://rooftop.gg/i/guilde#r=c1&m=abc"))
        assertNull(message("https://rooftop.gg/i/guilde#r=c1&m=-3"))
        assertEquals(7L, parseSelfHostUrl("https://chat.example.org/#r=c1&m=7")?.messageId)
    }

    @Test
    fun `a room is opened, unlocked, or said to be gone`() {
        val rooms = listOf(Channel(id = "lobby", name = "Lobby", kind = "voice", textId = "lobby-text"))
        fun step(room: String, key: String? = null) = rooms.stepTo(RoomAsked("https://guilde.rooftop.gg", room, key))
        assertEquals(RoomStep.OPEN, step("lobby"))
        assertEquals(RoomStep.OPEN, step("lobby-text"))
        assertEquals("already ours, its key is not needed", RoomStep.OPEN, step("lobby", key = "s"))
        assertEquals(RoomStep.UNLOCK, step("vip", key = "s"))
        assertEquals(RoomStep.GONE, step("deleted"))
    }
}
