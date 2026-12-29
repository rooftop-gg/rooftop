package gg.rooftop.Rooftop.ui.screens

import android.net.Uri
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.Send
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.Group
import androidx.compose.material.icons.automirrored.rounded.InsertDriveFile
import androidx.compose.material.icons.rounded.Tag
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil.compose.AsyncImage
import gg.rooftop.Rooftop.core.model.MediaUrls
import gg.rooftop.Rooftop.core.model.SendPlace
import gg.rooftop.Rooftop.core.model.found
import gg.rooftop.Rooftop.core.model.sendPlaces
import gg.rooftop.Rooftop.ui.RooftopUiState
import gg.rooftop.Rooftop.ui.SendWhat
import gg.rooftop.Rooftop.ui.components.AvatarView
import gg.rooftop.Rooftop.ui.components.Kind
import gg.rooftop.Rooftop.ui.components.Sheet
import gg.rooftop.Rooftop.ui.components.SheetButton
import gg.rooftop.Rooftop.ui.components.SheetField
import gg.rooftop.Rooftop.ui.i18n.UiStrings
import gg.rooftop.Rooftop.ui.i18n.smallWordsFor
import gg.rooftop.Rooftop.ui.theme.LocalRooftopPalette

/** Share target sheet for content coming from another app. One place, one tap, and it leaves. */
@Composable
internal fun SendToSheet(
    what: SendWhat.Share,
    ui: RooftopUiState,
    frontUrl: String,
    strings: UiStrings,
    onSend: (SendPlace, String) -> Boolean,
    onClose: () -> Unit,
) {
    val p = LocalRooftopPalette.current
    val words = smallWordsFor(strings)
    var note by rememberSaveable { mutableStateOf("") }
    var query by rememberSaveable { mutableStateOf("") }
    val given = what.chosen
    var chosen by rememberSaveable { mutableStateOf(given?.key) }
    val withFiles = what.uris.isNotEmpty()
    val space = ui.activeSpace
    val places = remember(space.slug, space.connected, space.channels, ui.friends, ui.groups, ui.sentPlaces, withFiles) {
        val all = sendPlaces(
            server = if (space.connected) space.slug else "", serverName = space.info.name, channels = space.channels,
            friends = ui.friends, groups = ui.groups, me = ui.meAccountId,
            lastSaid = ui.dmNotes.mapValues { (_, notes) -> notes.maxOfOrNull { it.at } ?: 0L },
            sent = ui.sentPlaces, withFiles = withFiles, privately = words.directMessage, group = words.group,
        )
        if (given == null || all.any { it.key == given.key }) all else listOf(given) + all
    }
    val shown = remember(places, query) { places.found(query) }
    val to = places.firstOrNull { it.key == chosen }

    Sheet(words.sendTo, strings.close, onClose, scrolls = false) {
        Shared(what.text, what.uris)
        SheetField(note, words.addMessage, { note = it }, lines = 3, keyboard = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences))
        SheetField(query, words.searchPlace, { query = it })
        Text(words.recent, color = p.t3, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
        LazyColumn(Modifier.weight(1f, fill = false).heightIn(min = 120.dp).selectableGroup()) {
            if (shown.isEmpty()) item { Text(words.noPlace, color = p.t2, fontSize = 14.sp, modifier = Modifier.padding(vertical = 12.dp)) }
            items(shown, key = { it.key }) { one -> PlaceRow(one, one.key == chosen, frontUrl) { chosen = one.key } }
        }
        SheetButton(
            to?.let { words.sendToOne(it.label) } ?: strings.send, Icons.AutoMirrored.Rounded.Send, kind = Kind.MAIN, modifier = Modifier.fillMaxWidth(), enabled = to != null,
        ) { to?.let { onSend(it, note) } }
    }
}

@Composable
private fun Shared(text: String?, uris: List<Uri>) {
    val p = LocalRooftopPalette.current
    Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(p.s2).padding(10.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        if (uris.isNotEmpty()) LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            itemsIndexed(uris, key = { index, uri -> "$index:$uri" }) { _, uri ->
                Box(Modifier.size(56.dp).clip(RoundedCornerShape(8.dp)).background(p.s3), contentAlignment = Alignment.Center) {
                    Icon(Icons.AutoMirrored.Rounded.InsertDriveFile, contentDescription = null, tint = p.t3, modifier = Modifier.size(20.dp))
                    AsyncImage(uri, contentDescription = null, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
                }
            }
        }
        if (!text.isNullOrBlank()) Text(text, color = p.t1, fontSize = 14.sp, maxLines = 3, overflow = TextOverflow.Ellipsis)
    }
}

@Composable
private fun PlaceRow(place: SendPlace, on: Boolean, frontUrl: String, onChoose: () -> Unit) {
    val p = LocalRooftopPalette.current
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(if (on) p.s2 else Color.Transparent)
            .selectable(selected = on, role = Role.RadioButton, onClick = onChoose).heightIn(min = 56.dp).padding(horizontal = 8.dp, vertical = 6.dp),
    ) {
        when {
            !place.isDm -> Tile(Icons.Rounded.Tag)
            place.isGroup && place.avatar == null -> Tile(Icons.Rounded.Group)
            else -> AvatarView(place.label, MediaUrls.fileUrl(frontUrl, true, place.avatar), size = 38.dp, status = place.status)
        }
        Column(Modifier.weight(1f)) {
            Text(place.label, color = p.t1, fontSize = 15.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (place.sub.isNotBlank()) Text(place.sub, color = p.t3, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        Box(
            contentAlignment = Alignment.Center,
            modifier = Modifier.size(22.dp).clip(CircleShape).background(if (on) p.accent else Color.Transparent).border(1.5.dp, if (on) p.accent else p.t3, CircleShape),
        ) { if (on) Icon(Icons.Rounded.Check, contentDescription = null, tint = p.accentInk, modifier = Modifier.size(14.dp)) }
    }
}

@Composable
private fun Tile(icon: ImageVector) {
    val p = LocalRooftopPalette.current
    Box(Modifier.size(38.dp).clip(RoundedCornerShape(12.dp)).background(p.s3), contentAlignment = Alignment.Center) {
        Icon(icon, contentDescription = null, tint = p.t2, modifier = Modifier.size(18.dp))
    }
}
