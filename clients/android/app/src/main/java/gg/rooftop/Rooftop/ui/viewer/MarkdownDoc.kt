package gg.rooftop.Rooftop.ui.viewer

import java.util.Locale

/**
 * Safe, zero-dependency Markdown document parser for `.md` / `.markdown` attachments in the viewer.
 * Mirrors `shared/markdown-doc.ts` and `shared/markdown-doc.cases.json`: never interprets raw HTML,
 * never permits unsafe link schemes (`javascript:`, `data:`, `file:`, etc.), and never fetches remote images.
 */
internal enum class MdAlign { LEFT, CENTER, RIGHT }

internal sealed interface MdInline {
    data class Text(val text: String) : MdInline
    data class Code(val text: String) : MdInline
    data class Bold(val children: List<MdInline>) : MdInline
    data class Italic(val children: List<MdInline>) : MdInline
    data class Strike(val children: List<MdInline>) : MdInline
    data class Link(val label: String, val href: String) : MdInline
    data class Image(val alt: String) : MdInline
}

internal data class MdListItem(
    val indent: Int,
    val marker: String? = null,
    val checked: Boolean? = null,
    val children: List<MdInline>,
)

internal sealed interface MdBlock {
    data class Heading(val level: Int, val children: List<MdInline>) : MdBlock
    data class Paragraph(val children: List<MdInline>) : MdBlock
    data class Code(val lang: String?, val text: String) : MdBlock
    data class Quote(val lines: List<List<MdInline>>) : MdBlock
    data class BulletList(val ordered: Boolean, val items: List<MdListItem>) : MdBlock
    data class Table(val align: List<MdAlign>, val headers: List<List<MdInline>>, val rows: List<List<List<MdInline>>>) : MdBlock
    data object Hr : MdBlock
}

internal fun isMarkdownFile(name: String?, mime: String?): Boolean {
    val cleanMime = mime.orEmpty().substringBefore(';').trim().lowercase(Locale.ROOT)
    if (cleanMime == "text/markdown" || cleanMime == "text/x-markdown") return true
    val trimmed = name.orEmpty().trim()
    val dot = trimmed.lastIndexOf('.')
    if (dot <= 0 || dot >= trimmed.length - 1) return false
    val ext = trimmed.substring(dot + 1).lowercase(Locale.ROOT)
    return ext == "md" || ext == "markdown"
}

internal fun safeMarkdownHref(raw: String): String? {
    var href = raw.trim()
    if (href.startsWith("<") && href.endsWith(">") && href.length > 2) {
        href = href.substring(1, href.length - 1).trim()
    }
    if (href.isEmpty() || href.any { it.code <= 0x20 || it.code == 0x7f }) return null
    val lower = href.lowercase(Locale.ROOT)
    return if (lower.startsWith("https://") || lower.startsWith("http://") || lower.startsWith("mailto:")) href else null
}

private val ESCAPABLE = setOf('\\', '`', '*', '_', '{', '}', '[', ']', '(', ')', '#', '+', '-', '.', '!', '|', '>', '~')

private fun isWordChar(c: Char): Boolean = c.isLetterOrDigit()

private fun findClosing(text: String, sign: String, from: Int): Int {
    var at = text.indexOf(sign, from)
    while (at != -1) {
        val prev = if (at > 0) text[at - 1] else null
        val next = if (at + sign.length < text.length) text[at + sign.length] else null
        val singleRepeat = sign.length == 1 && (next == sign[0] || prev == sign[0])
        val underscoreMid = sign == "_" && next != null && isWordChar(next)
        if (at > from && (prev == null || !prev.isWhitespace()) && !singleRepeat && !underscoreMid && prev != '\\') {
            return at
        }
        at = text.indexOf(sign, at + 1)
    }
    return -1
}

