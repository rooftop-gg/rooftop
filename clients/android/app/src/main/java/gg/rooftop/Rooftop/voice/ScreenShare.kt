package gg.rooftop.Rooftop.voice

import android.Manifest
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Point
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.view.Display
import android.view.Surface
import livekit.org.webrtc.CapturerObserver
import livekit.org.webrtc.SurfaceTextureHelper
import livekit.org.webrtc.VideoCapturer
import livekit.org.webrtc.VideoFrame

/** What goes out: the long side of a 1080p picture, thirty times a second. */
internal const val SHARE_LONG_SIDE = 1920
internal const val SHARE_FPS = 30
private const val DENSITY = 400

/** A screen that moves gives a picture this often, one that does not is sent again every second. */
private const val MOVING_NS = 28_000_000L
private const val STILL_NS = 1_000_000_000L
private const val BEAT_MS = 50L

/** Whether this build declares the foreground-service permission required by Android 14+ MediaProjection. */
internal fun canShowScreen(context: Context): Boolean = runCatching {
    context.packageManager.getPackageInfo(context.packageName, PackageManager.GET_PERMISSIONS).requestedPermissions.orEmpty()
        .contains(Manifest.permission.FOREGROUND_SERVICE_MEDIA_PROJECTION)
}.getOrDefault(false)

/** The small copy of the screen, sent beside it, is this many times smaller. */
internal const val SHARE_SMALL = 3

/**
 * The size a screen goes out at: never enlarged, its proportions kept, both sides even, those of the small copy too.
 * A phone's H.264 chip refuses an odd side (285 on a Pixel 10a): the call then sent VP8 under H.264's name, and nobody saw it.
 */
internal fun sharedSize(width: Int, height: Int): Pair<Int, Int> {
    val long = maxOf(width, height, 1)
    val scale = minOf(1.0, SHARE_LONG_SIDE.toDouble() / long)
    val step = 2 * SHARE_SMALL
    fun side(of: Int) = ((of * scale).toInt() / step * step).coerceAtLeast(step)
    return side(width) to side(height)
}

/**
 * Whether the last picture is to be sent again: Android gives one only when the screen changes. The end of a movement
 * would stay unseen when it came too soon, and someone who arrives on a still screen would see nothing.
 */
internal fun sendAgain(sinceLast: Long, leftOut: Boolean): Boolean = sinceLast >= if (leftOut) MOVING_NS else STILL_NS

/**
 * One consent to show the screen. Android gives a single projection and a single display for it, and a call that comes
 * back after a cut has a new room: each room gets a [capturer] of its own, drawn from the same display.
 */
internal class ScreenShare(context: Context, consent: Intent, private val onEnded: () -> Unit) {
    private val main = Handler(Looper.getMainLooper())
    private val displays = context.getSystemService(Context.DISPLAY_SERVICE) as DisplayManager
    private val projection: MediaProjection =
        requireNotNull((context.getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager).getMediaProjection(Activity.RESULT_OK, consent))
    private var display: VirtualDisplay? = null
    private var shown: Picture? = null
    private var over = false

    var size: Pair<Int, Int> = wholeScreen()
        private set

    private val callback = object : MediaProjection.Callback() {
        override fun onStop() {
            if (!over) onEnded()
        }

        // The screen, or the only app that was chosen.
        override fun onCapturedContentResize(width: Int, height: Int) = resize(sharedSize(width, height))
    }

    /** Before Android 14 nothing says that the screen turned. */
    private val turned = object : DisplayManager.DisplayListener {
        override fun onDisplayAdded(displayId: Int) = Unit
        override fun onDisplayRemoved(displayId: Int) = Unit
        override fun onDisplayChanged(displayId: Int) {
            if (displayId == Display.DEFAULT_DISPLAY) resize(wholeScreen())
        }
    }

    init {
        projection.registerCallback(callback, main)
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.UPSIDE_DOWN_CAKE) displays.registerDisplayListener(turned, main)
    }

    fun capturer(): VideoCapturer = Picture()

    @Synchronized
    fun end() {
        if (over) return
        over = true
        displays.unregisterDisplayListener(turned)
        display?.release()
        display = null
        projection.unregisterCallback(callback)
        projection.stop()
    }

    @Suppress("DEPRECATION")
    private fun wholeScreen(): Pair<Int, Int> {
        val real = Point()
        displays.getDisplay(Display.DEFAULT_DISPLAY).getRealSize(real)
        return sharedSize(real.x, real.y)
    }

    @Synchronized
    private fun resize(to: Pair<Int, Int>) {
        if (over || to == size) return
        size = to
        shown?.fit(to)
        display?.resize(to.first, to.second, DENSITY)
    }

    @Synchronized
    private fun show(picture: Picture, surface: Surface) {
        if (over) return
        shown = picture
        picture.fit(size)
        val there = display
        if (there != null) there.surface = surface
        else display = projection.createVirtualDisplay(
            "Rooftop",
            size.first,
            size.second,
            DENSITY,
            DisplayManager.VIRTUAL_DISPLAY_FLAG_PUBLIC or DisplayManager.VIRTUAL_DISPLAY_FLAG_PRESENTATION,
            surface,
            null,
            null,
        )
    }

    @Synchronized
    private fun hide(picture: Picture) {
        if (shown !== picture) return
        shown = null
        display?.surface = null
    }

    private inner class Picture : VideoCapturer {
        private lateinit var helper: SurfaceTextureHelper
        private lateinit var observer: CapturerObserver
        private var surface: Surface? = null

        // On the helper's own thread.
        private var last = 0L
        private var leftOut = false

        override fun initialize(helper: SurfaceTextureHelper, context: Context, observer: CapturerObserver) {
            this.helper = helper
            this.observer = observer
        }

        fun fit(to: Pair<Int, Int>) = helper.setTextureSize(to.first, to.second)

        private val beat = object : Runnable {
            override fun run() {
                if (last != 0L && sendAgain(System.nanoTime() - last, leftOut)) helper.forceFrame()
                helper.handler.postDelayed(this, BEAT_MS)
            }
        }

        override fun startCapture(width: Int, height: Int, fps: Int) {
            if (surface != null) return
            val drawn = Surface(helper.surfaceTexture).also { surface = it }
            show(this, drawn)
            observer.onCapturerStarted(true)
            helper.startListening(::send)
            helper.handler.postDelayed(beat, BEAT_MS)
        }

        private fun send(frame: VideoFrame) {
            val now = System.nanoTime()
            leftOut = now - last < MOVING_NS
            if (leftOut) return
            last = now
            // Its hour is the one it is sent at: the same picture sent again is a new one.
            observer.onFrameCaptured(VideoFrame(frame.buffer, frame.rotation, now))
        }

        override fun stopCapture() {
            val drawn = surface ?: return
            surface = null
            hide(this)
            helper.handler.removeCallbacks(beat)
            helper.stopListening()
            drawn.release()
            observer.onCapturerStopped()
        }

        override fun changeCaptureFormat(width: Int, height: Int, fps: Int) = Unit
        override fun dispose() = Unit
        override fun isScreencast(): Boolean = true
    }
}
