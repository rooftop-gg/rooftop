package gg.rooftop.Rooftop.ui.screens

import android.net.Uri
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsFocusedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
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
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.InsertDriveFile
import androidx.compose.material.icons.automirrored.rounded.Send
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.Group
import androidx.compose.material.icons.rounded.Lock
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material.icons.rounded.Tag
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.LocalTextStyle
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil.compose.AsyncImage
import gg.rooftop.Rooftop.core.model.MediaUrls
import gg.rooftop.Rooftop.core.model.SendFilter
import gg.rooftop.Rooftop.core.model.SendPlace
import gg.rooftop.Rooftop.core.model.SpaceChannelPool
import gg.rooftop.Rooftop.core.model.filtered
import gg.rooftop.Rooftop.core.model.sendPlaces
import gg.rooftop.Rooftop.ui.RooftopUiState
import gg.rooftop.Rooftop.ui.SendWhat
import gg.rooftop.Rooftop.ui.components.AvatarView
import gg.rooftop.Rooftop.ui.components.Sheet
import gg.rooftop.Rooftop.ui.i18n.UiStrings
import gg.rooftop.Rooftop.ui.i18n.dmWordsFor
import gg.rooftop.Rooftop.ui.i18n.smallWordsFor
import gg.rooftop.Rooftop.ui.theme.LocalRooftopPalette

/** SOTA 2026 share target sheet for content coming from another app (full parity with iOS `SendToSheet`).
 * Opens full-height with a pinned cross-server search bar, compact auto-collapsing media strip,
 * server/scope filter pills, multi-recipient selection chips, and a sticky bottom caption+send dock.
 */
