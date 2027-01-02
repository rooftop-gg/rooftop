package gg.rooftop.Rooftop.core.net

import gg.rooftop.Rooftop.core.crypto.DeviceIdentity
import gg.rooftop.Rooftop.core.model.CallRatingProtocol
import gg.rooftop.Rooftop.core.model.CallRatingReason
import gg.rooftop.Rooftop.core.model.Category
import gg.rooftop.Rooftop.core.model.Channel
import gg.rooftop.Rooftop.core.model.ChannelRead
import gg.rooftop.Rooftop.core.model.PlaceCapabilities
import gg.rooftop.Rooftop.core.model.PlayedSound
import gg.rooftop.Rooftop.core.model.ChatMessage
import gg.rooftop.Rooftop.core.model.CustomEmoji
import gg.rooftop.Rooftop.core.model.FileMeta
import gg.rooftop.Rooftop.core.model.Member
import gg.rooftop.Rooftop.core.model.MessagePersona
import gg.rooftop.Rooftop.core.model.ROOFTOP_PROTOCOL
import gg.rooftop.Rooftop.core.model.RadioState
import gg.rooftop.Rooftop.core.model.Reaction
import gg.rooftop.Rooftop.core.model.Role
import gg.rooftop.Rooftop.core.model.ServerInfo
import gg.rooftop.Rooftop.core.model.VoiceState
import gg.rooftop.Rooftop.core.model.WatchState
import gg.rooftop.Rooftop.core.watch.WatchOp
import gg.rooftop.Rooftop.core.watch.watchMessage
import gg.rooftop.Rooftop.core.model.isTrustedRooftopHost
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong

sealed interface PlaceEvent {
    val serverBase: String

    data class Welcome(
        override val serverBase: String,
        val me: String,
        val info: ServerInfo,
        val channels: List<Channel>,
        val categories: List<Category>,
        val roles: List<Role>,
        val members: List<Member>,
        val emojis: List<CustomEmoji>,
        val uploadToken: String?,
        val invite: String?,
        val staff: Boolean,
        val caps: PlaceCapabilities? = null,
    ) : PlaceEvent

    data class Caps(override val serverBase: String, val caps: PlaceCapabilities) : PlaceEvent

    data class Info(override val serverBase: String, val info: ServerInfo) : PlaceEvent
    data class Numbers(override val serverBase: String, val online: Int, val members: Int, val voice: Int) : PlaceEvent
    data class Channels(override val serverBase: String, val channels: List<Channel>, val categories: List<Category>?) : PlaceEvent
    data class Categories(override val serverBase: String, val categories: List<Category>) : PlaceEvent
    data class Roles(override val serverBase: String, val roles: List<Role>) : PlaceEvent
    data class MemberUpdated(override val serverBase: String, val member: Member) : PlaceEvent
    data class MessageReceived(override val serverBase: String, val message: ChatMessage) : PlaceEvent
    data class MessageEdited(override val serverBase: String, val channel: String, val message: ChatMessage) : PlaceEvent
    data class MessageDeleted(override val serverBase: String, val channel: String, val messageId: Long) : PlaceEvent
    data class ReactionsUpdated(override val serverBase: String, val channel: String, val messageId: Long, val reactions: List<Reaction>) : PlaceEvent
    data class History(
        override val serverBase: String,
        val channel: String,
        val messages: List<ChatMessage>,
        val more: Boolean,
        val before: Long?,
        val after: Long? = null,
        val newer: Boolean = false,
        val around: Long? = null,
    ) : PlaceEvent
    data class Reads(override val serverBase: String, val reads: List<ChannelRead>) : PlaceEvent
    data class ReadUpdated(override val serverBase: String, val read: ChannelRead) : PlaceEvent
    data class Pins(override val serverBase: String, val channel: String, val messages: List<ChatMessage>) : PlaceEvent
    data class SearchFound(override val serverBase: String, val query: String, val messages: List<ChatMessage>) : PlaceEvent
    data class Typing(override val serverBase: String, val channel: String, val memberId: String) : PlaceEvent
    data class MediaPass(override val serverBase: String, val channel: String, val url: String, val token: String, val e2eeSuite: String?) : PlaceEvent
    data class Moved(override val serverBase: String, val channel: String, val afk: Boolean) : PlaceEvent
    /** The sanctions still held come right after the welcome, before any of these. */
    val endsWelcome: Boolean get() = this is Reads || this is MemberUpdated || this is MediaPass

