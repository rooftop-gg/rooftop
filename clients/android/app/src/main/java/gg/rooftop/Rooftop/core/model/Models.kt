package gg.rooftop.Rooftop.core.model

import gg.rooftop.Rooftop.core.text.ChatStyle
import gg.rooftop.Rooftop.core.text.RooftopChatStyleEngine
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject

const val ROOFTOP_PROTOCOL = 2
const val SUPPORT_BOT_ID = "sys-rooftop-support"
const val MESSAGE_MAX_LEN = 4000
const val UPLOAD_MAX_BYTES = 1100L * 1024L * 1024L
const val UPLOAD_STANDARD_MAX_BYTES = 100L * 1024L * 1024L
const val UPLOAD_MULTIPART_THRESHOLD = 16L * 1024L * 1024L

/** Files per message, as the server keeps them (`shared/protocol/files.ts` `FILES_MAX`). */
const val FILES_MAX = 10

/** Photos most other devices cannot show: they leave as JPEG. */
val PHONE_ONLY_PHOTOS = setOf("image/heic", "image/heif", "image/heic-sequence", "image/heif-sequence", "image/avif")

enum class PresenceStatus(val wire: String) {
    ONLINE("online"),
    AWAY("away"),
    BUSY("busy"),
    INVISIBLE("invisible");

    companion object {
        fun fromWire(raw: String?): PresenceStatus =
            entries.firstOrNull { it.wire == raw } ?: ONLINE
    }
}

private val LOCAL_TEST_ADDRESS = Regex("""http://(127\.0\.0\.1|([a-z0-9-]+\.)?localhost):\d+""")

private val TEST_NAME = Regex("""://[a-z0-9-]+\.localhost(?=:)""")

/** The only addresses a debug build takes from a test: this machine's own, by number or by a name under localhost. */
internal fun isLocalTestAddress(url: String): Boolean = LOCAL_TEST_ADDRESS.matches(url)

@Serializable
data class PublicKeyJwk(
    val kty: String = "EC",
    val crv: String = "P-256",
    val x: String,
    val y: String,
)

@Serializable
data class SavedServerRef(
    val base: String,
    val name: String = "",
)

@Serializable
data class AccountPrefs(
    val theme: String? = null,
    val fontSize: Int? = null,
    val chatStyleView: String? = null,
    val ambiance: String? = null,
    val accent: String? = null,
)

/** Maps synced Web/Desktop font size (12..20 px) into Android's `fontScale` (0.85..1.30). */
fun fontSizePxToScale(px: Int): Float = when (px) {
    12 -> 0.86f
    14 -> 1.00f
    16 -> 1.14f
    18 -> 1.22f
    20 -> 1.30f
    else -> 1.00f
}

/** Maps Android's `fontScale` into the closest synced account font size step (12/14/16/18/20). */
fun fontScaleToPx(scale: Float): Int = when {
    scale <= 0.93f -> 12
    scale <= 1.07f -> 14
    scale <= 1.18f -> 16
    scale <= 1.26f -> 18
    else -> 20
}

@Serializable
data class AccountInfo(
    val signedIn: Boolean = false,
    val name: String? = null,
    val email: String? = null,
    val lang: String? = null,
    val servers: List<SavedServerRef> = emptyList(),
    val prefs: AccountPrefs? = null,
    val sessionId: String? = null,
    val fresh: Boolean = false,
    val down: Boolean = false,
    val error: String? = null,
    val retryAfter: Int? = null,
    val cooldownSec: Int? = null,
    val attemptsLeft: Int? = null,
    val goodbye: Goodbye? = null,
)

@Serializable
data class AccountDevice(
    val id: String,
    val label: String = "",
    val kind: String = "web",
    val os: String = "",
    val browser: String? = null,
    val version: String? = null,
    val location: String? = null,
    val createdAt: Long = 0L,
    val lastSeenAt: Long = 0L,
    val current: Boolean = false,
)

@Serializable
data class FrontInfo(
    val app: String = "rooftop",
    val protocol: Int = ROOFTOP_PROTOCOL,
    val places: String = "rooftop.gg",
    val main: String? = null,
    val translate: Boolean = false,
)

