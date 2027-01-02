package gg.rooftop.Rooftop.ui

import gg.rooftop.Rooftop.core.model.ChatMessage
import gg.rooftop.Rooftop.core.model.Member
import gg.rooftop.Rooftop.core.model.Person
import gg.rooftop.Rooftop.core.model.Role
import gg.rooftop.Rooftop.ui.screens.memberProfileBadges
import gg.rooftop.Rooftop.ui.screens.memberProfileRoles
import gg.rooftop.Rooftop.ui.screens.verifiedHandle
import gg.rooftop.Rooftop.voice.LiveVoiceState

enum class PersonStep { CARD, BLOCK, UNFRIEND, REPORT }

/** Whose card is asked for: a member of the server at [base], or an account. [step] is where it opens. */
data class PersonTarget(
    val memberId: String? = null,
    val base: String = "",
    val accountId: String? = null,
    val step: PersonStep = PersonStep.CARD,
)

enum class Relation { SELF, FRIEND, ASKS_ME, ASKED, NONE }

/** What the card shows of someone and what can be done with them, read from the state each time it changes. */
data class PersonCard(
    val name: String,
    val handle: String?,
    val avatar: String?,
    /** Whether [avatar] is the account's, or the server's. */
    val avatarHome: Boolean,
    val profileBanner: String?,
    val color: String?,
    val official: Boolean,
    val status: String,
    val room: String?,
    val mood: String?,
    val team: Boolean,
    val bot: Boolean,
    val badges: List<String>,
    val roles: List<Role>,
    val assignableRoles: List<Role> = emptyList(),
    val relation: Relation,
    /** Their account, once known: only friends, requests, groups and blocked people give it. */
    val accountId: String?,
    /** Whom a friend request goes to. */
    val addHandle: String?,
    /** What the server is told to block or unblock: an account, or `name:` and the handle it verified. */
    val blockId: String?,
    val blocked: Boolean,
    /** Their id in the call one is in with them; null when not in voice together. */
    val voiceId: String?,
    val memberId: String?,
)

private fun List<Person>.named(handle: String?): Person? = handle?.let { h -> firstOrNull { it.name.equals(h, true) } }

/**
 * Someone blocked, among the members of a server: by the account they are signed in with, never by a nickname anyone can
 * take. Any server is believed here, as one that lies only silences someone; naming them to be blocked takes a trusted
 * one ([verifiedHandle]).
 */
internal fun blockedMember(member: Member, blocked: List<Person>): Person? =
    if (!member.player || member.bot) null else blocked.named(member.accountHandle?.trim()?.takeIf { it.isNotEmpty() })

/** A room's lines without those of the people one blocked, the ones already on screen included. */
internal fun linesShown(lines: List<ChatMessage>, members: Map<String, Member>, blocked: List<Person>): List<ChatMessage> =
    if (blocked.isEmpty()) lines else lines.filter { line -> members[line.author]?.let { blockedMember(it, blocked) } == null }

internal fun RooftopUiState.membersAt(base: String): List<Member> = when {
    base.isBlank() -> emptyList()
    base == voiceSpaceBaseUrl && base != activeSpace.baseUrl -> voiceSpaceMembers
    base == activeSpace.baseUrl -> activeSpace.members
    else -> emptyList()
}

/** Everyone of the server one talks in, as the voice screen lists them. */
internal fun RooftopUiState.voiceMembers(): List<Member> =
    if (voiceSpaceBaseUrl.isNotBlank() && voiceSpaceMembers.isNotEmpty()) voiceSpaceMembers else activeSpace.members

/** The blocked people one could hear, by their id in the call: an account's in a private one, a member's in a room. */
internal fun silencedVoices(ui: RooftopUiState, isDmCall: Boolean): Set<String> = when {
    ui.blockedUsers.isEmpty() -> emptySet()
    isDmCall -> ui.blockedUsers.mapTo(HashSet()) { it.id }
    else -> ui.voiceMembers().filter { blockedMember(it, ui.blockedUsers) != null }.mapTo(HashSet()) { it.id }
}

/** Their id in the call one is in, when they are in it too. */
internal fun voiceTogether(ui: RooftopUiState, voice: LiveVoiceState, member: Member?, base: String, accountId: String?, handle: String?): String? {
    if (!voice.active) return null
    if (voice.isDmCall) return accountId?.takeIf { id -> ui.dmCalls[voice.targetId].orEmpty().any { it.id == id } }
    val here = ui.voiceMembers().filter { it.voice?.channel == voice.targetId }
    if (member != null && base == voice.serverBase) return here.firstOrNull { it.id == member.id }?.id
    return handle?.let { h -> here.firstOrNull { verifiedHandle(voice.serverBase, it).equals(h, true) }?.id }
}

