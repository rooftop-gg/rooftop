package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.core.model.FileDestination
import gg.rooftop.Rooftop.core.model.FileRef
import gg.rooftop.Rooftop.core.model.Outbox
import gg.rooftop.Rooftop.core.model.OutgoingFile
import gg.rooftop.Rooftop.core.model.OutgoingMessage
import gg.rooftop.Rooftop.core.model.SEND_ALONE_MS
import gg.rooftop.Rooftop.core.model.SendPhase
import gg.rooftop.Rooftop.core.model.sendAgainIn
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class OutboxTest {
    private class Phone(val test: TestScope) : Outbox.Host, Outbox.Store {
        override var offline = false
        var connected = true
        /** What a file's upload gives: null, it does not go; a word, it is refused for it. */
        var up: (OutgoingFile) -> String? = { "ok" }
        var answer: (OutgoingMessage) -> Outbox.Handed = { Outbox.Handed.SAID }
        val given = mutableListOf<OutgoingMessage>()
        val uploads = mutableListOf<String>()
        val disk = HashMap<String, List<OutgoingMessage>>()
        val box = Outbox(test.backgroundScope, this, this, now = { START + test.testScheduler.currentTime }, random = { 1.0 })

        override fun reached(message: OutgoingMessage) = connected
        override fun expected(message: OutgoingMessage) = true
        override suspend fun upload(message: OutgoingMessage, file: OutgoingFile): Boolean {
            uploads += file.localId
            val said = up(file) ?: return false
            box.changeFile(file.localId) { if (said == "ok") it.copy(uploaded = FileRef(id = "srv-${file.localId}")) else it.copy(error = said) }
            return said == "ok"
        }
        override fun hand(message: OutgoingMessage) = answer(message).also { if (it == Outbox.Handed.SAID) given += message }
        override fun changed(messages: List<OutgoingMessage>) = Unit
        override suspend fun load(account: String) = disk[account].orEmpty()
        override suspend fun save(account: String, messages: List<OutgoingMessage>) { disk[account] = messages }

        fun words(text: String, to: String = "amy") = OutgoingMessage(isDm = true, base = "", target = to, text = text, at = START + test.testScheduler.currentTime)
        fun picture(id: String) = OutgoingFile(localId = id, uri = "content://$id", fileName = "$id.png", mimeType = "image/png", sizeBytes = 10, to = FileDestination(true, "https://x", "amy", false))
        fun phase(m: OutgoingMessage) = box.messages.first { it.nonce == m.nonce }.phase
        suspend fun signIn(account: String = "me") { box.open(account); test.runCurrent() }
    }

    @Test
    fun `each wait doubles up to a minute, drawn between half and all of it`() {
        assertEquals(listOf(2L, 4, 8, 16, 32, 60, 60), (1..7).map { sendAgainIn(it, 1.0) / 1000 })
        assertEquals(1_000L, sendAgainIn(1, 0.0))
        assertEquals(30_000L, sendAgainIn(40, 0.0))
    }

    @Test
    fun `a message leaves with its files, once, and goes when it is written`() = runTest {
        val phone = Phone(this); phone.signIn()
        val m = phone.words("hi").copy(files = listOf(phone.picture("a"), phone.picture("b")))
        phone.box.add(m); runCurrent()
        assertEquals(listOf("srv-a", "srv-b"), phone.given.single().files.map { it.uploaded?.id })
        phone.box.written(m.nonce); runCurrent()
        assertTrue(phone.box.messages.isEmpty())
        assertEquals(emptyList<OutgoingMessage>(), phone.disk["me"].orEmpty())
    }

    @Test
    fun `our trouble is silent, then ours, then not sent, and it still leaves by itself`() = runTest {
        val phone = Phone(this); phone.signIn()
        phone.up = { null }
        val m = phone.words("").copy(files = listOf(phone.picture("a")))
        phone.box.add(m); runCurrent()
        assertEquals(SendPhase.SENDING, phone.phase(m))
        advanceTimeBy(9_900); assertEquals(SendPhase.SENDING, phone.phase(m))
        advanceTimeBy(200); assertEquals(SendPhase.OURS, phone.phase(m))
        advanceTimeBy(50_000); assertEquals(SendPhase.NOT_SENT, phone.phase(m))
        phone.up = { "ok" }
        advanceTimeBy(61_000)
        assertEquals("The same nonce for ever", m.nonce, phone.given.single().nonce)
    }

    @Test
    fun `a tap tries at once`() = runTest {
        val phone = Phone(this); phone.signIn()
        phone.up = { null }
        val m = phone.words("").copy(files = listOf(phone.picture("a")))
        phone.box.add(m); advanceTimeBy(100_000)
        phone.up = { "ok" }
        phone.box.retry(m.nonce); runCurrent()
        assertEquals(1, phone.given.size)
    }

    @Test
    fun `offline is nobody's failure and it leaves when the network is back`() = runTest {
        val phone = Phone(this); phone.signIn()
        phone.offline = true
        val m = phone.words("hi")
        phone.box.add(m); advanceTimeBy(3_600_000)
        assertEquals(SendPhase.OFFLINE, phone.phase(m))
        assertTrue(phone.given.isEmpty())
        phone.offline = false; phone.box.wake(); runCurrent()
        assertEquals(1, phone.given.size)
    }

    @Test
    fun `after a day it waits for a tap`() = runTest {
        val phone = Phone(this); phone.signIn()
        phone.offline = true
        val m = phone.words("hi")
        phone.box.add(m); advanceTimeBy(SEND_ALONE_MS + 1_000)
        phone.offline = false; phone.box.wake(); runCurrent()
        assertTrue(phone.given.isEmpty())
        assertEquals(SendPhase.NOT_SENT, phone.phase(m))
        phone.box.retry(m.nonce); runCurrent()
        assertEquals(1, phone.given.size)
    }

    @Test
    fun `a text alone never waits for a file, and texts keep their order`() = runTest {
        val phone = Phone(this); phone.signIn()
        phone.up = { null }
        phone.box.add(phone.words("film").copy(files = listOf(phone.picture("a"))))
        phone.box.add(phone.words("1"))
        phone.box.add(phone.words("2")); runCurrent()
        assertEquals(listOf("1", "2"), phone.given.map { it.text })

        // The first of two texts could not be taken: the second waits for it.
        phone.answer = { if (it.text == "3") Outbox.Handed.NOT_NOW else Outbox.Handed.SAID }
        phone.box.add(phone.words("3"))
        phone.box.add(phone.words("4")); runCurrent()
        assertEquals(listOf("1", "2"), phone.given.map { it.text })
        phone.answer = { Outbox.Handed.SAID }
        advanceTimeBy(3_000)
        assertEquals(listOf("3", "4"), phone.given.map { it.text }.filter { it > "2" && it < "5" })
    }

    @Test
    fun `messages with files keep their order, and one stuck more than ten seconds holds nothing`() = runTest {
        val phone = Phone(this); phone.signIn()
        phone.up = { if (it.localId == "a") null else "ok" }
        phone.box.add(phone.words("first").copy(files = listOf(phone.picture("a"))))
        phone.box.add(phone.words("second").copy(files = listOf(phone.picture("b"))))
        phone.box.add(phone.words("elsewhere", to = "bob").copy(files = listOf(phone.picture("c")))); runCurrent()
        assertEquals("Another conversation does not wait", listOf("elsewhere"), phone.given.map { it.text })
        advanceTimeBy(9_000); assertEquals(1, phone.given.size)
        advanceTimeBy(1_500)
        assertEquals(listOf("elsewhere", "second"), phone.given.map { it.text }.distinct())
        phone.up = { "ok" }; phone.box.wake(); runCurrent()
        assertTrue("first" in phone.given.map { it.text })
    }

    @Test
    fun `back within ten seconds, messages with files leave as they were written`() = runTest {
        val phone = Phone(this); phone.signIn()
        phone.up = { if (it.localId == "a") null else "ok" }
        phone.box.add(phone.words("first").copy(files = listOf(phone.picture("a"))))
        phone.box.add(phone.words("second").copy(files = listOf(phone.picture("b")))); runCurrent()
        phone.up = { "ok" }; phone.box.wake(); runCurrent()
        assertEquals(listOf("first", "second"), phone.given.map { it.text })
    }

    @Test
    fun `a refused message does not hold the next`() = runTest {
        val phone = Phone(this); phone.signIn()
        phone.up = { if (it.localId == "v") "MALWARE" else "ok" }
        phone.box.add(phone.words("bad").copy(files = listOf(phone.picture("v"))))
        phone.box.add(phone.words("after").copy(files = listOf(phone.picture("a")))); runCurrent()
        assertEquals(listOf("after"), phone.given.map { it.text })
    }

    @Test
    fun `a refused file is never asked again, and the rest leaves once it is taken off`() = runTest {
        val phone = Phone(this); phone.signIn()
        phone.up = { if (it.localId == "v") "MALWARE" else "ok" }
        val m = phone.words("look").copy(files = listOf(phone.picture("a"), phone.picture("v")))
        phone.box.add(m); advanceTimeBy(600_000)
        assertEquals(SendPhase.REFUSED, phone.phase(m))
        assertEquals(1, phone.uploads.count { it == "v" })
        assertTrue(phone.given.isEmpty())
        phone.box.removeFile(m.nonce, "v"); runCurrent()
        assertEquals(listOf("srv-a"), phone.given.single().files.map { it.uploaded?.id })
        assertEquals(1, phone.uploads.count { it == "a" })
    }

    @Test
    fun `said and not answered, it is said again with the same nonce`() = runTest {
        val phone = Phone(this); phone.signIn()
        val m = phone.words("hi")
        phone.box.add(m); runCurrent()
        phone.connected = false; phone.box.pump()
        phone.connected = true; phone.box.wake(); runCurrent()
        assertEquals(listOf(m.nonce, m.nonce), phone.given.map { it.nonce })
        advanceTimeBy(20_000)
        assertEquals(3, phone.given.size)
    }

    @Test
    fun `files the server no longer knows go up again, once`() = runTest {
        val phone = Phone(this); phone.signIn()
        val m = phone.words("").copy(files = listOf(phone.picture("a")))
        phone.box.add(m); runCurrent()
        assertTrue(phone.box.refused(m.nonce, "bad"))
        assertTrue("Got over by itself: no failure to report", phone.box.leavesAgain(m.nonce)); runCurrent()
        assertEquals(listOf("a", "a"), phone.uploads)
        phone.box.refused(m.nonce, "bad")
        assertFalse(phone.box.leavesAgain(m.nonce)); advanceTimeBy(600_000)
        assertEquals(2, phone.uploads.size)
        assertEquals(SendPhase.NOT_SENT, phone.phase(m))
        assertFalse("Not ours", phone.box.refused("other", "bad") || phone.box.leavesAgain("other") || phone.box.leavesAgain(null))
    }

    @Test
    fun `a conversation encrypted since takes its files up again, sealed`() = runTest {
        val phone = Phone(this); phone.signIn()
        phone.answer = { if (it.encrypted) Outbox.Handed.SAID else Outbox.Handed.IN_CLEAR }
        phone.box.add(phone.words("").copy(files = listOf(phone.picture("a")))); runCurrent()
        assertEquals(listOf("a", "a"), phone.uploads)
        assertTrue(phone.given.single().encrypted)
    }

    @Test
    fun `an answer that comes at once is no loop`() = runTest {
        val phone = Phone(this); phone.signIn()
        phone.answer = { m -> phone.box.said(m.nonce); Outbox.Handed.SEALING }
        val m = phone.words("hi")
        phone.box.add(m); runCurrent()
        assertTrue(phone.box.messages.single().handedOver)
    }

    @Test
    fun `closed and opened again it is still there, and another account never has it`() = runTest {
        val phone = Phone(this); phone.signIn()
        phone.offline = true
        phone.box.add(phone.words("hi")); runCurrent()
        phone.box.close()
        phone.signIn("other")
        assertTrue(phone.box.messages.isEmpty())
        phone.offline = false; phone.box.wake(); runCurrent()
        assertTrue(phone.given.isEmpty())
        phone.signIn("me")
        assertEquals("hi", phone.given.single().text)
        assertNull(phone.disk["other"]?.firstOrNull())
    }

    @Test
    fun `switching servers unseals waiting room messages cleanly and deleted channels are refused without losing words`() = runTest {
        val phone = Phone(this); phone.signIn()
        val baseA = "https://alpha.rooftop.gg"
        val baseB = "https://beta.rooftop.gg"
        phone.answer = { Outbox.Handed.SEALING }
        val onA = OutgoingMessage(isDm = false, base = baseA, target = "ch-a", text = "stay queued", encrypted = true, at = START)
        val goneOnB = OutgoingMessage(isDm = false, base = baseB, target = "ch-gone", text = "keep my words", at = START)
        phone.box.add(onA)
        phone.box.add(goneOnB)
        runCurrent()
        assertTrue(phone.box.messages.first { it.nonce == onA.nonce }.sealing)

        // Switching away from Server A unseals A's message without marking trouble or failing it.
        phone.box.unsealPlace(baseA)
        val afterSwitch = phone.box.messages.first { it.nonce == onA.nonce }
        assertFalse(afterSwitch.sealing)
        assertNull(afterSwitch.troubleSince)
        assertNull(afterSwitch.refusal)

        // Server B welcome reports only "ch-live": ch-gone becomes refused ("forbidden") with text intact; Server A is untouched.
        phone.box.pruneDeletedChannels(baseB, setOf("ch-live"))
        runCurrent()
        val refused = phone.box.messages.first { it.nonce == goneOnB.nonce }
        assertEquals("forbidden", refused.refusal)
        assertEquals("keep my words", refused.text)
        assertEquals(SendPhase.NOT_SENT, refused.phase)
        assertNull(phone.box.messages.first { it.nonce == onA.nonce }.refusal)
    }

    private companion object { const val START = 1_800_000_000_000L }
}
