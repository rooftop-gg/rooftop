import Foundation

/// A voice room where people talk, as the big card of the home shows it.
struct HomeRoom: Equatable {
    let slug: String
    let server: String
    let id: String
    let textID: String
    let name: String
    var topic = ""
    var people: [CatchupLiveMember] = []
    var count = 0
    /// How many of one's friends are inside.
    var friends = 0
    var mentions = 0
    var stream = false
    var mine = false
    var closed = false

    /// The rooms alive now: those of the server on screen as it tells them, the others from the catch-up. Never the away room.
    /// A friend is known by where Rooftop says they are, or by the account (`handle`) their server vouches for, never by a name
    /// anyone can take. The catch-up only gives names: nobody is said to be a friend from it. `watched`: the rooms that watch a
    /// video together, on the server on screen.
    static func live(
        slug: String, server: ServerInfo?, channels: [Channel], members: [Member],
        items: [CatchupChannelItem], friends: [Person], watched: Set<String> = [],
        base: (_ slug: String) -> String, handle: (Member) -> String?, inVoice: (_ slug: String, _ room: String) -> Bool
    ) -> [HomeRoom] {
        func bare(_ url: String) -> String { url.trimmingCharacters(in: CharacterSet(charactersIn: "/")).lowercased() }
        func friendsIn(_ slug: String, _ room: String, _ handles: [String] = []) -> Int {
            let (place, known) = (bare(base(slug)), Set(handles.map { $0.lowercased() }))
            return friends.filter { friend in
                let there = friend.whereInfo.map { $0.roomId == room && bare($0.base) == place } ?? false
                return friend.official != true && (there || known.contains(friend.name.lowercased()))
            }.count
        }
        var rooms: [HomeRoom] = []
        if let server {
            for room in channels where room.isVoice && !room.isAway(server) {
                let inside = members.filter { $0.voice?.channel == room.id }
                guard !inside.isEmpty else { continue }
                let people = inside.map { CatchupLiveMember(name: $0.name, avatar: $0.avatar) }
                rooms.append(HomeRoom(
                    slug: slug, server: server.name, id: room.id, textID: room.effectiveTextId, name: room.name,
                    topic: room.topic?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "", people: people, count: people.count,
                    friends: friendsIn(slug, room.id, inside.compactMap(handle)),
                    mentions: items.first { $0.serverSlug == slug && $0.channelId == room.id }?.mentions ?? 0,
                    stream: watched.contains(room.id) || inside.contains { $0.voice?.screen == true || $0.voice?.cam == true }, mine: inVoice(slug, room.id), closed: room.closed == true
                ))
            }
        }
        for item in items where item.liveCount > 0 && item.channelName.trimmingCharacters(in: .whitespaces).lowercased() != "afk" && (server == nil || item.serverSlug != slug) {
            rooms.append(HomeRoom(
                slug: item.serverSlug, server: item.serverName, id: item.channelId, textID: item.textChannelId, name: item.channelName,
                people: item.liveMembers, count: item.liveCount, friends: friendsIn(item.serverSlug, item.channelId),
                mentions: item.mentions, mine: inVoice(item.serverSlug, item.channelId)
            ))
        }
        return rooms
    }

    private var weight: Int { (mine ? 10_000_000 : 0) + friends * 100_000 + (stream ? 10_000 : 0) + count }

    /// The room shown big (`splitHeroAndDiscover` in `shared/home-sections.ts`): one's own, else the one with most friends, never strangers.
    static func hero(_ rooms: [HomeRoom]) -> HomeRoom? {
        rooms.filter { $0.mine || $0.friends > 0 }.reduce(nil) { best, one in best.map { one.weight > $0.weight } ?? true ? one : best }
    }

    /// The open room a ready-made name goes back to, rather than a second one of that name.
    static func reuse(_ name: String, _ channels: [Channel], _ info: ServerInfo) -> Channel? {
        channels.first { $0.isVoice && $0.closed != true && !$0.isAway(info) && $0.name.lowercased() == name.lowercased() }
    }

    /// « Anna, Theo and Zoe ».
    static func list(_ names: [String], _ and: String) -> String {
        guard let last = names.last, names.count > 1 else { return names.first ?? "" }
        return "\(names.dropLast().joined(separator: ", ")) \(and) \(last)"
    }
}
