package gg.rooftop.Rooftop.core.crypto

import android.util.Base64
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import java.io.Closeable
import java.io.File
import java.security.MessageDigest
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

@Serializable
data class E2eeEnvelopeDto(
    val v: Int = 1,
    val suite: String = "mls-xwing-dm-v1",
    val epoch: Long = 0L,
    val sender_device: String = "",
    val iv_b64: String = "",
    val ct_b64: String = "",
    val sig_b64: String = "",
) {
    fun toJsonObject(): JsonObject = buildJsonObject {
        put("v", v)
        put("suite", suite)
        put("epoch", epoch)
        put("sender_device", sender_device)
        put("iv_b64", iv_b64)
        put("ct_b64", ct_b64)
        put("sig_b64", sig_b64)
    }
}

@Serializable
data class E2eeAttachmentDescriptorDto(
    val id: String,
    val key_b64: String,
    val iv_b64: String,
    val sha256_hex: String,
    val name: String,
    val mime: String,
    val size: Long,
    val width: Int? = null,
    val height: Int? = null,
    val spoiler: Boolean? = null,
    val alt: String? = null,
)

@Serializable
data class E2eeEncryptedAttachmentDto(
    val ciphertext_b64: String,
    val key_b64: String,
    val iv_b64: String,
    val sha256_hex: String,
    val plaintext_size: Long,
)

@Serializable
data class E2eeSessionInfoDto(
    val scope: String,
    val epoch: Long,
    val suite: String,
    val safety_code: String,
    val device_count: Int,
)

@Serializable
data class E2eeKtStatusDto(
    val verified: Boolean,
    val tree_size: Long,
    val consistency_verified: Boolean,
    val device_count: Int,
    val mismatch: String? = null,
)

@Serializable
data class E2eeReadySendDto(
    val target: String,
    val envelope: E2eeEnvelopeDto,
    val file_ids: List<String> = emptyList(),
    val reply: Long? = null,
    val nonce: String? = null,
    val edit_msg_id: Long? = null,
)

@Serializable
data class E2eeBlockedErrorDto(
    val target: String,
    val nonce: String? = null,
    /** What we report: a fixed word, never an id. A library built before it says nothing. */
    val code: String = "unknown",
    val message: String,
)

@Serializable
data class E2eeStepOutcomeDto(
    val outbound_ops: List<JsonObject> = emptyList(),
    val ready_sends: List<E2eeReadySendDto> = emptyList(),
    val blocked_errors: List<E2eeBlockedErrorDto> = emptyList(),
    val kt_alerts: List<String> = emptyList(),
    val kt_codes: List<String> = emptyList(),
    val state_changed: Boolean = false,
) {
    /** What the alerts are about, once each. A library built before `kt_codes` says it in its text only. */
    fun ktAlertCodes(): List<String> {
        if (kt_codes.size == kt_alerts.size) return kt_codes.distinct()
        return kt_alerts.map {
            when {
                it.startsWith("New device detected") -> "new_device"
                it.contains("E2EE (") -> "proof_refused"
                else -> "mismatch"
            }
        }.distinct()
    }
}

@Serializable
data class E2eeDecryptRespDto(
    val ok: Boolean = false,
    val text: String? = null,
    val attachments: List<E2eeAttachmentDescriptorDto> = emptyList(),
    val unreadable_reason: String? = null,
    val sync_op: JsonObject? = null,
)

@Serializable
data class E2eeStatusDto(
    val vault_state: String = "initializing",
    val recovery_key: String? = null,
    val device_id: String = "",
    val session: E2eeSessionInfoDto? = null,
    val kt: E2eeKtStatusDto? = null,
)

@Serializable
data class E2eeResetVaultRespDto(
    val recovery_key: String,
    val outbound_ops: List<JsonObject> = emptyList(),
)

@Serializable
data class E2eeSignedToggleDto(
    val device_id: String,
    val sig_b64: String,
)

