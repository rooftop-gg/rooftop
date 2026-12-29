import Foundation

/// A mentionable participant shown in the vertical `@mention` autocomplete list above the composer.
public struct MentionCandidate: Identifiable, Equatable, Sendable {
    public let id: String
    public let name: String
    public let handle: String?
    public let avatar: String?
    public let colorHex: String?
    public let online: Bool
    public let status: String?
    public let isHome: Bool

    public init(
        id: String,
        name: String,
        handle: String? = nil,
        avatar: String? = nil,
        colorHex: String? = nil,
        online: Bool = false,
        status: String? = nil,
        isHome: Bool = false
    ) {
        self.id = id
        self.name = name
        self.handle = handle
        self.avatar = avatar
        self.colorHex = colorHex
        self.online = online
        self.status = status
        self.isHome = isHome
    }
}

/// Active `@query` token at the end of the composer draft.
public struct ActiveMentionQuery: Equatable, Sendable {
    public let atIndex: String.Index
    public let query: String
}

/// Pure, testable `@mention` trigger, ranking, and insertion rules shared by channel and group composers.
public enum MentionAutocomplete {
    /// Extracts an active trailing `@query` token when `@` begins a word (start of text or preceded by whitespace).
    /// Rejects email-like mid-word `@` tokens (`alex@example.com`), embedded `@` (`@@foo`), and completed tokens (`@foo `).
    public static func activeQuery(in draft: String) -> ActiveMentionQuery? {
        guard !draft.isEmpty else { return nil }
        var start = draft.endIndex
        while start > draft.startIndex {
            let prev = draft.index(before: start)
            if draft[prev].isWhitespace { break }
            start = prev
        }
        guard start < draft.endIndex, draft[start] == "@" else { return nil }
        let queryStart = draft.index(after: start)
        let query = String(draft[queryStart..<draft.endIndex])
        guard !query.contains("@") else { return nil }
        return ActiveMentionQuery(atIndex: start, query: query)
    }

    /// Ranks candidates with prefix matches first, then handle prefix, then substring matches; online members sort first within each tier.
    public static func rank(
        query: String,
        candidates: [MentionCandidate],
        maxCount: Int = 8
    ) -> [MentionCandidate] {
        guard maxCount > 0 else { return [] }
        let normalizedQuery = fold(query.trimmingCharacters(in: .whitespacesAndNewlines))

        var seen = Set<String>()
        var scored: [(tier: Int, candidate: MentionCandidate)] = []
        scored.reserveCapacity(candidates.count)

        for candidate in candidates {
            let trimmedName = candidate.name.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmedName.isEmpty else { continue }
            let dedupKey = candidate.id.lowercased()
            guard seen.insert(dedupKey).inserted else { continue }

            if normalizedQuery.isEmpty {
                scored.append((0, candidate))
                continue
            }

            let foldedName = fold(trimmedName)
            let foldedHandle = candidate.handle.map { fold($0.trimmingCharacters(in: .whitespacesAndNewlines)) } ?? ""

            let tier: Int?
            if foldedName.hasPrefix(normalizedQuery) {
                tier = 0
            } else if !foldedHandle.isEmpty && foldedHandle.hasPrefix(normalizedQuery) {
                tier = 1
            } else if foldedName.contains(normalizedQuery) {
                tier = 2
            } else if !foldedHandle.isEmpty && foldedHandle.contains(normalizedQuery) {
                tier = 3
            } else {
                tier = nil
            }

            if let tier {
                scored.append((tier, candidate))
            }
        }

        scored.sort { lhs, rhs in
            if lhs.tier != rhs.tier { return lhs.tier < rhs.tier }
            if lhs.candidate.online != rhs.candidate.online { return lhs.candidate.online && !rhs.candidate.online }
            return lhs.candidate.name.localizedCaseInsensitiveCompare(rhs.candidate.name) == .orderedAscending
        }

        return Array(scored.prefix(maxCount).map(\.candidate))
    }

    /// Replaces the active trailing `@query` token with `@<name> `, preserving everything before `@`.
    public static func apply(_ candidate: MentionCandidate, to draft: String) -> String {
        guard let active = activeQuery(in: draft) else { return draft }
        return String(draft[..<active.atIndex]) + "@\(candidate.name) "
    }

    private static func fold(_ value: String) -> String {
        value.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: .current)
    }
}
