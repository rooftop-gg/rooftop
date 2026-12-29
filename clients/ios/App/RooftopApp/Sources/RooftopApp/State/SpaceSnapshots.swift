import Foundation

/// What a server showed when one left it. Coming back shows it at once, and its connection brings it up to date behind:
/// going from one server to another never empties the screen.
struct SpaceSnapshot: Codable, Equatable, Sendable {
    static let maxCachedMembers = 500

    let me: String
    let info: ServerInfo
    let invite: String?
    let channels: [Channel]
    let categories: [Category]
    let members: [Member]
    let roles: [Role]
    let reads: [String: ChannelRead]
    let pins: [String: Set<Int64>]
    var emojis: [CustomEmoji] = []

    init(
        me: String,
        info: ServerInfo,
        invite: String?,
        channels: [Channel],
        categories: [Category],
        members: [Member],
        roles: [Role],
        reads: [String: ChannelRead],
        pins: [String: Set<Int64>],
        emojis: [CustomEmoji] = []
    ) {
        self.me = me
        self.info = info
        self.invite = invite
        self.channels = channels
        self.categories = categories
        self.members = members
        self.roles = roles
        self.reads = reads
        self.pins = pins
        self.emojis = emojis
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        me = (try? c.decode(String.self, forKey: .me)) ?? ""
        info = (try? c.decode(ServerInfo.self, forKey: .info)) ?? ServerInfo()
        invite = try? c.decodeIfPresent(String.self, forKey: .invite)
        channels = (try? c.decode([Channel].self, forKey: .channels)) ?? []
        categories = (try? c.decode([Category].self, forKey: .categories)) ?? []
        members = (try? c.decode([Member].self, forKey: .members)) ?? []
        roles = (try? c.decode([Role].self, forKey: .roles)) ?? []
        reads = (try? c.decode([String: ChannelRead].self, forKey: .reads)) ?? [:]
        pins = (try? c.decode([String: Set<Int64>].self, forKey: .pins)) ?? [:]
        emojis = (try? c.decode([CustomEmoji].self, forKey: .emojis)) ?? []
    }

    /// Caps the member list for disk persistence, prioritizing self, recent message authors, and online members.
    func boundedForDisk(prioritizedMemberIDs: Set<String> = [], limit: Int = SpaceSnapshot.maxCachedMembers) -> SpaceSnapshot {
        guard limit > 0, members.count > limit else { return self }
        var kept: [Member] = []
        kept.reserveCapacity(limit)
        var seen = Set<String>()
        if !me.isEmpty, let selfMember = members.first(where: { $0.id == me }) {
            kept.append(selfMember)
            seen.insert(selfMember.id)
        }
        for member in members where kept.count < limit {
            if prioritizedMemberIDs.contains(member.id), seen.insert(member.id).inserted {
                kept.append(member)
            }
        }
        for member in members where kept.count < limit {
            if member.online, seen.insert(member.id).inserted {
                kept.append(member)
            }
        }
        for member in members where kept.count < limit {
            if seen.insert(member.id).inserted {
                kept.append(member)
            }
        }
        return SpaceSnapshot(
            me: me,
            info: info,
            invite: invite,
            channels: channels,
            categories: categories,
            members: kept,
            roles: roles,
            reads: reads,
            pins: pins,
            emojis: emojis
        )
    }
}

/// The last servers seen, by address, for as long as the app runs.
struct SpaceSnapshots {
    static let most = 12
    private var kept: [(url: String, shot: SpaceSnapshot)] = []

    private static func normalize(_ url: String) -> String {
        url.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
    }

    mutating func keep(_ shot: SpaceSnapshot, for url: String) {
        let key = Self.normalize(url)
        kept.removeAll { $0.url == key }
        kept.append((key, shot))
        if kept.count > Self.most { kept.removeFirst(kept.count - Self.most) }
    }

    mutating func forget(_ url: String) {
        let key = Self.normalize(url)
        kept.removeAll { $0.url == key }
    }

    mutating func clear() { kept = [] }

    subscript(_ url: String) -> SpaceSnapshot? {
        let key = Self.normalize(url)
        return kept.last { $0.url == key }?.shot
    }
}

/// Who is writing. Each keystroke said puts the end back: without it, the line left and came back while one kept writing.
struct Typists {
    static let lasts: TimeInterval = 5
    private var until: [String: [(name: String, at: Date)]] = [:]

    mutating func heard(_ name: String, in target: String, now: Date = Date()) {
        var list = until[target] ?? []
        if let known = list.firstIndex(where: { $0.name == name }) {
            list[known].at = now + Self.lasts
        } else {
            list.append((name, now + Self.lasts))
        }
        until[target] = list
    }

    /// Their message came: they are no longer writing it.
    mutating func sent(_ name: String, in target: String) { until[target]?.removeAll { $0.name == name } }

    mutating func names(now: Date = Date()) -> [String: [String]] {
        until = until.mapValues { $0.filter { $0.at > now } }.filter { !$0.value.isEmpty }
        return until.mapValues { $0.map(\.name) }
    }
}