internal fun personCardOf(ui: RooftopUiState, voice: LiveVoiceState, target: PersonTarget): PersonCard? {
    val known = sequenceOf(ui.friends, ui.friendAsks, ui.friendAsked, ui.blockedUsers)
    val member = target.memberId?.let { id -> ui.membersAt(target.base).firstOrNull { it.id == id } }
    val handle: String?
    val person: Person?
    if (target.memberId != null) {
        if (member == null) return null
        handle = verifiedHandle(target.base, member)
        person = known.firstNotNullOfOrNull { it.named(handle) } ?: blockedMember(member, ui.blockedUsers)
    } else {
        val id = target.accountId ?: return null
        person = known.firstNotNullOfOrNull { list -> list.firstOrNull { it.id == id } }
            ?: ui.groups.firstNotNullOfOrNull { g -> g.people.firstOrNull { it.id == id } }?.let { Person(it.id, it.name, it.avatar, rooftopTeam = it.rooftopTeam) }
            ?: Person(id, ui.account.name.orEmpty(), ui.selfAvatar).takeIf { id == ui.meAccountId }
            ?: return null
        handle = person.name
    }
    val accountId = person?.id ?: target.accountId
    val meHere = if (target.base == ui.activeSpace.baseUrl) ui.activeSpace.meMemberId else ui.voiceSpaceMeMemberId
    val isSelf = if (member != null) member.id == meHere || (handle != null && handle.equals(ui.account.name, true)) else accountId == ui.meAccountId
    val friend = ui.friends.any { it.id == accountId }
    val relation = when {
        isSelf -> Relation.SELF
        accountId == null -> Relation.NONE
        friend -> Relation.FRIEND
        ui.friendAsks.any { it.id == accountId } -> Relation.ASKS_ME
        ui.friendAsked.any { it.id == accountId } -> Relation.ASKED
        else -> Relation.NONE
    }
    val blocked = !isSelf && accountId != null && ui.blockedUsers.any { it.id == accountId }
    val official = person?.official == true
    val bot = member?.bot == true
    val asMember = member ?: person?.let { Member(it.id, it.name, early26 = it.early26, o4b = it.o4b, werewolf = it.werewolf) }
    val status = when {
        isSelf -> ui.selfStatus.wire
        member != null -> if (!member.online && member.voice == null) "offline" else member.status ?: "online"
        else -> person?.effectiveStatus ?: "offline"
    }
    val room = if (member?.voice?.channel != null) {
        val channels = if (target.base == ui.activeSpace.baseUrl) ui.activeSpace.channels else ui.voiceSpaceChannels
        channels.firstOrNull { it.id == member.voice.channel }?.name
    } else person?.where?.room
    return PersonCard(
        name = member?.name ?: person?.shownName.orEmpty(),
        handle = handle?.takeIf { !official },
        avatar = if (member != null) member.avatar else person?.avatar,
        avatarHome = member == null,
        profileBanner = if (blocked) null else if (isSelf) ui.myProfile().profileBanner else person?.profileBanner ?: member?.profileBanner ?: handle?.let { ui.dmMutuals["name:$it"]?.profileBanner },
        color = member?.color ?: person?.color,
        official = official,
        status = status,
        room = room?.takeIf { it.isNotBlank() },
        mood = (if (isSelf) ui.selfMood else member?.mood ?: person?.mood)?.takeIf { it.isNotBlank() },
        team = member?.platformOwner == true || member?.rooftopTeam == true || (member == null && person?.rooftopTeam == true),
        bot = bot,
        badges = asMember?.let { memberProfileBadges(it, isSelf, ui.inventory) }.orEmpty(),
        roles = member?.takeIf { target.base == ui.activeSpace.baseUrl }?.let { memberProfileRoles(it, ui.activeSpace.roles) }.orEmpty(),
        assignableRoles = if (member != null && target.base == ui.activeSpace.baseUrl && ui.activeSpace.connected) {
            val actor = ui.activeSpace.members.firstOrNull { it.id == ui.activeSpace.meMemberId }
            assignableRolesFor(actor, member, ui.activeSpace.roles)
        } else emptyList(),
        relation = relation,
        accountId = accountId,
        addHandle = handle.takeIf { relation == Relation.NONE && !blocked && !official && !bot && member?.left != true && ui.homeConnected },
        blockId = if (isSelf || official || bot) null else accountId ?: handle?.let { "name:$it" },
        blocked = blocked,
        voiceId = if (isSelf || blocked) null else voiceTogether(ui, voice, member, target.base, accountId, handle),
        memberId = member?.id,
    )
}

