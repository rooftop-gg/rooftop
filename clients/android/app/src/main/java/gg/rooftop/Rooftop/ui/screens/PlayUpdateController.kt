package gg.rooftop.Rooftop.ui.screens

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.IntentSenderRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.ArrowCircleDown
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.SystemUpdate
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.google.android.play.core.appupdate.AppUpdateInfo
import com.google.android.play.core.appupdate.AppUpdateManager
import com.google.android.play.core.appupdate.AppUpdateManagerFactory
import com.google.android.play.core.appupdate.AppUpdateOptions
import com.google.android.play.core.install.InstallStateUpdatedListener
import com.google.android.play.core.install.model.AppUpdateType
import com.google.android.play.core.install.model.InstallStatus
import com.google.android.play.core.install.model.UpdateAvailability
import gg.rooftop.Rooftop.BuildConfig
import gg.rooftop.Rooftop.core.model.AppUpdateDecision
import gg.rooftop.Rooftop.core.model.AppUpdatePolicy
import gg.rooftop.Rooftop.core.model.PlayUpdateSnapshot
import gg.rooftop.Rooftop.core.model.RemoteAndroidVersion
import gg.rooftop.Rooftop.core.storage.AppPrefs
import gg.rooftop.Rooftop.ui.i18n.UiStrings
import gg.rooftop.Rooftop.ui.i18n.updateWordsFor
import gg.rooftop.Rooftop.ui.theme.LocalRooftopPalette
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import java.net.HttpURLConnection
import java.net.URL

internal fun isInstalledFromPlayStore(context: Context): Boolean {
    if (BuildConfig.DEBUG) return false
    return runCatching {
        val installer = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            context.packageManager.getInstallSourceInfo(context.packageName).installingPackageName
        } else {
            @Suppress("DEPRECATION")
            context.packageManager.getInstallerPackageName(context.packageName)
        }
        installer == "com.android.vending"
    }.getOrDefault(false)
}

private fun openPlayStoreListing(context: Context): Boolean {
    val url = Uri.parse("https://play.google.com/store/apps/details?id=gg.rooftop.Rooftop")
    return runCatching {
        context.startActivity(Intent(Intent.ACTION_VIEW, url).setPackage("com.android.vending"))
    }.recoverCatching {
        context.startActivity(Intent(Intent.ACTION_VIEW, url))
    }.isSuccess
}

private suspend fun fetchRemoteAndroidVersion(siteUrl: String): RemoteAndroidVersion? = withContext(Dispatchers.IO) {
    runCatching {
        val base = siteUrl.trimEnd('/')
        val conn = (URL("$base/app/store-versions.json").openConnection() as HttpURLConnection).apply {
            requestMethod = "GET"
            connectTimeout = 8_000
            readTimeout = 8_000
            setRequestProperty("User-Agent", "RooftopAndroid/${BuildConfig.ROOFTOP_VERSION}")
        }
        try {
            if (conn.responseCode !in 200..299) return@runCatching null
            val body = conn.inputStream.bufferedReader().use { it.readText() }
            AppUpdatePolicy.parseAndroidVersionPayload(body)
        } finally {
            conn.disconnect()
        }
    }.getOrNull()
}

private suspend fun queryPlayInfo(manager: AppUpdateManager): AppUpdateInfo? {
    val deferred = CompletableDeferred<AppUpdateInfo?>()
    runCatching {
        manager.appUpdateInfo.addOnCompleteListener { task ->
            deferred.complete(if (task.isSuccessful) task.result else null)
        }
    }.onFailure { return null }
    return withTimeoutOrNull(10_000L) { deferred.await() }
}

