package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.core.model.Channel
import gg.rooftop.Rooftop.core.model.ChannelCapabilities
import gg.rooftop.Rooftop.core.model.ChannelRead
import gg.rooftop.Rooftop.core.model.DmPref
import gg.rooftop.Rooftop.core.model.Group
import gg.rooftop.Rooftop.core.model.GroupMember
import gg.rooftop.Rooftop.core.model.Person
import gg.rooftop.Rooftop.core.model.ServerInfo
import gg.rooftop.Rooftop.core.model.SpaceEntry
import gg.rooftop.Rooftop.core.model.buildServerInviteUrl
import gg.rooftop.Rooftop.core.model.parseInviteLinkOrCode
import gg.rooftop.Rooftop.core.model.parseSelfHostUrl
import gg.rooftop.Rooftop.core.model.roomLink
import gg.rooftop.Rooftop.ui.ActiveSpaceState
import gg.rooftop.Rooftop.ui.WIZZ_COOLDOWN_MS
import gg.rooftop.Rooftop.ui.dmWizzBlock
import gg.rooftop.Rooftop.ui.voiceWizzBlock
import gg.rooftop.Rooftop.ui.reconcileSpacesWithActiveReads
import gg.rooftop.Rooftop.ui.totalVisibleDmUnread
import gg.rooftop.Rooftop.ui.totalVisibleServerUnread
import gg.rooftop.Rooftop.voice.LiveVoiceState
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Regression tests for:
 * - Badge counts exclude muted/hidden spaces & DMs and respect open-hub default notify
 * - Voice & DM wizz respect permissions, sanctions, pauses, presence, and 10 s cooldown
 * - roomLink round-trips preserve channel ID and private room key across hosted & self-hosted URLs
 */
class MobileBugsRegressionTest {

    // --- Badge alignment ---

    @Test
    fun `visible unread badges exclude muted spaces, muted DMs, hidden DMs, and stale channels`() {
        val now = 1_700_000_000_000L
        val spaces = listOf(
            SpaceEntry(slug = "hub", name = "Rooftop", unread = 12, mentions = 1),
            SpaceEntry(slug = "guild", name = "Guild", unread = 9, mentions = 0),
        )
        assertEquals(
            12,
            totalVisibleServerUnread(spaces, mapOf("space:guild" to "muted")),
        )
        assertEquals(
            0,
            totalVisibleServerUnread(spaces, mapOf("space:hub" to "muted", "space:guild" to "muted")),
        )

        val friends = listOf(
            Person(id = "f1", name = "Ada", unread = 4),
            Person(id = "f2", name = "Bob", unread = 7),
            Person(id = "f3", name = "Cam", unread = 3),
        )
        val dmPrefs = mapOf(
            "f2" to DmPref(withId = "f2", muted = true),
            "f3" to DmPref(withId = "f3", hidden = true),
        )
        assertEquals(
            5, // f1 (4) + 1 incoming ask; f2 muted and f3 hidden excluded
            totalVisibleDmUnread(friends, emptyList(), friendAsksCount = 1, dmPrefs = dmPrefs, nowMs = now),
        )

        // Open hub defaults to `mentions` (latches binary 1, never raw 21) and drops deleted channel IDs.
        val activeHub = ActiveSpaceState(
            slug = "hub",
            baseUrl = "https://hub.rooftop.gg",
            connected = true,
            info = ServerInfo(name = "Rooftop", open = true),
            channels = listOf(Channel(id = "ch-visible", name = "general", kind = "text")),
            reads = mapOf(
                "ch-visible" to ChannelRead(channel = "ch-visible", unread = 15, tagged = 0),
                "ch-deleted" to ChannelRead(channel = "ch-deleted", unread = 6, tagged = 0),
            ),
        )
        val reconciled = reconcileSpacesWithActiveReads(spaces, activeHub, emptyMap())
        val hubEntry = reconciled.first { it.slug == "hub" }
        assertEquals(1, hubEntry.unread)
        assertEquals(0, hubEntry.mentions)

        // Muted hub reconciles to 0 even when channels have unreads.
        val mutedReconciled = reconcileSpacesWithActiveReads(spaces, activeHub, mapOf("space:hub" to "muted"))
        assertEquals(0, mutedReconciled.first { it.slug == "hub" }.unread)
    }

