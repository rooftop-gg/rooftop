import Foundation

/// Canonical Markdown parser for Rooftop chat messages on iOS.
/// Mirrored 1:1 with `shared/format.ts`, `native/crates/rooftop-core/src/format/mod.rs`,
/// and `android/.../core/text/RooftopMarkdown.kt`, verified against `shared/format.cases.json`.
///
/// Rules:
/// - Supports **bold**, *italic* / _italic_, ***bold italic***, __underline__, ~~strike~~,
///   `code`, ```lang code blocks```, # / ## / ### headings, -# subtext, - / * / 1. lists,
///   > single-line & >>> multi-line blockquotes, ||spoiler||, and \* punctuation escapes.
/// - Never masks links as [text](url): URLs always stay visible as written.
public enum RooftopMarkdown {

    public enum Mark: String, Equatable, Sendable {
        case bold
        case italic
        case underline
        case strike
        case spoiler
    }

    public indirect enum Inline: Equatable, Sendable {
        case text(String)
        case code(String)
        case marked(Mark, [Inline])
    }

    public struct ListItem: Equatable, Sendable {
        public let indent: Int
        public let marker: String?
        public let children: [Inline]

        public init(indent: Int, marker: String? = nil, children: [Inline]) {
            self.indent = indent
            self.marker = marker
            self.children = children
        }
    }

    public enum Block: Equatable, Sendable {
        case para([Inline])
        case heading(level: Int, children: [Inline])
        case subtext([Inline])
        case list(ordered: Bool, items: [ListItem])
        case quote([Inline])
        case codeblock(text: String, lang: String?)
    }

    public enum CodeTokenKind: String, Equatable, Sendable {
        case plain
        case keyword
        case string
        case comment
        case number
        case type
    }

    public struct CodeToken: Equatable, Sendable {
        public let kind: CodeTokenKind
        public let text: String

        public init(kind: CodeTokenKind, text: String) {
            self.kind = kind
            self.text = text
        }
    }

    private static let marks: [(sign: [UnicodeScalar], kind: Mark)] = [
        (Array("**".unicodeScalars), .bold),
        (Array("__".unicodeScalars), .underline),
        (Array("~~".unicodeScalars), .strike),
        (Array("||".unicodeScalars), .spoiler),
        (Array("*".unicodeScalars), .italic),
        (Array("_".unicodeScalars), .italic),
    ]

    private static let tripleStar: [UnicodeScalar] = Array("***".unicodeScalars)
    private static let singleBacktick: [UnicodeScalar] = Array("`".unicodeScalars)
    private static let escapable: Set<UnicodeScalar> = Set("\\*_~|`>#-".unicodeScalars)

    private static let codeKeywords: Set<String> = [
        "as", "async", "await", "bool", "break", "case", "catch", "class", "const", "continue",
        "crate", "def", "default", "defer", "delete", "do", "dyn", "elif", "else", "enum", "except",
        "export", "extends", "extern", "false", "finally", "fn", "for", "from", "fun", "func",
        "function", "go", "if", "impl", "import", "in", "int", "interface", "is", "lambda", "let",
        "loop", "match", "mod", "move", "mut", "new", "nil", "none", "not", "null", "of", "or",
        "package", "pass", "private", "protected", "pub", "public", "raise", "readonly", "ref",
        "return", "self", "static", "str", "struct", "super", "switch", "this", "throw", "trait",
        "true", "try", "type", "typeof", "undefined", "unsafe", "use", "val", "var", "void",
        "where", "while", "with", "yield",
        "SELECT", "FROM", "WHERE", "INSERT", "INTO", "UPDATE", "SET", "DELETE", "CREATE", "TABLE",
        "JOIN", "LEFT", "RIGHT", "INNER", "ON", "GROUP", "ORDER", "BY", "LIMIT", "AND", "OR", "AS",
    ]

