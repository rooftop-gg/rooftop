package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.core.crypto.E2eeAttachmentDescriptorDto
import gg.rooftop.Rooftop.core.crypto.E2eeEnvelopeDto
import gg.rooftop.Rooftop.core.model.FileDestination
import gg.rooftop.Rooftop.core.model.FileRef
import gg.rooftop.Rooftop.core.model.JumpStep
import gg.rooftop.Rooftop.core.model.MESSAGE_MAX_LEN
import gg.rooftop.Rooftop.core.model.OutgoingFile
import gg.rooftop.Rooftop.core.model.OutgoingMessage
import gg.rooftop.Rooftop.core.model.OutgoingState
import gg.rooftop.Rooftop.core.model.SendRoute
import gg.rooftop.Rooftop.core.model.enqueueOutgoing
import gg.rooftop.Rooftop.core.model.jumpStep
import gg.rooftop.Rooftop.core.model.markOutgoingFailed
import gg.rooftop.Rooftop.core.model.markOutgoingQueued
import gg.rooftop.Rooftop.core.model.markOutgoingSending
import gg.rooftop.Rooftop.core.model.prepareManualRetry
import gg.rooftop.Rooftop.core.model.pruneDeletedChannels
import gg.rooftop.Rooftop.core.model.queuedForTransport
import gg.rooftop.Rooftop.core.model.revertSendingForTransport
import gg.rooftop.Rooftop.core.model.sendRoute
import gg.rooftop.Rooftop.core.model.settleOutgoing
import gg.rooftop.Rooftop.core.model.shouldTransmitReadySend
import gg.rooftop.Rooftop.core.model.tooLongToSend
import gg.rooftop.Rooftop.ui.i18n.APP_LANGUAGES
import gg.rooftop.Rooftop.ui.i18n.sendFailedReason
import gg.rooftop.Rooftop.ui.i18n.stringsFor
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class SendRouteTest {
    private fun mainCodeRoot(): File =
        listOf(File("src/main/java/gg/rooftop/Rooftop"), File("app/src/main/java/gg/rooftop/Rooftop")).first { it.isDirectory }

    @Test
    fun `before the server tells, everything waits`() {
        for (encrypted in listOf(true, false)) for (keys in listOf(true, false)) {
            assertEquals(SendRoute.HOLD, sendRoute(serverSaid = false, encrypted = encrypted, keysReady = keys))
        }
    }

    @Test
    fun `an encrypted conversation is never written to in clear`() {
        assertEquals(SendRoute.ENCRYPTED, sendRoute(serverSaid = true, encrypted = true, keysReady = true))
        assertEquals(SendRoute.HOLD, sendRoute(serverSaid = true, encrypted = true, keysReady = false))
    }

    @Test
    fun `the others need no keys`() {
        for (keys in listOf(true, false)) {
            assertEquals(SendRoute.CLEAR, sendRoute(serverSaid = true, encrypted = false, keysReady = keys))
        }
    }

    @Test
    fun `a message longer than the server takes stays here`() {
        val most = "a".repeat(MESSAGE_MAX_LEN)
        assertFalse(tooLongToSend(most))
        assertFalse("The spaces around it do not leave", tooLongToSend("  $most\n"))
        assertTrue(tooLongToSend(most + "a"))
        assertTrue("An emoji is two, as on the server", tooLongToSend("😀".repeat(MESSAGE_MAX_LEN / 2) + "a"))
        val root = mainCodeRoot()
        val vm = File(root, "ui/RooftopViewModel.kt").readText()
        for (way in listOf("private fun say(", "fun editChannelMessage(", "fun editDmMessage(")) {
            assertTrue(way, vm.substringAfter(way).substringBefore("\n    }\n").contains("if (tooLong("))
        }
        val chat = File(root, "ui/screens/ChatScreens.kt").readText()
        assertTrue("The words stay in the field", chat.contains("if (!onSend(composerText, replyingTo?.id)) return@IconButton"))
        assertTrue(chat.contains("if (!onEdit(editing.id, composerText)) return@IconButton"))
        assertTrue(File(root, "PushQuickActionReceiver.kt").readText().contains("if (tooLongToSend(replyText)) {"))
    }

    @Test
    fun `offline enqueue flushes on reconnect with exact same nonce and fresh epoch re-encryption`() {
        val staleEnv = E2eeEnvelopeDto(epoch = 3L, sender_device = "dev-1", iv_b64 = "iv", ct_b64 = "ct", sig_b64 = "sig")
        val att = E2eeAttachmentDescriptorDto(
            id = "f-1",
            key_b64 = "k",
            iv_b64 = "i",
            sha256_hex = "h",
            name = "pic.png",
            mime = "image/png",
            size = 100L,
        )
        val msg = OutgoingMessage(
            isDm = true,
            base = "",
            target = "friend-1",
            text = "back soon",
            files = listOf(OutgoingFile(localId = "f-1", uri = "content://f-1", fileName = "pic.png", mimeType = "image/png", sizeBytes = 100L, to = FileDestination(true, "https://rooftop.gg", "friend-1", true), uploaded = FileRef(id = "f-1", type = "image/png", encrypted = true), keys = att)),
            encrypted = true,
            nonce = "nonce-dm-1",
            accountId = "acc-1",
            attachments = listOf(att),
        )

        // 1. Enqueued offline as QUEUED.
        var outbox = emptyList<OutgoingMessage>().enqueueOutgoing(msg)
        assertEquals(OutgoingState.QUEUED, outbox.single().state)
        assertEquals("nonce-dm-1", outbox.single().nonce)

        // 2. Sent -> SENDING, then disconnected before ack -> reverts to QUEUED clearing stale ciphertext while keeping nonce & attachments.
        outbox = outbox.markOutgoingSending("nonce-dm-1", sealedEnvelope = staleEnv)
        assertEquals(OutgoingState.SENDING, outbox.single().state)

        outbox = outbox.revertSendingForTransport(isDm = true)
        assertEquals(OutgoingState.QUEUED, outbox.single().state)
        assertNull("Disconnect must clear stale epoch ciphertext so reconnect re-encrypts at current epoch", outbox.single().sealedEnvelope)
        assertEquals("nonce-dm-1", outbox.single().nonce)
        assertEquals(listOf(att), outbox.single().attachments)

        // 3. Reconnect Welcome flushes QUEUED items with exact same nonce for current account only.
        val toFlush = outbox.queuedForTransport(isDm = true, accountId = "acc-1")
        assertEquals(listOf("nonce-dm-1"), toFlush.map { it.nonce })
        outbox = outbox.markOutgoingSending("nonce-dm-1")

        // 4. Server echo settles outbox entry.
        outbox = outbox.settleOutgoing("nonce-dm-1")
        assertTrue(outbox.isEmpty())
    }

    @Test
    fun `server switch A to B to A preserves server A outbox and marks lost channels FAILED forbidden`() {
        val baseA = "https://alpha.rooftop.gg"
        val baseB = "https://beta.rooftop.gg"
        val msgA = OutgoingMessage(isDm = false, base = baseA, target = "ch-a", text = "on A", nonce = "n-a", accountId = "acc-1")
        val msgB = OutgoingMessage(isDm = false, base = baseB, target = "ch-b", text = "on B", nonce = "n-b", accountId = "acc-1")
        val msgBDeleted = OutgoingMessage(isDm = false, base = baseB, target = "ch-gone", text = "keep my words", nonce = "n-gone", accountId = "acc-1")

        var outbox = listOf(msgA, msgB, msgBDeleted).markOutgoingSending("n-a")

        // Switch from A -> B: A's in-flight message reverts to QUEUED and is NEVER cleared.
        outbox = outbox.revertSendingForTransport(isDm = false, serverBase = baseA)
        assertEquals(OutgoingState.QUEUED, outbox.first { it.nonce == "n-a" }.state)

        // Server B Welcome marks inaccessible/deleted channel on B as FAILED("forbidden") without losing user text!
        outbox = outbox.pruneDeletedChannels(serverBase = baseB, validChannelIds = setOf("ch-b"))
        assertEquals(listOf("n-a", "n-b", "n-gone"), outbox.map { it.nonce })
        val gone = outbox.first { it.nonce == "n-gone" }
        assertEquals(OutgoingState.FAILED, gone.state)
        assertEquals("forbidden", gone.errorCode)
        assertEquals("keep my words", gone.text)
        assertEquals(listOf("n-b"), outbox.queuedForTransport(isDm = false, serverBase = baseB, accountId = "acc-1").map { it.nonce })

        // Settle B, then switch back to A -> A's outbox item is still queued and ready to flush.
        outbox = outbox.settleOutgoing("n-b")
        assertEquals(listOf("n-a"), outbox.queuedForTransport(isDm = false, serverBase = baseA, accountId = "acc-1").map { it.nonce })
    }

    @Test
    fun `server refusal clears stale ciphertext and manual retry reuses exact same nonce`() {
        val staleEnv = E2eeEnvelopeDto(epoch = 9L, sender_device = "dev-1", iv_b64 = "iv9", ct_b64 = "ct9", sig_b64 = "sig9")
        val base = "https://hub.rooftop.gg"
        val msg = OutgoingMessage(isDm = false, base = base, target = "general", text = "retry me", encrypted = true, nonce = "n-retry", accountId = "acc-1")

        var outbox = emptyList<OutgoingMessage>()
            .enqueueOutgoing(msg)
            .markOutgoingSending("n-retry", sealedEnvelope = staleEnv)
            .markOutgoingFailed("n-retry", "bad")

        assertEquals(OutgoingState.FAILED, outbox.single().state)
        assertEquals("bad", outbox.single().errorCode)
        assertNull("Refusal must clear rejected ciphertext", outbox.single().sealedEnvelope)

        // Disconnect / Reconnect MUST NOT auto-retry FAILED messages!
        outbox = outbox.revertSendingForTransport(isDm = false, serverBase = base)
        assertEquals(OutgoingState.FAILED, outbox.single().state)
        assertTrue(outbox.queuedForTransport(isDm = false, serverBase = base, accountId = "acc-1").isEmpty())

        // Manual retry resets to QUEUED with null errorCode, null stale ciphertext, and exact same nonce.
        outbox = outbox.prepareManualRetry("n-retry")
        assertEquals(OutgoingState.QUEUED, outbox.single().state)
        assertNull(outbox.single().errorCode)
        assertNull(outbox.single().sealedEnvelope)
        assertEquals("n-retry", outbox.single().nonce)
        assertEquals(listOf("n-retry"), outbox.queuedForTransport(isDm = false, serverBase = base, accountId = "acc-1").map { it.nonce })

        // Re-queueing after socket failure clears cached ciphertext too.
        outbox = outbox.markOutgoingSending("n-retry", sealedEnvelope = staleEnv).markOutgoingQueued("n-retry")
        assertNull(outbox.single().sealedEnvelope)
        assertEquals("n-retry", outbox.single().nonce)
    }

    @Test
    fun `cancelled encrypted message is blocked from late ready_send transmission`() {
        val msg = OutgoingMessage(isDm = true, base = "", target = "u1", text = "secret", encrypted = true, nonce = "n-cancel", accountId = "acc-1")
        val trackedOutbox = listOf(msg)
        val cancelled = mutableSetOf<String>()

        // Tracked and not cancelled -> allowed to transmit.
        assertTrue(shouldTransmitReadySend("n-cancel", trackedOutbox, cancelled))

        // Watchdog timed out & removed from `encrypting`, then user deleted it -> cancelled + removed from outbox.
        cancelled.add("n-cancel")
        val afterDelete = trackedOutbox.settleOutgoing("n-cancel")
        assertFalse("Deleted message must never transmit on late ready_send", shouldTransmitReadySend("n-cancel", afterDelete, cancelled))
        assertFalse("Cancelled nonce must be blocked even before state update finishes", shouldTransmitReadySend("n-cancel", trackedOutbox, cancelled))
        assertFalse("Untracked nonce must be blocked even if cancelled set was cleared", shouldTransmitReadySend("n-cancel", afterDelete, emptySet()))
        assertFalse("Null nonce must never transmit", shouldTransmitReadySend(null, trackedOutbox, emptySet()))

        // Static guard: ViewModel unconditionally records cancellation and gates both E2EE outcome handlers.
        val vm = File(mainCodeRoot(), "ui/RooftopViewModel.kt").readText()
        val delBody = vm.substringAfter("fun deleteOutgoingMessage(").substringBefore("\n    }\n")
        assertTrue("deleteOutgoingMessage must always record cancelledOutboxNonces.add(nonce)", delBody.contains("cancelledOutboxNonces.add(nonce)"))
        val homeApply = vm.substringAfter("private fun applyHomeE2eeOutcome(").substringBefore("private fun tellKtAlert(")
        val placeApply = vm.substringAfter("private fun applyPlaceE2eeOutcome(").substringBefore("private fun decryptDirectNote(")
        assertTrue("applyHomeE2eeOutcome must gate ready_sends with shouldTransmitReadySend", homeApply.contains("shouldTransmitReadySend("))
        assertTrue("applyPlaceE2eeOutcome must gate ready_sends with shouldTransmitReadySend", placeApply.contains("shouldTransmitReadySend("))
        assertFalse("ViewModel must not resend cached preSealed envelopes across epochs", vm.contains("val preSealed = message.sealedEnvelope"))
    }

    @Test
    fun `notification quick replies route through persistent outbox and server switch never fails waiting encrypted rooms`() {
        val vm = File(mainCodeRoot(), "ui/RooftopViewModel.kt").readText()
        assertFalse("Fire-and-forget deliverImmediate must be removed", vm.contains("private fun deliverImmediate("))
        val quickReply = vm.substringAfter("fun sendQuickReplyFromNotification(").substringBefore("\n    }\n")
        assertTrue("Quick reply must persist via enqueueAndAttempt", quickReply.contains("enqueueAndAttempt(reply)"))
        val initPlace = vm.substringAfter("private fun initPlaceE2ee(").substringBefore("private fun refreshE2eeVaultSnapshot(")
        assertTrue("Server switch must revert waiting encrypted messages to QUEUED via revertEncryptingForPlaceSwitch", initPlace.contains("revertEncryptingForPlaceSwitch()"))
        assertFalse("Server switch must not mark waiting encrypted messages FAILED", initPlace.contains("encryptionGaveUp("))
    }

    @Test
    fun `queuedForTransport filters strictly by accountId`() {
        val base = "https://hub.rooftop.gg"
        val acc1Msg = OutgoingMessage(isDm = false, base = base, target = "gen", text = "a1", nonce = "n-1", accountId = "acc-1")
        val acc2Msg = OutgoingMessage(isDm = false, base = base, target = "gen", text = "a2", nonce = "n-2", accountId = "acc-2")
        val preWelcomeMsg = OutgoingMessage(isDm = false, base = base, target = "gen", text = "pre", nonce = "n-pre", accountId = "")
        val all = listOf(acc1Msg, acc2Msg, preWelcomeMsg)

        assertEquals(listOf("n-1"), all.queuedForTransport(isDm = false, serverBase = base, accountId = "acc-1").map { it.nonce })
        assertEquals(listOf("n-2"), all.queuedForTransport(isDm = false, serverBase = base, accountId = "acc-2").map { it.nonce })
        // Before HomeEvent.Welcome confirms meAccountId (blank), never flush persisted account-bound entries!
        assertEquals(listOf("n-pre"), all.queuedForTransport(isDm = false, serverBase = base, accountId = "").map { it.nonce })
    }

    @Test
    fun `jumpStep offsets target index by pending optimistic row count`() {
        val newestFirst = listOf(30L, 20L, 10L)
        assertEquals(JumpStep.At(1), jumpStep(newestFirst, 20L, hasMore = true, pendingCount = 0))
        assertEquals(JumpStep.At(3), jumpStep(newestFirst, 20L, hasMore = true, pendingCount = 2))
        assertEquals(JumpStep.At(4), jumpStep(newestFirst, 10L, hasMore = false, pendingCount = 2))
        assertEquals(JumpStep.LoadOlder, jumpStep(newestFirst, 5L, hasMore = true, pendingCount = 2))
        assertEquals(JumpStep.Gone, jumpStep(newestFirst, 15L, hasMore = true, pendingCount = 2))
    }

    @Test
    fun `outbox status and distinct error strings exist in every supported language`() {
        val codes = listOf("timeout", "readonly", "paused", "slow_down", "slow", "e2ee_required", "forbidden", "friends", "unknown")
        for (lang in APP_LANGUAGES) {
            val s = stringsFor(lang.code)
            assertTrue("sending blank for ${lang.code}", s.sending.isNotBlank())
            assertTrue("waitingToSend blank for ${lang.code}", s.waitingToSend.isNotBlank())
            for (code in codes) {
                assertTrue("sendFailedReason($code) blank for ${lang.code}", s.sendFailedReason(code).isNotBlank())
            }
            assertEquals("slow_down and slow must share rate-limit text in ${lang.code}", s.sendFailedReason("slow_down"), s.sendFailedReason("slow"))
            assertNotEquals("paused must be distinct from slow_down in ${lang.code}", s.sendFailedReason("paused"), s.sendFailedReason("slow_down"))
            assertNotEquals("e2ee_required must be distinct from generic failure in ${lang.code}", s.sendFailedReason("e2ee_required"), s.sendFailedReason("unknown"))
        }
    }

    /** Its places came once it was open: it kept its top, and the button to send was off the screen. */
    @Test
    fun aSheetThatGrowsComesUpWithItsEnd() {
        val main = listOf("src/main", "app/src/main").map { java.io.File("$it/java/gg/rooftop/Rooftop") }.first { it.isDirectory }
        val sheet = java.io.File(main, "ui/components/SheetPieces.kt").readText()
        assertTrue(sheet.contains("LaunchedEffect(height) { if (state.targetValue == SheetValue.Expanded) state.show() }"))
        assertTrue(sheet.contains(".onSizeChanged { height = it.height }"))
        assertTrue(java.io.File(main, "ui/screens/SendToSheet.kt").readText().contains("Sheet(words.sendTo,"))
    }
}
