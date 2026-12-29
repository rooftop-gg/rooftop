package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.core.model.Channel
import gg.rooftop.Rooftop.core.model.LobbyCard
import gg.rooftop.Rooftop.core.model.isLobby
import gg.rooftop.Rooftop.core.model.lobbyCards
import gg.rooftop.Rooftop.ui.i18n.EnStrings
import gg.rooftop.Rooftop.ui.i18n.FrStrings
import gg.rooftop.Rooftop.ui.i18n.lobbyWordsFor
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class LobbyGuideTest {
    @Test
    fun `the Lobby is the voice room of that name which is nobody's, by its call or its conversation`() {
        val rooms = listOf(
            Channel("chat", "Lobby"),
            Channel("v1", " LOBBY ", kind = "voice", textId = "chat"),
            Channel("t1", "Lobby"),
            Channel("v2", "Lobby", kind = "voice", owner = "anna"),
            Channel("v3", "Lobby 2", kind = "voice"),
        )
        assertTrue(rooms.isLobby("v1"))
        assertTrue(rooms.isLobby("chat"))
        for (other in listOf("t1", "v2", "v3", "gone")) assertFalse(other, rooms.isLobby(other))
    }

    @Test
    fun `a new room is offered only to who may make one`() {
        assertEquals(listOf("profile", "create_room", "feedback"), lobbyCards(true).map { it.counted })
        assertEquals(listOf(LobbyCard.PROFILE, LobbyCard.FEEDBACK), lobbyCards(false))
    }

    @Test
    fun `each card says its own words`() {
        assertEquals("+ Créer un salon →", lobbyWordsFor(FrStrings).of(LobbyCard.ROOM).go)
        assertEquals(3, LobbyCard.entries.map { lobbyWordsFor(EnStrings).of(it).title }.toSet().size)
    }
}
