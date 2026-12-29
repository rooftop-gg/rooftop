package gg.rooftop.Rooftop;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import androidx.core.app.NotificationManagerCompat;

/** Cancels a push notification (and declines an incoming call if applicable) when dismissed. */
public class PushDismissReceiver extends BroadcastReceiver {

    static final String EXTRA_TAG = "gg.rooftop.Rooftop.dismiss_tag";
    static final String EXTRA_DECLINE_TARGET = "gg.rooftop.Rooftop.decline_target";

    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null) return;
        String tag = intent.getStringExtra(EXTRA_TAG);
        if (tag != null) {
            NotificationManagerCompat.from(context).cancel(tag, PushService.ID);
            PushService.refreshGroupSummaryAfterCancel(context);
        }
        String declineTarget = intent.getStringExtra(EXTRA_DECLINE_TARGET);
        if (declineTarget != null && !declineTarget.isEmpty()) {
            PushService.LiveActionBridge bridge = PushService.getLiveActionBridge();
            if (bridge != null) {
                bridge.onCallDeclined(declineTarget);
            }
        }
    }
}
