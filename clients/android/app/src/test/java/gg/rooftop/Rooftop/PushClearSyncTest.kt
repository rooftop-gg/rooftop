package gg.rooftop.Rooftop

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.nio.charset.StandardCharsets
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * Regression guardrails for cross-device read-state synchronization:
 * - Silent FCM `data.x` clear payloads decrypt with AES-256-GCM and return the exact cleared keys.
 * - Wrong keys or malformed payloads fail closed (empty list, never throw, never post a fallback alert).
 * - Clear keys route cleanly to DM, room/mention, and whole-server cancel helpers.
 * - Reconnect (`HomeEvent.Welcome`), own-reply echoes, and warm pooled sockets reconcile notifications.
 */
class PushClearSyncTest {

    private fun seal(key: ByteArray, json: String): ByteArray {
        val nonce = ByteArray(12)
        SecureRandom().nextBytes(nonce)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, nonce))
        val ciphertextWithTag = cipher.doFinal(json.toByteArray(StandardCharsets.UTF_8))
        return nonce + ciphertextWithTag
    }

    @Test
    fun decryptClearPayloadBytesOpensValidBoxAndFailsClosedOnBadKeyOrGarbage() {
        val key = ByteArray(32) { (it + 1).toByte() }
        val wrongKey = ByteArray(32) { (it + 9).toByte() }
        val sealed = seal(
            key,
            """{"clear":["dm:ada-id","room:ch-1:https://hub.rooftop.gg","tag:ch-1:https://hub.rooftop.gg","space:https://hub.rooftop.gg"]}""",
        )

        val keys = PushService.decryptClearPayloadBytes(key, sealed)
        assertEquals(
            listOf(
                "dm:ada-id",
                "room:ch-1:https://hub.rooftop.gg",
                "tag:ch-1:https://hub.rooftop.gg",
                "space:https://hub.rooftop.gg",
            ),
            keys,
        )

        assertTrue("wrong key must return empty list silently", PushService.decryptClearPayloadBytes(wrongKey, sealed).isEmpty())
        assertTrue("truncated payload must return empty list silently", PushService.decryptClearPayloadBytes(key, ByteArray(10)).isEmpty())
        assertTrue("null payload must return empty list silently", PushService.decryptClearPayloadBytes(key, null).isEmpty())
    }

    @Test
    fun parseClearKeyRoutesDmRoomTagAndSpaceKeys() {
        assertArrayEquals(arrayOf("dm", "ada-id", ""), PushService.parseClearKey("dm:ada-id"))
        assertArrayEquals(
            arrayOf("room", "ch-42", "https://hub.rooftop.gg"),
            PushService.parseClearKey("room:ch-42:https://hub.rooftop.gg/"),
        )
        assertArrayEquals(
            arrayOf("room", "ch-42", "https://hub.rooftop.gg"),
            PushService.parseClearKey("tag:ch-42:https://hub.rooftop.gg"),
        )
        assertArrayEquals(
            arrayOf("space", "", "https://squad.rooftop.gg"),
            PushService.parseClearKey("space:https://squad.rooftop.gg/"),
        )
        assertNull(PushService.parseClearKey("unknown:foo"))
        assertNull(PushService.parseClearKey(""))
    }

    @Test
    fun viewModelReconcilesNotificationsOnWelcomeOwnEchoAndWarmSockets() {
        val candidates = listOf(File("src/main"), File("app/src/main"))
        val mainRoot = candidates.firstOrNull { it.isDirectory }
            ?: error("Could not locate android src/main")
        val vmSrc = File(mainRoot, "java/gg/rooftop/Rooftop/ui/RooftopViewModel.kt").readText()
        val pushSrc = File(mainRoot, "java/gg/rooftop/Rooftop/PushService.java").readText()

        assertTrue(
            "PushService.onMessageReceived must handle silent data.x clear pushes before data.c",
            pushSrc.indexOf("getData().get(\"x\")") in 0 until pushSrc.indexOf("getData().get(\"c\")"),
        )
        assertTrue(
            "HomeEvent.Welcome must clear notifications for read friends, groups, and spaces after waking from park",
            vmSrc.contains("for (f in evt.friends)") &&
                vmSrc.contains("if (f.unread == 0) PushService.cancelRead(appCtx, f.id)") &&
                vmSrc.contains("if (sp.unread == 0 && sp.mentions == 0)"),
        )
        assertTrue(
            "Warm pooled PlaceEvent.Reads / ReadUpdated must cancel notifications for cleared rooms",
            vmSrc.contains("reconcileWarmSpaceBadge(evt.serverBase)") &&
                vmSrc.contains("PushService.cancelForRoom(appCtx, r.channel, evt.serverBase)"),
        )

        // Regression guard: dynamic conversation shortcuts must NEVER copy EXTRA_INTERNAL_TOKEN into system ShortcutManager,
        // and backup/extraction rules must exclude rooftop.internal_intent.xml.
        val shortcutFn = pushSrc.substringAfter("private String publishConversationShortcut(")
            .substringBefore("static void postGroupSummaryIfNeeded(")
        assertTrue(
            "publishConversationShortcut must construct a clean Intent without cloning openIntent or EXTRA_INTERNAL_TOKEN",
            !shortcutFn.contains("new Intent(openIntent)") && !shortcutFn.contains("EXTRA_INTERNAL_TOKEN"),
        )
        val backupXml = File(mainRoot, "res/xml/backup_rules.xml").readText()
        val extractXml = File(mainRoot, "res/xml/data_extraction_rules.xml").readText()
        assertTrue(backupXml.contains("rooftop.internal_intent.xml"))
        assertTrue(extractXml.contains("rooftop.internal_intent.xml"))
    }
}
