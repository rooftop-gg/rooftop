package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.core.model.CatchupChannelItem
import gg.rooftop.Rooftop.core.model.Group
import gg.rooftop.Rooftop.core.model.Person
import gg.rooftop.Rooftop.core.model.catchupServerFilters
import gg.rooftop.Rooftop.core.model.SavedCustomServer
import gg.rooftop.Rooftop.core.model.SpaceEntry
import gg.rooftop.Rooftop.core.model.activeHiddenCatchupServerCount
import gg.rooftop.Rooftop.core.model.homeFeed
import gg.rooftop.Rooftop.core.model.picture
import gg.rooftop.Rooftop.core.model.slugAt
import gg.rooftop.Rooftop.core.storage.AppPrefs
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Test

/** The cases of both phones (shared/home-feed.cases.json), of which this app keeps a copy. */
class HomeFeedTest {
    @Serializable
    private data class Case(
        val what: String,
        val friends: List<Person>, val groups: List<Group>, val items: List<CatchupChannelItem>,
        val voice: List<String>, val online: List<String>, val offline: List<String>, val live: List<String>, val chats: List<String>, val rooms: List<String>, val missed: Int,
    )

    @Serializable
    private data class Cases(val cases: List<Case>)

    @Test
    fun theHomeShowsWhatTheIphoneShows() {
        val all = Json.decodeFromString<Cases>(javaClass.getResource("/home-feed.cases.json")!!.readText()).cases
        assertEquals(true, all.isNotEmpty())
        for (one in all) {
            val feed = homeFeed(one.friends, one.groups, one.items, "me")
            assertEquals(one.what, one.voice, feed.voice.map { it.id })
            assertEquals(one.what, one.offline, feed.offline.map { it.id })
            assertEquals(one.what, one.online, feed.online.map { it.id })
            assertEquals(one.what, one.live, feed.live.map { it.channelId })
            assertEquals(one.what, one.chats, feed.chats.map { it.id })
            assertEquals(one.what, one.rooms, feed.rooms.map { it.channelId })
            assertEquals(one.what, one.missed, feed.missed)
        }
    }

    @Test
    fun filteredRoomsByServerAndUnreadMatchesDesktop() {
        val items = listOf(
            CatchupChannelItem(serverSlug = "squad", serverName = "Squad", channelId = "a", channelName = "general", unread = 2, mentions = 1, lastAt = 20, lastSnippet = "hi"),
            CatchupChannelItem(serverSlug = "squad", serverName = "Squad", channelId = "b", channelName = "rooftop", unread = 0, mentions = 0, lastAt = 15, lastSnippet = "read"),
            CatchupChannelItem(serverSlug = "hub", serverName = "Rooftop", channelId = "c", channelName = "lobby", unread = 1, mentions = 0, lastAt = 10, lastMediaKind = "image", lastMediaUrl = "img1"),
        )
        val feed = homeFeed(emptyList(), emptyList(), items, "me")
        assertEquals(listOf("a", "b", "c"), feed.rooms.map { it.channelId })
        assertEquals(listOf("a", "b"), feed.filteredRooms("squad", false).map { it.channelId })
        assertEquals(listOf("a", "c"), feed.filteredRooms(null, true).map { it.channelId })
        assertEquals(listOf("a"), feed.filteredRooms("squad", true).map { it.channelId })
        assertEquals(listOf("squad", "hub"), catchupServerFilters(emptyList(), items).map { it.slug })
        assertEquals(2, feed.missedCount(null))
        assertEquals(1, feed.missedCount("squad"))
        assertEquals(1, feed.missedCount("hub"))

        // Filtering by server MUST happen BEFORE capping to 20 rooms so lower-ranked servers are never hidden.
        val many = (1..25).map { i ->
            CatchupChannelItem(serverSlug = "alpha", serverName = "Alpha", channelId = "a$i", channelName = "ch$i", unread = 1, lastAt = 100L - i, lastSnippet = "msg")
        } + CatchupChannelItem(serverSlug = "beta", serverName = "Beta", channelId = "b1", channelName = "updates", unread = 3, lastAt = 10L, lastSnippet = "hello")
        val bigFeed = homeFeed(emptyList(), emptyList(), many, "me")
        assertEquals(20, bigFeed.rooms.size)
        assertEquals(listOf("b1"), bigFeed.filteredRooms("beta", unreadOnly = false).map { it.channelId })
        assertEquals(1, bigFeed.missedCount("beta"))

        // Excluding a server hides it from "All" BEFORE the 20-room cap, while direct server selection still shows it.
        assertEquals(listOf("b1"), bigFeed.filteredRooms(null, unreadOnly = false, hiddenServers = setOf("ALPHA")).map { it.channelId })
        assertEquals(20, bigFeed.filteredRooms("alpha", unreadOnly = false, hiddenServers = setOf("alpha")).size)
        assertEquals(1, bigFeed.missedCount(null, hiddenServers = setOf("alpha")))
        assertEquals(25, bigFeed.missedCount("alpha", hiddenServers = setOf("alpha")))

        val bigServers = catchupServerFilters(emptyList(), many)
        assertEquals(1, activeHiddenCatchupServerCount(bigServers, setOf("alpha", "left-server")))
        assertEquals(listOf("squad", "hub"), AppPrefs.normalizeHiddenCatchupServers(listOf(" Squad ", "squad", "", "Hub")))
        assertEquals(
            AppPrefs.HOME_CATCHUP_HIDDEN_MAX,
            AppPrefs.normalizeHiddenCatchupServers((1..200).map { "srv-$it" }).size,
        )
    }

    @Test
    fun aFriendIsJoinedOnAServerThisAppKnows() {
        val front = "https://new.rooftop.gg"
        val kept = listOf(SavedCustomServer(url = "https://chat.example.org", name = "Home"))
        val spaces = listOf(SpaceEntry(slug = "den", name = "Den"))
        assertEquals("den", slugAt("https://den.rooftop.gg/", front, spaces, kept))
        assertEquals("hub", slugAt("https://hub.rooftop.gg", front, spaces, kept))
        assertEquals(kept[0].slug, slugAt("https://chat.example.org", front, spaces, kept))
        assertEquals(null, slugAt("https://den.example.org", front, spaces, kept))
        assertEquals(null, slugAt("", front, spaces, kept))
    }

    @Test
    fun aPictureNeverComesFromAnotherSite() {
        fun at(url: String?) = CatchupChannelItem(lastMediaUrl = url).picture("https://den.rooftop.gg")
        assertEquals("https://den.rooftop.gg/files/aZ_9-x", at("aZ_9-x"))
        assertEquals("https://den.rooftop.gg/files/aZ_9-x", at("https://den.rooftop.gg/files/aZ_9-x"))
        assertEquals("https://new.rooftop.gg/home/files/a1", at("https://new.rooftop.gg/home/files/a1"))
        assertEquals("https://static2.klipy.com/ii/a.gif", at("https://static2.klipy.com/ii/a.gif#320x240"))
        listOf(
            null, "", "http://a.org/a.png", "../secret", "javascript:x", "https://a.org/a.png", "https://media.tenor.com/a.gif",
            "https://static.evil.org/x.klipy.com/a.gif", "https://static.klipy.com.evil.org/a.gif", "https://rooftop.gg.evil.org/files/a",
            "https://evilrooftop.gg/files/a", "https://den.rooftop.gg/files/../x", "https://den.rooftop.gg@evil.org/files/a",
        ).forEach { assertEquals(it, null, at(it)) }
    }
}