private fun findBracketEnd(text: String, start: Int): Int {
    var depth = 0
    var i = start
    while (i < text.length) {
        val ch = text[i]
        if (ch == '\\') { i += 2; continue }
        if (ch == '`') {
            val end = text.indexOf('`', i + 1)
            if (end > i) { i = end + 1; continue }
        }
        if (ch == '[') depth += 1
        else if (ch == ']') {
            depth -= 1
            if (depth == 0) return i
        }
        i += 1
    }
    return -1
}

private fun findParenEnd(text: String, start: Int): Int {
    var depth = 0
    var i = start
    while (i < text.length) {
        val ch = text[i]
        if (ch == '\\') { i += 2; continue }
        if (ch == '\n' || ch == '\r') return -1
        if (ch == '(') depth += 1
        else if (ch == ')') {
            depth -= 1
            if (depth == 0) return i
        }
        i += 1
    }
    return -1
}

private fun scanBareUrl(text: String, start: Int): Pair<String, Int>? {
    val head = text.substring(start, (start + 8).coerceAtMost(text.length)).lowercase(Locale.ROOT)
    if (!head.startsWith("https://") && !head.startsWith("http://")) return null
    var end = start
    while (end < text.length) {
        val c = text[end]
        if (c.isWhitespace() || c == '<' || c == '>') break
        end += 1
    }
    while (end > start) {
        val last = text[end - 1]
        if (last == '.' || last == ',' || last == ';' || last == ':' || last == '!' || last == '?') { end -= 1; continue }
        if (last == ')') {
            val sub = text.substring(start, end)
            if (sub.count { it == ')' } > sub.count { it == '(' }) { end -= 1; continue }
        }
        break
    }
    return if (end > start) text.substring(start, end) to end else null
}

