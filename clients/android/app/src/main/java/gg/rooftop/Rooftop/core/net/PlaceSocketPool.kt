package gg.rooftop.Rooftop.core.net

import gg.rooftop.Rooftop.core.crypto.DeviceIdentity
import gg.rooftop.Rooftop.core.model.CallRatingReason
import gg.rooftop.Rooftop.core.model.ChannelRead
import gg.rooftop.Rooftop.core.model.FileMeta
import gg.rooftop.Rooftop.core.model.MessagePersona
import gg.rooftop.Rooftop.core.model.UserProfile
import gg.rooftop.Rooftop.core.text.linePingsMe
import gg.rooftop.Rooftop.core.text.myMentionAliases
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject

/** Maximum simultaneous open server sockets held in foreground (view + optional voice + warm pool). */
const val MAX_FOREGROUND_PLACE_CONNECTIONS = 4

internal fun normalizePlaceBaseKey(raw: String): String = raw.trim().trimEnd('/').lowercase()

/** Pure state update keeping a warm server's cached [PlaceEvent.Welcome] live while in the background pool. */
internal fun applyPlaceEventToWelcome(welcome: PlaceEvent.Welcome, evt: PlaceEvent): PlaceEvent.Welcome = when (evt) {
    is PlaceEvent.Info -> welcome.copy(info = evt.info)
    is PlaceEvent.Numbers -> welcome.copy(
        info = welcome.info.copy(online = evt.online, members = evt.members, voice = evt.voice),
    )
    is PlaceEvent.Channels -> welcome.copy(
        channels = evt.channels,
        categories = evt.categories ?: welcome.categories,
    )
    is PlaceEvent.Categories -> welcome.copy(categories = evt.categories)
    is PlaceEvent.Roles -> welcome.copy(roles = evt.roles)
    is PlaceEvent.MemberUpdated -> {
        val nextMembers = if (evt.member.left == true) {
            welcome.members.filterNot { it.id == evt.member.id }
        } else {
            welcome.members.filterNot { it.id == evt.member.id } + evt.member
        }
        welcome.copy(members = nextMembers)
    }
    is PlaceEvent.Caps -> welcome.copy(caps = evt.caps)
    is PlaceEvent.InviteChanged -> welcome.copy(invite = evt.invite)
    is PlaceEvent.WatchUpdated -> welcome.copy(
        channels = welcome.channels.map { ch -> if (ch.id == evt.channel) ch.copy(watch = evt.watch) else ch },
    )
    is PlaceEvent.RadioUpdated -> welcome.copy(
        channels = welcome.channels.map { ch -> if (ch.id == evt.channel) ch.copy(radio = evt.radio) else ch },
    )
    else -> welcome
}

/**
 * Pure bounded LRU container tracking active + warm server sockets (oldest first, MRU last).
 * Separated from OkHttp/coroutines so eviction, promotion, and background hygiene can be unit-tested directly.
 */