private fun AppUpdateInfo.toSnapshot(downloadedOverride: Boolean): PlayUpdateSnapshot {
    val availability = updateAvailability()
    val available = availability == UpdateAvailability.UPDATE_AVAILABLE ||
        availability == UpdateAvailability.DEVELOPER_TRIGGERED_UPDATE_IN_PROGRESS
    val downloaded = downloadedOverride || installStatus() == InstallStatus.DOWNLOADED
    return PlayUpdateSnapshot(
        available = available,
        downloaded = downloaded,
        stalenessDays = clientVersionStalenessDays(),
        availableVersionCode = availableVersionCode(),
        flexibleAllowed = isUpdateTypeAllowed(AppUpdateType.FLEXIBLE),
        immediateAllowed = isUpdateTypeAllowed(AppUpdateType.IMMEDIATE),
    )
}

@Stable
internal class PlayUpdateState(
    val decision: AppUpdateDecision,
    val onStartFlexibleUpdate: () -> Unit,
    val onCompleteUpdate: () -> Unit,
    val onStartImmediateUpdate: () -> Unit,
    val onDismissBanner: () -> Unit,
    val onRefreshForFeedback: () -> Unit,
)

@Composable
internal fun rememberPlayUpdateState(
    appVersion: String,
    siteUrl: String,
    isInVoiceOrCall: Boolean,
): PlayUpdateState {
    val context = LocalContext.current
    val lifecycleOwner = LocalLifecycleOwner.current
    val scope = rememberCoroutineScope()
    val prefs = remember(context) { AppPrefs(context.applicationContext) }
    val isPlayInstall = remember(context) { isInstalledFromPlayStore(context.applicationContext) }
    val manager = remember(context) { AppUpdateManagerFactory.create(context.applicationContext) }

    var playInfo by remember { mutableStateOf<AppUpdateInfo?>(null) }
    var downloaded by remember { mutableStateOf(false) }
    var remote by remember { mutableStateOf<RemoteAndroidVersion?>(null) }
    var dismissedAtMs by remember { mutableLongStateOf(prefs.updateDismissedAtMs) }
    var immediateTried by remember { mutableStateOf(false) }

    val updateLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.StartIntentSenderForResult()
    ) { /* Flexible/Immediate flows report completion via InstallStateUpdatedListener or ON_START re-check */ }

    DisposableEffect(manager, isPlayInstall) {
        if (!isPlayInstall) return@DisposableEffect onDispose {}
        val listener = InstallStateUpdatedListener { state ->
            if (state.installStatus() == InstallStatus.DOWNLOADED) {
                downloaded = true
            }
        }
        runCatching { manager.registerListener(listener) }
        onDispose { runCatching { manager.unregisterListener(listener) } }
    }

    fun checkNow(minIntervalMs: Long) {
        if (!isPlayInstall) return
        val now = System.currentTimeMillis()
        if (prefs.updateLastCheckedMs > 0L && (now - prefs.updateLastCheckedMs) < minIntervalMs) return
        prefs.updateLastCheckedMs = now
        scope.launch {
            val info = queryPlayInfo(manager)
            val fetchedRemote = fetchRemoteAndroidVersion(siteUrl)
            if (info != null) {
                playInfo = info
                if (info.installStatus() == InstallStatus.DOWNLOADED) downloaded = true
            }
            if (fetchedRemote != null) {
                remote = fetchedRemote
            }
            val currentInt = AppUpdatePolicy.parseVersionInteger(appVersion)
            val detectedLatest = maxOf(
                fetchedRemote?.latest ?: 0,
                if (info != null && info.availableVersionCode() > 1000) info.availableVersionCode() - 1000 else 0,
            )
            if (detectedLatest > currentInt) {
                // Anchor the grace timer to the first time this install became outdated;
                // never reset `updateFirstSeenAtMs` when rapid releases advance `detectedLatest`.
                if (prefs.updateFirstSeenAtMs <= 0L || prefs.updateFirstSeenVersion <= currentInt) {
                    prefs.updateFirstSeenVersion = detectedLatest
                    prefs.updateFirstSeenAtMs = now
                }
            } else if (detectedLatest > 0) {
                prefs.updateFirstSeenVersion = 0
                prefs.updateFirstSeenAtMs = 0L
            }
        }
    }

    DisposableEffect(lifecycleOwner, isPlayInstall) {
        if (!isPlayInstall) return@DisposableEffect onDispose {}
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_START) {
                checkNow(AppUpdatePolicy.CHECK_INTERVAL_MS)
                // Always inspect Play for an already-downloaded flexible update waiting for restart.
                scope.launch {
                    val info = queryPlayInfo(manager) ?: return@launch
                    playInfo = info
                    if (info.installStatus() == InstallStatus.DOWNLOADED) downloaded = true
                }
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }

    val currentInt = remember(appVersion) { AppUpdatePolicy.parseVersionInteger(appVersion) }
    val snapshot = playInfo?.toSnapshot(downloaded)
    val decision = AppUpdatePolicy.evaluate(
        currentVersion = currentInt,
        isPlayInstall = isPlayInstall,
        play = snapshot,
        remote = remote,
        nowMs = System.currentTimeMillis(),
        isInVoiceOrCall = isInVoiceOrCall,
        lastDismissedAtMs = dismissedAtMs,
        firstSeenAvailableVersion = prefs.updateFirstSeenVersion,
        firstSeenAvailableAtMs = prefs.updateFirstSeenAtMs,
    )

    fun startFlexibleOrOpenPlay() {
        val info = playInfo
        if (info != null && info.isUpdateTypeAllowed(AppUpdateType.FLEXIBLE)) {
            val started = runCatching {
                manager.startUpdateFlowForResult(
                    info,
                    updateLauncher,
                    AppUpdateOptions.defaultOptions(AppUpdateType.FLEXIBLE),
                )
            }.getOrDefault(false)
            if (started) return
        }
        openPlayStoreListing(context)
    }

    fun startImmediateOrOpenPlay() {
        val info = playInfo
        if (info != null && info.isUpdateTypeAllowed(AppUpdateType.IMMEDIATE)) {
            val started = runCatching {
                manager.startUpdateFlowForResult(
                    info,
                    updateLauncher,
                    AppUpdateOptions.defaultOptions(AppUpdateType.IMMEDIATE),
                )
            }.getOrDefault(false)
            if (started) return
        }
        openPlayStoreListing(context)
    }

    LaunchedEffect(decision.requiresImmediateUpdate, isInVoiceOrCall) {
        if (decision.requiresImmediateUpdate && !isInVoiceOrCall && !immediateTried) {
            immediateTried = true
            startImmediateOrOpenPlay()
        }
    }

    return PlayUpdateState(
        decision = decision,
        onStartFlexibleUpdate = ::startFlexibleOrOpenPlay,
        onCompleteUpdate = {
            if (!isInVoiceOrCall) {
                runCatching { manager.completeUpdate() }
            }
        },
        onStartImmediateUpdate = ::startImmediateOrOpenPlay,
        onDismissBanner = {
            val now = System.currentTimeMillis()
            prefs.updateDismissedAtMs = now
            dismissedAtMs = now
        },
        onRefreshForFeedback = { checkNow(AppUpdatePolicy.FEEDBACK_CHECK_INTERVAL_MS) },
    )
}

