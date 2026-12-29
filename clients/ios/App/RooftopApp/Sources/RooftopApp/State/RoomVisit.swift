import Foundation

/// The room a link leads to, until it shows (`src/app/joining.ts`). `key` opens it when it is locked: it is only ever sent to
/// `serverURL`, the server the link names.
struct RoomVisit: Equatable {
    let serverURL: String
    let room: String
    var key: String?

    enum Step: Equatable {
        case open(Channel)
        case unlock(key: String)
        case gone
    }

    /// What to do once its server told its rooms: a room one does not see is asked for with its key.
    func next(_ channels: [Channel]) -> Step {
        if let seen = channels.first(where: { $0.id == room || $0.textId == room }) { return .open(seen) }
        return key.map { .unlock(key: $0) } ?? .gone
    }

    /// Whether `code` is the server's no to this key: it names no room.
    func refused(by code: String) -> Bool { key != nil && ["private_room", "banned_room", "no_guests", "bad"].contains(code) }

    static func unlockMessage(room: String, key: String) -> [String: Any] { ["t": "room_unlock", "channel": room, "key": key] }
}

extension [Channel] {
    /// The voice room `id` when it has no conversation of its own: the server refuses its history. It is looked at, and only
    /// a tap on « Join » enters it (`src/app/chat/conversations.ts` `goToRoom`).
    func onlyToJoin(_ id: String) -> Channel? { first { $0.id == id && $0.isVoice && ($0.textId ?? "").isEmpty } }
}
