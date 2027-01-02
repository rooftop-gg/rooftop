package gg.rooftop.Rooftop.ui

import android.Manifest
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import gg.rooftop.Rooftop.ui.components.AvatarView
import android.app.Activity
import android.content.Context
import android.content.pm.PackageManager
import android.media.projection.MediaProjectionManager
import android.net.Uri
import android.os.Build
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Forum
import androidx.compose.material.icons.rounded.Home
import androidx.compose.material.icons.rounded.Hub
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Badge
import androidx.compose.material3.BadgedBox
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationBarItemDefaults
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Snackbar
import androidx.compose.material3.SnackbarDuration
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.SnackbarResult
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import coil.compose.AsyncImage
import coil.request.ImageRequest
import gg.rooftop.Rooftop.core.model.MediaUrls
import gg.rooftop.Rooftop.core.model.rulesOpenAt
import gg.rooftop.Rooftop.core.model.runsServer
import gg.rooftop.Rooftop.core.model.showsLookedRoom
import gg.rooftop.Rooftop.core.model.showsRules
import gg.rooftop.Rooftop.ui.assets.RooftopAssets
import gg.rooftop.Rooftop.ui.components.IncomingCallOverlay
import gg.rooftop.Rooftop.ui.components.MiniVoiceDock
import gg.rooftop.Rooftop.ui.components.voiceStart
import gg.rooftop.Rooftop.ui.components.TabBarUserAvatar
import gg.rooftop.Rooftop.ui.components.openWebLink
import gg.rooftop.Rooftop.ui.i18n.isRtlLanguage
import gg.rooftop.Rooftop.ui.i18n.stringsFor
import gg.rooftop.Rooftop.ui.i18n.viewerWordsFor
import gg.rooftop.Rooftop.ui.screens.AccountScreen
import gg.rooftop.Rooftop.ui.screens.AddServerScreen
import gg.rooftop.Rooftop.ui.screens.AppUpdateBanner
import gg.rooftop.Rooftop.ui.screens.CallRatingCard
import gg.rooftop.Rooftop.ui.screens.DiscoverServersScreen
import gg.rooftop.Rooftop.ui.screens.AuthScreen
import gg.rooftop.Rooftop.ui.screens.ChannelChatScreen
import gg.rooftop.Rooftop.ui.screens.DmChatScreen
import gg.rooftop.Rooftop.ui.screens.FeedbackSheet
import gg.rooftop.Rooftop.ui.screens.HomeScreen
import gg.rooftop.Rooftop.ui.screens.HomeStarts
import gg.rooftop.Rooftop.ui.screens.LookScreen
import gg.rooftop.Rooftop.ui.screens.LookedRoomSheet
import gg.rooftop.Rooftop.ui.screens.LootScreen
import gg.rooftop.Rooftop.ui.screens.MessagesScreen
import gg.rooftop.Rooftop.ui.screens.PersonSheet
import gg.rooftop.Rooftop.ui.screens.ProfileScreen
import gg.rooftop.Rooftop.ui.screens.RequiredUpdateGate
import gg.rooftop.Rooftop.ui.screens.RoomSettingsScreen
import gg.rooftop.Rooftop.ui.screens.SendToSheet
import gg.rooftop.Rooftop.ui.screens.ServerRulesWindow
import gg.rooftop.Rooftop.ui.screens.ServerSettingsScreen
import gg.rooftop.Rooftop.ui.screens.ServersScreen
import gg.rooftop.Rooftop.ui.screens.VoiceRoomScreen
import gg.rooftop.Rooftop.ui.screens.WhatsNewSheet
import gg.rooftop.Rooftop.ui.screens.captureActivityWindowBitmap
import gg.rooftop.Rooftop.ui.screens.rememberLobbyGuide
import gg.rooftop.Rooftop.ui.screens.rememberPlayUpdateState
import gg.rooftop.Rooftop.ui.screens.saveFeedbackBitmapToCache
import gg.rooftop.Rooftop.ui.theme.LocalRooftopPalette
import gg.rooftop.Rooftop.ui.theme.greenInk
import gg.rooftop.Rooftop.ui.viewer.ViewerAlbum
import gg.rooftop.Rooftop.ui.viewer.ViewerScreen
import gg.rooftop.Rooftop.voice.HeardVoice
import gg.rooftop.Rooftop.voice.LiveVoiceState
import gg.rooftop.Rooftop.voice.canShowScreen
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

enum class ProfileSubScreen { NONE, LOOT, ACCOUNT, LOOK, SERVER, ROOM, ADD_SERVER, DISCOVER_SERVERS }

// Only changes visible on the dock should invalidate the four tabs during a call.
internal fun LiveVoiceState.forDock() = LiveVoiceState(
    active = active, joinedAt = joinedAt, isDmCall = isDmCall, targetId = targetId, serverBase = serverBase,
    connecting = connecting, reconnecting = reconnecting, title = title, subtitle = subtitle,
    muted = muted, deafened = deafened, audioRoute = audioRoute,
)

@Composable
fun RooftopApp(viewModel: RooftopViewModel) {
    val ui by viewModel.ui.collectAsStateWithLifecycle()
    val layoutDirection = if (isRtlLanguage(ui.language)) LayoutDirection.Rtl else LayoutDirection.Ltr
    CompositionLocalProvider(LocalLayoutDirection provides layoutDirection) {
        RooftopAppContent(viewModel)
    }
}