@Serializable
private data class E2eeEnqueueSendReqDto(
    val is_dm: Boolean,
    val target: String,
    val text: String,
    val attachments: List<E2eeAttachmentDescriptorDto> = emptyList(),
    val file_ids: List<String> = emptyList(),
    val reply: Long? = null,
    val nonce: String? = null,
    val edit_msg_id: Long? = null,
)

@Serializable
private data class E2eeDecryptReqDto(
    val is_dm: Boolean,
    val target: String,
    val sender_id: String,
    val envelope: JsonObject,
    val msg_id: Long,
    val is_live: Boolean = false,
    val is_edit: Boolean = false,
)

/**
 * JNI bindings to `librooftop_crypto.so` (`native/crates/rooftop-crypto/src/android_jni.rs`)
 * running the exact same persistent OpenMLS X-Wing + Vault + Key Transparency + AES-256-GCM
 * attachment engine as Desktop, Web, and iOS.
 */
object NativeE2eeEngine {
    val loadError: String?
    val isLoaded: Boolean

    init {
        var err: String? = null
        isLoaded = try {
            System.loadLibrary("rooftop_crypto")
            true
        } catch (t: Throwable) {
            err = t.javaClass.simpleName.ifBlank { "Throwable" }
            false
        }
        loadError = err
    }

    fun missingLibDetail(): String {
        val abis = runCatching { android.os.Build.SUPPORTED_ABIS?.joinToString(",") }.getOrNull().orEmpty()
        val cause = loadError ?: "unknown"
        return if (abis.isNotEmpty()) "e2ee_native_lib_missing: $cause abis=$abis" else "e2ee_native_lib_missing: $cause"
    }

    @JvmStatic external fun nativeOpen(
        origin: String,
        ownerId: String,
        storageDir: String,
        devicePrefix: String,
        withVault: Boolean,
    ): Long

    @JvmStatic external fun nativeOpenSealed(
        origin: String,
        ownerId: String,
        storageDir: String,
        devicePrefix: String,
        withVault: Boolean,
        storageKeyB64: String,
    ): Long

    @JvmStatic external fun nativeFree(handle: Long)
    @JvmStatic external fun nativeOnConnected(handle: Long): String
    @JvmStatic external fun nativeHandleServerOp(handle: Long, opJson: String): String
    @JvmStatic external fun nativeEnqueueSend(handle: Long, reqJson: String): String
    @JvmStatic external fun nativeRequestDeviceSync(handle: Long, isDm: Boolean, target: String): String
    @JvmStatic external fun nativeDecryptEnvelope(handle: Long, reqJson: String): String
    @JvmStatic external fun nativeStatus(handle: Long, isDm: Boolean, target: String): String
    @JvmStatic external fun nativeUnlockRecovery(handle: Long, recoveryKey: String): String
    @JvmStatic external fun nativeResetVault(handle: Long): String
    @JvmStatic external fun nativeWipeOnLogout(handle: Long): String
    @JvmStatic external fun nativeSignDmToggle(handle: Long, target: String, enabled: Boolean, ts: Long): String
    @JvmStatic external fun nativeVerifyDmToggle(
        handle: Long,
        target: String,
        actorAccount: String,
        actorDevice: String,
        enabled: Boolean,
        ts: Long,
        sigB64: String,
    ): Boolean
    @JvmStatic external fun nativeEncryptAttachmentB64(plaintextB64: String): String
    @JvmStatic external fun nativeDecryptAttachmentB64(
        ciphertextB64: String,
        keyB64: String,
        ivB64: String,
        sha256Hex: String,
    ): String
}

/** Where the engines keep their states, one for the private messages and one for each server, under the app's files. */
const val E2EE_FILES = "rooftop-e2ee"

/**
 * What [leaving] takes from the phone, once the engines are closed. Every account keeps its states in one folder, each
 * sealed with its own key, and the person written around what is sealed is not always an account: only the key tells
 * whose a state is. Alone on the phone, it takes everything; else what is [theirs] (null when that cannot be told).
 * Returns whether the key may go: a state still sealed with it would never open again once they are back, so any doubt
 * keeps it.
 */