internal fun parseMarkdownInline(text: String, depth: Int = 0): List<MdInline> {
    val out = mutableListOf<MdInline>()
    val plain = StringBuilder()
    fun flush() {
        if (plain.isNotEmpty()) {
            out += MdInline.Text(plain.toString())
            plain.clear()
        }
    }
    val marks: List<Pair<String, (List<MdInline>) -> MdInline>> = listOf(
        "**" to { MdInline.Bold(it) },
        "__" to { MdInline.Bold(it) },
        "~~" to { MdInline.Strike(it) },
        "*" to { MdInline.Italic(it) },
        "_" to { MdInline.Italic(it) },
    )
    var at = 0
    while (at < text.length) {
        val ch = text[at]
        if (ch == '\\' && at + 1 < text.length && text[at + 1] in ESCAPABLE) {
            plain.append(text[at + 1])
            at += 2
            continue
        }
        if (ch == '`') {
            var run = 1
            while (at + run < text.length && text[at + run] == '`') run += 1
            val needle = "`".repeat(run)
            val close = text.indexOf(needle, at + run)
            if (close > at + run && (close + run >= text.length || text[close + run] != '`')) {
                flush()
                var inner = text.substring(at + run, close)
                if (inner.length >= 2 && inner.startsWith(" ") && inner.endsWith(" ") && inner.isNotBlank()) {
                    inner = inner.substring(1, inner.length - 1)
                }
                out += MdInline.Code(inner)
                at = close + run
                continue
            }
            plain.append(needle)
            at += run
            continue
        }
        if (ch == '!' && at + 1 < text.length && text[at + 1] == '[') {
            val endB = findBracketEnd(text, at + 1)
            if (endB != -1 && endB + 1 < text.length && text[endB + 1] == '(') {
                val endP = findParenEnd(text, endB + 1)
                if (endP != -1) {
                    flush()
                    val alt = text.substring(at + 2, endB).trim()
                    out += MdInline.Image(alt.ifEmpty { "image" })
                    at = endP + 1
                    continue
                }
            }
        }
        if (ch == '[') {
            val endB = findBracketEnd(text, at)
            if (endB != -1 && endB + 1 < text.length && text[endB + 1] == '(') {
                val endP = findParenEnd(text, endB + 1)
                if (endP != -1) {
                    val label = text.substring(at + 1, endB).trim()
                    val destRaw = text.substring(endB + 2, endP).trim()
                    val dest = if (destRaw.startsWith("<")) {
                        val gt = destRaw.indexOf('>')
                        if (gt > 0) destRaw.substring(0, gt + 1) else destRaw
                    } else {
                        destRaw.split(Regex("\\s+"), limit = 2).firstOrNull().orEmpty()
                    }
                    val safe = safeMarkdownHref(dest)
                    if (safe != null) {
                        flush()
                        out += MdInline.Link(label.ifEmpty { safe }, safe)
                        at = endP + 1
                        continue
                    }
                    plain.append(label.ifEmpty { destRaw })
                    at = endP + 1
                    continue
                }
            }
        }
        if ((ch == 'h' || ch == 'H') && (at == 0 || !isWordChar(text[at - 1]))) {
            val found = scanBareUrl(text, at)
            if (found != null) {
                val safe = safeMarkdownHref(found.first)
                if (safe != null) {
                    flush()
                    out += MdInline.Link(safe, safe)
                    at = found.second
                    continue
                }
            }
        }
        if (depth < 4) {
            if (text.startsWith("***", at) && at + 3 < text.length && !text[at + 3].isWhitespace()) {
                val end = findClosing(text, "***", at + 3)
                if (end != -1) {
                    flush()
                    out += MdInline.Bold(listOf(MdInline.Italic(parseMarkdownInline(text.substring(at + 3, end), depth + 1))))
                    at = end + 3
                    continue
                }
            }
            val mark = marks.firstOrNull { text.startsWith(it.first, at) }
            if (mark != null) {
                val (sign, wrap) = mark
                val afterIdx = at + sign.length
                val openOk = afterIdx < text.length && !text[afterIdx].isWhitespace() && !(sign == "_" && at > 0 && isWordChar(text[at - 1]))
                if (openOk) {
                    val end = findClosing(text, sign, afterIdx)
                    if (end != -1) {
                        flush()
                        out += wrap(parseMarkdownInline(text.substring(afterIdx, end), depth + 1))
                        at = end + sign.length
                        continue
                    }
                }
                plain.append(sign)
                at += sign.length
                continue
            }
        }
        plain.append(ch)
        at += 1
    }
    flush()
    return out
}

private fun leadingSpaces(line: String): Pair<Int, String> {
    var n = 0
    while (n < line.length && line[n] == ' ') n += 1
    return n to line.substring(n)
}

private fun parseFenceOpen(line: String): Triple<Char, Int, String?>? {
    val (sp, rest) = leadingSpaces(line)
    if (sp > 3 || rest.isEmpty()) return null
    val ch = rest[0]
    if (ch != '`' && ch != '~') return null
    var len = 0
    while (len < rest.length && rest[len] == ch) len += 1
    if (len < 3) return null
    val token = rest.substring(len).trim().split(Regex("\\s+"), limit = 2).firstOrNull().orEmpty()
    val lang = token.takeIf {
        it.isNotEmpty() && it.length <= 24 && it.all { c -> c.isLetterOrDigit() || c in "_+#.-" }
    }
    return Triple(ch, len, lang)
}

private fun isFenceClose(line: String, ch: Char, minLen: Int): Boolean {
    val (sp, rest) = leadingSpaces(line)
    if (sp > 3) return false
    var len = 0
    while (len < rest.length && rest[len] == ch) len += 1
    return len >= minLen && rest.substring(len).isBlank()
}

private fun isHr(line: String): Boolean {
    val (sp, rest) = leadingSpaces(line)
    if (sp > 3) return false
    var marker: Char? = null
    var count = 0
    for (c in rest) {
        if (c == ' ' || c == '\t') continue
        if (c != '*' && c != '-' && c != '_') return false
        if (marker != null && marker != c) return false
        marker = c
        count += 1
    }
    return count >= 3
}

