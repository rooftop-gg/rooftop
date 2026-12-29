package gg.rooftop.Rooftop.ui.watch

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Bitmap
import android.media.AudioManager
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.ViewGroup
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebChromeClient
import android.webkit.WebMessage
import android.webkit.WebMessagePort
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import gg.rooftop.Rooftop.core.net.AndroidErrorReporter
import gg.rooftop.Rooftop.core.watch.WatchLoad
import gg.rooftop.Rooftop.core.watch.WatchOp
import gg.rooftop.Rooftop.core.watch.WatchSync
import gg.rooftop.Rooftop.core.watch.WatchTrouble
import gg.rooftop.Rooftop.core.watch.WATCH_PAGE
import gg.rooftop.Rooftop.core.watch.isWatchPage
import gg.rooftop.Rooftop.core.watch.opensOutside
import gg.rooftop.Rooftop.ui.components.openWebLink
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import java.io.ByteArrayInputStream

private const val HIDDEN_FOR_MS = 30_000L

/** The only pages and scripts the player's page may take: those of the two official players. */
private const val POLICY = "default-src 'none'; script-src 'unsafe-inline' https://player.twitch.tv; style-src 'unsafe-inline'; " +
    "connect-src https://player.twitch.tv; frame-src https://www.youtube.com https://www.youtube-nocookie.com https://player.twitch.tv https://clips.twitch.tv; " +
    "base-uri 'none'; form-action 'none'"

/**
 * The official YouTube and Twitch players, in one web view that lives as long as the video is on screen.
 *
 * Its page is Rooftop's own ([WATCH_PAGE], from the app's files): both players want to know which site shows them. The app talks
 * to it through one message port, never an object put in the page, which the players inside could have called.
 */