fun wipeE2eeFiles(filesDir: File, leaving: String, keyOwners: Set<String>, theirs: (state: JsonObject) -> Boolean?): Boolean {
    if (leaving.isBlank()) return false
    val dir = File(filesDir, E2EE_FILES)
    if (keyOwners.all { it == leaving }) return dir.deleteRecursively()
    if (leaving !in keyOwners) return true
    if (!dir.exists()) return true
    var keyGoes = true
    for (file in (dir.listFiles() ?: return false).filter { it.name.endsWith(".json") }) {
        val text = runCatching { file.readText() }.getOrNull()
        if (text == null) {
            keyGoes = false
            continue
        }
        // A broken state opens with no key, and one from before the keys with any.
        val state = runCatching { Json.parseToJsonElement(text).jsonObject }.getOrNull() ?: continue
        if ("sealed" !in state) {
            // Its keys are in clear. The private messages' one names the account; a server's names a member, and only
            // what was written down when it was set aside tells whose it is. One nobody can tell stays.
            val hers = state["owner_id"]?.jsonPrimitive?.content == leaving || file.name.endsWith(asideOf(leaving))
            if (hers && !file.delete()) keyGoes = false
            continue
        }
        when (theirs(state)) {
            true -> if (!file.delete()) keyGoes = false
            false -> Unit
            null -> keyGoes = false
        }
    }
    return keyGoes
}

/**
 * Whether [state] is sealed with this key, null when it cannot be told. The engine says no more than "not opened",
 * whatever the reason, so its seal is checked here: `open_vault_blob` in `native/crates/rooftop-crypto/src/vault.rs`.
 */
fun sealedWith(storageKeyB64: String, state: JsonObject): Boolean? = runCatching {
    val sealed = state.getValue("sealed").jsonObject
    fun JsonObject.text(name: String) = getValue(name).jsonPrimitive.content
    if (state.text("v") != "2" || sealed.text("v") != "1") return null
    val from64 = java.util.Base64.getDecoder()
    val parts = listOf("mobile-state-v2", state.text("origin"), state.text("owner_id").trim())
    fun scope(label: String) = (label + parts.joinToString("") { ":${it.toByteArray().size}:$it" }).toByteArray()
    fun hmac(key: ByteArray, data: ByteArray) = Mac.getInstance("HmacSHA256").run { init(SecretKeySpec(key, "HmacSHA256")); doFinal(data) }
    // HKDF, whose one block is the whole key.
    val sealKey = hmac(hmac("rooftop-amk-subkey-v1".toByteArray(), from64.decode(storageKeyB64)), scope("subkey") + 1)
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(sealKey, "AES"), GCMParameterSpec(128, from64.decode(sealed.text("iv_b64"))))
    cipher.updateAAD(scope("rooftop-vault-blob-v1"))
    val box = from64.decode(sealed.text("ct_b64"))
    try {
        cipher.doFinal(box)
        true
    } catch (_: AEADBadTagException) {
        false
    }
}.getOrNull()


/** Canonical origin normalization matching `rooftop_crypto::kt::normalize_kt_origin`. */
fun normalizeKtOrigin(origin: String): String {
    val trimmed = origin.trim()
    if (trimmed.isEmpty()) return ""
    val withScheme = if ("://" in trimmed) trimmed else "https://$trimmed"
    val splitIdx = withScheme.indexOf("://")
    if (splitIdx < 0) return ""
    val scheme = withScheme.substring(0, splitIdx).lowercase()
    val rest = withScheme.substring(splitIdx + 3)
    val authority = rest.substringBefore('/').substringBefore('?').substringBefore('#')
    val hostPort = authority.substringAfterLast('@').lowercase()
    if (hostPort.isEmpty()) return ""
    val clean = when (scheme) {
        "https" -> hostPort.removeSuffix(":443")
        "http" -> hostPort.removeSuffix(":80")
        else -> hostPort
    }
    return "$scheme://$clean"
}

