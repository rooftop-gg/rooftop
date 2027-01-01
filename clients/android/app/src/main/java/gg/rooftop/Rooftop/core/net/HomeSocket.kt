package gg.rooftop.Rooftop.core.net

import gg.rooftop.Rooftop.core.model.CallRatingProtocol
import gg.rooftop.Rooftop.core.model.CallRatingReason
import gg.rooftop.Rooftop.core.model.DirectNote
import gg.rooftop.Rooftop.core.model.DmPref
import gg.rooftop.Rooftop.core.model.DmRequest
import gg.rooftop.Rooftop.core.model.FileMeta
import gg.rooftop.Rooftop.core.model.Group
import gg.rooftop.Rooftop.core.model.InCall
import gg.rooftop.Rooftop.core.model.InventorySnapshot
import gg.rooftop.Rooftop.core.model.LastNotePreview
import gg.rooftop.Rooftop.core.model.Mutuals
import gg.rooftop.Rooftop.core.model.LiveDevice
import gg.rooftop.Rooftop.core.model.LootCrate
import gg.rooftop.Rooftop.core.model.MessagePersona
import gg.rooftop.Rooftop.core.model.OwnSound
import gg.rooftop.Rooftop.core.model.Person
import gg.rooftop.Rooftop.core.model.PlayedSound
import gg.rooftop.Rooftop.core.model.PresenceStatus
import gg.rooftop.Rooftop.core.model.Reaction
import gg.rooftop.Rooftop.core.model.RoomPref
import gg.rooftop.Rooftop.core.model.roomPrefMessage
import gg.rooftop.Rooftop.core.model.SpaceEntry
import gg.rooftop.Rooftop.core.model.SpaceFolder
import gg.rooftop.Rooftop.core.model.SpaceLayout
import gg.rooftop.Rooftop.core.model.UserProfile
import gg.rooftop.Rooftop.core.model.readSpaceLayout
import gg.rooftop.Rooftop.core.model.spaceLayoutMessage
import gg.rooftop.Rooftop.core.text.ChatStyle
import gg.rooftop.Rooftop.core.text.RooftopChatStyleEngine
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.serialization.builtins.serializer
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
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

sealed interface HomeEvent {
    data class Welcome(
        val me: String,
        val friends: List<Person>,
        val asks: List<Person>,
        val asked: List<Person>,
        val blocked: List<Person>,
        val dmPrivacy: String? = null,
        val groups: List<Group>,
        val uploadToken: String,
        val spaces: List<SpaceEntry>,
        /** The official server was left on purpose. */
        val hubLeft: Boolean = false,
        val sounds: List<OwnSound>,
        val status: PresenceStatus,
        val mood: String,
        val moodEmoji: String?,
        val avatar: String?,
        val devices: List<LiveDevice>,
        val dmPrefs: List<DmPref>,
        val roomPrefs: List<RoomPref>,
        val dmRequests: List<DmRequest>,
        val inventory: InventorySnapshot?,
        val staff: Boolean,
        val dmE2ee: Set<String> = emptySet(),
        val spaceLayout: SpaceLayout? = null,
        val spaceOrder: List<String> = emptyList(),
        val profiles: List<UserProfile> = emptyList(),
    ) : HomeEvent

    data class ProfilesUpdated(val profiles: List<UserProfile>) : HomeEvent
    data class Spaces(val list: List<SpaceEntry>, val order: List<String> = emptyList(), val hubLeft: Boolean = false) : HomeEvent
    data class SpaceLayoutReceived(val layout: SpaceLayout) : HomeEvent
    data class PersonUpdate(val role: String, val person: Person) : HomeEvent
    data class Gone(val id: String) : HomeEvent
    data class NoteReceived(val withId: String, val note: DirectNote) : HomeEvent
    data class NotesPage(
        val withId: String,
        val notes: List<DirectNote>,
        val more: Boolean,
        val before: Long?,
        val after: Long? = null,
        val newer: Boolean = false,
        val around: Long? = null,
    ) : HomeEvent
    data class NoteEdited(val withId: String, val note: DirectNote) : HomeEvent
    data class NoteDeleted(
        val withId: String,
        val id: Long,
        val lastAt: Long? = null,
        val hasPreview: Boolean = false,
        val lastPreview: LastNotePreview? = null,
    ) : HomeEvent
    data class ReactionsUpdated(val withId: String, val noteId: Long, val reactions: List<Reaction>) : HomeEvent
    data class Typing(val withId: String, val from: String) : HomeEvent
    data class Wizz(val withId: String, val from: String?) : HomeEvent
    data class SoundPlayed(val withId: String, val from: String, val sound: PlayedSound, /** Already heard in the call's own audio. */ val streamed: Boolean) : HomeEvent
    /** One's own sounds, all of them. */
    data class Sounds(val sounds: List<OwnSound>) : HomeEvent
    data class Read(val withId: String, val unread: Int?, val upTo: Long?) : HomeEvent
    data class GroupUpdated(val group: Group, val open: Boolean) : HomeEvent
    data class GroupRemoved(val id: String, val kicked: Boolean) : HomeEvent
    data class CallState(val withId: String, val people: List<InCall>, val startedAt: Long?) : HomeEvent
    data class Ring(val withId: String, val from: String) : HomeEvent
    data class Unring(val withId: String) : HomeEvent
    data class MediaPass(val withId: String, val url: String, val token: String, val e2eeSuite: String?) : HomeEvent
    data class MlsInbound(val withId: String, val op: JsonObject) : HomeEvent
    data class E2eeInbound(val op: JsonObject) : HomeEvent
    data class DmE2ee(
        val withId: String,
        val enabled: Boolean,
        val by: String,
        val deviceId: String? = null,
        val ts: Long? = null,
        val sig: String? = null,
    ) : HomeEvent
    data class CallMoved(val withId: String) : HomeEvent
    data class SelfUpdated(val status: PresenceStatus, val mood: String, val moodEmoji: String?, val avatar: String?) : HomeEvent
    data class DevicesUpdated(val devices: List<LiveDevice>) : HomeEvent
    data class RoomPrefUpdated(val pref: RoomPref) : HomeEvent
    data class DmPrefUpdated(val pref: DmPref) : HomeEvent
    data class MutualsTold(val person: String, val mutuals: Mutuals) : HomeEvent
    data class PrivacyUpdated(val dmPrivacy: String) : HomeEvent
    data class BlockedUpdated(val blocked: List<Person>) : HomeEvent
    data class DmRequestsUpdated(val requests: List<DmRequest>) : HomeEvent
    data class InventoryUpdated(val inventory: InventorySnapshot) : HomeEvent
    data class LootOpened(val crate: LootCrate, val inventory: InventorySnapshot) : HomeEvent
    data class SpaceActivity(val slug: String, val roomId: String, val unread: Int, val mentions: Int) : HomeEvent
    data class DmPinned(val withId: String, val id: Long, val on: Boolean) : HomeEvent
    data class DmPins(val withId: String, val notes: List<DirectNote>) : HomeEvent
    data class DmSearchResults(val withId: String, val query: String, val results: List<DirectNote>) : HomeEvent
    data class Reported(val nonce: String?) : HomeEvent
    data class RateAsk(val ask: String, val ctx: String) : HomeEvent
    /** [about]: the kind of request a `bad` answers. [gone]: the message it was for, which is no longer there. */
    data class Error(val code: String, val nonce: String?, val wait: Int?, val about: String? = null, val gone: NoteDeleted? = null) : HomeEvent {
        /** What is reported of it: the kind of request, never what it held. */
        val report: String get() = "home_ws_error: $code" + (about?.let { " about=$it" } ?: "")
    }
    data object Refused : HomeEvent
    data object Revoked : HomeEvent
    data object Disconnected : HomeEvent
}

