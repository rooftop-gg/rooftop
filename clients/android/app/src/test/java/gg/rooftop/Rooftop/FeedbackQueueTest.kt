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

    @Test fun damagedReportDoesNotBlockLaterReports() {
        val queue = FeedbackQueue(folder.root, cipher)
        val damaged = folder.newFile("${UUID.randomUUID()}.queued")
        damaged.writeText("not sealed")
        damaged.setLastModified(1L)
        val next = report()
        queue.save(next)
        assertEquals(next, queue.next("a"))
        assertFalse(damaged.exists())
        assertEquals(1, folder.root.listFiles()!!.count { it.extension == "invalid" })
    }

    @Test fun missingPassRetriesBeforeSendingAndBackoffHasACeiling() {
        for (pass in listOf(null, " ")) {
            assertTrue(retryFeedback(assertThrows(IOException::class.java) { feedbackPass(pass) }))
        }
        assertEquals("valid", feedbackPass("valid"))
        assertEquals(listOf(60_000L, 120_000L, 240_000L, 3_600_000L), listOf(0, 1, 2, 100).map(::feedbackRetryMs))
    }

    @Test fun onlyTransientFailuresRetry() {
        assertTrue(retryFeedback(IOException("offline")))
        assertTrue(retryFeedback(IOException("feedback_http_503")))
        assertFalse(retryFeedback(IOException("feedback_http_413")))
        assertFalse(retryFeedback(IllegalArgumentException()))
    }
}
