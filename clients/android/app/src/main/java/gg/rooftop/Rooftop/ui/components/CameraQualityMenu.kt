package gg.rooftop.Rooftop.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.Videocam
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import gg.rooftop.Rooftop.ui.i18n.UiStrings
import gg.rooftop.Rooftop.ui.i18n.VoiceBarWords
import gg.rooftop.Rooftop.ui.i18n.voiceBarWordsFor
import gg.rooftop.Rooftop.ui.screens.SettingsRow
import gg.rooftop.Rooftop.ui.theme.LocalRooftopPalette
import gg.rooftop.Rooftop.voice.CameraQuality

private fun VoiceBarWords.nameOf(quality: CameraQuality): String = when (quality) {
    CameraQuality.ECO -> eco
    CameraQuality.HD -> hd
    CameraQuality.FULL_HD -> fullHd
}

/** On one's own picture: the quality it goes out in, and the choice of another. */
@Composable
fun CameraQualityChip(quality: CameraQuality, strings: UiStrings, onPick: (CameraQuality) -> Unit, modifier: Modifier = Modifier) {
    val words = voiceBarWordsFor(strings)
    var open by remember { mutableStateOf(false) }
    Box(modifier) {
        Text(
            "${quality.wire}p",
            color = Color.White,
            fontSize = 12.sp,
            fontWeight = FontWeight.SemiBold,
            modifier = Modifier
                .clip(CircleShape)
                .background(Color.Black.copy(alpha = 0.55f))
                .clickable(role = Role.Button) { open = true }
                .padding(horizontal = 10.dp, vertical = 8.dp)
                .semantics { contentDescription = "${words.cameraQuality} ${quality.wire}p" },
        )
        CameraQualityMenu(open, quality, words, onPick) { open = false }
    }
}

/** The same choice in the settings, before the camera is on. */
@Composable
fun CameraQualityRow(quality: CameraQuality, strings: UiStrings, onPick: (CameraQuality) -> Unit) {
    val words = voiceBarWordsFor(strings)
    var open by remember { mutableStateOf(false) }
    Box {
        SettingsRow(icon = Icons.Rounded.Videocam, title = words.cameraQuality, trailingText = words.nameOf(quality), onClick = { open = true })
        CameraQualityMenu(open, quality, words, onPick) { open = false }
    }
}

@Composable
private fun CameraQualityMenu(open: Boolean, chosen: CameraQuality, words: VoiceBarWords, onPick: (CameraQuality) -> Unit, onClose: () -> Unit) {
    val p = LocalRooftopPalette.current
    DropdownMenu(expanded = open, onDismissRequest = onClose, containerColor = p.s2) {
        for (one in CameraQuality.entries) {
            DropdownMenuItem(
                text = { Text(words.nameOf(one), color = p.t1) },
                trailingIcon = { if (one == chosen) Icon(Icons.Rounded.Check, contentDescription = null, tint = p.accent) },
                onClick = { onClose(); onPick(one) },
                modifier = Modifier.semantics { selected = one == chosen },
            )
        }
    }
}
