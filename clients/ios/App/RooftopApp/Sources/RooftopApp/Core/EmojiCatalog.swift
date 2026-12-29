import Foundation

public struct EmojiEntry: Hashable, Equatable, Sendable {
    public let glyph: String
    /// Pre-normalized lowercase ASCII space-separated FR + EN keywords.
    public let keywords: String

    public init(glyph: String, keywords: String) {
        self.glyph = glyph
        self.keywords = keywords
    }
}

public struct EmojiCategory: Identifiable, Hashable, Equatable, Sendable {
    public let id: String
    public let icon: String
    public let fr: String
    public let en: String
    public let emojis: [EmojiEntry]

    public init(id: String, icon: String, fr: String, en: String, emojis: [EmojiEntry]) {
        self.id = id
        self.icon = icon
        self.fr = fr
        self.en = en
        self.emojis = emojis
    }

    public func title(isFrench: Bool) -> String {
        isFrench ? fr : en
    }
}

/// Bundled Unicode emoji catalog (synced from `shared/emoji-catalog.json`) with accent-insensitive FR/EN keyword search
/// and persisted recently-used emoji history.
public final class EmojiCatalog: Sendable {
    public static let shared = EmojiCatalog()
    public static let recentsDefaultsKey = "rooftop.emoji.recent"
    public static let maxRecents = 24

    public let categories: [EmojiCategory]

    public init(categories: [EmojiCategory]? = nil) {
        self.categories = categories ?? Self.loadBundled()
    }

    public static func loadBundled() -> [EmojiCategory] {
        guard let url = Bundle.module.url(forResource: "emoji-catalog", withExtension: "json"),
              let data = try? Data(contentsOf: url),
              let parsed = try? parse(data: data) else {
            return []
        }
        return parsed
    }

    public static func parse(data: Data) throws -> [EmojiCategory] {
        guard let rawCategories = try JSONSerialization.jsonObject(with: data) as? [[Any]] else {
            return []
        }
        var out: [EmojiCategory] = []
        out.reserveCapacity(rawCategories.count)
        for raw in rawCategories {
            guard raw.count >= 5,
                  let id = raw[0] as? String,
                  let icon = raw[1] as? String,
                  let fr = raw[2] as? String,
                  let en = raw[3] as? String,
                  let rawEntries = raw[4] as? [[Any]] else { continue }
            var entries: [EmojiEntry] = []
            entries.reserveCapacity(rawEntries.count)
            for item in rawEntries {
                guard item.count >= 2,
                      let glyph = item[0] as? String,
                      let keywords = item[1] as? String,
                      !glyph.isEmpty else { continue }
                entries.append(EmojiEntry(glyph: glyph, keywords: keywords))
            }
            out.append(EmojiCategory(id: id, icon: icon, fr: fr, en: en, emojis: entries))
        }
        return out
    }

    /// Normalize a query for accent-insensitive, case-insensitive FR/EN emoji matching.
    public static func normalizeQuery(_ input: String) -> String {
        let folded = input
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .lowercased()
            .replacingOccurrences(of: "œ", with: "oe")
            .replacingOccurrences(of: "æ", with: "ae")
            .folding(options: [.diacriticInsensitive, .caseInsensitive], locale: Locale(identifier: "en_US_POSIX"))
        let cleaned = folded
            .replacingOccurrences(of: ":", with: " ")
            .replacingOccurrences(of: "_", with: " ")
            .replacingOccurrences(of: "-", with: " ")
        return cleaned
            .split(whereSeparator: { $0.isWhitespace })
            .map(String.init)
            .joined(separator: " ")
    }

    /// Search the bundled Unicode emoji catalog by FR/EN keywords or raw glyph.
    public func search(_ query: String, limit: Int = 120) -> [EmojiEntry] {
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return [] }
        let normQ = Self.normalizeQuery(trimmed)
        let tokens = normQ.isEmpty ? [] : normQ.split(separator: " ").map(String.init)

        var ranked: [(rank: Int, seq: Int, entry: EmojiEntry)] = []
        var seq = 0
        for cat in categories {
            for entry in cat.emojis {
                seq += 1
                if entry.glyph == trimmed {
                    ranked.append((0, seq, entry))
                    continue
                }
                guard !tokens.isEmpty else { continue }
                let kw = entry.keywords
                let allMatch = tokens.allSatisfy { tok in
                    entry.glyph.contains(tok) || kw.contains(tok)
                }
                guard allMatch else { continue }
                let words = kw.split(separator: " ")
                let rank: Int
                if tokens.count == 1, let first = words.first, first == tokens[0] {
                    rank = 1
                } else if tokens.count == 1, words.contains(where: { $0 == tokens[0] }) {
                    rank = 2
                } else if tokens.allSatisfy({ tok in words.contains(where: { $0.hasPrefix(tok) }) }) {
                    rank = 3
                } else {
                    rank = 4
                }
                ranked.append((rank, seq, entry))
            }
        }
        ranked.sort { lhs, rhs in
            if lhs.rank != rhs.rank { return lhs.rank < rhs.rank }
            return lhs.seq < rhs.seq
        }
        if ranked.count > limit {
            return ranked.prefix(limit).map(\.entry)
        }
        return ranked.map(\.entry)
    }

    public static func matchesCustomEmoji(_ name: String, query: String) -> Bool {
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return true }
        let normQ = normalizeQuery(trimmed)
        let tokens = normQ.isEmpty ? [] : normQ.split(separator: " ").map(String.init)
        guard !tokens.isEmpty else { return true }
        let normName = normalizeQuery(name)
        let compactName = normName.replacingOccurrences(of: " ", with: "")
        return tokens.allSatisfy { tok in
            normName.contains(tok) || compactName.contains(tok)
        }
    }

    public static func recentEmojis(defaults: UserDefaults = .standard) -> [String] {
        (defaults.stringArray(forKey: recentsDefaultsKey) ?? []).filter { !$0.isEmpty }
    }

    public static func recordRecent(_ emoji: String, defaults: UserDefaults = .standard) {
        let clean = emoji.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !clean.isEmpty else { return }
        var current = recentEmojis(defaults: defaults)
        current.removeAll { $0 == clean }
        current.insert(clean, at: 0)
        if current.count > maxRecents {
            current = Array(current.prefix(maxRecents))
        }
        defaults.set(current, forKey: recentsDefaultsKey)
    }
}
