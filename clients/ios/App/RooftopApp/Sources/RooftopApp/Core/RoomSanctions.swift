import Foundation

/// The voice rooms where a mod cut one's mic or sound. It holds, leaving and coming back included, until they lift it.
/// The server names them all again after each `welcome`.
struct RoomSanctions {
    struct VoiceRoom: Hashable {
        let serverURL: String
        let channel: String

        init(serverURL: String, channel: String) {
            self.serverURL = serverURL.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
            self.channel = channel
        }
    }

    private var muted: Set<VoiceRoom> = []
    private var deafened: Set<VoiceRoom> = []

    mutating func mute(_ on: Bool, in room: VoiceRoom) {
        if on { muted.insert(room) } else { muted.remove(room) }
    }

    mutating func deafen(_ on: Bool, in room: VoiceRoom) {
        if on { deafened.insert(room) } else { deafened.remove(room) }
    }

    func held(in room: VoiceRoom) -> (muted: Bool, deafened: Bool) {
        (muted.contains(room), deafened.contains(room))
    }

    /// A new connection to this server: one lifted while we were away is not said.
    mutating func forget(serverURL: String) {
        let server = VoiceRoom(serverURL: serverURL, channel: "").serverURL
        muted = muted.filter { $0.serverURL != server }
        deafened = deafened.filter { $0.serverURL != server }
    }
}
