package gg.rooftop.Rooftop.voice

import android.os.SystemClock
import gg.rooftop.Rooftop.core.crypto.NativeVoiceCall
import gg.rooftop.Rooftop.core.crypto.VOICE_SFRAME_KEY_RING_SIZE
import gg.rooftop.Rooftop.core.crypto.VOICE_SFRAME_RATCHET_SALT
import gg.rooftop.Rooftop.core.crypto.VoiceCallAct
import gg.rooftop.Rooftop.core.crypto.VoiceCallHandle
import gg.rooftop.Rooftop.core.crypto.VoiceCallStatus
import gg.rooftop.Rooftop.core.crypto.VoiceEpochKeys
import gg.rooftop.Rooftop.core.crypto.decodeStandardBase64
import gg.rooftop.Rooftop.core.net.AndroidErrorReporter
import io.livekit.android.e2ee.E2EEManager
import io.livekit.android.e2ee.E2EEState
import io.livekit.android.e2ee.KeyProvider
import io.livekit.android.room.Room
import io.livekit.android.room.participant.Participant
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import livekit.org.webrtc.FrameCryptor
import livekit.org.webrtc.FrameCryptorFactory
import livekit.org.webrtc.FrameCryptorKeyDerivationAlgorithm
import livekit.org.webrtc.FrameCryptorKeyProvider
import java.security.SecureRandom
import java.util.concurrent.ConcurrentHashMap

enum class VoiceE2eeStatus { OFF, NEGOTIATING, ACTIVE, WARNING }

data class VoiceE2eeUiState(
    val status: VoiceE2eeStatus = VoiceE2eeStatus.OFF,
    val suite: String? = null,
    val epoch: Long = 0L,
    val privacyCode: String = "",
    val verifiedMembers: List<String> = emptyList(),
    val unverifiedPeers: List<String> = emptyList(),
    val legacyPeers: List<String> = emptyList(),
    val warningReason: String? = null,
    /** Whether the microphone and the camera may open: keys are held, or the server never spoke of encryption. */
    val canSend: Boolean = false,
)

/**
 * Per-participant SFrame HKDF-SHA256 KeyProvider wire-compatible with Rooftop Desktop Rust (`livekit` 0.12)
 * and Web/iOS (`livekit-client` JS):
 * - `enableSharedKey = false` (per-sender MLS exporter keys)
 * - `ratchetSalt = "LKFrameEncryptionKey"`
 * - `ratchetWindowSize = 0`, `keyRingSize = 16`, `failureTolerance = -1`: every key comes from the group, none is derived
 *   from the one before. Looking for derived keys, the decoder ends by putting the key it began with back in place, over
 *   the new one that came meanwhile.
 * - `keyDerivationAlgorithm = HKDF`, `keySize = 128` (AES-128-GCM per SFrame spec)
 * - Installs raw 32-byte MLS exporter keys directly into WebRTC's native `FrameCryptorKeyProvider`.
 */
class RooftopSFrameKeyProvider : KeyProvider {
    override var enableSharedKey: Boolean = false
    private val latestIndex = ConcurrentHashMap<String, Int>()
    private val rng = SecureRandom()

    override val rtcKeyProvider: FrameCryptorKeyProvider =
        FrameCryptorFactory.createFrameCryptorKeyProvider(
            false,
            VOICE_SFRAME_RATCHET_SALT.toByteArray(Charsets.UTF_8),
            0,
            "LK-ROCKS".toByteArray(Charsets.UTF_8),
            -1,
            VOICE_SFRAME_KEY_RING_SIZE,
            false,
            FrameCryptorKeyDerivationAlgorithm.HKDF,
            128,
        )

    fun setRawKey(participantId: String, keyIndex: Int, rawBytes: ByteArray) {
        val slot = ((keyIndex % VOICE_SFRAME_KEY_RING_SIZE) + VOICE_SFRAME_KEY_RING_SIZE) % VOICE_SFRAME_KEY_RING_SIZE
        rtcKeyProvider.setKey(participantId, slot, rawBytes)
        latestIndex[participantId] = slot
    }

    /** Cryptographically shred all 16 key-ring slots of a departed/evicted participant (instant PCS). */
    fun shredParticipant(participantId: String) {
        val shred = ByteArray(32)
        rng.nextBytes(shred)
        for (slot in 0 until VOICE_SFRAME_KEY_RING_SIZE) {
            rtcKeyProvider.setKey(participantId, slot, shred)
        }
        latestIndex.remove(participantId)
    }

    override fun setSharedKey(key: String, keyIndex: Int?): Boolean =
        rtcKeyProvider.setSharedKey(keyIndex ?: 0, key.toByteArray(Charsets.UTF_8))

    override fun ratchetSharedKey(keyIndex: Int?): ByteArray =
        rtcKeyProvider.ratchetSharedKey(keyIndex ?: 0)

    override fun exportSharedKey(keyIndex: Int?): ByteArray =
        rtcKeyProvider.exportSharedKey(keyIndex ?: 0)

