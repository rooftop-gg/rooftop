package gg.rooftop.Rooftop.ui.screens

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.VolumeUp
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.Campaign
import androidx.compose.material.icons.rounded.Delete
import androidx.compose.material.icons.rounded.Edit
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material.icons.rounded.Star
import androidx.compose.material.icons.rounded.StarBorder
import androidx.compose.material.icons.rounded.UnfoldMore
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Slider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import gg.rooftop.Rooftop.core.model.OWN_SOUNDS_MAX
import gg.rooftop.Rooftop.core.model.OwnSound
import gg.rooftop.Rooftop.core.model.PlayedSound
import gg.rooftop.Rooftop.core.model.SOUND_NAME_MAX
import gg.rooftop.Rooftop.core.model.STARTER_SOUNDS
import gg.rooftop.Rooftop.core.model.key
import gg.rooftop.Rooftop.core.model.played
import gg.rooftop.Rooftop.core.model.soundOf
import gg.rooftop.Rooftop.ui.Soundbox
import gg.rooftop.Rooftop.ui.components.Ask
import gg.rooftop.Rooftop.ui.components.Kind
import gg.rooftop.Rooftop.ui.components.Sheet
import gg.rooftop.Rooftop.ui.components.SheetButton
import gg.rooftop.Rooftop.ui.components.SheetField
import gg.rooftop.Rooftop.ui.i18n.SoundboxWords
import gg.rooftop.Rooftop.ui.i18n.UiStrings
import gg.rooftop.Rooftop.ui.i18n.soundboxWordsFor
import gg.rooftop.Rooftop.ui.theme.LocalRooftopPalette
import kotlin.math.roundToInt

private const val PER_ROW = 4

/**
 * The soundbox of a call: a tap plays a sound to everyone there, a long press keeps it among the favourites, makes it one's
 * entrance sound, or changes one's own.
 */
@Composable
internal fun SoundboxSheet(box: Soundbox, strings: UiStrings, onClose: () -> Unit) {
    val p = LocalRooftopPalette.current
    val words = soundboxWordsFor(strings)
    val state by box.state.collectAsStateWithLifecycle()
    var renaming by remember { mutableStateOf<OwnSound?>(null) }
    var removing by remember { mutableStateOf<OwnSound?>(null) }
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.GetContent()) { uri -> if (uri != null) box.add(uri) }

    Sheet(strings.parity.soundbox, strings.close, onClose, scrolls = false) {
        val gone = removing
        val changed = renaming
        when {
            gone != null -> Ask(words.remove, "${gone.emoji.orEmpty()} ${gone.name}".trim(), Icons.Rounded.Delete, words.remove, strings.cancel, busy = false, onCancel = { removing = null }) {
                box.remove(gone)
                removing = null
            }
            changed != null -> Rename(changed, words, strings, onCancel = { renaming = null }) { name, emoji ->
                box.rename(changed, name, emoji)
                renaming = null
            }
            else -> Column(Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                if (!box.mayPlay()) Text(words.listenOnlyHere, color = p.amber, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                val tile: @Composable (PlayedSound, Modifier) -> Unit = { sound, modifier ->
                    SoundTile(box, state, sound, words, modifier, onRename = { renaming = it }, onRemove = { removing = it })
                }
                val favorites = state.favorites.mapNotNull { soundOf(it, state.own) }
                if (favorites.isNotEmpty()) {
                    Heading(words.favorites)
                    Grid(favorites, tile)
                }
                Heading("Rooftop")
                Grid(starters("rooftop"), tile)
                Heading("${words.yours} (${state.own.size}/$OWN_SOUNDS_MAX)")
                // The last place is to add one.
                Grid(state.own.map { it.played() } + null) { sound, modifier ->
                    if (sound != null) tile(sound, modifier) else AddTile(words.add, state.adding, modifier) { picker.launch("audio/*") }
                }
                Text(words.addHint, color = p.t3, fontSize = 13.sp)
                Entrance(box, state, words)
            }
        }
        state.note?.let {
            Text(
                it,
                color = p.t1,
                fontSize = 13.sp,
                fontWeight = FontWeight.Medium,
                modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(p.s3).padding(horizontal = 12.dp, vertical = 10.dp)
                    .semantics { liveRegion = LiveRegionMode.Polite },
            )
        }
        if (gone == null && changed == null) SoundboxVolume(state.volume, words.volume, box::setVolume)
    }
}