private fun parseHeading(line: String): Pair<Int, String>? {
    val (sp, rest) = leadingSpaces(line)
    if (sp > 3) return null
    var hashes = 0
    while (hashes < rest.length && rest[hashes] == '#') hashes += 1
    if (hashes !in 1..6 || hashes >= rest.length) return null
    if (rest[hashes] != ' ' && rest[hashes] != '\t') return null
    var body = rest.substring(hashes).trim()
    if (body.isEmpty()) return null
    val noHashes = body.trimEnd('#')
    if (noHashes.length < body.length && (noHashes.endsWith(' ') || noHashes.endsWith('\t'))) {
        body = noHashes.trimEnd()
    }
    return if (body.isEmpty()) null else hashes to body
}

private fun parseQuoteLine(line: String): String? {
    val (sp, rest) = leadingSpaces(line)
    if (sp > 3 || !rest.startsWith(">")) return null
    val after = rest.substring(1).removePrefix(" ").trim()
    return after
}

private fun parseUnordered(line: String): Pair<Int, String>? {
    val (sp, rest) = leadingSpaces(line)
    if (rest.length < 2 || rest[0] !in charArrayOf('-', '*', '+')) return null
    if (rest[1] != ' ' && rest[1] != '\t') return null
    val body = rest.substring(1).trimStart(' ', '\t')
    return if (body.isEmpty()) null else (sp / 2).coerceAtMost(3) to body
}

private fun parseOrdered(line: String): Triple<Int, String, String>? {
    val (sp, rest) = leadingSpaces(line)
    var digits = 0
    while (digits < rest.length && rest[digits].isDigit()) digits += 1
    if (digits !in 1..4 || digits + 1 >= rest.length) return null
    if (rest[digits] != '.' && rest[digits] != ')') return null
    if (rest[digits + 1] != ' ' && rest[digits + 1] != '\t') return null
    val marker = rest.substring(0, digits + 1)
    val body = rest.substring(digits + 1).trimStart(' ', '\t')
    return if (body.isEmpty()) null else Triple((sp / 2).coerceAtMost(3), marker, body)
}

private fun parseTaskPrefix(body: String): Pair<Boolean, String>? {
    if (body.length < 4 || body[0] != '[' || body[2] != ']' || (body[3] != ' ' && body[3] != '\t')) return null
    val checked = when (body[1]) {
        ' ' -> false
        'x', 'X' -> true
        else -> return null
    }
    return checked to body.substring(4).trimStart(' ', '\t')
}

private fun splitTableRow(line: String): List<String>? {
    val trimmed = line.trim()
    if (!trimmed.contains('|')) return null
    var inner = trimmed.removePrefix("|")
    if (inner.endsWith("|") && !inner.endsWith("\\|")) inner = inner.dropLast(1)
    val cells = mutableListOf<String>()
    val cur = StringBuilder()
    var i = 0
    while (i < inner.length) {
        if (inner[i] == '\\' && i + 1 < inner.length && inner[i + 1] == '|') {
            cur.append('|')
            i += 2
            continue
        }
        if (inner[i] == '|') {
            cells += cur.toString().trim()
            cur.clear()
            i += 1
            continue
        }
        cur.append(inner[i])
        i += 1
    }
    cells += cur.toString().trim()
    return if (cells.size >= 2) cells else null
}

private fun parseTableSep(line: String, expected: Int): List<MdAlign>? {
    val cells = splitTableRow(line) ?: return null
    if (cells.size != expected) return null
    return cells.map { raw ->
        val left = raw.startsWith(':')
        val right = raw.endsWith(':')
        val dashes = raw.removePrefix(":").removeSuffix(":")
        if (dashes.length < 3 || !dashes.all { it == '-' }) return null
        when {
            left && right -> MdAlign.CENTER
            right -> MdAlign.RIGHT
            else -> MdAlign.LEFT
        }
    }
}

