package gg.rooftop.Rooftop;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.media.AudioAttributes;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import android.service.notification.StatusBarNotification;
import android.util.Base64;
import androidx.core.app.NotificationChannelCompat;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.app.Person;
import androidx.core.app.RemoteInput;
import androidx.core.content.pm.ShortcutInfoCompat;
import androidx.core.content.pm.ShortcutManagerCompat;
import androidx.core.graphics.drawable.IconCompat;
import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;
import gg.rooftop.Rooftop.core.net.AndroidErrorReporter;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import javax.crypto.Cipher;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * zero-knowledge E2EE push handler for Rooftop Android:
 * - AES-256-GCM sealed payload (`data.c`) decrypted only on-device (Google sees zero sender/content).
 * - Separate notification channels: `calls` (ringtone), `messages` (DMs), `mentions` (server @mentions).
 * - Incoming calls use Android 12-16 `CallStyle.forIncomingCall` with looping ringtone + Answer/Decline.
 * - Messages stack unread history in `MessagingStyle`, publish Conversation shortcuts, post a
 *   `GroupSummary` when 2+ threads are active, and expose inline `RemoteInput` Quick Reply + Mark as read.
 */
public class PushService extends FirebaseMessagingService {

    public static final String OPEN = "gg.rooftop.Rooftop.open";
    public static final String EXTRA_INTERNAL_TOKEN = "gg.rooftop.Rooftop.internal_token";
    public static final String KEY_TEXT_REPLY = "rooftop_reply_text";

    /**
     * Per-install random 256-bit secret kept in backup-excluded MODE_PRIVATE storage so exported
     * MainActivity rejects spoofed `gg.rooftop.Rooftop.open` / `call_answer:` / widget intents.
     */
    public static synchronized String internalToken(Context context) {
        SharedPreferences prefs = context.getApplicationContext().getSharedPreferences(PREFS_INTERNAL_INTENT, MODE_PRIVATE);
        String existing = prefs.getString(KEY_INTERNAL_TOKEN, null);
        if (existing != null && existing.length() == 64) return existing;
        byte[] raw = new byte[32];
        new SecureRandom().nextBytes(raw);
        StringBuilder sb = new StringBuilder(64);
        for (byte b : raw) sb.append(String.format(java.util.Locale.US, "%02x", b & 0xff));
        String created = sb.toString();
        prefs.edit().putString(KEY_INTERNAL_TOKEN, created).commit();
        return created;
    }

    public static boolean isTrustedInternalIntent(Context context, Intent intent) {
        if (context == null || intent == null) return false;
        String got = intent.getStringExtra(EXTRA_INTERNAL_TOKEN);
        if (got == null || got.length() != 64) return false;
        String expected = internalToken(context);
        return java.security.MessageDigest.isEqual(
            got.getBytes(StandardCharsets.UTF_8),
            expected.getBytes(StandardCharsets.UTF_8)
        );
    }
    static final int ID = 1;
    static final int SUMMARY_ID = 2;
    static final String CHANNEL_MESSAGES = "messages_v2";
    static final String CHANNEL_MENTIONS = "mentions_v2";
    private static final String CHANNEL_CALLS = "calls";
    static final String LEGACY_CHANNEL_MESSAGES = "messages";
    static final String LEGACY_CHANNEL_MENTIONS = "mentions";
    static final String SOUND_MESSAGE_RAW_NAME = "notify_message";
    static final String SOUND_MENTION_RAW_NAME = "notify_mention";
    private static final String GROUP_MESSAGES = "rooftop.messages";
    private static final String PREFS_PUSH = "rooftop.push";
    private static final String PREFS_INTERNAL_INTENT = "rooftop.internal_intent";
    private static final String KEY_INTERNAL_TOKEN = "token_v1";
    private static final String KEY_E2EE_DMS = "e2ee_dms";
    private static final int MAX_STACKED_MESSAGES = 8;
    private static final String LINE_COUNT = "gg.rooftop.line.count";
    private static final String LINE_PUSH_ID = "gg.rooftop.line.push";

    public interface LiveActionBridge {
        boolean onQuickReply(String targetId, String text);
        boolean onMarkRead(String targetId);
        void onCallDeclined(String targetId);
    }

    private static volatile LiveActionBridge liveBridge;

    public static void setLiveActionBridge(LiveActionBridge bridge) {
        liveBridge = bridge;
    }

    public static LiveActionBridge getLiveActionBridge() {
        return liveBridge;
    }

