package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.core.model.InventorySnapshot
import gg.rooftop.Rooftop.core.model.Member
import gg.rooftop.Rooftop.core.model.OwnedBadge
import gg.rooftop.Rooftop.core.model.Person
import gg.rooftop.Rooftop.core.model.Role
import gg.rooftop.Rooftop.ui.ActiveSpaceState
import gg.rooftop.Rooftop.ui.RooftopUiState
import gg.rooftop.Rooftop.ui.screens.memberBadgeLabel
import gg.rooftop.Rooftop.ui.screens.memberProfileBadges
import gg.rooftop.Rooftop.ui.screens.memberProfileRoles
import gg.rooftop.Rooftop.ui.PersonTarget
import gg.rooftop.Rooftop.ui.personCardOf
import gg.rooftop.Rooftop.voice.LiveVoiceState
import org.junit.Assert.*
import org.junit.Test

class MemberProfileTest {
    private val member = Member("m", "Alias", player = true, accountHandle = "Real")
    private val space = ActiveSpaceState(baseUrl = "https://hub.rooftop.gg", connected = true, meMemberId = "self")
    private val ui = RooftopUiState(activeSpace = space, homeConnected = true)

    private fun requestTarget(ui: RooftopUiState, member: Member): String? = personCardOf(
        ui.copy(activeSpace = ui.activeSpace.copy(members = listOf(member))),
        LiveVoiceState(),
        PersonTarget(memberId = member.id, base = ui.activeSpace.baseUrl),
    )?.addHandle

    @Test fun onlyTheVerifiedAccountCanReceiveTheRequest() {
        assertEquals("Real", requestTarget(ui, member))
        assertNull(requestTarget(ui, member.copy(accountHandle = null)))
        assertNull(requestTarget(ui, member.copy(bot = true)))
        assertNull(requestTarget(ui, member.copy(player = false)))
        assertNull(requestTarget(ui, member.copy(id = "self")))
        for (base in listOf("https://fakerooftop.gg", "http://hub.rooftop.gg", "https://rooftop.gg@other.example")) {
            assertNull(requestTarget(ui.copy(activeSpace = space.copy(baseUrl = base)), member))
        }
    }

    @Test fun noDuplicateRequestOrBlockedPlayer() {
        val known = listOf(Person("x", "real"))
        assertNull(requestTarget(ui.copy(blockedUsers = known), member))
        assertNull(requestTarget(ui.copy(friendAsked = known), member))
        assertNull(requestTarget(ui.copy(friendAsks = known), member))
        assertNull(requestTarget(ui.copy(friends = known), member))
    }

    @Test fun memberProfileDisplaysAllCollectibleBadgesWithoutDuplicates() {
        val decorated = member.copy(early26 = true, o4b = true, werewolf = true)
        assertEquals(listOf("early26", "o4b", "werewolf"), memberProfileBadges(decorated))
        assertEquals(emptyList<String>(), memberProfileBadges(member))

        // Self profile merges equipped inventory badges without duplicating member flags.
        val inv = InventorySnapshot(
            badges = listOf(
                OwnedBadge(id = "early26", equipped = true),
                OwnedBadge(id = "o4b", equipped = false),
                OwnedBadge(id = "werewolf", equipped = true),
            ),
        )
        assertEquals(listOf("early26", "werewolf"), memberProfileBadges(member.copy(early26 = true), isSelf = true, inventory = inv))
        // Other members must never inherit local self inventory badges.
        assertEquals(listOf("early26"), memberProfileBadges(member.copy(early26 = true), isSelf = false, inventory = inv))
        assertEquals("Early '26", memberBadgeLabel("early26"))
        assertEquals("Out 4 Blood", memberBadgeLabel("o4b"))
        assertEquals("Werewolf", memberBadgeLabel("werewolf"))
    }

    @Test fun memberProfileRolesExcludeDefaultAndSortByPosition() {
        val roles = listOf(
            Role(id = "everyone", name = "Membre", position = 0, isDefault = true),
            Role(id = "vip", name = "VIP", position = 20),
            Role(id = "mod", name = "Modérateur", position = 60, badge = "MOD"),
        )
        val assigned = memberProfileRoles(member.copy(roleIds = listOf("everyone", "vip", "mod")), roles)
        assertEquals(listOf("mod", "vip"), assigned.map { it.id })
    }
}
