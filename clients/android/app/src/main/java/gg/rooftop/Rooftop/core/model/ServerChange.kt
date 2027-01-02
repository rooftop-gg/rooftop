package gg.rooftop.Rooftop.core.model

import java.text.BreakIterator
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** The limits of `shared/protocol/text.ts`. */
const val SERVER_NAME_MAX = 32
const val SERVER_ABOUT_MAX = 140
const val SERVER_RULE_MAX = 200
const val SERVER_RULES_MAX = 10

/** Every blank `\s` knows in the server's language, the unbreakable one too. */
private val SPACES = Regex("[\\s\\u00A0\\u1680\\u2000-\\u200A\\u2028\\u2029\\u202F\\u205F\\u3000\\uFEFF]+")

/** One line, cut at [max] between two characters as one sees them, as the server keeps it. */
internal fun oneLine(raw: String, max: Int): String {
    val line = raw.replace(SPACES, " ").trim()
    if (line.length <= max) return line
    val cuts = BreakIterator.getCharacterInstance().apply { setText(line) }
    val end = if (cuts.isBoundary(max)) max else cuts.preceding(max)
    return line.substring(0, end).trimEnd()
}

/** What is written one rule per line, as the server keeps it. */
internal fun rulesOf(raw: String): List<String> =
    raw.lines().map { oneLine(it, SERVER_RULE_MAX) }.filter { it.isNotEmpty() }.take(SERVER_RULES_MAX)

/** A server of before `access` says it through `invitation` alone. */
fun ServerInfo.isPrivate(): Boolean = if (access != null) access.equals("private", ignoreCase = true) else invitation

/** What one may do in the settings of a server, as the web decides it (`src/app/spaces/space-menu.ts`). */
data class ServerRights(
    val general: Boolean,
    val access: Boolean,
    val resetLink: Boolean,
    val roles: Boolean = false,
    val categories: Boolean,
    val bans: Boolean,
    val delete: Boolean,
    /** Emojis, away room or log: set on the web or a computer. */
    val elsewhere: Boolean,
    /** Owner-only self-hosted VPS controls (standalone servers only). */
    val hosting: Boolean = false,
) {
    val any: Boolean get() = general || roles || categories || bans || hosting || delete
}

fun serverRights(
    caps: PlaceCapabilities?,
    info: ServerInfo,
    slug: String = "",
    isOwner: Boolean = false,
): ServerRights {
    val can = caps ?: PlaceCapabilities()
    return ServerRights(
        general = can.manageServer,
        access = can.manageServer && !info.open,
        resetLink = can.manageServer && info.invitation,
        roles = can.manageRoles,
        categories = can.manageChannels,
        bans = can.banMembers || can.removeMembers,
        delete = !isCustomSpaceSlug(slug) && can.deleteServer && (info.removable ?: info.invitation),
        elsewhere = can.manageAfk || can.manageEmojis || can.viewAuditLog,
        hosting = info.standalone && isOwner,
    )
}

/** What the server shows now: a change is made once this holds it. */
data class ServerShown(
    val info: ServerInfo,
    val categories: List<Category> = emptyList(),
    val members: List<Member> = emptyList(),
    val invite: String? = null,
    val channels: List<Channel> = emptyList(),
    val roles: List<Role> = emptyList(),
)

/** One change asked of a server: the message it sends, and how one knows it was made. */
sealed interface ServerChange {
    val message: JsonObject
    fun madeIn(now: ServerShown): Boolean

    data class Name(val name: String) : ServerChange {
        override val message get() = server { put("name", name) }
        override fun madeIn(now: ServerShown) = now.info.name == name
    }

    data class About(val about: String) : ServerChange {
        override val message get() = server { put("about", about) }
        override fun madeIn(now: ServerShown) = now.info.about.orEmpty() == about
    }

    data class Rules(val rules: List<String>) : ServerChange {
        override val message get() = server { put("rules", buildJsonArray { rules.forEach { add(JsonPrimitive(it)) } }) }
        override fun madeIn(now: ServerShown) = now.info.rules == rules
    }

    data class Access(val private: Boolean) : ServerChange {
        override val message get() = server { put("access", if (private) "private" else "public") }
        override fun madeIn(now: ServerShown) = now.info.isPrivate() == private
    }

