import Foundation

/// The rules of the soundbox, the same as `shared/soundbox.ts`: Rooftop's sounds, one's own, how often, and when.
struct StarterSound: Equatable, Identifiable, Sendable {
    let id: String
    let emoji: String
    let fr: String
    let en: String
    let group: String
}

/// One of one's own sounds: its file on the front desk, its name and an emoji.
public struct OwnSound: Codable, Equatable, Sendable {
    public let file: String
    public let name: String
    public let emoji: String?
}

/// What plays: one of Rooftop's, or one of someone's own under the name it had when sent.
public enum PlayedSound: Equatable, Sendable {
    case box(String)
    case file(String, name: String)

    /// nil for a sound this app does not know, or that is none.
    init?(json: Any?) {
        guard let said = json as? [String: Any] else { return nil }
        if let id = said["box"] as? String, Soundbox.starter(id) != nil {
            self = .box(id)
        } else if let file = said["file"] as? String, Soundbox.isFile(file) {
            self = .file(file, name: String((said["name"] as? String ?? "").prefix(40)))
        } else {
            return nil
        }
    }

    var json: [String: Any] {
        switch self {
        case .box(let id): return ["box": id]
        case .file(let file, let name): return ["file": file, "name": name]
        }
    }

    /// How a favourite or the entrance sound is kept.
    var key: String {
        switch self {
        case .box(let id): return "box:\(id)"
        case .file(let file, _): return "file:\(file.lowercased())"
        }
    }
}

enum Soundbox {
    static let starters: [StarterSound] = [
        StarterSound(id: "airhorn", emoji: "📯", fr: "Klaxon", en: "Air horn", group: "rooftop"),
        StarterSound(id: "rimshot", emoji: "🥁", fr: "Ba dum tss", en: "Ba dum tss", group: "rooftop"),
        StarterSound(id: "applause", emoji: "👏", fr: "Bravo", en: "Applause", group: "rooftop"),
        StarterSound(id: "laugh", emoji: "😂", fr: "Rires", en: "Laughs", group: "rooftop"),
        StarterSound(id: "trombone", emoji: "🎺", fr: "Raté", en: "Sad trombone", group: "rooftop"),
        StarterSound(id: "boo", emoji: "👎", fr: "Hou", en: "Boo", group: "rooftop"),
        StarterSound(id: "crickets", emoji: "🦗", fr: "Grillons", en: "Crickets", group: "rooftop"),
        StarterSound(id: "levelup", emoji: "⬆️", fr: "Level up", en: "Level up", group: "rooftop"),
    ]

    static let ownMax = 24
    static let seconds = 5.0
    /// The most the file of a sound weighs, which the server holds to as well.
    static let bytesMax = 520_000
    static let nameMax = 24
    /// In UTF-16, as the server counts (`isEmoji` in `shared/protocol/text.ts`).
    static let emojiMax = 24
    static let favoritesMax = 24
    /// Between two sounds of one person in a call.
    static let every: TimeInterval = 0.5
    static let entranceEvery: TimeInterval = 10
    static let defaultVolume = 0.6

    static func starter(_ id: String) -> StarterSound? { starters.first { $0.id == id } }

    static func isFile(_ id: String) -> Bool {
        id.utf8.count == 32 && id.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
    }

    /// `box:<id>`, a starter's bare id, or `file:<32 hex>`; nil for anything else.
    static func key(_ raw: String?) -> String? {
        guard let raw = raw?.trimmingCharacters(in: .whitespacesAndNewlines) else { return nil }
        if raw.hasPrefix("file:") {
            let file = raw.dropFirst(5).lowercased()
            return isFile(file) ? "file:\(file)" : nil
        }
        let id = raw.hasPrefix("box:") ? String(raw.dropFirst(4)) : raw
        return starter(id) == nil ? nil : "box:\(id)"
    }

    /// The sound kept under a key, nil once it is gone.
    static func sound(_ raw: String?, own: [OwnSound]) -> PlayedSound? {
        guard let key = key(raw) else { return nil }
        if key.hasPrefix("box:") { return .box(String(key.dropFirst(4))) }
        return own.first { "file:\($0.file.lowercased())" == key }.map { .file($0.file, name: $0.name) }
    }

    static func favorites(_ raw: [String]) -> [String] {
        var seen = Set<String>()
        return Array(raw.compactMap(key).filter { seen.insert($0).inserted }.prefix(favoritesMax))
    }

    /// Past the most one keeps, the oldest makes room.
    static func toggled(_ list: [String], _ raw: String) -> [String] {
        let clean = favorites(list)
        guard let key = key(raw) else { return clean }
        return clean.contains(key) ? clean.filter { $0 != key } : Array((clean + [key]).suffix(favoritesMax))
    }

    static func mayAgain(last: Date?, now: Date, every: TimeInterval = every) -> Bool {
        last.map { now.timeIntervalSince($0) >= every } ?? true
    }

