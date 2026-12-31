package gg.rooftop.Rooftop.core.model

import java.io.IOException
import java.io.InterruptedIOException

/** Rooftop's own server, whose slug never changes. */
const val OFFICIAL_SLUG = "hub"

/** How many public servers show before « Show all » (`DIRECTORY_FEW` in `shared/spaces.ts`). */
const val DIRECTORY_FEW = 3

/** How many servers an account may own, when the refusal does not say it. */
private const val SERVERS_PER_ACCOUNT = 5

private val CONTROL = Regex("[\\x00-\\x1f\\x7f]+")
private val BLANKS = Regex("\\s+")

/** The name of the server a voice room in one tap makes (`quickVoiceRoomName` in `shared/spaces.ts`). */
fun quickVoiceRoomName(displayName: String, french: Boolean, maxLen: Int = SERVER_NAME_MAX): String {
    val usual = if (french) "Mon salon" else "My room"
    val name = displayName.replace(CONTROL, " ").replace(BLANKS, " ").trim()
    if (name.isEmpty()) return usual
    val whole = if (french) "Salon de $name" else "$name's room"
    if (whole.codePointCount(0, whole.length) <= maxLen) return whole
    return whole.substring(0, whole.offsetByCodePoints(0, maxLen)).trim().ifEmpty { usual }
}

/** The server a voice room in one tap opens again rather than making another: one's own, never the official one. */
fun ownedServerToReuse(spaces: List<SpaceEntry>): SpaceEntry? =
    spaces.firstOrNull { it.owner && it.slug.isNotBlank() && !it.slug.equals(OFFICIAL_SLUG, ignoreCase = true) }

/** The room it opens: the first voice room that is not the away room. */
fun firstVoiceRoom(channels: List<Channel>, info: ServerInfo): Channel? =
    channels.filter { it.kind == "voice" && !it.isAway(info) }.minByOrNull { it.position }

/** The servers one is in, by slug. The official one is told apart: it is everyone's until they leave it. */
fun serversOneIsIn(spaces: List<SpaceEntry>, leftOfficial: Boolean): Set<String> =
    spaces.mapTo(HashSet()) { it.slug.lowercase() }.apply { if (!leftOfficial) add(OFFICIAL_SLUG) }

/** Anyone may leave a server but who owns it. One added by its address is taken off the list instead. */
fun SpaceEntry.mayBeLeft(me: Member? = null): Boolean =
    !owner && me?.ownsIt() != true && customUrl == null && !isCustomSpaceSlug(slug)

private fun Member.ownsIt() = admin || platformOwner || "owner" in roleIds

/** Leaving takes it away: said before. */
fun Member.leadsThere(): Boolean = mod || roleIds.any { it == "admin" || it == "mod" }

data class DirectoryShown(val rows: List<PublicPlace>, val more: Boolean)

/**
 * What « Discover » shows (`directoryShown` in `shared/spaces.ts`): without a search, the servers one is not in yet, the
 * official one first, a few of them; with one, every match. The order is the server's, the liveliest first.
 */
fun directoryShown(places: List<PublicPlace>, mine: Set<String>, searching: Boolean, all: Boolean): DirectoryShown {
    if (searching) return DirectoryShown(places, false)
    val left = places.filter { it.slug.lowercase() !in mine }.sortedBy { it.slug != OFFICIAL_SLUG }
    val rows = if (all) left else left.take(DIRECTORY_FEW)
    return DirectoryShown(rows, rows.size < left.size)
}

enum class DiscoverSort { ACTIVE, VOICE, POPULAR }

data class DiscoverResult(
    val rows: List<PublicPlace>,
    val tags: List<String>,
    val totalServers: Int,
    val totalOnline: Int,
    val totalVoice: Int,
)

/**
 * Pure filter, tag-extraction, summary, and sort for the full Discover (`/list`) view
 * (`discoverFilterAndSort` in `shared/spaces.ts`).
 */
