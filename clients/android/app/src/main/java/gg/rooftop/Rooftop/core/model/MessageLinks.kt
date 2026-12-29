package gg.rooftop.Rooftop.core.model

import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import java.net.URLEncoder

/** The links of a message, found and written with the rules of `shared/links.ts`. */

/** A piece of a message: words, or a link when [href] is set ([text] is what was typed, [display] what is shown). */
data class TextSegment(
    val text: String,
    val href: String? = null,
    val display: String = text,
    /** Written `<link>`: it opens, with no card. */
    val suppressed: Boolean = false,
)

private const val SPACE = "\\s\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000\\ufeff"

/** « [https://a](https://a) » is two links: the first one stops before « ](https:// ». */
private val RAW_URL_SCAN = Regex(
    "<?(?:https?://|www\\.)(?:(?!\\]\\(<?(?:https?://|www\\.))[^$SPACE<>'\"])+>?",
    RegexOption.IGNORE_CASE,
)
private const val TRAILING = ".,;:!?'\"»]}>"
private val TRACKING_PARAMS = setOf(
    "si", "utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "utm_id", "utm_name",
    "fbclid", "gclid", "dclid", "msclkid", "mc_cid", "mc_eid", "igshid", "igsh", "ref", "ref_src",
    "ref_url", "s", "feature", "pp", "ab_channel", "spm", "share_id", "mibextid",
)
private const val DISPLAY_MAX = 52
private val UNSEEN = Regex("[\\p{Cc}\\p{Cf}]")

/** The link of « [title](link)rest »: it ends where the Markdown parenthesis closes. */
private fun untilClosingParen(token: String): String {
    var open = 0
    token.forEachIndexed { i, c ->
        if (c == '(') open++ else if (c == ')' && --open < 0) return token.substring(0, i)
    }
    return token
}

/** Without the punctuation that follows it; balanced parentheses stay (Wikipedia). */
private fun trimUrl(token: String): String {
    var body = token.removePrefix("<")
    while (body.isNotEmpty()) {
        val last = body.last()
        val drop = last in TRAILING || (last == ')' && body.count { it == ')' } > body.count { it == '(' })
        if (!drop) break
        body = body.dropLast(1)
    }
    return body
}

/** The address a link opens; null when it is not one. Only http and https ever are. */
private fun addressOf(raw: String): HttpUrl? {
    val candidate = when {
        raw.startsWith("http://", true) || raw.startsWith("https://", true) -> raw
        raw.startsWith("www.", true) -> "https://$raw"
        else -> return null
    }
    return candidate.toHttpUrlOrNull()?.takeIf { it.host.contains('.') }
}

/** Its real site first, then its path, without the protocol, « www. » nor the parameters that only follow people. */
private fun displayOf(url: HttpUrl): String {
    // Read as written, unless it holds what would break or turn the line around (%0A, a right-to-left mark).
    val decoded = url.pathSegments.joinToString("/", prefix = "/")
    val path = (if (UNSEEN.containsMatchIn(decoded)) url.encodedPath else decoded).trimEnd('/')
    val query = (0 until url.querySize)
        .filter { url.queryParameterName(it).lowercase() !in TRACKING_PARAMS }
        .joinToString("&") { "${encode(url.queryParameterName(it))}=${encode(url.queryParameterValue(it).orEmpty())}" }
    val full = url.host.removePrefix("www.") + path + if (query.isEmpty()) "" else "?$query"
    if (full.codePointCount(0, full.length) <= DISPLAY_MAX) return full
    return full.substring(0, full.offsetByCodePoints(0, DISPLAY_MAX - 1)) + "…"
}

private fun encode(text: String): String = URLEncoder.encode(text, "UTF-8")

/**
 * The message cut at its links. Nothing is hidden: « [title](link) » keeps its title and its address side by side,
 * as on the web and the desktop, so what opens is always what is read.
 */
fun messageLinks(text: String): List<TextSegment> {
    val out = mutableListOf<TextSegment>()
    var at = 0
    for (found in RAW_URL_SCAN.findAll(text)) {
        val start = found.range.first
        val token = found.value
        // A bare www. starts a word, never inside foo.www.bar.
        val before = text.getOrNull(start - 1)
        if (token.startsWith("www.", true) && before != null && (before.isAsciiWord() || before in "./@-")) continue
        val enclosed = token.startsWith('<') && token.endsWith('>') && token.length > 2
        val raw = trimUrl(
            when {
                enclosed -> token.substring(1, token.length - 1)
                text.startsWith("](", start - 2) -> untilClosingParen(token)
                else -> token
            }
        )
        val url = addressOf(raw) ?: continue
        val from = if (token.startsWith('<') && !enclosed) start + 1 else start
        val end = if (enclosed) start + token.length else from + raw.length
        if (from > at) out += TextSegment(text.substring(at, from))
        // « [link](<link>) » turns the card off for its title too.
        out += TextSegment(raw, url.toString(), displayOf(url), suppressed = enclosed || text.startsWith("](<", end))
        at = end
    }
    if (at < text.length) out += TextSegment(text.substring(at))
    return out
}

private fun Char.isAsciiWord() = this in 'a'..'z' || this in 'A'..'Z' || this in '0'..'9' || this == '_'
