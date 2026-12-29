package gg.rooftop.Rooftop.core.model

/** What going to a room shows: its [conversation], or else the voice room to look at before one walks in. */
data class RoomShown(val conversation: String?, val looked: String? = null)

/**
 * A voice room without a conversation of its own has nothing to read: the server refuses its history. It is looked at, and
 * only a tap on « Join » enters it (`src/app/chat/conversations.ts` `goToRoom`). A room not known yet is taken for a conversation.
 */
fun List<Channel>.shownFor(room: String): RoomShown {
    val seen = firstOrNull { it.id == room || it.textId == room } ?: return RoomShown(room)
    return if (seen.kind == "voice" && seen.textId.isNullOrBlank()) RoomShown(null, seen.id) else RoomShown(seen.effectiveTextId)
}

/** What [room] is called, null until its server tells it. */
fun List<Channel>.nameOf(room: String): String? = firstOrNull { it.id == room || it.textId == room }?.name?.takeIf { it.isNotBlank() }

/** Whether [room] is one of them, by its own id or by its conversation's. */
fun List<Channel>.know(room: String): Boolean = any { it.id == room || it.textId == room }

/**
 * A room a link or a notification leads to, until its server says whether it is there. [key] opens it when it is locked,
 * [message] is the one to show in it. [look]: a voice room to look at, even when it has a conversation.
 */
class RoomAsked(val base: String, val room: String, val key: String? = null, val message: Long? = null, val look: Boolean = false)

enum class RoomStep { OPEN, UNLOCK, GONE }

/** What to do of [asked] among the rooms the server just told. */
fun List<Channel>.stepTo(asked: RoomAsked): RoomStep = when {
    know(asked.room) -> RoomStep.OPEN
    asked.key != null -> RoomStep.UNLOCK
    else -> RoomStep.GONE
}
