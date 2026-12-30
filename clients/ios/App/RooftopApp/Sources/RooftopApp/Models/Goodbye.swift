import Foundation

/// Said by the account server only where it asks why one leaves. `mail`: without an answer, it writes to them once.
public struct Goodbye: Codable, Equatable, Sendable {
    public let mail: Bool
}

/// Why one deletes their account, if they care to say.
struct GoodbyeAnswer: Equatable, Sendable {
    /// Named as the server names them, in the order they are shown.
    enum Reason: String, CaseIterable, Identifiable, Sendable {
        case friends, bugs, complicated, missing, trying

        var id: String { rawValue }

        func label(_ l10n: L10n) -> String {
            switch self {
            case .friends: return l10n.t("Mes amis n'y sont pas", "My friends aren't here")
            case .bugs: return l10n.t("Des bugs", "Bugs")
            case .complicated: return l10n.t("Trop compliqué", "Too complicated")
            case .missing: return l10n.t("Il manque une fonction", "A feature is missing")
            case .trying: return l10n.t("Je voulais juste essayer", "I was just trying it out")
            }
        }
    }

    /// What they are told of the email, before they delete.
    enum Note: Equatable {
        case mail, noMail

        func words(_ l10n: L10n) -> String {
            switch self {
            case .mail: return l10n.t("Sans réponse, on t'enverra un seul email pour te demander pourquoi.", "If you don't answer, we'll send you one single email to ask why.")
            case .noMail: return l10n.t("Merci. On ne t'enverra pas d'email.", "Thanks. We won't send you an email.")
            }
        }
    }

    static let whyMax = 500

    var reasons: Set<Reason> = []
    var why = ""

    private var words: String { ServerText.cut(why.trimmingCharacters(in: .whitespacesAndNewlines), Self.whyMax) }

    var given: Bool { !reasons.isEmpty || !words.isEmpty }

    /// Nothing is promised to someone no email would reach.
    func note(_ goodbye: Goodbye?) -> Note? {
        guard goodbye?.mail == true else { return nil }
        return given ? .noMail : .mail
    }

    /// What goes with the deletion: nothing at all when nothing was said.
    var body: [String: Any] {
        var out: [String: Any] = [:]
        if !reasons.isEmpty { out["reasons"] = Reason.allCases.filter { reasons.contains($0) }.map(\.rawValue) }
        if !words.isEmpty { out["why"] = words }
        return out
    }

    /// Why the account is still there. The server deletes only for someone who signed in a short while ago, and
    /// no longer knows a session closed from another device.
    static func refusal(_ error: Error, _ l10n: L10n) -> String {
        switch error {
        case RooftopAPIError.http(403, "stale"), RooftopAPIError.http(401, _):
            return l10n.t("Session expirée, reconnecte-toi.", "Session expired, please sign in again.")
        default:
            return error.localizedDescription
        }
    }

    func farewell(_ l10n: L10n) -> String {
        let deleted = l10n.t("Ton compte est supprimé.", "Your account is deleted.")
        return given ? "\(deleted) \(l10n.t("Merci pour ta réponse.", "Thanks for your answer."))" : deleted
    }
}
