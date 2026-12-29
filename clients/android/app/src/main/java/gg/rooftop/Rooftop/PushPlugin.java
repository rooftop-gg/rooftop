package gg.rooftop.Rooftop;

import android.content.Context;
import android.util.Base64;
import com.google.firebase.messaging.FirebaseMessaging;
import gg.rooftop.Rooftop.core.net.AndroidErrorReporter;

/**
 * Pure-native FCM push registration helper (zero Capacitor dependency).
 * Generates/loads the local AES-256-GCM push key from {@link PushService#key(Context)} and fetches the
 * current FCM token so {@code HomeSocket} registers the device for encrypted push notifications.
 */
public final class PushPlugin {

    public interface TokenCallback {
        void onTokenReady(String fcmToken, String aesKeyBase64);
    }

    private static volatile Context appContext;
    private static volatile TokenCallback callback;

    private PushPlugin() {}

    public static void init(Context context, TokenCallback cb) {
        appContext = context.getApplicationContext();
        callback = cb;
        fetchAndDeliver();
    }

    public static void onTokenRefreshed() {
        fetchAndDeliver();
    }

    public static void fetchAndDeliver() {
        Context ctx = appContext;
        TokenCallback cb = callback;
        if (ctx == null || cb == null) return;
        try {
            FirebaseMessaging.getInstance().getToken()
                .addOnSuccessListener(token -> {
                    if (token == null || token.isEmpty()) return;
                    try {
                        byte[] rawKey = PushService.key(ctx);
                        String keyB64 = Base64.encodeToString(rawKey, Base64.NO_WRAP);
                        TokenCallback current = callback;
                        if (current != null) current.onTokenReady(token, keyB64);
                    } catch (RuntimeException err) {
                        AndroidErrorReporter.report("android_push", "push_key_delivery_failed", err);
                    }
                })
                .addOnFailureListener(err -> AndroidErrorReporter.report("android_push", "fcm_token_failed", err));
        } catch (RuntimeException ignored) {
            // Firebase not configured in local debug/emulator without Play Services.
        }
    }
}
