package gg.rooftop.Rooftop.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.Logout
import androidx.compose.material.icons.automirrored.rounded.VolumeUp
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.DeleteOutline
import androidx.compose.material.icons.rounded.DoneAll
import androidx.compose.material.icons.rounded.Folder
import androidx.compose.material.icons.rounded.FolderOpen
import androidx.compose.material.icons.rounded.KeyboardArrowDown
import androidx.compose.material.icons.rounded.KeyboardArrowUp
import androidx.compose.material.icons.rounded.Settings
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil.compose.AsyncImage
import gg.rooftop.Rooftop.core.model.FolderVoice
import gg.rooftop.Rooftop.core.model.MediaUrls
import gg.rooftop.Rooftop.core.model.OpenFolderSettings
import gg.rooftop.Rooftop.core.model.SpaceDrop
import gg.rooftop.Rooftop.core.model.SpaceEntry
import gg.rooftop.Rooftop.core.model.SpaceFolder
import gg.rooftop.Rooftop.core.model.SpaceFolderShows
import gg.rooftop.Rooftop.core.model.SpaceRailItem
import gg.rooftop.Rooftop.core.model.SpaceRef
import gg.rooftop.Rooftop.core.model.SpaceServer
import gg.rooftop.Rooftop.core.model.SpaceShows
import gg.rooftop.Rooftop.core.model.cutFolderName
import gg.rooftop.Rooftop.core.model.folderHolding
import gg.rooftop.Rooftop.core.model.isCustomSpaceSlug
import gg.rooftop.Rooftop.core.model.madeFolder
import gg.rooftop.Rooftop.core.model.moveInSpaceRail
import gg.rooftop.Rooftop.core.model.newSpaceFolder
import gg.rooftop.Rooftop.core.model.outOfSpaceFolder
import gg.rooftop.Rooftop.core.model.spaceFolderShows
import gg.rooftop.Rooftop.core.model.spaceFolderTitle
import gg.rooftop.Rooftop.core.model.spaceRail
import gg.rooftop.Rooftop.core.model.stepInSpaceRail
import gg.rooftop.Rooftop.core.model.ungroupSpaces
import gg.rooftop.Rooftop.core.net.KeptSpaceLayout
import gg.rooftop.Rooftop.ui.components.DialogButton
import gg.rooftop.Rooftop.ui.components.DialogCancel
import gg.rooftop.Rooftop.ui.components.RooftopBrandMark
import gg.rooftop.Rooftop.ui.i18n.UiStrings
import gg.rooftop.Rooftop.ui.i18n.addServerWordsFor
import gg.rooftop.Rooftop.ui.theme.LocalRooftopPalette
import java.util.UUID

/** The folder colours offered, in the order of `UiStrings.folderColorNames`: those of the custom roles (shared/roles.ts). */
private val FOLDER_COLORS = listOf("#1EFF00", "#E6CC80", "#00CCFF", "#FF5468", "#F48CBA", "#FBBF24", "#2EE69C", "#94A3B8")

private fun folderColor(hex: String): Color? = hex.removePrefix("#").toLongOrNull(16)?.let { Color(0xFF000000 or it) } // design-ok: the colour the person chose

/** What the menus of the list do to it. */
private class RailActions(
    val onSelect: (String) -> Unit,
    val onChange: (List<SpaceRailItem>) -> Unit,
    val onToggle: (String) -> Unit,
    val onMarkRead: (List<String>) -> Unit,
    val onSettings: (SpaceFolder) -> Unit,
    val onRemoveCustom: (String) -> Unit,
    val mayLeave: (SpaceEntry) -> Boolean,
    val onLeave: (SpaceEntry) -> Unit,
)

/**
 * The servers, in the order and folders of the account. A folder opens in place; a long press on a server or a folder
 * opens its menu. `showsOf`: what a server has now, for its folder. `onChange`: false when nothing could be changed.
 * `after`: what follows the servers.
 */
