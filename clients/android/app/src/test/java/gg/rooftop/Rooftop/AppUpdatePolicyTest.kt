package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.core.model.AppUpdatePolicy
import gg.rooftop.Rooftop.core.model.PlayUpdateSnapshot
import gg.rooftop.Rooftop.core.model.RemoteAndroidVersion
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AppUpdatePolicyTest {
    private val t0 = 1_798_700_000_000L

    private fun playAvailable(stalenessDays: Int? = 2, downloaded: Boolean = false) = PlayUpdateSnapshot(
        available = true,
        downloaded = downloaded,
        stalenessDays = stalenessDays,
        availableVersionCode = 4948,
        flexibleAllowed = true,
        immediateAllowed = true,
    )

    @Test
    fun recentPlayUpdateWaitsGracePeriodButWarnsInFeedbackImmediately() {
        val d = AppUpdatePolicy.evaluate(
            currentVersion = 3875,
            isPlayInstall = true,
            play = playAvailable(stalenessDays = 0),
            remote = RemoteAndroidVersion(latest = 3948, minSupported = 0),
            nowMs = t0,
            isInVoiceOrCall = false,
            lastDismissedAtMs = 0L,
            firstSeenAvailableVersion = 3948,
            firstSeenAvailableAtMs = t0,
        )
        assertTrue(d.hasUpdate)
        assertFalse("Must wait 24 h for Play auto-update", d.showSoftBanner)
        assertFalse(d.requiresImmediateUpdate)
        assertTrue("Feedback must warn immediately on outdated builds", d.showFeedbackHint)
        assertEquals(3948, d.latestVersion)
    }

    @Test
    fun stalePlayUpdateShowsSoftBannerAfterGracePeriod() {
        val d = AppUpdatePolicy.evaluate(
            currentVersion = 3875,
            isPlayInstall = true,
            play = playAvailable(stalenessDays = AppUpdatePolicy.GRACE_PERIOD_DAYS),
            remote = RemoteAndroidVersion(latest = 3948, minSupported = 0),
            nowMs = t0,
            isInVoiceOrCall = false,
            lastDismissedAtMs = 0L,
            firstSeenAvailableVersion = 0,
            firstSeenAvailableAtMs = 0L,
        )
        assertTrue(d.showSoftBanner)
        assertTrue(d.showFeedbackHint)
        assertFalse(d.requiresImmediateUpdate)
    }

    @Test
    fun rapidReleasesNeverResetOutdatedGraceTimer() {
        // User on 3903 first saw 3948 30 hours ago; Play just published 3984 with stalenessDays=0.
        val d = AppUpdatePolicy.evaluate(
            currentVersion = 3903,
            isPlayInstall = true,
            play = playAvailable(stalenessDays = 0),
            remote = RemoteAndroidVersion(latest = 3984, minSupported = 0),
            nowMs = t0,
            isInVoiceOrCall = false,
            lastDismissedAtMs = 0L,
            firstSeenAvailableVersion = 3948,
            firstSeenAvailableAtMs = t0 - (30L * 3600L * 1000L),
        )
        assertTrue("Rapid releases must not starve outdated installs from seeing the update banner", d.showSoftBanner)
    }

    @Test
    fun dismissedBannerEnforcesCooldownWhileFeedbackStaysActive() {
        val recentDismiss = AppUpdatePolicy.evaluate(
            currentVersion = 3875,
            isPlayInstall = true,
            play = playAvailable(stalenessDays = 9),
            remote = RemoteAndroidVersion(latest = 3960, minSupported = 0),
            nowMs = t0,
            isInVoiceOrCall = false,
            lastDismissedAtMs = t0 - (2L * 24L * 3600L * 1000L),
            firstSeenAvailableVersion = 0,
            firstSeenAvailableAtMs = 0L,
        )
        assertFalse(recentDismiss.showSoftBanner)
        assertTrue(recentDismiss.showFeedbackHint)

        val expiredDismiss = AppUpdatePolicy.evaluate(
            currentVersion = 3875,
            isPlayInstall = true,
            play = playAvailable(stalenessDays = 20),
            remote = RemoteAndroidVersion(latest = 3960, minSupported = 0),
            nowMs = t0,
            isInVoiceOrCall = false,
            lastDismissedAtMs = t0 - AppUpdatePolicy.DISMISS_COOLDOWN_MS - 1L,
            firstSeenAvailableVersion = 0,
            firstSeenAvailableAtMs = 0L,
        )
        assertTrue(expiredDismiss.showSoftBanner)
    }

    @Test
    fun activeVoiceCallSuppressesSoftBannerDownloadedRestartAndImmediateGate() {
        val inCall = AppUpdatePolicy.evaluate(
            currentVersion = 3875,
            isPlayInstall = true,
            play = playAvailable(stalenessDays = 10, downloaded = true),
            remote = RemoteAndroidVersion(latest = 3948, minSupported = 3900),
            nowMs = t0,
            isInVoiceOrCall = true,
            lastDismissedAtMs = 0L,
            firstSeenAvailableVersion = 0,
            firstSeenAvailableAtMs = 0L,
        )
        assertFalse(inCall.showSoftBanner)
        assertFalse(inCall.downloadedReady)
        assertFalse(inCall.requiresImmediateUpdate)

        val outOfCall = AppUpdatePolicy.evaluate(
            currentVersion = 3875,
            isPlayInstall = true,
            play = playAvailable(stalenessDays = 10, downloaded = true),
            remote = RemoteAndroidVersion(latest = 3948, minSupported = 3900),
            nowMs = t0,
            isInVoiceOrCall = false,
            lastDismissedAtMs = 0L,
            firstSeenAvailableVersion = 0,
            firstSeenAvailableAtMs = 0L,
        )
        assertTrue(outOfCall.downloadedReady)
        assertTrue(outOfCall.requiresImmediateUpdate)
        assertFalse(outOfCall.showSoftBanner)
    }

    @Test
    fun nonPlaySideloadAndPlayPhasedRolloutNeverShowFalsePrompts() {
        val sideloaded = AppUpdatePolicy.evaluate(
            currentVersion = 3875,
            isPlayInstall = false,
            play = playAvailable(stalenessDays = 10),
            remote = RemoteAndroidVersion(latest = 3948, minSupported = 3900),
            nowMs = t0,
            isInVoiceOrCall = false,
            lastDismissedAtMs = 0L,
            firstSeenAvailableVersion = 0,
            firstSeenAvailableAtMs = 0L,
        )
        assertFalse(sideloaded.hasUpdate)
        assertFalse(sideloaded.showSoftBanner)
        assertFalse(sideloaded.requiresImmediateUpdate)
        assertFalse(sideloaded.showFeedbackHint)

        val phasedRolloutNotYetReached = AppUpdatePolicy.evaluate(
            currentVersion = 3875,
            isPlayInstall = true,
            play = PlayUpdateSnapshot(
                available = false,
                downloaded = false,
                stalenessDays = null,
                availableVersionCode = 4875,
                flexibleAllowed = false,
                immediateAllowed = false,
            ),
            remote = RemoteAndroidVersion(latest = 3948, minSupported = 3900),
            nowMs = t0,
            isInVoiceOrCall = false,
            lastDismissedAtMs = 0L,
            firstSeenAvailableVersion = 3948,
            firstSeenAvailableAtMs = t0 - AppUpdatePolicy.GRACE_PERIOD_MS - 1L,
        )
        assertFalse("Play saying UPDATE_NOT_AVAILABLE must suppress prompts during phased rollout", phasedRolloutNotYetReached.hasUpdate)
        assertFalse(phasedRolloutNotYetReached.showSoftBanner)
        assertFalse(phasedRolloutNotYetReached.requiresImmediateUpdate)
        assertFalse(phasedRolloutNotYetReached.showFeedbackHint)
    }

    @Test
    fun nullPlayStalenessFallsBackToFirstSeenTimestamp() {
        val fresh = AppUpdatePolicy.evaluate(
            currentVersion = 3875,
            isPlayInstall = true,
            play = playAvailable(stalenessDays = null),
            remote = RemoteAndroidVersion(latest = 3948, minSupported = 0),
            nowMs = t0,
            isInVoiceOrCall = false,
            lastDismissedAtMs = 0L,
            firstSeenAvailableVersion = 3948,
            firstSeenAvailableAtMs = t0 - (12L * 3600L * 1000L),
        )
        assertFalse(fresh.showSoftBanner)

        val aged = AppUpdatePolicy.evaluate(
            currentVersion = 3875,
            isPlayInstall = true,
            play = playAvailable(stalenessDays = null),
            remote = RemoteAndroidVersion(latest = 3948, minSupported = 0),
            nowMs = t0,
            isInVoiceOrCall = false,
            lastDismissedAtMs = 0L,
            firstSeenAvailableVersion = 3948,
            firstSeenAvailableAtMs = t0 - AppUpdatePolicy.GRACE_PERIOD_MS - 1L,
        )
        assertTrue(aged.showSoftBanner)
    }

    @Test
    fun payloadParserClampsInvalidFloorAndFailsOpen() {
        val ok = AppUpdatePolicy.parseAndroidVersionPayload(
            """{"ios":{"latest":3948,"minSupported":0},"android":{"latest":3950,"releasedAt":null,"minSupported":3900}}"""
        )
        assertEquals(RemoteAndroidVersion(latest = 3950, minSupported = 3900), ok)

        val clamped = AppUpdatePolicy.parseAndroidVersionPayload(
            """{"android":{"latest":3950,"minSupported":4200}}"""
        )
        assertEquals(RemoteAndroidVersion(latest = 3950, minSupported = 0), clamped)

        assertNull(AppUpdatePolicy.parseAndroidVersionPayload("""{"android":null}"""))
        assertNull(AppUpdatePolicy.parseAndroidVersionPayload("not json"))
    }
}
