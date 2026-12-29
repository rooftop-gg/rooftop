package gg.rooftop.Rooftop.core.model

/** A voice room where people talk, as the big card of the home shows it. */
data class HomeRoom(
    val item: CatchupChannelItem,
    /** How many of one's friends are inside. */
    val friends: Int,
    val topic: String = "",
    val stream: Boolean = false,
    val mine: Boolean = false,
    val closed: Boolean = false,
)

/**
 * The rooms alive now: those of the server on screen as it tells them, the others from the catch-up. Never the away room.
 * A friend is known by where Rooftop says they are, or by the account ([handleOf]) their server vouches for, never by a name
 * anyone can take. The catch-up only gives names: nobody is said to be a friend from it.
 */
fun liveRooms(
    slug: String,
    server: ServerInfo?,
    channels: List<Channel>,
    members: List<Member>,
    items: List<CatchupChannelItem>,
    friends: List<Person>,
    baseOf: (slug: String) -> String,
    handleOf: (Member) -> String?,
    inVoice: (slug: String, room: String) -> Boolean,
): List<HomeRoom> {
    fun friendsIn(of: String, room: String, handles: List<String> = emptyList()) = friends.count { friend ->
        val there = friend.where?.let { it.roomId == room && it.base.trimEnd('/').equals(baseOf(of).trimEnd('/'), true) } == true
        !friend.official && (there || handles.any { it.equals(friend.name, true) })
    }
    val here = if (server == null) emptyList() else channels.filter { it.kind == "voice" && !it.isAway(server) }.mapNotNull { room ->
        val inside = members.filter { it.voice?.channel == room.id }
        if (inside.isEmpty()) return@mapNotNull null
        val told = items.firstOrNull { it.serverSlug.equals(slug, true) && it.channelId == room.id }
        HomeRoom(
            item = CatchupChannelItem(
                serverSlug = slug, serverName = server.name, channelId = room.id, textChannelId = room.effectiveTextId, channelName = room.name,
                channelKind = "voice", mentions = told?.mentions ?: 0, liveCount = inside.size, liveMembers = inside.map { CatchupLiveMember(it.name, it.avatar) },
            ),
            friends = friendsIn(slug, room.id, inside.mapNotNull(handleOf)),
            topic = room.topic?.trim().orEmpty().ifEmpty { room.watch?.let { "Watch · ${it.title}" } ?: room.radio?.let { "Radio · ${it.title}" }.orEmpty() },
            // As on the web (`src/app/shell/index.ts`): a screen, a camera or a video watched together.
            stream = room.watch != null || inside.any { it.voice?.screen == true || it.voice?.cam == true },
            mine = inVoice(slug, room.id),
            closed = room.closed,
        )
    }
    val elsewhere = items.filter { it.liveCount > 0 && !it.channelName.trim().equals("afk", true) && (server == null || !it.serverSlug.equals(slug, true)) }
        .map { HomeRoom(it, friendsIn(it.serverSlug, it.channelId), mine = inVoice(it.serverSlug, it.channelId)) }
    return here + elsewhere
}

/** The room shown big (`splitHeroAndDiscover` in `shared/home-sections.ts`): one's own, else the one with most friends, never strangers. */
fun heroRoom(rooms: List<HomeRoom>): HomeRoom? = rooms.filter { it.mine || it.friends > 0 }
    .maxByOrNull { (if (it.mine) 10_000_000 else 0) + it.friends * 100_000 + (if (it.stream) 10_000 else 0) + it.item.liveCount }

/** The open room a ready-made name goes back to, rather than a second one of that name. */
fun roomToReuse(name: String, channels: List<Channel>, info: ServerInfo): Channel? =
    channels.firstOrNull { it.kind == "voice" && !it.closed && !it.isAway(info) && it.name.equals(name, ignoreCase = true) }

/** « Anna, Theo and Zoe ». */
fun namesList(names: List<String>, and: String): String =
    if (names.size < 2) names.joinToString("") else "${names.dropLast(1).joinToString(", ")} $and ${names.last()}"