    override fun setKey(key: String, participantId: String?, keyIndex: Int?) {
        val pid = participantId ?: return
        setRawKey(pid, keyIndex ?: 0, key.toByteArray(Charsets.UTF_8))
    }

    override fun ratchetKey(participantId: String, keyIndex: Int?): ByteArray =
        rtcKeyProvider.ratchetKey(participantId, keyIndex ?: 0)

    override fun exportKey(participantId: String, keyIndex: Int?): ByteArray =
        rtcKeyProvider.exportKey(participantId, keyIndex ?: 0)

    override fun setSifTrailer(trailer: ByteArray) {
        rtcKeyProvider.setSifTrailer(trailer)
    }

    override fun getLatestKeyIndex(participantId: String): Int =
        latestIndex[participantId] ?: 0
}

/**
 * Synchronizes every already-published local sender `FrameCryptor` inside LiveKit Android's
 * `E2EEManager` to `keyIndex` on MLS epoch rotation (matching Desktop Rust's `sync_local_frame_cryptors`).
 */
fun syncLocalSenderFrameCryptors(room: Room, keyIndex: Int) {
    runCatching { localSenderFrameCryptors(room).values.forEach { it.setKeyIndex(keyIndex) } }.onFailure { err ->
        AndroidErrorReporter.report("android_voice_e2ee", "sframe_cryptor_sync_failed", err)
    }
}

/** The cryptors of what we send, by the id of its publication. */
private fun localSenderFrameCryptors(room: Room): Map<String, FrameCryptor> {
    val manager: E2EEManager = room.e2eeManager ?: return emptyMap()
    val localId = room.localParticipant.identity?.value ?: return emptyMap()
    val field = manager.javaClass.getDeclaredField("frameCryptors")
    field.isAccessible = true
    val found = mutableMapOf<String, FrameCryptor>()
    for ((k, v) in field.get(manager) as? Map<*, *> ?: return emptyMap()) {
        val pair = k as? Pair<*, *> ?: continue
        val pid = when (val second = pair.second) {
            is Participant.Identity -> second.value
            else -> second?.toString()
        }
        if (pid == localId && v is FrameCryptor) found[pair.first.toString()] = v
    }
    return found
}

/** Whether a track in this state can be read; null when the state says nothing of it. */
fun readable(state: E2EEState): Boolean? = when (state) {
    E2EEState.OK, E2EEState.KEY_RATCHETED -> true
    E2EEState.MISSING_KEY, E2EEState.DECRYPTION_FAILED -> false
    else -> null
}

/**
 * The encryption of one call, on Android. What to answer the server is decided in Rust, by the one logic every app runs
 * (`voice_call.rs`); here is what only this app can do: put the keys in LiveKit, send, wait.
 */
