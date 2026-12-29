package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.voice.TrackLook
import gg.rooftop.Rooftop.voice.UnreadTracks
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** The call asks for new keys when someone is said unreadable for 9 s in a row (`voice_call.rs`). */
@OptIn(ExperimentalCoroutinesApi::class)
class UnreadTracksTest {
    private val said = mutableListOf<Triple<Long, String, Boolean>>()

    private fun TestScope.tracks(look: (sid: String, at: Long) -> TrackLook) = UnreadTracks(
        scope = backgroundScope,
        look = { _, sid -> look(sid, currentTime) },
        heard = { who, ok -> said += Triple(currentTime, who, ok) },
        now = { currentTime },
    )

    private fun unreadableFor(end: Long): Long {
        var longest = 0L
        var since: Long? = null
        for ((at, _, ok) in said) {
            if (ok) since?.let { longest = maxOf(longest, at - it) }
            since = if (ok) null else since ?: at
        }
        return maxOf(longest, since?.let { end - it } ?: 0L)
    }

    @Test
    fun `someone who goes quiet on a word that came before its key is not unreadable`() = runTest {
        tracks { _, _ -> TrackLook.Arrived(4_000) }.changed("bob", "mic", readable = false)
        advanceTimeBy(20_000)
        assertTrue("$said", unreadableFor(currentTime) < 4_000)
        assertEquals(true, said.last().third)
    }

    @Test
    fun `a track that stops is not unreadable`() = runTest {
        tracks { _, at -> if (at < 1_500) TrackLook.Arrived(at) else TrackLook.Gone }.changed("bob", "mic", readable = false)
        advanceTimeBy(20_000)
        assertTrue("$said", unreadableFor(currentTime) < 4_000)
        assertEquals(true, said.last().third)
    }

    @Test
    fun `a voice that goes on arriving stays unreadable, also after a silence`() = runTest {
        tracks { _, at -> TrackLook.Arrived(at * 6) }.changed("bob", "mic", readable = false)
        advanceTimeBy(20_000)
        assertEquals(listOf(Triple(0L, "bob", false)), said)

        said.clear()
        val from = currentTime
        tracks { _, at -> TrackLook.Arrived(maxOf(0L, at - from - 10_000) * 6) }.changed("eve", "mic", readable = false)
        advanceTimeBy(30_000)
        assertEquals(listOf(false, true, false), said.map { it.third })
        assertTrue("$said", unreadableFor(currentTime) > 9_000)
    }

    @Test
    fun `when nothing tells whether more arrives, it stays unreadable`() = runTest {
        tracks { _, _ -> TrackLook.Unknown }.changed("bob", "mic", readable = false)
        advanceTimeBy(20_000)
        assertEquals(listOf(Triple(0L, "bob", false)), said)
    }

    @Test
    fun `one track that reads well does not hide another that does not`() = runTest {
        val tracks = tracks { _, at -> TrackLook.Arrived(at * 6) }
        tracks.changed("bob", "mic", readable = false)
        tracks.changed("bob", "screen", readable = false)
        tracks.changed("bob", "mic", readable = true)
        assertEquals(false, said.last().third)
        tracks.changed("bob", "screen", readable = true)
        assertEquals(true, said.last().third)
    }
}
