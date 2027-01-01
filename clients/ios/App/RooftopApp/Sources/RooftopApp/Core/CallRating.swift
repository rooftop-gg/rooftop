import Foundation

/// Wire reason identifiers matching `shared/protocol/reports.ts` (`RATE_REASONS`).
public enum CallRatingReason: String, CaseIterable, Identifiable, Sendable {
    case sound
    case crash
    case complicated
    case other

    public var id: String { rawValue }
}

/// Pending 0-5 post-call rating card requested by the server (`rate_ask`).
public struct PendingCallRating: Equatable, Sendable {
    public let ask: String
    public let isHome: Bool
    public let serverURL: String

    public init(ask: String, isHome: Bool, serverURL: String = "") {
        self.ask = ask
        self.isHome = isHome
        self.serverURL = serverURL
    }
}

/// Pure wire contract for Rooftop's « C'était comment ? » call rating card (`shared/protocol/reports.ts`).
public enum CallRatingProtocol {
    public static let autoDismissSeconds: TimeInterval = 20
    public static let textMaxLength: Int = 1_000

    public static func ratePayload(
        ask: String,
        score: Int,
        reasons: [CallRatingReason] = [],
        text: String = ""
    ) -> [String: Any] {
        let clamped = min(5, max(0, score))
        var msg: [String: Any] = [
            "t": "rate",
            "ask": ask,
            "score": clamped,
        ]
        if clamped <= 2 && !reasons.isEmpty {
            var seen = Set<String>()
            let unique = reasons.map(\.rawValue).filter { seen.insert($0).inserted }
            if !unique.isEmpty {
                msg["reasons"] = unique
            }
        }
        let cleanText = String(text.trimmingCharacters(in: .whitespacesAndNewlines).prefix(textMaxLength))
        if !cleanText.isEmpty {
            msg["text"] = cleanText
        }
        return msg
    }

    public static func skipPayload(ask: String) -> [String: Any] {
        [
            "t": "rate_skip",
            "ask": ask,
        ]
    }
}
