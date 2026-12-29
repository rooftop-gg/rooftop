package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.core.model.WatchState
import gg.rooftop.Rooftop.core.watch.*
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class WatchSyncTest {
    private var clock = 1_000_000L
    private val did = mutableListOf<String>()
    private val sent = mutableListOf<WatchOp>()
    private var last: WatchLoad? = null
    private var fresh = false
    private var refused = false
    private val sync = WatchSync(object : WatchSync.Host {
        override fun load(video: WatchLoad) { last = video; did += "load" }
        override fun unload() { did += "unload" }
        override fun shut() { did += "shut" }
        override fun play() { did += "play" }
        override fun pause() { did += "pause" }
        override fun seek(sec: Double) { did += "seek ${sec.toInt()}" }
        override fun sound(volume: Int, muted: Boolean) { did += "sound $volume $muted" }
        override fun send(op: WatchOp) { sent += op }
        override fun soundMoved(volume: Int, muted: Boolean) { did += "moved $volume $muted" }
        override fun quieted(volume: Int) { did += "quieted" }
        override fun soundRefused() = refused
        override fun trouble(what: WatchTrouble?) { did += "trouble ${what?.detail}" }
        override fun startedHere() = fresh.also { fresh = false }
    }, { clock })

    private val turn get() = last!!.turn
    private fun video(playing: Boolean = true, atMs: Long = 0, at: Long = clock) = WatchState(videoId = "dQw4w9WgXcQ", title = "t", playing = playing, atMs = atMs, updatedAt = at)
    private fun after(ms: Long) { clock += ms }

    /** Open, playing, in step with the room. */
    private fun running(watch: WatchState = video(), controls: Boolean = true): WatchState {
        sync.show(watch, controls)
        sync.onReady(turn)
        sync.onTime(turn, watchPositionMs(watch, clock) / 1000.0)
        sync.onState(turn, if (watch.playing) 1 else 2)
        after(3_000)
        sync.onTime(turn, watchPositionMs(watch, clock) / 1000.0)
        did.clear(); sent.clear()
        return watch
    }

    @Test
    fun `one who arrives late opens the video where the room is`() {
        sync.show(video(atMs = 60_000, at = clock - 30_000), false)
        assertEquals(90, last!!.startSec)
        assertTrue(last!!.playing)
    }

    @Test
    fun `follows a pause, a jump, another video and the end`() {
        val w = running()
        sync.show(w.copy(playing = false, atMs = 3_000, updatedAt = clock), true)
        assertEquals(listOf("pause"), did)
        sync.show(w.copy(atMs = 120_000, updatedAt = clock), true)
        assertEquals(listOf("pause", "seek 120", "play"), did)
        sync.show(w.copy(videoId = "aaaaaaaaaaa", updatedAt = clock), true)
        assertEquals("aaaaaaaaaaa", last!!.videoId)
        sync.show(null, true)
        assertEquals("unload", did.last())
        assertEquals(emptyList<WatchOp>(), sent)
    }

    @Test
    fun `drift is caught up, a small one left alone`() {
        val w = running()
        sync.onTime(turn, watchPositionMs(w, clock) / 1000.0 - 1)
        sync.tick()
        assertEquals(emptyList<String>(), did)
        after(1_000)
        sync.onTime(turn, watchPositionMs(w, clock) / 1000.0 - 4)
        sync.tick()
        assertEquals(listOf("seek 4"), did)
        assertEquals(emptyList<WatchOp>(), sent)
    }

    @Test
    fun `only a finger pauses the room, never a call nor another app`() {
        running()
        sync.onState(turn, 2)
        assertEquals(listOf("play"), did)
        assertEquals(emptyList<WatchOp>(), sent)
        sync.onState(turn, 1)
        after(2_000)
        sync.touched()
        sync.onState(turn, 2)
        assertEquals(1, sent.size)
        assertTrue(sent[0] is WatchOp.Pause)
    }

    @Test
    fun `a phone that will not play is not asked for ever`() {
        running()
        repeat(20) { sync.onState(turn, 2); after(2_000); sync.tick(); if (did.last() == "load") sync.onReady(turn) }
        // Opened again without sound before giving up, then said so, once.
        assertEquals(1, did.count { it == "load" })
        assertTrue(last!!.muted)
        assertEquals("trouble held", did.last())
        assertEquals(1, did.count { it.startsWith("trouble") })
        assertEquals(emptyList<WatchOp>(), sent)
        sync.again()
        assertEquals("load", did.last())
    }

    @Test
    fun `a phone that keeps its sound for the call lets the video go on in silence`() {
        running()
        // Started, and stopped again at once: it does not count as playing.
        repeat(3) { sync.onState(turn, 2); after(1_000); if (it < 2) sync.onState(turn, 1); after(1_000) }
        // A page once heard would be stopped even muted: a new one is opened.
        assertEquals("load", did.last())
        assertTrue(last!!.muted)
        sync.onReady(turn)
        sync.onState(turn, 1)
        repeat(8) { after(1_000); sync.tick() }
        assertEquals(1, did.count { it == "quieted" })
        assertFalse(did.any { it.startsWith("trouble") })
        did.clear()
        sync.sound(100, muted = false, deafened = false)
        assertEquals(listOf("sound 100 false"), did)
    }

    @Test
    fun `while the phone refuses the sound, asking for it never stops the video`() {
        refused = true
        sync.show(video(), true)
        assertTrue(last!!.muted)
        assertEquals(listOf("quieted", "load"), did)
        sync.onReady(turn)
        sync.onState(turn, 1)
        after(3_000)
        did.clear()
        repeat(2) { sync.sound(100, muted = false, deafened = false); sync.sound(100, muted = true, deafened = false) }
        assertEquals(listOf("quieted", "quieted"), did)
        // From the button of the player itself: a new page, and nothing said to the room.
        did.clear()
        val old = turn
        sync.touched()
        sync.onSound(turn, 100, false)
        sync.onState(old, 2)
        assertEquals(listOf("quieted", "load"), did)
        assertEquals(emptyList<WatchOp>(), sent)
        refused = false
        sync.sound(100, muted = false, deafened = false)
        assertEquals("sound 100 false", did.last())
    }

    @Test
    fun `a video that never begins is said too`() {
        sync.show(video(), true)
        sync.onReady(turn)
        repeat(70) { after(1_000); sync.tick(); if (did.last() == "load") sync.onReady(turn) }
        assertEquals("trouble held", did.last())
        assertEquals(1, did.count { it == "trouble held" })
    }

    @Test
    fun `a live channel stopped by the phone goes on, one stopped by a finger stays so`() {
        sync.show(WatchState(videoId = "zerator", provider = TWITCH, kind = "live", playing = true, live = true, updatedAt = clock), true)
        sync.onReady(turn)
        sync.onState(turn, 1)
        after(10_000)
        did.clear()
        sync.onState(turn, 2)
        sync.tick()
        assertEquals(listOf("play"), did)
        sync.onState(turn, 1)
        after(10_000)
        sync.touched()
        sync.onState(turn, 2)
        repeat(9) { after(1_000); sync.tick() }
        assertEquals(listOf("play"), did)
        assertEquals(emptyList<WatchOp>(), sent)
    }

    @Test
    fun `on a slow network the jumps to catch up come further and further apart`() {
        val w = running(video(atMs = 60_000))
        val hops = mutableListOf<Long>()
        repeat(200) {
            after(1_000)
            sync.onTime(turn, watchPositionMs(w, clock) / 1000.0 - 3)
            val before = did.size
            sync.tick()
            if (did.size > before) hops += clock
        }
        val gaps = hops.zipWithNext { a, b -> b - a }
        assertTrue("$gaps", gaps.size in 4..6 && gaps[0] >= 5_000 && gaps == gaps.sorted() && gaps.last() in 60_000..62_000)
        // In step for a while: the next one comes at once again.
        repeat(12) { after(1_000); sync.onTime(turn, watchPositionMs(w, clock) / 1000.0); sync.tick() }
        did.clear()
        after(1_000)
        sync.onTime(turn, watchPositionMs(w, clock) / 1000.0 - 3)
        sync.tick()
        assertEquals(1, did.size)
    }

    @Test
    fun `without the right to control, a touch changes nothing for the room`() {
        running(controls = false)
        sync.touched()
        sync.onState(turn, 2)
        sync.onTime(turn, 300.0)
        after(2_000)
        sync.onState(turn, 0)
        assertEquals(emptyList<WatchOp>(), sent)
    }

    @Test
    fun `a jump by hand moves the room, the end asks for the next once`() {
        running()
        sync.touched()
        sync.onTime(turn, 200.0)
        assertEquals(listOf<WatchOp>(WatchOp.Seek(200_000)), sent)
        after(3_000)
        sync.onState(turn, 0)
        after(3_000)
        sync.tick()
        assertEquals(WatchOp.Next("dQw4w9WgXcQ"), sent.last())
        assertEquals(2, sent.size)
    }

    @Test
    fun `a slow phone on its way to where the room is does not call the room back, even touched`() {
        val w = running(video(atMs = 60_000))
        after(1_000)
        sync.onTime(turn, watchPositionMs(w, clock) / 1000.0 - 12)
        sync.tick()
        sync.touched()
        after(2_000)
        sync.onTime(turn, 52.0)
        sync.onTime(turn, 52.2)
        assertEquals(emptyList<WatchOp>(), sent)
        sync.onTime(turn, watchPositionMs(w, clock) / 1000.0)
        sync.onTime(turn, 90.0)
        assertEquals(listOf<WatchOp>(WatchOp.Seek(90_000)), sent)
    }

    @Test
    fun `a player that never opens is opened once more, then said`() {
        sync.show(video(atMs = 60_000), true)
        after(16_000)
        sync.tick()
        assertEquals(listOf("load", "shut", "load"), did)
        assertEquals(76_000L, sync.localMs())
        after(16_000)
        sync.tick()
        assertEquals("load", did.last())
        after(16_000)
        sync.tick()
        assertEquals("trouble no answer", did.last())
        // What the room does next does not open it again; « Réessayer » does.
        sync.show(video(playing = false, atMs = 90_000), true)
        sync.tick()
        assertEquals("trouble no answer", did.last())
        sync.again()
        assertEquals("load", did.last())
    }

    @Test
    fun `a slow page that moves forward is left to open`() {
        sync.show(video(), true)
        repeat(6) { after(10_000); sync.moved(); sync.tick() }
        assertEquals(listOf("load"), did)
    }

    @Test
    fun `the room changing its video does not give a stuck page more time`() {
        val ids = listOf("aaaaaaaaaaa", "bbbbbbbbbbb", "ccccccccccc", "ddddddddddd")
        ids.forEach { sync.show(video().copy(videoId = it), true); after(5_000); sync.tick() }
        assertEquals(1, did.count { it == "shut" })
    }

    @Test
    fun `behind another app it is silent, says nothing, and comes back where the room is`() {
        val w = running()
        sync.leave()
        assertEquals(listOf("pause"), did)
        sync.onState(turn, 2)
        after(60_000)
        sync.tick()
        assertEquals(emptyList<WatchOp>(), sent)
        did.clear()
        sync.comeBack()
        assertEquals(listOf("sound 100 false", "seek ${watchPositionMs(w, clock) / 1000}", "play"), did)
    }

    @Test
    fun `its memory given back, it opens again on return`() {
        running()
        sync.leave()
        sync.dropped()
        after(60_000)
        sync.comeBack()
        assertEquals("load", did.last())
        assertEquals(63, last!!.startSec)
    }

    @Test
    fun `words about an earlier video are dropped`() {
        val w = running()
        val old = turn
        sync.show(w.copy(videoId = "aaaaaaaaaaa", updatedAt = clock), true)
        after(3_000)
        sync.touched()
        sync.onState(old, 0)
        sync.onTime(old, 500.0)
        assertEquals(emptyList<WatchOp>(), sent)
    }

    @Test
    fun `deafened hears nothing, and the player cannot lift it`() {
        running()
        sync.sound(100, muted = false, deafened = true)
        assertEquals(listOf("sound 100 true"), did)
        after(2_000)
        sync.onSound(turn, 100, false)
        assertEquals("sound 100 true", did.last())
    }

    @Test
    fun `a refused video says why, a passing fault is tried again once`() {
        running()
        sync.onError(turn, 5, "")
        assertEquals(listOf("load"), did)
        sync.onError(turn, 5, "")
        assertEquals("trouble 5", did.last())
        sync.again()
        sync.onError(turn, 150, "")
        assertEquals("trouble 150", did.last())
    }

    @Test
    fun `the main address is tried when the light one asks to sign in`() {
        running()
        sync.onError(turn, 0, "auth")
        assertTrue(last!!.mainHost)
    }

    @Test
    fun `a slow start puts the room's clock back`() {
        fresh = true
        sync.show(video(), true)
        after(4_000)
        sync.onReady(turn)
        sync.onTime(turn, 0.3)
        sync.onState(turn, 1)
        assertEquals(listOf<WatchOp>(WatchOp.Seek(300)), sent)
    }

    @Test
    fun `Twitch plays a live channel, moves a recording, and a silent clip stays shut`() {
        val live = WatchState(videoId = "zerator", provider = TWITCH, kind = "live", playing = true, live = true, updatedAt = clock)
        sync.show(live, true)
        sync.onReady(turn)
        assertFalse(last!!.bare)
        did.clear()
        sync.show(WatchState(videoId = "123456789", provider = TWITCH, kind = "vod", playing = true, atMs = 60_000, updatedAt = clock), true)
        assertEquals(60, last!!.startSec)
        after(5_000)
        sync.onReady(turn)
        assertEquals(listOf("load", "sound 100 false", "seek 65", "play"), did)
        sync.sound(100, muted = true, deafened = false)
        did.clear()
        sync.show(WatchState(videoId = "Slug", provider = TWITCH, kind = "clip", playing = true, updatedAt = clock), true)
        assertEquals(listOf("unload"), did)
        sync.sound(100, muted = false, deafened = false)
        assertTrue(last!!.bare)
    }
}
