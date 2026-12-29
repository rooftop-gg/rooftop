import Foundation

/// A long message shows its beginning until one asks for the rest, in a room as between two (`shared/dm-ui.ts` `longMessageStats`).
enum LongMessage {
    static let columns = 72
    static let lines = 14
    static let characters = 850

    /// How many lines it is said to hold, nil when it is not long enough to be folded.
    static func foldedLines(_ text: String) -> Int? {
        let words = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words.isEmpty else { return nil }
        let count = words.unicodeScalars.split(separator: "\n", omittingEmptySubsequences: false)
            .reduce(0) { $0 + max(1, ($1.count + columns - 1) / columns) }
        guard count > lines || words.unicodeScalars.count > characters else { return nil }
        return max(count, lines + 1)
    }
}

/// The lines of one message, counted again only when its words change.
final class LineCount {
    private var text: String?
    private var lines: Int?
    private(set) var counted = 0

    func of(_ words: String) -> Int? {
        if text != words {
            text = words
            lines = LongMessage.foldedLines(words)
            counted += 1
        }
        return lines
    }
}