/** Exact per-origin/owner state filename matching `rooftop_crypto::mobile_engine::partition_hash`. */
fun e2eeStateFileName(origin: String, ownerId: String): String {
    val cleanOrigin = normalizeKtOrigin(origin)
    val originBytes = cleanOrigin.toByteArray(Charsets.UTF_8)
    val ownerBytes = ownerId.toByteArray(Charsets.UTF_8)
    val digest = MessageDigest.getInstance("SHA-256").apply {
        update("rooftop-mobile-e2ee-v1:".toByteArray(Charsets.UTF_8))
        update(originBytes.size.toString().toByteArray(Charsets.UTF_8))
        update(':'.code.toByte())
        update(originBytes)
        update(':'.code.toByte())
        update(ownerBytes.size.toString().toByteArray(Charsets.UTF_8))
        update(':'.code.toByte())
        update(ownerBytes)
    }.digest()
    val hex = buildString(32) {
        for (i in 0 until 16) append("%02x".format(digest[i].toInt() and 0xff))
    }
    return "e2ee-$hex.json"
}

private const val UNSEALED = ".unsealed-"

/** The end of the name of what is set aside for [account]. */
private fun asideOf(account: String): String =
    MessageDigest.getInstance("SHA-256").digest(account.toByteArray()).take(8).joinToString("", ".", ".json") { "%02x".format(it) }

/** Whether anything on this phone still needs its key. What was never sealed has none, set aside already or not; any doubt counts. */
fun hasStatesToOpen(filesDir: File): Boolean =
    File(filesDir, E2EE_FILES).listFiles()?.any { it.isFile && it.name.endsWith(".json") && UNSEALED !in it.name && !isUnsealedState(it) } == true

/** A whole state of the first form, under the name its own server and person give it. */
private fun isUnsealedState(file: File): Boolean = runCatching {
    val state = Json.parseToJsonElement(file.readText()).jsonObject
    val origin = state.getValue("origin").jsonPrimitive.content
    val ownerId = state.getValue("owner_id").jsonPrimitive.content
    file.name == e2eeStateFileName(origin, ownerId) && unsealedState(file, origin, ownerId) != null
}.getOrDefault(false)

private fun unsealedState(file: File, origin: String, ownerId: String): JsonObject? = runCatching {
    Json.parseToJsonElement(file.readText()).jsonObject.takeIf {
        it["v"]?.jsonPrimitive?.content == "1" && "sealed" !in it &&
            it["origin"]?.jsonPrimitive?.content == normalizeKtOrigin(origin) && it["owner_id"]?.jsonPrimitive?.content == ownerId
    }
}.getOrNull()

/**
 * Versions 2842 to 2998 wrote their state unsealed. The engine no longer takes one, since anybody able to write the file
 * could have made it, and would stay closed at every start. It is set aside whole, and nothing in it is used, its keys no
 * more than the rest. The engine then starts as on a new phone, just what it does when the file is not there; once it has,
 * [eraseUnsealedState] takes the file away. Any other state that does not open stays where it is. Its name says which [account] it goes with; blank, not known.
 */
fun setUnsealedStateAside(storageDir: String, origin: String, ownerId: String, account: String): Boolean {
    val file = File(storageDir, e2eeStateFileName(origin, ownerId))
    if (!file.isFile || unsealedState(file, origin, ownerId) == null) return false
    val names = File(storageDir).list() ?: return false
    val aside = generateSequence(1) { it + 1 }.map { "${file.nameWithoutExtension}$UNSEALED$it" }.first { free -> names.none { it.startsWith("$free.") } }
    return file.renameTo(File(storageDir, aside + if (account.isBlank()) ".json" else asideOf(account)))
}

/** Its keys are in clear and nothing reads them: what was set aside goes once the sealed engine of the same person opened. */
fun eraseUnsealedState(storageDir: String, origin: String, ownerId: String) {
    val aside = e2eeStateFileName(origin, ownerId).removeSuffix(".json") + UNSEALED
    File(storageDir).listFiles()?.filter { it.name.startsWith(aside) }?.forEach { it.delete() }
}

