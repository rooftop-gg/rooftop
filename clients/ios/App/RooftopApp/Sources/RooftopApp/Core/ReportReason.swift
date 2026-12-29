import Foundation

/// Why someone reports a message, in the order of `REPORT_WHYS` (shared/protocol/reports.ts): the server refuses any other.
enum ReportReason: String, CaseIterable, Identifiable {
    case child, hate, sexual, violence, spam, other

    var id: String { rawValue }

    func label(_ l10n: L10n) -> String {
        switch self {
        case .child: return l10n.t("Sécurité des mineurs", "Child safety")
        case .hate: return l10n.t("Harcèlement ou haine", "Harassment or hate")
        case .sexual: return l10n.t("Contenu sexuel non consenti", "Non-consensual sexual content")
        case .violence: return l10n.t("Menaces ou violence", "Threats or violence")
        case .spam: return l10n.t("Spam ou arnaque", "Spam or scam")
        case .other: return l10n.t("Autre problème", "Other issue")
        }
    }
}