    private static let hashCommentLangs: Set<String> = [
        "py", "python", "sh", "bash", "zsh", "shell", "yaml", "yml", "toml",
        "rb", "ruby", "r", "perl", "makefile", "dockerfile", "ini", "conf",
    ]

    private static let dashCommentLangs: Set<String> = ["sql", "lua", "hs", "haskell"]

    private static func isSpace(_ s: UnicodeScalar) -> Bool {
        CharacterSet.whitespacesAndNewlines.contains(s)
    }

    private static func isWord(_ s: UnicodeScalar) -> Bool {
        CharacterSet.alphanumerics.contains(s)
    }

    private static func slice(_ scalars: [UnicodeScalar], _ from: Int, _ to: Int) -> String {
        guard from < to else { return "" }
        return String(String.UnicodeScalarView(scalars[from..<to]))
    }

    private static func startsWith(_ scalars: [UnicodeScalar], at: Int, sign: [UnicodeScalar]) -> Bool {
        guard at + sign.count <= scalars.count else { return false }
        for k in 0..<sign.count {
            if scalars[at + k] != sign[k] { return false }
        }
        return true
    }

    private static func findSign(_ scalars: [UnicodeScalar], sign: [UnicodeScalar], from: Int) -> Int? {
        guard !sign.isEmpty, from + sign.count <= scalars.count else { return nil }
        let limit = scalars.count - sign.count
        var i = from
        while i <= limit {
            if startsWith(scalars, at: i, sign: sign) { return i }
            i += 1
        }
        return nil
    }

    private static func urlLength(_ scalars: [UnicodeScalar], at: Int) -> Int {
        let n = scalars.count
        func matchesCI(_ literal: [UInt8]) -> Bool {
            guard at + literal.count <= n else { return false }
            for k in 0..<literal.count {
                let v = scalars[at + k].value
                let lower = (v >= 65 && v <= 90) ? v + 32 : v
                if lower != UInt32(literal[k]) { return false }
            }
            return true
        }
        let prefixLen: Int
        if matchesCI(Array("https://".utf8)) {
            prefixLen = 8
        } else if matchesCI(Array("http://".utf8)) {
            prefixLen = 7
        } else {
            return 0
        }
        var end = at + prefixLen
        while end < n {
            let c = scalars[end]
            if isSpace(c) || c == "<" || c == ">" { break }
            end += 1
        }
        return end > at + prefixLen ? (end - at) : 0
    }

    private static func closing(_ scalars: [UnicodeScalar], sign: [UnicodeScalar], from: Int) -> Int? {
        var searchFrom = from
        while let at = findSign(scalars, sign: sign, from: searchFrom) {
            if at > from && !isSpace(scalars[at - 1]) {
                let singleBlocked: Bool
                if sign.count == 1 {
                    let nextSame = (at + 1 < scalars.count && scalars[at + 1] == sign[0])
                    let prevSame = (scalars[at - 1] == sign[0])
                    singleBlocked = nextSame || prevSame
                } else {
                    singleBlocked = false
                }
                let underscoreBlocked = (sign.count == 1 && sign[0] == "_" && at + 1 < scalars.count && isWord(scalars[at + 1]))
                let escaped = scalars[at - 1] == "\\"
                if !singleBlocked && !underscoreBlocked && !escaped {
                    return at
                }
            }
            searchFrom = at + 1
        }
        return nil
    }

