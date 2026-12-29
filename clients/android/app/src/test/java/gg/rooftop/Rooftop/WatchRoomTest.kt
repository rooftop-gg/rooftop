package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.core.model.Channel
import gg.rooftop.Rooftop.core.model.ChannelCapabilities
import gg.rooftop.Rooftop.core.model.RadioState
import gg.rooftop.Rooftop.core.model.WatchState
import gg.rooftop.Rooftop.core.watch.*
import gg.rooftop.Rooftop.ui.i18n.*
import gg.rooftop.Rooftop.ui.watch.WatchTogether
import gg.rooftop.Rooftop.ui.watch.watchTime
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class WatchRoomTest {
    private val id = "dQw4w9WgXcQ"
    private val on = WatchState(videoId = id, playing = true)
    private var clock = 0L
    private val sent = mutableListOf<WatchOp>()
    private val said = mutableListOf<String>()
    private var reachable = true
    private val together = WatchTogether(object : WatchTogether.Link {
        override fun send(roomId: String, op: WatchOp) = reachable.also { if (it) sent += op }
        override fun say(words: (WatchWords) -> String) { said += words(watchWordsFor(EnStrings)) }
    }, { clock })
    private val joined get() = together.here.value.joined

    @Test
    fun `asks the server in the words of the web`() {
        fun text(op: WatchOp) = watchMessage("c", op).toString()
        assertEquals("""{"t":"watch","channel":"c","op":"start","videoId":"$id"}""", text(WatchOp.Start(parseWatchTarget(id)!!)))
        assertEquals("""{"t":"watch","channel":"c","op":"queue_add","videoId":"zerator","provider":"twitch","kind":"live","title":"zerator · Twitch","live":true}""", text(WatchOp.Add(parseWatchTarget("twitch.tv/zerator")!!)))
        assertEquals("""{"t":"watch","channel":"c","op":"next"}""", text(WatchOp.Next()))
        assertEquals("""{"t":"watch","channel":"c","op":"policy","hostOnly":true}""", text(WatchOp.HostOnly(true)))
    }

    @Test
    fun `« Hôte seul » leaves it to who leads the room`() {
        val held = Channel(id = "c", name = "c", watch = on.copy(hostOnly = true))
        assertFalse(controlsWatch(held))
        assertTrue(controlsWatch(held.copy(caps = ChannelCapabilities(moderate = true))))
        assertTrue(controlsWatch(held.copy(watch = on)))
        assertFalse(controlsWatch(Channel(id = "c", name = "c", radio = RadioState(url = "https://x", hostOnly = true))))
    }

    @Test
    fun `reads what the server says of a video`() {
        val watch = Json { ignoreUnknownKeys = true }.decodeFromString(WatchState.serializer(), """{"videoId":"$id","title":"t","playing":true,"atMs":5000,"updatedAt":9,"by":"Ayk","hostOnly":true,"queue":[{"id":"q","videoId":"$id","title":"u","addedBy":"Zoé"}]}""")
        assertEquals(5_000L, watch.atMs)
        assertEquals("Zoé", watch.queue[0].addedBy)
        assertTrue(watch.hostOnly)
    }

    @Test
    fun `nothing opens by itself, and another room or the end closes it`() {
        together.follow("a", on, true)
        assertFalse(joined)
        together.join()
        together.follow("a", on.copy(atMs = 4), true)
        assertTrue(joined)
        together.follow("a", null, true)
        assertFalse(joined)
        together.follow("a", on, true)
        together.join()
        together.follow("b", on, true)
        assertFalse(joined)
        together.join()
        together.follow(null, null, false)
        assertFalse(joined)
    }

    @Test
    fun `a video started here opens here, unless it never comes`() {
        together.follow("a", null, true)
        together.submit(id, true) {}
        together.follow("a", null, true)
        assertTrue(joined)
        together.follow("a", on, true)
        assertTrue(joined)
        assertTrue(together.startedHere())
        assertFalse(together.startedHere())
        together.follow("a", null, true)
        together.submit(id, true) {}
        clock += 11_000
        together.follow("a", on, true)
        assertFalse(joined)
    }

    @Test
    fun `a wrong link, or no connection, keeps what was typed`() {
        together.follow("a", null, true)
        var done = 0
        together.submit("https://vimeo.com/1", true) { done++ }
        assertEquals("Invalid YouTube or Twitch link.", said.last())
        reachable = false
        together.submit(id, true) { done++ }
        assertEquals(0, done)
        assertFalse(joined)
    }

    @Test
    fun `a video goes in the queue, and of a playlist only the video of the link`() {
        together.follow("a", on, true)
        together.submit(id, false) {}
        assertTrue(sent.single() is WatchOp.Add)
        assertFalse(joined)
        together.submit("https://www.youtube.com/watch?v=$id&list=PLabcdefghijk", true) {}
        assertEquals(WatchOp.Start(parseWatchTarget(id)!!), sent.last())
        together.submit("https://www.youtube.com/playlist?list=PLabcdefghijk", true) {}
        assertEquals(2, sent.size)
        assertEquals("Invalid YouTube or Twitch link.", said.last())
    }

    @Test
    fun `every language has its words, and the time reads as on the web`() {
        val all = listOf(FrStrings, EnStrings, EsStrings, Es419Strings, PtBrStrings, PtPtStrings, DeStrings, JaStrings, ZhCnStrings, ZhTwStrings, ArStrings).map(::watchWordsFor)
        assertEquals(11, all.map { it.linkHint + it.tooSmall }.toSet().size)
        all.forEach { assertTrue(it.onlyHost.contains("{0}") && it.stoppedAbout.contains("{0}")) }
        assertEquals("2:03", watchTime(123_000))
        assertEquals("1:02:03", watchTime(3_723_000))
    }
}