fun discoverFilterAndSort(
    places: List<PublicPlace>,
    query: String = "",
    sort: DiscoverSort = DiscoverSort.ACTIVE,
    tag: String? = null,
): DiscoverResult {
    val q = query.trim().lowercase()
    val activeTag = tag?.trim()?.lowercase().orEmpty()

    val tagCounts = LinkedHashMap<String, Pair<String, Int>>()
    var totalOnline = 0
    var totalVoice = 0
    for (p in places) {
        totalOnline += p.online.coerceAtLeast(0)
        totalVoice += p.voice.coerceAtLeast(0)
        for (raw in p.tags) {
            val clean = raw.trim()
            if (clean.isEmpty()) continue
            val key = clean.lowercase()
            val prev = tagCounts[key]
            tagCounts[key] = if (prev != null) prev.first to (prev.second + 1) else clean to 1
        }
    }
    val tags = tagCounts.values
        .sortedWith(compareByDescending<Pair<String, Int>> { it.second }.thenBy { it.first.lowercase() })
        .take(12)
        .map { it.first }

    val filtered = places.filter { p ->
        if (sort == DiscoverSort.VOICE && p.voice <= 0) return@filter false
        if (activeTag.isNotEmpty() && p.tags.none { it.trim().lowercase() == activeTag }) return@filter false
        if (q.isEmpty()) return@filter true
        p.name.lowercase().contains(q) ||
            p.slug.lowercase().contains(q) ||
            p.about.lowercase().contains(q) ||
            p.tags.any { it.lowercase().contains(q) }
    }

    val comparator = when (sort) {
        DiscoverSort.POPULAR -> compareByDescending<PublicPlace> { it.members }
            .thenByDescending { it.online }
            .thenByDescending { it.voice }
            .thenBy { it.name.lowercase() }
        DiscoverSort.ACTIVE, DiscoverSort.VOICE -> compareByDescending<PublicPlace> { it.voice }
            .thenByDescending { it.online }
            .thenByDescending { it.members }
            .thenBy { it.name.lowercase() }
    }

    return DiscoverResult(
        rows = filtered.sortedWith(comparator),
        tags = tags,
        totalServers = places.size,
        totalOnline = totalOnline,
        totalVoice = totalVoice,
    )
}

/** Why a server was not created, the cases of the web (`src/app/spaces/create-space-error.ts`). */
enum class CreateTrouble { NAME, LIMIT, FULL, SLOW, ACCOUNT, TIMEOUT, NETWORK, OTHER }

/** @param report what to report, for a refusal nobody expects. */
data class CreateRefusal(val trouble: CreateTrouble, val max: Int = SERVERS_PER_ACCOUNT, val report: String? = null)

/** What the server answered, as one word: its own when it gives one, else what the status means. */
fun createErrorCode(status: Int, error: String?, max: Int?): String = when {
    error == "limit" -> if (max != null) "limit:$max" else "limit"
    error == "name" || error == "full" || error == "slow" || error == "account" -> error
    status == 401 -> "account"
    status == 429 -> "slow"
    status == 503 -> "full"
    else -> "http:$status"
}

fun createRefusal(err: Throwable): CreateRefusal {
    val code = err.message.orEmpty()
    return when {
        code == "name" -> CreateRefusal(CreateTrouble.NAME)
        code == "limit" || code.startsWith("limit:") ->
            CreateRefusal(CreateTrouble.LIMIT, code.substringAfter(':', "").toIntOrNull() ?: SERVERS_PER_ACCOUNT)
        code == "full" -> CreateRefusal(CreateTrouble.FULL)
        code == "slow" -> CreateRefusal(CreateTrouble.SLOW)
        code == "account" -> CreateRefusal(CreateTrouble.ACCOUNT)
        code == "http:502" || code == "http:504" -> CreateRefusal(CreateTrouble.TIMEOUT, report = code)
        code.startsWith("http:") || code == "missing_address" -> CreateRefusal(CreateTrouble.OTHER, report = code)
        err is InterruptedIOException -> CreateRefusal(CreateTrouble.TIMEOUT)
        err is IOException -> CreateRefusal(CreateTrouble.NETWORK)
        else -> CreateRefusal(CreateTrouble.OTHER, report = err.javaClass.simpleName)
    }
}

/** The answer may be lost after the server was made: ours by that name is the one asked for. */
fun madeAnyway(trouble: CreateTrouble, name: String, spaces: List<SpaceEntry>): SpaceEntry? =
    if (trouble != CreateTrouble.TIMEOUT && trouble != CreateTrouble.NAME) null
    else spaces.firstOrNull { it.owner && it.slug.isNotBlank() && it.name.trim().equals(name.trim(), ignoreCase = true) }