private val VALID_SPACE_SLUG_RE = Regex("^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\\.[a-z0-9](?:[a-z0-9-]{0,29}[a-z0-9])?)?$")

/** Strict DNS label validation for first-party Rooftop server slugs, including regional suffixes (`guild.ap`). */
fun isValidSpaceSlug(raw: String?): Boolean {
    val clean = raw?.trim()?.lowercase().orEmpty()
    return clean.isNotEmpty() && VALID_SPACE_SLUG_RE.matches(clean)
}

/**
 * Extracts the composite first-party space slug relative to [frontUrl]'s root domain
 * (e.g. `https://guild.ap.rooftop.gg` -> `guild.ap`, `https://guild.rooftop.gg` -> `guild`).
 */
fun spaceSlugFromAddress(rawUrl: String, frontUrl: String): String? {
    val host = runCatching { java.net.URI(rawUrl.trim()).host?.lowercase()?.trimEnd('.') }.getOrNull().orEmpty()
    if (host.isEmpty()) return null
    val frontHost = runCatching { java.net.URI(frontUrl.trim()).host?.lowercase()?.trimEnd('.') }.getOrNull()
        ?.takeIf { it.isNotEmpty() } ?: "new.rooftop.gg"
    val rootDomain = frontHost.removePrefix("new.")
    if (rootDomain.isEmpty() || host == "new.$rootDomain") return null
    val suffix = ".$rootDomain"
    if (!host.endsWith(suffix)) return null
    val candidate = host.removeSuffix(suffix)
    return candidate.takeIf { isValidSpaceSlug(it) }
}

/**
 * True ONLY when the parsed target URL points to a first-party Rooftop host (or configured loopback test host).
 * Never derives trust from slug prefixes, preventing account-pass exfiltration to injected attacker hosts.
 */
fun isTrustedRooftopHost(rawUrl: String, frontUrl: String): Boolean {
    val parsed = runCatching { java.net.URI(rawUrl.trim()) }.getOrNull() ?: return false
    val scheme = parsed.scheme?.lowercase().orEmpty()
    val host = parsed.host?.lowercase()?.trimEnd('.').orEmpty()
    if (host.isEmpty()) return false
    val isLoopback = host == "127.0.0.1" || host == "10.0.2.2" || host == "localhost" || host.endsWith(".localhost")
    if (scheme != "https" && !(scheme == "http" && isLoopback)) return false
    if (host == "rooftop.gg" || host.endsWith(".rooftop.gg")) return true
    val frontParsed = runCatching { java.net.URI(frontUrl.trim()) }.getOrNull()
    val frontHost = frontParsed?.host?.lowercase()?.trimEnd('.').orEmpty()
    if (frontHost.isEmpty()) return false
    if (host == frontHost) return true
    val rootDomain = frontHost.removePrefix("new.")
    val validRoot = rootDomain.contains('.') || rootDomain == "localhost"
    return validRoot && (host == rootDomain || host.endsWith(".$rootDomain"))
}

@Serializable
data class SpaceEntry(
    val slug: String,
    val name: String,
    val kind: String = "mine", // "mine" | "recent"
    val talked: Long = 0L,
    val added: Long = 0L,
    val access: String = "public",
    val owner: Boolean = false,
    val icon: String? = null,
    val unread: Int = 0,
    val mentions: Int = 0,
    /** Set for locally bookmarked third-party self-hosted servers (`ext:<hash>`). */
    val customUrl: String? = null,
) {
    fun baseUrl(frontUrl: String): String {
        if (!customUrl.isNullOrBlank()) return customUrl.trim().trimEnd('/')
        val clean = frontUrl.trimEnd('/')
        val proto = if (clean.startsWith("http://")) "http" else "https"
        val hostPort = clean.removePrefix("https://").removePrefix("http://")
        if (hostPort.startsWith("127.0.0.1") || hostPort.startsWith("10.0.2.2")) return clean
        val safeSlug = slug.trim().lowercase().takeIf { isValidSpaceSlug(it) } ?: "hub"
        val domain = hostPort.removePrefix("new.")
        return "$proto://$safeSlug.$domain"
    }
}

