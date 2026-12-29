import Foundation

/// A room or a category being made, as its window holds it.
struct RoomDraft: Equatable {
    enum Kind: String, CaseIterable { case text, voice, category }

    var kind: Kind = .text
    var name = ""
    var topic = ""
    /// The category the room goes in. nil for none.
    var category: String?
    var closed = false

    var cleanName: String { ServerText.oneLine(name, ServerText.nameMax) }
    var cleanTopic: String { ServerText.oneLine(topic, ServerText.topicMax) }

    /// What is sent: the category chosen may have gone while one was writing.
    func among(_ categories: [Category]) -> RoomDraft {
        var draft = self
        if let category, !categories.contains(where: { $0.id == category }) { draft.category = nil }
        return draft
    }

    /// The room once the server shows it.
    func made(in rooms: [Channel], before: Set<String>) -> Channel? {
        rooms.first { $0.kind == kind.rawValue && $0.name == cleanName && !before.contains($0.id) }
    }
}

extension AppModel {
    /// Makes the room or the category. nil once the server shows it, or why it did not.
    func create(_ asked: RoomDraft) async -> String? {
        let draft = asked.among(categories)
        guard draft.kind != .category else {
            return await changeServer(.newCategory(draft.cleanName, before: Set(categories.map(\.id))))
        }
        let base = activeServerURL
        let before = Set(channels.map(\.id))
        if let why = await changeServer(.newRoom(draft, before: before)) { return why }
        // The server takes the subject of a room that exists alone.
        guard !draft.cleanTopic.isEmpty, base == activeServerURL, let room = draft.made(in: channels, before: before) else { return nil }
        if let why = await changeServer(.topic(id: room.id, draft.cleanTopic)) { showToast(why) }
        return nil
    }
}
