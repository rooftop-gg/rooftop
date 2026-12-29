package gg.rooftop.Rooftop.core.model

import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

private val SPOILER = Regex("\\|\\|[^|]+\\|\\|")

/**
 * The link of a message's card, null when it has none. A message that travels encrypted never has one: neither the
 * server nor the site it links to is told what it says.
 */
fun cardLinkOf(text: String, encrypted: Boolean): String? = if (encrypted) null else cardLink(text)

/**
 * The link a message shows a card for: its first one. Not one written `<link>` or under a spoiler, nor a Rooftop
 * invite, whose key stays between the two people.
 */
private fun cardLink(text: String): String? =
    messageLinks(text.replace(SPOILER, " ")).firstOrNull { it.href != null && !it.suppressed && !isInvite(it.href) }?.href

/** An invite this app opens itself, rather than the browser when the phone was not told the site's links are ours. */
fun opensHere(href: String, siteUrl: String): Boolean = isInvite(href) && parseInviteLinkOrCode(href, siteUrl) != null

private fun isInvite(href: String): Boolean {
    val url = href.toHttpUrlOrNull() ?: return false
    if (url.host != "rooftop.gg" && !url.host.endsWith(".rooftop.gg")) return false
    return url.encodedPath.startsWith("/i/") || url.encodedPath.startsWith("/u/") || url.encodedPath == "/join"
}

/** What the server is asked about: never what follows « # », where a site may keep a key. */
fun previewTarget(href: String): String? = href.toHttpUrlOrNull()?.newBuilder()?.fragment(null)?.build()?.toString()

/** A card's picture comes from anywhere: only over https, and never from this network. */
fun safeRemotePicture(raw: String?): String? {
    val url = raw?.trim()?.toHttpUrlOrNull() ?: return null
    if (!url.isHttps || url.username.isNotEmpty() || url.password.isNotEmpty()) return null
    val host = url.host
    val address = host.contains(':') || host.all { it.isDigit() || it == '.' }
    if (address || !host.contains('.') || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) return null
    return url.toString()
}

/** Previews already asked for: scrolling back over a link asks nothing again, a miss is asked again a little later. */
class LinkPreviews(private val now: () -> Long = System::currentTimeMillis) {
    private class Entry(val preview: LinkPreview?, val at: Long)

    private val held = object : LinkedHashMap<String, Entry>(64, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, Entry>?) = size > MAX
    }

    @Synchronized
    fun known(href: String): LinkPreview? = held[href]?.preview

    @Synchronized
    fun shouldAsk(href: String): Boolean {
        val entry = held[href] ?: return true
        return entry.preview == null && now() - entry.at >= RETRY_MS
    }

    @Synchronized
    fun keep(href: String, preview: LinkPreview?) {
        held[href] = Entry(preview, now())
    }

    @Synchronized
    fun clear() = held.clear()

    companion object {
        const val MAX = 500
        const val RETRY_MS = 30_000L
    }
}
