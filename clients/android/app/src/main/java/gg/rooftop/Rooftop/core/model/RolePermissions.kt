package gg.rooftop.Rooftop.core.model

/**
 * Canonical server role permission bitmask and hierarchy policy matching `shared/roles.ts`
 * and `server/place/messages/roles.ts` (`permsV2 = true`).
 */
object RolePerm {
    // General (bits 0..3)
    const val MANAGE_CHANNELS = 1 shl 0
    const val MANAGE_ROLES = 1 shl 1
    const val CREATE_INVITE = 1 shl 2
    const val VIEW_MOD_LOG = 1 shl 3

    // Text (bits 4..7)
    const val SEND_MESSAGES = 1 shl 4
    const val ATTACH_FILES = 1 shl 5
    const val PIN_MESSAGES = 1 shl 6
    const val MANAGE_MESSAGES = 1 shl 7

    // Voice & Moderation (bits 8..11 + bit 13)
    const val CONNECT_SPEAK = 1 shl 8
    const val STREAM_VIDEO = 1 shl 9
    const val MODERATE_VOICE = 1 shl 10
    const val TIMEOUT_BAN = 1 shl 11
    const val TIMEOUT = 1 shl 13

    const val ALL = MANAGE_CHANNELS or MANAGE_ROLES or CREATE_INVITE or VIEW_MOD_LOG or
        SEND_MESSAGES or ATTACH_FILES or PIN_MESSAGES or MANAGE_MESSAGES or
        CONNECT_SPEAK or STREAM_VIDEO or MODERATE_VOICE or TIMEOUT or TIMEOUT_BAN

    const val DEFAULT_MEMBER = CREATE_INVITE or SEND_MESSAGES or ATTACH_FILES or CONNECT_SPEAK or STREAM_VIDEO
    const val DEFAULT_TRIAL_MOD = DEFAULT_MEMBER or VIEW_MOD_LOG or PIN_MESSAGES or MANAGE_MESSAGES or MODERATE_VOICE or TIMEOUT
    const val DEFAULT_MOD = DEFAULT_TRIAL_MOD or TIMEOUT_BAN or MANAGE_CHANNELS
}

const val ROLE_NAME_MAX = 32
const val ROLES_MAX = 32

val ROLE_SWATCHES: List<Pair<String, String>> = listOf(
    "Uncommon" to "#1EFF00",
    "Artifact" to "#E6CC80",
    "Heirloom" to "#00CCFF",
    "Mythic" to "#FF5468",
    "Rose" to "#F48CBA",
    "Ambre" to "#FBBF24",
    "Jade" to "#2EE69C",
    "Acier" to "#94A3B8",
)

enum class RolePermGroup { GENERAL, TEXT, VOICE_MOD }

data class RolePermSpec(
    val bit: Int,
    val fr: String,
    val en: String,
    val group: RolePermGroup,
)

val SERVER_ROLE_PERM_SPECS: List<RolePermSpec> = listOf(
    RolePermSpec(RolePerm.MANAGE_CHANNELS, "Gérer les salons", "Manage channels", RolePermGroup.GENERAL),
    RolePermSpec(RolePerm.MANAGE_ROLES, "Gérer les rôles", "Manage roles", RolePermGroup.GENERAL),
    RolePermSpec(RolePerm.CREATE_INVITE, "Créer des invitations", "Create invites", RolePermGroup.GENERAL),
    RolePermSpec(RolePerm.VIEW_MOD_LOG, "Voir le journal de modération", "View moderation log", RolePermGroup.GENERAL),
    RolePermSpec(RolePerm.SEND_MESSAGES, "Envoyer des messages", "Send messages", RolePermGroup.TEXT),
    RolePermSpec(RolePerm.ATTACH_FILES, "Envoyer des fichiers", "Attach files", RolePermGroup.TEXT),
    RolePermSpec(RolePerm.PIN_MESSAGES, "Épingler des messages", "Pin messages", RolePermGroup.TEXT),
    RolePermSpec(RolePerm.MANAGE_MESSAGES, "Supprimer des messages", "Delete messages", RolePermGroup.TEXT),
    RolePermSpec(RolePerm.CONNECT_SPEAK, "Parler en vocal", "Connect & speak", RolePermGroup.VOICE_MOD),
    RolePermSpec(RolePerm.STREAM_VIDEO, "Caméra et partage d'écran", "Camera & screen share", RolePermGroup.VOICE_MOD),
    RolePermSpec(RolePerm.MODERATE_VOICE, "Modérer le vocal (muter, expulser)", "Moderate voice (mute, kick)", RolePermGroup.VOICE_MOD),
    RolePermSpec(RolePerm.TIMEOUT, "Mettre en pause", "Timeout members", RolePermGroup.VOICE_MOD),
    RolePermSpec(RolePerm.TIMEOUT_BAN, "Exclure et bannir", "Kick & ban members", RolePermGroup.VOICE_MOD),
)

