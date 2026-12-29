package gg.rooftop.Rooftop

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * Guards Android push notification sounds and NotificationChannel stability.
 * Prevents two root-cause regressions:
 * 1) Shipping stale/harsh audio instead of Rooftop's canonical Neutral notification pack.
 * 2) Persisting numeric `R.raw.*` IDs inside Android NotificationChannel records, which shift
 *    across APK releases and make upgraded phones play unrelated raw soundbox clips or OEM beeps.
 */
class PushNotificationSoundTest {

    private fun repoRoot(): File {
        val candidates = listOf(File(".."), File("../.."), File("../../.."), File("."))
        return candidates.firstOrNull { File(it, "clients/web/runtime/sounds/neutral/message.mp3").isFile }
            ?: error("Could not locate repo root from ${File(".").absolutePath}")
    }

    private fun mainSrcRoot(): File {
        val candidates = listOf(File("src/main"), File("app/src/main"))
        return candidates.firstOrNull { it.isDirectory }
            ?: error("Could not locate android src/main from ${File(".").absolutePath}")
    }

    @Test
    fun bundledNotificationSoundsMatchCanonicalNeutralPackAndObsoleteOggIsGone() {
        val repo = repoRoot()
        val rawDir = File(mainSrcRoot(), "res/raw")

        assertFalse(
            "Obsolete Dec-2026 blip res/raw/message.ogg must stay deleted",
            File(rawDir, "message.ogg").exists(),
        )

        val expectedMsg = File(repo, "clients/web/runtime/sounds/neutral/message.mp3").readBytes()
        val actualMsg = File(rawDir, "notify_message.mp3").readBytes()
        assertArrayEquals("notify_message.mp3 must be byte-identical to neutral/message.mp3", expectedMsg, actualMsg)

        val expectedMention = File(repo, "clients/web/runtime/sounds/neutral/mention.mp3").readBytes()
        val actualMention = File(rawDir, "notify_mention.mp3").readBytes()
        assertArrayEquals("notify_mention.mp3 must be byte-identical to neutral/mention.mp3", expectedMention, actualMention)
    }

    @Test
    fun pushServiceUsesBumpedChannelIdsDeletesLegacyChannelsAndUsesNameBasedRawUris() {
        assertNotEquals(
            "Message channel ID must be bumped past legacy 'messages' so upgraded phones pick up the new sound",
            PushService.LEGACY_CHANNEL_MESSAGES,
            PushService.CHANNEL_MESSAGES,
        )
        assertNotEquals(
            "Mention channel ID must be bumped past legacy 'mentions' so upgraded phones pick up the new sound",
            PushService.LEGACY_CHANNEL_MENTIONS,
            PushService.CHANNEL_MENTIONS,
        )
        assertEquals("notify_message", PushService.SOUND_MESSAGE_RAW_NAME)
        assertEquals("notify_mention", PushService.SOUND_MENTION_RAW_NAME)

        val pushSrc = File(mainSrcRoot(), "java/gg/rooftop/Rooftop/PushService.java").readText()
        assertFalse(
            "PushService must NEVER build notification sound URIs with numeric R.raw.* IDs (they shift across APK builds)",
            Regex("""\bR\.raw\.[a-zA-Z0-9_]+""").containsMatchIn(pushSrc),
        )
        assertTrue(
            "PushService must build name-based /raw/<name> resource URIs",
            pushSrc.contains("\"/raw/\" + rawName"),
        )
        assertTrue(
            "PushService must read legacy channel settings before deleting it",
            pushSrc.contains("sysManager.getNotificationChannel(legacyId)") &&
                pushSrc.contains("legacy.getImportance()") &&
                pushSrc.contains("deleteNotificationChannel(legacyId)"),
        )
        assertTrue(
            "PushService must preserve user silence or custom sounds while upgrading old app raw sounds",
            pushSrc.contains("resolveMigratedSoundUri("),
        )

        val appSrc = File(mainSrcRoot(), "java/gg/rooftop/Rooftop/RooftopApplication.kt").readText()
        assertTrue(
            "RooftopApplication.onCreate must run PushService.ensureChannels(this) so upgrades migrate channels immediately",
            appSrc.contains("PushService.ensureChannels(this)"),
        )
    }

    @Test
    fun migrationPreservesSilencedAndCustomUserSoundsWhileUpgradingBrokenAppRawIds() {
        val pkg = "gg.rooftop.Rooftop"
        val target = "android.resource://$pkg/raw/notify_message"

        // User explicitly silenced the legacy channel -> must stay silent (null)
        assertEquals(null, PushService.resolveMigratedSoundUri(null, pkg, target))

        // User chose a custom OEM / system ringtone -> must stay intact
        val oem = "content://media/internal/audio/media/42"
        assertEquals(oem, PushService.resolveMigratedSoundUri(oem, pkg, target))

        // Legacy channel carried old numeric R.raw.message ID -> upgraded to canonical /raw/notify_message
        assertEquals(
            target,
            PushService.resolveMigratedSoundUri("android.resource://$pkg/2131886092", pkg, target),
        )
    }
}