    /** Keep local record of E2EE DM ids so plaintext RemoteInput quick-reply is never offered on E2EE DMs. */
    public static void syncE2eeDmTargets(Context context, Set<String> targets) {
        if (context == null) return;
        SharedPreferences kept = context.getApplicationContext().getSharedPreferences(PREFS_PUSH, MODE_PRIVATE);
        kept.edit().putStringSet(KEY_E2EE_DMS, targets != null ? new HashSet<>(targets) : new HashSet<>()).apply();
    }

    public static boolean isE2eeDm(Context context, String targetId) {
        if (context == null || targetId == null || targetId.isEmpty()) return false;
        SharedPreferences kept = context.getApplicationContext().getSharedPreferences(PREFS_PUSH, MODE_PRIVATE);
        Set<String> set = kept.getStringSet(KEY_E2EE_DMS, null);
        return set != null && set.contains(targetId);
    }

    /** Cancel an active conversation or room notification when the user opens it inside the app. */
    public static void cancelForKey(Context context, String key) {
        cancelForKey(context, key, false);
    }

    /** The ringtone is the call's notification: with {@code callStillRings}, opening its conversation leaves it. */
    public static void cancelForKey(Context context, String key, boolean callStillRings) {
        if (key != null && !key.isEmpty()) cancelTags(context, tagsWhenOpened(key, callStillRings));
    }

    /** Read on another device: only its messages' notification goes. A call still rings, a friend request still waits. */
    public static void cancelRead(Context context, String withId) {
        if (withId != null && !withId.isEmpty()) cancelTags(context, tagsWhenRead(withId));
    }

    /** Stops the calls that no longer ring: they ended, or were taken elsewhere, while the app was away. */
    public static void cancelEndedCalls(Context context, java.util.Set<String> ringing) {
        if (context == null) return;
        NotificationManager sys = (NotificationManager) context.getApplicationContext().getSystemService(Context.NOTIFICATION_SERVICE);
        if (sys == null) return;
        List<String> shown = new java.util.ArrayList<>();
        try {
            for (StatusBarNotification sbn : sys.getActiveNotifications()) if (sbn.getId() == ID) shown.add(sbn.getTag());
        } catch (RuntimeException ignored) {
            return;
        }
        List<String> ended = endedCallTags(shown, ringing);
        if (!ended.isEmpty()) cancelTags(context, ended);
    }

    static List<String> endedCallTags(List<String> shown, java.util.Set<String> ringing) {
        List<String> ended = new java.util.ArrayList<>();
        for (String tag : shown) {
            if (tag != null && tag.startsWith("call:") && !ringing.contains(tag.substring(5))) ended.add(tag);
        }
        return ended;
    }

    static List<String> tagsWhenOpened(String key) {
        if (!key.startsWith("dm:")) return Collections.singletonList(threadTagFor(key));
        String target = key.substring(3);
        return Arrays.asList(key, "call:" + target, "friend:" + target);
    }

    static List<String> tagsWhenOpened(String key, boolean callStillRings) {
        if (!callStillRings || !key.startsWith("dm:")) return tagsWhenOpened(key);
        return Arrays.asList(key, "friend:" + key.substring(3));
    }

    static List<String> tagsWhenRead(String withId) {
        return Collections.singletonList("dm:" + withId);
    }

    private static void cancelTags(Context context, List<String> tags) {
        if (context == null) return;
        NotificationManagerCompat nm = NotificationManagerCompat.from(context.getApplicationContext());
        for (String tag : tags) nm.cancel(tag, ID);
        refreshGroupSummaryAfterCancel(context.getApplicationContext());
    }

    /** Cancel all active room/mention notifications for a channel across key variants (`room:`, `tag:`, `msg:`). */
    public static void cancelForRoom(Context context, String channelId, String serverBase) {
        if (context == null || channelId == null || channelId.isEmpty()) return;
        String cleanBase = serverBase != null ? serverBase.replaceAll("/+$", "") : "";
        NotificationManagerCompat nm = NotificationManagerCompat.from(context.getApplicationContext());
        if (!cleanBase.isEmpty()) {
            nm.cancel("room:" + channelId + ":" + cleanBase, ID);
            nm.cancel("tag:" + channelId + ":" + cleanBase, ID);
            nm.cancel("msg:" + channelId + ":" + cleanBase, ID);
        }
        NotificationManager sys = (NotificationManager) context.getApplicationContext().getSystemService(Context.NOTIFICATION_SERVICE);
        if (sys != null) {
            try {
                for (StatusBarNotification sbn : sys.getActiveNotifications()) {
                    String t = sbn.getTag();
                    if (sbn.getId() == ID && t != null && (t.startsWith("room:" + channelId + ":") || t.startsWith("tag:" + channelId + ":") || t.startsWith("msg:" + channelId + ":"))) {
                        nm.cancel(t, ID);
                    }
                }
            } catch (RuntimeException ignored) {
            }
        }
        refreshGroupSummaryAfterCancel(context.getApplicationContext());
    }

