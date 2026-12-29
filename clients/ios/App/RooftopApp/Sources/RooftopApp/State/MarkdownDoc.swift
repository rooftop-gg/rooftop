import Foundation

/// Safe, zero-dependency Markdown document parser for `.md` / `.markdown` files in the viewer.
/// Mirrors `shared/markdown-doc.ts` and `shared/markdown-doc.cases.json`: never interprets raw HTML,
/// never permits unsafe link schemes (`javascript:`, `data:`, `file:`, etc.), and never fetches remote images.
enum MdAlign: Equatable {
    case left, center, right
}

indirect enum MdInline: Equatable {
    case text(String)
    case code(String)
    case bold([MdInline])
    case italic([MdInline])
    case strike([MdInline])
    case link(label: String, href: String)
    case image(alt: String)
}

struct MdListItem: Equatable {
    let indent: Int
    let marker: String?
    let checked: Bool?
    let children: [MdInline]
}

enum MdBlock: Equatable {
    case heading(level: Int, children: [MdInline])
    case paragraph([MdInline])
    case code(lang: String?, text: String)
    case quote([[MdInline]])
    case list(ordered: Bool, items: [MdListItem])
    case table(align: [MdAlign], headers: [[MdInline]], rows: [[[MdInline]]])
    case hr
}

