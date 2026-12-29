package gg.rooftop.Rooftop.core.model

/** The line of those who came by a link, without an account (`shared/roles.ts` `GUEST_TARGET`). */
const val GUEST_LINE = "guest"

/** What a line of « Qui peut » opens in a room, with the bits of `shared/roles.ts` `PERM`. */
enum class RoomBox(val bit: Int) { SEE(1 shl 12), WRITE(1 shl 4), SPEAK(1 shl 8), SHARE(1 shl 9) }

private const val MANAGE_CHANNELS = 1 shl 0
private const val GUEST_PERMS = (1 shl 4) or (1 shl 8) or (1 shl 9)
private const val MEMBER_PERMS = GUEST_PERMS or (1 shl 2) or (1 shl 5)
private const val MOD_PERMS = MEMBER_PERMS or MANAGE_CHANNELS or (1 shl 3) or (1 shl 6) or (1 shl 7) or (1 shl 10) or (1 shl 11)
private const val ALL_PERMS = (1 shl 12) - 1

private const val OWNER = "owner"
private const val ADMIN = "admin"
private const val MOD = "mod"
private const val MEMBER = "member"
private val STAFF = setOf(OWNER, ADMIN, MOD)

/**
 * A room's « Accès » as `shared/roles.ts` reads it (`accessCell`, `mayChangeAccess`): what each role may do there, and
 * which boxes [me] may change. The server alone decides: this only greys what it would refuse.
 */
class RoomAccess(private val room: Channel, private val roles: List<Role>, private val me: Member?) {
    private val who = RoomWho.of(room.access)
    private val maker = room.owner?.ifEmpty { null }
    private val usual = roles.firstOrNull { it.isDefault } ?: roles.firstOrNull { it.id == MEMBER }

    val boxes: List<RoomBox> = if (room.kind == "voice") RoomBox.entries else listOf(RoomBox.SEE, RoomBox.WRITE)

    /** The roles from the highest, the server's owner aside; the guests' line comes after. */
    val lines: List<Role> = roles.filter { it.id != OWNER }.sortedByDescending { it.position }

    fun holds(line: String, box: RoomBox): Boolean {
        if (line in STAFF) return true
        if (line == GUEST_LINE) {
            val own = said(setOf(GUEST_LINE), box)
            if (box == RoomBox.SEE) return who != RoomWho.ROLES && own != false
            return own ?: (!(box == RoomBox.WRITE && room.readonly) && GUEST_PERMS has box)
        }
        val own = said(setOf(line), box) ?: if (line != (usual?.id ?: MEMBER)) said(setOf(MEMBER), box) else null
        if (box == RoomBox.SEE) return if (who == RoomWho.ALL) own != false else own == true
        val perms = (roles.firstOrNull { it.id == line }?.perms ?: 0) or (usual?.perms ?: MEMBER_PERMS)
        return own ?: (!(box == RoomBox.WRITE && room.readonly) && perms has box)
    }

    fun mayChange(line: String, box: RoomBox): Boolean {
        val me = me ?: return false
        val runs = if (maker != null) owns(me) else owns(me) || ADMIN in me.roleIds
        if (!runs && (maker != null || perms(me) and MANAGE_CHANNELS == 0)) return false
        val rank = if (line == GUEST_LINE) {
            val top = if (maker != null) maker == me.id else runs
            if (box == RoomBox.SEE && (!top || who == RoomWho.ROLES)) return false
            Int.MIN_VALUE
        } else {
            val role = roles.firstOrNull { it.id == line }?.takeIf { it.id !in STAFF } ?: return false
            if (role.isDefault) 0 else role.position
        }
        return rank < rankOf(me) && can(me, box)
    }

    /** Who was given the key, its maker aside. */
    fun keyHolders(members: List<Member>): List<Member> = room.keys.mapNotNull { id -> members.firstOrNull { it.id == id && it.id != maker } }

    /** One's friends here who have no key yet. [friends]: their handles. */
    fun mayReceiveKey(members: List<Member>, friends: Set<String>): List<Member> = members.filter {
        it.player && !it.bot && !it.left && !it.banned && it.accountHandle?.lowercase() in friends &&
            it.id !in room.keys && it.id !in room.bans && it.id != maker && it.id != me?.id
    }

    private infix fun Int.has(box: RoomBox) = this and box.bit != 0

    /** What the boxes of these lines say together: a no wins. null when none says anything. */
    private fun said(lines: Set<String>, box: RoomBox, kind: String = "role"): Boolean? {
        val told = room.overrides.filter { it.targetKind == kind && it.targetId in lines }
        return if (told.any { it.deny has box }) false else if (told.any { it.allow has box }) true else null
    }

    private fun ownsServer(one: Member) = one.platformOwner || one.admin || OWNER in one.roleIds
    private fun owns(one: Member) = ownsServer(one) || maker == one.id

    private fun roleIds(one: Member): Set<String> = buildSet {
        addAll(one.roleIds)
        if (one.admin) add(OWNER)
        if (one.mod && ADMIN !in this) add(MOD)
        if (one.player || isNotEmpty()) add(usual?.id ?: MEMBER)
    }

    private fun perms(one: Member): Int {
        val ids = roleIds(one)
        val held = roles.filter { it.id in ids }
        return when {
            ownsServer(one) || ADMIN in ids -> ALL_PERMS
            ids.isEmpty() -> GUEST_PERMS
            held.isNotEmpty() -> held.fold(0) { all, role -> all or role.perms }
            else -> if (MOD in ids) MOD_PERMS else MEMBER_PERMS
        }
    }

    private fun rankOf(one: Member): Int {
        if (one.platformOwner || maker == one.id || (maker == null && ownsServer(one))) return Int.MAX_VALUE
        if (ownsServer(one)) return 100
        val ids = roleIds(one)
        if (ids.isEmpty()) return -1
        val top = roles.filter { it.id in ids }.maxOfOrNull { it.position } ?: 0
        return if (top > 0) top else if (ADMIN in ids) 80 else if (MOD in ids) 60 else 0
    }

    /** Whether [one] holds that right in the room (`canIn`): nobody gives what they do not have. */
    private fun can(one: Member, box: RoomBox): Boolean {
        if (one.platformOwner || maker == one.id) return true
        val ids = roleIds(one)
        val admin = ownsServer(one) || ADMIN in ids
        if (admin && (maker == null || box != RoomBox.SEE)) return true
        if ((maker == null && MOD in ids) || one.id in room.mods) return true
        val told = said(setOf(one.id), box, "member") ?: said(ids.ifEmpty { setOf(GUEST_LINE) } - MEMBER, box) ?: said(setOf(MEMBER) intersect ids, box)
        if (box == RoomBox.SEE) return when (who) {
            RoomWho.ALL -> told != false
            RoomWho.ROLES -> ids.isNotEmpty() && told == true
            RoomWho.KEY -> told ?: (one.id in room.keys)
        }
        return told ?: (!(box == RoomBox.WRITE && room.readonly && MOD !in ids) && perms(one) has box)
    }
}