@Serializable
data class PublicPlace(
    val slug: String,
    val name: String,
    val address: String,
    val icon: String? = null,
    val banner: String? = null,
    val about: String = "",
    val online: Int = 0,
    val voice: Int = 0,
    val members: Int = 0,
    val rooms: Int = 0,
    val open: Boolean = false,
    val tags: List<String> = emptyList(),
    val region: String? = null,
)

@Serializable
data class WhereInfo(
    val base: String = "",
    val server: String = "",
    val room: String? = null,
    val roomId: String? = null,
)

/** The friends and the servers one has in common with someone, as the account server tells them (`shared/home.ts`). */
@Serializable
data class Mutuals(val friends: List<MutualFriend> = emptyList(), val servers: List<MutualServer> = emptyList(), val profileBanner: String? = null)

@Serializable
data class MutualFriend(val id: String, val name: String, val avatar: String? = null)

@Serializable
data class MutualServer(val address: String, val name: String, val icon: String? = null)

/** Lightweight server-synced summary of the latest visible message in a DM or group conversation. */
@Serializable
data class LastNotePreview(
    val id: Long = 0L,
    val from: String = "",
    val fromName: String? = null,
    val text: String = "",
    val at: Long = 0L,
    val kind: String? = null,
    val fileCount: Int? = null,
    val callDurationSec: Int? = null,
    val e2ee: JsonObject? = null,
) {
    /** Defense-in-depth before writing to disk: never persist decrypted plaintext beside an E2EE envelope. */
    fun stripE2eePlaintextForDisk(): LastNotePreview =
        if (e2ee != null) copy(text = "", kind = "e2ee", fileCount = null, callDurationSec = null) else this
}

@Serializable
data class Person(
    val id: String,
    val name: String,
    val avatar: String? = null,
    val online: Boolean = false,
    val afk: Boolean = false,
    val official: Boolean = false,
    val rooftopTeam: Boolean = false,
    val early26: Boolean = false,
    val o4b: Boolean = false,
    val werewolf: Boolean = false,
    val status: String? = null,
    val mood: String? = null,
    val moodEmoji: String? = null,
    val moodUntil: Long? = null,
    val displayName: String? = null,
    val color: String? = null,
    val where: WhereInfo? = null,
    val unread: Int = 0,
    val lastAt: Long = 0L,
    val lastPreview: LastNotePreview? = null,
    val profileBanner: String? = null,
) {
    val effectiveStatus: String
        get() = when {
            !online -> "offline"
            status == "invisible" -> "invisible"
            status == "busy" -> "busy"
            status == "away" || afk -> "away"
            else -> "online"
        }

    val shownName: String
        get() = displayName?.takeIf { it.isNotBlank() } ?: name

    fun stripE2eePlaintextForDisk(): Person =
        if (lastPreview?.e2ee != null) copy(lastPreview = lastPreview.stripE2eePlaintextForDisk()) else this
}

@Serializable
data class GroupMember(
    val id: String,
    val name: String,
    val avatar: String? = null,
    val rooftopTeam: Boolean = false,
)

@Serializable
data class Group(
    val id: String,
    val name: String = "",
    val icon: String? = null,
    val owner: String? = null,
    val ephemeral: Boolean = false,
    val people: List<GroupMember> = emptyList(),
    val unread: Int = 0,
    val lastAt: Long = 0L,
    val lastPreview: LastNotePreview? = null,
) {
    fun displayTitle(meId: String?): String {
        if (name.isNotBlank()) return name
        val others = people.filter { it.id != meId }.map { it.name }
        return if (others.isNotEmpty()) others.joinToString(", ") else people.joinToString(", ") { it.name }.ifBlank { "Group" }
    }

    fun stripE2eePlaintextForDisk(): Group =
        if (lastPreview?.e2ee != null) copy(lastPreview = lastPreview.stripE2eePlaintextForDisk()) else this
}

@Serializable
data class DmRequest(
    val from: String,
    val name: String,
    val mode: String? = null,
    val avatar: String? = null,
    val preview: String = "",
    val at: Long = 0L,
    val unread: Int = 0,
)

@Serializable
data class DmPref(
    @SerialName("with") val withId: String,
    val pinned: Boolean = false,
    val hidden: Boolean = false,
    val muted: Boolean = false,
    val mutedUntil: Long? = null,
) {
    fun isMutedNow(nowMs: Long = System.currentTimeMillis()): Boolean =
        muted || (mutedUntil != null && mutedUntil > nowMs)

    val isEmpty: Boolean
        get() = !pinned && !hidden && !muted && (mutedUntil == null || mutedUntil <= 0L)
}