/**
 * Privacy-safe, read-only diagnosis when native `MobileE2eeEngine::open_with_storage_key` returns 0.
 * Never mutates files or keys; mirrors `mobile_engine.rs` validation order so Zenhook alerts pinpoint the cause.
 */
fun diagnoseE2eeOpenFailure(
    storageDir: String,
    origin: String,
    ownerId: String,
    storageKeyB64: String?,
): String {
    if (origin.isBlank() || ownerId.isBlank()) return "empty_origin_or_owner"
    if (storageKeyB64.isNullOrBlank()) return "missing_storage_key"
    val decodedKey = runCatching { java.util.Base64.getDecoder().decode(storageKeyB64.trim()) }.getOrNull()
    if (decodedKey == null || decodedKey.size != 32) return "invalid_storage_key"
    val dir = File(storageDir)
    if (!dir.exists() && !dir.mkdirs()) return "storage_dir_unwritable"
    if (!dir.isDirectory || !dir.canWrite()) return "storage_dir_unwritable"
    val stateFile = File(dir, e2eeStateFileName(origin, ownerId))
    if (!stateFile.exists()) return "state_missing_native_error"
    val raw = runCatching { stateFile.readText(Charsets.UTF_8) }.getOrNull() ?: return "state_unreadable"
    if (raw.isBlank()) return "state_empty_native_error"
    val obj = runCatching { Json.parseToJsonElement(raw).jsonObject }.getOrNull() ?: return "corrupt_json"
    val version = obj["v"]?.jsonPrimitive?.content
    if (version != "2" || "sealed" !in obj) return "unsealed_or_legacy_v1"
    val cleanOrigin = normalizeKtOrigin(origin)
    val fileOrigin = obj["origin"]?.jsonPrimitive?.content
    val fileOwner = obj["owner_id"]?.jsonPrimitive?.content
    if (fileOrigin != cleanOrigin || fileOwner != ownerId) return "metadata_mismatch"
    return when (sealedWith(storageKeyB64.trim(), obj)) {
        false -> "wrong_storage_key"
        true -> "inner_state_or_mls_error"
        null -> "corrupt_sealed_envelope"
    }
}

/**
 * Opens a Place E2EE engine under [primaryOwner]'s sealing key first. If an earlier cold boot sealed
 * this place's state under `memberId` before `meAccountId` arrived (or under another stored account key),
 * tries every other existing Keystore sealing key read-only so we recover the identity without ever
 * creating new keys or overwriting state (matches iOS `AppModel.initPlaceE2ee`).
 */
fun <T> openPlaceE2eeWithKeyFallback(
    primaryOwner: String,
    primaryKey: String,
    memberId: String,
    accountOwner: String,
    existingKeyOwners: Set<String>,
    readExistingKey: (ownerId: String) -> String?,
    openEngine: (storageKeyB64: String) -> T,
): T {
    val primaryAttempt = runCatching { openEngine(primaryKey) }
    primaryAttempt.getOrNull()?.let { return it }
    val primaryError = primaryAttempt.exceptionOrNull()!!

    val candidates = LinkedHashSet<String>()
    if (memberId.isNotBlank() && memberId != primaryOwner) candidates.add(memberId)
    if (accountOwner.isNotBlank() && accountOwner != primaryOwner) candidates.add(accountOwner)
    for (owner in existingKeyOwners) {
        if (owner.isNotBlank() && owner != primaryOwner) candidates.add(owner)
    }

    for (fallbackOwner in candidates) {
        val fallbackKey = readExistingKey(fallbackOwner)
        if (fallbackKey.isNullOrBlank() || fallbackKey == primaryKey) continue
        val recovered = runCatching { openEngine(fallbackKey) }.getOrNull()
        if (recovered != null) return recovered
    }
    throw primaryError
}

