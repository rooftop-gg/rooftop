package gg.rooftop.Rooftop.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.VolumeUp
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.Call
import androidx.compose.material.icons.rounded.Lock
import androidx.compose.material.icons.rounded.Public
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import gg.rooftop.Rooftop.core.model.HomeRoom
import gg.rooftop.Rooftop.core.model.MediaUrls
import gg.rooftop.Rooftop.core.model.Person
import gg.rooftop.Rooftop.core.model.SERVER_NAME_MAX
import gg.rooftop.Rooftop.core.model.ServerChange
import gg.rooftop.Rooftop.ui.ActiveSpaceState
import gg.rooftop.Rooftop.core.model.namesList
import gg.rooftop.Rooftop.core.model.oneLine
import gg.rooftop.Rooftop.ui.components.AvatarView
import gg.rooftop.Rooftop.ui.components.Kind
import gg.rooftop.Rooftop.ui.components.SheetButton
import gg.rooftop.Rooftop.ui.components.Trouble
import gg.rooftop.Rooftop.ui.i18n.HomeWords
import gg.rooftop.Rooftop.ui.i18n.UiStrings
import gg.rooftop.Rooftop.ui.i18n.filled
import gg.rooftop.Rooftop.ui.i18n.homeWordsFor
import gg.rooftop.Rooftop.ui.theme.LocalRooftopPalette
import gg.rooftop.Rooftop.ui.theme.greenInk

/** What the big card of the home starts. Each answers why it could not, or null. */
class HomeStarts(
    val call: (Person) -> Unit,
    /** Enters the open room of that name when [reuse], else makes it. */
    val start: (name: String, topic: String, reuse: Boolean, done: (String?) -> Unit) -> Unit,
    /** Makes what the « New room » window asks for, and enters it. */
    val launch: (ServerChange, done: (String?) -> Unit) -> Unit,
    val quickVoice: (done: (String?) -> Unit) -> Unit,
    val addServer: () -> Unit,
)

private const val FACES = 6
private const val NAMES = 4
private const val CALLS = 3

@Composable
private fun HeroCard(modifier: Modifier = Modifier, live: Boolean = false, content: @Composable ColumnScope.() -> Unit) {
    val p = LocalRooftopPalette.current
    val shape = RoundedCornerShape(16.dp)
    Column(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp).clip(shape).background(p.s1)
            .border(1.dp, if (live) p.green.copy(alpha = 0.4f) else p.hairline, shape).then(modifier).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
        content = content,
    )
}

/** The live room one is in, or where one's friends are. A tap reads it, the button joins it. */
@Composable
internal fun LiveHero(room: HomeRoom, base: String, strings: UiStrings, onOpen: () -> Unit, onJoin: () -> Unit) {
    val p = LocalRooftopPalette.current
    val words = homeWordsFor(strings)
    val item = room.item
    val ink = if (room.stream) p.redHi else p.green
    HeroCard(Modifier.clickable(role = Role.Button, onClick = onOpen).semantics(mergeDescendants = true) {}, live = true) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Box(Modifier.size(8.dp).clip(CircleShape).background(ink))
            Text(if (room.stream) words.liveStream else words.liveNow, color = ink, fontSize = 12.sp, fontWeight = FontWeight.Bold)
            val inside = listOfNotNull(
                words.inVoice.filled(item.liveCount),
                if (room.friends == 1) words.oneFriend else words.friendsInside.filled(room.friends).takeIf { room.friends > 1 },
            ).joinToString(" · ")
            Text(inside, color = p.t2, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
            if (item.mentions > 0) CountBadge("@${item.mentions}", p.red)
        }
        Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(item.channelName, color = p.t1, fontSize = 20.sp, fontWeight = FontWeight.Bold, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                if (room.closed) Icon(Icons.Rounded.Lock, contentDescription = words.privateRoom, tint = p.t2, modifier = Modifier.size(16.dp))
            }
            Text(listOf(item.serverName, room.topic).filter { it.isNotBlank() }.joinToString(" · "), color = p.t2, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            Row(horizontalArrangement = Arrangement.spacedBy((-8).dp)) {
                item.liveMembers.take(FACES).forEach { AvatarView(name = it.name, imageUrl = MediaUrls.fileUrl(base, false, it.avatar), size = 28.dp) }
            }
            val names = item.liveMembers.take(NAMES).map { it.name }
            val more = item.liveCount - names.size
            Text(
                if (more > 0) "${names.joinToString(", ")} +$more" else namesList(names, words.andWord),
                color = p.t2, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f),
            )
        }
        JoinButton(if (room.mine) words.back else if (room.stream) words.watchJoin else strings.join, Modifier.fillMaxWidth(), onJoin)
    }
}

/** Joins a voice room, or goes back to the one one is in. */
@Composable
internal fun JoinButton(label: String, modifier: Modifier = Modifier, onClick: () -> Unit) {
    val p = LocalRooftopPalette.current
    Button(
        onClick = onClick,
        shape = RoundedCornerShape(12.dp),
        contentPadding = PaddingValues(horizontal = 14.dp, vertical = 6.dp),
        colors = ButtonDefaults.buttonColors(containerColor = p.green, contentColor = p.greenInk),
        modifier = modifier.heightIn(min = 48.dp),
    ) { Text(label, fontWeight = FontWeight.Bold, fontSize = 13.sp, maxLines = 1) }
}