@Composable
private fun RooftopAppContent(viewModel: RooftopViewModel) {
    val ui by viewModel.ui.collectAsStateWithLifecycle()
    val liveVoice = viewModel.voiceState.collectAsStateWithLifecycle()
    val dockVoice by remember(liveVoice) { derivedStateOf { liveVoice.value.forDock() } }
    val voice = if (ui.voiceScreenOpen || ui.openChannelId != null || ui.openDmId != null) {
        liveVoice.value
    } else dockVoice
    /** The server and the room one talks in, private calls aside. */
    val voiceAt by remember(liveVoice) { derivedStateOf { liveVoice.value.takeIf { it.active && !it.isDmCall }?.let { it.serverBase to it.targetId } } }
    val spaceLayout by viewModel.spaceLayout.collectAsStateWithLifecycle()
    val heardVoices by viewModel.heardVoices.collectAsStateWithLifecycle()
    val p = LocalRooftopPalette.current
    val ctx = LocalContext.current
    val strings = remember(ui.language) { stringsFor(ui.language) }
    val snackbar = remember { SnackbarHostState() }
    val inCallOrRinging = liveVoice.value.active || liveVoice.value.connecting || ui.incomingCall != null
    val playUpdate = rememberPlayUpdateState(
        appVersion = ui.appVersion,
        siteUrl = viewModel.http.siteUrl,
        isInVoiceOrCall = inCallOrRinging,
    )

    var pendingVoiceAction by remember { mutableStateOf<(() -> Unit)?>(null) }
    var pendingVoiceDenied by remember { mutableStateOf<(() -> Unit)?>(null) }
    var pendingCameraAction by remember { mutableStateOf<(() -> Unit)?>(null) }

    val voicePermLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions()
    ) { grants ->
        val hasMic = ContextCompat.checkSelfPermission(ctx, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
        if (canProceedWithVoicePermissions(hasMic, grants)) {
            pendingVoiceAction?.invoke()
        } else {
            viewModel.showToast(strings.parity.micPermissionRequired)
            pendingVoiceDenied?.invoke()
        }
        pendingVoiceAction = null
        pendingVoiceDenied = null
    }
    val cameraPermLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted ->
        if (granted) pendingCameraAction?.invoke()
        pendingCameraAction = null
    }
    val notifPermLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { /* push notification permission handled silently */ }

    val screenLauncher = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) { answer ->
        val consent = answer.data
        if (answer.resultCode == Activity.RESULT_OK && consent != null) viewModel.voiceEngine.startScreenShare(consent)
    }

    val showsScreen = remember { canShowScreen(ctx) }

    /** Android asks the person what to show, each time. */
    fun toggleScreen() {
        val engine = viewModel.voiceEngine
        when {
            engine.state.value.screenOn -> engine.stopScreenShare()
            !engine.mayShareScreen() -> viewModel.showToast(strings.voiceForbidden)
            else -> {
                val projections = ctx.getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
                runCatching { screenLauncher.launch(projections.createScreenCaptureIntent()) }
                    .onFailure { viewModel.showToast(strings.shareNotStarted) }
            }
        }
    }

    fun ensureVoicePermissionThen(onDenied: (() -> Unit)? = null, action: () -> Unit) {
        val needed = buildList {
            if (ContextCompat.checkSelfPermission(ctx, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
                add(Manifest.permission.RECORD_AUDIO)
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
                ContextCompat.checkSelfPermission(ctx, Manifest.permission.BLUETOOTH_CONNECT) != PackageManager.PERMISSION_GRANTED
            ) {
                add(Manifest.permission.BLUETOOTH_CONNECT)
            }
        }
        if (needed.isEmpty()) {
            action()
        } else {
            pendingVoiceAction = action
            pendingVoiceDenied = onDenied
            voicePermLauncher.launch(needed.toTypedArray())
        }
    }

    fun ensureCameraPermissionThen(action: () -> Unit) {
        if (ContextCompat.checkSelfPermission(ctx, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
            action()
        } else {
            pendingCameraAction = action
            cameraPermLauncher.launch(Manifest.permission.CAMERA)
        }
    }

    LaunchedEffect(ui.voiceAsked) {
        val asked = ui.voiceAsked ?: return@LaunchedEffect
        viewModel.forgetVoiceAsked()
        ensureVoicePermissionThen { viewModel.enterVoiceAsked(asked) }
    }

    LaunchedEffect(ui.callAsked) {
        val asked = ui.callAsked ?: return@LaunchedEffect
        viewModel.forgetCallAsked()
        ensureVoicePermissionThen { viewModel.answerCallAsked(asked) }
    }

    LaunchedEffect(ui.authStep, ui.account.signedIn) {
        // With no Rooftop account, nothing is ever sent to this phone.
        if (ui.authStep == AuthStep.READY && ui.account.signedIn && Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (ContextCompat.checkSelfPermission(ctx, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                notifPermLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
            }
        }
    }

    var viewed by remember { mutableStateOf<ViewerAlbum?>(null) }
    var person by remember { mutableStateOf<PersonTarget?>(null) }
    var composerHeight by remember { mutableStateOf(0) }
    val openPerson: (PersonTarget) -> Unit = { person = it }
    var showFeedback by remember { mutableStateOf(false) }
    var feedbackInitialShots by remember { mutableStateOf<List<Uri>>(emptyList()) }
    var showWhatsNew by remember { mutableStateOf(false) }
    var subScreen by remember { mutableStateOf(ProfileSubScreen.NONE) }
    /** The server whose rules are open. */
    var rulesAt by rememberSaveable { mutableStateOf<String?>(null) }
    /** Opened with « Rules », not by arriving. */
    var rulesAsked by rememberSaveable { mutableStateOf(false) }
    // A conversation that opens, from its notification for one, is what they came to see: no page stays over it.
    LaunchedEffect(ui.openDmId, ui.openChannelId) {
        if (ui.openDmId != null || ui.openChannelId != null) subScreen = ProfileSubScreen.NONE
    }
    // Nor over a voice room to walk into, or a conversation that was already open behind the page.
    LaunchedEffect(ui.ledSomewhere) {
        if (ui.ledSomewhere > 0) subScreen = ProfileSubScreen.NONE
    }
    var settingsOfRoom by remember { mutableStateOf("") }
    val openRoomSettings: (String) -> Unit = { room ->
        settingsOfRoom = room
        subScreen = ProfileSubScreen.ROOM
    }
    val appScope = androidx.compose.runtime.rememberCoroutineScope()

    val currentViewLabel = when {
        ui.voiceScreenOpen && voice.active -> "android-voice"
        subScreen == ProfileSubScreen.LOOT -> "android-loot"
        subScreen == ProfileSubScreen.ACCOUNT -> "android-account"
        subScreen == ProfileSubScreen.LOOK -> "android-look"
        subScreen == ProfileSubScreen.SERVER -> "android-server-settings"
        subScreen == ProfileSubScreen.ROOM -> "android-room-settings"
        subScreen == ProfileSubScreen.ADD_SERVER -> "android-add-server"
        subScreen == ProfileSubScreen.DISCOVER_SERVERS -> "android-discover"
        ui.openChannelId != null -> "android-channel"
        ui.openDmId != null -> "android-dm"
        else -> "android-${ui.selectedTab.name.lowercase()}"
    }

    fun captureScreenToCache(onDone: (Uri?) -> Unit) {
        val act = ctx as? Activity
        if (act == null) {
            onDone(null)
            return
        }
        captureActivityWindowBitmap(act) { bmp ->
            if (bmp == null) {
                onDone(null)
                return@captureActivityWindowBitmap
            }
            appScope.launch {
                val uri = withContext(Dispatchers.IO) {
                    val saved = saveFeedbackBitmapToCache(ctx, bmp)
                    bmp.recycle()
                    saved
                }
                onDone(uri)
            }
        }
    }

    fun openFeedbackWithAutoCapture(captureFirst: Boolean) {
        playUpdate.onRefreshForFeedback()
        if (captureFirst) {
            captureScreenToCache { uri ->
                feedbackInitialShots = listOfNotNull(uri)
                showFeedback = true
            }
        } else {
            feedbackInitialShots = emptyList()
            showFeedback = true
        }
    }

    LaunchedEffect(ui.toastSeq) {
        val msg = ui.toastMessage ?: return@LaunchedEffect
        val seq = ui.toastSeq
        snackbar.currentSnackbarData?.dismiss()
        val retry = ui.toastRetry
        val answer = snackbar.showSnackbar(msg, actionLabel = strings.retry.takeIf { retry != null }, duration = if (retry == null) SnackbarDuration.Short else SnackbarDuration.Long)
        if (answer == SnackbarResult.ActionPerformed) retry?.invoke()
        viewModel.consumeToast(seq)
    }

    /** From the sign-in: the page of a self-hosted server, which asks for no Rooftop account. */
    var ownServerPage by rememberSaveable { mutableStateOf(false) }
    LaunchedEffect(ui.authStep) { if (ui.authStep == AuthStep.READY) ownServerPage = false }

    if (ui.authStep != AuthStep.READY) {
        Box(modifier = Modifier.fillMaxSize()) {
            if (ownServerPage && ui.authStep == AuthStep.EMAIL) AddServerScreen(
                ui = ui,
                strings = strings,
                onBack = { ownServerPage = false },
                onLaunchVoice = { _, _ -> },
                onCreate = { _, _, _ -> },
                onJoinByInvite = { raw, done ->
                    viewModel.joinByInviteOrServer(raw) { outcome -> done((outcome as? JoinServerResult.Refused)?.message) }
                },
                onSelfHostMode = viewModel::setSelfHostMode,
                onSubmitSelfHost = viewModel::submitSelfHost,
                onCancelSelfHost = viewModel::cancelSelfHost,
            ) else AuthScreen(
                ui = ui,
                strings = strings,
                onSendCode = viewModel::sendLoginCode,
                onVerifyCode = viewModel::verifyLoginCode,
                onSubmitPseudo = viewModel::submitPseudo,
                onChangeAddress = viewModel::changeAddress,
                onRemember = viewModel::rememberAddress,
                onForget = viewModel::forgetAddress,
                onEdit = viewModel::forgetRefusal,
                onRetryBootstrap = viewModel::bootstrap,
                onSignOutOffline = viewModel::signOut,
                onOwnServer = { ownServerPage = true },
                onBackToOwnServers = { viewModel.openOwnServers() },
            )
            RooftopSnackbarHost(
                hostState = snackbar,
                modifier = Modifier
                    .align(androidx.compose.ui.Alignment.BottomCenter)
                    .windowInsetsPadding(WindowInsets.navigationBars.union(WindowInsets.ime))
                    .padding(horizontal = 12.dp, vertical = 12.dp),
            )
        }
        return
    }

    val lobbyGuide = rememberLobbyGuide(ui, strings, viewModel) { openFeedbackWithAutoCapture(captureFirst = true) }

    // Native Android Back handling across full-screen subviews (zero broken back-button exits!)
    BackHandler(enabled = ui.voiceScreenOpen || ui.openChannelId != null || ui.openDmId != null || subScreen != ProfileSubScreen.NONE) {
        when {
            ui.voiceScreenOpen -> viewModel.closeVoiceScreen()
            subScreen != ProfileSubScreen.NONE -> {
                viewModel.crateSeen()
                subScreen = ProfileSubScreen.NONE
            }
            ui.openChannelId != null -> viewModel.closeChannel()
            ui.openDmId != null -> viewModel.closeDm()
        }
    }

    // Retain IDs only for this signed-in session. Names, avatars and counters always
    // come from the same models as Messages. A hidden conversation stays hidden.
    var recentDms by remember(ui.meAccountId) { mutableStateOf(emptyList<String>()) }
    var quickDm by remember(ui.meAccountId) { mutableStateOf<String?>(null) }
    LaunchedEffect(ui.openDmId, ui.meAccountId) {
        val id = ui.openDmId
        if (id == null || id != quickDm) quickDm = null
        if (id != null && ui.meAccountId.isNotBlank()) recentDms = recentDmIds(recentDms, id)
    }
    val bubbleOpen = quickDm != null && quickDm == ui.openDmId
    val tabsOnly = !(ui.voiceScreenOpen && voice.active) &&
        subScreen == ProfileSubScreen.NONE &&
        ui.openChannelId == null &&
        ui.openDmId == null

    val inTabbedScaffold = tabsOnly || bubbleOpen

    var wizzShakeX by remember { mutableStateOf(0f) }
    var wizzShakeY by remember { mutableStateOf(0f) }
    LaunchedEffect(ui.wizzPulseCount) {
        if (ui.wizzPulseCount == 0) return@LaunchedEffect
        // Authentic 10-step 600 ms diagonal MSN Wizz shake matching Desktop/Web.
        val steps = listOf(
            -12f to 4f,
            12f to -4f,
            -10f to 6f,
            10f to -6f,
            -6f to -6f,
            6f to 6f,
            -8f to 4f,
            8f to -4f,
            -4f to 2f,
            0f to 0f,
        )
        for ((dx, dy) in steps) {
            wizzShakeX = dx
            wizzShakeY = dy
            kotlinx.coroutines.delay(58)
        }
        wizzShakeX = 0f
        wizzShakeY = 0f
    }

    val tabStateHolder = rememberSaveableStateHolder()
    val visitedTabs = remember { mutableStateListOf(ui.selectedTab) }
    LaunchedEffect(ui.selectedTab) {
        if (ui.selectedTab !in visitedTabs) visitedTabs.add(ui.selectedTab)
    }
    val mountedTabs = if (ui.selectedTab in visitedTabs) visitedTabs else visitedTabs + ui.selectedTab

    val totalDmUnread = totalVisibleDmUnread(
        friends = ui.friends,
        groups = ui.groups,
        friendAsksCount = ui.friendAsks.size,
        dmPrefs = ui.dmPrefs,
    )
    val totalServerUnread = totalVisibleServerUnread(
        spaces = ui.spaces,
        roomNotifyPrefs = ui.roomNotifyPrefs,
    )
    val totalServerMentions = totalVisibleServerMentions(
        spaces = ui.spaces,
        roomNotifyPrefs = ui.roomNotifyPrefs,
    )

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(p.s0)
            .graphicsLayer {
                translationX = wizzShakeX
                translationY = wizzShakeY
            },
    ) {
        // A self-hosted server asks for an account on it, or for its password.
        LaunchedEffect(ui.pendingSelfHost?.base) {
            if (ui.pendingSelfHost != null) subScreen = ProfileSubScreen.ADD_SERVER
        }

        // Primary 4-Tab Native Scaffold stays permanently mounted underneath chat/subscreen overlays
        // so Back navigation and bottom-tab switches complete in <1 frame with zero screen reload.
        Box(modifier = Modifier.fillMaxSize().keepMountedWhenHidden(inTabbedScaffold)) {
            Scaffold(
                containerColor = p.s0,
                contentWindowInsets = WindowInsets(0, 0, 0, 0),
                snackbarHost = {
                    if (!ui.isInPipMode) {
                        RooftopSnackbarHost(
                            hostState = snackbar,
                            modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
                        )
                    }
                },
                bottomBar = {
                    Column(modifier = Modifier.background(p.s1).navigationBarsPadding()) {
                        if (ui.selectedTab != MainTab.PROFILE && !ui.isInPipMode && recentDms.isNotEmpty()) {
                            RecentDmBubbles(ui, strings, viewModel.http.frontUrl, recentDms, open = {
                                quickDm = it
                                viewModel.openDm(it)
                            }, remove = { recentDms = recentDms - it })
                        }
                        MiniVoiceDock(
                            voice = voice,
                            startedAt = ui.voiceStart(voice),
                            strings = strings,
                            onOpenVoice = viewModel::openVoiceScreen,
                            onToggleMute = viewModel.voiceEngine::toggleMute,
                            onToggleDeafen = viewModel.voiceEngine::toggleDeafen,
                            onLeave = viewModel::leaveVoice,
                        )
                        HorizontalDivider(color = p.hairline)
                        NavigationBar(
                            modifier = Modifier.navigationSwipe(ui.selectedTab, backOnly = false) { direction ->
                                ui.selectedTab.adjacentTab(direction, ui.tabs)?.let(viewModel::selectTab)
                            },
                            containerColor = p.s1,
                            tonalElevation = 0.dp,
                            windowInsets = WindowInsets(0, 0, 0, 0),
                        ) {
                            val navColors = NavigationBarItemDefaults.colors(
                                selectedIconColor = p.accent,
                                selectedTextColor = p.t1,
                                unselectedIconColor = p.t3,
                                unselectedTextColor = p.t3,
                                indicatorColor = p.accent.copy(alpha = 0.14f),
                            )
                            if (MainTab.HOME in ui.tabs) NavigationBarItem(
                                selected = ui.selectedTab == MainTab.HOME,
                                onClick = { viewModel.selectTab(MainTab.HOME) },
                                icon = { Icon(Icons.Rounded.Home, contentDescription = strings.tabHome) },
                                label = { Text(strings.tabHome, fontSize = 11.sp, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                                colors = navColors,
                            )
                            NavigationBarItem(
                                selected = ui.selectedTab == MainTab.SERVERS,
                                onClick = { viewModel.selectTab(MainTab.SERVERS) },
                                icon = {
                                    BadgedBox(badge = {
                                        when {
                                            totalServerMentions > 0 -> Badge(containerColor = p.red) {
                                                Text(if (totalServerMentions > 99) "99+" else "$totalServerMentions", color = Color.White)
                                            }
                                            totalServerUnread > 0 -> Badge(containerColor = p.t2)
                                        }
                                    }) {
                                        Icon(Icons.Rounded.Hub, contentDescription = strings.tabServers)
                                    }
                                },
                                label = { Text(strings.tabServers, fontSize = 11.sp, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                                colors = navColors,
                            )
                            if (MainTab.MESSAGES in ui.tabs) NavigationBarItem(
                                selected = ui.selectedTab == MainTab.MESSAGES,
                                onClick = { viewModel.selectTab(MainTab.MESSAGES) },
                                icon = {
                                    BadgedBox(badge = {
                                        if (totalDmUnread > 0) Badge(containerColor = p.red) { Text("$totalDmUnread", color = Color.White) }
                                    }) {
                                        Icon(Icons.Rounded.Forum, contentDescription = strings.tabMessages)
                                    }
                                },
                                label = { Text(strings.tabMessages, fontSize = 11.sp, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                                colors = navColors,
                            )
                            NavigationBarItem(
                                selected = ui.selectedTab == MainTab.PROFILE,
                                onClick = { viewModel.selectTab(MainTab.PROFILE) },
                                icon = {
                                    TabBarUserAvatar(
                                        name = ui.account.name ?: "Rooftop",
                                        avatarUrl = MediaUrls.fileUrl(viewModel.http.frontUrl, true, ui.selfAvatar),
                                        status = ui.selfStatus,
                                        selected = ui.selectedTab == MainTab.PROFILE,
                                        contentDescription = strings.tabProfile,
                                    )
                                },
                                label = { Text(strings.tabProfile, fontSize = 11.sp, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                                colors = navColors,
                            )
                        }
                    }
                },
            ) { innerPadding ->
                Box(
                    modifier = Modifier
                        .fillMaxSize()
                        .statusBarsPadding()
                        .padding(innerPadding)
                ) {
                    for (tab in mountedTabs) {
                        key(tab) {
                            Box(modifier = Modifier.fillMaxSize().keepMountedWhenHidden(tab == ui.selectedTab)) {
                                tabStateHolder.SaveableStateProvider(tab) {
                                    when (tab) {
                                        MainTab.HOME -> HomeScreen(
                                            ui = ui,
                                            frontUrl = viewModel.http.frontUrl,
                                            strings = strings,
                                            onRefresh = viewModel::pullHome,
                                            onSelectServer = viewModel::refreshCatchupForServer,
                                            onToggleHiddenServer = viewModel::toggleHomeCatchupServerHidden,
                                            onResetHiddenServers = viewModel::resetHomeCatchupHiddenServers,
                                            onOpenDm = viewModel::openDm,
                                            onJoinFriend = { friend ->
                                                ensureVoicePermissionThen {
                                                    if (!viewModel.joinFriend(friend)) friend.where?.base?.let { openWebLink(ctx, "${it.trimEnd('/')}/join?lang=${ui.language}") }
                                                }
                                            },
                                            onOpenCatchup = {
                                                viewModel.countUse("ux_feed_action", "open_room")
                                                viewModel.openCatchupItem(it)
                                            },
                                            onOpenMedia = { viewed = it },
                                            onJoinVoiceCatchup = { item ->
                                                viewModel.countUse("ux_feed_action", "join_voice")
                                                ensureVoicePermissionThen { viewModel.joinVoiceFromCatchup(item) }
                                            },
                                            onReturnVoice = viewModel::openVoiceScreen,
                                            onOpenFeedback = { openFeedbackWithAutoCapture(captureFirst = true) },
                                            onFriendsMoved = viewModel::friendsMoved,
                                            voiceAt = voiceAt,
                                            baseOf = viewModel::addressOf,
                                            starts = HomeStarts(
                                                call = { friend -> ensureVoicePermissionThen { viewModel.joinDmCall(friend.id, friend.shownName) } },
                                                start = { name, topic, reuse, done ->
                                                    ensureVoicePermissionThen(onDenied = { done(null) }) { viewModel.startRoom(name, topic, reuse, done) }
                                                },
                                                launch = { asked, done -> ensureVoicePermissionThen(onDenied = { done(strings.parity.micPermissionRequired) }) { viewModel.launchRoom(asked, done) } },
                                                quickVoice = { done ->
                                                    viewModel.countUse("ux_feed_action", "zero_friend_voice")
                                                    ensureVoicePermissionThen(onDenied = { done(null) }) { viewModel.launchQuickVoice(done) }
                                                },
                                                addServer = {
                                                    viewModel.countUse("ux_feed_action", "zero_friend_server")
                                                    subScreen = ProfileSubScreen.ADD_SERVER
                                                },
                                            ),
                                        )
                                        MainTab.SERVERS -> ServersScreen(
                                            onOpenPerson = openPerson,
                                            ui = ui,
                                            frontUrl = viewModel.http.frontUrl,
                                            strings = strings,
                                            spaceLayout = spaceLayout,
                                            onChangeRail = viewModel::changeSpaceRail,
                                            onToggleFolder = viewModel::toggleSpaceFolder,
                                            onMarkSpacesRead = viewModel::markSpacesRead,
                                            onSelectSpace = { viewModel.selectSpace(it) },
                                            onOpenChannel = viewModel::openChannel,
                                            onJoinVoice = { chId -> ensureVoicePermissionThen { viewModel.joinVoiceChannel(chId) } },
                                            onOpenDiscover = { subScreen = ProfileSubScreen.DISCOVER_SERVERS },
                                            onAddServer = { subScreen = ProfileSubScreen.ADD_SERVER },
                                            onChange = viewModel::changeServer,
                                            onOpenSettings = { subScreen = ProfileSubScreen.SERVER },
                                            onOpenRoomSettings = openRoomSettings,
                                            onCopyNotice = viewModel::showToast,
                                            onMarkAllRead = viewModel::markActiveSpaceAllRead,
                                            onOpenFeedback = { openFeedbackWithAutoCapture(captureFirst = true) },
                                            onRemoveCustomServer = viewModel::removeCustomServer,
                                            onLeaveServer = viewModel::leaveServer,
                                            meIn = viewModel::meIn,
                                            onOpenRules = {
                                                rulesAt = ui.activeSpace.baseUrl
                                                rulesAsked = true
                                            },
                                        )
                                        MainTab.MESSAGES -> MessagesScreen(
                                            ui = ui,
                                            frontUrl = viewModel.http.frontUrl,
                                            strings = strings,
                                            drafts = viewModel.drafts,
                                            onOpenDm = viewModel::openDm,
                                            onStartVoice = { done -> ensureVoicePermissionThen(onDenied = { done(null) }) { viewModel.launchQuickVoice(done) } },
                                            onAddFriend = viewModel::addFriend,
                                            onAcceptFriend = viewModel::acceptFriend,
                                            onRemoveFriend = viewModel::removeFriend,
                                            onHandleDmRequest = viewModel::handleDmRequest,
                                            onCreateGroup = viewModel::createGroup,
                                            onToggleDmPin = viewModel::toggleDmPin,
                                            onToggleDmMute = viewModel::toggleDmMute,
                                            onToggleDmRead = viewModel::toggleDmRead,
                                            onOpenPerson = openPerson,
                                            onLeaveGroup = viewModel::leaveGroup,
                                            onOpenFeedback = { openFeedbackWithAutoCapture(captureFirst = true) },
                                        )
                                        MainTab.PROFILE -> ProfileScreen(
                                            ui = ui,
                                            frontUrl = viewModel.http.frontUrl,
                                            strings = strings,
                                            onSetPresence = viewModel::setPresence,
                                            onChangeProfile = viewModel::changeProfile,
                                            onUploadAvatar = viewModel::uploadAvatar,
                                            onSay = viewModel::showToast,
                                            onOpenLoot = {
                                                viewModel.refreshInventory()
                                                subScreen = ProfileSubScreen.LOOT
                                            },
                                            onSetDefaultSpeaker = viewModel::setDefaultSpeaker,
                                            soundbox = viewModel.soundbox,
                                            onCameraQuality = viewModel::setCameraQuality,
                                            onSetAllowVoiceInClips = viewModel::setAllowVoiceInClips,
                                            onOpenFeedback = { openFeedbackWithAutoCapture(captureFirst = false) },
                                            onOpenWhatsNew = { showWhatsNew = true },
                                            onOpenLook = { subScreen = ProfileSubScreen.LOOK },
                                            onOpenAccount = { subScreen = ProfileSubScreen.ACCOUNT },
                                            onSignInRooftop = viewModel::openRooftopSignIn,
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        if (!tabsOnly) {
            when {
            // Dedicated full-screen Voice / Screen-share room (zero overlap!)
            ui.voiceScreenOpen && voice.active -> key("voice:${voice.serverBase}:${voice.targetId}") {
                VoiceRoomScreen(
                    ui = ui,
                    voice = voice,
                    room = viewModel.voiceEngine.room,
                    frontUrl = viewModel.http.frontUrl,
                    strings = strings,
                    heard = heardVoices,
                    onHear = viewModel::hear,
                    onBack = viewModel::closeVoiceScreen,
                    onToggleMute = viewModel.voiceEngine::toggleMute,
                    onToggleDeafen = viewModel.voiceEngine::toggleDeafen,
                    onToggleSpeaker = viewModel.voiceEngine::toggleSpeaker,
                    onToggleCamera = { ensureCameraPermissionThen { viewModel.voiceEngine.toggleCamera() } },
                    onToggleScreen = if (showsScreen) ::toggleScreen else null,
                    onFlipCamera = viewModel.voiceEngine::flipCamera,
                    onCameraQuality = viewModel::setCameraQuality,
                    choices = viewModel.voiceChoices.collectAsStateWithLifecycle().value,
                    onChoices = viewModel::setVoiceChoices,
                    onTalk = viewModel.voiceEngine::talk,
                    onOutput = viewModel.voiceEngine::chooseOutput,
                    onPreview = { on -> if (on) ensureCameraPermissionThen { viewModel.voiceEngine.preview(true) } else viewModel.voiceEngine.preview(false) },
                    wizzBlock = viewModel.voiceWizzBlockNow(),
                    onWizz = viewModel::sendVoiceWizz,
                    soundbox = viewModel.soundbox,
                    onToggleRadio = viewModel::toggleRoomRadio,
                    watch = viewModel.watchTogether,
                    onSetAllowVoiceInClips = viewModel::setAllowVoiceInClips,
                    onLeave = viewModel::leaveVoice,
                    onOpenChat = {
                        if (voice.isDmCall) {
                            viewModel.closeVoiceScreen()
                            viewModel.openDm(voice.targetId)
                        }
                    },
                    onOpenPerson = openPerson,
                    lobbyGuide = if (voice.isDmCall) null else lobbyGuide(voice.targetId, ui.voiceSpaceBaseUrl.ifBlank { ui.activeSpace.baseUrl }, false),
                )
            }

            // Dedicated full-screen Loot & Inventory route to prevent overlay stacking overlap
            subScreen == ProfileSubScreen.LOOT -> {
                LootScreen(
                    inventory = ui.inventory,
                    opening = ui.crateOpening,
                    strings = strings,
                    onRefresh = viewModel::refreshInventory,
                    onOpenCrate = viewModel::openLootCrate,
                    onCrateSeen = viewModel::crateSeen,
                    onEquipBadge = viewModel::equipBadge,
                    onBack = {
                        viewModel.crateSeen()
                        subScreen = ProfileSubScreen.NONE
                    },
                )
            }

            subScreen == ProfileSubScreen.ACCOUNT -> {
                AccountScreen(
                    ui = ui,
                    strings = strings,
                    onBack = { subScreen = ProfileSubScreen.NONE },
                    onUpdateUsername = viewModel::updateUsername,
                    onSetDmPrivacy = viewModel::setDmPrivacy,
                    onUnblockUser = { id -> viewModel.blockUser(id, false) },
                    onUnlockVault = viewModel::unlockE2eeVault,
                    onResetVault = viewModel::resetE2eeVault,
                    onCopyNotice = viewModel::showToast,
                    onLoadDevices = viewModel::loadDevices,
                    onRenameDevice = viewModel::renameDevice,
                    onRevokeDevice = viewModel::revokeDevice,
                    onRevokeOtherDevices = viewModel::revokeOtherDevices,
                    onSignOut = {
                        subScreen = ProfileSubScreen.NONE
                        viewModel.signOut()
                    },
                    onAskGoodbye = viewModel::goodbye,
                    onDeleteAccount = { answer, onDone ->
                        viewModel.deleteAccount(answer) { deleted, why ->
                            if (deleted) subScreen = ProfileSubScreen.NONE
                            onDone(deleted, why)
                        }
                    },
                )
            }

            subScreen == ProfileSubScreen.LOOK -> {
                LookScreen(
                    ui = ui,
                    strings = strings,
                    activeProfile = viewModel.activeUserProfile(),
                    onBack = { subScreen = ProfileSubScreen.NONE },
                    onSetPalette = viewModel::setPalette,
                    onSetAmbiance = viewModel::setAmbiance,
                    onSetFontScale = viewModel::setFontScale,
                    onUpdateChatStyle = { col, st, clear -> viewModel.saveChatStyle(col, st, clear) },
                    onSetChatStyleView = viewModel::setChatStyleView,
                    onSetLanguage = viewModel::setLanguage,
                    onSetTranslateOn = viewModel::setTranslateOn,
                    onSetTranslateLang = viewModel::setTranslateLang,
                    onNotice = viewModel::showToast,
                )
            }

            subScreen == ProfileSubScreen.SERVER -> {
                ServerSettingsScreen(
                    space = ui.activeSpace,
                    strings = strings,
                    onBack = { subScreen = ProfileSubScreen.NONE },
                    onChange = viewModel::changeServer,
                    onPickLogo = viewModel::changeServerLogo,
                    onSay = viewModel::showToast,
                    hostingActions = gg.rooftop.Rooftop.ui.screens.HostingActions(
                        fetch = viewModel::fetchHostingSnapshot,
                        saveAuth = viewModel::saveHostingAuth,
                        saveUploadLimit = viewModel::saveHostingUploadLimit,
                        saveSmtp = viewModel::saveHostingSmtp,
                        clearSmtp = viewModel::clearHostingSmtp,
                        testSmtp = viewModel::testHostingSmtp,
                        setBan = viewModel::setHostingAccountBan,
                        deleteAccount = viewModel::deleteHostingAccount,
                    ),
                )
            }

            subScreen == ProfileSubScreen.ADD_SERVER -> {
                // An answer that comes late closes this page alone.
                val leave = { if (subScreen == ProfileSubScreen.ADD_SERVER) subScreen = ProfileSubScreen.NONE }
                AddServerScreen(
                    ui = ui,
                    strings = strings,
                    onBack = leave,
                    onLaunchVoice = { started, done ->
                        ensureVoicePermissionThen {
                            started()
                            viewModel.launchQuickVoice { why -> if (why == null) leave() else done(why) }
                        }
                    },
                    onCreate = { name, isPrivate, done ->
                        viewModel.createServer(name, isPrivate) { why -> if (why == null) leave() else done(why) }
                    },
                    onJoinByInvite = { raw, done ->
                        viewModel.joinByInviteOrServer(raw) { outcome ->
                            if (subScreen != ProfileSubScreen.ADD_SERVER) return@joinByInviteOrServer
                            when (outcome) {
                                is JoinServerResult.Joined -> {
                                    done(null)
                                    leave()
                                }
                                is JoinServerResult.AsksMore -> done(null)
                                is JoinServerResult.Refused -> done(outcome.message)
                            }
                        }
                    },
                    onSelfHostMode = viewModel::setSelfHostMode,
                    onSubmitSelfHost = viewModel::submitSelfHost,
                    onCancelSelfHost = viewModel::cancelSelfHost,
                    onOpenDiscover = { subScreen = ProfileSubScreen.DISCOVER_SERVERS },
                )
            }

            subScreen == ProfileSubScreen.DISCOVER_SERVERS -> {
                val leave = { if (subScreen == ProfileSubScreen.DISCOVER_SERVERS) subScreen = ProfileSubScreen.NONE }
                DiscoverServersScreen(
                    ui = ui,
                    strings = strings,
                    onBack = leave,
                    onLoadDiscover = viewModel::loadDiscoverPlaces,
                    onOpenPublic = { slug ->
                        viewModel.openPublicServer(slug)
                        leave()
                    },
                    onOpenAddServer = { subScreen = ProfileSubScreen.ADD_SERVER },
                    onLeaveServer = viewModel::leaveServer,
                    meIn = viewModel::meIn,
                )
            }

            subScreen == ProfileSubScreen.ROOM -> {
                RoomSettingsScreen(
                    roomId = settingsOfRoom,
                    ui = ui,
                    strings = strings,
                    onBack = { subScreen = ProfileSubScreen.NONE },
                    onChange = viewModel::changeServer,
                    onNotify = { notify, until -> viewModel.setRoomNotify(settingsOfRoom, notify, until) },
                    onUncut = { viewModel.uncutRoom(settingsOfRoom) },
                    onSay = viewModel::showToast,
                )
            }

            // Full-screen native Channel Chat (with right-side Members Drawer + imePadding!)
            ui.openChannelId != null -> key("channel:${ui.activeSpace.baseUrl}:${ui.openChannelId}") {
                ChannelChatScreen(
                    channelId = ui.openChannelId!!,
                    ui = ui,
                    voice = voice,
                    strings = strings,
                    viewModel = viewModel,
                    onBack = viewModel::closeChannel,
                    onOpenSettings = openRoomSettings,
                    onView = { viewed = it },
                    onOpenPerson = openPerson,
                    onOpenVoice = viewModel::openVoiceScreen,
                    onRetryWaiting = viewModel::retryOutgoingMessage,
                    onComposerHeight = { composerHeight = it },
                    lobbyGuide = lobbyGuide(ui.openChannelId!!, ui.activeSpace.baseUrl, true),
                )
            }

            // Full-screen native DM / Group Chat (with imePadding!)
            ui.openDmId != null -> key("dm:${ui.openDmId}") {
                val openWithId = ui.openDmId!!
                val dmTitle = ui.dmName(openWithId, strings)
                // Reuse the complete conversation including draft, attachments and actions.
                Box(Modifier.fillMaxSize(), contentAlignment = androidx.compose.ui.Alignment.BottomCenter) {
                    if (bubbleOpen) {
                        Box(Modifier.fillMaxSize().background(p.s0.copy(alpha = 0.62f))
                            .clickable(onClickLabel = strings.close) { viewModel.closeDm() })
                    }
                    val panel = if (bubbleOpen) {
                        Modifier.fillMaxWidth().fillMaxHeight(0.86f)
                            .clip(RoundedCornerShape(topStart = 22.dp, topEnd = 22.dp))
                            // Hit-test empty space above the scrim without stealing child gestures.
                            .pointerInput(Unit) {}
                            // The panel starts below the status bar. Keep navigation and IME insets.
                            .consumeWindowInsets(WindowInsets.statusBars)
                    } else Modifier.fillMaxSize()
                    Box(panel.background(p.s0)) {
                        DmChatScreen(
                            withId = openWithId,
                            ui = ui,
                            voice = voice,
                            frontUrl = viewModel.http.frontUrl,
                            strings = strings,
                            viewModel = viewModel,
                            onBack = viewModel::closeDm,
                            onView = { viewed = it },
                            onOpenPerson = openPerson,
                            onOpenVoice = viewModel::openVoiceScreen,
                            onStartCall = { ensureVoicePermissionThen { viewModel.joinDmCall(openWithId, dmTitle) } },
                            withMicrophone = { ensureVoicePermissionThen(action = it) },
                            onRetryWaiting = viewModel::retryOutgoingMessage,
                            onComposerHeight = { composerHeight = it },
                        )
                    }
                }
            }
            }
        }

        // Subtle top-band Rooftop Ambiance atmosphere wash (non-interactive, fades cleanly to transparent)
        if (ui.ambianceId != "none") {
            AsyncImage(
                model = ImageRequest.Builder(ctx).data(RooftopAssets.ambianceUri(ui.ambianceId)).build(),
                contentDescription = null,
                contentScale = ContentScale.Crop,
                modifier = Modifier
                    .fillMaxWidth()
                    .height(220.dp)
                    .alpha(if (p.isDark) 0.14f else 0.08f)
                    .graphicsLayer(compositingStrategy = CompositingStrategy.Offscreen)
                    .drawWithContent {
                        drawContent()
                        drawRect(
                            brush = Brush.verticalGradient(listOf(Color.Black, Color.Transparent)),
                            blendMode = BlendMode.DstIn,
                        )
                    },
            )
        }

        // Incoming Call Banner overlay
        ui.incomingCall?.let { call ->
            IncomingCallOverlay(
                call = call,
                strings = strings,
                avatarUrl = MediaUrls.fileUrl(viewModel.http.frontUrl, true, call.avatar),
                onAnswer = { ensureVoicePermissionThen { viewModel.joinDmCall(call.withId, call.fromName) } },
                onDecline = { viewModel.declineIncomingCall(call.withId) },
            )
        }

        // SOTA mobile update banner: only outside calls/PiP/incoming ring, after 5-day grace or once downloaded.
        if (ui.incomingCall == null && !ui.isInPipMode) {
            when {
                playUpdate.decision.downloadedReady -> AppUpdateBanner(
                    strings = strings,
                    downloadedReady = true,
                    latestVersion = playUpdate.decision.latestVersion,
                    onAction = playUpdate.onCompleteUpdate,
                    onDismiss = null,
                    modifier = Modifier.align(androidx.compose.ui.Alignment.TopCenter),
                )
                playUpdate.decision.showSoftBanner -> AppUpdateBanner(
                    strings = strings,
                    downloadedReady = false,
                    latestVersion = playUpdate.decision.latestVersion,
                    onAction = playUpdate.onStartFlexibleUpdate,
                    onDismiss = playUpdate.onDismissBanner,
                    modifier = Modifier.align(androidx.compose.ui.Alignment.TopCenter),
                )
            }
        }

        if (playUpdate.decision.requiresImmediateUpdate && !ui.isInPipMode) {
            RequiredUpdateGate(
                strings = strings,
                latestVersion = playUpdate.decision.latestVersion,
                onUpdate = playUpdate.onStartImmediateUpdate,
            )
        }

        // Post-call 0-5 rating card (« C'était comment ? ») matching Web & Desktop.
        ui.pendingCallRating?.let { rating ->
            if (ui.incomingCall == null && !ui.isInPipMode && !playUpdate.decision.requiresImmediateUpdate) {
                CallRatingCard(
                    pending = rating,
                    strings = strings,
                    onSubmit = { score, reasons, text -> viewModel.submitCallRating(score, reasons, text) },
                    onDismiss = { viewModel.dismissCallRating() },
                    modifier = Modifier
                        .align(androidx.compose.ui.Alignment.BottomCenter)
                        .padding(bottom = if (tabsOnly) 72.dp else 0.dp),
                )
            }
        }

        // Global SnackbarHost for full-screen views (Chat, Voice, Loot, Games); the 4-tab Scaffold mounts its own above the NavigationBar
        if (!ui.isInPipMode && !tabsOnly) {
            RooftopSnackbarHost(
                hostState = snackbar,
                modifier = Modifier
                    .align(androidx.compose.ui.Alignment.BottomCenter)
                    // Above what one writes: the height of the composer already holds the keyboard.
                    .then(
                        if (composerHeight > 0) Modifier.padding(bottom = with(LocalDensity.current) { composerHeight.toDp() })
                        else Modifier.windowInsetsPadding(WindowInsets.navigationBars.union(WindowInsets.ime))
                    )
                    // Above the call's controls: a word after each sound never covers the microphone or « Leave ».
                    .padding(start = 12.dp, end = 12.dp, top = 12.dp, bottom = if (ui.voiceScreenOpen && voice.active) 132.dp else 12.dp),
            )
        }
    }

    val here = ui.activeSpace
    LaunchedEffect(here.baseUrl, here.connected, here.meMemberId, here.info.rules) {
        val runsIt = here.members.any { it.id == here.meMemberId && it.runsServer() }
        val before = rulesAt
        rulesAt = rulesOpenAt(before, here.baseUrl, here.connected, here.info.rules, viewModel.rulesRead(here), runsIt)
        if (rulesAt != before) rulesAsked = false
    }
    // Over the server alone and its rooms: the rest of the app is not held by the rules of one server.
    val onServer = when {
        ui.isInPipMode || subScreen != ProfileSubScreen.NONE || (ui.voiceScreenOpen && voice.active) -> false
        else -> ui.openChannelId != null || (ui.openDmId == null && ui.selectedTab == MainTab.SERVERS)
    }
    val rulesOpen = rulesAt == here.baseUrl && here.info.rules.isNotEmpty()
    val showsRules = showsRules(rulesOpen, rulesAsked, onServer, ringing = ui.incomingCall != null, inCall = voice.active || voice.connecting)
    if (showsRules) {
        ServerRulesWindow(here, strings) {
            viewModel.readRules(here)
            rulesAt = null
            rulesAsked = false
        }
    }

    if (tabsOnly && !ui.isInPipMode && showsLookedRoom(ringing = ui.incomingCall != null, rules = showsRules)) {
        here.channels.firstOrNull { it.id == ui.lookedRoom }?.let { room ->
            LookedRoomSheet(room, here, strings, viewModel::forgetLookedRoom, openPerson) {
                viewModel.forgetLookedRoom()
                ensureVoicePermissionThen { viewModel.joinVoiceChannel(room) }
            }
        }
    }

    ui.sendWhat?.let { what ->
        val otherSpaces = remember(ui.spaces, ui.activeSpace.slug) { viewModel.cachedSpacesForShare() }
        SendToSheet(
            what = what,
            ui = ui,
            frontUrl = viewModel.http.frontUrl,
            strings = strings,
            otherSpaces = otherSpaces,
            onSelectSpace = { slug -> viewModel.selectSpace(slug) },
            onSend = { places, note, uris -> viewModel.sendTo(places, note, uris) },
            onClose = viewModel::closeSendTo,
        )
    }

    if (showFeedback) {
        val feedbackUpdateVer = if (playUpdate.decision.showFeedbackHint) {
            playUpdate.decision.latestVersion
        } else null
        FeedbackSheet(
            draft = ui.feedbackDraft,
            sending = ui.feedbackSending,
            initialShots = feedbackInitialShots,
            strings = strings,
            updateVersion = feedbackUpdateVer,
            onUpdateClick = if (feedbackUpdateVer != null) playUpdate.onStartFlexibleUpdate else null,
            onDraftChange = viewModel::updateFeedbackDraft,
            onCaptureCurrentScreen = { cb -> captureScreenToCache(cb) },
            onTranscribeAudio = viewModel::transcribeFeedbackAudio,
            onIsolateVoiceRoom = viewModel::setFeedbackDictationIsolated,
            onSubmit = { text, uris, videoUri, spoken, includeDiag ->
                viewModel.submitFeedback(
                    text = text,
                    imageUris = uris,
                    videoUri = videoUri,
                    spoken = spoken,
                    viewName = currentViewLabel,
                    includeDiagnostics = includeDiag,
                ) { ok ->
                    if (ok) {
                        showFeedback = false
                        feedbackInitialShots = emptyList()
                    }
                }
            },
            onDismiss = { showFeedback = false },
        )
    }

    if (showWhatsNew || ui.showWhatsNewAuto) {
        WhatsNewSheet(
            version = ui.appVersion,
            notes = ui.releaseNotes,
            langCode = ui.language,
            strings = strings,
            onRefresh = { viewModel.refreshReleaseNotes() },
            onDismiss = {
                showWhatsNew = false
                if (ui.showWhatsNewAuto) viewModel.dismissAutoWhatsNew()
            },
        )
    }

    if (ui.showE2eeVaultSheet) {
        gg.rooftop.Rooftop.ui.screens.E2eeVaultModalSheet(
            vaultState = ui.e2eeVaultState,
            recoveryKey = ui.e2eeRecoveryKey,
            isFrench = ui.language.startsWith("fr"),
            onUnlockVault = { key, cb ->
                viewModel.unlockE2eeVault(key) { ok, err ->
                    cb(ok, err)
                    if (ok) viewModel.dismissE2eeVaultSheet()
                }
            },
            onResetVault = viewModel::resetE2eeVault,
            onCopyNotice = viewModel::showToast,
            onDismiss = viewModel::dismissE2eeVaultSheet,
        )
    }

    person?.let { target ->
        key(target) {
            // Someone no longer in any list, a friend just removed, keeps the card they had.
            var last by remember { mutableStateOf<PersonCard?>(null) }
            val card = personCardOf(ui, liveVoice.value, target) ?: last?.copy(relation = Relation.NONE, voiceId = null, blocked = false)
            LaunchedEffect(card, ui.authStep) {
                last = card
                if (card == null || ui.authStep != AuthStep.READY) person = null
            }
            if (card != null) {
                LaunchedEffect(card.blockId, ui.homeConnected) {
                    if (ui.homeConnected && !card.blocked) {
                        card.blockId?.takeIf { it.startsWith("name:") }?.let { viewModel.askMutuals(it) }
                    }
                }
                PersonSheet(
                    card = card,
                    openAt = target.step,
                    heard = card.voiceId?.let { heardVoices[it] } ?: HeardVoice(),
                    baseUrl = target.base,
                    frontUrl = viewModel.http.frontUrl,
                    busy = ui.blockAsked,
                    strings = strings,
                    onView = { viewed = it },
                    onHear = { next -> card.voiceId?.let { viewModel.hear(it, next) } },
                    onWrite = {
                        person = null
                        viewModel.closeVoiceScreen()
                        val handle = card.addHandle
                        if (handle != null) viewModel.startDm(handle) else card.accountId?.let { viewModel.openDm(it) }
                    },
                    onCall = {
                        person = null
                        card.accountId?.let { id -> ensureVoicePermissionThen { viewModel.joinDmCall(id, card.name) } }
                    },
                    onAdd = viewModel::addFriend,
                    onAccept = { card.accountId?.let(viewModel::acceptFriend) },
                    onRemove = { card.accountId?.let(viewModel::removeFriend) },
                    onBlock = { on -> (if (on) card.blockId else card.accountId)?.let { viewModel.blockUser(it, on) } },
                    onReport = { why, detail -> viewModel.reportPerson(card.memberId, target.base, card.accountId, why, detail) },
                    onToggleRole = viewModel::toggleMemberRole,
                    onEdit = {
                        person = null
                        subScreen = ProfileSubScreen.NONE
                        viewModel.selectTab(MainTab.PROFILE)
                    },
                    onClose = { person = null },
                )
            }
        }
    }

    viewed?.let { album ->
        ViewerScreen(album, words = viewerWordsFor(strings), closeLabel = strings.close, fetch = viewModel::fetchForViewer, onClose = { viewed = null })
    }

    ui.pendingFriendLinkConfirm?.let { prompt ->
        val profileWords = remember(strings) { gg.rooftop.Rooftop.ui.i18n.profileWordsFor(strings) }
        AlertDialog(
            onDismissRequest = viewModel::dismissPendingFriendLink,
            containerColor = p.s2,
            titleContentColor = p.t1,
            textContentColor = p.t2,
            title = {
                Text(
                    if (prompt.incomingAskId != null) profileWords.acceptFriendAskTitle
                    else profileWords.addFriendLinkTitle
                )
            },
            text = { Text("@${prompt.pseudo}") },
            confirmButton = {
                TextButton(onClick = viewModel::confirmPendingFriendLink) {
                    Text(
                        if (prompt.incomingAskId != null) profileWords.accept else strings.addFriend,
                        color = p.accentSoft,
                    )
                }
            },
            dismissButton = {
                TextButton(onClick = viewModel::dismissPendingFriendLink) {
                    Text(profileWords.later, color = p.t2)
                }
            },
        )
    }
}

@Composable
private fun RooftopSnackbarHost(
    hostState: SnackbarHostState,
    modifier: Modifier = Modifier,
) {
    val p = LocalRooftopPalette.current
    SnackbarHost(
        hostState = hostState,
        modifier = modifier,
    ) { data ->
        // The one made from `data` adds a margin of its own, inside the frame.
        Snackbar(
            action = data.visuals.actionLabel?.let { label ->
                { TextButton(onClick = data::performAction) { Text(label, color = p.accentSoft, fontWeight = FontWeight.SemiBold) } }
            },
            containerColor = p.s3,
            contentColor = p.t1,
            shape = RoundedCornerShape(12.dp),
            modifier = Modifier.border(1.dp, p.hairlineStrong, RoundedCornerShape(12.dp)),
        ) { Text(data.visuals.message) }
    }
}

internal fun canProceedWithVoicePermissions(
    hasMicNow: Boolean,
    grantResults: Map<String, Boolean>,
): Boolean = hasMicNow || grantResults[Manifest.permission.RECORD_AUDIO] == true

/** Keeps a composable subtree warm in memory while skipping layout, draw, and touch when hidden. */
private fun Modifier.keepMountedWhenHidden(visible: Boolean): Modifier =
    this.layout { measurable, constraints ->
        if (!visible) {
            layout(0, 0) {}
        } else {
            val placeable = measurable.measure(constraints)
            layout(placeable.width, placeable.height) { placeable.place(0, 0) }
        }
    }

internal fun recentDmIds(ids: List<String>, opened: String): List<String> =
    (listOf(opened) + ids.filterNot { it == opened }).take(5)

@OptIn(androidx.compose.foundation.ExperimentalFoundationApi::class)
@Composable
private fun RecentDmBubbles(
    ui: RooftopUiState,
    strings: gg.rooftop.Rooftop.ui.i18n.UiStrings,
    front: String,
    ids: List<String>,
    open: (String) -> Unit,
    remove: (String) -> Unit,
) {
    val visible = ids.filter { id ->
        ui.dmPrefs[id]?.hidden != true && ui.blockedUsers.none { it.id == id } &&
            (ui.friends.any { it.id == id } || ui.groups.any { it.id == id })
    }
    if (visible.isEmpty()) return
    Row(
        Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = 10.dp, vertical = 4.dp),
        horizontalArrangement = Arrangement.spacedBy(6.dp, androidx.compose.ui.Alignment.End),
        verticalAlignment = androidx.compose.ui.Alignment.CenterVertically,
    ) {
        for (id in visible) key(id) {
            val friend = ui.friends.firstOrNull { it.id == id }
            val group = ui.groups.firstOrNull { it.id == id }
            val name = ui.dmName(id, strings)
            val unread = friend?.unread ?: group?.unread ?: 0
            Box(Modifier.size(52.dp), contentAlignment = androidx.compose.ui.Alignment.Center) {
                Box(Modifier.size(48.dp).clip(CircleShape)
                    .combinedClickable(onClick = { open(id) }, onLongClickLabel = strings.close, onLongClick = { remove(id) })
                    .semantics { contentDescription = if (unread > 0) "$name, $unread" else name }, contentAlignment = androidx.compose.ui.Alignment.Center) {
                    AvatarView(name, MediaUrls.fileUrl(front, true, friend?.avatar ?: group?.icon), size = 42.dp)
                }
                if (unread > 0) {
                    Badge(Modifier.align(androidx.compose.ui.Alignment.BottomEnd)) {
                        Text(if (unread > 99) "99+" else unread.toString())
                    }
                }
            }
        }
    }
}
