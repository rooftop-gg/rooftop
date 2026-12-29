package gg.rooftop.Rooftop;

import android.Manifest;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.media.AudioDeviceCallback;
import android.media.AudioDeviceInfo;
import android.media.AudioManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import androidx.core.content.ContextCompat;
import gg.rooftop.Rooftop.voice.AudioOutput;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;

/**
 * Pure-native Android audio output route manager (Speaker / Earpiece / Bluetooth / Wired).
 * Zero Capacitor dependency; coordinates seamlessly with {@link RooftopConnectionService} and {@link CallPlugin}.
 */
public final class AudioRoutePlugin {

    public interface RouteListener {
        void onRouteChanged(String route);
    }

    private static volatile Context appContext;
    private static volatile RouteListener listener;
    private static volatile Boolean desiredSpeaker = null;
    /** Where the sound goes, among what: any headset that comes or leaves changes it. */
    private static volatile String amid = "";
    private static volatile long movedAtMs = SystemClock.elapsedRealtime();
    private static BroadcastReceiver routeReceiver;
    private static AudioDeviceCallback deviceListener;
    private static AudioManager.OnCommunicationDeviceChangedListener commListener;

    private AudioRoutePlugin() {}

    public static void init(Context context, RouteListener routeListener) {
        Context ctx = context.getApplicationContext();
        appContext = ctx;
        listener = routeListener;
        AudioManager am = (AudioManager) ctx.getSystemService(Context.AUDIO_SERVICE);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && am != null && commListener == null) {
            commListener = (device) -> emitRoute(am);
            try {
                am.addOnCommunicationDeviceChangedListener(ctx.getMainExecutor(), commListener);
            } catch (Exception ignored) {
                commListener = null;
            }
        }
        if (deviceListener == null && am != null) {
            // At once, even one the call does not use yet: later, the button of that headset has to work.
            deviceListener = new AudioDeviceCallback() {
                @Override
                public void onAudioDevicesAdded(AudioDeviceInfo[] added) {
                    emitRoute(am);
                }

                @Override
                public void onAudioDevicesRemoved(AudioDeviceInfo[] removed) {
                    emitRoute(am);
                }
            };
            am.registerAudioDeviceCallback(deviceListener, new Handler(Looper.getMainLooper()));
        }
        if (routeReceiver == null) {
            routeReceiver = new BroadcastReceiver() {
                @Override
                public void onReceive(Context context, Intent intent) {
                    AudioManager audio = (AudioManager) context.getSystemService(Context.AUDIO_SERVICE);
                    if (audio == null) return;
                    if (Intent.ACTION_HEADSET_PLUG.equals(intent.getAction()) && CallPlugin.isInCall()) {
                        int plugState = intent.getIntExtra("state", -1);
                        if (plugState == 1) {
                            // Wired headset plugged in during an active call: off the loudspeaker (a Bluetooth headset, if any, still comes first).
                            setSpeaker(false);
                            return;
                        }
                    }
                    emitRoute(audio);
                }
            };
            IntentFilter filter = new IntentFilter();
            filter.addAction(Intent.ACTION_HEADSET_PLUG);
            filter.addAction(AudioManager.ACTION_SCO_AUDIO_STATE_UPDATED);
            ContextCompat.registerReceiver(ctx, routeReceiver, filter, ContextCompat.RECEIVER_NOT_EXPORTED);
        }
        if (am != null) emitRoute(am);
    }

    public static Boolean getDesiredSpeaker() {
        return desiredSpeaker;
    }

    public static String currentRoute() {
        Context ctx = appContext;
        if (ctx == null) return "speaker";
        AudioManager am = (AudioManager) ctx.getSystemService(Context.AUDIO_SERVICE);
        return detectRoute(am);
    }

    public static void refreshCurrentRoute() {
        Context ctx = appContext;
        if (ctx == null) return;
        AudioManager am = (AudioManager) ctx.getSystemService(Context.AUDIO_SERVICE);
        if (am != null) emitRoute(am);
    }

    /**
     * Picks the initial output route when joining a call: respects an already-connected wired/USB
     * or Bluetooth headset instead of forcing the loudspeaker, otherwise applies [defaultSpeaker].
     */
    public static String applyInitialRoute(boolean defaultSpeaker) {
        if (hasExternalAudioRoute()) {
            return setSpeaker(false);
        }
        return setSpeaker(defaultSpeaker);
    }

    public static boolean hasExternalAudioRoute() {
        Context ctx = appContext;
        if (ctx == null) return false;
        AudioManager am = (AudioManager) ctx.getSystemService(Context.AUDIO_SERVICE);
        if (am == null) return false;
        try {
            boolean btAllowed = canUseBluetooth(ctx);
            // Only what a call can use: a speaker made for music is no headset, and choosing it falls back to the earpiece.
            List<AudioDeviceInfo> usable = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S
                ? am.getAvailableCommunicationDevices()
                : Arrays.asList(am.getDevices(AudioManager.GET_DEVICES_OUTPUTS));
            for (AudioDeviceInfo out : usable) {
                if (isCallHeadset(out.getType(), btAllowed)) return true;
            }
        } catch (RuntimeException ignored) {
        }
        return false;
    }

    static boolean isCallHeadset(int type, boolean btAllowed) {
        if (type == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP) return false;
        return isWiredType(type) || (btAllowed && isBluetoothType(type));
    }

    /** Where the sound of the call may go now, as far as this Android lets one choose. */
    public static List<AudioOutput> outputs() {
        Context ctx = appContext;
        AudioManager am = ctx != null ? (AudioManager) ctx.getSystemService(Context.AUDIO_SERVICE) : null;
        if (am == null) return Collections.emptyList();
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && CallPlugin.isInCall()) {
                List<AudioOutput> told = RooftopConnectionService.outputs();
                if (told != null && !told.isEmpty()) return told;
            }
            List<AudioOutput> found = new ArrayList<>();
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                AudioDeviceInfo current = am.getCommunicationDevice();
                boolean btAllowed = canUseBluetooth(ctx);
                for (AudioDeviceInfo dev : am.getAvailableCommunicationDevices()) {
                    String kind = kindOf(dev.getType());
                    if (kind == null || ("bluetooth".equals(kind) && !btAllowed)) continue;
                    String name = "bluetooth".equals(kind) ? dev.getProductName().toString() : null;
                    found.add(new AudioOutput(String.valueOf(dev.getId()), kind, name, current != null && current.getId() == dev.getId()));
                }
                return found;
            }
            String route = detectRoute(am);
            String away = "speaker".equals(route) ? "earpiece" : route;
            found.add(new AudioOutput("speaker", "speaker", null, "speaker".equals(route)));
            found.add(new AudioOutput(away, away, null, away.equals(route)));
            return found;
        } catch (RuntimeException ignored) {
            return Collections.emptyList();
        }
    }

    /** Sends the sound of the call there, and takes the microphone of the same device. */
    public static void choose(AudioOutput output) {
        boolean speaker = "speaker".equals(output.getKind());
        desiredSpeaker = speaker;
        movedAtMs = SystemClock.elapsedRealtime();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && CallPlugin.isInCall() && RooftopConnectionService.choose(output)) return;
        Context ctx = appContext;
        AudioManager am = ctx != null ? (AudioManager) ctx.getSystemService(Context.AUDIO_SERVICE) : null;
        if (am == null) return;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            try {
                for (AudioDeviceInfo dev : am.getAvailableCommunicationDevices()) {
                    if (!String.valueOf(dev.getId()).equals(output.getId())) continue;
                    am.setMode(AudioManager.MODE_IN_COMMUNICATION);
                    am.setCommunicationDevice(dev);
                    emitRoute(am);
                    return;
                }
            } catch (RuntimeException ignored) {
            }
        }
        setSpeaker(speaker);
    }

    /** How long the sound has gone to the same place, among the same devices. */
    public static long sinceMovedMs() {
        Context ctx = appContext;
        if (ctx != null) follow((AudioManager) ctx.getSystemService(Context.AUDIO_SERVICE));
        return SystemClock.elapsedRealtime() - movedAtMs;
    }

    private static void follow(AudioManager am) {
        if (am == null) return;
        List<Integer> devices = new ArrayList<>();
        for (AudioDeviceInfo device : am.getDevices(AudioManager.GET_DEVICES_OUTPUTS)) devices.add(device.getId());
        Collections.sort(devices);
        String next = detectRoute(am) + " " + devices;
        if (next.equals(amid)) return;
        amid = next;
        movedAtMs = SystemClock.elapsedRealtime();
    }

    private static String kindOf(int type) {
        if (isBluetoothType(type)) return "bluetooth";
        if (isWiredType(type)) return "wired";
        if (type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER) return "speaker";
        if (type == AudioDeviceInfo.TYPE_BUILTIN_EARPIECE) return "earpiece";
        return null;
    }

    public static String setSpeaker(boolean on) {
        movedAtMs = SystemClock.elapsedRealtime();
        desiredSpeaker = on;
        Context ctx = appContext;
        if (ctx == null) return on ? "speaker" : "earpiece";
        AudioManager am = (AudioManager) ctx.getSystemService(Context.AUDIO_SERVICE);
        if (am == null) return on ? "speaker" : "earpiece";
        try {
            boolean routedViaTelecom = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                && CallPlugin.isInCall()
                && RooftopConnectionService.hasActiveConnection()
                && RooftopConnectionService.applySpeakerRoute(on);
            if (!routedViaTelecom) {
                am.setMode(AudioManager.MODE_IN_COMMUNICATION);
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    List<AudioDeviceInfo> devices = am.getAvailableCommunicationDevices();
                    if (on) {
                        for (AudioDeviceInfo dev : devices) {
                            if (dev.getType() == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER) {
                                am.setCommunicationDevice(dev);
                                break;
                            }
                        }
                    } else {
                        AudioDeviceInfo preferred = null;
                        boolean btAllowed = canUseBluetooth(ctx);
                        for (AudioDeviceInfo dev : devices) {
                            int type = dev.getType();
                            if (btAllowed && isBluetoothType(type)) {
                                preferred = dev;
                                break;
                            }
                            if (isWiredType(type)) {
                                preferred = dev;
                            } else if (preferred == null && type == AudioDeviceInfo.TYPE_BUILTIN_EARPIECE) {
                                preferred = dev;
                            }
                        }
                        if (preferred != null) am.setCommunicationDevice(preferred);
                        else am.clearCommunicationDevice();
                    }
                } else {
                    @SuppressWarnings("deprecation")
                    Runnable toggle = () -> am.setSpeakerphoneOn(on);
                    toggle.run();
                }
            }
        } catch (RuntimeException ignored) {
        }
        String route = detectRoute(am);
        emitRoute(am);
        return route;
    }

    public static void resetAudioRouting() {
        desiredSpeaker = null;
        Context ctx = appContext;
        if (ctx == null) return;
        AudioManager am = (AudioManager) ctx.getSystemService(Context.AUDIO_SERVICE);
        if (am == null) return;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                am.clearCommunicationDevice();
            } else {
                @SuppressWarnings("deprecation")
                Runnable reset = () -> {
                    am.stopBluetoothSco();
                    am.setBluetoothScoOn(false);
                    am.setSpeakerphoneOn(false);
                };
                reset.run();
            }
            am.setMode(AudioManager.MODE_NORMAL);
        } catch (RuntimeException ignored) {
        }
    }

    private static boolean canUseBluetooth(Context ctx) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return true;
        return ContextCompat.checkSelfPermission(ctx, Manifest.permission.BLUETOOTH_CONNECT) == PackageManager.PERMISSION_GRANTED;
    }

    private static boolean isBluetoothType(int type) {
        if (type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO || type == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP) return true;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            return type == AudioDeviceInfo.TYPE_BLE_HEADSET
                || type == AudioDeviceInfo.TYPE_BLE_SPEAKER
                || type == AudioDeviceInfo.TYPE_HEARING_AID;
        }
        return false;
    }

    private static boolean isWiredType(int type) {
        return type == AudioDeviceInfo.TYPE_WIRED_HEADSET
            || type == AudioDeviceInfo.TYPE_WIRED_HEADPHONES
            || type == AudioDeviceInfo.TYPE_USB_HEADSET
            || type == AudioDeviceInfo.TYPE_USB_DEVICE;
    }

    private static String detectRoute(AudioManager am) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && CallPlugin.isInCall()) {
            String telecomRoute = RooftopConnectionService.getActiveRouteKind();
            if (telecomRoute != null) return telecomRoute;
        }
        if (am == null) return "earpiece";
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                AudioDeviceInfo current = am.getCommunicationDevice();
                if (current != null) {
                    String kind = kindOf(current.getType());
                    if (kind != null) return kind;
                }
            }
            AudioDeviceInfo[] outputs = am.getDevices(AudioManager.GET_DEVICES_OUTPUTS);
            for (AudioDeviceInfo out : outputs) {
                if (isWiredType(out.getType())) return "wired";
            }
            @SuppressWarnings("deprecation")
            boolean speaker = am.isSpeakerphoneOn();
            return speaker ? "speaker" : "earpiece";
        } catch (RuntimeException ignored) {
            return "earpiece";
        }
    }

    private static void emitRoute(AudioManager am) {
        follow(am);
        RouteListener l = listener;
        if (l != null) l.onRouteChanged(detectRoute(am));
    }
}
