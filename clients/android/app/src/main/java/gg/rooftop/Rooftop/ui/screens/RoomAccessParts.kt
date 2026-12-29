package gg.rooftop.Rooftop.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role as Kind
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import gg.rooftop.Rooftop.core.model.Channel
import gg.rooftop.Rooftop.core.model.GUEST_LINE
import gg.rooftop.Rooftop.core.model.Role
import gg.rooftop.Rooftop.core.model.RoomAccess
import gg.rooftop.Rooftop.core.model.RoomBox
import gg.rooftop.Rooftop.core.model.RoomWho
import gg.rooftop.Rooftop.core.model.ServerChange
import gg.rooftop.Rooftop.core.model.isCustomSpaceSlug
import gg.rooftop.Rooftop.ui.RooftopUiState
import gg.rooftop.Rooftop.ui.components.parseStyleHex
import gg.rooftop.Rooftop.ui.i18n.RoomWords
import gg.rooftop.Rooftop.ui.theme.LocalRooftopPalette

/** Under « Qui entre ici »: who has the key of a private room, then what each role may do there (`buildChannelAccessSection` on the web). */
@Composable
internal fun RoomAccessParts(room: Channel, ui: RooftopUiState, words: RoomWords, keys: Boolean, busy: Boolean, onChange: (ServerChange) -> Unit) {
    val p = LocalRooftopPalette.current
    val space = ui.activeSpace
    val access = RoomAccess(room, space.roles, space.members.firstOrNull { it.id == space.meMemberId })
    val who = RoomWho.of(room.access)

    val hint = when (who) {
        RoomWho.ALL -> words.hintAll
        RoomWho.ROLES -> words.hintRoles
        RoomWho.KEY -> words.hintKey
    }
    Text(hint, color = p.t3, fontSize = 12.sp, modifier = Modifier.padding(start = 4.dp, end = 4.dp, top = 8.dp))

    if (who == RoomWho.KEY && keys) Part(words.onKey) {
        val holders = access.keyHolders(space.members)
        if (holders.isEmpty()) Text(words.noKeys, color = p.t3, fontSize = 14.sp, modifier = Modifier.padding(14.dp))
        holders.forEachIndexed { i, one ->
            if (i > 0) Rule()
            Line(one.name) { Act(words.takeKey, !busy) { onChange(ServerChange.Key(room.id, one.id, given = false)) } }
        }
        // A server of one's own says who its members are: their handles prove nothing there.
        val friends = if (isCustomSpaceSlug(space.slug)) emptySet() else ui.friends.mapTo(HashSet()) { it.name.lowercase() }
        access.mayReceiveKey(space.members, friends).forEach { one ->
            Rule()
            Line("@${one.accountHandle}") { Act(words.giveKey, !busy) { onChange(ServerChange.Key(room.id, one.id, given = true)) } }
        }
        Rule()
        IconRow(Icons.Rounded.Refresh, words.newLink, enabled = !busy) { onChange(ServerChange.NewRoomLink(room.id, room.inviteCode)) }
    }

    Part(words.whoMay) {
        val lines = access.lines.map { Triple(it.id, it.said(words), parseStyleHex(it.color, p.t2)) } + Triple(GUEST_LINE, words.guests, p.t3)
        lines.forEachIndexed { i, (id, name, color) ->
            if (i > 0) Rule()
            AccessLine(name, color, access.boxes.map { box ->
                val on = access.holds(id, box)
                AccessBox(box.said(words), on, access.mayChange(id, box)) { onChange(ServerChange.Box(room.id, id, box, !on)) }
            }, busy)
        }
    }
}

/** The server names its own roles in French. */
private fun Role.said(words: RoomWords): String = when {
    isSystem && id == "mod" && name in setOf("Modérateur", "Moderator") -> words.moderator
    isSystem && id == "member" && name in setOf("Membre", "Member") -> words.member
    else -> name
}

private fun RoomBox.said(words: RoomWords): String = when (this) {
    RoomBox.SEE -> words.see
    RoomBox.WRITE -> words.write
    RoomBox.SPEAK -> words.speak
    RoomBox.SHARE -> words.share
}

private class AccessBox(val label: String, val on: Boolean, val mayChange: Boolean, val onPress: () -> Unit)

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun AccessLine(name: String, color: Color, boxes: List<AccessBox>, busy: Boolean) {
    val p = LocalRooftopPalette.current
    Column(Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 10.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Box(Modifier.size(8.dp).clip(CircleShape).background(color))
            Text(name, color = p.t1, fontSize = 15.sp, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            boxes.forEach { box ->
                // Pressed on the height of a finger, drawn smaller.
                Box(
                    contentAlignment = Alignment.Center,
                    modifier = Modifier.heightIn(min = 48.dp).clip(CircleShape)
                        .toggleable(box.on, enabled = box.mayChange && !busy, role = Kind.Checkbox) { box.onPress() }
                        .semantics { contentDescription = "$name, ${box.label}" },
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(4.dp),
                        modifier = Modifier.alpha(if (box.mayChange) 1f else 0.5f).clip(CircleShape).background(p.s2)
                            .border(1.dp, if (box.on) p.accent else p.s3, CircleShape).padding(horizontal = 10.dp, vertical = 6.dp),
                    ) {
                        Icon(if (box.on) Icons.Rounded.Check else Icons.Rounded.Close, contentDescription = null, tint = if (box.on) p.accentSoft else p.t3, modifier = Modifier.size(16.dp))
                        Text(box.label, color = if (box.on) p.t1 else p.t3, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                    }
                }
            }
        }
    }
}
