package gg.rooftop.Rooftop.ui.components

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Bolt
import androidx.compose.material.icons.rounded.Forum
import androidx.compose.material.icons.rounded.MusicNote
import androidx.compose.material.icons.rounded.Settings
import androidx.compose.material.icons.rounded.SmartDisplay
import androidx.compose.material.icons.rounded.Tune
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.unit.sp
import gg.rooftop.Rooftop.ui.WizzBlock
import gg.rooftop.Rooftop.ui.i18n.UiStrings
import gg.rooftop.Rooftop.ui.i18n.soundboxWordsFor
import gg.rooftop.Rooftop.ui.i18n.voiceBarWordsFor
import gg.rooftop.Rooftop.ui.i18n.voiceSettingsWordsFor
import gg.rooftop.Rooftop.ui.i18n.watchWordsFor
import gg.rooftop.Rooftop.ui.i18n.wizzWhy
import gg.rooftop.Rooftop.ui.theme.LocalRooftopPalette

/**
 * The tools of a call, as `dockToolsMenu` on the web. No recording nor clips: phones do not have them.
 * [watching]: whether a video is on, null where the room cannot watch together.
 */
@Composable
internal fun CallToolsMenu(
    watching: Boolean?,
    listenOnly: Boolean,
    /** Why nobody can be shaken now, null when they can. */
    wizzBlock: WizzBlock?,
    /** A call rings at the top of the screen: the menu, opened there, would cover it. */
    ringing: Boolean,
    strings: UiStrings,
    onWatch: () -> Unit,
    onSoundbox: () -> Unit,
    onWizz: () -> Unit,
    onChat: (() -> Unit)?,
    onSettings: () -> Unit,
) {
    val p = LocalRooftopPalette.current
    val watchOn = watchWordsFor(strings).running.takeIf { watching == true }
    var open by remember { mutableStateOf(false) }
    LaunchedEffect(ringing) { if (ringing) open = false }

    @Composable
    fun Tool(icon: ImageVector, name: String, about: String? = null, tint: Color = p.t2, enabled: Boolean = true, onClick: () -> Unit) {
        DropdownMenuItem(
            text = {
                Column {
                    Text(name, color = if (enabled) p.t1 else p.t3)
                    if (about != null) Text(about, color = p.t2, fontSize = 12.sp)
                }
            },
            leadingIcon = { Icon(icon, contentDescription = null, tint = if (enabled) tint else p.t3) },
            enabled = enabled,
            onClick = { open = false; onClick() },
        )
    }

    Box {
        IconButton(onClick = { open = true }, modifier = Modifier.semantics { if (watchOn != null) stateDescription = watchOn }) {
            Icon(Icons.Rounded.Tune, contentDescription = voiceBarWordsFor(strings).tools, tint = if (watchOn != null) p.accentSoft else p.t1)
        }
        DropdownMenu(expanded = open, onDismissRequest = { open = false }, containerColor = p.s2) {
            if (watching != null) Tool(Icons.Rounded.SmartDisplay, strings.parity.watchParty, watchOn, tint = if (watching) p.accentSoft else p.t2, onClick = onWatch)
            // It still opens: one's own sounds and the volume are there.
            Tool(Icons.Rounded.MusicNote, strings.parity.soundbox, soundboxWordsFor(strings).listenOnlyHere.takeIf { listenOnly }, onClick = onSoundbox)
            Tool(Icons.Rounded.Bolt, strings.wizz, wizzWhy(strings, wizzBlock), tint = p.amber, enabled = wizzBlock == null, onClick = onWizz)
            if (onChat != null) Tool(Icons.Rounded.Forum, strings.chatLabel, onClick = onChat)
            HorizontalDivider(color = p.hairline)
            Tool(Icons.Rounded.Settings, voiceSettingsWordsFor(strings).settings, onClick = onSettings)
        }
    }
}
