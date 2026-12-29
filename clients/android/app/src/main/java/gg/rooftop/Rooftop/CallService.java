package gg.rooftop.Rooftop;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import androidx.core.app.NotificationChannelCompat;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.app.Person;
import androidx.core.app.ServiceCompat;

/**
 * Ongoing call foreground service for Rooftop voice rooms and calls.
 * Keeps the microphone, network, and processor awake with the screen off (Android 14+ requires an active
 * microphone/mediaPlayback foreground service alongside self-managed Telecom) and displays a native ongoing
 * CallStyle notification with live duration, Mute toggle, Speaker toggle, and one-tap Hang Up.
 */
public class CallService extends Service {

    static final String SESSION_ID = "sessionId";
    static final String TITLE = "title";
    static final String SUBTITLE = "subtitle";
    static final String LEAVE = "leave";
    static final String VIDEO = "video";
    static final String MUTED = "muted";
    static final String SPEAKER = "speaker";
    private static final String CHANNEL = "call";
    private static final String PRESSED = "gg.rooftop.Rooftop.LEAVE";
    private static final String TOGGLE_MUTE = "gg.rooftop.Rooftop.TOGGLE_MUTE";
    private static final String TOGGLE_SPEAKER = "gg.rooftop.Rooftop.TOGGLE_SPEAKER";
    private static final String STOP_SHARING = "gg.rooftop.Rooftop.STOP_SHARING";
    private static final int SHOWN = 1;

    /** Notified when the user taps Hang Up / Leave on the ongoing call notification. */
    static Runnable onLeave;
    /** Notified when the user taps Mute / Unmute on the ongoing call notification. */
    static Runnable onToggleMute;
    /** Notified when the user taps Speaker / Earpiece on the ongoing call notification. */
    static Runnable onToggleSpeaker;
    /** Notified when the user taps Stop sharing on the ongoing call notification. */
    static Runnable onStopSharing;
    /** Whether the screen is shown in the call, and who waits to hear that Android agreed. */
    static volatile boolean sharing;
    static volatile androidx.core.util.Consumer<Boolean> onSharing;

