package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.core.storage.*
import java.io.IOException
import java.util.UUID
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class FeedbackQueueTest {
    @get:Rule val folder = TemporaryFolder()
    private val cipher = object : OutboxCipher {
        override fun seal(plaintext: ByteArray) = plaintext.reversedArray()
        override fun open(sealed: ByteArray) = sealed.reversedArray()
    }
    private fun report() = PendingFeedback("a", UUID.randomUUID().toString(), "report", listOf("photo"), "video", true, "room", "size", "", "fr")

    @Test fun survivesRestartAndNeverReplaysForAnotherAccount() {
        val first = report()
        FeedbackQueue(folder.root, cipher).save(first)
        val reopened = FeedbackQueue(folder.root, cipher)
        assertNull(reopened.next("b"))
        assertEquals(first, reopened.next("a"))
        reopened.remove(first)
        assertNull(reopened.next("a"))
    }

    @Test fun neitherLimitEvictsAnUnsentReport() {
        val queue = FeedbackQueue(folder.root, cipher)
        repeat(5) { queue.save(report()) }
        assertThrows(IOException::class.java) { queue.save(report()) }
        assertEquals(5, folder.root.listFiles()!!.size)
        val session = queue.generation
        queue.clear()
        assertThrows(IllegalStateException::class.java) { queue.save(report(), session) }
        assertThrows(IOException::class.java) { FeedbackQueue(folder.root, cipher, 10).save(report()) }
        assertNull(queue.next("a"))
    }

    @Test fun onlyTransientFailuresRetry() {
        assertTrue(retryFeedback(IOException("offline")))
        assertTrue(retryFeedback(IOException("feedback_http_503")))
        assertFalse(retryFeedback(IOException("feedback_http_413")))
        assertFalse(retryFeedback(IllegalArgumentException()))
    }
}
