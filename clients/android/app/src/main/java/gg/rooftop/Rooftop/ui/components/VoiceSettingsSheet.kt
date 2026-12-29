package gg.rooftop.Rooftop.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.VolumeOff
import androidx.compose.material.icons.automirrored.rounded.VolumeUp
import androidx.compose.material.icons.rounded.BluetoothAudio
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.Headphones
import androidx.compose.material.icons.rounded.Mic
import androidx.compose.material.icons.rounded.PhoneInTalk
import androidx.compose.material.icons.rounded.TouchApp
import androidx.compose.material.icons.rounded.Videocam
import androidx.compose.material.icons.rounded.VideocamOff
import androidx.compose.material.icons.rounded.Visibility
import androidx.compose.material.icons.rounded.VisibilityOff
import androidx.compose.material3.Icon
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import gg.rooftop.Rooftop.ui.i18n.UiStrings
import gg.rooftop.Rooftop.ui.i18n.voiceSettingsWordsFor
import gg.rooftop.Rooftop.ui.screens.SettingsRow
import gg.rooftop.Rooftop.ui.theme.LocalRooftopPalette
import gg.rooftop.Rooftop.voice.AudioOutput
import gg.rooftop.Rooftop.voice.CameraQuality
import gg.rooftop.Rooftop.voice.LiveVoiceState
import gg.rooftop.Rooftop.voice.VoiceChoices
import io.livekit.android.room.track.VideoTrack
import kotlin.math.roundToInt

/** The settings of a call, where it is shown: as the menus of the bar on the web (`src/app/voice/dock-menus.ts`). */
@Composable
fun VoiceSettingsSheet(
    choices: VoiceChoices,
    voice: LiveVoiceState,
    quality: CameraQuality,
    strings: UiStrings,
    onChoices: (VoiceChoices) -> Unit,
    onQuality: (CameraQuality) -> Unit,
    onOutput: (AudioOutput) -> Unit,
    onPreview: (Boolean) -> Unit,
    onToggleCamera: () -> Unit,
    onClose: () -> Unit,
    picture: @Composable (VideoTrack) -> Unit,
) {
    val words = voiceSettingsWordsFor(strings)
    Sheet(words.settings, strings.close, onClose) {
        Section(words.hear) {
            VoicesVolume(choices.volume, words.voices) { onChoices(choices.copy(volume = it)) }
        }
        if (voice.outputs.isNotEmpty()) Section(words.output) {
            Column(Modifier.selectableGroup()) { voice.outputs.forEach { one -> OutputRow(one, strings) { onOutput(one) } } }
        }
        Section(words.talk) {
            Segments(
                listOf(Choice(false, words.freeVoice, Icons.Rounded.Mic), Choice(true, words.hold, Icons.Rounded.TouchApp)),
                choices.holdToTalk,
            ) { onChoices(choices.copy(holdToTalk = it)) }
        }
        Section(strings.camera) {
            voice.preview?.let { track ->
                Box(Modifier.fillMaxWidth().height(220.dp).clip(RoundedCornerShape(12.dp)).background(Color.Black)) { picture(track) }
            }
            if (!voice.cameraOn) {
                val shown = voice.preview != null
                SettingsRow(if (shown) Icons.Rounded.VisibilityOff else Icons.Rounded.Visibility, if (shown) words.previewStop else words.preview) { onPreview(!shown) }
            }
            SettingsRow(if (voice.cameraOn) Icons.Rounded.VideocamOff else Icons.Rounded.Videocam, if (voice.cameraOn) words.cameraOff else words.cameraOn, onClick = onToggleCamera)
            Row(
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier.fillMaxWidth().toggleable(choices.mirror, role = Role.Switch) { onChoices(choices.copy(mirror = it)) }.padding(horizontal = 14.dp),
            ) {
                Text(words.mirror, color = LocalRooftopPalette.current.t1, fontSize = 15.sp, modifier = Modifier.weight(1f))
                Switch(checked = choices.mirror, onCheckedChange = null, modifier = Modifier.padding(vertical = 10.dp))
            }
            CameraQualityRow(quality, strings, onQuality)
        }
        PreviewEndsHere(onPreview)
    }
}

@Composable
private fun OutputRow(one: AudioOutput, strings: UiStrings, onPick: () -> Unit) {
    val p = LocalRooftopPalette.current
    val (icon, label) = when (one.kind) {
        "bluetooth" -> Icons.Rounded.BluetoothAudio to (one.name?.ifBlank { null } ?: strings.bluetooth)
        "wired" -> Icons.Rounded.Headphones to strings.parity.wiredHeadset
        "speaker" -> Icons.AutoMirrored.Rounded.VolumeUp to strings.speaker
        else -> Icons.Rounded.PhoneInTalk to strings.earpiece
    }
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(14.dp),
        modifier = Modifier.fillMaxWidth().selectable(selected = one.used, role = Role.RadioButton, onClick = onPick).padding(horizontal = 14.dp, vertical = 13.dp),
    ) {
        Icon(icon, contentDescription = null, tint = p.t2, modifier = Modifier.size(22.dp))
        Text(label, color = p.t1, fontSize = 15.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
        if (one.used) Icon(Icons.Rounded.Check, contentDescription = null, tint = p.accent, modifier = Modifier.size(20.dp))
    }
}

/** The preview lives as long as it is looked at: this sheet closed or the app left, the camera is off. */
@Composable
private fun PreviewEndsHere(onPreview: (Boolean) -> Unit) {
    val now by rememberUpdatedState(onPreview)
    LifecycleEventEffect(Lifecycle.Event.ON_STOP) { now(false) }
    DisposableEffect(Unit) { onDispose { now(false) } }
}

/** Over the volume of each person, which stays as it was set. */
@Composable
private fun VoicesVolume(volume: Float, title: String, onVolume: (Float) -> Unit) {
    val p = LocalRooftopPalette.current
    val percent = (volume * 100).roundToInt()
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Text(title, color = p.t1, fontSize = 15.sp, modifier = Modifier.weight(1f))
        Text("$percent %", color = p.t1, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
    }
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Icon(
            if (percent == 0) Icons.AutoMirrored.Rounded.VolumeOff else Icons.AutoMirrored.Rounded.VolumeUp,
            contentDescription = null,
            tint = p.t1,
            modifier = Modifier.size(18.dp),
        )
        Slider(
            value = percent / 100f,
            onValueChange = onVolume,
            colors = SliderDefaults.colors(thumbColor = Color.White, activeTrackColor = p.accent, inactiveTrackColor = p.s4),
            modifier = Modifier.weight(1f).semantics {
                contentDescription = title
                stateDescription = "$percent %"
            },
        )
    }
}