@Serializable
data class RoomPref(
    val room: String,
    val pinned: Boolean = false,
    val notify: String = "all",
    val until: Long? = null,
    val back: String? = null,
    val followed: Boolean = false,
    val hidden: Boolean = false,
)

@Serializable
data class FileRef(
    val id: String,
    val type: String = "application/octet-stream",
    val width: Int = 0,
    val height: Int = 0,
    val name: String? = null,
    val size: Long? = null,
    val poster: String? = null,
    val spoiler: Boolean = false,
    val alt: String? = null,
    val encrypted: Boolean = false,
) {
    val isImage: Boolean
        get() = type.startsWith("image/", ignoreCase = true) && !encrypted

    val isVideo: Boolean
        get() = type.startsWith("video/", ignoreCase = true) && !encrypted

    val isAudio: Boolean
        get() = type.startsWith("audio/", ignoreCase = true) && !encrypted

    /** Marked as a spoiler, and drawn as a picture (an encrypted video is only its name): covered until it is tapped. */
    val isCovered: Boolean
        get() = spoiler && (type.startsWith("image/", ignoreCase = true) || isVideo)
}

@Serializable
data class Reaction(
    val emoji: String,
    val by: List<String> = emptyList(),
)

@Serializable
data class ReplyRef(
    val id: Long,
    val author: String = "",
    val name: String = "",
    val text: String = "",
    val image: String? = null,
    val gone: Boolean = false,
)

@Serializable
data class PlayedSound(
    /** One of Rooftop's own, by its id; empty for someone's own sound, which has its [file] and [name]. */
    val box: String = "",
    val name: String = "",
    val file: String? = null,
)

@Serializable
data class OwnSound(
    val file: String,
    val name: String,
    val emoji: String? = null,
)

@Serializable
data class SystemEvent(
    val kind: String,
    val target: String,
    val actor: String? = null,
    val reason: String? = null,
    val to: String? = null,
)

@Serializable
data class WebhookEmbedField(
    val name: String = "",
    val value: String = "",
    val inline: Boolean = false,
)

@Serializable
data class WebhookEmbed(
    val title: String? = null,
    val description: String? = null,
    val url: String? = null,
    val color: String? = null,
    val thumbnail: String? = null,
    val authorAvatar: String? = null,
    val footer: String? = null,
    val fields: List<WebhookEmbedField> = emptyList(),
)

@Serializable
data class WebhookMeta(
    val name: String = "",
    val color: String? = null,
    val avatar: String? = null,
)

@Serializable
data class UserProfile(
    val id: String = RooftopChatStyleEngine.DEFAULT_PROFILE_ID,
    @SerialName("default")
    val isDefault: Boolean? = null,
    val name: String = "",
    val avatar: String? = null,
    val mood: String? = null,
    val color: String = RooftopChatStyleEngine.BANNER_DEFAULT,
    val style: ChatStyle? = null,
    val profileBanner: String? = null,
)

@Serializable
data class MessagePersona(
    val id: String? = null,
    val name: String? = null,
    val handle: String? = null,
    val avatar: String? = null,
    val color: String? = null,
    val style: ChatStyle? = null,
)

@Serializable
data class DirectNote(
    val id: Long,
    val from: String,
    val text: String = "",
    val at: Long = 0L,
    val files: List<FileRef> = emptyList(),
    val reactions: List<Reaction> = emptyList(),
    val wizz: Boolean = false,
    val sound: PlayedSound? = null,
    val heard: PlayedSound? = null,
    val call: Boolean = false,
    val callDurationSec: Int? = null,
    val callMissed: Boolean = false,
    val system: Boolean = false,
    val reply: ReplyRef? = null,
    val edited: Long? = null,
    val nonce: String? = null,
    val persona: MessagePersona? = null,
    val pinned: Boolean = false,
    val e2ee: JsonObject? = null,
    val e2eeUnreadableReason: String? = null,
) {
    /** Whether it makes its conversation unread, as the server counts: not a system line (someone pinned, joined…) nor a sound played to a call. */
    val countsUnread: Boolean get() = !system && heard == null
}

