package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.voice.LiveVoiceState
import gg.rooftop.Rooftop.voice.VOICE_ARRIVAL_MS
import gg.rooftop.Rooftop.voice.VOICE_STEP_MS
import gg.rooftop.Rooftop.voice.arrives
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class VoiceArrivalTest {
    private val call = MutableStateFlow(LiveVoiceState(active = true, connecting = true))
    private val steps = MutableStateFlow(0)

    @Test
    fun aServerThatNeverAnswersIsGivenUpOnTime() = runTest {
        assertFalse(arrives(call, steps))
        assertEquals(VOICE_STEP_MS, currentTime)
    }

    @Test
    fun eachStepIsWaitedForFromTheOneBefore() = runTest {
        launch { delay(15_000); steps.value++; delay(16_000); call.value = call.value.copy(connecting = false) }
        assertTrue(arrives(call, steps))
        assertEquals(31_000L, currentTime)
    }

    @Test
    fun stepsThatLeadNowhereAreNotWaitedForWithoutEnd() = runTest {
        val again = launch { while (true) { delay(20_000); steps.value++ } }
        assertFalse(arrives(call, steps))
        assertEquals(VOICE_ARRIVAL_MS, currentTime)
        again.cancel()
    }

    @Test
    fun aSlowOneIsWaitedForAndACallLeftIsNotWaitedFor() = runTest {
        launch { delay(25_000); call.value = call.value.copy(connecting = false) }
        assertTrue(arrives(call, steps))
        call.value = LiveVoiceState()
        assertTrue(arrives(call, steps))
        assertEquals(25_000L, currentTime)
    }
}
