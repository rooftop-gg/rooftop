package gg.rooftop.Rooftop.ui

import android.app.Application
import android.content.ClipboardManager
import android.content.ClipData
import android.content.ContentResolver
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.Looper
import android.os.SystemClock
import android.provider.OpenableColumns
import android.util.Base64
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import gg.rooftop.Rooftop.core.model.AroundAsked
import gg.rooftop.Rooftop.core.model.ParsedServerInvite
import gg.rooftop.Rooftop.core.model.RoomAsked
import gg.rooftop.Rooftop.core.model.RoomShown
import gg.rooftop.Rooftop.core.model.RoomStep
import gg.rooftop.Rooftop.core.model.CallAsked
import gg.rooftop.Rooftop.core.model.CallRatingReason
import gg.rooftop.Rooftop.core.model.PendingCallRating
import gg.rooftop.Rooftop.core.model.VoiceAsked
import gg.rooftop.Rooftop.core.model.know
import gg.rooftop.Rooftop.core.model.nameOf
import gg.rooftop.Rooftop.core.model.stepTo
import gg.rooftop.Rooftop.core.net.NetworkWatch
import gg.rooftop.Rooftop.core.net.UploadRefusal
import gg.rooftop.Rooftop.core.net.uploadRefusal
import gg.rooftop.Rooftop.ui.i18n.UiStrings
import gg.rooftop.Rooftop.ui.i18n.accountStringsFor
import gg.rooftop.Rooftop.ui.i18n.goodbyeWordsFor
import gg.rooftop.Rooftop.ui.i18n.rateWordsFor
import gg.rooftop.Rooftop.BuildConfig
import gg.rooftop.Rooftop.DirectShareShortcuts
import gg.rooftop.Rooftop.PushPlugin
import gg.rooftop.Rooftop.PushService
import gg.rooftop.Rooftop.RooftopVoiceWidgetProvider
import gg.rooftop.Rooftop.core.crypto.DeviceIdentity
import gg.rooftop.Rooftop.core.crypto.E2eeAttachmentDescriptorDto
import gg.rooftop.Rooftop.core.crypto.E2eeEngineHandle
import gg.rooftop.Rooftop.core.crypto.openPlaceE2eeWithKeyFallback
import gg.rooftop.Rooftop.core.crypto.E2eeStatusDto
import gg.rooftop.Rooftop.core.crypto.E2eeStepOutcomeDto
import gg.rooftop.Rooftop.core.crypto.E2EE_FILES
import gg.rooftop.Rooftop.core.crypto.NativeE2eeEngine
import gg.rooftop.Rooftop.core.crypto.sealedWith
import gg.rooftop.Rooftop.core.crypto.wipeE2eeFiles
import gg.rooftop.Rooftop.core.model.CutBy
import gg.rooftop.Rooftop.core.model.DraftStayed
import gg.rooftop.Rooftop.core.model.DraftStay
import gg.rooftop.Rooftop.core.model.DraftPlace
import gg.rooftop.Rooftop.core.model.MESSAGE_MAX_LEN
import gg.rooftop.Rooftop.core.model.TranslateRefused
import gg.rooftop.Rooftop.core.model.TranslateRefusal
import gg.rooftop.Rooftop.core.model.draftAnswer
import gg.rooftop.Rooftop.core.model.DraftAnswer
import gg.rooftop.Rooftop.core.model.DM_SEARCH_MAX
import gg.rooftop.Rooftop.core.model.channelSearchQuery
import gg.rooftop.Rooftop.core.model.AskedSearch
import gg.rooftop.Rooftop.core.model.Mutuals
import gg.rooftop.Rooftop.core.model.WhereInfo
import gg.rooftop.Rooftop.core.model.VOICE_WAIT_MS
import gg.rooftop.Rooftop.core.model.VoiceWait
import gg.rooftop.Rooftop.core.model.mutedOnArrival
import gg.rooftop.Rooftop.core.model.AccountDevice
import gg.rooftop.Rooftop.core.model.AccountInfo
import gg.rooftop.Rooftop.core.model.AccountPrefs
import gg.rooftop.Rooftop.core.model.fontScaleToPx
import gg.rooftop.Rooftop.core.model.fontSizePxToScale
import gg.rooftop.Rooftop.core.model.isTrustedRooftopHost
import gg.rooftop.Rooftop.core.model.isValidSpaceSlug
import gg.rooftop.Rooftop.core.model.spaceSlugFromAddress
import gg.rooftop.Rooftop.core.model.CatchupChannelItem
import gg.rooftop.Rooftop.core.model.CatchupServerSummary
import gg.rooftop.Rooftop.core.model.Category
import gg.rooftop.Rooftop.core.model.Channel
import gg.rooftop.Rooftop.core.model.ChannelRead
import gg.rooftop.Rooftop.core.model.ChatMessage
import gg.rooftop.Rooftop.core.model.DirectNote
import gg.rooftop.Rooftop.core.model.DmPref
import gg.rooftop.Rooftop.core.model.DmRequest
import gg.rooftop.Rooftop.core.model.FileRef
import gg.rooftop.Rooftop.core.model.FrontInfo
import gg.rooftop.Rooftop.core.model.GifItem
import gg.rooftop.Rooftop.core.model.Goodbye
import gg.rooftop.Rooftop.core.model.GoodbyeAnswer
import gg.rooftop.Rooftop.core.model.Group
import gg.rooftop.Rooftop.core.model.HostingAuthMethods
import gg.rooftop.Rooftop.core.model.HostingSmtpSaveRequest
import gg.rooftop.Rooftop.core.model.HostingSnapshot
import gg.rooftop.Rooftop.core.model.InCall
import gg.rooftop.Rooftop.core.model.InventorySnapshot
import gg.rooftop.Rooftop.core.model.LastNotePreview
import gg.rooftop.Rooftop.core.model.LootCrate
import gg.rooftop.Rooftop.core.model.Member
import gg.rooftop.Rooftop.core.model.MessagePersona
import gg.rooftop.Rooftop.core.model.FileDestination
import gg.rooftop.Rooftop.core.model.FileStep
import gg.rooftop.Rooftop.core.model.Outbox
import gg.rooftop.Rooftop.core.model.OutgoingFile
import gg.rooftop.Rooftop.core.model.OutgoingMessage
import gg.rooftop.Rooftop.core.model.OutgoingState
import gg.rooftop.Rooftop.core.model.SEND_ALONE_MS
import gg.rooftop.Rooftop.core.model.reconcileForAccount
import gg.rooftop.Rooftop.core.model.shouldTransmitReadySend
import gg.rooftop.Rooftop.core.model.shownFor
import gg.rooftop.Rooftop.core.storage.OutboxStore
import gg.rooftop.Rooftop.core.storage.FeedbackQueue
import gg.rooftop.Rooftop.core.storage.PendingFeedback
import gg.rooftop.Rooftop.core.storage.retryFeedback
import gg.rooftop.Rooftop.core.storage.feedbackRetryMs
import gg.rooftop.Rooftop.core.model.Person
import gg.rooftop.Rooftop.core.model.LinkPreview
import gg.rooftop.Rooftop.core.model.LinkPreviews
import gg.rooftop.Rooftop.core.model.PlaceCapabilities
import gg.rooftop.Rooftop.core.model.PresenceStatus
import gg.rooftop.Rooftop.core.model.PublicPlace
import gg.rooftop.Rooftop.core.model.ReleaseNoteEntry
import gg.rooftop.Rooftop.core.model.ReportAnswer
import gg.rooftop.Rooftop.core.model.ReportWait
import gg.rooftop.Rooftop.core.model.Role
import gg.rooftop.Rooftop.core.model.RoomNotify
import gg.rooftop.Rooftop.core.model.RoomPref
import gg.rooftop.Rooftop.core.model.modeAt
import gg.rooftop.Rooftop.core.model.roomPrefSet
import gg.rooftop.Rooftop.core.model.ServerAnswer
import gg.rooftop.Rooftop.core.model.ServerChange
import gg.rooftop.Rooftop.core.model.ServerChangeWait
import gg.rooftop.Rooftop.core.model.ServerInfo
import gg.rooftop.Rooftop.core.model.ServerShown
import gg.rooftop.Rooftop.core.model.SendRoute
import gg.rooftop.Rooftop.core.model.SpaceEntry
import gg.rooftop.Rooftop.core.model.SpaceRailItem
import gg.rooftop.Rooftop.ui.i18n.said
import gg.rooftop.Rooftop.ui.i18n.whyNoVoice
import gg.rooftop.Rooftop.ui.i18n.why
import gg.rooftop.Rooftop.ui.i18n.addServerWordsFor
import gg.rooftop.Rooftop.ui.i18n.dmWordsFor
import gg.rooftop.Rooftop.ui.i18n.wizzBy
import gg.rooftop.Rooftop.ui.i18n.homeWordsFor
import gg.rooftop.Rooftop.core.model.serversOneIsIn
import gg.rooftop.Rooftop.core.model.roomLink
import gg.rooftop.Rooftop.core.model.quickVoiceRoomName
import gg.rooftop.Rooftop.core.model.ownedServerToReuse
import gg.rooftop.Rooftop.core.model.roomToReuse
import gg.rooftop.Rooftop.core.model.slugAt
import gg.rooftop.Rooftop.core.model.madeAnyway
import gg.rooftop.Rooftop.core.model.firstVoiceRoom
import gg.rooftop.Rooftop.core.model.createRefusal
import gg.rooftop.Rooftop.core.model.buildServerInviteUrl
import gg.rooftop.Rooftop.core.model.OFFICIAL_SLUG
import gg.rooftop.Rooftop.core.model.SUPPORT_BOT_ID
import gg.rooftop.Rooftop.core.media.VideoFitter
import gg.rooftop.Rooftop.core.model.UPLOAD_MAX_BYTES
import gg.rooftop.Rooftop.core.model.UPLOAD_MULTIPART_THRESHOLD
import gg.rooftop.Rooftop.core.model.UPLOAD_STANDARD_MAX_BYTES
import gg.rooftop.Rooftop.core.model.FILES_MAX
import gg.rooftop.Rooftop.core.model.FILE_ALT_MAX
import gg.rooftop.Rooftop.core.model.SendPlace
import gg.rooftop.Rooftop.core.model.SpaceChannelPool
import gg.rooftop.Rooftop.ui.i18n.smallWordsFor
import gg.rooftop.Rooftop.core.model.PHONE_ONLY_PHOTOS
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonPrimitive
import gg.rooftop.Rooftop.core.model.UserProfile
import gg.rooftop.Rooftop.core.model.VoiceRefusal
import gg.rooftop.Rooftop.core.model.VoiceState
import gg.rooftop.Rooftop.core.model.doorRefusal
import gg.rooftop.Rooftop.core.model.homeVoiceRefusal
import gg.rooftop.Rooftop.core.model.normalizeAmbianceId
import gg.rooftop.Rooftop.core.model.PendingSelfHost
import gg.rooftop.Rooftop.core.model.SelfHostAuthMethods
import gg.rooftop.Rooftop.core.model.SelfHostAuthMode
import gg.rooftop.Rooftop.core.model.SelfHostTyped
import gg.rooftop.Rooftop.core.net.SelfHostSession
import gg.rooftop.Rooftop.ui.i18n.selfHostWordsFor
import gg.rooftop.Rooftop.core.model.WaitingLink
import gg.rooftop.Rooftop.core.model.SavedCustomServer
import gg.rooftop.Rooftop.core.model.canonicalCustomServerUrl
import gg.rooftop.Rooftop.core.model.customServerHost
import gg.rooftop.Rooftop.core.model.isCustomSpaceSlug
import gg.rooftop.Rooftop.core.model.normalizeCustomServers
import gg.rooftop.Rooftop.core.model.parseInviteLinkOrCode
import gg.rooftop.Rooftop.core.model.parseSelfHostUrl
import gg.rooftop.Rooftop.core.model.pinsAfter
import gg.rooftop.Rooftop.core.model.placeVoiceRefusal
import gg.rooftop.Rooftop.core.model.isOurRoomCall
import gg.rooftop.Rooftop.core.model.TRANSLATE_AT_ONCE
import gg.rooftop.Rooftop.core.model.TRANSLATE_MAX_CHARS
import gg.rooftop.Rooftop.core.model.ToTranslate
import gg.rooftop.Rooftop.core.model.autoTranslateKey
import gg.rooftop.Rooftop.core.model.mayLeaveInClear
import gg.rooftop.Rooftop.core.model.messageKeyOf
import gg.rooftop.Rooftop.core.model.toTranslateAmong
import gg.rooftop.Rooftop.core.model.translateTargetOf
import gg.rooftop.Rooftop.core.model.previewTarget
import gg.rooftop.Rooftop.core.model.isAway
import gg.rooftop.Rooftop.core.model.roomRadioUrl
import gg.rooftop.Rooftop.core.model.sendRoute
import gg.rooftop.Rooftop.core.model.tooLongToSend
import gg.rooftop.Rooftop.core.model.isLocalTestAddress
import gg.rooftop.Rooftop.core.model.rulesReadKey
import gg.rooftop.Rooftop.core.model.rulesStamp
import gg.rooftop.Rooftop.core.text.ChatStyle
import gg.rooftop.Rooftop.core.text.ChatStyleView
import gg.rooftop.Rooftop.core.text.RooftopChatStyleEngine
import gg.rooftop.Rooftop.core.net.AndroidErrorReporter
import gg.rooftop.Rooftop.core.net.HomeEvent
import gg.rooftop.Rooftop.core.net.HomeSocket
import gg.rooftop.Rooftop.core.net.KeptSpaceLayout
import gg.rooftop.Rooftop.core.net.PlaceEvent
import gg.rooftop.Rooftop.core.net.PlaceSocket
import gg.rooftop.Rooftop.core.net.PlaceSocketPool
import gg.rooftop.Rooftop.core.net.PushRoute
import gg.rooftop.Rooftop.core.net.PushRouteParser
import gg.rooftop.Rooftop.core.net.RooftopHttp
import gg.rooftop.Rooftop.core.net.SpaceLayoutSync
import gg.rooftop.Rooftop.core.storage.AppPrefs
import gg.rooftop.Rooftop.core.storage.CachedDmsSnapshot
import gg.rooftop.Rooftop.core.storage.CachedHomeSnapshot
import gg.rooftop.Rooftop.core.storage.CachedSpaceSnapshot
import gg.rooftop.Rooftop.core.storage.LegacyShell
import gg.rooftop.Rooftop.core.storage.LegacyShellState
import gg.rooftop.Rooftop.core.storage.LocalDiskCache
import gg.rooftop.Rooftop.core.storage.MessageOutboxStore
import gg.rooftop.Rooftop.core.storage.mergeChannelHistory
import gg.rooftop.Rooftop.core.storage.mergeDmNotes
import gg.rooftop.Rooftop.core.storage.deltaSyncCursor
import gg.rooftop.Rooftop.core.storage.shouldUseDeltaSync
import gg.rooftop.Rooftop.ui.i18n.ktAlert
import gg.rooftop.Rooftop.ui.i18n.personWordsFor
import gg.rooftop.Rooftop.ui.i18n.roomWordsFor
import gg.rooftop.Rooftop.ui.i18n.serverWordsFor
import gg.rooftop.Rooftop.ui.components.JustSent
import gg.rooftop.Rooftop.ui.i18n.signInWordsFor
import gg.rooftop.Rooftop.ui.i18n.stringsFor
import gg.rooftop.Rooftop.ui.i18n.voiceRefusal
import gg.rooftop.Rooftop.voice.HeardVoice
import gg.rooftop.Rooftop.voice.CameraQuality
import gg.rooftop.Rooftop.voice.LiveKitVoiceEngine
import gg.rooftop.Rooftop.voice.VoiceChoices
import gg.rooftop.Rooftop.voice.VoiceChoicesKept
import gg.rooftop.Rooftop.voice.VoiceHearing
import gg.rooftop.Rooftop.voice.VoiceSeat
import gg.rooftop.Rooftop.voice.arrives
import gg.rooftop.Rooftop.voice.RoomRadioPlayer
import gg.rooftop.Rooftop.voice.LiveVoiceState
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.yield
import java.io.ByteArrayOutputStream
import java.io.IOException
import gg.rooftop.Rooftop.ui.viewer.ViewerFiles
import gg.rooftop.Rooftop.ui.viewer.ViewerItem
import java.io.File
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicLong
import gg.rooftop.Rooftop.core.watch.WatchOp
import gg.rooftop.Rooftop.ui.i18n.WatchWords
import gg.rooftop.Rooftop.ui.i18n.watchWordsFor
import gg.rooftop.Rooftop.ui.i18n.voiceBarWordsFor
import gg.rooftop.Rooftop.ui.watch.WatchTogether

/** A web shell whose storage cannot be read is asked at three launches, then left alone. */
private const val MAX_LEGACY_SHELL_READS = 3

private const val MAX_MEMORY_SPACES = 10
private const val HOME_REFRESH_MIN_AGE_MS = 15_000L
private const val CACHE_SAVE_DEBOUNCE_MS = 600L
private const val DRAFTS_SAVE_DEBOUNCE_MS = 300L

internal const val MAX_SAFE_READ_ID = 9_007_199_254_740_991L

/** What rings now, room by room. What is said of a voice room holds for its text, as on the server. */
internal fun activeRoomNotifyPrefs(
    prefs: Collection<RoomPref>,
    channels: List<Channel> = emptyList(),
    nowMs: Long = System.currentTimeMillis(),
): Map<String, String> {
    if (prefs.isEmpty()) return emptyMap()
    val out = HashMap<String, String>(prefs.size)
    for (p in prefs) {
        if (p.room.isBlank()) continue
        val cutOver = p.until != null && p.until <= nowMs
        if (cutOver && p.back == null) continue
        out[p.room] = p.modeAt(nowMs).wire
    }
    for (room in channels) {
        val text = room.textId
        if (room.kind == "voice" && !text.isNullOrBlank()) out[room.id]?.let { out[text] = it }
    }
    return out
}

internal const val WIZZ_COOLDOWN_MS = 10_000L

/** What the server answers to a key that does not open its room: refused, or no such room. */
private val ROOM_REFUSALS = setOf("private_room", "banned_room", "no_guests", "bad")

/** Why nobody can be shaken now. [OTHER] is not worth a word: the room says it, or it is on its way. */
enum class WizzBlock { OFFLINE, BUSY, RESTING, LISTEN_ONLY, OTHER }

/**
 * What keeps a DM/group wizz from leaving, null when nothing does, as `server/home/say.ts`:
 * connected, not Support Bot, not on 10 s cooldown, and recipient(s) reachable (online and not Busy).
 */
internal fun dmWizzBlock(
    targetId: String,
    homeConnected: Boolean,
    friends: List<Person>,
    groups: List<Group>,
    cooldownUntilMs: Long?,
    nowMs: Long = System.currentTimeMillis(),
): WizzBlock? {
    if (targetId.isBlank() || targetId == "support") return WizzBlock.OTHER
    if (!homeConnected) return WizzBlock.OFFLINE
    if (cooldownUntilMs != null && cooldownUntilMs > nowMs) return WizzBlock.RESTING
    fun blocked(one: Person) = when {
        !one.online -> WizzBlock.OFFLINE
        one.status == "busy" -> WizzBlock.BUSY
        else -> null
    }
    if (targetId.startsWith("g:")) {
        val others = groups.firstOrNull { it.id == targetId }?.people.orEmpty().filter { it.id.isNotBlank() }
        if (others.isEmpty()) return null
        // Someone who is not a friend may be there: only the server knows.
        val each = others.map { member -> friends.firstOrNull { it.id == member.id }?.let(::blocked) }
        return if (null in each) null else if (WizzBlock.BUSY in each) WizzBlock.BUSY else WizzBlock.OFFLINE
    }
    val friend = friends.firstOrNull { it.id == targetId } ?: return WizzBlock.OTHER
    return if (friend.official) WizzBlock.OTHER else blocked(friend)
}

/**
 * The same in a call, as `server/place/messages/voice.ts`: seated in a live voice room (never AFK or mic-locked), has speak
 * permission, not mod-silenced, not paused in that room, and not within the 10 s per-room cooldown.
 */
internal fun voiceWizzBlock(
    voice: LiveVoiceState,
    voiceWaiting: Boolean,
    voiceOffline: Boolean,
    activeSpace: ActiveSpaceState,
    homeConnected: Boolean,
    friends: List<Person>,
    groups: List<Group>,
    cooldownUntilMs: Long?,
    nowMs: Long = System.currentTimeMillis(),
): WizzBlock? {
    if (!voice.active || voice.targetId.isBlank()) return WizzBlock.OTHER
    if (voiceOffline) return WizzBlock.OFFLINE
    if (voiceWaiting) return WizzBlock.OTHER
    if (cooldownUntilMs != null && cooldownUntilMs > nowMs) return WizzBlock.RESTING
    if (voice.isDmCall) return dmWizzBlock(voice.targetId, homeConnected, friends, groups, cooldownUntilMs, nowMs)
    if (voice.serverSilenced) return WizzBlock.LISTEN_ONLY
    if (!activeSpace.baseUrl.equals(voice.serverBase, ignoreCase = true)) return null
    val room = activeSpace.channels.firstOrNull { it.id == voice.targetId } ?: return WizzBlock.OTHER
    return when {
        room.kind != "voice" || room.isAway(activeSpace.info) -> WizzBlock.OTHER
        room.micLocked || room.caps?.speak == false -> WizzBlock.LISTEN_ONLY
        activeSpace.meMemberId?.let { room.pauses[it] ?: 0L }.let { it != null && it > nowMs } -> WizzBlock.LISTEN_ONLY
        else -> null
    }
}

internal fun isSpaceMuted(slug: String, roomNotifyPrefs: Map<String, String>): Boolean {
    val clean = slug.trim().lowercase()
    return clean.isNotEmpty() && roomNotifyPrefs["space:$clean"] == "muted"
}

internal fun totalVisibleServerUnread(
    spaces: List<SpaceEntry>,
    roomNotifyPrefs: Map<String, String>,
): Int = spaces.sumOf { sp ->
    if (isSpaceMuted(sp.slug, roomNotifyPrefs)) 0 else sp.unread.coerceAtLeast(0)
}

/** Server @mentions only across non-muted spaces: drives the red numbered badge on the Servers tab. */
internal fun totalVisibleServerMentions(
    spaces: List<SpaceEntry>,
    roomNotifyPrefs: Map<String, String>,
): Int = spaces.sumOf { sp ->
    if (isSpaceMuted(sp.slug, roomNotifyPrefs)) 0 else sp.mentions.coerceAtLeast(0)
}

internal fun totalVisibleDmUnread(
    friends: List<Person>,
    groups: List<Group>,
    friendAsksCount: Int,
    dmPrefs: Map<String, DmPref>,
    nowMs: Long = System.currentTimeMillis(),
): Int {
    fun excluded(id: String): Boolean {
        val pref = dmPrefs[id] ?: return false
        return pref.hidden || pref.isMutedNow(nowMs)
    }
    val f = friends.sumOf { if (excluded(it.id)) 0 else it.unread.coerceAtLeast(0) }
    val g = groups.sumOf { if (excluded(it.id)) 0 else it.unread.coerceAtLeast(0) }
    return f + g + friendAsksCount.coerceAtLeast(0)
}

/**
 * Recompute the active space's `unread` and `mentions` inside `spaces` from live `activeSpace.reads`
 * using the exact server `spaceSyncUnread` contract (skip muted rooms & muted spaces; `all` sums unread,
 * `mentions` latches binary 0 -> 1; sum `tagged` into `mentions`), so the bottom `Serveurs` badge and rail
 * never freeze on stale counts after reading channels.
 */
internal fun reconcileSpacesWithActiveReads(
    spaces: List<SpaceEntry>,
    activeSpace: ActiveSpaceState,
    roomNotifyPrefs: Map<String, String>,
): List<SpaceEntry> {
    if (!activeSpace.connected || activeSpace.slug.isBlank()) return spaces
    val spaceMuted = isSpaceMuted(activeSpace.slug, roomNotifyPrefs)
    val defaultMode = if (activeSpace.info.open) "mentions" else "all"
    val validChannels = if (activeSpace.channels.isEmpty()) null else activeSpace.channels
        .flatMap { ch -> listOfNotNull(ch.id, ch.textId?.takeIf { it.isNotBlank() }) }
        .toSet()
    var unread = 0
    var hasMentionsUnread = false
    var mentions = 0
    if (!spaceMuted) {
        for (r in activeSpace.reads.values) {
            if (r.unread <= 0 && r.tagged <= 0) continue
            if (validChannels != null && r.channel !in validChannels) continue
            val mode = roomNotifyPrefs[r.channel] ?: defaultMode
            if (mode == "muted") continue
            if (mode == "all") unread += r.unread
            else if (r.unread > 0) hasMentionsUnread = true
            mentions += r.tagged
        }
    }
    val nextUnread = (if (hasMentionsUnread) maxOf(unread, 1) else unread).coerceIn(0, 999)
    val nextMentions = mentions.coerceIn(0, 999)
    var changed = false
    val updated = spaces.map { sp ->
        if (sp.slug.equals(activeSpace.slug, ignoreCase = true) && (sp.unread != nextUnread || sp.mentions != nextMentions)) {
            changed = true
            sp.copy(unread = nextUnread, mentions = nextMentions)
        } else sp
    }
    return if (changed) updated else spaces
}

/**
 * Apply a live `HomeEvent.SpaceActivity` push from Home WebSocket to `spaces`, ignoring muted rooms
 * and never overwriting the currently connected active space with non-zero stale counts while live
 * `PlaceEvent.Reads` owns it.
 */
internal fun applySpaceActivity(
    spaces: List<SpaceEntry>,
    activeSpace: ActiveSpaceState,
    evt: HomeEvent.SpaceActivity,
    roomNotifyPrefs: Map<String, String>,
): List<SpaceEntry> {
    if (evt.slug.isBlank()) return spaces
    if (evt.roomId.isNotBlank() && roomNotifyPrefs[evt.roomId] == "muted") return spaces
    val isHere = activeSpace.connected && activeSpace.slug.equals(evt.slug, ignoreCase = true)
    if (isHere && (evt.unread > 0 || evt.mentions > 0)) return spaces
    val nextUnread = evt.unread.coerceIn(0, 999)
    val nextMentions = evt.mentions.coerceIn(0, 999)
    var changed = false
    val updated = spaces.map { sp ->
        if (sp.slug.equals(evt.slug, ignoreCase = true) && (sp.unread != nextUnread || sp.mentions != nextMentions)) {
            changed = true
            sp.copy(unread = nextUnread, mentions = nextMentions)
        } else sp
    }
    return if (changed) updated else spaces
}

/** Without a server one is no longer in: off every list, and back to the home when it was on screen. */
internal fun RooftopUiState.withoutServer(slug: String): RooftopUiState {
    val off = copy(
        spaces = spaces.filterNot { it.slug.equals(slug, ignoreCase = true) },
        hubLeft = hubLeft || slug.equals(OFFICIAL_SLUG, ignoreCase = true),
        catchupItems = catchupItems.filterNot { it.serverSlug.equals(slug, ignoreCase = true) },
        catchupServers = catchupServers.filterNot { it.slug.equals(slug, ignoreCase = true) },
    )
    if (!activeSpace.slug.equals(slug, ignoreCase = true)) return off
    return off.copy(
        activeSpace = ActiveSpaceState(),
        openChannelId = null,
        lookedRoom = null,
        stagedAttachments = if (openChannelId != null) emptyList() else stagedAttachments,
        selectedTab = if (selectedTab == MainTab.SERVERS) MainTab.HOME else selectedTab,
    )
}

/** Oneself in a server, as last seen: on screen, else as [kept]. */
internal fun RooftopUiState.meIn(slug: String, kept: (String) -> ActiveSpaceState?): Member? {
    val space = activeSpace.takeIf { it.slug.equals(slug, ignoreCase = true) } ?: kept(slug)
    return space?.members?.firstOrNull { it.id == space.meMemberId }
}

/** What a new list no longer holds. A recent one goes off it by itself: on screen, it stays there. */
internal fun RooftopUiState.serversGone(list: List<SpaceEntry>, left: Boolean): Set<String> =
    (serversOneIsIn(spaces, hubLeft) - serversOneIsIn(list, left)).filterNotTo(HashSet()) { slug ->
        slug != OFFICIAL_SLUG && activeSpace.slug.equals(slug, ignoreCase = true) &&
            spaces.any { it.slug.equals(slug, ignoreCase = true) && it.kind == "recent" }
    }

enum class AuthStep { LOADING, OFFLINE, EMAIL, CODE, PSEUDO, READY }
enum class MainTab { HOME, SERVERS, MESSAGES, PROFILE }

/** What joining from the Add Server screen led to. */
sealed interface JoinServerResult {
    data object Joined : JoinServerResult
    /** It asks for an account of its own, its password, or both ([RooftopUiState.pendingSelfHost]). */
    data object AsksMore : JoinServerResult
    data class Refused(val message: String) : JoinServerResult
}

/** How long a change asked of a server waits for its answer, as on the web. */
private const val SERVER_ANSWER_MS = 10_000L

const val FILE_TOO_LARGE = "too_large"
const val FILE_VIDEO_TOO_LONG = "video_too_long"
const val FILE_UNREADABLE = "read_failed"

data class ActiveSpaceState(
    val slug: String = "",
    val baseUrl: String = "",
    val connected: Boolean = false,
    val meMemberId: String = "",
    val info: ServerInfo = ServerInfo(),
    val channels: List<Channel> = emptyList(),
    val categories: List<Category> = emptyList(),
    val roles: List<Role> = emptyList(),
    val members: List<Member> = emptyList(),
    val reads: Map<String, ChannelRead> = emptyMap(),
    val messagesByChannel: Map<String, List<ChatMessage>> = emptyMap(),
    val hasMoreByChannel: Map<String, Boolean> = emptyMap(),
    val hasNewerByChannel: Map<String, Boolean> = emptyMap(),
    val channelAroundMiss: Map<String, Long> = emptyMap(),
    val loadedChannels: Set<String> = emptySet(),
    val pinsByChannel: Map<String, List<ChatMessage>> = emptyMap(),
    val typingByChannel: Map<String, Set<String>> = emptyMap(),
    val uploadToken: String? = null,
    val inviteCode: String? = null,
    val caps: PlaceCapabilities? = null,
    /** Why it did not let us in, in its own word ([doorWords] says it): nothing is being waited for any more. */
    val refused: String? = null,
) {
    fun shown() = ServerShown(info, categories, members, inviteCode, channels, roles)
}

data class IncomingCallBanner(
    val withId: String,
    val fromName: String,
    val avatar: String?,
)

/** What the share target sheet is open for. */
sealed interface SendWhat {
    /** Shared by another app. [chosen]: the place it was dropped on, in the phone's own sheet. */
    data class Share(val text: String?, val uris: List<Uri>, val chosen: SendPlace? = null) : SendWhat
}

/** A crate being opened in the page: asked, then [won], or [failed] and still closed. */
data class CrateOpening(val crate: LootCrate, val won: Boolean = false, val failed: Boolean = false)

/** How long the server has to open a crate. */
private const val CRATE_ANSWER_MS = 10_000L

/** How long a call waits for its sound to come back, as on the web. */
private const val MEDIA_HOLD_MS = 120_000L

/** How long a report waits for the server's answer, as on the web. */
private const val REPORT_ANSWER_MS = 8_000L

/** How the nonce of a block starts: a refusal that gives it back is about the block, and nothing else. */
private const val BLOCK_NONCE = "block-"
private const val BLOCK_ANSWER_MS = 8_000L

/** How long after a sound a refusal of the voice connection is taken as its answer. */
private const val SOUND_ANSWER_MS = 3_000L

/** In-memory decrypted preview for an E2EE `LastNotePreview` (never persisted to disk). */
data class DecryptedPreview(
    val noteId: Long,
    val iv: String = "",
    val text: String,
    val kind: String? = null,
    val fileCount: Int? = null,
)

data class RooftopUiState(
    val authStep: AuthStep = AuthStep.LOADING,
    val authEmail: String = "",
    val authBusy: Boolean = false,
    val authRefusal: SignInRefusal? = null,
    /** The code the server said no to: shown in red, and not sent twice. */
    val authRefusedCode: String = "",
    /** How many codes were sent: each empties the boxes. */
    val authCodesSent: Int = 0,
    val authRemember: Boolean = false,
    val otpCooldownSec: Int = 0,
    val recentEmails: List<String> = emptyList(),
    val account: AccountInfo = AccountInfo(),
    val frontInfo: FrontInfo = FrontInfo(),
    val meAccountId: String = "",
    val selfStatus: PresenceStatus = PresenceStatus.ONLINE,
    val selfMood: String = "",
    val selfAvatar: String? = null,
    val homeConnected: Boolean = false,
    val homeUploadToken: String = "",
    val selectedTab: MainTab = MainTab.HOME,
    val paletteId: String = "obsidian",
    val ambianceId: String = "none",
    val fontScale: Float = 1.0f,
    val chatStyleView: ChatStyleView = ChatStyleView.FULL,
    val profiles: List<UserProfile> = emptyList(),
    val language: String = "fr",
    /** The language chosen to translate into; null follows the app's. */
    val translateLang: String? = null,
    val recentTranslateLangs: List<String> = emptyList(),
    /** Whether the chat offers to translate at all. */
    val translateOn: Boolean = true,
    /** The language of one's answers, by conversation. */
    val draftTranslateLangs: Map<String, String> = emptyMap(),
    /** The conversation whose draft is being translated. */
    val draftTranslating: String? = null,
    /** The conversations translated as a whole, rooms and private ones. */
    val autoTranslateChannels: Set<String> = emptySet(),
    val defaultSpeakerOn: Boolean = true,
    val cameraQuality: CameraQuality = CameraQuality.HD,
    val allowVoiceInClips: Boolean = true,
    // Social graph & spaces
    val spaces: List<SpaceEntry> = emptyList(),
    /** Locally bookmarked third-party self-hosted servers (never synced to `rooftop.gg`). */
    val savedCustomServers: List<SavedCustomServer> = emptyList(),
    /** The self-hosted server one is signing in to, or giving the password of. */
    val pendingSelfHost: PendingSelfHost? = null,
    /** The official server was left on purpose. */
    val hubLeft: Boolean = false,
    /** Pending 0-5 post-call rating card requested by the server (`rate_ask`). */
    val pendingCallRating: PendingCallRating? = null,
    /** What one asked of each room, kept by the account: the same on every device. */
    val roomPrefs: Map<String, RoomPref> = emptyMap(),
    /** Account-synced per-DM / group preferences: pin, hide, mute. */
    val dmPrefs: Map<String, DmPref> = emptyMap(),
    val dmMutuals: Map<String, Mutuals> = emptyMap(),
    /** In-memory decrypted text/kind for E2EE `lastPreview` envelopes (never written to disk). */
    val decryptedLastPreviews: Map<String, DecryptedPreview> = emptyMap(),
    val friends: List<Person> = emptyList(),
    val friendAsks: List<Person> = emptyList(),
    val friendAsked: List<Person> = emptyList(),
    val pendingFriendLinkConfirm: FriendLinkPrompt? = null,
    val blockedUsers: List<Person> = emptyList(),
    /** Someone is being blocked or unblocked, and the server has not said it is done. */
    val blockAsked: Boolean = false,
    /** Who may write to one in private: null until the server said it. */
    val dmPrivacy: String? = null,
    val groups: List<Group> = emptyList(),
    val dmRequests: List<DmRequest> = emptyList(),
    val dmCalls: Map<String, List<InCall>> = emptyMap(),
    /** Since when each of the [dmCalls] goes on, as the server says it. */
    val dmCallStarts: Map<String, Long> = emptyMap(),
    val dmNotes: Map<String, List<DirectNote>> = emptyMap(),
    val dmHasMore: Map<String, Boolean> = emptyMap(),
    val dmHasNewer: Map<String, Boolean> = emptyMap(),
    val dmAroundMiss: Map<String, Long> = emptyMap(),
    val loadedDms: Set<String> = emptySet(),
    val dmTyping: Map<String, Set<String>> = emptyMap(),
    val isNetworkAvailable: Boolean = true,
    val dmPins: Map<String, List<DirectNote>> = emptyMap(),
    val catchupItems: List<CatchupChannelItem> = emptyList(),
    val catchupServers: List<CatchupServerSummary> = emptyList(),
    val catchupLoadedOnce: Boolean = false,
    val catchupError: Boolean = false,
    val homeCatchupHiddenServers: Set<String> = emptySet(),
    /** The home was pulled down, and has not answered yet. */
    val homePulled: Boolean = false,
    val discoverPlaces: List<PublicPlace> = emptyList(),
    val discoverLoad: ListLoad = ListLoad.LOADING,
    /** The search [discoverPlaces] answers. */
    val discoverQuery: String = "",
    val inventory: InventorySnapshot? = null,
    val crateOpening: CrateOpening? = null,
    val devices: List<AccountDevice> = emptyList(),
    val devicesLoad: ListLoad = ListLoad.LOADING,
    // Active space & open screens
    val activeSpace: ActiveSpaceState = ActiveSpaceState(),
    val openChannelId: String? = null,
    /** The voice room looked at, before one walks in or not. */
    val lookedRoom: String? = null,
    /** Grows each time a link or a notification leads somewhere: no page stays over it. */
    val ledSomewhere: Int = 0,
    /** Asked for from the widget, until the screen has asked for the microphone. */
    val voiceAsked: VoiceAsked? = null,
    val callAsked: CallAsked? = null,
    val openDmId: String? = null,
    val highlightMessageId: Long? = null,
    val voiceScreenOpen: Boolean = false,
    val isInPipMode: Boolean = false,
    val voiceSpaceBaseUrl: String = "",
    val voiceSpaceMeMemberId: String = "",
    val voiceSpaceMembers: List<Member> = emptyList(),
    val voiceSpaceChannels: List<Channel> = emptyList(),
    val voiceSpaceInfo: ServerInfo? = null,
    val radioListening: Boolean = false,
    val incomingCall: IncomingCallBanner? = null,
    // Translations cache (survives channel switches)
    val translations: Map<String, String> = emptyMap(),
    val translatingKeys: Set<String> = emptySet(),
    // Composer staging (images, videos, files) & native Android Share Sheet payload
    val stagedAttachments: List<OutgoingFile> = emptyList(),
    val sendWhat: SendWhat.Share? = null,
    /** When one last sent to a place from there, by its key. */
    val sentPlaces: Map<String, Long> = emptyMap(),
    val pendingComposerText: String? = null,
    /** Messages the server has not written yet, in the order they were written. */
    val waitingMessages: List<OutgoingMessage> = emptyList(),
    // GIF picker
    val gifResults: List<GifItem> = emptyList(),
    val gifLoading: Boolean = false,
    // Search results
    val searchResults: List<ChatMessage> = emptyList(),
    /** What was typed for the [searchResults] held; null until the server has answered. */
    val searchResultsFor: String? = null,
    val dmSearchResults: List<DirectNote> = emptyList(),
    val dmSearchResultsFor: String? = null,
    // Persistent feedback draft
    val feedbackDraft: String = "",
    val feedbackSending: Boolean = false,
    // Transient toast notice, Wizz shake pulse & What's New notes
    val toastMessage: String? = null,
    /** What « Retry » does beside it, when there is something to try again. */
    val toastRetry: (() -> Unit)? = null,
    val wizzPulseCount: Int = 0,
    val wizzCooldowns: Map<String, Long> = emptyMap(),
    val toastSeq: Long = 0L,
    val releaseNotes: List<ReleaseNoteEntry> = emptyList(),
    val showWhatsNewAuto: Boolean = false,
    val appVersion: String = BuildConfig.ROOFTOP_VERSION,
    // Post-Quantum E2EE Messaging & Account Key Vault
    val dmE2eeTargets: Set<String> = emptySet(),
    val e2eeVaultState: String = "initializing",
    val e2eeRecoveryKey: String? = null,
    val e2eeRevision: Int = 0,
    val showE2eeVaultSheet: Boolean = false,
) {
    /** Read anew each time: a cut for a while is over by itself. */
    val roomNotifyPrefs: Map<String, String> get() = activeRoomNotifyPrefs(roomPrefs.values, activeSpace.channels)

    /** In with no Rooftop account: the self-hosted servers saved here are all there is. */
    val ownServersOnly: Boolean get() = authStep == AuthStep.READY && !account.signedIn

    /** The home and the private messages are the account's. */
    val tabs: List<MainTab> get() = if (ownServersOnly) listOf(MainTab.SERVERS, MainTab.PROFILE) else MainTab.entries

    /** Of a room one asked nothing of: on the shared server, strangers never ring. */
    val usualNotify: RoomNotify get() = if (activeSpace.info.open) RoomNotify.MENTIONS else RoomNotify.ALL
}

/** A link or a notification leads to a room: it is seen, and the call one is in goes on in its bar rather than over it. */
internal fun RooftopUiState.leadsToRoom(): RooftopUiState = copy(voiceScreenOpen = false, ledSomewhere = ledSomewhere + 1)

/** The name an account goes by in private messages, or the word for anyone when nobody knows it: never its id. */
internal fun RooftopUiState.homePersonName(id: String, strings: UiStrings): String {
    val known = if (id == meAccountId) account.name else friends.firstOrNull { it.id == id }?.shownName
        ?: groups.firstNotNullOfOrNull { g -> g.people.firstOrNull { it.id == id }?.name }
        ?: dmRequests.firstOrNull { it.from == id }?.name
    return known?.takeIf { it.isNotBlank() } ?: strings.memberFallback
}

/** The name of a private conversation: the group's, or the person's. */
internal fun RooftopUiState.dmName(withId: String, strings: UiStrings): String {
    val group = groups.firstOrNull { it.id == withId } ?: Group(withId).takeIf { withId.startsWith("g:") }
    return group?.displayTitle(meAccountId) ?: homePersonName(withId, strings)
}

/** The calls that ring come right after the connection. */
private const val ENDED_CALLS_WAIT_MS = 3_000L

class RooftopViewModel(application: Application) : AndroidViewModel(application) {
    val prefs = AppPrefs(application)
    val http = RooftopHttp(prefs)
    private val legacyShell = LegacyShell(application)
    private var legacyShellState: LegacyShellState? = null
    val linkPreviews = LinkPreviews()
    var drafts = Drafts { scheduleDraftsSave(it) }
        private set
    private val identity = DeviceIdentity.loadOrCreate(application)
    private val homeSocket = HomeSocket(http, viewModelScope)
    private val profileSaves = ProfileSaves()
    private val voicePlaceSocket = PlaceSocket(http, identity, viewModelScope)
    private val viewPlaceSocket = PlaceSocketPool(
        http = http,
        identity = identity,
        scope = viewModelScope,
        hasExternalVoiceSocket = { !activeVoiceInHome && (voiceTargetBase != null || voicePlaceSocket.connectedBase.value != null) },
        myProfiles = { _ui.value.profiles },
        myAccountName = { _ui.value.account.name },
    )

    private val spaceLayoutSync = SpaceLayoutSync(viewModelScope, prefs::spaceLayout, prefs::setSpaceLayout, homeSocket::sendSpaceLayout, homeSocket::sendSpaceOrder)
    val spaceLayout: StateFlow<KeptSpaceLayout> = spaceLayoutSync.state

    private var activeVoiceInHome = false
    private var voiceTargetChannel: String? = null
    private var voiceTargetBase: String? = null
    private var voiceSpaceMeMemberId: String = ""
    private val voiceSeat = VoiceSeat()
    @Volatile
    private var appInForeground = false
    private var backgroundParkJob: Job? = null
    private var mediaAgainJob: Job? = null
    private var arrivalJob: Job? = null
    /** Asks again for the call we are in, with the microphone off or not. */
    private var voiceAgain: ((muted: Boolean, cutBy: CutBy?) -> Unit)? = null
    private var pendingVoiceJoin: VoiceWait? = null
    private var roomAsked: RoomAsked? = null
    private val wizzCooldownJobs = HashMap<String, Job>()
    private var pendingPushToken: Pair<String, String>? = null
    private var pendingPushOpenKey: Pair<String, String?>? = null
    private val waitingLink = WaitingLink()
    private var pendingIncomingShare: Triple<String?, List<Uri>, String?>? = null // text, uris, directShortcutId
    private var cooldownJob: Job? = null
    private var directShareJob: Job? = null
    private val directShareLock = Mutex()
    private val ringingCalls = HashSet<String>()
    private var endedCallsJob: Job? = null
    private var gifSearchJob: Job? = null
    private val reportWait = ReportWait()
    private val roomRadio = RoomRadioPlayer(application) {
        _ui.update { it.copy(radioListening = false) }
        showToast(stringsFor(_ui.value.language).parity.radioFailed)
    }

    /** What the server of the room one sits in says of itself. */
    private var voicePlace: ServerInfo? = null
    private var lastWatchMs = 0L
    val watchTogether = WatchTogether(object : WatchTogether.Link {
        override fun send(roomId: String, op: WatchOp): Boolean {
            // Before our seat is confirmed, a refusal would be read as one of the call itself.
            val sent = !voiceSeat.waiting && !activeVoiceInHome && voiceTargetChannel == roomId && voicePlaceSocket.sendWatch(roomId, op)
            if (sent) lastWatchMs = System.currentTimeMillis()
            else if (op !is WatchOp.Seek && op !is WatchOp.Next) showToast(stringsFor(prefs.language).offlineTitle)
            return sent
        }

        override fun say(words: (WatchWords) -> String) = showToast(words(watchWordsFor(stringsFor(prefs.language))))
    })

    private var homeE2ee: E2eeEngineHandle? = null
    private var placeE2ee: E2eeEngineHandle? = null
    private var placeE2eeBase: String = ""
    /** Legacy encrypted outbox store (pre-file-outbox builds), migrated once into [outboxStore] and wiped on sign-out. */
    private val legacyOutboxStore = MessageOutboxStore(application)
    /** Encrypted local disk cache (home, per-space LRU, DMs, drafts) & in-memory space LRU. */
    private val localCache = LocalDiskCache(application)
    private val cacheIoLock = Mutex()
    private val cacheEpoch = AtomicLong(0L)
    private val spaceMemoryCache = LinkedHashMap<String, ActiveSpaceState>(16, 0.75f, true)
    private val channelLastSyncedAtMs = ConcurrentHashMap<String, Long>()
    private val channelSyncedId = ConcurrentHashMap<String, Long>()
    private val syncedChannels = java.util.Collections.newSetFromMap(ConcurrentHashMap<String, Boolean>())
    private val dmLastSyncedAtMs = ConcurrentHashMap<String, Long>()
    private val dmSyncedId = ConcurrentHashMap<String, Long>()
    private val syncedDms = java.util.Collections.newSetFromMap(ConcurrentHashMap<String, Boolean>())
    private var homeCacheSaveJob: Job? = null
    private var spaceCacheSaveJob: Job? = null
    private var dmsCacheSaveJob: Job? = null
    private var draftsCacheSaveJob: Job? = null
    private var verifySessionJob: Job? = null
    private var spaceHydrateJob: Job? = null
    private var spacePrewarmJob: Job? = null
    private var lastHomeRefreshAtMs: Long = 0L
    private var lastPublishedShortcutsSig: String = ""
    @Volatile
    private var accountVerifiedOnline = false
    private val cancelledOutboxNonces = ConcurrentHashMap.newKeySet<String>()
    private val e2eeAttachmentDescriptors = ConcurrentHashMap<String, E2eeAttachmentDescriptorDto>()
    private val decryptedMediaCache = ConcurrentHashMap<String, ByteArray>()

    private val hearing = VoiceHearing({ prefs.heardVoices }, { prefs.heardVoices = it })
    val heardVoices: StateFlow<Map<String, HeardVoice>> = hearing.chosen
    private val voiceChoicesKept = VoiceChoicesKept({ prefs.voiceChoices }, { prefs.voiceChoices = it })
    val voiceChoices: StateFlow<VoiceChoices> = voiceChoicesKept.now
    private var blockNonce: String? = null

    val voiceEngine: LiveKitVoiceEngine = LiveKitVoiceEngine(
        context = application,
        scope = viewModelScope,
        onStateSynced = { muted, deafened, cam ->
            syncVoiceStateToServer(muted, deafened, cam)
            // The call's controls also come from the notification and the headset: the radio is touched on the main thread only.
            viewModelScope.launch { followRoom() }
        },
        onMlsOutbound = { isDm, targetId, op ->
            // Without an active confirmed seat on this exact target, the server refuses MLS frames (`bad`).
            when {
                voiceSeat.waiting -> false
                isDm -> if (activeVoiceInHome && voiceTargetChannel == targetId) homeSocket.sendMls(targetId, op) else false
                else -> if (!activeVoiceInHome && voiceTargetChannel == targetId) voicePlaceSocket.sendMls(targetId, op) else false
            }
        },
        onLeaveRequested = { leaveVoice() },
        onCryptoUnavailable = { voiceTurnedAway(VoiceRefusal.NO_ENCRYPTION) },
        onMediaLost = { askMediaAgain() },
        onShareRefused = { byServer -> stringsFor(prefs.language).let { showToast(if (byServer) it.voiceForbidden else it.shareNotStarted) } },
        onLocalVoiceActivity = { sendVoiceActivityToServer() },
        onAudioIncident = { kind, detail -> reportVoiceIncident(kind, detail) },
        onHeld = { sound -> stringsFor(prefs.language).let { showToast(if (sound) it.soundCutByMod else it.micCutByMod) } },
        hearing = hearing,
        onPhoneHold = { soundbox.phoneHeld() },
        onPhoneCut = { showToast(voiceBarWordsFor(stringsFor(prefs.language)).phoneCut) },
        cameraQuality = { _ui.value.cameraQuality },
        choices = { voiceChoicesKept.now.value },
    )

    private fun reportVoiceIncident(kind: String, detail: String) {
        viewModelScope.launch {
            val vs = voiceEngine.state.value
            val diag = "in_call=${vs.active} is_dm=${vs.isDmCall} route=${vs.audioRoute} e2ee=${vs.e2ee.status.name.lowercase()}"
            http.sendAudioIncident(kind = kind, detail = detail, diagnostics = diag)
        }
    }

    val voiceState: StateFlow<LiveVoiceState> = voiceEngine.state

    private val _ui = MutableStateFlow(
        RooftopUiState(
            paletteId = prefs.paletteId,
            ambianceId = normalizeAmbianceId(prefs.ambianceId),
            fontScale = prefs.fontScale,
            chatStyleView = ChatStyleView.fromWire(prefs.chatStyleView),
            homeCatchupHiddenServers = prefs.homeCatchupHiddenServers,
            language = prefs.language,
            translateLang = prefs.translateLang,
            translateOn = prefs.translateOn,
            draftTranslateLangs = prefs.draftTranslateLangs,
            recentTranslateLangs = prefs.recentTranslateLangs,
            autoTranslateChannels = prefs.autoTranslateChannels,
            defaultSpeakerOn = prefs.defaultSpeakerOn,
            cameraQuality = CameraQuality.of(prefs.cameraQuality),
            allowVoiceInClips = prefs.allowVoiceInClips,
            recentEmails = prefs.recentEmails,
            feedbackDraft = prefs.feedbackDraft,
            isNetworkAvailable = isNetworkCurrentlyAvailable(),
            savedCustomServers = prefs.savedCustomServers,
        )
    )
    val ui: StateFlow<RooftopUiState> = _ui.asStateFlow()

    val soundbox: Soundbox = Soundbox(application, viewModelScope, http, prefs, hearing, homeSocket, voicePlaceSocket, object : Soundbox.Link {
        override val voice get() = voiceState
        override val seated get() = !voiceSeat.waiting
        override val held get() = voiceEngine.held
        override val rooms get() = _ui.value.voiceSpaceChannels
        override val member get() = voiceSpaceMeMemberId
        override val account get() = _ui.value.meAccountId
        override val uploadToken get() = _ui.value.homeUploadToken
        override fun nameOf(account: String) = _ui.value.homePersonName(account, stringsFor(prefs.language))
        override suspend fun about(uri: Uri) = withContext(Dispatchers.IO) { queryUriMeta(application.contentResolver, uri).let { it.name to it.sizeBytes } }
        override fun toast(words: String) = showToast(words)
    })
    private val lastSoundboxMs get() = soundbox.lastPlayedMs

    // Before the first event, which may speak of a message on its way.
    private val outboxStore = OutboxStore(File(application.noBackupFilesDir, OutboxStore.FOLDER)) { account ->
        prefs.getOrCreateE2eeStorageKeyB64(account)?.let { Base64.decode(it, Base64.NO_WRAP) }
    }

    val outbox: Outbox = Outbox(viewModelScope, object : Outbox.Host {
        override val offline: Boolean get() = !network.online

        override fun reached(message: OutgoingMessage) = routeOf(message) != SendRoute.HOLD

        override fun expected(message: OutgoingMessage) = message.isDm || _ui.value.activeSpace.baseUrl == message.base

        override suspend fun upload(message: OutgoingMessage, file: OutgoingFile) = sendFile(file.localId, message.encrypted)

        override fun hand(message: OutgoingMessage) = this@RooftopViewModel.hand(message)

        override fun changed(messages: List<OutgoingMessage>) {
            val gone = _ui.value.waitingMessages.flatMap { it.files } - messages.flatMap { it.files }.toSet()
            _ui.update { it.copy(waitingMessages = messages) }
            if (gone.any { file -> messages.none { m -> m.files.any { it.localId == file.localId } } }) forgetSentFiles()
        }
    }, outboxStore)

    private val network: NetworkWatch = NetworkWatch(application) {
        viewModelScope.launch {
            val online = network.online || isNetworkCurrentlyAvailable()
            _ui.update { it.copy(isNetworkAvailable = online) }
            voiceEngine.network(online)
            if (online) {
                resumeFeedback()
                val step = _ui.value.authStep
                if (step == AuthStep.READY) {
                    // Never wake background-parked sockets on background network path flips.
                    if (appInForeground) {
                        homeSocket.onForegroundResume()
                        viewPlaceSocket.onForegroundResume(fromForeground = false)
                        if (!accountVerifiedOnline && http.currentCookie() != null) {
                            verifySessionOnline()
                        }
                    }
                } else if (step == AuthStep.OFFLINE && http.currentCookie() != null) {
                    bootstrap()
                }
            }
            outbox.wake()
        }
    }

    init {
        viewModelScope.launch { _ui.map { it.meAccountId }.distinctUntilChanged().collect { openOutbox(it) } }
        collectHomeEvents()
        collectPlaceEvents(viewPlaceSocket.events, isVoiceSlot = false, lastSentOpProvider = { viewPlaceSocket.lastSentOp })
        collectPlaceEvents(voicePlaceSocket.events, isVoiceSlot = true, lastSentOpProvider = { voicePlaceSocket.lastSentOp })
        // Whoever is blocked, here or from another device, is not heard; unblocked, they are again as one chose to hear them.
        viewModelScope.launch {
            combine(_ui, voiceState) { st, voice -> if (voice.active) silencedVoices(st, voice.isDmCall) else emptySet() }
                .distinctUntilChanged()
                .collect { if (hearing.silence(it)) hearingChanged() }
        }
        soundbox.follow()
        PushPlugin.init(application) { token, keyB64 ->
            pendingPushToken = token to keyB64
            if (homeSocket.connected.value) {
                homeSocket.registerPushDevice(token, keyB64, prefs.language)
            }
        }
        PushService.setLiveActionBridge(object : PushService.LiveActionBridge {
            override fun onQuickReply(targetId: String, text: String): Boolean {
                return sendQuickReplyFromNotification(targetId, text)
            }

            override fun onMarkRead(targetId: String): Boolean {
                if (!homeSocket.connected.value) return false
                homeSocket.markRead(targetId)
                return true
            }

            override fun onCallDeclined(targetId: String) {
                if (homeSocket.connected.value) {
                    declineIncomingCall(targetId)
                }
            }
        })
        bootstrap()
    }

    fun applyDebugEndpoints(site: String?, front: String?, cookie: String? = null) {
        if (!BuildConfig.DEBUG) return
        val cleanSite = site?.trim()?.trimEnd('/')
        val cleanFront = front?.trim()?.trimEnd('/')
        // An address that is not of this machine stops here: going on would try the test's account on the real server.
        if (listOfNotNull(cleanSite, cleanFront).any { !isLocalTestAddress(it) }) return
        if (cleanSite != null) http.siteUrl = cleanSite
        if (cleanFront != null) {
            http.frontUrl = cleanFront
            AndroidErrorReporter.updateFrontUrl(cleanFront)
        }
        clearLocalCache()
        drafts.clear()
        http.clearSession()
        if (!cookie.isNullOrBlank()) http.restoreSession(cookie)
        bootstrap()
    }

    private val typingJobs = mutableMapOf<String, Job>()

    /** The last search sent, in a channel and in a conversation: an answer to an earlier one is dropped. */
    private var searchAsked: AskedSearch? = null
    private var dmSearchAsked: AskedSearch? = null

    /** Each keystroke said puts the end back: without it, the line left and came back while one kept writing. */
    private fun typingEnds(who: String, end: () -> Unit) {
        typingJobs.remove(who)?.cancel()
        typingJobs[who] = viewModelScope.launch {
            delay(5000L)
            typingJobs.remove(who)
            end()
        }
    }

    /** [from] is no longer writing to [withId]: their message came, or they stopped. */
    private fun dmTypingStopped(withId: String, from: String) {
        typingJobs.remove("dm:$withId:$from")?.cancel()
        _ui.update { st ->
            val now = st.dmTyping[withId] ?: return@update st
            if (from in now) st.copy(dmTyping = st.dmTyping + (withId to now - from)) else st
        }
    }

    /** As [dmTypingStopped], for a member in a channel of the open server. */
    private fun channelTypingStopped(channel: String, member: String) {
        typingJobs.remove("$channel:$member")?.cancel()
        _ui.update { st ->
            val now = st.activeSpace.typingByChannel[channel] ?: return@update st
            if (member !in now) return@update st
            st.copy(activeSpace = st.activeSpace.copy(typingByChannel = st.activeSpace.typingByChannel + (channel to now - member)))
        }
    }

    private data class ColdCacheBundle(
        val home: CachedHomeSnapshot?,
        val dms: CachedDmsSnapshot?,
        val drafts: Map<String, String>,
        val targetSlug: String?,
        val space: CachedSpaceSnapshot?,
    )

    private fun isNetworkCurrentlyAvailable(): Boolean = runCatching {
        val cm = getApplication<Application>().getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
            ?: return@runCatching true
        val active = cm.activeNetwork ?: return@runCatching false
        val caps = cm.getNetworkCapabilities(active) ?: return@runCatching false
        caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
    }.getOrDefault(true)

    private fun currentAccountKey(): String = LocalDiskCache.accountKeyFor(http.currentCookie())

    private fun clearLocalCache() {
        cacheEpoch.incrementAndGet()
        homeCacheSaveJob?.cancel()
        homeCacheSaveJob = null
        spaceCacheSaveJob?.cancel()
        spaceCacheSaveJob = null
        dmsCacheSaveJob?.cancel()
        dmsCacheSaveJob = null
        draftsCacheSaveJob?.cancel()
        draftsCacheSaveJob = null
        verifySessionJob?.cancel()
        verifySessionJob = null
        spaceHydrateJob?.cancel()
        spaceHydrateJob = null
        spacePrewarmJob?.cancel()
        spacePrewarmJob = null
        lastHomeRefreshAtMs = 0L
        lastPublishedShortcutsSig = ""
        synchronized(spaceMemoryCache) { spaceMemoryCache.clear() }
        channelLastSyncedAtMs.clear()
        channelSyncedId.clear()
        syncedChannels.clear()
        dmLastSyncedAtMs.clear()
        dmSyncedId.clear()
        syncedDms.clear()
        accountVerifiedOnline = false
        localCache.clear()
        viewModelScope.launch(Dispatchers.IO) {
            cacheIoLock.withLock { localCache.clear() }
        }
    }

    private fun putSpaceMemoryCache(space: ActiveSpaceState) {
        val key = space.slug.trim().lowercase()
        if (key.isEmpty()) return
        val snapshot = space.copy(connected = false, typingByChannel = emptyMap(), uploadToken = null)
        synchronized(spaceMemoryCache) {
            spaceMemoryCache[key] = snapshot
            while (spaceMemoryCache.size > MAX_MEMORY_SPACES) {
                val eldest = spaceMemoryCache.entries.firstOrNull()?.key ?: break
                spaceMemoryCache.remove(eldest)
            }
        }
    }

    private fun getSpaceMemoryCache(slug: String): ActiveSpaceState? {
        val key = slug.trim().lowercase()
        if (key.isEmpty()) return null
        return synchronized(spaceMemoryCache) { spaceMemoryCache[key] }
    }

    private fun toSpaceDiskSnapshot(space: ActiveSpaceState): CachedSpaceSnapshot = CachedSpaceSnapshot(
        slug = space.slug.trim().lowercase(),
        baseUrl = space.baseUrl,
        meMemberId = space.meMemberId,
        info = space.info,
        channels = space.channels,
        categories = space.categories,
        roles = space.roles,
        members = space.members,
        reads = space.reads,
        messagesByChannel = space.messagesByChannel,
        hasMoreByChannel = space.hasMoreByChannel,
        syncedIdByChannel = space.messagesByChannel.keys.mapNotNull { chId ->
            channelSyncedId["${space.baseUrl}::$chId"]?.let { chId to it }
        }.toMap(),
        syncedAtByChannel = space.messagesByChannel.keys.mapNotNull { chId ->
            channelLastSyncedAtMs["${space.baseUrl}::$chId"]?.let { chId to it }
        }.toMap(),
    )

    private fun toHomeDiskSnapshot(st: RooftopUiState): CachedHomeSnapshot = CachedHomeSnapshot(
        account = st.account,
        frontInfo = st.frontInfo,
        meAccountId = st.meAccountId,
        selfStatus = st.selfStatus,
        selfMood = st.selfMood,
        selfAvatar = st.selfAvatar,
        spaces = st.spaces,
        hubLeft = st.hubLeft,
        friends = st.friends,
        friendAsks = st.friendAsks,
        friendAsked = st.friendAsked,
        blockedUsers = st.blockedUsers,
        dmPrivacy = st.dmPrivacy,
        groups = st.groups,
        dmRequests = st.dmRequests.filterNot { it.mode == "compose" },
        roomPrefs = st.roomPrefs.values.toList(),
        dmPrefs = st.dmPrefs.values.toList(),
        profiles = st.profiles,
        catchupItems = st.catchupItems,
        catchupServers = st.catchupServers,
        dmE2eeTargets = st.dmE2eeTargets,
    )

    private fun scheduleHomeCacheSave() {
        val epoch = cacheEpoch.get()
        homeCacheSaveJob?.cancel()
        homeCacheSaveJob = viewModelScope.launch {
            delay(CACHE_SAVE_DEBOUNCE_MS)
            if (cacheEpoch.get() != epoch || leavingAccount) return@launch
            val st = _ui.value
            if (st.authStep != AuthStep.READY || !st.account.signedIn || st.account.name.isNullOrBlank()) return@launch
            val accountKey = currentAccountKey()
            if (accountKey.isBlank()) return@launch
            val origin = http.frontUrl
            val snap = toHomeDiskSnapshot(st)
            withContext(Dispatchers.IO) {
                cacheIoLock.withLock {
                    if (cacheEpoch.get() != epoch || leavingAccount) return@withLock
                    localCache.saveHome(accountKey, origin, snap)
                }
            }
        }
    }

    private fun scheduleSpaceCacheSave() {
        val epoch = cacheEpoch.get()
        spaceCacheSaveJob?.cancel()
        spaceCacheSaveJob = viewModelScope.launch {
            delay(CACHE_SAVE_DEBOUNCE_MS)
            if (cacheEpoch.get() != epoch || leavingAccount) return@launch
            val sp = _ui.value.activeSpace
            if (sp.slug.isBlank() || (sp.channels.isEmpty() && sp.messagesByChannel.isEmpty())) return@launch
            putSpaceMemoryCache(sp)
            val accountKey = currentAccountKey()
            if (accountKey.isBlank()) return@launch
            val origin = http.frontUrl
            val snap = toSpaceDiskSnapshot(sp)
            withContext(Dispatchers.IO) {
                cacheIoLock.withLock {
                    if (cacheEpoch.get() != epoch || leavingAccount) return@withLock
                    localCache.saveSpace(accountKey, origin, snap)
                }
            }
        }
    }

    private fun persistSpaceSnapshotAsync(space: ActiveSpaceState) {
        if (space.slug.isBlank() || (space.channels.isEmpty() && space.messagesByChannel.isEmpty())) return
        val epoch = cacheEpoch.get()
        val accountKey = currentAccountKey()
        if (accountKey.isBlank() || leavingAccount) return
        val origin = http.frontUrl
        val snap = toSpaceDiskSnapshot(space)
        viewModelScope.launch(Dispatchers.IO) {
            cacheIoLock.withLock {
                if (cacheEpoch.get() != epoch || leavingAccount) return@withLock
                localCache.saveSpace(accountKey, origin, snap)
            }
        }
    }

    private fun scheduleDmsCacheSave() {
        val epoch = cacheEpoch.get()
        dmsCacheSaveJob?.cancel()
        dmsCacheSaveJob = viewModelScope.launch {
            delay(CACHE_SAVE_DEBOUNCE_MS)
            if (cacheEpoch.get() != epoch || leavingAccount) return@launch
            val st = _ui.value
            if (st.authStep != AuthStep.READY || st.dmNotes.isEmpty()) return@launch
            val accountKey = currentAccountKey()
            if (accountKey.isBlank()) return@launch
            val origin = http.frontUrl
            val snap = CachedDmsSnapshot(
                dmNotes = st.dmNotes,
                dmHasMore = st.dmHasMore,
                syncedIdByDm = st.dmNotes.keys.mapNotNull { id -> dmSyncedId[id]?.let { id to it } }.toMap(),
                syncedAtByDm = st.dmNotes.keys.mapNotNull { id -> dmLastSyncedAtMs[id]?.let { id to it } }.toMap(),
            )
            withContext(Dispatchers.IO) {
                cacheIoLock.withLock {
                    if (cacheEpoch.get() != epoch || leavingAccount) return@withLock
                    localCache.saveDms(accountKey, origin, snap)
                }
            }
        }
    }

    private fun scheduleDraftsSave(snapshot: Map<String, String>) {
        val epoch = cacheEpoch.get()
        draftsCacheSaveJob?.cancel()
        draftsCacheSaveJob = viewModelScope.launch {
            delay(DRAFTS_SAVE_DEBOUNCE_MS)
            if (cacheEpoch.get() != epoch || leavingAccount) return@launch
            val accountKey = currentAccountKey()
            if (accountKey.isBlank()) return@launch
            val origin = http.frontUrl
            withContext(Dispatchers.IO) {
                cacheIoLock.withLock {
                    if (cacheEpoch.get() != epoch || leavingAccount) return@withLock
                    localCache.saveDrafts(accountKey, origin, snapshot)
                }
            }
        }
    }

    private fun flushCachesOnBackground() {
        val st = _ui.value
        if (st.authStep != AuthStep.READY || !st.account.signedIn || st.account.name.isNullOrBlank() || leavingAccount) return
        val epoch = cacheEpoch.get()
        val accountKey = currentAccountKey()
        if (accountKey.isBlank()) return
        val origin = http.frontUrl
        val homeSnap = toHomeDiskSnapshot(st)
        val sp = st.activeSpace
        val spaceSnap = if (sp.slug.isNotBlank() && (sp.channels.isNotEmpty() || sp.messagesByChannel.isNotEmpty())) {
            putSpaceMemoryCache(sp)
            toSpaceDiskSnapshot(sp)
        } else null
        val dmsSnap = if (st.dmNotes.isNotEmpty()) CachedDmsSnapshot(
            dmNotes = st.dmNotes,
            dmHasMore = st.dmHasMore,
            syncedIdByDm = st.dmNotes.keys.mapNotNull { id -> dmSyncedId[id]?.let { id to it } }.toMap(),
            syncedAtByDm = st.dmNotes.keys.mapNotNull { id -> dmLastSyncedAtMs[id]?.let { id to it } }.toMap(),
        ) else null
        val draftsSnap = drafts.snapshot()
        homeCacheSaveJob?.cancel()
        spaceCacheSaveJob?.cancel()
        dmsCacheSaveJob?.cancel()
        draftsCacheSaveJob?.cancel()
        viewModelScope.launch(Dispatchers.IO) {
            cacheIoLock.withLock {
                if (cacheEpoch.get() != epoch || leavingAccount) return@withLock
                localCache.saveHome(accountKey, origin, homeSnap)
                spaceSnap?.let { localCache.saveSpace(accountKey, origin, it) }
                dmsSnap?.let { localCache.saveDms(accountKey, origin, it) }
                localCache.saveDrafts(accountKey, origin, draftsSnap)
            }
        }
    }

    private fun hydrateSpaceFromDisk(accountKey: String, cleanSlug: String, base: String): ActiveSpaceState? {
        if (accountKey.isBlank()) return null
        val snap = localCache.loadSpace(accountKey, http.frontUrl, cleanSlug) ?: return null
        val resolvedBase = base.ifBlank { snap.baseUrl }
        val hasEncrypted = snap.messagesByChannel.values.any { list -> list.any { it.e2ee != null } }
        if (hasEncrypted && snap.meMemberId.isNotBlank()) {
            openPlaceE2eeOffline(resolvedBase, snap.meMemberId)
        }
        val decryptedMessages = snap.messagesByChannel.mapValues { (chId, list) ->
            list.map { if (it.e2ee != null) decryptChannelMessage(chId, it, sendSyncOp = false) else it }
        }
        for ((chId, sid) in snap.syncedIdByChannel) {
            if (sid > 0L) channelSyncedId.putIfAbsent("$resolvedBase::$chId", sid)
        }
        for ((chId, ts) in snap.syncedAtByChannel) {
            if (ts > 0L) channelLastSyncedAtMs.putIfAbsent("$resolvedBase::$chId", ts)
        }
        return ActiveSpaceState(
            slug = cleanSlug,
            baseUrl = resolvedBase,
            connected = false,
            meMemberId = snap.meMemberId,
            info = snap.info,
            channels = snap.channels,
            categories = snap.categories,
            roles = snap.roles,
            members = snap.members,
            reads = snap.reads,
            messagesByChannel = decryptedMessages,
            hasMoreByChannel = snap.hasMoreByChannel,
            loadedChannels = decryptedMessages.keys,
        )
    }

    private fun requestChannelSync(channelId: String) {
        val sp = _ui.value.activeSpace
        if (!sp.connected || sp.baseUrl.isBlank()) return
        // Its page around a message is on its way.
        if (channelAround.waitsFor(channelId) != null) return
        val cached = sp.messagesByChannel[channelId].orEmpty()
        val syncKey = "${sp.baseUrl}::$channelId"
        val afterId = deltaSyncCursor(
            cachedCount = cached.size,
            syncedId = channelSyncedId[syncKey],
            lastSyncedAtMs = channelLastSyncedAtMs[syncKey],
            nowMs = System.currentTimeMillis(),
            isLiveSynced = syncKey in syncedChannels,
        )
        if (afterId != null) {
            viewPlaceSocket.requestHistory(channelId, after = afterId)
        } else {
            viewPlaceSocket.requestHistory(channelId)
        }
    }

    private fun requestDmSync(withId: String) {
        if (!homeSocket.connected.value) return
        val cached = _ui.value.dmNotes[withId].orEmpty()
        val afterId = deltaSyncCursor(
            cachedCount = cached.size,
            syncedId = dmSyncedId[withId],
            lastSyncedAtMs = dmLastSyncedAtMs[withId],
            nowMs = System.currentTimeMillis(),
            isLiveSynced = withId in syncedDms,
        )
        if (afterId != null) {
            homeSocket.openConversation(withId, after = afterId)
        } else {
            sendPlainDmOpen(withId)
        }
    }

    fun bootstrap() {
        verifySessionJob?.cancel()
        viewModelScope.launch {
            takeOverLegacyShell()
            val cookie = http.currentCookie()
            if (cookie == null) {
                // Started while this is being built: what follows needs all of it.
                yield()
                if (openOwnServers()) return@launch
                _ui.update { it.copy(authStep = AuthStep.LOADING, authRefusal = null) }
                val front = http.frontInfo()
                _ui.update { it.copy(frontInfo = front, authStep = AuthStep.EMAIL) }
                return@launch
            }

            val accountKey = LocalDiskCache.accountKeyFor(cookie)
            val origin = http.frontUrl
            val initialSlugHint = prefs.lastSpaceSlug?.trim()?.lowercase()?.takeIf { it.isNotEmpty() }
            val hydrated = withContext(Dispatchers.IO) {
                val homeSnap = localCache.loadHome(accountKey, origin)
                val dmsSnap = localCache.loadDms(accountKey, origin)
                val savedDrafts = localCache.loadDrafts(accountKey, origin)
                val targetSlug = initialSlugHint
                    ?.takeIf { s -> homeSnap == null || homeSnap.spaces.isEmpty() || homeSnap.spaces.any { it.slug.equals(s, ignoreCase = true) } }
                    ?: homeSnap?.spaces?.firstOrNull { it.slug == "hub" }?.slug
                    ?: homeSnap?.spaces?.firstOrNull()?.slug
                    ?: initialSlugHint
                val spaceSnap = targetSlug?.let { localCache.loadSpace(accountKey, origin, it) }
                ColdCacheBundle(homeSnap, dmsSnap, savedDrafts, targetSlug, spaceSnap)
            }
            if (hydrated.drafts.isNotEmpty()) drafts.hydrate(hydrated.drafts)

            val cachedHome = hydrated.home
            val canBootOffline = cachedHome != null && cachedHome.account.signedIn && !cachedHome.account.name.isNullOrBlank()
            if (canBootOffline) {
                val cachedMe = cachedHome!!.meAccountId
                val mergedDmE2ee = (if (cachedMe.isNotBlank()) prefs.dmE2eePins(cachedMe) else emptySet()) + cachedHome.dmE2eeTargets
                if (cachedMe.isNotBlank()) {
                    spaceLayoutSync.hydrateOffline(cachedMe)
                    openHomeE2eeOffline(cachedMe)
                }
                hydrated.dms?.syncedIdByDm?.forEach { (id, sid) -> if (sid > 0L) dmSyncedId.putIfAbsent(id, sid) }
                hydrated.dms?.syncedAtByDm?.forEach { (id, ts) -> if (ts > 0L) dmLastSyncedAtMs.putIfAbsent(id, ts) }
                val decryptedDms = hydrated.dms?.dmNotes?.mapValues { (withId, list) ->
                    list.map { if (it.e2ee != null) decryptDirectNote(withId, it, sendSyncOp = false) else it }
                }.orEmpty()
                val decryptedPreviews = decryptLastPreviewsFor(
                    friends = cachedHome.friends,
                    groups = cachedHome.groups,
                    existing = emptyMap(),
                    sendSyncOp = false,
                )
                val hydratedSpace = hydrated.space?.let { snap ->
                    val resolvedBase = snap.baseUrl.ifBlank {
                        (cachedHome.spaces.firstOrNull { it.slug.equals(snap.slug, ignoreCase = true) }
                            ?: SpaceEntry(slug = snap.slug, name = snap.slug)).baseUrl(origin)
                    }
                    val hasEncrypted = snap.messagesByChannel.values.any { l -> l.any { it.e2ee != null } }
                    if (hasEncrypted && snap.meMemberId.isNotBlank()) {
                        openPlaceE2eeOffline(resolvedBase, snap.meMemberId, cachedMe)
                    }
                    val decryptedMsgs = snap.messagesByChannel.mapValues { (chId, list) ->
                        list.map { if (it.e2ee != null) decryptChannelMessage(chId, it, sendSyncOp = false) else it }
                    }
                    snap.syncedIdByChannel.forEach { (chId, sid) -> if (sid > 0L) channelSyncedId.putIfAbsent("$resolvedBase::$chId", sid) }
                    snap.syncedAtByChannel.forEach { (chId, ts) -> if (ts > 0L) channelLastSyncedAtMs.putIfAbsent("$resolvedBase::$chId", ts) }
                    ActiveSpaceState(
                        slug = snap.slug,
                        baseUrl = resolvedBase,
                        connected = false,
                        meMemberId = snap.meMemberId,
                        info = snap.info,
                        channels = snap.channels,
                        categories = snap.categories,
                        roles = snap.roles,
                        members = snap.members,
                        reads = snap.reads,
                        messagesByChannel = decryptedMsgs,
                        hasMoreByChannel = snap.hasMoreByChannel,
                        loadedChannels = decryptedMsgs.keys,
                    )
                } ?: hydrated.targetSlug?.let { slug ->
                    val entry = cachedHome.spaces.firstOrNull { it.slug.equals(slug, ignoreCase = true) }
                        ?: SpaceEntry(slug = slug, name = slug)
                    ActiveSpaceState(
                        slug = slug,
                        baseUrl = entry.baseUrl(origin),
                        connected = false,
                        info = ServerInfo(name = entry.name, icon = entry.icon),
                    )
                } ?: ActiveSpaceState()
                if (hydratedSpace.slug.isNotBlank() && (hydratedSpace.channels.isNotEmpty() || hydratedSpace.messagesByChannel.isNotEmpty())) {
                    putSpaceMemoryCache(hydratedSpace)
                }
                homeSocket.syncVerifiedEncryptedDms(mergedDmE2ee)
                _ui.update {
                    it.copy(
                        authStep = AuthStep.READY,
                        authRefusal = null,
                        account = cachedHome.account,
                        frontInfo = cachedHome.frontInfo,
                        meAccountId = cachedMe,
                        selfStatus = cachedHome.selfStatus,
                        selfMood = cachedHome.selfMood,
                        selfAvatar = cachedHome.selfAvatar,
                        homeConnected = false,
                        spaces = cachedHome.spaces,
                        hubLeft = cachedHome.hubLeft,
                        friends = cachedHome.friends,
                        friendAsks = cachedHome.friendAsks,
                        friendAsked = cachedHome.friendAsked,
                        blockedUsers = cachedHome.blockedUsers,
                        dmPrivacy = cachedHome.dmPrivacy,
                        groups = cachedHome.groups,
                        dmRequests = cachedHome.dmRequests,
                        roomPrefs = cachedHome.roomPrefs.associateBy { rp -> rp.room },
                        dmPrefs = cachedHome.dmPrefs.associateBy { dp -> dp.withId },
                        decryptedLastPreviews = decryptedPreviews,
                        profiles = cachedHome.profiles,
                        catchupItems = cachedHome.catchupItems,
                        catchupServers = cachedHome.catchupServers,
                        catchupLoadedOnce = cachedHome.catchupItems.isNotEmpty() || cachedHome.catchupServers.isNotEmpty(),
                        dmE2eeTargets = mergedDmE2ee,
                        dmNotes = decryptedDms,
                        dmHasMore = hydrated.dms?.dmHasMore.orEmpty(),
                        loadedDms = decryptedDms.keys,
                        activeSpace = hydratedSpace,
                    )
                }
                homeSocket.connect()
                if (hydratedSpace.slug.isNotBlank()) {
                    viewPlaceSocket.connect(
                        serverBase = hydratedSpace.baseUrl,
                        displayName = cachedHome.account.name ?: "",
                        audienceOverride = http.placeAudience(hydratedSpace.slug, hydratedSpace.baseUrl),
                    )
                }
                prewarmRecentSpacesAsync(accountKey, cachedHome.spaces, skipSlug = hydratedSpace.slug)
                verifySessionOnline(initialWarmBoot = true)
                return@launch
            }

            _ui.update { it.copy(authStep = AuthStep.LOADING, authRefusal = null) }
            val front = http.frontInfo()
            _ui.update { it.copy(frontInfo = front) }
            val hadSession = http.currentCookie() != null
            val acct = http.getAccount(prefs.language)
            when {
                acct.signedIn -> {
                    accountVerifiedOnline = true
                    onSignedIn(acct)
                }
                acct.down && http.currentCookie() != null -> _ui.update { it.copy(authStep = AuthStep.OFFLINE) }
                else -> {
                    if (hadSession) resetToSignedOutState() else {
                        forgetWaiting(named = false)
                        clearLocalCache()
                    }
                    _ui.update { it.copy(authStep = AuthStep.EMAIL, frontInfo = front) }
                }
            }
        }
    }

    private fun verifySessionOnline(initialWarmBoot: Boolean = false) {
        if (verifySessionJob?.isActive == true || leavingAccount || http.currentCookie() == null) return
        verifySessionJob = viewModelScope.launch {
            val frontDef = async { http.frontInfo() }
            val acctDef = async { http.getAccount(prefs.language) }
            val front = frontDef.await()
            _ui.update { it.copy(frontInfo = front) }
            val acct = acctDef.await()
            when {
                acct.signedIn -> {
                    accountVerifiedOnline = true
                    applySyncedAccountPrefs(acct.prefs)
                    if (acct.name.isNullOrBlank()) {
                        _ui.update { it.copy(account = acct, authStep = AuthStep.PSEUDO, authRefusal = null) }
                        return@launch
                    }
                    val prevSeen = prefs.seenWhatsNewVersion
                    if (prevSeen.isBlank()) {
                        prefs.seenWhatsNewVersion = BuildConfig.ROOFTOP_VERSION
                    } else if (initialWarmBoot && prevSeen != BuildConfig.ROOFTOP_VERSION) {
                        pendingWhatsNewPrevSeen = prevSeen
                    }
                    _ui.update {
                        it.copy(
                            account = acct,
                            authStep = AuthStep.READY,
                            authRefusal = null,
                        )
                    }
                    scheduleHomeCacheSave()
                    refreshHomeData()
                }
                acct.down -> {
                    // Stay in AuthStep.READY so cached data remains offline-readable; re-verify when network returns.
                    accountVerifiedOnline = false
                }
                else -> {
                    // Server confirmed session is no longer signed in: wipe local cache and return to sign-in.
                    signOut()
                }
            }
        }
    }

    /**
     * First launch after the web shell: its session is taken up, so nobody signs in again, and its vault key is held
     * until the vault says it is locked ([settleLegacyVault]).
     */
    private suspend fun takeOverLegacyShell() {
        val reads = prefs.legacyShellReads
        if (legacyShellState != null || reads >= MAX_LEGACY_SHELL_READS) return
        if (!legacyShell.isPresent()) {
            prefs.legacyShellReads = AppPrefs.LEGACY_SHELL_DONE
            return
        }
        prefs.legacyShellReads = reads + 1
        val left = legacyShell.read()
        if (left == null) {
            AndroidErrorReporter.report("android_legacy_shell", "legacy_shell_unreadable")
            return
        }
        legacyShellState = left
        // Someone who already signed in on this app, then out, is not signed in again with the old session.
        val neverSignedInHere = prefs.seenWhatsNewVersion.isBlank()
        if (http.currentCookie() == null && neverSignedInHere) left.cookie?.let(http::restoreSession)
    }

    /** Opens the vault with the key the web shell kept, as soon as the server has said that it is locked. */
    private fun settleLegacyVault(vaultState: String?) {
        val left = legacyShellState ?: return
        val engine = homeE2ee ?: return
        if (vaultState != "locked" && vaultState != "ready") return
        val key = left.recoveryKeyFor(engine.origin, engine.ownerId)
        legacyShellState = null
        prefs.legacyShellReads = AppPrefs.LEGACY_SHELL_DONE
        val opened = vaultState == "locked" && key != null && runCatching { engine.unlockRecovery(key) }
            .onFailure { AndroidErrorReporter.report("android_legacy_shell", "legacy_vault_key_refused", it) }
            .onSuccess { ops -> ops.forEach { homeSocket.sendE2ee(it) } }
            .isSuccess
        if (opened) {
            refreshE2eeVaultSnapshot()
            redecryptAllDmNotes()
        }
        // A key that was not used stays where it was: it may be the only way back to old messages.
        if (opened || left.recoveryKeys.isEmpty()) viewModelScope.launch { legacyShell.erase() }
    }

    // --- Auth Flow ---

    /** In with no Rooftop account, on the self-hosted servers saved here; false when there is none. */
    fun openOwnServers(): Boolean {
        val servers = _ui.value.savedCustomServers
        val first = servers.firstOrNull { it.slug.equals(prefs.lastSpaceSlug, ignoreCase = true) } ?: servers.firstOrNull() ?: return false
        _ui.update { it.copy(authStep = AuthStep.READY, authRefusal = null, selectedTab = MainTab.SERVERS) }
        selectSpace(first.slug)
        refreshHomeData()
        return true
    }

    /** From one's own servers to the Rooftop sign-in. They stay saved, one tap away. */
    fun openRooftopSignIn() {
        leaveVoice()
        _ui.update { it.copy(authStep = AuthStep.EMAIL, authRefusal = null) }
        viewModelScope.launch {
            val front = http.frontInfo()
            _ui.update { it.copy(frontInfo = front) }
        }
    }

    private fun refuse(refusal: SignInRefusal) = _ui.update { it.copy(authBusy = false, authRefusal = refusal) }

    fun sendLoginCode(email: String) {
        val clean = SignIn.normalizeEmail(email)
        if (_ui.value.authBusy) return
        if (!SignIn.emailFits(clean)) {
            refuse(SignInRefusal(SignInRefusal.Trouble.BAD_EMAIL, SignInRefusal.Asked.EMAIL))
            return
        }
        val again = _ui.value.authStep == AuthStep.CODE
        viewModelScope.launch {
            _ui.update { it.copy(authBusy = true, authRefusal = null, authEmail = clean) }
            val res = http.sendOtp(clean, prefs.language)
            if (res.error != null) {
                refuse(SignInRefusal.of(SignInRefusal.Asked.EMAIL, res))
                res.retryAfter?.takeIf { it > 0 }?.let(::startOtpCooldown)
                return@launch
            }
            // The new code takes the place of the one before.
            _ui.update { it.copy(authBusy = false, authStep = AuthStep.CODE, authCodesSent = it.authCodesSent + 1, authRefusedCode = "") }
            startOtpCooldown(res.cooldownSec ?: 30)
            if (again) showToast(signInWordsFor(stringsFor(prefs.language)).resent)
        }
    }

    fun verifyLoginCode(code: String) {
        val st = _ui.value
        if (st.authBusy || code.length < SignIn.CODE_LENGTH || code == st.authRefusedCode) return
        viewModelScope.launch {
            _ui.update { it.copy(authBusy = true, authRefusal = null) }
            val res = http.verifyOtp(st.authEmail, code, prefs.language)
            if (res.error != null || !res.signedIn) {
                val refusal = SignInRefusal.of(SignInRefusal.Asked.CODE, res)
                if (refusal.endsTheCode) _ui.update { it.copy(authRefusedCode = code) }
                refuse(refusal)
                return@launch
            }
            // Kept on the phone only once asked for, and only an address that signs in.
            if (_ui.value.authRemember) prefs.addRecentEmail(st.authEmail)
            _ui.update { it.copy(authBusy = false, authRemember = false, recentEmails = prefs.recentEmails) }
            onSignedIn(res)
        }
    }

    fun submitPseudo(pseudo: String) {
        val clean = pseudo.trim()
        if (_ui.value.authBusy) return
        if (!SignIn.pseudoFits(clean)) {
            refuse(SignInRefusal(SignInRefusal.Trouble.CHARS, SignInRefusal.Asked.NAME))
            return
        }
        viewModelScope.launch {
            _ui.update { it.copy(authBusy = true, authRefusal = null) }
            val res = http.saveAccount(name = clean, lang = prefs.language)
            if (res.error != null) {
                refuse(SignInRefusal.of(SignInRefusal.Asked.NAME, res))
                return@launch
            }
            _ui.update { it.copy(authBusy = false) }
            onSignedIn(res.copy(signedIn = true, name = res.name ?: clean))
        }
    }

    /** « Change », beside the address: the code goes, and past the code so does the session it opened. */
    fun changeAddress() {
        if (_ui.value.authStep == AuthStep.PSEUDO) signOut()
        else _ui.update { it.copy(authStep = AuthStep.EMAIL, authRefusal = null) }
    }

    fun rememberAddress(on: Boolean) = _ui.update { it.copy(authRemember = on) }

    fun forgetAddress(email: String) {
        prefs.forgetRecentEmail(email)
        _ui.update { it.copy(recentEmails = prefs.recentEmails) }
    }

    /** The refusal was about what was there before. */
    fun forgetRefusal() = _ui.update { it.copy(authRefusal = null) }

    private fun startOtpCooldown(seconds: Int) {
        cooldownJob?.cancel()
        cooldownJob = viewModelScope.launch {
            for (rem in seconds downTo 0) {
                _ui.update { it.copy(otpCooldownSec = rem) }
                if (rem > 0) delay(1000L)
            }
        }
    }

    private fun onSignedIn(acct: AccountInfo) {
        applySyncedAccountPrefs(acct.prefs)
        if (acct.name.isNullOrBlank()) {
            _ui.update { it.copy(account = acct, authStep = AuthStep.PSEUDO, authRefusal = null) }
            return
        }
        val prevSeen = prefs.seenWhatsNewVersion
        if (prevSeen.isBlank()) {
            prefs.seenWhatsNewVersion = BuildConfig.ROOFTOP_VERSION
        } else if (prevSeen != BuildConfig.ROOFTOP_VERSION) {
            pendingWhatsNewPrevSeen = prevSeen
        }
        accountVerifiedOnline = true
        _ui.update { it.copy(account = acct, authStep = AuthStep.READY, authRefusal = null) }
        scheduleHomeCacheSave()
        homeSocket.connect()
        refreshHomeData()
    }

    private fun applySyncedAccountPrefs(remote: AccountPrefs?) {
        val validThemes = setOf("obsidian", "onyx", "sumi", "ruri", "hinoki", "paper", "system")
        var nextPalette = _ui.value.paletteId
        var nextFontScale = _ui.value.fontScale
        var nextStyleView = _ui.value.chatStyleView
        var nextAmbiance = _ui.value.ambianceId
        var seedTheme: String? = null
        var seedFontSize: Int? = null
        var seedStyleView: String? = null
        var seedAmbiance: String? = null

        val remoteTheme = remote?.theme?.trim()?.lowercase()?.let {
            when (it) {
                "dark" -> "obsidian"
                "light" -> "paper"
                else -> it
            }
        }
        if (remoteTheme != null && remoteTheme in validThemes) {
            if (prefs.paletteId != remoteTheme) {
                prefs.paletteId = remoteTheme
                nextPalette = remoteTheme
            }
        } else if (prefs.paletteId != "obsidian" && prefs.paletteId in validThemes) {
            seedTheme = prefs.paletteId
        }

        val remoteFontSize = remote?.fontSize
        if (remoteFontSize != null && remoteFontSize in setOf(12, 14, 16, 18, 20)) {
            val mappedScale = fontSizePxToScale(remoteFontSize)
            if (kotlin.math.abs(prefs.fontScale - mappedScale) > 0.01f) {
                prefs.fontScale = mappedScale
                nextFontScale = mappedScale
            }
        } else {
            val localPx = fontScaleToPx(prefs.fontScale)
            if (localPx != 14) seedFontSize = localPx
        }

        val remoteStyleView = remote?.chatStyleView?.trim()?.lowercase()
        if (remoteStyleView != null && remoteStyleView in setOf("full", "subtle", "sober")) {
            val parsed = ChatStyleView.fromWire(remoteStyleView)
            if (prefs.chatStyleView != parsed.id) {
                prefs.chatStyleView = parsed.id
                nextStyleView = parsed
            }
        } else if (prefs.chatStyleView != "full") {
            seedStyleView = prefs.chatStyleView
        }

        val remoteAmbiance = remote?.ambiance?.trim()?.lowercase()
        if (remoteAmbiance != null) {
            val norm = normalizeAmbianceId(remoteAmbiance)
            if (prefs.ambianceId != norm) {
                prefs.ambianceId = norm
                nextAmbiance = norm
            }
        } else if (prefs.ambianceId != "none") {
            seedAmbiance = normalizeAmbianceId(prefs.ambianceId)
        }

        _ui.update {
            it.copy(
                paletteId = nextPalette,
                fontScale = nextFontScale,
                chatStyleView = nextStyleView,
                ambianceId = nextAmbiance,
            )
        }
        if (seedTheme != null || seedFontSize != null || seedStyleView != null || seedAmbiance != null) {
            syncAccountPrefs(
                AccountPrefs(
                    theme = seedTheme,
                    fontSize = seedFontSize,
                    chatStyleView = seedStyleView,
                    ambiance = seedAmbiance,
                )
            )
        }
    }

    private fun syncAccountPrefs(patch: AccountPrefs) {
        if (http.currentCookie() == null) return
        viewModelScope.launch { http.saveAccount(prefs = patch) }
    }

    private var pendingWhatsNewPrevSeen: String? = null

    private fun notesCacheFile(): File = File(getApplication<Application>().cacheDir, "rooftop-notes.json")

    fun refreshReleaseNotes() =
        viewModelScope.launch {
            val notes = http.fetchReleaseNotes(prefs.language, notesCacheFile())
            val pendingPrev = pendingWhatsNewPrevSeen
            var autoOpen = false
            if (pendingPrev != null) {
                pendingWhatsNewPrevSeen = null
                if (RooftopHttp.hasUnseenNotes(notes, pendingPrev, BuildConfig.ROOFTOP_VERSION)) {
                    autoOpen = true
                } else {
                    // Silent build with no new Android notes: advance seen version without spamming a popup.
                    prefs.seenWhatsNewVersion = BuildConfig.ROOFTOP_VERSION
                }
            }
            _ui.update {
                it.copy(
                    releaseNotes = if (notes.isNotEmpty()) notes else it.releaseNotes,
                    showWhatsNewAuto = it.showWhatsNewAuto || autoOpen,
                )
            }
        }

    fun dismissAutoWhatsNew() {
        pendingWhatsNewPrevSeen = null
        prefs.seenWhatsNewVersion = BuildConfig.ROOFTOP_VERSION
        _ui.update { it.copy(showWhatsNewAuto = false) }
    }

    /** From the engines closing to the signed-out screen: none opens again meanwhile, on a state or a key about to go. */
    private var leavingAccount = false

    fun signOut() {
        if (leavingAccount) return
        leavingAccount = true
        viewModelScope.launch {
            leaveVoice()
            pendingPushToken?.first?.takeIf { it.isNotBlank() }?.let { tok ->
                if (homeSocket.connected.value) {
                    homeSocket.unregisterPushDevice(tok)
                    delay(150L)
                }
            }
            PushService.cancelAllNotifications(getApplication())
            PushService.syncE2eeDmTargets(getApplication(), emptySet())
            homeSocket.syncVerifiedEncryptedDms(emptySet())
            dmE2eeLocalDisabled.clear()
            RooftopVoiceWidgetProvider.clearOnSignOut(getApplication())
            directShareJob?.cancel()
            directShareJob?.join()
            withContext(Dispatchers.Default) { directShareLock.withLock { DirectShareShortcuts.clearAll(getApplication()) } }
            homeE2ee?.wipeOnLogout()
            homeE2ee?.close()
            homeE2ee = null
            placeE2ee?.wipeOnLogout()
            placeE2ee?.close()
            placeE2ee = null
            placeE2eeBase = ""
            e2eeAttachmentDescriptors.clear()
            decryptedMediaCache.clear()
            withContext(Dispatchers.IO) { ViewerFiles.forget(getApplication<Application>().cacheDir) }
            viewPlaceSocket.disconnect()
            voicePlaceSocket.disconnect()
            homeSocket.disconnect()
            outbox.close()
            outboxStore.erase(_ui.value.meAccountId)
            withContext(Dispatchers.IO) { legacyOutboxStore.clear() }
            forgetE2eeStates(forGood = false)
            http.signOut(prefs.language)
            resetToSignedOutState()
        }.invokeOnCompletion { leavingAccount = false }
    }

    /** Whether the service asks why, on deleting. Unknown is no question: it never holds a deletion back. */
    suspend fun goodbye(): Goodbye? = http.getAccount(prefs.language).goodbye

    private fun onRateAsk(ask: String, isHome: Boolean, serverBase: String = "") {
        val clean = ask.trim()
        if (clean.isEmpty()) return
        if (_ui.value.pendingCallRating != null) {
            sendRateSkipFor(PendingCallRating(clean, isHome, serverBase))
            return
        }
        _ui.update { it.copy(pendingCallRating = PendingCallRating(clean, isHome, serverBase)) }
    }

    fun submitCallRating(score: Int, reasons: Set<CallRatingReason>, text: String) {
        val pending = _ui.value.pendingCallRating ?: return
        _ui.update { it.copy(pendingCallRating = null) }
        val clamped = score.coerceIn(0, 5)
        if (clamped <= 1) {
            val why = if (reasons.isNotEmpty()) reasons.joinToString(",") { it.wire } else "none"
            val ctx = if (pending.isHome) "dm" else "room"
            AndroidErrorReporter.report("call_rating_low", "ctx=$ctx score=$clamped reasons=$why")
        }
        if (pending.isHome) {
            homeSocket.sendRate(pending.ask, clamped, reasons, text)
        } else if (pending.serverBase.isNotEmpty() && voiceTargetBase.equals(pending.serverBase, ignoreCase = true)) {
            voicePlaceSocket.sendRate(pending.ask, clamped, reasons, text)
        } else {
            viewPlaceSocket.sendRate(pending.ask, clamped, reasons, text, pending.serverBase)
        }
        showToast(rateWordsFor(stringsFor(prefs.language)).thanks)
    }

    fun dismissCallRating() {
        val pending = _ui.value.pendingCallRating ?: return
        _ui.update { it.copy(pendingCallRating = null) }
        sendRateSkipFor(pending)
    }

    private fun sendRateSkipFor(pending: PendingCallRating) {
        if (pending.isHome) {
            homeSocket.sendRateSkip(pending.ask)
        } else if (pending.serverBase.isNotEmpty() && voiceTargetBase.equals(pending.serverBase, ignoreCase = true)) {
            voicePlaceSocket.sendRateSkip(pending.ask)
        } else {
            viewPlaceSocket.sendRateSkip(pending.ask, pending.serverBase)
        }
    }

    fun deleteAccount(answer: GoodbyeAnswer, onDone: (Boolean, String?) -> Unit) {
        viewModelScope.launch {
            // First of all: refused, the call goes on and the notifications keep coming.
            val diag = if (answer.given) {
                buildString {
                    append("android_sdk=").append(android.os.Build.VERSION.SDK_INT)
                    append(" ws_home=").append(homeSocket.connected.value)
                    append(" ws_place=").append(_ui.value.activeSpace.connected)
                    append(" voice_in_call=").append(voiceState.value.active)
                }
            } else {
                ""
            }
            val res = http.deleteAccount(answer, prefs.language, diag)
            res.onSuccess {
                leavingAccount = true
                leaveVoice()
                // The service forgets this phone with the account; said too to a home that would not know yet, without waiting.
                pendingPushToken?.first?.takeIf { it.isNotBlank() && homeSocket.connected.value }?.let(homeSocket::unregisterPushDevice)
                PushService.cancelAllNotifications(getApplication())
                PushService.syncE2eeDmTargets(getApplication(), emptySet())
                homeSocket.syncVerifiedEncryptedDms(emptySet())
                dmE2eeLocalDisabled.clear()
                RooftopVoiceWidgetProvider.clearOnSignOut(getApplication())
                directShareJob?.cancel()
                directShareJob?.join()
                withContext(Dispatchers.Default) { directShareLock.withLock { DirectShareShortcuts.clearAll(getApplication()) } }
                homeE2ee?.wipeOnLogout()
                homeE2ee?.close()
                homeE2ee = null
                placeE2ee?.wipeOnLogout()
                placeE2ee?.close()
                placeE2ee = null
                placeE2eeBase = ""
                e2eeAttachmentDescriptors.clear()
                decryptedMediaCache.clear()
                withContext(Dispatchers.IO) { ViewerFiles.forget(getApplication<Application>().cacheDir) }
                viewPlaceSocket.disconnect()
                voicePlaceSocket.disconnect()
                homeSocket.disconnect()
                outbox.close()
                outboxStore.erase(_ui.value.meAccountId)
                withContext(Dispatchers.IO) { legacyOutboxStore.clear() }
                forgetE2eeStates(forGood = true)
                resetToSignedOutState()
                val words = goodbyeWordsFor(stringsFor(prefs.language))
                showToast(if (answer.given) "${words.deleted} ${words.thanks}" else words.deleted)
                onDone(true, null)
            }.onFailure { err ->
                onDone(false, err.message ?: "error")
            }
        }.invokeOnCompletion { leavingAccount = false }
    }

    /** Not the caller's to cancel: a card scrolled away still leaves its answer for the next time. */
    suspend fun askLinkPreview(href: String): LinkPreview? = viewModelScope.async {
        previewTarget(href)?.let { http.linkPreview(it) }.also { linkPreviews.keep(href, it) }
    }.await()

    /**
     * What waited to be opened. [named]: an account was left. One still choosing its name only goes back to its address: the
     * link and what was shared are still theirs, but a notification is always for an account that was there before.
     */
    private fun forgetWaiting(named: Boolean) {
        waitingLink.signedOut(named)
        if (named) pendingIncomingShare = null
        pendingPushOpenKey = null
        roomAsked = null
    }

    private fun resetToSignedOutState() {
        forgetWaiting(named = _ui.value.authStep != AuthStep.PSEUDO)
        selfHostProbeJob?.cancel()
        homeCacheSaveJob?.cancel()
        homeCacheSaveJob = null
        spaceCacheSaveJob?.cancel()
        spaceCacheSaveJob = null
        dmsCacheSaveJob?.cancel()
        dmsCacheSaveJob = null
        draftsCacheSaveJob?.cancel()
        draftsCacheSaveJob = null
        verifySessionJob?.cancel()
        verifySessionJob = null
        cancelledOutboxNonces.clear()
        viewModelScope.launch(Dispatchers.IO) { legacyOutboxStore.clear() }
        clearLocalCache()
        reportWait.clear()
        outbox.close()
        linkPreviews.clear()
        drafts.clear()
        drafts = Drafts { scheduleDraftsSave(it) }
        // A feedback begun is not the next person's, nor are the conversations translated for this one.
        feedbackDelivery?.cancel()
        feedbackDelivery = null
        feedbackRetry?.cancel()
        feedbackAttempt = 0
        feedbackQueue.clear()
        prefs.feedbackDraft = ""
        prefs.forgetFriendNotes()
        prefs.forgetDraftTranslateLangs()
        hearing.clear()
        soundbox.forget()
        blockNonce = null
        prefs.autoTranslateChannels = emptySet()
        // « Change » while choosing a name is no sign-out: nobody was in yet, and the servers are of whoever holds the phone.
        val kept = if (_ui.value.authStep == AuthStep.PSEUDO) _ui.value.savedCustomServers else emptyList()
        prefs.savedCustomServers = kept
        pendingSelfHostAddedUrl = null
        pendingSelfHostAdmin = null
        forgetTranslations()
        feedbackId = newFeedbackId()
        spaceLayoutSync.clear()
        prefs.forgetSentPlaces()
        quickVoiceJob?.cancel()
        firstVoiceAt = null
        _ui.update {
            RooftopUiState(
                authStep = AuthStep.EMAIL,
                paletteId = prefs.paletteId,
                language = prefs.language,
                translateLang = prefs.translateLang,
                translateOn = prefs.translateOn,
                recentTranslateLangs = prefs.recentTranslateLangs,
                autoTranslateChannels = prefs.autoTranslateChannels,
                defaultSpeakerOn = prefs.defaultSpeakerOn,
                cameraQuality = CameraQuality.of(prefs.cameraQuality),
                allowVoiceInClips = prefs.allowVoiceInClips,
                fontScale = prefs.fontScale,
                recentEmails = prefs.recentEmails,
                savedCustomServers = kept,
                // Counted on, or the next message could pass for the last one shown.
                toastSeq = it.toastSeq,
            )
        }
    }

    // --- Home & Space Navigation ---

    fun selectTab(tab: MainTab) {
        val cur = _ui.value
        if (tab !in cur.tabs) return
        val alreadyHere = cur.selectedTab == tab &&
            cur.lookedRoom == null &&
            cur.openChannelId == null &&
            cur.openDmId == null &&
            !cur.voiceScreenOpen
        if (!alreadyHere) {
            _ui.update { it.copy(selectedTab = tab, lookedRoom = null, openChannelId = null, openDmId = null, voiceScreenOpen = false) }
        }
        if (tab == MainTab.HOME) {
            val stale = !cur.catchupLoadedOnce || (System.currentTimeMillis() - lastHomeRefreshAtMs) >= HOME_REFRESH_MIN_AGE_MS
            if (stale) refreshHomeData()
        }
    }

    fun pullHome() {
        _ui.update { it.copy(homePulled = true) }
        refreshHomeData(force = true).invokeOnCompletion { _ui.update { it.copy(homePulled = false) } }
    }

    fun refreshHomeData(force: Boolean = false) =
        viewModelScope.launch {
            if (!force && lastHomeRefreshAtMs > 0L && (System.currentTimeMillis() - lastHomeRefreshAtMs) < 1_500L) {
                return@launch
            }
            lastHomeRefreshAtMs = System.currentTimeMillis()
            refreshCatchup()
            val notes = http.fetchReleaseNotes(prefs.language, notesCacheFile())
            val pendingPrev = pendingWhatsNewPrevSeen
            var autoOpen = false
            if (pendingPrev != null) {
                pendingWhatsNewPrevSeen = null
                if (RooftopHttp.hasUnseenNotes(notes, pendingPrev, BuildConfig.ROOFTOP_VERSION)) {
                    autoOpen = true
                } else {
                    prefs.seenWhatsNewVersion = BuildConfig.ROOFTOP_VERSION
                }
            }
            _ui.update {
                it.copy(
                    releaseNotes = if (notes.isNotEmpty()) notes else it.releaseNotes,
                    showWhatsNewAuto = it.showWhatsNewAuto || autoOpen,
                )
            }
            scheduleHomeCacheSave()
            publishDirectShareShortcuts()
        }

    /** Friends moved between rooms: what the home says of the servers follows, without the rest of it. */
    fun friendsMoved(serverSlug: String?) {
        viewModelScope.launch {
            refreshCatchup()
            if (serverSlug != null) refreshCatchupForServer(serverSlug)
        }
    }

    private var feedToldAs = ""

    private suspend fun refreshCatchup() {
        if (http.currentCookie() == null) return
        val epoch = cacheEpoch.get()
        val catchup = http.fetchCatchupOrNull(prefs.language)
        // Signed out meanwhile: it is the feed of the account before.
        if (cacheEpoch.get() != epoch || leavingAccount) return
        _ui.update {
            it.copy(
                catchupItems = catchup?.items ?: it.catchupItems,
                catchupServers = catchup?.servers ?: it.catchupServers,
                catchupLoadedOnce = true,
                catchupError = catchup == null,
            )
        }
        if (catchup == null) return
        RooftopVoiceWidgetProvider.updateFromCatchup(getApplication(), catchup.items)
        val st = _ui.value
        // « j0 »: nothing to catch up on yet, and no friend.
        val told = if (catchup.items.isNotEmpty() || st.friends.any { !it.official }) "normal" else if (st.homeConnected) "j0" else return
        if (told != feedToldAs) countUse("ux_feed_loaded", told)
        feedToldAs = told
    }

    /** Refetch catch-up scoped to one server slug (matching Web/Desktop) and merge its rooms into the cached feed. */
    fun toggleHomeCatchupServerHidden(slug: String) {
        val clean = slug.trim().lowercase()
        if (clean.isEmpty()) return
        val current = _ui.value.homeCatchupHiddenServers
        val next = if (clean in current) {
            current - clean
        } else if (current.size < AppPrefs.HOME_CATCHUP_HIDDEN_MAX) {
            current + clean
        } else {
            current
        }
        val normalized = AppPrefs.normalizeHiddenCatchupServers(next.sorted()).toSet()
        prefs.homeCatchupHiddenServers = normalized
        _ui.update { it.copy(homeCatchupHiddenServers = normalized) }
    }

    fun resetHomeCatchupHiddenServers() {
        prefs.homeCatchupHiddenServers = emptySet()
        _ui.update { it.copy(homeCatchupHiddenServers = emptySet()) }
    }

    fun refreshCatchupForServer(serverSlug: String?) {
        val clean = serverSlug?.trim()?.takeIf { it.isNotEmpty() }
        if (clean == null) {
            refreshHomeData()
            return
        }
        viewModelScope.launch {
            val epoch = cacheEpoch.get()
            val fresh = http.fetchCatchupOrNull(prefs.language, serverSlug = clean)
            if (cacheEpoch.get() != epoch || leavingAccount) return@launch
            if (fresh != null) {
                _ui.update { st ->
                    val others = st.catchupItems.filterNot { it.serverSlug == clean }
                    st.copy(
                        catchupItems = others + fresh.items,
                        catchupServers = if (fresh.servers.isNotEmpty()) fresh.servers else st.catchupServers,
                        catchupLoadedOnce = true,
                        catchupError = false,
                    )
                }
                scheduleHomeCacheSave()
            } else {
                _ui.update { it.copy(catchupLoadedOnce = true, catchupError = true) }
            }
        }
    }

    /** Once connected, the server says again which calls ring: the others ended while this phone was away. */
    private fun stopEndedCallsSoon() {
        endedCallsJob?.cancel()
        endedCallsJob = viewModelScope.launch {
            delay(ENDED_CALLS_WAIT_MS)
            if (_ui.value.homeConnected) PushService.cancelEndedCalls(getApplication(), ringingCalls.toSet())
        }
    }

    private fun publishDirectShareShortcuts() {
        if (leavingAccount) return
        val st = _ui.value
        if (st.authStep != AuthStep.READY || st.meAccountId.isBlank()) return
        val appCtx = getApplication<Application>()
        val meId = st.meAccountId
        val friends = st.friends
        val groups = st.groups
        val catchup = st.catchupItems
        val blockedIds = st.blockedUsers.mapTo(HashSet()) { it.id }
        val sig = buildString {
            append(meId).append('|')
            for (f in friends) append(f.id).append(':').append(f.shownName).append(':').append(f.avatar.orEmpty()).append(',')
            append('|')
            for (g in groups) append(g.id).append(':').append(g.name).append(':').append(g.icon.orEmpty()).append(',')
            append('|')
            for (b in blockedIds.sorted()) append(b).append(',')
        }
        if (sig == lastPublishedShortcutsSig) return
        lastPublishedShortcutsSig = sig
        directShareJob?.cancel()
        directShareJob = viewModelScope.launch(Dispatchers.Default) {
            // Publishing does not stop halfway: an older list must not land after a newer one.
            directShareLock.withLock {
                DirectShareShortcuts.publishTargets(
                    context = appCtx,
                    meAccountId = meId,
                    friends = friends,
                    groups = groups,
                    catchup = catchup,
                    blockedIds = blockedIds,
                )
            }
        }
    }

    private fun customServerBySlug(slug: String): SavedCustomServer? =
        _ui.value.savedCustomServers.firstOrNull { it.slug.equals(slug.trim(), ignoreCase = true) }

    private fun customServerByUrl(url: String): SavedCustomServer? {
        val norm = url.trim().lowercase().trimEnd('/')
        return _ui.value.savedCustomServers.firstOrNull { it.url.trim().lowercase().trimEnd('/') == norm }
    }

    /** Where a server answers, the one of the list first: it writes its own name as it wants. */
    internal fun addressOf(slug: String): String =
        customServerBySlug(slug)?.url
            ?: (_ui.value.spaces.firstOrNull { it.slug.equals(slug, ignoreCase = true) } ?: SpaceEntry(slug = slug, name = slug)).baseUrl(http.frontUrl)

    fun selectSpace(
        slug: String,
        openChannelId: String? = null,
        invite: String? = null,
        password: String? = null,
        admin: String? = null,
        rejoin: Boolean = false,
        roomKey: String? = null,
        messageId: Long? = null,
        look: Boolean = false,
        /** Signed in anew there: the connection made before knows nothing of it. */
        newSession: Boolean = false,
    ) {
        val cleanSlug = slug.trim().lowercase()
        if (cleanSlug.isEmpty()) return
        val custom = customServerBySlug(cleanSlug)
        val isCustom = custom != null || isCustomSpaceSlug(cleanSlug)
        val base = custom?.url ?: addressOf(cleanSlug)
        val effInvite = invite ?: custom?.invite
        val effPassword = password ?: custom?.password
        val cleanRoomKey = roomKey?.trim()?.takeIf { it.isNotEmpty() }
        prefs.lastSpaceSlug = cleanSlug
        // Another server was chosen meanwhile.
        firstVoiceAt = null

        val forceReconnect = !invite.isNullOrBlank() || !password.isNullOrBlank() || !admin.isNullOrBlank() || rejoin || newSession
        val asked = openChannelId?.let { RoomAsked(base, it, cleanRoomKey, messageId, look) }
        val alreadySame = !forceReconnect && _ui.value.activeSpace.baseUrl == base && _ui.value.activeSpace.connected
        if (alreadySame) {
            if (asked != null) {
                roomAsked = null
                when (_ui.value.activeSpace.channels.stepTo(asked)) {
                    RoomStep.OPEN -> openAsked(asked)
                    RoomStep.UNLOCK -> unlockAsked(asked)
                    RoomStep.GONE -> roomGone()
                }
            }
            return
        }
        if (asked != null || !roomAsked?.base.equals(base, ignoreCase = true)) roomAsked = asked
        channelAround.clear()
        val prevSpace = _ui.value.activeSpace
        val prevBase = prevSpace.baseUrl
        val targetWarmConnected = !forceReconnect && viewPlaceSocket.isWarmConnected(base)
        if (prevBase.isNotBlank() && prevBase != base) {
            // Preserve previous server's outbox across server switches; only unseal if outgoing server is not warm-connected.
            if (!viewPlaceSocket.isWarmConnected(prevBase)) {
                outbox.unsealPlace(prevBase)
                outbox.pump()
            }
            if (prevSpace.slug.isNotBlank() && (prevSpace.channels.isNotEmpty() || prevSpace.messagesByChannel.isNotEmpty())) {
                putSpaceMemoryCache(prevSpace)
                persistSpaceSnapshotAsync(prevSpace)
            }
        }
        serverWait.silent()
        val spaceEntry = custom?.let { SpaceEntry(slug = it.slug, name = it.name, icon = it.icon, customUrl = it.url) }
            ?: _ui.value.spaces.firstOrNull { it.slug.equals(cleanSlug, ignoreCase = true) }
        // RAM-only lookup on Main thread (0ms tap latency); on RAM miss, hydrate disk + E2EE off Main thread.
        val cachedInRam = getSpaceMemoryCache(cleanSlug)
        val hydrated = cachedInRam
            ?: ActiveSpaceState(
                slug = cleanSlug,
                baseUrl = base,
                info = spaceEntry?.let { ServerInfo(name = it.name, icon = it.icon) } ?: ServerInfo(),
            )
        // A locked room not told yet is opened once its key was taken.
        val shown = openChannelId
            ?.takeUnless { cleanRoomKey != null && !hydrated.channels.know(it) }
            ?.let { if (look) RoomShown(null, looked = it) else hydrated.channels.shownFor(it) }
        val resolvedOpenChannel = shown?.conversation
        val nextSpace = hydrated.copy(
            slug = cleanSlug,
            baseUrl = base,
            connected = targetWarmConnected,
            typingByChannel = emptyMap(),
            uploadToken = null,
            refused = null,
        )
        _ui.update {
            it.copy(
                activeSpace = nextSpace,
                openChannelId = resolvedOpenChannel,
                lookedRoom = shown?.looked,
                openDmId = if (shown != null) null else it.openDmId,
                voiceScreenOpen = if (shown != null) false else it.voiceScreenOpen,
                ledSomewhere = if (shown != null) it.ledSomewhere + 1 else it.ledSomewhere,
                stagedAttachments = emptyList(),
            )
        }
        if (cachedInRam == null) {
            scheduleAsyncSpaceHydrate(
                accountKey = currentAccountKey(),
                cleanSlug = cleanSlug,
                base = base,
                openChannelId = openChannelId,
                cleanRoomKey = cleanRoomKey,
                look = look,
            )
        }
        viewPlaceSocket.connect(
            serverBase = base,
            displayName = custom?.accountName ?: _ui.value.account.name ?: "",
            invite = effInvite,
            password = effPassword,
            admin = admin,
            audienceOverride = if (isCustom) null else http.placeAudience(cleanSlug, base),
            useAccountPass = !isCustom,
            accountCookie = custom?.accountCookie,
            rejoin = rejoin,
            forceReconnect = forceReconnect,
        )
    }

    /** Hydrates an uncached space (disk JSON + E2EE decryption) strictly on Dispatchers.IO. */
    private fun scheduleAsyncSpaceHydrate(
        accountKey: String,
        cleanSlug: String,
        base: String,
        openChannelId: String?,
        cleanRoomKey: String?,
        look: Boolean,
    ) {
        if (accountKey.isBlank()) return
        val epoch = cacheEpoch.get()
        spaceHydrateJob?.cancel()
        spaceHydrateJob = viewModelScope.launch {
            val loaded = withContext(Dispatchers.IO) {
                hydrateSpaceFromDisk(accountKey, cleanSlug, base)
            } ?: return@launch
            if (cacheEpoch.get() != epoch || leavingAccount) return@launch
            putSpaceMemoryCache(loaded)
            val cur = _ui.value
            if (!cur.activeSpace.slug.equals(cleanSlug, ignoreCase = true)) return@launch
            if (cur.activeSpace.connected || cur.activeSpace.channels.isNotEmpty()) return@launch
            val shown = openChannelId
                ?.takeUnless { cleanRoomKey != null && !loaded.channels.know(it) }
                ?.let { if (look) RoomShown(null, looked = it) else loaded.channels.shownFor(it) }
            val resolvedOpen = shown?.conversation ?: cur.openChannelId
            _ui.update { st ->
                if (!st.activeSpace.slug.equals(cleanSlug, ignoreCase = true) || st.activeSpace.connected || st.activeSpace.channels.isNotEmpty()) {
                    st
                } else {
                    st.copy(
                        activeSpace = loaded.copy(
                            slug = cleanSlug,
                            baseUrl = base,
                            connected = st.activeSpace.connected,
                            typingByChannel = st.activeSpace.typingByChannel,
                            uploadToken = st.activeSpace.uploadToken,
                        ),
                        openChannelId = resolvedOpen,
                        lookedRoom = shown?.looked ?: st.lookedRoom,
                    )
                }
            }
        }
    }

    /** Background-prewarms up to 6 recent spaces into RAM so server taps hit RAM on Frame 0. */
    private fun prewarmRecentSpacesAsync(accountKey: String, spaces: List<SpaceEntry>, skipSlug: String) {
        if (accountKey.isBlank() || spaces.isEmpty()) return
        val epoch = cacheEpoch.get()
        val origin = http.frontUrl
        val targets = spaces
            .asSequence()
            .map { it.slug.trim().lowercase() to it.baseUrl(origin) }
            .filter { (slug, _) -> slug.isNotBlank() && !slug.equals(skipSlug, ignoreCase = true) && getSpaceMemoryCache(slug) == null }
            .take(6)
            .toList()
        if (targets.isEmpty()) return
        spacePrewarmJob?.cancel()
        spacePrewarmJob = viewModelScope.launch(Dispatchers.IO) {
            for ((slug, base) in targets) {
                if (cacheEpoch.get() != epoch || leavingAccount) break
                if (getSpaceMemoryCache(slug) != null) continue
                val loaded = hydrateSpaceFromDisk(accountKey, slug, base) ?: continue
                if (cacheEpoch.get() != epoch || leavingAccount) break
                putSpaceMemoryCache(loaded)
            }
        }
    }

    /** False before the list of servers came: what shows is not one's own yet. */
    fun changeSpaceRail(items: List<SpaceRailItem>): Boolean =
        _ui.value.spaces.isNotEmpty() && spaceLayoutSync.change(items)

    fun toggleSpaceFolder(id: String) = spaceLayoutSync.toggle(id)

    fun markSpacesRead(slugs: List<String>) {
        if (slugs.isEmpty()) return
        val slugSet = slugs.map { it.trim().lowercase() }.filter { it.isNotEmpty() }.toSet()
        if (slugSet.isEmpty()) return
        _ui.update { st ->
            val nextSpaces = st.spaces.map { sp ->
                if (sp.slug.lowercase() in slugSet) sp.copy(unread = 0, mentions = 0) else sp
            }
            val clearActive = st.activeSpace.slug.lowercase() in slugSet
            val nextReads = if (clearActive) {
                st.activeSpace.reads.mapValues { (_, r) -> r.copy(unread = 0, tagged = 0) }
            } else st.activeSpace.reads
            st.copy(
                spaces = nextSpaces,
                activeSpace = if (clearActive) st.activeSpace.copy(reads = nextReads) else st.activeSpace,
            )
        }
        for (slug in slugSet) {
            PushService.cancelForServer(getApplication(), addressOf(slug))
            homeSocket.markSpaceRead(slug)
        }
    }

    fun rulesRead(space: ActiveSpaceState): String = prefs.rulesRead(rulesReadKey(space.baseUrl, space.meMemberId))

    fun readRules(space: ActiveSpaceState) = prefs.keepRulesRead(rulesReadKey(space.baseUrl, space.meMemberId), rulesStamp(space.info.rules))

    fun markActiveSpaceAllRead() {
        val sp = _ui.value.activeSpace
        if (sp.slug.isBlank()) return
        _ui.update { st ->
            val nextReads = st.activeSpace.reads.mapValues { (_, r) -> r.copy(unread = 0, tagged = 0) }
            val nextActive = st.activeSpace.copy(reads = nextReads)
            st.copy(
                activeSpace = nextActive,
                spaces = reconcileSpacesWithActiveReads(st.spaces, nextActive, st.roomNotifyPrefs),
            )
        }
        if (sp.baseUrl.isNotBlank()) {
            PushService.cancelForServer(getApplication(), sp.baseUrl)
        }
        if (sp.connected) {
            viewPlaceSocket.markAllRead()
        } else {
            homeSocket.markSpaceRead(sp.slug)
        }
    }

    fun openChannel(channelId: String, message: Long? = null) {
        val sp = _ui.value.activeSpace
        val shown = sp.channels.shownFor(channelId)
        val textId = shown.conversation ?: return lookAtRoom(shown.looked)
        _ui.update { st ->
            val old = st.activeSpace.reads[textId] ?: ChannelRead(textId)
            val nextReads = st.activeSpace.reads + (textId to old.copy(unread = 0, tagged = 0))
            val nextActive = st.activeSpace.copy(reads = nextReads)
            st.copy(
                openChannelId = textId,
                lookedRoom = null,
                openDmId = null,
                stagedAttachments = emptyList(),
                searchResults = emptyList(),
                searchResultsFor = null,
                activeSpace = nextActive,
                spaces = reconcileSpacesWithActiveReads(st.spaces, nextActive, st.roomNotifyPrefs),
            )
        }
        if (sp.baseUrl.isNotBlank()) {
            PushService.cancelForRoom(getApplication(), textId, sp.baseUrl)
            if (channelId != textId) PushService.cancelForRoom(getApplication(), channelId, sp.baseUrl)
        }
        if (sp.connected) {
            bringChannel(textId, message)
            viewPlaceSocket.markRead(textId, MAX_SAFE_READ_ID)
        } else message?.let(::triggerHighlightMessage)
    }

    /** Its server has it: it opens, on the message asked for if any. */
    private fun openAsked(asked: RoomAsked) {
        _ui.update { it.leadsToRoom() }
        if (asked.look) lookAtRoom(asked.room) else openChannel(asked.room, asked.message)
    }

    private fun unlockAsked(asked: RoomAsked) {
        roomAsked = asked
        viewPlaceSocket.unlockRoom(asked.room, asked.key.orEmpty())
    }

    /** Its server does not tell it: never an empty conversation instead. A room one has no key for is not told either, unless [sure]. */
    private fun roomGone(sure: Boolean = false) {
        _ui.update { it.copy(openChannelId = null, lookedRoom = null) }
        val words = roomWordsFor(stringsFor(prefs.language))
        showToast(if (sure) words.gone else words.goneOrLocked)
    }

    private fun lookAtRoom(room: String?) {
        _ui.update { it.copy(selectedTab = MainTab.SERVERS, lookedRoom = room, openChannelId = null, openDmId = null) }
        if (room != null) PushService.cancelForRoom(getApplication(), room, _ui.value.activeSpace.baseUrl)
    }

    fun forgetLookedRoom() = _ui.update { it.copy(lookedRoom = null) }

    fun closeChannel() {
        _ui.update { it.copy(openChannelId = null, stagedAttachments = emptyList(), searchResults = emptyList(), searchResultsFor = null) }
    }

    /** [callStillRings]: opened from a call that was not answered yet, which keeps ringing. */
    fun openDm(withId: String, callStillRings: Boolean = false) {
        _ui.update { st ->
            st.copy(
                openDmId = withId,
                openChannelId = null,
                lookedRoom = null,
                stagedAttachments = emptyList(),
                dmSearchResults = emptyList(),
                dmSearchResultsFor = null,
                friends = st.friends.map { if (it.id == withId) it.copy(unread = 0) else it },
                groups = st.groups.map { if (it.id == withId) it.copy(unread = 0) else it },
            )
        }
        PushService.cancelForKey(getApplication(), "dm:$withId", callStillRings)
        if (_ui.value.homeConnected) {
            requestDmSync(withId)
            homeSocket.markRead(withId)
        }
    }

    fun closeDm() {
        _ui.update { it.copy(openDmId = null, stagedAttachments = emptyList(), dmSearchResults = emptyList(), dmSearchResultsFor = null) }
    }

    fun openCatchupItem(item: CatchupChannelItem) {
        _ui.update { it.copy(selectedTab = MainTab.SERVERS) }
        selectSpace(item.serverSlug, openChannelId = item.textChannelId.ifBlank { item.channelId })
    }

    fun joinVoiceFromCatchup(item: CatchupChannelItem) {
        joinVoiceBySlugAndChannel(
            slug = item.serverSlug,
            channelId = item.channelId,
            titleHint = item.channelName,
            serverNameHint = item.serverName,
        )
    }

    /** Goes where a friend talks. False when their server is not one this app knows. */
    fun joinFriend(friend: Person): Boolean {
        val where = friend.where ?: return false
        val slug = slugAt(where.base, http.frontUrl, _ui.value.spaces, _ui.value.savedCustomServers) ?: return false
        val roomId = where.roomId
        if (roomId.isNullOrBlank()) {
            _ui.update { it.copy(selectedTab = MainTab.SERVERS) }
            selectSpace(slug)
        } else joinVoiceBySlugAndChannel(slug, roomId, where.room, where.server)
        return true
    }

    fun joinVoiceBySlugAndChannel(
        slug: String,
        channelId: String,
        titleHint: String? = null,
        serverNameHint: String? = null,
        cutBy: CutBy? = null,
    ) {
        val cleanSlug = slug.trim().lowercase()
        val cleanChannel = channelId.trim()
        if (cleanSlug.isEmpty() || cleanChannel.isEmpty()) return
        val spaceEntry = _ui.value.spaces.firstOrNull { it.slug.equals(cleanSlug, ignoreCase = true) }
        val knownCustom = customServerBySlug(cleanSlug) != null
        if (!isValidSpaceSlug(cleanSlug) && spaceEntry == null && !knownCustom) return
        val base = addressOf(cleanSlug)
        // The rooms of a server that is not on screen are only known once it answers.
        val rooms = _ui.value.let { if (it.activeSpace.baseUrl == base) it.activeSpace.channels else if (it.voiceSpaceBaseUrl == base) it.voiceSpaceChannels else emptyList() }
        val title = titleHint?.takeIf { it.isNotBlank() } ?: voiceTitle(cleanChannel, rooms)
        val subtitle = serverNameHint?.takeIf { it.isNotBlank() } ?: spaceEntry?.name ?: customServerBySlug(cleanSlug)?.name ?: cleanSlug
        connectVoiceOnPlace(
            slug = cleanSlug,
            baseUrl = base,
            channelId = cleanChannel,
            title = title,
            subtitle = subtitle,
            startMuted = mutedOnArrival(cleanChannel, rooms),
            cutBy = keptCut() ?: cutBy,
        )
    }

    // --- The other of a conversation between two (ui/DmInfo.kt) ---

    fun askMutuals(person: String) = homeSocket.askMutuals(person)

    fun friendNote(id: String): String = prefs.friendNote(id)

    fun setFriendNote(id: String, words: String) = prefs.setFriendNote(id, words)

    /** The server at [address], or straight into a room of it. False when only a browser opens it: it is not of Rooftop. */
    fun goToServer(address: String, room: WhereInfo? = null): Boolean {
        val slug = slugAt(address, http.frontUrl, _ui.value.spaces, _ui.value.savedCustomServers) ?: return false
        if (room?.roomId != null) {
            joinVoiceBySlugAndChannel(slug, room.roomId, room.room, room.server)
        } else {
            selectTab(MainTab.SERVERS)
            selectSpace(slug)
        }
        return true
    }

    fun inviteToRoom(withId: String, room: Channel) {
        val sp = _ui.value.activeSpace
        val link = buildServerInviteUrl(http.siteUrl, sp.slug, sp.inviteCode, customBase = sp.baseUrl.takeIf { isCustomSpaceSlug(sp.slug) })
        sendDmMessage(withId, roomInvite(dmWordsFor(stringsFor(prefs.language)).come, room, sp.info.name, link))
    }

    /** A ready-made voice room of the home: the open one of that name on the server on screen, else a new one. */
    fun startRoom(name: String, topic: String, reuse: Boolean, onDone: (String?) -> Unit) {
        val sp = _ui.value.activeSpace
        val open = if (reuse) roomToReuse(name, sp.channels, sp.info) else null
        if (open == null) return launchRoom(ServerChange.NewRoom("voice", name, topic, null, false, sp.channels.mapTo(HashSet()) { it.id }), onDone)
        countUse("feat_quick_launch", "starter")
        joinVoiceChannel(open)
        onDone(null)
    }

    /** A room made from the home; a voice room is then entered (`createRoom` in `src/app/shell/index.ts`). */
    fun launchRoom(asked: ServerChange, onDone: (String?) -> Unit) {
        countUse("feat_quick_launch", "starter")
        val during = voiceEngine.state.value.call
        changeServer(asked) { why ->
            // A call answered meanwhile is not left for it: the room is there, in the list.
            if (why == null && asked is ServerChange.NewRoom && asked.kind == "voice" && voiceEngine.state.value.call == during) {
                asked.roomIn(_ui.value.activeSpace.shown())?.let(::joinVoiceChannel)
            }
            onDone(why)
        }
    }

    // --- Space & Channel Creation ---

    /** [onDone] gets null once the server is open, or why there is none. */
    fun createServer(name: String, isPrivate: Boolean, onDone: (String?) -> Unit) {
        viewModelScope.launch {
            makeServer(name, isPrivate, "add_space_create").onSuccess { slug ->
                countChoice("created")
                showToast(stringsFor(prefs.language).serverCreated)
                selectSpace(slug)
                onDone(null)
            }.onFailure { onDone(addServerWordsFor(stringsFor(prefs.language)).why(createRefusal(it))) }
        }
    }

    /** Its slug: the one just made, or the one whose answer was lost on the way. */
    private suspend fun makeServer(name: String, isPrivate: Boolean, reportAs: String): Result<String> {
        val asked = http.createPlace(name, isPrivate, prefs.language).map {
            spaceSlugFromAddress(it, http.frontUrl) ?: RooftopHttp.audienceOf(it).substringBefore('.')
        }
        val refusal = createRefusal(asked.exceptionOrNull() ?: return asked)
        madeAnyway(refusal.trouble, name, _ui.value.spaces)?.let { return Result.success(it.slug) }
        countChoice("error")
        refusal.report?.let { AndroidErrorReporter.report(reportAs, it) }
        return asked
    }

    /** What is chosen on the page that adds a server, counted like on the web and the desktop. */
    private fun countChoice(detail: String) = countUse("ux_onboarding_choice", detail)

    fun countUse(event: String, detail: String) {
        viewModelScope.launch { http.countUse(event, detail) }
    }

    /** The server whose first voice room is entered once it answers. */
    private var firstVoiceAt: VoiceWait? = null
    private var quickVoiceJob: Job? = null

    /**
     * A voice room in one tap (`launchQuickVoiceRoom` in `src/app/spaces/first-launch.ts`): one's own server, or a private one
     * made on the spot, its first voice room, and the link of that room copied. [onDone] as in [createServer].
     */
    fun launchQuickVoice(onDone: (String?) -> Unit) {
        if (quickVoiceJob?.isActive == true) return
        countChoice("quick_voice")
        val during = voiceEngine.state.value.call
        quickVoiceJob = viewModelScope.launch {
            val words = addServerWordsFor(stringsFor(prefs.language))
            val st = _ui.value
            val own = ownedServerToReuse(st.spaces)?.slug
            if (own == null && st.spaces.isEmpty() && !st.homeConnected) {
                // Whether one has a server is not known yet: making a second one is worse than waiting.
                onDone(words.unreachable)
                return@launch
            }
            val slug = own ?: makeServer(
                quickVoiceRoomName(st.account.name.orEmpty(), prefs.language.startsWith("fr")), true, "onboarding_create",
            ).getOrElse {
                onDone(words.whyNoVoice(createRefusal(it)))
                return@launch
            }
            // A call answered while the server was being made is not left for its room.
            if (voiceEngine.state.value.call == during) openFirstVoice(slug)
            onDone(null)
        }
    }

    private fun openFirstVoice(slug: String) {
        _ui.update { it.copy(selectedTab = MainTab.SERVERS) }
        selectSpace(slug)
        if (_ui.value.activeSpace.connected) return enterFirstVoice()
        val asked = VoiceWait(_ui.value.activeSpace.baseUrl, SystemClock.elapsedRealtime()) { openFirstVoice(slug) }
        firstVoiceAt = asked
        viewModelScope.launch {
            delay(VOICE_WAIT_MS)
            if (firstVoiceAt !== asked) return@launch
            firstVoiceAt = null
            sayNotAnswered(asked.retry)
        }
    }

    private fun enterFirstVoice() {
        firstVoiceAt = null
        val sp = _ui.value.activeSpace
        val room = firstVoiceRoom(sp.channels, sp.info) ?: return
        joinVoiceChannel(room)
        val link = roomLink(buildServerInviteUrl(http.siteUrl, sp.slug, sp.inviteCode), room)
        getApplication<Application>().getSystemService(ClipboardManager::class.java)?.setPrimaryClip(ClipData.newPlainText("Rooftop", link))
        showToast(addServerWordsFor(stringsFor(prefs.language)).linkCopied)
        countChoice("quick_voice_ready")
        viewModelScope.launch { http.countUse("ux_invite_funnel", "copied_room") }
    }

    private var discoverJob: Job? = null

    fun loadDiscoverPlaces(query: String = "") {
        val asked = query.trim()
        discoverJob?.cancel()
        _ui.update { it.copy(discoverLoad = ListLoad.LOADING) }
        discoverJob = viewModelScope.launch {
            // Wait for the typing to pause before asking.
            if (asked.isNotEmpty()) delay(250L)
            val list = http.discoverPlaces(asked)
            _ui.update { it.copy(discoverPlaces = list.orEmpty(), discoverLoad = loadOf(list), discoverQuery = asked) }
        }
    }

    /** A public server of the list: joined, or opened when one is already in. */
    fun openPublicServer(slug: String) {
        val st = _ui.value
        val clean = slug.lowercase()
        if (clean !in serversOneIsIn(st.spaces, st.hubLeft)) {
            countChoice("directory_join")
            if (clean != OFFICIAL_SLUG) homeSocket.joinSpace(clean)
        }
        enterServer(slug)
    }

    /** Asked for by name: whoever left the official server comes back to it. */
    private fun enterServer(slug: String, openChannelId: String? = null, invite: String? = null, roomKey: String? = null, messageId: Long? = null) =
        selectSpace(
            slug = slug,
            openChannelId = openChannelId,
            invite = invite,
            rejoin = _ui.value.hubLeft && slug.equals(OFFICIAL_SLUG, ignoreCase = true),
            roomKey = roomKey,
            messageId = messageId,
        )

    /** Where a link into a server leads: its room and its message, when it says them. */
    private fun followInvite(link: ParsedServerInvite) {
        countUse("ux_invite_funnel", "opened")
        _ui.update { it.copy(selectedTab = MainTab.SERVERS) }
        enterServer(link.slug, openChannelId = link.channelId, invite = link.inviteCode, roomKey = link.roomKey, messageId = link.messageId)
    }

    fun joinByInvite(raw: String): Boolean {
        val parsed = parseInviteLinkOrCode(raw, http.siteUrl) ?: return false
        followInvite(parsed)
        countChoice("joined")
        return true
    }

    private var selfHostProbeJob: Job? = null
    /** Volatile in-memory tracking for newly added custom servers (never persisted). */
    private var pendingSelfHostAddedUrl: String? = null
    private var pendingSelfHostAdmin: Pair<String, String>? = null

    /**
     * A hosted invite opens in the app; a standalone self-hosted server is verified via `/api/info`, signed in to with an
     * account of its own, saved here, and connected natively.
     */
    fun joinByInviteOrServer(raw: String, onDone: (JoinServerResult) -> Unit) {
        val strings = stringsFor(prefs.language)
        if (!_ui.value.account.signedIn && parseInviteLinkOrCode(raw, http.siteUrl) != null) {
            onDone(JoinServerResult.Refused(selfHostWordsFor(strings).needsRooftop))
            return
        }
        if (joinByInvite(raw)) {
            onDone(JoinServerResult.Joined)
            return
        }
        val words = addServerWordsFor(strings)
        val own = parseSelfHostUrl(raw, http.siteUrl, http.frontUrl)
        if (own == null) {
            onDone(JoinServerResult.Refused(words.badInvite))
            return
        }
        selfHostProbeJob?.cancel()
        selfHostProbeJob = viewModelScope.launch {
            val probe = http.probeSelfHost(own.base)
            if (probe == null) {
                onDone(JoinServerResult.Refused(words.noRooftopServer))
                return@launch
            }
            val saved = customServerByUrl(own.base)
            val asked = PendingSelfHost(
                base = own.base,
                name = probe.name,
                icon = probe.icon,
                invite = own.inviteCode,
                admin = own.adminKey,
                channelId = own.channelId,
                roomKey = own.roomKey,
                messageId = own.messageId,
                auth = probe.auth,
                needsAccount = saved?.accountCookie == null,
                needsPassword = probe.password && saved?.password == null,
            )
            if (asked.needsAccount || asked.needsPassword) {
                _ui.update { it.copy(pendingSelfHost = asked) }
                onDone(JoinServerResult.AsksMore)
            } else {
                finishAddCustomServer(asked)
                onDone(JoinServerResult.Joined)
            }
        }
    }

    private var selfHostSignInJob: Job? = null

    fun setSelfHostMode(mode: SelfHostAuthMode) = _ui.update { st ->
        val pending = st.pendingSelfHost?.takeUnless { it.busy } ?: return@update st
        st.copy(pendingSelfHost = pending.copy(mode = mode, codeSent = false, error = null))
    }

    /** What the card of a self-hosted server asked for. The card closes once in, and says why otherwise. */
    fun submitSelfHost(typed: SelfHostTyped) {
        val pending = _ui.value.pendingSelfHost?.takeUnless { it.busy } ?: return
        val strings = stringsFor(prefs.language)
        val words = selfHostWordsFor(strings)
        fun say(next: PendingSelfHost) = _ui.update { st ->
            // Closed meanwhile, or opened again on another server.
            if (st.pendingSelfHost?.base == pending.base) st.copy(pendingSelfHost = next) else st
        }
        selfHostMissing(pending, typed, words, addServerWordsFor(strings).passwordRequired)?.let {
            say(pending.copy(error = it))
            return
        }
        val serverPassword = typed.serverPassword.takeIf { pending.needsPassword }
        if (!pending.needsAccount) return finishAddCustomServer(pending, serverPassword)
        val accounts = http.selfHostAccount
        val email = SignIn.normalizeEmail(typed.email)
        say(pending.copy(busy = true, error = null))
        selfHostSignInJob?.cancel()
        selfHostSignInJob = viewModelScope.launch {
            if (pending.cookie == null && pending.mode == SelfHostAuthMode.EMAIL_CODE && !pending.codeSent) {
                val why = accounts.sendCode(pending.base, email)
                say(pending.copy(codeSent = why == null, error = why?.let { selfHostRefusal(it, pending.mode, words) }))
                return@launch
            }
            val session = when {
                pending.cookie != null -> accounts.takeHandle(pending.base, pending.cookie, typed.handle)
                pending.mode == SelfHostAuthMode.EMAIL_CODE -> accounts.withCode(pending.base, email, typed.digits, typed.handle)
                else -> accounts.withPassword(pending.base, email, typed.password, pending.mode == SelfHostAuthMode.SIGN_UP, typed.handle)
            }
            when (session) {
                is SelfHostSession.Open -> if (_ui.value.pendingSelfHost?.base == pending.base) finishAddCustomServer(pending, serverPassword, session)
                is SelfHostSession.NoHandle -> say(pending.copy(cookie = session.cookie, error = selfHostRefusal(session.why, pending.mode, words)))
                is SelfHostSession.Refused -> say(pending.copy(error = selfHostRefusal(session.code, pending.mode, words)))
            }
        }
    }

    fun cancelSelfHost() {
        selfHostProbeJob?.cancel()
        if (_ui.value.pendingSelfHost == null) return
        selfHostSignInJob?.cancel()
        pendingSelfHostAddedUrl = null
        pendingSelfHostAdmin = null
        _ui.update { it.copy(pendingSelfHost = null) }
    }

    /**
     * The server on screen did not let us in: its page says why, and a self-hosted one asks again for what it wants,
     * an account of its own or its password, when it is what one is looking at.
     */
    private fun turnedAway(evt: PlaceEvent.Refused) {
        firstVoiceAt = null
        val strings = stringsFor(prefs.language)
        val reason = evt.reason.trim().lowercase()
        val custom = customServerByUrl(evt.serverBase)
        val said = doorWords(reason, custom != null, strings)
        _ui.update { it.copy(activeSpace = it.activeSpace.copy(connected = false, refused = reason)) }
        if (custom == null || reason !in SELF_HOST_ASKS) {
            showToast(said)
            return
        }
        val wantsPassword = reason == "password"
        if (wantsPassword) {
            if (pendingSelfHostAddedUrl.equals(custom.url, ignoreCase = true)) pendingSelfHostAddedUrl = null
            forgetServerPassword(custom)
        }
        // Left there, it would try the same again each time the app comes back.
        viewPlaceSocket.evict(evt.serverBase)
        val looking = _ui.value.let { it.ownServersOnly || it.selectedTab == MainTab.SERVERS }
        if (!looking) return
        val admin = pendingSelfHostAdmin?.takeIf { it.first.equals(custom.url, ignoreCase = true) }?.second
        selfHostProbeJob?.cancel()
        selfHostProbeJob = viewModelScope.launch {
            val probe = http.probeSelfHost(custom.url)
            if (_ui.value.activeSpace.baseUrl != evt.serverBase || _ui.value.activeSpace.refused == null) return@launch
            _ui.update {
                it.copy(
                    pendingSelfHost = PendingSelfHost(
                        base = custom.url,
                        name = custom.name,
                        icon = custom.icon,
                        invite = custom.invite,
                        admin = admin,
                        auth = probe?.auth ?: SelfHostAuthMethods(),
                        needsAccount = !wantsPassword,
                        needsPassword = wantsPassword || (probe?.password == true && custom.password == null),
                        error = said,
                    ),
                )
            }
        }
    }

    private fun forgetServerPassword(server: SavedCustomServer) {
        val cleared = _ui.value.savedCustomServers.map { if (it.url.equals(server.url, ignoreCase = true)) it.copy(password = null) else it }
        prefs.savedCustomServers = cleared
        _ui.update { it.copy(savedCustomServers = cleared) }
    }

    private fun upsertCustomServer(entry: SavedCustomServer): SavedCustomServer? {
        val canonical = canonicalCustomServerUrl(entry.url) ?: return null
        val prev = customServerByUrl(canonical)
        val merged = SavedCustomServer(
            url = canonical,
            name = entry.name.trim().ifEmpty { prev?.name ?: customServerHost(canonical) },
            icon = entry.icon ?: prev?.icon,
            invite = entry.invite ?: prev?.invite,
            password = entry.password ?: prev?.password,
            addedAtMs = entry.addedAtMs,
            accountCookie = entry.accountCookie ?: prev?.accountCookie,
            accountName = entry.accountName ?: prev?.accountName,
        )
        val next = normalizeCustomServers(
            _ui.value.savedCustomServers.filterNot { it.url.equals(canonical, ignoreCase = true) } + merged
        )
        prefs.savedCustomServers = next
        _ui.update { it.copy(savedCustomServers = next) }
        return next.firstOrNull { it.url.equals(canonical, ignoreCase = true) }
    }

    /** Saved and entered, with the [session] just opened there when it asked for one. */
    private fun finishAddCustomServer(asked: PendingSelfHost, password: String? = null, session: SelfHostSession.Open? = null) {
        val saved = upsertCustomServer(
            SavedCustomServer(
                url = asked.base,
                name = asked.name,
                icon = asked.icon,
                invite = asked.invite,
                password = password,
                accountCookie = session?.cookie,
                accountName = session?.name,
            )
        ) ?: return
        pendingSelfHostAddedUrl = saved.url
        if (!asked.admin.isNullOrBlank()) {
            pendingSelfHostAdmin = saved.url to asked.admin
        } else if (pendingSelfHostAdmin?.first?.equals(saved.url, ignoreCase = true) != true) {
            pendingSelfHostAdmin = null
        }
        countChoice("selfhost")
        _ui.update {
            it.copy(
                pendingSelfHost = null,
                selectedTab = MainTab.SERVERS,
                authStep = AuthStep.READY,
                authRefusal = null,
                ledSomewhere = it.ledSomewhere + 1,
            )
        }
        selectSpace(
            slug = saved.slug,
            openChannelId = asked.channelId,
            invite = asked.invite ?: saved.invite,
            password = password ?: saved.password,
            admin = asked.admin,
            roomKey = asked.roomKey,
            messageId = asked.messageId,
            newSession = session != null,
        )
    }

    fun removeCustomServer(slug: String) {
        val target = customServerBySlug(slug) ?: return
        val base = target.url
        if (!activeVoiceInHome && voiceTargetBase.equals(base, ignoreCase = true)) {
            leaveVoice()
        }
        val next = _ui.value.savedCustomServers.filterNot { it.slug.equals(target.slug, ignoreCase = true) }
        prefs.savedCustomServers = next
        if (pendingSelfHostAddedUrl?.equals(base, ignoreCase = true) == true) pendingSelfHostAddedUrl = null
        if (pendingSelfHostAdmin?.first?.equals(base, ignoreCase = true) == true) pendingSelfHostAdmin = null
        target.accountCookie?.let { session -> viewModelScope.launch { http.selfHostAccount.signOut(base, session) } }
        val wasActive = _ui.value.activeSpace.slug.equals(target.slug, ignoreCase = true)
        val onlyMine = _ui.value.ownServersOnly
        _ui.update { st ->
            st.copy(
                savedCustomServers = next,
                pendingSelfHost = st.pendingSelfHost?.takeUnless { it.base.equals(base, ignoreCase = true) },
            )
        }
        if (wasActive) {
            if (!onlyMine && !_ui.value.hubLeft) selectSpace(OFFICIAL_SLUG)
            else if (onlyMine) next.firstOrNull()?.let { selectSpace(it.slug) }
        }
        serverGone(target.slug, base)
        if (onlyMine && next.isEmpty()) openRooftopSignIn()
        showToast(addServerWordsFor(stringsFor(prefs.language)).serverRemoved)
    }

    private var leavingServer: Job? = null

    /** Leaves a server for good. [onDone] gets null once out, or why not: only the call one had there is over then. */
    fun leaveServer(slug: String, onDone: (String?) -> Unit) {
        val words = addServerWordsFor(stringsFor(prefs.language))
        if (leavingServer?.isActive == true) return onDone(words.notLeft)
        val base = addressOf(slug)
        if (!activeVoiceInHome && voiceTargetBase.equals(base, ignoreCase = true)) leaveVoice()
        leavingServer = viewModelScope.launch {
            when (http.leavePlace(slug, base)) {
                in 200..299 -> {
                    if (!slug.equals(OFFICIAL_SLUG, ignoreCase = true)) homeSocket.dropSpace(slug)
                    serverGone(slug, base)
                    onDone(null)
                }
                403 -> onDone(words.mayNotLeave)
                else -> onDone(words.notLeft)
            }
        }
    }

    /** Asked while drawing: memory only, never the disk nor a message to decrypt. */
    fun meIn(slug: String): Member? = _ui.value.meIn(slug, ::getSpaceMemoryCache)

    /** One is no longer in it: nothing is kept of it, nor left on screen. */
    private fun serverGone(slug: String, base: String) {
        val wasActive = _ui.value.activeSpace.slug.equals(slug, ignoreCase = true)
        _ui.update { it.withoutServer(slug) }
        if (wasActive) {
            prefs.lastSpaceSlug = null
            firstVoiceAt = null
            roomAsked = null
            channelAround.clear()
            serverWait.silent()
        }
        forgetCachedServer(slug, base)
        scheduleHomeCacheSave()
    }

    /** The server itself says one left, from here or from another device. Asked from here, there is nothing to add. */
    private fun leftSaidBy(base: String) {
        val here = _ui.value.activeSpace
        val shown = here.baseUrl == base
        val slug = if (shown) here.slug else _ui.value.spaces.firstOrNull { it.baseUrl(http.frontUrl) == base }?.slug
        if (slug != null) serverGone(slug, base)
        if (shown && leavingServer?.isActive != true) showToast(addServerWordsFor(stringsFor(prefs.language)).youLeft)
    }

    /** What the list of servers no longer holds, left from another device or deleted. */
    private fun forgetGone(list: List<SpaceEntry>, hubLeft: Boolean) {
        for (slug in _ui.value.serversGone(list, hubLeft)) serverGone(slug, addressOf(slug))
    }

    private fun forgetCachedServer(slug: String, base: String) {
        PushService.cancelForServer(getApplication(), base)
        viewPlaceSocket.evict(base)
        synchronized(spaceMemoryCache) { spaceMemoryCache.remove(slug.lowercase()) }
        val normPrefix = "${base.trim().lowercase().trimEnd('/')}::"
        channelLastSyncedAtMs.keys.removeAll { it.lowercase().startsWith(normPrefix) }
        channelSyncedId.keys.removeAll { it.lowercase().startsWith(normPrefix) }
        syncedChannels.removeAll { it.lowercase().startsWith(normPrefix) }
        viewModelScope.launch(Dispatchers.IO) {
            cacheIoLock.withLock { localCache.deleteSpace(slug) }
        }
    }

    private val serverWait = ServerChangeWait()
    private var serverWaitJob: Job? = null

    fun fetchHostingSnapshot(onDone: (Result<HostingSnapshot>) -> Unit) {
        val space = _ui.value.activeSpace
        val token = space.uploadToken?.takeIf { it.isNotBlank() }
            ?: return onDone(Result.failure(IllegalStateException("unauthorized")))
        viewModelScope.launch { onDone(http.fetchHosting(space.baseUrl, token)) }
    }

    fun saveHostingAuth(auth: HostingAuthMethods, onDone: (Result<Unit>) -> Unit) {
        val space = _ui.value.activeSpace
        val token = space.uploadToken?.takeIf { it.isNotBlank() }
            ?: return onDone(Result.failure(IllegalStateException("unauthorized")))
        viewModelScope.launch { onDone(http.saveHostingAuth(space.baseUrl, token, auth)) }
    }

    fun saveHostingUploadLimit(maxMb: Int, onDone: (Result<Unit>) -> Unit) {
        val space = _ui.value.activeSpace
        val token = space.uploadToken?.takeIf { it.isNotBlank() }
            ?: return onDone(Result.failure(IllegalStateException("unauthorized")))
        viewModelScope.launch {
            val res = http.saveHostingUploadLimit(space.baseUrl, token, maxMb)
            if (res.isSuccess) {
                val nextBytes = maxMb.toLong() * 1024L * 1024L
                _ui.update { st ->
                    if (st.activeSpace.baseUrl.trimEnd('/') != space.baseUrl.trimEnd('/')) st
                    else st.copy(activeSpace = st.activeSpace.copy(info = st.activeSpace.info.copy(uploadMaxBytes = nextBytes)))
                }
            }
            onDone(res)
        }
    }

    fun saveHostingSmtp(req: HostingSmtpSaveRequest, onDone: (Result<Unit>) -> Unit) {
        val space = _ui.value.activeSpace
        val token = space.uploadToken?.takeIf { it.isNotBlank() }
            ?: return onDone(Result.failure(IllegalStateException("unauthorized")))
        viewModelScope.launch { onDone(http.saveHostingSmtp(space.baseUrl, token, req)) }
    }

    fun clearHostingSmtp(onDone: (Result<Unit>) -> Unit) {
        val space = _ui.value.activeSpace
        val token = space.uploadToken?.takeIf { it.isNotBlank() }
            ?: return onDone(Result.failure(IllegalStateException("unauthorized")))
        viewModelScope.launch { onDone(http.clearHostingSmtp(space.baseUrl, token)) }
    }

    fun testHostingSmtp(to: String, onDone: (Result<Unit>) -> Unit) {
        val space = _ui.value.activeSpace
        val token = space.uploadToken?.takeIf { it.isNotBlank() }
            ?: return onDone(Result.failure(IllegalStateException("unauthorized")))
        viewModelScope.launch { onDone(http.testHostingSmtp(space.baseUrl, token, to)) }
    }

    fun setHostingAccountBan(accountId: String, banned: Boolean, onDone: (Result<Unit>) -> Unit) {
        val space = _ui.value.activeSpace
        val token = space.uploadToken?.takeIf { it.isNotBlank() }
            ?: return onDone(Result.failure(IllegalStateException("unauthorized")))
        viewModelScope.launch { onDone(http.setHostingAccountBan(space.baseUrl, token, accountId, banned)) }
    }

    fun deleteHostingAccount(accountId: String, onDone: (Result<Unit>) -> Unit) {
        val space = _ui.value.activeSpace
        val token = space.uploadToken?.takeIf { it.isNotBlank() }
            ?: return onDone(Result.failure(IllegalStateException("unauthorized")))
        viewModelScope.launch { onDone(http.deleteHostingAccount(space.baseUrl, token, accountId)) }
    }

    /** Asks the server on screen for a change. [onDone] gets null once it shows, or why it did not. */
    fun changeServer(change: ServerChange, onDone: (String?) -> Unit = { why -> why?.let(::showToast) }) {
        val space = _ui.value.activeSpace
        val strings = stringsFor(prefs.language)
        val words = serverWordsFor(strings)
        val asked = serverWait.ask(space.baseUrl, change) { answer ->
            serverWaitJob?.cancel()
            when (answer) {
                ServerAnswer.Made -> {
                    if (change is ServerChange.Delete) {
                        if (!_ui.value.hubLeft) selectSpace(OFFICIAL_SLUG)
                        serverGone(space.slug, space.baseUrl)
                    }
                    // The conversation it was opened from goes with the room.
                    if (change is ServerChange.DeleteRoom) {
                        val open = _ui.value.openChannelId
                        if (open == change.room || (open != null && open == space.channels.firstOrNull { it.id == change.room }?.textId)) closeChannel()
                    }
                    if (change is ServerChange.NewRoom) change.topicFor(_ui.value.activeSpace.shown())?.let { viewPlaceSocket.send(it.message) }
                    // A new room shows itself in the list.
                    else showToast(
                        when (change) {
                            is ServerChange.Delete -> words.deleted
                            is ServerChange.NewLink -> words.linkReset
                            is ServerChange.DeleteRoom -> roomWordsFor(strings).deleted
                            is ServerChange.OfRoom -> roomWordsFor(strings).saved
                            else -> words.updated
                        }
                    )
                    onDone(null)
                }
                is ServerAnswer.Refused -> onDone(
                    if (change is ServerChange.OfRoom && answer.code == "forbidden") gg.rooftop.Rooftop.ui.i18n.localizeServerError(answer.code, prefs.language)
                    else words.refusal(answer.code)
                )
                ServerAnswer.Silent -> onDone(words.noAnswer)
            }
        }
        if (!asked) return onDone(words.noAnswer)
        if (!space.connected || !viewPlaceSocket.send(change.message)) return serverWait.silent()
        serverWaitJob = viewModelScope.launch {
            delay(SERVER_ANSWER_MS)
            serverWait.silent()
        }
        // Already so: the server has nothing new to tell.
        serverWait.shown(space.baseUrl, space.shown())
    }

    /** A picture from the gallery becomes the logo: a 512 square, its metadata gone with the original file. */
    fun changeServerLogo(uri: Uri, onDone: (String?) -> Unit) {
        val space = _ui.value.activeSpace
        val words = serverWordsFor(stringsFor(prefs.language))
        val token = space.uploadToken ?: return onDone(words.noAnswer)
        viewModelScope.launch {
            val png = withContext(Dispatchers.IO) { squareLogo(getApplication<Application>().contentResolver, uri) }
                ?: return@launch onDone(words.badPicture)
            val sent = http.uploadFile(space.baseUrl, false, token, png, "logo.png", "image/png", LOGO_SIDE, LOGO_SIDE)
            val refusal = uploadRefusal(sent.exceptionOrNull()?.message)
            if (refusal == null) sent.onFailure { AndroidErrorReporter.report("android_server_settings", "logo_upload_failed", it) }
            val file = sent.getOrNull()
            when {
                file == null -> onDone(refusal?.said(stringsFor(prefs.language)) ?: words.notSent)
                _ui.value.activeSpace.baseUrl != space.baseUrl -> onDone(words.noAnswer)
                else -> changeServer(ServerChange.Logo(file.id), onDone)
            }
        }
    }

    // --- Messaging (Channels & DMs) & Persistent Optimistic Outbox ---

    /** False, and nothing leaves, when it is too long: the composer keeps the words. The same for the three below. */
    fun sendChannelMessage(channelId: String, text: String, replyToId: Long? = null): Boolean {
        val st = _ui.value
        val sp = st.activeSpace
        val replied = replyToId?.let { id -> sp.messagesByChannel[channelId]?.firstOrNull { it.id == id } }
        val replyAuthor = replied?.let { m ->
            m.webhook?.name?.takeIf { it.isNotBlank() }
                ?: m.persona?.name?.takeIf { it.isNotBlank() }
                ?: m.name.takeIf { it.isNotBlank() }
                ?: sp.members.firstOrNull { it.id == m.author }?.name
        }
        val replyPreview = replied?.let { m ->
            m.text.takeIf { it.isNotBlank() } ?: m.files.firstOrNull()?.name
        }?.take(120)
        return say(
            OutgoingMessage(
                isDm = false,
                base = sp.baseUrl,
                target = channelId,
                text = text.trim(),
                replyId = replyToId,
                encrypted = isChannelEncrypted(channelId),
                accountId = st.meAccountId,
                state = OutgoingState.QUEUED,
                replyAuthor = replyAuthor,
                replyPreview = replyPreview,
            )
        )
    }

    fun editChannelMessage(messageId: Long, text: String): Boolean {
        val clean = text.trim()
        val chId = _ui.value.openChannelId ?: return true
        if (clean.isEmpty()) return true
        if (tooLong(clean)) return false
        val st = _ui.value
        val existing = st.activeSpace.messagesByChannel[chId]?.firstOrNull { it.id == messageId }
        val editMsg = OutgoingMessage(
            isDm = false,
            base = st.activeSpace.baseUrl,
            target = chId,
            text = clean,
            editId = messageId,
            encrypted = existing?.e2ee != null || isChannelEncrypted(chId),
            persona = buildOutgoingPersona(),
            accountId = st.meAccountId,
            state = OutgoingState.QUEUED,
        )
        enqueueAndAttempt(editMsg)
        return true
    }

    private fun tooLong(text: String): Boolean {
        if (!tooLongToSend(text)) return false
        showToast(stringsFor(prefs.language).messageTooLong)
        return true
    }

    /** A new message, with the files added to it: in the conversation at once, whatever is left to do before it leaves. */
    private fun say(typed: OutgoingMessage): Boolean {
        if (tooLong(typed.text)) return false
        val files = _ui.value.stagedAttachments.filter { it.error == null }
        if (typed.text.isEmpty() && files.isEmpty()) return true
        // A refused file stays above the composer, with its reason.
        _ui.update { it.copy(stagedAttachments = it.stagedAttachments - files.toSet()) }
        enqueueAndAttempt(
            typed.copy(
                files = files,
                persona = buildOutgoingPersona(),
                accountId = typed.accountId.ifBlank { _ui.value.meAccountId },
            )
        )
        return true
    }

    private fun enqueueAndAttempt(message: OutgoingMessage) {
        if (Looper.myLooper() == Looper.getMainLooper()) {
            outbox.add(message)
        } else {
            viewModelScope.launch { outbox.add(message) }
        }
    }

    /**
     * Routes Android notification inline Quick Replies through the persistent outbox so dropped sockets
     * or blocked E2EE sessions never silently drop the reply while reporting it as sent.
     */
    fun sendQuickReplyFromNotification(targetId: String, text: String): Boolean {
        val clean = text.trim()
        if (clean.isEmpty() || tooLongToSend(clean)) return false
        val reply = OutgoingMessage(
            isDm = true,
            base = "",
            target = targetId,
            text = clean,
            encrypted = wasDmEncrypted(targetId),
            persona = buildOutgoingPersona(),
            accountId = _ui.value.meAccountId,
            state = OutgoingState.QUEUED,
        )
        enqueueAndAttempt(reply)
        if (homeSocket.connected.value) {
            homeSocket.markRead(targetId)
        }
        return true
    }

    /** Retries a failed or queued outbox item at the current epoch with its exact original [nonce]. */
    fun retryOutgoingMessage(nonce: String) {
        val current = outbox.messages.firstOrNull { it.nonce == nonce } ?: return
        cancelledOutboxNonces.remove(nonce)
        outbox.retry(nonce)
        if (current.isDm && !homeSocket.connected.value) {
            homeSocket.onForegroundResume()
            if (!appInForeground) scheduleBackgroundPark()
        } else if (!current.isDm && viewPlaceSocket.connectedBase.value != current.base && _ui.value.activeSpace.baseUrl == current.base) {
            viewPlaceSocket.onForegroundResume(fromForeground = true)
            if (!appInForeground) scheduleBackgroundPark()
        }
    }

    /** Cancels and permanently removes a pending/failed outbox entry. */
    fun deleteOutgoingMessage(nonce: String) {
        // Always record cancellation so any late E2EE ready_send emitted by the Rust engine is rejected before touching the socket.
        if (cancelledOutboxNonces.size > 256) cancelledOutboxNonces.clear()
        cancelledOutboxNonces.add(nonce)
        outbox.remove(nonce)
    }

    fun removeWaitingFile(nonce: String, localId: String) {
        val message = outbox.messages.firstOrNull { it.nonce == nonce }
        if (message != null && message.text.isEmpty() && message.files.none { it.localId != localId }) {
            if (cancelledOutboxNonces.size > 256) cancelledOutboxNonces.clear()
            cancelledOutboxNonces.add(nonce)
        }
        outbox.removeFile(nonce, localId)
    }

    /** A message that has not left, back in the composer. */
    fun takeBackWaiting(nonce: String) {
        val message = outbox.messages.firstOrNull { it.nonce == nonce } ?: return
        if (cancelledOutboxNonces.size > 256) cancelledOutboxNonces.clear()
        cancelledOutboxNonces.add(nonce)
        // Its files first: one that is nowhere is erased.
        _ui.update { it.copy(stagedAttachments = it.stagedAttachments + message.files) }
        outbox.remove(nonce)
        if (message.text.isNotBlank()) _ui.update { it.copy(pendingComposerText = message.text) }
    }

    /**
     * When switching servers while encrypted room messages are still waiting on keys, revert them cleanly
     * without marking them failed so they resume automatically when their server reconnects.
     */
    private fun revertEncryptingForPlaceSwitch() {
        outbox.unsealPlace(placeE2eeBase)
    }

    /** The picture of a file on its way, from what was kept: what it was picked from may be closed to us by now. */
    suspend fun waitingFileBytes(localId: String): ByteArray? = outboxStore.bytes(_ui.value.meAccountId, localId)

    /** This connection's welcome told whether [target] is encrypted. */
    private fun serverTold(isDm: Boolean, base: String, target: String): Boolean {
        val st = _ui.value
        if (isDm) return st.homeConnected
        val sp = st.activeSpace
        return sp.connected && viewPlaceSocket.connectedBase.value == base && sp.baseUrl == base && sp.channels.any { it.id == target || it.textId == target }
    }

    private fun routeOf(message: OutgoingMessage): SendRoute {
        val told = serverTold(message.isDm, message.base, message.target)
        return if (message.isDm) {
            sendRoute(told, message.encrypted || isDmE2eeEnabled(message.target), homeE2ee != null)
        } else {
            sendRoute(told, message.encrypted || isChannelEncrypted(message.target), placeE2ee != null && placeE2eeBase == message.base)
        }
    }

    /** What this account wrote and the server never had. */
    private suspend fun openOutbox(account: String) {
        if (account.isBlank() || leavingAccount) return
        outbox.open(account)
        val legacy = withContext(Dispatchers.IO) {
            runCatching { legacyOutboxStore.load() }.getOrDefault(emptyList())
        }
        val mine = legacy.reconcileForAccount(account)
        if (mine.isNotEmpty()) {
            for (msg in mine) {
                if (outbox.messages.none { it.nonce == msg.nonce }) {
                    val migrated = msg.copy(
                        at = msg.createdAt,
                        aloneUntil = msg.createdAt + SEND_ALONE_MS,
                        refusal = msg.refusal ?: msg.errorCode?.takeIf { msg.state == OutgoingState.FAILED },
                    )
                    outbox.add(migrated)
                }
            }
            withContext(Dispatchers.IO) {
                val rest = legacy.filterNot { it.accountId == account || it.accountId.isBlank() }
                if (rest.isEmpty()) legacyOutboxStore.clear() else legacyOutboxStore.save(rest)
            }
        }
        outbox.messages.flatMap { it.files }.forEach { file -> file.keys?.let { e2eeAttachmentDescriptors[it.id] = it } }
        outbox.messages.flatMap { it.attachments }.forEach { e2eeAttachmentDescriptors[it.id] = it }
        forgetSentFiles()
    }

    private fun forgetSentFiles() {
        val st = _ui.value
        if (st.meAccountId.isBlank()) return
        val still = (st.stagedAttachments + st.waitingMessages.flatMap { it.files }).mapTo(HashSet()) { it.localId }
        viewModelScope.launch { outboxStore.keepOnly(st.meAccountId, still) }
    }

    private fun hand(written: OutgoingMessage): Outbox.Handed {
        val route = routeOf(written)
        val message = written
        val encrypted = when (route) {
            SendRoute.HOLD -> return Outbox.Handed.NOT_NOW
            SendRoute.CLEAR -> message.files.any { it.keys != null } || message.attachments.isNotEmpty()
            SendRoute.ENCRYPTED -> true
        }
        val files = message.files.mapNotNull { it.uploaded?.id }.ifEmpty { message.attachments.map { it.id } }
        if (!encrypted) {
            val edit = message.editId
            val left = when {
                message.isDm && edit != null -> homeSocket.editNote(message.target, edit, message.text)
                message.isDm -> homeSocket.sendNote(message.target, message.text, files, message.replyId, message.nonce, message.persona, message.fileMeta)
                edit != null -> viewPlaceSocket.editMessage(message.target, edit, message.text)
                else -> viewPlaceSocket.say(message.target, message.text, files, message.replyId, message.nonce, message.persona, message.fileMeta)
            }
            return if (!left) Outbox.Handed.NOT_NOW else if (edit != null) Outbox.Handed.DONE else Outbox.Handed.SAID
        }
        // What the sender says of a file is sealed with it, as it was written last.
        val keys = message.files.mapNotNull { file -> file.keys?.copy(spoiler = file.spoiler.takeIf { it }, alt = file.alt.trim().ifEmpty { null }) }
        // Sent up in clear before the conversation was encrypted: never said there.
        if (keys.size != message.files.size) return Outbox.Handed.IN_CLEAR
        val allKeys = keys.ifEmpty { message.attachments }
        val engine = (if (message.isDm) homeE2ee else placeE2ee) ?: return Outbox.Handed.NOT_NOW
        return runCatching {
            engine.enqueueSend(
                isDm = message.isDm,
                target = message.target,
                text = message.text,
                attachments = allKeys,
                fileIds = files,
                reply = message.replyId,
                nonce = message.nonce,
                editMsgId = message.editId,
            )
        }.onSuccess { outcome ->
            if (message.isDm) applyHomeE2eeOutcome(outcome) else applyPlaceE2eeOutcome(outcome)
        }.onFailure { err ->
            AndroidErrorReporter.report("android_e2ee", "e2ee_enqueue_failed", err)
        }.fold({ Outbox.Handed.SEALING }, { Outbox.Handed.NOT_NOW })
    }

    fun deleteChannelMessage(messageId: Long) = viewPlaceSocket.deleteMessage(messageId)
    fun reactChannelMessage(messageId: Long, emoji: String) = viewPlaceSocket.react(messageId, emoji)
    fun pinChannelMessage(channelId: String, messageId: Long) = viewPlaceSocket.pinMessage(channelId, messageId)
    fun unpinChannelMessage(channelId: String, messageId: Long) = viewPlaceSocket.unpinMessage(channelId, messageId)
    fun fetchChannelPins(channelId: String) = viewPlaceSocket.fetchPins(channelId)
    /** Searches [query] in one channel: asked of the server by its name, as the newest matches of the others would hide its own. */
    fun searchChannel(channelId: String, query: String) {
        val typed = query.trim()
        if (typed.isEmpty()) return clearChannelSearch()
        val name = _ui.value.activeSpace.channels.firstOrNull { it.id == channelId }?.name
        val ask = AskedSearch(channelId, typed, channelSearchQuery(typed, name))
        searchAsked = ask
        viewPlaceSocket.search(ask.sent)
    }

    fun searchRecentMentions(query: String) {
        clearChannelSearch()
        val space = _ui.value.activeSpace
        if (!space.connected) {
            _ui.update { it.copy(searchResultsFor = query) }
            return
        }
        searchAsked = AskedSearch("", query, query, mentionsBase = space.baseUrl)
        viewPlaceSocket.search(query)
    }

    fun openMention(channelId: String, messageId: Long) {
        openChannel(channelId, messageId)
    }

    fun clearChannelSearch() {
        searchAsked = null
        _ui.update { it.copy(searchResults = emptyList(), searchResultsFor = null) }
    }
    private val channelAround = AroundAsked(SystemClock::elapsedRealtime)
    private val activeDmAround = mutableMapOf<String, Long>()
    private val pendingPlainDmOpenCount = ConcurrentHashMap<String, Int>()
    private val loadingNewerChannelLastId = mutableMapOf<String, Long>()
    private val loadingNewerDmLastId = mutableMapOf<String, Long>()

    private fun sendPlainDmOpen(withId: String) {
        pendingPlainDmOpenCount.compute(withId) { _, cur -> (cur ?: 0) + 1 }
        homeSocket.openConversation(withId)
    }

    fun loadOlderChannelMessages(channelId: String) {
        val oldest = _ui.value.activeSpace.messagesByChannel[channelId]?.firstOrNull()?.id ?: return
        viewPlaceSocket.requestHistory(channelId, before = oldest)
    }

    fun jumpAroundChannel(channelId: String, targetId: Long) {
        if (targetId <= 0L) return
        if (_ui.value.activeSpace.messagesByChannel[channelId]?.any { it.id == targetId } == true) return
        askAroundChannel(channelId, targetId)
    }

    /** Asks for a message with what surrounds it, once. False when it could not leave. */
    private fun askAroundChannel(channelId: String, targetId: Long): Boolean {
        if (channelAround.waitsFor(channelId) == targetId) return true
        _ui.update { st ->
            st.copy(activeSpace = st.activeSpace.copy(channelAroundMiss = st.activeSpace.channelAroundMiss - channelId))
        }
        if (!viewPlaceSocket.requestHistory(channelId, around = targetId)) return false
        channelAround.ask(channelId, targetId)
        viewModelScope.launch {
            delay(AroundAsked.LOST_MS)
            if (channelAround.lost(channelId, targetId)) showWithoutAround(channelId)
        }
        return true
    }

    /** The message asked for is gone, or no answer came: the conversation shows as if nothing had been asked. */
    private fun showWithoutAround(channelId: String) {
        val space = _ui.value.activeSpace
        if (space.hasNewerByChannel[channelId] != true || space.messagesByChannel[channelId].isNullOrEmpty()) requestChannelSync(channelId)
    }

    /**
     * Brings an open conversation up to date, or shows it at [message]. Held here or not, its page is asked for: the newest
     * one, that would come instead, may not have it.
     */
    private fun bringChannel(channelId: String, message: Long?) {
        if (message == null || !askAroundChannel(channelId, message)) requestChannelSync(channelId)
        message?.let(::triggerHighlightMessage)
    }

    fun jumpToPresentChannel(channelId: String) {
        channelAround.forget(channelId)
        _ui.update { st ->
            st.copy(
                activeSpace = st.activeSpace.copy(
                    hasNewerByChannel = st.activeSpace.hasNewerByChannel + (channelId to false),
                    channelAroundMiss = st.activeSpace.channelAroundMiss - channelId,
                ),
            )
        }
        viewPlaceSocket.requestHistory(channelId)
    }

    fun jumpAroundDm(withId: String, targetId: Long) {
        if (targetId <= 0L) return
        if (_ui.value.dmNotes[withId]?.any { it.id == targetId } == true) return
        activeDmAround[withId] = targetId
        _ui.update { st -> st.copy(dmAroundMiss = st.dmAroundMiss - withId) }
        homeSocket.openConversation(withId, around = targetId)
    }

    fun jumpToPresentDm(withId: String) {
        activeDmAround.remove(withId)
        _ui.update { st ->
            st.copy(
                dmHasNewer = st.dmHasNewer + (withId to false),
                dmAroundMiss = st.dmAroundMiss - withId,
            )
        }
        sendPlainDmOpen(withId)
    }

    fun loadNewerChannel(channelId: String) {
        if (_ui.value.activeSpace.hasNewerByChannel[channelId] != true) return
        val lastId = _ui.value.activeSpace.messagesByChannel[channelId]?.lastOrNull()?.id ?: return
        if (loadingNewerChannelLastId[channelId] == lastId) return
        loadingNewerChannelLastId[channelId] = lastId
        viewPlaceSocket.requestHistory(channelId, after = lastId)
    }

    fun loadNewerDm(withId: String) {
        if (_ui.value.dmHasNewer[withId] != true) return
        val lastId = _ui.value.dmNotes[withId]?.lastOrNull()?.id ?: return
        if (loadingNewerDmLastId[withId] == lastId) return
        loadingNewerDmLastId[withId] = lastId
        homeSocket.openConversation(withId, after = lastId)
    }

    fun clearHighlightMessage() {
        if (_ui.value.highlightMessageId != null) {
            _ui.update { it.copy(highlightMessageId = null) }
        }
    }

    fun sendChannelTyping(channelId: String) = viewPlaceSocket.sendTyping(channelId)

    fun sendDmMessage(withId: String, text: String, replyToId: Long? = null): Boolean {
        val st = _ui.value
        val replied = replyToId?.let { id -> st.dmNotes[withId]?.firstOrNull { it.id == id } }
        val replyAuthor = replied?.let { n ->
            n.persona?.name?.takeIf { it.isNotBlank() } ?: st.homePersonName(n.from, stringsFor(prefs.language))
        }
        val replyPreview = replied?.let { n ->
            n.text.takeIf { it.isNotBlank() } ?: n.files.firstOrNull()?.name
        }?.take(120)
        return say(
            OutgoingMessage(
                isDm = true,
                base = "",
                target = withId,
                text = text.trim(),
                replyId = replyToId,
                encrypted = wasDmEncrypted(withId),
                accountId = st.meAccountId,
                state = OutgoingState.QUEUED,
                replyAuthor = replyAuthor,
                replyPreview = replyPreview,
            )
        )
    }

    fun editDmMessage(withId: String, noteId: Long, text: String): Boolean {
        val clean = text.trim()
        if (clean.isEmpty()) return true
        if (tooLong(clean)) return false
        val st = _ui.value
        val existing = st.dmNotes[withId]?.firstOrNull { it.id == noteId }
        if (existing != null && existing.e2ee == null && wasDmEncrypted(withId)) {
            // Encrypted while the new words were being written: they stay in the composer.
            showToast(stringsFor(prefs.language).sendFailedE2eeRequired)
            return false
        }
        val editMsg = OutgoingMessage(
            isDm = true,
            base = "",
            target = withId,
            text = clean,
            editId = noteId,
            encrypted = existing?.e2ee != null || wasDmEncrypted(withId),
            persona = buildOutgoingPersona(),
            accountId = st.meAccountId,
            state = OutgoingState.QUEUED,
        )
        enqueueAndAttempt(editMsg)
        return true
    }

    /** As the server says now; before it does, as it was at the last session. */
    private fun wasDmEncrypted(withId: String): Boolean =
        isDmE2eeEnabled(withId) || (!_ui.value.homeConnected && PushService.isE2eeDm(getApplication(), withId))

    fun deleteDmMessage(withId: String, noteId: Long) = homeSocket.deleteNote(withId, noteId)
    fun reactDmMessage(withId: String, noteId: Long, emoji: String) = homeSocket.react(withId, noteId, emoji)
    private fun startWizzCooldown(key: String) {
        val until = System.currentTimeMillis() + WIZZ_COOLDOWN_MS
        _ui.update { it.copy(wizzCooldowns = it.wizzCooldowns + (key to until)) }
        wizzCooldownJobs[key]?.cancel()
        wizzCooldownJobs[key] = viewModelScope.launch {
            delay(WIZZ_COOLDOWN_MS)
            _ui.update { st ->
                val cur = st.wizzCooldowns[key]
                if (cur != null && cur <= System.currentTimeMillis()) st.copy(wizzCooldowns = st.wizzCooldowns - key) else st
            }
            wizzCooldownJobs.remove(key)
        }
    }

    internal fun dmWizzBlockNow(withId: String): WizzBlock? {
        val st = _ui.value
        return dmWizzBlock(
            targetId = withId,
            homeConnected = st.homeConnected,
            friends = st.friends,
            groups = st.groups,
            cooldownUntilMs = st.wizzCooldowns["dm:$withId"],
        )
    }

    internal fun voiceWizzBlockNow(): WizzBlock? {
        val st = _ui.value
        val v = voiceEngine.state.value
        val key = if (v.isDmCall) "dm:${v.targetId}" else "room:${v.targetId}"
        return voiceWizzBlock(
            voice = v,
            voiceWaiting = voiceSeat.waiting,
            voiceOffline = voiceSeat.offline,
            activeSpace = st.activeSpace,
            homeConnected = st.homeConnected,
            friends = st.friends,
            groups = st.groups,
            cooldownUntilMs = st.wizzCooldowns[key],
        )
    }

    fun wizzDm(withId: String) {
        if (dmWizzBlockNow(withId) != null) return
        if (!homeSocket.wizz(withId)) return
        startWizzCooldown("dm:$withId")
        triggerLocalWizzFeedback()
    }
    fun pinDmMessage(withId: String, noteId: Long, on: Boolean) = homeSocket.pinNote(withId, noteId, on)
    fun fetchDmPins(withId: String) = homeSocket.fetchPins(withId)
    fun searchDm(withId: String, query: String) {
        val typed = query.trim()
        if (typed.isEmpty()) return clearDmSearch()
        val ask = AskedSearch(withId, typed, typed.take(DM_SEARCH_MAX).trim())
        dmSearchAsked = ask
        homeSocket.searchDm(withId, ask.sent)
    }

    fun clearDmSearch() {
        dmSearchAsked = null
        _ui.update { it.copy(dmSearchResults = emptyList(), dmSearchResultsFor = null) }
    }
    fun loadOlderDmMessages(withId: String) {
        val oldest = _ui.value.dmNotes[withId]?.firstOrNull()?.id ?: return
        homeSocket.loadOlder(withId, oldest)
    }

    fun sendDmTyping(withId: String) = homeSocket.sendTyping(withId)

    // --- Native Media Upload (Images, Videos, Documents) ---

    private val uploadLanes = Semaphore(2)

    fun attachUris(uris: List<Uri>, isHome: Boolean) {
        val baseUrl = if (isHome) http.frontUrl else _ui.value.activeSpace.baseUrl
        val token = if (isHome) _ui.value.homeUploadToken else _ui.value.activeSpace.uploadToken
        // Where these files go, read once: they may leave long after, with another conversation open.
        val target = (if (isHome) _ui.value.openDmId else _ui.value.openChannelId) ?: return
        fun stillOpen() = if (isHome) _ui.value.openDmId == target else _ui.value.activeSpace.baseUrl == baseUrl && _ui.value.openChannelId == target
        // As the server says, or said last time while it is not reached.
        val shouldEncrypt = if (isHome) wasDmEncrypted(target) else isChannelEncrypted(target)
        if (baseUrl.isBlank()) {
            showToast(stringsFor(prefs.language).connectToUpload)
            return
        }
        val room = (FILES_MAX - _ui.value.stagedAttachments.size).coerceAtLeast(0)
        if (uris.size > room) {
            showToast(stringsFor(prefs.language).filesMax)
        }
        val to = FileDestination(isHome, baseUrl, target, shouldEncrypt, token.orEmpty())
        for (uri in uris.take(room)) {
            viewModelScope.launch {
                val item = pickedFile(uri, to)
                if (!stillOpen()) return@launch
                _ui.update { it.copy(stagedAttachments = it.stagedAttachments + item) }
                if (item.error != null) return@launch
                // A head start while the words are written. When it fails nobody is told: the message sends it again.
                sendFile(item.localId, shouldEncrypt)
            }
        }
    }

    private fun serverUploadLimitBytes(to: FileDestination): Long {
        if (to.isHome) return UPLOAD_MAX_BYTES
        val targetBase = to.baseUrl.trimEnd('/')
        val configured = _ui.value.activeSpace.takeIf { it.baseUrl.trimEnd('/') == targetBase }?.info?.uploadMaxBytes
            ?: _ui.value.voiceSpaceInfo.takeIf { _ui.value.voiceSpaceBaseUrl.trimEnd('/') == targetBase }?.uploadMaxBytes
        return if (configured != null && configured > 0L) configured else UPLOAD_MAX_BYTES
    }

    /** What a file is, before it is read: one too heavy says so already. */
    private suspend fun pickedFile(uri: Uri, to: FileDestination): OutgoingFile {
        val picked = withContext(Dispatchers.IO) { queryUriMeta(getApplication<Application>().contentResolver, uri) }
        // Most other devices cannot show HEIC: it leaves as a JPEG.
        val meta = if (picked.mime.lowercase() in PHONE_ONLY_PHOTOS) picked.copy(name = picked.name.substringBeforeLast('.') + ".jpg", mime = "image/jpeg") else picked
        val isCompressibleImage = meta.mime.startsWith("image/") && meta.mime != "image/svg+xml" && meta.mime != "image/gif"
        val isVideo = meta.mime.startsWith("video/")
        val serverLimit = serverUploadLimitBytes(to)
        val limit = when {
            to.encrypt -> minOf(serverLimit, UPLOAD_STANDARD_MAX_BYTES)
            isCompressibleImage -> 64L * 1024L * 1024L
            meta.mime.startsWith("image/") -> minOf(serverLimit, UPLOAD_STANDARD_MAX_BYTES)
            else -> serverLimit
        }
        val tooHeavy = meta.sizeBytes > limit && !(isVideo && !to.encrypt)
        return OutgoingFile(uri = uri.toString(), fileName = meta.name, mimeType = meta.mime, sizeBytes = meta.sizeBytes, to = to, error = FILE_TOO_LARGE.takeIf { tooHeavy }, fresh = !tooHeavy)
    }

    private val filesInHand = HashMap<String, Deferred<Boolean>>()

    /** A file ready, then sent: false when it did not go. One already in hand, above the composer, is not taken twice. */
    private suspend fun sendFile(localId: String, encrypt: Boolean): Boolean {
        val work = filesInHand[localId] ?: viewModelScope.async(start = CoroutineStart.LAZY) {
            // Two at a time: ten videos read at once would not fit in a small phone's memory.
            uploadLanes.withPermit {
                val cur = fileOf(localId) ?: return@withPermit false
                val willEncrypt = encrypt || cur.to.encrypt || encryptedAt(cur.to)
                if (!willEncrypt && (cur.keptRaw || (!cur.kept && !cur.mimeType.startsWith("image/") && cur.sizeBytes >= UPLOAD_MULTIPART_THRESHOLD))) {
                    preparedDiskFile(cur)?.let { (item, diskFile) -> sendPreparedDiskFile(item, diskFile) } ?: false
                } else {
                    fileOf(localId)?.let { prepared(it) }?.let { (item, bytes) -> sendPrepared(item, bytes, willEncrypt) } ?: false
                }
            }
        }.also { job ->
            filesInHand[localId] = job
            job.invokeOnCompletion { filesInHand.remove(localId, job) }
        }
        return runCatching { work.await() }.getOrElse { if (it is CancellationException) currentCoroutineContext().ensureActive(); false }
    }

    /** Disk-backed preparation for large public files (>= 16 MiB, up to 1100 MiB): zero 1100 MiB RAM allocation. */
    private suspend fun preparedDiskFile(item: OutgoingFile): Pair<OutgoingFile, File>? {
        val account = _ui.value.meAccountId
        val resolver = getApplication<Application>().contentResolver
        fun gone() = fileOf(item.localId) == null
        fun never(why: String): Pair<OutgoingFile, File>? {
            updateAttachment(item.localId) { it.copy(error = why) }
            return null
        }
        if (item.keptRaw) return outboxStore.rawFile(account, item.localId)?.let { item to it } ?: never(FILE_UNREADABLE)
        val uri = Uri.parse(item.uri)
        var name = item.fileName
        var mime = item.mimeType
        val isVideo = mime.startsWith("video/")
        val maxCap = serverUploadLimitBytes(item.to)
        val keptFile: File? = if (isVideo && item.sizeBytes > maxCap) {
            val lighter = lighterCopy(item.localId)
            try {
                updateAttachment(item.localId) { it.copy(step = FileStep.PREPARING) }
                VideoFitter.fit(getApplication(), uri, lighter, maxCap - 4096, wanted = { !gone() }) { p ->
                    updateAttachment(item.localId) { it.copy(progress = p) }
                }
                name = name.substringBeforeLast('.') + ".mp4"
                mime = "video/mp4"
                outboxStore.keepRawFile(account, item.localId) { dest ->
                    lighter.inputStream().use { input -> dest.outputStream().use { output -> input.copyTo(output, 64 * 1024) } }
                }
            } catch (_: VideoFitter.NotWanted) {
                return null
            } catch (_: VideoFitter.TooLong) {
                return never(FILE_VIDEO_TOO_LONG)
            } catch (_: VideoFitter.Unreadable) {
                return never(FILE_UNREADABLE)
            } catch (_: IOException) {
                return never(FILE_UNREADABLE)
            } finally {
                lighter.delete()
            }
        } else {
            outboxStore.keepRawFile(account, item.localId) { dest ->
                resolver.openInputStream(uri)?.use { input ->
                    dest.outputStream().use { output ->
                        val buf = ByteArray(64 * 1024)
                        var copied = 0L
                        while (true) {
                            val n = input.read(buf)
                            if (n <= 0) break
                            copied += n
                            if (copied > maxCap) throw IOException("too_large")
                            output.write(buf, 0, n)
                        }
                    }
                } ?: throw IOException("unreadable")
            }
        }
        if (keptFile == null) return never(if (item.sizeBytes > maxCap) FILE_TOO_LARGE else FILE_UNREADABLE)
        val finalSize = keptFile.length()
        if (finalSize <= 0L) return never(UploadRefusal.EMPTY.name)
        if (finalSize > maxCap) return never(FILE_TOO_LARGE)
        if (gone()) return null
        updateAttachment(item.localId) { it.copy(fileName = name, mimeType = mime, sizeBytes = finalSize, kept = true, keptRaw = true) }
        return fileOf(item.localId)?.let { it to keptFile }
    }

    private suspend fun sendPreparedDiskFile(item: OutgoingFile, file: File): Boolean {
        val to = item.to
        if (item.uploaded != null || !network.online || !serverTold(to.isHome, to.baseUrl, to.target)) return item.uploaded != null
        // Never upload a raw plaintext disk file if the conversation switched to E2EE after staging.
        if (to.encrypt || encryptedAt(to)) {
            if (file.length() > UPLOAD_STANDARD_MAX_BYTES) {
                updateAttachment(item.localId) { it.copy(progress = 0f, step = FileStep.WAITING, error = FILE_TOO_LARGE) }
                return false
            }
            val plainBytes = withContext(Dispatchers.IO) { runCatching { file.readBytes() }.getOrNull() } ?: run {
                updateAttachment(item.localId) { it.copy(progress = 0f, step = FileStep.WAITING, error = FILE_UNREADABLE) }
                return false
            }
            return sendPrepared(item, plainBytes, encrypt = true)
        }
        updateAttachment(item.localId) { it.copy(step = FileStep.SENDING, progress = 0f) }
        val onProgress = { p: Float -> updateAttachment(item.localId) { it.copy(progress = p) } }
        val sent = http.uploadFileFromFile(to.baseUrl, to.isHome, uploadTokenFor(to), file, item.fileName, item.mimeType, item.width, item.height, again = false, onProgress = onProgress)
        sent.onSuccess { ref ->
            if (fileOf(item.localId)?.variantGen != item.variantGen) return@onSuccess
            JustSent.keep(ref.id, item.localId)
            updateAttachment(item.localId) { it.copy(progress = 1f, uploaded = ref, keys = null) }
        }.onFailure { err ->
            if (fileOf(item.localId)?.variantGen != item.variantGen) return@onFailure
            val refusal = uploadRefusal(err.message)
            updateAttachment(item.localId) { it.copy(progress = 0f, step = FileStep.WAITING, error = refusal?.takeIf { why -> why != UploadRefusal.UNCHECKED }?.name) }
        }
        return sent.isSuccess
    }

    /** Above the composer, or in its message since. */
    private fun fileOf(localId: String): OutgoingFile? =
        _ui.value.stagedAttachments.firstOrNull { it.localId == localId } ?: outbox.file(localId)

    /** The bytes as they will leave, kept from then on. Null when it was taken off, or can never go: its reason is on it. */
    private suspend fun prepared(item: OutgoingFile): Pair<OutgoingFile, ByteArray>? {
        val account = _ui.value.meAccountId
        val resolver = getApplication<Application>().contentResolver
        fun gone() = fileOf(item.localId) == null
        fun never(why: String): Pair<OutgoingFile, ByteArray>? {
            updateAttachment(item.localId) { it.copy(error = why) }
            return null
        }
        if (item.kept) {
            if (item.hd) {
                val hdBytes = outboxStore.hdOrigBytes(account, item.localId)
                if (hdBytes != null) return item to hdBytes
            }
            return outboxStore.bytes(account, item.localId)?.let { item to it } ?: never(FILE_UNREADABLE)
        }
        val uri = Uri.parse(item.uri)
        var name = item.fileName
        var mime = item.mimeType
        val isVideo = mime.startsWith("video/")
        val isCompressibleImage = mime.startsWith("image/") && mime != "image/svg+xml" && mime != "image/gif"
        val readCap = if (isCompressibleImage) 64L * 1024L * 1024L else UPLOAD_STANDARD_MAX_BYTES
        val asPicked = when {
            runCatching { resolver.getType(uri) }.getOrNull()?.lowercase() in PHONE_ONLY_PHOTOS -> withContext(Dispatchers.IO) { encodePhotoAsJpeg(resolver, uri) }
            isVideo && item.sizeBytes > UPLOAD_STANDARD_MAX_BYTES -> null
            else -> withContext(Dispatchers.IO) { readBoundedBytes(resolver, uri, readCap) }
        }
        val lighter = lighterCopy(item.localId)
        val rawBytes = asPicked ?: if (!isVideo) null else try {
            updateAttachment(item.localId) { it.copy(step = FileStep.PREPARING) }
            VideoFitter.fit(getApplication(), uri, lighter, UPLOAD_STANDARD_MAX_BYTES - 1024, wanted = { !gone() }) { p ->
                updateAttachment(item.localId) { it.copy(progress = p) }
            }
            name = name.substringBeforeLast('.') + ".mp4"
            mime = "video/mp4"
            withContext(Dispatchers.IO) { lighter.readBytes() }
        } catch (_: VideoFitter.NotWanted) {
            return null
        } catch (e: VideoFitter.TooLong) {
            return never(FILE_VIDEO_TOO_LONG)
        } catch (e: VideoFitter.Unreadable) {
            return never(FILE_UNREADABLE)
        } catch (e: IOException) {
            return never(FILE_UNREADABLE)
        } finally {
            lighter.delete()
        }
        if (rawBytes == null) {
            // One that did not say its size and opens was cut at the most we take: too heavy.
            val opens = withContext(Dispatchers.IO) { runCatching { resolver.openInputStream(uri)?.use { true } }.getOrNull() == true }
            return never(if (item.sizeBytes == 0L && opens) FILE_TOO_LARGE else FILE_UNREADABLE)
        }
        if (rawBytes.isEmpty()) return never(UploadRefusal.EMPTY.name)
        // Strip GPS/EXIF/camera metadata and smartly compress oversized/heavy static images before upload.
        val (bytes, finalName, finalMime, hdOrig) = withContext(Dispatchers.Default) {
            if (mime.startsWith("image/") && mime != "image/svg+xml") {
                val (comp, cName, cMime) = smartCompressImageForUpload(rawBytes, name, mime)
                val cleanOrig = if (rawBytes.size > comp.size + 32_768 && rawBytes.size <= 16 * 1024 * 1024 && mime in setOf("image/jpeg", "image/png", "image/webp")) {
                    stripImageMetadata(rawBytes, mime).takeIf { it.size > comp.size }
                } else null
                Quad(comp, cName, cMime, cleanOrig)
            } else {
                Quad(stripImageMetadata(rawBytes, mime), name, mime, null)
            }
        }
        name = finalName
        mime = finalMime
        if (bytes.size.toLong() > UPLOAD_STANDARD_MAX_BYTES) return never(FILE_TOO_LARGE)
        val dims = if (mime.startsWith("image/")) probeImageSize(bytes) else (0 to 0)
        if (gone()) return null
        outboxStore.keep(account, item.localId, bytes)
        if (hdOrig != null) outboxStore.keepHdOrig(account, item.localId, hdOrig)
        updateAttachment(item.localId) {
            it.copy(
                fileName = name,
                mimeType = mime,
                sizeBytes = if (it.hd && hdOrig != null) hdOrig.size.toLong() else bytes.size.toLong(),
                width = dims.first,
                height = dims.second,
                kept = true,
                canHd = hdOrig != null,
            )
        }
        val activeBytes = if (item.hd && hdOrig != null) hdOrig else bytes
        return fileOf(item.localId)?.let { it to activeBytes }
    }

    /** It never looks at the conversation open now, only at the one the file was picked for. */
    private suspend fun sendPrepared(item: OutgoingFile, bytes: ByteArray, encrypt: Boolean): Boolean {
        val to = item.to
        // The server tells first which conversations are encrypted: a file sent before could leave in clear.
        if (item.uploaded != null || !network.online || !serverTold(to.isHome, to.baseUrl, to.target)) return item.uploaded != null
        updateAttachment(item.localId) { it.copy(step = FileStep.SENDING, progress = 0f) }
        val onProgress = { p: Float -> updateAttachment(item.localId) { it.copy(progress = p) } }
        // Encryption turned on there since then counts too, never the other way.
        val sent = if (encrypt || to.encrypt || encryptedAt(to)) {
            val (ciphertext, encMeta) = withContext(Dispatchers.Default) {
                runCatching { E2eeEngineHandle.encryptAttachment(bytes) }
            }.getOrElse {
                AndroidErrorReporter.report("android_e2ee", "e2ee_attachment_failed", it)
                return false
            }
            http.uploadEncrypted(to.baseUrl, to.isHome, uploadTokenFor(to), ciphertext, onProgress).map { ref ->
                val desc = E2eeAttachmentDescriptorDto(
                    id = ref.id,
                    key_b64 = encMeta.key_b64,
                    iv_b64 = encMeta.iv_b64,
                    sha256_hex = encMeta.sha256_hex,
                    name = item.fileName,
                    mime = item.mimeType,
                    size = bytes.size.toLong(),
                    width = item.width.takeIf { it > 0 },
                    height = item.height.takeIf { it > 0 },
                )
                e2eeAttachmentDescriptors[ref.id] = desc
                cacheDecryptedBytes(ref.id, bytes)
                ref.copy(encrypted = true) to desc
            }
        } else {
            http.uploadFile(to.baseUrl, to.isHome, uploadTokenFor(to), bytes, item.fileName, item.mimeType, item.width, item.height, again = false, onProgress = onProgress).map { it to null }
        }
        sent.onSuccess { (ref, desc) ->
            if (fileOf(item.localId)?.variantGen != item.variantGen) return@onSuccess
            JustSent.keep(ref.id, item.localId)
            updateAttachment(item.localId) { it.copy(progress = 1f, uploaded = ref, keys = desc) }
        }.onFailure { err ->
            if (fileOf(item.localId)?.variantGen != item.variantGen) return@onFailure
            val refusal = uploadRefusal(err.message)
            updateAttachment(item.localId) { it.copy(progress = 0f, step = FileStep.WAITING, error = refusal?.takeIf { why -> why != UploadRefusal.UNCHECKED }?.name) }
        }
        return sent.isSuccess
    }

    /** Where a video's lighter copy waits; those of files no longer there are removed on the way. */
    private fun lighterCopy(localId: String): File {
        val folder = File(getApplication<Application>().cacheDir, "outgoing").apply { mkdirs() }
        folder.listFiles()?.filter { copy -> fileOf(copy.name.substringBefore('.')) == null }?.forEach { it.delete() }
        return File(folder, "$localId.mp4")
    }

    private fun encryptedAt(to: FileDestination) =
        if (to.isHome) isDmE2eeEnabled(to.target) else _ui.value.activeSpace.baseUrl == to.baseUrl && isChannelEncrypted(to.target)

    /** The pass of now when the connection came back with a new one, else the one it was picked with. */
    private fun uploadTokenFor(to: FileDestination): String {
        val now = if (to.isHome) _ui.value.homeUploadToken else _ui.value.activeSpace.takeIf { it.baseUrl == to.baseUrl }?.uploadToken
        return now?.takeIf { it.isNotBlank() } ?: to.token
    }

    fun removeStagedAttachment(localId: String) {
        _ui.update { it.copy(stagedAttachments = it.stagedAttachments.filterNot { a -> a.localId == localId }) }
        forgetSentFiles()
    }

    /** What is said of a picture before it leaves: described, or covered. */
    fun describeFile(localId: String, alt: String) = updateAttachment(localId) { it.copy(alt = alt.take(FILE_ALT_MAX)) }
    fun coverFile(localId: String, on: Boolean) = updateAttachment(localId) { it.copy(spoiler = on) }
    fun toggleHdFile(localId: String) {
        val current = _ui.value.stagedAttachments.firstOrNull { it.localId == localId } ?: return
        if (!current.canHd) return
        // Cancel any in-flight upload for the previous variant and bump variantGen so stale completions are ignored.
        filesInHand.remove(localId)?.cancel()
        val nextHd = !current.hd
        val account = _ui.value.meAccountId
        viewModelScope.launch {
            val nextSize = if (nextHd) {
                outboxStore.hdOrigBytes(account, localId)?.size?.toLong() ?: current.sizeBytes
            } else {
                outboxStore.bytes(account, localId)?.size?.toLong() ?: current.sizeBytes
            }
            updateAttachment(localId) {
                it.copy(
                    hd = nextHd,
                    variantGen = it.variantGen + 1,
                    sizeBytes = nextSize,
                    uploaded = null,
                    keys = null,
                    step = FileStep.WAITING,
                    progress = 0f,
                    error = null,
                )
            }
            sendFile(localId, current.to.encrypt)
        }
    }

    private data class Quad<A, B, C, D>(val first: A, val second: B, val third: C, val fourth: D)

    /** Above the composer, or in its message since. How far it is comes from another thread. */
    private fun updateAttachment(localId: String, transform: (OutgoingFile) -> OutgoingFile) {
        if (Looper.myLooper() != Looper.getMainLooper()) {
            viewModelScope.launch { updateAttachment(localId, transform) }
            return
        }
        outbox.changeFile(localId, transform)
        _ui.update { st ->
            st.copy(stagedAttachments = st.stagedAttachments.map { if (it.localId == localId) transform(it) else it })
        }
    }

    // --- Post-Quantum E2EE Messaging, Opt-in DM Toggle & Account Key Vault ---

    fun canEnableDmE2ee(targetId: String): Boolean {
        if (targetId.isBlank() || targetId == SUPPORT_BOT_ID) return false
        if (targetId.startsWith("g:")) return _ui.value.groups.any { it.id == targetId }
        val friend = _ui.value.friends.firstOrNull { it.id == targetId }
        return friend != null && !friend.official
    }

    fun isDmE2eeEnabled(targetId: String): Boolean = _ui.value.dmE2eeTargets.contains(targetId)

    fun isChannelEncrypted(channelId: String): Boolean {
        if (_ui.value.activeSpace.channels.any { (it.id == channelId || it.textId == channelId) && it.encrypted }) {
            return true
        }
        val base = _ui.value.activeSpace.baseUrl
        return base.isNotBlank() && prefs.pinnedEncryptedChannels(base).contains(channelId)
    }

    private val dmE2eeLocalDisabled = mutableSetOf<String>()

    fun setDmE2ee(targetId: String, enabled: Boolean) {
        if (!canEnableDmE2ee(targetId)) return
        val me = _ui.value.meAccountId
        val ts = System.currentTimeMillis()
        val signed = runCatching { homeE2ee?.signDmToggle(targetId, enabled, ts) }.getOrNull()
        _ui.update { st ->
            val next = if (enabled) {
                dmE2eeLocalDisabled.remove(targetId)
                st.dmE2eeTargets + targetId
            } else {
                dmE2eeLocalDisabled.add(targetId)
                st.dmE2eeTargets - targetId
            }
            if (me.isNotBlank()) {
                prefs.setDmE2eePins(me, next)
                prefs.recordDmE2eeToggleTs(me, targetId, ts)
            }
            homeSocket.syncVerifiedEncryptedDms(next)
            PushService.syncE2eeDmTargets(getApplication(), next)
            st.copy(dmE2eeTargets = next, e2eeRevision = st.e2eeRevision + 1)
        }
        homeSocket.setDmE2ee(
            withId = targetId,
            enabled = enabled,
            deviceId = signed?.device_id,
            ts = if (signed != null) ts else null,
            sig = signed?.sig_b64,
        )
        if (enabled) {
            homeE2ee?.let { engine ->
                runCatching { engine.requestDeviceSync(true, targetId) }.getOrNull()?.let { homeSocket.sendE2ee(it) }
            }
        }
    }

    fun e2eeStatus(isDm: Boolean, target: String): E2eeStatusDto? = runCatching {
        if (isDm) homeE2ee?.status(true, target) else placeE2ee?.status(false, target)
    }.getOrNull()

    fun openE2eeVaultSheet() {
        _ui.update { it.copy(showE2eeVaultSheet = true) }
    }

    fun dismissE2eeVaultSheet() {
        _ui.update { it.copy(showE2eeVaultSheet = false) }
    }

    fun unlockE2eeVault(recoveryKey: String, onResult: (Boolean, String?) -> Unit) {
        val engine = homeE2ee
        if (engine == null) {
            onResult(false, if (prefs.language.startsWith("fr")) "Coffre non initialisé" else "Vault not initialized")
            return
        }
        runCatching { engine.unlockRecovery(recoveryKey) }.onSuccess { ops ->
            ops.forEach { homeSocket.sendE2ee(it) }
            refreshE2eeVaultSnapshot()
            redecryptAllDmNotes()
            showToast(if (prefs.language.startsWith("fr")) "Coffre de clés déverrouillé" else "Key vault unlocked")
            onResult(true, null)
        }.onFailure { err ->
            onResult(false, err.message ?: "Invalid recovery key")
        }
    }

    fun resetE2eeVault(onResult: (Boolean, String?) -> Unit) {
        val engine = homeE2ee
        if (engine == null) {
            onResult(false, if (prefs.language.startsWith("fr")) "Coffre non initialisé" else "Vault not initialized")
            return
        }
        runCatching { engine.resetVault() }.onSuccess { res ->
            res.outbound_ops.forEach { homeSocket.sendE2ee(it) }
            refreshE2eeVaultSnapshot()
            redecryptAllDmNotes()
            showToast(if (prefs.language.startsWith("fr")) "Nouvelle clé de récupération générée" else "New recovery key generated")
            onResult(true, res.recovery_key)
        }.onFailure { err ->
            onResult(false, err.message ?: "Reset failed")
        }
    }

    suspend fun loadDecryptedAttachmentBytes(fileId: String, baseUrl: String, isHome: Boolean): ByteArray? {
        val url = gg.rooftop.Rooftop.core.model.MediaUrls.fileUrl(baseUrl, isHome, fileId) ?: return null
        return decryptedAttachment(fileId, url)
    }

    /** The file the viewer opened, in clear, into [to]. */
    suspend fun fetchForViewer(item: ViewerItem, to: File): Boolean {
        if (!item.encrypted) return http.downloadTo(item.url, to).isSuccess
        val plain = decryptedAttachment(item.id, item.url) ?: return false
        withContext(Dispatchers.IO) { to.writeBytes(plain) }
        return true
    }

    private suspend fun decryptedAttachment(fileId: String, url: String): ByteArray? {
        decryptedMediaCache[fileId]?.let { return it }
        val desc = e2eeAttachmentDescriptors[fileId] ?: return null
        val ct = http.downloadRawBytes(url).getOrNull() ?: return null
        val plain = withContext(Dispatchers.Default) {
            runCatching {
                E2eeEngineHandle.decryptAttachment(
                    ciphertext = ct,
                    keyB64 = desc.key_b64,
                    ivB64 = desc.iv_b64,
                    sha256Hex = desc.sha256_hex,
                )
            }.getOrNull()
        } ?: return null
        cacheDecryptedBytes(fileId, plain)
        return plain
    }

    private fun cacheDecryptedBytes(fileId: String, bytes: ByteArray) {
        // Pictures come back as one scrolls; a video would hold the memory of the whole app.
        if (bytes.size > 8 * 1024 * 1024) return
        if (decryptedMediaCache.size >= 48) decryptedMediaCache.clear()
        decryptedMediaCache[fileId] = bytes
    }

    private fun e2eeStorageDir(): String {
        val dir = File(getApplication<Application>().filesDir, E2EE_FILES)
        if (!dir.exists()) dir.mkdirs()
        return dir.absolutePath
    }

    /** Once the engines are closed. A deleted account never comes back for its states: its key goes in any case. */
    private suspend fun forgetE2eeStates(forGood: Boolean) = withContext(Dispatchers.IO) {
        val leaving = _ui.value.meAccountId
        val owners = prefs.e2eeKeyOwners()
        val key = if (leaving in owners && owners.size > 1) prefs.getOrCreateE2eeStorageKeyB64(leaving) else null
        val keyGoes = wipeE2eeFiles(getApplication<Application>().filesDir, leaving, owners) { state -> key?.let { sealedWith(it, state) } }
        if (keyGoes || forGood) prefs.clearE2eeStorageKey(leaving)
    }

    /** Says that a phone was in this case, and nothing else. */
    private fun unsealedStateSetAside() = AndroidErrorReporter.report("android_e2ee", "unsealed_state_set_aside")

    /** Opens the sealed local Home E2EE engine without requiring a live socket (for offline cache decryption). */
    private fun openHomeE2eeOffline(ownerId: String) {
        if (ownerId.isBlank() || leavingAccount || !NativeE2eeEngine.isLoaded) return
        if (homeE2ee?.ownerId == ownerId && homeE2ee?.origin == http.frontUrl) return
        homeE2ee?.close()
        val storageKey = prefs.getOrCreateE2eeStorageKeyB64(ownerId)
        if (storageKey.isNullOrBlank()) {
            AndroidErrorReporter.report("android_e2ee", "keystore_storage_key_unavailable")
            homeE2ee = null
            return
        }
        homeE2ee = runCatching {
            E2eeEngineHandle(
                origin = http.frontUrl,
                ownerId = ownerId,
                storageDir = e2eeStorageDir(),
                devicePrefix = "android",
                withVault = true,
                storageKeyB64 = storageKey,
                account = ownerId,
                onSetAside = ::unsealedStateSetAside,
            )
        }.onFailure { err ->
            AndroidErrorReporter.report("android_e2ee", "e2ee_home_init_failed", err)
        }.getOrNull()
    }

    private fun placeNeedsE2ee(
        serverBase: String,
        channels: List<Channel> = _ui.value.activeSpace.channels,
    ): Boolean {
        if (serverBase.isBlank()) return false
        if (channels.any { it.encrypted }) return true
        if (prefs.pinnedEncryptedChannels(serverBase).isNotEmpty()) return true
        if (outbox.messages.any { !it.isDm && it.base == serverBase && it.encrypted }) return true
        if (_ui.value.activeSpace.baseUrl == serverBase &&
            _ui.value.activeSpace.messagesByChannel.values.any { msgs -> msgs.any { it.e2ee != null } }
        ) {
            return true
        }
        return false
    }

    /** Opens the sealed local Place E2EE engine without requiring a live socket (for offline cache decryption). */
    private fun openPlaceE2eeOffline(serverBase: String, memberId: String, account: String = "") {
        if (serverBase.isBlank() || memberId.isBlank() || leavingAccount || !NativeE2eeEngine.isLoaded) return
        if (!placeNeedsE2ee(serverBase)) {
            if (placeE2eeBase != serverBase || placeE2ee?.ownerId != memberId) {
                placeE2ee?.close()
                revertEncryptingForPlaceSwitch()
                placeE2ee = null
                placeE2eeBase = ""
            }
            return
        }
        if (placeE2eeBase == serverBase && placeE2ee?.ownerId == memberId && placeE2ee != null) return
        placeE2ee?.close()
        revertEncryptingForPlaceSwitch()
        placeE2eeBase = serverBase
        val accountOwner = _ui.value.meAccountId
        val keyOwner = accountOwner.ifBlank { memberId }
        val storageKey = prefs.getOrCreateE2eeStorageKeyB64(keyOwner)
        if (storageKey.isNullOrBlank()) {
            AndroidErrorReporter.report("android_e2ee", "keystore_place_storage_key_unavailable")
            placeE2ee = null
            return
        }
        placeE2ee = runCatching {
            openPlaceE2eeWithKeyFallback(
                primaryOwner = keyOwner,
                primaryKey = storageKey,
                memberId = memberId,
                accountOwner = accountOwner,
                existingKeyOwners = prefs.e2eeKeyOwners(),
                readExistingKey = { prefs.readE2eeStorageKeyB64(it) },
                openEngine = { key ->
                    E2eeEngineHandle(
                        origin = serverBase,
                        ownerId = memberId,
                        storageDir = e2eeStorageDir(),
                        devicePrefix = "android",
                        withVault = false,
                        storageKeyB64 = key,
                        account = accountOwner.ifBlank { account },
                        onSetAside = ::unsealedStateSetAside,
                    )
                },
            )
        }.onFailure { err ->
            AndroidErrorReporter.report("android_e2ee", "e2ee_place_init_failed", err)
        }.getOrNull()
    }

    private fun initHomeE2ee(ownerId: String) {
        if (ownerId.isBlank() || leavingAccount) return
        if (!NativeE2eeEngine.isLoaded) {
            AndroidErrorReporter.report("android_e2ee", NativeE2eeEngine.missingLibDetail())
            return
        }
        openHomeE2eeOffline(ownerId)
        homeE2ee?.let { engine ->
            runCatching { engine.onConnected() }
                .onFailure { err -> AndroidErrorReporter.report("android_e2ee", "e2ee_home_connect_failed", err) }
                .getOrNull()?.forEach { homeSocket.sendE2ee(it) }
            refreshE2eeVaultSnapshot()
        }
    }

    private fun initPlaceE2ee(
        serverBase: String,
        memberId: String,
        channels: List<Channel> = _ui.value.activeSpace.channels,
        force: Boolean = false,
    ) {
        if (serverBase.isBlank() || memberId.isBlank() || leavingAccount) return
        if (!force && !placeNeedsE2ee(serverBase, channels)) {
            if (placeE2eeBase != serverBase || placeE2ee?.ownerId != memberId) {
                placeE2ee?.close()
                revertEncryptingForPlaceSwitch()
                placeE2ee = null
                placeE2eeBase = ""
            }
            return
        }
        if (!NativeE2eeEngine.isLoaded) {
            AndroidErrorReporter.report("android_e2ee", NativeE2eeEngine.missingLibDetail())
            return
        }
        if (placeE2eeBase != serverBase || placeE2ee?.ownerId != memberId || placeE2ee == null) {
            placeE2ee?.close()
            // What it had not encrypted yet stays queued for its own server to be back (never marked failed).
            revertEncryptingForPlaceSwitch()
            placeE2eeBase = serverBase
            val accountOwner = _ui.value.meAccountId
            val keyOwner = accountOwner.ifBlank { memberId }
            val storageKey = prefs.getOrCreateE2eeStorageKeyB64(keyOwner)
            if (storageKey.isNullOrBlank()) {
                AndroidErrorReporter.report("android_e2ee", "keystore_place_storage_key_unavailable")
                placeE2ee = null
                return
            }
            placeE2ee = runCatching {
                openPlaceE2eeWithKeyFallback(
                    primaryOwner = keyOwner,
                    primaryKey = storageKey,
                    memberId = memberId,
                    accountOwner = accountOwner,
                    existingKeyOwners = prefs.e2eeKeyOwners(),
                    readExistingKey = { prefs.readE2eeStorageKeyB64(it) },
                    openEngine = { key ->
                        E2eeEngineHandle(
                            origin = serverBase,
                            ownerId = memberId,
                            storageDir = e2eeStorageDir(),
                            devicePrefix = "android",
                            withVault = false,
                            storageKeyB64 = key,
                            account = accountOwner,
                            onSetAside = ::unsealedStateSetAside,
                        )
                    },
                )
            }.onFailure { err ->
                AndroidErrorReporter.report("android_e2ee", "e2ee_place_init_failed", err)
            }.getOrNull()
        }
        placeE2ee?.let { engine ->
            runCatching { engine.onConnected() }
                .onFailure { err -> AndroidErrorReporter.report("android_e2ee", "e2ee_place_connect_failed", err) }
                .getOrNull()?.forEach { viewPlaceSocket.sendE2ee(it) }
        }
    }

    private fun refreshE2eeVaultSnapshot() {
        val st = runCatching { homeE2ee?.status(true, "") }.getOrNull()
        _ui.update {
            it.copy(
                e2eeVaultState = st?.vault_state ?: it.e2eeVaultState,
                e2eeRecoveryKey = st?.recovery_key ?: it.e2eeRecoveryKey,
                e2eeRevision = it.e2eeRevision + 1,
            )
        }
        settleLegacyVault(st?.vault_state)
    }

    private fun applyHomeE2eeOutcome(outcome: E2eeStepOutcomeDto) {
        outcome.outbound_ops.forEach { homeSocket.sendE2ee(it) }
        outcome.ready_sends.forEach { ready ->
            val nonce = ready.nonce
            if (!shouldTransmitReadySend(nonce, outbox.messages, cancelledOutboxNonces)) {
                if (nonce != null) cancelledOutboxNonces.remove(nonce)
                return@forEach
            }
            val safeNonce = nonce!!
            val env = ready.envelope.toJsonObject()
            if (ready.edit_msg_id != null) {
                val sent = homeSocket.editEncryptedNote(ready.target, ready.edit_msg_id, env)
                if (sent) written(safeNonce) else outbox.failed(safeNonce)
            } else {
                val sent = homeSocket.sendEncryptedNote(
                    to = ready.target,
                    envelope = env,
                    files = ready.file_ids,
                    replyId = ready.reply,
                    nonce = safeNonce,
                )
                if (sent) outbox.said(safeNonce) else outbox.failed(safeNonce)
            }
        }
        outcome.blocked_errors.forEach {
            outbox.failed(it.nonce)
            AndroidErrorReporter.report("android_e2ee", "e2ee_home_blocked: ${it.code}")
            showToast(gg.rooftop.Rooftop.ui.i18n.localizeE2eeNotice(it.message, prefs.language))
        }
        outcome.ktAlertCodes().forEach { tellKtAlert(it, "android_e2ee", "e2ee_kt_alert", isPlace = false) }
        if (outcome.state_changed) {
            refreshE2eeVaultSnapshot()
            redecryptAllDmNotes()
        }
    }

    /** Another device signing in is told to the person, but it is no error to report. */
    private fun tellKtAlert(code: String, where: String, what: String, isPlace: Boolean) {
        if (!shouldToastKtAlert(code, isPlace = isPlace, hasHomeE2ee = homeE2ee != null)) return
        if (code != "new_device") AndroidErrorReporter.report(where, "$what: $code")
        showToast(stringsFor(prefs.language).ktAlert(code))
    }

    private fun applyPlaceE2eeOutcome(outcome: E2eeStepOutcomeDto) {
        outcome.outbound_ops.forEach { viewPlaceSocket.sendE2ee(it) }
        val activeBase = _ui.value.activeSpace.baseUrl
        outcome.ready_sends.forEach { ready ->
            val nonce = ready.nonce
            val outboxNow = outbox.messages
            if (!shouldTransmitReadySend(nonce, outboxNow, cancelledOutboxNonces)) {
                if (nonce != null) cancelledOutboxNonces.remove(nonce)
                return@forEach
            }
            val safeNonce = nonce!!
            val tracked = outboxNow.firstOrNull { it.nonce == safeNonce } ?: return@forEach
            if (!tracked.isDm && tracked.base.isNotBlank() && tracked.base != activeBase) {
                return@forEach
            }
            val env = ready.envelope.toJsonObject()
            if (ready.edit_msg_id != null) {
                val sent = viewPlaceSocket.editEncryptedMessage(ready.edit_msg_id, env)
                if (sent) written(safeNonce) else outbox.failed(safeNonce)
            } else {
                val sent = viewPlaceSocket.sayEncrypted(
                    channelId = ready.target,
                    envelope = env,
                    files = ready.file_ids,
                    replyId = ready.reply,
                    nonce = safeNonce,
                )
                if (sent) outbox.said(safeNonce) else outbox.failed(safeNonce)
            }
        }
        outcome.blocked_errors.forEach {
            outbox.failed(it.nonce)
            AndroidErrorReporter.report("android_e2ee", "e2ee_place_blocked: ${it.code}")
            showToast(gg.rooftop.Rooftop.ui.i18n.localizeE2eeNotice(it.message, prefs.language))
        }
        outcome.ktAlertCodes().forEach { tellKtAlert(it, "android_e2ee_kt", "place_kt_alert", isPlace = true) }
        if (outcome.state_changed) {
            _ui.update { it.copy(e2eeRevision = it.e2eeRevision + 1) }
            redecryptAllChannelMessages()
        }
    }

    private fun decryptDirectNote(
        withId: String,
        note: DirectNote,
        isLive: Boolean = false,
        isEdit: Boolean = false,
        sendSyncOp: Boolean = true,
    ): DirectNote {
        val env = note.e2ee ?: run {
            if (isLive && !note.system && !note.call && isDmE2eeEnabled(withId)) {
                return note.copy(
                    text = if (prefs.language.startsWith("fr")) {
                        "Message non chiffré bloqué dans cette conversation chiffrée."
                    } else {
                        "Unencrypted message blocked in this encrypted conversation."
                    },
                    files = emptyList(),
                )
            }
            return note
        }
        val engine = homeE2ee ?: return note.copy(e2eeUnreadableReason = "syncing")
        val res = runCatching {
            engine.decryptEnvelope(
                isDm = true,
                target = withId,
                senderId = note.from,
                envelope = env,
                msgId = note.id,
                isLive = isLive,
                isEdit = isEdit,
            )
        }.getOrNull() ?: return note.copy(e2eeUnreadableReason = "pre_join_no_key")
        if (sendSyncOp && homeSocket.connected.value) {
            res.sync_op?.let { homeSocket.sendE2ee(it) }
        }
        return if (res.ok) {
            val decryptedFiles = if (res.attachments.isNotEmpty()) {
                res.attachments.forEach { e2eeAttachmentDescriptors[it.id] = it }
                res.attachments.map { att ->
                    FileRef(
                        id = att.id,
                        type = att.mime,
                        width = att.width ?: 0,
                        height = att.height ?: 0,
                        name = att.name,
                        size = att.size,
                        spoiler = att.spoiler == true,
                        alt = att.alt,
                        encrypted = true,
                    )
                }
            } else note.files
            note.copy(text = res.text ?: "", files = decryptedFiles, e2eeUnreadableReason = null)
        } else {
            note.copy(text = "", e2eeUnreadableReason = res.unreadable_reason ?: "syncing")
        }
    }

    private fun decryptChannelMessage(
        channelId: String,
        msg: ChatMessage,
        isLive: Boolean = false,
        isEdit: Boolean = false,
        sendSyncOp: Boolean = true,
    ): ChatMessage {
        val env = msg.e2ee ?: run {
            if (msg.event == null && isChannelEncrypted(channelId)) {
                return msg.copy(
                    text = if (prefs.language.startsWith("fr")) {
                        "Message non chiffré bloqué dans ce salon chiffré."
                    } else {
                        "Unencrypted message blocked in this encrypted channel."
                    },
                    files = emptyList(),
                )
            }
            return msg
        }
        val engine = placeE2ee ?: return msg.copy(e2eeUnreadableReason = "syncing")
        val res = runCatching {
            engine.decryptEnvelope(
                isDm = false,
                target = channelId,
                senderId = msg.author,
                envelope = env,
                msgId = msg.id,
                isLive = isLive,
                isEdit = isEdit,
            )
        }.getOrNull() ?: return msg.copy(e2eeUnreadableReason = "pre_join_no_key")
        if (sendSyncOp && viewPlaceSocket.connectedBase.value == _ui.value.activeSpace.baseUrl) {
            res.sync_op?.let { viewPlaceSocket.sendE2ee(it) }
        }
        return if (res.ok) {
            val decryptedFiles = if (res.attachments.isNotEmpty()) {
                res.attachments.forEach { e2eeAttachmentDescriptors[it.id] = it }
                res.attachments.map { att ->
                    FileRef(
                        id = att.id,
                        type = att.mime,
                        width = att.width ?: 0,
                        height = att.height ?: 0,
                        name = att.name,
                        size = att.size,
                        spoiler = att.spoiler == true,
                        alt = att.alt,
                        encrypted = true,
                    )
                }
            } else msg.files
            msg.copy(text = res.text ?: "", files = decryptedFiles, e2eeUnreadableReason = null)
        } else {
            msg.copy(text = "", e2eeUnreadableReason = res.unreadable_reason ?: "syncing")
        }
    }

    private fun redecryptAllDmNotes() {
        _ui.update { st ->
            val updated = st.dmNotes.mapValues { (withId, list) ->
                list.map { prev ->
                    if (prev.e2ee == null) return@map prev
                    val dec = decryptDirectNote(withId, prev)
                    if (dec.e2eeUnreadableReason != null && prev.e2eeUnreadableReason == null && (prev.text.isNotEmpty() || prev.files.isNotEmpty())) prev else dec
                }
            }
            val pins = st.dmPins.mapValues { (withId, list) ->
                list.map { prev ->
                    if (prev.e2ee == null) return@map prev
                    val dec = decryptDirectNote(withId, prev)
                    if (dec.e2eeUnreadableReason != null && prev.e2eeUnreadableReason == null && (prev.text.isNotEmpty() || prev.files.isNotEmpty())) prev else dec
                }
            }
            val previews = decryptLastPreviewsFor(st.friends, st.groups, st.decryptedLastPreviews, sendSyncOp = true, pruneMissing = true)
            st.copy(dmNotes = updated, dmPins = pins, decryptedLastPreviews = previews)
        }
    }

    private val pendingPreviewE2eeSyncOps = LinkedHashMap<String, JsonObject>()

    private fun isGifText(text: String): Boolean {
        val trimmed = text.trim()
        return trimmed.startsWith("https://static") && trimmed.contains(".klipy.com/") && !trimmed.contains(' ') && !trimmed.contains('\n')
    }

    private fun collapseWhitespace(text: String): String =
        text.replace(Regex("[\\r\\n\\t]+"), " ").replace(Regex("\\s+"), " ").trim()

    private fun flushPendingPreviewE2eeSyncOps() {
        if (!homeSocket.connected.value || pendingPreviewE2eeSyncOps.isEmpty()) return
        val ops = pendingPreviewE2eeSyncOps.values.toList()
        pendingPreviewE2eeSyncOps.clear()
        ops.forEach { homeSocket.sendE2ee(it) }
    }

    private fun decryptLastPreviewsFor(
        friends: List<Person>,
        groups: List<Group>,
        existing: Map<String, DecryptedPreview>,
        sendSyncOp: Boolean = true,
        pruneMissing: Boolean = false,
    ): Map<String, DecryptedPreview> {
        val engine = homeE2ee ?: return existing
        val next = LinkedHashMap(existing)
        if (pruneMissing) {
            val activeIds = HashSet<String>(friends.size + groups.size)
            for (f in friends) activeIds.add(f.id)
            for (g in groups) activeIds.add(g.id)
            next.keys.retainAll(activeIds)
        }
        val targets = ArrayList<Pair<String, LastNotePreview?>>(friends.size + groups.size)
        for (f in friends) targets.add(f.id to f.lastPreview)
        for (g in groups) targets.add(g.id to g.lastPreview)
        for ((withId, preview) in targets) {
            val env = preview?.e2ee
            if (preview == null || env == null) {
                next.remove(withId)
                continue
            }
            val iv = env["iv_b64"]?.jsonPrimitive?.contentOrNull.orEmpty()
            val cur = next[withId]
            if (cur != null && cur.noteId == preview.id && cur.iv == iv) continue
            val res = runCatching {
                engine.decryptEnvelope(
                    isDm = true,
                    target = withId,
                    senderId = preview.from,
                    envelope = env,
                    msgId = preview.id,
                    isLive = false,
                    isEdit = false,
                )
            }.getOrNull() ?: continue
            res.sync_op?.let { op ->
                if (sendSyncOp && homeSocket.connected.value) {
                    homeSocket.sendE2ee(op)
                } else {
                    val scope = op["scope"]?.jsonPrimitive?.contentOrNull ?: withId
                    pendingPreviewE2eeSyncOps[scope] = op
                }
            }
            if (res.ok) {
                val rawText = res.text.orEmpty()
                val kind: String
                val clean: String
                val count: Int?
                if (isGifText(rawText)) {
                    kind = "gif"
                    clean = ""
                    count = null
                } else {
                    val collapsed = collapseWhitespace(rawText).take(140)
                    if (collapsed.isNotEmpty()) {
                        kind = "text"
                        clean = collapsed
                        count = null
                    } else if (res.attachments.isNotEmpty()) {
                        count = res.attachments.size
                        clean = ""
                        val mime = res.attachments.first().mime
                        kind = when {
                            mime.startsWith("image/") -> "image"
                            mime.startsWith("video/") -> "video"
                            mime.startsWith("audio/") -> "audio"
                            else -> "file"
                        }
                    } else {
                        kind = "text"
                        clean = ""
                        count = null
                    }
                }
                next[withId] = DecryptedPreview(noteId = preview.id, iv = iv, text = clean, kind = kind, fileCount = count)
            } else {
                next.remove(withId)
            }
        }
        return next
    }

    private fun previewFromDirectNote(note: DirectNote, st: RooftopUiState): LastNotePreview {
        val rawText = note.text
        val singleLine = collapseWhitespace(rawText).take(140)
        var fileCount: Int? = null
        var textOut = ""
        val kind = when {
            note.e2ee != null -> "e2ee"
            note.wizz -> "wizz"
            note.sound != null -> "sound"
            note.call -> if (note.callMissed) "call_missed" else "call"
            note.system -> {
                textOut = singleLine
                "system"
            }
            isGifText(rawText) -> "gif"
            singleLine.isNotEmpty() -> {
                textOut = singleLine
                "text"
            }
            note.files.isNotEmpty() -> {
                fileCount = note.files.size
                val mime = note.files.first().type
                when {
                    mime.startsWith("image/") -> "image"
                    mime.startsWith("video/") -> "video"
                    mime.startsWith("audio/") -> "audio"
                    else -> "file"
                }
            }
            else -> "text"
        }
        val authorName = note.persona?.name?.takeIf { it.isNotBlank() }
            ?: st.friends.firstOrNull { it.id == note.from }?.shownName
            ?: if (note.from == st.meAccountId) st.account.name else null
        return LastNotePreview(
            id = note.id,
            from = note.from,
            fromName = authorName,
            text = textOut,
            at = note.at,
            kind = kind,
            fileCount = fileCount,
            callDurationSec = note.callDurationSec,
            e2ee = note.e2ee,
        )
    }

    private fun decryptedPreviewFromDirectNote(note: DirectNote): DecryptedPreview? {
        if (note.e2ee == null || note.e2eeUnreadableReason != null) return null
        val iv = note.e2ee["iv_b64"]?.jsonPrimitive?.contentOrNull.orEmpty()
        if (isGifText(note.text)) {
            return DecryptedPreview(noteId = note.id, iv = iv, text = "", kind = "gif", fileCount = null)
        }
        val clean = collapseWhitespace(note.text).take(140)
        if (clean.isNotEmpty()) {
            return DecryptedPreview(noteId = note.id, iv = iv, text = clean, kind = "text", fileCount = null)
        }
        if (note.files.isNotEmpty()) {
            val mime = note.files.first().type
            val kind = when {
                mime.startsWith("image/") -> "image"
                mime.startsWith("video/") -> "video"
                mime.startsWith("audio/") -> "audio"
                else -> "file"
            }
            return DecryptedPreview(noteId = note.id, iv = iv, text = "", kind = kind, fileCount = note.files.size)
        }
        return DecryptedPreview(noteId = note.id, iv = iv, text = "", kind = "text", fileCount = null)
    }

    fun toggleDmPin(withId: String) {
        val cur = _ui.value.dmPrefs[withId]
        val nextPinned = cur?.pinned != true
        val next = (cur ?: DmPref(withId = withId)).copy(
            pinned = nextPinned,
            hidden = if (nextPinned) false else (cur?.hidden == true),
        )
        _ui.update { st ->
            val updated = if (next.isEmpty) st.dmPrefs - withId else st.dmPrefs + (withId to next)
            st.copy(dmPrefs = updated)
        }
        homeSocket.setDmPref(withId, pinned = nextPinned)
        scheduleHomeCacheSave()
    }

    fun toggleDmMute(withId: String) {
        val cur = _ui.value.dmPrefs[withId]
        val nextMuted = cur?.isMutedNow() != true
        val next = (cur ?: DmPref(withId = withId)).copy(muted = nextMuted, mutedUntil = null)
        _ui.update { st ->
            val updated = if (next.isEmpty) st.dmPrefs - withId else st.dmPrefs + (withId to next)
            st.copy(dmPrefs = updated)
        }
        homeSocket.setDmPref(withId, muted = nextMuted, clearMutedUntil = !nextMuted)
        scheduleHomeCacheSave()
    }

    fun toggleDmRead(withId: String) {
        val st = _ui.value
        val unread = st.friends.firstOrNull { it.id == withId }?.unread
            ?: st.groups.firstOrNull { it.id == withId }?.unread
            ?: 0
        if (unread > 0) {
            _ui.update { s ->
                s.copy(
                    friends = s.friends.map { if (it.id == withId) it.copy(unread = 0) else it },
                    groups = s.groups.map { if (it.id == withId) it.copy(unread = 0) else it },
                )
            }
            homeSocket.markRead(withId)
            PushService.cancelRead(getApplication(), withId)
            scheduleHomeCacheSave()
        } else {
            homeSocket.markUnread(withId)
        }
    }

    private fun redecryptAllChannelMessages() {
        _ui.update { st ->
            val updated = st.activeSpace.messagesByChannel.mapValues { (chId, list) ->
                list.map { prev ->
                    if (prev.e2ee == null) return@map prev
                    val dec = decryptChannelMessage(chId, prev)
                    if (dec.e2eeUnreadableReason != null && prev.e2eeUnreadableReason == null && (prev.text.isNotEmpty() || prev.files.isNotEmpty())) prev else dec
                }
            }
            val pins = st.activeSpace.pinsByChannel.mapValues { (_, list) ->
                list.map { prev ->
                    if (prev.e2ee == null) return@map prev
                    val dec = decryptChannelMessage(prev.channel, prev)
                    if (dec.e2eeUnreadableReason != null && prev.e2eeUnreadableReason == null && (prev.text.isNotEmpty() || prev.files.isNotEmpty())) prev else dec
                }
            }
            st.copy(activeSpace = st.activeSpace.copy(messagesByChannel = updated, pinsByChannel = pins))
        }
    }

    // --- GIF Picker ---

    fun searchGifs(query: String) {
        gifSearchJob?.cancel()
        gifSearchJob = viewModelScope.launch {
            _ui.update { it.copy(gifLoading = true) }
            val list = http.searchGifs(query, prefs.language)
            if (!isActive) return@launch
            _ui.update { it.copy(gifResults = list, gifLoading = false) }
        }
    }

    // --- Translation, of one message or of a whole conversation ---

    /** Moves when the language changes or the translation stops: an answer asked before that is dropped. */
    private var translationTurn = 0

    /** Messages shown as written though their conversation is translated: hidden by hand, or already in one's language. */
    private val leftAsWritten: MutableSet<String> = ConcurrentHashMap.newKeySet()

    private fun heldFor(isDm: Boolean, target: String): List<ToTranslate> {
        val st = _ui.value
        return if (isDm) {
            st.dmNotes[target].orEmpty().map { ToTranslate(it.id, it.text, it.from == st.meAccountId, it.e2ee != null, it.system || it.call) }
        } else {
            st.activeSpace.messagesByChannel[target].orEmpty()
                .map { ToTranslate(it.id, it.text, it.author == st.activeSpace.meMemberId, it.e2ee != null, it.event != null) }
        }
    }

    private fun mayTranslate(key: String): Boolean = mayLeaveInClear(
        key,
        conversationEncrypted = { if (it.isDm) isDmE2eeEnabled(it.target) else isChannelEncrypted(it.target) },
        messageEncrypted = { said -> heldFor(said.isDm, said.target).firstOrNull { it.id == said.id }?.encrypted },
    )

    /** False when it could not be: the ones that wait behind are then not asked for. */
    private suspend fun askTranslation(key: String, text: String, byHand: Boolean): Boolean {
        if (!mayTranslate(key)) return false
        val turn = translationTurn
        val st = _ui.value
        val res = http.translateText(text.take(TRANSLATE_MAX_CHARS), translateTargetOf(st.translateLang, st.language), prefs.language)
        if (turn != translationTurn) return false
        val reply = res.getOrNull()
        if (reply == null) {
            if (byHand) showToast(stringsFor(prefs.language).translationUnavailable)
            return false
        }
        val said = messageKeyOf(key) ?: return false
        // Edited or deleted meanwhile: these words are no longer the message's.
        if (heldFor(said.isDm, said.target).none { it.id == said.id && it.text == text }) return true
        if (!byHand && reply.sameLanguage) {
            leftAsWritten += key
        } else if (reply.text.isNotBlank()) {
            _ui.update { it.copy(translations = it.translations + (key to reply.text)) }
        }
        return true
    }

    fun translateMessage(key: String, text: String) {
        if (text.isBlank() || !_ui.value.translateOn) return
        if (!mayTranslate(key)) {
            showToast(
                dmWordsFor(stringsFor(prefs.language)).encrypted,
            )
            return
        }
        if (_ui.value.translations.containsKey(key) || key in _ui.value.translatingKeys) return
        leftAsWritten -= key
        _ui.update { it.copy(translatingKeys = it.translatingKeys + key) }
        viewModelScope.launch {
            try {
                askTranslation(key, text, byHand = true)
            } finally {
                _ui.update { it.copy(translatingKeys = it.translatingKeys - key) }
            }
        }
    }

    fun clearTranslation(key: String) {
        leftAsWritten += key
        _ui.update { it.copy(translations = it.translations - key) }
    }

    private fun autoKeyOf(isDm: Boolean, target: String) = autoTranslateKey(isDm, _ui.value.activeSpace.slug, target)

    /** The conversation on screen, when it is translated as a whole: what others wrote last, a few at a time, silent when refused. */
    private fun translateConversation(isDm: Boolean, target: String) {
        val st = _ui.value
        val autoKey = autoKeyOf(isDm, target)
        if (!st.translateOn || autoKey !in st.autoTranslateChannels) return
        if ((if (isDm) st.openDmId else st.openChannelId) != target) return
        if (if (isDm) isDmE2eeEnabled(target) else isChannelEncrypted(target)) return
        val keyOf = { id: Long -> "${if (isDm) "dm" else "ch"}:$target:$id" }
        val asked = toTranslateAmong(heldFor(isDm, target)) { id ->
            keyOf(id).let { it in st.translations || it in st.translatingKeys || it in leftAsWritten }
        }
        if (asked.isEmpty()) return
        val keys = asked.map { keyOf(it.id) }.toSet()
        val turn = translationTurn
        _ui.update { it.copy(translatingKeys = it.translatingKeys + keys) }
        viewModelScope.launch {
            try {
                for (few in asked.chunked(TRANSLATE_AT_ONCE)) {
                    if (turn != translationTurn || autoKey !in _ui.value.autoTranslateChannels) break
                    if (few.map { async { askTranslation(keyOf(it.id), it.text, byHand = false) } }.awaitAll().any { !it }) break
                }
            } finally {
                _ui.update { it.copy(translatingKeys = it.translatingKeys - keys) }
            }
        }
    }

    private fun translateOpenConversation() {
        _ui.value.openDmId?.let { translateConversation(isDm = true, target = it) }
        _ui.value.openChannelId?.let { translateConversation(isDm = false, target = it) }
    }

    /** New words under a message: what was said of the old ones goes, and a translated conversation says the new. */
    private fun translationEdited(isDm: Boolean, target: String, id: Long, words: String, before: String?) {
        if (words == before) return
        val key = "${if (isDm) "dm" else "ch"}:$target:$id"
        leftAsWritten -= key
        _ui.update { it.copy(translations = it.translations - key) }
        translateConversation(isDm, target)
    }

    private fun forgetTranslations() {
        translationTurn++
        stopDraftTranslation()
        leftAsWritten.clear()
        _ui.update { it.copy(translations = emptyMap(), translatingKeys = emptySet()) }
    }

    private var draftJob: Job? = null

    private fun stopDraftTranslation() {
        draftJob?.cancel()
        _ui.update { it.copy(draftTranslating = null) }
    }

    /** [sealed]: what is written there is the words of an encrypted message, being edited. */
    private fun draftPlace(conversation: String, sealed: Boolean): DraftPlace {
        val st = _ui.value
        val sp = st.activeSpace
        val dm = st.openDmId?.takeIf { conversation == "dm:$it" }
        val room = st.openChannelId?.takeIf { conversation == Drafts.channelKey(sp.slug, it) }
        return DraftPlace(
            open = dm != null || room != null,
            told = if (dm != null) serverTold(true, "", dm) else room != null && serverTold(false, sp.baseUrl, room),
            encrypted = sealed || (dm != null && isDmE2eeEnabled(dm)) || (room != null && isChannelEncrypted(room)),
        )
    }

    /** Says it when the words of [conversation] never go to the server, being encrypted. */
    fun draftIsSealed(conversation: String, sealed: Boolean): Boolean =
        draftPlace(conversation, sealed).encrypted.also { if (it) showToast(dmWordsFor(stringsFor(prefs.language)).encrypted) }

    /** The language of one's answers in [conversation], and what is written there goes into it at once. Null forgets it. */
    fun pickDraftLang(conversation: String, code: String?, sealed: Boolean) {
        prefs.setDraftTranslateLang(conversation, code)
        _ui.update { it.copy(draftTranslateLangs = prefs.draftTranslateLangs, recentTranslateLangs = prefs.recentTranslateLangs) }
        if (code != null) translateDraft(conversation, sealed)
    }

    /** Only ever on a press, and never from an encrypted conversation: the words written go to the server, and come back in their place. */
    fun translateDraft(conversation: String, sealed: Boolean) {
        val lang = _ui.value.draftTranslateLangs[conversation] ?: return
        val asked = drafts.of(conversation).value
        if (!_ui.value.translateOn || asked.isBlank()) return
        val w = dmWordsFor(stringsFor(prefs.language))
        if (asked.trim().length > TRANSLATE_MAX_CHARS) return showToast(w.tooLong)
        stopDraftTranslation()
        _ui.update { it.copy(draftTranslating = conversation) }
        draftJob = viewModelScope.launch {
            val res = http.translateDraft(asked, lang, prefs.language) { draftPlace(conversation, sealed) }
            ensureActive()
            _ui.update { it.copy(draftTranslating = null) }
            val reply = res.getOrNull()?.takeIf { it.text.isNotBlank() }
            if (reply == null) {
                val stayed = (res.exceptionOrNull() as? DraftStayed)?.why
                if (stayed == DraftStay.GONE) return@launch
                if (stayed == DraftStay.ENCRYPTED) return@launch showToast(w.encrypted)
                showToast(
                    when ((res.exceptionOrNull() as? TranslateRefused)?.why) {
                        TranslateRefusal.BURST -> w.tooMany
                        TranslateRefusal.DAY -> w.dailyLimit
                        TranslateRefusal.EVERYONE -> w.notToday
                        else -> w.notNow
                    },
                )
                return@launch
            }
            // One left the conversation, or went on writing.
            if (!draftPlace(conversation, sealed).open) return@launch
            when (draftAnswer(asked, drafts.of(conversation).value, reply)) {
                DraftAnswer.REPLACE -> drafts.of(conversation).value = reply.text.take(MESSAGE_MAX_LEN)
                DraftAnswer.ALREADY -> showToast(w.already)
                DraftAnswer.LEAVE -> Unit
            }
        }
    }

    /** Null follows the language of the app. */
    fun setTranslateLang(langCode: String?) {
        prefs.translateLang = langCode
        _ui.update { it.copy(translateLang = prefs.translateLang, recentTranslateLangs = prefs.recentTranslateLangs) }
        forgetTranslations()
        translateOpenConversation()
    }

    fun setTranslateOn(on: Boolean) {
        prefs.translateOn = on
        _ui.update { it.copy(translateOn = on) }
        forgetTranslations()
        translateOpenConversation()
    }

    /** The whole conversation in one's language, or back as it was written. */
    fun toggleAutoTranslate(isDm: Boolean, target: String) {
        val on = prefs.toggleAutoTranslate(autoKeyOf(isDm, target))
        val prefix = "${if (isDm) "dm" else "ch"}:$target:"
        leftAsWritten.removeAll { it.startsWith(prefix) }
        _ui.update { st ->
            st.copy(
                autoTranslateChannels = prefs.autoTranslateChannels,
                translations = if (on) st.translations else st.translations.filterKeys { !it.startsWith(prefix) },
            )
        }
        if (on) translateConversation(isDm, target)
    }

    // --- Friends & Groups ---

    fun addFriend(pseudo: String) {
        if (pseudo.isBlank()) return
        homeSocket.addFriend(pseudo)
        showToast(stringsFor(prefs.language).friendRequestSent(pseudo))
    }

    fun acceptFriend(id: String) = homeSocket.acceptFriend(id)
    fun removeFriend(id: String) {
        homeSocket.removeFriend(id)
        if (_ui.value.openDmId == id) closeDm()
    }

    /** How loud one hears someone in the call, by their id in it. */
    fun hear(voiceId: String, next: HeardVoice) {
        hearing.choose(voiceId, next)
        hearingChanged()
    }

    /** Someone just muted or blocked is cut at once, the sound they had sent too. */
    private fun hearingChanged() {
        voiceEngine.applyHearing()
        soundbox.hearingChanged()
    }

    /**
     * [id]: an account, or `name:` and the handle a server verified. Nothing is shown as done before the server says so,
     * with the list it keeps.
     */
    fun blockUser(id: String, on: Boolean) {
        val nonce = "$BLOCK_NONCE${UUID.randomUUID()}"
        blockNonce = nonce
        if (!homeSocket.setBlocked(id, on, nonce)) return blockFailed(nonce, on)
        _ui.update { it.copy(blockAsked = true) }
        viewModelScope.launch {
            delay(BLOCK_ANSWER_MS)
            blockFailed(nonce, on)
        }
    }

    /** Said once, and never after the answer. */
    private fun blockFailed(nonce: String, on: Boolean = true) {
        if (blockNonce != nonce) return
        blockNonce = null
        _ui.update { it.copy(blockAsked = false) }
        val s = stringsFor(prefs.language)
        showToast(if (on) personWordsFor(s).notBlocked else s.errorGeneric)
    }

    /** Toggle one server role on a member from their profile card, matching `shared/roles.ts`. */
    fun toggleMemberRole(memberId: String, roleId: String) {
        val space = _ui.value.activeSpace
        if (!space.connected) return
        val actor = space.members.firstOrNull { it.id == space.meMemberId } ?: return
        val target = space.members.firstOrNull { it.id == memberId } ?: return
        val role = space.roles.firstOrNull { it.id == roleId } ?: return
        if (!canAssignRoleTo(actor, target, role, space.roles)) return
        viewPlaceSocket.assignRoles(memberId, toggledRoleIds(target, roleId))
    }

    /** About someone, not a message: the server they were met on is told, or the private side. */
    fun reportPerson(memberId: String?, base: String, accountId: String?, why: String, detail: String) {
        if (memberId == null) {
            val nonce = reportWait.asked(home = true)
            awaitReport(nonce, accountId != null && homeSocket.reportDm(withId = accountId, nonce = nonce, why = why, detail = detail))
            return
        }
        val nonce = reportWait.asked(home = false)
        val sent = if (base == _ui.value.activeSpace.baseUrl) {
            viewPlaceSocket.reportMessage(why = why, nonce = nonce, channelId = null, memberId = memberId, detail = detail)
        } else {
            voicePlaceSocket.reportMessage(why = why, nonce = nonce, channelId = null, memberId = memberId, detail = detail)
        }
        awaitReport(nonce, sent)
    }

    fun reportChannelMessage(channelId: String, messageId: Long, memberId: String?, why: String, detail: String) {
        val nonce = reportWait.asked(home = false)
        val left = viewPlaceSocket.reportMessage(
            why = why,
            nonce = nonce,
            channelId = channelId,
            messageId = messageId,
            memberId = memberId,
            detail = detail.takeIf { it.isNotBlank() },
        )
        awaitReport(nonce, left)
    }

    /** About who wrote it, in a group too: the server refuses a report about the group itself. */
    fun reportDmMessage(authorId: String, noteId: Long, why: String, detail: String) {
        val nonce = reportWait.asked(home = true)
        val left = homeSocket.reportDm(
            withId = authorId,
            nonce = nonce,
            why = why,
            noteId = noteId,
            detail = detail.takeIf { it.isNotBlank() },
        )
        awaitReport(nonce, left)
    }

    private fun awaitReport(nonce: String, left: Boolean) {
        viewModelScope.launch {
            if (left) delay(REPORT_ANSWER_MS)
            if (reportWait.givenUp(nonce)) sayReport(ReportAnswer.Unconfirmed)
        }
    }

    private fun sayReport(answer: ReportAnswer) {
        val s = stringsFor(prefs.language)
        showToast(
            when (answer) {
                ReportAnswer.Sent -> s.reportSent
                is ReportAnswer.Wait -> s.waitSeconds(answer.seconds)
                ReportAnswer.Enough -> s.reportEnough
                ReportAnswer.Unconfirmed -> s.reportUnconfirmed
            }
        )
    }

    fun setPipMode(inPip: Boolean) {
        _ui.update { it.copy(isInPipMode = inPip) }
    }
    fun startDm(name: String) = homeSocket.startDm(name)
    fun handleDmRequest(from: String, action: String) = homeSocket.handleDmRequest(from, action)
    fun createGroup(memberIds: List<String>, name: String) {
        val first = memberIds.firstOrNull() ?: return
        homeSocket.createGroup(first, memberIds.drop(1), name.takeIf { it.isNotBlank() })
    }

    fun renameGroup(groupId: String, name: String) {
        val clean = name.trim()
        if (groupId.isBlank() || clean.isEmpty()) return
        homeSocket.renameGroup(groupId, clean)
    }

    fun addFriendsToGroup(groupId: String, memberIds: List<String>) {
        if (groupId.isBlank() || memberIds.isEmpty()) return
        homeSocket.addToGroup(groupId, memberIds)
    }

    fun kickGroupMember(groupId: String, memberId: String) {
        if (groupId.isBlank() || memberId.isBlank()) return
        homeSocket.kickFromGroup(groupId, memberId)
    }

    fun transferGroup(groupId: String, memberId: String) {
        if (groupId.isBlank() || memberId.isBlank()) return
        homeSocket.transferGroup(groupId, memberId)
    }

    fun leaveGroup(groupId: String) {
        if (groupId.isBlank()) return
        homeSocket.leaveGroup(groupId)
        if (_ui.value.openDmId == groupId) closeDm()
    }

    // --- Voice Rooms & DM Calls ---

    fun joinVoiceChannel(channel: Channel) {
        val sp = _ui.value.activeSpace
        if (sp.baseUrl.isBlank()) return
        connectVoiceOnPlace(
            slug = sp.slug,
            baseUrl = sp.baseUrl,
            channelId = channel.id,
            title = channel.name,
            subtitle = sp.info.name,
            startMuted = channel.muteOnJoin,
        )
    }

    /** What a call asked for by hand keeps from the one before: only a phone call's cut goes from one to the next. */
    private fun keptCut(): CutBy? = voiceEngine.cutBy.takeIf { it == CutBy.PHONE }

    private fun connectVoiceOnPlace(
        slug: String,
        baseUrl: String,
        channelId: String,
        title: String,
        subtitle: String,
        startMuted: Boolean,
        cutBy: CutBy? = keptCut(),
    ) {
        val muted = startMuted || cutBy != null
        val cleanup = planVoiceSwitch(
            currentlyActive = voiceEngine.state.value.active,
            currentInHome = activeVoiceInHome,
            currentBase = voiceTargetBase,
            currentTarget = voiceTargetChannel,
            nextInHome = false,
            nextBase = baseUrl,
            nextTarget = channelId,
        )
        if (cleanup.sameTarget) {
            _ui.update { it.copy(voiceScreenOpen = true) }
            return
        }
        if (cleanup.leaveHomeCall) homeSocket.leaveCall()
        if (cleanup.leavePlaceVoice) voicePlaceSocket.setVoice(null)

        activeVoiceInHome = false
        voiceSeat.asked()
        voiceTargetBase = baseUrl
        voiceTargetChannel = channelId
        followRoom()
        // Another room was chosen meanwhile.
        firstVoiceAt = null
        val asked = VoiceWait(baseUrl, SystemClock.elapsedRealtime(), channelId, muted)
        pendingVoiceJoin = asked
        voiceAgain = { off, by -> connectVoiceOnPlace(slug, baseUrl, channelId, title, subtitle, off, by) }
        voiceEngine.startConnecting(
            isDmCall = false,
            targetId = channelId,
            serverBase = baseUrl,
            title = title,
            subtitle = subtitle,
            startMuted = muted,
            defaultSpeaker = prefs.defaultSpeakerOn,
            cutBy = cutBy,
        )
        watchArrival()
        val sameBase = voicePlaceSocket.connectedBase.value == baseUrl
        if (sameBase) {
            pendingVoiceJoin = null
            nameVoiceRoom()
            voicePlaceSocket.setVoice(
                VoiceState(channel = channelId, muted = muted, deafened = false, noClips = if (!prefs.allowVoiceInClips) true else null)
            )
        } else {
            _ui.update {
                it.copy(
                    voiceSpaceBaseUrl = baseUrl,
                    voiceSpaceMeMemberId = if (it.activeSpace.baseUrl == baseUrl) it.activeSpace.meMemberId else "",
                    voiceSpaceMembers = if (it.activeSpace.baseUrl == baseUrl) it.activeSpace.members else emptyList(),
                )
            }
            val voiceCustom = customServerBySlug(slug) ?: customServerByUrl(baseUrl)
            val voiceIsCustom = voiceCustom != null || isCustomSpaceSlug(slug)
            val trustedVoice = !voiceIsCustom && isTrustedRooftopHost(baseUrl, http.frontUrl)
            viewPlaceSocket.trimForExternalVoice()
            voicePlaceSocket.connect(
                serverBase = baseUrl,
                displayName = voiceCustom?.accountName ?: _ui.value.account.name ?: "",
                invite = voiceCustom?.invite,
                password = voiceCustom?.password,
                audienceOverride = if (trustedVoice) http.placeAudience(slug, baseUrl) else null,
                useAccountPass = trustedVoice,
                accountCookie = voiceCustom?.accountCookie,
            )
            viewModelScope.launch {
                delay(VOICE_WAIT_MS)
                if (pendingVoiceJoin === asked) voiceNotAnswered()
            }
        }
        _ui.update { it.copy(voiceScreenOpen = true) }
    }

    fun joinDmCall(withId: String, title: String, startMuted: Boolean = false, cutBy: CutBy? = keptCut()) {
        val muted = startMuted || cutBy != null
        PushService.cancelForKey(getApplication(), "call:$withId")
        forgetLookedRoom()
        val cleanup = planVoiceSwitch(
            currentlyActive = voiceEngine.state.value.active,
            currentInHome = activeVoiceInHome,
            currentBase = voiceTargetBase,
            currentTarget = voiceTargetChannel,
            nextInHome = true,
            nextBase = http.frontUrl,
            nextTarget = withId,
        )
        if (cleanup.sameTarget) {
            _ui.update { it.copy(voiceScreenOpen = true, incomingCall = null) }
            return
        }
        if (cleanup.leaveHomeCall) homeSocket.leaveCall()
        if (cleanup.leavePlaceVoice) voicePlaceSocket.setVoice(null)
        if (cleanup.disconnectPlaceSocket) voicePlaceSocket.disconnect()

        activeVoiceInHome = true
        voiceSeat.asked()
        voiceTargetBase = http.frontUrl
        voiceTargetChannel = withId
        followRoom()
        firstVoiceAt = null
        pendingVoiceJoin = null
        voiceAgain = { off, by -> joinDmCall(withId, title, off, by) }
        voiceEngine.startConnecting(
            isDmCall = true,
            targetId = withId,
            serverBase = http.frontUrl,
            title = title,
            subtitle = "Rooftop",
            startMuted = muted,
            defaultSpeaker = prefs.defaultSpeakerOn,
            cutBy = cutBy,
        )
        watchArrival()
        homeSocket.joinCall(withId, muted = muted, deafened = false, noClips = !prefs.allowVoiceInClips)
        _ui.update { it.copy(voiceScreenOpen = true, incomingCall = null, voiceSpaceBaseUrl = "", voiceSpaceMeMemberId = "", voiceSpaceMembers = emptyList()) }
    }

    fun declineIncomingCall(withId: String) {
        ringingCalls.remove(withId)
        PushService.cancelForKey(getApplication(), "call:$withId")
        homeSocket.declineCall(withId)
        _ui.update { it.copy(incomingCall = null) }
        if (!appInForeground && ringingCalls.isEmpty()) {
            scheduleBackgroundPark()
        }
    }

    fun leaveVoice(tellServer: Boolean = true) {
        val wasHome = activeVoiceInHome
        activeVoiceInHome = false
        voiceSeat.left()
        voiceTargetChannel = null
        voiceTargetBase = null
        firstVoiceAt = null
        pendingVoiceJoin = null
        voiceSpaceMeMemberId = ""
        voicePlace = null
        mediaAgainJob?.cancel()
        mediaAgainJob = null
        voiceAgain = null
        voiceEngine.leave()
        if (wasHome) {
            if (tellServer) homeSocket.leaveCall()
        } else {
            if (tellServer) voicePlaceSocket.setVoice(null)
            voicePlaceSocket.disconnect()
        }
        _ui.update { it.copy(voiceScreenOpen = false, voiceSpaceBaseUrl = "", voiceSpaceMeMemberId = "", voiceSpaceMembers = emptyList(), voiceSpaceChannels = emptyList(), voiceSpaceInfo = null) }
        followRoom()
        soundbox.left()
        if (!appInForeground) {
            scheduleBackgroundPark()
        }
    }

    /** The server turned the call away, or took it back: nothing is left waiting, and it is said why. */
    private fun voiceTurnedAway(why: VoiceRefusal, said: String? = null) {
        // Moved, it goes on elsewhere: telling the server we leave would end it there too.
        leaveVoice(tellServer = why != VoiceRefusal.MOVED)
        showToast(said ?: stringsFor(prefs.language).voiceRefusal(why))
    }

    /** The call asked for never came, or its sound never came back: nothing is left waiting, and it may be tried again. */
    private fun voiceNotAnswered() {
        val again = voiceAgain
        // A mic cut meanwhile stays cut.
        val muted = voiceEngine.state.value.muted
        val cutBy = voiceEngine.cutBy
        leaveVoice()
        sayNotAnswered(again?.let { { it(muted, cutBy) } })
    }

    private fun sayNotAnswered(retry: (() -> Unit)?) = showToast(homeWordsFor(stringsFor(prefs.language)).noAnswer, retry)

    private fun watchArrival() {
        arrivalJob?.cancel()
        arrivalJob = viewModelScope.launch { if (!arrives(voiceEngine.state, voiceEngine.steps)) voiceNotAnswered() }
    }

    fun openVoiceScreen() {
        if (voiceState.value.active) _ui.update { it.copy(voiceScreenOpen = true) }
    }

    fun closeVoiceScreen() {
        _ui.update { it.copy(voiceScreenOpen = false) }
    }

    fun sendVoiceWizz() {
        val ch = voiceTargetChannel ?: return
        if (voiceWizzBlockNow() != null) return
        val sent = if (activeVoiceInHome) homeSocket.wizz(ch) else voicePlaceSocket.sendWizz(ch)
        if (!sent) return
        startWizzCooldown(if (activeVoiceInHome) "dm:$ch" else "room:$ch")
        triggerLocalWizzFeedback()
    }

    /** [by]: who sent it, unless it is ours or nobody knows. */
    private fun triggerLocalWizzFeedback(by: String? = null, direct: Boolean = false) {
        val s = stringsFor(_ui.value.language)
        _ui.update { it.copy(wizzPulseCount = it.wizzPulseCount + 1) }
        gg.rooftop.Rooftop.voice.WizzFeedback.play(getApplication())
        showToast("⚡ " + (by?.let { dmWordsFor(s).wizzBy(it, direct) } ?: "${s.wizz}!"))
    }

    /** Starts or stops the room's radio on this phone only. */
    fun toggleRoomRadio() {
        _ui.update { it.copy(radioListening = !it.radioListening) }
        followRoomRadio()
    }

    /** What a voice room is called: until its server tells it, only that it is one, never its id. */
    private fun voiceTitle(room: String, rooms: List<Channel>): String =
        rooms.nameOf(room) ?: voiceBarWordsFor(stringsFor(prefs.language)).room

    /** The call says the names its server just told. */
    private fun nameVoiceRoom() {
        val room = voiceTargetChannel?.takeIf { !activeVoiceInHome } ?: return
        voiceEngine.rename(_ui.value.voiceSpaceChannels.nameOf(room), voicePlace?.name)
    }

    /** What the room one sits in plays: its radio, and its video. */
    private fun followRoom() {
        followRoomRadio()
        val room = voiceTargetChannel.takeIf { !activeVoiceInHome }
        val watch = _ui.value.voiceSpaceChannels.firstOrNull { it.id == room }?.watch
        watchTogether.follow(room, watch, offered = room != null && room != voicePlace?.afkChannelId)
    }

    /** Keeps what is heard with what the room plays: another station is followed, a radio turned off or a call left stops it. */
    private fun followRoomRadio() {
        val st = _ui.value
        val target = voiceTargetChannel.takeIf { !activeVoiceInHome }
        val url = if (st.radioListening) roomRadioUrl(st.voiceSpaceChannels, target) else null
        if (url == null && st.radioListening) _ui.update { it.copy(radioListening = false) }
        roomRadio.tune(url, muted = voiceEngine.state.value.deafened)
    }

    /** Back on a new connection during a call: say where we are, or the server gives our seat away after its grace. */
    private fun resumeVoiceAfterReconnect() {
        val st = voiceEngine.state.value
        if (!st.active || voiceTargetChannel == null) return
        syncVoiceStateToServer(st.muted, st.deafened, st.cameraOn)
        voiceSeat.asked()
        voiceEngine.signallingBack()
    }

    /**
     * The sound of the call is gone and we still have our seat: a new pass is asked for until it opens, as on the web, and
     * the call ends when it has not for two minutes. Without a seat (our connection is cut too), the one that gives it back
     * comes with a pass.
     */
    private fun askMediaAgain() {
        if (mediaAgainJob?.isActive == true) return
        mediaAgainJob = viewModelScope.launch {
            val until = SystemClock.elapsedRealtime() + MEDIA_HOLD_MS
            delay(1_200L)
            while (true) {
                val target = voiceTargetChannel ?: return@launch
                if (!voiceEngine.mediaHeld) {
                    if (SystemClock.elapsedRealtime() > until) {
                        voiceNotAnswered()
                        return@launch
                    }
                    if (!voiceSeat.waiting) {
                        // Our seat first: the server may have given it away while the connection stood.
                        voiceEngine.state.value.let { syncVoiceStateToServer(it.muted, it.deafened, it.cameraOn) }
                        if (activeVoiceInHome) homeSocket.requestMedia(target) else voicePlaceSocket.requestMedia()
                    }
                } else if (!voiceEngine.state.value.connecting) return@launch
                delay(2_500L)
            }
        }
    }

    /** Says again where we are: it never takes the call back from another device of ours, only walking in does. */
    private fun syncVoiceStateToServer(muted: Boolean, deafened: Boolean, cam: Boolean) {
        val target = voiceTargetChannel ?: return
        val screen = voiceEngine.state.value.screenOn
        val noClips = !prefs.allowVoiceInClips
        if (activeVoiceInHome) {
            homeSocket.joinCall(target, muted = muted, deafened = deafened, cam = cam, screen = screen, noClips = noClips, resume = true)
        } else {
            voicePlaceSocket.setVoice(
                VoiceState(channel = target, muted = muted, deafened = deafened, cam = cam, screen = screen, noClips = if (noClips) true else null),
                resume = true,
            )
        }
    }

    private fun sendVoiceActivityToServer() {
        if (!activeVoiceInHome && voiceTargetChannel != null && voiceEngine.state.value.active && !voiceSeat.waiting) {
            voicePlaceSocket.voiceActivity()
        }
    }

    // --- Profile, Settings, Loot, Devices & Feedback ---

    fun setPresence(status: PresenceStatus) {
        _ui.update { it.copy(selfStatus = status) }
        homeSocket.setPresence(status = status)
    }

    /** Sends one change to the profile; [onDone] says whether the server kept it. */
    fun changeProfile(change: ProfileChange, onDone: (Boolean) -> Unit) {
        // Queued for later, it would be said refused and come true afterwards.
        if (!_ui.value.homeConnected) return onDone(false)
        val giveUp = profileSaves.sent(onDone)
        homeSocket.changeProfile(change.fields)
        viewModelScope.launch {
            delay(SERVER_ANSWER_MS)
            giveUp()
        }
    }

    /** Null once the account has its new name. */
    fun updateUsername(newName: String, onDone: (SignInRefusal?) -> Unit) {
        viewModelScope.launch {
            val res = http.saveAccount(name = newName.trim())
            if (res.error != null) {
                onDone(SignInRefusal.of(SignInRefusal.Asked.NAME, res))
            } else {
                _ui.update { it.copy(account = it.account.copy(name = res.name ?: newName.trim())) }
                showToast(stringsFor(prefs.language).usernameUpdated)
                onDone(null)
            }
        }
    }

    /** A photo already framed: drawn again by the app, it carries nothing of where or when it was taken. */
    fun uploadAvatar(jpeg: ByteArray, onDone: (Boolean) -> Unit) {
        val token = _ui.value.homeUploadToken
        if (token.isBlank()) return onDone(false)
        viewModelScope.launch {
            val dims = probeImageSize(jpeg)
            val sent = http.uploadFile(http.frontUrl, true, token, jpeg, "avatar.jpg", "image/jpeg", dims.first, dims.second)
            val file = sent.getOrNull() ?: run {
                uploadRefusal(sent.exceptionOrNull()?.message)?.said(stringsFor(prefs.language))?.let(::showToast)
                return@launch onDone(false)
            }
            changeProfile(ProfileChange.photo(file.id)) { saved ->
                if (saved) showToast(stringsFor(prefs.language).avatarUpdated)
                onDone(saved)
            }
        }
    }

    fun setPalette(paletteId: String) {
        prefs.paletteId = paletteId
        _ui.update { it.copy(paletteId = paletteId) }
        syncAccountPrefs(AccountPrefs(theme = paletteId))
        viewModelScope.launch { http.countUse("feat_theme", paletteId) }
    }

    fun setAmbiance(ambianceId: String) {
        val norm = normalizeAmbianceId(ambianceId)
        prefs.ambianceId = norm
        _ui.update { it.copy(ambianceId = norm) }
        syncAccountPrefs(AccountPrefs(ambiance = norm))
        viewModelScope.launch { http.countUse("feat_ambiance", norm) }
    }

    fun setFontScale(scale: Float) {
        val clamped = scale.coerceIn(0.85f, 1.30f)
        prefs.fontScale = clamped
        _ui.update { it.copy(fontScale = clamped) }
        syncAccountPrefs(AccountPrefs(fontSize = fontScaleToPx(clamped)))
    }

    fun setChatStyleView(view: ChatStyleView) {
        prefs.chatStyleView = view.id
        _ui.update { it.copy(chatStyleView = view) }
        syncAccountPrefs(AccountPrefs(chatStyleView = view.id))
    }

    fun activeUserProfile(): UserProfile = _ui.value.myProfile()

    fun buildOutgoingPersona(): MessagePersona? {
        val st = _ui.value
        val prof = activeUserProfile()
        val realHandle = st.account.name?.trim().orEmpty()
        val name = prof.name.trim().ifEmpty { realHandle }
        if (name.isEmpty()) return null
        val cleanedStyle = RooftopChatStyleEngine.cleanChatStyle(prof.style)
        val color = RooftopChatStyleEngine.bannerColor(prof.color)
        val customized = (realHandle.isNotEmpty() && name != realHandle) ||
            cleanedStyle != null ||
            color != RooftopChatStyleEngine.BANNER_DEFAULT
        if (!customized) return null
        return MessagePersona(
            id = prof.id,
            name = name,
            handle = realHandle.takeIf { it.isNotEmpty() },
            avatar = prof.avatar ?: st.selfAvatar,
            color = color,
            style = cleanedStyle,
        )
    }

    fun saveChatStyle(color: String? = null, style: ChatStyle? = null, clearStyle: Boolean = false) {
        val current = activeUserProfile()
        val nextColor = color?.let { RooftopChatStyleEngine.bannerColor(it) } ?: current.color
        val nextStyle = if (clearStyle) null else (if (style != null) RooftopChatStyleEngine.cleanChatStyle(style) else current.style)
        val updated = current.copy(color = nextColor, style = nextStyle)
        _ui.update { st ->
            val rest = st.profiles.filterNot { it.id == updated.id }
            st.copy(profiles = listOf(updated) + rest)
        }
        homeSocket.saveProfile(
            id = updated.id,
            color = if (color != null) nextColor else null,
            style = if (!clearStyle && style != null) nextStyle else null,
            clearStyle = clearStyle || (style != null && nextStyle == null),
        )
    }

    fun setLanguage(langCode: String) {
        prefs.language = langCode
        _ui.update { it.copy(language = langCode) }
        // « Automatic » follows the app's language.
        if (_ui.value.translateLang == null) forgetTranslations()
        if (http.currentCookie() != null) viewModelScope.launch { http.saveAccount(lang = langCode) }
        refreshReleaseNotes()
    }

    fun setDefaultSpeaker(on: Boolean) {
        prefs.defaultSpeakerOn = on
        _ui.update { it.copy(defaultSpeakerOn = on) }
    }

    fun setCameraQuality(quality: CameraQuality) {
        prefs.cameraQuality = quality.wire
        _ui.update { it.copy(cameraQuality = quality) }
        voiceEngine.cameraQualityChanged()
    }

    fun setVoiceChoices(next: VoiceChoices) {
        voiceChoicesKept.choose(next)
        voiceEngine.choicesChanged()
    }

    fun setAllowVoiceInClips(allow: Boolean) {
        prefs.allowVoiceInClips = allow
        _ui.update { it.copy(allowVoiceInClips = allow) }
        val st = voiceEngine.state.value
        if (st.active && voiceTargetChannel != null) {
            syncVoiceStateToServer(st.muted, st.deafened, st.cameraOn)
        }
    }

    fun refreshInventory() = homeSocket.refreshInventory()
    fun openLootCrate(crate: LootCrate) {
        if (_ui.value.crateOpening?.let { !it.won && !it.failed } == true) return
        val asked = CrateOpening(crate)
        _ui.update { it.copy(crateOpening = asked) }
        homeSocket.openLootCrate(crate.id)
        viewModelScope.launch {
            delay(CRATE_ANSWER_MS)
            if (_ui.value.crateOpening === asked) crateNotOpened()
        }
    }

    /** True when a crate was waiting for the server's answer: it stays closed, and says so. */
    private fun crateNotOpened(): Boolean {
        val waiting = _ui.value.crateOpening?.takeIf { !it.won && !it.failed } ?: return false
        _ui.update { it.copy(crateOpening = waiting.copy(failed = true)) }
        return true
    }

    fun crateSeen() = _ui.update { it.copy(crateOpening = null) }
    fun equipBadge(badgeId: String, equipped: Boolean) = homeSocket.equipBadge(badgeId, equipped)

    fun loadDevices() {
        _ui.update { it.copy(devicesLoad = ListLoad.LOADING) }
        viewModelScope.launch {
            val list = http.listDevices(prefs.language)
            _ui.update { it.copy(devices = list ?: it.devices, devicesLoad = loadOf(list)) }
        }
    }

    /** What rings in a room of the server on screen: for good, or until then. */
    fun setRoomNotify(room: String, notify: RoomNotify, until: Long? = null) {
        val st = _ui.value
        val next = roomPrefSet(room, notify, until, st.roomPrefs[room], st.usualNotify, System.currentTimeMillis())
        homeSocket.setRoomPref(next)
        keepRoomPref(next)
    }

    /** Cut for a while or for good, back to what it was. */
    fun uncutRoom(room: String) {
        val st = _ui.value
        val back = RoomNotify.of(st.roomPrefs[room]?.back)
        setRoomNotify(room, if (back == null || back == RoomNotify.MUTED) st.usualNotify else back)
    }

    private fun keepRoomPref(pref: RoomPref) = _ui.update {
        val next = it.copy(roomPrefs = it.roomPrefs + (pref.room to pref))
        next.copy(spaces = reconcileSpacesWithActiveReads(next.spaces, next.activeSpace, next.roomNotifyPrefs))
    }

    fun setDmPrivacy(mode: String) {
        _ui.update { it.copy(dmPrivacy = mode) }
        homeSocket.setDmPrivacy(mode)
    }

    fun renameDevice(id: String, label: String) {
        val clean = label.trim().take(32)
        viewModelScope.launch {
            if (http.renameDevice(id, clean, prefs.language)) {
                _ui.update { st -> st.copy(devices = st.devices.map { if (it.id == id) it.copy(label = clean) else it }) }
            } else {
                showToast(accountStringsFor(stringsFor(prefs.language)).notSaved)
            }
        }
    }

    fun revokeOtherDevices() {
        viewModelScope.launch {
            if (http.revokeOtherDevices(prefs.language)) {
                homeSocket.kickOtherDevices()
                loadDevices()
            } else {
                showToast(accountStringsFor(stringsFor(prefs.language)).notSaved)
            }
        }
    }

    fun revokeDevice(id: String) {
        viewModelScope.launch {
            if (http.revokeDevice(id, prefs.language)) {
                _ui.update { st -> st.copy(devices = st.devices.filterNot { it.id == id }) }
                loadDevices()
            }
        }
    }

    private var dictationRoomSnapshot: Triple<Long?, Boolean, Boolean>? = null

    /**
     * Temporarily mutes and deafens any active voice room during feedback dictation and restores
     * the exact prior mute/deafen state immediately when dictation ends.
     */
    fun setFeedbackDictationIsolated(active: Boolean): Boolean {
        val vs = voiceEngine.state.value
        if (active) {
            if (!vs.active) return false
            if (dictationRoomSnapshot == null) {
                dictationRoomSnapshot = Triple(vs.call, vs.muted, vs.deafened)
            }
            if (!vs.deafened) {
                voiceEngine.setDeafened(true, byHand = false)
            } else if (!vs.muted) {
                voiceEngine.setMuted(true, byHand = false)
            }
            return true
        }
        val prev = dictationRoomSnapshot ?: return false
        dictationRoomSnapshot = null
        val (call, wasMuted, wasDeafened) = prev
        // Another call since: its microphone is not this one's to open.
        if (vs.active && vs.call == call) {
            if (!wasDeafened) voiceEngine.setDeafened(false)
            // A phone call that went by meanwhile keeps it cut.
            if (!wasMuted && voiceEngine.cutBy == null) voiceEngine.setMuted(false)
        }
        return false
    }

    suspend fun transcribeFeedbackAudio(wav: ByteArray, live: Boolean) = http.transcribeFeedbackAudio(wav, live)

    private val feedbackQueue = FeedbackQueue(File(application.noBackupFilesDir, "feedback-pending"))
    private var feedbackDelivery: Job? = null
    private var feedbackRetry: Job? = null
    private var feedbackAttempt = 0

    private suspend fun deliverFeedback(item: PendingFeedback) = http.sendFeedback(
        id = item.id, text = item.text, shotsDataUrls = item.shots, videoDataUrl = item.video,
        spoken = item.spoken, view = item.view, size = item.size, diagnostics = item.diagnostics, lang = item.language,
    )

    private fun resumeFeedback() {
        val owner = _ui.value.meAccountId
        if (owner.isBlank() || !appInForeground || !network.online || !_ui.value.homeConnected || feedbackDelivery?.isActive == true) return
        feedbackRetry?.cancel()
        feedbackDelivery = viewModelScope.launch {
            while (isActive && appInForeground && network.online && _ui.value.homeConnected) {
                val item = runCatching { withContext(Dispatchers.IO) { feedbackQueue.next(owner) } }.getOrElse {
                    retryFeedbackLater()
                    return@launch
                } ?: run { feedbackAttempt = 0; return@launch }
                if (!isActive || owner != _ui.value.meAccountId) break
                val result = deliverFeedback(item)
                if (!isActive || owner != _ui.value.meAccountId) break
                if (result.exceptionOrNull()?.let(::retryFeedback) == true) {
                    retryFeedbackLater()
                    break
                }
                if (runCatching { withContext(Dispatchers.IO) { feedbackQueue.remove(item) } }.isFailure) {
                    retryFeedbackLater()
                    break
                }
                feedbackAttempt = 0
                val words = stringsFor(prefs.language)
                showToast(if (result.isSuccess) words.feedbackSent else words.feedbackSendFailed)
            }
        }
    }

    private fun retryFeedbackLater() {
        feedbackRetry?.cancel()
        val wait = feedbackRetryMs(feedbackAttempt)
        feedbackAttempt = (feedbackAttempt + 1).coerceAtMost(6)
        feedbackRetry = viewModelScope.launch { delay(wait); resumeFeedback() }
    }

    private var feedbackId = newFeedbackId()
    private fun newFeedbackId() = java.util.UUID.randomUUID().toString()

    fun updateFeedbackDraft(draft: String) {
        prefs.feedbackDraft = draft
        _ui.update { it.copy(feedbackDraft = draft) }
    }

    fun submitFeedback(
        text: String,
        imageUris: List<Uri>,
        videoUri: Uri? = null,
        spoken: Boolean = false,
        viewName: String = "native-android",
        includeDiagnostics: Boolean = true,
        onDone: (Boolean) -> Unit,
    ) {
        if (text.isBlank() && imageUris.isEmpty() && videoUri == null) return
        val app = getApplication<Application>()
        val resolver = app.contentResolver
        val metrics = app.resources.displayMetrics
        val screenSize = "${metrics.widthPixels}x${metrics.heightPixels}"
        val vs = voiceEngine.state.value
        val st = _ui.value
        if (st.feedbackSending) return
        val id = feedbackId
        val session = feedbackQueue.generation
        fun stillCurrent(): Boolean {
            if (id != feedbackId) return false
            if (st.meAccountId == _ui.value.meAccountId) return true
            _ui.update { it.copy(feedbackSending = false) }
            onDone(false)
            return false
        }
        _ui.update { it.copy(feedbackSending = true) }
        viewModelScope.launch {
            val shots = withContext(Dispatchers.IO) {
                imageUris.take(6).mapNotNull { uri -> encodeThumbnailDataUrl(app, uri) }
            }
            val videoDataUrl = withContext(Dispatchers.IO) {
                videoUri?.let { encodeVideoDataUrl(resolver, it) }
            }
            val diag = if (includeDiagnostics) {
                buildString {
                    append("app=rooftop-android-native version=${BuildConfig.ROOFTOP_VERSION} ")
                    append("sdk=${android.os.Build.VERSION.SDK_INT} model=${android.os.Build.MODEL} ")
                    append("size=$screenSize view=$viewName ")
                    append("home_ws=${st.homeConnected} space_ws=${st.activeSpace.connected} ")
                    append("voice_active=${vs.active} voice_route=${vs.audioRoute} voice_e2ee=${vs.e2ee.status.name.lowercase()} ")
                    append("e2ee_vault=${st.e2eeVaultState}")
                }
            } else ""
            if (!stillCurrent()) return@launch
            val words = stringsFor(prefs.language)
            val item = PendingFeedback(st.meAccountId, id, text, shots, videoDataUrl, spoken, viewName, screenSize, diag, prefs.language)
            val missing = shots.size != imageUris.take(6).size || (videoUri != null && videoDataUrl == null)
            val result = when {
                missing -> Result.failure(IllegalArgumentException("feedback_media"))
                !network.online -> Result.failure(IOException("offline"))
                else -> deliverFeedback(item)
            }
            if (!stillCurrent()) return@launch
            val queued = result.exceptionOrNull()?.let(::retryFeedback) == true && item.owner.isNotBlank() &&
                runCatching { withContext(Dispatchers.IO) { feedbackQueue.save(item, session) } }.isSuccess
            if (!stillCurrent()) return@launch
            _ui.update { it.copy(feedbackSending = false) }
            if (result.isSuccess || queued) {
                feedbackId = newFeedbackId()
                prefs.feedbackDraft = ""
                _ui.update { it.copy(feedbackDraft = "") }
                showToast(if (queued) words.feedbackQueued else words.feedbackSent)
                if (queued) retryFeedbackLater()
                onDone(true)
            } else {
                showToast(words.feedbackSendFailed)
                onDone(false)
            }
        }
    }

    /** The link still to open, for the screen to save: Android may close the app while one signs in. */
    fun linkToSave(): String? = waitingLink.toSave()

    fun restoreLink(link: String?, opened: String?) = waitingLink.restore(link, opened)

    fun handleDeepLink(uri: Uri, allowDirectVoiceJoin: Boolean = false) {
        if (_ui.value.authStep != AuthStep.READY || !_ui.value.homeConnected || _ui.value.meAccountId.isBlank()) {
            waitingLink.keep(uri.toString(), entersVoice = allowDirectVoiceJoin)
            // It waits for the sign-in, which nothing on screen asks for here.
            if (_ui.value.ownServersOnly) showToast(selfHostWordsFor(stringsFor(prefs.language)).needsRooftop)
            return
        }
        waitingLink.take()
        extractFriendHandleFromLink(uri.scheme, uri.host, uri.path)?.let { pseudo ->
            openOrAddByPseudo(pseudo)
            return
        }
        val scheme = uri.scheme?.lowercase().orEmpty()
        val host = uri.host?.lowercase().orEmpty()
        val segments = uri.pathSegments.orEmpty().filter { it.isNotBlank() }

        // Custom scheme routes (`rooftop://join-voice/<slug>/<channel>`, `rooftop://i/@<pseudo>`, `rooftop://dm/<id>`, `rooftop://u/<pseudo>`)
        if (scheme == "rooftop") {
            when (host) {
                "join-voice" -> {
                    val slug = segments.getOrNull(0)?.trim()?.lowercase()
                    val chId = segments.getOrNull(1)?.trim()
                    if (!slug.isNullOrBlank() && !chId.isNullOrBlank()) {
                        val known = _ui.value.spaces.any { it.slug.equals(slug, ignoreCase = true) } || customServerBySlug(slug) != null
                        if (!isValidSpaceSlug(slug) && !known) return
                        if (allowDirectVoiceJoin) {
                            _ui.update { it.copy(voiceAsked = VoiceAsked(slug, chId)) }
                        } else {
                            // External browsable deep links never silently open the user's microphone or yank them into voice.
                            _ui.update { it.copy(selectedTab = MainTab.SERVERS) }
                            selectSpace(slug, openChannelId = chId)
                        }
                    }
                    return
                }
                "dm" -> {
                    val target = segments.getOrNull(0)
                    if (!target.isNullOrBlank()) {
                        _ui.update { it.copy(selectedTab = MainTab.MESSAGES) }
                        openDm(target)
                    }
                    return
                }
                "i", "r" -> {
                    parseInviteLinkOrCode(uri.toString(), http.siteUrl)?.let(::followInvite)
                    return
                }
            }
        }

        val parsedInvite = parseInviteLinkOrCode(uri.toString(), http.siteUrl)
        if (parsedInvite != null) {
            followInvite(parsedInvite)
            return
        }

        val path = uri.path ?: return
        when {
            path.startsWith("/dm/") -> {
                val target = path.removePrefix("/dm/").substringBefore('/')
                if (target.isNotBlank()) {
                    _ui.update { it.copy(selectedTab = MainTab.MESSAGES) }
                    openDm(target)
                }
            }
        }
    }

    /** The microphone may be opened: what the widget asked for is entered with it cut, and only a tap opens it. */
    fun enterVoiceAsked(asked: VoiceAsked) = joinVoiceBySlugAndChannel(asked.slug, asked.room, cutBy = CutBy.HAND)

    fun forgetVoiceAsked() = _ui.update { it.copy(voiceAsked = null) }

    /** The microphone may be opened: the call answered from its notification is joined, and stops ringing. */
    fun answerCallAsked(asked: CallAsked) {
        PushService.cancelForKey(getApplication(), asked.notification)
        joinDmCall(asked.withId, asked.title)
    }

    fun forgetCallAsked() = _ui.update { it.copy(callAsked = null) }

    private fun openOrAddByPseudo(pseudo: String) {
        val clean = pseudo.trim()
        if (clean.isEmpty()) return
        val state = _ui.value
        val words = gg.rooftop.Rooftop.ui.i18n.profileWordsFor(stringsFor(state.language))
        if (!state.account.name.isNullOrBlank() && state.account.name.equals(clean, ignoreCase = true)) {
            _ui.update { it.copy(selectedTab = MainTab.PROFILE) }
            return
        }
        // Match strictly on canonical @handle (never display name, which can collide across users).
        val existing = state.friends.firstOrNull { it.name.equals(clean, ignoreCase = true) }
        if (existing != null) {
            _ui.update { it.copy(selectedTab = MainTab.MESSAGES) }
            openDm(existing.id)
            return
        }
        val incoming = state.friendAsks.firstOrNull { it.name.equals(clean, ignoreCase = true) }
        if (incoming != null) {
            // Confirm before accepting an incoming request triggered by an external OS link (CSRF protection).
            _ui.update { it.copy(pendingFriendLinkConfirm = FriendLinkPrompt(pseudo = incoming.name, incomingAskId = incoming.id)) }
            return
        }
        if (state.friendAsked.any { it.name.equals(clean, ignoreCase = true) }) {
            _ui.update { it.copy(selectedTab = MainTab.MESSAGES) }
            showToast("${words.requestAlreadySent} @$clean")
            return
        }
        // Confirm before sending a friend request to a stranger from an external OS link.
        _ui.update { it.copy(pendingFriendLinkConfirm = FriendLinkPrompt(pseudo = clean, incomingAskId = null)) }
    }

    fun confirmPendingFriendLink() {
        val prompt = _ui.value.pendingFriendLinkConfirm ?: return
        val words = gg.rooftop.Rooftop.ui.i18n.profileWordsFor(stringsFor(_ui.value.language))
        _ui.update { it.copy(pendingFriendLinkConfirm = null, selectedTab = MainTab.MESSAGES) }
        val askId = prompt.incomingAskId
        if (askId != null) {
            acceptFriend(askId)
            showToast("${words.requestAccepted} @${prompt.pseudo}")
        } else {
            addFriend(prompt.pseudo)
        }
    }

    fun dismissPendingFriendLink() {
        _ui.update { it.copy(pendingFriendLinkConfirm = null) }
    }

    /**
     * Routes clicks on encrypted FCM push notifications directly to the exact DM, call, room,
     * tagged message, friend request, or voice channel (cold-start & warm-resume safe).
     */
    fun handleNotificationOpen(rawKey: String, unsentReply: String? = null) {
        val key = rawKey.trim()
        if (key.isEmpty()) return
        if (_ui.value.authStep != AuthStep.READY || !_ui.value.homeConnected) {
            pendingPushOpenKey = key to unsentReply
            return
        }
        pendingPushOpenKey = null
        val route = PushRouteParser.parse(key) ?: return
        // Dismiss any active overlay/sub-screen so the notification target always appears cleanly on top.
        _ui.update {
            it.copy(
                voiceScreenOpen = false,
                ledSomewhere = it.ledSomewhere + 1,
                showE2eeVaultSheet = false,
                sendWhat = null,
            )
        }
        when (route) {
            is PushRoute.Call -> {
                val meId = _ui.value.meAccountId
                val resolvedId = if (route.targetId.contains('|')) {
                    route.targetId.split('|').firstOrNull { it.isNotBlank() && it != meId } ?: route.targetId
                } else {
                    route.targetId
                }
                val title = _ui.value.dmName(resolvedId, stringsFor(prefs.language))
                _ui.update { it.copy(selectedTab = MainTab.MESSAGES) }
                // It rings until it is answered: the microphone may still have to be allowed.
                openDm(resolvedId, callStillRings = true)
                // The notification may have come after the call ended.
                stopEndedCallsSoon()
                if (route.autoAnswer) {
                    _ui.update { it.copy(callAsked = CallAsked(resolvedId, title, "call:${route.targetId}")) }
                }
            }
            is PushRoute.Dm -> {
                PushService.cancelForKey(getApplication(), "dm:${route.targetId}")
                _ui.update { it.copy(selectedTab = MainTab.MESSAGES) }
                openDm(route.targetId)
                if (!unsentReply.isNullOrBlank()) _ui.update { it.copy(pendingComposerText = unsentReply) }
            }
            is PushRoute.Room -> openFromPush(route.rawBase, route.channelId, messageId = route.messageId)
            is PushRoute.FriendVoice -> openFromPush(route.rawBase, route.roomId, look = true)
            PushRoute.FriendRequests,
            PushRoute.MessagesHome -> {
                _ui.update { it.copy(selectedTab = MainTab.MESSAGES, openDmId = null, openChannelId = null) }
            }
            PushRoute.WhatsNew -> {
                _ui.update { it.copy(showWhatsNewAuto = true) }
            }
        }
    }

    /** The room of a notification. [look]: a voice room to look at before one walks in, the call one is in going on. */
    private fun openFromPush(rawBase: String?, room: String, messageId: Long? = null, look: Boolean = false) {
        _ui.update { it.copy(selectedTab = MainTab.SERVERS, openDmId = null) }
        val st = _ui.value
        val slug = PushRouteParser.resolveSlug(rawBase, st.spaces, http.frontUrl, st.activeSpace.slug, st.savedCustomServers) ?: return
        if (look && !activeVoiceInHome && voiceTargetChannel == room && voiceTargetBase == addressOf(slug)) return openVoiceScreen()
        selectSpace(slug, openChannelId = room, messageId = messageId, look = look)
    }

    private fun triggerHighlightMessage(messageId: Long) {
        _ui.update { it.copy(highlightMessageId = messageId) }
        viewModelScope.launch {
            delay(12_000L)
            if (_ui.value.highlightMessageId == messageId) {
                _ui.update { it.copy(highlightMessageId = null) }
            }
        }
    }

    fun handleSharedContent(text: String?, uris: List<Uri>, directShortcutId: String? = null) {
        val cleanText = text?.trim()?.takeIf { it.isNotEmpty() }
        if (cleanText == null && uris.isEmpty()) return
        if (_ui.value.authStep != AuthStep.READY || !_ui.value.homeConnected) {
            pendingIncomingShare = Triple(cleanText, uris, directShortcutId)
            return
        }
        pendingIncomingShare = null

        // The place tapped in the phone's own sheet is chosen already: one sees what goes, and where, before it leaves.
        val chosen = when (val direct = DirectShareShortcuts.parseShortcutId(directShortcutId)) {
            is DirectShareShortcuts.Target.Dm -> SendPlace("", direct.withId, _ui.value.dmName(direct.withId, stringsFor(prefs.language)), "")
            is DirectShareShortcuts.Target.Channel -> _ui.value.catchupItems
                .firstOrNull { it.serverSlug.equals(direct.slug, ignoreCase = true) && direct.channelId in listOf(it.channelId, it.textChannelId) }
                ?.let { SendPlace(it.serverSlug.lowercase(), it.textChannelId.ifBlank { it.channelId }, it.channelName, it.serverName) }
            null -> null
        }
        _ui.update { it.copy(sendWhat = SendWhat.Share(cleanText, uris, chosen), sentPlaces = prefs.sentPlaces(it.meAccountId)) }
    }

    fun closeSendTo() = _ui.update { it.copy(sendWhat = null) }

    /** Collects cached channel lists for every joined server so « Send to… » searches across all spaces immediately. */
    fun cachedSpacesForShare(): List<SpaceChannelPool> {
        val st = _ui.value
        val activeSlug = st.activeSpace.slug.lowercase()
        val cookie = http.currentCookie()
        val accountKey = cookie?.let { LocalDiskCache.accountKeyFor(it) }
        val origin = http.frontUrl
        return st.spaces.mapNotNull { sp ->
            val slug = sp.slug.trim().lowercase()
            if (slug.isEmpty() || slug == activeSlug) return@mapNotNull null
            val mem = synchronized(spaceMemoryCache) { spaceMemoryCache[slug] }
            val channels = when {
                mem != null && mem.channels.isNotEmpty() -> mem.channels
                accountKey != null -> localCache.loadSpace(accountKey, origin, slug)?.channels.orEmpty()
                else -> emptyList()
            }
            if (channels.isEmpty()) null else SpaceChannelPool(slug = slug, name = sp.name, channels = channels)
        }
    }

    /** Copies an incoming shared `content://` URI into bounded local app cache before switching servers
     * so temporary Android intent URI permissions never expire mid-send across multiple servers. */
    private suspend fun stageSharedUri(uri: Uri): Pair<Uri, UriMeta> = withContext(Dispatchers.IO) {
        val resolver = getApplication<Application>().contentResolver
        val meta = queryUriMeta(resolver, uri)
        if (uri.scheme == "file") return@withContext uri to meta
        val stageDir = File(getApplication<Application>().cacheDir, "shared_stage").apply { mkdirs() }
        val cutoff = System.currentTimeMillis() - 24L * 3600L * 1000L
        stageDir.listFiles()?.forEach { old -> if (old.lastModified() < cutoff) old.delete() }
        val safeName = meta.name.replace(Regex("[^A-Za-z0-9._-]"), "_").take(80).ifBlank { "shared" }
        val copy = File(stageDir, "${System.currentTimeMillis()}-${java.util.UUID.randomUUID()}-$safeName")
        val copied = runCatching {
            resolver.openInputStream(uri)?.use { input ->
                copy.outputStream().use { output ->
                    val buf = ByteArray(64 * 1024)
                    var total = 0L
                    while (true) {
                        val n = input.read(buf)
                        if (n < 0) break
                        total += n
                        if (total > 10_240L * 1024L * 1024L) {
                            copy.delete()
                            return@runCatching false
                        }
                        output.write(buf, 0, n)
                    }
                    true
                }
            } ?: false
        }.getOrDefault(false)
        if (copied && copy.exists()) Uri.fromFile(copy) to meta.copy(sizeBytes = copy.length()) else uri to meta
    }

    private fun outgoingFileFromStaged(uri: Uri, picked: UriMeta, to: FileDestination): OutgoingFile {
        val meta = if (picked.mime.lowercase() in PHONE_ONLY_PHOTOS) picked.copy(name = picked.name.substringBeforeLast('.') + ".jpg", mime = "image/jpeg") else picked
        val isCompressibleImage = meta.mime.startsWith("image/") && meta.mime != "image/svg+xml" && meta.mime != "image/gif"
        val isVideo = meta.mime.startsWith("video/")
        val serverLimit = serverUploadLimitBytes(to)
        val limit = when {
            to.encrypt -> minOf(serverLimit, UPLOAD_STANDARD_MAX_BYTES)
            isCompressibleImage -> 64L * 1024L * 1024L
            meta.mime.startsWith("image/") -> minOf(serverLimit, UPLOAD_STANDARD_MAX_BYTES)
            else -> serverLimit
        }
        val tooHeavy = meta.sizeBytes > limit && !(isVideo && !to.encrypt)
        return OutgoingFile(uri = uri.toString(), fileName = meta.name, mimeType = meta.mime, sizeBytes = meta.sizeBytes, to = to, error = FILE_TOO_LARGE.takeIf { tooHeavy }, fresh = !tooHeavy)
    }

    /** Sends shared content to one or more destinations (DMs, groups, or channels on any server).
     * Stages shared URIs first, waits for each target server ready-gate, re-validates live E2EE state
     * and fresh upload token before enqueuing, and reports any failed destination explicitly. */
    fun sendTo(place: SendPlace, note: String): Boolean = sendTo(listOf(place), note)

    fun sendTo(places: List<SendPlace>, note: String, keptUris: List<Uri>? = null): Boolean {
        val what = _ui.value.sendWhat ?: return false
        if (places.isEmpty()) return false
        val uris = keptUris ?: what.uris
        val lang = prefs.language
        val words = smallWordsFor(stringsFor(lang))
        val text = listOfNotNull(note.trim().ifEmpty { null }, what.text).joinToString("\n")
        if (uris.size > FILES_MAX) { showToast(words.tooManyFiles); return false }
        if (tooLongToSend(text)) { showToast(words.tooLong); return false }
        val primary = places.last()
        _ui.update { it.copy(sendWhat = null, selectedTab = if (primary.isDm) MainTab.MESSAGES else MainTab.SERVERS) }
        val accountId = _ui.value.meAccountId
        val persona = buildOutgoingPersona()
        val needsUpload = uris.isNotEmpty()
        viewModelScope.launch {
            // Stage incoming content:// URIs locally before any server switch can outlive temporary OS read grants.
            val stagedFiles = uris.map { stageSharedUri(it) }
            val failed = mutableListOf<SendPlace>()
            var lastSent: SendPlace? = null

            for (place in places) {
                if (_ui.value.meAccountId != accountId) break
                val ready = if (place.isDm) {
                    var waited = 0
                    while (waited < 50 && (!homeSocket.connected.value || (needsUpload && _ui.value.homeUploadToken.isNullOrBlank()))) {
                        delay(100L)
                        waited++
                    }
                    homeSocket.connected.value && (!needsUpload || !_ui.value.homeUploadToken.isNullOrBlank())
                } else {
                    val already = _ui.value.activeSpace.slug.equals(place.server, ignoreCase = true) &&
                        _ui.value.activeSpace.connected &&
                        (!needsUpload || !_ui.value.activeSpace.uploadToken.isNullOrBlank())
                    if (!already) {
                        selectSpace(place.server)
                        var waited = 0
                        while (waited < 80) {
                            val sp = _ui.value.activeSpace
                            if (sp.slug.equals(place.server, ignoreCase = true) && sp.connected && (!needsUpload || !sp.uploadToken.isNullOrBlank())) break
                            delay(100L)
                            waited++
                        }
                    }
                    val sp = _ui.value.activeSpace
                    sp.slug.equals(place.server, ignoreCase = true) &&
                        sp.connected &&
                        sp.channels.any { it.id == place.id } &&
                        (!needsUpload || !sp.uploadToken.isNullOrBlank())
                }

                if (!ready) {
                    failed += place
                    continue
                }

                // Re-validate LIVE E2EE state and LIVE upload token after ready-gate (never trust stale disk cache).
                val base = if (place.isDm) "" else _ui.value.activeSpace.baseUrl.ifBlank { addressOf(place.server) }
                val target = place.id
                val encrypted = if (place.isDm) isDmE2eeEnabled(target) else isChannelEncrypted(target)
                val uploadToken = if (place.isDm) _ui.value.homeUploadToken.orEmpty() else _ui.value.activeSpace.uploadToken.orEmpty()
                val to = FileDestination(place.isDm, if (place.isDm) http.frontUrl else base, target, encrypted, uploadToken)
                val files = stagedFiles.map { (stagedUri, meta) -> outgoingFileFromStaged(stagedUri, meta, to) }
                enqueueAndAttempt(
                    OutgoingMessage(
                        isDm = place.isDm, base = base, target = target, text = text, files = files, encrypted = encrypted,
                        persona = persona, accountId = accountId, sentTo = place.label,
                    )
                )
                files.filter { it.error == null }.forEach { launch { sendFile(it.localId, encrypted) } }
                prefs.rememberSent(accountId, place.key, System.currentTimeMillis())
                lastSent = place
            }

            val dest = lastSent ?: primary
            if (dest.isDm) openDm(dest.id) else selectSpace(dest.server, openChannelId = dest.id)

            if (failed.isNotEmpty()) {
                val names = failed.joinToString(", ") { it.label }
                val msg = if (lang.startsWith("fr", ignoreCase = true)) {
                    "Échec de l'envoi vers $names"
                } else {
                    "Could not send to $names"
                }
                showToast(msg)
            }
        }
        return true
    }

    /** The server took what was shared into Rooftop. */
    private fun written(nonce: String?) {
        val gone = outbox.written(nonce) ?: return
        gone.sentTo?.let { showToast(smallWordsFor(stringsFor(prefs.language)).sentTo(it)) }
    }

    fun consumePendingComposerText(): String? {
        val txt = _ui.value.pendingComposerText ?: return null
        _ui.update { it.copy(pendingComposerText = null) }
        return txt
    }

    private fun scheduleBackgroundPark() {
        backgroundParkJob?.cancel()
        backgroundParkJob = null
        if (appInForeground) return
        // Park idle WebSockets after a 30 s grace window when not in voice/ringing so Android
        // never kills the cached background process for excessive background CPU (FCM delivers pushes).
        backgroundParkJob = viewModelScope.launch {
            parkOnceIdle(
                idle = {
                    !voiceState.value.active && !voiceSeat.waiting && ringingCalls.isEmpty() && _ui.value.authStep == AuthStep.READY
                },
                park = {
                    homeSocket.disconnect()
                    viewPlaceSocket.parkForBackground()
                },
            )
        }
    }

    fun setAppForeground(foreground: Boolean) {
        appInForeground = foreground
        backgroundParkJob?.cancel()
        backgroundParkJob = null
        if (!foreground) {
            flushCachesOnBackground()
            // Immediately release all idle warm pooled server sockets on backgrounding so FCM push takes over cleanly.
            viewPlaceSocket.closeWarmSocketsForBackground()
            scheduleBackgroundPark()
        }
        if (homeSocket.connected.value) {
            homeSocket.setLooking(foreground)
        }
        if (foreground && _ui.value.authStep == AuthStep.READY) {
            resumeFeedback()
            homeSocket.onForegroundResume()
            viewPlaceSocket.onForegroundResume()
            voicePlaceSocket.onForegroundResume()
            outbox.wake()
            val st = _ui.value
            val openCh = st.openChannelId
            if (openCh != null && st.activeSpace.connected) {
                if (st.activeSpace.baseUrl.isNotBlank()) {
                    PushService.cancelForRoom(getApplication(), openCh, st.activeSpace.baseUrl)
                }
                if (st.activeSpace.hasNewerByChannel[openCh] != true) {
                    viewPlaceSocket.markRead(openCh, MAX_SAFE_READ_ID)
                    requestChannelSync(openCh)
                }
            }
            val openDm = st.openDmId
            if (openDm != null && homeSocket.connected.value) {
                // Coming back to the app does not answer: a call from this conversation keeps ringing.
                PushService.cancelForKey(getApplication(), "dm:$openDm", true)
                if (st.dmHasNewer[openDm] != true) {
                    homeSocket.markRead(openDm)
                    requestDmSync(openDm)
                }
            }
            if (!accountVerifiedOnline && http.currentCookie() != null) {
                verifySessionOnline()
            }
            refreshHomeData()
        }
    }

    fun showToast(message: String, retry: (() -> Unit)? = null) {
        _ui.update { it.withToast(message, retry) }
    }

    fun consumeToast(seq: Long? = null) {
        _ui.update { it.withoutToast(seq) }
    }

    // --- Socket Event Collectors ---

    private fun collectHomeEvents() {
        viewModelScope.launch {
            homeSocket.events.collect { evt ->
                soundbox.home(evt)
                when (evt) {
                    is HomeEvent.Welcome -> {
                        syncedDms.clear()
                        ringingCalls.clear()
                        stopEndedCallsSoon()
                        // Preserve exact server-ordered spaces (`shared/spaces.ts` orderSpaces + user's synced spaceOrder).
                        val orderedSpaces = evt.spaces
                        val front = http.frontUrl
                        forgetGone(orderedSpaces, evt.hubLeft)
                        spaceLayoutSync.welcome(evt.me, evt.spaceLayout, evt.spaceOrder)
                        _ui.update {
                            it.copy(
                                homeConnected = true,
                                meAccountId = evt.me,
                                homeUploadToken = evt.uploadToken,
                                friends = evt.friends,
                                friendAsks = evt.asks,
                                friendAsked = evt.asked,
                                blockedUsers = evt.blocked,
                                dmPrivacy = evt.dmPrivacy,
                                groups = evt.groups,
                                spaces = orderedSpaces,
                                hubLeft = evt.hubLeft,
                                roomPrefs = evt.roomPrefs.associateBy { it.room },
                                dmPrefs = evt.dmPrefs.associateBy { it.withId },
                                selfStatus = evt.status,
                                selfMood = evt.mood,
                                selfAvatar = evt.avatar,
                                dmRequests = evt.dmRequests,
                                inventory = evt.inventory,
                                // Client-pinned E2EE anti-downgrade: UNION server `dmE2ee` into locally pinned targets.
                                dmE2eeTargets = prefs.dmE2eePins(evt.me) + evt.dmE2ee,
                                profiles = evt.profiles,
                            )
                        }
                        resumeFeedback()
                        val mergedDmE2ee = _ui.value.dmE2eeTargets
                        prefs.setDmE2eePins(evt.me, mergedDmE2ee)
                        homeSocket.syncVerifiedEncryptedDms(mergedDmE2ee)
                        PushService.syncE2eeDmTargets(getApplication(), mergedDmE2ee)
                        // Reconcile the OS notification shade against authoritative server read state after
                        // waking from background park so notifications already read on PC/Web disappear immediately.
                        val appCtx = getApplication<Application>()
                        for (f in evt.friends) {
                            if (f.unread == 0) PushService.cancelRead(appCtx, f.id)
                        }
                        for (g in evt.groups) {
                            if (g.unread == 0) PushService.cancelRead(appCtx, g.id)
                        }
                        for (sp in orderedSpaces) {
                            if (sp.unread == 0 && sp.mentions == 0) {
                                PushService.cancelForServer(appCtx, sp.baseUrl(front))
                            }
                        }
                        initHomeE2ee(evt.me)
                        flushPendingPreviewE2eeSyncOps()
                        redecryptAllDmNotes()
                        if (activeVoiceInHome) resumeVoiceAfterReconnect()
                        outbox.wake()
                        val push = pendingPushToken
                        if (push != null) {
                            homeSocket.registerPushDevice(push.first, push.second, prefs.language)
                        } else {
                            PushPlugin.retryIfNeeded()
                        }
                        homeSocket.setLooking(appInForeground)
                        // Replay pending notification / deep link / share BEFORE falling back to lastSpaceSlug
                        // so cold-start notification taps route straight to the exact server/channel/DM!
                        var routedFromLaunch = false
                        pendingPushOpenKey?.let { (key, unsentReply) ->
                            pendingPushOpenKey = null
                            handleNotificationOpen(key, unsentReply)
                            routedFromLaunch = true
                        }
                        if (!routedFromLaunch) {
                            val entersVoice = waitingLink.entersVoice
                            waitingLink.take()?.let { link ->
                                handleDeepLink(Uri.parse(link), allowDirectVoiceJoin = entersVoice)
                                routedFromLaunch = true
                            }
                        }
                        if (_ui.value.activeSpace.slug.isBlank()) {
                            val savedCustom = _ui.value.savedCustomServers
                            val initialSlug = prefs.lastSpaceSlug
                                ?.takeIf { s -> orderedSpaces.any { it.slug == s } || savedCustom.any { it.slug.equals(s, ignoreCase = true) } }
                                ?: orderedSpaces.firstOrNull { it.slug == OFFICIAL_SLUG }?.slug
                                ?: orderedSpaces.firstOrNull()?.slug
                                ?: OFFICIAL_SLUG.takeUnless { evt.hubLeft }
                            initialSlug?.let { selectSpace(it) }
                        }
                        _ui.value.openDmId?.let { dmId ->
                            requestDmSync(dmId)
                            homeSocket.markRead(dmId)
                        }
                        pendingIncomingShare?.let { (text, uris, shortcutId) ->
                            pendingIncomingShare = null
                            handleSharedContent(text, uris, shortcutId)
                        }
                        publishDirectShareShortcuts()
                        scheduleHomeCacheSave()
                    }
                    is HomeEvent.ProfilesUpdated -> {
                        _ui.update { it.copy(profiles = evt.profiles) }
                        scheduleHomeCacheSave()
                        profileSaves.answered(true)
                    }
                    is HomeEvent.Spaces -> {
                        val front = http.frontUrl
                        // One's own deletion says where to go next, before the server is gone from the screen.
                        serverWait.servers(evt.list.map { it.baseUrl(front) }.toSet())
                        forgetGone(evt.list, evt.hubLeft)
                        // Preserve exact server-ordered spaces (`shared/spaces.ts` + user's synced custom spaceOrder).
                        _ui.update { st ->
                            val reconciled = if (st.activeSpace.connected && st.activeSpace.reads.isNotEmpty()) {
                                reconcileSpacesWithActiveReads(evt.list, st.activeSpace, st.roomNotifyPrefs)
                            } else evt.list
                            st.copy(spaces = reconciled, hubLeft = evt.hubLeft)
                        }
                        for (sp in evt.list) {
                            if (sp.unread == 0 && sp.mentions == 0) {
                                PushService.cancelForServer(getApplication(), sp.baseUrl(front))
                            }
                        }
                        spaceLayoutSync.ordered(evt.order)
                        scheduleHomeCacheSave()
                    }
                    is HomeEvent.SpaceActivity -> {
                        _ui.update { st ->
                            st.copy(spaces = applySpaceActivity(st.spaces, st.activeSpace, evt, st.roomNotifyPrefs))
                        }
                        if (evt.unread == 0 && evt.mentions == 0 && evt.slug.isNotBlank()) {
                            PushService.cancelForServer(getApplication(), addressOf(evt.slug))
                        }
                    }
                    is HomeEvent.SpaceLayoutReceived -> spaceLayoutSync.received(evt.layout)
                    is HomeEvent.PersonUpdate -> {
                        _ui.update { st ->
                            when (evt.role) {
                                "friend" -> {
                                    val prev = st.friends.firstOrNull { it.id == evt.person.id }
                                    // Presence-only spread omits lastPreview; preserve held preview when lastAt matches.
                                    val mergedPerson = if (evt.person.lastPreview == null && prev != null && evt.person.lastAt == prev.lastAt) {
                                        evt.person.copy(lastPreview = prev.lastPreview)
                                    } else evt.person
                                    val nextFriends = upsertPerson(st.friends, mergedPerson)
                                    val nextDec = if (evt.person.lastPreview != null) {
                                        decryptLastPreviewsFor(listOf(mergedPerson), emptyList(), st.decryptedLastPreviews)
                                    } else {
                                        st.decryptedLastPreviews
                                    }
                                    st.copy(
                                        friends = nextFriends, dmRequests = st.dmRequests.filterNot { it.from == evt.person.id },
                                        friendAsks = st.friendAsks.filterNot { it.id == evt.person.id },
                                        friendAsked = st.friendAsked.filterNot { it.id == evt.person.id },
                                        decryptedLastPreviews = nextDec,
                                    )
                                }
                                "ask" -> st.copy(friendAsks = upsertPerson(st.friendAsks, evt.person))
                                "asked" -> st.copy(friendAsked = upsertPerson(st.friendAsked, evt.person))
                                else -> st
                            }
                        }
                        scheduleHomeCacheSave()
                    }
                    is HomeEvent.Gone -> {
                        // Preserve client-side `dmE2eeTargets` pin & toggle watermark
                        // on unsigned server `gone`.
                        dmE2eeLocalDisabled.remove(evt.id)
                        _ui.update { st ->
                            st.copy(
                                dmRequests = st.dmRequests.filterNot { it.from == evt.id && it.mode != "history" },
                                openDmId = st.openDmId?.takeUnless { it == evt.id },
                                friends = st.friends.filterNot { it.id == evt.id },
                                friendAsks = st.friendAsks.filterNot { it.id == evt.id },
                                friendAsked = st.friendAsked.filterNot { it.id == evt.id },
                            )
                        }
                        publishDirectShareShortcuts()
                        scheduleHomeCacheSave()
                    }
                    is HomeEvent.NoteReceived -> {
                        evt.note.nonce?.let { cancelledOutboxNonces.remove(it) }
                        written(evt.note.nonce)
                        val decNote = decryptDirectNote(evt.withId, evt.note, isLive = true, isEdit = false)
                        dmTypingStopped(evt.withId, decNote.from)
                        _ui.update { st ->
                            val prev = st.dmNotes[evt.withId].orEmpty()
                            val next = (prev.filterNot { it.id == decNote.id } + decNote).sortedBy { it.id }
                            val isViewing = st.openDmId == evt.withId
                            val isOwnEcho = decNote.from == st.meAccountId
                            val bumpUnread = !isViewing && !isOwnEcho && decNote.countsUnread
                            val isHeard = decNote.heard != null
                            val preview = if (isHeard) null else previewFromDirectNote(decNote, st)
                            val friends = st.friends.map { f ->
                                if (f.id == evt.withId) {
                                    f.copy(
                                        unread = if (isOwnEcho) 0 else if (bumpUnread) f.unread + 1 else f.unread,
                                        lastAt = if (!isHeard) maxOf(f.lastAt, decNote.at) else f.lastAt,
                                        lastPreview = if (!isHeard && decNote.at >= f.lastAt) preview else f.lastPreview,
                                    )
                                } else f
                            }
                            val groups = st.groups.map { g ->
                                if (g.id == evt.withId) {
                                    g.copy(
                                        unread = if (isOwnEcho) 0 else if (bumpUnread) g.unread + 1 else g.unread,
                                        lastAt = if (!isHeard) maxOf(g.lastAt, decNote.at) else g.lastAt,
                                        lastPreview = if (!isHeard && decNote.at >= g.lastAt) preview else g.lastPreview,
                                    )
                                } else g
                            }
                            val nextDecPreviews = if (isHeard) {
                                st.decryptedLastPreviews
                            } else if (decNote.e2ee != null) {
                                val dp = decryptedPreviewFromDirectNote(decNote)
                                if (dp != null) st.decryptedLastPreviews + (evt.withId to dp) else st.decryptedLastPreviews - evt.withId
                            } else {
                                st.decryptedLastPreviews - evt.withId
                            }
                            val away = st.dmHasNewer[evt.withId] == true
                            st.copy(
                                dmNotes = if (away) st.dmNotes else st.dmNotes + (evt.withId to next),
                                friends = friends,
                                groups = groups,
                                decryptedLastPreviews = nextDecPreviews,
                            )
                        }
                        scheduleHomeCacheSave()
                        if (evt.withId in syncedDms) {
                            dmSyncedId[evt.withId] = maxOf(dmSyncedId[evt.withId] ?: 0L, decNote.id)
                            dmLastSyncedAtMs[evt.withId] = System.currentTimeMillis()
                        }
                        if (_ui.value.openDmId == evt.withId) {
                            homeSocket.markRead(evt.withId, decNote.id)
                        } else if (decNote.from == _ui.value.meAccountId) {
                            PushService.cancelRead(getApplication(), evt.withId)
                        }
                        scheduleDmsCacheSave()
                        translateConversation(isDm = true, target = evt.withId)
                    }
                    is HomeEvent.NotesPage -> {
                        val decNotes = evt.notes.map { decryptDirectNote(evt.withId, it) }
                        if (evt.around != null) {
                            if (activeDmAround[evt.withId] == evt.around) activeDmAround.remove(evt.withId)
                            loadingNewerDmLastId.remove(evt.withId)
                            val sorted = decNotes.sortedBy { it.id }
                            val found = sorted.any { it.id == evt.around }
                            _ui.update { st ->
                                if (found) {
                                    st.copy(
                                        dmNotes = st.dmNotes + (evt.withId to sorted),
                                        dmHasMore = st.dmHasMore + (evt.withId to evt.more),
                                        dmHasNewer = st.dmHasNewer + (evt.withId to evt.newer),
                                        dmAroundMiss = st.dmAroundMiss - evt.withId,
                                        loadedDms = st.loadedDms + evt.withId,
                                    )
                                } else {
                                    st.copy(dmAroundMiss = st.dmAroundMiss + (evt.withId to evt.around))
                                }
                            }
                            if (found) {
                                if (evt.newer) {
                                    // Clear high watermark so reconnect/reopen never merges a far-future delta across a gap.
                                    syncedDms.remove(evt.withId)
                                    dmSyncedId.remove(evt.withId)
                                    dmLastSyncedAtMs.remove(evt.withId)
                                } else {
                                    syncedDms.add(evt.withId)
                                    sorted.lastOrNull()?.id?.takeIf { it > 0L }?.let { dmSyncedId[evt.withId] = it }
                                    dmLastSyncedAtMs[evt.withId] = System.currentTimeMillis()
                                }
                            } else if (_ui.value.dmNotes[evt.withId].isNullOrEmpty()) {
                                sendPlainDmOpen(evt.withId)
                            }
                            return@collect
                        }
                        if (evt.after != null) {
                            loadingNewerDmLastId.remove(evt.withId)
                            val curHasNewer = _ui.value.dmHasNewer[evt.withId] == true
                            val tailId = _ui.value.dmNotes[evt.withId]?.lastOrNull()?.id
                            if (curHasNewer && tailId != evt.after) {
                                return@collect
                            }
                        }
                        if (evt.before == null && evt.after == null) {
                            val hadPlainOpen = (pendingPlainDmOpenCount[evt.withId] ?: 0) > 0
                            if (hadPlainOpen) {
                                pendingPlainDmOpenCount.compute(evt.withId) { _, cur ->
                                    val next = (cur ?: 0) - 1
                                    if (next > 0) next else null
                                }
                            }
                            val pendingAround = activeDmAround[evt.withId]
                            if (pendingAround != null) {
                                if (decNotes.none { it.id == pendingAround }) {
                                    if (hadPlainOpen) {
                                        if (_ui.value.dmNotes[evt.withId].isNullOrEmpty() && decNotes.isNotEmpty()) {
                                            _ui.update { st ->
                                                st.copy(
                                                    dmNotes = st.dmNotes + (evt.withId to decNotes.sortedBy { it.id }),
                                                    dmHasMore = st.dmHasMore + (evt.withId to evt.more),
                                                    loadedDms = st.loadedDms + evt.withId,
                                                )
                                            }
                                        }
                                        return@collect
                                    }
                                    // Older Home server ignored `around`: clear pending flag & accept latest page for LoadOlder fallback.
                                    activeDmAround.remove(evt.withId)
                                } else {
                                    activeDmAround.remove(evt.withId)
                                }
                            }
                        }
                        val needFullRefresh = evt.after != null && evt.newer && _ui.value.dmHasNewer[evt.withId] != true
                        _ui.update { st ->
                            val existing = st.dmNotes[evt.withId].orEmpty()
                            val staleBefore = evt.before != null && existing.firstOrNull()?.id != evt.before
                            val merged = if (staleBefore) existing else mergeDmNotes(existing, decNotes, evt.before, evt.after)
                            val nextHasMore = if (evt.after != null || staleBefore) {
                                st.dmHasMore
                            } else {
                                st.dmHasMore + (evt.withId to evt.more)
                            }
                            val nextHasNewer = if (evt.before == null) {
                                st.dmHasNewer + (evt.withId to (evt.after != null && evt.newer))
                            } else {
                                st.dmHasNewer
                            }
                            val newest = merged.lastOrNull { it.heard == null }
                            val newestAt = newest?.at ?: 0L
                            val fallbackPreview = newest?.let { previewFromDirectNote(it, st) }
                            val friends = if (newestAt > 0L) {
                                st.friends.map { f ->
                                    if (f.id == evt.withId) {
                                        f.copy(
                                            lastAt = maxOf(f.lastAt, newestAt),
                                            lastPreview = f.lastPreview ?: fallbackPreview,
                                        )
                                    } else f
                                }
                            } else st.friends
                            val groups = if (newestAt > 0L) {
                                st.groups.map { g ->
                                    if (g.id == evt.withId) {
                                        g.copy(
                                            lastAt = maxOf(g.lastAt, newestAt),
                                            lastPreview = g.lastPreview ?: fallbackPreview,
                                        )
                                    } else g
                                }
                            } else st.groups
                            st.copy(
                                dmNotes = st.dmNotes + (evt.withId to merged),
                                dmHasMore = nextHasMore,
                                dmHasNewer = nextHasNewer,
                                loadedDms = st.loadedDms + evt.withId,
                                friends = friends,
                                groups = groups,
                            )
                        }
                        if (needFullRefresh) {
                            sendPlainDmOpen(evt.withId)
                        } else if (evt.before == null) {
                            if (evt.after != null && evt.newer) {
                                syncedDms.remove(evt.withId)
                                dmSyncedId.remove(evt.withId)
                                dmLastSyncedAtMs.remove(evt.withId)
                            } else {
                                syncedDms.add(evt.withId)
                                val maxId = _ui.value.dmNotes[evt.withId]?.lastOrNull()?.id ?: evt.after
                                if (maxId != null && maxId > 0L) {
                                    dmSyncedId[evt.withId] = maxId
                                } else {
                                    dmSyncedId.remove(evt.withId)
                                }
                                dmLastSyncedAtMs[evt.withId] = System.currentTimeMillis()
                            }
                        }
                        scheduleDmsCacheSave()
                        translateConversation(isDm = true, target = evt.withId)
                    }
                    is HomeEvent.NoteEdited -> {
                        val decNote = decryptDirectNote(evt.withId, evt.note, isLive = true, isEdit = true)
                        val before = _ui.value.dmNotes[evt.withId]?.firstOrNull { it.id == decNote.id }?.text
                        _ui.update { st ->
                            val list = st.dmNotes[evt.withId].orEmpty().map { if (it.id == decNote.id) decNote else it }
                            val pins = st.dmPins.mapValues { (withId, held) -> if (withId == evt.withId) held.map { if (it.id == decNote.id) decNote else it } else held }
                            val updatedPreview = previewFromDirectNote(decNote, st)
                            val friends = st.friends.map { f ->
                                if (f.id == evt.withId && f.lastPreview?.id == decNote.id) f.copy(lastPreview = updatedPreview) else f
                            }
                            val groups = st.groups.map { g ->
                                if (g.id == evt.withId && g.lastPreview?.id == decNote.id) g.copy(lastPreview = updatedPreview) else g
                            }
                            val isActivePreview = st.decryptedLastPreviews[evt.withId]?.noteId == decNote.id ||
                                friends.any { it.id == evt.withId && it.lastPreview?.id == decNote.id } ||
                                groups.any { it.id == evt.withId && it.lastPreview?.id == decNote.id }
                            val nextDec = if (isActivePreview && decNote.e2ee != null) {
                                val dp = decryptedPreviewFromDirectNote(decNote)
                                if (dp != null) st.decryptedLastPreviews + (evt.withId to dp) else st.decryptedLastPreviews - evt.withId
                            } else st.decryptedLastPreviews
                            st.copy(
                                dmNotes = st.dmNotes + (evt.withId to list),
                                dmPins = pins,
                                friends = friends,
                                groups = groups,
                                decryptedLastPreviews = nextDec,
                            )
                        }
                        scheduleHomeCacheSave()
                        scheduleDmsCacheSave()
                        translationEdited(isDm = true, evt.withId, decNote.id, decNote.text, before)
                    }
                    is HomeEvent.NoteDeleted -> noteDeleted(evt)
                    is HomeEvent.ReactionsUpdated -> {
                        _ui.update { st ->
                            val list = st.dmNotes[evt.withId].orEmpty().map {
                                if (it.id == evt.noteId) it.copy(reactions = evt.reactions) else it
                            }
                            st.copy(dmNotes = st.dmNotes + (evt.withId to list))
                        }
                        scheduleDmsCacheSave()
                    }
                    is HomeEvent.Read -> {
                        val unread = evt.unread ?: 0
                        _ui.update { st ->
                            st.copy(
                                friends = st.friends.map { if (it.id == evt.withId) it.copy(unread = unread) else it },
                                groups = st.groups.map { if (it.id == evt.withId) it.copy(unread = unread) else it },
                            )
                        }
                        if (unread == 0 && evt.withId.isNotBlank()) {
                            PushService.cancelRead(getApplication(), evt.withId)
                        }
                    }
                    is HomeEvent.GroupUpdated -> {
                        _ui.update { st ->
                            val next = st.groups.filterNot { it.id == evt.group.id } + evt.group
                            val nextDec = if (evt.group.lastPreview?.e2ee != null) {
                                decryptLastPreviewsFor(emptyList(), listOf(evt.group), st.decryptedLastPreviews)
                            } else {
                                st.decryptedLastPreviews
                            }
                            st.copy(groups = next, openDmId = if (evt.open) evt.group.id else st.openDmId, decryptedLastPreviews = nextDec)
                        }
                        scheduleHomeCacheSave()
                    }
                    is HomeEvent.GroupRemoved -> {
                        // Preserve client-side `dmE2eeTargets` pin & toggle watermark
                        // on unsigned server `ungroup`.
                        dmE2eeLocalDisabled.remove(evt.id)
                        _ui.update { st ->
                            st.copy(
                                groups = st.groups.filterNot { it.id == evt.id },
                                openDmId = if (st.openDmId == evt.id) null else st.openDmId,
                            )
                        }
                        publishDirectShareShortcuts()
                        scheduleHomeCacheSave()
                    }
                    is HomeEvent.CallState -> {
                        _ui.update { st ->
                            val next = if (evt.people.isEmpty()) st.dmCalls - evt.withId else st.dmCalls + (evt.withId to evt.people)
                            val since = evt.startedAt?.takeIf { evt.people.isNotEmpty() }
                            st.copy(dmCalls = next, dmCallStarts = if (since == null) st.dmCallStarts - evt.withId else st.dmCallStarts + (evt.withId to since))
                        }
                    }
                    is HomeEvent.Ring -> {
                        ringingCalls.add(evt.withId)
                        val caller = _ui.value.friends.firstOrNull { it.id == evt.from }
                        _ui.update {
                            it.copy(
                                incomingCall = IncomingCallBanner(
                                    withId = evt.withId,
                                    fromName = it.homePersonName(evt.from, stringsFor(prefs.language)),
                                    avatar = caller?.avatar,
                                )
                            )
                        }
                    }
                    is HomeEvent.Unring -> {
                        ringingCalls.remove(evt.withId)
                        PushService.cancelForKey(getApplication(), "call:${evt.withId}")
                        if (_ui.value.incomingCall?.withId == evt.withId) {
                            _ui.update { it.copy(incomingCall = null) }
                        }
                        if (!appInForeground && ringingCalls.isEmpty()) {
                            scheduleBackgroundPark()
                        }
                    }
                    is HomeEvent.MediaPass -> {
                        if (activeVoiceInHome && voiceTargetChannel == evt.withId) {
                            voiceSeat.given()
                            voiceEngine.connectMedia(
                                serverBase = http.frontUrl,
                                rawMediaUrl = evt.url,
                                token = evt.token,
                                localIdentity = _ui.value.meAccountId,
                                e2eeOrigin = http.frontUrl,
                                e2eeSuite = evt.e2eeSuite,
                            )
                        }
                    }
                    is HomeEvent.CallMoved -> {
                        if (activeVoiceInHome && (evt.withId.isBlank() || voiceTargetChannel == evt.withId)) {
                            voiceTurnedAway(VoiceRefusal.MOVED)
                        }
                    }
                    is HomeEvent.MlsInbound -> {
                        voiceEngine.handleMlsInbound(isDmCall = true, targetId = evt.withId, op = evt.op)
                    }
                    is HomeEvent.E2eeInbound -> {
                        homeE2ee?.let { engine ->
                            runCatching { engine.handleServerOp(evt.op) }
                                .onFailure { err -> AndroidErrorReporter.report("android_e2ee", "e2ee_home_op_failed", err) }
                                .getOrNull()?.let { applyHomeE2eeOutcome(it) }
                        }
                    }
                    is HomeEvent.DmE2ee -> {
                        val me = _ui.value.meAccountId
                        val nowMs = System.currentTimeMillis()
                        var downgradeBlocked = false
                        _ui.update { st ->
                            val next = if (evt.enabled) {
                                dmE2eeLocalDisabled.remove(evt.withId)
                                if (me.isNotBlank() && evt.ts != null && evt.ts > 0L
                                    && kotlin.math.abs(nowMs - evt.ts) <= 86_400_000L
                                    && !evt.deviceId.isNullOrBlank()
                                    && !evt.sig.isNullOrBlank()
                                    && runCatching {
                                        homeE2ee?.verifyDmToggle(
                                            target = evt.withId,
                                            actorAccount = evt.by,
                                            actorDevice = evt.deviceId,
                                            enabled = true,
                                            ts = evt.ts,
                                            sigB64 = evt.sig,
                                        ) == true
                                    }.getOrDefault(false)
                                ) {
                                    prefs.recordDmE2eeToggleTs(me, evt.withId, evt.ts)
                                }
                                st.dmE2eeTargets + evt.withId
                            } else if (evt.by == me && dmE2eeLocalDisabled.remove(evt.withId)) {
                                if (me.isNotBlank() && evt.ts != null && evt.ts > 0L
                                    && kotlin.math.abs(nowMs - evt.ts) <= 86_400_000L
                                ) {
                                    prefs.recordDmE2eeToggleTs(me, evt.withId, evt.ts)
                                }
                                st.dmE2eeTargets - evt.withId
                            } else if (st.dmE2eeTargets.contains(evt.withId)) {
                                val prevTs = if (me.isNotBlank()) prefs.dmE2eeToggleTs(me, evt.withId) else 0L
                                val freshTs = evt.ts != null
                                    && kotlin.math.abs(nowMs - evt.ts) <= 86_400_000L
                                    && evt.ts > prevTs
                                val verified = freshTs
                                    && !evt.deviceId.isNullOrBlank()
                                    && !evt.sig.isNullOrBlank()
                                    && runCatching {
                                        homeE2ee?.verifyDmToggle(
                                            target = evt.withId,
                                            actorAccount = evt.by,
                                            actorDevice = evt.deviceId,
                                            enabled = false,
                                            ts = evt.ts!!,
                                            sigB64 = evt.sig,
                                        ) == true
                                    }.getOrDefault(false)
                                if (verified) {
                                    if (me.isNotBlank()) {
                                        prefs.recordDmE2eeToggleTs(me, evt.withId, evt.ts)
                                    }
                                    st.dmE2eeTargets - evt.withId
                                } else {
                                    downgradeBlocked = true
                                    st.dmE2eeTargets
                                }
                            } else {
                                st.dmE2eeTargets
                            }
                            if (me.isNotBlank()) prefs.setDmE2eePins(me, next)
                            homeSocket.syncVerifiedEncryptedDms(next)
                            PushService.syncE2eeDmTargets(getApplication(), next)
                            st.copy(dmE2eeTargets = next, e2eeRevision = st.e2eeRevision + 1)
                        }
                        if (downgradeBlocked) {
                            showToast(
                                if (prefs.language.startsWith("fr")) {
                                    "Alerte sécurité : tentative non signée ou rejouée de désactiver le chiffrement bloquée."
                                } else {
                                    "Security alert: unsigned or replayed attempt to disable encryption was blocked."
                                }
                            )
                        }
                        if (evt.enabled && evt.by == _ui.value.meAccountId) {
                            homeE2ee?.let { engine ->
                                runCatching { engine.requestDeviceSync(true, evt.withId) }.getOrNull()?.let { homeSocket.sendE2ee(it) }
                            }
                        }
                        outbox.wake()
                        scheduleHomeCacheSave()
                    }
                    is HomeEvent.RoomPrefUpdated -> {
                        keepRoomPref(evt.pref)
                        scheduleHomeCacheSave()
                    }
                    is HomeEvent.DmPrefUpdated -> {
                        _ui.update { st ->
                            val next = if (evt.pref.isEmpty) st.dmPrefs - evt.pref.withId else st.dmPrefs + (evt.pref.withId to evt.pref)
                            st.copy(dmPrefs = next)
                        }
                        scheduleHomeCacheSave()
                    }
                    is HomeEvent.MutualsTold -> _ui.update { it.copy(dmMutuals = it.dmMutuals + (evt.person to evt.mutuals)) }
                    is HomeEvent.PrivacyUpdated -> {
                        _ui.update { it.copy(dmPrivacy = evt.dmPrivacy) }
                        scheduleHomeCacheSave()
                    }
                    is HomeEvent.BlockedUpdated -> {
                        blockNonce = null
                        _ui.update { st ->
                            val open = st.openDmId
                            val closed = open != null && evt.blocked.any { it.id == open } && st.blockedUsers.none { it.id == open }
                            st.copy(blockedUsers = evt.blocked, blockAsked = false, openDmId = if (closed) null else open)
                        }
                        publishDirectShareShortcuts()
                        scheduleHomeCacheSave()
                    }
                    is HomeEvent.SelfUpdated -> {
                        _ui.update { it.copy(selfStatus = evt.status, selfMood = evt.mood, selfAvatar = evt.avatar) }
                        scheduleHomeCacheSave()
                    }
                    is HomeEvent.DmRequestsUpdated -> {
                        _ui.update { it.copy(dmRequests = evt.requests) }
                        evt.requests.firstOrNull { it.mode == "compose" }?.let { openDm(it.from) }
                        scheduleHomeCacheSave()
                    }
                    is HomeEvent.InventoryUpdated -> _ui.update { it.copy(inventory = evt.inventory) }
                    is HomeEvent.LootOpened -> {
                        _ui.update { it.copy(inventory = evt.inventory, crateOpening = CrateOpening(evt.crate, won = true)) }
                    }
                    is HomeEvent.DmPinned -> {
                        val st = _ui.value
                        val held = st.dmNotes[evt.withId]?.firstOrNull { it.id == evt.id }
                        val before = st.dmPins[evt.withId]
                        val after = before?.let { pinsAfter(it, evt.id, evt.on, held) }
                        _ui.update { now ->
                            val list = now.dmNotes[evt.withId].orEmpty().map { if (it.id == evt.id) it.copy(pinned = evt.on) else it }
                            now.copy(
                                dmNotes = if (held != null) now.dmNotes + (evt.withId to list) else now.dmNotes,
                                dmPins = if (after != null) now.dmPins + (evt.withId to after) else now.dmPins,
                            )
                        }
                        if (before != null && after == null) homeSocket.fetchPins(evt.withId)
                        scheduleDmsCacheSave()
                    }
                    is HomeEvent.DmPins -> {
                        val notes = evt.notes.map { decryptDirectNote(evt.withId, it) }
                        _ui.update { it.copy(dmPins = it.dmPins + (evt.withId to notes)) }
                    }
                    is HomeEvent.DmSearchResults -> dmSearchAsked?.takeIf { it.where == evt.withId && it.sent == evt.query }?.let { ask ->
                        _ui.update { it.copy(dmSearchResults = evt.results, dmSearchResultsFor = ask.typed) }
                    }
                    is HomeEvent.Typing -> {
                        _ui.update { st ->
                            val set = (st.dmTyping[evt.withId].orEmpty()) + evt.from
                            st.copy(dmTyping = st.dmTyping + (evt.withId to set))
                        }
                        typingEnds("dm:${evt.withId}:${evt.from}") {
                            dmTypingStopped(evt.withId, evt.from)
                        }
                    }
                    is HomeEvent.Wizz -> {
                        val direct = !evt.withId.startsWith("g:")
                        val from = evt.from?.takeIf { it.isNotBlank() } ?: evt.withId.takeIf { direct }
                        triggerLocalWizzFeedback(from?.let { _ui.value.homePersonName(it, stringsFor(prefs.language)) }, direct)
                    }
                    is HomeEvent.Revoked -> signOut()
                    is HomeEvent.Disconnected -> {
                        activeDmAround.clear()
                        pendingPlainDmOpenCount.clear()
                        loadingNewerDmLastId.clear()
                        spaceLayoutSync.disconnected()
                        if (activeVoiceInHome) voiceSeat.cut()
                        _ui.update { it.copy(homeConnected = false, dmTyping = emptyMap()) }
                        outbox.pump()
                    }
                    is HomeEvent.Reported -> reportWait.reported(true, evt.nonce)?.let(::sayReport)
                    is HomeEvent.RateAsk -> if (evt.ctx == "voice") onRateAsk(evt.ask, isHome = true)
                    is HomeEvent.Error -> {
                        evt.gone?.let { gone ->
                            noteDeleted(gone)
                            showToast(gg.rooftop.Rooftop.ui.i18n.localizeServerError("missing", prefs.language))
                            return@collect
                        }
                        // A profile change turned down is said on the card, beside what was written.
                        if (evt.nonce == null && evt.code == "bad" && profileSaves.answered(false)) return@collect
                        if (evt.nonce == null && (evt.code == "nobody" || evt.code == "bad") && crateNotOpened()) return@collect
                        evt.nonce?.takeIf { it.startsWith(BLOCK_NONCE) }?.let { blockFailed(it); return@collect }
                        if (evt.nonce == null && soundbox.refusedAtHome(evt.code)) return@collect
                        val ours = outbox.refused(evt.nonce, evt.code)
                        if (!AndroidErrorReporter.isBenignServerErrorCode(evt.code) && !outbox.leavesAgain(evt.nonce)) {
                            AndroidErrorReporter.report("android_home_ws", evt.report)
                        }
                        val report = reportWait.refused(true, evt.nonce, evt.code, evt.wait)
                        val refusal = if (report == null && activeVoiceInHome) homeVoiceRefusal(evt.code, evt.nonce, voiceSeat.waiting) else null
                        if (report != null) sayReport(report)
                        else if (ours) Unit // said on the message
                        else if (refusal != null) voiceTurnedAway(refusal)
                        else showToast(gg.rooftop.Rooftop.ui.i18n.localizeServerError(evt.code, prefs.language))
                    }
                    else -> Unit
                }
            }
        }
    }

    /** A private message that is no longer there: off the conversation, its pins and the list. */
    private fun noteDeleted(evt: HomeEvent.NoteDeleted) {
        _ui.update { st ->
            val list = st.dmNotes[evt.withId].orEmpty().filterNot { it.id == evt.id }
            val pins = st.dmPins.mapValues { (withId, held) -> if (withId == evt.withId) held.filterNot { it.id == evt.id } else held }
            val (friends, groups, nextDec) = if (evt.hasPreview) {
                val nextLastAt = evt.lastAt ?: evt.lastPreview?.at ?: 0L
                val nextFriends = st.friends.map { f ->
                    if (f.id == evt.withId) f.copy(lastAt = nextLastAt, lastPreview = evt.lastPreview) else f
                }
                val nextGroups = st.groups.map { g ->
                    if (g.id == evt.withId) g.copy(lastAt = nextLastAt, lastPreview = evt.lastPreview) else g
                }
                val changedFriend = nextFriends.filter { it.id == evt.withId }
                val changedGroup = nextGroups.filter { it.id == evt.withId }
                val dec = decryptLastPreviewsFor(changedFriend, changedGroup, st.decryptedLastPreviews)
                Triple(nextFriends, nextGroups, dec)
            } else {
                val fallbackNote = list.lastOrNull { it.heard == null }
                val fallbackPrev = fallbackNote?.let { previewFromDirectNote(it, st) }
                val nextFriends = st.friends.map { f ->
                    if (f.id == evt.withId && f.lastPreview?.id == evt.id) {
                        f.copy(lastAt = fallbackPrev?.at ?: 0L, lastPreview = fallbackPrev)
                    } else f
                }
                val nextGroups = st.groups.map { g ->
                    if (g.id == evt.withId && g.lastPreview?.id == evt.id) {
                        g.copy(lastAt = fallbackPrev?.at ?: 0L, lastPreview = fallbackPrev)
                    } else g
                }
                val baseDec = if (st.decryptedLastPreviews[evt.withId]?.noteId == evt.id) {
                    st.decryptedLastPreviews - evt.withId
                } else st.decryptedLastPreviews
                val dec = if (fallbackNote?.e2ee != null) {
                    val dp = decryptedPreviewFromDirectNote(fallbackNote)
                    if (dp != null) baseDec + (evt.withId to dp) else baseDec
                } else baseDec
                Triple(nextFriends, nextGroups, dec)
            }
            st.copy(
                dmNotes = st.dmNotes + (evt.withId to list),
                dmPins = pins,
                friends = friends,
                groups = groups,
                decryptedLastPreviews = nextDec,
            )
        }
        scheduleHomeCacheSave()
        scheduleDmsCacheSave()
    }

    private fun collectPlaceEvents(
        events: kotlinx.coroutines.flow.SharedFlow<PlaceEvent>,
        isVoiceSlot: Boolean,
        lastSentOpProvider: () -> String,
    ) {
        viewModelScope.launch {
            events.collect { evt ->
                if (isVoiceSlot) {
                    if (evt.serverBase != voiceTargetBase) return@collect
                    if (evt.endsWelcome) voiceEngine.holdAllTold()
                    soundbox.place(evt)
                    when (evt) {
                        is PlaceEvent.Welcome -> {
                            voiceSpaceMeMemberId = evt.me
                            voicePlace = evt.info
                            // Its sanctions are told again right after: one lifted while we were away holds nothing.
                            voiceEngine.holdToldAgain()
                            _ui.update { it.copy(voiceSpaceBaseUrl = evt.serverBase, voiceSpaceMeMemberId = evt.me, voiceSpaceMembers = evt.members, voiceSpaceChannels = evt.channels, voiceSpaceInfo = evt.info) }
                            nameVoiceRoom()
                            followRoom()
                            val pending = pendingVoiceJoin
                            if (pending != null && !activeVoiceInHome && !pending.enters(evt.serverBase, SystemClock.elapsedRealtime())) {
                                // Asked too long ago, the phone asleep since: never the microphone by surprise.
                                voiceNotAnswered()
                            } else if (pending != null && !activeVoiceInHome) {
                                pendingVoiceJoin = null
                                voiceSeat.asked()
                                voiceEngine.steps.update { it + 1 }
                                val now = voiceEngine.state.value
                                // The sound cut meanwhile keeps the mic off too.
                                val muted = now.deafened || mutedOnArrival(pending.room, evt.channels, asked = pending.muted, now = now.muted, cut = voiceEngine.cutBy)
                                voicePlaceSocket.setVoice(
                                    VoiceState(channel = pending.room, muted = muted, deafened = now.deafened, noClips = if (!prefs.allowVoiceInClips) true else null)
                                )
                                if (muted != now.muted) voiceEngine.setMuted(muted, byHand = false)
                            } else if (!activeVoiceInHome) {
                                resumeVoiceAfterReconnect()
                            }
                        }
                        is PlaceEvent.Info -> {
                            voicePlace = evt.info
                            _ui.update { it.copy(voiceSpaceInfo = evt.info) }
                            nameVoiceRoom()
                            // The room for those who are away may be another one now.
                            followRoom()
                        }
                        is PlaceEvent.Channels -> {
                            _ui.update { it.copy(voiceSpaceChannels = evt.channels) }
                            nameVoiceRoom()
                            followRoom()
                        }
                        is PlaceEvent.WatchUpdated -> {
                            _ui.update { st ->
                                val next = st.voiceSpaceChannels.map { ch ->
                                    if (ch.id == evt.channel) ch.copy(watch = evt.watch) else ch
                                }
                                st.copy(voiceSpaceChannels = next)
                            }
                            followRoom()
                        }
                        is PlaceEvent.RadioUpdated -> {
                            _ui.update { st ->
                                val next = st.voiceSpaceChannels.map { ch ->
                                    if (ch.id == evt.channel) ch.copy(radio = evt.radio) else ch
                                }
                                st.copy(voiceSpaceChannels = next)
                            }
                            followRoom()
                        }
                        is PlaceEvent.MemberUpdated -> {
                            _ui.update { st ->
                                val next = st.voiceSpaceMembers.filterNot { it.id == evt.member.id } + evt.member
                                st.copy(voiceSpaceMembers = next)
                            }
                        }
                        is PlaceEvent.MediaPass -> {
                            if (!activeVoiceInHome && voiceTargetChannel == evt.channel) {
                                voiceSeat.given()
                                voiceEngine.connectMedia(
                                    serverBase = evt.serverBase,
                                    rawMediaUrl = evt.url,
                                    token = evt.token,
                                    localIdentity = voiceSpaceMeMemberId.ifBlank { _ui.value.activeSpace.meMemberId },
                                    e2eeOrigin = evt.serverBase,
                                    e2eeSuite = evt.e2eeSuite,
                                )
                            }
                        }
                        is PlaceEvent.MlsInbound -> {
                            if (!activeVoiceInHome) {
                                voiceEngine.handleMlsInbound(isDmCall = false, targetId = evt.channel, op = evt.op)
                            }
                        }
                        is PlaceEvent.Reported -> reportWait.reported(false, evt.nonce)?.let(::sayReport)
                        is PlaceEvent.RateAsk -> if (evt.ctx == "voice") onRateAsk(evt.ask, isHome = false, serverBase = evt.serverBase)
                        is PlaceEvent.Sanction -> onSanction(evt)
                        is PlaceEvent.Moved -> onMovedToRoom(evt)
                        is PlaceEvent.ServerError -> {
                            if (!AndroidErrorReporter.isBenignServerErrorCode(evt.code)) {
                                val after = voicePlaceSocket.lastSentOp.ifEmpty { "none" }
                                AndroidErrorReporter.report("android_place_ws", "place_ws_error: ${evt.code} (after=$after)")
                            }
                            val report = evt.nonce?.let { reportWait.refused(false, it, evt.code, evt.wait) }
                            val refusal = if (activeVoiceInHome || report != null) null else placeVoiceRefusal(evt.code, evt.channel, voiceSeat.waiting)
                            if (report != null) sayReport(report)
                            else if (refusal != null) voiceTurnedAway(refusal)
                            // Whichever was asked last is what the server answers.
                            else if (lastSoundboxMs >= lastWatchMs && soundbox.refusedInRoom(evt.code)) Unit
                            else if (System.currentTimeMillis() - maxOf(lastSoundboxMs, lastWatchMs) < SOUND_ANSWER_MS) {
                                showToast(gg.rooftop.Rooftop.ui.i18n.localizeServerError(evt.code, prefs.language))
                            }
                        }
                        is PlaceEvent.Refused -> voiceTurnedAway(
                            doorRefusal(evt.reason),
                            said = doorWords(evt.reason, customServerByUrl(evt.serverBase) != null, stringsFor(prefs.language)).takeIf { evt.reason == "identity" },
                        )
                        is PlaceEvent.Disconnected -> if (!activeVoiceInHome) {
                            voiceSeat.cut()
                            voiceEngine.signallingLost()
                        }
                        is PlaceEvent.Wizz -> triggerLocalWizzFeedback(_ui.value.voiceSpaceMembers.firstOrNull { it.id == evt.from }?.name)
                        else -> Unit
                    }
                    return@collect
                }
                if (evt is PlaceEvent.Refused && evt.reason == "left" && customServerByUrl(evt.serverBase) == null) {
                    leftSaidBy(evt.serverBase)
                    return@collect
                }
                if (evt.serverBase != _ui.value.activeSpace.baseUrl) {
                    // Warm pooled server events: settle outbox nonces, keep rail unread/mention badges live, and clear bad saved passwords silently.
                    when (evt) {
                        is PlaceEvent.MessageReceived -> {
                            evt.message.nonce?.let { cancelledOutboxNonces.remove(it) }
                            written(evt.message.nonce)
                            reconcileWarmSpaceBadge(evt.serverBase)
                        }
                        is PlaceEvent.Reads -> {
                            reconcileWarmSpaceBadge(evt.serverBase)
                            val appCtx = getApplication<Application>()
                            for (r in evt.reads) {
                                if (r.unread == 0 && r.tagged == 0) {
                                    PushService.cancelForRoom(appCtx, r.channel, evt.serverBase)
                                }
                            }
                        }
                        is PlaceEvent.ReadUpdated -> {
                            reconcileWarmSpaceBadge(evt.serverBase)
                            if (evt.read.unread == 0 && evt.read.tagged == 0) {
                                PushService.cancelForRoom(getApplication(), evt.read.channel, evt.serverBase)
                            }
                        }
                        is PlaceEvent.Refused -> if (evt.reason == "password") customServerByUrl(evt.serverBase)?.let(::forgetServerPassword)
                        else -> Unit
                    }
                    return@collect
                }
                when (evt) {
                    is PlaceEvent.Welcome -> {
                        syncedChannels.removeAll { it.startsWith("${evt.serverBase}::") }
                        prefs.pinEncryptedChannels(
                            evt.serverBase,
                            evt.channels.filter { it.encrypted }.map { it.id },
                        )
                        val validChannelIds = evt.channels.flatMap { listOfNotNull(it.id, it.textId) }.toSet()
                        customServerByUrl(evt.serverBase)?.let { cs ->
                            val cleanName = evt.info.name.trim().ifEmpty { cs.name }
                            val nextIcon = evt.info.icon ?: cs.icon
                            if (cleanName != cs.name || nextIcon != cs.icon) {
                                upsertCustomServer(cs.copy(name = cleanName, icon = nextIcon))
                            }
                            if (pendingSelfHostAdmin?.first?.equals(cs.url, ignoreCase = true) == true) {
                                pendingSelfHostAdmin = null
                            }
                            if (pendingSelfHostAddedUrl?.equals(cs.url, ignoreCase = true) == true) {
                                pendingSelfHostAddedUrl = null
                                val words = addServerWordsFor(stringsFor(prefs.language))
                                showToast("${words.serverAdded}: $cleanName")
                            }
                        }
                        _ui.update { st ->
                            st.copy(
                                activeSpace = st.activeSpace.copy(
                                    connected = true,
                                    refused = null,
                                    meMemberId = evt.me,
                                    info = evt.info,
                                    channels = evt.channels.sortedBy { it.position },
                                    categories = evt.categories.sortedBy { it.position },
                                    roles = evt.roles.sortedByDescending { it.position },
                                    members = evt.members,
                                    reads = st.activeSpace.reads.filterKeys { it in validChannelIds },
                                    messagesByChannel = st.activeSpace.messagesByChannel.filterKeys { it in validChannelIds },
                                    hasMoreByChannel = st.activeSpace.hasMoreByChannel.filterKeys { it in validChannelIds },
                                    loadedChannels = st.activeSpace.loadedChannels.filter { it in validChannelIds }.toSet(),
                                    uploadToken = evt.uploadToken,
                                    inviteCode = evt.invite,
                                    caps = evt.caps,
                                )
                            )
                        }
                        initPlaceE2ee(evt.serverBase, evt.me, channels = evt.channels)
                        redecryptAllChannelMessages()
                        val asked = roomAsked?.takeIf { it.base.equals(evt.serverBase, ignoreCase = true) }
                        var message: Long? = null
                        if (asked != null) {
                            roomAsked = null
                            val open = _ui.value.openChannelId
                            when (evt.channels.stepTo(asked)) {
                                RoomStep.UNLOCK -> unlockAsked(asked)
                                RoomStep.OPEN ->
                                    if (asked.key != null) openAsked(asked)
                                    // Shown while the server answered, unless one went elsewhere since.
                                    else if (open == asked.room || open == evt.channels.shownFor(asked.room).conversation) message = asked.message
                                RoomStep.GONE -> Unit // said below, when it is still the one on screen
                            }
                        }
                        if (listOfNotNull(_ui.value.openChannelId, _ui.value.lookedRoom).any { !evt.channels.know(it) }) roomGone()
                        _ui.value.openChannelId?.let { rawChId ->
                            val shown = evt.channels.shownFor(rawChId)
                            val resolved = shown.conversation ?: return@let lookAtRoom(shown.looked)
                            if (resolved != rawChId) {
                                // What was written before this answer goes to the same room, under its real id.
                                val slug = _ui.value.activeSpace.slug
                                drafts.renamed(Drafts.channelKey(slug, rawChId), Drafts.channelKey(slug, resolved))
                                _ui.update { st ->
                                    st.copy(openChannelId = resolved)
                                }
                                outbox.renamed(evt.serverBase, rawChId, resolved)
                            }
                            PushService.cancelForRoom(getApplication(), resolved, evt.serverBase)
                            bringChannel(resolved, message)
                        }
                        for (ch in evt.channels) {
                            if (ch.effectiveTextId != ch.id) outbox.renamed(evt.serverBase, ch.id, ch.effectiveTextId)
                        }
                        outbox.pruneDeletedChannels(evt.serverBase, validChannelIds)
                        outbox.wake()
                        if (firstVoiceAt?.enters(evt.serverBase, SystemClock.elapsedRealtime()) == true) enterFirstVoice()
                        scheduleSpaceCacheSave()
                    }
                    is PlaceEvent.Caps -> _ui.update { it.copy(activeSpace = it.activeSpace.copy(caps = evt.caps)) }
                    is PlaceEvent.InviteChanged -> _ui.update { it.copy(activeSpace = it.activeSpace.copy(inviteCode = evt.invite)) }
                    is PlaceEvent.Info -> {
                        _ui.update { it.copy(activeSpace = it.activeSpace.copy(info = evt.info)) }
                        scheduleSpaceCacheSave()
                    }
                    is PlaceEvent.Numbers -> _ui.update { st ->
                        st.copy(
                            activeSpace = st.activeSpace.copy(
                                info = st.activeSpace.info.copy(online = evt.online, members = evt.members, voice = evt.voice)
                            )
                        )
                    }
                    is PlaceEvent.Channels -> {
                        val activeBase = _ui.value.activeSpace.baseUrl
                        if (activeBase.isNotBlank()) {
                            prefs.pinEncryptedChannels(
                                activeBase,
                                evt.channels.filter { it.encrypted }.map { it.id },
                            )
                            val myMember = _ui.value.activeSpace.meMemberId
                            if (myMember.isNotBlank() && placeNeedsE2ee(activeBase, evt.channels) && (placeE2ee == null || placeE2eeBase != activeBase)) {
                                initPlaceE2ee(activeBase, myMember, channels = evt.channels)
                            }
                        }
                        _ui.update { st ->
                            st.copy(
                                activeSpace = st.activeSpace.copy(
                                    channels = evt.channels.sortedBy { it.position },
                                    categories = evt.categories?.sortedBy { it.position } ?: st.activeSpace.categories,
                                )
                            )
                        }
                        for (ch in evt.channels) {
                            if (ch.effectiveTextId != ch.id) outbox.renamed(evt.serverBase, ch.id, ch.effectiveTextId)
                        }
                        outbox.pruneDeletedChannels(evt.serverBase, evt.channels.flatMap { listOfNotNull(it.id, it.textId) }.toSet())
                        outbox.wake()
                        scheduleSpaceCacheSave()
                    }
                    is PlaceEvent.Categories -> {
                        _ui.update { it.copy(activeSpace = it.activeSpace.copy(categories = evt.categories.sortedBy { c -> c.position })) }
                        scheduleSpaceCacheSave()
                    }
                    is PlaceEvent.WatchUpdated -> _ui.update { st ->
                        val next = st.activeSpace.channels.map { ch ->
                            if (ch.id == evt.channel) ch.copy(watch = evt.watch) else ch
                        }
                        st.copy(activeSpace = st.activeSpace.copy(channels = next))
                    }
                    is PlaceEvent.RadioUpdated -> _ui.update { st ->
                        val next = st.activeSpace.channels.map { ch ->
                            if (ch.id == evt.channel) ch.copy(radio = evt.radio) else ch
                        }
                        st.copy(activeSpace = st.activeSpace.copy(channels = next))
                    }
                    is PlaceEvent.Roles -> {
                        _ui.update { it.copy(activeSpace = it.activeSpace.copy(roles = evt.roles.sortedByDescending { r -> r.position })) }
                        _ui.value.activeSpace.let { serverWait.shown(it.baseUrl, it.shown()) }
                        scheduleSpaceCacheSave()
                    }
                    is PlaceEvent.MemberUpdated -> {
                        _ui.update { st ->
                            val next = st.activeSpace.members.filterNot { it.id == evt.member.id } + evt.member
                            st.copy(activeSpace = st.activeSpace.copy(members = next))
                        }
                        scheduleSpaceCacheSave()
                    }
                    is PlaceEvent.History -> {
                        val decMsgs = evt.messages.map { decryptChannelMessage(evt.channel, it) }
                        val syncKey = "${evt.serverBase}::${evt.channel}"
                        if (evt.around != null) {
                            channelAround.answered(evt.channel, evt.around)
                            loadingNewerChannelLastId.remove(evt.channel)
                            val sorted = decMsgs.sortedBy { it.id }
                            val found = sorted.any { it.id == evt.around }
                            _ui.update { st ->
                                val nextActive = if (found) {
                                    st.activeSpace.copy(
                                        messagesByChannel = st.activeSpace.messagesByChannel + (evt.channel to sorted),
                                        hasMoreByChannel = st.activeSpace.hasMoreByChannel + (evt.channel to evt.more),
                                        hasNewerByChannel = st.activeSpace.hasNewerByChannel + (evt.channel to evt.newer),
                                        channelAroundMiss = st.activeSpace.channelAroundMiss - evt.channel,
                                        loadedChannels = st.activeSpace.loadedChannels + evt.channel,
                                    )
                                } else {
                                    st.activeSpace.copy(
                                        channelAroundMiss = st.activeSpace.channelAroundMiss + (evt.channel to evt.around),
                                    )
                                }
                                st.copy(activeSpace = nextActive)
                            }
                            if (found) {
                                if (evt.newer) {
                                    syncedChannels.remove(syncKey)
                                    channelSyncedId.remove(syncKey)
                                    channelLastSyncedAtMs.remove(syncKey)
                                } else {
                                    syncedChannels.add(syncKey)
                                    sorted.lastOrNull()?.id?.takeIf { it > 0L }?.let { channelSyncedId[syncKey] = it }
                                    channelLastSyncedAtMs[syncKey] = System.currentTimeMillis()
                                }
                                scheduleSpaceCacheSave()
                                translateConversation(isDm = false, target = evt.channel)
                            } else {
                                showWithoutAround(evt.channel)
                            }
                            return@collect
                        }
                        if (evt.after != null) {
                            loadingNewerChannelLastId.remove(evt.channel)
                            val curHasNewer = _ui.value.activeSpace.hasNewerByChannel[evt.channel] == true
                            val tailId = _ui.value.activeSpace.messagesByChannel[evt.channel]?.lastOrNull()?.id
                            if (curHasNewer && tailId != evt.after) {
                                return@collect
                            }
                        }
                        if (evt.before == null && evt.after == null) {
                            if (!channelAround.lets(evt.channel, decMsgs.map { it.id })) return@collect
                        }
                        val latestId = decMsgs.maxOfOrNull { it.id }
                        val markOpenRead = evt.before == null && _ui.value.openChannelId == evt.channel
                        val needFullRefresh = evt.after != null && evt.newer && _ui.value.activeSpace.hasNewerByChannel[evt.channel] != true
                        _ui.update { st ->
                            val existing = st.activeSpace.messagesByChannel[evt.channel].orEmpty()
                            val staleBefore = evt.before != null && existing.firstOrNull()?.id != evt.before
                            val merged = if (staleBefore) existing else mergeChannelHistory(existing, decMsgs, evt.before, evt.after)
                            val nextHasMore = if (evt.after != null || staleBefore) {
                                st.activeSpace.hasMoreByChannel
                            } else {
                                st.activeSpace.hasMoreByChannel + (evt.channel to evt.more)
                            }
                            val nextHasNewer = if (evt.before == null) {
                                st.activeSpace.hasNewerByChannel + (evt.channel to (evt.after != null && evt.newer))
                            } else {
                                st.activeSpace.hasNewerByChannel
                            }
                            val updatedReads = if (markOpenRead) {
                                val old = st.activeSpace.reads[evt.channel] ?: ChannelRead(evt.channel)
                                st.activeSpace.reads + (evt.channel to old.copy(upTo = maxOf(old.upTo, latestId ?: old.upTo), unread = 0, tagged = 0))
                            } else {
                                st.activeSpace.reads
                            }
                            val nextActive = st.activeSpace.copy(
                                messagesByChannel = st.activeSpace.messagesByChannel + (evt.channel to merged),
                                hasMoreByChannel = nextHasMore,
                                hasNewerByChannel = nextHasNewer,
                                loadedChannels = st.activeSpace.loadedChannels + evt.channel,
                                reads = updatedReads,
                            )
                            st.copy(
                                activeSpace = nextActive,
                                spaces = if (markOpenRead) reconcileSpacesWithActiveReads(st.spaces, nextActive, st.roomNotifyPrefs) else st.spaces,
                            )
                        }
                        if (needFullRefresh) {
                            viewPlaceSocket.requestHistory(evt.channel)
                        } else if (evt.before == null) {
                            if (evt.after != null && evt.newer) {
                                syncedChannels.remove(syncKey)
                                channelSyncedId.remove(syncKey)
                                channelLastSyncedAtMs.remove(syncKey)
                            } else {
                                syncedChannels.add(syncKey)
                                val maxId = _ui.value.activeSpace.messagesByChannel[evt.channel]?.lastOrNull()?.id ?: evt.after
                                if (maxId != null && maxId > 0L) {
                                    channelSyncedId[syncKey] = maxId
                                } else {
                                    channelSyncedId.remove(syncKey)
                                }
                                channelLastSyncedAtMs[syncKey] = System.currentTimeMillis()
                            }
                        }
                        if (markOpenRead) {
                            viewPlaceSocket.markRead(evt.channel, MAX_SAFE_READ_ID)
                            PushService.cancelForRoom(getApplication(), evt.channel, evt.serverBase)
                        }
                        scheduleSpaceCacheSave()
                        translateConversation(isDm = false, target = evt.channel)
                    }
                    is PlaceEvent.MessageReceived -> {
                        evt.message.nonce?.let { cancelledOutboxNonces.remove(it) }
                        written(evt.message.nonce)
                        val m = decryptChannelMessage(evt.message.channel, evt.message, isLive = true, isEdit = false)
                        channelTypingStopped(m.channel, m.author)
                        _ui.update { st ->
                            val prev = st.activeSpace.messagesByChannel[m.channel].orEmpty()
                            val next = (prev.filterNot { it.id == m.id } + m).sortedBy { it.id }
                            val isViewing = st.openChannelId == m.channel
                            val reads = if (!isViewing && m.author != st.activeSpace.meMemberId && m.countsUnread) {
                                val old = st.activeSpace.reads[m.channel] ?: ChannelRead(m.channel)
                                st.activeSpace.reads + (m.channel to old.copy(unread = old.unread + 1))
                            } else st.activeSpace.reads
                            val away = st.activeSpace.hasNewerByChannel[m.channel] == true
                            val nextActive = st.activeSpace.copy(
                                messagesByChannel = if (away) st.activeSpace.messagesByChannel else st.activeSpace.messagesByChannel + (m.channel to next),
                                reads = reads,
                            )
                            st.copy(
                                activeSpace = nextActive,
                                spaces = reconcileSpacesWithActiveReads(st.spaces, nextActive, st.roomNotifyPrefs),
                            )
                        }
                        val liveSyncKey = "${evt.serverBase}::${m.channel}"
                        if (liveSyncKey in syncedChannels) {
                            channelSyncedId[liveSyncKey] = maxOf(channelSyncedId[liveSyncKey] ?: 0L, m.id)
                            channelLastSyncedAtMs[liveSyncKey] = System.currentTimeMillis()
                        }
                        if (_ui.value.openChannelId == m.channel) {
                            viewPlaceSocket.markRead(m.channel, m.id)
                            PushService.cancelForRoom(getApplication(), m.channel, evt.serverBase)
                        }
                        scheduleSpaceCacheSave()
                        translateConversation(isDm = false, target = m.channel)
                    }
                    is PlaceEvent.MessageEdited -> {
                        val decMsg = decryptChannelMessage(evt.channel, evt.message, isLive = true, isEdit = true)
                        val before = _ui.value.activeSpace.messagesByChannel[evt.channel]?.firstOrNull { it.id == decMsg.id }?.text
                        _ui.update { st ->
                            val next = st.activeSpace.messagesByChannel[evt.channel].orEmpty()
                                .map { if (it.id == decMsg.id) decMsg else it }
                            val pins = st.activeSpace.pinsByChannel.mapValues { (_, held) -> held.map { if (it.id == decMsg.id) decMsg else it } }
                            st.copy(activeSpace = st.activeSpace.copy(messagesByChannel = st.activeSpace.messagesByChannel + (evt.channel to next), pinsByChannel = pins))
                        }
                        scheduleSpaceCacheSave()
                        translationEdited(isDm = false, evt.channel, decMsg.id, decMsg.text, before)
                    }
                    is PlaceEvent.MessageDeleted -> {
                        _ui.update { st ->
                            val next = st.activeSpace.messagesByChannel[evt.channel].orEmpty().filterNot { it.id == evt.messageId }
                            val pins = st.activeSpace.pinsByChannel.mapValues { (_, held) -> held.filterNot { it.id == evt.messageId } }
                            st.copy(activeSpace = st.activeSpace.copy(messagesByChannel = st.activeSpace.messagesByChannel + (evt.channel to next), pinsByChannel = pins))
                        }
                        scheduleSpaceCacheSave()
                    }
                    is PlaceEvent.ReactionsUpdated -> {
                        _ui.update { st ->
                            val next = st.activeSpace.messagesByChannel[evt.channel].orEmpty()
                                .map { if (it.id == evt.messageId) it.copy(reactions = evt.reactions) else it }
                            st.copy(activeSpace = st.activeSpace.copy(messagesByChannel = st.activeSpace.messagesByChannel + (evt.channel to next)))
                        }
                        scheduleSpaceCacheSave()
                    }
                    is PlaceEvent.Reads -> {
                        var resendOpenChannel: String? = null
                        _ui.update { st ->
                            val map = evt.reads.associateBy { it.channel }.toMutableMap()
                            val openCh = st.openChannelId
                            if (openCh != null) {
                                val r = map[openCh]
                                if (r != null && (r.unread > 0 || r.tagged > 0)) {
                                    resendOpenChannel = openCh
                                    map[openCh] = r.copy(unread = 0, tagged = 0)
                                }
                            }
                            val nextActive = st.activeSpace.copy(reads = map)
                            st.copy(
                                activeSpace = nextActive,
                                spaces = reconcileSpacesWithActiveReads(st.spaces, nextActive, st.roomNotifyPrefs),
                            )
                        }
                        resendOpenChannel?.let { viewPlaceSocket.markRead(it, MAX_SAFE_READ_ID) }
                        for (r in evt.reads) {
                            if (r.unread == 0 && r.tagged == 0) {
                                PushService.cancelForRoom(getApplication(), r.channel, evt.serverBase)
                            }
                        }
                        scheduleSpaceCacheSave()
                    }
                    is PlaceEvent.ReadUpdated -> {
                        var resendOpenChannel: String? = null
                        _ui.update { st ->
                            val effective = if (evt.read.channel == st.openChannelId && (evt.read.unread > 0 || evt.read.tagged > 0)) {
                                resendOpenChannel = evt.read.channel
                                evt.read.copy(unread = 0, tagged = 0)
                            } else evt.read
                            val nextActive = st.activeSpace.copy(reads = st.activeSpace.reads + (effective.channel to effective))
                            st.copy(
                                activeSpace = nextActive,
                                spaces = reconcileSpacesWithActiveReads(st.spaces, nextActive, st.roomNotifyPrefs),
                            )
                        }
                        resendOpenChannel?.let { viewPlaceSocket.markRead(it, MAX_SAFE_READ_ID) }
                        if (evt.read.unread == 0 && evt.read.tagged == 0) {
                            PushService.cancelForRoom(getApplication(), evt.read.channel, evt.serverBase)
                        }
                        scheduleSpaceCacheSave()
                    }
                    is PlaceEvent.Pins -> {
                        val messages = evt.messages.map { decryptChannelMessage(it.channel, it) }
                        _ui.update { st ->
                            st.copy(activeSpace = st.activeSpace.copy(pinsByChannel = st.activeSpace.pinsByChannel + (evt.channel to messages)))
                        }
                    }
                    is PlaceEvent.SearchFound -> searchAsked?.takeIf { it.sent == evt.query }?.let { ask ->
                        val space = _ui.value.activeSpace
                        val here = if (ask.mentionsBase != null) {
                            if (evt.serverBase != ask.mentionsBase || space.baseUrl != ask.mentionsBase) return@let
                            val available = space.channels.map { it.effectiveTextId }.toSet()
                            evt.messages.filter { it.author != space.meMemberId && it.channel in available }
                        } else evt.messages.filter { it.channel == ask.where }
                        _ui.update { it.copy(searchResults = here, searchResultsFor = ask.typed) }
                    }
                    is PlaceEvent.Typing -> {
                        _ui.update { st ->
                            val set = st.activeSpace.typingByChannel[evt.channel].orEmpty() + evt.memberId
                            st.copy(activeSpace = st.activeSpace.copy(typingByChannel = st.activeSpace.typingByChannel + (evt.channel to set)))
                        }
                        typingEnds("${evt.channel}:${evt.memberId}") {
                            channelTypingStopped(evt.channel, evt.memberId)
                        }
                    }
                    is PlaceEvent.MediaPass -> {
                        if (!activeVoiceInHome && voiceTargetChannel == evt.channel) {
                            voiceSeat.given()
                            voiceEngine.connectMedia(
                                serverBase = evt.serverBase,
                                rawMediaUrl = evt.url,
                                token = evt.token,
                                localIdentity = _ui.value.activeSpace.meMemberId,
                                e2eeOrigin = evt.serverBase,
                                e2eeSuite = evt.e2eeSuite,
                            )
                        }
                    }
                    is PlaceEvent.MlsInbound -> {
                        voiceEngine.handleMlsInbound(isDmCall = false, targetId = evt.channel, op = evt.op)
                    }
                    is PlaceEvent.E2eeInbound -> {
                        val activeBase = _ui.value.activeSpace.baseUrl
                        val myMember = _ui.value.activeSpace.meMemberId
                        if (placeE2ee == null && activeBase.isNotBlank() && myMember.isNotBlank()) {
                            initPlaceE2ee(activeBase, myMember, force = true)
                        }
                        placeE2ee?.let { engine ->
                            runCatching { engine.handleServerOp(evt.op) }
                                .onFailure { err -> AndroidErrorReporter.report("android_e2ee", "e2ee_place_op_failed", err) }
                                .getOrNull()?.let { applyPlaceE2eeOutcome(it) }
                        }
                    }
                    is PlaceEvent.Sanction -> onSanction(evt)
                    is PlaceEvent.Wizz -> triggerLocalWizzFeedback(_ui.value.activeSpace.members.firstOrNull { it.id == evt.from }?.name)
                    is PlaceEvent.RoomUnlocked -> {
                        val asked = roomAsked
                        if (asked != null && asked.base.equals(evt.serverBase, ignoreCase = true) && asked.room == evt.channel) {
                            roomAsked = null
                            openAsked(asked)
                        }
                    }
                    is PlaceEvent.ServerError -> {
                        if (evt.code in ROOM_REFUSALS && evt.nonce.isNullOrBlank() && roomAsked?.key != null && roomAsked?.base.equals(evt.serverBase, ignoreCase = true)) {
                            roomAsked = null
                            // Its key was for a room that is not there any more.
                            if (evt.code == "bad") return@collect roomGone(sure = true)
                        }
                        // Before the outbox answers: a message given again is another request.
                        val after = lastSentOpProvider().ifEmpty { "none" }
                        val ours = outbox.refused(evt.nonce, evt.code)
                        if (!AndroidErrorReporter.isBenignServerErrorCode(evt.code) && !outbox.leavesAgain(evt.nonce)) {
                            AndroidErrorReporter.report("android_place_ws", "place_ws_error: ${evt.code} (after=$after)")
                        }
                        val report = reportWait.refused(false, evt.nonce, evt.code, evt.wait)
                        if (report != null) sayReport(report)
                        else if (ours) Unit // said on the message
                        else if (!serverWait.refused(evt.serverBase, evt.code, evt.channel, evt.nonce)) {
                            showToast(gg.rooftop.Rooftop.ui.i18n.localizeServerError(evt.code, prefs.language))
                        }
                    }
                    is PlaceEvent.Reported -> reportWait.reported(false, evt.nonce)?.let(::sayReport)
                    is PlaceEvent.RateAsk -> if (evt.ctx == "voice") onRateAsk(evt.ask, isHome = false, serverBase = evt.serverBase)
                    is PlaceEvent.Refused -> turnedAway(evt)
                    is PlaceEvent.Disconnected -> {
                        channelAround.clear()
                        loadingNewerChannelLastId.clear()
                        _ui.update { it.copy(activeSpace = it.activeSpace.copy(connected = false, typingByChannel = emptyMap())) }
                        outbox.pump()
                    }
                    else -> Unit
                }
                _ui.value.activeSpace.let { serverWait.shown(it.baseUrl, it.shown()) }
            }
        }
    }

    /** Updates rail unread & mention badges for a non-active warm pooled server from its live socket read counters. */
    private fun reconcileWarmSpaceBadge(serverBase: String) {
        val norm = serverBase.trim().trimEnd('/').lowercase()
        val front = http.frontUrl
        val sp = _ui.value.spaces.firstOrNull {
            it.baseUrl(front).trim().trimEnd('/').lowercase() == norm
        } ?: return
        val reads = viewPlaceSocket.cachedReadsFor(serverBase)
        val synthetic = ActiveSpaceState(
            slug = sp.slug,
            baseUrl = serverBase,
            connected = true,
            reads = reads,
        )
        _ui.update { st ->
            st.copy(spaces = reconcileSpacesWithActiveReads(st.spaces, synthetic, st.roomNotifyPrefs))
        }
    }

    /** The server tells them all when we come in, for every room: only the one of our call counts. */
    private fun onSanction(evt: PlaceEvent.Sanction) {
        if (!isOurRoomCall(activeVoiceInHome, voiceTargetBase, voiceTargetChannel, evt.serverBase, evt.channel)) return
        when (evt) {
            is PlaceEvent.RoomMuted -> voiceEngine.modCutMic()
            is PlaceEvent.RoomUnmuted -> voiceEngine.modGaveMicBack()
            is PlaceEvent.RoomDeafened -> voiceEngine.modCutSound()
            is PlaceEvent.RoomUndeafened -> voiceEngine.modGaveSoundBack()
            is PlaceEvent.RoomKicked -> leaveVoice()
        }
    }

    /** A moderator, or the time spent away, takes us to another room: we walk into it, then the server gives its pass. */
    private fun onMovedToRoom(evt: PlaceEvent.Moved) {
        if (activeVoiceInHome || !voiceEngine.state.value.active || evt.channel.isBlank()) return
        val room = _ui.value.voiceSpaceChannels.firstOrNull { it.id == evt.channel }
        val st = voiceEngine.state.value
        val muted = mutedOnMove(voiceTargetChannel, evt.channel, evt.afk, room?.muteOnJoin == true, st.muted) ?: return
        voiceTargetChannel = evt.channel
        // The room to ask for again would be the one we were taken from.
        voiceAgain = null
        voiceSeat.asked()
        voiceEngine.updateTargetChannel(evt.channel, voiceTitle(evt.channel, _ui.value.voiceSpaceChannels))
        watchArrival()
        // Walked in first: the mute below only says again where we are.
        voicePlaceSocket.setVoice(
            VoiceState(
                channel = evt.channel,
                muted = muted,
                deafened = st.deafened,
                cam = st.cameraOn,
                noClips = if (!prefs.allowVoiceInClips) true else null,
            ),
        )
        if (muted && !st.muted) voiceEngine.setMuted(true, byHand = false)
        followRoom()
    }

    private fun upsertPerson(list: List<Person>, person: Person): List<Person> {
        val idx = list.indexOfFirst { it.id == person.id }
        if (idx < 0) return list + person
        return list.toMutableList().apply { this[idx] = person }
    }

    private data class UriMeta(val name: String, val mime: String, val sizeBytes: Long)

    private fun queryUriMeta(resolver: ContentResolver, uri: Uri): UriMeta {
        var name = "file"
        var size = 0L
        runCatching {
            resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { c ->
                if (c.moveToFirst()) {
                    val ni = c.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                    val si = c.getColumnIndex(OpenableColumns.SIZE)
                    if (ni >= 0) name = c.getString(ni) ?: name
                    if (si >= 0) size = c.getLong(si)
                }
            }
        }
        val mime = resolver.getType(uri) ?: "application/octet-stream"
        return UriMeta(name, mime, size)
    }

    /** A photo only phones can read (HEIC, AVIF) as a JPEG without its place or camera; null when this phone cannot read it. */
    private fun encodePhotoAsJpeg(resolver: ContentResolver, uri: Uri): ByteArray? = runCatching {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        resolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, bounds) }
        val opts = BitmapFactory.Options()
        while (maxOf(bounds.outWidth, bounds.outHeight) / opts.inSampleSize.coerceAtLeast(1) > 6000) {
            opts.inSampleSize = opts.inSampleSize.coerceAtLeast(1) * 2
        }
        val photo = resolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, opts) } ?: return null
        val out = ByteArrayOutputStream()
        photo.compress(Bitmap.CompressFormat.JPEG, 88, out)
        photo.recycle()
        out.toByteArray()
    }.getOrNull()

    private fun probeImageSize(bytes: ByteArray): Pair<Int, Int> {
        val opts = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, opts)
        val w = opts.outWidth.coerceAtLeast(0)
        val h = opts.outHeight.coerceAtLeast(0)
        return if (jpegExifOrientation(bytes) in 5..8) h to w else w to h
    }

    /** Read up to `maxBytes` from a ContentResolver stream so oversized files never OOM the app. */
    private fun readBoundedBytes(resolver: ContentResolver, uri: Uri, maxBytes: Long): ByteArray? = runCatching {
        resolver.openInputStream(uri)?.use { input ->
            val out = ByteArrayOutputStream()
            val buf = ByteArray(16 * 1024)
            var total = 0L
            while (true) {
                val n = input.read(buf)
                if (n <= 0) break
                total += n
                if (total > maxBytes) return@use null
                out.write(buf, 0, n)
            }
            out.toByteArray()
        }
    }.getOrNull()

    /** Losslessly strip EXIF/GPS/XMP/IPTC/comment metadata segments from JPEG and PNG uploads. */
    private fun stripImageMetadata(bytes: ByteArray, mime: String): ByteArray =
        stripImageMetadataBytes(bytes, mime)

    private fun encodeThumbnailDataUrl(context: android.content.Context, uri: Uri): String? = runCatching {
        val bmp = gg.rooftop.Rooftop.ui.screens.decodeBoundedFeedbackBitmap(context, uri, 1200) ?: return null
        val out = ByteArrayOutputStream()
        bmp.compress(Bitmap.CompressFormat.JPEG, 80, out)
        bmp.recycle()
        "data:image/jpeg;base64," + Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
    }.getOrNull()

    private fun encodeVideoDataUrl(resolver: ContentResolver, uri: Uri): String? = runCatching {
        val maxVideoBytes = 12L * 1024L * 1024L
        val mime = when (resolver.getType(uri)?.lowercase()) {
            "video/webm" -> "video/webm"
            "video/quicktime" -> "video/quicktime"
            else -> "video/mp4"
        }
        val bytes = readBoundedBytes(resolver, uri, maxVideoBytes) ?: return null
        if (bytes.isEmpty()) return null
        "data:$mime;base64," + Base64.encodeToString(bytes, Base64.NO_WRAP)
    }.getOrNull()

    override fun onCleared() {
        network.close()
        homeCacheSaveJob?.cancel()
        homeCacheSaveJob = null
        spaceCacheSaveJob?.cancel()
        spaceCacheSaveJob = null
        dmsCacheSaveJob?.cancel()
        dmsCacheSaveJob = null
        draftsCacheSaveJob?.cancel()
        draftsCacheSaveJob = null
        verifySessionJob?.cancel()
        verifySessionJob = null
        leaveVoice()
        homeE2ee?.close()
        homeE2ee = null
        placeE2ee?.close()
        placeE2ee = null
        viewPlaceSocket.disconnect()
        voicePlaceSocket.disconnect()
        homeSocket.disconnect()
        super.onCleared()
    }
}

/**
 * Whether our mic is off once taken from [current] to [next], or null when we are already there: the server gives no new
 * pass then, and the room's sanctions still hold.
 */
internal fun mutedOnMove(current: String?, next: String, afk: Boolean, muteOnJoin: Boolean, muted: Boolean): Boolean? =
    if (current == next) null else afk || muteOnJoin || muted

internal data class VoiceSwitchCleanup(
    val sameTarget: Boolean = false,
    val leaveHomeCall: Boolean = false,
    val leavePlaceVoice: Boolean = false,
    val disconnectPlaceSocket: Boolean = false,
)

internal fun planVoiceSwitch(
    currentlyActive: Boolean,
    currentInHome: Boolean,
    currentBase: String?,
    currentTarget: String?,
    nextInHome: Boolean,
    nextBase: String,
    nextTarget: String,
): VoiceSwitchCleanup {
    if (!currentlyActive || currentTarget.isNullOrBlank()) {
        return VoiceSwitchCleanup(disconnectPlaceSocket = nextInHome)
    }
    if (currentInHome == nextInHome && currentTarget == nextTarget && (nextInHome || currentBase == nextBase)) {
        return VoiceSwitchCleanup(sameTarget = true)
    }
    return VoiceSwitchCleanup(
        sameTarget = false,
        leaveHomeCall = currentInHome,
        leavePlaceVoice = !currentInHome && (nextInHome || currentBase != nextBase),
        disconnectPlaceSocket = nextInHome,
    )
}

data class FriendLinkPrompt(
    val pseudo: String,
    val incomingAskId: String? = null,
)

/**
 * Extract a decoded Rooftop friend handle from `/i/@<pseudo>`, `/i/%40<pseudo>`, `/u/<pseudo>`,
 * `/u/@<pseudo>`, `rooftop://i/@<pseudo>`, or `rooftop://u/<pseudo>`.
 * Rejects non-Rooftop hosts, malformed percent escapes, slashes, and control characters.
 */
internal fun extractFriendHandleFromLink(
    scheme: String?,
    host: String?,
    path: String?,
    frontUrl: String = BuildConfig.ROOFTOP_FRONT_URL,
): String? {
    val sch = scheme?.trim()?.lowercase().orEmpty()
    val h = host?.trim()?.lowercase().orEmpty()
    val rawPath = (path ?: "").trimEnd('/')
    val rawSegment: String? = when (sch) {
        "rooftop" -> {
            val segs = rawPath.split('/').filter { it.isNotEmpty() }
            when {
                h == "u" && segs.size == 1 -> segs[0]
                h == "i" && segs.size == 1 && (segs[0].startsWith("@") || segs[0].lowercase().startsWith("%40")) ->
                    if (segs[0].startsWith("@")) segs[0].drop(1) else segs[0].drop(3)
                isRooftopInviteHost(h, frontUrl) -> extractFriendSegmentFromPath(rawPath)
                else -> null
            }
        }
        "https", "http" -> {
            if (!isRooftopInviteHost(h, frontUrl)) null else extractFriendSegmentFromPath(rawPath)
        }
        else -> null
    }
    if (rawSegment.isNullOrBlank()) return null
    val decoded = runCatching {
        java.net.URLDecoder.decode(rawSegment.replace("+", "%2B"), "UTF-8")
    }.getOrNull() ?: return null
    val clean = decoded.removePrefix("@").trim()
    if (clean.isEmpty() || clean.contains('/') || clean.contains('\\') || clean.any { it.isISOControl() }) {
        return null
    }
    return clean
}

private fun isRooftopInviteHost(host: String, frontUrl: String): Boolean {
    val h = host.lowercase()
    if (h == "rooftop.gg" || h == "www.rooftop.gg" || h.endsWith(".rooftop.gg")
        || h == "localhost" || h.endsWith(".localhost") || h == "127.0.0.1"
    ) return true
    val frontHost = runCatching { java.net.URI(frontUrl).host?.lowercase() }.getOrNull().orEmpty()
    if (frontHost.isNotEmpty()) {
        val root = frontHost.removePrefix("new.")
        if (h == frontHost || h == root || h.endsWith(".$root")) return true
    }
    return false
}

private fun extractFriendSegmentFromPath(trimmedPath: String): String? {
    if (trimmedPath.startsWith("/i/")) {
        val rest = trimmedPath.removePrefix("/i/")
        if (rest.contains('/')) return null
        return when {
            rest.startsWith("@") -> rest.drop(1)
            rest.lowercase().startsWith("%40") -> rest.drop(3)
            else -> null
        }
    }
    if (trimmedPath.startsWith("/u/")) {
        val rest = trimmedPath.removePrefix("/u/")
        if (rest.isEmpty() || rest.contains('/')) return null
        return when {
            rest.startsWith("@") -> rest.drop(1)
            rest.lowercase().startsWith("%40") -> rest.drop(3)
            else -> rest
        }
    }
    return null
}

/**
 * Place servers register an independent per-origin device key on first visit; when a Home
 * store is active, Home is the single account sign-in authority so Place `new_device`
 * notices never spam duplicate "signed in to your account" toasts. Tamper alerts always show.
 */
internal fun shouldToastKtAlert(code: String, isPlace: Boolean, hasHomeE2ee: Boolean): Boolean =
    !(code == "new_device" && isPlace && hasHomeE2ee)

/** Closes what is open for nothing once the app is [idle], looked at again until it is: coming back to the screen cancels it. */
internal suspend fun parkOnceIdle(idle: () -> Boolean, park: () -> Unit) {
    do delay(30_000L) while (!idle())
    park()
}
