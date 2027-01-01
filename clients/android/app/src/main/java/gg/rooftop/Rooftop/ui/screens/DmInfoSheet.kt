package gg.rooftop.Rooftop.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ExitToApp
import androidx.compose.material.icons.automirrored.rounded.KeyboardArrowRight
import androidx.compose.material.icons.rounded.Block
import androidx.compose.material.icons.rounded.Call
import androidx.compose.material.icons.rounded.Edit
import androidx.compose.material.icons.rounded.Group
import androidx.compose.material.icons.automirrored.rounded.InsertDriveFile
import androidx.compose.material.icons.rounded.Link
import androidx.compose.material.icons.rounded.PersonAdd
import androidx.compose.material.icons.rounded.PersonRemove
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material.icons.rounded.PushPin
import androidx.compose.material.icons.rounded.Security
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.addPathNodes
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil.compose.AsyncImage
import gg.rooftop.Rooftop.core.model.DirectNote
import gg.rooftop.Rooftop.core.model.FileRef
import gg.rooftop.Rooftop.core.model.GifParser
import gg.rooftop.Rooftop.core.model.Group
import gg.rooftop.Rooftop.core.model.MediaUrls
import gg.rooftop.Rooftop.core.model.Person
import gg.rooftop.Rooftop.core.model.GroupMember
import gg.rooftop.Rooftop.core.model.messageLinks
import gg.rooftop.Rooftop.ui.PersonStep
import gg.rooftop.Rooftop.ui.components.Ask
import gg.rooftop.Rooftop.ui.components.AvatarView
import gg.rooftop.Rooftop.ui.components.DialogButton
import gg.rooftop.Rooftop.ui.components.DialogCancel
import gg.rooftop.Rooftop.ui.components.Section
import gg.rooftop.Rooftop.ui.components.Sheet
import gg.rooftop.Rooftop.ui.components.SheetButton
import gg.rooftop.Rooftop.ui.components.formatFileSize
import gg.rooftop.Rooftop.ui.components.openWebLink
import gg.rooftop.Rooftop.ui.components.rememberBoundedImageRequest
import gg.rooftop.Rooftop.ui.i18n.UiStrings
import gg.rooftop.Rooftop.ui.i18n.smallWordsFor
import gg.rooftop.Rooftop.ui.statusWord
import gg.rooftop.Rooftop.ui.theme.LocalRooftopPalette
import gg.rooftop.Rooftop.ui.viewer.ViewerAlbum
import gg.rooftop.Rooftop.ui.viewer.viewerAlbumOf
import kotlinx.coroutines.flow.first

/** `GROUP_MAX` of `shared/home.ts`. */
internal const val GROUP_MAX = 10
private const val SHARED_MAX = 20

private fun sharedFilesOf(notes: List<DirectNote>, keep: (FileRef) -> Boolean): List<FileRef> =
    notes.asReversed().flatMap { it.files }.filter { !it.encrypted && keep(it) }.distinctBy { it.id }.take(SHARED_MAX)

/**
 * The latest pictures and videos of a conversation, each once (a file sent again keeps its id), and none its sender
 * covered: a spoiler is uncovered in its message only.
 */
internal fun sharedMediaOf(notes: List<DirectNote>): List<FileRef> = sharedFilesOf(notes) { !it.isCovered && (it.isImage || it.isVideo) }

internal fun sharedDocumentsOf(notes: List<DirectNote>): List<FileRef> = sharedFilesOf(notes) { !it.isImage && !it.isVideo }

/** The latest links, each once: its address, and how it reads. Not a GIF, which is a picture. */
internal fun sharedLinksOf(notes: List<DirectNote>): List<Pair<String, String>> =
    notes.asReversed().filter { !it.system && !it.call && GifParser.parse(it.text) == null }
        .flatMap { note -> messageLinks(note.text).mapNotNull { part -> part.href?.let { it to part.display } } }
        .distinctBy { it.first }.take(SHARED_MAX)

/** The crown of whoever runs a group, the one of every app (`src/icons.ts`). */
private val Crown: ImageVector by lazy {
    ImageVector.Builder("Crown", 24.dp, 24.dp, 24f, 24f)
        .addPath(addPathNodes("M3.2 6.6A0.95 0.95 0 0 1 4.8 5.9L8.3 9.2L11.1 4.3A1.05 1.05 0 0 1 12.9 4.3L15.7 9.2L19.2 5.9A0.95 0.95 0 0 1 20.8 6.6L19.4 15.4H4.6ZM5.7 17H18.3A1.3 1.3 0 0 1 19.6 18.3V18.6A1.3 1.3 0 0 1 18.3 19.9H5.7A1.3 1.3 0 0 1 4.4 18.6V18.3A1.3 1.3 0 0 1 5.7 17Z"), fill = SolidColor(Color.Black)).build() // design-ok: tinted where it is drawn
}