    public static func inline(_ text: String) -> [Inline] {
        let scalars = Array(text.unicodeScalars)
        let n = scalars.count
        var out: [Inline] = []
        var plain: [UnicodeScalar] = []
        func flush() {
            if !plain.isEmpty {
                out.append(.text(String(String.UnicodeScalarView(plain))))
                plain.removeAll(keepingCapacity: true)
            }
        }
        var at = 0
        while at < n {
            let ch = scalars[at]
            if ch == "\\", at + 1 < n, escapable.contains(scalars[at + 1]) {
                plain.append(scalars[at + 1])
                at += 2
                continue
            }
            let ulen = urlLength(scalars, at: at)
            if ulen > 0 && (at == 0 || !isWord(scalars[at - 1])) {
                plain.append(contentsOf: scalars[at..<(at + ulen)])
                at += ulen
                continue
            }
            if ch == "`" {
                var runLen = 0
                while at + runLen < n && scalars[at + runLen] == "`" { runLen += 1 }
                if runLen == 1, let end = findSign(scalars, sign: singleBacktick, from: at + 1),
                   end > at + 1, (end + 1 >= n || scalars[end + 1] != "`") {
                    flush()
                    out.append(.code(slice(scalars, at + 1, end)))
                    at = end + 1
                    continue
                }
                plain.append(contentsOf: scalars[at..<(at + runLen)])
                at += runLen
                continue
            }
            if startsWith(scalars, at: at, sign: tripleStar), at + 3 < n, !isSpace(scalars[at + 3]),
               let end = closing(scalars, sign: tripleStar, from: at + 3) {
                flush()
                let inner = inline(slice(scalars, at + 3, end))
                out.append(.marked(.bold, [.marked(.italic, inner)]))
                at = end + 3
                continue
            }
            if let mark = marks.first(where: { startsWith(scalars, at: at, sign: $0.sign) }) {
                let afterSign = at + mark.sign.count
                let underscoreLeftBlocked = (mark.sign.count == 1 && mark.sign[0] == "_" && at > 0 && isWord(scalars[at - 1]))
                if afterSign < n && !isSpace(scalars[afterSign]) && !underscoreLeftBlocked,
                   let end = closing(scalars, sign: mark.sign, from: afterSign) {
                    flush()
                    out.append(.marked(mark.kind, inline(slice(scalars, afterSign, end))))
                    at = end + mark.sign.count
                    continue
                }
                plain.append(contentsOf: mark.sign)
                at += mark.sign.count
                continue
            }
            plain.append(ch)
            at += 1
        }
        flush()
        return out
    }

    private static func isLangChar(_ s: UnicodeScalar) -> Bool {
        let v = s.value
        return (v >= 65 && v <= 90) || (v >= 97 && v <= 122) || (v >= 48 && v <= 57)
            || s == "+" || s == "#" || s == "." || s == "-"
    }

