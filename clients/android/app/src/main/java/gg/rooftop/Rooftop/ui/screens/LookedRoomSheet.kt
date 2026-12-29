package gg.rooftop.Rooftop.ui.screens

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.VolumeUp
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.sp
import gg.rooftop.Rooftop.core.model.Channel
import gg.rooftop.Rooftop.ui.ActiveSpaceState
import gg.rooftop.Rooftop.ui.PersonTarget
import gg.rooftop.Rooftop.ui.components.Kind
import gg.rooftop.Rooftop.ui.components.Sheet
import gg.rooftop.Rooftop.ui.components.SheetButton
import gg.rooftop.Rooftop.ui.i18n.UiStrings
import gg.rooftop.Rooftop.ui.i18n.dmWordsFor
import gg.rooftop.Rooftop.ui.theme.LocalRooftopPalette

/** A voice room a link or a notification leads to: who is in it, and « Join ». Nobody is heard before that tap. */
@Composable
internal fun LookedRoomSheet(
    room: Channel,
    space: ActiveSpaceState,
    strings: UiStrings,
    onClose: () -> Unit,
    onOpenPerson: (PersonTarget) -> Unit,
    onJoin: () -> Unit,
) {
    val words = dmWordsFor(strings)
    val seated = space.members.filter { it.voice?.channel == room.id }
    Sheet(room.name, strings.close, onClose) {
        val about = listOfNotNull(space.info.name.ifBlank { null }, words.inVoice.replace("{0}", "${seated.size}").takeIf { seated.isNotEmpty() })
        if (about.isNotEmpty()) Text(about.joinToString(" · "), color = LocalRooftopPalette.current.t2, fontSize = 14.sp)
        Column {
            seated.forEach { one -> VoiceSeatedMemberRow(one, space.baseUrl) { onOpenPerson(PersonTarget(memberId = one.id, base = space.baseUrl)) } }
        }
        SheetButton(words.join, Icons.AutoMirrored.Rounded.VolumeUp, Kind.MAIN, Modifier.fillMaxWidth(), onClick = onJoin)
    }
}