@Serializable
data class ChatMessage(
    val id: Long,
    val channel: String,
    val author: String,
    val name: String = "",
    val text: String = "",
    val at: Long = 0L,
    val files: List<FileRef> = emptyList(),
    val reactions: List<Reaction> = emptyList(),
    val reply: ReplyRef? = null,
    val quiet: Boolean = false,
    val wizz: Boolean = false,
    val sound: PlayedSound? = null,
    val event: SystemEvent? = null,
    val embeds: List<WebhookEmbed> = emptyList(),
    val webhook: WebhookMeta? = null,
    val edited: Long? = null,
    val nonce: String? = null,
    val persona: MessagePersona? = null,
    val e2ee: JsonObject? = null,
    val e2eeUnreadableReason: String? = null,
) {
    /** Whether it makes its channel unread, as the server counts: not an event of the server (someone pinned, joined…) nor a sound. */
    val countsUnread: Boolean get() = event == null && sound == null
}

@Serializable
data class ChannelRead(
    val channel: String,
    val upTo: Long = 0L,
    val unread: Int = 0,
    val tagged: Int = 0,
)

@Serializable
data class Category(
    val id: String,
    val name: String,
    val position: Int = 0,
)

@Serializable
data class WatchState(
    /** A YouTube video, or on Twitch a channel, a video or a clip, as [kind] says. */
    val videoId: String = "",
    val provider: String = "youtube",
    val kind: String? = null,
    val title: String = "",
    val playing: Boolean = false,
    /** Where it was, in milliseconds, at [updatedAt] by the server's clock. */
    val atMs: Long = 0,
    val updatedAt: Long = 0,
    val live: Boolean = false,
    /** Who started it, or last touched it. */
    val by: String = "",
    /** Only who leads the room changes it. */
    val hostOnly: Boolean = false,
    val queue: List<WatchQueueItem> = emptyList(),
)

@Serializable
data class WatchQueueItem(
    val id: String = "",
    val videoId: String = "",
    val provider: String = "youtube",
    val kind: String? = null,
    val title: String = "",
    val addedBy: String = "",
    val live: Boolean = false,
)

/** A room has one while its radio plays: turned off, there is none. */
@Serializable
data class RadioState(
    val url: String = "",
    val title: String = "",
    val genre: String = "",
    val hostOnly: Boolean = false,
)

@Serializable
data class PlaceCapabilities(
    val manageChannels: Boolean = false,
    val manageRoles: Boolean = false,
    val manageServer: Boolean = false,
    val manageAfk: Boolean = false,
    val manageEmojis: Boolean = false,
    val viewAuditLog: Boolean = false,
    val banMembers: Boolean = false,
    val removeMembers: Boolean = false,
    val deleteServer: Boolean = false,
    val transferServer: Boolean = false,
    val createInvite: Boolean = false,
    val renameOthers: Boolean = false,
    val setOthersMood: Boolean = false,
)

@Serializable
data class ChannelCapabilities(
    val edit: Boolean = false,
    val rename: Boolean = false,
    val delete: Boolean = false,
    val manageAccess: Boolean = false,
    val changeAccessMode: Boolean = false,
    val lockWithKey: Boolean = false,
    val moderate: Boolean = false,
    val manageWebhooks: Boolean = false,
    val deleteOthersMsg: Boolean = false,
    val purgeMessages: Boolean = false,
    val pinMessages: Boolean = false,
    val write: Boolean = false,
    val speak: Boolean? = null,
    val attachFiles: Boolean = false,
    val manageRoomMods: Boolean = false,
    val permanentLobby: Boolean = false,
)

/** What a role or a member may (`allow`) or may not (`deny`) do in one room, whatever the server says. */
@Serializable
data class ChannelOverride(val targetKind: String, val targetId: String, val allow: Int = 0, val deny: Int = 0)

