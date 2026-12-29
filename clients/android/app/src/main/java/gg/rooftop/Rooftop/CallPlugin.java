package gg.rooftop.Rooftop;

import android.content.Context;
import android.content.Intent;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import androidx.annotation.RequiresApi;
import androidx.core.content.ContextCompat;
import gg.rooftop.Rooftop.voice.OneSystemCall;

/**
 * Pure-native Android OS call-mode coordinator (zero Capacitor dependency).
 * Coordinates {@link CallService} (foreground microphone + mediaPlayback service),
 * {@link RooftopConnectionService} (self-managed Android Telecom), {@link CallModeCore},
 * and fallback {@link AudioFocusRequest} for API 24-25 or unavailable Telecom.
 */
public final class CallPlugin {

    /** Guards atomic session-state + Telecom activeConnection transitions across threads. */
    static final Object CALL_LOCK = new Object();

    private static final CallModeCore core = new CallModeCore();
    private static final Handler mainHandler = new Handler(Looper.getMainLooper());

    private static volatile Context appContext;
    private static volatile CallCallbacks callbacks;
    private static Intent callIntent;
    private static AudioFocusRequest focusRequest;
    private static boolean hasAudioFocus = false;
    private static final OneSystemCall systemCall = new OneSystemCall();
    /** How long the system has to answer for a call, before another may be told to it. */
    private static final long SYSTEM_ANSWER_MS = 5_000L;
    private static final long HOLD_POLL_MS = 500L;
    private static final Runnable holdPoll = CallPlugin::lookWhileHeld;

    public interface CallCallbacks {
        void onLeaveRequested();
        void onOsMuteChanged(boolean muted);
        /** @param call whether it is for another call, and not only for a sound that took the place of ours for a moment */
        void onOsHoldChanged(boolean held, boolean call);
        default void onNotificationToggleMute() {}
        default void onNotificationToggleSpeaker() {}
        default void onNotificationStopSharing() {}
    }

    private CallPlugin() {}