    private PowerManager.WakeLock processor;
    private WifiManager.WifiLock wifi;
    private int currentSessionId = -1;
    private long startedAtMs = 0L;

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null) {
            stopSelf();
            return START_NOT_STICKY;
        }
        String action = intent.getAction();
        if (PRESSED.equals(action)) {
            Runnable leaveCb = onLeave;
            if (leaveCb != null) leaveCb.run();
            stopSelf();
            return START_NOT_STICKY;
        }
        if (TOGGLE_MUTE.equals(action)) {
            Runnable muteCb = onToggleMute;
            if (muteCb != null) muteCb.run();
            return START_NOT_STICKY;
        }
        if (TOGGLE_SPEAKER.equals(action)) {
            Runnable spkCb = onToggleSpeaker;
            if (spkCb != null) spkCb.run();
            return START_NOT_STICKY;
        }
        if (STOP_SHARING.equals(action)) {
            Runnable stopCb = onStopSharing;
            if (stopCb != null) stopCb.run();
            return START_NOT_STICKY;
        }
        int sessionId = intent.getIntExtra(SESSION_ID, 0);
        if (startedAtMs == 0L || (sessionId > 0 && sessionId != currentSessionId)) {
            currentSessionId = sessionId;
            startedAtMs = System.currentTimeMillis();
        }
        String title = intent.getStringExtra(TITLE);
        if (title == null || title.trim().isEmpty()) {
            title = CallModeCore.DEFAULT_NAME;
        }
        String subtitle = intent.getStringExtra(SUBTITLE);
        String leave = intent.getStringExtra(LEAVE);
        if (leave == null || leave.trim().isEmpty()) {
            leave = "Disconnect";
        }
        boolean video = intent.getBooleanExtra(VIDEO, false);
        boolean muted = intent.getBooleanExtra(MUTED, false);
        boolean speaker = intent.getBooleanExtra(SPEAKER, true);

        // Microphone type only once granted: Android 14+ throws SecurityException if requested without permission.
        // Camera capture only runs in the foreground (Play Console FGS declaration covers microphone + mediaPlayback).
        boolean mic = checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED;
        int types = ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
            | (mic ? ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE : 0);
        boolean told = sharing;
        if (told) {
            try {
                ServiceCompat.startForeground(
                    this,
                    SHOWN,
                    notification(title, subtitle, leave, video, muted, speaker, startedAtMs),
                    types | ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION
                );
            } catch (RuntimeException refused) {
                told = false;
                sharing = false;
            }
        }
        if (!told) {
            ServiceCompat.startForeground(this, SHOWN, notification(title, subtitle, leave, video, muted, speaker, startedAtMs), types);
        }
        androidx.core.util.Consumer<Boolean> waiting = onSharing;
        if (waiting != null) {
            onSharing = null;
            waiting.accept(told);
        }
        hold();
        return START_NOT_STICKY;
    }

    private Notification notification(
        String title,
        String subtitle,
        String leave,
        boolean video,
        boolean muted,
        boolean speaker,
        long whenMs
    ) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) {
                NotificationChannel ch = new NotificationChannel(
                    CHANNEL,
                    getString(R.string.call_channel_ongoing),
                    NotificationManager.IMPORTANCE_LOW
                );
                ch.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
                nm.createNotificationChannel(ch);
            }
        } else {
            NotificationManagerCompat.from(this).createNotificationChannel(
                new NotificationChannelCompat.Builder(CHANNEL, NotificationManagerCompat.IMPORTANCE_LOW)
                    .setName(getString(R.string.call_channel_ongoing))
                    .build()
            );
        }
        int flags = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;
        Intent back = new Intent(this, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        Intent out = new Intent(this, CallService.class).setAction(PRESSED);
        Intent muteIntent = new Intent(this, CallService.class).setAction(TOGGLE_MUTE);
        Intent speakerIntent = new Intent(this, CallService.class).setAction(TOGGLE_SPEAKER);
        PendingIntent contentIntent = PendingIntent.getActivity(this, 0, back, flags);
        PendingIntent hangUpIntent = PendingIntent.getService(this, 1, out, flags);
        PendingIntent mutePi = PendingIntent.getService(this, 2, muteIntent, flags);
        PendingIntent speakerPi = PendingIntent.getService(this, 3, speakerIntent, flags);
        PendingIntent stopPi = PendingIntent.getService(this, 4, new Intent(this, CallService.class).setAction(STOP_SHARING), flags);

        NotificationCompat.Builder builder = new NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_call)
            .setColor(0xff6c5bff)
            .setContentTitle(title)
            .setContentIntent(contentIntent)
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setOngoing(true)
            .setSilent(true)
            .setWhen(whenMs)
            .setShowWhen(true)
            .setUsesChronometer(true)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .addAction(0, getString(muted ? R.string.call_action_unmute : R.string.call_action_mute), mutePi)
            .addAction(0, getString(sharing ? R.string.call_action_stop_sharing : speaker ? R.string.call_action_earpiece : R.string.call_action_speaker), sharing ? stopPi : speakerPi);

        if (subtitle != null && !subtitle.trim().isEmpty()) {
            builder.setContentText(subtitle);
        }

        try {
            Person caller = new Person.Builder().setName(title).setImportant(true).build();
            NotificationCompat.CallStyle callStyle = NotificationCompat.CallStyle.forOngoingCall(caller, hangUpIntent)
                .setIsVideo(video);
            builder.setStyle(callStyle);
        } catch (RuntimeException fallback) {
            builder.addAction(0, leave, hangUpIntent);
        }
        return builder.build();
    }

    /** The processor and the radio stay awake: asleep between two packets, a voice arrives in bursts. */
    private void hold() {
        if (processor != null) return;
        PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
        if (pm != null) {
            processor = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "rooftop:call");
            processor.setReferenceCounted(false);
            processor.acquire();
        }
        WifiManager wm = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
        if (wm != null) {
            @SuppressWarnings("deprecation")
            WifiManager.WifiLock lock = wm.createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "rooftop:call");
            wifi = lock;
            wifi.setReferenceCounted(false);
            wifi.acquire();
        }
    }

    @Override
    public void onDestroy() {
        startedAtMs = 0L;
        currentSessionId = -1;
        if (processor != null && processor.isHeld()) processor.release();
        processor = null;
        if (wifi != null && wifi.isHeld()) wifi.release();
        wifi = null;
        super.onDestroy();
    }
}
