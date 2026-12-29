package gg.rooftop.Rooftop.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.VolumeUp
import androidx.compose.material.icons.rounded.Folder
import androidx.compose.material.icons.rounded.Lock
import androidx.compose.material.icons.rounded.Tag
import androidx.compose.material3.Icon
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import gg.rooftop.Rooftop.core.model.Category
import gg.rooftop.Rooftop.core.model.Channel
import gg.rooftop.Rooftop.core.model.ROOM_TOPIC_MAX
import gg.rooftop.Rooftop.core.model.SERVER_NAME_MAX
import gg.rooftop.Rooftop.core.model.ServerChange
import gg.rooftop.Rooftop.core.model.oneLine
import gg.rooftop.Rooftop.ui.components.Choice
import gg.rooftop.Rooftop.ui.components.Kind
import gg.rooftop.Rooftop.ui.components.Segments
import gg.rooftop.Rooftop.ui.components.Sheet
import gg.rooftop.Rooftop.ui.components.SheetButton
import gg.rooftop.Rooftop.ui.components.SheetField
import gg.rooftop.Rooftop.ui.components.Trouble
import gg.rooftop.Rooftop.ui.i18n.UiStrings
import gg.rooftop.Rooftop.ui.i18n.smallWordsFor
import gg.rooftop.Rooftop.ui.theme.LocalRooftopPalette

internal const val NEW_CATEGORY = "category"

/** What is written in the window, asked of the server; null while there is no name, or nothing changed. */
internal fun roomAsked(
    kind: String,
    name: String,
    topic: String,
    categoryId: String?,
    closed: Boolean,
    renamed: Category?,
    channels: List<Channel>,
    categories: List<Category>,
): ServerChange? {
    val said = oneLine(name, SERVER_NAME_MAX)
    return when {
        said.isEmpty() -> null
        renamed != null -> ServerChange.RenameCategory(renamed.id, said).takeIf { said != renamed.name }
        kind == NEW_CATEGORY -> ServerChange.NewCategory(said, categories.mapTo(HashSet()) { it.id })
        // A category taken away meanwhile: the room goes under none.
        else -> ServerChange.NewRoom(kind, said, oneLine(topic, ROOM_TOPIC_MAX), categoryId?.takeIf { id -> categories.any { it.id == id } }, closed, channels.mapTo(HashSet()) { it.id })
    }
}

/** « New room »: a text room, a voice room or a category. The same window renames a category ([renamed]). */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun RoomSheet(
    channels: List<Channel>,
    categories: List<Category>,
    renamed: Category?,
    strings: UiStrings,
    onAsk: (ServerChange, (String?) -> Unit) -> Unit,
    firstKind: String = "text",
    onClose: () -> Unit,
) {
    val p = LocalRooftopPalette.current
    val words = smallWordsFor(strings)
    var kind by rememberSaveable { mutableStateOf(if (renamed != null) NEW_CATEGORY else firstKind) }
    var name by rememberSaveable { mutableStateOf(renamed?.name.orEmpty()) }
    var topic by rememberSaveable { mutableStateOf("") }
    var categoryId by rememberSaveable { mutableStateOf<String?>(null) }
    var closed by rememberSaveable { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var why by remember { mutableStateOf<String?>(null) }
    val focus = remember { FocusRequester() }
    val asked = roomAsked(kind, name, topic, categoryId, closed, renamed, channels, categories)
    val room = kind != NEW_CATEGORY
    fun send() {
        if (busy || asked == null) return
        busy = true
        why = null
        onAsk(asked) { refusal ->
            busy = false
            if (refusal == null) onClose() else why = refusal
        }
    }
    LaunchedEffect(Unit) { runCatching { focus.requestFocus() } }

    Sheet(if (renamed != null) strings.renameCategory else if (room) words.newRoom else words.newCategory, strings.close, onClose) {
        if (renamed == null) Segments(
            listOf(
                Choice("text", strings.textKind, Icons.Rounded.Tag),
                Choice("voice", strings.voiceKind, Icons.AutoMirrored.Rounded.VolumeUp),
                Choice(NEW_CATEGORY, words.category, Icons.Rounded.Folder),
            ),
            kind,
        ) { kind = it; why = null }
        SheetField(
            name, words.name, { name = it.take(SERVER_NAME_MAX); why = null },
            modifier = Modifier.focusRequester(focus),
            keyboard = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences, imeAction = if (room) ImeAction.Next else ImeAction.Done),
            onDone = if (room) null else ::send,
        )
        if (room) {
            SheetField(
                topic, words.topic, { topic = it.take(ROOM_TOPIC_MAX) },
                keyboard = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences, imeAction = ImeAction.Done),
                onDone = ::send,
            )
            if (categories.isNotEmpty()) {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(words.category, color = p.t2, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                    FlowRow(Modifier.selectableGroup(), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        CategoryChip(words.none, categoryId == null) { categoryId = null }
                        categories.forEach { one -> CategoryChip(one.name, categoryId == one.id) { categoryId = one.id } }
                    }
                }
            }
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(14.dp),
                modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).toggleable(closed, role = Role.Switch) { closed = it }.padding(vertical = 4.dp),
            ) {
                Icon(Icons.Rounded.Lock, contentDescription = null, tint = p.t2, modifier = Modifier.padding(start = 8.dp).size(20.dp))
                Column(Modifier.weight(1f)) {
                    Text(words.privateRoom, color = p.t1, fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
                    Text(words.privateAbout, color = p.t3, fontSize = 13.sp)
                }
                Switch(
                    checked = closed,
                    onCheckedChange = null,
                    colors = SwitchDefaults.colors(checkedTrackColor = p.accent, checkedThumbColor = p.accentInk, uncheckedTrackColor = p.s3, uncheckedThumbColor = p.t1, uncheckedBorderColor = p.s3),
                )
            }
        } else if (renamed == null) {
            Text(words.categoryAbout, color = p.t2, fontSize = 14.sp, lineHeight = 20.sp)
        }
        why?.let { Trouble(it) }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            SheetButton(strings.cancel, modifier = Modifier.weight(1f), onClick = onClose)
            SheetButton(
                if (renamed != null) words.rename else if (room) words.createRoom else words.createCategory,
                kind = Kind.MAIN, modifier = Modifier.weight(1f), enabled = asked != null, busy = busy, onClick = ::send,
            )
        }
    }
}

@Composable
private fun CategoryChip(label: String, on: Boolean, onChoose: () -> Unit) {
    val p = LocalRooftopPalette.current
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier.clip(CircleShape).background(if (on) Color.Transparent else p.s2).border(1.dp, if (on) p.accent else p.hairlineStrong, CircleShape)
            .selectable(selected = on, role = Role.RadioButton, onClick = onChoose).heightIn(min = 36.dp).padding(horizontal = 14.dp),
    ) {
        Text(label, color = if (on) p.t1 else p.t2, fontSize = 14.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}
