package gg.rooftop.Rooftop.core.model

import java.text.Normalizer

/** Where shared content can go: a text channel, a friend or a group. */
data class SendPlace(
    /** A channel's server; empty for a conversation. */
    val server: String,
    /** The text channel, the friend or the group. */
    val id: String,
    val label: String,
    /** The server's name, or what the conversation is. */
    val sub: String,
    val avatar: String? = null,
    val status: String? = null,
    /** When something was last said there, or sent from this phone (0: not known). */
    val at: Long = 0L,
) {
    val isDm: Boolean get() = server.isEmpty()
    val isGroup: Boolean get() = isDm && id.startsWith("g:")
    val key: String get() = "${if (isDm) "dm" else "channel"}:$server:$id"
}

/** Every place, the one where something was said last first. */
fun sendPlaces(
    server: String,
    serverName: String,
    channels: List<Channel>,
    friends: List<Person>,
    groups: List<Group>,
    me: String,
    lastSaid: Map<String, Long>,
    sent: Map<String, Long>,
    withFiles: Boolean,
    privately: String,
    group: String,
): List<SendPlace> {
    val here = if (server.isEmpty()) emptyList() else channels
        .filter { it.kind == "text" && it.caps?.write == true && (!withFiles || it.caps.attachFiles) }
        .map { SendPlace(server, it.id, it.name, serverName) }
    val people = friends.filterNot { it.official }
        .map { SendPlace("", it.id, it.shownName, privately, it.avatar, it.effectiveStatus, maxOf(it.lastAt, lastSaid[it.id] ?: 0L)) }
    val several = groups.map { SendPlace("", it.id, it.displayTitle(me), group, it.icon, at = maxOf(it.lastAt, lastSaid[it.id] ?: 0L)) }
    return (here + people + several)
        .map { it.copy(at = maxOf(it.at, sent[it.key] ?: 0L)) }
        .sortedWith(compareByDescending<SendPlace> { it.at }.thenBy { folded(it.label) })
}

/** Those a search keeps: by the place's name or its server's, accents and case aside. */
fun List<SendPlace>.found(query: String): List<SendPlace> {
    val asked = folded(query.trim())
    return if (asked.isEmpty()) this else filter { asked in folded(it.label) || asked in folded(it.sub) }
}

private fun folded(text: String): String =
    Normalizer.normalize(text, Normalizer.Form.NFD).replace(Regex("\\p{Mn}+"), "").lowercase()
