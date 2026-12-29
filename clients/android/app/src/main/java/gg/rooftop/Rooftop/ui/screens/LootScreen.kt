package gg.rooftop.Rooftop.ui.screens

import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.AutoAwesome
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil.compose.AsyncImage
import gg.rooftop.Rooftop.core.model.InventorySnapshot
import gg.rooftop.Rooftop.core.model.LootCrate
import gg.rooftop.Rooftop.core.model.OwnedBadge
import gg.rooftop.Rooftop.ui.CrateOpening
import gg.rooftop.Rooftop.ui.assets.RooftopAssets
import gg.rooftop.Rooftop.ui.components.DialogCancel
import gg.rooftop.Rooftop.ui.components.Kind
import gg.rooftop.Rooftop.ui.components.PageHeader
import gg.rooftop.Rooftop.ui.components.RooftopBadgeIcon
import gg.rooftop.Rooftop.ui.components.SheetButton
import gg.rooftop.Rooftop.ui.components.Trouble
import gg.rooftop.Rooftop.ui.i18n.UiStrings
import gg.rooftop.Rooftop.ui.i18n.badgeDescription
import gg.rooftop.Rooftop.ui.i18n.smallWordsFor
import gg.rooftop.Rooftop.ui.theme.LocalRooftopPalette
import kotlinx.coroutines.launch

private const val EARLY_GOAL_MIN = 10L

/** The crates, opened in the page, and the badges to collect. */
@Composable
internal fun LootScreen(
    inventory: InventorySnapshot?,
    opening: CrateOpening?,
    strings: UiStrings,
    onRefresh: () -> Unit,
    onOpenCrate: (LootCrate) -> Unit,
    onCrateSeen: () -> Unit,
    onEquipBadge: (String, Boolean) -> Unit,
    onBack: () -> Unit,
) {
    val p = LocalRooftopPalette.current
    val words = smallWordsFor(strings)
    val list = rememberLazyListState()
    val scope = rememberCoroutineScope()
    var told by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(Unit) { onRefresh() }

    told?.let { id ->
        AlertDialog(
            onDismissRequest = { told = null },
            containerColor = p.s1,
            icon = { RooftopBadgeIcon(badgeId = id, size = 128.dp, animated = true) },
            title = { Text(inventoryBadgeName(id), color = p.t1) },
            text = { Text(strings.badgeDescription(id, inventoryBadgeName(id)), color = p.t2) },
            confirmButton = { DialogCancel(strings.close) { told = null } },
        )
    }

    val crates = inventory?.unopenedCrates().orEmpty()
    val owned = inventory?.ownedBadges().orEmpty().associateBy { it.id }
    val pendingBadgeIds = crates.map { it.badge() }.toSet()
    val visibleCollection = COLLECTION.filter { id -> id == "early26" || id in owned || id in pendingBadgeIds } +
        owned.keys.filter { it !in COLLECTION }
    val crate = opening?.crate ?: crates.firstOrNull()
    Column(Modifier.fillMaxSize().background(p.s0).statusBarsPadding().navigationBarsPadding()) {
        PageHeader(strings.lootAndBadges, strings.back, onBack)
        LazyColumn(Modifier.fillMaxSize(), state = list, contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            if (crate != null) item(key = "crate") {
                CrateCard(
                    crate, opening, next = crates.filter { it.id != crate.id }, equipped = owned[crate.badge()]?.equipped == true, strings = strings,
                    onOpen = onOpenCrate,
                    onCollection = {
                        onCrateSeen()
                        scope.launch { list.animateScrollToItem(0) }
                    },
                    onHide = { onEquipBadge(crate.badge(), false) },
                )
            }
            item(key = "collection") {
                Row(Modifier.padding(top = 8.dp)) {
                    Text(words.toCollect, color = p.t1, fontSize = 16.sp, fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f))
                    Text("${visibleCollection.count { it in owned }} / ${visibleCollection.size}", color = p.t1, fontSize = 16.sp, fontWeight = FontWeight.Bold)
                }
            }
            items(visibleCollection, key = { it }) { id ->
                BadgeRow(
                    id, owned[id], voiceMin = if (id == "early26" && inventory?.showEarlyProgress() == true) inventory.early26VoiceMs / 60_000L else null,
                    strings = strings, onTell = { told = id }, onEquip = { onEquipBadge(id, it) },
                )
            }
        }
    }
}

