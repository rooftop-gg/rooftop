package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.core.crypto.E2eeAttachmentDescriptorDto
import gg.rooftop.Rooftop.core.crypto.E2eeEnvelopeDto
import gg.rooftop.Rooftop.core.model.FileDestination
import gg.rooftop.Rooftop.core.model.FileRef
import gg.rooftop.Rooftop.core.model.OutgoingFile
import gg.rooftop.Rooftop.core.model.OutgoingMessage
import gg.rooftop.Rooftop.core.model.OutgoingState
import gg.rooftop.Rooftop.core.model.reconcileForAccount
import gg.rooftop.Rooftop.core.storage.MessageOutboxStore
import gg.rooftop.Rooftop.core.storage.OutboxCipher
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.nio.file.Files
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

class MessageOutboxStoreTest {

    private val dir: File = Files.createTempDirectory("rooftop-outbox-test").toFile()

    @After
    fun tearDown() {
        dir.deleteRecursively()
    }

    /** Deterministic JVM AES-256-GCM cipher matching KeystoreOutboxCipher's 12-byte IV + 128-bit GCM tag framing. */
    private class TestAesGcmCipher : OutboxCipher {
        private val key = SecretKeySpec(ByteArray(32) { (it + 1).toByte() }, "AES")
        private val rng = SecureRandom()

        override fun seal(plaintext: ByteArray): ByteArray {
            val iv = ByteArray(12).also { rng.nextBytes(it) }
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.ENCRYPT_MODE, key, GCMParameterSpec(128, iv))
            val ct = cipher.doFinal(plaintext)
            return ByteArray(iv.size + ct.size).also { out ->
                System.arraycopy(iv, 0, out, 0, iv.size)
                System.arraycopy(ct, 0, out, iv.size, ct.size)
            }
        }