internal class WatchPlayer(
    private val context: Context,
    siteUrl: String,
    private val onSend: (WatchOp) -> Unit,
    private val onSound: (Int, Boolean) -> Unit,
    private val onQuieted: (Int) -> Unit,
    private val onTrouble: (WatchTrouble?) -> Unit,
    private val startedHere: () -> Boolean,
) : WatchSync.Host {
    val sync = WatchSync(this)

    private val site = siteUrl.trimEnd('/')
    private val main = Handler(Looper.getMainLooper())
    private var web: WebView? = null
    private var port: WebMessagePort? = null
    private var waiting: JsonObject? = null
    private var holder: ViewGroup? = null
    private val giveBack = Runnable { close(); sync.dropped() }

    /** Where it is drawn now: in the room, or over it in full screen. The video goes on from one to the other. */
    fun attach(to: ViewGroup) {
        holder = to
        web?.let(::put)
    }

    fun detach(from: ViewGroup) {
        if (holder === from) holder = null
        web?.takeIf { it.parent === from }?.let(from::removeView)
    }

    private fun put(view: WebView) {
        val to = holder ?: return
        if (view.parent === to) return
        (view.parent as? ViewGroup)?.removeView(view)
        to.addView(view, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
    }

    /** The app is no longer in front: silent at once, and its memory given back when that lasts, the call going on. */
    fun hidden() {
        sync.leave()
        web?.onPause()
        main.postDelayed(giveBack, HIDDEN_FOR_MS)
    }

    fun shown() {
        main.removeCallbacks(giveBack)
        web?.onResume()
        sync.comeBack()
    }

    fun close() {
        main.removeCallbacks(giveBack)
        port?.close()
        port = null
        waiting = null
        val view = web ?: return
        web = null
        (view.parent as? ViewGroup)?.removeView(view)
        view.stopLoading()
        view.destroy()
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun open(): WebView = Touched(context).apply {
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true
        settings.allowFileAccess = false
        settings.allowContentAccess = false
        settings.setGeolocationEnabled(false)
        settings.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
        // « Regarder » was the touch: what follows (the next video, a pause lifted by someone else) comes from the room.
        settings.mediaPlaybackRequiresUserGesture = false
        setBackgroundColor(android.graphics.Color.BLACK)
        webViewClient = Page()
        webChromeClient = object : WebChromeClient() {
            override fun onProgressChanged(view: WebView, percent: Int) = sync.moved()
        }
        loadUrl(site + WATCH_PAGE)
    }

    private inner class Touched(context: Context) : WebView(context) {
        override fun dispatchTouchEvent(event: MotionEvent): Boolean {
            sync.touched()
            return super.dispatchTouchEvent(event)
        }

        override fun dispatchKeyEvent(event: KeyEvent): Boolean {
            sync.touched()
            return super.dispatchKeyEvent(event)
        }
    }

    private inner class Page : WebViewClient() {
        private val ownHost = Uri.parse(site).host

        // Not on the main thread. A form sent to the top of the page passes here, and not in shouldOverrideUrlLoading.
        override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
            val own = request.isForMainFrame && isWatchPage(site, request.url.toString(), request.method)
            if (!own && !request.isForMainFrame && request.url.host != ownHost) return null
            if (!own) {
                return WebResourceResponse("text/plain", "utf-8", 404, "Not found", emptyMap(), ByteArrayInputStream(ByteArray(0)))
            }
            val page = context.assets.open("watch/player.html")
            val headers = mapOf("Content-Security-Policy" to POLICY, "Referrer-Policy" to "strict-origin-when-cross-origin", "Cache-Control" to "no-store")
            return WebResourceResponse("text/html", "utf-8", 200, "OK", headers, page)
        }

        // This page never goes elsewhere. A link of the player (« Regarder sur YouTube ») opens outside, when touched.
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            if (!request.isForMainFrame) return false
            val link = request.url.toString()
            if (request.hasGesture() && opensOutside(link)) openWebLink(context, link)
            return true
        }

        // Whatever way another page took to the top, one that asks for nothing (`about:blank`) included: the view is shut.
        override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) {
            if (view !== web || isWatchPage(site, url)) return
            view.stopLoading()
            main.post { if (view === web) lost("left its page") }
        }

        override fun onLoadResource(view: WebView, url: String) {
            if (view === web) sync.moved()
        }

        override fun onPageFinished(view: WebView, url: String) {
            if (view !== web || port != null || !isWatchPage(site, url)) return
            val (ours, theirs) = view.createWebMessageChannel()
            ours.setWebMessageCallback(object : WebMessagePort.WebMessageCallback() {
                override fun onMessage(from: WebMessagePort, message: WebMessage) {
                    if (port === ours) hear(message.data ?: return)
                }
            }, main)
            port = ours
            view.postWebMessage(WebMessage("rooftop", arrayOf(theirs)), Uri.parse(site))
            waiting?.let(::tell)
            waiting = null
        }

        override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
            if (request.isForMainFrame && view === web) lost("page ${error.errorCode}")
        }

        /** Android may take back the web view's own process: the app stays, and the video is one touch away. */
        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
            if (view === web) lost(if (detail.didCrash()) "player crashed" else "player closed by Android") else view.destroy()
            return true
        }
    }

    private fun lost(why: String) {
        close()
        sync.lost(why)
    }

    private fun hear(text: String) {
        val said = runCatching { Json.parseToJsonElement(text).jsonObject }.getOrNull() ?: return
        fun one(name: String) = said[name]?.let { runCatching { it.jsonPrimitive }.getOrNull() }
        val turn = one("turn")?.intOrNull ?: return
        when (one("what")?.contentOrNull) {
            "ready" -> sync.onReady(turn)
            "no-player" -> sync.onNoPlayer(turn)
            "error" -> sync.onError(turn, one("code")?.intOrNull ?: 0, one("detail")?.contentOrNull.orEmpty().take(40))
            "info" -> {
                val volume = one("volume")?.intOrNull
                val muted = one("muted")?.booleanOrNull
                if (volume != null || muted != null) sync.onSound(turn, volume, muted)
                one("sec")?.doubleOrNull?.let { sync.onTime(turn, it) }
                one("state")?.intOrNull?.let { sync.onState(turn, it) }
            }
        }
    }

    private fun order(name: String, more: JsonObjectBuilder.() -> Unit = {}) = tell(buildJsonObject { put("do", name); more() })

    private fun tell(order: JsonObject) {
        port?.postMessage(WebMessage(order.toString()))
    }

    // --- WatchSync.Host ---

    override fun load(video: WatchLoad) {
        val order = buildJsonObject {
            put("do", "load")
            put("turn", video.turn)
            put("provider", video.provider)
            put("kind", video.kind ?: if (video.provider == "twitch") "live" else null)
            put("videoId", video.videoId)
            put("playing", video.playing)
            put("startSec", video.startSec)
            put("volume", video.volume)
            put("muted", video.muted)
            put("mainHost", video.mainHost)
            put("bare", video.bare)
        }
        if (port != null) return tell(order)
        // Its page is still opening: only the last video asked for matters.
        waiting = order
        if (web != null) return
        // A phone may have no web view, or one being updated.
        val view = runCatching { open() }.getOrElse { return lost("no web view") }
        web = view
        put(view)
    }

    override fun unload() {
        waiting = null
        order("unload")
    }

    override fun shut() = close()
    override fun play() = order("play")
    override fun pause() = order("pause")
    override fun seek(sec: Double) = order("seek") { put("sec", sec) }
    override fun sound(volume: Int, muted: Boolean) = order("sound") { put("volume", volume); put("muted", muted) }
    override fun send(op: WatchOp) = onSend(op)
    override fun soundMoved(volume: Int, muted: Boolean) = onSound(volume, muted)
    override fun quieted(volume: Int) = onQuieted(volume)

    /** While Android keeps the sound for a call, it says no to all others, and the web view stops what it plays. Asked, then given back. */
    @Suppress("DEPRECATION")
    override fun soundRefused(): Boolean {
        val audio = context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return false
        val heard = AudioManager.OnAudioFocusChangeListener {}
        val answer = audio.requestAudioFocus(heard, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
        audio.abandonAudioFocus(heard)
        return answer == AudioManager.AUDIOFOCUS_REQUEST_FAILED
    }

    override fun startedHere(): Boolean = startedHere.invoke()

    override fun trouble(what: WatchTrouble?) {
        if (what != null && !what.blocked) AndroidErrorReporter.report("android_watch", "player_stopped: ${what.detail}")
        onTrouble(what)
    }
}
