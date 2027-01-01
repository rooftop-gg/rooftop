package gg.rooftop.Rooftop.core.model

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

/** Live Android store metadata served by `rooftop.gg/version.json?v=2`. */
data class RemoteAndroidVersion(
    val latest: Int,
    val minSupported: Int,
)

/** Snapshot queried directly from Google Play Core In-App Updates (`AppUpdateManager`). */
data class PlayUpdateSnapshot(
    val available: Boolean,
    val downloaded: Boolean,
    val stalenessDays: Int?,
    val availableVersionCode: Int,
    val flexibleAllowed: Boolean,
    val immediateAllowed: Boolean,
)

/** Evaluated update UI state for Android at a point in time. */
data class AppUpdateDecision(
    val hasUpdate: Boolean = false,
    val downloadedReady: Boolean = false,
    val showSoftBanner: Boolean = false,
    val requiresImmediateUpdate: Boolean = false,
    val showFeedbackHint: Boolean = false,
    val latestVersion: Int = 0,
)

/**
 * SOTA 2026 Android update policy:
 * - Trust Google Play's per-device availability (never prompt during phased rollout lag).
 * - Let Play auto-update run silently for 24 h, tracked from the first moment this install became outdated
 *   (never reset the clock when newer releases ship back-to-back).
 * - Respect a 3-day cooldown after banner dismissal to avoid banner fatigue while closing version drift.
 * - Never show banners, restart to apply, or launch an immediate update while in a voice call or ringing.
 * - Never prompt sideloaded or debug builds.
 * - Show an immediate non-blocking hint inside Feedback when Play confirms a newer version is available.
 * - Fail open on network/JSON errors; never allow `minSupported > latest`.
 */
object AppUpdatePolicy {
    const val GRACE_PERIOD_DAYS = 1
    const val GRACE_PERIOD_MS = 24L * 3600L * 1000L
    const val DISMISS_COOLDOWN_MS = 3L * 24L * 3600L * 1000L
    const val CHECK_INTERVAL_MS = 6L * 3600L * 1000L
    const val FEEDBACK_CHECK_INTERVAL_MS = 15L * 60L * 1000L

    private val json = Json { ignoreUnknownKeys = true }

    fun parseVersionInteger(raw: String): Int {
        val head = raw.trim().substringBefore('.')
        val n = head.toIntOrNull() ?: return 0
        return if (n > 0) n else 0
    }

    fun parseAndroidVersionPayload(body: String): RemoteAndroidVersion? {
        return runCatching {
            val root = json.parseToJsonElement(body).jsonObject
            val android = root["android"]?.jsonObject ?: return null
            val latest = android["latest"]?.jsonPrimitive?.intOrNull ?: return null
            if (latest <= 0) return null
            val rawMin = android["minSupported"]?.jsonPrimitive?.intOrNull ?: 0
            val safeMin = if (rawMin in 1..latest) rawMin else 0
            RemoteAndroidVersion(latest = latest, minSupported = safeMin)
        }.getOrNull()
    }

    fun evaluate(
        currentVersion: Int,
        isPlayInstall: Boolean,
        play: PlayUpdateSnapshot?,
        remote: RemoteAndroidVersion?,
        nowMs: Long,
        isInVoiceOrCall: Boolean,
        lastDismissedAtMs: Long,
        firstSeenAvailableVersion: Int,
        firstSeenAvailableAtMs: Long,
    ): AppUpdateDecision {
        if (!isPlayInstall || currentVersion <= 0) return AppUpdateDecision()

        val downloadedReady = (play?.downloaded == true) && !isInVoiceOrCall
        val remoteNewer = remote != null && remote.latest > currentVersion
        // When Google Play answers directly, treat Play's per-device/cohort availability as authoritative
        // so we never show an update prompt while phased rollout hasn't reached this device yet.
        val storeDownloadable = when {
            play != null -> play.available || play.downloaded
            else -> remoteNewer
        }

        val derivedPlayVersion = if (play != null && play.availableVersionCode > 1000) {
            play.availableVersionCode - 1000
        } else 0
        val latestVersion = maxOf(
            remote?.latest ?: 0,
            if (derivedPlayVersion > currentVersion) derivedPlayVersion else 0,
        )

        val safeMin = if (remote != null && remote.minSupported in 1..remote.latest) remote.minSupported else 0
        val isEmergency = safeMin > 0 && currentVersion < safeMin && storeDownloadable
        val requiresImmediateUpdate = isEmergency && !isInVoiceOrCall

        val playGraceElapsed = play?.stalenessDays != null && play.stalenessDays >= GRACE_PERIOD_DAYS
        val firstSeenGraceElapsed = firstSeenAvailableAtMs > 0L &&
            (firstSeenAvailableVersion > currentVersion || play?.available == true) &&
            (nowMs - firstSeenAvailableAtMs) >= GRACE_PERIOD_MS
        val graceElapsed = playGraceElapsed || firstSeenGraceElapsed

        val cooldownElapsed = lastDismissedAtMs <= 0L || (nowMs - lastDismissedAtMs) >= DISMISS_COOLDOWN_MS

        val showSoftBanner = storeDownloadable &&
            !downloadedReady &&
            !requiresImmediateUpdate &&
            !isInVoiceOrCall &&
            graceElapsed &&
            cooldownElapsed

        return AppUpdateDecision(
            hasUpdate = storeDownloadable,
            downloadedReady = downloadedReady,
            showSoftBanner = showSoftBanner,
            requiresImmediateUpdate = requiresImmediateUpdate,
            showFeedbackHint = storeDownloadable && !downloadedReady,
            latestVersion = latestVersion,
        )
    }
}
