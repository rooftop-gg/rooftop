package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.ui.screens.feedbackCountdown
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class FeedbackCountdownTest {
    @Test
    fun lastMomentUndoAndImmediateRetrySendOnlyTheRetry() = runTest {
        val sent = mutableListOf<String>()
        val first = launch { feedbackCountdown {}; sent.add("first") }
        advanceTimeBy(4_999)
        first.cancel()
        val ticks = mutableListOf<Int>()
        launch { feedbackCountdown { ticks.add(it) }; sent.add("retry") }
        advanceTimeBy(4_999)
        assertEquals(emptyList<String>(), sent)
        assertEquals(listOf(5, 4, 3, 2, 1), ticks)
        advanceTimeBy(1)
        runCurrent()
        assertEquals(listOf("retry"), sent)
    }

    @Test
    fun sheetGoneBeforeTheFirstTickNeverSubmits() = runTest {
        var sent = false
        launch { feedbackCountdown {}; sent = true }.cancel()
        advanceTimeBy(6_000)
        assertEquals(false, sent)
    }
}
