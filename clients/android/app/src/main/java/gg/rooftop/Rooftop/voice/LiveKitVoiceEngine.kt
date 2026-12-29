package gg.rooftop.Rooftop.voice

import android.content.Context
import android.content.Intent
import gg.rooftop.Rooftop.AudioRoutePlugin
import gg.rooftop.Rooftop.BuildConfig
import gg.rooftop.Rooftop.CallPlugin
import gg.rooftop.Rooftop.core.crypto.extractLiveKitTokenRoom
import gg.rooftop.Rooftop.core.crypto.voiceMlsScope
import gg.rooftop.Rooftop.core.model.CutBy
import gg.rooftop.Rooftop.core.model.MediaUrls
import gg.rooftop.Rooftop.core.model.VoiceHold
import gg.rooftop.Rooftop.core.model.cutAfter
import gg.rooftop.Rooftop.core.net.AndroidErrorReporter
import io.livekit.android.LiveKit
import io.livekit.android.RoomOptions
import io.livekit.android.e2ee.E2EEOptions
import io.livekit.android.events.DisconnectReason
import io.livekit.android.events.RoomEvent
import io.livekit.android.events.collect
import io.livekit.android.room.Room
import io.livekit.android.room.track.RemoteAudioTrack
import io.livekit.android.room.track.Track
import io.livekit.android.room.track.VideoTrack
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlin.coroutines.resume

data class RemoteVideoFeed(
    val participantId: String = "",
    val participantName: String,
    val isScreenShare: Boolean,
    val hasScreenAudio: Boolean = false,
    val track: VideoTrack,
)

data class LiveVoiceState(
    val active: Boolean = false,
    /** When we came in, by this phone's clock. */
    val joinedAt: Long = 0L,
    val connecting: Boolean = false,
    /** It was on, and the network is cut: it comes back by itself ([VoiceCut]). */
    val reconnecting: Boolean = false,
    /** The system put the call on hold, for a phone call: nothing of it is heard nor sent. */
    val phoneHeld: Boolean = false,
    /** A phone call cut our mic, that was open: it stays so until it is opened by hand. */
    val phoneCut: Boolean = false,
    val isDmCall: Boolean = false,
    val targetId: String = "",
    val serverBase: String = "",
    val title: String = "",
    val subtitle: String = "",
    val muted: Boolean = false,
    val deafened: Boolean = false,
    /** A moderator holds our mic, or our sound. */
    val serverSilenced: Boolean = false,
    val cameraOn: Boolean = false,
    val screenOn: Boolean = false,
    val frontCamera: Boolean = true,
    val audioRoute: String = "speaker",
    val outputs: List<AudioOutput> = emptyList(),
    /** The button to talk is held. */
    val talking: Boolean = false,
    val speakingIds: Set<String> = emptySet(),
    val recordingPeers: List<String> = emptyList(),
    val localVideoTrack: VideoTrack? = null,
    /** Our own picture before the camera is on: it goes nowhere. */
    val preview: VideoTrack? = null,
    val remoteVideos: List<RemoteVideoFeed> = emptyList(),
    val e2ee: VoiceE2eeUiState = VoiceE2eeUiState(),
    val error: String? = null,
) {
    /** Which call it is, null outside one: the same as before something was asked for, or another one answered since. */
    val call: Long? get() = joinedAt.takeIf { active }
}

/** How long the call waits for its microphone before the rest of it opens. */
private const val MIC_OPENS_MS = 2_000L

/** How long a call that is finding its way to the sound again is left to find it, before a new pass starts it over. */
private const val FINDS_AGAIN_MS = 4_000L

/**
 * Whether the sound that ended for [reason] ends the call too: only when its room is gone. Whatever else closed it, the
 * server says whether we still have our seat when we ask for a new pass, and the call never stays on screen without sound.
 */
fun mediaEndsCall(reason: DisconnectReason): Boolean = reason == DisconnectReason.ROOM_DELETED

/**
 * 100% Native Android LiveKit voice & video engine with SOTA 2027 Post-Quantum Voice E2EE
 * (`mls-xwing-sframe-v1`: Rust OpenMLS X-Wing ML-KEM-768 + X25519 + LiveKit SFrame HKDF).
 */