    /** Cancel all active room/mention notifications belonging to a server (e.g. mark server read or read synced from desktop). */
    public static void cancelForServer(Context context, String serverBase) {
        if (context == null || serverBase == null || serverBase.isEmpty()) return;
        String cleanBase = serverBase.replaceAll("/+$", "");
        if (cleanBase.isEmpty()) return;
        NotificationManagerCompat nm = NotificationManagerCompat.from(context.getApplicationContext());
        NotificationManager sys = (NotificationManager) context.getApplicationContext().getSystemService(Context.NOTIFICATION_SERVICE);
        if (sys != null) {
            try {
                for (StatusBarNotification sbn : sys.getActiveNotifications()) {
                    String t = sbn.getTag();
                    if (sbn.getId() == ID && t != null && t.endsWith(":" + cleanBase) &&
                        (t.startsWith("room:") || t.startsWith("tag:") || t.startsWith("msg:"))) {
                        nm.cancel(t, ID);
                    }
                }
            } catch (RuntimeException ignored) {
            }
        }
        refreshGroupSummaryAfterCancel(context.getApplicationContext());
    }

    /** Cancel all active Rooftop push notifications (e.g. on sign-out). */
    public static void cancelAllNotifications(Context context) {
        if (context == null) return;
        NotificationManagerCompat.from(context.getApplicationContext()).cancelAll();
    }

    /** Made once, kept in this app's private storage. */
    static synchronized byte[] key(Context context) {
        SharedPreferences kept = context.getSharedPreferences(PREFS_PUSH, MODE_PRIVATE);
        String known = kept.getString("key", null);
        if (known != null) return Base64.decode(known, Base64.NO_WRAP);
        byte[] made = new byte[32];
        new SecureRandom().nextBytes(made);
        kept.edit().putString("key", Base64.encodeToString(made, Base64.NO_WRAP)).apply();
        return made;
    }

    @Override
    public void onNewToken(String token) {
        super.onNewToken(token);
        PushPlugin.onTokenRefreshed();
    }

    /** Collapse per-room @mention tags (`tag:<channel>:<msg>:<base>`) into one room thread (`tag:<channel>:<base>`). */
    static String threadTagFor(String key) {
        if (key != null && key.startsWith("tag:")) {
            String[] parts = key.split(":", 4);
            if (parts.length == 4) {
                return "tag:" + parts[1] + ":" + parts[3];
            }
        }
        return key == null ? "" : key;
    }

    /**
     * Android 14+ (API 34+) rejects non-FGS CallStyle notifications with IllegalArgumentException
     * whenever USE_FULL_SCREEN_INTENT is not granted (Play Store restricts FSI by default).
     */
    static boolean shouldUseCallStyle(int sdkInt, boolean canUseFullScreenIntent) {
        return sdkInt < 34 || canUseFullScreenIntent;
    }

    /** Decrypt a sealed cross-device silent clear payload (`data.x` -> `{ "clear": [...] }`). */
    static List<String> decryptClearPayloadBytes(byte[] secretKey, byte[] all) {
        if (secretKey == null || secretKey.length != 32 || all == null || all.length <= 28) {
            return Collections.emptyList();
        }
        try {
            Cipher box = Cipher.getInstance("AES/GCM/NoPadding");
            box.init(Cipher.DECRYPT_MODE, new SecretKeySpec(secretKey, "AES"), new GCMParameterSpec(128, all, 0, 12));
            JSONObject obj = new JSONObject(new String(box.doFinal(all, 12, all.length - 12), StandardCharsets.UTF_8));
            JSONArray arr = obj.optJSONArray("clear");
            if (arr == null || arr.length() == 0) return Collections.emptyList();
            List<String> out = new ArrayList<>(arr.length());
            for (int i = 0; i < arr.length(); i++) {
                String k = arr.optString(i, "").trim();
                if (!k.isEmpty()) out.add(k);
            }
            return out;
        } catch (Exception ignored) {
            return Collections.emptyList();
        }
    }

