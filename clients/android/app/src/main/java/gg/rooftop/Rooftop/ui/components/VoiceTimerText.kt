package gg.rooftop.Rooftop.ui.components

import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import gg.rooftop.Rooftop.core.model.voiceTimerStart
import gg.rooftop.Rooftop.core.model.voiceTimerText
import gg.rooftop.Rooftop.ui.RooftopUiState
import gg.rooftop.Rooftop.ui.i18n.UiStrings
import gg.rooftop.Rooftop.ui.i18n.voiceBarWordsFor
import gg.rooftop.Rooftop.voice.LiveVoiceState
import kotlinx.coroutines.delay

/** Since when the call we are in goes on, wherever we look. */
fun RooftopUiState.voiceStart(voice: LiveVoiceState): Long? {
    if (!voice.active) return null
    val told = if (voice.isDmCall) {
        dmCallStarts[voice.targetId]
    } else {
        voiceSpaceChannels.ifEmpty { activeSpace.channels.takeIf { activeSpace.baseUrl == voice.serverBase }.orEmpty() }
            .firstOrNull { it.id == voice.targetId }?.voiceStartedAt
    }
    return voiceTimerStart(told, voice.joinedAt)
}

/** How long a call has lasted. It alone is drawn again each second, and it stops with the screen. */
@Composable
fun VoiceTimerText(startedAt: Long?, color: Color, strings: UiStrings, modifier: Modifier = Modifier) {
    if (startedAt == null) return
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(startedAt, lifecycle) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (true) {
                now = System.currentTimeMillis()
                delay(1000L - Math.floorMod(now - startedAt, 1000L))
            }
        }
    }
    val text = voiceTimerText(startedAt, now)
    val about = "${voiceBarWordsFor(strings).duration} $text"
    Text(text, color = color, fontSize = 12.sp, maxLines = 1, style = TABULAR, modifier = modifier.semantics { contentDescription = about })
}

private val TABULAR = TextStyle(fontFeatureSettings = "tnum")