@Serializable
data class Channel(
    val id: String,
    val name: String,
    val kind: String = "text", // "text" | "voice"
    val position: Int = 0,
    val categoryId: String? = null,
    val ephemeral: Boolean = false,
    val owner: String? = null,
    val textId: String? = null,
    val readonly: Boolean = false,
    val access: String? = null,
    val closed: Boolean = false,
    val muteOnJoin: Boolean = false,
    val topic: String? = null,
    val voiceStartedAt: Long? = null,
    val pinnedMsg: Long? = null,
    val pins: List<Long> = emptyList(),
    val image: String? = null,
    val banner: String? = null,
    val encrypted: Boolean = false,
    val watch: WatchState? = null,
    val radio: RadioState? = null,
    val caps: ChannelCapabilities? = null,
    val stylePolicy: String? = null,
    val bg: String? = null,
    /** The members kept out of it, told to who leads it alone. */
    val bans: List<String> = emptyList(),
    val mods: List<String> = emptyList(),
    /** Who was given its key, told to who leads it alone. */
    val keys: List<String> = emptyList(),
    val overrides: List<ChannelOverride> = emptyList(),
    /** The key of its link, told to who may hand it out. */
    val inviteCode: String? = null,
    val noInvite: Boolean = false,
    /** Nobody talks there. */
    val micLocked: Boolean = false,
    /** Who neither writes nor talks there, and until when. */
    val pauses: Map<String, Long> = emptyMap(),
) {
    val effectiveTextId: String
        get() = if (kind == "voice" && !textId.isNullOrBlank()) textId else id
}

/** The picture and the banner of a conversation: those of the voice room it belongs to, then its own picture. */
fun List<Channel>.roomPicture(channelId: String): String? =
    (roomOf(channelId)?.image?.ifBlank { null }) ?: firstOrNull { it.id == channelId }?.image?.ifBlank { null }

fun List<Channel>.roomBanner(channelId: String): String? = roomOf(channelId)?.banner?.ifBlank { null }

private fun List<Channel>.roomOf(channelId: String): Channel? =
    firstOrNull { it.kind == "voice" && it.textId == channelId } ?: firstOrNull { it.id == channelId }

@Serializable
data class VoiceState(
    val channel: String,
    val muted: Boolean = false,
    val deafened: Boolean = false,
    val listen: Boolean = false,
    val cam: Boolean = false,
    val screen: Boolean = false,
    val layers: String? = null,
    val noClips: Boolean? = null,
    val recording: Boolean? = null,
)

@Serializable
data class InCall(
    val id: String,
    val muted: Boolean = false,
    val deafened: Boolean = false,
    val listen: Boolean = false,
    val cam: Boolean = false,
    val screen: Boolean = false,
    val layers: String? = null,
    val noClips: Boolean? = null,
    val recording: Boolean? = null,
)

@Serializable
data class Member(
    val id: String,
    val name: String,
    val admin: Boolean = false,
    val mod: Boolean = false,
    val platformOwner: Boolean = false,
    val rooftopTeam: Boolean = false,
    val bot: Boolean = false,
    val banned: Boolean = false,
    val online: Boolean = false,
    val status: String? = null,
    val avatar: String? = null,
    val mood: String? = null,
    val color: String? = null,
    val handle: String? = null,
    val accountHandle: String? = null,
    val player: Boolean = false,
    val left: Boolean = false,
    val early26: Boolean = false,
    val o4b: Boolean = false,
    val werewolf: Boolean = false,
    val roleIds: List<String> = emptyList(),
    val voice: VoiceState? = null,
    val profileBanner: String? = null,
)

@Serializable
data class Role(
    val id: String,
    val name: String,
    val color: String = "#B8BAC7",
    val badge: String? = null,
    val icon: String? = null,
    val position: Int = 0,
    val hoist: Boolean = false,
    val perms: Int = 0,
    val isDefault: Boolean = false,
    val isSystem: Boolean = false,
)

@Serializable
data class CustomEmoji(
    val id: String,
    val name: String,
    val fileId: String = "",
)

@Serializable
data class VoiceRegion(
    val id: String,
    val label: String,
)