    /** Parse a single clear key into `[kind, target, serverBase]` for deterministic routing and unit tests. */
    static String[] parseClearKey(String key) {
        if (key == null) return null;
        String clean = key.trim();
        if (clean.startsWith("dm:") && clean.length() > 3) {
            return new String[] { "dm", clean.substring(3), "" };
        }
        if (clean.startsWith("space:") && clean.length() > 6) {
            return new String[] { "space", "", clean.substring(6).replaceAll("/+$", "") };
        }
        if (clean.startsWith("room:") || clean.startsWith("tag:")) {
            String[] parts = clean.split(":", 3);
            if (parts.length == 3 && !parts[1].isEmpty()) {
                return new String[] { "room", parts[1], parts[2].replaceAll("/+$", "") };
            }
            if (parts.length == 2 && !parts[1].isEmpty()) {
                return new String[] { "room", parts[1], "" };
            }
        }
        return null;
    }

    /** Dismiss notifications already read on another device (PC/Web/other phone) without waking or alerting the user. */
    public static void cancelClearedKeys(Context context, List<String> keys) {
        if (context == null || keys == null || keys.isEmpty()) return;
        for (String key : keys) {
            String[] parsed = parseClearKey(key);
            if (parsed == null) continue;
            switch (parsed[0]) {
                case "dm":
                    cancelRead(context, parsed[1]);
                    break;
                case "room":
                    cancelForRoom(context, parsed[1], parsed[2]);
                    break;
                case "space":
                    cancelForServer(context, parsed[2]);
                    break;
                default:
                    break;
            }
        }
    }

    @Override
    public void onMessageReceived(RemoteMessage message) {
        String clearSealed = message.getData().get("x");
        if (clearSealed != null) {
            try {
                List<String> clearKeys = decryptClearPayloadBytes(key(this), Base64.decode(clearSealed, Base64.NO_WRAP));
                cancelClearedKeys(this, clearKeys);
            } catch (RuntimeException ignored) {
            }
            return;
        }
        String sealed = message.getData().get("c");
        if (sealed == null) return;
        final String key;
        final String title;
        final String body;
        final boolean quiet;
        try {
            byte[] all = Base64.decode(sealed, Base64.NO_WRAP);
            Cipher box = Cipher.getInstance("AES/GCM/NoPadding");
            box.init(Cipher.DECRYPT_MODE, new SecretKeySpec(key(this), "AES"), new GCMParameterSpec(128, all, 0, 12));
            JSONObject said = new JSONObject(new String(box.doFinal(all, 12, all.length - 12), StandardCharsets.UTF_8));
            key = said.getString("key");
            title = said.getString("title");
            body = said.getString("body");
            quiet = said.optBoolean("quiet", false);
        } catch (Exception badBox) {
            // Key mismatch (e.g. backup restore / reinstall): report to Zenhook, re-sync fresh key immediately,
            // and still alert safely so pushes never vanish silently. A quiet update (`q`) stays quiet even here.
            AndroidErrorReporter.report("android_push", "push_decrypt_failed", badBox);
            PushPlugin.onTokenRefreshed();
            show("fallback", getString(R.string.app_name), getString(R.string.push_fallback_body), "1".equals(message.getData().get("q")), message.getMessageId());
            return;
        }
        try {
            show(key, title, body, quiet, message.getMessageId());
        } catch (RuntimeException postErr) {
            AndroidErrorReporter.report("android_push", "push_post_failed", postErr);
        }
    }

    /**
     * Build a stable Android resource-name URI (`android.resource://<pkg>/raw/<name>`) rather than
     * a numeric `R.raw.*` ID, which shifts across APK releases and causes Android's persisted
     * NotificationChannel record to play the wrong raw audio file or a harsh fallback tone.
     */
    static Uri rawSoundUri(String packageName, String rawName) {
        return Uri.parse(ContentResolver.SCHEME_ANDROID_RESOURCE + "://" + packageName + "/raw/" + rawName);
    }

    /**
     * Decide which sound string a migrated channel should keep:
     * - `null` (user explicitly silenced the legacy channel) stays `null`
     * - a custom sound outside our app's `android.resource://<pkg>/` namespace stays intact
     * - our old/broken `android.resource://<pkg>/...` sound upgrades to the new canonical sound
     */
    static String resolveMigratedSoundUri(String legacySoundUri, String packageName, String targetSoundUri) {
        if (legacySoundUri == null) return null;
        String appResPrefix = ContentResolver.SCHEME_ANDROID_RESOURCE + "://" + packageName + "/";
        if (legacySoundUri.startsWith(appResPrefix)) return targetSoundUri;
        return legacySoundUri;
    }

    /** Ensure notification channels exist with current app sounds while preserving legacy user overrides. */
    public static void ensureChannels(Context context) {
        if (context == null) return;
        Context app = context.getApplicationContext();
        NotificationManagerCompat manager = NotificationManagerCompat.from(app);
        ensureChannels(app, manager);
    }

