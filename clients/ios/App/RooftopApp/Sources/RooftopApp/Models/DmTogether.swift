import Foundation

/// The friends and the servers one has in common with someone, as the account server tells them (`shared/home.ts`).
public struct Mutuals: Codable, Equatable, Sendable {
    public struct Friend: Codable, Equatable, Identifiable, Sendable {
        public let id: String
        let name: String
        var avatar: String?
    }

    public struct Server: Codable, Equatable, Identifiable, Sendable {
        let address: String
        let name: String
        var icon: String?
        public var id: String { address }

        /// As the list of the servers draws it. Its address says which one it is, never its name.
        func entry(frontURL: String) -> SpaceEntry {
            SpaceEntry(slug: DmTogether.slug(at: address, spaces: [], own: [], frontURL: frontURL) ?? "", name: name, icon: icon, customURL: address)
        }
    }

    var friends: [Friend] = []
    var servers: [Server] = []
    var profileBanner: String?
}

/// What one writes for oneself about a friend: on this phone only, never sent (`src/app/friends/friend-notes.ts`).
enum FriendNote {
    static let max = 200

    /// Trimmed, and an empty one is no note.
    static func set(_ words: String, for id: String, in notes: [String: String]) -> [String: String] {
        let clean = String(words.trimmingCharacters(in: .whitespacesAndNewlines).prefix(max))
        var out = notes
        out[id] = clean.isEmpty ? nil : clean
        return out
    }
}

/// The notes, in a folder that iCloud and the computer's backups leave out: the preferences of the app are always in them.
struct FriendNoteFile {
    let folder: URL
    private var file: URL { folder.appendingPathComponent("notes.json") }

    static var onThisPhone: FriendNoteFile {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first ?? FileManager.default.temporaryDirectory
        return FriendNoteFile(folder: base.appendingPathComponent("rooftop-notes", isDirectory: true))
    }

    func read() -> [String: String] {
        (try? Data(contentsOf: file)).flatMap { try? JSONDecoder().decode([String: String].self, from: $0) } ?? [:]
    }

    func write(_ notes: [String: String]) {
        guard !notes.isEmpty else {
            try? FileManager.default.removeItem(at: folder)
            return
        }
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        var folder = folder
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        // Not written at all rather than written where a backup takes it.
        guard (try? folder.setResourceValues(values)) != nil, let data = try? JSONEncoder().encode(notes) else { return }
        try? data.write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }
}

/// Where the two of a conversation can meet (`src/app/chat/dm-info.ts`).
enum DmTogether {
    /// The room a friend is in, that one may walk into: not the one we already are in.
    static func roomToJoin(_ friend: Person, voiceRoom: String?) -> WhereInfo? {
        guard friend.online, let there = friend.whereInfo, let room = there.roomId, !room.isEmpty, room != voiceRoom else { return nil }
        return there
    }

    /// The rooms of the server on screen a friend can be asked into. Not the away room, nor the text of a voice room.
    static func rooms(_ channels: [Channel], _ info: ServerInfo) -> [Channel] {
        let texts = Set(channels.compactMap(\.textId))
        return channels.filter { ($0.isVoice || !texts.contains($0.id)) && !$0.isAway(info) }.sorted { $0.position < $1.position }
    }

    /// What is written in the conversation. `line`: « Viens dans {0}, sur {1} : ».
    static func invite(_ line: String, to room: Channel, of server: String, link: String) -> String {
        line.replacingOccurrences(of: "{0}", with: room.name.trimmingCharacters(in: .whitespaces))
            .replacingOccurrences(of: "{1}", with: server.isEmpty ? "Rooftop" : server) + " " + room.link(link)
    }

    /// The server that answers at `address`, nil when it is neither known here nor one of Rooftop's: its name must never be
    /// taken for another's.
    static func slug(at address: String, spaces: [SpaceEntry], own: [(url: String, slug: String)], frontURL: String) -> String? {
        func plain(_ url: String) -> String {
            url.trimmingCharacters(in: .whitespacesAndNewlines).trimmingCharacters(in: CharacterSet(charactersIn: "/")).lowercased()
        }
        let asked = plain(address)
        guard !asked.isEmpty else { return nil }
        if let mine = own.first(where: { plain($0.url) == asked }) { return mine.slug }
        if let known = spaces.first(where: { plain($0.baseURL(frontURL: frontURL)) == asked || $0.slug.lowercased() == asked }) { return known.slug }
        guard asked.contains("://") else { return asked.contains(".") || asked.contains("/") ? nil : asked }
        guard let slug = RooftopConfig.spaceSlug(from: asked, frontURL: frontURL),
              plain(RooftopConfig.spaceBaseURL(slug: slug, frontURL: frontURL)) == asked else { return nil }
        return slug
    }
}