class LiveKitVoiceEngine(
    private val context: Context,
    private val scope: CoroutineScope,
    private val onStateSynced: (muted: Boolean, deafened: Boolean, cam: Boolean) -> Unit,
    /** False when it could not leave: the connection to the server is down. */
    private val onMlsOutbound: (isDmCall: Boolean, targetId: String, op: JsonObject) -> Boolean,
    private val onLeaveRequested: () -> Unit,
    private val onCryptoUnavailable: () -> Unit,
    /** The sound of a call that goes on is gone: a new pass is to be asked for. */
    private val onMediaLost: () -> Unit = {},
    /** Our screen could not be shown: refused by the server, or by Android. */
    private val onShareRefused: (byServer: Boolean) -> Unit = {},
    private val onLocalVoiceActivity: (() -> Unit)? = null,
    private val onAudioIncident: ((kind: String, detail: String) -> Unit)? = null,
    /** A moderator holds our mic, or our sound too: said when they cut it, and when we try to open it. */
    private val onHeld: (sound: Boolean) -> Unit = {},
    /** How loud each person is heard here, and whom one blocked. */
    private val hearing: VoiceHearing = VoiceHearing({ null }, {}),
    /** A phone call holds ours: whatever else plays with it stops too. */
    private val onPhoneHold: () -> Unit = {},
    /** The mic was asked for while a phone call goes on: it stays cut. */
    private val onPhoneCut: () -> Unit = {},
    /** The quality chosen for our camera. */
    private val cameraQuality: () -> CameraQuality = { CameraQuality.HD },
    /** What one set for every call. */
    private val choices: () -> VoiceChoices = { VoiceChoices() },
) {
    private val _state = MutableStateFlow(LiveVoiceState())
    val state: StateFlow<LiveVoiceState> = _state.asStateFlow()

    @Volatile
    var room: Room? = null
        private set

    /** Whether the way to the sound is open, or being opened. */
    @Volatile
    var mediaHeld = false
        private set

    /** Cut, nobody is heard: whoever spoke last is not shown speaking on and on. */
    private val cut = VoiceCut(scope, { soundIsBack { room?.received().orEmpty() } }) { shown -> _state.update { it.copy(reconnecting = shown && it.active, speakingIds = if (shown) emptySet() else it.speakingIds) } }

    /** Grows with each step of a call on its way ([arrives]). */
    val steps = MutableStateFlow(0)

    private val connectGeneration = ConnectTurns()
    private var eventCollectorJob: Job? = null
    private var e2eeController: VoiceE2eeController? = null
    @Volatile
    private var lastVoiceActivityMs: Long = 0L

    /** Which room of which media server [room] is in: a pass for the same one leaves it alone. */
    private var heldPlace: String? = null

    private var hold = VoiceHold()
        set(value) {
            field = value
            _state.update { it.copy(serverSilenced = value.holdsMic) }
        }
    private var cameraTurns = CameraTurns()
    private var camera: RoomCamera? = null
    private var previewAsked = false
    private var micTurns = MicTurns()
    private var mic: RoomMic? = null
    private var releaseJob: Job? = null

    private var systemUnmute: Job? = null

    /** The encryption the server asked for in this call: from then on it never goes without. */
    private var announcedSuite: String? = null

    /** Our screen while it is shown, kept through a call that comes back, and its place in the room of now. */
    private var share: ScreenShare? = null
    private var shareTurns = ShareTurns()
    private var shareLine: RoomShare? = null

    /** Remote peers currently signaling call recording over LiveKit DataChannel `"rec"`. */
    private val peerRecorders = LinkedHashMap<String, Pair<String, Long>>()

    init {
        CallPlugin.init(context, object : CallPlugin.CallCallbacks {
            override fun onLeaveRequested() {
                leave()
                this@LiveKitVoiceEngine.onLeaveRequested()
            }

            override fun onOsMuteChanged(muted: Boolean) {
                if (!_state.value.muted) return setMuted(muted)
                systemUnmute?.cancel()
                if (muted) return
                // Told to be cut again, as it is here, until it is sure that a person opened it.
                syncOngoingCallNotification()
                systemUnmute = scope.launch(Dispatchers.Main) {
                    delay(SystemUnmute.WAIT_MS)
                    if (SystemUnmute.obeyed(AudioRoutePlugin.sinceMovedMs())) setMuted(false)
                }
            }

            override fun onOsHoldChanged(held: Boolean, call: Boolean) {
                // Before the hold is lifted: nothing tells a phone call that ended from one whose other side only waits.
                if (call) cutForPhone()
                _state.update { it.copy(phoneHeld = held) }
                if (held) onPhoneHold()
                scope.launch(Dispatchers.Main) {
                    val r = room ?: return@launch
                    settleMic(r)
                    applyVolumes(r)
                }
            }

            override fun onNotificationToggleMute() {
                toggleMute()
            }

            override fun onNotificationToggleSpeaker() {
                toggleSpeaker()
            }

            override fun onNotificationStopSharing() {
                stopScreenShare()
            }
        })
        AudioRoutePlugin.init(context) { route ->
            _state.update { it.copy(audioRoute = route, outputs = AudioRoutePlugin.outputs()) }
            syncOngoingCallNotification()
        }
    }

    private fun syncOngoingCallNotification() {
        val st = _state.value
        if (!st.active) return
        CallPlugin.updateCall(st.title, st.subtitle, "Disconnect", st.muted, st.cameraOn, st.audioRoute == "speaker")
    }

    fun startConnecting(
        isDmCall: Boolean,
        targetId: String,
        serverBase: String,
        title: String,
        subtitle: String,
        startMuted: Boolean = false,
        defaultSpeaker: Boolean = true,
        cutBy: CutBy? = null,
    ) {
        this.cutBy = cutBy
        cut.reset()
        connectGeneration.end()
        forgetPictures()
        systemUnmute?.cancel()
        // The call before is not listened to any more: its end would end this one.
        eventCollectorJob?.cancel()
        eventCollectorJob = null
        e2eeController?.close()
        e2eeController = null
        announcedSuite = null
        peerRecorders.clear()
        val prevRoom = room
        room = null
        if (prevRoom != null) {
            scope.launch(Dispatchers.Main) {
                runCatching { prevRoom.disconnect() }
                runCatching { prevRoom.release() }
            }
        }
        // Already in that room, the server does not tell its sanctions again.
        val before = _state.value
        val sameRoom = before.active && !isDmCall && !before.isDmCall && before.targetId == targetId && before.serverBase == serverBase
        if (!sameRoom) hold = VoiceHold()
        val muted = startMuted || cutBy != null || hold.holdsMic
        _state.update {
            it.copy(
                active = true,
                joinedAt = if (sameRoom) before.joinedAt else System.currentTimeMillis(),
                connecting = true,
                isDmCall = isDmCall,
                targetId = targetId,
                serverBase = serverBase,
                title = title,
                subtitle = subtitle,
                muted = muted,
                phoneCut = cutBy == CutBy.PHONE,
                deafened = hold.sound,
                serverSilenced = hold.holdsMic,
                cameraOn = false,
                speakingIds = emptySet(),
                recordingPeers = emptyList(),
                localVideoTrack = null,
                remoteVideos = emptyList(),
                e2ee = VoiceE2eeUiState(status = VoiceE2eeStatus.NEGOTIATING),
                error = null,
            )
        }
        CallPlugin.startCall(title, subtitle, "Disconnect", false, muted, defaultSpeaker)
        val route = AudioRoutePlugin.applyInitialRoute(defaultSpeaker)
        _state.update { it.copy(audioRoute = route) }
        syncOngoingCallNotification()
    }

    /** What the server calls the room, and itself. Nothing else of the call changes. */
    fun rename(title: String?, subtitle: String?) {
        val before = _state.value
        if (!before.active || before.isDmCall) return
        _state.update { it.copy(title = title ?: it.title, subtitle = subtitle?.takeIf(String::isNotBlank) ?: it.subtitle) }
        if (_state.value != before) syncOngoingCallNotification()
    }

    /** Updates active channel metadata when the server moves us to another room or AFK channel. */
    fun updateTargetChannel(newChannelId: String, newTitle: String) {
        // A sanction is the room's: the one we are taken to tells its own, and the old one's lift would never reach us.
        hold = VoiceHold()
        _state.update {
            it.copy(
                targetId = newChannelId,
                title = newTitle.ifBlank { it.title },
                serverSilenced = false,
                connecting = true,
                speakingIds = emptySet(),
                remoteVideos = emptyList(),
                error = null,
            )
        }
        syncOngoingCallNotification()
    }

    fun connectMedia(
        serverBase: String,
        rawMediaUrl: String,
        token: String,
        localIdentity: String,
        e2eeOrigin: String,
        e2eeSuite: String? = null,
    ) {
        steps.update { it + 1 }
        // A pass comes from the server: whatever the line went through before, it is back.
        cut.line(down = false)
        val resolvedUrl = MediaUrls.resolveMediaWsUrl(serverBase, rawMediaUrl)
        val isDm = _state.value.isDmCall
        val target = _state.value.targetId
        if (!e2eeSuite.isNullOrBlank()) announcedSuite = e2eeSuite
        val suite = announcedSuite
        mediaHeld = true
        val roomName = extractLiveKitTokenRoom(token)
        val place = roomName?.let { "$resolvedUrl $it $localIdentity" }
        connectGeneration.pass(scope, Dispatchers.Main, goesOn = goesOn@{
            val before = room
            if (before != null && place != null && place == heldPlace && stillCarries(before)) {
                // Our connection to the server dropped, not the call: it never stopped, and nothing of it is started over.
                if (!isActive || room !== before) return@goesOn true
                e2eeController?.goOn()
                followPeers(e2eeController, before)
                cut.goesOn()
                _state.update { it.copy(connecting = false, error = null) }
                return@goesOn true
            }
            // Left, or another pass opened the call meanwhile.
            room !== before
        }) launch@{ gen ->
            eventCollectorJob?.cancel()
            eventCollectorJob = null
            e2eeController?.close()
            e2eeController = null
            forgetPictures()
            room?.let { prev ->
                runCatching { prev.disconnect() }
                runCatching { prev.release() }
            }

            room = null
            heldPlace = null
            if (connectGeneration.get() != gen || !isActive) return@launch
            _state.update { it.copy(e2ee = VoiceE2eeUiState(status = VoiceE2eeStatus.NEGOTIATING)) }

            // The encryption first: a call that cannot have the one it needs is left, never joined in clear.
            val keyProvider = runCatching {
                // Loads WebRTC, which only LiveKit.create does otherwise: too late for the key provider of a first call.
                LiveKit.init(context.applicationContext)
                keepFirstWordsSmall(context.applicationContext)
                RooftopSFrameKeyProvider()
            }
                .onFailure { err -> AndroidErrorReporter.report("android_voice_e2ee", "sframe_key_provider_failed", err) }
                .getOrNull()
            var opened = false
            lateinit var newRoom: Room
            // On the main thread, once both the wait is over and sending is allowed, whichever comes last.
            var waited = false
            suspend fun openLocalMedia() {
                if (connectGeneration.get() != gen || !waited || opened || room !== newRoom || !_state.value.e2ee.canSend) return
                opened = true
                // On its own: a mic that is tried again holds back neither the camera nor the call.
                val opening = scope.launch(Dispatchers.Main) { settleMic(newRoom) }
                withTimeoutOrNull(MIC_OPENS_MS) { opening.join() }
                if (_state.value.cameraOn) settleCamera(newRoom)
                settleShare(newRoom)
                e2eeController?.syncLocalTrackPublished(newRoom)
                refreshMediaTracks(newRoom)
            }
            val controller = keyProvider?.let {
                VoiceE2eeController(
                    identity = localIdentity,
                    scope = voiceMlsScope(e2eeOrigin, roomName ?: target),
                    keyProvider = it,
                    scopeCoroutine = scope,
                    sendMls = { op -> onMlsOutbound(isDm, target, op) },
                    onStateChanged = { e2eeUi ->
                        if (connectGeneration.get() != gen) return@VoiceE2eeController
                        _state.update { st -> st.copy(e2ee = e2eeUi) }
                        if (e2eeUi.canSend && !opened) scope.launch(Dispatchers.Main) { openLocalMedia() }
                    },
                    requiredSuite = suite,
                )
            }
            val start = voiceCryptoStart(suite, localIdentity, e2eeOrigin) { controller?.openSession() == true }
            if (connectGeneration.get() != gen || !isActive) {
                controller?.close()
                return@launch
            }
            if (start == VoiceCryptoStart.STOP) {
                AndroidErrorReporter.report("android_voice_e2ee", "voice_crypto_unavailable identity=${localIdentity.isNotBlank()} suite=${suite ?: "none"}")
                controller?.close()
                onCryptoUnavailable()
                return@launch
            }

            newRoom = LiveKit.create(
                appContext = context.applicationContext,
                options = if (keyProvider != null) RoomOptions(e2eeOptions = E2EEOptions(keyProvider = keyProvider)) else RoomOptions(),
            )
            if (connectGeneration.get() != gen || !isActive) {
                controller?.close()
                runCatching { newRoom.release() }
                return@launch
            }
            room = newRoom
            cameraTurns = CameraTurns()
            // Without a controller, the server is an old one that announced no encryption.
            camera = RoomCamera(newRoom, { track -> _state.update { it.copy(preview = track) } }) { sid -> controller?.covers(newRoom, sid) ?: true }
            micTurns = MicTurns()
            mic = RoomMic(newRoom, { on -> newRoom.localParticipant.setMicrophoneEnabled(on) }) { sid ->
                controller?.syncLocalTrackPublished(newRoom)
                controller?.seals(newRoom, sid) ?: true
            }
            heldPlace = place
            e2eeController = controller
            // Only here on a server that announced no encryption.
            if (controller == null) _state.update { it.copy(e2ee = VoiceE2eeUiState(canSend = true)) }

            eventCollectorJob = scope.launch(Dispatchers.Main) {
                val unread = UnreadTracks(this, { who, sid -> lookAt(newRoom, who, sid) }, { who, ok -> controller?.heard(who, ok) })
                newRoom.events.collect { event ->
                    if (connectGeneration.get() != gen || room !== newRoom) return@collect
                    when (event) {
                        is RoomEvent.ActiveSpeakersChanged -> {
                            val ids = event.speakers.mapNotNull { it.identity?.value }.toSet()
                            _state.update { it.copy(speakingIds = ids) }
                            val localSpeaking = event.speakers.any { it == newRoom.localParticipant } ||
                                (localIdentity.isNotBlank() && localIdentity in ids)
                            if (localSpeaking) notifyLocalVoiceActivity()
                        }
                        // Starting over, LiveKit publishes again what was open: all rests until we open it ourselves.
                        is RoomEvent.Reconnecting -> {
                            cut.sound(down = true)
                            mic?.rest()
                            camera?.rest()
                            shareLine?.rest()
                        }
                        is RoomEvent.Reconnected -> {
                            cut.sound(down = false)
                            scope.launch(Dispatchers.Main) { settleMic(newRoom) }
                            scope.launch(Dispatchers.Main) { settleCamera(newRoom) }
                            scope.launch(Dispatchers.Main) { settleShare(newRoom) }
                        }
                        is RoomEvent.TrackPublished -> {
                            if (event.participant === newRoom.localParticipant) when (event.publication.source) {
                                Track.Source.CAMERA -> scope.launch(Dispatchers.Main) { settleCamera(newRoom) }
                                // Cut while the connection was starting over, it was published open again.
                                Track.Source.MICROPHONE -> scope.launch(Dispatchers.Main) { settleMic(newRoom) }
                                else -> Unit
                            }
                            controller?.syncLocalTrackPublished(newRoom)
                            refreshMediaTracks(newRoom)
                            applyVolumes(newRoom)
                        }
                        is RoomEvent.TrackSubscribed -> {
                            if (BuildConfig.DEBUG) (event.track as? RemoteAudioTrack)?.addSink(SoundHeard())
                            followPeers(controller, newRoom)
                        }
                        is RoomEvent.TrackE2EEStateEvent -> {
                            val who = event.participant.identity?.value
                            val readable = readable(event.state)
                            if (who != null && readable != null) unread.changed(who, event.publication.sid, readable)
                        }
                        is RoomEvent.ParticipantConnected -> followPeers(controller, newRoom)
                        is RoomEvent.ParticipantDisconnected -> {
                            event.participant.identity?.value?.let { peerRecorders.remove(it) }
                            publishRecordingPeers()
                            followPeers(controller, newRoom)
                        }
                        is RoomEvent.DataReceived -> {
                            if (event.topic == "rec") {
                                val senderId = event.participant?.identity?.value
                                    ?: event.participantIdentity
                                val fallback = event.participant?.name?.takeIf { it.isNotBlank() } ?: senderId
                                handleRecData(senderId, fallback, event.data)
                            }
                        }
                        is RoomEvent.TrackUnsubscribed,
                        is RoomEvent.TrackUnpublished -> followPeers(controller, newRoom)
                        is RoomEvent.TrackMuted,
                        is RoomEvent.TrackUnmuted -> {
                            refreshMediaTracks(newRoom)
                            applyVolumes(newRoom)
                        }
                        is RoomEvent.Disconnected -> {
                            peerRecorders.clear()
                            _state.update { it.copy(speakingIds = emptySet(), recordingPeers = emptyList(), remoteVideos = emptyList(), localVideoTrack = null) }
                            if (!mediaEndsCall(event.reason)) mediaLost(newRoom, "Media connection lost") else if (room === newRoom) onLeaveRequested()
                        }
                        else -> Unit
                    }
                }
            }

            runCatching {
                withTimeout(MEDIA_CONNECT_MS) { newRoom.connect(url = resolvedUrl, token = token) }
                if (connectGeneration.get() != gen || !isActive || room !== newRoom) {
                    runCatching { newRoom.disconnect() }
                    runCatching { newRoom.release() }
                    controller?.close()
                    return@launch
                }
                controller?.attachRoom(newRoom)
                controller?.setLivePeers(newRoom.remoteParticipants.values.mapNotNull { it.identity?.value })
                controller?.start()
                // Wait briefly for the first keys (or the fallback of a server without encryption). Later ones open the media as they come.
                controller?.waitForInitialEpoch(1600L)
                if (connectGeneration.get() != gen || !isActive || room !== newRoom) {
                    runCatching { newRoom.disconnect() }
                    runCatching { newRoom.release() }
                    controller?.close()
                    return@launch
                }
                waited = true
                openLocalMedia()
                applyVolumes(newRoom)
                refreshMediaTracks(newRoom)
                cut.opened()
                _state.update { it.copy(connecting = false, error = null) }
            }.onFailure { err ->
                // Replaced by a newer pass, or left: not a failure.
                if (connectGeneration.get() != gen || !isActive || room !== newRoom) {
                    runCatching { newRoom.disconnect() }
                    runCatching { newRoom.release() }
                    controller?.close()
                    return@launch
                }
                AndroidErrorReporter.report("android_voice", "livekit_connect_failed", err)
                onAudioIncident?.invoke("livekit_connect_failed", err.message ?: err.javaClass.simpleName)
                mediaLost(newRoom, err.message ?: "Media connection failed")
            }
        }
    }

    /** Whether [r] still has its way to the sound. One that is finding it again is given a moment: starting over takes longer. */
    private suspend fun stillCarries(r: Room): Boolean {
        withTimeoutOrNull(FINDS_AGAIN_MS) { while (r.state == Room.State.RECONNECTING) delay(50L) }
        return r.state == Room.State.CONNECTED
    }

    /** Whether the phone has a network. */
    fun network(online: Boolean) = cut.network(down = !online)

    /** The connection to the server of the room is down. A private call goes on without it, as long as its sound does. */
    fun signallingLost() {
        if (!_state.value.isDmCall) cut.line(down = true)
    }

    /** The connection to the server is back, and our seat was asked for again: the encryption says again what was lost. */
    fun signallingBack() {
        cut.line(down = false)
        e2eeController?.signallingBack()
    }

    /** Whether more arrives of a track that could not be read. */
    private suspend fun lookAt(r: Room, who: String, sid: String): TrackLook {
        val person = r.remoteParticipants.values.firstOrNull { it.identity?.value == who } ?: return TrackLook.Gone
        val track = person.trackPublications.values.firstOrNull { it.sid == sid }?.track ?: return TrackLook.Gone
        val stats = withTimeoutOrNull(1_000L) { track.getRTCStats() } ?: return TrackLook.Unknown
        val bytes = stats.statsMap.values.filter { it.type == "inbound-rtp" }.mapNotNull { (it.members["bytesReceived"] as? Number)?.toLong() }
        return if (bytes.isEmpty()) TrackLook.Unknown else TrackLook.Arrived(bytes.sum())
    }

    private fun followPeers(controller: VoiceE2eeController?, room: Room) {
        controller?.setLivePeers(room.remoteParticipants.values.mapNotNull { it.identity?.value })
        refreshMediaTracks(room)
        applyVolumes(room)
    }

    /** Once per room: the call stays, shown as connecting, until a new pass opens it again. */
    private fun mediaLost(lost: Room, why: String) {
        if (room !== lost || !mediaHeld || !_state.value.active) return
        mediaHeld = false
        cut.lost()
        _state.update { it.copy(connecting = true, error = why) }
        onMediaLost()
    }

    private fun notifyLocalVoiceActivity() {
        val st = _state.value
        val now = System.currentTimeMillis()
        if (!shouldSendVoiceActivity(now, lastVoiceActivityMs, st.isDmCall, st.muted, st.deafened)) return
        lastVoiceActivityMs = now
        onLocalVoiceActivity?.invoke()
    }

    fun handleMlsInbound(isDmCall: Boolean, targetId: String, op: JsonObject) {
        val st = _state.value
        if (!st.active || st.isDmCall != isDmCall || st.targetId != targetId) return
        e2eeController?.handleServerOp(op)
    }

    /** Before the first keys, the microphone and the camera stay closed: they open as the keys come. */
    private fun canSend() = _state.value.e2ee.canSend

    /** A moderator holds our mic, or our sound. */
    val held: Boolean get() = hold.holdsMic

    /** Who cut the mic since it was last opened by hand: neither a room nor a new try opens it instead. */
    @Volatile
    var cutBy: CutBy? = null
        private set

    private fun cutForPhone() {
        cutBy = CutBy.PHONE
        val wasOpen = _state.value.let { it.phoneCut || !it.muted }
        setMuted(true)
        _state.update { it.copy(phoneCut = wasOpen) }
    }

    /** [byHand] is false when a room, or the app for a moment, asks for it instead of the person. */
    fun setMuted(muted: Boolean, byHand: Boolean = true) {
        if (!muted && hold.holdsMic) return heldBack()
        if (!muted && _state.value.phoneHeld) return onPhoneCut()
        if (muted) hold = hold.mutedByOneself()
        cutBy = cutAfter(cutBy, muted, byHand)
        applyMuted(muted)
    }

    private fun applyMuted(muted: Boolean) {
        systemUnmute?.cancel()
        if (!muted) cutBy = null
        val nextDeaf = if (!muted) false else _state.value.deafened
        _state.update { it.copy(muted = muted, deafened = nextDeaf, phoneCut = false) }
        scope.launch(Dispatchers.Main) {
            val r = room ?: return@launch
            settleMic(r)
            e2eeController?.syncLocalTrackPublished(r)
            applyVolumes(r)
        }
        onStateSynced(muted, nextDeaf, _state.value.cameraOn)
        if (!muted) notifyLocalVoiceActivity()
        syncOngoingCallNotification()
    }

    private fun wantsMic() = _state.value.let { choices().opensMic(cut = it.muted || it.deafened || it.phoneHeld || !canSend(), held = it.talking) }

    /** The microphone as it is wanted now, one change at a time: the last wish wins. */
    private suspend fun settleMic(r: Room) {
        val line = mic?.takeIf { room === r } ?: return
        runCatching { micTurns.settle(line) { room === r && wantsMic() } }.onFailure { err ->
            // Left while the mic was opening: not a failure of the mic.
            if (err is CancellationException || room !== r || !wantsMic()) return
            AndroidErrorReporter.report("android_voice", "mic_enable_failed", err)
            onAudioIncident?.invoke("mic_open_failed", err.message ?: err.javaClass.simpleName)
            // Shown cut, as it is: nobody talks without being heard, and one tap tries again.
            applyMuted(true)
        }
    }

    fun toggleMute() = setMuted(!_state.value.muted)

    fun setDeafened(deafened: Boolean, byHand: Boolean = true) {
        if (!deafened && hold.sound) return heldBack()
        if (deafened) {
            hold = hold.deafenedByOneself()
            cutBy = cutAfter(cutBy, muted = true, byHand)
        }
        applyDeafened(deafened)
    }

    /** Not ours to open: the system's own mute button, if any, goes back to cut. */
    private fun heldBack() {
        onHeld(hold.sound)
        syncOngoingCallNotification()
    }

    fun modCutMic() {
        if (hold.mic) return
        hold = hold.cutMic(_state.value.muted)
        applyMuted(true)
        onHeld(hold.sound)
    }

    fun modCutSound() {
        if (hold.sound) return
        hold = hold.cutSound(_state.value.deafened)
        applyDeafened(true)
        onHeld(true)
    }

    fun modGaveMicBack() {
        val opens = hold.micComesBack(_state.value.deafened)
        hold = hold.micLifted()
        if (opens) applyMuted(false)
    }

    /** As on the desktop, the microphone stays off until they turn it on. */
    fun modGaveSoundBack() {
        val opens = hold.soundComesBack()
        hold = hold.soundLifted()
        if (opens) applyDeafened(false)
    }

    fun holdToldAgain() {
        hold = hold.reconnected()
    }

    fun holdAllTold() {
        hold = hold.allTold()
    }

    private fun applyDeafened(deafened: Boolean) {
        systemUnmute?.cancel()
        val nextMuted = if (deafened) true else _state.value.muted
        _state.update { it.copy(deafened = deafened, muted = nextMuted) }
        scope.launch(Dispatchers.Main) {
            val r = room ?: return@launch
            settleMic(r)
            applyVolumes(r)
        }
        onStateSynced(nextMuted, deafened, _state.value.cameraOn)
        syncOngoingCallNotification()
    }

    fun toggleDeafen() = setDeafened(!_state.value.deafened)

    fun toggleCamera() {
        previewAsked = false
        val wantCam = !_state.value.cameraOn
        _state.update { it.copy(cameraOn = wantCam) }
        scope.launch(Dispatchers.Main) {
            settleCamera(room ?: return@launch)
            syncOngoingCallNotification()
        }
        onStateSynced(_state.value.muted, _state.value.deafened, wantCam)
        syncOngoingCallNotification()
    }

    /** Another quality was chosen: a camera already on takes it at once. */
    fun cameraQualityChanged() {
        if (!_state.value.cameraOn) return settlePreview()
        scope.launch(Dispatchers.Main) { settleCamera(room ?: return@launch) }
    }

    /** The camera as it is wanted now. One that cannot open is said off, here and to the others. */
    private suspend fun settleCamera(r: Room) {
        runCatching {
            val line = camera ?: return
            cameraTurns.settle(line) {
                _state.value.takeIf { room === r && it.cameraOn && canSend() }?.let { CameraWish(cameraQuality(), it.frontCamera) }
            }
            line.removeStray()
            e2eeController?.syncLocalTrackPublished(r)
            refreshMediaTracks(r)
        }.onFailure { err ->
            if (err is CancellationException || room !== r || !_state.value.cameraOn) return
            AndroidErrorReporter.report("android_voice", "camera_enable_failed", err)
            _state.update { it.copy(cameraOn = false) }
            onStateSynced(_state.value.muted, _state.value.deafened, false)
        }
    }

    /** Shows our own picture, or closes it: the camera is then off. */
    fun preview(on: Boolean) {
        previewAsked = on
        settlePreview()
    }

    private fun settlePreview() {
        val line = camera ?: return
        val turns = cameraTurns
        scope.launch(Dispatchers.Main) {
            runCatching {
                turns.preview(line) {
                    _state.value.takeIf { previewAsked && camera === line && !it.cameraOn }?.let { CameraWish(cameraQuality(), it.frontCamera) }
                }
            }.onFailure { err ->
                if (err is CancellationException) return@onFailure
                previewAsked = false
                AndroidErrorReporter.report("android_voice", "camera_preview_failed", err)
            }
        }
    }

    /** With its room, the preview goes too: the camera is off, and the screen out, before anything else is closed. */
    private fun forgetPictures() {
        shareLine?.let(shareTurns::end)
        shareLine = null
        previewAsked = false
        runCatching { camera?.lookAway() }
        runCatching { camera?.rest() }
        camera = null
    }

    fun flipCamera() {
        if (!_state.value.cameraOn) return
        _state.update { it.copy(frontCamera = !it.frontCamera) }
        scope.launch(Dispatchers.Main) { settleCamera(room ?: return@launch) }
    }

    fun chooseOutput(output: AudioOutput) = AudioRoutePlugin.choose(output)
    /** Whether the server lets us show our screen here (« Partager l'écran » may be unticked for our role). */
    fun mayShareScreen(): Boolean {
        val sources = room?.localParticipant?.permissions?.canPublishSources.orEmpty()
        return sources.isEmpty() || Track.Source.SCREEN_SHARE in sources
    }

    /** Shows our screen, once Android asked the person ([consent] is their answer). */
    fun startScreenShare(consent: Intent) {
        scope.launch(Dispatchers.Main) {
            if (share != null || !_state.value.active) return@launch
            // Android only gives the screen to an app whose notification says so first.
            val told = withTimeoutOrNull(5_000L) {
                suspendCancellableCoroutine<Boolean> { wait ->
                    CallPlugin.startSharing { ok -> if (wait.isActive) wait.resume(ok) }
                }
            } == true
            val shown = if (!told || !_state.value.active || share != null) null else {
                runCatching {
                    ScreenShare(context.applicationContext, consent) {
                        scope.launch(Dispatchers.Main) { stopScreenShare() }
                    }
                }
                    .onFailure { err -> AndroidErrorReporter.report("android_voice", "screen_share_failed", err) }
                    .getOrNull()
            }
            if (shown == null) {
                if (share == null) CallPlugin.stopSharing()
                if (_state.value.active) onShareRefused(false)
                return@launch
            }
            share = shown
            _state.update { it.copy(screenOn = true) }
            // Without a room or its keys yet, it goes out when they come, as the microphone does.
            room?.let { settleShare(it) }
        }
    }

    /** Our screen as it is wanted now. One the room refuses is said so, and ends. */
    private suspend fun settleShare(r: Room) {
        val shown = share ?: return
        if (room !== r || !canSend()) return
        val line = shareLine ?: run {
            val controller = e2eeController
            shareTurns = ShareTurns()
            RoomShare(r, shown, { track, options -> r.localParticipant.publishVideoTrack(track, options) }) { sid ->
                controller?.syncLocalTrackPublished(r)
                controller?.covers(r, sid) ?: true
            }.also { shareLine = it }
        }
        runCatching { shareTurns.settle(line) { shareLine === line && share === shown && room === r } }
            .onSuccess { shows -> if (shows) onStateSynced(_state.value.muted, _state.value.deafened, _state.value.cameraOn) }
            .onFailure { err ->
                if (err is CancellationException || shareLine !== line) return
                AndroidErrorReporter.report("android_voice", "screen_publish_failed", err)
                stopScreenShare()
                onShareRefused(!mayShareScreen())
            }
    }

    /** From the button, the notification, Android's own « stop », or a screen that locks. */
    fun stopScreenShare() {
        scope.launch(Dispatchers.Main) {
            if (!endShare()) return@launch
            _state.update { it.copy(screenOn = false) }
            CallPlugin.stopSharing()
            onStateSynced(_state.value.muted, _state.value.deafened, _state.value.cameraOn)
        }
    }

    private fun endShare(): Boolean {
        val shown = share ?: return false
        share = null
        shareLine?.let(shareTurns::end)
        shareLine = null
        shown.end()
        return true
    }

    fun toggleSpeaker() {
        val currentlySpeaker = _state.value.audioRoute == "speaker"
        val route = AudioRoutePlugin.setSpeaker(!currentlySpeaker)
        _state.update { it.copy(audioRoute = route) }
        syncOngoingCallNotification()
    }

    fun leave() {
        cut.reset()
        connectGeneration.end()
        systemUnmute?.cancel()
        cutBy = null
        hold = VoiceHold()
        eventCollectorJob?.cancel()
        eventCollectorJob = null
        e2eeController?.close()
        e2eeController = null
        lastVoiceActivityMs = 0L
        peerRecorders.clear()
        endShare()
        val r = room
        room = null
        heldPlace = null
        mediaHeld = false
        mic = null
        forgetPictures()
        scope.launch(Dispatchers.Main) {
            r?.let {
                runCatching { it.disconnect() }
                runCatching { it.release() }
            }
        }
        CallPlugin.endCall()
        _state.value = LiveVoiceState(audioRoute = AudioRoutePlugin.currentRoute())
    }

    /** One of [choices] changed: it holds at once in this call. */
    fun choicesChanged() {
        applyHearing()
        scope.launch(Dispatchers.Main) { room?.let { settleMic(it) } }
    }

    /** The button to talk is pressed, or let go. */
    fun talk(held: Boolean) {
        releaseJob?.cancel()
        releaseJob = scope.launch(Dispatchers.Main) {
            if (!held) delay(TALK_RELEASE_MS)
            if (!_state.value.active || _state.value.talking == held) return@launch
            _state.update { it.copy(talking = held) }
            // Pressed again meanwhile, this one still has to finish what it began.
            scope.launch(Dispatchers.Main) { room?.let { settleMic(it) } }
        }
    }

    /** What one chose to hear of someone has changed, or whom one blocked. */
    fun applyHearing() {
        scope.launch(Dispatchers.Main) { room?.let { applyVolumes(it) } }
    }

    /** Every sound of the call as it is to be heard now ([heardAt]). */
    private fun applyVolumes(r: Room) {
        for (p in r.remoteParticipants.values) {
            for ((pub, track) in p.audioTrackPublications) {
                val remoteAudio = track as? RemoteAudioTrack ?: continue
                val volume = _state.value.heardAt(p.identity?.value, pub.source == Track.Source.SCREEN_SHARE_AUDIO, hearing, choices())
                runCatching { remoteAudio.setVolume(volume) }
            }
        }
    }

    private fun handleRecData(senderId: String, fallbackName: String, data: ByteArray, nowMs: Long = System.currentTimeMillis()) {
        if (senderId.isBlank()) return
        val signal = parseRecSignal(data) ?: return
        if (signal.on) {
            val label = signal.name.ifBlank { fallbackName.ifBlank { senderId } }
            peerRecorders[senderId] = label to (nowMs + REC_SIGNAL_TTL_MS)
        } else {
            peerRecorders.remove(senderId)
        }
        publishRecordingPeers(nowMs)
    }

    private fun publishRecordingPeers(nowMs: Long = System.currentTimeMillis()) {
        peerRecorders.entries.removeAll { it.value.second <= nowMs }
        val names = peerRecorders.values.map { it.first }.distinct().sorted()
        _state.update { if (it.recordingPeers == names) it else it.copy(recordingPeers = names) }
    }

    private fun refreshMediaTracks(r: Room) {
        val localCam = r.localParticipant.getTrackPublication(Track.Source.CAMERA)?.track as? VideoTrack
        val feeds = mutableListOf<RemoteVideoFeed>()
        for (p in r.remoteParticipants.values) {
            val pid = p.identity?.value ?: continue
            val pName = p.name?.takeIf { it.isNotBlank() } ?: pid
            val peerHasScreenAudio = p.audioTrackPublications.any { (pub, track) ->
                pub.source == Track.Source.SCREEN_SHARE_AUDIO && track != null && !pub.muted
            }
            for ((pub, track) in p.videoTrackPublications) {
                val vt = track as? VideoTrack ?: continue
                if (pub.muted) continue
                val isScreen = pub.source == Track.Source.SCREEN_SHARE
                feeds.add(
                    RemoteVideoFeed(
                        participantId = pid,
                        participantName = pName,
                        isScreenShare = isScreen,
                        hasScreenAudio = isScreen && peerHasScreenAudio,
                        track = vt,
                    )
                )
            }
        }
        feeds.sortByDescending { it.isScreenShare }
        _state.update { it.copy(localVideoTrack = localCam, remoteVideos = feeds) }
    }
}

internal const val VOICE_ACTIVITY_THROTTLE_MS = 15_000L
internal const val REC_SIGNAL_TTL_MS = 150_000L

internal data class RecSignal(val on: Boolean, val name: String)

internal fun parseRecSignal(data: ByteArray): RecSignal? {
    val text = runCatching { data.toString(Charsets.UTF_8) }.getOrNull() ?: return null
    val obj = runCatching { Json.parseToJsonElement(text).jsonObject }.getOrNull() ?: return null
    val on = obj["on"]?.jsonPrimitive?.booleanOrNull ?: return null
    val name = obj["name"]?.jsonPrimitive?.content?.trim().orEmpty()
    return RecSignal(on = on, name = name)
}

internal fun shouldSendVoiceActivity(
    nowMs: Long,
    lastSentMs: Long,
    isDmCall: Boolean,
    muted: Boolean,
    deafened: Boolean,
    throttleMs: Long = VOICE_ACTIVITY_THROTTLE_MS,
): Boolean {
    if (isDmCall || muted || deafened) return false
    return lastSentMs == 0L || (nowMs - lastSentMs) >= throttleMs
}