    /** What a moderator does to our call in one room, or lifts. */
    sealed interface Sanction : PlaceEvent { val channel: String }
    data class RoomMuted(override val serverBase: String, override val channel: String) : Sanction
    data class RoomUnmuted(override val serverBase: String, override val channel: String) : Sanction
    data class RoomDeafened(override val serverBase: String, override val channel: String) : Sanction
    data class RoomUndeafened(override val serverBase: String, override val channel: String) : Sanction
    data class RoomKicked(override val serverBase: String, override val channel: String, val banned: Boolean) : Sanction
    data class WatchUpdated(override val serverBase: String, val channel: String, val watch: WatchState?) : PlaceEvent
    data class RadioUpdated(override val serverBase: String, val channel: String, val radio: RadioState?) : PlaceEvent
    data class Wizz(override val serverBase: String, val channel: String, val from: String) : PlaceEvent
    /** A locked room opened to us: its key was right, or it was already ours. */
    data class RoomUnlocked(override val serverBase: String, val channel: String) : PlaceEvent
    data class InviteChanged(override val serverBase: String, val invite: String) : PlaceEvent
    data class SoundPlayed(override val serverBase: String, val channel: String, val from: String, val sound: PlayedSound, /** Already heard in the call's own audio. */ val streamed: Boolean) : PlaceEvent
    /** Someone was just put out of the call, or of the server. */
    data class PutOut(override val serverBase: String, val member: String) : PlaceEvent
    data class MlsInbound(override val serverBase: String, val channel: String, val op: JsonObject) : PlaceEvent
    data class RateAsk(override val serverBase: String, val ask: String, val ctx: String) : PlaceEvent
    data class E2eeInbound(override val serverBase: String, val op: JsonObject) : PlaceEvent
    data class Refused(override val serverBase: String, val reason: String) : PlaceEvent
    data class ServerError(override val serverBase: String, val code: String, val channel: String?, val wait: Int?, val nonce: String? = null) : PlaceEvent
    data class Reported(override val serverBase: String, val nonce: String?) : PlaceEvent
    data class Disconnected(override val serverBase: String) : PlaceEvent
}

/** The `sound` message of `shared/protocol.ts`: a room's `say` carries no sound and refuses an empty text. */
internal fun roomSoundMessage(voiceChannelId: String, sound: PlayedSound): JsonObject = buildJsonObject {
    put("t", "sound")
    put("channel", voiceChannelId)
    put("sound", soundJson(sound))
}

internal fun buildPlaceHistoryPayload(
    channelId: String,
    before: Long? = null,
    after: Long? = null,
    around: Long? = null,
): JsonObject =
    buildJsonObject {
        put("t", "history")
        put("channel", channelId)
        before?.let { put("before", it) }
        after?.let { put("after", it) }
        around?.let { put("around", it) }
    }

internal fun parsePlaceHistoryEvent(
    base: String,
    obj: JsonObject,
    json: kotlinx.serialization.json.Json,
): PlaceEvent.History {
    val arr = obj["messages"] as? JsonArray
    val msgs = arr?.mapNotNull { runCatching { json.decodeFromJsonElement(ChatMessage.serializer(), it) }.getOrNull() }
        ?: emptyList()
    return PlaceEvent.History(
        serverBase = base,
        channel = obj["channel"]?.jsonPrimitive?.content ?: "",
        messages = msgs,
        more = obj["more"]?.jsonPrimitive?.booleanOrNull == true,
        before = obj["before"]?.jsonPrimitive?.longOrNull,
        after = obj["after"]?.jsonPrimitive?.longOrNull,
        newer = obj["newer"]?.jsonPrimitive?.booleanOrNull == true,
        around = obj["around"]?.jsonPrimitive?.longOrNull,
    )
}

/**
 * WebSocket client for a Rooftop Place server (`wss://<slug>.rooftop.gg/ws`).
 * Performs the full ECDSA P-256 `challenge` -> `hello` handshake with signed Rooftop account pass.
 */
