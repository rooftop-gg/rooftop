package gg.rooftop.Rooftop.core.model

import gg.rooftop.Rooftop.core.crypto.E2eeAttachmentDescriptorDto
import gg.rooftop.Rooftop.core.crypto.E2eeEnvelopeDto
import java.util.UUID
import kotlinx.serialization.Serializable
import kotlinx.serialization.Transient

enum class SendRoute { CLEAR, ENCRYPTED, HOLD }

/**
 * How a message leaves this phone. [serverSaid]: this connection's `welcome` told which conversations are encrypted;
 * before it, or without the keys, the message waits. [encrypted]: the server says so now, or it was when it was written.
 */
fun sendRoute(serverSaid: Boolean, encrypted: Boolean, keysReady: Boolean): SendRoute = when {
    !serverSaid -> SendRoute.HOLD
    !encrypted -> SendRoute.CLEAR
    keysReady -> SendRoute.ENCRYPTED
    else -> SendRoute.HOLD
}

/** More than the server takes, once trimmed as it leaves. Both count alike (UTF-16): the server refuses it, or cuts it. */
fun tooLongToSend(text: String): Boolean = text.trim().length > MESSAGE_MAX_LEN

/** The limit of a description on the server (`shared/protocol/files.ts`). */
const val FILE_ALT_MAX = 1000

enum class FileStep { WAITING, PREPARING, SENDING }

/** What a file's sender says of it. */
data class FileMeta(val name: String = "", val spoiler: Boolean = false, val alt: String = "")

/** The conversation a file was picked for, and whether it was encrypted then. [token], of that connection, is never kept. */
@Serializable
data class FileDestination(val isHome: Boolean, val baseUrl: String, val target: String, val encrypt: Boolean, @Transient val token: String = "")

/** A file on its way, above the composer and then in its message. */
@Serializable
data class OutgoingFile(
    val localId: String = UUID.randomUUID().toString(),
    val uri: String,
    val fileName: String,
    val mimeType: String,
    val sizeBytes: Long,
    /** Where it goes, read once when it was picked. */
    val to: FileDestination,
    val width: Int = 0,
    val height: Int = 0,
    /** Its bytes, ready to leave, are kept: what it was picked from is not needed any more. */
    val kept: Boolean = false,
    /** Large public file (>= 16 MiB) kept as a raw disk file in OutboxStore to avoid 1100 MiB RAM allocation. */
    val keptRaw: Boolean = false,
    val uploaded: FileRef? = null,
    /** What opens it, when it went up encrypted. */
    val keys: E2eeAttachmentDescriptorDto? = null,
    /** Why it will never go: an [gg.rooftop.Rooftop.core.net.UploadRefusal], or one of the FILE_ words. */
    val error: String? = null,
    /** Covered until it is tapped, and what it shows in words: both written above the composer. */
    val spoiler: Boolean = false,
    val alt: String = "",
    /** User opted into sending the metadata-stripped original/HD image instead of smart-compressed. */
    val hd: Boolean = false,
    val canHd: Boolean = false,
    @Transient val variantGen: Int = 0,
    @Transient val step: FileStep = FileStep.WAITING,
    @Transient val progress: Float = 0f,
    /** Picked since the app opened: [uri] can still be read. */
    @Transient val fresh: Boolean = false,
)

/** What is said of a message on its way (docs/sending.md). */
enum class SendPhase { SENDING, OFFLINE, OURS, NOT_SENT, REFUSED }

/** Lifecycle state of a persisted outgoing message in the local outbox. */
@Serializable
enum class OutgoingState { QUEUED, SENDING, FAILED }

