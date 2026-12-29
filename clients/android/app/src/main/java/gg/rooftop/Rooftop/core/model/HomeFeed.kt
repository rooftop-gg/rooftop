package gg.rooftop.Rooftop.core.model

/** A private conversation, or a group, with something unread. */
data class HomeChat(val id: String, val title: String, val avatar: String?, val unread: Int, val lastAt: Long)

/** What the home shows, in this order. The iPhone has the same (HomeFeed.swift), and both run home-feed.cases.json. */
data class HomeFeed(
    /** Friends talking in a room: one tap joins them. */
    val voice: List<Person>,
    /** The others who are there, then those who are not. */
    val online: List<Person>,
    val offline: List<Person>,
    val live: List<CatchupChannelItem>,
    val chats: List<HomeChat>,
    val rooms: List<CatchupChannelItem>,
    /** Conversations and rooms with something unread. */
    val missed: Int,
    /** Untruncated eligible rooms so server filtering never hides rooms ranked below the top 20. */
    val allRooms: List<CatchupChannelItem> = rooms,
) {
    /**
     * Filter rooms first, then cap to 20 (matching Web/Desktop `filter_catchup_items`).
     * Excluded servers are hidden only in the combined "All" view (`serverSlug.isNullOrBlank()`);
     * picking a server directly always shows its activity.
     */
    fun filteredRooms(
        serverSlug: String?,
        unreadOnly: Boolean,
        hiddenServers: Set<String> = emptySet(),
    ): List<CatchupChannelItem> {
        val hidden = hiddenServers.map { it.trim().lowercase() }.filter { it.isNotEmpty() }.toSet()
        return allRooms.filter { item ->
            if (!serverSlug.isNullOrBlank()) {
                if (item.serverSlug != serverSlug) return@filter false
            } else if (hidden.isNotEmpty() && item.serverSlug.lowercase() in hidden) {
                return@filter false
            }
            if (unreadOnly && item.unread <= 0 && item.mentions <= 0) return@filter false
            true
        }.take(HOME_ROOMS)
    }

    /** Unread count scoped to the selected server filter (or global chats + visible rooms in "All"). */
    fun missedCount(serverSlug: String?, hiddenServers: Set<String> = emptySet()): Int {
        if (!serverSlug.isNullOrBlank()) {
            return allRooms.count { it.serverSlug == serverSlug && (it.unread > 0 || it.mentions > 0) }
        }
        val hidden = hiddenServers.map { it.trim().lowercase() }.filter { it.isNotEmpty() }.toSet()
        if (hidden.isEmpty()) return missed
        return chats.size + allRooms.count {
            it.serverSlug.lowercase() !in hidden && (it.unread > 0 || it.mentions > 0)
        }
    }
}

/** The picture of the last message, and the face of the webhook that wrote it. */
fun CatchupChannelItem.picture(base: String): String? = knownPicture(lastMediaUrl, base)
fun CatchupChannelItem.hookFace(base: String): String? = knownPicture(lastAuthorAvatar, base)

/**
 * A file of the server at [base] or of Rooftop, or a GIF the chat shows too. The home opens by itself: any other site would
 * learn who looks, and when.
 */
private fun knownPicture(url: String?, base: String): String? {
    val said = url?.trim().orEmpty()
    val own = said.removePrefix("${base.trimEnd('/')}/files/")
    if (FILE_ID.matches(own)) return MediaUrls.fileUrl(base, false, own)
    return if (ROOFTOP_FILE.matches(said)) said else GifParser.parse(said)?.first
}

private val FILE_ID = Regex("[a-zA-Z0-9_-]+")
private val ROOFTOP_FILE = Regex("https://([a-z0-9-]+\\.)*rooftop\\.gg/(home/)?files/[a-zA-Z0-9_-]+")

/** As many rooms as on the desktop. */
private const val HOME_ROOMS = 20

