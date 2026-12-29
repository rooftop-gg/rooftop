package gg.rooftop.Rooftop;

import android.content.ComponentName;
import android.content.Context;
import android.media.AudioManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.OutcomeReceiver;
import android.telecom.CallAudioState;
import android.telecom.CallEndpoint;
import android.telecom.CallEndpointException;
import android.telecom.Connection;
import android.telecom.ConnectionRequest;
import android.telecom.ConnectionService;
import android.telecom.DisconnectCause;
import android.telecom.PhoneAccount;
import android.telecom.PhoneAccountHandle;
import android.telecom.TelecomManager;
import android.telecom.VideoProfile;
import androidx.annotation.NonNull;
import androidx.annotation.RequiresApi;
import gg.rooftop.Rooftop.voice.AudioOutput;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

/**
 * Self-managed Android {@link ConnectionService} for Rooftop voice rooms and calls (API 26+).
 * Registers Rooftop calls with Android Telecom so hardware call volume, Bluetooth/car/watch controls,
 * audio route changes (API 34+ {@link CallEndpoint} and API 26-33 {@code setAudioRoute}), and incoming
 * GSM call hold/resume follow the native OS call pipeline.
 */
@RequiresApi(api = Build.VERSION_CODES.O)
public class RooftopConnectionService extends ConnectionService {

    private static final String ACCOUNT_ID = "rooftop-voice";
    private static final String EXTRA_SESSION_ID = "gg.rooftop.Rooftop.SESSION_ID";
    private static final String EXTRA_DISPLAY_NAME = "gg.rooftop.Rooftop.DISPLAY_NAME";
    private static final String EXTRA_VIDEO = "gg.rooftop.Rooftop.VIDEO";

    /** Guarded by {@link CallPlugin#CALL_LOCK} for publication and detachment. */
    private static volatile RooftopConnection activeConnection;

    static PhoneAccountHandle accountHandle(Context context) {
        return new PhoneAccountHandle(new ComponentName(context.getApplicationContext(), RooftopConnectionService.class), ACCOUNT_ID);
    }

    static boolean registerAccount(Context context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return false;
        TelecomManager tm = (TelecomManager) context.getSystemService(Context.TELECOM_SERVICE);
        if (tm == null) return false;
        try {
            PhoneAccountHandle handle = accountHandle(context);
            PhoneAccount account = PhoneAccount.builder(handle, CallModeCore.DEFAULT_NAME)
                .setCapabilities(PhoneAccount.CAPABILITY_SELF_MANAGED)
                .addSupportedUriScheme(PhoneAccount.SCHEME_SIP)
                .build();
            tm.registerPhoneAccount(account);
            return true;
        } catch (RuntimeException ignored) {
            return false;
        }
    }

