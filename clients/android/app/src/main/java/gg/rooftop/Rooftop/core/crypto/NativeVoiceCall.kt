package gg.rooftop.Rooftop.core.crypto

import android.util.Base64
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import java.io.Closeable
import java.net.URI

const val VOICE_MLS_SUITE = "mls-xwing-sframe-v1"
const val VOICE_SFRAME_KEY_RING_SIZE = 16
const val VOICE_SFRAME_RATCHET_SALT = "LKFrameEncryptionKey"
private val MLS_LENIENT_JSON = Json { ignoreUnknownKeys = true }

/** What the app has to do, as `rooftop-crypto/src/voice_call.rs` says it (`CallStep`, `CallAct`). */
@Serializable
data class VoiceCallStep(val acts: List<VoiceCallAct>, val next: Long? = null)

@Serializable
data class VoiceCallAct(
    val act: String,
    val op: JsonObject? = null,
    val seq: Long = 0L,
    val snapshot: VoiceEpochKeys? = null,
    val departed: List<String> = emptyList(),
    val on: Boolean = true,
    val status: VoiceCallStatus? = null,
    val reason: String = "",
    val detail: String = "",
)

@Serializable
data class VoiceEpochKeys(val epoch: Long, val key_index: Int, val sender_keys: List<VoiceSenderKey>)

@Serializable
data class VoiceSenderKey(val identity: String, val key_b64: String)

@Serializable
data class VoiceCallStatus(
    val state: VoiceCallState,
    val ready: Boolean = false,
    val locked: Boolean = false,
    val clear: Boolean = false,
    val seen: Boolean = false,
    val degraded: Boolean = false,
)

@Serializable
data class VoiceCallState(
    val status: String,
    val suite: String? = null,
    val epoch: Long = 0L,
    val privacyCode: String = "",
    val verifiedMembers: List<String> = emptyList(),
    val unverifiedPeers: List<String> = emptyList(),
    val legacyPeers: List<String> = emptyList(),
    val warningReason: String? = null,
)

/**
 * Domain-separated MLS group ID matching `shared/mls.ts::voiceMlsScope` and
 * `rooftop-core::mls::voice_mls_scope` byte-for-byte.
 */
fun voiceMlsScope(serverOrigin: String, roomName: String): String {
    val trimmed = serverOrigin.trim()
    var normalizedOrigin = trimmed.lowercase().trimEnd('/')
    if (trimmed.contains("://")) {
        runCatching {
            val uri = URI(trimmed)
            val scheme = uri.scheme?.lowercase()
            val host = uri.host?.lowercase()
            if (!scheme.isNullOrBlank() && !host.isNullOrBlank()) {
                val defaultPort = (scheme == "https" && uri.port == 443) || (scheme == "http" && uri.port == 80)
                val portPart = if (uri.port > 0 && !defaultPort) ":${uri.port}" else ""
                normalizedOrigin = "$scheme://$host$portPart"
            }
        }
    }
    val cleanRoom = roomName.trim()
    val originBytes = normalizedOrigin.toByteArray(Charsets.UTF_8).size
    return "rooftop-voice-v1:$originBytes:$normalizedOrigin:$cleanRoom"
}

/** Extract `video.room` from an unverified LiveKit JWT payload (matches `rooftop-core::mls::token_room`). */
fun extractLiveKitTokenRoom(jwt: String): String? = runCatching {
    val parts = jwt.split('.')
    if (parts.size < 2) return null
    val padded = parts[1].replace('-', '+').replace('_', '/').let { s ->
        val rem = s.length % 4
        if (rem == 0) s else s + "=".repeat(4 - rem)
    }
    val decoded = java.util.Base64.getDecoder().decode(padded).toString(Charsets.UTF_8)
    val root = MLS_LENIENT_JSON.parseToJsonElement(decoded).jsonObject
    root["video"]?.jsonObject?.get("room")?.jsonPrimitive?.content?.takeIf { it.isNotBlank() }
}.getOrNull()

/** One call's encryption, in `librooftop_crypto.so`: the logic every Rooftop app runs. */
object NativeVoiceCall {
    val isLoaded: Boolean = runCatching {
        System.loadLibrary("rooftop_crypto")
        true
    }.getOrDefault(false)

    @JvmStatic external fun nativeNew(identity: String, scope: String, required: Boolean): Long
    @JvmStatic external fun nativeFree(handle: Long)
    @JvmStatic external fun nativeFeed(handle: Long, nowMs: Long, event: String): String
}

/** Told what happens (a `CallEvent`), it answers what to do. Not thread-safe: its owner holds the lock. */
class VoiceCallHandle(identity: String, scope: String, required: Boolean) : Closeable {
    private var handle: Long

    init {
        check(NativeVoiceCall.isLoaded) { "librooftop_crypto.so not loaded" }
        handle = NativeVoiceCall.nativeNew(identity, scope, required)
        check(handle != 0L) { "Failed to open the call's encryption" }
    }

    fun feed(nowMs: Long, event: JsonObject): VoiceCallStep {
        check(handle != 0L) { "Call closed" }
        val answer = MLS_LENIENT_JSON.parseToJsonElement(NativeVoiceCall.nativeFeed(handle, nowMs, event.toString())).jsonObject
        answer["err"]?.jsonPrimitive?.content?.let { throw IllegalStateException(it) }
        return MLS_LENIENT_JSON.decodeFromJsonElement(answer.getValue("ok"))
    }

    override fun close() {
        if (handle != 0L) NativeVoiceCall.nativeFree(handle)
        handle = 0L
    }
}

fun decodeStandardBase64(b64: String): ByteArray = Base64.decode(b64.trim(), Base64.DEFAULT)