@Composable
fun ServerRail(
    spaces: List<SpaceEntry>,
    layout: KeptSpaceLayout,
    selectedSlug: String,
    frontUrl: String,
    strings: UiStrings,
    showsOf: (SpaceEntry) -> SpaceShows,
    onSelectSpace: (String) -> Unit,
    onChange: (List<SpaceRailItem>) -> Boolean,
    onToggleFolder: (String) -> Unit,
    onMarkRead: (List<String>) -> Unit,
    onRemoveCustomServer: (String) -> Unit = {},
    mayLeave: (SpaceEntry) -> Boolean = { false },
    onLeave: (SpaceEntry) -> Unit = {},
    before: LazyListScope.() -> Unit = {},
    after: LazyListScope.() -> Unit,
) {
    val p = LocalRooftopPalette.current
    var settingsOf by remember { mutableStateOf<OpenFolderSettings?>(null) }
    val bySlug = remember(spaces) { spaces.associateBy { it.slug } }
    val rail = remember(spaces, layout) { spaceRail(spaces.map { it.slug }, layout.order, layout.folders) }
    // A folder just made opens its settings at once, so it gets a name.
    val change = { next: List<SpaceRailItem> ->
        if (onChange(next)) madeFolder(rail, next)?.let { settingsOf = OpenFolderSettings(it, unsaid = true) }
        Unit
    }
    val actions = RailActions(onSelectSpace, change, onToggleFolder, onMarkRead, { settingsOf = OpenFolderSettings(it) }, onRemoveCustomServer, mayLeave, onLeave)
    LaunchedEffect(layout) { settingsOf = settingsOf?.after(layout.folders, layout.changed) }
    val nameOf = { slug: String -> bySlug[slug]?.name ?: slug }

    LazyColumn(
        modifier = Modifier
            .width(68.dp)
            .fillMaxHeight()
            .background(p.s1)
            .padding(vertical = 10.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        before()
        items(rail, key = { if (it is SpaceFolder) "folder:${it.id}" else "server:${(it as SpaceServer).slug}" }) { item ->
            val server: @Composable (String) -> Unit = { slug ->
                bySlug[slug]?.let { entry ->
                    ServerTile(entry, entry.slug.equals(selectedSlug, ignoreCase = true), frontUrl, strings, rail, nameOf, actions)
                }
            }
            when (item) {
                is SpaceServer -> server(item.slug)
                is SpaceFolder -> {
                    val inside = item.slugs.mapNotNull { bySlug[it] }
                    FolderBox(
                        folder = item,
                        inside = inside,
                        shows = spaceFolderShows(item.name, inside.map(showsOf)),
                        open = item.id in layout.open,
                        selected = item.slugs.any { it.equals(selectedSlug, ignoreCase = true) },
                        frontUrl = frontUrl,
                        strings = strings,
                        rail = rail,
                        actions = actions,
                        server = server,
                    )
                }
            }
        }
        after()
    }

    settingsOf?.folder?.let { folder ->
        FolderSettingsDialog(
            folder = folder,
            placeholder = spaceFolderTitle("", folder.slugs.map(nameOf)),
            strings = strings,
            onDismiss = { settingsOf = null },
            onSave = { name, color ->
                settingsOf = null
                if (rail.any { it is SpaceFolder && it.id == folder.id }) {
                    onChange(rail.map { if (it is SpaceFolder && it.id == folder.id) it.copy(name = name, color = color) else it })
                }
            },
        )
    }
}

/** A server's picture, or its first letters while it is not there. */
@Composable
internal fun ServerPicture(entry: SpaceEntry, size: Dp, corner: Dp, onAccent: Boolean, frontUrl: String) {
    val p = LocalRooftopPalette.current
    val iconUrl = MediaUrls.fileUrl(entry.baseUrl(frontUrl), false, entry.icon)?.takeIf { it.isNotBlank() }
    var drawn by remember(iconUrl) { mutableStateOf(false) }
    Box(contentAlignment = Alignment.Center) {
        if (!drawn && entry.slug.equals("hub", ignoreCase = true)) {
            RooftopBrandMark(size = size, cornerRadius = corner)
        } else if (!drawn) {
            Text(
                text = entry.name.take(2).uppercase(),
                color = if (onAccent) p.accentInk else p.t1,
                fontWeight = FontWeight.Bold,
                fontSize = (size.value * 0.3f).sp,
                lineHeight = (size.value * 0.4f).sp,
            )
        }
        if (iconUrl != null) {
            AsyncImage(
                model = iconUrl,
                contentDescription = null,
                contentScale = ContentScale.Crop,
                onSuccess = { drawn = true },
                modifier = Modifier.size(size).clip(CircleShape),
            )
        }
    }
}

@Composable
private fun ServerTile(
    entry: SpaceEntry,
    selected: Boolean,
    frontUrl: String,
    strings: UiStrings,
    rail: List<SpaceRailItem>,
    nameOf: (String) -> String,
    actions: RailActions,
) {
    val p = LocalRooftopPalette.current
    var menuOpen by remember { mutableStateOf(false) }
    val label = listOfNotNull(
        entry.name,
        strings.mentionCount(entry.mentions).takeIf { !selected && entry.mentions > 0 },
        strings.unreadLabel.takeIf { !selected && entry.unread > 0 && entry.mentions == 0 },
    ).joinToString(", ")
    Box(contentAlignment = Alignment.Center) {
        if (selected) SelectedBar(Modifier.align(Alignment.CenterStart))
        Box(
            modifier = Modifier
                .padding(horizontal = 10.dp)
                .size(46.dp)
                .clip(RoundedCornerShape(if (selected) 14.dp else 23.dp))
                .background(if (selected) p.accent else p.s2)
                .combinedClickable(onClick = { actions.onSelect(entry.slug) }, onLongClick = { menuOpen = true })
                .semantics {
                    contentDescription = label
                    this.selected = selected
                },
            contentAlignment = Alignment.Center,
        ) {
            Box(Modifier.clearAndSetSemantics {}, contentAlignment = Alignment.Center) {
                ServerPicture(entry, 46.dp, if (selected) 14.dp else 23.dp, selected, frontUrl)
            }
        }
        if (entry.unread > 0 && !selected) {
            Box(
                modifier = Modifier
                    .align(Alignment.TopEnd)
                    .padding(end = 6.dp)
                    .size(10.dp)
                    .clip(CircleShape)
                    .background(if (entry.mentions > 0) p.red else p.t1)
            )
        }
        DropdownMenu(expanded = menuOpen, onDismissRequest = { menuOpen = false }, containerColor = p.s2) {
            ServerMenu(entry, strings, rail, nameOf, actions) { menuOpen = false }
        }
    }
}

@Composable
private fun SelectedBar(modifier: Modifier) {
    Box(
        modifier = modifier
            .width(3.dp)
            .height(28.dp)
            .clip(RoundedCornerShape(topEnd = 4.dp, bottomEnd = 4.dp))
            .background(LocalRooftopPalette.current.accent)
    )
}

@Composable
private fun MenuRow(label: String, icon: ImageVector?, enabled: Boolean = true, chosen: Boolean = false, danger: Boolean = false, onClick: () -> Unit) {
    val p = LocalRooftopPalette.current
    val tint = if (danger) p.redHi else if (enabled) p.t1 else p.t3.copy(alpha = 0.5f)
    DropdownMenuItem(
        text = { Text(label, color = tint, style = MaterialTheme.typography.bodyLarge, maxLines = 1, overflow = TextOverflow.Ellipsis) },
        leadingIcon = { if (icon != null) Icon(icon, contentDescription = null, tint = tint, modifier = Modifier.size(20.dp)) },
        enabled = enabled,
        modifier = if (chosen) Modifier.semantics { selected = true } else Modifier,
        onClick = onClick,
    )
}

/** The last line of a server's menu: leaving it, asked first. */
@Composable
internal fun LeaveServerRow(strings: UiStrings, onClick: () -> Unit) {
    MenuRow(addServerWordsFor(strings).leaveServer, Icons.AutoMirrored.Rounded.Logout, danger = true, onClick = onClick)
}

/** « Move up » and « Move down », each off when there is nowhere to go. */
@Composable
private fun MoveRows(ref: SpaceRef, rail: List<SpaceRailItem>, strings: UiStrings, change: (List<SpaceRailItem>?) -> Unit) {
    val up = stepInSpaceRail(rail, ref, up = true)
    val down = stepInSpaceRail(rail, ref, up = false)
    MenuRow(strings.moveUp, Icons.Rounded.KeyboardArrowUp, enabled = up != null) { change(up) }
    MenuRow(strings.moveDown, Icons.Rounded.KeyboardArrowDown, enabled = down != null) { change(down) }
}

@Composable
private fun ServerMenu(
    entry: SpaceEntry,
    strings: UiStrings,
    rail: List<SpaceRailItem>,
    nameOf: (String) -> String,
    actions: RailActions,
    close: () -> Unit,
) {
    val slug = entry.slug
    var choosing by remember { mutableStateOf(false) }
    val change = { next: List<SpaceRailItem>? ->
        close()
        if (next != null) actions.onChange(next)
    }
    if (!choosing) {
        MenuRow(strings.moveToFolder, Icons.Rounded.Folder) { choosing = true }
        MoveRows(SpaceRef.Server(slug), rail, strings, change)
        if (isCustomSpaceSlug(slug)) {
            HorizontalDivider(color = LocalRooftopPalette.current.hairlineStrong)
            MenuRow(addServerWordsFor(strings).removeServer, Icons.Rounded.DeleteOutline) {
                close()
                actions.onRemoveCustom(slug)
            }
        }
        if (remember(entry) { actions.mayLeave(entry) }) {
            HorizontalDivider(color = LocalRooftopPalette.current.hairlineStrong)
            LeaveServerRow(strings) { close(); actions.onLeave(entry) }
        }
        return
    }
    val inIt = folderHolding(rail, slug)
    val folders = rail.filterIsInstance<SpaceFolder>()
    Column(Modifier.widthIn(max = 260.dp)) {
        if (folders.isNotEmpty()) {
            MenuRow(strings.noFolder, Icons.Rounded.Check.takeIf { inIt == null }, chosen = inIt == null) { change(outOfSpaceFolder(rail, slug)) }
            folders.forEach { one ->
                MenuRow(spaceFolderTitle(one.name, one.slugs.map(nameOf)), Icons.Rounded.Check.takeIf { one.id == inIt?.id }, chosen = one.id == inIt?.id) {
                    change(if (one.id == inIt?.id) null else moveInSpaceRail(rail, SpaceRef.Server(slug), SpaceRef.Folder(one.id), SpaceDrop.INTO, ""))
                }
            }
            HorizontalDivider(color = LocalRooftopPalette.current.hairlineStrong)
        }
        MenuRow(strings.newFolder, Icons.Rounded.Add, enabled = inIt?.slugs?.size != 1) {
            change(newSpaceFolder(rail, slug, UUID.randomUUID().toString().take(8)))
        }
    }
}

/** A folder: closed, a tile with its first servers and what they have together; open, its servers under it. */
@Composable
private fun FolderBox(
    folder: SpaceFolder,
    inside: List<SpaceEntry>,
    shows: SpaceFolderShows,
    open: Boolean,
    selected: Boolean,
    frontUrl: String,
    strings: UiStrings,
    rail: List<SpaceRailItem>,
    actions: RailActions,
    server: @Composable (String) -> Unit,
) {
    val p = LocalRooftopPalette.current
    val color = folderColor(folder.color)
    val ground = color?.copy(alpha = 0.22f) ?: p.s2
    var menuOpen by remember { mutableStateOf(false) }
    val label = listOfNotNull(
        strings.folderNamed(shows.title),
        strings.mentionCount(shows.mentions).takeIf { !open && shows.mentions > 0 },
        strings.unreadLabel.takeIf { !open && shows.unread && shows.mentions == 0 },
        strings.inVoiceLabel.takeIf { !open && shows.voice != FolderVoice.NONE },
    ).joinToString(", ")

    Box(contentAlignment = Alignment.TopCenter) {
        if (open) {
            Box(Modifier.matchParentSize().padding(horizontal = 5.dp).clip(RoundedCornerShape(16.dp)).background(ground))
        }
        Column(
            modifier = Modifier.padding(bottom = if (open) 6.dp else 0.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Box(contentAlignment = Alignment.Center) {
                if (selected && !open) SelectedBar(Modifier.align(Alignment.CenterStart))
                Box(
                    modifier = Modifier
                        .padding(horizontal = 10.dp)
                        .size(46.dp)
                        .clip(RoundedCornerShape(14.dp))
                        .background(if (open) Color.Transparent else ground)
                        .combinedClickable(onClick = { actions.onToggle(folder.id) }, onLongClick = { menuOpen = true })
                        .semantics {
                            contentDescription = label
                            stateDescription = if (open) strings.folderOpen else strings.folderClosed
                        },
                    contentAlignment = Alignment.Center,
                ) {
                    if (open) {
                        Icon(Icons.Rounded.FolderOpen, contentDescription = null, tint = color ?: p.t2, modifier = Modifier.size(24.dp))
                    } else {
                        FolderGrid(inside.take(4), frontUrl)
                    }
                }
                if (!open) {
                    if (shows.voice != FolderVoice.NONE) {
                        Icon(
                            Icons.AutoMirrored.Rounded.VolumeUp,
                            contentDescription = null,
                            tint = if (shows.voice == FolderVoice.MINE) p.green else p.t1,
                            modifier = Modifier
                                .align(Alignment.BottomEnd)
                                .padding(end = 6.dp)
                                .size(17.dp)
                                .clip(CircleShape)
                                .background(p.s1)
                                .padding(2.dp),
                        )
                    }
                    if (shows.mentions > 0) {
                        Text(
                            text = if (shows.mentions > 99) "99+" else shows.mentions.toString(),
                            color = Color.White,
                            fontSize = 10.sp,
                            lineHeight = 14.sp,
                            fontWeight = FontWeight.Bold,
                            modifier = Modifier
                                .align(Alignment.TopEnd)
                                .padding(end = 4.dp)
                                .clip(CircleShape)
                                .background(p.red)
                                .padding(horizontal = 5.dp)
                                .clearAndSetSemantics {},
                        )
                    } else if (shows.unread) {
                        Box(Modifier.align(Alignment.TopEnd).padding(end = 6.dp).size(10.dp).clip(CircleShape).background(p.t1))
                    }
                }
                DropdownMenu(expanded = menuOpen, onDismissRequest = { menuOpen = false }, containerColor = p.s2) {
                    val change = { next: List<SpaceRailItem>? ->
                        menuOpen = false
                        if (next != null) actions.onChange(next)
                    }
                    MenuRow(strings.markAsRead, Icons.Rounded.DoneAll, enabled = shows.unread) {
                        menuOpen = false
                        actions.onMarkRead(inside.filter { it.unread > 0 || it.mentions > 0 }.map { it.slug })
                    }
                    MoveRows(SpaceRef.Folder(folder.id), rail, strings, change)
                    MenuRow(strings.folderSettings, Icons.Rounded.Settings) {
                        menuOpen = false
                        actions.onSettings(folder)
                    }
                    MenuRow(strings.ungroupServers, Icons.Rounded.Close) { change(ungroupSpaces(rail, folder.id)) }
                }
            }
            if (open) folder.slugs.forEach { server(it) }
        }
    }
}

@Composable
private fun FolderGrid(first: List<SpaceEntry>, frontUrl: String) {
    val p = LocalRooftopPalette.current
    Column(Modifier.size(38.dp).clearAndSetSemantics {}, verticalArrangement = Arrangement.spacedBy(4.dp)) {
        first.chunked(2).forEach { row ->
            Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                row.forEach { entry ->
                    Box(Modifier.size(17.dp).clip(CircleShape).background(p.s4), contentAlignment = Alignment.Center) {
                        ServerPicture(entry, 17.dp, 8.5.dp, false, frontUrl)
                    }
                }
            }
        }
    }
}

@Composable
private fun FolderSettingsDialog(
    folder: SpaceFolder,
    placeholder: String,
    strings: UiStrings,
    onDismiss: () -> Unit,
    onSave: (name: String, color: String) -> Unit,
) {
    val p = LocalRooftopPalette.current
    var name by remember { mutableStateOf(TextFieldValue(folder.name, TextRange(0, folder.name.length))) }
    var color by remember { mutableStateOf(folder.color.uppercase()) }
    val focus = remember { FocusRequester() }
    val save = { onSave(name.text.trim(), color) }
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = p.s1,
        titleContentColor = p.t1,
        title = { Text(strings.folderSettings, fontWeight = FontWeight.Bold) },
        text = {
            LaunchedEffect(Unit) { runCatching { focus.requestFocus() } }
            Column(verticalArrangement = Arrangement.spacedBy(14.dp)) {
                OutlinedTextField(
                    value = name,
                    onValueChange = {
                        val cut = cutFolderName(it.text)
                        name = if (cut == it.text) it else TextFieldValue(cut, TextRange(minOf(it.selection.end, cut.length)))
                    },
                    label = { Text(strings.folderName) },
                    placeholder = { Text(placeholder, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                    singleLine = true,
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
                    keyboardActions = KeyboardActions(onDone = { save() }),
                    modifier = Modifier.fillMaxWidth().focusRequester(focus),
                )
                Text(strings.colorLabel, color = p.t2, fontSize = 13.sp)
                FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    (listOf("" to strings.noColor) + FOLDER_COLORS.zip(strings.folderColorNames)).forEach { (hex, label) ->
                        val chosen = hex == color
                        Box(
                            modifier = Modifier
                                .size(44.dp)
                                .clip(CircleShape)
                                .clickable { color = hex }
                                .semantics {
                                    contentDescription = label
                                    selected = chosen
                                },
                            contentAlignment = Alignment.Center,
                        ) {
                            Box(
                                modifier = Modifier
                                    .size(32.dp)
                                    .clip(CircleShape)
                                    .background(folderColor(hex) ?: p.s3)
                                    .border(if (chosen) 3.dp else 1.dp, if (chosen) p.t1 else p.hairlineStrong, CircleShape),
                                contentAlignment = Alignment.Center,
                            ) {
                                if (hex.isEmpty()) Icon(Icons.Rounded.Close, contentDescription = null, tint = p.t2, modifier = Modifier.size(16.dp))
                            }
                        }
                    }
                }
            }
        },
        confirmButton = { DialogButton(strings.save, onClick = save) },
        dismissButton = { DialogCancel(strings.cancel, onClick = onDismiss) },
    )
}