fun homeFeed(friends: List<Person>, groups: List<Group>, items: List<CatchupChannelItem>, meId: String?): HomeFeed {
    val chats = friends.filter { it.unread > 0 }.map { HomeChat(it.id, it.shownName, it.avatar, it.unread, it.lastAt) } +
        groups.filter { it.unread > 0 }.map { HomeChat(it.id, it.displayTitle(meId), it.icon, it.unread, it.lastAt) }
    fun missed(room: CatchupChannelItem) = room.unread > 0 || room.mentions > 0
    fun hasPreview(room: CatchupChannelItem) =
        !room.lastSnippet.isNullOrBlank() || !room.lastMediaKind.isNullOrBlank() || !room.lastMediaUrl.isNullOrBlank()
    val eligible = items.filter { missed(it) || hasPreview(it) }
    val people = friends.filter { !it.official }.sortedBy { it.shownName.lowercase() }
    val (around, gone) = people.partition { it.online && it.status != "invisible" }
    val (voice, online) = around.partition { !it.where?.room.isNullOrBlank() }
    return HomeFeed(
        voice = voice,
        online = online,
        offline = gone,
        live = items.filter { it.liveCount > 0 },
        chats = chats.sortedWith(compareByDescending<HomeChat> { it.lastAt }.thenByDescending { it.id }),
        // The server sorts them: named, unread, then what was said last.
        rooms = eligible.take(HOME_ROOMS),
        missed = chats.size + items.count(::missed),
        allRooms = eligible,
    )
}

/** Unique servers across server summaries and catch-up rows for the horizontal server filter strip. */
fun catchupServerFilters(
    servers: List<CatchupServerSummary>,
    items: List<CatchupChannelItem>,
): List<CatchupServerSummary> {
    val seen = LinkedHashSet<String>()
    val out = ArrayList<CatchupServerSummary>()
    for (s in servers) {
        if (s.slug.isNotBlank() && seen.add(s.slug)) out.add(s)
    }
    for (item in items) {
        val slug = item.serverSlug
        if (slug.isNotBlank() && seen.add(slug)) {
            val same = items.filter { it.serverSlug == slug }
            out.add(
                CatchupServerSummary(
                    slug = slug,
                    name = item.serverName.ifBlank { slug },
                    icon = item.serverIcon,
                    unread = same.sumOf { it.unread },
                    mentions = same.sumOf { it.mentions },
                    liveCount = same.sumOf { it.liveCount },
                ),
            )
        }
    }
    return out
}

/**
 * The server that answers at [base], by its slug, or that has this slug; null for one Rooftop does not host and that is not
 * kept here: its name must never be taken for another's.
 */
fun slugAt(base: String, frontUrl: String, spaces: List<SpaceEntry>, kept: List<SavedCustomServer>): String? {
    val url = base.trim().trimEnd('/')
    if (url.isEmpty()) return null
    fun at(other: String) = other.trim().trimEnd('/').equals(url, ignoreCase = true)
    kept.firstOrNull { at(it.url) }?.let { return it.slug }
    spaces.firstOrNull { at(it.baseUrl(frontUrl)) || it.slug.equals(url, ignoreCase = true) }?.let { return it.slug }
    if ("://" !in url) return url.lowercase().takeIf { '.' !in it && '/' !in it }
    val slug = url.substringAfter("://").substringBefore('.').lowercase()
    return slug.takeIf { it.isNotEmpty() && it !in NOT_SERVERS && at(SpaceEntry(slug = it, name = it).baseUrl(frontUrl)) }
}

/** The site and the app itself. */
private val NOT_SERVERS = setOf("www", "new")

/** Count of currently available servers excluded from the combined "All" catch-up view. */
fun activeHiddenCatchupServerCount(
    servers: List<CatchupServerSummary>,
    hiddenServers: Set<String>,
): Int {
    val hidden = hiddenServers.map { it.trim().lowercase() }.filter { it.isNotEmpty() }.toSet()
    if (hidden.isEmpty()) return 0
    return servers.count { it.slug.lowercase() in hidden }
}