/** Under a live room one is not in: the friends who are free, and a room for them. */
@Composable
internal fun FreeFriendsBar(free: List<Person>, strings: UiStrings, starts: HomeStarts) {
    val words = homeWordsFor(strings)
    val names = freeNames(free, words)
    var busy by remember { mutableStateOf(false) }
    var why by remember { mutableStateOf<String?>(null) }
    HeroCard {
        Text((if (free.size == 1) words.oneFree else words.manyFree).filled(names), color = LocalRooftopPalette.current.t1, fontSize = 14.sp)
        why?.let { Trouble(it) }
        SheetButton(words.startRoom, Icons.Rounded.Add, Kind.MAIN, busy = busy) {
            busy = true
            starts.start(oneLine(if (free.size == 1) words.roomWith.filled(names) else words.friendsRoom, SERVER_NAME_MAX), "", false) { busy = false; why = it }
        }
    }
}

private fun freeNames(free: List<Person>, words: HomeWords) = namesList(free.take(CALLS).map { it.shownName }, words.andWord)

/** Nobody one knows is in voice: call a friend who is there, or open a room on [space], null where one may not make any. */
@Composable
internal fun LaunchHero(free: List<Person>, space: ActiveSpaceState?, frontUrl: String, strings: UiStrings, starts: HomeStarts, onName: () -> Unit) {
    val p = LocalRooftopPalette.current
    val words = homeWordsFor(strings)
    val names = freeNames(free, words)
    var starting by remember { mutableStateOf<String?>(null) }
    var why by remember { mutableStateOf<String?>(null) }
    HeroCard {
        HeroTitle(
            when {
                space == null -> (if (free.size == 1) words.oneOnline else words.manyOnline).filled(names)
                free.isEmpty() -> words.startInOne
                else -> (if (free.size == 1) words.oneOnlineStart else words.manyOnlineStart).filled(names)
            },
            if (space == null) words.quietCall else if (free.isEmpty()) words.quietRoom else words.friendsFree,
        )
        if (free.isNotEmpty()) Chips {
            free.take(CALLS).forEach { friend ->
                Chip(words.callFriend.filled(friend.shownName), Icons.Rounded.Call, onClick = { starts.call(friend) }) {
                    AvatarView(name = friend.shownName, imageUrl = MediaUrls.fileUrl(frontUrl, true, friend.avatar), size = 24.dp)
                }
            }
        }
        if (space != null) {
            // The room is made on the server one is on: it is named.
            Text(space.info.name, color = p.t3, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Chips {
                Chip(words.customName, Icons.Rounded.Add, main = true, onClick = onName)
                listOf("Chill" to words.chill, "Gaming" to words.gaming, "Watch party" to words.watchParty, "Build" to words.build).forEach { (name, topic) ->
                    Chip(name, Icons.AutoMirrored.Rounded.VolumeUp, onClick = {
                        if (starting == null) {
                            starting = name
                            starts.start(name, topic, true) { starting = null; why = it }
                        }
                    })
                }
            }
            why?.let { Trouble(it) }
        }
    }
}

/** No friend yet: a private voice room whose link is copied, or a server to join. */
@Composable
internal fun NoFriendHero(space: ActiveSpaceState?, strings: UiStrings, starts: HomeStarts, onName: () -> Unit) {
    val words = homeWordsFor(strings)
    var busy by remember { mutableStateOf(false) }
    var why by remember { mutableStateOf<String?>(null) }
    HeroCard {
        HeroTitle(words.inviteToVoice, words.inviteToVoiceAbout)
        why?.let { Trouble(it) }
        SheetButton(if (busy) words.creating else words.inviteToVoice, Icons.AutoMirrored.Rounded.VolumeUp, Kind.MAIN, Modifier.fillMaxWidth(), busy = busy) {
            busy = true
            why = null
            starts.quickVoice { busy = false; why = it }
        }
        SheetButton(words.joinOrCreate, Icons.Rounded.Public, modifier = Modifier.fillMaxWidth(), onClick = starts.addServer)
        if (space != null) SheetButton(words.customName, Icons.Rounded.Add, modifier = Modifier.fillMaxWidth(), onClick = onName)
    }
}

@Composable
private fun HeroTitle(title: String, about: String) {
    val p = LocalRooftopPalette.current
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(title, color = p.t1, fontSize = 18.sp, fontWeight = FontWeight.Bold)
        Text(about, color = p.t2, fontSize = 14.sp, lineHeight = 20.sp)
    }
}

@Composable
private fun Chips(content: @Composable () -> Unit) {
    Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) { content() }
}

@Composable
private fun Chip(label: String, icon: ImageVector, main: Boolean = false, onClick: () -> Unit, face: (@Composable () -> Unit)? = null) {
    val p = LocalRooftopPalette.current
    val ink = if (main) p.accentInk else p.t1
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        modifier = Modifier.clip(CircleShape).background(if (main) p.accent else p.s3).clickable(role = Role.Button, onClick = onClick).heightIn(min = 48.dp).padding(horizontal = 14.dp),
    ) {
        face?.invoke()
        Icon(icon, contentDescription = null, tint = ink, modifier = Modifier.size(16.dp))
        Text(label, color = ink, fontSize = 14.sp, fontWeight = FontWeight.SemiBold, maxLines = 1)
    }
}
