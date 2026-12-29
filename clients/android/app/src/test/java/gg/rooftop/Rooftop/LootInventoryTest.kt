package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.core.model.InventorySnapshot
import gg.rooftop.Rooftop.core.model.LootCrate
import gg.rooftop.Rooftop.core.model.OwnedBadge
import gg.rooftop.Rooftop.ui.screens.ownedBadges
import gg.rooftop.Rooftop.ui.screens.showEarlyProgress
import gg.rooftop.Rooftop.ui.screens.unopenedCrates
import gg.rooftop.Rooftop.ui.screens.inventoryBadgeName
import gg.rooftop.Rooftop.ui.i18n.badgeDescription
import gg.rooftop.Rooftop.ui.i18n.stringsFor
import org.junit.Assert.*
import org.junit.Test

class LootInventoryTest {
    @Test fun badgePreviewDescribesTheCorrectReward() {
        val fr = stringsFor("fr")
        assertEquals("Early Adopter '26", inventoryBadgeName("early26"))
        assertTrue(fr.badgeDescription("early26", inventoryBadgeName("early26")).contains("10 minutes"))
        assertTrue(fr.badgeDescription("o4b", inventoryBadgeName("o4b")).contains("Out 4 Blood"))
        assertTrue(fr.badgeDescription("werewolf", inventoryBadgeName("werewolf")).contains("Werewolf"))
    }

    @Test fun onlyUnopenedCratesProduceRows() {
        val box = LootCrate("box", "werewolf_crate")
        assertTrue(InventorySnapshot().unopenedCrates().isEmpty())
        val inventory = InventorySnapshot(crates = listOf(box, box.copy(id = "old", openedAt = 123)))
        assertEquals(listOf(box), inventory.unopenedCrates())
    }

    @Test fun progressGivesWayToTheCrateThenTheOwnedBadge() {
        val early = OwnedBadge("early26", equipped = true)
        val other = OwnedBadge("o4b")
        val start = InventorySnapshot(badges = listOf(other))
        assertTrue(start.showEarlyProgress())
        val reward = LootCrate("box", "early26_crate", rewardId = early.id)
        assertFalse(start.copy(crates = listOf(reward)).showEarlyProgress())
        val owned = start.copy(badges = listOf(other, early, early), early26VoiceMs = 600000)
        assertFalse(owned.showEarlyProgress())
        assertEquals(listOf(other, early), owned.ownedBadges())
    }
}
