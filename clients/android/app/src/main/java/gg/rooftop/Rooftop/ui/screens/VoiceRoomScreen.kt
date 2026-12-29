package gg.rooftop.Rooftop.ui.screens

import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.content.pm.ActivityInfo
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.automirrored.rounded.VolumeOff
import androidx.compose.material.icons.automirrored.rounded.VolumeUp
import androidx.compose.material.icons.rounded.Cameraswitch
import androidx.compose.material.icons.rounded.Fullscreen
import androidx.compose.material.icons.rounded.FullscreenExit
import androidx.compose.material.icons.rounded.HeadsetOff
import androidx.compose.material.icons.rounded.Lock
import androidx.compose.material.icons.rounded.MicOff
import androidx.compose.material.icons.rounded.Radio
import androidx.compose.material.icons.rounded.ScreenRotation
import androidx.compose.material.icons.rounded.Shield
import androidx.compose.material.icons.rounded.Stop
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Slider
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import gg.rooftop.Rooftop.AudioRoutePlugin
import gg.rooftop.Rooftop.core.model.MediaUrls
import gg.rooftop.Rooftop.ui.PersonTarget
import gg.rooftop.Rooftop.ui.RooftopUiState
import gg.rooftop.Rooftop.ui.Soundbox
import gg.rooftop.Rooftop.ui.WizzBlock
import gg.rooftop.Rooftop.ui.components.AvatarView
import gg.rooftop.Rooftop.ui.components.CallToolsMenu
import gg.rooftop.Rooftop.ui.components.CameraQualityChip
import gg.rooftop.Rooftop.ui.components.HoldToTalk
import gg.rooftop.Rooftop.ui.components.RoomPicture
import gg.rooftop.Rooftop.ui.components.RoundButton
import gg.rooftop.Rooftop.ui.components.VoiceSettingsSheet
import gg.rooftop.Rooftop.ui.components.VoiceTimerText
import gg.rooftop.Rooftop.ui.components.callLine
import gg.rooftop.Rooftop.ui.components.voiceStart
import gg.rooftop.Rooftop.ui.i18n.PersonWords
import gg.rooftop.Rooftop.ui.i18n.UiStrings
import gg.rooftop.Rooftop.ui.i18n.personWordsFor
import gg.rooftop.Rooftop.ui.theme.LocalRooftopPalette
import gg.rooftop.Rooftop.voice.AudioOutput
import gg.rooftop.Rooftop.voice.CameraQuality
import gg.rooftop.Rooftop.voice.HeardVoice
import gg.rooftop.Rooftop.voice.LiveVoiceState
import gg.rooftop.Rooftop.voice.RemoteVideoFeed
import gg.rooftop.Rooftop.voice.VoiceChoices
import gg.rooftop.Rooftop.voice.VoiceE2eeStatus
import io.livekit.android.renderer.TextureViewRenderer
import io.livekit.android.room.Room
import io.livekit.android.room.track.VideoTrack
import kotlin.math.roundToInt
import livekit.org.webrtc.VideoSink
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import gg.rooftop.Rooftop.ui.i18n.voiceBarWordsFor
import gg.rooftop.Rooftop.ui.i18n.watchWordsFor
import gg.rooftop.Rooftop.ui.watch.WatchChoices
import gg.rooftop.Rooftop.ui.watch.WatchFullscreen
import gg.rooftop.Rooftop.ui.watch.WatchPanel
import gg.rooftop.Rooftop.ui.watch.WatchTogether
import gg.rooftop.Rooftop.ui.watch.WatchView
import gg.rooftop.Rooftop.ui.watch.rememberWatchPlayer

private data class VoiceTile(
    val id: String,
    val name: String,
    val avatarUrl: String?,
    val muted: Boolean,
    val deafened: Boolean,
    val speaking: Boolean,
    val screen: Boolean,
    val isSelf: Boolean,
)

private data class FullscreenVideoTarget(
    val key: String,
    val participantId: String,
    val title: String,
    val isScreenShare: Boolean,
    val hasScreenAudio: Boolean,
    val track: VideoTrack,
)