/** A message, or the new words of one ([editId]), until the server has written it or the user removes it. */
@Serializable
data class OutgoingMessage(
    val isDm: Boolean,
    /** The server of a room's message, empty for a private conversation. */
    val base: String,
    val target: String,
    val text: String,
    val files: List<OutgoingFile> = emptyList(),
    /** The names of its files, by their ids: the server keeps a picture under nobody's name. Never those of an encrypted one. */
    val fileNames: Map<String, String> = emptyMap(),
    val replyId: Long? = null,
    val editId: Long? = null,
    /** Its conversation was encrypted when it was written: it stays so. */
    val encrypted: Boolean = false,
    /** Made with the message, the same for ever: the server writes it once. */
    val nonce: String = UUID.randomUUID().toString(),
    val persona: MessagePersona? = null,
    /** The place chosen when sharing into Rooftop, named to the person once the server took everything. */
    val sentTo: String? = null,
    val at: Long = System.currentTimeMillis(),
    /** Past it, it waits for a tap: nobody wants yesterday's message to go alone. */
    val aloneUntil: Long = at + SEND_ALONE_MS,
    /** The server said no, and why: only a tap asks again. */
    val refusal: String? = null,
    val accountId: String = "",
    val createdAt: Long = at,
    val state: OutgoingState = OutgoingState.QUEUED,
    val errorCode: String? = null,
    val attachments: List<E2eeAttachmentDescriptorDto> = emptyList(),
    val sealedEnvelope: E2eeEnvelopeDto? = null,
    val replyAuthor: String? = null,
    val replyPreview: String? = null,
    @Transient val phase: SendPhase = SendPhase.SENDING,
    /** Since when it is our doing that it does not leave. */
    @Transient val troubleSince: Long? = null,
    @Transient val tries: Int = 0,
    @Transient val nextTry: Long = 0L,
    /** Given to the server, whose word is awaited. */
    @Transient val saidAt: Long? = null,
    /** In the hands of the encryption, which may wait for the other's keys. */
    @Transient val sealing: Boolean = false,
    /** Its files went up again because the server no longer knew them: done once. */
    @Transient val sentAgain: Boolean = false,
) {
    /** What is said of its files beside them, for a conversation the server reads. */
    val fileMeta: Map<String, FileMeta>
        get() = files.mapNotNull { file -> file.uploaded?.id?.let { it to FileMeta(file.fileName, file.spoiler, file.alt) } }.toMap()
            .ifEmpty { fileNames.mapValues { FileMeta(it.value) } }

    val conversation: String get() = if (isDm) "dm:$target" else "room:$base:$target"
    val handedOver: Boolean get() = saidAt != null || sealing

    /** True whenever this entry carries E2EE material that must never be written unencrypted to disk. */
    val hasE2eeMaterial: Boolean
        get() = encrypted || sealedEnvelope != null || attachments.isNotEmpty() || files.any { it.keys != null || it.to.encrypt }

    /** How far its files are, all together. */
    val progress: Float
        get() {
            val whole = files.sumOf { it.sizeBytes.coerceAtLeast(1L) }.toFloat()
            return if (files.isEmpty()) 0f else files.sumOf { (it.sizeBytes.coerceAtLeast(1L) * (if (it.uploaded != null) 1f else if (it.step == FileStep.SENDING) it.progress else 0f)).toDouble() }.toFloat() / whole
        }
}

const val SEND_ALONE_MS = 24 * 3600_000L
/** Silent until then, and « not sent » from the second. */
const val SEND_QUIET_MS = 10_000L
const val SEND_GIVE_UP_MS = 60_000L
/** How long the server has to say it wrote a message. */
const val SEND_ANSWER_MS = 15_000L

/** 2 s, 4 s, 8 s… 60 s at most, drawn between half and all of it: everyone does not come back at once. */
fun sendAgainIn(tries: Int, random: Double): Long {
    val whole = minOf(60_000L, 2_000L shl (tries - 1).coerceIn(0, 5))
    return (whole * (0.5 + random / 2)).toLong()
}

