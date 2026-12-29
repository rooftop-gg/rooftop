package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.core.model.Category
import gg.rooftop.Rooftop.core.model.Channel
import gg.rooftop.Rooftop.core.model.Member
import gg.rooftop.Rooftop.core.model.PlaceCapabilities
import gg.rooftop.Rooftop.core.model.RadioState
import gg.rooftop.Rooftop.core.model.Role
import gg.rooftop.Rooftop.core.model.ServerInfo
import gg.rooftop.Rooftop.core.model.WatchState
import gg.rooftop.Rooftop.core.net.BoundedSocketLru
import gg.rooftop.Rooftop.core.net.MAX_FOREGROUND_PLACE_CONNECTIONS
import gg.rooftop.Rooftop.core.net.PlaceEvent
import gg.rooftop.Rooftop.core.net.applyPlaceEventToWelcome
import gg.rooftop.Rooftop.core.net.normalizePlaceBaseKey
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class PlaceSocketPoolTest {
    @Test
    fun foregroundLruBoundsCapacityPromotesWarmAndRespectsExternalVoiceSlot() {
        val pool = BoundedSocketLru<String>(MAX_FOREGROUND_PLACE_CONNECTIONS)
        val keys = (1..5).map { normalizePlaceBaseKey("https://s$it.rooftop.test/") }

        // First 4 servers fit without eviction.
        for (i in 0 until 4) {
            val evicted = pool.putActive(keys[i], "sock-${i + 1}")
            assertTrue(evicted.isEmpty())
        }
        assertEquals(4, pool.size())
        assertEquals(keys[3], pool.activeKey)

        // 5th server evicts oldest server s1 cleanly, keeping s2, s3, s4 warm + s5 active.
        val evicted5 = pool.putActive(keys[4], "sock-5")
        assertEquals(listOf("sock-1"), evicted5)
        assertEquals(4, pool.size())
        assertFalse(pool.contains(keys[0]))
        assertTrue(pool.contains(keys[1]))

        // Promoting warm server s2 moves it to active MRU with zero eviction.
        val promoted = pool.promote(keys[1])
        assertEquals("sock-2", promoted)
        assertEquals(keys[1], pool.activeKey)
        assertEquals(4, pool.size())

        // When an external voice socket occupies 1 slot, trimming leaves at most 3 view+warm sockets (4 total).
        val evictedForVoice = pool.trim(externalSlots = 1)
        assertEquals(listOf("sock-3"), evictedForVoice)
        assertEquals(3, pool.size())
        assertEquals("sock-2", pool.active())
    }

    @Test
    fun backgroundCloseDropsAllWarmSocketsWhileKeepingActiveAndClearDropsAll() {
        val pool = BoundedSocketLru<String>(MAX_FOREGROUND_PLACE_CONNECTIONS)
        pool.putActive("a", "sock-a")
        pool.putActive("b", "sock-b")
        pool.putActive("c", "sock-c")
        assertEquals(3, pool.size())

        // Moving to background closes idle warm sockets immediately while leaving active slot ready for grace window.
        val warmClosed = pool.removeAllWarm()
        assertEquals(listOf("sock-a", "sock-b"), warmClosed)
        assertEquals(1, pool.size())
        assertEquals("sock-c", pool.active())

        // Removing a single refused/left server clears only that key.
        assertEquals("sock-c", pool.remove("c"))
        assertNull(pool.activeKey)
        assertEquals(0, pool.size())

        // Sign-out clears every pooled slot.
        pool.putActive("x", "sock-x")
        pool.putActive("y", "sock-y")
        assertEquals(listOf("sock-x", "sock-y"), pool.clear())
        assertEquals(0, pool.size())
        assertNull(pool.activeKey)
    }

    @Test
    fun liveEventsKeepWarmServerWelcomeSnapshotFreshForInstantReplay() {
        val base = "https://atelier.rooftop.test"
        val initial = PlaceEvent.Welcome(
            serverBase = base,
            me = "m1",
            info = ServerInfo(name = "Atelier", online = 1, members = 2, voice = 0),
            channels = listOf(Channel(id = "c1", name = "general", kind = "text", position = 0)),
            categories = emptyList(),
            roles = emptyList(),
            members = listOf(Member(id = "m1", name = "Ayk")),
            emojis = emptyList(),
            uploadToken = "tok",
            invite = "inv-old",
            staff = false,
            caps = null,
        )

        var snap = applyPlaceEventToWelcome(initial, PlaceEvent.Numbers(base, online = 5, members = 12, voice = 2))
        assertEquals(5, snap.info.online)
        assertEquals(12, snap.info.members)
        assertEquals(2, snap.info.voice)

        val newChan = Channel(id = "c2", name = "voice", kind = "voice", position = 1)
        val newCat = Category(id = "cat1", name = "Main", position = 0)
        snap = applyPlaceEventToWelcome(snap, PlaceEvent.Channels(base, listOf(initial.channels[0], newChan), listOf(newCat)))
        assertEquals(2, snap.channels.size)
        assertEquals(1, snap.categories.size)

        snap = applyPlaceEventToWelcome(snap, PlaceEvent.MemberUpdated(base, Member(id = "m2", name = "Heri")))
        assertEquals(2, snap.members.size)
        snap = applyPlaceEventToWelcome(snap, PlaceEvent.MemberUpdated(base, Member(id = "m2", name = "Heri", left = true)))
        assertEquals(1, snap.members.size)

        snap = applyPlaceEventToWelcome(snap, PlaceEvent.InviteChanged(base, "inv-new"))
        assertEquals("inv-new", snap.invite)

        val caps = PlaceCapabilities(manageServer = true)
        snap = applyPlaceEventToWelcome(snap, PlaceEvent.Caps(base, caps))
        assertEquals(caps, snap.caps)

        val role = Role(id = "r1", name = "Mod", position = 1)
        snap = applyPlaceEventToWelcome(snap, PlaceEvent.Roles(base, listOf(role)))
        assertEquals(listOf(role), snap.roles)

        // Watch & Radio updates on warm servers stay synced in the cached Welcome snapshot (P2 #33).
        val watch = WatchState(videoId = "abc123", provider = "youtube", title = "Demo")
        snap = applyPlaceEventToWelcome(snap, PlaceEvent.WatchUpdated(base, "c2", watch))
        assertEquals(watch, snap.channels.first { it.id == "c2" }.watch)
        snap = applyPlaceEventToWelcome(snap, PlaceEvent.WatchUpdated(base, "c2", null))
        assertNull(snap.channels.first { it.id == "c2" }.watch)

        val radio = RadioState(url = "https://stream.example.test", title = "FIP", genre = "eclectic")
        snap = applyPlaceEventToWelcome(snap, PlaceEvent.RadioUpdated(base, "c2", radio))
        assertEquals(radio, snap.channels.first { it.id == "c2" }.radio)
        snap = applyPlaceEventToWelcome(snap, PlaceEvent.RadioUpdated(base, "c2", null))
        assertNull(snap.channels.first { it.id == "c2" }.radio)
    }

    @Test
    fun allValuesAndPromotePlusTrimRespectExternalVoiceCap() {
        val pool = BoundedSocketLru<String>(MAX_FOREGROUND_PLACE_CONNECTIONS)
        pool.putActive("a", "sock-a")
        pool.putActive("b", "sock-b")
        pool.putActive("c", "sock-c")
        pool.putActive("d", "sock-d")
        assertEquals(listOf("sock-a", "sock-b", "sock-c", "sock-d"), pool.allValues())

        // Promoting an existing warm server while an external voice socket is active trims oldest warm slot
        // so active + warm + external voice never exceeds 4 (P1 #11).
        assertEquals("sock-a", pool.promote("a"))
        val trimmed = pool.trim(externalSlots = 1)
        assertEquals(listOf("sock-b"), trimmed)
        assertEquals(3, pool.size())
        assertEquals("sock-a", pool.active())
    }

    @Test
    fun placeSocketNeverFallsBackToGuestOrFabricatedMemberName() {
        val mainDir = listOf(File("src/main"), File("app/src/main"), File("clients/android/app/src/main"))
            .firstOrNull { it.isDirectory }
            ?: throw AssertionError("Could not locate android/app/src/main")
        val placeSocketSrc = File(mainDir, "java/gg/rooftop/Rooftop/core/net/PlaceSocket.kt").readText()
        assertTrue(
            "PlaceSocket must refuse identity when useAccountPass has no session cookie",
            placeSocketSrc.contains("if (http.currentCookie() == null)") && placeSocketSrc.contains("""PlaceEvent.Refused(cleanBase, "identity")"""),
        )
        assertFalse(
            "PlaceSocket must never fabricate a 'Member' displayName fallback in hello",
            placeSocketSrc.contains("""displayName.ifBlank { "Member" }"""),
        )
    }
}
