package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.ui.components.callLine
import gg.rooftop.Rooftop.ui.i18n.APP_LANGUAGES
import gg.rooftop.Rooftop.ui.i18n.stringsFor
import gg.rooftop.Rooftop.voice.BLIND_MS
import gg.rooftop.Rooftop.voice.CUT_SHOWN_MS
import gg.rooftop.Rooftop.voice.FIRST_WORDS_SMALL
import gg.rooftop.Rooftop.voice.LiveVoiceState
import gg.rooftop.Rooftop.voice.OLD_WAY_MS
import gg.rooftop.Rooftop.voice.SILENT_SHOWN_MS
import gg.rooftop.Rooftop.voice.VoiceCut
import gg.rooftop.Rooftop.voice.soundIsBack
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** A call cut from the network says so, and a cut too short to be felt says nothing. */
@OptIn(ExperimentalCoroutinesApi::class)
class VoiceCutTest {
    private val told = mutableListOf<Boolean>()

    /** What came in by our way to the media server, then by the one that brings the others. */
    private var received = listOf(mapOf("a" to 100L), mapOf("b" to 100L))

    private suspend fun sound() = soundIsBack { received }

    private fun hears(way: Int, path: String = "new") {
        received = received.mapIndexed { at, paths -> if (at == way) paths + (path to (paths[path] ?: 0L) + 10L) else paths }
    }

    private fun TestScope.after(ms: Long) {
        advanceTimeBy(ms)
        runCurrent()
    }

    @Test
    fun aCutThatLastsIsSaidAndItsEndAtOnce() = runTest {
        val cut = VoiceCut(this, ::sound) { told += it }
        cut.opened()
        cut.line(down = true)
        after(CUT_SHOWN_MS - 1)
        assertEquals(emptyList<Boolean>(), told)
        after(1)
        assertEquals(listOf(true), told)
        cut.sound(down = true)
        cut.line(down = false)
        after(30_000)
        assertEquals("the sound is not back yet", listOf(true), told)
        cut.sound(down = false)
        assertEquals(listOf(true, false), told)
    }

    @Test
    fun aShortCutDoesNotMakeTheScreenBlink() = runTest {
        val cut = VoiceCut(this, ::sound) { told += it }
        cut.opened()
        repeat(5) {
            cut.sound(down = true)
            cut.line(down = true)
            after(CUT_SHOWN_MS / 2)
            cut.line(down = false)
            cut.sound(down = false)
            after(10)
        }
        after(60_000)
        assertEquals(emptyList<Boolean>(), told)
    }

    @Test
    fun aPhoneWithoutNetworkSaysItBeforeItsConnectionsKnow() = runTest {
        val cut = VoiceCut(this, ::sound) { told += it }
        cut.opened()
        cut.network(down = true)
        after(CUT_SHOWN_MS)
        assertEquals(listOf(true), told)
        after(30_000)
        // A network again: the sound starts over on it, and says when it is there.
        cut.network(down = false)
        after(500)
        cut.sound(down = true)
        after(10_000)
        assertEquals("the sound is not back yet", listOf(true), told)
        cut.sound(down = false)
        assertEquals(listOf(true, false), told)
        // From one network to another, nothing else having moved: the screen stays as it is.
        cut.network(down = true)
        after(300)
        cut.network(down = false)
        after(OLD_WAY_MS)
        hears(0)
        hears(1)
        after(60_000)
        assertEquals(listOf(true, false), told)
        // The sound never stopped: the end is said without it.
        cut.network(down = true)
        after(CUT_SHOWN_MS)
        cut.network(down = false)
        after(OLD_WAY_MS)
        hears(0, "a")
        hears(1, "b")
        after(1_000)
        assertEquals(listOf(true, false, true, false), told)
    }

    @Test
    fun aNetworkFoundAgainIsNotTheSoundFoundAgain() = runTest {
        val cut = VoiceCut(this, ::sound) { told += it }
        cut.opened()
        cut.network(down = true)
        after(CUT_SHOWN_MS)
        cut.network(down = false)
        // The media library looks for its way without a word, for up to 10 s, then says that it starts over.
        after(9_000)
        assertEquals("nothing arrives yet", listOf(true), told)
        hears(1)
        after(1_000)
        assertEquals("we hear them, they do not hear us", listOf(true), told)
        cut.sound(down = true)
        hears(0)
        after(1_000)
        assertEquals("it says itself that it starts over", listOf(true), told)
        cut.sound(down = false)
        assertEquals(listOf(true, false), told)

        cut.network(down = true)
        after(CUT_SHOWN_MS)
        cut.network(down = false)
        after(3_000)
        hears(0)
        hears(1)
        after(1_000)
        assertEquals("it came back without a word", listOf(true, false, true, false), told)
    }