class PlaceSocket(
    private val http: RooftopHttp,
    private val identity: DeviceIdentity,
    private val scope: CoroutineScope,
) {
    private val _events = MutableSharedFlow<PlaceEvent>(extraBufferCapacity = 256)
    val events: SharedFlow<PlaceEvent> = _events

    private val _connectedBase = MutableStateFlow<String?>(null)
    val connectedBase: StateFlow<String?> = _connectedBase

    private data class ConnectTarget(
        val serverBase: String,
        val displayName: String,
        val invite: String?,
        val password: String?,
        val admin: String?,
        val audienceOverride: String?,
        val useAccountPass: Boolean,
        val accountCookie: String?,
    )

    private var socket: WebSocket? = null
    private var connectJob: Job? = null
    private var pingJob: Job? = null
    private var resumeProbeJob: Job? = null
    private var lastTarget: ConnectTarget? = null
    private val generation = AtomicInteger(0)
    private val lastInboundAt = AtomicLong(0L)
    private val immediateReconnect = AtomicBoolean(false)
    private val heldActions = HeldActions()
    @Volatile
    private var backoffWake: CompletableSignal? = null

    /** What this connection's server says is encrypted, known here before anything can be sent. */
    @Volatile
    private var encryptedChannels: Set<String> = emptySet()

    /** Whether this socket is the actively viewed server; warm background pool sockets send `viewing: false`. */
    @Volatile
    private var viewing: Boolean = true

    fun setViewing(on: Boolean) {
        val changed = viewing != on
        viewing = on
        if (changed && _connectedBase.value != null) {
            send(buildJsonObject {
                put("t", "viewing")
                put("on", on)
            })
        }
    }

    fun connect(
        serverBase: String,
        displayName: String,
        invite: String? = null,
        password: String? = null,
        admin: String? = null,
        audienceOverride: String? = null,
        /** False for third-party self-hosted servers: never fetches or sends a rooftop.gg account pass. */
        useAccountPass: Boolean = true,
        /** The session one has on this self-hosted server: its own pass is made with it, never Rooftop's. */
        accountCookie: String? = null,
        /** Coming back to the official server after leaving it: it refuses whoever does not say so. */
        rejoin: Boolean = false,
    ) {
        val cleanBase = serverBase.trimEnd('/')
        if (lastTarget?.serverBase != cleanBase) heldActions.clear()
        lastTarget = ConnectTarget(
            serverBase = cleanBase,
            displayName = displayName,
            invite = invite,
            password = password,
            admin = admin,
            audienceOverride = audienceOverride,
            useAccountPass = useAccountPass,
            accountCookie = accountCookie,
        )
        val passAud = audienceOverride?.takeIf { it.isNotBlank() } ?: cleanBase
        val gen = generation.incrementAndGet()
        _connectedBase.value = null
        immediateReconnect.set(false)
        resumeProbeJob?.cancel()
        backoffWake?.complete()
        backoffWake = null
        closeSocketOnly()
        connectJob?.cancel()
        connectJob = scope.launch {
            var tries = 0
            val absence = Absence()
            var back = rejoin
            var oneShotAdmin = admin?.takeIf { it.isNotBlank() }
            suspend fun waitForNextTry() {
                if (immediateReconnect.getAndSet(false)) {
                    tries = 0
                    return
                }
                val wake = CompletableSignal()
                backoffWake = wake
                val woken = awaitComeBackOrWake(comeBackIn(tries), wake)
                backoffWake = null
                if (woken || immediateReconnect.getAndSet(false)) tries = 0 else tries += 1
            }
            while (isActive && generation.get() == gen) {
                val safeUseAccountPass = useAccountPass && isTrustedRooftopHost(cleanBase, http.frontUrl)
                val accountPass: String?
                if (safeUseAccountPass) {
                    if (http.currentCookie() == null) {
                        _events.tryEmit(PlaceEvent.Refused(cleanBase, "identity"))
                        break
                    }
                    val minted = http.getPass(passAud)
                    if (minted == null) {
                        if (http.currentCookie() == null) {
                            _events.tryEmit(PlaceEvent.Refused(cleanBase, "identity"))
                            break
                        }
                        waitForNextTry()
                        continue
                    }
                    accountPass = minted
                } else if (!accountCookie.isNullOrBlank()) {
                    when (val pass = http.selfHostAccount.pass(cleanBase, accountCookie)) {
                        is SelfHostPass.Ready -> accountPass = pass.token
                        SelfHostPass.SignedOut -> {
                            _events.tryEmit(PlaceEvent.Refused(cleanBase, "identity"))
                            break
                        }
                        // Going in without it would be refused, and the session thrown away for a server that was only slow.
                        SelfHostPass.Later -> {
                            waitForNextTry()
                            continue
                        }
                    }
                } else {
                    accountPass = null
                }
                val closedSignal = CompletableSignal()
                val wsUrl = cleanBase
                    .replaceFirst("https://", "wss://")
                    .replaceFirst("http://", "ws://") + "/ws"
                val req = Request.Builder()
                    .url(wsUrl)
                    .header("Origin", if (safeUseAccountPass) http.siteUrl else cleanBase)
                    .header("User-Agent", "RooftopAndroid/${http.appVersion}")
                    .build()
                var welcomed = false
                var refused = false
                val ws = http.client.newWebSocket(req, object : WebSocketListener() {
                    override fun onMessage(webSocket: WebSocket, text: String) {
                        if (generation.get() != gen) return
                        lastInboundAt.set(System.currentTimeMillis())
                        val obj = runCatching { http.json.parseToJsonElement(text).jsonObject }.getOrNull() ?: return
                        val type = obj["t"]?.jsonPrimitive?.content ?: return
                        if (type == "challenge") {
                            val nonce = obj["nonce"]?.jsonPrimitive?.content ?: return
                            val sig = identity.signNonce(nonce)
                            val hello = buildJsonObject {
                                put("t", "hello")
                                put("protocol", ROOFTOP_PROTOCOL)
                                put("key", buildJsonObject {
                                    put("kty", identity.publicKey.kty)
                                    put("crv", identity.publicKey.crv)
                                    put("x", identity.publicKey.x)
                                    put("y", identity.publicKey.y)
                                })
                                put("signature", sig)
                                put("name", displayName.trim())
                                accountPass?.let { put("account", it) }
                                invite?.takeIf { it.isNotBlank() }?.let { put("invite", it) }
                                password?.takeIf { it.isNotBlank() }?.let { put("password", it) }
                                oneShotAdmin?.let { put("admin", it) }
                                if (back) put("rejoin", true)
                            }
                            webSocket.send(hello.toString())
                            return
                        }
                        val rawEvt = parsePlaceEvent(cleanBase, type, obj) ?: return
                        val evt = if (safeUseAccountPass) rawEvt else sanitizeThirdPartyEvent(rawEvt)
                        if (evt is PlaceEvent.Welcome) {
                            welcomed = true
                            absence.over()
                            back = false
                            oneShotAdmin = null
                            tries = 0
                            encryptedChannels = encryptedIds(evt.channels)
                            _connectedBase.value = cleanBase
                            if (!viewing) {
                                runCatching { webSocket.send("""{"t":"viewing","on":false}""") }
                            }
                            startPing(gen, webSocket)
                            for (action in heldActions.take()) runCatching { webSocket.send(action) }
                        } else if (evt is PlaceEvent.Channels) {
                            encryptedChannels = encryptedIds(evt.channels)
                        } else if (evt is PlaceEvent.Refused) {
                            refused = true
                        }
                        _events.tryEmit(evt)
                    }

                    override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                        webSocket.close(1000, null)
                    }

                    override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                        if (generation.get() == gen) {
                            _connectedBase.value = null
                            pingJob?.cancel()
                            _events.tryEmit(PlaceEvent.Disconnected(cleanBase))
                        }
                        closedSignal.complete()
                    }

                    override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                        if (response != null && response.code >= 500 && absence.failed(System.nanoTime() / 1_000_000)) {
                            AndroidErrorReporter.report("android_place_ws", "place_ws_http_${response.code}", t)
                        }
                        if (generation.get() == gen) {
                            _connectedBase.value = null
                            pingJob?.cancel()
                            _events.tryEmit(PlaceEvent.Disconnected(cleanBase))
                        }
                        closedSignal.complete()
                    }
                })
                socket = ws
                closedSignal.await()
                resumeProbeJob?.cancel()
                if (refused || generation.get() != gen) break
                if (welcomed) tries = 0
                waitForNextTry()
            }
        }
    }

    /**
     * Immediately wakes reconnect backoff or probes a potentially Doze-blackholed place socket
     * when Android returns to the foreground.
     */
    fun onForegroundResume() {
        if (connectJob?.isActive != true) {
            val target = lastTarget ?: return
            connect(
                serverBase = target.serverBase,
                displayName = target.displayName,
                invite = target.invite,
                password = target.password,
                admin = target.admin,
                audienceOverride = target.audienceOverride,
                useAccountPass = target.useAccountPass,
                accountCookie = target.accountCookie,
                rejoin = false,
            )
            return
        }
        val gen = generation.get()
        val ws = socket
        if (_connectedBase.value == null) {
            immediateReconnect.set(true)
            backoffWake?.complete()
            if (ws != null) {
                val baseline = lastInboundAt.get()
                resumeProbeJob?.cancel()
                resumeProbeJob = scope.launch {
                    delay(FOREGROUND_PROBE_TIMEOUT_MS)
                    if (generation.get() == gen && _connectedBase.value == null && socket === ws && lastInboundAt.get() == baseline) {
                        immediateReconnect.set(true)
                        runCatching { ws.cancel() }
                    }
                }
            }
            return
        }
        val now = System.currentTimeMillis()
        if (!needsForegroundProbe(now, lastInboundAt.get())) return
        val baseline = lastInboundAt.get()
        if (ws == null || !runCatching { ws.send("""{"t":"ping"}""") }.getOrDefault(false)) {
            immediateReconnect.set(true)
            runCatching { ws?.cancel() }
            return
        }
        resumeProbeJob?.cancel()
        resumeProbeJob = scope.launch {
            delay(FOREGROUND_PROBE_TIMEOUT_MS)
            if (generation.get() == gen && socket === ws && lastInboundAt.get() == baseline) {
                immediateReconnect.set(true)
                runCatching { ws.cancel() }
            }
        }
    }

    /** True while this socket's reconnect/connection coroutine is actively running. */
    fun hasActiveLoop(): Boolean = connectJob?.isActive == true

    /** Parks the socket while Android is idle in the background (not in voice), keeping [lastTarget] for resume. */
    fun parkForBackground() {
        generation.incrementAndGet()
        immediateReconnect.set(false)
        resumeProbeJob?.cancel()
        backoffWake?.complete()
        backoffWake = null
        pingJob?.cancel()
        connectJob?.cancel()
        closeSocketOnly()
        _connectedBase.value = null
    }

    fun disconnect() {
        lastTarget = null
        heldActions.clear()
        generation.incrementAndGet()
        immediateReconnect.set(false)
        resumeProbeJob?.cancel()
        backoffWake?.complete()
        backoffWake = null
        connectJob?.cancel()
        pingJob?.cancel()
        closeSocketOnly()
        _connectedBase.value = null
    }

    private fun closeSocketOnly() {
        socket?.let { runCatching { it.close(1000, "switch") } }
        socket = null
    }

    private fun startPing(gen: Int, ws: WebSocket) {
        pingJob?.cancel()
        pingJob = scope.launch {
            while (isActive && generation.get() == gen) {
                delay(25_000L)
                runCatching { ws.send("""{"t":"ping"}""") }
            }
        }
    }

    @Volatile
    var lastSentOp: String = ""
        private set

    fun send(payload: JsonObject): Boolean {
        val t = runCatching { payload["t"]?.jsonPrimitive?.content }.getOrNull()?.take(24).orEmpty()
        // Away, or before its welcome, the server listens to nothing.
        if (_connectedBase.value == null && connectJob?.isActive == true && heldActions.keep(t, payload.toString())) return true
        val ws = socket ?: return false
        if (t.isNotEmpty() && t != "ping") {
            val op = runCatching { payload["op"]?.jsonPrimitive?.content }.getOrNull()?.take(24).orEmpty()
            lastSentOp = sentTrail(lastSentOp, t, op)
        }
        return runCatching { ws.send(payload.toString()) }.getOrDefault(false)
    }

    private fun encryptedIds(channels: List<Channel>): Set<String> =
        channels.filter { it.encrypted }.flatMap { listOfNotNull(it.id, it.textId) }.toSet()

    /** Words in clear: only once the server told which rooms are encrypted, and never to one of them. */
    private fun sendClear(channelId: String, payload: JsonObject): Boolean {
        if (_connectedBase.value == null || channelId in encryptedChannels) return false
        return send(payload)
    }

    // --- Typed ClientMessage ops ---

    fun requestHistory(channelId: String, before: Long? = null, after: Long? = null, around: Long? = null) =
        send(buildPlaceHistoryPayload(channelId, before, after, around))

    fun assignRoles(memberId: String, roleIds: List<String>): Boolean = send(buildJsonObject {
        put("t", "role")
        put("op", "assign")
        put("member", memberId)
        put("roleIds", buildJsonArray { roleIds.forEach { add(JsonPrimitive(it)) } })
    })

    fun say(
        channelId: String,
        text: String,
        files: List<String> = emptyList(),
        replyId: Long? = null,
        nonce: String? = null,
        persona: MessagePersona? = null,
        fileMeta: Map<String, FileMeta> = emptyMap(),
    ): Boolean = sendClear(channelId, buildJsonObject {
        put("t", "say")
        put("channel", channelId)
        put("text", text)
        if (files.isNotEmpty()) put("files", buildJsonArray { files.forEach { add(JsonPrimitive(it)) } })
        replyId?.let { put("reply", it) }
        nonce?.let { put("nonce", it) }
        persona?.let { put("persona", http.json.encodeToJsonElement(MessagePersona.serializer(), it)) }
        fileMetaOf(files, fileMeta)?.let { put("fileMeta", it) }
    })

    fun sayEncrypted(
        channelId: String,
        envelope: JsonObject,
        files: List<String> = emptyList(),
        replyId: Long? = null,
        nonce: String? = null,
    ): Boolean {
        if (_connectedBase.value == null) return false
        return send(buildJsonObject {
            put("t", "say")
            put("channel", channelId)
            put("text", "")
            put("e2ee", envelope)
            if (files.isNotEmpty()) put("files", buildJsonArray { files.forEach { add(JsonPrimitive(it)) } })
            replyId?.let { put("reply", it) }
            nonce?.let { put("nonce", it) }
        })
    }

    fun editMessage(channelId: String, messageId: Long, text: String): Boolean = sendClear(channelId, buildJsonObject {
        put("t", "edit")
        put("message", messageId)
        put("text", text)
    })

    fun editEncryptedMessage(messageId: Long, envelope: JsonObject): Boolean {
        if (_connectedBase.value == null) return false
        return send(buildJsonObject {
            put("t", "edit")
            put("message", messageId)
            put("text", "")
            put("e2ee", envelope)
        })
    }

    fun sendE2ee(op: JsonObject) = send(buildJsonObject {
        put("t", "e2ee")
        for ((k, v) in op) put(k, v)
    })

    fun deleteMessage(messageId: Long) = send(buildJsonObject {
        put("t", "unsay")
        put("message", messageId)
    })

    fun react(messageId: Long, emoji: String) = send(buildJsonObject {
        put("t", "react")
        put("message", messageId)
        put("emoji", emoji)
    })

    fun sendTyping(channelId: String) = send(buildJsonObject {
        put("t", "typing")
        put("channel", channelId)
    })

    fun markRead(channelId: String, upTo: Long) = send(buildJsonObject {
        put("t", "read")
        put("channel", channelId)
        put("upTo", upTo)
    })

    fun markAllRead() = send(buildJsonObject { put("t", "readall") })

    fun fetchPins(channelId: String) = send(buildJsonObject {
        put("t", "pins")
        put("channel", channelId)
    })

    fun pinMessage(channelId: String, messageId: Long) = send(buildJsonObject {
        put("t", "roomcfg")
        put("channel", channelId)
        put("pin", messageId)
    })

    fun unpinMessage(channelId: String, messageId: Long) = send(buildJsonObject {
        put("t", "roomcfg")
        put("channel", channelId)
        put("unpin", messageId)
    })

    fun search(query: String) = send(buildJsonObject {
        put("t", "search")
        put("q", query)
    })

    fun setVoice(state: VoiceState?, resume: Boolean = false) = send(buildJsonObject {
        put("t", "voice")
        if (state == null) {
            put("state", JsonNull)
        } else {
            put("state", buildJsonObject {
                put("channel", state.channel)
                put("muted", state.muted)
                put("deafened", state.deafened)
                put("cam", state.cam)
                put("screen", state.screen)
                if (state.noClips == true) put("noClips", true)
                if (state.recording == true) put("recording", true)
            })
        }
        if (resume) put("resume", true)
    })

    fun requestMedia() = send(buildJsonObject { put("t", "media") })

    fun voiceActivity() = send(buildJsonObject { put("t", "voice_activity") })

    /** My photo on this server: a file it was given, or none. */
    fun setAvatar(fileId: String?): Boolean = send(buildJsonObject {
        put("t", "avatar")
        put("file", fileId)
    })

    fun sendWizz(channelId: String): Boolean = send(buildJsonObject {
        put("t", "wizz")
        put("channel", channelId)
    })

    /** Unlocks a key-gated private room using its secret key from a `#r=<id>&rk=<key>` link. */
    fun unlockRoom(channelId: String, key: String): Boolean = send(buildJsonObject {
        put("t", "room_unlock")
        put("channel", channelId)
        put("key", key)
    })

    /** To those in the call of [voiceChannelId], the voice room itself and not its text. */
    fun sendSound(voiceChannelId: String, sound: PlayedSound): Boolean = send(roomSoundMessage(voiceChannelId, sound))

    fun sendWatch(channelId: String, op: WatchOp): Boolean = send(watchMessage(channelId, op))

    fun sendMls(channelId: String, op: JsonObject) = send(buildJsonObject {
        put("t", "mls")
        put("channel", channelId)
        for ((k, v) in op) put(k, v)
    })

    fun reportMessage(why: String, channelId: String?, nonce: String, messageId: Long? = null, memberId: String? = null, detail: String? = null) =
        send(buildJsonObject {
            put("t", "report")
            put("nonce", nonce)
            put("why", why)
            channelId?.let { put("channel", it) }
            messageId?.let { put("message", it) }
            memberId?.let { put("member", it) }
            if (!detail.isNullOrBlank()) put("detail", detail)
        })

    fun sendRate(ask: String, score: Int, reasons: Collection<CallRatingReason>, text: String) =
        send(CallRatingProtocol.buildRatePayload(ask, score, reasons, text))

    fun sendRateSkip(ask: String) = send(CallRatingProtocol.buildRateSkipPayload(ask))

    // --- Wire parser ---

    /** Strips Rooftop platform-only staff/team/owner claims from untrusted third-party self-hosted servers. */
    internal fun sanitizeThirdPartyEvent(evt: PlaceEvent): PlaceEvent = when (evt) {
        is PlaceEvent.Welcome -> evt.copy(
            staff = false,
            members = evt.members.map { it.copy(rooftopTeam = false, platformOwner = false) },
        )
        is PlaceEvent.MemberUpdated -> evt.copy(
            member = evt.member.copy(rooftopTeam = false, platformOwner = false),
        )
        else -> evt
    }

    internal fun parsePlaceEvent(base: String, type: String, obj: JsonObject): PlaceEvent? = runCatching {
        val json = http.json
        when (type) {
            "welcome" -> PlaceEvent.Welcome(
                serverBase = base,
                me = obj["me"]?.jsonPrimitive?.content ?: "",
                info = json.decodeFromJsonElement(ServerInfo.serializer(), obj["info"]!!),
                channels = decodeList(obj["channels"], Channel.serializer()),
                categories = decodeList(obj["categories"], Category.serializer()),
                roles = decodeList(obj["roles"], Role.serializer()),
                members = decodeList(obj["members"], Member.serializer()),
                emojis = decodeList(obj["emojis"], CustomEmoji.serializer()),
                uploadToken = obj["upload"]?.jsonPrimitive?.content,
                invite = obj["invite"]?.jsonPrimitive?.content,
                staff = obj["staff"]?.jsonPrimitive?.booleanOrNull == true,
                caps = obj["caps"]?.let { json.decodeFromJsonElement(PlaceCapabilities.serializer(), it) },
            )
            "caps" -> obj["caps"]?.let {
                PlaceEvent.Caps(base, json.decodeFromJsonElement(PlaceCapabilities.serializer(), it))
            }
            "info" -> PlaceEvent.Info(base, json.decodeFromJsonElement(ServerInfo.serializer(), obj["info"]!!))
            "numbers" -> PlaceEvent.Numbers(
                serverBase = base,
                online = obj["online"]?.jsonPrimitive?.intOrNull ?: 0,
                members = obj["members"]?.jsonPrimitive?.intOrNull ?: 0,
                voice = obj["voice"]?.jsonPrimitive?.intOrNull ?: 0,
            )
            "channels" -> PlaceEvent.Channels(
                serverBase = base,
                channels = decodeList(obj["channels"], Channel.serializer()),
                categories = obj["categories"]?.let { decodeList(it, Category.serializer()) },
            )
            "categories" -> PlaceEvent.Categories(base, decodeList(obj["categories"], Category.serializer()))
            "roles" -> PlaceEvent.Roles(base, decodeList(obj["roles"], Role.serializer()))
            "member" -> PlaceEvent.MemberUpdated(base, json.decodeFromJsonElement(Member.serializer(), obj["member"]!!))
            "message" -> PlaceEvent.MessageReceived(base, json.decodeFromJsonElement(ChatMessage.serializer(), obj["message"]!!))
            "edited" -> PlaceEvent.MessageEdited(
                serverBase = base,
                channel = obj["channel"]?.jsonPrimitive?.content ?: "",
                message = json.decodeFromJsonElement(ChatMessage.serializer(), obj["message"]!!),
            )
            "unsaid" -> PlaceEvent.MessageDeleted(
                serverBase = base,
                channel = obj["channel"]?.jsonPrimitive?.content ?: "",
                messageId = obj["message"]?.jsonPrimitive?.longOrNull ?: 0L,
            )
            "reactions" -> PlaceEvent.ReactionsUpdated(
                serverBase = base,
                channel = obj["channel"]?.jsonPrimitive?.content ?: "",
                messageId = obj["message"]?.jsonPrimitive?.longOrNull ?: 0L,
                reactions = decodeList(obj["reactions"], Reaction.serializer()),
            )
            "history" -> parsePlaceHistoryEvent(base, obj, json)
            "reads" -> PlaceEvent.Reads(base, decodeList(obj["reads"], ChannelRead.serializer()))
            "read" -> PlaceEvent.ReadUpdated(
                serverBase = base,
                read = ChannelRead(
                    channel = obj["channel"]?.jsonPrimitive?.content ?: "",
                    upTo = obj["upTo"]?.jsonPrimitive?.longOrNull ?: 0L,
                    unread = obj["unread"]?.jsonPrimitive?.intOrNull ?: 0,
                    tagged = obj["tagged"]?.jsonPrimitive?.intOrNull ?: 0,
                ),
            )
            "pins" -> PlaceEvent.Pins(
                serverBase = base,
                channel = obj["channel"]?.jsonPrimitive?.content ?: "",
                messages = decodeList(obj["messages"], ChatMessage.serializer()),
            )
            "found" -> PlaceEvent.SearchFound(
                serverBase = base,
                query = obj["q"]?.jsonPrimitive?.content ?: "",
                messages = decodeList(obj["messages"], ChatMessage.serializer()),
            )
            "typing" -> PlaceEvent.Typing(
                serverBase = base,
                channel = obj["channel"]?.jsonPrimitive?.content ?: "",
                memberId = obj["member"]?.jsonPrimitive?.content ?: "",
            )
            "media" -> PlaceEvent.MediaPass(
                serverBase = base,
                channel = obj["channel"]?.jsonPrimitive?.content ?: "",
                url = obj["url"]?.jsonPrimitive?.content ?: "",
                token = obj["token"]?.jsonPrimitive?.content ?: "",
                e2eeSuite = obj["e2eeSuite"]?.jsonPrimitive?.content,
            )
            "move" -> PlaceEvent.Moved(
                serverBase = base,
                channel = obj["channel"]?.jsonPrimitive?.content ?: "",
                afk = obj["afk"]?.jsonPrimitive?.booleanOrNull == true,
            )
            "room_muted" -> PlaceEvent.RoomMuted(base, obj["channel"]?.jsonPrimitive?.content ?: "")
            "room_unmuted" -> PlaceEvent.RoomUnmuted(base, obj["channel"]?.jsonPrimitive?.content ?: "")
            "room_deafened" -> PlaceEvent.RoomDeafened(base, obj["channel"]?.jsonPrimitive?.content ?: "")
            "room_undeafened" -> PlaceEvent.RoomUndeafened(base, obj["channel"]?.jsonPrimitive?.content ?: "")
            "room_kicked" -> PlaceEvent.RoomKicked(
                serverBase = base,
                channel = obj["channel"]?.jsonPrimitive?.content ?: "",
                banned = obj["banned"]?.jsonPrimitive?.booleanOrNull == true,
            )
            "watch" -> PlaceEvent.WatchUpdated(
                serverBase = base,
                channel = obj["channel"]?.jsonPrimitive?.content ?: "",
                watch = obj["watch"]?.takeIf { it !is JsonNull }?.let { json.decodeFromJsonElement(WatchState.serializer(), it) },
            )
            "radio" -> PlaceEvent.RadioUpdated(
                serverBase = base,
                channel = obj["channel"]?.jsonPrimitive?.content ?: "",
                radio = obj["radio"]?.takeIf { it !is JsonNull }?.let { json.decodeFromJsonElement(RadioState.serializer(), it) },
            )
            "room_unlocked" -> PlaceEvent.RoomUnlocked(base, obj["channel"]?.jsonPrimitive?.content ?: "")
            "invite" -> PlaceEvent.InviteChanged(base, obj["invite"]?.jsonPrimitive?.content ?: "")
            "sanction" -> PlaceEvent.PutOut(base, obj["member"]?.jsonPrimitive?.content ?: "")
            // « sound_ui » is the same sound already heard in the call's own audio: played here too, it would be heard twice.
            "sound", "sound_ui" -> PlaceEvent.SoundPlayed(
                serverBase = base,
                channel = obj["channel"]?.jsonPrimitive?.content ?: "",
                from = obj["from"]?.jsonPrimitive?.content ?: "",
                sound = json.decodeFromJsonElement(PlayedSound.serializer(), obj["sound"]!!),
                streamed = obj["t"]?.jsonPrimitive?.content == "sound_ui",
            )
            "wizz" -> PlaceEvent.Wizz(
                serverBase = base,
                channel = obj["channel"]?.jsonPrimitive?.content ?: "",
                from = obj["from"]?.jsonPrimitive?.content ?: "",
            )
            "mls" -> PlaceEvent.MlsInbound(
                serverBase = base,
                channel = obj["channel"]?.jsonPrimitive?.content ?: "",
                op = obj,
            )
            "e2ee" -> PlaceEvent.E2eeInbound(
                serverBase = base,
                op = obj,
            )
            "refused" -> PlaceEvent.Refused(base, obj["reason"]?.jsonPrimitive?.content ?: "refused")
            "error" -> PlaceEvent.ServerError(
                serverBase = base,
                code = obj["code"]?.jsonPrimitive?.content ?: "bad",
                channel = obj["channel"]?.jsonPrimitive?.content,
                wait = obj["wait"]?.jsonPrimitive?.intOrNull,
                nonce = obj["nonce"]?.jsonPrimitive?.content,
            )
            "rate_ask" -> {
                val ask = obj["ask"]?.jsonPrimitive?.content?.trim().orEmpty()
                if (ask.isNotEmpty()) PlaceEvent.RateAsk(base, ask, obj["ctx"]?.jsonPrimitive?.content ?: "voice") else null
            }
            "reported" -> PlaceEvent.Reported(base, obj["nonce"]?.jsonPrimitive?.content)
            else -> null
        }
    }.onFailure { err ->
        AndroidErrorReporter.report("android_place_ws", "place_ws_parse_failed", err)
    }.getOrNull()

    private fun <T> decodeList(el: JsonElement?, serializer: kotlinx.serialization.KSerializer<T>): List<T> {
        val arr = el as? JsonArray ?: return emptyList()
        return arr.mapNotNull { runCatching { http.json.decodeFromJsonElement(serializer, it) }.getOrNull() }
    }
}

/**
 * What was sent last, for a report on the server's refusal. The encryption asks its questions by itself, right after
 * what the person did, and is answered apart: what they did stays named before it.
 */
internal fun sentTrail(before: String, type: String, op: String): String {
    val sent = if (op.isNotEmpty()) "$type/$op" else type
    val done = before.substringBefore("+e2ee").takeIf { type == "e2ee" && it.isNotEmpty() && !it.startsWith("e2ee") }
    return if (done == null) sent else "$done+$sent"
}