    /** null takes the logo away. */
    data class Logo(val file: String?) : ServerChange {
        override val message get() = server { put("icon", file?.let(::JsonPrimitive) ?: JsonNull) }
        override fun madeIn(now: ServerShown) = now.info.icon.orEmpty() == file.orEmpty()
    }

    data class NewLink(val before: String?) : ServerChange {
        override val message get() = server { put("newInvite", true) }
        override fun madeIn(now: ServerShown) = !now.invite.isNullOrBlank() && now.invite != before
    }

    /** The server takes no topic with a new room: it is said once the room is there ([topicFor]). */
    data class NewRoom(val kind: String, val name: String, val topic: String, val categoryId: String?, val closed: Boolean, val before: Set<String>) : ServerChange {
        override val message get() = message("channel") {
            put("op", "create")
            put("name", name)
            put("kind", kind)
            put("ephemeral", false)
            if (closed) put("closed", true)
            categoryId?.let { put("categoryId", it) }
        }
        fun roomIn(now: ServerShown): Channel? = now.channels.firstOrNull { it.kind == kind && it.id !in before && it.name.equals(name, ignoreCase = true) }
        fun topicFor(now: ServerShown): Topic? = topic.takeIf { it.isNotEmpty() }?.let { said -> roomIn(now)?.let { Topic(it.id, said) } }
        override fun madeIn(now: ServerShown) = roomIn(now) != null
    }

    data class NewCategory(val name: String, val before: Set<String>) : ServerChange {
        override val message get() = buildJsonObject {
            put("t", "category")
            put("op", "create")
            put("name", name)
        }
        override fun madeIn(now: ServerShown) = now.categories.any { it.name == name && it.id !in before }
    }

    data class RenameCategory(val id: String, val name: String) : ServerChange {
        override val message get() = buildJsonObject {
            put("t", "category")
            put("op", "rename")
            put("id", id)
            put("name", name)
        }
        override fun madeIn(now: ServerShown) = now.categories.any { it.id == id && it.name == name }
    }

    data class Unban(val member: String) : ServerChange {
        override val message get() = buildJsonObject {
            put("t", "moderate")
            put("op", "unban")
            put("member", member)
        }
        override fun madeIn(now: ServerShown) = now.members.any { it.id == member && !it.banned }
    }

    data class CreateRole(
        val name: String,
        val color: String,
        val hoist: Boolean,
        val perms: Int,
        val before: Set<String>,
    ) : ServerChange {
        override val message get() = message("role") {
            put("op", "create")
            put("name", name)
            put("color", color)
            put("hoist", hoist)
            put("perms", perms)
            put("permsV2", true)
        }
        override fun madeIn(now: ServerShown) = now.roles.any { it.id !in before && it.name.equals(name, ignoreCase = true) }
    }

    data class UpdateRole(
        val id: String,
        val name: String,
        val color: String,
        val hoist: Boolean,
        val perms: Int,
    ) : ServerChange {
        override val message get() = message("role") {
            put("op", "update")
            put("id", id)
            put("name", name)
            put("color", color)
            put("hoist", hoist)
            put("perms", perms)
            put("permsV2", true)
        }
        override fun madeIn(now: ServerShown) = now.roles.any {
            it.id == id && it.name == name && it.color.equals(color, ignoreCase = true) && it.hoist == hoist && it.perms == perms
        }
    }

    data class DeleteRole(val id: String) : ServerChange {
        override val message get() = message("role") {
            put("op", "delete")
            put("id", id)
        }
        override fun madeIn(now: ServerShown) = now.roles.none { it.id == id }
    }

    /** Made once the server is gone from one's list: its connection alone also drops with the network. */
    data object Delete : ServerChange {
        override val message get() = server { put("remove", true) }
        override fun madeIn(now: ServerShown) = false
    }

    /** A change of one room, not of the whole server. */
    sealed interface OfRoom : ServerChange {
        val room: String
        fun roomIn(now: ServerShown): Channel? = now.channels.firstOrNull { it.id == room }
    }

    data class RenameRoom(override val room: String, val name: String) : OfRoom {
        override val message get() = message("channel") {
            put("op", "rename")
            put("id", room)
            put("name", name)
        }
        override fun madeIn(now: ServerShown) = roomIn(now)?.name == name
    }

