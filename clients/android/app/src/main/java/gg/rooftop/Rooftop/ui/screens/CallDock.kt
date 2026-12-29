package gg.rooftop.Rooftop.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ScreenShare
import androidx.compose.material.icons.automirrored.rounded.StopScreenShare
import androidx.compose.material.icons.automirrored.rounded.VolumeUp
import androidx.compose.material.icons.rounded.BluetoothAudio
import androidx.compose.material.icons.rounded.CallEnd
import androidx.compose.material.icons.rounded.Headphones
import androidx.compose.material.icons.rounded.HeadsetOff
import androidx.compose.material.icons.rounded.Mic
import androidx.compose.material.icons.rounded.MicOff
import androidx.compose.material.icons.rounded.PhoneInTalk
import androidx.compose.material.icons.rounded.Videocam
import androidx.compose.material.icons.rounded.VideocamOff
import androidx.compose.material3.Icon
import androidx.compose.material3.LocalTextStyle
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import gg.rooftop.Rooftop.ui.i18n.UiStrings
import gg.rooftop.Rooftop.ui.theme.LocalRooftopPalette
import gg.rooftop.Rooftop.voice.LiveVoiceState

private const val CIRCLE_DP = 54f
/** The least a finger is given. */
private const val TOUCH_DP = 48f
/** Between two names, so that they read as two. */
private const val GAP_DP = 8f

/** How the controls of a call are drawn in the width they have. */
internal data class DockFit(val circleDp: Float, val named: Boolean)

/** All of them whole, whatever the size of the text: their names go when they no longer fit, then the circles get closer. */
internal fun dockFit(widthDp: Float, namesDp: List<Float>): DockFit {
    val named = namesDp.sumOf { maxOf(it, CIRCLE_DP).toDouble() } + GAP_DP * (namesDp.size - 1) <= widthDp
    return DockFit(if (named) CIRCLE_DP else (widthDp / namesDp.size).coerceIn(TOUCH_DP, CIRCLE_DP), named)
}

/** A call: what it shows takes the height its [controls] leave, never the other way round. */
@Composable
internal fun CallFrame(controls: @Composable ColumnScope.() -> Unit, modifier: Modifier, content: @Composable ColumnScope.() -> Unit) {
    Column(modifier) {
        Column(Modifier.weight(1f), content = content)
        controls()
    }
}

private class Control(val icon: ImageVector, val label: String, val ground: Color, val ink: Color, val word: Color, val onClick: () -> Unit)

/** The microphone, the sound, where it comes out, the camera, the screen where it can be shown, and « Quitter ». */
@Composable
internal fun CallDock(
    voice: LiveVoiceState,
    strings: UiStrings,
    onToggleMute: () -> Unit,
    onToggleDeafen: () -> Unit,
    onToggleSpeaker: () -> Unit,
    onToggleCamera: () -> Unit,
    /** Null where the screen cannot be shown. */
    onToggleScreen: (() -> Unit)?,
    onLeave: () -> Unit,
) {
    val p = LocalRooftopPalette.current
    fun cut(icon: ImageVector, label: String, on: Boolean, act: () -> Unit, open: Color = p.t1) =
        Control(icon, label, if (on) p.red.copy(alpha = 0.22f) else p.s2, if (on) p.redHi else open, p.t3, act)
    fun open(icon: ImageVector, label: String, on: Boolean, act: () -> Unit) =
        Control(icon, label, if (on) p.accent else p.s2, if (on) p.accentInk else p.t1, p.t3, act)
    val (routeIcon, route) = when (voice.audioRoute) {
        "bluetooth" -> Icons.Rounded.BluetoothAudio to strings.bluetooth
        "wired" -> Icons.Rounded.Headphones to strings.parity.wiredHeadset
        "speaker" -> Icons.AutoMirrored.Rounded.VolumeUp to strings.speaker
        else -> Icons.Rounded.PhoneInTalk to strings.earpiece
    }
    val screen = onToggleScreen?.let {
        open(if (voice.screenOn) Icons.AutoMirrored.Rounded.StopScreenShare else Icons.AutoMirrored.Rounded.ScreenShare, strings.shareScreen, voice.screenOn, it)
    }
    val all = listOfNotNull(
        // Open, the microphone is heard by nobody while the call is cut.
        cut(if (voice.muted) Icons.Rounded.MicOff else Icons.Rounded.Mic, if (voice.muted) strings.unmute else strings.mute, voice.muted, onToggleMute, open = if (voice.reconnecting) p.t3 else p.t1),
        cut(if (voice.deafened) Icons.Rounded.HeadsetOff else Icons.Rounded.Headphones, if (voice.deafened) strings.undeafen else strings.deafen, voice.deafened, onToggleDeafen),
        open(routeIcon, route, voice.audioRoute == "speaker", onToggleSpeaker),
        open(if (voice.cameraOn) Icons.Rounded.Videocam else Icons.Rounded.VideocamOff, strings.camera, voice.cameraOn, onToggleCamera),
        screen,
        Control(Icons.Rounded.CallEnd, strings.disconnect, p.red, Color.White, p.redHi, onLeave),
    )
    val shape = RoundedCornerShape(topStart = 24.dp, topEnd = 24.dp)
    val measurer = rememberTextMeasurer()
    val style = LocalTextStyle.current.copy(fontSize = 11.sp)
    BoxWithConstraints(Modifier.fillMaxWidth().clip(shape).background(p.s1).border(1.dp, p.hairline, shape).padding(horizontal = 16.dp, vertical = 18.dp)) {
        // Too narrow for all: « Quitter » stays, and a shared screen still stops from its notification.
        val controls = if (maxWidth.value < TOUCH_DP * all.size) all.filter { it !== screen } else all
        val fit = with(LocalDensity.current) {
            dockFit(maxWidth.value, controls.map { measurer.measure(it.label, style, maxLines = 1).size.width.toDp().value })
        }
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceEvenly) {
            controls.forEach { one ->
                Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Box(
                        Modifier.size(fit.circleDp.dp).clip(CircleShape).background(one.ground).clickable(role = Role.Button, onClick = one.onClick),
                        contentAlignment = Alignment.Center,
                    ) { Icon(one.icon, contentDescription = one.label, tint = one.ink) }
                    // Its button already says it.
                    if (fit.named) Text(one.label, Modifier.clearAndSetSemantics {}, color = one.word, style = style, maxLines = 1)
                }
            }
        }
    }
}
