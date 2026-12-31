package gg.rooftop.Rooftop.core.model

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * The messages of one account the server has not written yet: they leave in the order they were written (a text alone does not wait for files), are asked again
 * by themselves, and are kept on the phone meanwhile (docs/sending.md). Touched from the main thread only.
 */
class Outbox(
    private val scope: CoroutineScope,
    private val host: Host,
    private val store: Store,
    private val now: () -> Long = System::currentTimeMillis,
    private val random: () -> Double = Math::random,
) {
    /** The app around it. */
    interface Host {
        /** This phone has no network: nobody's failure, and nothing is tried. */
        val offline: Boolean

        /** The server said, on this connection, how this conversation is written: false while it is not reached. */
        fun reached(message: OutgoingMessage): Boolean

        /** Whether the lack of connection is ours to tell: false for a server nobody is looking at. */
        fun expected(message: OutgoingMessage): Boolean

        /** Sends a file of [message], which changes through [Outbox.changeFile] on the way: false when it did not go. */
        suspend fun upload(message: OutgoingMessage, file: OutgoingFile): Boolean

        fun hand(message: OutgoingMessage): Handed

        fun changed(messages: List<OutgoingMessage>)
    }

    interface Store {
        suspend fun load(account: String): List<OutgoingMessage>
        suspend fun save(account: String, messages: List<OutgoingMessage>)
    }

    /** What became of a message given: [SAID], its answer is awaited; [DONE], none is; [IN_CLEAR], files to encrypt first. */
    enum class Handed { SAID, SEALING, DONE, IN_CLEAR, NOT_NOW }

    var messages: List<OutgoingMessage> = emptyList()
        private set
    private var account = ""
    private val uploads = HashMap<String, Job>()
    private var alarm: Job? = null
    private var pumping = false
    private var again = false
    private val saves = Channel<Unit>(Channel.CONFLATED)

    init {
        scope.launch {
            for (ask in saves) if (account.isNotBlank()) store.save(account, messages)
        }
    }

    /** What [account] had not sent when the app closed leaves first. Another account never sees it. */
    suspend fun open(account: String) {
        if (account.isBlank() || account == this.account) return
        val preWelcome = if (this.account.isBlank()) {
            messages.filter { it.accountId.isBlank() || it.accountId == account }
                .map { if (it.accountId.isBlank()) it.copy(accountId = account) else it }
        } else {
            emptyList()
        }
        close()
        val kept = store.load(account)
        this.account = account
        val combined = kept.filter { old -> preWelcome.none { it.nonce == old.nonce } } + preWelcome
        change(combined)
        wake()
    }

    /** Signed out: what was kept is the store's to erase. */
    fun close() {
        account = ""
        uploads.values.forEach { it.cancel() }
        uploads.clear()
        alarm?.cancel()
        if (messages.isNotEmpty()) change(emptyList())
    }

    fun add(message: OutgoingMessage) {
        change(messages + message)
        pump()
    }

    /** One tap: this message is tried at once. */
    fun retry(nonce: String) {
        changeOne(nonce) { it.askedAgain(now()) }
        pump()
    }

    fun remove(nonce: String): OutgoingMessage? {
        val gone = messages.firstOrNull { it.nonce == nonce } ?: return null
        uploads.keys.filter { key -> gone.files.any { it.localId == key } }.forEach { uploads.remove(it)?.cancel() }
        change(messages - gone)
        pump()
        return gone
    }

    /** Takes one file off its message. The rest leaves; nothing left, the message goes too. */
    fun removeFile(nonce: String, localId: String) {
        uploads.remove(localId)?.cancel()
        val message = messages.firstOrNull { it.nonce == nonce } ?: return
        val files = message.files.filterNot { it.localId == localId }
        if (files.isEmpty() && message.text.isEmpty()) {
            remove(nonce)
            return
        }
        changeOne(nonce) { it.copy(files = files).askedAgain(now()) }
        pump()
    }

    /** The server wrote it: the message, when it was one of ours. */
    fun written(nonce: String?): OutgoingMessage? = nonce?.let { remove(it) }

    /** Encrypted, and given to the server just now. */
    fun said(nonce: String?) {
        changeOne(nonce ?: return) { it.copy(sealing = false, saidAt = now()) }
        pump()
    }

    /** The encryption, or the server for a moment, could not take it. */
    fun failed(nonce: String?) {
        changeOne(nonce ?: return) { it.failed(now(), random()) }
        pump()
    }

    /** The server refused it: false when it is not one of ours. */
    fun refused(nonce: String?, code: String): Boolean {
        val message = messages.firstOrNull { it.nonce == nonce } ?: return false
        changeOne(message.nonce) {
            when {
                code == "slow" || code == "slow_down" -> it.failed(now(), random())
                code == "e2ee_required" && !it.encrypted -> it.copy(saidAt = null, encrypted = true)
                // It no longer knows the files, or the conversation changed its way since: they go up once more.
                code == "bad" && !it.sentAgain && it.files.any { file -> file.uploaded != null } ->
                    it.copy(saidAt = null, sealing = false, sentAgain = true, files = it.files.map { file -> file.copy(uploaded = null, keys = null, progress = 0f) })
                else -> it.copy(saidAt = null, sealing = false, refusal = code, errorCode = code, state = OutgoingState.FAILED, sealedEnvelope = null)
            }
        }
        pump()
        return true
    }

    /** Ours, and still on its way: a refusal it got over by itself is no failure. */
    fun leavesAgain(nonce: String?): Boolean = messages.any { it.nonce == nonce && it.refusal == null }

    fun renamed(base: String, from: String, to: String) =
        change(messages.map { if (!it.isDm && it.base == base && it.target == from) it.copy(target = to) else it })

    /** Switching servers: encrypted room messages waiting on keys wait cleanly for their server to come back. */
    fun unsealPlace(base: String) {
        if (base.isBlank()) return
        change(messages.map {
            if (!it.isDm && it.base == base && (it.sealing || it.saidAt != null || it.sealedEnvelope != null)) {
                it.copy(sealing = false, saidAt = null, sealedEnvelope = null)
            } else it
        })
    }

    /** Rooms removed or no longer reachable on [base]: keep the user's words, mark them refused (`forbidden`), and stop retrying. */
    fun pruneDeletedChannels(base: String, validChannelIds: Set<String>) {
        if (base.isBlank()) return
        change(messages.map {
            if (!it.isDm && it.base == base && it.target !in validChannelIds && it.refusal == null) {
                it.copy(saidAt = null, sealing = false, refusal = "forbidden", errorCode = "forbidden", state = OutgoingState.FAILED, sealedEnvelope = null)
            } else it
        })
        pump()
    }

    /** The network, the connection or the person is back: nothing waits for its turn any more. */
    fun wake() {
        change(messages.map { if (it.nextTry > 0L) it.copy(nextTry = 0L) else it })
        pump()
    }

    fun file(localId: String): OutgoingFile? = messages.firstNotNullOfOrNull { m -> m.files.firstOrNull { it.localId == localId } }

    fun changeFile(localId: String, transform: (OutgoingFile) -> OutgoingFile) {
        val message = messages.firstOrNull { m -> m.files.any { it.localId == localId } } ?: return
        changeOne(message.nonce) { it.copy(files = it.files.map { file -> if (file.localId == localId) transform(file) else file }) }
    }

    /** Everything that can leave now does, and the next moment something changes by itself is set. */
    fun pump() {
        // What it gives may answer at once, and ask for another turn: after this one.
        if (pumping) { again = true; return }
        pumping = true
        try {
            do { again = false; turn() } while (again)
        } finally {
            pumping = false
        }
    }

    private fun turn() {
        val t = now()
        val offline = host.offline
        val ahead = HashSet<String>()
        var next = Long.MAX_VALUE
        for (nonce in messages.map { it.nonce }) {
            var one = messages.firstOrNull { it.nonce == nonce } ?: continue
            val answerBy = one.saidAt?.plus(SEND_ANSWER_MS)
            if (answerBy != null && !offline) {
                if (t >= answerBy) one = update(one.failed(t, random())) else next = minOf(next, answerBy)
            }
            if (offline) {
                // Its time does not count against us, and it leaves at once when the network is back.
                if (one.troubleSince != null || one.nextTry > 0L) one = update(one.copy(troubleSince = null, tries = 0, nextTry = 0L))
            } else if (!host.reached(one)) {
                // What was said may not have arrived: said again with the next connection.
                if (one.saidAt != null) one = update(one.copy(saidAt = null))
                if (host.expected(one)) { if (one.troubleSince == null) one = update(one.copy(troubleSince = t)) }
                else if (one.troubleSince != null) one = update(one.copy(troubleSince = null))
            } else if (!one.handedOver && one.files.none { it.error != null } && one.mayLeaveAlone(t)) {
                if (t < one.nextTry) next = minOf(next, one.nextTry) else one = advance(one, one.queue in ahead) ?: continue
            }
            val phase = one.phaseAt(t, offline)
            if (phase != one.phase) one = update(one.copy(phase = phase))
            val holds = when (phase) {
                SendPhase.SENDING, SendPhase.OFFLINE -> true
                // Files stuck for more than ten seconds hold nothing.
                SendPhase.OURS -> one.files.isEmpty()
                SendPhase.NOT_SENT, SendPhase.REFUSED -> false
            }
            if (holds && !one.handedOver) ahead += one.queue
            if (phase == SendPhase.SENDING || phase == SendPhase.OURS) one.troubleSince?.let { since ->
                next = minOf(next, since + if (phase == SendPhase.SENDING) SEND_QUIET_MS else SEND_GIVE_UP_MS)
            }
            if (phase != SendPhase.NOT_SENT) next = minOf(next, one.aloneUntil)
        }
        alarm?.cancel()
        if (next != Long.MAX_VALUE) alarm = scope.launch {
            delay((next - now()).coerceAtLeast(1L))
            alarm = null
            pump()
        }
    }

    /** One step for a message whose turn it is: its files, then its words. Null once it is gone. */
    private fun advance(one: OutgoingMessage, waitsItsTurn: Boolean): OutgoingMessage? {
        val missing = one.files.filter { it.uploaded == null }
        if (missing.isNotEmpty()) {
            for (file in missing) if (file.localId !in uploads) {
                val job = scope.launch(start = CoroutineStart.LAZY) {
                    val went = host.upload(one, file)
                    uploads.remove(file.localId)
                    // Several files of one message failing together are one failure.
                    if (!went && this@Outbox.file(file.localId)?.error == null && messages.any { it.nonce == one.nonce && it.nextTry <= now() }) failed(one.nonce) else pump()
                }
                uploads[file.localId] = job
                job.start()
            }
            return messages.firstOrNull { it.nonce == one.nonce }
        }
        if (waitsItsTurn) return one
        return when (host.hand(one)) {
            Handed.SAID -> update(one.copy(saidAt = now()))
            // Encrypted at once, it may be said already.
            Handed.SEALING -> messages.firstOrNull { it.nonce == one.nonce }?.let { if (it.handedOver || it.nextTry > 0L) it else update(it.copy(sealing = true)) }
            Handed.DONE -> {
                change(messages.filterNot { it.nonce == one.nonce })
                null
            }
            Handed.IN_CLEAR -> {
                val again = update(one.copy(encrypted = true, files = one.files.map { if (it.keys == null) it.copy(uploaded = null, progress = 0f) else it }))
                advance(again, waitsItsTurn)
            }
            Handed.NOT_NOW -> update(one.failed(now(), random()))
        }
    }

    /** Those it leaves after: a text alone never waits for a file, as a long video must not hold the conversation. */
    private val OutgoingMessage.queue: String get() = (if (files.isEmpty()) "words:" else "files:") + conversation

    private fun update(message: OutgoingMessage): OutgoingMessage = message.also { changeOne(message.nonce) { message } }

    private fun changeOne(nonce: String, transform: (OutgoingMessage) -> OutgoingMessage) =
        change(messages.map { if (it.nonce == nonce) transform(it) else it })

    private fun change(next: List<OutgoingMessage>) {
        if (next == messages) return
        val before = messages
        messages = next
        host.changed(next)
        if (next.map(::lasting) != before.map(::lasting)) saves.trySend(Unit)
    }

    /** What is worth writing on the phone: not how far a file is, nor the time of the next try. */
    private fun lasting(one: OutgoingMessage) = one.copy(
        phase = SendPhase.SENDING, troubleSince = null, tries = 0, nextTry = 0L, saidAt = null, sealing = false, sentAgain = false, sealedEnvelope = null,
        files = one.files.map { it.copy(step = FileStep.WAITING, progress = 0f, fresh = false) },
    )
}
