import Foundation

/// One change asked of a group: the message it sends, and how one knows it was made.
enum GroupChange: Equatable {
    case leave
    case kick(String)
    case transfer(String)
    case rename(String)
    case add([String])

    func message(_ id: String) -> [String: Any] {
        switch self {
        case .leave: return ["t": "leavegroup", "group": id]
        case .kick(let who): return ["t": "kickgroup", "group": id, "who": who]
        case .transfer(let who): return ["t": "transfergroup", "group": id, "to": who]
        case .rename(let name): return ["t": "namegroup", "group": id, "name": name]
        case .add(let friends): return ["t": "group", "with": id, "add": friends]
        }
    }

    /// nil: one is no longer in it.
    func made(in group: GroupChat?) -> Bool {
        guard let group else { return self == .leave }
        switch self {
        case .leave: return false
        case .kick(let who): return !group.people.contains { $0.id == who }
        case .transfer(let who): return group.owner == who
        case .rename(let name): return group.name == name
        case .add(let friends): return friends.allSatisfy { id in group.people.contains { $0.id == id } }
        }
    }
}

/// What a conversation holds: its last pictures, files and links, the newest first (`shared/dm-ui.ts` `collectDmSharedItems`).
struct SharedItems: Equatable {
    struct Link: Equatable, Identifiable {
        let url: URL
        let host: String
        var id: String { url.absoluteString }
    }

    static let mostImages = 12, mostFiles = 8, mostLinks = 8

    var images: [FileRef] = []
    var files: [FileRef] = []
    var links: [Link] = []
    var isEmpty: Bool { images.isEmpty && files.isEmpty && links.isEmpty }

    init(_ messages: [ChatItem]) {
        var seen = Set<String>()
        for message in messages.reversed() where !message.isSystem && !message.isCall {
            for file in message.files.reversed() {
                if file.isImage {
                    if images.count < Self.mostImages, seen.insert(file.id).inserted { images.append(file) }
                } else if files.count < Self.mostFiles {
                    files.append(file)
                }
            }
            if let gif = MessageLinks.gif(in: message.text) {
                if images.count < Self.mostImages, seen.insert(gif.absoluteString).inserted {
                    images.append(FileRef(id: gif.absoluteString, type: "image/gif", name: gif.lastPathComponent))
                }
            } else {
                for found in MessageLinks.find(in: message.text) where links.count < Self.mostLinks {
                    guard !MessageLinks.hasItsOwnCard(found.url), seen.insert(found.url.absoluteString).inserted else { continue }
                    let host = (found.url.host ?? found.url.absoluteString).lowercased()
                    links.append(Link(url: found.url, host: host.hasPrefix("www.") ? String(host.dropFirst(4)) : host))
                }
            }
        }
    }
}

extension AppModel {
    /// Rooftop's own conversation is there from the first minute: it is nobody's friend.
    var hasSomeoneToWriteTo: Bool {
        !groups.isEmpty || friends.contains { $0.official != true && $0.id != RooftopConfig.supportBotID }
    }
}
