package gg.rooftop.Rooftop.ui.screens

import gg.rooftop.Rooftop.core.model.InventorySnapshot
import gg.rooftop.Rooftop.core.model.LootCrate
import gg.rooftop.Rooftop.core.model.OwnedBadge
import gg.rooftop.Rooftop.ui.i18n.SmallWords

internal fun InventorySnapshot.ownedBadges(): List<OwnedBadge> =
    badges.distinctBy { it.id }

internal fun InventorySnapshot.showEarlyProgress(): Boolean =
    badges.none { it.id == "early26" } && crates.none { it.rewardId == "early26" && it.openedAt == null }

internal fun InventorySnapshot.unopenedCrates() = crates.filter { it.openedAt == null }

internal fun inventoryBadgeName(id: String): String =
    if (id == "early26") "Early Adopter '26" else memberBadgeLabel(id)

/** Every badge a crate can hold, in the order they came. */
internal val COLLECTION = listOf("early26", "o4b", "werewolf")

/** The badge a crate holds; an older server names it in the crate's kind alone. */
internal fun LootCrate.badge(): String = rewardId.ifBlank { kind.removeSuffix("_crate") }

internal fun SmallWords.crateName(crate: LootCrate): String = when (crate.badge()) {
    "early26" -> earlyCrate
    "o4b" -> o4bCrate
    "werewolf" -> werewolfCrate
    else -> inventoryBadgeName(crate.badge())
}

internal fun SmallWords.howToGet(badge: String): String = when (badge) {
    "early26" -> earlyHow
    "o4b" -> o4bHow
    else -> werewolfHow
}
