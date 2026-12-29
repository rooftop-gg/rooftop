package gg.rooftop.Rooftop;

import java.util.Objects;

/**
 * Pure state machine for native Android OS call mode ({@link CallPlugin} + {@link RooftopConnectionService}).
 * Kept free of Android framework imports so every lifecycle, mute-dedupe, and stale-session invariant
 * is verified directly by JVM unit tests ({@code CallModeCoreTest}).
 */
final class CallModeCore {

    static final String DEFAULT_NAME = "Rooftop";
    static final long TELECOM_SETTLE_MS = 1500L;
    static final long OVER_SETTLE_MS = 1000L;

    static final class UpdateResult {
        final boolean startedCall;
        final boolean endedCall;
        final boolean metadataChanged;
        final boolean muteChanged;
        final int sessionId;
        final String displayName;
        final String notificationTitle;
        final String notificationSubtitle;
        final boolean muted;
        final boolean video;

        UpdateResult(
            boolean startedCall,
            boolean endedCall,
            boolean metadataChanged,
            boolean muteChanged,
            int sessionId,
            String displayName,
            String notificationTitle,
            String notificationSubtitle,
            boolean muted,
            boolean video
        ) {
            this.startedCall = startedCall;
            this.endedCall = endedCall;
            this.metadataChanged = metadataChanged;
            this.muteChanged = muteChanged;
            this.sessionId = sessionId;
            this.displayName = displayName;
            this.notificationTitle = notificationTitle;
            this.notificationSubtitle = notificationSubtitle;
            this.muted = muted;
            this.video = video;
        }
    }

    private boolean inCall = false;
    private int sessionId = 0;
    private String server = "";
    private String label = "";
    private boolean muted = false;
    private boolean video = false;
    /** The system cut the microphone in this call, held by no other: the button of a headset, that may open it again. */
    private boolean systemMuted = false;
    private boolean held = false;
    /** The system itself held us, which it only does for another call. */
    private boolean systemHeld = false;
    private long holdStartedAtMs = 0L;
    private boolean seenNormalSinceHold = false;
    private boolean observedCellularDuringHold = false;
    private boolean observedVoipDuringHold = false;
    private boolean personBack = false;
    private long overSinceMs = 0L;

    synchronized boolean isInCall() {
        return inCall;
    }

    synchronized int getSessionId() {
        return sessionId;
    }

    synchronized boolean isSessionActive(int candidateSessionId) {
        return inCall && candidateSessionId > 0 && candidateSessionId == sessionId;
    }

    synchronized String getDisplayName() {
        return formatDisplayName(label, server);
    }

    synchronized boolean isVideo() {
        return video;
    }

    synchronized boolean isMuted() {
        return muted;
    }

    synchronized boolean isHeld() {
        return held;
    }

    synchronized UpdateResult applyJsState(
        boolean connected,
        String rawServer,
        String rawLabel,
        boolean nextMuted,
        boolean nextVideo
    ) {
        String cleanServer = clean(rawServer);
        String cleanLabel = clean(rawLabel);

        if (!connected) {
            boolean wasInCall = inCall;
            inCall = false;
            held = false;
            holdStartedAtMs = 0L;
            seenNormalSinceHold = false;
            observedCellularDuringHold = false;
            observedVoipDuringHold = false;
            muted = false;
            video = false;
            server = "";
            label = "";
            return new UpdateResult(false, wasInCall, false, false, sessionId, DEFAULT_NAME, DEFAULT_NAME, null, false, false);
        }

        String displayName = formatDisplayName(cleanLabel, cleanServer);
        String title = formatNotificationTitle(cleanLabel, cleanServer);
        String subtitle = formatNotificationSubtitle(cleanLabel, cleanServer);

        if (!inCall) {
            inCall = true;
            sessionId += 1;
            server = cleanServer;
            label = cleanLabel;
            muted = nextMuted;
            systemMuted = false;
            video = nextVideo;
            held = false;
            holdStartedAtMs = 0L;
            seenNormalSinceHold = false;
            observedCellularDuringHold = false;
            observedVoipDuringHold = false;
            return new UpdateResult(true, false, true, false, sessionId, displayName, title, subtitle, nextMuted, nextVideo);
        }

        boolean metaChanged = !Objects.equals(server, cleanServer)
            || !Objects.equals(label, cleanLabel)
            || video != nextVideo;
        boolean muteChanged = muted != nextMuted;
        if (muteChanged) systemMuted = false;

        server = cleanServer;
        label = cleanLabel;
        video = nextVideo;
        muted = nextMuted;

        return new UpdateResult(false, false, metaChanged, muteChanged, sessionId, displayName, title, subtitle, muted, video);
    }

