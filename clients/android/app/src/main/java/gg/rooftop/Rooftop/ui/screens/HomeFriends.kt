package gg.rooftop.Rooftop.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.VolumeUp
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.PersonAdd
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import gg.rooftop.Rooftop.BuildConfig
import gg.rooftop.Rooftop.core.model.HomeFeed
import gg.rooftop.Rooftop.core.model.MediaUrls
import gg.rooftop.Rooftop.core.model.Person
import gg.rooftop.Rooftop.ui.ProfileEdit
import gg.rooftop.Rooftop.ui.components.AvatarView
import gg.rooftop.Rooftop.ui.i18n.UiStrings
import gg.rooftop.Rooftop.ui.i18n.filled
import gg.rooftop.Rooftop.ui.i18n.homeWordsFor
import gg.rooftop.Rooftop.ui.theme.LocalRooftopPalette
import kotlinx.coroutines.delay

/** One's friends in one row, as on the web (`presence-rail.ts`): in voice, online, « Invite », then offline. */
@Composable
internal fun FriendsRail(
    feed: HomeFeed,
    frontUrl: String,
    handle: String,
    connected: Boolean,
    strings: UiStrings,
    onOpenDm: (String) -> Unit,
    onJoin: (Person) -> Unit,
) {
    val around = feed.voice.size + feed.online.size
    fun picture(friend: Person) = MediaUrls.fileUrl(frontUrl, true, friend.avatar)
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        // Nobody is said absent before the server was heard.
        SectionHeader(title = if (around == 0 && connected) strings.noOnlineFriends else strings.onlineNow, count = around)
        LazyRow(
            contentPadding = PaddingValues(horizontal = 16.dp),
            horizontalArrangement = Arrangement.spacedBy(12.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            items(feed.voice, key = { it.id }) { VoicePill(it, picture(it), strings) { onJoin(it) } }
            items(feed.online, key = { it.id }) { FriendTile(it, picture(it), strings) { onOpenDm(it.id) } }
            if (handle.isNotBlank()) item(key = "invite") { InviteTile(handle, strings) }
            items(feed.offline, key = { it.id }) { FriendTile(it, picture(it), strings) { onOpenDm(it.id) } }
        }
    }
}

@Composable
private fun Face(friend: Person, picture: String?, size: Int, status: String?) {
    Box {
        AvatarView(name = friend.shownName, imageUrl = picture, size = size.dp, status = status)
        if (friend.unread > 0) {
            CountBadge(if (friend.unread > 99) "99+" else "${friend.unread}", LocalRooftopPalette.current.red, Modifier.align(Alignment.TopEnd).offset(x = 6.dp, y = (-4).dp))
        }
    }
}

/** A friend in voice: a tap joins their room. */
@Composable
private fun VoicePill(friend: Person, picture: String?, strings: UiStrings, onJoin: () -> Unit) {
    val p = LocalRooftopPalette.current
    val room = friend.where?.room.orEmpty()
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
        modifier = Modifier
            .padding(top = 4.dp)
            .clip(CircleShape)
            .background(p.green.copy(alpha = 0.14f))
            .border(1.dp, p.green.copy(alpha = 0.4f), CircleShape)
            .clickable(onClickLabel = homeWordsFor(strings).joinFriend.filled(friend.shownName, room), role = Role.Button, onClick = onJoin)
            .padding(start = 6.dp, top = 6.dp, bottom = 6.dp, end = 16.dp),
    ) {
        Face(friend, picture, 44, null)
        Column(Modifier.widthIn(max = 130.dp)) {
            Text(friend.shownName, color = p.t1, fontSize = 14.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                Icon(Icons.AutoMirrored.Rounded.VolumeUp, contentDescription = null, tint = p.green, modifier = Modifier.size(13.dp))
                Text(room, color = p.green, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
    }
}

/** A friend who is not in voice: a tap opens the conversation. */
@Composable
private fun FriendTile(friend: Person, picture: String?, strings: UiStrings, onOpen: () -> Unit) {
    val here = friend.effectiveStatus != "offline" && friend.effectiveStatus != "invisible"
    RailTile(
        friend.shownName,
        Modifier.alpha(if (here) 1f else 0.5f).clickable(role = Role.Button, onClick = onOpen)
            .semantics(mergeDescendants = true) { stateDescription = if (here) strings.online else strings.offline },
    ) { Face(friend, picture, 52, friend.effectiveStatus.takeIf { here }) }
}

/** Copies one's friend link, and says so for two seconds. */
@Composable
private fun InviteTile(handle: String, strings: UiStrings) {
    val p = LocalRooftopPalette.current
    val words = homeWordsFor(strings)
    val clipboard = LocalClipboardManager.current
    var copies by remember { mutableStateOf(0) }
    var copied by remember { mutableStateOf(false) }
    LaunchedEffect(copies) {
        if (copies == 0) return@LaunchedEffect
        copied = true
        delay(2_000L)
        copied = false
    }
    RailTile(
        if (copied) words.copied else words.invite,
        Modifier.clickable(onClickLabel = words.copyFriendLink, role = Role.Button) {
            clipboard.setText(AnnotatedString(ProfileEdit.friendLink(BuildConfig.ROOFTOP_SITE_URL, handle)))
            copies++
        },
    ) {
        Box(Modifier.size(52.dp).clip(CircleShape).background(p.s2).border(1.dp, p.hairlineStrong, CircleShape), contentAlignment = Alignment.Center) {
            Icon(if (copied) Icons.Rounded.Check else Icons.Rounded.PersonAdd, contentDescription = null, tint = if (copied) p.green else p.accentSoft, modifier = Modifier.size(22.dp))
        }
    }
}

@Composable
private fun RailTile(label: String, modifier: Modifier, face: @Composable () -> Unit) {
    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(6.dp),
        modifier = modifier.width(64.dp).padding(top = 4.dp),
    ) {
        face()
        Text(label, color = LocalRooftopPalette.current.t1, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}
