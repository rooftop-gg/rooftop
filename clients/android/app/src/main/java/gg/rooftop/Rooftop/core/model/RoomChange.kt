package gg.rooftop.Rooftop.core.model

import java.net.URLEncoder
import java.util.Calendar
import java.util.TimeZone
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** The limit of `shared/protocol/text.ts`. */
const val ROOM_TOPIC_MAX = 120

/** Who comes in a room, as the web says it (`shared/roles.ts` `accessWho`). */
enum class RoomWho(val wire: String) {
    ALL("all"), ROLES("roles"), KEY("key");

    companion object {
        fun of(wire: String?): RoomWho = entries.firstOrNull { it.wire == wire } ?: ALL
    }
}

/** What rings in a room (`shared/home.ts` `RoomNotifyMode`). */
enum class RoomNotify(val wire: String) {
    ALL("all"), MENTIONS("mentions"), MUTED("muted");

    companion object {
        fun of(wire: String?): RoomNotify? = entries.firstOrNull { it.wire == wire }
    }
}

/** The server's away room (`shared/protocol/voice.ts` `isAfkChannel`). */
fun Channel.isAway(info: ServerInfo): Boolean =
    (!info.afkChannelId.isNullOrBlank() && id == info.afkChannelId) || name.trim().equals("afk", ignoreCase = true)

/** The room of a conversation: a voice room, for its text. */
fun List<Channel>.roomOfConversation(id: String): Channel? =
    firstOrNull { it.kind == "voice" && it.textId == id } ?: firstOrNull { it.id == id }

/** What one may do in the settings of a room, as the web decides it (`src/app/spaces/room-modal.ts`). */
data class RoomRights(
    val rename: Boolean,
    val topic: Boolean,
    val link: Boolean,
    val access: Boolean,
    /** Who comes in may be changed, not only read. */
    val changeWho: Boolean,
    val lock: Boolean,
    val bans: Boolean,
    val delete: Boolean,
    /** Voice, reports or webhooks: set on the web or a computer. */
    val elsewhere: Boolean,
)

fun roomRights(room: Channel, info: ServerInfo): RoomRights {
    val can = room.caps ?: ChannelCapabilities()
    val away = room.isAway(info)
    val access = can.manageAccess && !away
    val changeWho = access && can.changeAccessMode
    return RoomRights(
        rename = can.rename,
        topic = can.edit,
        // A room made before its members could no longer invite keeps that rule: only who leads it hands its link out.
        link = (!room.noInvite || can.moderate) && !away,
        access = access,
        changeWho = changeWho,
        lock = changeWho && can.lockWithKey,
        bans = can.moderate,
        delete = can.delete,
        elsewhere = can.edit || can.moderate || can.manageWebhooks,
    )
}

/** The server's link, opening this room, with its key for who may hand it out (`src/app/voice/calls.ts` `roomLink`). */
fun roomLink(server: String, room: Channel): String {
    fun plain(text: String) = URLEncoder.encode(text, "UTF-8").replace("+", "%20")
    val key = room.inviteCode?.takeIf { it.isNotEmpty() }?.let { "&rk=${plain(it)}" }.orEmpty()
    val invite = server.substringAfter('#', "")
    if (invite.isEmpty()) return "${server.substringBefore('#')}#r=${plain(room.id)}$key"
    return "${server.substringBefore('#')}#${if ('=' in invite) invite else "i=$invite"}&r=${plain(room.id)}$key"
}

/** What a room's setting says now: a cut for a while is over at `until`, and the room is back to what it was. */
fun RoomPref.modeAt(nowMs: Long): RoomNotify =
    RoomNotify.of(if (until != null && until <= nowMs) back else notify) ?: RoomNotify.ALL

fun RoomPref.cutUntil(nowMs: Long): Long? = until?.takeIf { nowMs < it }

/** The setting as the server will keep it: cut again, a room goes back to what it was before the first cut. */
fun roomPrefSet(room: String, notify: RoomNotify, until: Long?, was: RoomPref?, usual: RoomNotify, nowMs: Long): RoomPref {
    val kept = was ?: RoomPref(room)
    if (until == null) return kept.copy(notify = notify.wire, until = null, back = null)
    val back = when {
        was == null -> usual
        was.cutUntil(nowMs) != null -> RoomNotify.of(was.back) ?: usual
        else -> was.modeAt(nowMs)
    }
    return kept.copy(notify = notify.wire, until = until, back = back.wire)
}

fun roomPrefMessage(pref: RoomPref): JsonObject = buildJsonObject {
    put("t", "roompref")
    put("room", pref.room)
    put("notify", pref.notify)
    pref.until?.let { put("until", it) }
}

/** « Couper pendant »: as long as on the web (`shared/home.ts` `snoozeEnd`). */
enum class RoomCut {
    QUARTER, HOUR, NIGHT, TOMORROW;

    fun end(nowMs: Long, zone: TimeZone = TimeZone.getDefault()): Long = when (this) {
        QUARTER -> nowMs + 15 * 60_000L
        HOUR -> nowMs + 60 * 60_000L
        NIGHT -> nowMs + 8 * 60 * 60_000L
        TOMORROW -> {
            val end = Calendar.getInstance(zone).apply { timeInMillis = nowMs }
            // Chosen in the small hours, that is this very morning.
            if (end.get(Calendar.HOUR_OF_DAY) >= 4) end.add(Calendar.DAY_OF_MONTH, 1)
            end.set(Calendar.HOUR_OF_DAY, 8)
            for (field in listOf(Calendar.MINUTE, Calendar.SECOND, Calendar.MILLISECOND)) end.set(field, 0)
            end.timeInMillis
        }
    }
}
