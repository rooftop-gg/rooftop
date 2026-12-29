import Foundation

/// What the guide of the Lobby offers, and what each choice is counted as (`server/counts/steps.ts`).
enum LobbyCard: String, CaseIterable, Identifiable {
    case profile
    case room = "create_room"
    case feedback

    var id: String { rawValue }

    /// Only who may make a room is offered to, as in the list of rooms.
    static func offered(mayMakeRooms: Bool) -> [LobbyCard] { allCases.filter { $0 != .room || mayMakeRooms } }
}

extension Channel {
    /// The voice room everyone comes in by, as the web tells it (`isUniversalLobbyRoom`, `src/app/core.ts`): not someone's
    /// own, nor a text room of that name.
    var isLobby: Bool {
        isVoice && (owner ?? "").isEmpty && name.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == "lobby"
    }
}

extension AppModel {
    /// Whether a conversation, or a call, is that of the Lobby of the server on screen.
    func isLobby(_ conversation: String, on serverURL: String?) -> Bool {
        guard let serverURL else { return false }
        let slash = CharacterSet(charactersIn: "/")
        return serverURL.trimmingCharacters(in: slash) == activeServerURL.trimmingCharacters(in: slash) && room(of: conversation)?.isLobby == true
    }
}
