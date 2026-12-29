import Foundation

/// A sound kept in a conversation is read and written as the server tells it. One this app does not know is no sound: its
/// message shows its words instead.
extension PlayedSound: Codable {
    private enum CodingKeys: String, CodingKey { case box, file, name }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        var said: [String: Any] = [:]
        for key in [CodingKeys.box, .file, .name] { said[key.rawValue] = try c.decodeIfPresent(String.self, forKey: key) }
        guard let sound = PlayedSound(json: said) else {
            throw DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath, debugDescription: "unknown sound"))
        }
        self = sound
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case .box(let id): try c.encode(id, forKey: .box)
        case .file(let file, let name):
            try c.encode(file, forKey: .file)
            try c.encode(name, forKey: .name)
        }
    }

    func named(french: Bool) -> String {
        switch self {
        case .box(let id): return Soundbox.starter(id).map { "\($0.emoji) \(french ? $0.fr : $0.en)" } ?? "🔊"
        case .file(_, let name): return "🔊 \(name)".trimmingCharacters(in: .whitespaces)
        }
    }
}

/// What a wizz or a sound says across the conversation, as on the web (`chat-lines.ts` `across`).
enum AcrossLine {
    /// Nil for written words. `t` gives the words of the app's language, from the French and the English.
    static func words(wizz: Bool, sound: PlayedSound?, author: String, mine: Bool, direct: Bool, french: Bool, _ t: (String, String) -> String) -> String? {
        if let sound {
            let named = sound.named(french: french)
            if mine { return t("Tu as joué le son {0}", "You played the sound {0}").replacingOccurrences(of: "{0}", with: named) }
            // The name last: it may hold what looks like a slot.
            let parts = t("{0} a joué le son {1}", "{0} played the sound {1}").components(separatedBy: "{0}")
            return parts.map { $0.replacingOccurrences(of: "{1}", with: named) }.joined(separator: author)
        }
        guard wizz else { return nil }
        if mine { return t("Tu as envoyé un wizz", "You sent a nudge") }
        return author + " " + (direct ? t("t'a envoyé un wizz", "sent you a nudge") : t("a envoyé un wizz", "sent a nudge"))
    }

    /// The line of a call: the server only writes « 📞 » and how it went.
    static func call(missed: Bool, seconds: Int?, _ t: (String, String) -> String) -> String {
        if missed { return t("Appel manqué", "Missed call") }
        return t("Appel vocal", "Voice call") + (seconds.map { " (\(WatchState.clock(Double($0) * 1000)))" } ?? "")
    }
}
