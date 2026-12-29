package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.core.model.Channel
import gg.rooftop.Rooftop.core.model.GUEST_LINE
import gg.rooftop.Rooftop.core.model.Member
import gg.rooftop.Rooftop.core.model.Role
import gg.rooftop.Rooftop.core.model.RoomAccess
import gg.rooftop.Rooftop.core.model.RoomBox
import gg.rooftop.Rooftop.core.model.ServerChange
import gg.rooftop.Rooftop.core.model.ServerInfo
import gg.rooftop.Rooftop.core.model.ServerShown
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class RoomAccessTest {
    private val roles = listOf(
        Role("owner", "Propriétaire", position = 100, isSystem = true),
        Role("mod", "Modérateur", position = 60, perms = 4093, isSystem = true),
        Role("vip", "VIP", position = 20, perms = 0),
        Role("member", "Membre", perms = 820, isDefault = true, isSystem = true),
    )
    private val room = Json.decodeFromString<Channel>(
        """{"id":"r","name":"raid","access":"key","inviteCode":"k1","keys":["a","me"],"overrides":[{"targetKind":"role","targetId":"vip","allow":4096,"deny":16}]}""",
    )
    private val me = Member("me", "Moi", player = true, roleIds = listOf("mod"))
    private val access = RoomAccess(room, roles, me)

    @Test
    fun `a private room is seen by the staff and the roles ticked`() {
        assertEquals(listOf("mod", "vip", "member"), access.lines.filter { access.holds(it.id, RoomBox.SEE) || it.isDefault }.map { it.id })
        assertFalse(access.holds("member", RoomBox.SEE))
        assertFalse(access.holds("vip", RoomBox.WRITE))
        assertTrue(access.holds(GUEST_LINE, RoomBox.WRITE))
        assertEquals(listOf(RoomBox.SEE, RoomBox.WRITE), access.boxes)
    }

    @Test
    fun `nobody changes the staff nor a line at their own height`() {
        assertTrue(access.mayChange("vip", RoomBox.SEE))
        assertFalse(access.mayChange("mod", RoomBox.SEE))
        assertFalse(RoomAccess(room, roles, me.copy(roleIds = listOf("vip"))).mayChange("vip", RoomBox.SEE))
        assertFalse(RoomAccess(room.copy(owner = "a"), roles, me).mayChange("vip", RoomBox.SEE))
        assertFalse(RoomAccess(room, roles, null).mayChange("vip", RoomBox.SEE))
    }

    @Test
    fun `a key goes to a friend of the server who has none`() {
        val members = listOf("a", "b", "c", "d").map { Member(it, it, player = true, accountHandle = it.uppercase(), banned = it == "d") } + me
        assertEquals(listOf("a", "me"), access.keyHolders(members).map { it.id })
        assertEquals(listOf("b"), access.mayReceiveKey(members, setOf("a", "b", "d", "me")).map { it.id })
    }

    @Test
    fun `each change is the message the server reads, made once the room shows it`() {
        fun now(room: Channel) = ServerShown(ServerInfo(), channels = listOf(room), roles = roles)
        val tick = ServerChange.Box("r", "member", RoomBox.SEE, true)
        assertEquals("""{"t":"role","op":"cell","channel":"r","targetId":"member","perm":4096,"on":true}""", tick.message.toString())
        assertFalse(tick.madeIn(now(room)))
        assertTrue(tick.madeIn(now(room.copy(access = null))))
        val back = ServerChange.Key("r", "a", given = false)
        assertEquals("""{"t":"roomcfg","channel":"r","revoke":"a"}""", back.message.toString())
        assertEquals("""{"t":"roomcfg","channel":"r","grant":"b"}""", ServerChange.Key("r", "b", given = true).message.toString())
        assertFalse(back.madeIn(now(room)))
        assertTrue(back.madeIn(now(room.copy(keys = listOf("me")))))
        val link = ServerChange.NewRoomLink("r", "k1")
        assertEquals("""{"t":"roomcfg","channel":"r","rotateKey":true}""", link.message.toString())
        assertFalse(link.madeIn(now(room)))
        assertTrue(link.madeIn(now(room.copy(inviteCode = "k2"))))
        assertFalse("k1" in link.toString())
    }
}