private fun isBlockStart(line: String, next: String?): Boolean {
    if (line.isBlank()) return true
    if (parseHeading(line) != null || isHr(line) || parseFenceOpen(line) != null || parseQuoteLine(line) != null || parseUnordered(line) != null || parseOrdered(line) != null) return true
    if (next != null) {
        val headers = splitTableRow(line)
        if (headers != null && parseTableSep(next, headers.size) != null) return true
    }
    return false
}

internal fun parseMarkdownDoc(raw: String): List<MdBlock> {
    val clean = raw.removePrefix("\uFEFF").replace("\r\n", "\n").replace('\r', '\n')
    val lines = clean.split('\n')
    val out = mutableListOf<MdBlock>()
    var i = 0
    while (i < lines.size) {
        val line = lines[i]
        if (line.isBlank()) { i += 1; continue }

        val fence = parseFenceOpen(line)
        if (fence != null) {
            val (ch, len, lang) = fence
            val body = mutableListOf<String>()
            i += 1
            while (i < lines.size && !isFenceClose(lines[i], ch, len)) {
                body += lines[i]
                i += 1
            }
            if (i < lines.size) i += 1
            out += MdBlock.Code(lang, body.joinToString("\n"))
            continue
        }

        if (isHr(line)) {
            out += MdBlock.Hr
            i += 1
            continue
        }

        val heading = parseHeading(line)
        if (heading != null) {
            out += MdBlock.Heading(heading.first, parseMarkdownInline(heading.second))
            i += 1
            continue
        }

        val headersRaw = splitTableRow(line)
        val align = if (headersRaw != null && i + 1 < lines.size) parseTableSep(lines[i + 1], headersRaw.size) else null
        if (headersRaw != null && align != null) {
            val cols = headersRaw.size
            val headers = headersRaw.map { parseMarkdownInline(it) }
            val rows = mutableListOf<List<List<MdInline>>>()
            i += 2
            while (i < lines.size && lines[i].isNotBlank()) {
                val rowRaw = splitTableRow(lines[i]) ?: break
                rows += List(cols) { idx -> parseMarkdownInline(rowRaw.getOrElse(idx) { "" }) }
                i += 1
            }
            out += MdBlock.Table(align, headers, rows)
            continue
        }

        if (parseQuoteLine(line) != null) {
            val qLines = mutableListOf<List<MdInline>>()
            while (i < lines.size) {
                val q = parseQuoteLine(lines[i]) ?: break
                qLines += parseMarkdownInline(q)
                i += 1
            }
            out += MdBlock.Quote(qLines)
            continue
        }

        if (parseUnordered(line) != null || parseOrdered(line) != null) {
            val ordered = parseUnordered(line) == null
            val items = mutableListOf<MdListItem>()
            while (i < lines.size) {
                val cur = lines[i]
                if (cur.isBlank() || isHr(cur)) break
                if (!ordered) {
                    val (indent, body) = parseUnordered(cur) ?: break
                    val task = parseTaskPrefix(body)
                    if (task != null) {
                        items += MdListItem(indent = indent, checked = task.first, children = parseMarkdownInline(task.second))
                    } else {
                        items += MdListItem(indent = indent, children = parseMarkdownInline(body))
                    }
                } else {
                    val (indent, marker, body) = parseOrdered(cur) ?: break
                    items += MdListItem(indent = indent, marker = marker, children = parseMarkdownInline(body))
                }
                i += 1
            }
            out += MdBlock.BulletList(ordered, items)
            continue
        }

        val para = mutableListOf(line.trim())
        i += 1
        while (i < lines.size && !isBlockStart(lines[i], lines.getOrNull(i + 1))) {
            para += lines[i].trim()
            i += 1
        }
        out += MdBlock.Paragraph(parseMarkdownInline(para.joinToString(" ")))
    }
    return out
}