/** A try that failed on our side, at [now]. */
fun OutgoingMessage.failed(now: Long, random: Double): OutgoingMessage = copy(
    saidAt = null,
    sealing = false,
    sealedEnvelope = null,
    troubleSince = troubleSince ?: now,
    tries = tries + 1,
    nextTry = now + sendAgainIn(tries + 1, random),
)

/** Asked again by a tap: as if just written, with the same nonce. */
fun OutgoingMessage.askedAgain(now: Long): OutgoingMessage =
    copy(
        refusal = null,
        errorCode = null,
        state = OutgoingState.QUEUED,
        sealedEnvelope = null,
        troubleSince = null,
        tries = 0,
        nextTry = 0L,
        sentAgain = false,
        aloneUntil = now + SEND_ALONE_MS,
    )

fun OutgoingMessage.mayLeaveAlone(now: Long): Boolean = refusal == null && now < aloneUntil

fun OutgoingMessage.phaseAt(now: Long, offline: Boolean): SendPhase = when {
    files.any { it.error != null } -> SendPhase.REFUSED
    refusal != null -> SendPhase.NOT_SENT
    now >= aloneUntil -> SendPhase.NOT_SENT
    offline -> SendPhase.OFFLINE
    troubleSince == null || now - troubleSince < SEND_QUIET_MS -> SendPhase.SENDING
    now - troubleSince < SEND_GIVE_UP_MS -> SendPhase.OURS
    else -> SendPhase.NOT_SENT
}

/**
 * Fail-closed gate before transmitting an E2EE `ready_send` over a live socket:
 * returns `false` if [nonce] was cancelled or is no longer tracked in [outbox]
 * (for example, deleted after a 15 s watchdog timeout removed it from `encrypting`).
 */
fun shouldTransmitReadySend(
    nonce: String?,
    outbox: List<OutgoingMessage>,
    cancelledNonces: Set<String>,
): Boolean {
    if (nonce.isNullOrBlank()) return false
    if (nonce in cancelledNonces) return false
    return outbox.any { it.nonce == nonce }
}

/** Appends [message] in [OutgoingState.QUEUED] (deduplicating by [OutgoingMessage.nonce] and clearing any stale ciphertext). */
fun List<OutgoingMessage>.enqueueOutgoing(message: OutgoingMessage): List<OutgoingMessage> =
    filterNot { it.nonce == message.nonce } + message.copy(
        state = OutgoingState.QUEUED,
        errorCode = null,
        sealedEnvelope = null,
    )

/** Transitions the matching [nonce] to [OutgoingState.SENDING] (never caching stale epoch ciphertext). */
fun List<OutgoingMessage>.markOutgoingSending(
    nonce: String,
    sealedEnvelope: E2eeEnvelopeDto? = null,
): List<OutgoingMessage> = map { msg ->
    if (msg.nonce == nonce) {
        msg.copy(
            state = OutgoingState.SENDING,
            errorCode = null,
            sealedEnvelope = sealedEnvelope,
        )
    } else msg
}

/**
 * Transitions the matching [nonce] back to [OutgoingState.QUEUED], clearing any cached [OutgoingMessage.sealedEnvelope]
 * so the next send encrypts at the current MLS epoch while keeping the exact same [OutgoingMessage.nonce].
 */
fun List<OutgoingMessage>.markOutgoingQueued(
    nonce: String,
): List<OutgoingMessage> = map { msg ->
    if (msg.nonce == nonce) {
        msg.copy(
            state = OutgoingState.QUEUED,
            errorCode = null,
            sealedEnvelope = null,
        )
    } else msg
}

/**
 * Marks the matching [nonce] as [OutgoingState.FAILED] with [errorCode] (never auto-retried on reconnect),
 * clearing any cached [OutgoingMessage.sealedEnvelope] so manual retries re-encrypt fresh.
 */
