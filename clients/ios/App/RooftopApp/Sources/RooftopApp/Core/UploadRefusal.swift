import Foundation

/// Why a server did not take a file: its code first, else its status.
public enum UploadRefusal: String, CaseIterable, Sendable {
    /// It could not check the file, which says nothing against the file.
    case unchecked = "scan_unavailable"
    case malware
    case active = "active_content"
    case locked = "archive_threat"
    case blocked
    case badType = "file_type_unsupported"
    case tooLarge = "file_too_large"
    case empty = "file_empty"
    /// Not the server: it is no longer on this phone.
    case lost

    /// The file itself is refused: sending it again would change nothing.
    var isFinal: Bool { self != .unchecked }

    /// Waits before asking again a server that could not check a file: often back at once, and nobody has to know.
    static let uncheckedWaits: [UInt64] = [1_500_000_000, 4_000_000_000]

    init?(status: Int, body: Data) {
        let said = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any]
        if let code = said?["code"] as? String, let known = Self(rawValue: code) {
            self = known
            return
        }
        switch status {
        case 413: self = .tooLarge
        case 415: self = .badType
        case 422: self = .blocked
        // A server from before the code says it in words.
        case 503 where said?["error"] as? String == "antivirus unavailable": self = .unchecked
        default: return nil
        }
    }

    func text(_ l10n: L10n) -> String {
        switch self {
        case .unchecked:
            return l10n.t("Nous n'avons pas pu vérifier ton fichier. Le problème vient de nous et nous sommes prévenus : réessaie dans un instant.", "We could not check your file. The problem is on our side and we have been alerted: try again in a moment.")
        case .malware:
            return l10n.t("Ce fichier contient un virus : il n'a pas été envoyé.", "This file contains a virus: it was not sent.")
        case .active:
            return l10n.t("Ce PDF contient des scripts ou des fichiers cachés : il n'a pas été envoyé. Exporte-le en PDF simple, puis réessaie.", "This PDF contains scripts or hidden files: it was not sent. Export it as a plain PDF, then try again.")
        case .locked:
            return l10n.t("Ce fichier est verrouillé, abîmé ou contient des programmes : il n'a pas été envoyé. Retire le mot de passe, les macros et les programmes, puis réessaie.", "This file is locked, damaged or contains programs: it was not sent. Remove the password, macros and programs, then try again.")
        case .badType:
            return l10n.t("Ce type de fichier n'est pas accepté. Autorisés : images, vidéos, sons, PDF, documents Office, textes, ZIP et modèles 3D.", "This file type is not accepted. Allowed: images, videos, audio, PDF, Office documents, text, ZIP and 3D models.")
        case .blocked:
            return l10n.t("Fichier bloqué par le filtre de sécurité.", "File blocked by security scan.")
        case .tooLarge:
            return l10n.t("Fichier trop lourd pour la limite autorisée.", "File too large for the allowed limit.")
        case .empty:
            return l10n.t("Ce fichier est vide : il n'a pas été envoyé.", "This file is empty: it was not sent.")
        case .lost:
            return l10n.t("Ce fichier n'est plus sur ce téléphone. Ajoute-le à nouveau.", "This file is no longer on this phone. Add it again.")
        }
    }
}