@Composable
internal fun SendToSheet(
    what: SendWhat.Share,
    ui: RooftopUiState,
    frontUrl: String,
    strings: UiStrings,
    otherSpaces: List<SpaceChannelPool> = emptyList(),
    onSelectSpace: (String) -> Unit = {},
    onSend: (List<SendPlace>, String, List<Uri>) -> Boolean,
    onClose: () -> Unit,
) {
    val p = LocalRooftopPalette.current
    val words = smallWordsFor(strings)
    val dmWords = dmWordsFor(strings)
    var note by rememberSaveable { mutableStateOf("") }
    var query by rememberSaveable { mutableStateOf("") }
    var uris by remember(what) { mutableStateOf(what.uris) }
    var filterKey by rememberSaveable { mutableStateOf("all") }
    val given = what.chosen
    var chosenKeys by rememberSaveable { mutableStateOf(listOfNotNull(given?.key)) }
    val searchInteraction = remember { MutableInteractionSource() }
    val searchFocused by searchInteraction.collectIsFocusedAsState()
    val noteInteraction = remember { MutableInteractionSource() }
    val noteFocused by noteInteraction.collectIsFocusedAsState()

    val isSearching = query.isNotBlank()
    val compactPreview = isSearching || searchFocused
    val filter: SendFilter = when {
        filterKey == "all" -> SendFilter.All
        filterKey == "direct" -> SendFilter.Direct
        filterKey.startsWith("srv:") -> SendFilter.Server(filterKey.removePrefix("srv:"))
        else -> SendFilter.All
    }

    val withFiles = uris.isNotEmpty()
    val space = ui.activeSpace
    val places = remember(
        space.slug, space.connected, space.channels, otherSpaces, ui.catchupItems,
        ui.friends, ui.groups, ui.sentPlaces, ui.dmE2eeTargets, withFiles,
    ) {
        val all = sendPlaces(
            server = if (space.connected) space.slug else "",
            serverName = space.info.name,
            channels = space.channels,
            friends = ui.friends,
            groups = ui.groups,
            me = ui.meAccountId,
            lastSaid = ui.dmNotes.mapValues { (_, notes) -> notes.maxOfOrNull { it.at } ?: 0L },
            sent = ui.sentPlaces,
            withFiles = withFiles,
            privately = words.directMessage,
            group = words.group,
            otherSpaces = otherSpaces,
            catchup = ui.catchupItems,
            dmEncrypted = ui.dmE2eeTargets,
        )
        if (given == null || all.any { it.key == given.key }) all else listOf(given) + all
    }
    val placesByKey = remember(places) { places.associateBy { it.key } }
    val chosenPlaces = remember(chosenKeys, placesByKey) { chosenKeys.mapNotNull { placesByKey[it] } }
    val shown = remember(places, query, filter) { places.filtered(query, filter) }

    Sheet(words.sendTo, strings.close, onClose, scrolls = false, fillHeight = true) {
        // 1. Pinned cross-server search bar
        SearchField(
            value = query,
            placeholder = words.searchPlace,
            clearLabel = dmWords.clear,
            focused = searchFocused,
            interactionSource = searchInteraction,
            onChange = { query = it },
        )

        // 2. Compact auto-collapsing media strip
        if (uris.isNotEmpty() || !what.text.isNullOrBlank()) {
            SharedStrip(
                text = what.text,
                uris = uris,
                compact = compactPreview,
                removeLabel = words.remove,
                onRemove = { idx ->
                    if (uris.size > 1 && idx in uris.indices) {
                        uris = uris.toMutableList().also { it.removeAt(idx) }
                    }
                },
            )
        }

        // 3. Server / Scope filter pills (hidden while searching since search is global across all servers)
        if (!isSearching) {
            LazyRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                item(key = "f:all") {
                    FilterChip(words.recent, active = filterKey == "all") { filterKey = "all" }
                }
                item(key = "f:direct") {
                    FilterChip(strings.tabMessages, active = filterKey == "direct") { filterKey = "direct" }
                }
                items(ui.spaces, key = { "f:srv:${it.slug.lowercase()}" }) { sp ->
                    val slug = sp.slug.lowercase()
                    val key = "srv:$slug"
                    FilterChip(sp.name, active = filterKey == key) {
                        filterKey = key
                        if (places.none { !it.isDm && it.server.equals(slug, ignoreCase = true) }) {
                            onSelectSpace(sp.slug)
                        }
                    }
                }
            }
        }

        HorizontalDivider(color = p.hairline)

        // 4. Expansive scrollable destination list (takes all remaining vertical space above keyboard)
        val destListState = key(filterKey) { rememberLazyListState() }
        LazyColumn(
            state = destListState,
            modifier = Modifier
                .fillMaxWidth()
                .weight(1f),
            verticalArrangement = Arrangement.spacedBy(2.dp),
            contentPadding = PaddingValues(vertical = 4.dp),
        ) {
            if (!isSearching && filter == SendFilter.All && shown.isNotEmpty()) {
                item(key = "heading:recent") {
                    Text(
                        words.recent,
                        color = p.t3,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.SemiBold,
                        modifier = Modifier.padding(start = 4.dp, top = 2.dp, bottom = 4.dp),
                    )
                }
            }
            if (shown.isEmpty()) {
                item(key = "empty") {
                    Column(
                        modifier = Modifier.fillMaxWidth().padding(vertical = 32.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Icon(Icons.Rounded.Search, contentDescription = null, tint = p.t3, modifier = Modifier.size(22.dp))
                        Text(words.noPlace, color = p.t3, fontSize = 14.sp)
                    }
                }
            }
            items(shown, key = { it.key }) { one ->
                val isSelected = one.key in chosenKeys
                PlaceRow(one, isSelected, frontUrl) {
                    chosenKeys = if (isSelected) {
                        chosenKeys.filterNot { it == one.key }
                    } else {
                        if (isSearching) query = ""
                        chosenKeys + one.key
                    }
                }
            }
        }

        // 5. Sticky bottom dock: selected chips + compact caption field + primary Send button
        HorizontalDivider(color = p.hairline)
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            if (chosenPlaces.isNotEmpty()) {
                LazyRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    items(chosenPlaces, key = { "sel:${it.key}" }) { one ->
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(4.dp),
                            modifier = Modifier
                                .clip(RoundedCornerShape(999.dp))
                                .background(p.accent.copy(alpha = 0.18f))
                                .clickable(role = Role.Button, onClickLabel = words.remove) {
                                    chosenKeys = chosenKeys.filterNot { it == one.key }
                                }
                                .padding(start = 10.dp, end = 8.dp, top = 5.dp, bottom = 5.dp),
                        ) {
                            Text(
                                text = if (one.isDm) one.label else "#${one.label}",
                                color = p.accentSoft,
                                fontSize = 12.sp,
                                fontWeight = FontWeight.SemiBold,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            Icon(
                                Icons.Rounded.Close,
                                contentDescription = words.remove,
                                tint = p.accentSoft,
                                modifier = Modifier.size(13.dp),
                            )
                        }
                    }
                }
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.Bottom,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Box(
                    modifier = Modifier
                        .weight(1f)
                        .clip(RoundedCornerShape(20.dp))
                        .background(p.inputWell)
                        .border(1.dp, if (noteFocused) p.accent else p.hairlineStrong, RoundedCornerShape(20.dp))
                        .padding(horizontal = 14.dp, vertical = 10.dp),
                ) {
                    if (note.isEmpty()) {
                        Text(words.addMessage, color = p.t3, fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                    BasicTextField(
                        value = note,
                        onValueChange = { note = it },
                        maxLines = 3,
                        textStyle = LocalTextStyle.current.copy(color = p.t1, fontSize = 14.sp),
                        cursorBrush = SolidColor(p.accent),
                        keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
                        interactionSource = noteInteraction,
                        modifier = Modifier.fillMaxWidth().semantics { contentDescription = words.addMessage },
                    )
                }

                val canSend = chosenPlaces.isNotEmpty()
                val sendDesc = if (chosenPlaces.isEmpty()) {
                    strings.send
                } else {
                    words.sendToOne(chosenPlaces.joinToString(", ") { if (it.isDm) it.label else "#${it.label}" })
                }
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.Center,
                    modifier = Modifier
                        .heightIn(min = 44.dp)
                        .clip(RoundedCornerShape(999.dp))
                        .background(if (canSend) p.accent else p.s3)
                        .clickable(enabled = canSend, role = Role.Button, onClickLabel = sendDesc) {
                            if (canSend) onSend(chosenPlaces, note, uris)
                        }
                        .padding(horizontal = if (chosenPlaces.size > 1) 14.dp else 13.dp),
                ) {
                    Icon(
                        Icons.AutoMirrored.Rounded.Send,
                        contentDescription = sendDesc,
                        tint = if (canSend) p.accentInk else p.t3,
                        modifier = Modifier.size(18.dp),
                    )
                    if (chosenPlaces.size > 1) {
                        Spacer(Modifier.width(5.dp))
                        Text(
                            "${chosenPlaces.size}",
                            color = p.accentInk,
                            fontSize = 13.sp,
                            fontWeight = FontWeight.Bold,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun SearchField(
    value: String,
    placeholder: String,
    clearLabel: String,
    focused: Boolean,
    interactionSource: MutableInteractionSource,
    onChange: (String) -> Unit,
) {
    val p = LocalRooftopPalette.current
    val shape = RoundedCornerShape(12.dp)
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 44.dp)
            .clip(shape)
            .background(p.inputWell)
            .border(1.dp, if (focused) p.accent else p.hairlineStrong, shape)
            .padding(horizontal = 12.dp, vertical = 8.dp),
    ) {
        Icon(
            Icons.Rounded.Search,
            contentDescription = null,
            tint = if (focused) p.accent else p.t3,
            modifier = Modifier.size(18.dp),
        )
        Box(modifier = Modifier.weight(1f)) {
            if (value.isEmpty()) {
                Text(placeholder, color = p.t3, fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            BasicTextField(
                value = value,
                onValueChange = onChange,
                singleLine = true,
                textStyle = LocalTextStyle.current.copy(color = p.t1, fontSize = 15.sp),
                cursorBrush = SolidColor(p.accent),
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                interactionSource = interactionSource,
                modifier = Modifier.fillMaxWidth().semantics { contentDescription = placeholder },
            )
        }
        if (value.isNotEmpty()) {
            Box(
                contentAlignment = Alignment.Center,
                modifier = Modifier
                    .size(28.dp)
                    .clip(CircleShape)
                    .clickable(role = Role.Button, onClickLabel = clearLabel) { onChange("") },
            ) {
                Icon(Icons.Rounded.Close, contentDescription = clearLabel, tint = p.t3, modifier = Modifier.size(16.dp))
            }
        }
    }
}

@Composable
private fun SharedStrip(
    text: String?,
    uris: List<Uri>,
    compact: Boolean,
    removeLabel: String,
    onRemove: (Int) -> Unit,
) {
    val p = LocalRooftopPalette.current
    if (compact) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(10.dp))
                .background(p.s2)
                .padding(horizontal = 10.dp, vertical = 6.dp),
        ) {
            if (uris.isNotEmpty()) {
                Box(Modifier.size(24.dp).clip(RoundedCornerShape(6.dp)).background(p.s3), contentAlignment = Alignment.Center) {
                    Icon(Icons.AutoMirrored.Rounded.InsertDriveFile, contentDescription = null, tint = p.t3, modifier = Modifier.size(14.dp))
                    AsyncImage(uris.first(), contentDescription = null, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
                }
                Text(
                    text = if (uris.size == 1) (uris.first().lastPathSegment ?: "1") else "${uris.size}",
                    color = p.t2,
                    fontSize = 12.sp,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
            } else if (!text.isNullOrBlank()) {
                Text(text, color = p.t2, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
            }
        }
        return
    }

    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .background(p.s2)
            .padding(8.dp),
    ) {
        if (uris.isNotEmpty()) {
            LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.weight(1f, fill = false)) {
                itemsIndexed(uris, key = { index, uri -> "$index:$uri" }) { idx, uri ->
                    Box(Modifier.size(48.dp)) {
                        Box(Modifier.fillMaxSize().clip(RoundedCornerShape(8.dp)).background(p.s3), contentAlignment = Alignment.Center) {
                            Icon(Icons.AutoMirrored.Rounded.InsertDriveFile, contentDescription = null, tint = p.t3, modifier = Modifier.size(18.dp))
                            AsyncImage(uri, contentDescription = null, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
                        }
                        if (uris.size > 1) {
                            Box(
                                contentAlignment = Alignment.Center,
                                modifier = Modifier
                                    .align(Alignment.TopEnd)
                                    .size(18.dp)
                                    .clip(CircleShape)
                                    .background(p.s0.copy(alpha = 0.78f))
                                    .clickable(role = Role.Button, onClickLabel = removeLabel) { onRemove(idx) },
                            ) {
                                Icon(Icons.Rounded.Close, contentDescription = removeLabel, tint = Color.White, modifier = Modifier.size(11.dp))
                            }
                        }
                    }
                }
            }
        }
        if (!text.isNullOrBlank()) {
            Text(text, color = p.t1, fontSize = 13.sp, maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
        } else if (uris.size == 1) {
            uris.first().lastPathSegment?.takeIf { it.isNotBlank() }?.let { label ->
                Text(label, color = p.t1, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
            }
        }
    }
}

@Composable
private fun FilterChip(label: String, active: Boolean, onClick: () -> Unit) {
    val p = LocalRooftopPalette.current
    Box(
        contentAlignment = Alignment.Center,
        modifier = Modifier
            .heightIn(min = 32.dp)
            .clip(RoundedCornerShape(999.dp))
            .background(if (active) p.accent else p.s2)
            .border(1.dp, if (active) p.accent else p.hairlineStrong, RoundedCornerShape(999.dp))
            .clickable(role = Role.Tab, onClick = onClick)
            .semantics { selected = active }
            .padding(horizontal = 12.dp, vertical = 6.dp),
    ) {
        Text(
            text = label,
            color = if (active) p.accentInk else p.t2,
            fontSize = 13.sp,
            fontWeight = FontWeight.SemiBold,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

@Composable
private fun PlaceRow(place: SendPlace, on: Boolean, frontUrl: String, onChoose: () -> Unit) {
    val p = LocalRooftopPalette.current
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .background(if (on) p.s2 else Color.Transparent)
            .clickable(role = Role.Checkbox, onClick = onChoose)
            .semantics { selected = on }
            .heightIn(min = 52.dp)
            .padding(horizontal = 8.dp, vertical = 6.dp),
    ) {
        when {
            !place.isDm -> Tile(Icons.Rounded.Tag, accent = on)
            place.isGroup && place.avatar == null -> Tile(Icons.Rounded.Group, accent = false)
            else -> AvatarView(place.label, MediaUrls.fileUrl(frontUrl, true, place.avatar), size = 38.dp, status = place.status)
        }
        Column(Modifier.weight(1f)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                Text(
                    text = if (place.isDm) place.label else "#${place.label}",
                    color = p.t1,
                    fontSize = 15.sp,
                    fontWeight = FontWeight.SemiBold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f, fill = false),
                )
                if (place.encrypted) {
                    Icon(Icons.Rounded.Lock, contentDescription = null, tint = p.green, modifier = Modifier.size(13.dp))
                }
            }
            if (place.sub.isNotBlank()) {
                Text(place.sub, color = p.t3, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
        Box(
            contentAlignment = Alignment.Center,
            modifier = Modifier
                .size(22.dp)
                .clip(CircleShape)
                .background(if (on) p.accent else Color.Transparent)
                .border(1.5.dp, if (on) p.accent else p.t3, CircleShape),
        ) {
            if (on) Icon(Icons.Rounded.Check, contentDescription = null, tint = p.accentInk, modifier = Modifier.size(14.dp))
        }
    }
}

@Composable
private fun Tile(icon: ImageVector, accent: Boolean) {
    val p = LocalRooftopPalette.current
    Box(
        Modifier
            .size(38.dp)
            .clip(RoundedCornerShape(10.dp))
            .background(if (accent) p.accent.copy(alpha = 0.18f) else p.s3),
        contentAlignment = Alignment.Center,
    ) {
        Icon(icon, contentDescription = null, tint = if (accent) p.accentSoft else p.t2, modifier = Modifier.size(18.dp))
    }
}
