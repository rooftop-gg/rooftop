package gg.rooftop.Rooftop

import dev.zenhook.feedback.Answer
import dev.zenhook.feedback.FeedbackDictation
import dev.zenhook.feedback.Sound
import gg.rooftop.Rooftop.voice.DictationStatus
import gg.rooftop.Rooftop.voice.FeedbackDictationController
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The sheet's side of the dictation: the voice room, the draft and Send. How sentences are cut is the shared module's. */
@OptIn(ExperimentalCoroutinesApi::class)
class FeedbackDictationTest {
    /** Someone who speaks without a pause. */
    private class Voice : Sound {
        override val rate = 16_000
        override suspend fun read(block: FloatArray): Int {
            delay(40)
            for (i in block.indices) block[i] = if (i % 2 == 0) 0.2f else -0.2f
            return block.size
        }
        override fun close() = Unit
    }

    private val room = ArrayList<Boolean>()
    private var draft = ""

    @After fun tearDown() = Dispatchers.resetMain()

    private fun TestScope.sheet(sound: Sound?, speech: suspend (Boolean) -> Answer): FeedbackDictationController {
        val main = StandardTestDispatcher(testScheduler)
        Dispatchers.setMain(main)
        return FeedbackDictationController(
            draft = "Bonjour,",
            transcribe = { _, live -> speech(live) },
            isolateVoiceRoom = { on -> room += on; on },
            onDraftUpdate = { draft = it },
            dictation = { scope, onMic -> FeedbackDictation(scope, onMic, main, { currentTime }, { sound }, { _, live -> speech(live) }) },
        )
    }

    @Test
    fun theWordsShowWhileSpeakingAndSendWaitsForTheLastOnes() = runTest {
        val sheet = sheet(Voice()) { live ->
            delay(150)
            Answer(200, if (live) """{"text":"le son"}""" else """{"text":"le son coupe"}""")
        }
        runCurrent()
        sheet.start()
        assertEquals("the room is silent before the microphone opens", listOf(true), room)
        runCurrent()
        assertTrue(sheet.state.value.isActive && sheet.state.value.roomPaused)
        advanceTimeBy(1_600)
        runCurrent()
        assertEquals("Bonjour, le son", draft)
        assertEquals(DictationStatus.SPEAKING, sheet.state.value.status)

        assertEquals("Bonjour, le son coupe", sheet.finish())
        runCurrent()
        assertEquals("the room is given back once", listOf(true, false), room)
        assertEquals(DictationStatus.IDLE, sheet.state.value.status)
        assertTrue(sheet.state.value.spokenUsed)
        sheet.release()
    }

    @Test
    fun aMicrophoneThatDoesNotOpenGivesTheRoomBackAndSaysSo() = runTest {
        val sheet = sheet(null) { Answer(200, "{}") }
        sheet.start()
        advanceTimeBy(100)
        runCurrent()
        assertEquals(DictationStatus.ERROR, sheet.state.value.status)
        assertEquals(listOf(true, false), room)
        assertFalse(sheet.state.value.roomPaused)
        sheet.release()
    }

    @Test
    fun closingTheSheetWhileSpeakingTurnsEverythingOff() = runTest {
        val sheet = sheet(Voice()) { Answer(200, """{"text":"x"}""") }
        sheet.start()
        advanceTimeBy(500)
        sheet.release()
        runCurrent()
        assertEquals(listOf(true, false), room)
    }
}