    // --- Android wizz rights & cooldown ---

    @Test
    fun `voice wizz enforces voice channel, speak rights, AFK, micLocked, sanctions, pauses, and 10s cooldown`() {
        val now = 1_700_000_000_000L
        val voice = LiveVoiceState(active = true, isDmCall = false, targetId = "v1", serverBase = "https://guild.rooftop.gg")
        val okRoom = Channel(
            id = "v1",
            name = "Lobby",
            kind = "voice",
            caps = ChannelCapabilities(speak = true),
        )
        val baseSpace = ActiveSpaceState(
            slug = "guild",
            baseUrl = "https://guild.rooftop.gg",
            connected = true,
            meMemberId = "m1",
            info = ServerInfo(name = "Guild", afkChannelId = "v-afk"),
            channels = listOf(okRoom),
        )

        assertNull(voiceWizzBlock(voice, false, false, baseSpace, true, emptyList(), emptyList(), null, now))
        // 10 s cooldown blocks repeat shake
        assertNotNull(voiceWizzBlock(voice, false, false, baseSpace, true, emptyList(), emptyList(), now + WIZZ_COOLDOWN_MS, now))
        // After cooldown expires, allowed again
        assertNull(voiceWizzBlock(voice, false, false, baseSpace, true, emptyList(), emptyList(), now - 1, now))
        // Waiting / offline blocks wizz
        assertNotNull(voiceWizzBlock(voice, true, false, baseSpace, true, emptyList(), emptyList(), null, now))
        assertNotNull(voiceWizzBlock(voice, false, true, baseSpace, true, emptyList(), emptyList(), null, now))
        // Mod-silenced blocks wizz
        assertNotNull(voiceWizzBlock(voice.copy(serverSilenced = true), false, false, baseSpace, true, emptyList(), emptyList(), null, now))
        // Missing speak permission blocks wizz
        val noSpeak = baseSpace.copy(channels = listOf(okRoom.copy(caps = ChannelCapabilities(speak = false))))
        assertNotNull(voiceWizzBlock(voice, false, false, noSpeak, true, emptyList(), emptyList(), null, now))
        // Mic-locked room blocks wizz
        val locked = baseSpace.copy(channels = listOf(okRoom.copy(micLocked = true)))
        assertNotNull(voiceWizzBlock(voice, false, false, locked, true, emptyList(), emptyList(), null, now))
        // Active pause on member blocks wizz
        val paused = baseSpace.copy(channels = listOf(okRoom.copy(pauses = mapOf("m1" to now + 60_000L))))
        assertNotNull(voiceWizzBlock(voice, false, false, paused, true, emptyList(), emptyList(), null, now))
        // AFK room blocks wizz
        val afkVoice = voice.copy(targetId = "v-afk")
        val afkSpace = baseSpace.copy(channels = listOf(Channel(id = "v-afk", name = "AFK", kind = "voice")))
        assertNotNull(voiceWizzBlock(afkVoice, false, false, afkSpace, true, emptyList(), emptyList(), null, now))
    }