class VoiceE2eeController(
    val identity: String,
    val scope: String,
    val keyProvider: RooftopSFrameKeyProvider,
    private val scopeCoroutine: CoroutineScope,
    /** False when it could not leave: the connection to the server is down. */
    private val sendMls: (JsonObject) -> Boolean,
    private val onStateChanged: (VoiceE2eeUiState) -> Unit,
    private val requiredSuite: String? = null,
) {
    private val lock = Any()
    private var call: VoiceCallHandle? = null
    private var room: Room? = null
    private var closed = false
    private var ready = false
    private var clear = false
    private var keyIndex = 0
    private var wake: Job? = null
    private val firstKeys = CompletableDeferred<Boolean>()

    /** Starts the encryption, before anything of the call is opened; false when this phone cannot. */
    fun openSession(): Boolean = synchronized(lock) {
        if (closed) return false
        if (!NativeVoiceCall.isLoaded) {
            AndroidErrorReporter.report("android_voice_e2ee", "voice_mls_native_lib_missing")
            return false
        }
        runCatching { call = VoiceCallHandle(identity, scope, required = !requiredSuite.isNullOrBlank()) }
            .onFailure { err -> AndroidErrorReporter.report("android_voice_e2ee", "voice_mls_session_init_failed", err) }
            .isSuccess
    }

    /** The room is open: the keys that came before it apply to it. */
    fun attachRoom(r: Room) = synchronized(lock) {
        room = r
        if (ready) syncLocalSenderFrameCryptors(r, keyIndex)
        if (ready || clear) runCatching { r.e2eeManager?.enableE2EE(!clear) }
    }

    fun start() = feed(event("start"))

    /** Whether the first keys came in time. A server that says nothing meanwhile is an old one: the call goes on in clear. */
    suspend fun waitForInitialEpoch(timeoutMs: Long = 1600L): Boolean {
        if (withTimeoutOrNull(timeoutMs) { firstKeys.await() } == true) return true
        feed(event("no_answer"))
        return false
    }

    fun syncLocalTrackPublished(r: Room) {
        val index = synchronized(lock) { if (ready) keyIndex else null } ?: return
        syncLocalSenderFrameCryptors(r, index)
    }

    /** Whether what we send as [sid] is encrypted now, or this call goes in clear. In doubt, no. */
    fun covers(r: Room, sid: String): Boolean {
        val inClear = synchronized(lock) { if (closed || !(ready || clear)) return false else clear }
        return inClear || runCatching { localSenderFrameCryptors(r)[sid]?.isEnabled == true }.getOrDefault(false)
    }

    /**
     * The same for our voice, which goes on while new keys are made: a cryptor in place goes by the last ones, and one that
     * has none lets nothing out.
     */
    fun seals(r: Room, sid: String): Boolean {
        val inClear = synchronized(lock) { if (closed) return false else clear }
        return inClear || runCatching { localSenderFrameCryptors(r)[sid]?.isEnabled == true }.getOrDefault(false)
    }

    fun setLivePeers(peerIds: Collection<String>) = feed(event("peers") { put("ids", JsonArray(peerIds.map(::JsonPrimitive))) })

    /** Whether all that arrives of someone can be read, each time it changes ([UnreadTracks]). */
    fun heard(id: String, ok: Boolean) = feed(event("heard") { put("id", id); put("ok", ok) })

    fun handleServerOp(op: JsonObject) = feed(event("server") { put("op", op) })

    /** The connection to the server is back while the call went on, and our seat was asked for again. */
    fun signallingBack() = feed(event("back"))

    /** The server gave a new pass for the call that goes on. */
    fun goOn() = feed(event("again"))

    fun close() = synchronized(lock) {
        closed = true
        wake?.cancel()
        firstKeys.complete(false)
        call?.close()
        call = null
        room = null
    }

    private fun event(on: String, more: JsonObjectBuilder.() -> Unit = {}): JsonObject = buildJsonObject {
        put("on", on)
        more()
    }

    private fun feed(first: JsonObject): Unit = synchronized(lock) {
        val events = ArrayDeque(listOf(first))
        var next: Long? = null
        while (events.isNotEmpty()) {
            val open = call ?: return
            val step = runCatching { open.feed(SystemClock.elapsedRealtime(), events.removeFirst()) }
                .onFailure { err -> AndroidErrorReporter.report("android_voice_e2ee", "voice_call_feed_failed", err) }
                .getOrNull() ?: return
            next = step.next
            for (act in step.acts) {
                // Closed by what the last one led to: another call speaks now.
                if (closed) return
                obey(act)?.let(events::add)
            }
        }
        wake?.cancel()
        wake = next?.let { wait ->
            scopeCoroutine.launch {
                delay(wait)
                feed(event("tick"))
            }
        }
    }

    /** What has to be told back, if anything. */
    private fun obey(act: VoiceCallAct): JsonObject? {
        when (act.act) {
            "send" -> if (act.op?.let(sendMls) == false) return event("send_failed")
            "keys" -> {
                val done = runCatching { install(act.snapshot!!, act.departed) }
                    .onFailure { err -> AndroidErrorReporter.report("android_voice_e2ee", "sframe_key_install_failed", err) }
                    .isSuccess
                return event("installed") {
                    put("seq", act.seq)
                    put("ok", done)
                }
            }
            "encrypt" -> room?.let { r -> runCatching { r.e2eeManager?.enableE2EE(act.on) } }
            "status" -> act.status?.let(::show)
            "note" -> if (act.reason in REPORTED) AndroidErrorReporter.report("android_voice_e2ee", "${act.reason} ${act.detail}".trim())
        }
        return null
    }

    private fun install(keys: VoiceEpochKeys, departed: List<String>) {
        departed.forEach(keyProvider::shredParticipant)
        for (key in keys.sender_keys) keyProvider.setRawKey(key.identity, keys.key_index, decodeStandardBase64(key.key_b64))
        keyIndex = keys.key_index
        room?.let { r ->
            syncLocalSenderFrameCryptors(r, keyIndex)
            runCatching { r.e2eeManager?.enableE2EE(true) }
        }
    }

    private fun show(status: VoiceCallStatus) {
        ready = status.ready
        clear = status.clear
        if (status.ready) firstKeys.complete(true)
        val s = status.state
        onStateChanged(
            VoiceE2eeUiState(
                status = VoiceE2eeStatus.valueOf(s.status.uppercase()),
                suite = s.suite,
                epoch = s.epoch,
                privacyCode = s.privacyCode,
                verifiedMembers = s.verifiedMembers,
                unverifiedPeers = s.unverifiedPeers,
                legacyPeers = s.legacyPeers,
                warningReason = s.warningReason,
                canSend = status.locked || status.clear,
            )
        )
    }

    private companion object {
        /** The rest repairs itself and is only of use beside one of these. */
        val REPORTED = setOf("mls_welcome_timeout", "mls_op_error_exhausted", "mls_rejected_exhausted", "mls_rekey_failed", "mls_scope_mismatch", "mls_commit_refused", "mls_unreadable", "mls_back_unanswered")
    }
}
