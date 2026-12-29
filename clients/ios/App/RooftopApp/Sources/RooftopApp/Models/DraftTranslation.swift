import Foundation

/// An answer translated before it is sent, as in `src/app/chat/translate.ts`.
enum DraftTranslation {
    /// Of how many conversations the language is kept.
    static let maxKept = 100
    static let maxRecent = 4
    /// What the server reads of one message.
    static let maxChars = 1000

    /// Each conversation and its language, the oldest first. Nil forgets it.
    static func set(_ code: String?, for conversation: String, in langs: [[String]]) -> [[String]] {
        let lang = TranslateLang.of(code)?.code
        if conversation.isEmpty || lang == self.lang(of: conversation, in: langs) { return langs }
        let others = langs.filter { $0.first != conversation }
        guard let lang else { return others }
        return Array((others + [[conversation, lang]]).suffix(maxKept))
    }

    static func lang(of conversation: String, in langs: [[String]]) -> String? {
        TranslateLang.of(langs.first { $0.count == 2 && $0[0] == conversation }?[1])?.code
    }

    /// The ones chosen lately, `code` first.
    static func recent(_ code: String, before: [String]) -> [String] {
        Array(([code] + before.filter { $0 != code }).prefix(maxRecent))
    }

    enum Answer { case replace, already, leave }

    /// `asked` is what was sent, `now` what is written as the answer comes: words changed meanwhile are never written over.
    static func answer(asked: String, now: String, sameLanguage: Bool) -> Answer {
        if now != asked { return .leave }
        return sameLanguage ? .already : .replace
    }
}

/// What is known of a draft's conversation at one moment.
struct DraftPlace: Equatable, Sendable {
    /// Still the one on screen.
    var open: Bool
    /// The server said, on this connection, whether it is encrypted.
    var told: Bool
    /// It is, or the words being written come from an encrypted message.
    var encrypted: Bool

    /// Nil when the words may go to the server in clear. What is not known counts as encrypted.
    var stay: DraftStay? {
        if !open { return .gone }
        if encrypted { return .encrypted }
        return told ? nil : .unknown
    }
}

/// Why a draft stayed on this phone.
enum DraftStay: Error { case gone, encrypted, unknown }

extension DraftTranslation {
    /// Runs `send` only if the words may leave: asked first, and again after `prepare`, which can take a while.
    static func send<P, T>(place: () async -> DraftPlace, prepare: () async throws -> P, send: (P) async throws -> T) async throws -> T {
        if let stay = await place().stay { throw stay }
        let ready = try await prepare()
        if let stay = await place().stay { throw stay }
        return try await send(ready)
    }
}

/// Why the server translates no more for now.
enum TranslateRefusal: Error {
    case burst, day, everyone

    init?(status: Int, body: Data) {
        guard status == 429 else { return nil }
        let said = try? JSONSerialization.jsonObject(with: body) as? [String: Any]
        if said?["error"] as? String == "quota_global" {
            self = .everyone
        } else {
            self = said?["reason"] as? String == "burst" ? .burst : .day
        }
    }
}
