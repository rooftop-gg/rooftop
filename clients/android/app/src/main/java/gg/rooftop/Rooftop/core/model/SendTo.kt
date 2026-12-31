package gg.rooftop.Rooftop.core.model

import java.text.Normalizer

/** Filter pills at the top of the share destination picker (matches iOS `SendFilter`). */
sealed interface SendFilter {
    data object All : SendFilter
    data object Direct : SendFilter
    data class Server(val slug: String) : SendFilter
}

/** Cached channel list for one server, used to surface cross-server channels inside « Send to… ». */
data class SpaceChannelPool(
    val slug: String,
    val name: String,
    val channels: List<Channel>,
)

/** Where shared content can go: a text channel on any server, a friend, or a group. */
data class SendPlace(
    /** A channel's server slug; empty for a conversation. */
    val server: String,
    /** The text channel, the friend or the group. */
    val id: String,
    val label: String,
    /** The server's name, or what the conversation is. */
    val sub: String,
    val avatar: String? = null,
    val status: String? = null,
    /** When something was last said there, or sent from this phone (0: not known). */
    val at: Long = 0L,
    val encrypted: Boolean = false,
    val unread: Int = 0,
    val position: Int = 0,
    /** Extra searchable strings (username, @handle, server slug, group member names, channel topic). */
    val searchTerms: List<String> = emptyList(),
) {
    val isDm: Boolean get() = server.isEmpty()
    val isGroup: Boolean get() = isDm && id.startsWith("g:")
    val key: String get() = "${if (isDm) "dm" else "channel"}:$server:$id"
}

/** Every place across friends, groups, active server, cached servers, and catchup, most recent first. */
fun sendPlaces(
    server: String,
    serverName: String,
    channels: List<Channel>,
    friends: List<Person>,
    groups: List<Group>,
    me: String,
    lastSaid: Map<String, Long>,
    sent: Map<String, Long>,
    withFiles: Boolean,
    privately: String,
    group: String,
    otherSpaces: List<SpaceChannelPool> = emptyList(),
    catchup: List<CatchupChannelItem> = emptyList(),
    dmEncrypted: Set<String> = emptySet(),
    channelEncrypted: Set<String> = emptySet(),
): List<SendPlace> {
    val catchupByKey = HashMap<String, CatchupChannelItem>()
    for (item in catchup) {
        val chId = item.textChannelId.ifBlank { item.channelId }
        if (item.serverSlug.isNotBlank() && chId.isNotBlank()) {
            catchupByKey["${item.serverSlug.lowercase()}:$chId"] = item
        }
    }

    val seenChannels = HashSet<String>()
    val channelPlaces = ArrayList<SendPlace>()

    fun addSpaceChannels(slug: String, sName: String, list: List<Channel>, checkLocalEncrypted: Boolean) {
        val cleanSlug = slug.trim().lowercase()
        if (cleanSlug.isEmpty()) return
        for (ch in list) {
            if (ch.kind != "text") continue
            val canWrite = ch.caps?.write ?: !ch.readonly
            val canAttach = ch.caps?.attachFiles ?: true
            if (!canWrite || (withFiles && !canAttach)) continue
            val dedup = "$cleanSlug:${ch.id}"
            if (!seenChannels.add(dedup)) continue
            val catchItem = catchupByKey[dedup]
            val key = "channel:$cleanSlug:${ch.id}"
            val at = maxOf(catchItem?.lastAt ?: 0L, sent[key] ?: 0L)
            channelPlaces.add(
                SendPlace(
                    server = cleanSlug,
                    id = ch.id,
                    label = ch.name,
                    sub = sName.ifBlank { cleanSlug },
                    at = at,
                    encrypted = ch.encrypted || (checkLocalEncrypted && ch.id in channelEncrypted),
                    unread = catchItem?.unread ?: 0,
                    position = ch.position,
                    searchTerms = listOfNotNull("#${ch.name}", sName, cleanSlug, ch.topic?.takeIf { it.isNotBlank() }),
                ),
            )
        }
    }

    addSpaceChannels(server, serverName, channels, checkLocalEncrypted = true)
    for (pool in otherSpaces) {
        addSpaceChannels(pool.slug, pool.name, pool.channels, checkLocalEncrypted = false)
    }

    // Also include recent text channels from catchup for spaces not yet opened on this device.
    for (item in catchup) {
        if (item.channelKind != "text" && item.textChannelId.isBlank()) continue
        val cleanSlug = item.serverSlug.trim().lowercase()
        val chId = item.textChannelId.ifBlank { item.channelId }
        if (cleanSlug.isEmpty() || chId.isEmpty()) continue
        val dedup = "$cleanSlug:$chId"
        if (!seenChannels.add(dedup)) continue
        val key = "channel:$cleanSlug:$chId"
        channelPlaces.add(
            SendPlace(
                server = cleanSlug,
                id = chId,
                label = item.channelName,
                sub = item.serverName.ifBlank { cleanSlug },
                at = maxOf(item.lastAt, sent[key] ?: 0L),
                unread = item.unread,
                position = 1000,
                searchTerms = listOf("#${item.channelName}", item.serverName, cleanSlug),
            ),
        )
    }

    val people = friends.filterNot { it.official }.map { f ->
        val shown = f.shownName
        val sub = if (shown.equals(f.name, ignoreCase = true)) privately else "@${f.name}"
        SendPlace(
            server = "",
            id = f.id,
            label = shown,
            sub = sub,
            avatar = f.avatar,
            status = f.effectiveStatus,
            at = maxOf(f.lastAt, lastSaid[f.id] ?: 0L),
            encrypted = f.id in dmEncrypted,
            unread = f.unread,
            searchTerms = listOf(f.name, "@${f.name}", privately),
        )
    }

    val several = groups.map { g ->
        val members = g.people.filter { it.id != me }.map { it.name }
        val sub = if (members.isEmpty()) group else members.take(3).joinToString(", ")
        SendPlace(
            server = "",
            id = g.id,
            label = g.displayTitle(me),
            sub = sub,
            avatar = g.icon,
            at = maxOf(g.lastAt, lastSaid[g.id] ?: 0L),
            encrypted = g.id in dmEncrypted,
            unread = g.unread,
            searchTerms = listOf(g.name, group) + members,
        )
    }

    return (channelPlaces + people + several)
        .map { it.copy(at = maxOf(it.at, sent[it.key] ?: 0L)) }
        .sortedWith(compareByDescending<SendPlace> { it.at }.thenBy { folded(it.label) })
}

