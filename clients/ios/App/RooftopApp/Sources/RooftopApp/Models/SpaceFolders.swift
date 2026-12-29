import Foundation

// Folders of servers and the order of the servers. The rules are those of shared/space-folders.ts, and the tests run
// the same cases (space-folders.cases.json). A folder shows where the first of its servers is in the order.

/// `name` is "" when nobody named it, `color` is `#RRGGBB` or "" for the plain one.
public struct SpaceFolder: Codable, Identifiable, Equatable, Sendable {
    public let id: String
    public var name: String
    public var color: String
    public var slugs: [String]

    public init(id: String, name: String = "", color: String = "", slugs: [String]) {
        self.id = id
        self.name = name
        self.color = color
        self.slugs = slugs
    }
}

/// One place of the servers list: a server, or a folder with its servers in order.
public enum SpaceRailItem: Equatable, Identifiable, Sendable {
    case server(String)
    case folder(SpaceFolder)

    public var id: String {
        switch self {
        case .server(let slug): return "server:\(slug)"
        case .folder(let folder): return "folder:\(folder.id)"
        }
    }

    public var slugs: [String] {
        switch self {
        case .server(let slug): return [slug]
        case .folder(let folder): return folder.slugs
        }
    }

    public var folder: SpaceFolder? {
        if case .folder(let folder) = self { return folder }
        return nil
    }

    public var ref: SpaceRef {
        switch self {
        case .server(let slug): return .server(slug)
        case .folder(let folder): return .folder(folder.id)
        }
    }
}

/// The folder whose settings are open. `unsaid`: just made here, and the account has not said it back yet.
struct OpenFolderSettings: Identifiable, Equatable {
    let folder: SpaceFolder
    var unsaid = false

    var id: String { folder.id }

    /// Once the kept list is `folders`. Nil: the folder was undone elsewhere, its settings go with it. A list without a
    /// folder not said back yet was sent before the account had it.
    func after(folders: [SpaceFolder], changed: Bool) -> OpenFolderSettings? {
        guard folders.contains(where: { $0.id == folder.id }) else { return unsaid ? self : nil }
        return changed ? self : OpenFolderSettings(folder: folder)
    }
}

/// What is moved, or what it is moved by.
public enum SpaceRef: Equatable, Sendable {
    case server(String)
    case folder(String)
}

public enum SpaceDrop: String, Sendable {
    case before
    case after
    case into
}

/// The account's order and folders as the server sends them, `at` its clock.
public struct SpaceLayout: Equatable, Sendable {
    public let order: [String]
    public let folders: [SpaceFolder]
    public let at: Int64

    public init(order: [String], folders: [SpaceFolder], at: Int64) {
        self.order = order
        self.folders = folders
        self.at = at
    }

    /// Nil when the server sent none: an older one.
    public init?(json raw: Any?) {
        guard let obj = raw as? [String: Any], let at = (obj["at"] as? NSNumber)?.int64Value else { return nil }
        self.init(order: SpaceFolders.texts(obj["order"]), folders: SpaceFolders.read(obj["folders"]), at: at)
    }
}

/// What a server shows now. `mine`: one is in voice there; `live`: how many are, oneself included.
public struct SpaceShows: Equatable, Sendable {
    public var name: String
    public var mentions: Int = 0
    public var unread: Bool = false
    public var mine: Bool = false
    public var live: Int = 0
}

/// What a closed folder shows for its servers together.
public struct SpaceFolderShows: Equatable, Sendable {
    public enum Voice: Equatable, Sendable {
        case none
        case mine
        case others
    }

    public let title: String
    public let mentions: Int
    public let unread: Bool
    public let voice: Voice
}

public enum SpaceFolders {
    public static let nameMax = 32
    private static let namesCut = 64

    /// A name cut at its longest, counted as the web does (UTF-16), never in the middle of an emoji.
    public static func cutName(_ raw: String) -> String {
        var name = String(raw.prefix(nameMax))
        while name.utf16.count > nameMax { name.removeLast() }
        return name
    }

    static func texts(_ raw: Any?) -> [String] {
        (raw as? [Any] ?? []).compactMap { $0 as? String }.filter { !$0.isEmpty }
    }

    private static func isColor(_ raw: String) -> Bool {
        raw.utf8.count == 7 && raw.hasPrefix("#") && raw.dropFirst().allSatisfy { $0.isASCII && $0.isHexDigit }
    }