/** Thread-safe Kotlin wrapper around one Rust `MobileE2eeEngine` instance. */
class E2eeEngineHandle(
    val origin: String,
    val ownerId: String,
    storageDir: String,
    devicePrefix: String = "android",
    val withVault: Boolean = true,
    storageKeyB64: String? = null,
    account: String = "",
    onSetAside: () -> Unit = {},
) : Closeable {
    private val json = Json { ignoreUnknownKeys = true; encodeDefaults = true; explicitNulls = false }
    private val lock = Any()
    private var handle: Long = 0L

    init {
        check(NativeE2eeEngine.isLoaded) { "librooftop_crypto.so not loaded" }
        handle = if (!storageKeyB64.isNullOrBlank()) {
            if (setUnsealedStateAside(storageDir, origin, ownerId, account)) onSetAside()
            NativeE2eeEngine.nativeOpenSealed(origin, ownerId, storageDir, devicePrefix, withVault, storageKeyB64)
        } else {
            NativeE2eeEngine.nativeOpen(origin, ownerId, storageDir, devicePrefix, withVault)
        }
        if (handle == 0L) {
            val reason = diagnoseE2eeOpenFailure(storageDir, origin, ownerId, storageKeyB64)
            throw IllegalStateException("Failed to open MobileE2eeEngine ($reason)")
        }
        if (!storageKeyB64.isNullOrBlank()) eraseUnsealedState(storageDir, origin, ownerId)
    }

    private inline fun <reified T> unwrap(raw: String): T {
        val obj = json.parseToJsonElement(raw).jsonObject
        val err = obj["err"]?.jsonPrimitive?.content
        if (err != null) throw IllegalStateException(err)
        val okEl = obj["ok"] ?: throw IllegalStateException("Malformed JNI response")
        return json.decodeFromJsonElement(okEl)
    }

    private fun unwrapOptionalJsonObject(raw: String): JsonObject? {
        val obj = json.parseToJsonElement(raw).jsonObject
        val err = obj["err"]?.jsonPrimitive?.content
        if (err != null) throw IllegalStateException(err)
        val okEl = obj["ok"] ?: return null
        if (okEl is JsonNull) return null
        return okEl.jsonObject
    }

    fun onConnected(): List<JsonObject> = synchronized(lock) {
        check(handle != 0L) { "Engine closed" }
        unwrap(NativeE2eeEngine.nativeOnConnected(handle))
    }

    fun handleServerOp(op: JsonObject): E2eeStepOutcomeDto = synchronized(lock) {
        check(handle != 0L) { "Engine closed" }
        unwrap(NativeE2eeEngine.nativeHandleServerOp(handle, op.toString()))
    }

    fun enqueueSend(
        isDm: Boolean,
        target: String,
        text: String,
        attachments: List<E2eeAttachmentDescriptorDto> = emptyList(),
        fileIds: List<String> = emptyList(),
        reply: Long? = null,
        nonce: String? = null,
        editMsgId: Long? = null,
    ): E2eeStepOutcomeDto = synchronized(lock) {
        check(handle != 0L) { "Engine closed" }
        val req = E2eeEnqueueSendReqDto(
            is_dm = isDm,
            target = target,
            text = text,
            attachments = attachments,
            file_ids = fileIds,
            reply = reply,
            nonce = nonce,
            edit_msg_id = editMsgId,
        )
        unwrap(NativeE2eeEngine.nativeEnqueueSend(handle, json.encodeToString(req)))
    }

    fun requestDeviceSync(isDm: Boolean, target: String): JsonObject? = synchronized(lock) {
        check(handle != 0L) { "Engine closed" }
        unwrapOptionalJsonObject(NativeE2eeEngine.nativeRequestDeviceSync(handle, isDm, target))
    }

    fun decryptEnvelope(
        isDm: Boolean,
        target: String,
        senderId: String,
        envelope: JsonObject,
        msgId: Long,
        isLive: Boolean = false,
        isEdit: Boolean = false,
    ): E2eeDecryptRespDto = synchronized(lock) {
        check(handle != 0L) { "Engine closed" }
        val req = E2eeDecryptReqDto(
            is_dm = isDm,
            target = target,
            sender_id = senderId,
            envelope = envelope,
            msg_id = msgId,
            is_live = isLive,
            is_edit = isEdit,
        )
        unwrap(NativeE2eeEngine.nativeDecryptEnvelope(handle, json.encodeToString(req)))
    }

    fun signDmToggle(target: String, enabled: Boolean, ts: Long): E2eeSignedToggleDto = synchronized(lock) {
        check(handle != 0L) { "Engine closed" }
        unwrap(NativeE2eeEngine.nativeSignDmToggle(handle, target, enabled, ts))
    }

    fun verifyDmToggle(
        target: String,
        actorAccount: String,
        actorDevice: String,
        enabled: Boolean,
        ts: Long,
        sigB64: String,
    ): Boolean = synchronized(lock) {
        check(handle != 0L) { "Engine closed" }
        NativeE2eeEngine.nativeVerifyDmToggle(handle, target, actorAccount, actorDevice, enabled, ts, sigB64)
    }

    fun status(isDm: Boolean, target: String = ""): E2eeStatusDto = synchronized(lock) {
        check(handle != 0L) { "Engine closed" }
        unwrap(NativeE2eeEngine.nativeStatus(handle, isDm, target))
    }

    fun unlockRecovery(recoveryKey: String): List<JsonObject> = synchronized(lock) {
        check(handle != 0L) { "Engine closed" }
        unwrap(NativeE2eeEngine.nativeUnlockRecovery(handle, recoveryKey))
    }

    fun resetVault(): E2eeResetVaultRespDto = synchronized(lock) {
        check(handle != 0L) { "Engine closed" }
        unwrap(NativeE2eeEngine.nativeResetVault(handle))
    }

    fun wipeOnLogout() = synchronized(lock) {
        if (handle == 0L) return@synchronized
        runCatching { NativeE2eeEngine.nativeWipeOnLogout(handle) }
    }

    override fun close() = synchronized(lock) {
        if (handle != 0L) {
            NativeE2eeEngine.nativeFree(handle)
            handle = 0L
        }
    }

    companion object {
        private val staticJson = Json { ignoreUnknownKeys = true }

        fun encryptAttachment(plaintext: ByteArray): Pair<ByteArray, E2eeEncryptedAttachmentDto> {
            check(NativeE2eeEngine.isLoaded) { "librooftop_crypto.so not loaded" }
            val plainB64 = Base64.encodeToString(plaintext, Base64.NO_WRAP)
            val raw = NativeE2eeEngine.nativeEncryptAttachmentB64(plainB64)
            val obj = staticJson.parseToJsonElement(raw).jsonObject
            val err = obj["err"]?.jsonPrimitive?.content
            if (err != null) throw IllegalStateException(err)
            val meta = staticJson.decodeFromJsonElement(E2eeEncryptedAttachmentDto.serializer(), obj["ok"]!!)
            val ct = Base64.decode(meta.ciphertext_b64, Base64.DEFAULT)
            return ct to meta
        }

        fun decryptAttachment(
            ciphertext: ByteArray,
            keyB64: String,
            ivB64: String,
            sha256Hex: String,
        ): ByteArray {
            check(NativeE2eeEngine.isLoaded) { "librooftop_crypto.so not loaded" }
            val ctB64 = Base64.encodeToString(ciphertext, Base64.NO_WRAP)
            val raw = NativeE2eeEngine.nativeDecryptAttachmentB64(ctB64, keyB64, ivB64, sha256Hex)
            val obj = staticJson.parseToJsonElement(raw).jsonObject
            val err = obj["err"]?.jsonPrimitive?.content
            if (err != null) throw IllegalStateException(err)
            val plainB64 = obj["ok"]!!.jsonPrimitive.content
            return Base64.decode(plainB64, Base64.DEFAULT)
        }
    }
}