@Serializable
data class ServerInfo(
    val app: String = "rooftop",
    val protocol: Int = ROOFTOP_PROTOCOL,
    val name: String = "Rooftop",
    val password: Boolean = false,
    val icon: String? = null,
    val about: String? = null,
    val banner: String? = null,
    val site: String? = null,
    val rules: List<String> = emptyList(),
    val online: Int = 0,
    val members: Int = 0,
    val rooms: Int = 0,
    val open: Boolean = false,
    val access: String? = null,
    /** People new to it come in with a link. */
    val invitation: Boolean = false,
    /** Can be deleted by its owner. Unknown to a server of before. */
    val removable: Boolean? = null,
    val tags: List<String> = emptyList(),
    val translate: Boolean = false,
    /** Not told by a server from before `numbers`: what it says of who is online is then as old as its welcome. */
    val voice: Int? = null,
    val afkChannelId: String? = null,
    val gifs: Boolean = true,
    val regions: List<VoiceRegion> = emptyList(),
    /** True only on single self-hosted VPS instances (`!hosted && !adminExtension`). */
    val standalone: Boolean = false,
    /** Effective max bytes allowed per uploaded public file on this server (default 1100 MiB). */
    val uploadMaxBytes: Long? = null,
)

@Serializable
data class HostingAuthMethods(
    val emailCode: Boolean = true,
    val emailPassword: Boolean = true,
    val passkey: Boolean = true,
    val source: String = "default",
)

@Serializable
data class HostingSmtpConfig(
    val configured: Boolean = false,
    val source: String = "none",
    val host: String = "",
    val port: Int = 587,
    val secure: Boolean = false,
    val requireTLS: Boolean? = null,
    val user: String = "",
    val hasPass: Boolean = false,
    val from: String = "",
)

@Serializable
data class HostingSmtpSaveRequest(
    val host: String,
    val port: Int,
    val secure: Boolean,
    val requireTLS: Boolean = false,
    val user: String,
    val pass: String = "",
    val clearPass: Boolean = false,
    val from: String,
)

@Serializable
data class HostingVoiceNode(
    val id: String = "",
    val label: String = "",
    val up: Boolean = false,
    val latencyMs: Int? = null,
    val rooms: Int = 0,
    val participants: Int = 0,
)

@Serializable
data class HostingAccount(
    val id: String,
    val name: String = "",
    val email: String = "",
    val createdAt: Long = 0L,
    val role: String = "member",
    val banned: Boolean = false,
    val online: Boolean = false,
)

@Serializable
data class HostingHealth(
    val online: Int = 0,
    val voice: Int = 0,
    val streaming: Int = 0,
    val accounts: Int = 0,
    val voiceReady: Boolean = true,
    val voiceNodes: List<HostingVoiceNode> = emptyList(),
)

@Serializable
data class HostingUploadLimit(
    val maxMb: Int = 500,
    val maxBytes: Long = UPLOAD_MAX_BYTES,
    val source: String = "default",
)

@Serializable
data class HostingSnapshot(
    val version: String = "",
    val url: String = "",
    val upgradeCommand: String = "",
    val authMethods: HostingAuthMethods,
    val smtp: HostingSmtpConfig,
    val uploadLimit: HostingUploadLimit? = null,
    val health: HostingHealth,
    val accounts: List<HostingAccount> = emptyList(),
)

@Serializable
data class GifItem(
    val url: String,
    val preview: String = "",
    val width: Int = 0,
    val height: Int = 0,
    val title: String = "",
) {
    fun wireText(): String = if (width > 0 && height > 0) "$url#${width}x$height" else url
}

@Serializable
data class LootCrate(
    val id: String,
    val kind: String,
    val rewardType: String = "badge",
    val rewardId: String = "",
    val grantedAt: Long = 0L,
    val openedAt: Long? = null,
)

@Serializable
data class OwnedBadge(
    val id: String,
    val earnedAt: Long = 0L,
    val equipped: Boolean = false,
)

@Serializable
data class InventorySnapshot(
    val crates: List<LootCrate> = emptyList(),
    val badges: List<OwnedBadge> = emptyList(),
    val early26VoiceMs: Long = 0L,
)

@Serializable
data class CatchupLiveMember(
    val name: String = "",
    val avatar: String? = null,
)

@Serializable
data class CatchupServerSummary(
    val slug: String = "",
    val name: String = "",
    val icon: String? = null,
    val unread: Int = 0,
    val mentions: Int = 0,
    val liveCount: Int = 0,
)