private const val ROLE_MANAGE_PERM = 1 shl 1
private const val ROLE_GUEST_PERMS = (1 shl 4) or (1 shl 8) or (1 shl 9)
private const val ROLE_MEMBER_PERMS = ROLE_GUEST_PERMS or (1 shl 2) or (1 shl 5)
private const val ROLE_MOD_PERMS = ROLE_MEMBER_PERMS or (1 shl 0) or (1 shl 3) or (1 shl 6) or (1 shl 7) or (1 shl 10) or (1 shl 11) or (1 shl 13)
private const val ROLE_ALL_SERVER_PERMS = ((1 shl 12) - 1) or (1 shl 13)

private fun ownsServerForRoles(who: Member): Boolean =
    who.platformOwner || who.admin || "owner" in who.roleIds

private fun effectiveRoleIdsFor(who: Member, roles: List<Role>, overrideIds: List<String>? = null): Set<String> = buildSet {
    if (overrideIds != null) {
        addAll(overrideIds)
        if (who.admin) add("owner")
    } else {
        addAll(who.roleIds)
        if (who.admin) add("owner")
        if (who.mod && "admin" !in this) add("mod")
    }
    if (who.player || isNotEmpty()) {
        add(roles.firstOrNull { it.isDefault }?.id ?: "member")
    }
}

private fun effectivePermsFor(who: Member, roles: List<Role>, overrideIds: List<String>? = null): Int {
    val ids = effectiveRoleIdsFor(who, roles, overrideIds)
    if (ownsServerForRoles(who) || "admin" in ids) return ROLE_ALL_SERVER_PERMS
    if (ids.isEmpty()) return ROLE_GUEST_PERMS
    val held = roles.filter { it.id in ids }
    if (held.isEmpty()) return if ("mod" in ids) ROLE_MOD_PERMS else ROLE_MEMBER_PERMS
    return held.fold(0) { acc, r -> acc or r.perms }
}

private fun highestRolePositionFor(who: Member, roles: List<Role>): Int {
    if (who.platformOwner) return Int.MAX_VALUE
    if (ownsServerForRoles(who)) return 100
    val ids = effectiveRoleIdsFor(who, roles)
    if (ids.isEmpty()) return -1
    val top = roles.filter { it.id in ids }.maxOfOrNull { it.position } ?: 0
    return when {
        top > 0 -> top
        "admin" in ids -> 80
        "mod" in ids || who.mod -> 60
        else -> 0
    }
}

internal fun toggledRoleIds(target: Member, roleId: String): List<String> {
    val base = if (target.roleIds.isNotEmpty()) target.roleIds else if (target.mod) listOf("mod") else emptyList()
    val next = LinkedHashSet(base)
    if (!next.add(roleId)) next.remove(roleId)
    return next.toList()
}

/** Role assignment hierarchy matching `shared/roles.ts` (`canAssignRoleTo`). */
internal fun canAssignRoleTo(actor: Member?, target: Member, targetRole: Role, roles: List<Role>): Boolean {
    if (actor == null) return false
    if (targetRole.id == "owner" || targetRole.isDefault || target.bot) return false
    val holds = targetRole.id in target.roleIds || (targetRole.id == "mod" && target.mod && target.roleIds.isEmpty())
    if ((target.left || target.banned || !target.player) && !holds) return false
    if (ownsServerForRoles(actor)) return true
    val actorPerms = effectivePermsFor(actor, roles)
    if (actorPerms and ROLE_MANAGE_PERM == 0) return false
    val actorPos = highestRolePositionFor(actor, roles)
    if (actorPos <= targetRole.position) return false
    if (target.id != actor.id) return highestRolePositionFor(target, roles) < actorPos
    val next = toggledRoleIds(target, targetRole.id)
    val afterPerms = effectivePermsFor(actor, roles, overrideIds = next)
    if (afterPerms and ROLE_MANAGE_PERM == 0) return false
    return (afterPerms and actorPerms.inv() and ROLE_ALL_SERVER_PERMS) == 0
}

internal fun assignableRolesFor(actor: Member?, target: Member, roles: List<Role>): List<Role> =
    roles
        .filter { canAssignRoleTo(actor, target, it, roles) }
        .sortedWith(compareByDescending<Role> { it.position }.thenBy { it.name.lowercase() })
