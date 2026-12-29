package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.core.model.CatchupChannelItem
import gg.rooftop.Rooftop.core.model.CatchupLiveMember
import gg.rooftop.Rooftop.core.model.Channel
import gg.rooftop.Rooftop.core.model.HomeRoom
import gg.rooftop.Rooftop.core.model.Member
import gg.rooftop.Rooftop.core.model.Person
import gg.rooftop.Rooftop.core.model.ServerInfo
import gg.rooftop.Rooftop.core.model.VoiceState
import gg.rooftop.Rooftop.core.model.WatchState
import gg.rooftop.Rooftop.core.model.WhereInfo
import gg.rooftop.Rooftop.core.model.heroRoom
import gg.rooftop.Rooftop.core.model.liveRooms
import gg.rooftop.Rooftop.core.model.namesList
import gg.rooftop.Rooftop.core.model.roomToReuse
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** The big card of the home, the choices of `splitHeroAndDiscover` in `shared/home-sections.ts`. */
class HomeHeroTest {
    private val den = ServerInfo(name = "Den")
    private val anna = Person(id = "anna", name = "anna")

    private fun baseOf(slug: String) = "https://$slug.rooftop.gg"

    private fun room(id: String, count: Int, friends: Int = 0, stream: Boolean = false, mine: Boolean = false) =
        HomeRoom(CatchupChannelItem(channelId = id, liveCount = count), friends, stream = stream, mine = mine)

    @Test
    fun ownRoomThenFriendsNeverStrangers() {
        assertNull(heroRoom(listOf(room("a", 9, stream = true))))
        assertEquals("b", heroRoom(listOf(room("a", 9, stream = true), room("b", 2, friends = 1)))?.item?.channelId)
        assertEquals("c", heroRoom(listOf(room("b", 5, friends = 3, stream = true), room("c", 1, mine = true)))?.item?.channelId)
        assertEquals("b", heroRoom(listOf(room("b", 2, friends = 1), room("c", 2, friends = 1)))?.item?.channelId)
    }

    @Test
    fun theServerOnScreenTellsItsOwnRooms() {
        val channels = listOf(
            Channel(id = "v1", name = "Lobby", kind = "voice", textId = "t1", watch = WatchState(title = "Cats")),
            Channel(id = "v2", name = "AFK", kind = "voice"),
            Channel(id = "v3", name = "Empty", kind = "voice"),
        )
        val members = listOf(
            Member(id = "1", name = "Nana", accountHandle = "Anna", voice = VoiceState(channel = "v1", screen = true)),
            Member(id = "2", name = "Bob", accountHandle = "bob", voice = VoiceState(channel = "v2")),
        )
        val items = listOf(
            CatchupChannelItem(serverSlug = "den", channelId = "v1", mentions = 2, liveCount = 7),
            CatchupChannelItem(serverSlug = "pub", channelId = "p1", channelName = "Bar", liveCount = 1, liveMembers = listOf(CatchupLiveMember("Zoe"))),
        )
        val rooms = liveRooms("den", den, channels, members, items, listOf(anna), ::baseOf, { it.accountHandle }) { slug, id -> slug == "pub" && id == "p1" }
        assertEquals(listOf("v1", "p1"), rooms.map { it.item.channelId })
        assertEquals(listOf(1, 0), rooms.map { it.friends })
        assertEquals(listOf(false, true), rooms.map { it.mine })
        assertEquals("Watch · Cats", rooms[0].topic)
        assertEquals(true, rooms[0].stream)
        assertEquals("t1", rooms[0].item.textChannelId)
        assertEquals(1, rooms[0].item.liveCount)
        assertEquals(2, rooms[0].item.mentions)
        // Before it answers, the catch-up speaks for it.
        assertEquals(7, liveRooms("den", null, channels, members, items, emptyList(), ::baseOf, { null }) { _, _ -> false }[0].item.liveCount)
    }

    @Test
    fun aFriendIsKnownByTheirPlaceOrTheirAccountNeverByAName() {
        val there = anna.copy(where = WhereInfo(base = "https://den.rooftop.gg", server = "Den", room = "Bar", roomId = "p1"))
        val item = CatchupChannelItem(serverSlug = "den", channelId = "p1", liveCount = 5, liveMembers = listOf(CatchupLiveMember("Anna")))
        fun friends(who: Person) = liveRooms("", null, emptyList(), emptyList(), listOf(item), listOf(who), ::baseOf, { null }) { _, _ -> false }[0].friends
        assertEquals(1, friends(there))
        assertEquals("Someone of that name is not that friend", 0, friends(anna))
        assertEquals("A room of the same number on another server", 0, friends(there.copy(where = there.where?.copy(base = "https://pub.rooftop.gg"))))

        val rooms = listOf(Channel(id = "v1", name = "Lobby", kind = "voice"))
        fun here(member: Member, who: Person = anna) =
            liveRooms("den", den, rooms, listOf(member.copy(voice = VoiceState(channel = "v1"))), emptyList(), listOf(who), ::baseOf, { it.accountHandle }) { _, _ -> false }[0].friends
        assertEquals("A nickname is not an account", 0, here(Member(id = "1", name = "Anna")))
        assertEquals("Told twice, counted once", 1, here(Member(id = "1", name = "x", accountHandle = "ANNA"), there.copy(where = there.where?.copy(roomId = "v1"))))
    }

    @Test
    fun aCameraOrAVideoWatchedTogetherIsLive() {
        fun live(voice: VoiceState, watch: WatchState? = null) = liveRooms(
            "den", den, listOf(Channel(id = "v1", name = "Lobby", kind = "voice", watch = watch)), listOf(Member(id = "1", name = "Anna", voice = voice)),
            emptyList(), emptyList(), ::baseOf, { null },
        ) { _, _ -> false }[0].stream
        assertEquals(false, live(VoiceState(channel = "v1")))
        assertEquals(true, live(VoiceState(channel = "v1", cam = true)))
        assertEquals(true, live(VoiceState(channel = "v1", screen = true)))
        assertEquals(true, live(VoiceState(channel = "v1"), WatchState(title = "Cats")))
    }

    @Test
    fun aReadyMadeNameGoesBackToItsOpenRoom() {
        val rooms = listOf(Channel(id = "1", name = "Chill", kind = "voice", closed = true), Channel(id = "2", name = "chill"), Channel(id = "3", name = "chill", kind = "voice"))
        assertEquals("3", roomToReuse("Chill", rooms, den)?.id)
        assertNull(roomToReuse("Gaming", rooms, den))
    }

    @Test
    fun namesReadAsASentence() {
        assertEquals("", namesList(emptyList(), "and"))
        assertEquals("Anna", namesList(listOf("Anna"), "and"))
        assertEquals("Anna, Theo and Zoe", namesList(listOf("Anna", "Theo", "Zoe"), "and"))
    }
}