    /**
     * Records an OS/Telecom mute change. Returns {@code true} only when the effective mute state differs
     * from the current state for the active session, naturally suppressing echoes of JS-initiated mute writes
     * without leaving behind sticky flags that could swallow later OS toggles.
     * A microphone cut here is only opened by a system that cut it too, in this same call and since it was last held: a
     * headset's button goes through both, while a mute the phone lifts late, or another app's, opens nothing.
     */
    synchronized boolean onOsMuteChanged(int candidateSessionId, boolean osMuted) {
        if (!isSessionActive(candidateSessionId)) return false;
        boolean wasSystemMuted = systemMuted;
        systemMuted = osMuted;
        if (muted == osMuted || (!osMuted && !wasSystemMuted)) return false;
        muted = osMuted;
        return true;
    }

    /**
     * Records an OS hold/unhold transition (incoming GSM call, Telecom hold, or transient AudioFocus loss/gain).
     * Returns {@code true} only when the effective held state actually changed for the active session.
     */
    synchronized boolean onOsHoldChanged(int candidateSessionId, boolean osHeld) {
        return onOsHoldChanged(candidateSessionId, osHeld, System.currentTimeMillis());
    }

    synchronized boolean onOsHoldChanged(int candidateSessionId, boolean osHeld, long nowMs) {
        if (!isSessionActive(candidateSessionId)) return false;
        if (held == osHeld) return false;
        held = osHeld;
        systemHeld = false;
        systemMuted = false;
        personBack = false;
        overSinceMs = 0L;
        holdStartedAtMs = osHeld ? nowMs : 0L;
        seenNormalSinceHold = false;
        observedCellularDuringHold = false;
        observedVoipDuringHold = false;
        return true;
    }

    synchronized void onSystemHold() {
        systemHeld = held;
    }

    /** Whether another call holds ours, and not only a sound that took the place of ours for a moment. */
    synchronized boolean isHeldByACall() {
        return held && (systemHeld || observedCellularDuringHold || observedVoipDuringHold);
    }

    /**
     * Tracks audio-mode transitions while held to detect when an external call finishes without ever
     * mistaking Rooftop's own brief Telecom {@code MODE_IN_COMMUNICATION} settle for a competing call:
     * <ul>
     *   <li>{@code externalCallMode} ({@code MODE_IN_CALL}, {@code MODE_RINGTONE}, {@code MODE_CALL_SCREENING})
     *       marks a cellular call immediately; once cellular mode ends (whether Android returns to
     *       {@code MODE_NORMAL} or falls back to Telecom's {@code MODE_IN_COMMUNICATION}), returns {@code true}.</li>
     *   <li>{@code commMode} ({@code MODE_IN_COMMUNICATION}) marks a competing VoIP call once {@code MODE_NORMAL}
     *       has been observed during this hold, OR if held continuously past {@link #TELECOM_SETTLE_MS}.</li>
     *   <li>{@code normalMode} ({@code MODE_NORMAL}) returns {@code true} if a competing VoIP call was observed
     *       OR if the very first {@code MODE_NORMAL} arrives after {@link #TELECOM_SETTLE_MS} (seamless
     *       VoIP handover with no intermediate {@code MODE_NORMAL}); a manual hold settles into
     *       {@code MODE_NORMAL} within {@link #TELECOM_SETTLE_MS} and stays held indefinitely.</li>
     * </ul>
     */
    synchronized boolean onAudioModeObservedWhileHeld(
        int candidateSessionId,
        boolean externalCallMode,
        boolean commMode,
        boolean normalMode,
        long nowMs
    ) {
        if (!isSessionActive(candidateSessionId) || !held) return false;
        if (externalCallMode) {
            observedCellularDuringHold = true;
            return false;
        }
        // Cellular call ended: if no competing VoIP call was already holding Rooftop, resume whether
        // Android returns to MODE_NORMAL or falls back to Telecom's MODE_IN_COMMUNICATION. If a
        // competing VoIP call WAS already active (VoIP -> declined ringtone -> VoIP), stay held until MODE_NORMAL.
        if (observedCellularDuringHold) {
            if (normalMode) {
                return true;
            }
            if (commMode) {
                if (!observedVoipDuringHold) {
                    return true;
                }
                observedCellularDuringHold = false;
                return false;
            }
        }
        if (commMode) {
            if (seenNormalSinceHold || (nowMs - holdStartedAtMs) >= TELECOM_SETTLE_MS) {
                observedVoipDuringHold = true;
            }
            return false;
        }
        if (normalMode) {
            if (observedVoipDuringHold || (!seenNormalSinceHold && (nowMs - holdStartedAtMs) >= TELECOM_SETTLE_MS)) {
                return true;
            }
            seenNormalSinceHold = true;
        }
        return false;
    }