        override fun open(sealed: ByteArray): ByteArray {
            require(sealed.size > 12)
            val iv = sealed.copyOfRange(0, 12)
            val ct = sealed.copyOfRange(12, sealed.size)
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, iv))
            return cipher.doFinal(ct)
        }
    }

    private class FailingCipher : OutboxCipher {
        override fun seal(plaintext: ByteArray): ByteArray = throw IllegalStateException("Keystore unavailable")
        override fun open(sealed: ByteArray): ByteArray = throw IllegalStateException("Keystore unavailable")
    }

    private fun sampleEnvelope() = E2eeEnvelopeDto(
        v = 1,
        suite = "mls-xwing-dm-v1",
        epoch = 7L,
        sender_device = "dev-android-1",
        iv_b64 = "aXZiNjQ=",
        ct_b64 = "Y3RiNjQ=",
        sig_b64 = "c2lnYjY0",
    )

    private fun sampleOutgoingFile() = OutgoingFile(
        localId = "file-secret-1",
        uri = "content://file-secret-1",
        fileName = "plan.pdf",
        mimeType = "application/pdf",
        sizeBytes = 4096L,
        to = FileDestination(isHome = true, baseUrl = "https://rooftop.gg", target = "friend-1", encrypt = true),
        uploaded = FileRef(id = "file-secret-1", type = "application/pdf", name = "plan.pdf", size = 4096L, encrypted = true),
        keys = sampleAttachment(),
    )

    private fun sampleAttachment() = E2eeAttachmentDescriptorDto(
        id = "file-secret-1",
        key_b64 = "a2V5YjY0",
        iv_b64 = "aXZiNjQ=",
        sha256_hex = "deadbeef",
        name = "plan.pdf",
        mime = "application/pdf",
        size = 4096L,
    )

    @Test
    fun roundTripsEncryptedOutboxAndResetsSendingToQueuedOnColdReload() {
        var now = 1_700_000_000_000L
        val cipher = TestAesGcmCipher()
        val store = MessageOutboxStore(dir, cipher) { now }

        val queued = OutgoingMessage(
            isDm = false,
            base = "https://hub.rooftop.gg",
            target = "general",
            text = "hello offline world",
            nonce = "n-1",
            accountId = "acc-1",
            createdAt = now - 5_000L,
            state = OutgoingState.QUEUED,
            replyId = 42L,
            replyAuthor = "Maya",
            replyPreview = "See you later",
        )
        val sendingE2ee = OutgoingMessage(
            isDm = true,
            base = "",
            target = "friend-1",
            text = "top secret e2ee note",
            files = listOf(sampleOutgoingFile()),
            encrypted = true,
            nonce = "n-2",
            accountId = "acc-1",
            createdAt = now - 2_000L,
            state = OutgoingState.SENDING,
            attachments = listOf(sampleAttachment()),
            sealedEnvelope = sampleEnvelope(),
        )
        val failed = OutgoingMessage(
            isDm = false,
            base = "https://hub.rooftop.gg",
            target = "announcements",
            text = "cannot post here",
            nonce = "n-3",
            accountId = "acc-1",
            createdAt = now - 1_000L,
            state = OutgoingState.FAILED,
            errorCode = "readonly",
        )

        assertTrue(store.save(listOf(queued, sendingE2ee, failed)))
        val diskFile = File(dir, MessageOutboxStore.OUTBOX_FILE)
        val tmpFile = File(dir, MessageOutboxStore.OUTBOX_TMP_FILE)
        assertTrue("Data file must exist", diskFile.isFile)
        assertFalse("Atomic rename must leave no .tmp file behind", tmpFile.exists())

        // Verify ciphertext on disk contains zero plaintext leakage.
        val rawDiskText = diskFile.readBytes().toString(Charsets.ISO_8859_1)
        assertFalse(rawDiskText.contains("hello offline world"))
        assertFalse(rawDiskText.contains("top secret e2ee note"))
        assertFalse(rawDiskText.contains("a2V5YjY0"))

        // Cold reload from a fresh store instance: SENDING resets to QUEUED and stale sealedEnvelope is cleared
        // so reconnect re-encrypts at the current MLS epoch while preserving exact nonce & attachments.
        val reloaded = MessageOutboxStore(dir, cipher) { now }.load()
        assertEquals(3, reloaded.size)
        assertEquals(queued, reloaded[0])
        assertEquals(OutgoingState.QUEUED, reloaded[1].state) // SENDING -> QUEUED on cold restart
        assertNull("Cold reload must clear stale epoch ciphertext", reloaded[1].sealedEnvelope)
        assertEquals("n-2", reloaded[1].nonce)
        assertEquals(listOf(sampleAttachment()), reloaded[1].attachments)
        assertEquals(OutgoingState.FAILED, reloaded[2].state)
        assertEquals("readonly", reloaded[2].errorCode)
    }

    @Test
    fun corruptTruncatedOrTamperedFilesRecoverSafelyToEmptyList() {
        val cipher = TestAesGcmCipher()
        val store = MessageOutboxStore(dir, cipher) { 1_700_000_000_000L }
        val file = File(dir, MessageOutboxStore.OUTBOX_FILE)

        // Truncated bytes
        file.writeBytes(byteArrayOf(1, 2, 3))
        assertEquals(emptyList<OutgoingMessage>(), store.load())

        // Random garbage
        file.writeBytes(ByteArray(128) { it.toByte() })
        assertEquals(emptyList<OutgoingMessage>(), store.load())

        // Tampered GCM ciphertext bit-flip
        assertTrue(
            store.save(
                listOf(
                    OutgoingMessage(
                        isDm = true,
                        base = "",
                        target = "u1",
                        text = "valid",
                        nonce = "n-ok",
                        accountId = "acc-1",
                        createdAt = 1_700_000_000_000L,
                    )
                )
            )
        )
        val bytes = file.readBytes()
        bytes[bytes.lastIndex] = (bytes[bytes.lastIndex].toInt() xor 0xFF).toByte()
        file.writeBytes(bytes)
        assertEquals(emptyList<OutgoingMessage>(), store.load())
    }

    @Test
    fun boundedEvictionDropsOldestFailedFirstThenOldestOverallPreservingOrder() {
        val now = 1_700_000_000_000L
        val store = MessageOutboxStore(dir, TestAesGcmCipher()) { now }

        val items = mutableListOf<OutgoingMessage>()
        // 102 QUEUED items + 3 FAILED items = 105 total (5 must be evicted: all 3 FAILED + 2 oldest QUEUED).
        for (i in 1..102) {
            items += OutgoingMessage(
                isDm = true,
                base = "",
                target = "u1",
                text = "queued-$i",
                nonce = "q-$i",
                accountId = "acc-1",
                createdAt = now - (200 - i) * 1_000L,
                state = OutgoingState.QUEUED,
            )
        }
        // Insert 3 FAILED items with newer timestamps than the oldest QUEUED items — FAILED still evicts first!
        for (f in 1..3) {
            items += OutgoingMessage(
                isDm = true,
                base = "",
                target = "u1",
                text = "failed-$f",
                nonce = "f-$f",
                accountId = "acc-1",
                createdAt = now - (10 - f) * 1_000L,
                state = OutgoingState.FAILED,
                errorCode = "timeout",
            )
        }

        assertTrue(store.save(items))
        val loaded = store.load()
        assertEquals(MessageOutboxStore.MAX_OUTBOX_ITEMS, loaded.size)
        val nonces = loaded.map { it.nonce }
        assertFalse("All 3 FAILED entries must be evicted first", nonces.any { it.startsWith("f-") })
        assertFalse("Oldest QUEUED q-1 must be evicted", "q-1" in nonces)
        assertFalse("Second oldest QUEUED q-2 must be evicted", "q-2" in nonces)
        assertEquals("q-3", nonces.first())
        assertEquals("q-102", nonces.last())
    }

    @Test
    fun sevenDayTtlPrunesExpiredEntriesOnSaveAndLoad() {
        var now = 1_700_000_000_000L
        val cipher = TestAesGcmCipher()
        val store = MessageOutboxStore(dir, cipher) { now }

        val expired = OutgoingMessage(
            isDm = true,
            base = "",
            target = "u1",
            text = "too old",
            nonce = "old-1",
            accountId = "acc-1",
            createdAt = now - MessageOutboxStore.MAX_AGE_MS - 1L,
        )
        val fresh = OutgoingMessage(
            isDm = true,
            base = "",
            target = "u1",
            text = "still valid",
            nonce = "fresh-1",
            accountId = "acc-1",
            createdAt = now - 1_000L,
        )

        assertTrue(store.save(listOf(expired, fresh)))
        assertEquals(listOf("fresh-1"), store.load().map { it.nonce })

        // Advance clock past 7 days -> load() prunes fresh-1 as well.
        now += MessageOutboxStore.MAX_AGE_MS + 10_000L
        assertEquals(emptyList<OutgoingMessage>(), store.load())
    }

    @Test
    fun perAccountFilteringAndClearWipeDataAndTmpFiles() {
        val now = 1_700_000_000_000L
        val store = MessageOutboxStore(dir, TestAesGcmCipher()) { now }

        val a = OutgoingMessage(isDm = true, base = "", target = "u1", text = "for A", nonce = "n-a", accountId = "acc-a", createdAt = now)
        val b = OutgoingMessage(isDm = true, base = "", target = "u2", text = "for B", nonce = "n-b", accountId = "acc-b", createdAt = now)
        val preWelcome = OutgoingMessage(isDm = true, base = "", target = "u3", text = "pre", nonce = "n-pre", accountId = "", createdAt = now)

        assertTrue(store.save(listOf(a, b, preWelcome)))
        val loaded = store.load()
        assertEquals(listOf("n-a"), MessageOutboxStore.filterForAccount(loaded, "acc-a").map { it.nonce })
        assertEquals(listOf("n-b"), MessageOutboxStore.filterForAccount(loaded, "acc-b").map { it.nonce })
        assertEquals(emptyList<OutgoingMessage>(), MessageOutboxStore.filterForAccount(loaded, ""))

        // Reconciling for acc-a discards acc-b and stamps blank accountId to acc-a.
        val reconciled = loaded.reconcileForAccount("acc-a")
        assertEquals(listOf("n-a", "n-pre"), reconciled.map { it.nonce })
        assertTrue(reconciled.all { it.accountId == "acc-a" })

        // Create a stray .tmp alongside data file and verify clear() removes both.
        val tmpFile = File(dir, MessageOutboxStore.OUTBOX_TMP_FILE).apply { writeText("stray") }
        val dataFile = File(dir, MessageOutboxStore.OUTBOX_FILE)
        assertTrue(dataFile.exists() && tmpFile.exists())
        store.clear()
        assertFalse(dataFile.exists())
        assertFalse(tmpFile.exists())
    }

    @Test
    fun e2eeFailClosedWritesZeroPlaintextWhenCipherFails() {
        val now = 1_700_000_000_000L
        val store = MessageOutboxStore(dir, FailingCipher()) { now }
        val e2eeMsg = OutgoingMessage(
            isDm = true,
            base = "",
            target = "friend-1",
            text = "ultra secret plaintext",
            files = listOf(sampleOutgoingFile()),
            encrypted = true,
            nonce = "n-secret",
            accountId = "acc-1",
            createdAt = now,
            attachments = listOf(sampleAttachment()),
            sealedEnvelope = sampleEnvelope(),
        )

        assertTrue(e2eeMsg.hasE2eeMaterial)
        assertFalse("save() must fail closed when cipher throws", store.save(listOf(e2eeMsg)))
        assertFalse("Data file must not be created on cipher failure", File(dir, MessageOutboxStore.OUTBOX_FILE).exists())
        assertFalse("Temp file must not remain on cipher failure", File(dir, MessageOutboxStore.OUTBOX_TMP_FILE).exists())
        assertTrue("Directory must contain zero leaked files", dir.listFiles().orEmpty().isEmpty())
    }
}
