import Foundation

/// What a server answers instead of letting us in.
enum PlaceRefusal {
    /// The session of this phone is over: said here, no server sends it.
    static let session = "session"
    /// The server does not know who we are.
    static let identity = "identity"

    /// The rules of a server at work, or a choice of the person: said to them, and nobody's fault to report.
    static func isOrdinary(_ reason: String) -> Bool {
        ["left", "removed", "banned", "invite", "name", "code", "passkey", "password", "gone", session].contains(reason)
    }

    /// The words of the web app (`refused` in `words.ts`).
    static func text(_ reason: String, l10n: L10n) -> String? {
        switch reason {
        case session: return l10n.t("Session expirée, reconnecte-toi.", "Session expired, please sign in again.")
        case "identity": return l10n.t("Cet appareil n'a pas été reconnu.", "This device was not recognized.")
        case "left": return l10n.t("Tu as quitté ce serveur.", "You left this server.")
        case "removed": return l10n.t("Tu as été retiré de Rooftop.", "You were removed from Rooftop.")
        case "banned": return l10n.t("Ce compte est suspendu sur Rooftop.", "This account is suspended on Rooftop.")
        case "invite": return l10n.t("Un lien d'invitation est nécessaire.", "An invitation link is required.")
        case "name": return l10n.t("Quelqu'un porte déjà ce nom ici.", "Someone here already goes by that name.")
        case "code": return l10n.t("Ce code ne marche pas.", "That code does not work.")
        case "passkey": return l10n.t("Une clé d'accès est demandée.", "A passkey is required.")
        case "password": return l10n.t("Mot de passe incorrect pour ce serveur.", "Incorrect password for this server.")
        case "gone": return l10n.t("Ce serveur n'existe plus.", "This server no longer exists.")
        case "protocol": return l10n.t("Cette version de Rooftop n'est plus à jour.", "This version of Rooftop needs an update.")
        default: return nil
        }
    }

    /// Whether this frame says that the server does not know who we are.
    static func isIdentity(_ frame: Data) -> Bool {
        guard let said = (try? JSONSerialization.jsonObject(with: frame)) as? [String: Any] else { return false }
        return said["t"] as? String == "refused" && said["reason"] as? String == identity
    }

    /// A pass turned away may only be too old: a new one is asked for after about 1, 4, then 15 seconds, and no more.
    struct NewPasses {
        /// In tries of `ComeBack`, whose pace grows with them.
        private static let paces = [0, 30, 45]
        private var asked = 0

        /// How long to wait before the next one, nil when the refusal stands.
        mutating func next() -> Int? {
            guard asked < Self.paces.count else { return nil }
            defer { asked += 1 }
            return Self.paces[asked]
        }

        /// Let in: a refusal later is another story.
        mutating func over() { asked = 0 }
    }
}