    public static func format(_ text: String) -> [Block] {
        let scalars = Array(text.unicodeScalars)
        let fence: [UnicodeScalar] = Array("```".unicodeScalars)
        let n = scalars.count
        var out: [Block] = []
        var at = 0
        var scan = 0

        while let openIdx = findSign(scalars, sign: fence, from: scan) {
            var bodyStart = openIdx + 3
            var lang: String? = nil
            // Optional language tag `[A-Za-z0-9+#.-]{1,20}\n`
            var k = bodyStart
            while k < n && k - bodyStart < 20 && isLangChar(scalars[k]) { k += 1 }
            if k > bodyStart && k < n && scalars[k] == "\n" {
                lang = slice(scalars, bodyStart, k)
                bodyStart = k + 1
            }
            guard let closeIdx = findSign(scalars, sign: fence, from: bodyStart) else {
                break
            }
            let codeBody = slice(scalars, bodyStart, closeIdx)
            if codeBody.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                scan = closeIdx + 3
                continue
            }
            var before = slice(scalars, at, openIdx)
            if before.hasSuffix("\n") { before.removeLast() }
            parseLines(before, into: &out)

            var trimmedCode = codeBody
            if trimmedCode.hasPrefix("\n") { trimmedCode.removeFirst() }
            if trimmedCode.hasSuffix("\n") { trimmedCode.removeLast() }
            out.append(.codeblock(text: trimmedCode, lang: lang))

            at = closeIdx + 3
            if at < n && scalars[at] == "\n" { at += 1 }
            scan = at
        }
        parseLines(slice(scalars, at, n), into: &out)
        return out
    }

    private static func parseHeading(_ line: String) -> (Int, String)? {
        let s = Array(line.unicodeScalars)
        var hashes = 0
        while hashes < s.count && hashes < 4 && s[hashes] == "#" { hashes += 1 }
        guard hashes >= 1 && hashes <= 3, hashes < s.count, s[hashes] == " " else { return nil }
        let rest = slice(s, hashes + 1, s.count)
        return rest.isEmpty ? nil : (hashes, rest)
    }

    private static func parseSubtext(_ line: String) -> String? {
        guard line.hasPrefix("-# "), line.count > 3 else { return nil }
        return String(line.dropFirst(3))
    }

    private static func parseUnordered(_ line: String) -> (Int, String)? {
        let s = Array(line.unicodeScalars)
        var spaces = 0
        while spaces < s.count && s[spaces] == " " { spaces += 1 }
        guard spaces + 1 < s.count, (s[spaces] == "-" || s[spaces] == "*"), s[spaces + 1] == " " else { return nil }
        let rest = slice(s, spaces + 2, s.count)
        return rest.isEmpty ? nil : (min(3, spaces / 2), rest)
    }

    private static func parseOrdered(_ line: String) -> (Int, String, String)? {
        let s = Array(line.unicodeScalars)
        var spaces = 0
        while spaces < s.count && s[spaces] == " " { spaces += 1 }
        var d = spaces
        while d < s.count && d - spaces < 4 && s[d].value >= 48 && s[d].value <= 57 { d += 1 }
        guard d > spaces, d + 1 < s.count, s[d] == ".", s[d + 1] == " " else { return nil }
        let marker = slice(s, spaces, d + 1)
        let rest = slice(s, d + 2, s.count)
        return rest.isEmpty ? nil : (min(3, spaces / 2), marker, rest)
    }

    private static func parseLines(_ text: String, into out: inout [Block]) {
        guard !text.isEmpty else { return }
        var para: [String] = []
        var quote: [String] = []
        var listOrdered: Bool? = nil
        var listItems: [ListItem] = []

        func flushPara() {
            if !para.isEmpty {
                out.append(.para(inline(para.joined(separator: "\n"))))
                para.removeAll()
            }
        }
        func flushQuote() {
            if !quote.isEmpty {
                out.append(.quote(inline(quote.joined(separator: "\n"))))
                quote.removeAll()
            }
        }
        func flushList() {
            if !listItems.isEmpty, let ord = listOrdered {
                out.append(.list(ordered: ord, items: listItems))
                listItems.removeAll()
                listOrdered = nil
            }
        }
        func flushAll() {
            flushQuote()
            flushList()
            flushPara()
        }

        let all = text.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
        for i in 0..<all.count {
            let line = all[i]
            if line.hasPrefix(">>> ") {
                flushAll()
                var rest = [String(line.dropFirst(4))]
                if i + 1 < all.count { rest.append(contentsOf: all[(i + 1)...]) }
                out.append(.quote(inline(rest.joined(separator: "\n"))))
                return
            }
            if line.hasPrefix("> ") || line == ">" {
                flushPara()
                flushList()
                quote.append(line.count >= 2 ? String(line.dropFirst(2)) : "")
                continue
            }
            if let (level, rest) = parseHeading(line) {
                flushAll()
                out.append(.heading(level: level, children: inline(rest)))
                continue
            }
            if let rest = parseSubtext(line) {
                flushAll()
                out.append(.subtext(inline(rest)))
                continue
            }
            if let (indent, rest) = parseUnordered(line) {
                flushPara()
                flushQuote()
                if listOrdered == true { flushList() }
                listOrdered = false
                listItems.append(ListItem(indent: indent, marker: nil, children: inline(rest)))
                continue
            }
            if let (indent, marker, rest) = parseOrdered(line) {
                flushPara()
                flushQuote()
                if listOrdered == false { flushList() }
                listOrdered = true
                listItems.append(ListItem(indent: indent, marker: marker, children: inline(rest)))
                continue
            }
            flushQuote()
            flushList()
            para.append(line)
        }
        flushAll()
    }

    public static func hasFormat(_ text: String) -> Bool {
        for s in text.unicodeScalars {
            if s == "*" || s == "_" || s == "~" || s == "|" || s == "`" || s == ">" || s == "\\" {
                return true
            }
        }
        for line in text.split(separator: "\n", omittingEmptySubsequences: false) {
            let str = String(line)
            if parseHeading(str) != nil || parseSubtext(str) != nil || parseUnordered(str) != nil || parseOrdered(str) != nil {
                return true
            }
        }
        return false
    }

    public static func inlinePlainText(_ nodes: [Inline]) -> String {
        var out = ""
        for node in nodes {
            switch node {
            case .text(let s), .code(let s): out.append(s)
            case .marked(_, let children): out.append(inlinePlainText(children))
            }
        }
        return out
    }

    /// First and last block indices holding visible words (excludes code blocks and blank lines), for ChatFrame glyphs.
    public static func wordBlockEnds(_ blocks: [Block]) -> (Int?, Int?) {
        func hasWords(_ block: Block) -> Bool {
            switch block {
            case .codeblock: return false
            case .list(_, let items):
                return items.contains { !inlinePlainText($0.children).trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
            case .para(let c), .heading(_, let c), .subtext(let c), .quote(let c):
                return !inlinePlainText(c).trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            }
        }
        var first: Int? = nil
        var last: Int? = nil
        for i in 0..<blocks.count {
            if hasWords(blocks[i]) {
                if first == nil { first = i }
                last = i
            }
        }
        return (first, last)
    }

    /// Canonical tag serialization verified against `shared/format.cases.json`.
    public static func markup(_ blocks: [Block]) -> String {
        func renderInline(_ nodes: [Inline]) -> String {
            nodes.map { node in
                switch node {
                case .text(let s): return s
                case .code(let s): return "<code>\(s)</code>"
                case .marked(let mark, let children):
                    return "<\(mark.rawValue)>\(renderInline(children))</\(mark.rawValue)>"
                }
            }.joined()
        }
        return blocks.map { block in
            switch block {
            case .para(let c): return renderInline(c)
            case .heading(let lvl, let c): return "<h\(lvl)>\(renderInline(c))</h\(lvl)>"
            case .subtext(let c): return "<subtext>\(renderInline(c))</subtext>"
            case .list(let ordered, let items):
                let tag = ordered ? "ol" : "ul"
                let body = items.map { it -> String in
                    let ind = it.indent > 0 ? " indent=\"\(it.indent)\"" : ""
                    let mk = it.marker.map { " marker=\"\($0)\"" } ?? ""
                    return "<li\(ind)\(mk)>\(renderInline(it.children))</li>"
                }.joined()
                return "<\(tag)>\(body)</\(tag)>"
            case .quote(let c): return "<quote>\(renderInline(c))</quote>"
            case .codeblock(let body, let lang):
                let attr = lang.map { " lang=\"\($0)\"" } ?? ""
                return "<pre\(attr)>\(body)</pre>"
            }
        }.joined(separator: "\n")
    }

    /// Zero-dependency syntax tokenizer mirroring `shared/format.ts::highlightCode`.
    public static func highlightCode(_ code: String, lang: String? = nil) -> [CodeToken] {
        let l = (lang ?? "").lowercased()
        let hashComments = hashCommentLangs.contains(l)
        let dashComments = dashCommentLangs.contains(l)
        let scalars = Array(code.unicodeScalars)
        let n = scalars.count
        var out: [CodeToken] = []
        var plain: [UnicodeScalar] = []
        func flush() {
            if !plain.isEmpty {
                out.append(CodeToken(kind: .plain, text: String(String.UnicodeScalarView(plain))))
                plain.removeAll(keepingCapacity: true)
            }
        }
        func isIdentStart(_ c: UnicodeScalar) -> Bool {
            let v = c.value
            return (v >= 65 && v <= 90) || (v >= 97 && v <= 122) || c == "_" || c == "$"
        }
        func isIdentChar(_ c: UnicodeScalar) -> Bool {
            let v = c.value
            return isIdentStart(c) || (v >= 48 && v <= 57)
        }
        func isPascalType(_ w: String) -> Bool {
            let ws = Array(w.unicodeScalars)
            guard ws.count >= 2, ws[0].value >= 65 && ws[0].value <= 90 else { return false }
            var hasLower = false
            for c in ws {
                let v = c.value
                let ok = (v >= 65 && v <= 90) || (v >= 97 && v <= 122) || (v >= 48 && v <= 57)
                if !ok { return false }
                if v >= 97 && v <= 122 { hasLower = true }
            }
            return hasLower
        }

        var i = 0
        while i < n {
            let ch = scalars[i]
            let next: UnicodeScalar? = (i + 1 < n) ? scalars[i + 1] : nil
            if (ch == "/" && next == "/") || (hashComments && ch == "#") || (dashComments && ch == "-" && next == "-") {
                flush()
                var to = i
                while to < n && scalars[to] != "\n" { to += 1 }
                out.append(CodeToken(kind: .comment, text: slice(scalars, i, to)))
                i = to
                continue
            }
            if ch == "/" && next == "*" {
                flush()
                var to = i + 2
                while to + 1 < n && !(scalars[to] == "*" && scalars[to + 1] == "/") { to += 1 }
                let end = (to + 1 < n) ? to + 2 : n
                out.append(CodeToken(kind: .comment, text: slice(scalars, i, end)))
                i = end
                continue
            }
            if ch == "\"" || ch == "'" || ch == "`" {
                flush()
                var j = i + 1
                while j < n {
                    let c = scalars[j]
                    if c == "\\" { j += 2; continue }
                    if c == ch { j += 1; break }
                    if c == "\n" && ch != "`" { break }
                    j += 1
                }
                let endIdx = min(j, n)
                out.append(CodeToken(kind: .string, text: slice(scalars, i, endIdx)))
                i = endIdx
                continue
            }
            let prevIdent = (i > 0 && isIdentChar(scalars[i - 1]))
            if ch.value >= 48 && ch.value <= 57 && !prevIdent {
                flush()
                var j = i + 1
                if ch == "0", j < n, (scalars[j] == "x" || scalars[j] == "X" || scalars[j] == "b" || scalars[j] == "B") {
                    j += 1
                    while j < n {
                        let v = scalars[j].value
                        if (v >= 48 && v <= 57) || (v >= 97 && v <= 102) || (v >= 65 && v <= 70) || scalars[j] == "_" {
                            j += 1
                        } else {
                            break
                        }
                    }
                } else {
                    while j < n {
                        let v = scalars[j].value
                        if (v >= 48 && v <= 57) || scalars[j] == "." || scalars[j] == "_" { j += 1 } else { break }
                    }
                }
                out.append(CodeToken(kind: .number, text: slice(scalars, i, j)))
                i = j
                continue
            }
            if isIdentStart(ch) {
                var j = i + 1
                while j < n && isIdentChar(scalars[j]) { j += 1 }
                let word = slice(scalars, i, j)
                if codeKeywords.contains(word) {
                    flush()
                    out.append(CodeToken(kind: .keyword, text: word))
                } else if isPascalType(word) {
                    flush()
                    out.append(CodeToken(kind: .type, text: word))
                } else {
                    plain.append(contentsOf: scalars[i..<j])
                }
                i = j
                continue
            }
            plain.append(ch)
            i += 1
        }
        flush()
        return out
    }
}