/** What is said beside a message's files (a name, a description, a spoiler); nothing when there is nothing to say. */
internal fun fileMetaOf(files: List<String>, meta: Map<String, FileMeta>): JsonObject? {
    val said = files.mapNotNull { id ->
        val one = meta[id] ?: return@mapNotNull null
        val about = buildJsonObject {
            if (one.spoiler) put("spoiler", true)
            one.alt.trim().takeIf { it.isNotEmpty() }?.let { put("alt", it) }
            one.name.trim().takeIf { it.isNotEmpty() }?.let { put("name", it) }
        }
        if (about.isEmpty()) null else id to about
    }
    return if (said.isEmpty()) null else buildJsonObject { said.forEach { (id, about) -> put(id, about) } }
}

internal fun callSoundMessage(to: String, sound: PlayedSound): JsonObject = buildJsonObject {
    put("t", "say")
    put("to", to)
    put("text", "")
    put("sound", soundJson(sound))
    put("call", true)
}

/** One of Rooftop's by its id, or someone's own by its file, under the name it has now. */
internal fun soundJson(sound: PlayedSound): JsonObject = buildJsonObject {
    if (sound.box.isNotEmpty()) put("box", sound.box)
    else {
        put("file", sound.file)
        put("name", sound.name)
    }
}

/** Keeps an uploaded sound among one's own, or renames it. */
internal fun keepSoundMessage(file: String, name: String, emoji: String): JsonObject = buildJsonObject {
    put("t", "sound")
    put("file", file)
    put("name", name)
    if (emoji.isNotEmpty()) put("emoji", emoji)
}

/** [id]: an account, or `name:` and the handle a server verified. The answer is the whole list, on every device. */
internal fun blockMessage(id: String, on: Boolean, nonce: String): JsonObject = buildJsonObject {
    put("t", "block")
    put("id", id)
    put("on", on)
    put("nonce", nonce)
}

internal fun buildHomeOpenPayload(withId: String, after: Long? = null, around: Long? = null): JsonObject = buildJsonObject {
    put("t", "open")
    put("with", withId)
    after?.let { put("after", it) }
    around?.let { put("around", it) }
}

internal fun parseHomeNotesPageEvent(
    obj: JsonObject,
    json: kotlinx.serialization.json.Json,
): HomeEvent.NotesPage {
    val arr = obj["notes"] as? JsonArray
    val notes = arr?.mapNotNull { runCatching { json.decodeFromJsonElement(DirectNote.serializer(), it) }.getOrNull() }
        ?: emptyList()
    return HomeEvent.NotesPage(
        withId = obj["with"]?.jsonPrimitive?.content ?: "",
        notes = notes,
        more = obj["more"]?.jsonPrimitive?.booleanOrNull == true,
        before = obj["before"]?.jsonPrimitive?.longOrNull,
        after = obj["after"]?.jsonPrimitive?.longOrNull,
        newer = obj["newer"]?.jsonPrimitive?.booleanOrNull == true,
        around = obj["around"]?.jsonPrimitive?.longOrNull,
    )
}

private val REQUEST_KIND = Regex("^[a-z][a-z0-9_]{0,31}$")

/** `about` and `gone` are missing from older servers. */
internal fun parseHomeError(obj: JsonObject): HomeEvent.Error {
    val gone = obj["gone"] as? JsonObject
    val noteId = gone?.get("id")?.jsonPrimitive?.longOrNull
    val withId = gone?.get("with")?.jsonPrimitive?.contentOrNull
    return HomeEvent.Error(
        code = obj["code"]?.jsonPrimitive?.content ?: "bad",
        nonce = obj["nonce"]?.jsonPrimitive?.content,
        wait = obj["wait"]?.jsonPrimitive?.intOrNull,
        about = (obj["about"] as? JsonPrimitive)?.contentOrNull?.takeIf(REQUEST_KIND::matches),
        gone = if (noteId != null && withId != null) HomeEvent.NoteDeleted(withId = withId, id = noteId) else null,
    )
}