fun List<OutgoingMessage>.markOutgoingFailed(
    nonce: String,
    errorCode: String?,
): List<OutgoingMessage> = map { msg ->
    if (msg.nonce == nonce) {
        msg.copy(
            state = OutgoingState.FAILED,
            errorCode = errorCode,
            sealedEnvelope = null,
        )
    } else msg
}

/**
 * Resets a failed or queued entry back to [OutgoingState.QUEUED] for manual retry, preserving its exact
 * [OutgoingMessage.nonce] and [OutgoingMessage.attachments] while clearing any stale [OutgoingMessage.sealedEnvelope].
 */
fun List<OutgoingMessage>.prepareManualRetry(nonce: String): List<OutgoingMessage> = map { msg ->
    if (msg.nonce == nonce) {
        msg.copy(
            state = OutgoingState.QUEUED,
            errorCode = null,
            sealedEnvelope = null,
        )
    } else msg
}

/** Removes the settled or deleted entry with [nonce]. */
fun List<OutgoingMessage>.settleOutgoing(nonce: String): List<OutgoingMessage> =
    filterNot { it.nonce == nonce }

/**
 * Reverts in-flight [OutgoingState.SENDING] entries for one transport back to [OutgoingState.QUEUED] on disconnect
 * or server switch (clearing stale ciphertext) so offline messages wait cleanly instead of falsely failing.
 * Never touches [OutgoingState.FAILED] entries or other servers/DMs.
 */
fun List<OutgoingMessage>.revertSendingForTransport(
    isDm: Boolean,
    serverBase: String = "",
): List<OutgoingMessage> = map { msg ->
    val sameTransport = msg.isDm == isDm && (isDm || msg.base == serverBase)
    if (sameTransport && msg.state == OutgoingState.SENDING) {
        msg.copy(state = OutgoingState.QUEUED, sealedEnvelope = null)
    } else msg
}

/**
 * Marks outbox items targeting removed or inaccessible channels on [serverBase] as [OutgoingState.FAILED]
 * (`forbidden`) so unsent user text is never silently discarded. Strictly preserves DMs and items for
 * every other server.
 */
fun List<OutgoingMessage>.pruneDeletedChannels(
    serverBase: String,
    validChannelIds: Set<String>,
): List<OutgoingMessage> = map { msg ->
    if (!msg.isDm && msg.base == serverBase && msg.target !in validChannelIds) {
        msg.copy(
            state = OutgoingState.FAILED,
            errorCode = "forbidden",
            sealedEnvelope = null,
        )
    } else msg
}

/**
 * Returns only [OutgoingState.QUEUED] items eligible to flush on this transport (never auto-retries
 * [OutgoingState.FAILED]). When [accountId] is provided (non-null):
 * - non-blank [accountId] matches only entries for that account;
 * - blank [accountId] matches only pre-welcome in-session entries with blank account id, so a room welcome
 *   arriving before home welcome can never flush another account's persisted items.
 */
fun List<OutgoingMessage>.queuedForTransport(
    isDm: Boolean,
    serverBase: String = "",
    accountId: String? = null,
): List<OutgoingMessage> = filter { msg ->
    val accountMatches = when {
        accountId == null -> true
        accountId.isNotBlank() -> msg.accountId == accountId
        else -> msg.accountId.isBlank()
    }
    msg.isDm == isDm &&
        (isDm || msg.base == serverBase) &&
        msg.state == OutgoingState.QUEUED &&
        accountMatches
}

/**
 * Reconciles hydrated outbox items once `HomeEvent.Welcome` confirms [accountId]: discards entries belonging to any
 * other account and stamps any pre-welcome in-session entries carrying an empty account id.
 */
fun List<OutgoingMessage>.reconcileForAccount(accountId: String): List<OutgoingMessage> {
    if (accountId.isBlank()) return emptyList()
    return mapNotNull { msg ->
        when {
            msg.accountId == accountId -> msg
            msg.accountId.isBlank() -> msg.copy(accountId = accountId)
            else -> null
        }
    }
}
