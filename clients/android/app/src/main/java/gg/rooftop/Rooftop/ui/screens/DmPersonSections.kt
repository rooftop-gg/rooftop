package gg.rooftop.Rooftop.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.VolumeUp
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.PersonAdd
import androidx.compose.material.icons.rounded.Tag
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import gg.rooftop.Rooftop.core.model.Channel
import gg.rooftop.Rooftop.core.model.MediaUrls
import gg.rooftop.Rooftop.core.model.Mutuals
import gg.rooftop.Rooftop.core.model.WhereInfo
import gg.rooftop.Rooftop.core.storage.FRIEND_NOTE_MAX
import gg.rooftop.Rooftop.ui.RoomInvites
import gg.rooftop.Rooftop.ui.components.AvatarView
import gg.rooftop.Rooftop.ui.components.Kind
import gg.rooftop.Rooftop.ui.components.Section
import gg.rooftop.Rooftop.ui.components.SheetButton
import gg.rooftop.Rooftop.ui.components.SheetField
import gg.rooftop.Rooftop.ui.entry
import gg.rooftop.Rooftop.ui.i18n.UiStrings
import gg.rooftop.Rooftop.ui.i18n.dmWordsFor
import gg.rooftop.Rooftop.ui.theme.LocalRooftopPalette

/** What a conversation between two knows of the other, and what can be done together (`src/app/chat/dm-info.ts`). */
internal class DmPerson(
    val where: WhereInfo?,
    val invites: RoomInvites,
    val seated: (room: String) -> Int,
    val mutuals: Mutuals?,
    val note: String,
    val onJoin: (WhereInfo) -> Unit,
    val onInvite: (Channel) -> Unit,
    val onNote: (String) -> Unit,
    val onFriend: (id: String) -> Unit,
    val onServer: (address: String) -> Unit,
)

/** Walk into their room, or ask them into one. */
@Composable
internal fun Together(person: DmPerson, strings: UiStrings) {
    val w = dmWordsFor(strings)
    val live = person.invites.live
    var picking by remember { mutableStateOf(false) }
    var asked by remember { mutableStateOf(emptySet<String>()) }
    if (person.where == null && live == null && person.invites.rooms.isEmpty()) return
    fun invite(room: Channel) {
        if (room.id in asked) return
        asked = asked + room.id
        person.onInvite(room)
    }
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        person.where?.let { where ->
            SheetButton(listOfNotNull(w.join, where.room?.takeIf { it.isNotBlank() }).joinToString(" · "), Icons.AutoMirrored.Rounded.VolumeUp, Kind.MAIN, Modifier.fillMaxWidth()) { person.onJoin(where) }
        }
        if (live != null) {
            val done = live.id in asked
            SheetButton(if (done) w.invited else w.inviteTo.replace("{0}", live.name), if (done) Icons.Rounded.Check else Icons.Rounded.PersonAdd, modifier = Modifier.fillMaxWidth(), enabled = !done) { invite(live) }
        } else if (person.invites.rooms.isNotEmpty()) {
            SheetButton(w.inviteRoom, Icons.Rounded.PersonAdd, modifier = Modifier.fillMaxWidth()) { picking = !picking }
            if (picking) Column {
                person.invites.rooms.forEach { room ->
                    val seated = person.seated(room.id)
                    val about = if (room.id in asked) w.invited else if (seated > 0) w.inVoice.replace("{0}", "$seated") else ""
                    SharedLine(if (room.kind == "voice") Icons.AutoMirrored.Rounded.VolumeUp else Icons.Rounded.Tag, room.name, about) { invite(room) }
                }
            }
        }
    }
}

/** Kept on this phone only, never sent. */
@Composable
internal fun PrivateNote(note: String, strings: UiStrings, onNote: (String) -> Unit) {
    var words by remember { mutableStateOf(note) }
    SheetField(words, dmWordsFor(strings).note, { typed -> typed.take(FRIEND_NOTE_MAX).let { words = it; onNote(it) } }, Modifier.fillMaxWidth(), lines = 4)
}

@Composable
internal fun MutualSections(mutuals: Mutuals?, frontUrl: String, strings: UiStrings, onFriend: (String) -> Unit, onServer: (String) -> Unit) {
    val w = dmWordsFor(strings)
    if (mutuals == null) return
    if (mutuals.friends.isNotEmpty()) Section("${w.mutualFriends} · ${mutuals.friends.size}") {
        Column { mutuals.friends.forEach { one -> MutualRow(one.name, { AvatarView(name = one.name, imageUrl = MediaUrls.fileUrl(frontUrl, true, one.avatar), size = it) }) { onFriend(one.id) } } }
    }
    if (mutuals.servers.isNotEmpty()) Section("${w.mutualServers} · ${mutuals.servers.size}") {
        Column { mutuals.servers.forEach { one -> MutualRow(one.name, { ServerPicture(one.entry(frontUrl), it, it / 2, false, frontUrl) }) { onServer(one.address) } } }
    }
}

@Composable
private fun MutualRow(name: String, picture: @Composable (size: Dp) -> Unit, onOpen: () -> Unit) {
    Row(
        modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).clickable(onClick = onOpen).heightIn(min = 48.dp).padding(vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Box(
            Modifier.size(32.dp).clip(CircleShape).background(LocalRooftopPalette.current.s2).clearAndSetSemantics {},
            contentAlignment = Alignment.Center,
        ) { picture(32.dp) }
        Text(name, color = LocalRooftopPalette.current.t1, fontSize = 15.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}
