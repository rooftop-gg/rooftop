import Foundation

/// A voice room to enter once its server answers. Late, or after the call changed, the microphone would come by surprise.
struct VoiceWait: Equatable {
    static let patience: TimeInterval = 20

    let serverURL: String
    /// When the call of that moment began, if one was on.
    let during: Date?
    var at = Date()

    func enters(_ url: String, during call: Date?, now: Date = Date()) -> Bool {
        url == serverURL && call == during && (0..<Self.patience).contains(now.timeIntervalSince(at))
    }

    /// Whether our microphone is off once a moderator, or the time spent away, took us from `current` to `next`: our own mute
    /// is kept. nil when we are already there: nothing changes.
    static func mutedOnMove(from current: String, to next: String, afk: Bool, startsMuted: Bool, muted: Bool) -> Bool? {
        current == next ? nil : afk || startsMuted || muted
    }

    /// Whether the microphone starts off in `room` (« mute on join »): yes when the room is not known.
    static func startsMuted(_ room: String, _ channels: [Channel]) -> Bool {
        channels.first { $0.id == room }.map { $0.muteOnJoin == true } ?? true
    }
}