    private static void createOrMigrateSoundChannel(
        Context context,
        NotificationManagerCompat manager,
        NotificationManager sysManager,
        String newId,
        String legacyId,
        String name,
        String targetRawName,
        AudioAttributes defaultAttrs
    ) {
        String pkg = context.getPackageName();
        String targetUriStr = ContentResolver.SCHEME_ANDROID_RESOURCE + "://" + pkg + "/raw/" + targetRawName;
        Uri soundUri = Uri.parse(targetUriStr);
        int importance = NotificationManagerCompat.IMPORTANCE_HIGH;
        AudioAttributes attrs = defaultAttrs;

        NotificationChannel legacy = null;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && sysManager != null) {
            legacy = sysManager.getNotificationChannel(legacyId);
        }

        NotificationChannelCompat.Builder builder = new NotificationChannelCompat.Builder(
            newId,
            legacy != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O ? legacy.getImportance() : importance
        ).setName(name);

        if (legacy != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Uri oldSound = legacy.getSound();
            String resolved = resolveMigratedSoundUri(oldSound != null ? oldSound.toString() : null, pkg, targetUriStr);
            AudioAttributes oldAttrs = legacy.getAudioAttributes();
            builder.setSound(resolved != null ? Uri.parse(resolved) : null, oldAttrs != null ? oldAttrs : attrs);
            builder.setVibrationEnabled(legacy.shouldVibrate());
            long[] pattern = legacy.getVibrationPattern();
            if (pattern != null) builder.setVibrationPattern(pattern);
            builder.setLightsEnabled(legacy.shouldShowLights());
            builder.setLightColor(legacy.getLightColor());
            builder.setShowBadge(legacy.canShowBadge());
        } else {
            builder.setSound(soundUri, attrs);
        }