    static boolean startCall(Context context, int sessionId, String displayName, boolean video) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return false;
        if (!registerAccount(context)) return false;
        TelecomManager tm = (TelecomManager) context.getSystemService(Context.TELECOM_SERVICE);
        if (tm == null) return false;
        try {
            PhoneAccountHandle handle = accountHandle(context);
            Bundle callExtras = new Bundle();
            callExtras.putInt(EXTRA_SESSION_ID, sessionId);
            callExtras.putString(EXTRA_DISPLAY_NAME, displayName != null && !displayName.isEmpty() ? displayName : CallModeCore.DEFAULT_NAME);
            callExtras.putBoolean(EXTRA_VIDEO, video);

            Bundle placeExtras = new Bundle();
            placeExtras.putParcelable(TelecomManager.EXTRA_PHONE_ACCOUNT_HANDLE, handle);
            placeExtras.putInt(
                TelecomManager.EXTRA_START_CALL_WITH_VIDEO_STATE,
                video ? VideoProfile.STATE_BIDIRECTIONAL : VideoProfile.STATE_AUDIO_ONLY
            );
            placeExtras.putBundle(TelecomManager.EXTRA_OUTGOING_CALL_EXTRAS, callExtras);

            Uri address = Uri.fromParts(PhoneAccount.SCHEME_SIP, "rooftop-" + sessionId, null);
            tm.placeCall(address, placeExtras);
            return true;
        } catch (RuntimeException ignored) {
            return false;
        }
    }

    static void updateActiveCall(int sessionId, String displayName, boolean video) {
        RooftopConnection conn = activeConnection;
        if (conn == null || conn.sessionId != sessionId) return;
        conn.updateDetails(displayName, video);
    }

    /** Resumes a held Telecom connection back to active (e.g. after remote GSM hangup or manual undeafen). */
    static boolean resumeActiveCall(int sessionId) {
        RooftopConnection conn = activeConnection;
        if (conn == null || conn.sessionId != sessionId) return false;
        return conn.resumeLocally();
    }

    /** Atomically detaches the active connection; caller must hold {@link CallPlugin#CALL_LOCK}. */
    static RooftopConnection detachActiveConnectionLocked() {
        RooftopConnection conn = activeConnection;
        activeConnection = null;
        return conn;
    }

    static boolean hasActiveConnection() {
        return activeConnection != null;
    }

    static String getActiveRouteKind() {
        RooftopConnection conn = activeConnection;
        return conn != null ? conn.currentRouteKind() : null;
    }

    static boolean applySpeakerRoute(boolean speakerOn) {
        RooftopConnection conn = activeConnection;
        if (conn == null) return false;
        return conn.applySpeaker(speakerOn);
    }

    /** Where the sound of this call may go; null without a call the system knows. */
    static List<AudioOutput> outputs() {
        RooftopConnection conn = activeConnection;
        return conn != null ? conn.outputs() : null;
    }

    static boolean choose(AudioOutput output) {
        RooftopConnection conn = activeConnection;
        return conn != null && conn.choose(output);
    }

    @Override
    public Connection onCreateOutgoingConnection(PhoneAccountHandle connectionManagerPhoneAccount, ConnectionRequest request) {
        Bundle extras = request != null ? request.getExtras() : null;
        int sessionId = extras != null ? extras.getInt(EXTRA_SESSION_ID, 0) : 0;
        String displayName = extras != null ? extras.getString(EXTRA_DISPLAY_NAME, CallModeCore.DEFAULT_NAME) : CallModeCore.DEFAULT_NAME;
        boolean video = extras != null && extras.getBoolean(EXTRA_VIDEO, false);

        RooftopConnection previous;
        RooftopConnection conn;
        synchronized (CallPlugin.CALL_LOCK) {
            if (!CallPlugin.isSessionActive(sessionId)) {
                CallPlugin.onTelecomStartFailed(sessionId);
                return Connection.createCanceledConnection();
            }
            previous = activeConnection;
            conn = new RooftopConnection(getApplicationContext(), sessionId);
            activeConnection = conn;
        }

        if (previous != null) {
            previous.endLocally();
        }

        if (!conn.activate(displayName, video)) {
            CallPlugin.onTelecomStartFailed(sessionId);
            return Connection.createCanceledConnection();
        }

        CallPlugin.onTelecomConnected(sessionId);
        return conn;
    }

    @Override
    public void onCreateOutgoingConnectionFailed(PhoneAccountHandle connectionManagerPhoneAccount, ConnectionRequest request) {
        Bundle extras = request != null ? request.getExtras() : null;
        int sessionId = extras != null ? extras.getInt(EXTRA_SESSION_ID, 0) : 0;
        CallPlugin.onTelecomStartFailed(sessionId);
    }

    static final class RooftopConnection extends Connection {

        private final Context appContext;
        final int sessionId;
        private boolean endedLocally = false;
        private Boolean lastTelecomMuted = null;
        private boolean replayedInitialSpeaker = false;
        private CallEndpoint currentEndpoint = null;
        private List<CallEndpoint> availableEndpoints = Collections.emptyList();

        RooftopConnection(Context appContext, int sessionId) {
            this.appContext = appContext;
            this.sessionId = sessionId;
        }

        /**
         * Configures and activates this connection under its own monitor so {@link #endLocally()} racing
         * right after publication can never interleave with {@code setActive()}.
         */
        synchronized boolean activate(String displayName, boolean video) {
            if (endedLocally) return false;
            setConnectionProperties(Connection.PROPERTY_SELF_MANAGED);
            setConnectionCapabilities(
                Connection.CAPABILITY_MUTE | Connection.CAPABILITY_HOLD | Connection.CAPABILITY_SUPPORT_HOLD
            );
            setAudioModeIsVoip(true);
            setCallerDisplayName(displayName, TelecomManager.PRESENTATION_ALLOWED);
            setVideoState(video ? VideoProfile.STATE_BIDIRECTIONAL : VideoProfile.STATE_AUDIO_ONLY);
            setInitializing();
            setActive();
            return true;
        }

        synchronized void updateDetails(String displayName, boolean video) {
            if (endedLocally) return;
            try {
                if (displayName != null && !displayName.isEmpty()) {
                    setCallerDisplayName(displayName, TelecomManager.PRESENTATION_ALLOWED);
                }
                setVideoState(video ? VideoProfile.STATE_BIDIRECTIONAL : VideoProfile.STATE_AUDIO_ONLY);
            } catch (RuntimeException ignored) {
            }
        }

        synchronized boolean resumeLocally() {
            if (endedLocally) return false;
            try {
                if (getState() == STATE_HOLDING) {
                    setActive();
                }
                return true;
            } catch (RuntimeException ignored) {
                return false;
            }
        }

        synchronized String currentRouteKind() {
            if (endedLocally) return null;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE && currentEndpoint != null) {
                return mapEndpointType(currentEndpoint.getEndpointType());
            }
            @SuppressWarnings("deprecation")
            CallAudioState state = getCallAudioState();
            return state != null ? kindOf(state.getRoute()) : null;
        }

        @RequiresApi(api = Build.VERSION_CODES.UPSIDE_DOWN_CAKE)
        private static String mapEndpointType(int type) {
            switch (type) {
                case CallEndpoint.TYPE_BLUETOOTH:
                    return "bluetooth";
                case CallEndpoint.TYPE_WIRED_HEADSET:
                    return "wired";
                case CallEndpoint.TYPE_SPEAKER:
                    return "speaker";
                case CallEndpoint.TYPE_EARPIECE:
                    return "earpiece";
                default:
                    return null;
            }
        }

        synchronized boolean applySpeaker(boolean speakerOn) {
            if (endedLocally) return false;
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE && !availableEndpoints.isEmpty()) {
                    CallEndpoint target = pickEndpoint(availableEndpoints, speakerOn);
                    if (target != null) {
                        ask(target);
                        return true;
                    }
                }
                @SuppressWarnings("deprecation")
                CallAudioState state = getCallAudioState();
                int targetRoute;
                if (speakerOn) {
                    targetRoute = CallAudioState.ROUTE_SPEAKER;
                } else {
                    int mask = state != null ? state.getSupportedRouteMask() : 0;
                    if ((mask & CallAudioState.ROUTE_BLUETOOTH) != 0) {
                        targetRoute = CallAudioState.ROUTE_BLUETOOTH;
                    } else if ((mask & CallAudioState.ROUTE_WIRED_HEADSET) != 0) {
                        targetRoute = CallAudioState.ROUTE_WIRED_HEADSET;
                    } else {
                        targetRoute = CallAudioState.ROUTE_EARPIECE;
                    }
                }
                @SuppressWarnings("deprecation")
                Runnable routeSetter = () -> setAudioRoute(targetRoute);
                routeSetter.run();
                return true;
            } catch (RuntimeException ignored) {
                return false;
            }
        }

        @RequiresApi(api = Build.VERSION_CODES.UPSIDE_DOWN_CAKE)
        private void ask(CallEndpoint target) {
            requestCallEndpointChange(
                target,
                appContext.getMainExecutor(),
                new OutcomeReceiver<Void, CallEndpointException>() {
                    @Override
                    public void onResult(Void result) {
                        AudioRoutePlugin.refreshCurrentRoute();
                    }

                    @Override
                    public void onError(@NonNull CallEndpointException error) {
                        AudioRoutePlugin.refreshCurrentRoute();
                    }
                }
            );
        }

        synchronized List<AudioOutput> outputs() {
            if (endedLocally) return null;
            List<AudioOutput> found = new ArrayList<>();
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE && !availableEndpoints.isEmpty()) {
                for (CallEndpoint ep : availableEndpoints) {
                    String kind = mapEndpointType(ep.getEndpointType());
                    if (kind == null) continue;
                    String name = "bluetooth".equals(kind) ? ep.getEndpointName().toString() : null;
                    boolean used = currentEndpoint != null && currentEndpoint.getIdentifier().equals(ep.getIdentifier());
                    found.add(new AudioOutput(ep.getIdentifier().toString(), kind, name, used));
                }
                return found;
            }
            @SuppressWarnings("deprecation")
            CallAudioState state = getCallAudioState();
            if (state == null) return null;
            for (int route : ROUTES) {
                if ((state.getSupportedRouteMask() & route) == 0) continue;
                String kind = kindOf(route);
                found.add(new AudioOutput(kind, kind, null, state.getRoute() == route));
            }
            return found;
        }

        synchronized boolean choose(AudioOutput output) {
            if (endedLocally) return false;
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                    for (CallEndpoint ep : availableEndpoints) {
                        if (!ep.getIdentifier().toString().equals(output.getId())) continue;
                        ask(ep);
                        return true;
                    }
                }
                for (int route : ROUTES) {
                    if (!kindOf(route).equals(output.getId())) continue;
                    setAudioRoute(route);
                    return true;
                }
            } catch (RuntimeException ignored) {
            }
            return false;
        }

        private static final int[] ROUTES = {
            CallAudioState.ROUTE_SPEAKER, CallAudioState.ROUTE_EARPIECE, CallAudioState.ROUTE_WIRED_HEADSET, CallAudioState.ROUTE_BLUETOOTH,
        };

        private static String kindOf(int route) {
            switch (route) {
                case CallAudioState.ROUTE_BLUETOOTH:
                    return "bluetooth";
                case CallAudioState.ROUTE_WIRED_HEADSET:
                    return "wired";
                case CallAudioState.ROUTE_SPEAKER:
                    return "speaker";
                case CallAudioState.ROUTE_EARPIECE:
                    return "earpiece";
                default:
                    return null;
            }
        }

        @RequiresApi(api = Build.VERSION_CODES.UPSIDE_DOWN_CAKE)
        private static CallEndpoint pickEndpoint(List<CallEndpoint> endpoints, boolean speakerOn) {
            if (speakerOn) {
                for (CallEndpoint ep : endpoints) {
                    if (ep.getEndpointType() == CallEndpoint.TYPE_SPEAKER) return ep;
                }
                return null;
            }
            CallEndpoint preferred = null;
            for (CallEndpoint ep : endpoints) {
                int type = ep.getEndpointType();
                if (type == CallEndpoint.TYPE_BLUETOOTH) return ep;
                if (type == CallEndpoint.TYPE_WIRED_HEADSET) {
                    preferred = ep;
                } else if (preferred == null && type == CallEndpoint.TYPE_EARPIECE) {
                    preferred = ep;
                }
            }
            return preferred;
        }

        synchronized void endLocally() {
            if (endedLocally) return;
            endedLocally = true;
            synchronized (CallPlugin.CALL_LOCK) {
                if (activeConnection == this) activeConnection = null;
            }
            CallPlugin.onTelecomEnded(sessionId);
            try {
                setDisconnected(new DisconnectCause(DisconnectCause.LOCAL));
                destroy();
            } catch (RuntimeException ignored) {
            }
        }

        @Override
        public void onShowIncomingCallUi() {
            // Self-managed outgoing calls do not display an incoming call screen.
        }

        @Override
        public void onCallEndpointChanged(@NonNull CallEndpoint callEndpoint) {
            super.onCallEndpointChanged(callEndpoint);
            synchronized (this) {
                if (endedLocally) return;
                currentEndpoint = callEndpoint;
            }
            AudioRoutePlugin.refreshCurrentRoute();
        }

        @Override
        public void onAvailableCallEndpointsChanged(@NonNull List<CallEndpoint> endpoints) {
            super.onAvailableCallEndpointsChanged(endpoints);
            Boolean pendingSpeaker = null;
            synchronized (this) {
                if (endedLocally) return;
                availableEndpoints = endpoints != null ? endpoints : Collections.emptyList();
                if (!replayedInitialSpeaker && !availableEndpoints.isEmpty()) {
                    pendingSpeaker = AudioRoutePlugin.getDesiredSpeaker();
                    replayedInitialSpeaker = true;
                }
            }
            if (pendingSpeaker != null) {
                applySpeaker(pendingSpeaker);
            }
            AudioRoutePlugin.refreshCurrentRoute();
        }

        @Override
        public void onMuteStateChanged(boolean isMuted) {
            super.onMuteStateChanged(isMuted);
            handleOsMuteCallback(isMuted);
        }

        @SuppressWarnings("deprecation")
        @Override
        public void onCallAudioStateChanged(CallAudioState state) {
            super.onCallAudioStateChanged(state);
            if (state == null) return;
            handleOsMuteCallback(state.isMuted());
            Boolean pendingSpeaker = null;
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                synchronized (this) {
                    if (!endedLocally && !replayedInitialSpeaker) {
                        pendingSpeaker = AudioRoutePlugin.getDesiredSpeaker();
                        replayedInitialSpeaker = true;
                    }
                }
            }
            if (pendingSpeaker != null) {
                applySpeaker(pendingSpeaker);
            }
            AudioRoutePlugin.refreshCurrentRoute();
        }

        private void handleOsMuteCallback(boolean telecomMuted) {
            synchronized (this) {
                if (endedLocally) return;
                // Ignore the first initial Telecom audio-state callback so joining while already muted
                // never unmutes the user's mic.
                if (lastTelecomMuted == null) {
                    lastTelecomMuted = telecomMuted;
                    return;
                }
                if (lastTelecomMuted == telecomMuted) return;
                lastTelecomMuted = telecomMuted;
            }
            AudioManager am = (AudioManager) appContext.getSystemService(Context.AUDIO_SERVICE);
            if (am == null || am.isMicrophoneMute() == telecomMuted) {
                CallPlugin.onTelecomMute(sessionId, telecomMuted);
            }
        }

        @Override
        public void onHold() {
            synchronized (this) {
                if (endedLocally) return;
                setOnHold();
            }
            CallPlugin.onTelecomHold(sessionId, true);
        }

        @Override
        public void onUnhold() {
            synchronized (this) {
                if (endedLocally) return;
                setActive();
            }
            CallPlugin.onTelecomHold(sessionId, false);
        }

        @Override
        public void onDisconnect() {
            finishFromOs();
        }

        @Override
        public void onAbort() {
            finishFromOs();
        }

        @Override
        public void onReject() {
            finishFromOs();
        }

        private void finishFromOs() {
            boolean notifyOsDisconnect;
            synchronized (this) {
                notifyOsDisconnect = !endedLocally;
                endedLocally = true;
            }
            synchronized (CallPlugin.CALL_LOCK) {
                if (activeConnection == this) activeConnection = null;
            }
            CallPlugin.onTelecomEnded(sessionId);
            try {
                setDisconnected(new DisconnectCause(DisconnectCause.LOCAL));
                destroy();
            } catch (RuntimeException ignored) {
            }
            if (notifyOsDisconnect) {
                CallPlugin.onTelecomDisconnect(sessionId);
            }
        }
    }
}
