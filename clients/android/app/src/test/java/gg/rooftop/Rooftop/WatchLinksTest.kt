package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.core.watch.*
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class WatchLinksTest {
    private val id = "dQw4w9WgXcQ"

    @Test
    fun `reads the YouTube links the web reads`() {
        listOf(id, "https://www.youtube.com/watch?v=$id&t=4", "youtu.be/$id?si=x", "https://m.youtube.com/shorts/$id", "music.youtube.com/watch?v=$id", "https://www.youtube-nocookie.com/embed/$id")
            .forEach { assertEquals(it, WatchTarget(YOUTUBE, null, id, false), parseWatchTarget(it)) }
    }

    @Test
    fun `refuses every other site, and look-alikes`() {
        listOf("", "https://vimeo.com/1", "https://youtube.com.evil.example/watch?v=$id", "https://evil.example/?u=youtube.com/watch?v=$id", "javascript:alert(1)", "file:///sdcard/a.mp4", "https://www.youtube.com/watch?v=short", "https://www.youtube.com/$id", "x".repeat(600))
            .forEach { assertNull(it, parseWatchTarget(it)) }
    }

    @Test
    fun `reads Twitch channels, recordings and clips`() {
        assertEquals(WatchTarget(TWITCH, "live", "zerator", true, "ZeratoR · Twitch"), parseWatchTarget("https://www.twitch.tv/ZeratoR"))
        assertEquals("zerator", parseWatchTarget("twitch:@zerator")?.videoId)
        assertEquals(WatchTarget(TWITCH, "vod", "123456789", false, "Twitch VOD #123456789"), parseWatchTarget("twitch.tv/videos/123456789"))
        assertEquals("clip", parseWatchTarget("https://clips.twitch.tv/BraveSlug-abc")?.kind)
        assertEquals("zerator · Clip Twitch", parseWatchTarget("https://www.twitch.tv/zerator/clip/BraveSlug-abc")?.title)
        assertNull(parseWatchTarget("https://www.twitch.tv/directory"))
    }

    @Test
    fun `each player gets the size its own rules ask for`() {
        assertTrue(fitsPlayer(YOUTUBE, 200f, 199.8f))
        assertFalse(fitsPlayer(YOUTUBE, 199f, 300f))
        assertFalse(fitsPlayer(YOUTUBE, 640f, 180f))
        assertTrue(fitsPlayer(TWITCH, 400f, 300f))
        assertFalse(fitsPlayer(TWITCH, 392f, 300f))
    }

    @Test
    fun `no other page takes the place of the player's, not even by a form`() {
        val site = "https://example.com"
        assertTrue(isWatchPage(site, "https://example.com/app/watch-player"))
        assertFalse(isWatchPage(site, "https://example.com/app/watch-player", "POST"))
        listOf(null, "about:blank", "https://evil.example/app/watch-player", "https://example.com/", "http://example.com/app/watch-player").forEach { assertFalse(isWatchPage(site, it)) }
    }

    @Test
    fun `plays only what has the shape of a video, and opens only the players' own sites`() {
        assertTrue(isPlayable(YOUTUBE, null, id))
        assertFalse(isPlayable(YOUTUBE, null, "../../x?a=b"))
        assertFalse(isPlayable("vimeo", null, "123"))
        assertNull(watchThumbnailUrl(TWITCH, "live", "a/../b"))
        assertTrue(opensOutside("https://www.youtube.com/watch?v=$id"))
        listOf("http://www.youtube.com/", "intent://x", "https://youtube.com.evil.example/").forEach { assertFalse(it, opensOutside(it)) }
    }
}