        manager.createNotificationChannel(builder.build());
        if (legacy != null) {
            manager.deleteNotificationChannel(legacyId);
        }
    }

    private static void ensureChannels(Context context, NotificationManagerCompat manager) {
        NotificationManager sysManager = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        AudioAttributes msgAttrs = new AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_NOTIFICATION)
            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
            .build();
        createOrMigrateSoundChannel(
            context,
            manager,
            sysManager,
            CHANNEL_MESSAGES,
            LEGACY_CHANNEL_MESSAGES,
            context.getString(R.string.push_channel),
            SOUND_MESSAGE_RAW_NAME,
            msgAttrs
        );
        createOrMigrateSoundChannel(
            context,
            manager,
            sysManager,
            CHANNEL_MENTIONS,
            LEGACY_CHANNEL_MENTIONS,
            context.getString(R.string.push_channel_mentions),
            SOUND_MENTION_RAW_NAME,
            msgAttrs
        );
        Uri ringSound = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE);
        AudioAttributes ringAttrs = new AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
            .build();
        manager.createNotificationChannel(
            new NotificationChannelCompat.Builder(CHANNEL_CALLS, NotificationManagerCompat.IMPORTANCE_HIGH)
                .setName(context.getString(R.string.push_channel_calls))
                .setSound(ringSound, ringAttrs)
                .setVibrationEnabled(true)
                .setVibrationPattern(new long[] {0L, 450L, 350L, 450L})
                .build()
        );
    }

    /** `quiet`: an update of a room's notification still shown, which does not ring again (setOnlyAlertOnce). */
    void show(String key, String title, String body, boolean quiet, String pushId) {
        NotificationManagerCompat manager = NotificationManagerCompat.from(this);
        ensureChannels(this, manager);
        if (!manager.areNotificationsEnabled()) return;

        String notifTag = threadTagFor(key);
        boolean isCall = key != null && key.startsWith("call:");
        boolean isMention = key != null && (key.startsWith("tag:") || key.startsWith("msg:") || key.startsWith("room:") || key.startsWith("at:"));
        boolean isDm = key != null && key.startsWith("dm:");
        String senderName = (title != null && !title.trim().isEmpty()) ? title.trim() : getString(R.string.app_name);
        String bodyText = body != null ? body : "";

        IconCompat avatarIcon = buildInitialAvatarIcon(senderName);
        Person sender = new Person.Builder()
            .setName(senderName)
            .setKey(notifTag)
            .setIcon(avatarIcon)
            .setImportant(true)
            .build();

        if (isCall) {
            String targetId = key.substring(5);
            String internalTok = internalToken(this);
            Intent openCallIntent = new Intent(this, MainActivity.class)
                .setAction("gg.rooftop.Rooftop.OPEN_" + notifTag.hashCode())
                .putExtra(OPEN, "call:" + targetId)
                .putExtra(EXTRA_INTERNAL_TOKEN, internalTok)
                .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_NEW_TASK);
            PendingIntent openCallPi = PendingIntent.getActivity(
                this,
                (notifTag + ":open").hashCode(),
                openCallIntent,
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT
            );
            Intent answerIntent = new Intent(this, MainActivity.class)
                .setAction("gg.rooftop.Rooftop.ANSWER_" + notifTag.hashCode())
                .putExtra(OPEN, "call_answer:" + targetId)
                .putExtra(EXTRA_INTERNAL_TOKEN, internalTok)
                .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_NEW_TASK);
            PendingIntent answerPi = PendingIntent.getActivity(
                this,
                (notifTag + ":answer").hashCode(),
                answerIntent,
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT
            );
            Intent declineIntent = new Intent(this, PushDismissReceiver.class)
                .putExtra(PushDismissReceiver.EXTRA_TAG, notifTag)
                .putExtra(PushDismissReceiver.EXTRA_DECLINE_TARGET, targetId);
            PendingIntent declinePi = PendingIntent.getBroadcast(
                this,
                (notifTag + ":dismiss").hashCode(),
                declineIntent,
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT
            );

            NotificationManager sysNm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            boolean canUseFsi = Build.VERSION.SDK_INT < Build.VERSION_CODES.UPSIDE_DOWN_CAKE
                || (sysNm != null && sysNm.canUseFullScreenIntent());
            boolean tryCallStyle = shouldUseCallStyle(Build.VERSION.SDK_INT, canUseFsi);

            if (tryCallStyle) {
                try {
                    Notification built = buildIncomingCallNotification(sender, senderName, bodyText, openCallPi, answerPi, declinePi, true);
                    manager.notify(notifTag, ID, built);
                    return;
                } catch (IllegalArgumentException | SecurityException ignored) {
                    // OEM or OS revoked full-screen intent: fall back cleanly to Answer/Decline call notification.
                }
            }
            Notification fallback = buildIncomingCallNotification(sender, senderName, bodyText, openCallPi, answerPi, declinePi, false);
            manager.notify(notifTag, ID, fallback);
            return;
        }

        String channelId = isMention ? CHANNEL_MENTIONS : CHANNEL_MESSAGES;
        Intent openIntent = new Intent(this, MainActivity.class)
            .setAction("gg.rooftop.Rooftop.OPEN_" + notifTag.hashCode())
            .putExtra(OPEN, key)
            .putExtra(EXTRA_INTERNAL_TOKEN, internalToken(this))
            .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_NEW_TASK);
        PendingIntent openPi = PendingIntent.getActivity(
            this,
            notifTag.hashCode(),
            openIntent,
            PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT
        );

        String shortcutId = publishConversationShortcut(notifTag, senderName, sender, openIntent);

        // Stack unread messages. The same line again (an encrypted message only says that someone wrote) is counted
        // on that line instead of being written once more; the same push delivered twice changes nothing.
        NotificationCompat.MessagingStyle style = extractOrCreateMessagingStyle(notifTag, sender, isMention ? senderName : null);
        long nowMs = System.currentTimeMillis();
        List<NotificationCompat.MessagingStyle.Message> existing = style.getMessages();
        String lineText = bodyText;
        int count = 1;
        long lineAt = nowMs;
        String linePushId = pushId;
        NotificationCompat.MessagingStyle.Message last = existing.isEmpty() ? null : existing.get(existing.size() - 1);
        if (last != null && last.getText() != null && (last.getPerson() == null || notifTag.equals(last.getPerson().getKey()))) {
            int before = last.getExtras().getInt(LINE_COUNT, 1);
            if (last.getText().toString().equals(countedLine(bodyText, before))) {
                String lastPushId = last.getExtras().getString(LINE_PUSH_ID);
                boolean again = quiet || (pushId != null && pushId.equals(lastPushId));
                count = again ? before : before + 1;
                if (again) {
                    lineAt = last.getTimestamp();
                    linePushId = lastPushId;
                }
                lineText = countedLine(bodyText, count);
                existing.remove(existing.size() - 1);
            }
        }
        NotificationCompat.MessagingStyle.Message line = new NotificationCompat.MessagingStyle.Message(lineText, lineAt, sender);
        line.getExtras().putInt(LINE_COUNT, count);
        line.getExtras().putString(LINE_PUSH_ID, linePushId);
        style.addMessage(line);
        trimMessagingStyle(style);

        NotificationCompat.Builder builder = new NotificationCompat.Builder(this, channelId)
            .setSmallIcon(R.drawable.ic_call)
            .setColor(0xff6c5bff)
            .setContentTitle(senderName)
            .setContentText(lineText)
            .setStyle(style)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .setOnlyAlertOnce(quiet)
            .setGroup(GROUP_MESSAGES)
            .setContentIntent(openPi);

        if (shortcutId != null) {
            builder.setShortcutId(shortcutId);
        }

        if (isDm) {
            String targetId = key.substring(3);
            if (!targetId.isEmpty()) {
                // Inline RemoteInput Quick Reply (disabled on E2EE DMs so plaintext never leaks outside E2EE)
                if (!isE2eeDm(this, targetId)) {
                    RemoteInput remoteInput = new RemoteInput.Builder(KEY_TEXT_REPLY)
                        .setLabel(getString(R.string.push_action_reply_hint))
                        .build();
                    Intent replyIntent = new Intent(this, PushQuickActionReceiver.class)
                        .setAction(PushQuickActionReceiver.ACTION_REPLY)
                        .putExtra(PushQuickActionReceiver.EXTRA_TARGET_ID, targetId)
                        .putExtra(PushQuickActionReceiver.EXTRA_TAG, notifTag)
                        .putExtra(PushQuickActionReceiver.EXTRA_TITLE, senderName);
                    int replyFlags = PendingIntent.FLAG_UPDATE_CURRENT
                        | (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S ? PendingIntent.FLAG_MUTABLE : 0);
                    PendingIntent replyPi = PendingIntent.getBroadcast(
                        this,
                        (notifTag + ":reply").hashCode(),
                        replyIntent,
                        replyFlags
                    );
                    NotificationCompat.Action replyAction = new NotificationCompat.Action.Builder(
                        0,
                        getString(R.string.push_action_reply),
                        replyPi
                    )
                        .addRemoteInput(remoteInput)
                        .setSemanticAction(NotificationCompat.Action.SEMANTIC_ACTION_REPLY)
                        .setShowsUserInterface(false)
                        .build();
                    builder.addAction(replyAction);
                }

                // Mark as read action
                Intent readIntent = new Intent(this, PushQuickActionReceiver.class)
                    .setAction(PushQuickActionReceiver.ACTION_MARK_READ)
                    .putExtra(PushQuickActionReceiver.EXTRA_TARGET_ID, targetId)
                    .putExtra(PushQuickActionReceiver.EXTRA_TAG, notifTag);
                PendingIntent readPi = PendingIntent.getBroadcast(
                    this,
                    (notifTag + ":read").hashCode(),
                    readIntent,
                    PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT
                );
                NotificationCompat.Action readAction = new NotificationCompat.Action.Builder(
                    0,
                    getString(R.string.push_action_mark_read),
                    readPi
                )
                    .setSemanticAction(NotificationCompat.Action.SEMANTIC_ACTION_MARK_AS_READ)
                    .setShowsUserInterface(false)
                    .build();
                builder.addAction(readAction);
            }
        }

        manager.notify(notifTag, ID, builder.build());
        postGroupSummaryIfNeeded(this, manager, channelId);
    }

    private Notification buildIncomingCallNotification(
        Person sender,
        String senderName,
        String bodyText,
        PendingIntent openCallPi,
        PendingIntent answerPi,
        PendingIntent declinePi,
        boolean useCallStyle
    ) {
        NotificationCompat.Builder builder = new NotificationCompat.Builder(this, CHANNEL_CALLS)
            .setSmallIcon(R.drawable.ic_call)
            .setColor(0xff6c5bff)
            .setContentTitle(senderName)
            .setContentText(bodyText)
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setOngoing(true)
            // Opening the app is not answering: it rings until answered, declined or over.
            .setAutoCancel(false)
            .setTimeoutAfter(40_000L)
            .setContentIntent(openCallPi);

        if (useCallStyle) {
            builder.setFullScreenIntent(openCallPi, true);
            try {
                builder.setStyle(NotificationCompat.CallStyle.forIncomingCall(sender, declinePi, answerPi));
            } catch (RuntimeException fallback) {
                builder
                    .setStyle(new NotificationCompat.BigTextStyle().bigText(bodyText))
                    .addAction(0, getString(R.string.push_action_answer), answerPi)
                    .addAction(0, getString(R.string.push_action_dismiss), declinePi);
            }
        } else {
            builder
                .setStyle(new NotificationCompat.BigTextStyle().bigText(bodyText))
                .addAction(0, getString(R.string.push_action_answer), answerPi)
                .addAction(0, getString(R.string.push_action_dismiss), declinePi);
        }

        Notification built = builder.build();
        built.flags |= Notification.FLAG_INSISTENT;
        return built;
    }

    private NotificationCompat.MessagingStyle extractOrCreateMessagingStyle(String notifTag, Person sender, String conversationTitle) {
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) {
            try {
                for (StatusBarNotification sbn : nm.getActiveNotifications()) {
                    if (sbn.getId() == ID && notifTag.equals(sbn.getTag())) {
                        NotificationCompat.MessagingStyle prev =
                            NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(sbn.getNotification());
                        if (prev != null) {
                            return prev;
                        }
                    }
                }
            } catch (RuntimeException ignored) {
            }
        }
        NotificationCompat.MessagingStyle created = new NotificationCompat.MessagingStyle(sender);
        if (conversationTitle != null && !conversationTitle.isEmpty()) {
            created.setConversationTitle(conversationTitle);
        }
        return created;
    }

    /** "sent you a message (8)": a number, so that no language needs its own words for it. */
    static String countedLine(String text, int count) {
        return count > 1 ? text + " (" + count + ")" : text;
    }

    private static void trimMessagingStyle(NotificationCompat.MessagingStyle style) {
        List<NotificationCompat.MessagingStyle.Message> msgs = style.getMessages();
        while (msgs.size() > MAX_STACKED_MESSAGES) {
            msgs.remove(0);
        }
    }

    private String publishConversationShortcut(String notifTag, String title, Person person, Intent openIntent) {
        if (notifTag == null || notifTag.isEmpty() || "fallback".equals(notifTag)) return null;
        try {
            String openKey = openIntent != null ? openIntent.getStringExtra(OPEN) : null;
            // Never publish call actions or internal auth secrets into system-visible shortcuts.
            if (openKey == null || openKey.isEmpty() || openKey.startsWith("call:") || openKey.startsWith("call_answer:")) {
                return null;
            }
            String shortcutId = "conv:" + notifTag.hashCode();
            Intent shortcutIntent = new Intent(this, MainActivity.class)
                .setAction(Intent.ACTION_VIEW)
                .putExtra(OPEN, openKey)
                .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_NEW_TASK);
            ShortcutInfoCompat shortcut = new ShortcutInfoCompat.Builder(this, shortcutId)
                .setShortLabel(title)
                .setLongLived(true)
                .setPerson(person)
                .setIcon(person.getIcon())
                .setIntent(shortcutIntent)
                .build();
            ShortcutManagerCompat.pushDynamicShortcut(this, shortcut);
            return shortcutId;
        } catch (RuntimeException ignored) {
            return null;
        }
    }

    static void postGroupSummaryIfNeeded(Context context, NotificationManagerCompat manager, String channelId) {
        NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        int activeMessageCount = 0;
        try {
            for (StatusBarNotification sbn : nm.getActiveNotifications()) {
                if (sbn.getId() == ID && GROUP_MESSAGES.equals(sbn.getNotification().getGroup())) {
                    activeMessageCount += 1;
                }
            }
        } catch (RuntimeException ignored) {
            return;
        }
        if (activeMessageCount < 2) {
            manager.cancel(SUMMARY_ID);
            return;
        }
        Intent open = new Intent(context, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent pi = PendingIntent.getActivity(
            context,
            SUMMARY_ID,
            open,
            PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT
        );
        Notification summary = new NotificationCompat.Builder(context, channelId)
            .setSmallIcon(R.drawable.ic_call)
            .setColor(0xff6c5bff)
            .setContentTitle(context.getString(R.string.app_name))
            .setContentText(context.getString(R.string.push_group_summary))
            .setGroup(GROUP_MESSAGES)
            .setGroupSummary(true)
            .setAutoCancel(true)
            .setSilent(true)
            .setContentIntent(pi)
            .build();
        manager.notify(SUMMARY_ID, summary);
    }

    static void refreshGroupSummaryAfterCancel(Context context) {
        NotificationManagerCompat manager = NotificationManagerCompat.from(context);
        NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        int active = 0;
        try {
            for (StatusBarNotification sbn : nm.getActiveNotifications()) {
                if (sbn.getId() == ID && GROUP_MESSAGES.equals(sbn.getNotification().getGroup())) {
                    active += 1;
                }
            }
        } catch (RuntimeException ignored) {
            return;
        }
        if (active < 2) {
            manager.cancel(SUMMARY_ID);
        }
    }

    private static IconCompat buildInitialAvatarIcon(String name) {
        String letter = name != null && !name.isEmpty() ? name.substring(0, 1).toUpperCase() : "R";
        return DirectShareShortcuts.initialCircleIcon(letter, 0xff6554fa);
    }
}
