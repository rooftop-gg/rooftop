package gg.rooftop.Rooftop

import android.app.PictureInPictureParams
import android.app.UiModeManager
import android.content.Intent
import android.content.res.Configuration
import android.graphics.Color as AndroidColor
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.util.Rational
import android.view.KeyEvent
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import androidx.appcompat.app.AppCompatDelegate
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.core.content.pm.ShortcutManagerCompat
import androidx.core.splashscreen.SplashScreen.Companion.installSplashScreen
import androidx.core.view.WindowInsetsControllerCompat
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import gg.rooftop.Rooftop.core.model.isNewIntent
import gg.rooftop.Rooftop.ui.AuthStep
import gg.rooftop.Rooftop.ui.RooftopApp
import gg.rooftop.Rooftop.ui.RooftopViewModel
import gg.rooftop.Rooftop.ui.theme.RooftopTheme
import gg.rooftop.Rooftop.ui.theme.resolvePalette

/**
 * 100% Native Jetpack Compose entry Activity for Rooftop Android (zero WebView, zero Capacitor).
 *
 * Preserves all OS-level Android invariants:
 * - Edge-to-edge native system bar & IME keyboard insets (`enableEdgeToEdge`)
 * - Hardware volume keys routed to media stream during active voice calls
 * - Sanitized `ACTION_SEND` / `ACTION_SEND_MULTIPLE` share intents (rejects any address of our own)
 * - Verified Android App Links (`https://rooftop.gg/i/...`, `/r/...`, `/u/...`, `/dm/...`)
 */
class MainActivity : ComponentActivity() {

    private val viewModel: RooftopViewModel by viewModels()
    private var lastAppliedNightMode: Int = Int.MIN_VALUE

    override fun onCreate(savedInstanceState: Bundle?) {
        installSplashScreen()
        enableEdgeToEdge(
            statusBarStyle = SystemBarStyle.dark(AndroidColor.TRANSPARENT),
            navigationBarStyle = SystemBarStyle.dark(AndroidColor.TRANSPARENT),
        )
        super.onCreate(savedInstanceState)

        viewModel.restoreLink(savedInstanceState?.getString(WAITING_LINK), intent?.dataString)
        val fromRecents = intent != null && intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0
        handleIncomingIntent(intent, isNewIntent(drawnAgain = savedInstanceState != null, fromRecents = fromRecents))

        setContent {
            // Read only while the screen can be seen: the state goes on changing with every message in the background, and
            // Compose would lay out each change for nobody, until Android closes the app for its CPU.
            val uiState by viewModel.ui.collectAsStateWithLifecycle()
            val voiceState by viewModel.voiceState.collectAsStateWithLifecycle()
            val systemDark = isSystemInDarkTheme()
            val darkBars = uiState.authStep != AuthStep.READY || resolvePalette(uiState.paletteId, systemDark).isDark
            val canAutoPip = voiceState.active && !voiceState.screenOn && (voiceState.remoteVideos.isNotEmpty() || voiceState.cameraOn)
            LaunchedEffect(canAutoPip) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    runCatching {
                        setPictureInPictureParams(
                            PictureInPictureParams.Builder()
                                .setAspectRatio(Rational(16, 9))
                                .setAutoEnterEnabled(canAutoPip)
                                .build()
                        )
                    }
                }
            }
            LaunchedEffect(darkBars) {
                val barStyle = if (darkBars) {
                    SystemBarStyle.dark(AndroidColor.TRANSPARENT)
                } else {
                    SystemBarStyle.light(AndroidColor.TRANSPARENT, AndroidColor.TRANSPARENT)
                }
                enableEdgeToEdge(statusBarStyle = barStyle, navigationBarStyle = barStyle)
                WindowInsetsControllerCompat(window, window.decorView).apply {
                    isAppearanceLightStatusBars = !darkBars
                    isAppearanceLightNavigationBars = !darkBars
                }
            }
            // Keep Android per-app night mode aligned with Rooftop's active palette so Gboard / IME,
            // system sheets, and OS widgets match Rooftop's dark or light theme instead of flashing white.
            LaunchedEffect(uiState.paletteId, uiState.authStep) {
                applyAppNightMode(uiState.paletteId, forceDark = uiState.authStep != AuthStep.READY)
            }
            RooftopTheme(
                paletteChoice = uiState.paletteId,
                fontScaleMultiplier = uiState.fontScale,
            ) {
                RooftopApp(viewModel = viewModel)
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleIncomingIntent(intent)
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        viewModel.linkToSave()?.let { outState.putString(WAITING_LINK, it) }
    }