@Serializable
data class CatchupChannelItem(
    val serverSlug: String = "",
    val serverName: String = "",
    val serverIcon: String? = null,
    val channelId: String = "",
    val textChannelId: String = "",
    val channelName: String = "",
    val channelKind: String = "text",
    val unread: Int = 0,
    val mentions: Int = 0,
    val muted: Boolean = false,
    val lastMessageId: Long? = null,
    val lastAt: Long = 0L,
    val lastAuthor: String? = null,
    val lastAuthorAvatar: String? = null,
    val lastAuthorIsWebhook: Boolean = false,
    val lastAuthorColor: String? = null,
    val lastSnippet: String? = null,
    val lastMediaKind: String? = null,
    val lastMediaUrl: String? = null,
    val lastMediaCount: Int? = null,
    val unreadAuthors: Int? = null,
    val liveCount: Int = 0,
    val liveMembers: List<CatchupLiveMember> = emptyList(),
)

@Serializable
data class CatchupResponse(
    val items: List<CatchupChannelItem> = emptyList(),
    val servers: List<CatchupServerSummary> = emptyList(),
    val totalUnread: Int = 0,
    val totalMentions: Int = 0,
)

@Serializable
data class LiveDevice(
    val id: String,
    val kind: String = "web",
    val os: String = "",
    val browser: String? = null,
    val version: String? = null,
    val connectedAt: Long = 0L,
    val where: WhereInfo? = null,
    val current: Boolean = false,
)

@Serializable
data class TranslateReply(
    val text: String,
    val sameLanguage: Boolean = false,
)

@Serializable
data class LinkPreview(
    val url: String = "",
    val title: String? = null,
    val description: String? = null,
    val image: String? = null,
    val siteName: String? = null,
    val domain: String? = null,
)

data class ReleaseNoteEntry(
    val version: String,
    val date: String = "",
    val title: String? = null,
    val newItems: List<String> = emptyList(),
    val betterItems: List<String> = emptyList(),
    val fixedItems: List<String> = emptyList(),
)

/** Parse KLIPY GIF URLs formatted as `https://static*.klipy.com/...#WxH`. */
object GifParser {
    private val GIF_RE = Regex("""^https://static\d*\.klipy\.com/[\w./%-]+(?:#(\d{1,4})x(\d{1,4}))?$""")

    fun parse(text: String): Triple<String, Int, Int>? {
        val trimmed = text.trim()
        val m = GIF_RE.matchEntire(trimmed) ?: return null
        val url = trimmed.substringBefore('#')
        val w = m.groupValues[1].toIntOrNull() ?: 0
        val h = m.groupValues[2].toIntOrNull() ?: 0
        return Triple(url, w, h)
    }
}

/** Resolve relative `/files/<id>`, `/home/files/<id>`, or canonical bundled `preset:N` / `assets/...` URLs safely. */
object MediaUrls {
    fun fileUrl(baseUrl: String, isHome: Boolean, fileId: String?): String? {
        if (fileId.isNullOrBlank()) return null
        gg.rooftop.Rooftop.ui.assets.RooftopAssets.resolveLocalAsset(fileId)?.let { return it }
        if (fileId.startsWith("https://") || fileId.startsWith("http://")) return fileId
        val clean = baseUrl.trimEnd('/')
        return if (isHome) "$clean/home/files/$fileId" else "$clean/files/$fileId"
    }

    fun resolveMediaWsUrl(serverBase: String, rawUrl: String): String {
        val trimmed = rawUrl.trim()
        if (trimmed.startsWith("wss://") || trimmed.startsWith("ws://")) return trimmed
        if (trimmed.startsWith("https://")) return "wss://" + trimmed.removePrefix("https://")
        if (trimmed.startsWith("http://")) return "ws://" + trimmed.removePrefix("http://")
        val cleanBase = serverBase.trimEnd('/')
        val wsBase = when {
            cleanBase.startsWith("https://") -> "wss://" + cleanBase.removePrefix("https://")
            cleanBase.startsWith("http://") -> "ws://" + cleanBase.removePrefix("http://")
            else -> "wss://$cleanBase"
        }
        val path = if (trimmed.startsWith("/")) trimmed else "/$trimmed"
        // The media library looks names up by itself, and a real phone does not know a test's x.localhost.
        return TEST_NAME.replace(wsBase, "://127.0.0.1") + path
    }
}
