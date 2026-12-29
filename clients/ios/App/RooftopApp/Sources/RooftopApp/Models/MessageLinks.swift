import Foundation

/// The links of a message, by the rules of `shared/links.ts`: bare, `www.`, `[title](link)` and `[link](link)`, http and https only.
enum MessageLinks {
    struct Found {
        let range: Range<String.Index>
        let url: URL
        /// Written between `<` and `>`: a link, but no card.
        let cardOff: Bool
    }

    private static let scan = try? NSRegularExpression(pattern: #"https?://|(?<![\w./@-])www\."#, options: [.caseInsensitive])

    static func find(in text: String) -> [Found] {
        guard let scan else { return [] }
        var found: [Found] = []
        var doneTo = text.startIndex
        for match in scan.matches(in: text, range: NSRange(text.startIndex..<text.endIndex, in: text)) {
            guard let head = Range(match.range, in: text), head.lowerBound >= doneTo else { continue }
            let before = text[..<head.lowerBound]
            let end = linkEnd(in: text, from: head.lowerBound, inMarkdown: before.hasSuffix("]("))
            guard let url = webURL(String(text[head.lowerBound..<end])) else { continue }
            doneTo = end
            // « [link](<link>) » turns the card off for its title too.
            let cardOff = before.hasSuffix("<") || text[end...].hasPrefix("](<")
            found.append(Found(range: head.lowerBound..<end, url: url, cardOff: cardOff))
        }
        return found
    }

    /// The link a message shows a card for: its first one. Not a Rooftop invite (its key stays between the two people),
    /// nor a GIF, nor a link hidden in a spoiler. An encrypted message never has one: asking for it would tell the
    /// server, then the site, what the message says.
    static func cardURL(in text: String, encrypted: Bool) -> URL? {
        guard !encrypted else { return nil }
        guard text.contains("://") || text.range(of: "www.", options: .caseInsensitive) != nil else { return nil }
        let shown = text.replacingOccurrences(of: #"\|\|([^|]+)\|\|"#, with: " ", options: .regularExpression)
        return find(in: shown).first(where: { !$0.cardOff && !hasItsOwnCard($0.url) })?.url
    }

    /// The GIF a message is, when it is nothing else (`GifParser` on Android).
    static func gif(in text: String) -> URL? {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.range(of: #"^https://static[0-9]*\.klipy\.com/[a-zA-Z0-9_./%-]+(#[0-9]{1,4}x[0-9]{1,4})?$"#, options: .regularExpression) != nil else { return nil }
        let base = trimmed.split(separator: "#").first.map(String.init) ?? trimmed
        return URL(string: base)
    }

    static func hasItsOwnCard(_ url: URL) -> Bool {
        let host = (url.host ?? "").lowercased()
        if host.hasPrefix("static") && host.hasSuffix(".klipy.com") { return true }
        guard host == "rooftop.gg" || host.hasSuffix(".rooftop.gg") else { return false }
        return url.path.hasPrefix("/i/") || url.path.hasPrefix("/u/") || url.path == "/join"
    }

    /// Makes every web link of a message tappable, and no other kind of link.
    static func apply(to attr: inout AttributedString) {
        let written = attr.runs.compactMap { run in run.link.map { (range: run.range, url: $0) } }
        for link in written {
            attr[link.range].link = webURL(link.url.absoluteString)
        }
        for link in find(in: String(attr.characters)) {
            guard let start = AttributedString.Index(link.range.lowerBound, within: attr),
                  let end = AttributedString.Index(link.range.upperBound, within: attr) else { continue }
            let taken = attr[start..<end].runs.contains { run in
                run.link != nil || run.inlinePresentationIntent?.contains(.code) == true
            }
            if !taken { attr[start..<end].link = link.url }
        }
    }

    /// Its http or https address, or nil.
    static func webURL(_ raw: String) -> URL? {
        let full = raw.lowercased().hasPrefix("www.") ? "https://" + raw : raw
        let allowed = CharacterSet.urlQueryAllowed.union(CharacterSet(charactersIn: "#%"))
        guard let url = URL(string: full) ?? full.addingPercentEncoding(withAllowedCharacters: allowed).flatMap({ URL(string: $0) }),
              let scheme = url.scheme?.lowercased(), scheme == "https" || scheme == "http",
              let host = url.host, host.contains(".") else {
            return nil
        }
        return url
    }

    /// Where the link starting at `start` ends, without the punctuation that follows it. Balanced parentheses stay.
    private static func linkEnd(in text: String, from start: String.Index, inMarkdown: Bool) -> String.Index {
        var open = 0
        var end = start
        while end < text.endIndex {
            let c = text[end]
            if c.isWhitespace || "<>\"'".contains(c) { break }
            if c == "(" { open += 1 }
            if c == ")" { open -= 1 }
            if inMarkdown && open < 0 { break }
            if c == "]" && startsMarkdownLink(text[text.index(after: end)...]) { break }
            end = text.index(after: end)
        }
        while end > start {
            let last = text.index(before: end)
            let c = text[last]
            let link = text[start..<end]
            let unbalanced = c == ")" && link.filter({ $0 == ")" }).count > link.filter({ $0 == "(" }).count
            guard unbalanced || ".,;:!?»]}*".contains(c) else { break }
            end = last
        }
        return end
    }

    /// Whether `rest` is the « (link » of « [link](link) ».
    private static func startsMarkdownLink(_ rest: Substring) -> Bool {
        let head = rest.prefix(10).lowercased()
        return ["(https://", "(http://", "(www.", "(<https://", "(<http://", "(<www."].contains { head.hasPrefix($0) }
    }
}