/** A crate to open, being opened, or what was in it. */
@Composable
private fun CrateCard(
    crate: LootCrate,
    opening: CrateOpening?,
    next: List<LootCrate>,
    equipped: Boolean,
    strings: UiStrings,
    onOpen: (LootCrate) -> Unit,
    onCollection: () -> Unit,
    onHide: () -> Unit,
) {
    val p = LocalRooftopPalette.current
    val words = smallWordsFor(strings)
    val won = opening?.won == true
    val busy = opening != null && !won && !opening.failed
    val shape = RoundedCornerShape(20.dp)
    Column(
        modifier = Modifier.fillMaxWidth().clip(shape).background(p.s2).border(1.dp, if (won) p.amber else p.hairlineStrong, shape).padding(24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Box(Modifier.size(180.dp), contentAlignment = Alignment.Center) {
            AsyncImage(
                model = RooftopAssets.lootboxUri(if (won) "open-empty" else if (busy) "cracked" else "closed"),
                contentDescription = null,
                contentScale = ContentScale.Fit,
                modifier = Modifier.fillMaxSize().then(if (busy) Modifier.shaking() else Modifier),
            )
            if (won) RooftopBadgeIcon(crate.badge(), size = 64.dp, animated = true, modifier = Modifier.align(Alignment.TopCenter).padding(top = 28.dp))
        }
        if (won) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
            ) {
                Icon(Icons.Rounded.AutoAwesome, contentDescription = null, tint = p.amber, modifier = Modifier.size(16.dp))
                Text(words.won, color = p.amber, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
            }
        }
        Text(if (won) inventoryBadgeName(crate.badge()) else words.crateName(crate), color = p.t1, fontSize = 24.sp, fontWeight = FontWeight.Bold, textAlign = TextAlign.Center)
        when {
            won -> {
                if (equipped) Text(words.badgeOn, color = p.t2, fontSize = 14.sp, textAlign = TextAlign.Center)
                if (next.isNotEmpty()) SheetButton(words.openNext(next.size.toString()), kind = Kind.MAIN, modifier = Modifier.fillMaxWidth()) { onOpen(next.first()) }
                SheetButton(words.collection, kind = if (next.isEmpty()) Kind.MAIN else Kind.SOFT, modifier = Modifier.fillMaxWidth(), onClick = onCollection)
                if (equipped) SheetButton(words.hideBadge, modifier = Modifier.fillMaxWidth(), onClick = onHide)
            }
            busy -> Text(words.opening, color = p.t2, fontSize = 14.sp, modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite })
            else -> {
                if (opening?.failed == true) Trouble(words.notOpened)
                SheetButton(strings.openCrate, kind = Kind.MAIN, modifier = Modifier.fillMaxWidth()) { onOpen(crate) }
            }
        }
    }
}

@Composable
private fun Modifier.shaking(): Modifier {
    val turn by rememberInfiniteTransition(label = "crate").animateFloat(-3f, 3f, infiniteRepeatable(tween(90), RepeatMode.Reverse), label = "turn")
    return graphicsLayer { rotationZ = turn }
}

/** A badge: how to get it, or its place on the profile once it is owned. */
@Composable
private fun BadgeRow(id: String, owned: OwnedBadge?, voiceMin: Long?, strings: UiStrings, onTell: () -> Unit, onEquip: (Boolean) -> Unit) {
    val p = LocalRooftopPalette.current
    val words = smallWordsFor(strings)
    Row(
        modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).background(p.s2).clickable(onClick = onTell).padding(start = 16.dp, end = 6.dp, top = 10.dp, bottom = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        RooftopBadgeIcon(badgeId = id, size = 36.dp, animated = owned != null)
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(inventoryBadgeName(id), color = p.t1, fontSize = 15.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(if (owned != null) words.unlocked else words.howToGet(id), color = p.t2, fontSize = 13.sp)
            if (voiceMin != null) Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.padding(top = 4.dp)) {
                val done = voiceMin.coerceAtMost(EARLY_GOAL_MIN)
                LinearProgressIndicator(progress = { done.toFloat() / EARLY_GOAL_MIN }, color = p.green, trackColor = p.s3, modifier = Modifier.weight(1f).height(6.dp).clip(CircleShape))
                Text("$done / $EARLY_GOAL_MIN min", color = p.t2, fontSize = 12.sp)
            }
        }
        if (owned != null) Box(
            modifier = Modifier.size(48.dp).clip(CircleShape).toggleable(owned.equipped, role = Role.Switch, onValueChange = onEquip).semantics { contentDescription = strings.equip },
            contentAlignment = Alignment.Center,
        ) {
            Box(
                Modifier.size(24.dp).clip(CircleShape).background(if (owned.equipped) p.accent else Color.Transparent).border(1.5.dp, if (owned.equipped) p.accent else p.t3, CircleShape),
                contentAlignment = Alignment.Center,
            ) { if (owned.equipped) Icon(Icons.Rounded.Check, contentDescription = null, tint = p.accentInk, modifier = Modifier.size(16.dp)) }
        } else Box(Modifier.size(10.dp))
    }
}