    data class Banner(override val room: String, val file: String?) : OfRoom {
        override val message get() = message("roomcfg") {
            put("channel", room)
            put("banner", file?.let { JsonPrimitive(it) } ?: JsonNull)
        }
        override fun madeIn(now: ServerShown) = roomIn(now)?.let { it.banner == file } == true
    }

    data class Topic(override val room: String, val topic: String) : OfRoom {
        override val message get() = message("topic") {
            put("channel", room)
            put("topic", topic)
        }
        override fun madeIn(now: ServerShown) = roomIn(now)?.let { it.topic.orEmpty() == topic } == true
    }

    data class Who(override val room: String, val who: RoomWho) : OfRoom {
        override val message get() = message("role") {
            put("op", "access")
            put("channel", room)
            put("who", who.wire)
        }
        override fun madeIn(now: ServerShown) = roomIn(now)?.let { RoomWho.of(it.access) == who } == true
    }

    /** One box of a role, or of the guests. */
    data class Box(override val room: String, val line: String, val box: RoomBox, val on: Boolean) : OfRoom {
        override val message get() = message("role") {
            put("op", "cell")
            put("channel", room)
            put("targetId", line)
            put("perm", box.bit)
            put("on", on)
        }
        override fun madeIn(now: ServerShown) = roomIn(now)?.let { RoomAccess(it, now.roles, null).holds(line, box) == on } == true
    }

    /** The key of a private room, given to a member or taken back. */
    data class Key(override val room: String, val member: String, val given: Boolean) : OfRoom {
        override val message get() = message("roomcfg") {
            put("channel", room)
            put(if (given) "grant" else "revoke", member)
        }
        override fun madeIn(now: ServerShown) = roomIn(now)?.let { (member in it.keys) == given } == true
    }

    /** Another key in the room's link: the old link opens nothing any more. */
    class NewRoomLink(override val room: String, private val before: String?) : OfRoom {
        override val message get() = message("roomcfg") {
            put("channel", room)
            put("rotateKey", true)
        }
        override fun madeIn(now: ServerShown) = roomIn(now)?.inviteCode.let { !it.isNullOrEmpty() && it != before }
    }

    data class UnbanFromRoom(override val room: String, val member: String) : OfRoom {
        override val message get() = message("room") {
            put("op", "unban")
            put("channel", room)
            put("member", member)
        }
        override fun madeIn(now: ServerShown) = roomIn(now)?.let { member !in it.bans } == true
    }

    data class DeleteRoom(override val room: String) : OfRoom {
        override val message get() = message("channel") {
            put("op", "delete")
            put("id", room)
        }
        override fun madeIn(now: ServerShown) = roomIn(now) == null
    }
}

private fun server(fields: JsonObjectBuilder.() -> Unit): JsonObject = message("server", fields)

private fun message(t: String, fields: JsonObjectBuilder.() -> Unit): JsonObject = buildJsonObject {
    put("t", t)
    fields()
}

/** The change sent and not answered yet. One at a time: a refusal does not say which one it is about. */
class ServerChangeWait {
    data class Asked(val base: String, val change: ServerChange, val done: (ServerAnswer) -> Unit)

    var asked: Asked? = null
        private set

    fun ask(base: String, change: ServerChange, done: (ServerAnswer) -> Unit): Boolean {
        if (asked != null) return false
        asked = Asked(base, change, done)
        return true
    }

    fun shown(base: String, now: ServerShown) {
        if (asked?.let { it.base == base && it.change.madeIn(now) } == true) end(ServerAnswer.Made)
    }

    /** The servers one is in, told again. */
    fun servers(slugsAt: Set<String>) {
        if (asked?.let { it.change is ServerChange.Delete && it.base !in slugsAt } == true) end(ServerAnswer.Made)
    }

    /** True when it was about this change. One about a message or a room names it. */
    fun refused(base: String, code: String, channel: String?, nonce: String?): Boolean {
        if (asked?.base != base || channel != null || nonce != null) return false
        end(ServerAnswer.Refused(code))
        return true
    }

    /** No answer, or the server was left. */
    fun silent() = end(ServerAnswer.Silent)

    private fun end(answer: ServerAnswer) {
        val was = asked ?: return
        asked = null
        was.done(answer)
    }
}

sealed interface ServerAnswer {
    data object Made : ServerAnswer
    data class Refused(val code: String) : ServerAnswer
    data object Silent : ServerAnswer
}