    /** Seen on 28 December 2026: 0.6 s without network, back on 4G then on Wi-Fi, green while our voice went nowhere for 15 s. */
    @Test
    fun aShortCutThatTakesOurVoiceWithItIsSaid() = runTest {
        val cut = VoiceCut(this, ::sound) { told += it }
        cut.opened()
        cut.network(down = true)
        after(600)
        cut.network(down = false)
        after(400)
        // From one network to another, nothing between: what the first still brings is not the second.
        cut.network(down = false)
        after(100)
        hears(0, "a")
        after(OLD_WAY_MS)
        hears(1)
        // The server takes the call up again: it knows nothing of the sound.
        cut.goesOn()
        after(SILENT_SHOWN_MS)
        assertEquals("they do not hear us any more", listOf(true), told)
        after(9_000)
        hears(0)
        after(1_000)
        assertEquals(listOf(true, false), told)
    }

    @Test
    fun aCallWhosePathsAreNotKnownDoesNotSayForEverThatItComesBack() = runTest {
        received = listOf(emptyMap(), emptyMap())
        val cut = VoiceCut(this, ::sound) { told += it }
        cut.opened()
        cut.network(down = true)
        after(CUT_SHOWN_MS)
        cut.network(down = false)
        after(BLIND_MS - 1)
        assertEquals(listOf(true), told)
        after(1)
        assertEquals(listOf(true, false), told)
    }

    @Test
    fun aRoomThatComesWhileTheSoundIsAwaitedIsListenedTo() = runTest {
        val cut = VoiceCut(this, ::sound) { told += it }
        val room = received
        received = emptyList()
        cut.opened()
        cut.network(down = true)
        after(CUT_SHOWN_MS)
        cut.network(down = false)
        after(OLD_WAY_MS + 100)
        received = room
        after(1_000)
        assertEquals(listOf(true, false), told)
    }

    @Test
    fun theCallLooksAtWhatItsOwnRoomReceives() {
        val main = listOf("src/main", "app/src/main").map { File("$it/java/gg/rooftop/Rooftop") }.first { it.isDirectory }
        val engine = File(main, "voice/LiveKitVoiceEngine.kt").readText()
        assertTrue(engine.contains("VoiceCut(scope, { soundIsBack { room?.received().orEmpty() } })"))
        assertTrue(Regex("stillCarries\\(before\\)\\) \\{(?:(?!cut\\.opened)[\\s\\S])*?cut\\.goesOn\\(\\)").containsMatchIn(engine))
        assertTrue(engine.contains("fun network(online: Boolean) = cut.network(down = !online)"))
        assertTrue(File(main, "ui/RooftopViewModel.kt").readText().contains("voiceEngine.network(online)"))
    }

    /** The media server closes a TCP line whose first packet is over 512 bytes: LiveKit would put the start of the encryption in it. */
    @Test
    fun theFirstPacketsOfACallAreSmallEnoughForTheMediaServer() {
        assertEquals("WebRTC-IceHandshakeDtls/Disabled/", FIRST_WORDS_SMALL)
        val main = listOf("src/main", "app/src/main").map { File("$it/java/gg/rooftop/Rooftop") }.first { it.isDirectory }
        val loads = main.walk().filter { it.extension == "kt" }.map { it.readText() }.filter { it.contains("LiveKit.init(") }.toList()
        assertEquals(1, loads.size)
        // Right after: LiveKit sets its own as it loads.
        assertTrue(Regex("LiveKit\\.init\\([^\\n]*\\)\\s+keepFirstWordsSmall\\(").containsMatchIn(loads.single()))
        assertTrue(loads.single().indexOf("keepFirstWordsSmall(") < loads.single().indexOf("LiveKit.create("))
    }

    @Test
    fun aCallOnItsWayOrLeftIsNotOneThatComesBack() = runTest {
        val cut = VoiceCut(this, ::sound) { told += it }
        cut.line(down = true)
        cut.lost()
        after(60_000)
        assertEquals("never on yet: it connects", emptyList<Boolean>(), told)
        cut.opened()
        cut.line(down = false)
        cut.lost()
        assertEquals("the sound is gone: said at once", listOf(true), told)
        cut.reset()
        after(60_000)
        assertEquals(listOf(true, false), told)
    }

    @Test
    fun theCallSaysItComesBackInEveryLanguage() {
        val on = LiveVoiceState(active = true, subtitle = "Guilde")
        for (language in APP_LANGUAGES) {
            val strings = stringsFor(language.code)
            assertEquals(strings.reconnecting, on.copy(reconnecting = true).callLine(strings))
            // The sound lost, the call is on its way too: it is still one that comes back.
            assertEquals(strings.reconnecting, on.copy(reconnecting = true, connecting = true).callLine(strings))
            assertEquals(strings.connecting, on.copy(connecting = true).callLine(strings))
            assertNotEquals(strings.reconnecting, strings.connecting)
        }
    }
}
