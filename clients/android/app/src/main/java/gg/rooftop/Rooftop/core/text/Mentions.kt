package gg.rooftop.Rooftop.core.text

import gg.rooftop.Rooftop.core.model.UserProfile
import java.text.Normalizer

internal enum class BroadTagKind { HERE, EVERYONE }

data class MentionSpan(
    val start: Int,
    val end: Int,
    val name: String,
    val isBroad: Boolean,
    val pingsMe: Boolean,
)

/**
 * Strip only Latin combining diacritics (U+0300..U+036F), matching `shared/mentions.ts:7`
 * and Desktop `fold_mention_str` byte-for-byte so Japanese dakuten (`がく` vs `かく`) and
 * Arabic hamza (`أحمد` vs `احمد`) never collapse into false matches.
 */
private val LATIN_COMBINING_MARKS_RE = Regex("[\\u0300-\\u036f]+")
private val FALLBACK_MENTION_TOKEN_RE = Regex("[\\p{L}\\p{N}_.\\-]{2,32}")
private val HERE_TOKENS = setOf("here", "ici")
private val EVERYONE_TOKENS = setOf("everyone", "tous")
private val ALL_BROAD_TOKENS = listOf("everyone", "here", "tous", "ici")

internal fun foldMention(text: String): String =
    Normalizer.normalize(text.trim(), Normalizer.Form.NFD)
        .replace(LATIN_COMBINING_MARKS_RE, "")
        .lowercase()

internal fun broadTagKind(word: String): BroadTagKind? = when (foldMention(word)) {
    in HERE_TOKENS -> BroadTagKind.HERE
    in EVERYONE_TOKENS -> BroadTagKind.EVERYONE
    else -> null
}

/**
 * Computes the current user's own mention aliases matching Web (`live-events.ts`) and Desktop
 * (`suggestions.rs`): canonical member/account name first, followed by all personal profiles
 * whose folded name does not collide with another member in the room/group.
 */
internal fun myMentionAliases(
    memberName: String?,
    accountName: String?,
    profiles: List<UserProfile>,
    otherMemberNames: List<String>,
): List<String> {
    val otherFolded = otherMemberNames.asSequence()
        .map(::foldMention)
        .filter { it.isNotEmpty() }
        .toSet()

    val out = ArrayList<String>()
    val seen = HashSet<String>()
    fun addPrimary(raw: String?) {
        val clean = raw?.trim().orEmpty()
        val f = foldMention(clean)
        if (f.isNotEmpty() && seen.add(f)) out.add(clean)
    }
    addPrimary(memberName)
    if (out.isEmpty()) addPrimary(accountName)
    for (prof in profiles) {
        val clean = prof.name.trim()
        val f = foldMention(clean)
        if (f.isNotEmpty() && f !in otherFolded && seen.add(f)) {
            out.add(clean)
        }
    }
    return out
}

private fun isWordChar(c: Char): Boolean = c.isLetterOrDigit() || c == '_'

private fun isLatinCombiningMark(c: Char): Boolean = c in '\u0300'..'\u036f'

/**
 * Match `needleFolded` (Latin-accent-folded, case-insensitive, spaces included) at `afterAt` in
 * `text`, returning the exact end index in `text` when followed by a non-word boundary.
 */
private fun matchKnownMentionEnd(text: String, afterAt: Int, needleFolded: String): Int? {
    if (needleFolded.isEmpty() || afterAt >= text.length) return null
    var matched = 0
    var idx = afterAt
    while (matched < needleFolded.length) {
        if (idx >= text.length) return null
        val cp = Character.codePointAt(text, idx)
        val cpLen = Character.charCount(cp)
        val raw = text.substring(idx, idx + cpLen)
        val folded = Normalizer.normalize(raw, Normalizer.Form.NFD)
            .replace(LATIN_COMBINING_MARKS_RE, "")
            .lowercase()
        if (folded.isEmpty()) {
            idx += cpLen
            continue
        }
        if (!needleFolded.startsWith(folded, matched)) return null
        matched += folded.length
        idx += cpLen
    }
    while (idx < text.length && isLatinCombiningMark(text[idx])) {
        idx++
    }
    val nextOk = idx >= text.length || !isWordChar(text[idx])
    return if (nextOk) idx else null
}