/** Filters and ranks destinations consistently with iOS `SendPlace.filtered`:
 * - Non-empty query searches globally across all servers, DMs, and groups with `#`/`@` prefix stripping,
 *   multi-token matching, and exact/prefix/word/substring relevance ranking.
 * - Empty query applies the selected filter pill (`All`, `Direct`, or `Server`).
 */
fun List<SendPlace>.filtered(query: String, filter: SendFilter = SendFilter.All): List<SendPlace> {
    val tokens = queryTokens(query)
    if (tokens.isNotEmpty()) {
        return mapNotNull { place ->
            val rank = place.matchRank(tokens) ?: return@mapNotNull null
            place to rank
        }.sortedWith(
            compareBy<Pair<SendPlace, Int>> { it.second }
                .thenByDescending { it.first.at }
                .thenByDescending { it.first.unread }
                .thenBy { folded(it.first.label) },
        ).map { it.first }
    }
    return when (filter) {
        SendFilter.All -> sortedWith(
            compareByDescending<SendPlace> { it.at }
                .thenByDescending { it.unread > 0 }
                .thenBy { folded(it.label) },
        )
        SendFilter.Direct -> filter { it.isDm }.sortedWith(
            compareByDescending<SendPlace> { it.at }
                .thenByDescending { it.status == "online" }
                .thenBy { folded(it.label) },
        )
        is SendFilter.Server -> filter { !it.isDm && it.server.equals(filter.slug, ignoreCase = true) }.sortedWith(
            compareBy<SendPlace> { it.position }
                .thenByDescending { it.at }
                .thenBy { folded(it.label) },
        )
    }
}

/** Those a search keeps: by the place's name, server, handle, or group members, accents, case, and `#`/`@` aside. */
fun List<SendPlace>.found(query: String): List<SendPlace> = filtered(query, SendFilter.All)

private fun SendPlace.matchRank(tokens: List<String>): Int? {
    val foldedLabel = folded(label)
    val foldedSub = folded(sub)
    val haystack = buildList(searchTerms.size + 2) {
        add(foldedLabel)
        if (foldedSub.isNotEmpty()) add(foldedSub)
        for (term in searchTerms) {
            val f = folded(term)
            if (f.isNotEmpty()) add(f)
        }
    }
    for (token in tokens) {
        if (haystack.none { token in it }) return null
    }
    val joined = tokens.joinToString(" ")
    return when {
        foldedLabel == joined -> 0
        foldedLabel.startsWith(joined) -> 1
        foldedLabel.split(WORD_SPLIT).any { it.startsWith(joined) } -> 2
        joined in foldedLabel -> 3
        else -> 4
    }
}

private fun queryTokens(raw: String): List<String> =
    raw.trim()
        .split(WHITESPACE)
        .map { tok -> folded(tok.trimStart('#', '@')) }
        .filter { it.isNotEmpty() }

private val WHITESPACE = Regex("\\s+")
private val WORD_SPLIT = Regex("[^\\p{L}\\p{N}]+")

private fun folded(text: String): String =
    Normalizer.normalize(text, Normalizer.Form.NFD).replace(Regex("\\p{Mn}+"), "").lowercase()