internal class BoundedSocketLru<T>(
    val maxConnections: Int = MAX_FOREGROUND_PLACE_CONNECTIONS,
) {
    private val entries = LinkedHashMap<String, T>(maxConnections + 2, 0.75f, true)
    var activeKey: String? = null
        private set

    fun active(): T? = activeKey?.let { entries[it] }

    fun get(key: String): T? = entries[key]

    fun contains(key: String): Boolean = entries.containsKey(key)

    fun size(): Int = entries.size

    fun allValues(): List<T> = entries.values.toList()

    /** Promotes an existing key to active MRU position; returns its value if present. */
    fun promote(key: String): T? {
        val found = entries[key] ?: return null
        activeKey = key
        return found
    }

    /** Inserts or replaces [key] as the active MRU slot and returns any evicted entries beyond capacity. */
    fun putActive(key: String, value: T, externalSlots: Int = 0): List<T> {
        val evicted = mutableListOf<T>()
        entries.remove(key)?.let { evicted.add(it) }
        entries[key] = value
        activeKey = key
        evicted.addAll(trim(externalSlots))
        return evicted
    }

    /** Evicts oldest non-active entries until `size + externalSlots <= maxConnections`. */
    fun trim(externalSlots: Int = 0): List<T> {
        val cap = (maxConnections - externalSlots).coerceAtLeast(1)
        val evicted = mutableListOf<T>()
        val it = entries.entries.iterator()
        while (entries.size > cap && it.hasNext()) {
            val (k, v) = it.next()
            if (k == activeKey) continue
            it.remove()
            evicted.add(v)
        }
        return evicted
    }

    /** Removes a single key (returns removed value if any). Clears [activeKey] if it matched. */
    fun remove(key: String): T? {
        if (activeKey == key) activeKey = null
        return entries.remove(key)
    }

    /** Closes and removes all non-active warm entries (used when entering mobile background). */
    fun removeAllWarm(): List<T> {
        val removed = mutableListOf<T>()
        val it = entries.entries.iterator()
        while (it.hasNext()) {
            val (k, v) = it.next()
            if (k == activeKey) continue
            it.remove()
            removed.add(v)
        }
        return removed
    }

    /** Removes and returns all entries (sign-out / shutdown). */
    fun clear(): List<T> {
        val all = entries.values.toList()
        entries.clear()
        activeKey = null
        return all
    }
}

/**
 * Foreground multi-server connection pool keeping up to [MAX_FOREGROUND_PLACE_CONNECTIONS] recent servers
 * connected simultaneously so switching between recent servers is instant with zero reconnect cycle.
 * Idle warm sockets are closed immediately when Android moves to the background (FCM push takes over).
 */