private tailrec fun Context.findActivity(): Activity? = when (this) {
    is Activity -> this
    is ContextWrapper -> baseContext.findActivity()
    else -> null
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun VoiceRoomScreen(
    ui: RooftopUiState,
    voice: LiveVoiceState,
    room: Room?,
    frontUrl: String,
    strings: UiStrings,
    heard: Map<String, HeardVoice> = emptyMap(),
    onHear: (String, HeardVoice) -> Unit = { _, _ -> },
    onBack: () -> Unit,
    onToggleMute: () -> Unit,
    onToggleDeafen: () -> Unit,
    onToggleSpeaker: () -> Unit,
    onToggleCamera: () -> Unit,
    onToggleScreen: (() -> Unit)? = null,
    onFlipCamera: () -> Unit,
    onCameraQuality: (CameraQuality) -> Unit,
    choices: VoiceChoices,
    onChoices: (VoiceChoices) -> Unit,
    onTalk: (Boolean) -> Unit,
    onOutput: (AudioOutput) -> Unit,
    onPreview: (Boolean) -> Unit,
    wizzBlock: WizzBlock? = null,
    onWizz: () -> Unit,
    soundbox: Soundbox,
    onToggleRadio: () -> Unit = {},
    onSetAllowVoiceInClips: (Boolean) -> Unit = {},
    onLeave: () -> Unit,
    onOpenChat: () -> Unit,
    onOpenPerson: (PersonTarget) -> Unit = {},
    lobbyGuide: (@Composable () -> Unit)? = null,
    watch: WatchTogether,
) {
    val p = LocalRooftopPalette.current
    val ctx = LocalContext.current
    val isFrench = ui.language.startsWith("fr")
    val personWords = remember(strings) { personWordsFor(strings) }
    var showPrivacyCodeDialog by remember { mutableStateOf(false) }
    var showSoundboxSheet by remember { mutableStateOf(false) }
    var showVoiceSettings by remember { mutableStateOf(false) }
    var fullscreenFeedKey by remember { mutableStateOf<String?>(null) }
    var selectedStageIdx by remember { mutableIntStateOf(0) }
    val activeVoiceChannel = remember(voice.isDmCall, voice.targetId, ui.voiceSpaceChannels, ui.activeSpace.channels) {
        if (voice.isDmCall) null
        else ui.voiceSpaceChannels.firstOrNull { it.id == voice.targetId }
            ?: ui.activeSpace.channels.firstOrNull { it.id == voice.targetId }
    }
    val voiceSpaceBase = ui.voiceSpaceBaseUrl.ifBlank { ui.activeSpace.baseUrl }
    val selfMemberId = ui.voiceSpaceMeMemberId.ifBlank { ui.activeSpace.meMemberId }

    val participants: List<VoiceTile> = if (voice.isDmCall) {
        val inCall = ui.dmCalls[voice.targetId].orEmpty()
        val people = ui.friends.associateBy { it.id }
        val groupPeople = ui.groups.firstOrNull { it.id == voice.targetId }?.people.orEmpty().associateBy { it.id }
        inCall.map { c ->
            val isSelf = c.id == ui.meAccountId
            val person = people[c.id]
            val gp = groupPeople[c.id]
            val name = if (isSelf) (ui.account.name ?: "Me") else (person?.shownName ?: gp?.name ?: strings.memberFallback)
            val avatar = if (isSelf) ui.selfAvatar else (person?.avatar ?: gp?.avatar)
            VoiceTile(
                id = c.id,
                name = name,
                avatarUrl = MediaUrls.fileUrl(frontUrl, true, avatar),
                muted = c.muted,
                deafened = c.deafened,
                speaking = voice.speakingIds.contains(c.id),
                screen = c.screen,
                isSelf = isSelf,
            )
        }
    } else {
        val sourceMembers = if (ui.voiceSpaceBaseUrl.isNotBlank() && ui.voiceSpaceMembers.isNotEmpty()) {
            ui.voiceSpaceMembers
        } else {
            ui.activeSpace.members
        }
        sourceMembers.filter { it.voice?.channel == voice.targetId }.map { m ->
            val isSelf = (selfMemberId.isNotBlank() && m.id == selfMemberId) ||
                (!ui.account.name.isNullOrBlank() && m.name.equals(ui.account.name, ignoreCase = true) && selfMemberId.isBlank())
            VoiceTile(
                id = m.id,
                name = m.name,
                avatarUrl = MediaUrls.fileUrl(voiceSpaceBase, false, m.avatar),
                muted = m.voice?.muted == true,
                deafened = m.voice?.deafened == true,
                speaking = voice.speakingIds.contains(m.id),
                screen = m.voice?.screen == true,
                isSelf = isSelf,
            )
        }
    }

    // Match each participant tile to its live camera track (local for self, remote non-screen camera for peers)
    // so a webcam replaces the participant's avatar tile cleanly instead of duplicating a floating preview box.
    fun remoteCameraFor(tile: VoiceTile): RemoteVideoFeed? =
        voice.remoteVideos.firstOrNull { feed ->
            !feed.isScreenShare && (
                (feed.participantId.isNotBlank() && feed.participantId == tile.id) ||
                    feed.participantName.equals(tile.name, ignoreCase = true)
                )
        }

    val embeddedRemoteTracks = remember(participants, voice.remoteVideos) {
        participants.mapNotNull { remoteCameraFor(it)?.track }.toSet()
    }
    val stageFeeds: List<RemoteVideoFeed> = remember(voice.remoteVideos, embeddedRemoteTracks) {
        voice.remoteVideos.filter { it.isScreenShare || it.track !in embeddedRemoteTracks }
    }
    // Our own picture, and only from the side that looks at us.
    val selfMirror = choices.mirror && voice.frontCamera
    val selfShownInGrid = participants.any { it.isSelf }

    // Resolve any currently expanded fullscreen video/stream feed.
    val fullscreenTarget: FullscreenVideoTarget? = remember(fullscreenFeedKey, voice.localVideoTrack, voice.cameraOn, voice.remoteVideos, participants) {
        val key = fullscreenFeedKey ?: return@remember null
        when {
            key == "local" -> {
                val track = voice.localVideoTrack.takeIf { voice.cameraOn } ?: return@remember null
                FullscreenVideoTarget(
                    key = key,
                    participantId = "",
                    title = ui.account.name ?: "Me",
                    isScreenShare = false,
                    hasScreenAudio = false,
                    track = track,
                )
            }
            key.startsWith("remote:") -> {
                val idx = key.removePrefix("remote:").toIntOrNull()
                val feed = idx?.let { voice.remoteVideos.getOrNull(it) } ?: return@remember null
                FullscreenVideoTarget(
                    key = key,
                    participantId = feed.participantId,
                    title = feed.participantName,
                    isScreenShare = feed.isScreenShare,
                    hasScreenAudio = feed.hasScreenAudio,
                    track = feed.track,
                )
            }
            else -> null
        }
    }
    LaunchedEffect(fullscreenFeedKey, fullscreenTarget) {
        if (fullscreenFeedKey != null && fullscreenTarget == null) {
            fullscreenFeedKey = null
        }
    }

    val watchHere by watch.here.collectAsStateWithLifecycle()
    var showWatchChoices by remember { mutableStateOf(false) }
    var watchFullscreen by rememberSaveable { mutableStateOf(false) }
    // A window is drawn over the call that rings: none stays, one can answer.
    val ringing = ui.incomingCall != null
    LaunchedEffect(ringing) {
        if (!ringing) return@LaunchedEffect
        showPrivacyCodeDialog = false
        showSoundboxSheet = false
        showVoiceSettings = false
        showWatchChoices = false
        fullscreenFeedKey = null
    }
    val watchView = activeVoiceChannel?.let { channel -> channel.watch?.let { WatchView(channel, it, watchHere, voice.deafened, voice.phoneHeld, watch, watchWordsFor(strings), strings) } }
    val watchPlayer = rememberWatchPlayer(watchView.takeIf { !ui.isInPipMode }, frontUrl)

    // Dedicated clean full-bleed video view when Android Picture-in-Picture is active (zero clipped chrome!)
    if (ui.isInPipMode) {
        val pipFeed = voice.remoteVideos.firstOrNull()
        val pipTrack = pipFeed?.track ?: voice.localVideoTrack
        Box(
            modifier = Modifier.fillMaxSize().background(Color.Black),
            contentAlignment = Alignment.Center,
        ) {
            if (pipTrack != null) {
                LiveKitVideoSurface(room = room, track = pipTrack, modifier = Modifier.fillMaxSize(), mirror = pipFeed == null && selfMirror, loadingText = strings.loading.takeIf { pipFeed?.isScreenShare == true })
            } else {
                Text(voice.title.ifBlank { "Rooftop" }, color = Color.White, fontWeight = FontWeight.Bold, fontSize = 14.sp)
            }
        }
        return
    }

    if (watchFullscreen && watchView != null && watchPlayer != null) return WatchFullscreen(watchView, watchPlayer) { watchFullscreen = false }
    LaunchedEffect(watchPlayer == null) { if (watchPlayer == null) watchFullscreen = false }

    CallFrame(
        controls = {
            if (choices.holdToTalk) HoldToTalk(cut = voice.muted, talking = voice.talking, strings = strings, onTalk = onTalk)
            CallDock(voice, strings, onToggleMute, onToggleDeafen, onToggleSpeaker, onToggleCamera, onToggleScreen, onLeave)
        },
        modifier = Modifier
            .fillMaxSize()
            .background(p.s0)
            .statusBarsPadding()
            .navigationBarsPadding(),
    ) {
        // Header
        Row(
            modifier = Modifier.fillMaxWidth().padding(start = 8.dp, end = 8.dp, top = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            IconButton(onClick = onBack) {
                Icon(Icons.AutoMirrored.Rounded.ArrowBack, contentDescription = strings.back, tint = p.t1)
            }
            activeVoiceChannel?.image?.takeIf { it.isNotBlank() }?.let { imgId ->
                RoomPicture(
                    url = MediaUrls.fileUrl(voiceSpaceBase, false, imgId),
                    size = 28.dp,
                )
                Spacer(Modifier.width(8.dp))
            }
            Text(
                voice.title.ifBlank { voiceBarWordsFor(strings).room },
                color = p.t1,
                fontWeight = FontWeight.Bold,
                fontSize = 17.sp,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f).semantics { heading() },
            )
            CallToolsMenu(
                watching = if (activeVoiceChannel != null && watchHere.offered) activeVoiceChannel.watch != null else null,
                listenOnly = !soundbox.mayPlay(),
                wizzBlock = wizzBlock,
                ringing = ringing,
                strings = strings,
                onWatch = { showWatchChoices = true },
                onSoundbox = { showSoundboxSheet = true },
                onWizz = onWizz,
                onChat = onOpenChat.takeIf { voice.isDmCall },
                onSettings = { AudioRoutePlugin.refreshCurrentRoute(); showVoiceSettings = true },
            )
        }
        Row(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Text(
                text = voice.callLine(strings),
                color = if (voice.reconnecting) p.amber else if (voice.error != null) p.redHi else p.green,
                fontSize = 12.sp,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f, fill = false),
            )
            VoiceTimerText(ui.voiceStart(voice), p.t3, strings)
            if (voice.e2ee.status != VoiceE2eeStatus.OFF) {
                val badgeColor = when {
                    voice.e2ee.status == VoiceE2eeStatus.WARNING || voice.reconnecting -> p.amber
                    voice.e2ee.status == VoiceE2eeStatus.ACTIVE -> p.green
                    else -> p.accentSoft
                }
                Surface(
                    color = badgeColor.copy(alpha = 0.16f),
                    shape = RoundedCornerShape(99.dp),
                    modifier = Modifier.clickable(role = Role.Button) { showPrivacyCodeDialog = true }.minimumInteractiveComponentSize(),
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 7.dp, vertical = 2.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Icon(Icons.Rounded.Lock, contentDescription = "E2EE", tint = badgeColor, modifier = Modifier.size(11.dp))
                        Spacer(Modifier.width(3.dp))
                        Text(
                            text = when (voice.e2ee.status) {
                                VoiceE2eeStatus.ACTIVE -> "E2EE"
                                VoiceE2eeStatus.WARNING -> "E2EE !"
                                else -> "E2EE…"
                            },
                            color = badgeColor,
                            fontSize = 10.sp,
                            fontWeight = FontWeight.Bold,
                        )
                    }
                }
            }
        }

        if (voice.active && !voice.connecting && !voice.reconnecting && voice.error == null && !voice.e2ee.canSend) {
            Text(
                text = strings.voiceWaitingKeys,
                color = p.amber,
                fontSize = 13.sp,
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp),
            )
        }

        if (voice.phoneCut) {
            Text(
                text = voiceBarWordsFor(strings).phoneCut,
                color = p.amber,
                fontSize = 13.sp,
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp),
            )
        }

        // Cross-platform recording alert (LiveKit "rec" signal + server VoiceState/InCall recording flag)
        val activeRecorders = remember(
            voice.recordingPeers,
            voice.isDmCall,
            voice.targetId,
            ui.dmCalls,
            ui.friends,
            ui.groups,
            ui.voiceSpaceMembers,
            ui.activeSpace.members,
            selfMemberId,
            ui.meAccountId,
        ) {
            val names = LinkedHashSet<String>()
            names.addAll(voice.recordingPeers)
            if (voice.isDmCall) {
                val people = ui.friends.associateBy { it.id }
                val groupPeople = ui.groups.firstOrNull { it.id == voice.targetId }?.people.orEmpty().associateBy { it.id }
                for (c in ui.dmCalls[voice.targetId].orEmpty()) {
                    if (c.id != ui.meAccountId && c.recording == true) {
                        names.add(people[c.id]?.shownName ?: groupPeople[c.id]?.name ?: strings.memberFallback)
                    }
                }
            } else {
                val sourceMembers = if (ui.voiceSpaceBaseUrl.isNotBlank() && ui.voiceSpaceMembers.isNotEmpty()) {
                    ui.voiceSpaceMembers
                } else {
                    ui.activeSpace.members
                }
                for (m in sourceMembers) {
                    if (m.id != selfMemberId && m.voice?.channel == voice.targetId && m.voice.recording == true) {
                        names.add(m.name)
                    }
                }
            }
            names.sorted()
        }
        if (activeRecorders.isNotEmpty()) {
            Surface(
                color = p.redHi.copy(alpha = 0.14f),
                shape = RoundedCornerShape(12.dp),
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 14.dp, vertical = 4.dp)
                    .border(1.dp, p.redHi.copy(alpha = 0.45f), RoundedCornerShape(12.dp)),
            ) {
                Row(
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Box(
                        modifier = Modifier
                            .size(8.dp)
                            .clip(CircleShape)
                            .background(p.redHi),
                    )
                    Text(
                        text = "${strings.recordingAlertLabel}: ${activeRecorders.joinToString(", ")}",
                        color = p.redHi,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.SemiBold,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                    Surface(
                        color = p.s1,
                        shape = CircleShape,
                        modifier = Modifier.clickable { onSetAllowVoiceInClips(!ui.allowVoiceInClips) },
                    ) {
                        Text(
                            text = if (ui.allowVoiceInClips) strings.excludeMyVoice else strings.voiceExcluded,
                            color = if (ui.allowVoiceInClips) p.redHi else p.green,
                            fontSize = 11.sp,
                            fontWeight = FontWeight.SemiBold,
                            modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
                        )
                    }
                }
            }
        }

        watchView?.let { WatchPanel(it, watchPlayer, onFullscreen = { watchFullscreen = true }, onQueue = { showWatchChoices = true }) }

        // Active Radio card (heard on this phone only, and going on while one browses the app)
        activeVoiceChannel?.radio?.takeIf { it.url.isNotBlank() }?.let { radio ->
            Surface(
                color = p.s1,
                shape = RoundedCornerShape(14.dp),
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 14.dp, vertical = 4.dp)
                    .border(1.dp, p.amber.copy(alpha = 0.45f), RoundedCornerShape(14.dp))
                    .clickable(onClick = onToggleRadio),
            ) {
                Row(
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(Icons.Rounded.Radio, contentDescription = null, tint = p.amber, modifier = Modifier.size(22.dp))
                    Spacer(Modifier.width(10.dp))
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = strings.parity.radioLive + if (radio.genre.isNotBlank()) " · ${radio.genre}" else "",
                            color = p.amber,
                            fontSize = 11.sp,
                            fontWeight = FontWeight.Bold,
                        )
                        Text(
                            text = radio.title.ifBlank { radio.url },
                            color = p.t1,
                            fontSize = 13.sp,
                            fontWeight = FontWeight.SemiBold,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                    if (ui.radioListening) {
                        Icon(Icons.Rounded.Stop, contentDescription = strings.parity.stopRadio, tint = p.amber, modifier = Modifier.size(20.dp))
                    } else {
                        Text(strings.parity.listenRadio, color = p.accentSoft, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                    }
                }
            }
        }

        // Featured Remote Screen Share / Unmatched Video Stage (tappable to expand fullscreen)
        val clampedStageIdx = selectedStageIdx.coerceIn(0, (stageFeeds.size - 1).coerceAtLeast(0))
        val primaryFeed = stageFeeds.getOrNull(clampedStageIdx)
        if (primaryFeed != null) {
            val remoteIdx = voice.remoteVideos.indexOf(primaryFeed)
            val feedKey = if (remoteIdx >= 0) "remote:$remoteIdx" else null
            val isShownFullscreen = fullscreenTarget?.key == feedKey
            Surface(
                color = Color.Black,
                shape = RoundedCornerShape(16.dp),
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 14.dp, vertical = 6.dp)
                    .aspectRatio(16f / 9f)
                    .border(1.dp, p.hairlineStrong, RoundedCornerShape(16.dp))
                    .clickable(enabled = feedKey != null) { fullscreenFeedKey = feedKey },
            ) {
                Box(modifier = Modifier.fillMaxSize()) {
                    if (!isShownFullscreen) {
                        LiveKitVideoSurface(
                            room = room,
                            track = primaryFeed.track,
                            modifier = Modifier.fillMaxSize(),
                            loadingText = strings.loading.takeIf { primaryFeed.isScreenShare },
                        )
                    }
                    Surface(
                        color = Color.Black.copy(alpha = 0.65f),
                        shape = RoundedCornerShape(8.dp),
                        modifier = Modifier.align(Alignment.TopStart).padding(10.dp),
                    ) {
                        Text(
                            text = if (primaryFeed.isScreenShare) "${primaryFeed.participantName} · LIVE" else primaryFeed.participantName,
                            color = Color.White,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.SemiBold,
                            modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                        )
                    }
                    IconButton(
                        onClick = { if (feedKey != null) fullscreenFeedKey = feedKey },
                        modifier = Modifier
                            .align(Alignment.TopEnd)
                            .padding(6.dp)
                            .size(34.dp)
                            .clip(CircleShape)
                            .background(Color.Black.copy(alpha = 0.62f)),
                    ) {
                        Icon(
                            Icons.Rounded.Fullscreen,
                            contentDescription = if (isFrench) "Plein écran" else "Fullscreen",
                            tint = Color.White,
                            modifier = Modifier.size(20.dp),
                        )
                    }
                }
            }
            if (primaryFeed.isScreenShare && primaryFeed.hasScreenAudio && primaryFeed.participantId.isNotBlank()) {
                val peerHeard = heard[primaryFeed.participantId] ?: HeardVoice()
                StreamAudioControlBar(
                    heard = peerHeard,
                    words = personWords,
                    overlayStyle = false,
                    onHear = { next -> onHear(primaryFeed.participantId, next) },
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 2.dp),
                )
            }
            if (stageFeeds.size > 1) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .horizontalScroll(rememberScrollState())
                        .padding(horizontal = 14.dp, vertical = 2.dp),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    stageFeeds.forEachIndexed { idx, feed ->
                        val active = idx == clampedStageIdx
                        Surface(
                            color = if (active) p.accent.copy(alpha = 0.24f) else p.s1,
                            shape = CircleShape,
                            modifier = Modifier
                                .border(1.dp, if (active) p.accent else p.hairline, CircleShape)
                                .clickable { selectedStageIdx = idx },
                        ) {
                            Text(
                                text = if (feed.isScreenShare) "${feed.participantName} · LIVE" else feed.participantName,
                                color = if (active) p.t1 else p.t2,
                                fontSize = 11.sp,
                                fontWeight = if (active) FontWeight.Bold else FontWeight.Medium,
                                modifier = Modifier.padding(horizontal = 10.dp, vertical = 5.dp),
                            )
                        }
                    }
                }
            }
        }

        // Fallback local camera tile ONLY while connecting before our own participant card has joined the grid.
        if (voice.cameraOn && voice.localVideoTrack != null && !selfShownInGrid) {
            Box(
                modifier = Modifier
                    .padding(horizontal = 14.dp, vertical = 4.dp)
                    .width(120.dp)
                    .aspectRatio(3f / 4f)
                    .clip(RoundedCornerShape(14.dp))
                    .border(1.dp, p.accent, RoundedCornerShape(14.dp))
                    .clickable { fullscreenFeedKey = "local" },
            ) {
                if (fullscreenTarget?.key != "local") {
                    LiveKitVideoSurface(room = room, track = voice.localVideoTrack, modifier = Modifier.fillMaxSize(), mirror = selfMirror)
                }
                RoundButton(Icons.Rounded.Cameraswitch, strings.flipCamera, Color.Black.copy(alpha = 0.5f), onFlipCamera, Modifier.align(Alignment.BottomEnd))
            }
        }

        // Participants Grid — each participant's live camera replaces their avatar card cleanly (no duplicate preview).
        LazyVerticalGrid(
            columns = GridCells.Fixed(2),
            modifier = Modifier.weight(1f).fillMaxWidth(),
            contentPadding = PaddingValues(14.dp),
            horizontalArrangement = Arrangement.spacedBy(12.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            // Among those who are there: it slides away with them, and never takes the place of the controls.
            lobbyGuide?.let { guide -> item(key = "lobby-guide", span = { GridItemSpan(maxLineSpan) }) { guide() } }
            items(participants, key = { it.id }) { tile ->
                val remoteCam = if (!tile.isSelf) remoteCameraFor(tile) else null
                val remoteCamIdx = remoteCam?.let { voice.remoteVideos.indexOf(it) } ?: -1
                val tileVideoTrack: VideoTrack? = when {
                    tile.isSelf && voice.cameraOn && voice.localVideoTrack != null -> voice.localVideoTrack
                    remoteCam != null -> remoteCam.track
                    else -> null
                }
                val tileFullscreenKey: String? = when {
                    tile.isSelf && voice.cameraOn && voice.localVideoTrack != null -> "local"
                    remoteCamIdx >= 0 -> "remote:$remoteCamIdx"
                    else -> null
                }
                val tileShape = RoundedCornerShape(18.dp)
                val openPerson = {
                    onOpenPerson(if (voice.isDmCall) PersonTarget(accountId = tile.id) else PersonTarget(memberId = tile.id, base = voiceSpaceBase))
                }
                Surface(
                    color = if (tileVideoTrack != null) Color.Black else p.s1,
                    shape = tileShape,
                    modifier = Modifier
                        .fillMaxWidth()
                        .aspectRatio(if (tileVideoTrack != null) 0.9f else 1.1f)
                        .soundGlow(soundbox, tile.id.takeUnless { tile.isSelf }, tileShape)
                        .border(
                            width = if (tile.speaking) 2.dp else 1.dp,
                            color = if (tile.speaking) p.green else if (tile.isSelf && tileVideoTrack != null) p.accent else p.hairline,
                            shape = tileShape,
                        )
                        .then(
                            if (tileFullscreenKey != null) Modifier.clickable { fullscreenFeedKey = tileFullscreenKey }
                            else Modifier.clip(tileShape).clickable(onClick = openPerson)
                        ),
                ) {
                    if (tileVideoTrack != null) {
                        Box(modifier = Modifier.fillMaxSize()) {
                            if (fullscreenTarget?.key != tileFullscreenKey) {
                                LiveKitVideoSurface(
                                    room = room,
                                    track = tileVideoTrack,
                                    modifier = Modifier.fillMaxSize(),
                                    mirror = tile.isSelf && selfMirror,
                                )
                            }
                            if (tile.isSelf) {
                                CameraQualityChip(ui.cameraQuality, strings, onCameraQuality, Modifier.align(Alignment.TopStart).padding(6.dp))
                                RoundButton(Icons.Rounded.Cameraswitch, strings.flipCamera, Color.Black.copy(alpha = 0.55f), onFlipCamera, Modifier.align(Alignment.TopEnd))
                            } else {
                                Box(
                                    modifier = Modifier
                                        .align(Alignment.TopEnd)
                                        .padding(6.dp)
                                        .size(28.dp)
                                        .clip(CircleShape)
                                        .background(Color.Black.copy(alpha = 0.5f)),
                                    contentAlignment = Alignment.Center,
                                ) {
                                    Icon(
                                        Icons.Rounded.Fullscreen,
                                        contentDescription = if (isFrench) "Plein écran" else "Fullscreen",
                                        tint = Color.White,
                                        modifier = Modifier.size(16.dp),
                                    )
                                }
                            }
                            Box(
                                modifier = Modifier
                                    .align(Alignment.BottomCenter)
                                    .fillMaxWidth()
                                    .background(
                                        Brush.verticalGradient(
                                            colors = listOf(Color.Transparent, Color.Black.copy(alpha = 0.72f)),
                                        )
                                    )
                                    .clickable(onClick = openPerson)
                                    .padding(horizontal = 10.dp, vertical = 8.dp),
                            ) {
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Text(
                                        text = tile.name,
                                        color = Color.White,
                                        fontWeight = FontWeight.SemiBold,
                                        fontSize = 13.sp,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                        modifier = Modifier.weight(1f, fill = false),
                                    )
                                    if (tile.muted) {
                                        Spacer(Modifier.width(4.dp))
                                        Icon(Icons.Rounded.MicOff, contentDescription = null, tint = p.redHi, modifier = Modifier.size(14.dp))
                                    }
                                    if (tile.deafened) {
                                        Spacer(Modifier.width(4.dp))
                                        Icon(Icons.Rounded.HeadsetOff, contentDescription = null, tint = p.redHi, modifier = Modifier.size(14.dp))
                                    }
                                }
                            }
                        }
                    } else {
                        Column(
                            modifier = Modifier.fillMaxSize().padding(12.dp),
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.Center,
                        ) {
                            AvatarView(
                                name = tile.name,
                                imageUrl = tile.avatarUrl,
                                size = 64.dp,
                                speaking = tile.speaking,
                            )
                            Spacer(Modifier.height(10.dp))
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Text(
                                    text = tile.name,
                                    color = p.t1,
                                    fontWeight = FontWeight.SemiBold,
                                    fontSize = 14.sp,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.weight(1f, fill = false),
                                )
                                if (tile.muted) {
                                    Spacer(Modifier.width(4.dp))
                                    Icon(Icons.Rounded.MicOff, contentDescription = null, tint = p.redHi, modifier = Modifier.size(14.dp))
                                }
                                if (tile.deafened) {
                                    Spacer(Modifier.width(4.dp))
                                    Icon(Icons.Rounded.HeadsetOff, contentDescription = null, tint = p.redHi, modifier = Modifier.size(14.dp))
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    if (showPrivacyCodeDialog) {
        AlertDialog(
            onDismissRequest = { showPrivacyCodeDialog = false },
            containerColor = p.s1,
            titleContentColor = p.t1,
            icon = {
                Icon(
                    Icons.Rounded.Shield,
                    contentDescription = null,
                    tint = if (voice.e2ee.status == VoiceE2eeStatus.ACTIVE) p.green else p.amber,
                )
            },
            title = { Text("Voice E2EE · X-Wing", fontWeight = FontWeight.Bold) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text(
                        text = "OpenMLS (ML-KEM-768 + X25519) · Epoch ${voice.e2ee.epoch}",
                        color = p.t2,
                        fontSize = 13.sp,
                    )
                    if (voice.e2ee.privacyCode.isNotBlank()) {
                        Surface(
                            color = p.s2,
                            shape = RoundedCornerShape(12.dp),
                            modifier = Modifier.fillMaxWidth().border(1.dp, p.hairlineStrong, RoundedCornerShape(12.dp)),
                        ) {
                            Text(
                                text = voice.e2ee.privacyCode,
                                color = p.t1,
                                fontFamily = FontFamily.Monospace,
                                fontWeight = FontWeight.Bold,
                                fontSize = 15.sp,
                                modifier = Modifier.padding(14.dp),
                            )
                        }
                    }
                    if (voice.e2ee.warningReason != null) {
                        Text(
                            text = when (voice.e2ee.warningReason) {
                                "ghost_peer" -> strings.voiceUnverifiedPeer
                                "legacy_mixed" -> strings.voicePeerInClear
                                else -> strings.voiceKeysPending
                            },
                            color = p.amber,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.SemiBold,
                        )
                    }
                }
            },
            confirmButton = {
                TextButton(onClick = { showPrivacyCodeDialog = false }) {
                    Text("OK", color = p.accentSoft)
                }
            },
        )
    }

    if (showWatchChoices && activeVoiceChannel != null) {
        val ownerName = ui.voiceSpaceMembers.firstOrNull { it.id == activeVoiceChannel.owner }?.name
        WatchChoices(activeVoiceChannel, ownerName, watchHere, voice.deafened, watch, strings) { showWatchChoices = false }
    }

    if (showVoiceSettings) {
        VoiceSettingsSheet(
            choices = choices,
            voice = voice,
            quality = ui.cameraQuality,
            strings = strings,
            onChoices = onChoices,
            onQuality = onCameraQuality,
            onOutput = onOutput,
            onPreview = onPreview,
            onToggleCamera = onToggleCamera,
            onClose = { showVoiceSettings = false },
            picture = { track -> LiveKitVideoSurface(room = room, track = track, modifier = Modifier.fillMaxSize(), mirror = selfMirror) },
        )
    }

    if (showSoundboxSheet) {
        SoundboxSheet(soundbox, strings) { showSoundboxSheet = false }
    }

    if (fullscreenTarget != null) {
        val fsHeard = if (fullscreenTarget.participantId.isNotBlank()) {
            heard[fullscreenTarget.participantId] ?: HeardVoice()
        } else {
            HeardVoice()
        }
        FullscreenVideoDialog(
            room = room,
            target = fullscreenTarget,
            mirror = fullscreenTarget.key == "local" && selfMirror,
            isFrench = isFrench,
            loadingText = strings.loading.takeIf { fullscreenTarget.isScreenShare },
            streamHeard = fsHeard,
            personWords = personWords,
            onHearStream = { next ->
                if (fullscreenTarget.participantId.isNotBlank()) {
                    onHear(fullscreenTarget.participantId, next)
                }
            },
            onDismiss = { fullscreenFeedKey = null },
        )
    }
}

@Composable
private fun FullscreenVideoDialog(
    room: Room?,
    target: FullscreenVideoTarget,
    mirror: Boolean,
    isFrench: Boolean,
    loadingText: String?,
    streamHeard: HeardVoice,
    personWords: PersonWords,
    onHearStream: (HeardVoice) -> Unit,
    onDismiss: () -> Unit,
) {
    val ctx = LocalContext.current
    val activity = remember(ctx) { ctx.findActivity() }
    var landscape by remember(target.key) { mutableStateOf(target.isScreenShare) }
    var showChrome by remember { mutableStateOf(true) }
    var scale by remember(target.key) { mutableFloatStateOf(1f) }
    var offset by remember(target.key) { mutableStateOf(Offset.Zero) }

    DisposableEffect(activity, landscape) {
        val prevOrientation = activity?.requestedOrientation ?: ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
        activity?.requestedOrientation = if (landscape) {
            ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
        } else {
            ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
        }
        onDispose {
            activity?.requestedOrientation = prevOrientation
        }
    }

    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(
            usePlatformDefaultWidth = false,
            decorFitsSystemWindows = false,
        ),
    ) {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(Color.Black)
                .pointerInput(target.key) {
                    detectTapGestures(
                        onTap = { showChrome = !showChrome },
                        onDoubleTap = {
                            if (scale > 1.05f) {
                                scale = 1f
                                offset = Offset.Zero
                            } else {
                                scale = 2.25f
                            }
                        },
                    )
                }
                .pointerInput(target.key) {
                    detectTransformGestures { _, pan, zoom, _ ->
                        val nextScale = (scale * zoom).coerceIn(1f, 4f)
                        scale = nextScale
                        offset = if (nextScale <= 1.01f) {
                            Offset.Zero
                        } else {
                            val maxX = size.width * (nextScale - 1f) * 0.5f
                            val maxY = size.height * (nextScale - 1f) * 0.5f
                            Offset(
                                x = (offset.x + pan.x).coerceIn(-maxX, maxX),
                                y = (offset.y + pan.y).coerceIn(-maxY, maxY),
                            )
                        }
                    }
                },
            contentAlignment = Alignment.Center,
        ) {
            LiveKitVideoSurface(
                room = room,
                track = target.track,
                mirror = mirror,
                modifier = Modifier
                    .fillMaxSize()
                    .graphicsLayer(
                        scaleX = scale,
                        scaleY = scale,
                        translationX = offset.x,
                        translationY = offset.y,
                    ),
                loadingText = loadingText,
            )

            if (showChrome) {
                Row(
                    modifier = Modifier
                        .align(Alignment.TopCenter)
                        .fillMaxWidth()
                        .background(
                            Brush.verticalGradient(
                                colors = listOf(Color.Black.copy(alpha = 0.72f), Color.Transparent),
                            )
                        )
                        .statusBarsPadding()
                        .padding(horizontal = 12.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Surface(
                        color = Color.Black.copy(alpha = 0.55f),
                        shape = RoundedCornerShape(10.dp),
                    ) {
                        Text(
                            text = if (target.isScreenShare) "${target.title} · LIVE" else target.title,
                            color = Color.White,
                            fontSize = 13.sp,
                            fontWeight = FontWeight.SemiBold,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                        )
                    }
                    Spacer(Modifier.weight(1f))
                    IconButton(
                        onClick = { landscape = !landscape },
                        modifier = Modifier
                            .size(40.dp)
                            .clip(CircleShape)
                            .background(Color.Black.copy(alpha = 0.55f)),
                    ) {
                        Icon(
                            Icons.Rounded.ScreenRotation,
                            contentDescription = if (isFrench) "Pivoter l'écran" else "Rotate screen",
                            tint = Color.White,
                        )
                    }
                    Spacer(Modifier.width(8.dp))
                    IconButton(
                        onClick = onDismiss,
                        modifier = Modifier
                            .size(40.dp)
                            .clip(CircleShape)
                            .background(Color.Black.copy(alpha = 0.55f)),
                    ) {
                        Icon(
                            Icons.Rounded.FullscreenExit,
                            contentDescription = if (isFrench) "Quitter le plein écran" else "Exit fullscreen",
                            tint = Color.White,
                        )
                    }
                }

                if (target.isScreenShare && target.hasScreenAudio && target.participantId.isNotBlank()) {
                    Box(
                        modifier = Modifier
                            .align(Alignment.BottomCenter)
                            .fillMaxWidth()
                            .background(
                                Brush.verticalGradient(
                                    colors = listOf(Color.Transparent, Color.Black.copy(alpha = 0.72f)),
                                )
                            )
                            .navigationBarsPadding()
                            .padding(horizontal = 16.dp, vertical = 12.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        StreamAudioControlBar(
                            heard = streamHeard,
                            words = personWords,
                            overlayStyle = true,
                            onHear = onHearStream,
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun StreamAudioControlBar(
    heard: HeardVoice,
    words: PersonWords,
    overlayStyle: Boolean,
    onHear: (HeardVoice) -> Unit,
    modifier: Modifier = Modifier,
) {
    val p = LocalRooftopPalette.current
    val percent = if (heard.screenMuted) 0 else (heard.screenVolume * 100f).roundToInt().coerceIn(0, 200)
    val effectivelyMuted = heard.screenMuted || percent == 0
    val containerColor = if (overlayStyle) Color.Black.copy(alpha = 0.68f) else p.s1
    val borderColor = if (overlayStyle) Color.White.copy(alpha = 0.18f) else p.hairline
    val fgColor = if (overlayStyle) Color.White else p.t1
    val mutedTrackColor = if (overlayStyle) Color.White.copy(alpha = 0.25f) else p.s4
    val tickColor = if (overlayStyle) Color.White.copy(alpha = 0.55f) else p.t3

    Surface(
        color = containerColor,
        shape = RoundedCornerShape(12.dp),
        modifier = modifier
            .border(1.dp, borderColor, RoundedCornerShape(12.dp))
            .pointerInput(Unit) { detectTapGestures { } },
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 10.dp, vertical = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            IconButton(
                onClick = { onHear(heard.copy(screenMuted = !heard.screenMuted)) },
                modifier = Modifier.size(34.dp),
            ) {
                Icon(
                    imageVector = if (effectivelyMuted) Icons.AutoMirrored.Rounded.VolumeOff else Icons.AutoMirrored.Rounded.VolumeUp,
                    contentDescription = if (effectivelyMuted) words.unmuteStreamAudio else words.muteStreamAudio,
                    tint = if (effectivelyMuted) p.redHi else fgColor,
                    modifier = Modifier.size(18.dp),
                )
            }
            Slider(
                value = percent.toFloat(),
                onValueChange = { raw ->
                    onHear(heard.copy(screenVolume = volumeUnderFinger(raw), screenMuted = false))
                },
                valueRange = 0f..200f,
                thumb = { Box(Modifier.size(20.dp).clip(CircleShape).background(Color.White)) },
                track = {
                    Box(Modifier.fillMaxWidth().height(14.dp), contentAlignment = Alignment.CenterStart) {
                        Box(Modifier.fillMaxWidth().height(5.dp).clip(CircleShape).background(mutedTrackColor))
                        Box(
                            Modifier
                                .fillMaxWidth((percent / 200f).coerceIn(0f, 1f))
                                .height(5.dp)
                                .clip(CircleShape)
                                .background(if (effectivelyMuted) p.redHi.copy(alpha = 0.65f) else p.accent)
                        )
                        Box(Modifier.align(Alignment.Center).size(width = 2.dp, height = 12.dp).background(tickColor))
                    }
                },
                modifier = Modifier.weight(1f).semantics {
                    contentDescription = words.streamVolume
                    stateDescription = "$percent %"
                },
            )
            Text(
                text = "$percent %",
                color = if (effectivelyMuted) p.redHi else fgColor,
                fontSize = 12.sp,
                fontFamily = FontFamily.Monospace,
                fontWeight = FontWeight.SemiBold,
                modifier = Modifier
                    .clip(RoundedCornerShape(6.dp))
                    .clickable(
                        enabled = heard.screenMuted || percent != 100,
                        onClickLabel = words.back100,
                        role = Role.Button,
                    ) {
                        onHear(heard.copy(screenVolume = 1f, screenMuted = false))
                    }
                    .padding(horizontal = 6.dp, vertical = 4.dp),
            )
        }
    }
}

@Composable
private fun LiveKitVideoSurface(room: Room?, track: VideoTrack, modifier: Modifier = Modifier, loadingText: String? = null, mirror: Boolean = false) {
    var rendererRef by remember { mutableStateOf<TextureViewRenderer?>(null) }
    var initializedRoom by remember { mutableStateOf<Room?>(null) }
    AndroidView(
        factory = { ctx ->
            TextureViewRenderer(ctx).also { tv ->
                rendererRef = tv
                if (room != null) {
                    runCatching { room.initVideoRenderer(tv) }
                    initializedRoom = room
                }
            }
        },
        update = { tv ->
            rendererRef = tv
            tv.setMirror(mirror)
            if (room != null && initializedRoom !== room) {
                runCatching { room.initVideoRenderer(tv) }
                initializedRoom = room
            }
        },
        modifier = modifier,
    )
    DisposableEffect(track, rendererRef) {
        val tv = rendererRef
        if (tv != null) {
            runCatching { track.addRenderer(tv) }
        }
        onDispose {
            if (tv != null) {
                runCatching { track.removeRenderer(tv) }
            }
        }
    }
    // A shared screen says it is loading until its first picture, instead of a black box.
    if (loadingText != null) {
        var hasPicture by remember(track) { mutableStateOf(false) }
        if (!hasPicture) {
            DisposableEffect(track) {
                val firstPicture = VideoSink { hasPicture = true }
                runCatching { track.addRenderer(firstPicture) }
                onDispose { runCatching { track.removeRenderer(firstPicture) } }
            }
            Column(
                modifier = modifier,
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterVertically),
            ) {
                CircularProgressIndicator(color = Color.White, strokeWidth = 2.dp, modifier = Modifier.size(24.dp))
                Text(loadingText, color = Color.White, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
            }
        }
    }
    DisposableEffect(Unit) {
        onDispose {
            rendererRef?.let { tv ->
                runCatching { tv.release() }
            }
            rendererRef = null
            initializedRoom = null
        }
    }
}
