package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.core.model.Channel
import gg.rooftop.Rooftop.core.model.MutualServer
import gg.rooftop.Rooftop.core.model.Mutuals
import gg.rooftop.Rooftop.core.model.Person
import gg.rooftop.Rooftop.core.model.SavedCustomServer
import gg.rooftop.Rooftop.core.model.ServerInfo
import gg.rooftop.Rooftop.core.model.SpaceEntry
import gg.rooftop.Rooftop.core.model.WhereInfo
import gg.rooftop.Rooftop.core.model.slugAt
import gg.rooftop.Rooftop.core.storage.withFriendNote
import gg.rooftop.Rooftop.ui.ActiveSpaceState
import gg.rooftop.Rooftop.ui.entry
import gg.rooftop.Rooftop.ui.roomInvite
import gg.rooftop.Rooftop.ui.roomInvites
import gg.rooftop.Rooftop.ui.roomToJoin
import gg.rooftop.Rooftop.voice.LiveVoiceState
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class DmInfoTest {
    private val front = "https://new.rooftop.gg"
    private val space = ActiveSpaceState(
        slug = "team", baseUrl = "https://team.rooftop.gg", connected = true, info = ServerInfo(name = "Team", afkChannelId = "away"),
        channels = listOf(
            Channel("v2", "Jeux", "voice", 2, textId = "t2"), Channel("v1", "Salon", "voice", 1), Channel("t2", "Jeux", "text", 2),
            Channel("t3", "Notes", "text", 3), Channel("away", "Repos", "voice", 4), Channel("v5", "AFK", "voice", 5),
        ),
    )

    @Test
    fun aFriendIsJoinedWhereOneIsNotAlready() {
        val there = Person("a", "Ana", online = true, where = WhereInfo("https://team.rooftop.gg", "Team", "Salon", "v1"))
        assertEquals("v1", roomToJoin(there, LiveVoiceState())?.roomId)
        assertNull(roomToJoin(there, LiveVoiceState(active = true, targetId = "v1")))
        assertNull(roomToJoin(there.copy(online = false), LiveVoiceState()))
        assertNull(roomToJoin(there.copy(where = WhereInfo("https://team.rooftop.gg", "Team")), LiveVoiceState()))
    }

    @Test
    fun oneInvitesIntoOnesRoomOrChoosesAmongThoseOnScreen() {
        assertEquals(listOf("v1", "v2", "t3"), roomInvites(space, LiveVoiceState()).rooms.map { it.id })
        assertEquals("v2", roomInvites(space, LiveVoiceState(active = true, targetId = "v2", serverBase = space.baseUrl)).live?.id)
        assertNull(roomInvites(space, LiveVoiceState(active = true, targetId = "away", serverBase = space.baseUrl)).live)
        assertTrue(roomInvites(space.copy(connected = false), LiveVoiceState()).rooms.isEmpty())
        assertEquals(
            "Viens dans Jeux, sur Team : https://rooftop.gg/i/team#i=key&r=v2",
            roomInvite("Viens dans {0}, sur {1} :", space.channels[0], "Team", "https://rooftop.gg/i/team#key"),
        )
    }

    @Test
    fun aServerInCommonIsDrawnFromItsAddressNotFromItsName() {
        val hub = MutualServer("https://hub.rooftop.gg", "Rooftop").entry(front)
        assertEquals("hub", hub.slug)
        assertEquals("https://hub.rooftop.gg", hub.baseUrl(front))
        assertEquals("", MutualServer("https://hub.example.org", "Rooftop").entry(front).slug)
    }

    @Test
    fun anUnknownAddressIsNeverTakenForAServerOfRooftop() {
        val own = listOf(SavedCustomServer(url = "https://voice.example.org", name = "X"))
        assertEquals("team", slugAt("https://team.rooftop.gg/", front, emptyList(), own))
        assertEquals("team", slugAt("team", front, listOf(SpaceEntry("team", "Team")), own))
        assertEquals(own.single().slug, slugAt("https://voice.example.org", front, emptyList(), own))
        assertNull(slugAt("https://team.example.org", front, emptyList(), own))
        assertNull(slugAt("https://new.rooftop.gg", front, emptyList(), own))
        assertNull(slugAt("team.example.org", front, emptyList(), own))
        assertNull(slugAt("https://team.rooftop.gg.example.org", front, emptyList(), own))
    }

    @Test
    fun whatIsInCommonIsReadAsTheServerTellsIt() {
        val told = Json { ignoreUnknownKeys = true }.decodeFromString<Mutuals>(
            """{"t":"mutuals","person":"a","friends":[{"id":"b","name":"Bo"}],"servers":[{"address":"https://team.rooftop.gg","name":"Team","icon":"i1"}]}""",
        )
        assertEquals("Bo", told.friends.single().name)
        assertEquals("i1", told.servers.single().icon)
    }

    /** `src/app/friends/friend-notes.ts`: on this phone only, 200 characters, nothing left once signed out. */
    @Test
    fun thePrivateNoteStaysOnThisPhone() {
        assertEquals(mapOf("a" to "voisin"), withFriendNote(emptyMap(), "a", "  voisin "))
        assertEquals(emptyMap<String, String>(), withFriendNote(mapOf("a" to "voisin"), "a", "  "))
        assertEquals(200, withFriendNote(emptyMap(), "a", "x".repeat(300))["a"]!!.length)
        val vm = File("src/main/java/gg/rooftop/Rooftop/ui/RooftopViewModel.kt").takeIf { it.exists() } ?: File("app/src/main/java/gg/rooftop/Rooftop/ui/RooftopViewModel.kt")
        assertTrue(vm.readText().substringAfter("private fun resetToSignedOutState()").substringBefore("_ui.update").contains("prefs.forgetFriendNotes()"))
    }
}