    @Test
    fun `DM wizz enforces online status, non-busy, non-support, and 10s cooldown`() {
        val now = 1_700_000_000_000L
        val onlineFriend = Person(id = "f-on", name = "Ada", online = true, status = "online")
        val busyFriend = Person(id = "f-busy", name = "Bob", online = true, status = "busy")
        val offlineFriend = Person(id = "f-off", name = "Cam", online = false)
        val support = Person(id = "support-bot", name = "Support Rooftop", online = true, official = true)
        val friends = listOf(onlineFriend, busyFriend, offlineFriend, support)

        assertNull(dmWizzBlock("f-on", true, friends, emptyList(), null, now))
        assertNotNull(dmWizzBlock("f-on", false, friends, emptyList(), null, now))
        assertNotNull(dmWizzBlock("f-on", true, friends, emptyList(), now + 5_000L, now))
        assertNotNull(dmWizzBlock("f-busy", true, friends, emptyList(), null, now))
        assertNotNull(dmWizzBlock("f-off", true, friends, emptyList(), null, now))
        assertNotNull(dmWizzBlock("support-bot", true, friends, emptyList(), null, now))
        assertNotNull(dmWizzBlock("support", true, friends, emptyList(), null, now))

        val deadGroup = Group(
            id = "g:1",
            name = "Quiet",
            people = listOf(GroupMember("f-busy", "Bob"), GroupMember("f-off", "Cam")),
        )
        val liveGroup = Group(
            id = "g:2",
            name = "Live",
            people = listOf(GroupMember("f-busy", "Bob"), GroupMember("f-on", "Ada")),
        )
        assertNotNull(dmWizzBlock("g:1", true, friends, listOf(deadGroup), null, now))
        assertNull(dmWizzBlock("g:2", true, friends, listOf(liveGroup), null, now))
    }

    // --- Android channel links & private room keys ---

    @Test
    fun `roomLink round-trips preserve channel id, server invite, and private room key`() {
        val privRoom = Channel(id = "ch-secret", name = "Secret", kind = "text", inviteCode = "rk_999")
        val publicServer = buildServerInviteUrl("https://rooftop.gg", "squad", null)
        val linkNoInvite = roomLink(publicServer, privRoom)
        assertEquals("https://rooftop.gg/i/squad#r=ch-secret&rk=rk_999", linkNoInvite)

        val parsedNoInvite = parseInviteLinkOrCode(linkNoInvite)
        assertNotNull(parsedNoInvite)
        assertEquals("squad", parsedNoInvite!!.slug)
        assertNull("room id fragment must never be mistaken for server invite code", parsedNoInvite.inviteCode)
        assertEquals("ch-secret", parsedNoInvite.channelId)
        assertEquals("rk_999", parsedNoInvite.roomKey)

        val privateServer = buildServerInviteUrl("https://rooftop.gg", "guild", "srv_key_1")
        val linkWithInvite = roomLink(privateServer, privRoom)
        assertEquals("https://rooftop.gg/i/guild#i=srv_key_1&r=ch-secret&rk=rk_999", linkWithInvite)

        val parsedWithInvite = parseInviteLinkOrCode(linkWithInvite)
        assertNotNull(parsedWithInvite)
        assertEquals("guild", parsedWithInvite!!.slug)
        assertEquals("srv_key_1", parsedWithInvite.inviteCode)
        assertEquals("ch-secret", parsedWithInvite.channelId)
        assertEquals("rk_999", parsedWithInvite.roomKey)

        // Direct /r/ and rooftop://r/ paths with private room key
        val directRoom = parseInviteLinkOrCode("https://rooftop.gg/r/guild/ch-secret#rk=rk_999")
        assertNotNull(directRoom)
        assertEquals("guild", directRoom!!.slug)
        assertEquals("ch-secret", directRoom.channelId)
        assertEquals("rk_999", directRoom.roomKey)
        assertNull(directRoom.inviteCode)

        val schemeRoom = parseInviteLinkOrCode("rooftop://r/guild/ch-secret#i=srv_key_1&rk=rk_999")
        assertNotNull(schemeRoom)
        assertEquals("guild", schemeRoom!!.slug)
        assertEquals("srv_key_1", schemeRoom.inviteCode)
        assertEquals("ch-secret", schemeRoom.channelId)
        assertEquals("rk_999", schemeRoom.roomKey)

        // Self-hosted server channel link with room key
        val selfHost = parseSelfHostUrl("https://chat.example.com/join#i=inv1&r=room42&rk=secret7")
        assertNotNull(selfHost)
        assertEquals("https://chat.example.com", selfHost!!.base)
        assertEquals("inv1", selfHost.inviteCode)
        assertEquals("room42", selfHost.channelId)
        assertEquals("secret7", selfHost.roomKey)
    }
}
