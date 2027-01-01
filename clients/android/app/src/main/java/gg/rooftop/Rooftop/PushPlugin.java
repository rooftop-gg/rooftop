package gg.rooftop.Rooftop;

import android.content.Context;
import android.os.Handler;
import android.os.Looper;
import android.util.Base64;
import com.google.firebase.messaging.FirebaseMessaging;
import gg.rooftop.Rooftop.core.net.AndroidErrorReporter;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Pure-native FCM push registration helper (zero Capacitor dependency).
 * Generates/loads the local AES-256-GCM push key from {@link PushService#key(Context)} and fetches the
 * current FCM token so {@code HomeSocket} registers the device for encrypted push notifications.
 * Retries transient Firebase Installations / network errors (e.g. {@code FIS_AUTH_ERROR}) with bounded
 * exponential backoff before surfacing an error report.
 */
public final class PushPlugin {

    public interface TokenCallback {
        void onTokenReady(String fcmToken, String aesKeyBase64);
    }

    private static final long[] RETRY_DELAYS_MS = { 5_000L, 30_000L, 120_000L };
    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    private static final AtomicInteger RETRY_ATTEMPT = new AtomicInteger(0);
    private static final AtomicBoolean TOKEN_DELIVERED = new AtomicBoolean(false);
    private static final AtomicBoolean FETCH_IN_FLIGHT = new AtomicBoolean(false);
    private static final Runnable RETRY_RUNNABLE = PushPlugin::fetchAndDeliver;

    private static volatile Context appContext;
    private static volatile TokenCallback callback;

    private PushPlugin() {}

    public static void init(Context context, TokenCallback cb) {
        appContext = context.getApplicationContext();
        callback = cb;
        TOKEN_DELIVERED.set(false);
        RETRY_ATTEMPT.set(0);
        MAIN.removeCallbacks(RETRY_RUNNABLE);
        fetchAndDeliver();
    }

    public static void onTokenRefreshed() {
        RETRY_ATTEMPT.set(0);
        MAIN.removeCallbacks(RETRY_RUNNABLE);
        fetchAndDeliver();
    }

    /** Re-attempts token fetch (e.g. after network/HomeSocket reconnect) if no token was delivered yet. */
    public static void retryIfNeeded() {
        if (TOKEN_DELIVERED.get()) return;
        RETRY_ATTEMPT.set(0);
        MAIN.removeCallbacks(RETRY_RUNNABLE);
        fetchAndDeliver();
    }

    public static void fetchAndDeliver() {
        Context ctx = appContext;
        TokenCallback cb = callback;
        if (ctx == null || cb == null) return;
        if (!FETCH_IN_FLIGHT.compareAndSet(false, true)) return;
        try {
            FirebaseMessaging.getInstance().getToken()
                .addOnSuccessListener(token -> {
                    FETCH_IN_FLIGHT.set(false);
                    if (token == null || token.isEmpty()) return;
                    TOKEN_DELIVERED.set(true);
                    RETRY_ATTEMPT.set(0);
                    MAIN.removeCallbacks(RETRY_RUNNABLE);
                    try {
                        byte[] rawKey = PushService.key(ctx);
                        String keyB64 = Base64.encodeToString(rawKey, Base64.NO_WRAP);
                        TokenCallback current = callback;
                        if (current != null) current.onTokenReady(token, keyB64);
                    } catch (RuntimeException err) {
                        AndroidErrorReporter.report("android_push", "push_key_delivery_failed", err);
                    }
                })
                .addOnFailureListener(err -> {
                    FETCH_IN_FLIGHT.set(false);
                    int attempt = RETRY_ATTEMPT.getAndIncrement();
                    if (attempt < RETRY_DELAYS_MS.length) {
                        MAIN.removeCallbacks(RETRY_RUNNABLE);
                        MAIN.postDelayed(RETRY_RUNNABLE, RETRY_DELAYS_MS[attempt]);
                        return;
                    }
                    AndroidErrorReporter.report("android_push", "fcm_token_failed", err);
                });
        } catch (RuntimeException ignored) {
            FETCH_IN_FLIGHT.set(false);
            // Firebase not configured in local debug/emulator without Play Services.
        }
    }
}
