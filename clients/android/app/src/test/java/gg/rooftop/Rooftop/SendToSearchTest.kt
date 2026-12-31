package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.core.model.CatchupChannelItem
import gg.rooftop.Rooftop.core.model.Channel
import gg.rooftop.Rooftop.core.model.ChannelCapabilities
import gg.rooftop.Rooftop.core.model.Group
import gg.rooftop.Rooftop.core.model.GroupMember
import gg.rooftop.Rooftop.core.model.Person
import gg.rooftop.Rooftop.core.model.SendFilter
import gg.rooftop.Rooftop.core.model.SpaceChannelPool
import gg.rooftop.Rooftop.core.model.filtered
import gg.rooftop.Rooftop.core.model.found
import gg.rooftop.Rooftop.core.model.sendPlaces
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class SendToSearchTest {
    private val writable = ChannelCapabilities(write = true, attachFiles = true)

    private fun buildPlaces() = sendPlaces(
        server = "hub",
        serverName = "Rooftop",
        channels = listOf(
            Channel("general", "général", caps = writable, position = 0),
        ),
        friends = listOf(
            Person("u1", "alice_dev", displayName = "Alice", online = true, lastAt = 300),
        ),
        groups = listOf(
            Group("g:team", "Core Squad", people = listOf(GroupMember("me", "Me"), GroupMember("u2", "Bob")), lastAt = 500),
        ),
        me = "me",
        lastSaid = emptyMap(),
        sent = emptyMap(),
        withFiles = true,
        privately = "Message privé",
        group = "Groupe",
        otherSpaces = listOf(
            SpaceChannelPool(
                slug = "studio",
                name = "Studio",
                channels = listOf(
                    Channel("bugs", "bugs", caps = writable, position = 1),
                    Channel("ro", "readonly", caps = ChannelCapabilities(write = false, attachFiles = false), position = 2),
                ),
            ),
        ),
        catchup = listOf(
            CatchupChannelItem(
                serverSlug = "studio",
                serverName = "Studio",
                channelId = "bugs",
                textChannelId = "bugs",
                channelName = "bugs",
                channelKind = "text",
                lastAt = 450,
            ),
            CatchupChannelItem(
                serverSlug = "launchpad",
                serverName = "Launchpad",
                channelId = "deploys",
                textChannelId = "deploys",
                channelName = "deploys",
                channelKind = "text",
                lastAt = 420,
            ),
        ),
    )

    @Test
    fun `cross-server multi-token search matches server + channel, handles, diacritics, and group members`() {
        val places = buildPlaces()
        // Multi-token across server name + channel name
        assertEquals(listOf("bugs"), places.found("studio bug").map { it.id })
        // Catchup-only server not yet visited on disk is searchable immediately
        assertEquals(listOf("deploys"), places.found("launch dep").map { it.id })
        // Leading '#' stripped and diacritic-insensitive
        assertEquals(listOf("general"), places.found("#general").map { it.id })
        // Leading '@' matches friend username even when displayName differs
        assertEquals(listOf("u1"), places.found("@alice_d").map { it.id })
        // Group member name finds the group
        assertEquals(listOf("g:team"), places.found("bob").map { it.id })
        // Read-only channel on another server is excluded
        assertTrue(places.none { it.id == "ro" })
        // Non-empty query searches globally even when a server pill filter is active
        assertEquals(listOf("bugs"), places.filtered("bugs", SendFilter.Server("hub")).map { it.id })
    }

    @Test
    fun `unified recents and filter pills order consistently with iOS`() {
        val places = buildPlaces()
        assertEquals(listOf("g:team", "bugs", "deploys", "u1", "general"), places.filtered("", SendFilter.All).map { it.id })
        assertEquals(listOf("g:team", "u1"), places.filtered("", SendFilter.Direct).map { it.id })
        assertEquals(listOf("bugs"), places.filtered("", SendFilter.Server("studio")).map { it.id })
    }

    @Test
    fun `SheetPieces does not double-subtract IME height and clears status bar on full-height sheets`() {
        val main = listOf("src/main", "app/src/main").map { File("$it/java/gg/rooftop/Rooftop") }.first { it.isDirectory }
        val sheet = File(main, "ui/components/SheetPieces.kt").readText()
        assertFalse(
            "Sheet max height must not subtract WindowInsets.ime before applying windowInsetsPadding(ime)",
            sheet.contains("WindowInsets.statusBars.getTop(density) + WindowInsets.ime.getBottom(density)"),
        )
        assertTrue(
            "ModalBottomSheet itself must apply top status-bar clearance so title and close never overlap the clock when IME opens",
            sheet.contains(".padding(top = statusBarTop + 8.dp)"),
        )
    }
}
