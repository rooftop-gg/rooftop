package gg.rooftop.Rooftop

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.RemoteInput
import gg.rooftop.Rooftop.core.model.SendRoute
import gg.rooftop.Rooftop.core.model.sendRoute
import gg.rooftop.Rooftop.core.model.tooLongToSend
import gg.rooftop.Rooftop.core.net.AndroidErrorReporter
import gg.rooftop.Rooftop.core.net.RooftopHttp
import gg.rooftop.Rooftop.core.storage.AppPrefs
import gg.rooftop.Rooftop.ui.i18n.stringsFor
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener

/**
 * Handles Android notification shade actions (RemoteInput inline Quick Reply & Mark as read)
 * even when Rooftop is in the background or closed: uses the live HomeSocket if connected,
 * or opens a clean one-shot authenticated WebSocket command via `goAsync()`.
 */
class PushQuickActionReceiver : BroadcastReceiver() {

    override fun onReceive(context: Context, intent: Intent?) {
        if (intent == null) return
        val action = intent.action ?: return
        val targetId = intent.getStringExtra(EXTRA_TARGET_ID)?.trim().orEmpty()
        val tag = intent.getStringExtra(EXTRA_TAG)?.trim().orEmpty()
        if (targetId.isEmpty()) return

        val appCtx = context.applicationContext
        val nm = NotificationManagerCompat.from(appCtx)

        when (action) {
            ACTION_MARK_READ -> {
                if (tag.isNotEmpty()) {
                    nm.cancel(tag, PushService.ID)
                    PushService.refreshGroupSummaryAfterCancel(appCtx)
                }
                val handledLive = PushService.getLiveActionBridge()?.onMarkRead(targetId) == true
                if (!handledLive) {
                    val pending = goAsync()
                    CoroutineScope(Dispatchers.IO).launch {
                        try {
                            sendOneShotHomeOp(appCtx, buildJsonObject {
                                put("t", "read")
                                put("with", targetId)
                            }.toString())
                        } finally {
                            pending.finish()
                        }
                    }
                }
            }

            ACTION_REPLY -> {
                val replyText = RemoteInput.getResultsFromIntent(intent)
                    ?.getCharSequence(PushService.KEY_TEXT_REPLY)
                    ?.toString()
                    ?.trim()
                    .orEmpty()
                if (replyText.isEmpty()) return
                if (tag.isNotEmpty()) {
                    nm.cancel(tag, PushService.ID)
                    PushService.refreshGroupSummaryAfterCancel(appCtx)
                }
                if (tooLongToSend(replyText)) {
                    showUnsentReply(appCtx, targetId, tag, intent.getStringExtra(EXTRA_TITLE).orEmpty(), replyText)
                    return
                }
                val handledLive = PushService.getLiveActionBridge()?.onQuickReply(targetId, replyText) == true
                if (!handledLive) {
                    val pending = goAsync()
                    CoroutineScope(Dispatchers.IO).launch {
                        try {
                            val sayOp = buildJsonObject {
                                put("t", "say")
                                put("to", targetId)
                                put("text", replyText)
                            }.toString()
                            val readOp = buildJsonObject {
                                put("t", "read")
                                put("with", targetId)
                            }.toString()
                            val sent = sendOneShotHomeOp(appCtx, sayOp, readOp, clearTo = targetId)
                            if (!sent) showUnsentReply(appCtx, targetId, tag, intent.getStringExtra(EXTRA_TITLE).orEmpty(), replyText)
                        } finally {
                            pending.finish()
                        }
                    }
                }
            }
        }
    }

