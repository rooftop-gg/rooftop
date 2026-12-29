package gg.rooftop.Rooftop.core.text

/**
 * Canonical Markdown parser for Rooftop chat messages.
 * Mirrored 1:1 with `shared/format.ts`, `native/crates/rooftop-core/src/format/mod.rs`,
 * and `ios/.../Core/RooftopMarkdown.swift`, verified against `shared/format.cases.json`.
 *
 * Rules:
 * - Supports **bold**, *italic* / _italic_, ***bold italic***, __underline__, ~~strike~~,
 *   `code`, ```lang code blocks```, # / ## / ### headings, -# subtext, - / * / 1. lists,
 *   > single-line & >>> multi-line blockquotes, ||spoiler||, and \* punctuation escapes.
 * - Never masks links as [text](url): URLs always stay visible as written.
 */
object RooftopMarkdown {

    enum class Mark(val tag: String) {
        BOLD("bold"),
        ITALIC("italic"),
        UNDERLINE("underline"),
        STRIKE("strike"),
        SPOILER("spoiler"),
    }

    sealed interface Inline {
        data class Text(val text: String) : Inline
        data class Code(val text: String) : Inline
        data class Marked(val mark: Mark, val children: List<Inline>) : Inline
    }

    data class ListItem(
        val indent: Int,
        val marker: String? = null,
        val children: List<Inline>,
    )

    sealed interface Block {
        data class Para(val children: List<Inline>) : Block
        data class Heading(val level: Int, val children: List<Inline>) : Block
        data class Subtext(val children: List<Inline>) : Block
        data class BulletList(val ordered: Boolean, val items: List<ListItem>) : Block
        data class Quote(val children: List<Inline>) : Block
        data class CodeBlock(val text: String, val lang: String? = null) : Block
    }

    enum class CodeTokenKind(val id: String) {
        PLAIN("plain"),
        KEYWORD("keyword"),
        STRING("string"),
        COMMENT("comment"),
        NUMBER("number"),
        TYPE("type"),
    }

    data class CodeToken(val kind: CodeTokenKind, val text: String)

    private val URL_AT = Regex("^https?://[^\\s<>]+", RegexOption.IGNORE_CASE)
    private val FENCE_RE = Regex("```(?:([A-Za-z0-9+#.-]{1,20})\\n)?([\\s\\S]*?)```")
    private val HEADING_RE = Regex("^(#{1,3}) (.+)$")
    private val SUBTEXT_RE = Regex("^-# (.+)$")
    private val UNORDERED_RE = Regex("^( *)[-*] (.+)$")
    private val ORDERED_RE = Regex("^( *)(\\d{1,4}\\.) (.+)$")
    private val HAS_FORMAT_INLINE = Regex("[*_~|`>\\\\]")
    private val HAS_FORMAT_BLOCK = Regex("(?:^|\\n) *(?:#{1,3} |-# |[-*] |\\d{1,4}\\. )")

    private val MARKS: List<Pair<String, Mark>> = listOf(
        "**" to Mark.BOLD,
        "__" to Mark.UNDERLINE,
        "~~" to Mark.STRIKE,
        "||" to Mark.SPOILER,
        "*" to Mark.ITALIC,
        "_" to Mark.ITALIC,
    )

    private const val ESCAPABLE = "\\*_~|`>#-"

    private val CODE_KEYWORDS: Set<String> = setOf(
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
    )

    private val HASH_COMMENT_LANGS: Set<String> = setOf(
        "py", "python", "sh", "bash", "zsh", "shell", "yaml", "yml", "toml",
        "rb", "ruby", "r", "perl", "makefile", "dockerfile", "ini", "conf",
    )

    private val DASH_COMMENT_LANGS: Set<String> = setOf("sql", "lua", "hs", "haskell")

    private fun isWordChar(ch: Char): Boolean = Character.isLetterOrDigit(ch)

    private fun isSpace(ch: Char): Boolean = ch.isWhitespace()

    private fun closing(text: String, sign: String, from: Int): Int {
        var at = text.indexOf(sign, from)
        while (at != -1) {
            if (at > from && !isSpace(text[at - 1])) {
                val singleBlocked = sign.length == 1 && (
                    (at + 1 < text.length && text[at + 1] == sign[0]) ||
                        text[at - 1] == sign[0]
                    )
                val underscoreWordBlocked = sign == "_" && at + 1 < text.length && isWordChar(text[at + 1])
                val escaped = text[at - 1] == '\\'
                if (!singleBlocked && !underscoreWordBlocked && !escaped) {
                    return at
                }
            }
            at = text.indexOf(sign, at + 1)
        }
        return -1
    }

