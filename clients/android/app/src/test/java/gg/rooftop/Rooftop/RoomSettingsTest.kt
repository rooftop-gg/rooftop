package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.core.model.Channel
import gg.rooftop.Rooftop.core.model.ChannelCapabilities
import gg.rooftop.Rooftop.core.model.ChannelRead
import gg.rooftop.Rooftop.core.model.RoomCut
import gg.rooftop.Rooftop.core.model.RoomNotify
import gg.rooftop.Rooftop.core.model.RoomPref
import gg.rooftop.Rooftop.core.model.RoomWho
import gg.rooftop.Rooftop.core.model.ServerChange
import gg.rooftop.Rooftop.core.model.ServerInfo
import gg.rooftop.Rooftop.core.model.ServerShown
import gg.rooftop.Rooftop.core.model.SpaceEntry
import gg.rooftop.Rooftop.core.model.cutUntil
import gg.rooftop.Rooftop.core.model.modeAt
import gg.rooftop.Rooftop.core.model.roomLink
import gg.rooftop.Rooftop.core.model.roomOfConversation
import gg.rooftop.Rooftop.core.model.roomPrefMessage
import gg.rooftop.Rooftop.core.model.roomPrefSet
import gg.rooftop.Rooftop.core.model.roomRights
import gg.rooftop.Rooftop.ui.ActiveSpaceState
import gg.rooftop.Rooftop.ui.activeRoomNotifyPrefs
import gg.rooftop.Rooftop.ui.i18n.APP_LANGUAGES
import gg.rooftop.Rooftop.ui.i18n.roomWordsFor
import gg.rooftop.Rooftop.ui.i18n.stringsFor
import gg.rooftop.Rooftop.ui.reconcileSpacesWithActiveReads
import java.time.LocalDateTime
import java.time.ZoneId
import java.util.TimeZone
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class RoomSettingsTest {
    private val json = Json { ignoreUnknownKeys = true }
    private val room = Channel(id = "r", name = "général")
    private fun now(vararg rooms: Channel) = ServerShown(ServerInfo(), channels = rooms.toList())

    @Test
    fun `each change is the message the server reads`() {
        fun sent(change: ServerChange) = change.message.toString()
        assertEquals("""{"t":"channel","op":"rename","id":"r","name":"Raid"}""", sent(ServerChange.RenameRoom("r", "Raid")))
        assertEquals("""{"t":"topic","channel":"r","topic":""}""", sent(ServerChange.Topic("r", "")))
        assertEquals("""{"t":"role","op":"access","channel":"r","who":"key"}""", sent(ServerChange.Who("r", RoomWho.KEY)))
        assertEquals("""{"t":"room","op":"unban","channel":"r","member":"z"}""", sent(ServerChange.UnbanFromRoom("r", "z")))
        assertEquals("""{"t":"channel","op":"delete","id":"r"}""", sent(ServerChange.DeleteRoom("r")))
    }

    @Test
    fun `a change is made once the room shows it`() {
        val set = json.decodeFromString<Channel>("""{"id":"r","name":"général","topic":"Raid ce soir","access":"roles","bans":["z"]}""")
        assertTrue(ServerChange.RenameRoom("r", "général").madeIn(now(set)))
        assertFalse(ServerChange.RenameRoom("other", "général").madeIn(now(set)))
        assertTrue(ServerChange.Topic("r", "Raid ce soir").madeIn(now(set)))
        assertTrue(ServerChange.Topic("r", "").madeIn(now(room)))
        assertTrue(ServerChange.Who("r", RoomWho.ROLES).madeIn(now(set)))
        assertFalse(ServerChange.Who("r", RoomWho.ALL).madeIn(now(set)))
        assertFalse(ServerChange.UnbanFromRoom("r", "z").madeIn(now(set)))
        assertTrue(ServerChange.UnbanFromRoom("r", "z").madeIn(now(room)))
        assertFalse(ServerChange.DeleteRoom("r").madeIn(now(set)))
        assertTrue(ServerChange.DeleteRoom("r").madeIn(now()))
        // A room gone meanwhile took nothing of what was asked.
        assertFalse(ServerChange.Topic("r", "").madeIn(now()))
        assertFalse(ServerChange.UnbanFromRoom("r", "z").madeIn(now()))
    }

    @Test
    fun `each part shows with its right alone`() {
        val info = ServerInfo()
        fun rights(caps: ChannelCapabilities) = roomRights(room.copy(caps = caps), info)
        roomRights(room, info).let {
            assertTrue(it.link)
            assertFalse(it.rename || it.topic || it.access || it.bans || it.delete || it.elsewhere)
        }
        rights(ChannelCapabilities(edit = true)).let { assertTrue(it.topic && it.elsewhere); assertFalse(it.rename || it.delete) }
        rights(ChannelCapabilities(manageAccess = true)).let { assertTrue(it.access); assertFalse(it.changeWho || it.lock) }
        rights(ChannelCapabilities(manageAccess = true, changeAccessMode = true, lockWithKey = true, moderate = true, delete = true, rename = true)).let {
            assertTrue(it.changeWho && it.lock && it.bans && it.delete && it.rename)
        }
        // Its members may not invite: who leads it alone has the link.
        assertFalse(roomRights(room.copy(noInvite = true), info).link)
        assertTrue(roomRights(room.copy(noInvite = true, caps = ChannelCapabilities(moderate = true)), info).link)
        // The away room is nobody's to invite to, nor to close.
        roomRights(room.copy(caps = ChannelCapabilities(manageAccess = true)), ServerInfo(afkChannelId = "r")).let { assertFalse(it.link || it.access) }
        assertFalse(roomRights(room.copy(name = "AFK"), info).link)
    }

    @Test
    fun `the link is the web's`() {
        assertEquals("https://rooftop.gg/i/guilde#r=r", roomLink("https://rooftop.gg/i/guilde", room))
        assertEquals("https://rooftop.gg/i/guilde#i=k1&r=r", roomLink("https://rooftop.gg/i/guilde#k1", room))
        assertEquals("https://rooftop.gg/i/guilde#i=k1&r=r&rk=a%2Fb", roomLink("https://rooftop.gg/i/guilde#k1", room.copy(inviteCode = "a/b")))
    }

    @Test
    fun `a room cut for a while comes back to what it was`() {
        val start = 1_000_000_000L
        val was = RoomPref("r", pinned = true, notify = "mentions")
        val first = roomPrefSet("r", RoomNotify.MUTED, RoomCut.HOUR.end(start), was, RoomNotify.ALL, start)
        assertEquals(RoomNotify.MUTED, first.modeAt(start))
        assertTrue("a favourite stays one", first.pinned)
        val end = start + 3_600_000
        assertEquals(end, first.cutUntil(start))
        assertEquals(RoomNotify.MENTIONS, first.modeAt(end))
        assertNull(first.cutUntil(end))
        // Cut again while cut: not back to muted.
        assertEquals("mentions", roomPrefSet("r", RoomNotify.MUTED, RoomCut.NIGHT.end(start), first, RoomNotify.ALL, start).back)
        assertEquals("mentions", roomPrefSet("r", RoomNotify.MUTED, RoomCut.QUARTER.end(start), null, RoomNotify.MENTIONS, start).back)
        val forGood = roomPrefSet("r", RoomNotify.ALL, null, first, RoomNotify.ALL, start)
        assertNull(forGood.until)
        assertEquals("""{"t":"roompref","room":"r","notify":"muted","until":1003600000}""", roomPrefMessage(first).toString())
        assertEquals("""{"t":"roompref","room":"r","notify":"all"}""", roomPrefMessage(forGood).toString())
    }

    @Test
    fun `tomorrow is the next morning at eight`() {
        val paris = ZoneId.of("Europe/Paris")
        fun at(day: Int, hour: Int) = LocalDateTime.of(2026, 12, day, hour, 0).atZone(paris).toInstant().toEpochMilli()
        assertEquals(at(25, 8), RoomCut.TOMORROW.end(at(24, 22), TimeZone.getTimeZone(paris)))
        assertEquals("the night is still the evening before", at(25, 8), RoomCut.TOMORROW.end(at(25, 2), TimeZone.getTimeZone(paris)))
    }

    @Test
    fun `a muted voice room is muted for its text too, and a cut that is over counts again`() {
        val voice = Channel(id = "v", name = "Vocal", kind = "voice", textId = "vt")
        assertEquals(voice, listOf(room, voice).roomOfConversation("vt"))
        val space = ActiveSpaceState(slug = "guilde", connected = true, channels = listOf(room, voice), reads = mapOf("vt" to ChannelRead("vt", unread = 4), "r" to ChannelRead("r", unread = 2)))
        fun unread(prefs: List<RoomPref>) = reconcileSpacesWithActiveReads(listOf(SpaceEntry(slug = "guilde", name = "Guilde")), space, activeRoomNotifyPrefs(prefs, space.channels, 1_000L)).single().unread
        assertEquals(6, unread(emptyList()))
        assertEquals(2, unread(listOf(RoomPref("v", notify = "muted"))))
        assertEquals(6, unread(listOf(RoomPref("v", notify = "muted", until = 999L, back = "all"))))
        assertEquals(4, unread(listOf(RoomPref("r", notify = "muted", until = 2_000L, back = "all"))))
    }

    @Test
    fun `the page is said in every language`() {
        val english = roomWordsFor(stringsFor("en"))
        for (language in APP_LANGUAGES.map { it.code }.filter { it != "en" }) {
            val words = roomWordsFor(stringsFor(language))
            for (say in listOf<(gg.rooftop.Rooftop.ui.i18n.RoomWords) -> String>({ it.title }, { it.notifyMe }, { it.cutFor }, { it.link }, { it.wholeServer }, { it.chosenRoles }, { it.voice }, { it.voiceRegion }, { it.elsewhere }, { it.deleteAsk })) {
                assertNotEquals(language, say(english), say(words))
            }
        }
    }
}
