import Foundation

/// How long a message is for the server, which counts in UTF-16 units: an emoji is two or more.
enum MessageLength {
    static func count(_ text: String) -> Int {
        text.trimmingCharacters(in: .whitespacesAndNewlines).utf16.count
    }

    static func isOver(_ text: String) -> Bool {
        // Never fewer bytes than units: most messages are settled here.
        text.utf8.count > RooftopConfig.messageMaxChars && count(text) > RooftopConfig.messageMaxChars
    }

    static func refusal(_ l10n: L10n) -> String {
        l10n.t("Message trop long (4 000 caractères max).", "Message too long (4,000 characters max).")
    }
}