    fun inline(text: String): List<Inline> {
        val out = mutableListOf<Inline>()
        val plain = StringBuilder()
        fun flush() {
            if (plain.isNotEmpty()) {
                out.add(Inline.Text(plain.toString()))
                plain.setLength(0)
            }
        }
        var at = 0
        val n = text.length
        while (at < n) {
            val ch = text[at]
            if (ch == '\\' && at + 1 < n && ESCAPABLE.indexOf(text[at + 1]) >= 0) {
                plain.append(text[at + 1])
                at += 2
                continue
            }
            val rest = text.substring(at)
            val urlMatch = URL_AT.find(rest)
            if (urlMatch != null && (at == 0 || !isWordChar(text[at - 1]))) {
                plain.append(urlMatch.value)
                at += urlMatch.value.length
                continue
            }
            if (ch == '`') {
                var runLen = 0
                while (at + runLen < n && text[at + runLen] == '`') runLen++
                val end = if (runLen == 1) text.indexOf('`', at + 1) else -1
                if (end > at + 1 && (end + 1 >= n || text[end + 1] != '`')) {
                    flush()
                    out.add(Inline.Code(text.substring(at + 1, end)))
                    at = end + 1
                    continue
                }
                plain.append(text, at, at + runLen)
                at += runLen
                continue
            }
            if (rest.startsWith("***") && at + 3 < n && !isSpace(text[at + 3])) {
                val end = closing(text, "***", at + 3)
                if (end != -1) {
                    flush()
                    out.add(
                        Inline.Marked(
                            Mark.BOLD,
                            listOf(Inline.Marked(Mark.ITALIC, inline(text.substring(at + 3, end)))),
                        ),
                    )
                    at = end + 3
                    continue
                }
            }
            val mark = MARKS.firstOrNull { rest.startsWith(it.first) }
            if (mark != null) {
                val (sign, kind) = mark
                val afterSign = at + sign.length
                val openOk = afterSign < n && !isSpace(text[afterSign]) &&
                    !(sign == "_" && at > 0 && isWordChar(text[at - 1]))
                if (openOk) {
                    val end = closing(text, sign, afterSign)
                    if (end != -1) {
                        flush()
                        out.add(Inline.Marked(kind, inline(text.substring(afterSign, end))))
                        at = end + sign.length
                        continue
                    }
                }
                plain.append(sign)
                at += sign.length
                continue
            }
            plain.append(ch)
            at += 1
        }
        flush()
        return out
    }

    fun format(text: String): List<Block> {
        val out = mutableListOf<Block>()
        var at = 0
        for (found in FENCE_RE.findAll(text)) {
            val codeBody = found.groupValues[2]
            if (codeBody.trim().isEmpty()) continue
            val before = text.substring(at, found.range.first).removeSuffix("\n")
            parseLines(before, out)
            val lang = found.groupValues[1].takeIf { it.isNotEmpty() }
            val trimmedCode = codeBody.removePrefix("\n").removeSuffix("\n")
            out.add(Block.CodeBlock(text = trimmedCode, lang = lang))
            at = found.range.last + 1
            if (at < text.length && text[at] == '\n') at += 1
        }
        parseLines(text.substring(at), out)
        return out
    }

