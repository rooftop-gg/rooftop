package gg.rooftop.Rooftop.ui

import gg.rooftop.Rooftop.core.model.Channel
import gg.rooftop.Rooftop.core.model.MutualServer
import gg.rooftop.Rooftop.core.model.Person
import gg.rooftop.Rooftop.core.model.SpaceEntry
import gg.rooftop.Rooftop.core.model.WhereInfo
import gg.rooftop.Rooftop.core.model.isAway
import gg.rooftop.Rooftop.core.model.roomLink
import gg.rooftop.Rooftop.core.model.slugAt
import gg.rooftop.Rooftop.voice.LiveVoiceState

/** The room a friend is in, that one may walk into: not the one we already are in (`src/app/chat/dm-info.ts`). */
internal fun roomToJoin(friend: Person, voice: LiveVoiceState): WhereInfo? =
    friend.where?.takeIf { friend.online && !it.roomId.isNullOrBlank() && !(voice.active && voice.targetId == it.roomId) }

/** Where a friend can be asked to come: the room one is in, or else a choice among those of the server on screen. */
internal data class RoomInvites(val live: Channel? = null, val rooms: List<Channel> = emptyList())

internal fun roomInvites(space: ActiveSpaceState, voice: LiveVoiceState): RoomInvites {
    if (!space.connected) return RoomInvites()
    val texts = space.channels.mapNotNullTo(HashSet()) { it.textId }
    val rooms = space.channels.filter { (it.kind == "voice" || (it.kind == "text" && it.id !in texts)) && !it.isAway(space.info) }.sortedBy { it.position }
    val live = rooms.firstOrNull { voice.active && !voice.isDmCall && voice.serverBase == space.baseUrl && it.id == voice.targetId }
    return if (live != null) RoomInvites(live) else RoomInvites(rooms = rooms)
}

/** What is written in the conversation. [line]: « Viens dans {0}, sur {1} : ». */
internal fun roomInvite(line: String, room: Channel, server: String, serverLink: String): String =
    line.replace("{0}", room.name.trim()).replace("{1}", server.ifBlank { "Rooftop" }) + " " + roomLink(serverLink, room)

/** As the list of the servers draws it. Its address says which one it is, never its name. */
internal fun MutualServer.entry(frontUrl: String): SpaceEntry =
    SpaceEntry(slug = slugAt(address, frontUrl, emptyList(), emptyList()).orEmpty(), name = name, icon = icon, customUrl = address)