    /**
     * Whether the call that held us is over for good, as {@link #onAudioModeObservedWhileHeld} sees it: a phone answered goes
     * from ringing to its call through a moment with neither, so it has to stay over for {@link #OVER_SETTLE_MS}.
     */
    synchronized boolean otherCallOver(int candidateSessionId, boolean externalCallMode, boolean commMode, boolean normalMode, long nowMs) {
        boolean over = onAudioModeObservedWhileHeld(candidateSessionId, externalCallMode, commMode, normalMode, nowMs)
            || (personBack && normalMode && isSessionActive(candidateSessionId) && held);
        if (!over) {
            overSinceMs = 0L;
            return false;
        }
        if (overSinceMs == 0L) overSinceMs = nowMs;
        return nowMs - overSinceMs >= OVER_SETTLE_MS;
    }

    /** The person is back in the app: held by nothing any more, the call goes on, even when no other call was seen. */
    synchronized void onPersonBack() {
        personBack = held;
    }

    /**
     * Records an OS-initiated call disconnect (Telecom Hang Up, Bluetooth Hang Up, or notification Leave).
     * Stale disconnects from an older session ID are ignored so a slow tear-down never kills a newer room.
     */
    synchronized boolean onOsDisconnected(int candidateSessionId) {
        if (!isSessionActive(candidateSessionId)) return false;
        inCall = false;
        held = false;
        holdStartedAtMs = 0L;
        seenNormalSinceHold = false;
        observedCellularDuringHold = false;
        observedVoipDuringHold = false;
        muted = false;
        video = false;
        server = "";
        label = "";
        return true;
    }

    /** Ends the active call from notification Leave regardless of Telecom state. */
    synchronized boolean onNotificationLeave() {
        if (!inCall) return false;
        inCall = false;
        held = false;
        holdStartedAtMs = 0L;
        seenNormalSinceHold = false;
        observedCellularDuringHold = false;
        observedVoipDuringHold = false;
        muted = false;
        video = false;
        server = "";
        label = "";
        return true;
    }

    static String formatDisplayName(String label, String server) {
        String l = clean(label);
        String s = clean(server);
        if (!l.isEmpty() && !s.isEmpty() && !l.equalsIgnoreCase(s) && !DEFAULT_NAME.equalsIgnoreCase(s)) {
            return l + " · " + s;
        }
        if (!l.isEmpty()) return l;
        if (!s.isEmpty()) return s;
        return DEFAULT_NAME;
    }

    static String formatNotificationTitle(String label, String server) {
        String l = clean(label);
        if (!l.isEmpty()) return l;
        String s = clean(server);
        if (!s.isEmpty()) return s;
        return DEFAULT_NAME;
    }

    static String formatNotificationSubtitle(String label, String server) {
        String l = clean(label);
        String s = clean(server);
        if (l.isEmpty() || s.isEmpty() || l.equalsIgnoreCase(s)) return null;
        return s;
    }

    private static String clean(String raw) {
        if (raw == null) return "";
        return raw.trim();
    }
}
