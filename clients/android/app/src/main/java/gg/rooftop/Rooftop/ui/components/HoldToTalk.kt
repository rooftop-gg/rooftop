package gg.rooftop.Rooftop.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Mic
import androidx.compose.material.icons.rounded.MicOff
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.disabled
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import gg.rooftop.Rooftop.ui.i18n.UiStrings
import gg.rooftop.Rooftop.ui.i18n.voiceSettingsWordsFor
import gg.rooftop.Rooftop.ui.theme.LocalRooftopPalette

/** How far out of the button a finger still holds it: a thumb rolls, it does not leave. */
private val HOLD_MARGIN = 40.dp

internal fun stillHolds(x: Float, y: Float, width: Float, height: Float, margin: Float): Boolean =
    x >= -margin && x <= width + margin && y >= -margin && y <= height + margin

/** Heard as long as it is held. A finger that leaves the button, that the system takes away, or a page left, lets it go. */
@Composable
fun HoldToTalk(cut: Boolean, talking: Boolean, strings: UiStrings, onTalk: (Boolean) -> Unit) {
    val p = LocalRooftopPalette.current
    val words = voiceSettingsWordsFor(strings)
    val talk by rememberUpdatedState(onTalk)
    val on = talking && !cut
    val ink = if (on) p.accentInk else if (cut) p.t3 else p.t1
    LifecycleEventEffect(Lifecycle.Event.ON_PAUSE) { talk(false) }
    DisposableEffect(cut) { onDispose { talk(false) } }
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally),
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 14.dp, vertical = 8.dp)
            .clip(CircleShape)
            .background(if (on) p.accent else p.s2)
            .pointerInput(cut) {
                if (cut) return@pointerInput
                awaitEachGesture {
                    awaitFirstDown().consume()
                    try {
                        talk(true)
                        do {
                            val event = awaitPointerEvent()
                            event.changes.forEach { it.consume() }
                            // Once out, coming back does not open it again: only another press does.
                        } while (event.changes.any { it.pressed && stillHolds(it.position.x, it.position.y, size.width.toFloat(), size.height.toFloat(), HOLD_MARGIN.toPx()) })
                    } finally {
                        talk(false)
                    }
                }
            }
            .clearAndSetSemantics {
                contentDescription = "${words.talk} · ${words.hold}"
                role = Role.Button
                selected = on
                // Nothing is held with TalkBack: one tap opens, another closes.
                if (cut) disabled() else onClick { talk(!talking); true }
            }
            .heightIn(min = 56.dp),
    ) {
        Icon(if (cut) Icons.Rounded.MicOff else Icons.Rounded.Mic, contentDescription = null, tint = ink, modifier = Modifier.size(20.dp))
        Text(words.hold, color = ink, fontSize = 16.sp, fontWeight = FontWeight.SemiBold)
    }
}