private fun starters(category: String) = STARTER_SOUNDS.filter { it.category == category }.map { PlayedSound(box = it.id) }

@Composable
private fun Heading(words: String) {
    Text(words, color = LocalRooftopPalette.current.t3, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.semantics { heading() })
}

@Composable
private fun <T> Grid(cells: List<T>, cell: @Composable (T, Modifier) -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        cells.chunked(PER_ROW).forEach { row ->
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                row.forEach { cell(it, Modifier.weight(1f)) }
                repeat(PER_ROW - row.size) { Spacer(Modifier.weight(1f)) }
            }
        }
    }
}

private val TILE = RoundedCornerShape(12.dp)

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun SoundTile(
    box: Soundbox,
    state: Soundbox.State,
    sound: PlayedSound,
    words: SoundboxWords,
    modifier: Modifier,
    onRename: (OwnSound) -> Unit,
    onRemove: (OwnSound) -> Unit,
) {
    val p = LocalRooftopPalette.current
    var open by remember { mutableStateOf(false) }
    val starred = sound.key in state.favorites
    val entrance = state.entrance == sound.key
    val mine = state.own.firstOrNull { it.file == sound.file }
    val name = box.name(sound)
    Box(modifier) {
        Column(
            modifier = Modifier.fillMaxWidth().clip(TILE).background(p.s2).border(1.dp, p.hairline, TILE)
                .combinedClickable(role = Role.Button, onLongClickLabel = words.options, onLongClick = { open = true }) { box.play(sound) }
                .padding(horizontal = 6.dp, vertical = 10.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Text(box.emoji(sound), fontSize = 22.sp, maxLines = 1, modifier = Modifier.clearAndSetSemantics {})
            Text(name, color = p.t1, fontSize = 11.sp, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        if (starred) Icon(Icons.Rounded.Star, contentDescription = null, tint = p.amber, modifier = Modifier.align(Alignment.TopEnd).padding(4.dp).size(14.dp))
        DropdownMenu(expanded = open, onDismissRequest = { open = false }, containerColor = p.s2) {
            MenuRow(if (starred) words.unstar else words.star, if (starred) Icons.Rounded.StarBorder else Icons.Rounded.Star) {
                open = false
                box.toggleFavorite(sound)
            }
            MenuRow(if (entrance) words.clearEntrance else words.setEntrance, Icons.Rounded.Campaign) {
                open = false
                box.setEntrance(sound.key.takeUnless { entrance })
            }
            if (mine != null) {
                MenuRow(words.rename, Icons.Rounded.Edit) {
                    open = false
                    onRename(mine)
                }
                MenuRow(words.remove, Icons.Rounded.Delete, p.red) {
                    open = false
                    onRemove(mine)
                }
            }
        }
    }
}

@Composable
private fun MenuRow(label: String, icon: ImageVector, ink: Color = LocalRooftopPalette.current.t1, onClick: () -> Unit) {
    DropdownMenuItem(
        text = { Text(label, color = ink) },
        leadingIcon = { Icon(icon, contentDescription = null, tint = ink, modifier = Modifier.size(20.dp)) },
        onClick = onClick,
    )
}

@Composable
private fun AddTile(label: String, busy: Boolean, modifier: Modifier, onAdd: () -> Unit) {
    val p = LocalRooftopPalette.current
    Column(
        modifier = modifier.clip(TILE).border(1.dp, p.hairlineStrong, TILE).clickable(enabled = !busy, role = Role.Button, onClick = onAdd).padding(horizontal = 6.dp, vertical = 10.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Box(Modifier.size(28.dp), contentAlignment = Alignment.Center) {
            if (busy) CircularProgressIndicator(color = p.accent, strokeWidth = 2.dp, modifier = Modifier.size(20.dp))
            else Icon(Icons.Rounded.Add, contentDescription = null, tint = p.accentSoft)
        }
        Text(label, color = p.accentSoft, fontSize = 11.sp, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

@Composable
private fun Rename(sound: OwnSound, words: SoundboxWords, strings: UiStrings, onCancel: () -> Unit, onSave: (String, String) -> Unit) {
    var name by remember(sound) { mutableStateOf(sound.name) }
    var emoji by remember(sound) { mutableStateOf(sound.emoji.orEmpty()) }
    SheetField(name, words.name, { name = it.take(SOUND_NAME_MAX) }, Modifier.fillMaxWidth())
    SheetField(emoji, words.emoji, { emoji = it }, Modifier.fillMaxWidth())
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        SheetButton(strings.cancel, modifier = Modifier.weight(1f), onClick = onCancel)
        SheetButton(strings.save, kind = Kind.MAIN, modifier = Modifier.weight(1f), enabled = name.isNotBlank()) { onSave(name, emoji) }
    }
}

/** The sound played when one comes into a voice room. */
@Composable
private fun Entrance(box: Soundbox, state: Soundbox.State, words: SoundboxWords) {
    val p = LocalRooftopPalette.current
    var open by remember { mutableStateOf(false) }
    val chosen = soundOf(state.entrance, state.own)
    val said = { sound: PlayedSound -> "${box.emoji(sound)} ${box.name(sound)}" }
    Row(verticalAlignment = Alignment.CenterVertically) {
        Row(
            modifier = Modifier.weight(1f).clip(TILE).clickable(role = Role.DropdownList) { open = true }.padding(vertical = 14.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(words.entrance, color = p.t1, fontSize = 15.sp, fontWeight = FontWeight.Medium)
            Spacer(Modifier.width(12.dp))
            Box(Modifier.weight(1f), contentAlignment = Alignment.CenterEnd) {
                Box {
                    Text(chosen?.let(said) ?: words.none, color = p.t3, fontSize = 15.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    DropdownMenu(expanded = open, onDismissRequest = { open = false }, containerColor = p.s2) {
                        val all = listOf(null) + starters("rooftop") + state.own.map { it.played() }
                        all.forEach { sound ->
                            DropdownMenuItem(
                                text = { Text(sound?.let(said) ?: words.none, color = if (sound?.key == chosen?.key) p.accentSoft else p.t1) },
                                onClick = {
                                    open = false
                                    box.setEntrance(sound?.key)
                                },
                            )
                        }
                    }
                }
            }
            Icon(Icons.Rounded.UnfoldMore, contentDescription = null, tint = p.t3, modifier = Modifier.padding(start = 4.dp).size(18.dp))
        }
        IconButton(onClick = { chosen?.let(box::preview) }, enabled = chosen != null) {
            Icon(Icons.Rounded.PlayArrow, contentDescription = words.preview, tint = if (chosen != null) p.accentSoft else p.t3)
        }
    }
}

/** How loud the soundbox plays on this phone. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun SoundboxVolume(volume: Float, title: String, onChange: (Float) -> Unit) {
    val p = LocalRooftopPalette.current
    val percent = "${(volume * 100).roundToInt()} %"
    Column(Modifier.fillMaxWidth()) {
        Row(Modifier.clearAndSetSemantics {}) {
            Text(title, color = p.t1, fontSize = 15.sp, fontWeight = FontWeight.Medium, modifier = Modifier.weight(1f))
            Text(percent, color = p.t3, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
        }
        Slider(
            value = volume,
            onValueChange = onChange,
            thumb = { Box(Modifier.size(24.dp).clip(CircleShape).background(Color.White)) },
            track = {
                Box(Modifier.fillMaxWidth().height(5.dp).clip(CircleShape).background(p.s4)) {
                    Box(Modifier.fillMaxWidth(volume).height(5.dp).background(p.accent))
                }
            },
            modifier = Modifier.semantics {
                contentDescription = title
                stateDescription = percent
            },
        )
    }
}

/** The same among the settings of the app. */
@Composable
internal fun SoundboxVolumeRow(box: Soundbox, strings: UiStrings) {
    val p = LocalRooftopPalette.current
    val state by box.state.collectAsStateWithLifecycle()
    Row(modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
        Icon(Icons.AutoMirrored.Rounded.VolumeUp, contentDescription = null, tint = p.t2, modifier = Modifier.size(22.dp))
        Spacer(Modifier.width(14.dp))
        SoundboxVolume(state.volume, soundboxWordsFor(strings).volume, box::setVolume)
    }
}

/** Around whoever just played a sound, by their id in the call; null is oneself. */
@Composable
internal fun Modifier.soundGlow(box: Soundbox, who: String?, shape: Shape): Modifier {
    val glowing by box.glowing.collectAsStateWithLifecycle()
    return if (who in glowing) border(3.dp, LocalRooftopPalette.current.accent, shape) else this
}
