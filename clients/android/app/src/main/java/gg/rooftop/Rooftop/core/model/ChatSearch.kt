package gg.rooftop.Rooftop.core.model

/** The server reads this much of a search in a conversation, and says it back that long. */
const val DM_SEARCH_MAX = 200

/** A search sent: [where] it looks, what was [typed], and the words [sent], which the answer says back. */
data class AskedSearch(val where: String, val typed: String, val sent: String, val mentionsBase: String? = null)

private val QUOTES = Regex("[\"\u201c\u201d\u00ab\u00bb]")

/**
 * [typed], kept to the channel named [channel] by the server's own `in:` filter. It comes first, so a quote left open
 * in what was typed does not swallow it. A name holding quotes cannot be written there: the search is sent as typed.
 */
fun channelSearchQuery(typed: String, channel: String?): String =
    if (channel.isNullOrBlank() || QUOTES.containsMatchIn(channel)) typed else "in:\"#$channel\" $typed"


/** A quoted name may contain spaces. Never let a display name inject another search filter. */
fun recentMentionsQuery(name: String?): String? =
    name?.trim()?.takeIf { it.isNotEmpty() && !QUOTES.containsMatchIn(it) }?.let { "mentions:\"$it\"" }