/** What is asked before it is done. */
private sealed interface Asked {
    data object Leave : Asked
    data class Remove(val id: String, val name: String) : Asked
    data class Transfer(val id: String, val name: String) : Asked
}

/** What there is to know and to do about a private conversation, between two or several. */
@Composable
internal fun DmInfoSheet(
    withId: String,
    title: String,
    friend: Person?,
    group: Group?,
    allFriends: List<Person>,
    meAccountId: String,
    rawNotes: List<DirectNote>,
    frontUrl: String,
    isEncrypted: Boolean,
    canToggleE2ee: Boolean,
    strings: UiStrings,
    onStartCall: () -> Unit,
    onOpenPins: () -> Unit,
    onOpenE2ee: () -> Unit,
    onView: (ViewerAlbum) -> Unit,
    onRenameGroup: (String) -> Unit,
    onAddGroupMembers: (List<String>) -> Unit,
    onKickGroupMember: (String) -> Unit,
    onTransferGroup: (String) -> Unit,
    onLeaveGroup: () -> Unit,
    onPerson: (id: String, step: PersonStep) -> Unit,
    /** Between two, and not the official account. */
    person: DmPerson? = null,
    onDismiss: () -> Unit,
) {
    val p = LocalRooftopPalette.current
    val words = smallWordsFor(strings)
    var renaming by remember { mutableStateOf(false) }
    var adding by remember { mutableStateOf(false) }
    var asked by remember(group?.id) { mutableStateOf<Asked?>(null) }

    Sheet(if (group != null) words.groupInfo else strings.parity.conversationInfo, strings.close, onDismiss, scrolls = false) {
        Column(Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(4.dp)) {
                if (group != null && group.icon == null) Faces(group.people.filter { it.id != meAccountId }.ifEmpty { group.people }.take(3), frontUrl)
                else AvatarView(
                    name = title,
                    imageUrl = MediaUrls.fileUrl(frontUrl, true, friend?.avatar ?: group?.icon),
                    size = 64.dp,
                    status = friend?.effectiveStatus,
                    official = friend?.official == true,
                )
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    modifier = Modifier.clip(RoundedCornerShape(8.dp))
                        .then(if (group != null) Modifier.clickable(onClickLabel = strings.parity.renameGroup, role = Role.Button) { renaming = true } else Modifier)
                        .padding(horizontal = 8.dp, vertical = 4.dp),
                ) {
                    Text(title, color = p.t1, fontWeight = FontWeight.Bold, fontSize = 18.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                    if (group != null) Icon(Icons.Rounded.Edit, contentDescription = null, tint = p.t2, modifier = Modifier.size(16.dp))
                }
                val meta = when {
                    friend != null -> listOfNotNull(strings.statusWord(friend.effectiveStatus), friend.mood?.takeIf { it.isNotBlank() }).joinToString(" · ")
                    group != null -> words.membersOf(group.people.size.toString(), GROUP_MAX.toString())
                    else -> ""
                }
                if (meta.isNotBlank()) Text(meta, color = p.t2, fontSize = 13.sp, maxLines = 2, overflow = TextOverflow.Ellipsis)
            }
            if (person != null) {
                Together(person, strings)
                PrivateNote(person.note, strings, person.onNote)
            }
            if (group != null) SheetButton(words.addFriend, Icons.Rounded.PersonAdd, modifier = Modifier.fillMaxWidth(), enabled = group.people.size < GROUP_MAX) { adding = true }

            if (group != null) Section(words.members) {
                Column {
                    group.people.sortedByDescending { it.id == group.owner }.forEach { one ->
                        MemberRow(
                            one, allFriends.firstOrNull { it.id == one.id }, isMe = one.id == meAccountId, isOwner = one.id == group.owner,
                            mayManage = group.owner == meAccountId, frontUrl = frontUrl, strings = strings,
                            onOpen = { onPerson(one.id, PersonStep.CARD) },
                            onTransfer = { asked = Asked.Transfer(one.id, one.name) },
                            onRemove = { asked = Asked.Remove(one.id, one.name) },
                        )
                        val here = asked
                        if (here is Asked.Transfer && here.id == one.id) Question(words.transferAsk(one.name), words.transfer, strings.cancel, { asked = null }) { onTransferGroup(one.id) }
                        if (here is Asked.Remove && here.id == one.id) Question(words.removeAsk(one.name), words.remove, strings.cancel, { asked = null }) { onKickGroupMember(one.id) }
                    }
                }
            }

            Section(words.shared) { Shared(rawNotes, frontUrl, words.nothingShared, onView) }
            if (person != null) MutualSections(person.mutuals, frontUrl, strings, person.onFriend, person.onServer)

            Column {
                if (friend?.official != true) InfoRow(Icons.Rounded.Call, strings.call, onClick = onStartCall)
                InfoRow(Icons.Rounded.PushPin, strings.pins, onClick = onOpenPins)
                if (canToggleE2ee || isEncrypted) InfoRow(Icons.Rounded.Security, words.encryption, if (isEncrypted) words.on else words.off, onClick = onOpenE2ee)
                if (friend != null && !friend.official) {
                    InfoRow(Icons.Rounded.PersonRemove, strings.parity.removeFriend, danger = true) { onPerson(friend.id, PersonStep.UNFRIEND) }
                    InfoRow(Icons.Rounded.Block, strings.blockUser, danger = true) { onPerson(friend.id, PersonStep.BLOCK) }
                }
            }
        }
        if (group != null) {
            if (asked == Asked.Leave) Question(words.leaveAsk(title), words.leave, strings.cancel, { asked = null }, onLeaveGroup)
            else InfoRow(Icons.AutoMirrored.Rounded.ExitToApp, strings.parity.leaveGroup, danger = true) { asked = Asked.Leave }
        }
    }

    if (renaming && group != null) {
        var newName by remember(group.id) { mutableStateOf(group.name) }
        AlertDialog(
            onDismissRequest = { renaming = false },
            containerColor = p.s1,
            titleContentColor = p.t1,
            title = { Text(strings.parity.renameGroup, fontWeight = FontWeight.Bold) },
            text = {
                OutlinedTextField(
                    value = newName,
                    onValueChange = { newName = it.take(40) },
                    placeholder = { Text(strings.parity.groupNameHint) },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
            },
            confirmButton = {
                DialogButton(strings.save, enabled = newName.trim().isNotEmpty()) {
                    onRenameGroup(newName)
                    renaming = false
                }
            },
            dismissButton = { DialogCancel(strings.cancel) { renaming = false } },
        )
    }

    if (adding && group != null) {
        val currentIds = remember(group.people) { group.people.map { it.id }.toSet() }
        val candidates = remember(allFriends, currentIds) { allFriends.filter { !it.official && it.id !in currentIds } }
        var picked by remember { mutableStateOf(emptySet<String>()) }
        AlertDialog(
            onDismissRequest = { adding = false },
            containerColor = p.s1,
            titleContentColor = p.t1,
            title = { Text(words.addFriend, fontWeight = FontWeight.Bold) },
            text = {
                if (candidates.isEmpty()) {
                    Text(strings.parity.noFriendToAdd, color = p.t3, fontSize = 13.sp)
                } else {
                    LazyColumn(modifier = Modifier.heightIn(max = 280.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        items(candidates, key = { it.id }) { f ->
                            val checked = f.id in picked
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clip(RoundedCornerShape(10.dp))
                                    .clickable { picked = if (checked) picked - f.id else picked + f.id }
                                    .padding(vertical = 4.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Checkbox(
                                    checked = checked,
                                    onCheckedChange = { picked = if (it) picked + f.id else picked - f.id },
                                )
                                AvatarView(name = f.shownName, imageUrl = MediaUrls.fileUrl(frontUrl, true, f.avatar), size = 30.dp)
                                Spacer(Modifier.width(8.dp))
                                Text(f.shownName, color = p.t1, fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            }
                        }
                    }
                }
            },
            confirmButton = {
                DialogButton(words.addFriend, enabled = picked.isNotEmpty()) {
                    onAddGroupMembers(picked.toList())
                    adding = false
                }
            },
            dismissButton = { DialogCancel(strings.cancel) { adding = false } },
        )
    }
}

@Composable
private fun Question(title: String, label: String, cancel: String, onClose: () -> Unit, onSure: () -> Unit) = Ask(title, null, null, label, cancel, busy = false, onCancel = onClose) {
    onClose()
    onSure()
}

/** The others of a group without a picture of its own, side by side. */
@Composable
private fun Faces(people: List<GroupMember>, frontUrl: String) {
    val p = LocalRooftopPalette.current
    Row(horizontalArrangement = Arrangement.spacedBy((-14).dp)) {
        people.forEach { one ->
            Box(Modifier.border(3.dp, p.s1, CircleShape).padding(3.dp)) { AvatarView(one.name, MediaUrls.fileUrl(frontUrl, true, one.avatar), size = 56.dp) }
        }
    }
}

@Composable
private fun MemberRow(
    one: GroupMember,
    friend: Person?,
    isMe: Boolean,
    isOwner: Boolean,
    mayManage: Boolean,
    frontUrl: String,
    strings: UiStrings,
    onOpen: () -> Unit,
    onTransfer: () -> Unit,
    onRemove: () -> Unit,
) {
    val p = LocalRooftopPalette.current
    val words = smallWordsFor(strings)
    Row(
        modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).clickable(onClick = onOpen).heightIn(min = 54.dp).padding(vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        AvatarView(name = one.name, imageUrl = MediaUrls.fileUrl(frontUrl, true, one.avatar), size = 36.dp, status = friend?.effectiveStatus)
        Column(Modifier.weight(1f).padding(start = 12.dp)) {
            Text(if (isMe) "${one.name} (${words.you})" else one.name, color = p.t1, fontWeight = FontWeight.SemiBold, fontSize = 15.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
            val sub = if (isOwner) words.groupOwner else friend?.let { strings.statusWord(it.effectiveStatus) }
            if (sub != null) Text(sub, color = p.t2, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        if (isOwner) Box(Modifier.size(44.dp), contentAlignment = Alignment.Center) {
            Icon(Crown, contentDescription = null, tint = p.amber, modifier = Modifier.size(20.dp))
        } else if (mayManage && !isMe) {
            IconButton(onClick = onTransfer) { Icon(Crown, contentDescription = "${words.transferTo}, ${one.name}", tint = p.t2, modifier = Modifier.size(20.dp)) }
            IconButton(onClick = onRemove) { Icon(Icons.Rounded.PersonRemove, contentDescription = "${words.remove}, ${one.name}", tint = p.redHi, modifier = Modifier.size(20.dp)) }
        }
    }
}

/** Pictures and videos, then files, then links. */
@Composable
private fun Shared(notes: List<DirectNote>, frontUrl: String, nothing: String, onView: (ViewerAlbum) -> Unit) {
    val p = LocalRooftopPalette.current
    val context = LocalContext.current
    val media = remember(notes) { sharedMediaOf(notes) }
    val files = remember(notes) { sharedDocumentsOf(notes) }
    val links = remember(notes) { sharedLinksOf(notes) }
    if (media.isEmpty() && files.isEmpty() && links.isEmpty()) {
        Text(nothing, color = p.t2, fontSize = 14.sp)
        return
    }
    fun open(file: FileRef) {
        val from = notes.lastOrNull { n -> n.files.any { it.id == file.id } }
        viewerAlbumOf(from?.files ?: listOf(file), file.id, emptyList(), frontUrl, true)?.let(onView)
    }
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        if (media.isNotEmpty()) LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            items(media, key = { it.id }) { file ->
                val url = MediaUrls.fileUrl(frontUrl, true, file.poster?.takeIf { file.isVideo && it.isNotBlank() } ?: file.id)
                Box(Modifier.size(72.dp).clip(RoundedCornerShape(12.dp)).background(p.s2).clickable { open(file) }, contentAlignment = Alignment.Center) {
                    AsyncImage(rememberBoundedImageRequest(url, maxPx = 256), contentDescription = file.alt ?: file.name, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
                    if (file.isVideo) Icon(Icons.Rounded.PlayArrow, contentDescription = null, tint = Color.White, modifier = Modifier.size(26.dp).clip(CircleShape).background(Color.Black.copy(alpha = 0.6f)).padding(4.dp))
                }
            }
        }
        files.forEach { file -> SharedLine(Icons.AutoMirrored.Rounded.InsertDriveFile, file.name ?: file.type, formatFileSize(file.size)) { open(file) } }
        links.forEach { (href, shown) -> SharedLine(Icons.Rounded.Link, shown, "") { openWebLink(context, href) } }
    }
}

@Composable
internal fun SharedLine(icon: ImageVector, label: String, about: String, onOpen: () -> Unit) {
    val p = LocalRooftopPalette.current
    Row(
        modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(8.dp)).clickable(onClick = onOpen).heightIn(min = 44.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Icon(icon, contentDescription = null, tint = p.t2, modifier = Modifier.size(18.dp))
        Text(label, color = p.t1, fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
        if (about.isNotBlank()) Text(about, color = p.t3, fontSize = 12.sp)
    }
}

@Composable
private fun InfoRow(icon: ImageVector, label: String, about: String? = null, danger: Boolean = false, onClick: () -> Unit) {
    val p = LocalRooftopPalette.current
    Row(
        modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).clickable(onClick = onClick).heightIn(min = 50.dp).padding(horizontal = 8.dp, vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(18.dp),
    ) {
        Icon(icon, contentDescription = null, tint = if (danger) p.redHi else p.t2, modifier = Modifier.size(20.dp))
        Column(Modifier.weight(1f)) {
            Text(label, color = if (danger) p.redHi else p.t1, fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
            if (about != null) Text(about, color = p.t2, fontSize = 13.sp)
        }
        if (!danger) Icon(Icons.AutoMirrored.Rounded.KeyboardArrowRight, contentDescription = null, tint = p.t3, modifier = Modifier.size(20.dp))
    }
}