    public static void init(Context context, CallCallbacks cb) {
        appContext = context.getApplicationContext();
        callbacks = cb;
        CallService.onToggleMute = () -> {
            CallCallbacks c = callbacks;
            if (c != null) mainHandler.post(c::onNotificationToggleMute);
        };
        CallService.onToggleSpeaker = () -> {
            CallCallbacks c = callbacks;
            if (c != null) mainHandler.post(c::onNotificationToggleSpeaker);
        };
        CallService.onStopSharing = () -> {
            CallCallbacks c = callbacks;
            if (c != null) mainHandler.post(c::onNotificationStopSharing);
        };
        CallService.onLeave = () -> {
            boolean shouldNotify;
            RooftopConnectionService.RooftopConnection toEnd = null;
            synchronized (CALL_LOCK) {
                shouldNotify = core.onNotificationLeave();
                systemCall.ended(core.getSessionId());
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    toEnd = RooftopConnectionService.detachActiveConnectionLocked();
                }
            }
            if (toEnd != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                toEnd.endLocally();
            }
            abandonFallbackAudioFocus();
            AudioRoutePlugin.resetAudioRouting();
            if (shouldNotify) {
                CallCallbacks c = callbacks;
                if (c != null) mainHandler.post(c::onLeaveRequested);
            }
        };
    }

    public static void startCall(String title, String subtitle, String leaveLabel, boolean video, boolean muted, boolean speaker) {
        Context ctx = appContext;
        if (ctx == null) return;
        CallModeCore.UpdateResult res;
        synchronized (CALL_LOCK) {
            res = core.applyJsState(true, subtitle, title, muted, video);
        }
        Intent svc = new Intent(ctx, CallService.class)
            .putExtra(CallService.SESSION_ID, res.sessionId)
            .putExtra(CallService.TITLE, res.notificationTitle)
            .putExtra(CallService.SUBTITLE, res.notificationSubtitle)
            .putExtra(CallService.LEAVE, leaveLabel)
            .putExtra(CallService.VIDEO, res.video)
            .putExtra(CallService.MUTED, muted)
            .putExtra(CallService.SPEAKER, speaker);
        callIntent = svc;
        try {
            ContextCompat.startForegroundService(ctx, svc);
        } catch (RuntimeException ignored) {
        }
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) requestFallbackAudioFocus(ctx);
        else if (systemCall.wants(res.sessionId)) tellSystem(res.sessionId);
        else RooftopConnectionService.updateActiveCall(res.sessionId, res.displayName, res.video);
    }

    @RequiresApi(api = Build.VERSION_CODES.O)
    private static void tellSystem(int sessionId) {
        // Left between its turn and now.
        if (!isSessionActive(sessionId)) {
            systemAnswered(sessionId, false);
            return;
        }
        String name;
        boolean video;
        synchronized (CALL_LOCK) {
            name = core.getDisplayName();
            video = core.isVideo();
        }
        if (RooftopConnectionService.startCall(appContext, sessionId, name, video)) {
            mainHandler.postDelayed(() -> systemAnswered(sessionId, false), SYSTEM_ANSWER_MS);
        } else {
            onTelecomStartFailed(sessionId);
        }
    }

    /** The system took the call, or not: the one asked for meanwhile comes next. */
    private static void systemAnswered(int sessionId, boolean taken) {
        int next = systemCall.answered(sessionId, taken);
        if (next > 0 && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) mainHandler.post(() -> tellSystem(next));
    }

    static void onTelecomEnded(int sessionId) {
        systemCall.ended(sessionId);
    }

    public static void updateCall(String title, String subtitle, String leaveLabel, boolean muted, boolean video, boolean speaker) {
        Context ctx = appContext;
        if (ctx == null || !isInCall()) return;
        CallModeCore.UpdateResult res;
        synchronized (CALL_LOCK) {
            res = core.applyJsState(true, subtitle, title, muted, video);
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && res.metadataChanged) {
            RooftopConnectionService.updateActiveCall(res.sessionId, res.displayName, res.video);
        }
        if (res.muteChanged) openPhoneMic();
        Intent svc = new Intent(ctx, CallService.class)
            .putExtra(CallService.SESSION_ID, res.sessionId)
            .putExtra(CallService.TITLE, res.notificationTitle)
            .putExtra(CallService.SUBTITLE, res.notificationSubtitle)
            .putExtra(CallService.LEAVE, leaveLabel)
            .putExtra(CallService.VIDEO, res.video)
            .putExtra(CallService.MUTED, muted)
            .putExtra(CallService.SPEAKER, speaker);
        callIntent = svc;
        try {
            ContextCompat.startForegroundService(ctx, svc);
        } catch (RuntimeException ignored) {
        }
    }

    /** The call's notification says the screen is shown. {@code told} hears whether Android agreed: only then may it be taken. */
    public static void startSharing(androidx.core.util.Consumer<Boolean> told) {
        Context ctx = appContext;
        Intent svc = callIntent;
        if (ctx == null || svc == null || !isInCall()) {
            told.accept(false);
            return;
        }
        CallService.sharing = true;
        CallService.onSharing = (ok) -> mainHandler.post(() -> told.accept(ok));
        try {
            ContextCompat.startForegroundService(ctx, svc);
        } catch (RuntimeException refused) {
            CallService.sharing = false;
            CallService.onSharing = null;
            told.accept(false);
        }
    }

    public static void stopSharing() {
        CallService.sharing = false;
        CallService.onSharing = null;
        Context ctx = appContext;
        Intent svc = callIntent;
        if (ctx == null || svc == null || !isInCall()) return;
        try {
            ContextCompat.startForegroundService(ctx, svc);
        } catch (RuntimeException ignored) {
        }
    }

    public static void endCall() {
        CallService.sharing = false;
        CallService.onSharing = null;
        Context ctx = appContext;
        RooftopConnectionService.RooftopConnection toEnd = null;
        synchronized (CALL_LOCK) {
            core.applyJsState(false, "", "", false, false);
            // Left while the system answered for the one before, it has no line to end that would say so.
            systemCall.ended(core.getSessionId());
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                toEnd = RooftopConnectionService.detachActiveConnectionLocked();
            }
        }
        if (toEnd != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            toEnd.endLocally();
        }
        abandonFallbackAudioFocus();
        AudioRoutePlugin.resetAudioRouting();
        if (ctx != null && callIntent != null) {
            try {
                ctx.stopService(callIntent);
            } catch (RuntimeException ignored) {
            }
            callIntent = null;
        }
    }

    static boolean isInCall() {
        synchronized (CALL_LOCK) {
            return core.isInCall();
        }
    }

    /** In a call that no phone call holds: its sounds may be heard, and the volume keys are its own. */
    public static boolean ownsVolumeKeys() {
        synchronized (CALL_LOCK) {
            return core.isInCall() && !core.isHeld();
        }
    }

    static boolean isSessionActive(int sessionId) {
        synchronized (CALL_LOCK) {
            return core.isSessionActive(sessionId);
        }
    }

    static void onTelecomConnected(int sessionId) {
        systemAnswered(sessionId, true);
        String name;
        boolean video;
        synchronized (CALL_LOCK) {
            if (!core.isSessionActive(sessionId)) return;
            name = core.getDisplayName();
            video = core.isVideo();
        }
        // Another room or call may have been chosen since it was told.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) RooftopConnectionService.updateActiveCall(sessionId, name, video);
        abandonFallbackAudioFocus();
        openPhoneMic();
        Boolean pendingSpeaker = AudioRoutePlugin.getDesiredSpeaker();
        if (pendingSpeaker != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            RooftopConnectionService.applySpeakerRoute(pendingSpeaker);
        }
        AudioRoutePlugin.refreshCurrentRoute();
    }

    static void onTelecomStartFailed(int sessionId) {
        systemAnswered(sessionId, false);
        synchronized (CALL_LOCK) {
            if (!core.isSessionActive(sessionId)) return;
        }
        Context ctx = appContext;
        if (ctx != null) requestFallbackAudioFocus(ctx);
    }

    static void onTelecomMute(int sessionId, boolean muted) {
        boolean changed;
        synchronized (CALL_LOCK) {
            // The mute button of the phone call that holds us is not about our microphone.
            changed = !core.isHeld() && core.onOsMuteChanged(sessionId, muted);
        }
        if (!changed) return;
        CallCallbacks c = callbacks;
        if (c != null) mainHandler.post(() -> c.onOsMuteChanged(muted));
    }

    static void onTelecomHold(int sessionId, boolean held) {
        onHold(sessionId, held, true);
    }

    private static void onHold(int sessionId, boolean held, boolean bySystem) {
        boolean changed;
        boolean call;
        synchronized (CALL_LOCK) {
            boolean wasCall = core.isHeldByACall();
            changed = core.onOsHoldChanged(sessionId, held, SystemClock.elapsedRealtime());
            if (held && bySystem) core.onSystemHold();
            call = wasCall || core.isHeldByACall();
        }
        if (!changed) return;
        mainHandler.removeCallbacks(holdPoll);
        // Ours let go, the mode the phone is in says whether another call still goes on.
        setMode(held ? AudioManager.MODE_NORMAL : AudioManager.MODE_IN_COMMUNICATION);
        if (held) mainHandler.post(holdPoll);
        else openPhoneMic();
        CallCallbacks c = callbacks;
        if (c != null) mainHandler.post(() -> c.onOsHoldChanged(held, call));
    }

    /** Android never tells an app that manages its own calls that the phone call holding them is over: we look for it. */
    private static void lookWhileHeld() {
        Context ctx = appContext;
        AudioManager am = ctx != null ? (AudioManager) ctx.getSystemService(Context.AUDIO_SERVICE) : null;
        if (am == null) return;
        int mode = am.getMode();
        int sessionId;
        boolean over;
        synchronized (CALL_LOCK) {
            if (!core.isInCall() || !core.isHeld()) return;
            sessionId = core.getSessionId();
            over = core.otherCallOver(
                sessionId, isPhoneCall(mode), mode == AudioManager.MODE_IN_COMMUNICATION, mode == AudioManager.MODE_NORMAL, SystemClock.elapsedRealtime()
            );
        }
        if (!over) {
            mainHandler.postDelayed(holdPoll, HOLD_POLL_MS);
            return;
        }
        boolean resumed = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && RooftopConnectionService.resumeActiveCall(sessionId);
        // Without the system's own call, the sound is asked for again: it is not always given back.
        if (!resumed) requestFallbackAudioFocus(ctx);
        onTelecomHold(sessionId, false);
    }

    /** The app is on screen again. */
    public static void onPersonBack() {
        synchronized (CALL_LOCK) {
            core.onPersonBack();
        }
    }

    private static boolean isPhoneCall(int mode) {
        if (mode == AudioManager.MODE_IN_CALL || mode == AudioManager.MODE_RINGTONE) return true;
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.R && mode == AudioManager.MODE_CALL_SCREENING;
    }

    private static void setMode(int mode) {
        Context ctx = appContext;
        AudioManager am = ctx != null ? (AudioManager) ctx.getSystemService(Context.AUDIO_SERVICE) : null;
        if (am == null) return;
        try {
            am.setMode(mode);
        } catch (RuntimeException ignored) {
        }
    }

    /**
     * The microphone of the phone, muted in a phone call or by a headset, would stay so under one shown open here: it opens
     * with ours, each time ours does. Cut here, it is by our own means, and that of the phone is left as it is.
     */
    private static void openPhoneMic() {
        Context ctx = appContext;
        AudioManager am = ctx != null ? (AudioManager) ctx.getSystemService(Context.AUDIO_SERVICE) : null;
        if (am == null) return;
        boolean cut;
        synchronized (CALL_LOCK) {
            cut = core.isMuted() || core.isHeld();
        }
        try {
            if (!cut && am.isMicrophoneMute()) am.setMicrophoneMute(false);
        } catch (RuntimeException ignored) {
        }
    }

    static void onTelecomDisconnect(int sessionId) {
        boolean ended;
        synchronized (CALL_LOCK) {
            ended = core.onOsDisconnected(sessionId);
        }
        if (!ended) return;
        abandonFallbackAudioFocus();
        AudioRoutePlugin.resetAudioRouting();
        Context ctx = appContext;
        if (ctx != null && callIntent != null) {
            try {
                ctx.stopService(callIntent);
            } catch (RuntimeException ignored) {
            }
            callIntent = null;
        }
        CallCallbacks c = callbacks;
        if (c != null) mainHandler.post(c::onLeaveRequested);
    }

    private static final AudioManager.OnAudioFocusChangeListener focusListener = (focusChange) -> {
        if (!isInCall()) return;
        int sid;
        synchronized (CALL_LOCK) {
            sid = core.getSessionId();
        }
        if (focusChange == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT) {
            onHold(sid, true, false);
        } else if (focusChange == AudioManager.AUDIOFOCUS_GAIN) {
            setMode(AudioManager.MODE_IN_COMMUNICATION);
            onHold(sid, false, false);
        } else if (focusChange == AudioManager.AUDIOFOCUS_LOSS) {
            hasAudioFocus = false;
            Context ctx = appContext;
            AudioManager am = ctx != null ? (AudioManager) ctx.getSystemService(Context.AUDIO_SERVICE) : null;
            onHold(sid, am != null && isPhoneCall(am.getMode()), false);
        }
    };

    private static void requestFallbackAudioFocus(Context ctx) {
        AudioManager am = (AudioManager) ctx.getSystemService(Context.AUDIO_SERVICE);
        if (am == null) return;
        try {
            am.setMode(AudioManager.MODE_IN_COMMUNICATION);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                AudioAttributes attrs = new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build();
                focusRequest = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
                    .setAudioAttributes(attrs)
                    .setOnAudioFocusChangeListener(focusListener)
                    .build();
                am.requestAudioFocus(focusRequest);
            } else {
                @SuppressWarnings("deprecation")
                int ignored = am.requestAudioFocus(focusListener, AudioManager.STREAM_VOICE_CALL, AudioManager.AUDIOFOCUS_GAIN_TRANSIENT);
            }
            hasAudioFocus = true;
        } catch (RuntimeException ignored) {
        }
    }

    private static void abandonFallbackAudioFocus() {
        Context ctx = appContext;
        if (ctx == null || !hasAudioFocus) return;
        hasAudioFocus = false;
        AudioManager am = (AudioManager) ctx.getSystemService(Context.AUDIO_SERVICE);
        if (am == null) return;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && focusRequest != null) {
                am.abandonAudioFocusRequest(focusRequest);
                focusRequest = null;
            } else {
                @SuppressWarnings("deprecation")
                int ignored = am.abandonAudioFocus(focusListener);
            }
            am.setMode(AudioManager.MODE_NORMAL);
        } catch (RuntimeException ignored) {
        }
    }
}