/**
 * Persistent WebSocket connection to `wss://new.rooftop.gg/api/home` (friends, DMs, groups,
 * account-synced spaces, presence, inventory/loot, push device registration, and DM/group calls).
 */
class HomeSocket(
    private val http: RooftopHttp,
    private val scope: CoroutineScope,
) {
    private val _events = MutableSharedFlow<HomeEvent>(extraBufferCapacity = 256)
    val events: SharedFlow<HomeEvent> = _events

    private val _connected = MutableStateFlow(false)
    val connected: StateFlow<Boolean> = _connected

    private var socket: WebSocket? = null
    private var connectJob: Job? = null
    private var pingJob: Job? = null
    private var resumeProbeJob: Job? = null
    private val generation = AtomicInteger(0)
    private val lastInboundAt = AtomicLong(0L)
    private val immediateReconnect = AtomicBoolean(false)
    @Volatile
    private var backoffWake: CompletableSignal? = null
    private val sendQueue = ArrayDeque<String>()

    /** What this connection's server says is encrypted, known here before anything can be sent. */
    @Volatile
    private var encryptedDms: Set<String> = emptySet()

    fun connect() {
        val gen = generation.incrementAndGet()
        _connected.value = false
        immediateReconnect.set(false)
        resumeProbeJob?.cancel()
        backoffWake?.complete()
        backoffWake = null
        closeSocketOnly()
        connectJob?.cancel()
        connectJob = scope.launch {
            var tries = 0
            val absence = Absence()
            while (isActive && generation.get() == gen) {
                if (http.currentCookie() == null) {
                    _connected.value = false
                    break
                }
                val passAud = http.frontAudience()
                val pass = http.getPass(passAud)
                if (pass == null) {
                    if (http.currentCookie() == null) {
                        _events.tryEmit(HomeEvent.Revoked)
                        break
                    }
                    if (immediateReconnect.getAndSet(false)) {
                        tries = 0
                    } else {
                        val wake = CompletableSignal()
                        backoffWake = wake
                        val woken = awaitComeBackOrWake(comeBackIn(tries), wake)
                        backoffWake = null
                        if (woken || immediateReconnect.getAndSet(false)) tries = 0 else tries += 1
                    }
                    continue
                }
                val closedSignal = CompletableSignal()
                val wsUrl = http.frontUrl
                    .replaceFirst("https://", "wss://")
                    .replaceFirst("http://", "ws://") + "/api/home"
                val req = Request.Builder()
                    .url(wsUrl)
                    .header("Origin", http.siteUrl)
                    .header("User-Agent", "RooftopAndroid/${http.appVersion}")
                    .build()
                var welcomed = false
                var revoked = false
                val ws = http.client.newWebSocket(req, object : WebSocketListener() {
                    override fun onOpen(webSocket: WebSocket, response: Response) {
                        if (generation.get() != gen) {
                            webSocket.close(1000, "superseded")
                            return
                        }
                        val hello = buildJsonObject {
                            put("t", "hello")
                            put("pass", pass)
                            put("device", buildJsonObject {
                                put("kind", "android")
                                put("os", "Android")
                                put("version", http.appVersion)
                            })
                        }.toString()
                        webSocket.send(hello)
                    }

                    override fun onMessage(webSocket: WebSocket, text: String) {
                        if (generation.get() != gen) return
                        lastInboundAt.set(System.currentTimeMillis())
                        val evt = parseServerEvent(text) ?: return
                        if (evt is HomeEvent.Welcome) {
                            welcomed = true
                            absence.over()
                            tries = 0
                            encryptedDms = encryptedDms + evt.dmE2ee
                            _connected.value = true
                            flushQueue(webSocket)
                            startPing(gen, webSocket)
                        } else if (evt is HomeEvent.DmE2ee) {
                            // Fail-closed: only add enabled targets here; verified unpins are applied
                            // by RooftopViewModel via `syncVerifiedEncryptedDms(...)` after Ed25519 check.
                            if (evt.enabled) encryptedDms = encryptedDms + evt.withId
                        } else if (evt is HomeEvent.Revoked) {
                            revoked = true
                        } else if (evt is HomeEvent.Refused) {
                            http.invalidatePass(passAud)
                        }
                        _events.tryEmit(evt)
                    }

                    override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                        webSocket.close(1000, null)
                    }

                    override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                        if (generation.get() == gen) {
                            _connected.value = false
                            pingJob?.cancel()
                            _events.tryEmit(HomeEvent.Disconnected)
                        }
                        closedSignal.complete()
                    }

                    override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                        if (response != null && response.code >= 500 && absence.failed(System.nanoTime() / 1_000_000)) {
                            AndroidErrorReporter.report("android_home_ws", "home_ws_http_${response.code}", t)
                        }
                        if (generation.get() == gen) {
                            _connected.value = false
                            pingJob?.cancel()
                            _events.tryEmit(HomeEvent.Disconnected)
                        }
                        closedSignal.complete()
                    }
                })
                socket = ws
                closedSignal.await()
                resumeProbeJob?.cancel()
                if (revoked || generation.get() != gen) break
                if (welcomed) tries = 0
                if (immediateReconnect.getAndSet(false)) {
                    tries = 0
                } else {
                    val wake = CompletableSignal()
                    backoffWake = wake
                    val woken = awaitComeBackOrWake(comeBackIn(tries), wake)
                    backoffWake = null
                    if (woken || immediateReconnect.getAndSet(false)) tries = 0 else tries += 1
                }
            }
        }
    }

    /**
     * Called when the Android app returns to the foreground: immediately wakes any reconnect
     * backoff sleep or probes an existing socket with a short 2.5s watchdog so Doze-blackholed
     * TCP sockets recover in ~2s instead of stalling for 25-45s on OkHttp ping/read timeouts.
     */
    fun onForegroundResume() {
        if (http.currentCookie() == null) return
        if (connectJob?.isActive != true) {
            connect()
            return
        }
        val gen = generation.get()
        val ws = socket
        if (!_connected.value) {
            immediateReconnect.set(true)
            backoffWake?.complete()
            if (ws != null) {
                val baseline = lastInboundAt.get()
                resumeProbeJob?.cancel()
                resumeProbeJob = scope.launch {
                    delay(FOREGROUND_PROBE_TIMEOUT_MS)
                    if (generation.get() == gen && !_connected.value && socket === ws && lastInboundAt.get() == baseline) {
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

    fun disconnect() {
        generation.incrementAndGet()
        immediateReconnect.set(false)
        resumeProbeJob?.cancel()
        backoffWake?.complete()
        backoffWake = null
        connectJob?.cancel()
        pingJob?.cancel()
        synchronized(sendQueue) { sendQueue.clear() }
        closeSocketOnly()
        _connected.value = false
    }

    private fun closeSocketOnly() {
        socket?.let { runCatching { it.close(1000, "bye") } }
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

    private fun flushQueue(ws: WebSocket) {
        synchronized(sendQueue) {
            while (sendQueue.isNotEmpty()) {
                ws.send(sendQueue.removeFirst())
            }
        }
    }

    /** Sends only when live and connected (never queues transient signals like wizz for later reconnect). */
    fun sendLive(payload: JsonObject): Boolean = sendNow(socket, _connected.value, payload)

    fun send(payload: JsonObject) {
        val raw = payload.toString()
        val ws = socket
        if (ws != null && _connected.value) {
            if (!ws.send(raw)) {
                synchronized(sendQueue) {
                    if (sendQueue.size < 64) sendQueue.addLast(raw)
                }
            }
        } else {
            val t = payload["t"]?.jsonPrimitive?.content
            if (t !in setOf("ping", "typing")) {
                synchronized(sendQueue) {
                    if (sendQueue.size < 64) sendQueue.addLast(raw)
                }
            }
        }
    }

    /**
     * Words in clear leave now or not at all (false): kept for the next connection, they could reach a conversation
     * encrypted in the meantime.
     */
    private fun sendClear(withId: String, payload: JsonObject): Boolean {
        if (withId in encryptedDms) return false
        return sendLive(payload)
    }

    // --- Typed HomeClient actions ---

    fun openConversation(withId: String, after: Long? = null, around: Long? = null) = send(buildHomeOpenPayload(withId, after, around))

    fun loadOlder(withId: String, beforeId: Long) = send(buildJsonObject {
        put("t", "older")
        put("with", withId)
        put("before", beforeId)
    })

    fun markRead(withId: String, upTo: Long? = null) = send(buildJsonObject {
        put("t", "read")
        put("with", withId)
        upTo?.let { put("upTo", it) }
    })

    fun markUnread(withId: String) = send(buildJsonObject {
        put("t", "read")
        put("with", withId)
        put("unread", true)
    })

    /** Answered with [HomeEvent.MutualsTold]. */
    fun askMutuals(person: String) = send(buildJsonObject {
        put("t", "mutuals")
        put("person", person)
    })

    fun setDmPref(
        withId: String,
        pinned: Boolean? = null,
        hidden: Boolean? = null,
        muted: Boolean? = null,
        mutedUntil: Long? = null,
        clearMutedUntil: Boolean = false,
    ) = send(buildJsonObject {
        put("t", "dm_pref")
        put("with", withId)
        pinned?.let { put("pinned", it) }
        hidden?.let { put("hidden", it) }
        muted?.let { put("muted", it) }
        if (clearMutedUntil) {
            put("mutedUntil", JsonNull)
        } else {
            mutedUntil?.let { put("mutedUntil", it) }
        }
    })

    fun sendTyping(to: String) = send(buildJsonObject {
        put("t", "typing")
        put("to", to)
    })

    fun sendNote(
        to: String,
        text: String,
        files: List<String> = emptyList(),
        replyId: Long? = null,
        nonce: String? = null,
        persona: MessagePersona? = null,
        fileMeta: Map<String, FileMeta> = emptyMap(),
    ): Boolean = sendClear(to, buildJsonObject {
        put("t", "say")
        put("to", to)
        put("text", text)
        if (files.isNotEmpty()) put("files", buildJsonArray { files.forEach { add(JsonPrimitive(it)) } })
        replyId?.let { put("reply", it) }
        nonce?.let { put("nonce", it) }
        persona?.let { put("persona", http.json.encodeToJsonElement(MessagePersona.serializer(), it)) }
        fileMetaOf(files, fileMeta)?.let { put("fileMeta", it) }
    })

    fun saveProfile(
        id: String = RooftopChatStyleEngine.DEFAULT_PROFILE_ID,
        color: String? = null,
        style: ChatStyle? = null,
        clearStyle: Boolean = false,
    ) = send(buildJsonObject {
        put("t", "profile_save")
        put("profile", buildJsonObject {
            put("id", id)
            color?.let { put("color", it) }
            if (clearStyle) {
                put("style", JsonNull)
            } else if (style != null) {
                put("style", http.json.encodeToJsonElement(ChatStyle.serializer(), style))
            }
        })
    })

    /** One change to the profile, alone: `profiles` answers it, or an error. */
    fun changeProfile(fields: JsonObject) = send(buildJsonObject {
        put("t", "profile_save")
        put("profile", JsonObject(mapOf("id" to JsonPrimitive(RooftopChatStyleEngine.DEFAULT_PROFILE_ID)) + fields))
    })

    /**
     * Encrypted notes leave now on the live socket or fail closed (`false`): never silently buffered in volatile
     * RAM `sendQueue`, because persistent optimistic delivery and retry are owned by `MessageOutboxStore`.
     */
    fun sendEncryptedNote(
        to: String,
        envelope: JsonObject,
        files: List<String> = emptyList(),
        replyId: Long? = null,
        nonce: String? = null,
    ): Boolean {
        val ws = socket ?: return false
        if (!_connected.value) return false
        return runCatching {
            ws.send(buildJsonObject {
                put("t", "say")
                put("to", to)
                put("text", "")
                put("e2ee", envelope)
                if (files.isNotEmpty()) put("files", buildJsonArray { files.forEach { add(JsonPrimitive(it)) } })
                replyId?.let { put("reply", it) }
                nonce?.let { put("nonce", it) }
            }.toString())
        }.getOrDefault(false)
    }

    fun editNote(withId: String, noteId: Long, text: String): Boolean = sendClear(withId, buildJsonObject {
        put("t", "edit")
        put("with", withId)
        put("note", noteId)
        put("text", text)
    })

    fun editEncryptedNote(withId: String, noteId: Long, envelope: JsonObject): Boolean {
        val ws = socket ?: return false
        if (!_connected.value) return false
        return runCatching {
            ws.send(buildJsonObject {
                put("t", "edit")
                put("with", withId)
                put("note", noteId)
                put("text", "")
                put("e2ee", envelope)
            }.toString())
        }.getOrDefault(false)
    }

    /** Authoritatively synchronize client-verified encrypted DM targets (called after pin/signature checks or logout). */
    fun syncVerifiedEncryptedDms(targets: Set<String>) {
        encryptedDms = targets.toSet()
    }

    fun setDmE2ee(
        withId: String,
        enabled: Boolean,
        deviceId: String? = null,
        ts: Long? = null,
        sig: String? = null,
    ) = send(buildJsonObject {
        put("t", "dm_e2ee")
        put("with", withId)
        put("enabled", enabled)
        if (!deviceId.isNullOrBlank()) put("deviceId", deviceId)
        if (ts != null) put("ts", ts)
        if (!sig.isNullOrBlank()) put("sig", sig)
    })

    fun sendE2ee(op: JsonObject) = send(buildJsonObject {
        put("t", "e2ee")
        for ((k, v) in op) put(k, v)
    })

    fun deleteNote(withId: String, noteId: Long) = send(buildJsonObject {
        put("t", "unsay")
        put("with", withId)
        put("note", noteId)
    })

    fun react(withId: String, noteId: Long, emoji: String) = send(buildJsonObject {
        put("t", "react")
        put("with", withId)
        put("note", noteId)
        put("emoji", emoji)
    })

    fun wizz(to: String): Boolean = sendLive(buildJsonObject {
        put("t", "wizz")
        put("to", to)
    })

    /** To those in the call with [to], a friend or a group. False when nothing left: heard after the cut, it would come from nowhere. */
    fun sendCallSound(to: String, sound: PlayedSound): Boolean = sendLive(callSoundMessage(to, sound))

    fun keepSound(file: String, name: String, emoji: String = "") = send(keepSoundMessage(file, name, emoji))
    fun dropSound(file: String) = send(buildJsonObject {
        put("t", "unsound")
        put("file", file)
    })

    fun pinNote(withId: String, noteId: Long, on: Boolean) = send(buildJsonObject {
        put("t", "pin_dm")
        put("with", withId)
        put("id", noteId)
        put("on", on)
    })

    fun fetchPins(withId: String) = send(buildJsonObject {
        put("t", "dm_pins")
        put("with", withId)
    })

    fun searchDm(withId: String, query: String) = send(buildJsonObject {
        put("t", "search_dm")
        put("with", withId)
        put("q", query)
    })

    fun startDm(name: String) = send(buildJsonObject {
        put("t", "dm_start")
        put("name", name)
    })

    fun addFriend(name: String) = send(buildJsonObject {
        put("t", "add")
        put("name", name.trim())
    })

    fun acceptFriend(id: String) = send(buildJsonObject {
        put("t", "accept")
        put("id", id)
    })

    fun removeFriend(id: String) = send(buildJsonObject {
        put("t", "remove")
        put("id", id)
    })

    /** False when it could not leave. */
    fun setBlocked(id: String, on: Boolean, nonce: String): Boolean {
        val ws = socket ?: return false
        return _connected.value && ws.send(blockMessage(id, on, nonce).toString())
    }

    fun handleDmRequest(from: String, action: String) = send(buildJsonObject {
        put("t", "dm_request_action")
        put("from", from)
        put("action", action)
    })

    fun createGroup(withFriendId: String, addIds: List<String>, name: String? = null) = send(buildJsonObject {
        put("t", "group")
        put("with", withFriendId)
        put("add", buildJsonArray { addIds.forEach { add(JsonPrimitive(it)) } })
        if (!name.isNullOrBlank()) put("name", name.trim())
    })

    fun leaveGroup(groupId: String) = send(buildJsonObject {
        put("t", "leavegroup")
        put("group", groupId)
    })

    fun renameGroup(groupId: String, name: String) = send(buildJsonObject {
        put("t", "namegroup")
        put("group", groupId)
        put("name", name.trim())
    })

    fun kickFromGroup(groupId: String, memberId: String) = send(buildJsonObject {
        put("t", "kickgroup")
        put("group", groupId)
        put("who", memberId)
    })

    fun transferGroup(groupId: String, memberId: String) = send(buildJsonObject {
        put("t", "transfergroup")
        put("group", groupId)
        put("to", memberId)
    })

    fun addToGroup(groupId: String, memberIds: List<String>) = send(buildJsonObject {
        put("t", "group")
        put("with", groupId)
        put("add", buildJsonArray { memberIds.forEach { add(JsonPrimitive(it)) } })
    })

    fun setRoomPref(pref: RoomPref) = send(roomPrefMessage(pref))

    /** Who may write to one in private: friends, servers or everyone (`shared/home.ts`). */
    fun setDmPrivacy(mode: String) = send(buildJsonObject {
        put("t", "set_privacy")
        put("dmPrivacy", mode)
    })

    /** The other devices leave at once, without waiting for their pass to expire. */
    fun kickOtherDevices() = send(buildJsonObject { put("t", "kick_other_devices") })

    fun setPresence(status: PresenceStatus) = send(buildJsonObject {
        put("t", "presence")
        put("status", status.wire)
    })

    fun joinCall(
        withId: String,
        muted: Boolean,
        deafened: Boolean,
        cam: Boolean = false,
        screen: Boolean = false,
        noClips: Boolean = false,
        resume: Boolean = false,
    ) =
        send(buildJsonObject {
            put("t", "voice")
            put("with", withId)
            put("muted", muted)
            put("deafened", deafened)
            put("cam", cam)
            if (screen) put("screen", true)
            if (noClips) put("noClips", true)
            if (resume) put("resume", true)
        })

    fun leaveCall() = send(buildJsonObject {
        put("t", "voice")
        put("with", kotlinx.serialization.json.JsonNull)
    })

    /** Of the seat held on this connection: the next one has its own, and would refuse it said before. */
    fun requestMedia(withId: String): Boolean = sendLive(buildJsonObject {
        put("t", "media")
        put("with", withId)
    })

    /** Never kept for later, like [requestMedia]: false tells the keys of the call to start over. */
    fun sendMls(withId: String, op: JsonObject): Boolean = sendLive(buildJsonObject {
        put("t", "mls")
        put("with", withId)
        for ((k, v) in op) put(k, v)
    })

    fun declineCall(withId: String) = send(buildJsonObject {
        put("t", "decline")
        put("with", withId)
    })

    fun setLooking(on: Boolean) = send(buildJsonObject {
        put("t", "looking")
        put("on", on)
    })

    fun registerPushDevice(token: String, keyB64: String, lang: String) = send(buildJsonObject {
        put("t", "device")
        put("token", token)
        put("platform", "android")
        put("key", keyB64)
        put("lang", lang.substringBefore('-'))
        put("text", true)
        put("sandbox", false)
    })

    fun unregisterPushDevice(token: String) = send(buildJsonObject {
        put("t", "undevice")
        put("token", token)
    })

    fun openLootCrate(crateId: String) = send(buildJsonObject {
        put("t", "loot_open")
        put("id", crateId)
    })

    fun equipBadge(badgeId: String, equipped: Boolean) = send(buildJsonObject {
        put("t", "badge_equip")
        put("badge", badgeId)
        put("equipped", equipped)
    })

    fun refreshInventory() = send(buildJsonObject { put("t", "inventory_refresh") })

    fun joinSpace(slug: String) = send(buildJsonObject {
        put("t", "space_join")
        put("slug", slug)
    })

    fun markSpaceRead(slug: String) = send(buildJsonObject {
        put("t", "space_read")
        put("slug", slug)
    })

    /** Never queued: a change made offline goes with the next welcome, once the account's own is known. */
    fun sendSpaceLayout(order: List<String>, folders: List<SpaceFolder>) {
        if (!_connected.value) return
        socket?.send(spaceLayoutMessage(order, folders).toString())
    }

    /** For a server that keeps the order alone. */
    fun sendSpaceOrder(order: List<String>) {
        if (!_connected.value) return
        socket?.send(buildJsonObject {
            put("t", "space_order")
            put("order", JsonArray(order.map(::JsonPrimitive)))
        }.toString())
    }

    /** Off one's list of servers after leaving one: a regional server does not hold the list. Waits for the connection. */
    fun dropSpace(slug: String) = send(buildJsonObject {
        put("t", "space_drop")
        put("slug", slug)
    })

    fun sendRate(ask: String, score: Int, reasons: Collection<CallRatingReason>, text: String) =
        send(CallRatingProtocol.buildRatePayload(ask, score, reasons, text))

    fun sendRateSkip(ask: String) = send(CallRatingProtocol.buildRateSkipPayload(ask))

    /** Leaves now or not at all (false): kept for later, it would go after we said it had not. */
    fun reportDm(withId: String, why: String, nonce: String, noteId: Long? = null, detail: String? = null): Boolean {
        val ws = socket ?: return false
        return _connected.value && ws.send(buildJsonObject {
            put("t", "report")
            put("why", why)
            put("with", withId)
            put("nonce", nonce)
            noteId?.let { put("note", it) }
            if (!detail.isNullOrBlank()) put("detail", detail)
        }.toString())
    }

    // --- Wire parser ---

    private fun readHubLeft(obj: JsonObject): Boolean = obj["hubLeft"]?.jsonPrimitive?.booleanOrNull == true

    internal fun parseServerEvent(raw: String): HomeEvent? = runCatching {
        val obj = http.json.parseToJsonElement(raw).jsonObject
        val type = obj["t"]?.jsonPrimitive?.content ?: return null
        val json = http.json
        when (type) {
            "welcome" -> HomeEvent.Welcome(
                me = obj["me"]?.jsonPrimitive?.content ?: "",
                friends = decodeList(obj["friends"], Person.serializer()),
                asks = decodeList(obj["asks"], Person.serializer()),
                asked = decodeList(obj["asked"], Person.serializer()),
                blocked = decodeList(obj["blocked"], Person.serializer()),
                dmPrivacy = obj["dmPrivacy"]?.jsonPrimitive?.content,
                groups = decodeList(obj["groups"], Group.serializer()),
                uploadToken = obj["upload"]?.jsonPrimitive?.content ?: "",
                spaces = decodeList(obj["spaces"], SpaceEntry.serializer()),
                hubLeft = readHubLeft(obj),
                sounds = decodeList(obj["sounds"], OwnSound.serializer()),
                status = PresenceStatus.fromWire(obj["status"]?.jsonPrimitive?.content),
                mood = obj["mood"]?.jsonPrimitive?.content ?: "",
                moodEmoji = obj["moodEmoji"]?.jsonPrimitive?.content,
                avatar = obj["avatar"]?.jsonPrimitive?.content,
                devices = decodeList(obj["devices"], LiveDevice.serializer()),
                dmPrefs = decodeList(obj["dmPrefs"], DmPref.serializer()),
                roomPrefs = decodeList(obj["roomPrefs"], RoomPref.serializer()),
                dmRequests = decodeList(obj["dmRequests"], DmRequest.serializer()) + decodeList(obj["dmHistory"], DmRequest.serializer()),
                inventory = obj["inventory"]?.let { runCatching { json.decodeFromJsonElement(InventorySnapshot.serializer(), it) }.getOrNull() },
                staff = obj["staff"]?.jsonPrimitive?.booleanOrNull == true,
                dmE2ee = (obj["dmE2ee"] as? JsonArray)?.mapNotNull { it.jsonPrimitive.content }?.toSet() ?: emptySet(),
                spaceLayout = readSpaceLayout(obj["spaceLayout"]),
                spaceOrder = decodeList(obj["spaceOrder"], String.serializer()),
                profiles = decodeList(obj["profiles"], UserProfile.serializer()),
            )
            "profiles" -> HomeEvent.ProfilesUpdated(decodeList(obj["profiles"], UserProfile.serializer()))
            "spaces" -> HomeEvent.Spaces(decodeList(obj["list"], SpaceEntry.serializer()), decodeList(obj["spaceOrder"], String.serializer()), readHubLeft(obj))
            "space_layout" -> readSpaceLayout(obj)?.let { HomeEvent.SpaceLayoutReceived(it) }
            "person" -> HomeEvent.PersonUpdate(
                role = obj["as"]?.jsonPrimitive?.content ?: "friend",
                person = json.decodeFromJsonElement(Person.serializer(), obj["person"]!!),
            )
            "gone" -> HomeEvent.Gone(obj["id"]?.jsonPrimitive?.content ?: "")
            "note" -> HomeEvent.NoteReceived(
                withId = obj["with"]?.jsonPrimitive?.content ?: "",
                note = json.decodeFromJsonElement(DirectNote.serializer(), obj["note"]!!),
            )
            "notes" -> parseHomeNotesPageEvent(obj, json)
            "edited" -> HomeEvent.NoteEdited(
                withId = obj["with"]?.jsonPrimitive?.content ?: "",
                note = json.decodeFromJsonElement(DirectNote.serializer(), obj["note"]!!),
            )
            "unnoted" -> {
                val hasPreview = obj.containsKey("lastPreview")
                val previewElem = obj["lastPreview"]
                val lastPreview = if (previewElem != null && previewElem !is JsonNull) {
                    runCatching { json.decodeFromJsonElement(LastNotePreview.serializer(), previewElem) }.getOrNull()
                } else null
                HomeEvent.NoteDeleted(
                    withId = obj["with"]?.jsonPrimitive?.content ?: "",
                    id = obj["id"]?.jsonPrimitive?.longOrNull ?: 0L,
                    lastAt = obj["lastAt"]?.jsonPrimitive?.longOrNull,
                    hasPreview = hasPreview,
                    lastPreview = lastPreview,
                )
            }
            "reactions" -> HomeEvent.ReactionsUpdated(
                withId = obj["with"]?.jsonPrimitive?.content ?: "",
                noteId = obj["note"]?.jsonPrimitive?.longOrNull ?: 0L,
                reactions = decodeList(obj["reactions"], Reaction.serializer()),
            )
            "typing" -> HomeEvent.Typing(
                withId = obj["with"]?.jsonPrimitive?.content ?: "",
                from = obj["from"]?.jsonPrimitive?.content ?: "",
            )
            "sounds" -> HomeEvent.Sounds(decodeList(obj["sounds"], OwnSound.serializer()))
            // « sound_ui » is the same sound already heard in the call's own audio: played here too, it would be heard twice.
            "sound", "sound_ui" -> HomeEvent.SoundPlayed(
                withId = obj["with"]?.jsonPrimitive?.content ?: "",
                from = obj["from"]?.jsonPrimitive?.content ?: "",
                sound = json.decodeFromJsonElement(PlayedSound.serializer(), obj["sound"]!!),
                streamed = obj["t"]?.jsonPrimitive?.content == "sound_ui",
            )
            "wizz" -> HomeEvent.Wizz(
                withId = obj["with"]?.jsonPrimitive?.content ?: "",
                from = obj["from"]?.jsonPrimitive?.content,
            )
            "read" -> HomeEvent.Read(
                withId = obj["with"]?.jsonPrimitive?.content ?: "",
                unread = obj["unread"]?.jsonPrimitive?.intOrNull,
                upTo = obj["upTo"]?.jsonPrimitive?.longOrNull,
            )
            "group" -> HomeEvent.GroupUpdated(
                group = json.decodeFromJsonElement(Group.serializer(), obj["group"]!!),
                open = obj["open"]?.jsonPrimitive?.booleanOrNull == true,
            )
            "ungroup" -> HomeEvent.GroupRemoved(
                id = obj["id"]?.jsonPrimitive?.content ?: "",
                kicked = obj["kicked"]?.jsonPrimitive?.booleanOrNull == true,
            )
            "call" -> HomeEvent.CallState(
                withId = obj["with"]?.jsonPrimitive?.content ?: "",
                people = decodeList(obj["people"], InCall.serializer()),
                startedAt = obj["startedAt"]?.jsonPrimitive?.longOrNull,
            )
            "ring" -> HomeEvent.Ring(
                withId = obj["with"]?.jsonPrimitive?.content ?: "",
                from = obj["from"]?.jsonPrimitive?.content ?: "",
            )
            "unring" -> HomeEvent.Unring(obj["with"]?.jsonPrimitive?.content ?: "")
            "media" -> HomeEvent.MediaPass(
                withId = obj["with"]?.jsonPrimitive?.content ?: "",
                url = obj["url"]?.jsonPrimitive?.content ?: "",
                token = obj["token"]?.jsonPrimitive?.content ?: "",
                e2eeSuite = obj["e2eeSuite"]?.jsonPrimitive?.content,
            )
            "mls" -> HomeEvent.MlsInbound(
                withId = obj["with"]?.jsonPrimitive?.content ?: "",
                op = obj,
            )
            "e2ee" -> HomeEvent.E2eeInbound(op = obj)
            "dm_e2ee" -> HomeEvent.DmE2ee(
                withId = obj["with"]?.jsonPrimitive?.content ?: "",
                enabled = obj["enabled"]?.jsonPrimitive?.booleanOrNull == true,
                by = obj["by"]?.jsonPrimitive?.content ?: "",
                deviceId = obj["deviceId"]?.jsonPrimitive?.content,
                ts = obj["ts"]?.jsonPrimitive?.longOrNull,
                sig = obj["sig"]?.jsonPrimitive?.content,
            )
            "moved" -> HomeEvent.CallMoved(obj["with"]?.jsonPrimitive?.content ?: "")
            "self" -> HomeEvent.SelfUpdated(
                status = PresenceStatus.fromWire(obj["status"]?.jsonPrimitive?.content),
                mood = obj["mood"]?.jsonPrimitive?.content ?: "",
                moodEmoji = obj["moodEmoji"]?.jsonPrimitive?.content,
                avatar = obj["avatar"]?.jsonPrimitive?.content,
            )
            "devices" -> HomeEvent.DevicesUpdated(decodeList(obj["devices"], LiveDevice.serializer()))
            "privacy" -> HomeEvent.PrivacyUpdated(obj["dmPrivacy"]?.jsonPrimitive?.content ?: return null)
            "roompref" -> HomeEvent.RoomPrefUpdated(json.decodeFromJsonElement(RoomPref.serializer(), obj["pref"] ?: return null))
            "dm_pref" -> HomeEvent.DmPrefUpdated(json.decodeFromJsonElement(DmPref.serializer(), obj["pref"] ?: return null))
            "mutuals" -> HomeEvent.MutualsTold(obj["person"]?.jsonPrimitive?.content ?: return null, json.decodeFromJsonElement(Mutuals.serializer(), obj))
            "blocked" -> HomeEvent.BlockedUpdated(decodeList(obj["blocked"], Person.serializer()))
            "dm_requests" -> {
                val start = obj["start"]?.let { json.decodeFromJsonElement(DmRequest.serializer(), it) }
                val rows = decodeList(obj["requests"], DmRequest.serializer()) + decodeList(obj["dmHistory"], DmRequest.serializer())
                HomeEvent.DmRequestsUpdated(rows.filterNot { it.from == start?.from } + listOfNotNull(start))
            }
            "inventory" -> HomeEvent.InventoryUpdated(
                json.decodeFromJsonElement(InventorySnapshot.serializer(), obj["inventory"]!!)
            )
            "loot_opened" -> HomeEvent.LootOpened(
                crate = json.decodeFromJsonElement(LootCrate.serializer(), obj["crate"]!!),
                inventory = json.decodeFromJsonElement(InventorySnapshot.serializer(), obj["inventory"]!!),
            )
            "space_activity" -> HomeEvent.SpaceActivity(
                slug = obj["slug"]?.jsonPrimitive?.content ?: "",
                roomId = obj["roomId"]?.jsonPrimitive?.content ?: "",
                unread = obj["unread"]?.jsonPrimitive?.intOrNull ?: 0,
                mentions = obj["mentions"]?.jsonPrimitive?.intOrNull ?: 0,
            )
            "dm_pinned" -> HomeEvent.DmPinned(
                withId = obj["with"]?.jsonPrimitive?.content ?: "",
                id = obj["id"]?.jsonPrimitive?.longOrNull ?: 0L,
                on = obj["on"]?.jsonPrimitive?.booleanOrNull ?: false,
            )
            "dm_pins" -> HomeEvent.DmPins(
                withId = obj["with"]?.jsonPrimitive?.content ?: "",
                notes = decodeList(obj["notes"], DirectNote.serializer()),
            )
            "dm_search_results" -> HomeEvent.DmSearchResults(
                withId = obj["with"]?.jsonPrimitive?.content ?: "",
                query = obj["q"]?.jsonPrimitive?.content ?: "",
                results = decodeList(obj["results"], DirectNote.serializer()),
            )
            "revoked" -> HomeEvent.Revoked
            "refused" -> HomeEvent.Refused
            "rate_ask" -> {
                val ask = obj["ask"]?.jsonPrimitive?.content?.trim().orEmpty()
                if (ask.isNotEmpty()) HomeEvent.RateAsk(ask, obj["ctx"]?.jsonPrimitive?.content ?: "voice") else null
            }
            "reported" -> HomeEvent.Reported(obj["nonce"]?.jsonPrimitive?.content)
            "error" -> parseHomeError(obj)
            else -> null
        }
    }.onFailure { err ->
        AndroidErrorReporter.report("android_home_ws", "home_ws_parse_failed", err)
    }.getOrNull()

    private fun <T> decodeList(el: JsonElement?, serializer: kotlinx.serialization.KSerializer<T>): List<T> {
        val arr = el as? JsonArray ?: return emptyList()
        return arr.mapNotNull { runCatching { http.json.decodeFromJsonElement(serializer, it) }.getOrNull() }
    }
}

internal class CompletableSignal {
    private val deferred = kotlinx.coroutines.CompletableDeferred<Unit>()
    fun complete() {
        deferred.complete(Unit)
    }
    suspend fun await() {
        deferred.await()
    }
}

/** Sends [payload] now or not at all: false when it did not leave, and nothing keeps it for later. */
internal fun sendNow(ws: WebSocket?, connected: Boolean, payload: JsonObject): Boolean =
    ws != null && connected && runCatching { ws.send(payload.toString()) }.getOrDefault(false)
