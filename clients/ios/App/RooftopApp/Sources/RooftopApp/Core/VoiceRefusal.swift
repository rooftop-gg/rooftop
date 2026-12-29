import Foundation

/// What a server answers instead of letting us into a call.
enum VoiceRefusal {
    /// Whether the call ends here on this answer. `call_moved`, `call_full` and `no_media` only ever speak of a seat,
    /// also when it is asked back after a cut. The others, once in the call, are about something else we asked
    /// (another room's messages…).
    static func endsCall(code: String, joinAccepted: Bool) -> Bool {
        switch code {
        case "call_moved", "call_full", "no_media":
            return true
        case "private_room", "no_guests", "banned_room", "forbidden", "full", "friends":
            return !joinAccepted
        default:
            return false
        }
    }

    static func text(code: String, isHome: Bool, l10n: L10n) -> String? {
        switch code {
        case "private_room":
            return l10n.t("Ce salon est privé : demande son lien d'invitation pour entrer.", "This room is private: ask for its invite link to enter.")
        case "no_guests":
            return l10n.t("Ce salon n'accepte pas les invités.", "This room turns guests away.")
        case "banned_room":
            return l10n.t("Tu es banni de ce salon.", "You are banned from this room.")
        case "forbidden":
            return l10n.t("Refusé : tu n'as pas le droit de faire ça.", "Refused: you are not allowed to do that.")
        case "call_full":
            return l10n.t("Ce salon vocal est plein.", "This voice room is full.")
        case "full" where isHome:
            return l10n.t("Cet appel est plein.", "This call is full.")
        case "friends" where isHome:
            return l10n.t("Vous n'êtes plus amis.", "You are no longer friends.")
        case "no_media":
            return isHome
                ? l10n.t("Les appels sont temporairement indisponibles.", "Calls are temporarily unavailable.")
                : l10n.t("Le vocal est indisponible sur ce serveur.", "Voice calls are unavailable on this server.")
        case "call_moved":
            return l10n.t("Ton appel continue sur ton autre appareil.", "Your call went on on your other device.")
        default:
            return nil
        }
    }
}
