import Foundation

/// A private conversation, or a group, with something unread.
struct HomeChat: Identifiable, Equatable {
    let id: String, title: String, avatar: String?, color: String?, isGroup: Bool, unread: Int, lastAt: Int64
}

extension CatchupChannelItem {
    /// The picture of the last message, and the face of the webhook that wrote it.
    func picture(base: String) -> URL? { Self.known(lastMediaUrl, base: base) }
    func hookFace(base: String) -> URL? { Self.known(lastAuthorAvatar, base: base) }

    /// A file of the server at `base` or of Rooftop, or a GIF the chat shows too. The home opens by itself: any other site
    /// would learn who looks, and when.
    private static func known(_ url: String?, base: String) -> URL? {
        let said = (url ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        func fits(_ text: String, _ pattern: String) -> Bool { text.range(of: "^\(pattern)$", options: .regularExpression) != nil }
        let files = base.trimmingCharacters(in: CharacterSet(charactersIn: "/")) + "/files/"
        let own = said.hasPrefix(files) ? String(said.dropFirst(files.count)) : said
        if fits(own, "[a-zA-Z0-9_-]+") { return RooftopConfig.fileURL(fileID: own, serverBase: base, isHome: false) }
        if fits(said, #"https://([a-z0-9-]+\.)*rooftop\.gg/(home/)?files/[a-zA-Z0-9_-]+"#) { return URL(string: said) }
        return MessageLinks.gif(in: said)
    }
}

/// What the home shows, in this order. Android has the same (HomeFeed.kt), and both run home-feed.cases.json.
struct HomeFeed {
    /// Friends talking in a room: one tap joins them.
    let voice: [Person]
    /// The others who are there, then those who are not.
    let online: [Person]
    let offline: [Person]
    let live: [CatchupChannelItem]
    let chats: [HomeChat]
    let allRooms: [CatchupChannelItem]
    let rooms: [CatchupChannelItem]
    /// Conversations and rooms with something unread.
    let missed: Int

    /// As many rooms as on the desktop.
    private static let roomsShown = 20

    init(friends: [Person], groups: [GroupChat], items: [CatchupChannelItem]) {
        func missed(_ room: CatchupChannelItem) -> Bool { room.unread > 0 || room.mentions > 0 }
        func hasPreview(_ room: CatchupChannelItem) -> Bool {
            !(room.lastSnippet ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                || !(room.lastMediaKind ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                || !(room.lastMediaUrl ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        }
        let people = friends.filter { $0.official != true && $0.id != RooftopConfig.supportBotID }
            .sorted { $0.homeName.lowercased() < $1.homeName.lowercased() }
        let around = people.filter { $0.effectiveStatus != "offline" }
        voice = around.filter(\.isInRoom)
        online = around.filter { !$0.isInRoom }
        offline = people.filter { $0.effectiveStatus == "offline" }
        live = items.filter { $0.liveCount > 0 }
        let unread = friends.filter { $0.unread > 0 }.map {
            HomeChat(id: $0.id, title: $0.homeName, avatar: $0.avatar, color: $0.color, isGroup: false, unread: $0.unread, lastAt: $0.lastAt)
        } + groups.filter { $0.unread > 0 }.map {
            HomeChat(id: $0.id, title: $0.displayTitle, avatar: $0.icon, color: nil, isGroup: true, unread: $0.unread, lastAt: $0.lastAt)
        }
        chats = unread.sorted { ($0.lastAt, $0.id) > ($1.lastAt, $1.id) }
        // The server sorts them: named, unread, then what was said last. Keep full list so server filtering never hides ranked-below-20 servers.
        allRooms = items.filter { missed($0) || hasPreview($0) }
        rooms = Array(allRooms.prefix(Self.roomsShown))
        self.missed = unread.count + items.filter(missed).count
    }

    private static func normalizedHiddenSet(_ hiddenServers: Set<String>) -> Set<String> {
        Set(hiddenServers.map { $0.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() }.filter { !$0.isEmpty })
    }

    /// Filter rooms first, then cap to 20 (matching Web/Desktop `filter_catchup_items`).
    /// Excluded servers are hidden only in the combined "All" view (`serverSlug == nil`);
    /// picking a server directly always shows its activity.
    func filteredRooms(serverSlug: String?, unreadOnly: Bool, hiddenServers: Set<String> = []) -> [CatchupChannelItem] {
        let hidden = Self.normalizedHiddenSet(hiddenServers)
        let filtered = allRooms.filter { item in
            if let slug = serverSlug, !slug.isEmpty {
                if item.serverSlug != slug { return false }
            } else if !hidden.isEmpty && hidden.contains(item.serverSlug.lowercased()) {
                return false
            }
            if unreadOnly && item.unread <= 0 && item.mentions <= 0 { return false }
            return true
        }
        return Array(filtered.prefix(Self.roomsShown))
    }

    /// Unread count scoped to the selected server filter (or global chats + visible rooms in "All").
    func missedCount(serverSlug: String?, hiddenServers: Set<String> = []) -> Int {
        if let slug = serverSlug, !slug.isEmpty {
            return allRooms.filter { $0.serverSlug == slug && ($0.unread > 0 || $0.mentions > 0) }.count
        }
        let hidden = Self.normalizedHiddenSet(hiddenServers)
        if hidden.isEmpty { return missed }
        return chats.count + allRooms.filter {
            !hidden.contains($0.serverSlug.lowercased()) && ($0.unread > 0 || $0.mentions > 0)
        }.count
    }

    /// Count of currently available servers that are excluded from the combined "All" catch-up view.
    static func activeHiddenCount(servers: [CatchupServerSummary], hiddenServers: Set<String>) -> Int {
        let hidden = normalizedHiddenSet(hiddenServers)
        guard !hidden.isEmpty else { return 0 }
        return servers.filter { hidden.contains($0.slug.lowercased()) }.count
    }

    /// Unique servers present across catch-up summaries and rooms for the horizontal server filter strip.
    static func serverFilters(servers: [CatchupServerSummary], items: [CatchupChannelItem]) -> [CatchupServerSummary] {
        var seen = Set<String>()
        var out: [CatchupServerSummary] = []
        for s in servers where !s.slug.isEmpty && seen.insert(s.slug).inserted {
            out.append(s)
        }
        for item in items where !item.serverSlug.isEmpty && seen.insert(item.serverSlug).inserted {
            let slug = item.serverSlug
            let same = items.filter { $0.serverSlug == slug }
            out.append(CatchupServerSummary(
                slug: slug,
                name: item.serverName.isEmpty ? slug : item.serverName,
                icon: item.serverIcon,
                unread: same.reduce(0) { $0 + $1.unread },
                mentions: same.reduce(0) { $0 + $1.mentions },
                liveCount: same.reduce(0) { $0 + $1.liveCount }
            ))
        }
        return out
    }
}

extension Person {
    /// The name they chose to show, else the one of their account.
    var homeName: String { displayName?.isEmpty == false ? displayName! : name }

    var isInRoom: Bool { whereInfo?.room?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false }
}

extension HomeFeed {
    /// The server that answers at `base`, by its slug; nil for one Rooftop does not host and that is not kept here.
    static func slug(at base: String, frontURL: String, spaces: [SpaceEntry], kept: [SavedCustomServer]) -> String? {
        func bare(_ url: String) -> String { url.trimmingCharacters(in: CharacterSet(charactersIn: "/ ")).lowercased() }
        let url = bare(base)
        if let own = kept.first(where: { bare($0.url) == url }) { return own.slug }
        if let space = spaces.first(where: { bare($0.baseURL(frontURL: frontURL)) == url }) { return space.slug }
        guard let slug = URL(string: url)?.host?.split(separator: ".").first.map(String.init),
              bare(RooftopConfig.spaceBaseURL(slug: slug, frontURL: frontURL)) == url else { return nil }
        return slug
    }
}