@Composable
internal fun AppUpdateBanner(
    strings: UiStrings,
    downloadedReady: Boolean,
    latestVersion: Int,
    onAction: () -> Unit,
    onDismiss: (() -> Unit)?,
    modifier: Modifier = Modifier,
) {
    val p = LocalRooftopPalette.current
    val words = remember(strings) { updateWordsFor(strings) }
    val title = if (downloadedReady) words.readyTitle else words.newVersion
    val cta = if (downloadedReady) words.restart else words.update
    Row(
        modifier = modifier
            .fillMaxWidth()
            .statusBarsPadding()
            .padding(horizontal = 12.dp, vertical = 8.dp)
            .clip(RoundedCornerShape(16.dp))
            .background(p.s2)
            .border(1.dp, p.accent.copy(alpha = 0.35f), RoundedCornerShape(16.dp))
            .padding(start = 12.dp, end = 6.dp, top = 8.dp, bottom = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Icon(
            Icons.Rounded.ArrowCircleDown,
            contentDescription = null,
            tint = p.accent,
            modifier = Modifier.size(22.dp),
        )
        Column(modifier = Modifier.weight(1f)) {
            Text(
                title,
                color = p.t1,
                fontSize = 14.sp,
                fontWeight = FontWeight.SemiBold,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            if (latestVersion > 0 && !downloadedReady) {
                Text(
                    "Rooftop $latestVersion",
                    color = p.t3,
                    fontSize = 12.sp,
                    maxLines = 1,
                )
            }
        }
        Box(
            modifier = Modifier
                .clip(CircleShape)
                .background(p.accent)
                .clickable(onClick = onAction)
                .padding(horizontal = 12.dp, vertical = 6.dp),
        ) {
            Text(cta, color = p.accentInk, fontSize = 12.sp, fontWeight = FontWeight.Bold)
        }
        if (onDismiss != null) {
            IconButton(onClick = onDismiss, modifier = Modifier.size(32.dp)) {
                Icon(Icons.Rounded.Close, contentDescription = strings.close, tint = p.t3, modifier = Modifier.size(16.dp))
            }
        }
    }
}

@Composable
internal fun RequiredUpdateGate(
    strings: UiStrings,
    latestVersion: Int,
    onUpdate: () -> Unit,
) {
    val p = LocalRooftopPalette.current
    val words = remember(strings) { updateWordsFor(strings) }
    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(p.s0)
            .padding(28.dp),
        contentAlignment = Alignment.Center,
    ) {
        Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            Icon(
                Icons.Rounded.SystemUpdate,
                contentDescription = null,
                tint = p.accent,
                modifier = Modifier.size(56.dp),
            )
            Text(
                words.requiredTitle,
                color = p.t1,
                fontSize = 22.sp,
                fontWeight = FontWeight.Bold,
                textAlign = TextAlign.Center,
            )
            Text(
                words.requiredBody,
                color = p.t2,
                fontSize = 15.sp,
                textAlign = TextAlign.Center,
            )
            Button(
                onClick = onUpdate,
                colors = ButtonDefaults.buttonColors(containerColor = p.accent, contentColor = p.accentInk),
                shape = RoundedCornerShape(12.dp),
                modifier = Modifier.fillMaxWidth().padding(top = 8.dp),
            ) {
                val label = if (latestVersion > 0) "${words.store} · $latestVersion" else words.store
                Text(label, fontSize = 15.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(vertical = 4.dp))
            }
        }
    }
}

@Composable
internal fun FeedbackUpdateHint(
    strings: UiStrings,
    latestVersion: Int,
    onUpdate: () -> Unit,
) {
    val p = LocalRooftopPalette.current
    val words = remember(strings) { updateWordsFor(strings) }
    val title = if (latestVersion > 0) "${words.available} · Rooftop $latestVersion" else words.available
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .background(p.accent.copy(alpha = 0.14f))
            .border(1.dp, p.accent.copy(alpha = 0.35f), RoundedCornerShape(12.dp))
            .padding(horizontal = 12.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Icon(
            Icons.Rounded.ArrowCircleDown,
            contentDescription = null,
            tint = p.accent,
            modifier = Modifier.size(20.dp),
        )
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(title, color = p.t1, fontSize = 12.sp, fontWeight = FontWeight.Bold)
            Text(words.feedbackHintBody, color = p.t2, fontSize = 12.sp)
        }
        Box(
            modifier = Modifier
                .clip(CircleShape)
                .background(p.accent)
                .clickable(onClick = onUpdate)
                .padding(horizontal = 10.dp, vertical = 6.dp),
        ) {
            Text(words.update, color = p.accentInk, fontSize = 12.sp, fontWeight = FontWeight.Bold)
        }
    }
}