    private fun parseLines(text: String, out: MutableList<Block>) {
        if (text.isEmpty()) return
        val para = mutableListOf<String>()
        val quote = mutableListOf<String>()
        var listOrdered: Boolean? = null
        val listItems = mutableListOf<ListItem>()

        fun flushPara() {
            if (para.isNotEmpty()) {
                out.add(Block.Para(inline(para.joinToString("\n"))))
                para.clear()
            }
        }
        fun flushQuote() {
            if (quote.isNotEmpty()) {
                out.add(Block.Quote(inline(quote.joinToString("\n"))))
                quote.clear()
            }
        }
        fun flushList() {
            val ord = listOrdered
            if (listItems.isNotEmpty() && ord != null) {
                out.add(Block.BulletList(ordered = ord, items = listItems.toList()))
                listItems.clear()
                listOrdered = null
            }
        }
        fun flushAll() {
            flushQuote()
            flushList()
            flushPara()
        }

        val all = text.split('\n')
        for (i in all.indices) {
            val line = all[i]
            if (line.startsWith(">>> ")) {
                flushAll()
                val rest = buildList {
                    add(line.substring(4))
                    for (k in (i + 1) until all.size) add(all[k])
                }
                out.add(Block.Quote(inline(rest.joinToString("\n"))))
                return
            }
            if (line.startsWith("> ") || line == ">") {
                flushPara()
                flushList()
                quote.add(if (line.length >= 2) line.substring(2) else "")
                continue
            }
            val heading = HEADING_RE.matchEntire(line)
            if (heading != null) {
                flushAll()
                out.add(Block.Heading(level = heading.groupValues[1].length, children = inline(heading.groupValues[2])))
                continue
            }
            val subtext = SUBTEXT_RE.matchEntire(line)
            if (subtext != null) {
                flushAll()
                out.add(Block.Subtext(inline(subtext.groupValues[1])))
                continue
            }
            val ul = UNORDERED_RE.matchEntire(line)
            if (ul != null) {
                flushPara()
                flushQuote()
                if (listOrdered == true) flushList()
                listOrdered = false
                val indent = minOf(3, ul.groupValues[1].length / 2)
                listItems.add(ListItem(indent = indent, marker = null, children = inline(ul.groupValues[2])))
                continue
            }
            val ol = ORDERED_RE.matchEntire(line)
            if (ol != null) {
                flushPara()
                flushQuote()
                if (listOrdered == false) flushList()
                listOrdered = true
                val indent = minOf(3, ol.groupValues[1].length / 2)
                listItems.add(ListItem(indent = indent, marker = ol.groupValues[2], children = inline(ol.groupValues[3])))
                continue
            }
            flushQuote()
            flushList()
            para.add(line)
        }
        flushAll()
    }

    fun hasFormat(text: String): Boolean =
        HAS_FORMAT_INLINE.containsMatchIn(text) || HAS_FORMAT_BLOCK.containsMatchIn(text)

    fun inlinePlainText(nodes: List<Inline>): String = buildString {
        for (node in nodes) {
            when (node) {
                is Inline.Text -> append(node.text)
                is Inline.Code -> append(node.text)
                is Inline.Marked -> append(inlinePlainText(node.children))
            }
        }
    }

    /** First and last block indices holding words (excludes code blocks and blank lines), for ChatFrame glyphs. */
    fun wordBlockEnds(blocks: List<Block>): Pair<Int?, Int?> {
        fun hasWords(block: Block): Boolean = when (block) {
            is Block.CodeBlock -> false
            is Block.BulletList -> block.items.any { inlinePlainText(it.children).trim().isNotEmpty() }
            is Block.Para -> inlinePlainText(block.children).trim().isNotEmpty()
            is Block.Heading -> inlinePlainText(block.children).trim().isNotEmpty()
            is Block.Subtext -> inlinePlainText(block.children).trim().isNotEmpty()
            is Block.Quote -> inlinePlainText(block.children).trim().isNotEmpty()
        }
        var first: Int? = null
        var last: Int? = null
        for (i in blocks.indices) {
            if (hasWords(blocks[i])) {
                if (first == null) first = i
                last = i
            }
        }
        return first to last
    }

    /** Canonical tag serialization verified against `shared/format.cases.json`. */
    fun markup(blocks: List<Block>): String {
        fun renderInline(nodes: List<Inline>): String = buildString {
            for (one in nodes) {
                when (one) {
                    is Inline.Text -> append(one.text)
                    is Inline.Code -> append("<code>").append(one.text).append("</code>")
                    is Inline.Marked -> append('<').append(one.mark.tag).append('>')
                        .append(renderInline(one.children))
                        .append("</").append(one.mark.tag).append('>')
                }
            }
        }
        return blocks.joinToString("\n") { block ->
            when (block) {
                is Block.Para -> renderInline(block.children)
                is Block.Heading -> "<h${block.level}>${renderInline(block.children)}</h${block.level}>"
                is Block.Subtext -> "<subtext>${renderInline(block.children)}</subtext>"
                is Block.BulletList -> {
                    val tag = if (block.ordered) "ol" else "ul"
                    val body = block.items.joinToString("") { item ->
                        val ind = if (item.indent > 0) " indent=\"${item.indent}\"" else ""
                        val mk = if (item.marker != null) " marker=\"${item.marker}\"" else ""
                        "<li$ind$mk>${renderInline(item.children)}</li>"
                    }
                    "<$tag>$body</$tag>"
                }
                is Block.Quote -> "<quote>${renderInline(block.children)}</quote>"
                is Block.CodeBlock -> {
                    val langAttr = if (!block.lang.isNullOrEmpty()) " lang=\"${block.lang}\"" else ""
                    "<pre$langAttr>${block.text}</pre>"
                }
            }
        }
    }

