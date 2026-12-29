import Foundation

/// How long a call has lasted, as every app says it (`shared/voice-timer.ts`).
enum VoiceTimer {
    /// `MM:SS`, then `H:MM:SS` from one hour on. A phone whose clock is behind the server's reads `00:00`, never less.
    static func text(since start: Date, now: Date) -> String {
        // A tick falls right on the second: a hair short of it still counts.
        let seconds = Int(max(0, now.timeIntervalSince(start)) + 0.01)
        let (hours, minutes, rest) = (seconds / 3600, seconds % 3600 / 60, seconds % 60)
        return hours > 0 ? String(format: "%d:%02d:%02d", hours, minutes, rest) : String(format: "%02d:%02d", minutes, rest)
    }
}

/// Since when the calls go on, as the servers say it: the rooms of each server, and the private calls.
struct VoiceStarts: Equatable {
    private var rooms: [String: [String: Int64]] = [:]
    private var calls: [String: Int64] = [:]

    /// A server tells all its rooms at once; one without a start is empty.
    mutating func heardRooms(of serverURL: String, _ starts: [String: Int64]) { rooms[serverURL] = starts }

    mutating func heardCall(_ id: String, _ start: Int64?) { calls[id] = start }

    /// Nil when the server did not say it: an older one, or a call not told yet.
    func start(isHome: Bool, serverURL: String, targetID: String) -> Date? {
        guard let ms = isHome ? calls[targetID] : rooms[serverURL]?[targetID], ms > 0 else { return nil }
        return Date(timeIntervalSince1970: Double(ms) / 1000)
    }
}
