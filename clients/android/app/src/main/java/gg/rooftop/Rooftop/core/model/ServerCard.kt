package gg.rooftop.Rooftop.core.model

/** The address of a server's site, in two parts: its host whole, then what follows it, which may be cut. */
data class SiteParts(val href: String, val host: String, val rest: String)

/** The longest address a server links as its site (`SITE_MAX`). */
private const val SITE_LINK_MAX = 200
private val SITE = Regex("https://([a-z0-9-]+(?:\\.[a-z0-9-]+)+(?::\\d{1,5})?)([/?#]\\S*)?", RegexOption.IGNORE_CASE)

/**
 * A site as its link reads, as `siteParts` of `shared/server-card.ts`. The server keeps it in one form (`https://`, a host
 * in punycode, nobody's name before it): anything else, from a server that is not ours, is no link.
 */
fun siteParts(site: String?): SiteParts? {
    if (site == null || site.length > SITE_LINK_MAX) return null
    val (host, rest) = (SITE.matchEntire(site) ?: return null).destructured
    return SiteParts(site, host.lowercase().removePrefix("www."), rest.trimEnd('/'))
}

/** What a set of rules is told apart by (FNV-1a, 32 bits): the web and the desktop count the same. */
fun rulesStamp(rules: List<String>): String {
    var hash = 0x811c9dc5u
    for (byte in rules.joinToString("\n").toByteArray()) hash = (hash xor byte.toUByte().toUInt()) * 0x01000193u
    return hash.toString(16).padStart(8, '0')
}

/** Where the rules read on a server are kept: that server and whoever is signed in there. */
fun rulesReadKey(base: String, me: String): String = "${base.trim().trimEnd('/').lowercase()}|$me"

/** Whether they lead the whole server, as `isPlaceAdmin` of `shared/roles.ts`: they are not shown the rules they write. */
fun Member.runsServer(): Boolean = admin || platformOwner || "owner" in roleIds || "admin" in roleIds

/**
 * The server whose rules are open, once it said them (on arrival, on return, or changed): [open] is the one of before.
 * They open for whoever has not read these ones, stay open while there are some, and close with the server.
 */
fun rulesOpenAt(open: String?, base: String, connected: Boolean, rules: List<String>, read: String, runsIt: Boolean): String? = when {
    open == base && (!connected || rules.isNotEmpty()) -> open
    connected && open != base && !runsIt && rules.isNotEmpty() && read != rulesStamp(rules) -> base
    else -> null
}

/**
 * Whether the rules' window shows now: over its server alone, never over a call that rings. During a call it covers the
 * microphone and « Leave »: it waits for the end, unless one asked for it (« Rules »).
 */
fun showsRules(open: Boolean, asked: Boolean, onServer: Boolean, ringing: Boolean, inCall: Boolean): Boolean =
    open && onServer && !ringing && (asked || !inCall)

/** Whether the voice room looked at shows now: one thing at a time, a call that rings first, then the rules. */
fun showsLookedRoom(ringing: Boolean, rules: Boolean): Boolean = !ringing && !rules

data class CardNumbers(val online: Int, val members: Int, val voice: Int)

/** The card's numbers: the server's own, else counted live from its members, else none. */
fun cardNumbers(info: ServerInfo, members: List<Member>): CardNumbers? = when {
    info.voice != null -> CardNumbers(info.online, info.members, info.voice)
    members.isEmpty() -> null
    else -> CardNumbers(members.count { it.online }, members.size, members.count { it.voice?.channel != null })
}