    /** Zero-dependency syntax tokenizer for code blocks mirroring `shared/format.ts::highlightCode`. */
    fun highlightCode(code: String, lang: String? = null): List<CodeToken> {
        val l = (lang ?: "").lowercase()
        val hashComments = l in HASH_COMMENT_LANGS
        val dashComments = l in DASH_COMMENT_LANGS
        val out = mutableListOf<CodeToken>()
        val plain = StringBuilder()
        fun flush() {
            if (plain.isNotEmpty()) {
                out.add(CodeToken(CodeTokenKind.PLAIN, plain.toString()))
                plain.setLength(0)
            }
        }
        var i = 0
        val n = code.length
        while (i < n) {
            val ch = code[i]
            val next = if (i + 1 < n) code[i + 1] else '\u0000'
            if ((ch == '/' && next == '/') || (hashComments && ch == '#') || (dashComments && ch == '-' && next == '-')) {
                flush()
                val end = code.indexOf('\n', i)
                val to = if (end == -1) n else end
                out.add(CodeToken(CodeTokenKind.COMMENT, code.substring(i, to)))
                i = to
                continue
            }
            if (ch == '/' && next == '*') {
                flush()
                val end = code.indexOf("*/", i + 2)
                val to = if (end == -1) n else end + 2
                out.add(CodeToken(CodeTokenKind.COMMENT, code.substring(i, to)))
                i = to
                continue
            }
            if (ch == '"' || ch == '\'' || ch == '`') {
                flush()
                var j = i + 1
                while (j < n) {
                    val c = code[j]
                    if (c == '\\') { j += 2; continue }
                    if (c == ch) { j += 1; break }
                    if (c == '\n' && ch != '`') break
                    j += 1
                }
                val endIdx = j.coerceAtMost(n)
                out.add(CodeToken(CodeTokenKind.STRING, code.substring(i, endIdx)))
                i = endIdx
                continue
            }
            val prevIdent = i > 0 && isIdentChar(code[i - 1])
            if (ch in '0'..'9' && !prevIdent) {
                flush()
                var j = i + 1
                if (ch == '0' && j < n && (code[j] == 'x' || code[j] == 'X' || code[j] == 'b' || code[j] == 'B')) {
                    j += 1
                    while (j < n && (code[j] in '0'..'9' || code[j] in 'a'..'f' || code[j] in 'A'..'F' || code[j] == '_')) j += 1
                } else {
                    while (j < n && (code[j] in '0'..'9' || code[j] == '.' || code[j] == '_')) j += 1
                }
                out.add(CodeToken(CodeTokenKind.NUMBER, code.substring(i, j)))
                i = j
                continue
            }
            if (isIdentStart(ch)) {
                var j = i + 1
                while (j < n && isIdentChar(code[j])) j += 1
                val word = code.substring(i, j)
                when {
                    word in CODE_KEYWORDS -> {
                        flush()
                        out.add(CodeToken(CodeTokenKind.KEYWORD, word))
                    }
                    isPascalType(word) -> {
                        flush()
                        out.add(CodeToken(CodeTokenKind.TYPE, word))
                    }
                    else -> plain.append(word)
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

    private fun isIdentStart(c: Char): Boolean = c in 'A'..'Z' || c in 'a'..'z' || c == '_' || c == '$'
    private fun isIdentChar(c: Char): Boolean = isIdentStart(c) || c in '0'..'9'
    private fun isPascalType(word: String): Boolean {
        if (word.length < 2 || word[0] !in 'A'..'Z') return false
        var hasLower = false
        for (c in word) {
            if (c !in 'A'..'Z' && c !in 'a'..'z' && c !in '0'..'9') return false
            if (c in 'a'..'z') hasLower = true
        }
        return hasLower
    }
}