    /// Folders as they came, without what is not a folder.
    public static func read(_ raw: Any?) -> [SpaceFolder] {
        (raw as? [Any] ?? []).compactMap { one -> SpaceFolder? in
            guard let obj = one as? [String: Any],
                  let id = obj["id"] as? String, !id.isEmpty,
                  obj["slugs"] is [Any] else { return nil }
            let name = (obj["name"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            let color = obj["color"] as? String ?? ""
            return SpaceFolder(id: id, name: cutName(name), color: isColor(color) ? color : "", slugs: texts(obj["slugs"]))
        }
    }

    /// The list: the servers one has now, in the kept order and folders. A server just joined comes last, in no folder.
    public static func rail(slugs: [String], order: [String], folders: [SpaceFolder]) -> [SpaceRailItem] {
        let mine = Set(slugs.filter { !$0.isEmpty })
        var folderOf: [String: SpaceFolder] = [:]
        var ids = Set<String>()
        for folder in folders where ids.insert(folder.id).inserted {
            for slug in folder.slugs where folderOf[slug] == nil { folderOf[slug] = folder }
        }
        var items: [SpaceRailItem] = []
        var placed = Set<String>()
        var shown: [String: Int] = [:]
        for slug in order + slugs where mine.contains(slug) && placed.insert(slug).inserted {
            guard let folder = folderOf[slug] else {
                items.append(.server(slug))
                continue
            }
            if let at = shown[folder.id], var here = items[at].folder {
                here.slugs.append(slug)
                items[at] = .folder(here)
            } else {
                shown[folder.id] = items.count
                items.append(.folder(SpaceFolder(id: folder.id, name: folder.name, color: folder.color, slugs: [slug])))
            }
        }
        return items
    }

    /// The list as it was changed on screen, with the servers and folders this phone knows and does not show now (a list
    /// not all there yet, a server away): each stays in its folder, or under what it was under. Only shown ones move.
    public static func keepHidden(_ items: [SpaceRailItem], order: [String], folders: [SpaceFolder]) -> [SpaceRailItem] {
        let shown = Set(items.flatMap(\.slugs))
        let known = order + folders.flatMap(\.slugs)
        var out = items
        var next = 0
        for one in rail(slugs: known, order: order, folders: folders) {
            let slugs = one.slugs
            let hidden = slugs.filter { !shown.contains($0) }
            var still: Int?
            if let id = one.folder?.id { still = out.firstIndex { $0.folder?.id == id } }
            if let place = still ?? out.firstIndex(where: { item in item.slugs.contains { slugs.contains($0) } }) {
                next = place + 1
            }
            if let still, var folder = out[still].folder {
                var at = 0
                for slug in slugs {
                    if let here = folder.slugs.firstIndex(of: slug) {
                        at = here + 1
                    } else if !shown.contains(slug) {
                        folder.slugs.insert(slug, at: at)
                        at += 1
                    }
                }
                out[still] = .folder(folder)
            } else if !hidden.isEmpty {
                // A folder of hidden servers alone stays one; one undone on screen is undone for them too.
                let kept: [SpaceRailItem] = hidden.count == slugs.count ? [one] : hidden.map { SpaceRailItem.server($0) }
                out.insert(contentsOf: kept, at: next)
                next += kept.count
            }
        }
        return out
    }

    public static func holder(of slug: String, in items: [SpaceRailItem]) -> SpaceFolder? {
        items.compactMap(\.folder).first { $0.slugs.contains(slug) }
    }

    private static func place(of ref: SpaceRef, in items: [SpaceRailItem]) -> Int? {
        items.firstIndex { $0.ref == ref }
    }

    /// A folder goes with its last server, not before. Nil when nothing changed.
    private static func settled(_ next: [SpaceRailItem], from items: [SpaceRailItem]) -> [SpaceRailItem]? {
        let done = next.filter { !$0.slugs.isEmpty }
        return done == items ? nil : done
    }

    /// The list after `dragged` is put before, after or into `target` (nil: at the very end, in no folder). A server into
    /// a server makes the folder `newID`. A folder never goes into another: by a server of one, it goes beside that folder.
    /// Nil when nothing changes.
    public static func move(_ items: [SpaceRailItem], _ dragged: SpaceRef, _ drop: SpaceDrop, _ target: SpaceRef?, newID: String = "") -> [SpaceRailItem]? {
        var next = items
        let moving: SpaceRailItem
        switch dragged {
        case .folder:
            guard let from = place(of: dragged, in: next), target == nil || drop != .into else { return nil }
            moving = next.remove(at: from)
        case .server(let slug):
            if var left = holder(of: slug, in: next), let at = place(of: .folder(left.id), in: next) {
                left.slugs.removeAll { $0 == slug }
                next[at] = .folder(left)
            } else if let from = place(of: dragged, in: next) {
                next.remove(at: from)
            } else {
                return nil
            }
            moving = .server(slug)
        }

        guard let target else {
            next.append(moving)
            return settled(next, from: items)
        }
        var beside = target
        if case .server(let by) = target, var joined = holder(of: by, in: next) {
            beside = .folder(joined.id)
            if case .server(let slug) = moving, let at = place(of: beside, in: next), let found = joined.slugs.firstIndex(of: by) {
                joined.slugs.insert(slug, at: drop == .before ? found : found + 1)
                next[at] = .folder(joined)
                return settled(next, from: items)
            }
        }
        guard let at = place(of: beside, in: next) else { return nil }
        guard drop == .into, case .server(let slug) = moving else {
            next.insert(moving, at: drop == .before ? at : at + 1)
            return settled(next, from: items)
        }
        switch next[at] {
        case .server(let on):
            next[at] = .folder(SpaceFolder(id: newID, slugs: [on, slug]))
        case .folder(var on):
            // Already in this folder: it keeps its place there.
            if holder(of: slug, in: items)?.id == on.id { return nil }
            on.slugs.append(slug)
            next[at] = .folder(on)
        }
        return settled(next, from: items)
    }

    /// A server out of its folder, right under it.
    public static func takeOut(_ slug: String, of items: [SpaceRailItem]) -> [SpaceRailItem]? {
        guard let folder = holder(of: slug, in: items) else { return nil }
        return move(items, .server(slug), .after, .folder(folder.id))
    }

    /// A server in a new folder, there where it is; right under its folder when it was in one with others.
    public static func newFolder(with slug: String, in items: [SpaceRailItem], newID: String) -> [SpaceRailItem]? {
        if holder(of: slug, in: items)?.slugs.count == 1 { return nil }
        var next = takeOut(slug, of: items) ?? items
        guard let at = place(of: .server(slug), in: next) else { return nil }
        next[at] = .folder(SpaceFolder(id: newID, slugs: [slug]))
        return next
    }

    /// The folder a change of the list made, nil when it made none.
    public static func made(from before: [SpaceRailItem], to after: [SpaceRailItem]) -> SpaceFolder? {
        after.compactMap(\.folder).first { place(of: .folder($0.id), in: before) == nil }
    }

    /// A folder's servers, each by itself again.
    public static func ungroup(_ id: String, in items: [SpaceRailItem]) -> [SpaceRailItem]? {
        guard let at = place(of: .folder(id), in: items) else { return nil }
        var next = items
        next.replaceSubrange(at...at, with: items[at].slugs.map { SpaceRailItem.server($0) })
        return next
    }

    /// One place up or down: a server within its folder when it is in one, else past the server or the whole folder beside it.
    public static func step(_ items: [SpaceRailItem], _ ref: SpaceRef, up: Bool) -> [SpaceRailItem]? {
        var line = items.map(\.ref)
        if case .server(let slug) = ref, let folder = holder(of: slug, in: items) {
            line = folder.slugs.map { SpaceRef.server($0) }
        }
        guard let from = line.firstIndex(of: ref) else { return nil }
        let to = up ? from - 1 : from + 1
        guard line.indices.contains(to) else { return nil }
        return move(items, ref, up ? .before : .after, line[to])
    }

    /// What a folder is called: its name, else its servers' names, cut when they are long.
    public static func title(name: String, servers: [String]) -> String {
        if !name.isEmpty { return name }
        let all = servers.joined(separator: ", ")
        guard all.unicodeScalars.count > namesCut else { return all }
        var cut = String(String.UnicodeScalarView(all.unicodeScalars.prefix(namesCut - 1)))
        while cut.last?.isWhitespace == true { cut.removeLast() }
        return cut + "…"
    }

    public static func shows(name: String, servers: [SpaceShows]) -> SpaceFolderShows {
        let voice: SpaceFolderShows.Voice
        if servers.contains(where: { $0.mine }) {
            voice = .mine
        } else if servers.contains(where: { $0.live > 0 }) {
            voice = .others
        } else {
            voice = .none
        }
        return SpaceFolderShows(
            title: title(name: name, servers: servers.map(\.name)),
            mentions: servers.reduce(0) { $0 + $1.mentions },
            unread: servers.contains { $0.unread || $0.mentions > 0 },
            voice: voice
        )
    }

    public enum Sync: String, Sendable {
        case take
        case keep
        case send
        case join
    }

    /// What to do with the account's list of time `at`: take it, keep one's own, send one's own, or join: take its order and
    /// send it back with one's own folders. `ownAt` and `changed`: what this phone holds. `welcome`: it came with the
    /// connection. `ordered`: it has an order, which an app without folders may have saved. `order`, `folders`: this phone has some.
    public static func sync(ownAt: Int64, changed: Bool, at: Int64, ordered: Bool, welcome: Bool, order: Bool, folders: Bool) -> Sync {
        if !welcome { return at < ownAt ? .keep : .take }
        // The account never kept folders: the first device that has some gives its own.
        if at == 0 {
            if folders { return ordered ? .join : .send }
            if ordered { return .take }
            return order ? .send : .keep
        }
        // Changed while away: sent if nobody changed the account's meanwhile.
        return changed && at == ownAt ? .send : .take
    }
}