/**
 * Pre-folded, longest-first mention index built once per conversation (`remember(...)`) to avoid
 * repeated normalization and sorting on every `LazyColumn` recomposition.
 */
class MentionIndex(
    myAliases: List<String> = emptyList(),
    knownNames: List<String> = emptyList(),
    val allowBroad: Boolean = false,
    profiles: List<Pair<String, String>> = emptyList(),
) {
    // Scope IDs to this conversation. Never guess between members with the same folded name.
    private val profileIds = profiles.filter { it.second.isNotBlank() }
        .groupBy({ foldMention(it.first) }, { it.second })
        .mapValues { (_, ids) -> ids.distinct().singleOrNull() }

    internal fun profileId(span: MentionSpan): String? =
        if (span.isBroad) null else profileIds[foldMention(span.name)]

    private val myFolded: Set<String> = myAliases.asSequence()
        .map(::foldMention)
        .filter { it.isNotEmpty() }
        .toSet()

    private val sortedCandidates: List<Pair<String, Boolean>> = run {
        val byFolded = LinkedHashMap<String, Boolean>()
        fun register(raw: String) {
            val clean = raw.trim()
            val f = foldMention(clean)
            if (f.isNotEmpty() && !byFolded.containsKey(f)) {
                byFolded[f] = broadTagKind(clean) != null
            }
        }
        for (n in knownNames) register(n)
        for (a in myAliases) register(a)
        for (b in ALL_BROAD_TOKENS) register(b)
        byFolded.entries
            .sortedByDescending { it.key.length }
            .map { it.key to it.value }
    }

    fun findSpans(text: String): List<MentionSpan> {
        if (!text.contains('@')) return emptyList()
        val out = ArrayList<MentionSpan>()
        var i = text.indexOf('@')
        while (i != -1 && i < text.length) {
            val prevOk = i == 0 || !isWordChar(text[i - 1])
            if (!prevOk) {
                i = text.indexOf('@', i + 1)
                continue
            }
            val afterAt = i + 1
            var matchedSpan: MentionSpan? = null
            for ((foldedNeedle, isBroad) in sortedCandidates) {
                val end = matchKnownMentionEnd(text, afterAt, foldedNeedle) ?: continue
                val pings = (isBroad && allowBroad) || (foldedNeedle in myFolded)
                matchedSpan = MentionSpan(
                    start = i,
                    end = end,
                    name = text.substring(afterAt, end),
                    isBroad = isBroad,
                    pingsMe = pings,
                )
                break
            }
            if (matchedSpan == null && afterAt < text.length) {
                val m = FALLBACK_MENTION_TOKEN_RE.matchAt(text, afterAt)
                if (m != null) {
                    val end = m.range.last + 1
                    val token = m.value
                    val isBroad = broadTagKind(token) != null
                    val pings = (isBroad && allowBroad) || (foldMention(token) in myFolded)
                    matchedSpan = MentionSpan(
                        start = i,
                        end = end,
                        name = token,
                        isBroad = isBroad,
                        pingsMe = pings,
                    )
                }
            }
            if (matchedSpan != null) {
                out.add(matchedSpan)
                i = text.indexOf('@', matchedSpan.end)
            } else {
                i = text.indexOf('@', afterAt)
            }
        }
        return out
    }

    fun linePingsMe(
        text: String,
        replyAuthorId: String?,
        replyGone: Boolean,
        quiet: Boolean,
        meId: String,
    ): Boolean {
        if (!quiet && !replyGone && meId.isNotEmpty() && replyAuthorId == meId) return true
        return findSpans(text).any { it.pingsMe }
    }

    companion object {
        val EMPTY = MentionIndex()
    }
}

internal fun findMentionSpans(
    text: String,
    myAliases: List<String> = emptyList(),
    knownNames: List<String> = emptyList(),
    allowBroad: Boolean = false,
): List<MentionSpan> = MentionIndex(myAliases, knownNames, allowBroad).findSpans(text)

internal fun linePingsMe(
    text: String,
    replyAuthorId: String?,
    replyGone: Boolean,
    quiet: Boolean,
    meId: String,
    myAliases: List<String>,
    knownNames: List<String>,
    allowBroad: Boolean,
): Boolean = MentionIndex(myAliases, knownNames, allowBroad).linePingsMe(
    text = text,
    replyAuthorId = replyAuthorId,
    replyGone = replyGone,
    quiet = quiet,
    meId = meId,
)
