package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.core.model.InventorySnapshot
import gg.rooftop.Rooftop.core.model.LootCrate
import gg.rooftop.Rooftop.core.model.Member
import gg.rooftop.Rooftop.core.model.OwnedBadge
import gg.rooftop.Rooftop.ui.ActiveSpaceState
import gg.rooftop.Rooftop.ui.RooftopUiState
import gg.rooftop.Rooftop.ui.components.StyleRewards
import gg.rooftop.Rooftop.ui.components.styleRewards
import org.junit.Assert.assertEquals
import org.junit.Test

class StyleRewardsTest {
    private val none = StyleRewards(o4b = false, werewolf = false, o4bCrate = false, werewolfCrate = false)

    @Test
    fun aStyleIsEarnedByItsBadgeOrByWhatTheServerSaysOfMe() {
        assertEquals(none, styleRewards(RooftopUiState()))
        assertEquals(none.copy(o4b = true), styleRewards(RooftopUiState(inventory = InventorySnapshot(badges = listOf(OwnedBadge("o4b"))))))
        val space = ActiveSpaceState(meMemberId = "me", members = listOf(Member(id = "me", name = "Me", werewolf = true), Member(id = "other", name = "Other", o4b = true)))
        assertEquals(none.copy(werewolf = true), styleRewards(RooftopUiState(activeSpace = space)))
    }

    @Test
    fun aBoxCountsWhileItIsClosedAndItsStyleNotHadYet() {
        val closed = LootCrate(id = "1", kind = "box", rewardId = "o4b")
        val opened = LootCrate(id = "2", kind = "box", rewardId = "werewolf", openedAt = 5L)
        assertEquals(none.copy(o4bCrate = true), styleRewards(RooftopUiState(inventory = InventorySnapshot(crates = listOf(closed, opened)))))
        val had = InventorySnapshot(crates = listOf(closed), badges = listOf(OwnedBadge("o4b")))
        assertEquals(none.copy(o4b = true), styleRewards(RooftopUiState(inventory = had)))
    }
}