    /// What the room of the call lets one do. Unknown while another server is on screen: the server says it then.
    struct Room: Equatable {
        /// Not the away room, nor one whose microphones are locked.
        var talk = true
        var mutedOnJoin = false
        var pausedUntil: Date?
    }

    static func mayPlay(_ room: Room?, held: Bool, now: Date) -> Bool {
        guard !held, room?.talk != false else { return false }
        return room?.pausedUntil.map { $0 <= now } ?? true
    }

    /// One's entrance sound waits for no answer: a room this phone knows nothing of is come into quietly.
    static func mayEnter(_ room: Room?, held: Bool, now: Date) -> Bool {
        guard let room, !room.mutedOnJoin else { return false }
        return mayPlay(room, held: held, now: now)
    }

    /// The room of the call as last seen: another server may be on screen since.
    struct LastRoom {
        private var kept: (server: String, id: String, room: Room)?

        /// `now`: the room as it is on screen, nil when it is not.
        mutating func seen(server: String, id: String, now: Room?) -> Room? {
            if let now { kept = (server, id, now) }
            guard let kept, kept.server == server, kept.id == id else { return nil }
            return kept.room
        }
    }

    /// Whether someone is heard here: neither blocked, nor cut or turned down to nothing.
    static func hears(volume: Double, muted: Bool, blocked: Bool) -> Bool { !blocked && !muted && volume > 0.01 }

    /// The name of a new sound, from its file's.
    static func name(ofFile name: String) -> String {
        let bare = (name as NSString).deletingPathExtension
        let words = bare.split { $0 == "_" || $0 == "-" || $0.isWhitespace }.joined(separator: " ")
        return String(words.prefix(nameMax)).trimmingCharacters(in: .whitespaces)
    }

    /// The emojis of a sound, as many as the server takes, each whole. One of a server's own, `:name:`, is left as it is.
    static func emoji(_ raw: String) -> String {
        let said = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if said.hasPrefix(":"), said.hasSuffix(":") { return said }
        var kept = ""
        for one in said {
            guard kept.utf16.count + one.utf16.count <= emojiMax else { break }
            kept.append(one)
        }
        return kept.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    // MARK: How loud

    /// A file may hold samples that are no number, or infinite: silence.
    static func sound(_ sample: Float) -> Float { sample.isFinite ? sample : 0 }

    /// The gain that brings a sound to about -18 dB where it sounds, never past its peak: a very loud one does not hurt,
    /// a very soft one is heard. The same for everyone (`src/runtime/soundbox.ts`).
    static func gain(_ samples: [Float], within bounds: ClosedRange<Float> = 0.25...3) -> Float {
        var sum = 0.0, heard = 0.0, peak: Float = 0
        for sample in samples {
            let level = abs(sound(sample))
            peak = max(peak, level)
            if level >= 0.01 {
                sum += Double(level) * Double(level)
                heard += 1
            }
        }
        guard heard > 0, peak > 0 else { return 1 }
        let wanted = 0.125 / Float((sum / heard).squareRoot())
        return min(min(max(wanted, bounds.lowerBound), bounds.upperBound), 0.95 / peak)
    }

    /// `fade`: how many samples at the end go down to nothing.
    static func pcm(_ samples: [Float], gain: Float, fade: Int = 0) -> [Int16] {
        samples.enumerated().map { at, sample in
            let left = samples.count - at
            let end = left <= fade ? Float(left) / Float(fade) : 1
            return Int16((max(-1, min(1, sound(sample) * gain * end)) * 32_767).rounded())
        }
    }
}

/// The sounds being fetched: a few of the others' at a time, each once however many play it.
@MainActor
final class SoundLoads {
    struct TooLarge: Error {}

    static let atOnce = 4
    /// Past that, a sound answers nothing that is still being said.
    static let late: TimeInterval = 3
    private var going: [String: Task<Data, Error>] = [:]
    private let now: () -> TimeInterval

    init(now: @escaping () -> TimeInterval = { ProcessInfo.processInfo.systemUptime }) { self.now = now }

    /// nil when it is no longer worth playing: too many of the others' are on their way, or it came too late.
    /// `mine`: one's own is never turned away, the others hear it already.
    func load(_ key: String, mine: Bool, _ work: @escaping @Sendable () async throws -> Data) async throws -> Data? {
        let asked = now()
        if let same = going[key] { return inTime(try await same.value, asked) }
        guard mine || going.count < Self.atOnce else { return nil }
        let task = Task { try await work() }
        going[key] = task
        defer { going[key] = nil }
        return inTime(try await task.value, asked)
    }

    private func inTime(_ data: Data, _ asked: TimeInterval) -> Data? { now() - asked <= Self.late ? data : nil }

    /// What arrives, given up as soon as it is more than `max`, whatever its header said.
    nonisolated static func gathered<Bytes: AsyncSequence>(_ bytes: Bytes, max: Int) async throws -> Data where Bytes.Element == UInt8 {
        var data = Data()
        for try await byte in bytes {
            guard data.count < max else { throw TooLarge() }
            data.append(byte)
        }
        return data
    }
}