    /**
     * [clearTo]: the conversation these words go to in clear. Nothing is sent when it is encrypted, by this server's
     * `welcome` or as it was at the last session: the keys are only in the app. True once sent.
     */
    private suspend fun sendOneShotHomeOp(context: Context, vararg payloads: String, clearTo: String? = null): Boolean {
        if (clearTo != null && PushService.isE2eeDm(context, clearTo)) return false
        return runCatching {
            val prefs = AppPrefs(context)
            val http = RooftopHttp(prefs)
            if (http.currentCookie() == null) return false
            val pass = http.getPass(http.frontAudience(), prefs.language) ?: return false
            val wsUrl = http.frontUrl
                .replaceFirst("https://", "wss://")
                .replaceFirst("http://", "ws://") + "/api/home"
            val req = Request.Builder()
                .url(wsUrl)
                .header("Origin", http.siteUrl)
                .header("User-Agent", "RooftopAndroid/${http.appVersion}")
                .build()
            val done = CompletableDeferred<Boolean>()
            val ws = http.client.newWebSocket(req, object : WebSocketListener() {
                override fun onOpen(webSocket: WebSocket, response: Response) {
                    val hello = buildJsonObject {
                        put("t", "hello")
                        put("pass", pass)
                        put("silent", true)
                        put("device", buildJsonObject {
                            put("kind", "android")
                            put("os", "Android")
                            put("version", http.appVersion)
                        })
                    }.toString()
                    webSocket.send(hello)
                }

                override fun onMessage(webSocket: WebSocket, text: String) {
                    val said = runCatching { http.json.parseToJsonElement(text).jsonObject }.getOrNull()
                    val t = said?.get("t")?.jsonPrimitive?.content
                    if (t == "welcome") {
                        val encrypted = (said["dmE2ee"] as? JsonArray)?.any { it.jsonPrimitive.content == clearTo } == true
                        val route = if (clearTo == null) SendRoute.CLEAR else sendRoute(serverSaid = true, encrypted = encrypted, keysReady = false)
                        val sent = route == SendRoute.CLEAR && payloads.all { webSocket.send(it) }
                        webSocket.close(1000, "done")
                        done.complete(sent)
                    } else if (t == "refused" || t == "revoked") {
                        webSocket.close(1000, "auth")
                        done.complete(false)
                    }
                }

                override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                    done.complete(false)
                }

                override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                    done.complete(false)
                }
            })
            val sent = withTimeoutOrNull(7_000L) { done.await() } == true
            if (sent) ws.close(1000, "bye") else ws.cancel() // Given up on: it must not leave later as well.
            sent
        }.onFailure { err ->
            AndroidErrorReporter.report("android_push", "push_quick_action_failed", err)
        }.getOrDefault(false)
    }

    /** The words are not lost: a tap opens the conversation with them in the composer. */
    private fun showUnsentReply(context: Context, targetId: String, tag: String, title: String, text: String) {
        val open = Intent(context, MainActivity::class.java)
            .putExtra(PushService.OPEN, "dm:$targetId")
            .putExtra(PushService.EXTRA_INTERNAL_TOKEN, PushService.internalToken(context))
            .putExtra(EXTRA_UNSENT, text)
            .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP)
        val unsentTag = "$tag:unsent"
        val tap = PendingIntent.getActivity(context, unsentTag.hashCode(), open, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val why = stringsFor(AppPrefs(context).language).replyNotSent
        val notice = NotificationCompat.Builder(context, PushService.CHANNEL_MESSAGES)
            .setSmallIcon(R.drawable.ic_call)
            .setContentTitle(title.ifBlank { context.getString(R.string.app_name) })
            .setContentText(why)
            .setStyle(NotificationCompat.BigTextStyle().bigText("$why\n$text"))
            .setAutoCancel(true)
            .setContentIntent(tap)
            .build()
        runCatching { NotificationManagerCompat.from(context).notify(unsentTag, PushService.ID, notice) }
            .onFailure { err -> AndroidErrorReporter.report("android_push", "push_unsent_reply_failed", err) }
    }

    companion object {
        const val ACTION_REPLY = "gg.rooftop.Rooftop.PUSH_QUICK_REPLY"
        const val ACTION_MARK_READ = "gg.rooftop.Rooftop.PUSH_MARK_READ"
        const val EXTRA_TARGET_ID = "gg.rooftop.Rooftop.target_id"
        const val EXTRA_TAG = "gg.rooftop.Rooftop.tag"
        const val EXTRA_UNSENT = "gg.rooftop.Rooftop.unsent_reply"
        const val EXTRA_TITLE = "gg.rooftop.Rooftop.title"
    }
}