    private fun applyAppNightMode(paletteId: String, forceDark: Boolean) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            val target = when {
                forceDark -> UiModeManager.MODE_NIGHT_YES
                paletteId == "system" -> UiModeManager.MODE_NIGHT_AUTO
                paletteId == "paper" -> UiModeManager.MODE_NIGHT_NO
                else -> UiModeManager.MODE_NIGHT_YES
            }
            if (lastAppliedNightMode != target) {
                lastAppliedNightMode = target
                val umm = getSystemService(UI_MODE_SERVICE) as? UiModeManager
                runCatching { umm?.setApplicationNightMode(target) }
            }
        } else {
            val target = when {
                forceDark -> AppCompatDelegate.MODE_NIGHT_YES
                paletteId == "system" -> AppCompatDelegate.MODE_NIGHT_FOLLOW_SYSTEM
                paletteId == "paper" -> AppCompatDelegate.MODE_NIGHT_NO
                else -> AppCompatDelegate.MODE_NIGHT_YES
            }
            if (lastAppliedNightMode != target) {
                lastAppliedNightMode = target
                AppCompatDelegate.setDefaultNightMode(target)
            }
        }
    }

    override fun onStart() {
        super.onStart()
        viewModel.setAppForeground(true)
        CallPlugin.onPersonBack()
    }

    override fun onStop() {
        viewModel.setAppForeground(false)
        super.onStop()
    }

    override fun onUserLeaveHint() {
        super.onUserLeaveHint()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
            val vs = viewModel.voiceState.value
            if (vs.active && !vs.screenOn && (vs.remoteVideos.isNotEmpty() || vs.cameraOn)) {
                runCatching {
                    enterPictureInPictureMode(
                        PictureInPictureParams.Builder()
                            .setAspectRatio(Rational(16, 9))
                            .build()
                    )
                }
            }
        }
    }

    override fun onPictureInPictureModeChanged(isInPictureInPictureMode: Boolean, newConfig: Configuration) {
        super.onPictureInPictureModeChanged(isInPictureInPictureMode, newConfig)
        viewModel.setPipMode(isInPictureInPictureMode)
        if (isInPictureInPictureMode && viewModel.voiceState.value.active) {
            viewModel.openVoiceScreen()
        }
    }

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        val direction = callVolumeDirection(event.keyCode, CallPlugin.ownsVolumeKeys())
        val am = if (direction == 0) null else getSystemService(AUDIO_SERVICE) as? AudioManager
        if (am == null || onBluetoothCallRoute(am)) return super.dispatchKeyEvent(event)
        if (event.action == KeyEvent.ACTION_DOWN) {
            // Native LiveKit Android plays WebRTC audio on STREAM_VOICE_CALL (CommunicationAudioType).
            am.adjustStreamVolume(AudioManager.STREAM_VOICE_CALL, direction, AudioManager.FLAG_SHOW_UI)
        }
        return true
    }

    private fun handleIncomingIntent(rawIntent: Intent?, isNew: Boolean = true) {
        val safe = onlyContentStreams(rawIntent, packageName) ?: return
        if (BuildConfig.DEBUG) {
            val dbgSite = safe.getStringExtra("rooftop_debug_site")
            val dbgFront = safe.getStringExtra("rooftop_debug_front")
            safe.getStringExtra("rooftop_debug_theme")?.let(viewModel::setPalette)
            if (!dbgSite.isNullOrBlank() || !dbgFront.isNullOrBlank()) {
                viewModel.applyDebugEndpoints(dbgSite, dbgFront, safe.getStringExtra("rooftop_debug_cookie"))
            }
            val dbgOpen = safe.getStringExtra("rooftop_debug_open")
            if (!dbgOpen.isNullOrBlank()) {
                safe.removeExtra("rooftop_debug_open")
                viewModel.handleNotificationOpen(dbgOpen, null)
                return
            }
        }
        if (!isNew) return
        val trustedInternal = PushService.isTrustedInternalIntent(this, safe)
        val pushOpenKey = safe.getStringExtra(PushService.OPEN)
        if (!pushOpenKey.isNullOrBlank()) {
            val unsentReply = if (trustedInternal) safe.getStringExtra(PushQuickActionReceiver.EXTRA_UNSENT) else null
            safe.removeExtra(PushService.OPEN)
            safe.removeExtra(PushService.EXTRA_INTERNAL_TOKEN)
            safe.removeExtra(PushQuickActionReceiver.EXTRA_UNSENT)
            // Call answer / ring / pre-filled reply require the private internal token; passive
            // conversation shortcuts (dm:/ch:/group:) never embed that secret and only navigate UI.
            val isPrivilegedAction = pushOpenKey.startsWith("call:")
                || pushOpenKey.startsWith("call_answer:")
                || !unsentReply.isNullOrBlank()
            val isSafePassiveThread = !isPrivilegedAction && (
                pushOpenKey.startsWith("dm:")
                    || pushOpenKey.startsWith("ch:")
                    || pushOpenKey.startsWith("group:")
                )
            if (trustedInternal || isSafePassiveThread) {
                viewModel.handleNotificationOpen(pushOpenKey, if (trustedInternal) unsentReply else null)
            }
            return
        }
        when (safe.action) {
            Intent.ACTION_VIEW -> safe.data?.let {
                safe.removeExtra(PushService.EXTRA_INTERNAL_TOKEN)
                viewModel.handleDeepLink(it, allowDirectVoiceJoin = trustedInternal)
            }
            Intent.ACTION_SEND -> {
                val text = safe.getStringExtra(Intent.EXTRA_TEXT)
                @Suppress("DEPRECATION")
                val uri = safe.getParcelableExtra<Uri>(Intent.EXTRA_STREAM)
                val directShortcutId = safe.getStringExtra(ShortcutManagerCompat.EXTRA_SHORTCUT_ID)
                viewModel.handleSharedContent(text, listOfNotNull(uri), directShortcutId)
            }
            Intent.ACTION_SEND_MULTIPLE -> {
                val text = safe.getStringExtra(Intent.EXTRA_TEXT)
                @Suppress("DEPRECATION")
                val uris = safe.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM).orEmpty()
                val directShortcutId = safe.getStringExtra(ShortcutManagerCompat.EXTRA_SHORTCUT_ID)
                viewModel.handleSharedContent(text, uris, directShortcutId)
            }
        }
    }

    private fun onBluetoothCallRoute(am: AudioManager): Boolean {
        return try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                val dev = am.communicationDevice
                dev != null && (dev.type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO || dev.type == AudioDeviceInfo.TYPE_BLE_HEADSET)
            } else {
                @Suppress("DEPRECATION")
                am.isBluetoothScoOn
            }
        } catch (_: RuntimeException) {
            false
        }
    }

    companion object {
        private const val WAITING_LINK = "waiting_link"

        @JvmStatic
        fun isForeignContent(uri: Uri?, ownPackage: String): Boolean {
            return uri != null && isForeignAddress(uri.scheme, uri.authority, ownPackage)
        }

        @JvmStatic
        fun isForeignAddress(scheme: String?, authority: String?, ownPackage: String): Boolean {
            if ("content" != scheme || authority == null) return false
            val host = authority.substring(authority.lastIndexOf('@') + 1)
            return host.isNotEmpty() && host != ownPackage && !host.startsWith("$ownPackage.")
        }

        @JvmStatic
        fun onlyContentStreams(intent: Intent?, ownPackage: String): Intent? {
            if (intent == null) return null
            when (intent.action) {
                Intent.ACTION_SEND -> {
                    @Suppress("DEPRECATION")
                    val one = intent.getParcelableExtra<Uri>(Intent.EXTRA_STREAM)
                    if (one != null && !isForeignContent(one, ownPackage)) {
                        intent.removeExtra(Intent.EXTRA_STREAM)
                    }
                }
                Intent.ACTION_SEND_MULTIPLE -> {
                    @Suppress("DEPRECATION")
                    val many = intent.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM)
                    if (many != null) {
                        val kept = ArrayList<Uri>(many.size)
                        for (u in many) {
                            if (isForeignContent(u, ownPackage)) kept.add(u)
                        }
                        if (kept.isEmpty()) intent.removeExtra(Intent.EXTRA_STREAM)
                        else intent.putParcelableArrayListExtra(Intent.EXTRA_STREAM, kept)
                    }
                }
            }
            return intent
        }

        @JvmStatic
        fun callVolumeDirection(keyCode: Int, inCall: Boolean): Int {
            if (!inCall) return 0
            return when (keyCode) {
                KeyEvent.KEYCODE_VOLUME_UP -> AudioManager.ADJUST_RAISE
                KeyEvent.KEYCODE_VOLUME_DOWN -> AudioManager.ADJUST_LOWER
                else -> 0
            }
        }
    }
}