fun isServerOwner(actor: Member?): Boolean =
    actor != null && (actor.admin || actor.platformOwner || "owner" in actor.roleIds)

fun highestRolePosition(actor: Member?, roles: List<Role>): Int {
    if (actor == null) return -1
    if (isServerOwner(actor)) return Int.MAX_VALUE
    val byId = roles.associateBy { it.id }
    val held = actor.roleIds.mapNotNull { byId[it]?.position }.maxOrNull()
    val defaultPos = roles.firstOrNull { it.isDefault }?.position ?: 0
    return held ?: defaultPos
}

fun actorPermMask(actor: Member?, roles: List<Role>): Int {
    if (actor == null) return 0
    if (isServerOwner(actor)) return RolePerm.ALL
    val byId = roles.associateBy { it.id }
    var mask = roles.firstOrNull { it.isDefault }?.perms ?: RolePerm.DEFAULT_MEMBER
    for (rid in actor.roleIds) {
        val r = byId[rid] ?: continue
        if (r.id == "admin") return RolePerm.ALL
        mask = mask or r.perms
    }
    return mask
}

/** Matches `shared/roles.ts` `canManageRole`: server always re-checks authoritatively. */
fun canManageRole(actor: Member?, target: Role, roles: List<Role>): Boolean {
    if (actor == null) return false
    if (target.id == "owner") return false
    if (isServerOwner(actor)) return true
    val mask = actorPermMask(actor, roles)
    if ((mask and RolePerm.MANAGE_ROLES) == 0) return false
    if (target.id == "admin") return false
    return highestRolePosition(actor, roles) > target.position
}

fun canDeleteRole(actor: Member?, target: Role, roles: List<Role>): Boolean =
    !target.isSystem && canManageRole(actor, target, roles)

/**
 * Toggles [bit] without clearing any unknown permission bits that older/newer server versions may store.
 */
fun toggleRolePerm(currentPerms: Int, bit: Int, turnOn: Boolean): Int =
    if (turnOn) currentPerms or bit else currentPerms and bit.inv()

/**
 * Prevents privilege escalation (granting a bit not held by the actor) and self-lockout from `MANAGE_ROLES`.
 */
fun canToggleRolePerm(
    actor: Member?,
    target: Role?,
    roles: List<Role>,
    currentPerms: Int,
    bit: Int,
    turnOn: Boolean,
): Boolean {
    if (actor == null) return false
    if (target != null && !canManageRole(actor, target, roles)) return false
    if (isServerOwner(actor)) return true
    val held = actorPermMask(actor, roles)
    if ((held and RolePerm.MANAGE_ROLES) == 0) return false
    if (turnOn && (held and bit) == 0) return false
    if (!turnOn && target != null && bit == RolePerm.MANAGE_ROLES && (target.perms and RolePerm.MANAGE_ROLES) != 0) {
        val simulated = roles.map { if (it.id == target.id) it.copy(perms = toggleRolePerm(currentPerms, bit, false)) else it }
        if ((actorPermMask(actor, simulated) and RolePerm.MANAGE_ROLES) == 0) return false
    }
    return true
}