enum MarkdownDoc {
    static func isMarkdownFile(name: String?, mime: String) -> Bool {
        let cleanMime = mime.split(separator: ";").first.map { $0.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() } ?? ""
        if cleanMime == "text/markdown" || cleanMime == "text/x-markdown" { return true }
        let trimmed = (name ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard let dot = trimmed.lastIndex(of: "."), dot > trimmed.startIndex else { return false }
        let ext = trimmed[trimmed.index(after: dot)...].lowercased()
        return ext == "md" || ext == "markdown"
    }

    static func safeHref(_ raw: String) -> String? {
        var href = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if href.hasPrefix("<"), href.hasSuffix(">"), href.count > 2 {
            href = String(href.dropFirst().dropLast()).trimmingCharacters(in: .whitespacesAndNewlines)
        }
        guard !href.isEmpty else { return nil }
        if href.utf8.contains(where: { $0 <= 0x20 || $0 == 0x7f }) { return nil }
        let lower = href.lowercased()
        if lower.hasPrefix("https://") || lower.hasPrefix("http://") || lower.hasPrefix("mailto:") {
            return href
        }
        return nil
    }

    static func parseInline(_ text: String) -> [MdInline] {
        parseInline(Array(text), depth: 0)
    }

    private static let escapable: Set<Character> = Set("\\`*_{}[]()#+-.!|>~")

    private static func isWord(_ c: Character) -> Bool {
        c.isLetter || c.isNumber
    }

    private static func matches(_ chars: [Character], at i: Int, _ sign: [Character]) -> Bool {
        guard i + sign.count <= chars.count else { return false }
        for k in 0..<sign.count where chars[i + k] != sign[k] { return false }
        return true
    }

    private static func findClosing(_ chars: [Character], sign: [Character], from: Int) -> Int? {
        var i = from
        while i + sign.count <= chars.count {
            if matches(chars, at: i, sign) {
                let prev = i > 0 ? chars[i - 1] : nil
                let next = i + sign.count < chars.count ? chars[i + sign.count] : nil
                let singleRepeat = sign.count == 1 && (next == sign[0] || prev == sign[0])
                let underscoreMid = sign == ["_"] && (next.map(isWord) ?? false)
                if i > from, !(prev?.isWhitespace ?? false), !singleRepeat, !underscoreMid, prev != "\\" {
                    return i
                }
            }
            i += 1
        }
        return nil
    }

    private static func findBracketEnd(_ chars: [Character], start: Int) -> Int? {
        var depth = 0
        var i = start
        while i < chars.count {
            let ch = chars[i]
            if ch == "\\" { i += 2; continue }
            if ch == "`" {
                var j = i + 1
                while j < chars.count && chars[j] != "`" { j += 1 }
                if j < chars.count { i = j + 1; continue }
            }
            if ch == "[" { depth += 1 }
            else if ch == "]" {
                depth -= 1
                if depth == 0 { return i }
            }
            i += 1
        }
        return nil
    }

    private static func findParenEnd(_ chars: [Character], start: Int) -> Int? {
        var depth = 0
        var i = start
        while i < chars.count {
            let ch = chars[i]
            if ch == "\\" { i += 2; continue }
            if ch == "\n" || ch == "\r" { return nil }
            if ch == "(" { depth += 1 }
            else if ch == ")" {
                depth -= 1
                if depth == 0 { return i }
            }
            i += 1
        }
        return nil
    }

    private static func scanBareURL(_ chars: [Character], at start: Int) -> (String, Int)? {
        let remain = chars.count - start
        guard remain >= 7 else { return nil }
        let head = String(chars[start..<min(start + 8, chars.count)]).lowercased()
        guard head.hasPrefix("https://") || head.hasPrefix("http://") else { return nil }
        var end = start
        while end < chars.count {
            let c = chars[end]
            if c.isWhitespace || c == "<" || c == ">" { break }
            end += 1
        }
        while end > start {
            let last = chars[end - 1]
            if [".", ",", ";", ":", "!", "?"].contains(last) { end -= 1; continue }
            if last == ")" {
                let slice = chars[start..<end]
                let opens = slice.filter { $0 == "(" }.count
                let closes = slice.filter { $0 == ")" }.count
                if closes > opens { end -= 1; continue }
            }
            break
        }
        guard end > start else { return nil }
        return (String(chars[start..<end]), end)
    }

    private static func parseInline(_ chars: [Character], depth: Int) -> [MdInline] {
        var out: [MdInline] = []
        var plain = ""
        func flush() {
            if !plain.isEmpty {
                out.append(.text(plain))
                plain = ""
            }
        }
        let marks: [([Character], ([MdInline]) -> MdInline)] = [
            (["*", "*"], MdInline.bold),
            (["_", "_"], MdInline.bold),
            (["~", "~"], MdInline.strike),
            (["*"], MdInline.italic),
            (["_"], MdInline.italic),
        ]
        var at = 0
        while at < chars.count {
            let ch = chars[at]
            if ch == "\\", at + 1 < chars.count, escapable.contains(chars[at + 1]) {
                plain.append(chars[at + 1])
                at += 2
                continue
            }
            if ch == "`" {
                var run = 1
                while at + run < chars.count && chars[at + run] == "`" { run += 1 }
                let needle = Array(repeating: Character("`"), count: run)
                var close: Int?
                var j = at + run
                while j + run <= chars.count {
                    if matches(chars, at: j, needle) && (j + run >= chars.count || chars[j + run] != "`") {
                        close = j
                        break
                    }
                    j += 1
                }
                if let end = close, end > at + run {
                    flush()
                    var inner = String(chars[(at + run)..<end])
                    if inner.count >= 2, inner.hasPrefix(" "), inner.hasSuffix(" "), !inner.trimmingCharacters(in: .whitespaces).isEmpty {
                        inner = String(inner.dropFirst().dropLast())
                    }
                    out.append(.code(inner))
                    at = end + run
                    continue
                }
                plain.append(String(needle))
                at += run
                continue
            }
            if ch == "!", at + 1 < chars.count, chars[at + 1] == "[",
               let endB = findBracketEnd(chars, start: at + 1),
               endB + 1 < chars.count, chars[endB + 1] == "(",
               let endP = findParenEnd(chars, start: endB + 1) {
                flush()
                let alt = String(chars[(at + 2)..<endB]).trimmingCharacters(in: .whitespacesAndNewlines)
                out.append(.image(alt: alt.isEmpty ? "image" : alt))
                at = endP + 1
                continue
            }
            if ch == "[",
               let endB = findBracketEnd(chars, start: at),
               endB + 1 < chars.count, chars[endB + 1] == "(",
               let endP = findParenEnd(chars, start: endB + 1) {
                let label = String(chars[(at + 1)..<endB]).trimmingCharacters(in: .whitespacesAndNewlines)
                let destRaw = String(chars[(endB + 2)..<endP]).trimmingCharacters(in: .whitespacesAndNewlines)
                let dest: String
                if destRaw.hasPrefix("<"), let gt = destRaw.firstIndex(of: ">") {
                    dest = String(destRaw[...gt])
                } else {
                    dest = destRaw.split(whereSeparator: { $0.isWhitespace }).first.map(String.init) ?? ""
                }
                if let safe = safeHref(dest) {
                    flush()
                    out.append(.link(label: label.isEmpty ? safe : label, href: safe))
                    at = endP + 1
                    continue
                }
                plain.append(label.isEmpty ? destRaw : label)
                at = endP + 1
                continue
            }
            if (ch == "h" || ch == "H"), (at == 0 || !isWord(chars[at - 1])),
               let (rawUrl, endIdx) = scanBareURL(chars, at: at),
               let safe = safeHref(rawUrl) {
                flush()
                out.append(.link(label: safe, href: safe))
                at = endIdx
                continue
            }
            if depth < 4 {
                let tri: [Character] = ["*", "*", "*"]
                if matches(chars, at: at, tri), at + 3 < chars.count, !chars[at + 3].isWhitespace,
                   let end = findClosing(chars, sign: tri, from: at + 3) {
                    flush()
                    out.append(.bold([.italic(parseInline(Array(chars[(at + 3)..<end]), depth: depth + 1))]))
                    at = end + 3
                    continue
                }
                if let (sign, wrap) = marks.first(where: { matches(chars, at: at, $0.0) }) {
                    let afterIdx = at + sign.count
                    let openOk = afterIdx < chars.count
                        && !chars[afterIdx].isWhitespace
                        && !(sign == ["_"] && at > 0 && isWord(chars[at - 1]))
                    if openOk, let end = findClosing(chars, sign: sign, from: afterIdx) {
                        flush()
                        out.append(wrap(parseInline(Array(chars[afterIdx..<end]), depth: depth + 1)))
                        at = end + sign.count
                        continue
                    }
                    plain.append(String(sign))
                    at += sign.count
                    continue
                }
            }
            plain.append(ch)
            at += 1
        }
        flush()
        return out
    }

    private static func leadingSpaces(_ line: String) -> (Int, Substring) {
        var idx = line.startIndex
        var count = 0
        while idx < line.endIndex && line[idx] == " " {
            count += 1
            idx = line.index(after: idx)
        }
        return (count, line[idx...])
    }

    private static func parseFenceOpen(_ line: String) -> (Character, Int, String?)? {
        let (sp, rest) = leadingSpaces(line)
        guard sp <= 3, let first = rest.first, first == "`" || first == "~" else { return nil }
        var len = 0
        var idx = rest.startIndex
        while idx < rest.endIndex && rest[idx] == first {
            len += 1
            idx = rest.index(after: idx)
        }
        guard len >= 3 else { return nil }
        let after = rest[idx...].trimmingCharacters(in: .whitespaces)
        let token = after.split(whereSeparator: { $0.isWhitespace }).first.map(String.init)
        let lang = token.flatMap { tok -> String? in
            guard !tok.isEmpty, tok.count <= 24,
                  tok.unicodeScalars.allSatisfy({ CharacterSet.alphanumerics.contains($0) || "_+#.-".unicodeScalars.contains($0) }) else { return nil }
            return tok
        }
        return (first, len, lang)
    }

    private static func isFenceClose(_ line: String, char: Character, minLen: Int) -> Bool {
        let (sp, rest) = leadingSpaces(line)
        guard sp <= 3 else { return false }
        var len = 0
        var idx = rest.startIndex
        while idx < rest.endIndex && rest[idx] == char {
            len += 1
            idx = rest.index(after: idx)
        }
        return len >= minLen && rest[idx...].trimmingCharacters(in: .whitespaces).isEmpty
    }

    private static func isHr(_ line: String) -> Bool {
        let (sp, rest) = leadingSpaces(line)
        guard sp <= 3 else { return false }
        var marker: Character?
        var count = 0
        for ch in rest {
            if ch == " " || ch == "\t" { continue }
            guard ch == "*" || ch == "-" || ch == "_" else { return false }
            if let m = marker, m != ch { return false }
            marker = ch
            count += 1
        }
        return count >= 3
    }

    private static func parseHeading(_ line: String) -> (Int, String)? {
        let (sp, rest) = leadingSpaces(line)
        guard sp <= 3 else { return nil }
        var level = 0
        var idx = rest.startIndex
        while idx < rest.endIndex && rest[idx] == "#" {
            level += 1
            idx = rest.index(after: idx)
        }
        guard (1...6).contains(level), idx < rest.endIndex, rest[idx] == " " || rest[idx] == "\t" else { return nil }
        var body = rest[idx...].trimmingCharacters(in: .whitespaces)
        guard !body.isEmpty else { return nil }
        let noEndHashes = body.reversed().drop(while: { $0 == "#" })
        let trimmed = String(noEndHashes.reversed())
        if trimmed.count < body.count, trimmed.last == " " || trimmed.last == "\t" {
            body = trimmed.trimmingCharacters(in: .whitespaces)
        }
        return body.isEmpty ? nil : (level, body)
    }

    private static func parseQuoteLine(_ line: String) -> String? {
        let (sp, rest) = leadingSpaces(line)
        guard sp <= 3, rest.first == ">" else { return nil }
        var after = rest.dropFirst()
        if after.first == " " { after = after.dropFirst() }
        return after.trimmingCharacters(in: .whitespaces)
    }

    private static func parseUnordered(_ line: String) -> (Int, String)? {
        let (sp, rest) = leadingSpaces(line)
        guard let first = rest.first, first == "-" || first == "*" || first == "+" else { return nil }
        let after = rest.dropFirst()
        guard let next = after.first, next == " " || next == "\t" else { return nil }
        let body = after.drop(while: { $0 == " " || $0 == "\t" })
        guard !body.isEmpty else { return nil }
        return (min(3, sp / 2), String(body))
    }

    private static func parseOrdered(_ line: String) -> (Int, String, String)? {
        let (sp, rest) = leadingSpaces(line)
        var digits = 0
        var idx = rest.startIndex
        while idx < rest.endIndex && rest[idx].isASCII && rest[idx].isNumber {
            digits += 1
            idx = rest.index(after: idx)
        }
        guard (1...4).contains(digits), idx < rest.endIndex, rest[idx] == "." || rest[idx] == ")" else { return nil }
        let afterPunct = rest.index(after: idx)
        guard afterPunct < rest.endIndex, rest[afterPunct] == " " || rest[afterPunct] == "\t" else { return nil }
        let marker = String(rest[..<afterPunct])
        let body = rest[afterPunct...].drop(while: { $0 == " " || $0 == "\t" })
        guard !body.isEmpty else { return nil }
        return (min(3, sp / 2), marker, String(body))
    }

    private static func parseTaskPrefix(_ body: String) -> (Bool, String)? {
        let chars = Array(body)
        guard chars.count >= 4, chars[0] == "[", chars[2] == "]", chars[3] == " " || chars[3] == "\t" else { return nil }
        let checked: Bool
        if chars[1] == " " { checked = false }
        else if chars[1] == "x" || chars[1] == "X" { checked = true }
        else { return nil }
        let rest = String(chars[4...]).trimmingCharacters(in: .whitespaces)
        return (checked, rest)
    }

    private static func splitTableRow(_ line: String) -> [String]? {
        let trimmed = line.trimmingCharacters(in: .whitespaces)
        guard trimmed.contains("|") else { return nil }
        var inner = trimmed
        if inner.hasPrefix("|") { inner.removeFirst() }
        if inner.hasSuffix("|") && !inner.hasSuffix("\\|") { inner.removeLast() }
        var cells: [String] = []
        var cur = ""
        let chars = Array(inner)
        var i = 0
        while i < chars.count {
            if chars[i] == "\\", i + 1 < chars.count, chars[i + 1] == "|" {
                cur.append("|")
                i += 2
                continue
            }
            if chars[i] == "|" {
                cells.append(cur.trimmingCharacters(in: .whitespaces))
                cur = ""
                i += 1
                continue
            }
            cur.append(chars[i])
            i += 1
        }
        cells.append(cur.trimmingCharacters(in: .whitespaces))
        return cells.count >= 2 ? cells : nil
    }

    private static func parseTableSep(_ line: String, expected: Int) -> [MdAlign]? {
        guard let cells = splitTableRow(line), cells.count == expected else { return nil }
        var align: [MdAlign] = []
        for raw in cells {
            let left = raw.hasPrefix(":")
            let right = raw.hasSuffix(":")
            var dashes = raw
            if left { dashes.removeFirst() }
            if right && !dashes.isEmpty { dashes.removeLast() }
            guard dashes.count >= 3, dashes.allSatisfy({ $0 == "-" }) else { return nil }
            align.append(left && right ? .center : right ? .right : .left)
        }
        return align
    }

    private static func isBlockStart(_ line: String, next: String?) -> Bool {
        if line.trimmingCharacters(in: .whitespaces).isEmpty { return true }
        if parseHeading(line) != nil || isHr(line) || parseFenceOpen(line) != nil || parseQuoteLine(line) != nil || parseUnordered(line) != nil || parseOrdered(line) != nil {
            return true
        }
        if let next, let header = splitTableRow(line), parseTableSep(next, expected: header.count) != nil {
            return true
        }
        return false
    }

    static func parse(_ raw: String) -> [MdBlock] {
        var clean = raw
        if clean.hasPrefix("\u{FEFF}") { clean.removeFirst() }
        clean = clean.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n")
        let lines = clean.components(separatedBy: "\n")
        var out: [MdBlock] = []
        var i = 0
        while i < lines.count {
            let line = lines[i]
            if line.trimmingCharacters(in: .whitespaces).isEmpty { i += 1; continue }

            if let (ch, len, lang) = parseFenceOpen(line) {
                var body: [String] = []
                i += 1
                while i < lines.count && !isFenceClose(lines[i], char: ch, minLen: len) {
                    body.append(lines[i])
                    i += 1
                }
                if i < lines.count { i += 1 }
                out.append(.code(lang: lang, text: body.joined(separator: "\n")))
                continue
            }

            if isHr(line) {
                out.append(.hr)
                i += 1
                continue
            }

            if let (level, body) = parseHeading(line) {
                out.append(.heading(level: level, children: parseInline(body)))
                i += 1
                continue
            }

            if let headersRaw = splitTableRow(line), i + 1 < lines.count,
               let align = parseTableSep(lines[i + 1], expected: headersRaw.count) {
                let cols = headersRaw.count
                let headers = headersRaw.map { parseInline($0) }
                var rows: [[[MdInline]]] = []
                i += 2
                while i < lines.count && !lines[i].trimmingCharacters(in: .whitespaces).isEmpty {
                    guard let rowRaw = splitTableRow(lines[i]) else { break }
                    rows.append((0..<cols).map { idx in parseInline(idx < rowRaw.count ? rowRaw[idx] : "") })
                    i += 1
                }
                out.append(.table(align: align, headers: headers, rows: rows))
                continue
            }

            if parseQuoteLine(line) != nil {
                var qLines: [[MdInline]] = []
                while i < lines.count, let q = parseQuoteLine(lines[i]) {
                    qLines.append(parseInline(q))
                    i += 1
                }
                out.append(.quote(qLines))
                continue
            }

            if parseUnordered(line) != nil || parseOrdered(line) != nil {
                let ordered = parseUnordered(line) == nil
                var items: [MdListItem] = []
                while i < lines.count {
                    let cur = lines[i]
                    if cur.trimmingCharacters(in: .whitespaces).isEmpty || isHr(cur) { break }
                    if !ordered {
                        guard let (indent, body) = parseUnordered(cur) else { break }
                        if let (checked, rest) = parseTaskPrefix(body) {
                            items.append(MdListItem(indent: indent, marker: nil, checked: checked, children: parseInline(rest)))
                        } else {
                            items.append(MdListItem(indent: indent, marker: nil, checked: nil, children: parseInline(body)))
                        }
                    } else {
                        guard let (indent, marker, body) = parseOrdered(cur) else { break }
                        items.append(MdListItem(indent: indent, marker: marker, checked: nil, children: parseInline(body)))
                    }
                    i += 1
                }
                out.append(.list(ordered: ordered, items: items))
                continue
            }

            var para = [line.trimmingCharacters(in: .whitespaces)]
            i += 1
            while i < lines.count && !isBlockStart(lines[i], next: i + 1 < lines.count ? lines[i + 1] : nil) {
                para.append(lines[i].trimmingCharacters(in: .whitespaces))
                i += 1
            }
            out.append(.paragraph(parseInline(para.joined(separator: " "))))
        }
        return out
    }
}