class PlaceSocketPool(
    private val http: RooftopHttp,
    private val identity: DeviceIdentity,
    private val scope: CoroutineScope,
    private val maxConnections: Int = MAX_FOREGROUND_PLACE_CONNECTIONS,
    private val hasExternalVoiceSocket: () -> Boolean = { false },
    private val myProfiles: () -> List<UserProfile> = { emptyList() },
    private val myAccountName: () -> String? = { null },
) {
    private class Slot(
        val key: String,
        val serverBase: String,
        val socket: PlaceSocket,
    ) {
        var eventJob: Job? = null
        var connectedJob: Job? = null
        @Volatile var lastWelcome: PlaceEvent.Welcome? = null
        val lastReads = LinkedHashMap<String, ChannelRead>()
        @Volatile var refused: Boolean = false

        fun dispose() {
            eventJob?.cancel()
            connectedJob?.cancel()
            socket.disconnect()
        }
    }

    private val lock = Any()
    private val lru = BoundedSocketLru<Slot>(maxConnections)
    @Volatile
    private var backgroundParked: Boolean = false

    val isBackgroundParked: Boolean
        get() = backgroundParked

    private val _events = MutableSharedFlow<PlaceEvent>(extraBufferCapacity = 256)
    val events: SharedFlow<PlaceEvent> = _events

    private val _connectedBase = MutableStateFlow<String?>(null)
    val connectedBase: StateFlow<String?> = _connectedBase

    val lastSentOp: String
        get() = synchronized(lock) { lru.active()?.socket?.lastSentOp.orEmpty() }

    /** True when [serverBase] already has a live, welcomed socket in the foreground pool. */
    fun isWarmConnected(serverBase: String): Boolean {
        val key = normalizePlaceBaseKey(serverBase)
        if (key.isEmpty()) return false
        synchronized(lock) {
            val slot = lru.get(key) ?: return false
            return !slot.refused && slot.lastWelcome != null && slot.socket.connectedBase.value != null
        }
    }

    /** Cached channel read/unread counters held by the pooled socket for [serverBase]. */
    fun cachedReadsFor(serverBase: String): Map<String, ChannelRead> {
        val key = normalizePlaceBaseKey(serverBase)
        if (key.isEmpty()) return emptyMap()
        return synchronized(lock) {
            lru.get(key)?.lastReads?.toMap() ?: emptyMap()
        }
    }

    /** Trims oldest warm slots before opening an external voice socket so total open sockets never exceed [maxConnections]. */
    fun trimForExternalVoice() {
        val evicted = synchronized(lock) {
            val external = if (hasExternalVoiceSocket()) 1 else 0
            lru.trim(externalSlots = external)
        }
        evicted.forEach { it.dispose() }
    }

    fun connect(
        serverBase: String,
        displayName: String,
        invite: String? = null,
        password: String? = null,
        admin: String? = null,
        audienceOverride: String? = null,
        useAccountPass: Boolean = true,
        accountCookie: String? = null,
        rejoin: Boolean = false,
        forceReconnect: Boolean = false,
    ) {
        val cleanBase = serverBase.trim().trimEnd('/')
        val key = normalizePlaceBaseKey(cleanBase)
        if (key.isEmpty()) return
        val effectiveForce = forceReconnect || rejoin

        var replayWelcome: PlaceEvent.Welcome? = null
        var replayReads: List<ChannelRead> = emptyList()
        var evicted = mutableListOf<Slot>()
        var newSlot: Slot? = null
        var parkedOutgoing: Slot? = null
        var promotedSlot: Slot? = null
        var nudgePromoted = false

        synchronized(lock) {
            backgroundParked = false
            val prevActive = lru.active()
            val external = if (hasExternalVoiceSocket()) 1 else 0

            if (!effectiveForce) {
                val existing = lru.get(key)
                if (existing != null && !existing.refused && (existing.socket.connectedBase.value != null || existing.socket.hasActiveLoop())) {
                    if (prevActive != null && prevActive !== existing) {
                        if (prevActive.refused) {
                            lru.remove(prevActive.key)?.let { evicted.add(it) }
                        } else {
                            parkedOutgoing = prevActive
                        }
                    }
                    lru.promote(key)
                    evicted.addAll(lru.trim(externalSlots = external))
                    if (parkedOutgoing != null && evicted.any { it === parkedOutgoing }) {
                        parkedOutgoing = null
                    }
                    promotedSlot = existing
                    val liveBase = existing.socket.connectedBase.value
                    _connectedBase.value = liveBase
                    if (liveBase != null && existing.lastWelcome != null) {
                        replayWelcome = existing.lastWelcome
                        replayReads = existing.lastReads.values.toList()
                    } else if (liveBase == null) {
                        nudgePromoted = true
                    }
                    return@synchronized
                }
            }

            if (prevActive != null && prevActive.key != key) {
                if (prevActive.refused) {
                    lru.remove(prevActive.key)?.let { evicted.add(it) }
                } else {
                    parkedOutgoing = prevActive
                }
            }
            val socket = PlaceSocket(http, identity, scope)
            val slot = Slot(key = key, serverBase = cleanBase, socket = socket)
            evicted.addAll(lru.putActive(key, slot, externalSlots = external))
            if (parkedOutgoing != null && evicted.any { it === parkedOutgoing }) {
                parkedOutgoing = null
            }
            _connectedBase.value = null
            newSlot = slot
        }

        evicted.forEach { it.dispose() }
        parkedOutgoing?.socket?.setViewing(false)
        promotedSlot?.socket?.setViewing(true)
        if (nudgePromoted) {
            promotedSlot?.socket?.onForegroundResume()
        }

        val welcomeToReplay = replayWelcome
        if (welcomeToReplay != null) {
            _events.tryEmit(welcomeToReplay)
            if (replayReads.isNotEmpty()) {
                _events.tryEmit(PlaceEvent.Reads(cleanBase, replayReads))
            }
            return
        }
        if (promotedSlot != null) {
            return
        }

        val slot = newSlot ?: return
        attachCollectors(slot)
        slot.socket.connect(
            serverBase = cleanBase,
            displayName = displayName,
            invite = invite,
            password = password,
            admin = admin,
            audienceOverride = audienceOverride,
            useAccountPass = useAccountPass,
            accountCookie = accountCookie,
            rejoin = rejoin,
        )
    }

    private fun attachCollectors(slot: Slot) {
        slot.connectedJob = scope.launch {
            slot.socket.connectedBase.collect { base ->
                synchronized(lock) {
                    if (lru.active() === slot) {
                        _connectedBase.value = base
                    }
                }
            }
        }
        slot.eventJob = scope.launch {
            slot.socket.events.collect { evt ->
                var evictOnRefusal = false
                synchronized(lock) {
                    when (evt) {
                        is PlaceEvent.Welcome -> {
                            slot.refused = false
                            slot.lastWelcome = evt
                        }
                        is PlaceEvent.Reads -> {
                            slot.lastReads.clear()
                            for (r in evt.reads) slot.lastReads[r.channel] = r
                        }
                        is PlaceEvent.ReadUpdated -> {
                            slot.lastReads[evt.read.channel] = evt.read
                        }
                        is PlaceEvent.MessageReceived -> {
                            val welcome = slot.lastWelcome
                            val me = welcome?.me
                            if (me != null && evt.message.author != me && evt.message.countsUnread) {
                                val meMember = welcome.members.firstOrNull { it.id == me }
                                val otherNames = welcome.members.filter { it.id != me }.map { it.name }
                                val aliases = myMentionAliases(
                                    memberName = meMember?.name,
                                    accountName = myAccountName(),
                                    profiles = myProfiles(),
                                    otherMemberNames = otherNames,
                                )
                                val knownNames = welcome.members.map { it.name }
                                val mentioned = linePingsMe(
                                    text = evt.message.text,
                                    replyAuthorId = evt.message.reply?.author,
                                    replyGone = evt.message.reply?.gone == true,
                                    quiet = evt.message.quiet,
                                    meId = me,
                                    myAliases = aliases,
                                    knownNames = knownNames,
                                    allowBroad = !welcome.info.open,
                                )
                                val prev = slot.lastReads[evt.message.channel] ?: ChannelRead(evt.message.channel)
                                slot.lastReads[evt.message.channel] = prev.copy(
                                    unread = prev.unread + 1,
                                    tagged = prev.tagged + if (mentioned) 1 else 0,
                                )
                            }
                        }
                        is PlaceEvent.Refused -> {
                            slot.refused = true
                            if (lru.active() !== slot && lru.get(slot.key) === slot) {
                                lru.remove(slot.key)
                                evictOnRefusal = true
                            }
                        }
                        else -> {
                            slot.lastWelcome?.let { cur ->
                                val updated = applyPlaceEventToWelcome(cur, evt)
                                if (updated !== cur) slot.lastWelcome = updated
                            }
                        }
                    }
                }
                _events.tryEmit(evt)
                if (evictOnRefusal) {
                    slot.dispose()
                }
            }
        }
    }

    /** Evicts and closes any pooled socket for [serverBase] (server leave, delete, remove). */
    fun evict(serverBase: String) {
        val key = normalizePlaceBaseKey(serverBase)
        if (key.isEmpty()) return
        val removed = synchronized(lock) {
            val wasActive = lru.activeKey == key
            val slot = lru.remove(key)
            if (wasActive) _connectedBase.value = null
            slot
        }
        removed?.dispose()
    }

    /** Immediately closes all idle warm sockets when Android moves to the background (FCM handles push). */
    fun closeWarmSocketsForBackground() {
        val warm = synchronized(lock) { lru.removeAllWarm() }
        warm.forEach { it.dispose() }
    }

    /** Parks the active socket (and closes any remaining warm sockets) after the background grace timer. */
    fun parkForBackground() {
        val (warm, active) = synchronized(lock) {
            backgroundParked = true
            val w = lru.removeAllWarm()
            val a = lru.active()
            _connectedBase.value = null
            w to a
        }
        warm.forEach { it.dispose() }
        active?.socket?.parkForBackground()
    }

    /**
     * Wakes the active server socket and probes every open warm socket on returning to foreground.
     * When `fromForeground == false` (background network callback), ignores calls while [backgroundParked] is set.
     */
    fun onForegroundResume(fromForeground: Boolean = true) {
        val all = synchronized(lock) {
            if (!fromForeground && backgroundParked) return
            if (fromForeground) backgroundParked = false
            lru.allValues()
        }
        all.forEach { it.socket.onForegroundResume() }
    }

    fun disconnect() {
        val all = synchronized(lock) {
            backgroundParked = false
            _connectedBase.value = null
            lru.clear()
        }
        all.forEach { it.dispose() }
    }

    private fun activeSocket(): PlaceSocket? = synchronized(lock) { lru.active()?.socket }

    fun send(payload: JsonObject): Boolean = activeSocket()?.send(payload) ?: false

    fun requestHistory(channelId: String, before: Long? = null, after: Long? = null, around: Long? = null): Boolean =
        activeSocket()?.requestHistory(channelId, before, after, around) ?: false

    fun assignRoles(memberId: String, roleIds: List<String>): Boolean =
        activeSocket()?.assignRoles(memberId, roleIds) ?: false

    fun say(
        channelId: String,
        text: String,
        files: List<String> = emptyList(),
        replyId: Long? = null,
        nonce: String? = null,
        persona: MessagePersona? = null,
        fileMeta: Map<String, FileMeta> = emptyMap(),
    ): Boolean = activeSocket()?.say(channelId, text, files, replyId, nonce, persona, fileMeta) ?: false

    fun sayEncrypted(
        channelId: String,
        envelope: JsonObject,
        files: List<String> = emptyList(),
        replyId: Long? = null,
        nonce: String? = null,
    ): Boolean = activeSocket()?.sayEncrypted(channelId, envelope, files, replyId, nonce) ?: false

    fun editMessage(channelId: String, messageId: Long, text: String): Boolean =
        activeSocket()?.editMessage(channelId, messageId, text) ?: false

    fun editEncryptedMessage(messageId: Long, envelope: JsonObject): Boolean =
        activeSocket()?.editEncryptedMessage(messageId, envelope) ?: false

    fun sendE2ee(op: JsonObject): Boolean = activeSocket()?.sendE2ee(op) ?: false

    fun deleteMessage(messageId: Long): Boolean = activeSocket()?.deleteMessage(messageId) ?: false

    fun react(messageId: Long, emoji: String): Boolean = activeSocket()?.react(messageId, emoji) ?: false

    fun setAvatar(fileId: String?): Boolean = activeSocket()?.setAvatar(fileId) ?: false

    fun sendTyping(channelId: String): Boolean = activeSocket()?.sendTyping(channelId) ?: false

    fun markRead(channelId: String, upTo: Long): Boolean = activeSocket()?.markRead(channelId, upTo) ?: false

    fun markAllRead(): Boolean = activeSocket()?.markAllRead() ?: false

    fun unlockRoom(channelId: String, key: String): Boolean = activeSocket()?.unlockRoom(channelId, key) ?: false

    fun fetchPins(channelId: String): Boolean = activeSocket()?.fetchPins(channelId) ?: false

    fun pinMessage(channelId: String, messageId: Long): Boolean = activeSocket()?.pinMessage(channelId, messageId) ?: false

    fun unpinMessage(channelId: String, messageId: Long): Boolean = activeSocket()?.unpinMessage(channelId, messageId) ?: false

    fun search(query: String): Boolean = activeSocket()?.search(query) ?: false

    fun reportMessage(
        why: String,
        channelId: String?,
        nonce: String,
        messageId: Long? = null,
        memberId: String? = null,
        detail: String? = null,
    ): Boolean = activeSocket()?.reportMessage(why, channelId, nonce, messageId, memberId, detail) ?: false

    private fun socketForBase(serverBase: String): PlaceSocket? {
        val key = normalizePlaceBaseKey(serverBase)
        if (key.isEmpty()) return activeSocket()
        return synchronized(lock) { lru.get(key)?.socket ?: lru.active()?.socket }
    }

    fun sendRate(
        ask: String,
        score: Int,
        reasons: Collection<CallRatingReason> = emptyList(),
        text: String = "",
        serverBase: String = "",
    ): Boolean = socketForBase(serverBase)?.sendRate(ask, score, reasons, text) ?: false

    fun sendRateSkip(ask: String, serverBase: String = ""): Boolean =
        socketForBase(serverBase)?.sendRateSkip(ask) ?: false
}
