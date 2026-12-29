package gg.rooftop.Rooftop.ui.screens

import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.layout
import androidx.compose.ui.semantics.onLongClick
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import gg.rooftop.Rooftop.core.model.PlayedSound
import gg.rooftop.Rooftop.core.model.findStarterSound
import gg.rooftop.Rooftop.ui.i18n.DmWords
import gg.rooftop.Rooftop.ui.i18n.MessagesStrings
import gg.rooftop.Rooftop.ui.i18n.wizzBy
import gg.rooftop.Rooftop.ui.theme.LocalRooftopPalette
import gg.rooftop.Rooftop.ui.watch.watchTime

private val SLOT = Regex("""\{[01]\}""")

/** What a wizz or a sound says across the conversation, as on the web (`chat-lines.ts` `across`); null for written words. */
internal fun acrossWords(msg: DisplayMessage, isDm: Boolean, w: DmWords, isFrench: Boolean): String? {
    val sound = msg.sound
    return when {
        sound != null -> soundNamed(sound, isFrench).let { named ->
            if (msg.isMine) w.soundYou.replace("{0}", named) else w.soundBy.replace(SLOT) { if (it.value == "{0}") msg.authorName else named }
        }
        !msg.wizz -> null
        msg.isMine -> w.wizzYou
        else -> w.wizzBy(msg.authorName, isDm)
    }
}

/** The line of a call: the server only writes « 📞 » and how it went (`chat-lines.ts`). */
internal fun callWords(missed: Boolean, seconds: Int?, w: MessagesStrings): String =
    "📞 " + if (missed) w.missedCall else w.voiceCall + seconds?.let { " (${watchTime(it * 1000L)})" }.orEmpty()

private fun soundNamed(sound: PlayedSound, isFrench: Boolean): String {
    val starter = findStarterSound(sound.box)
    return "${starter?.emoji ?: "🔊"} ${sound.name.ifBlank { starter?.label(isFrench).orEmpty() }}".trim()
}

/** The words take what they need, up to two thirds of the line: a line of the same length stays on each side. */
private fun Modifier.atMostTwoThirds() = layout { words, line ->
    val placed = words.measure(line.copy(minWidth = 0, maxWidth = line.maxWidth * 2 / 3))
    layout(placed.width, placed.height) { placed.place(0, 0) }
}

@Composable
internal fun AcrossLine(words: String, time: String, onLongPress: () -> Unit) {
    val p = LocalRooftopPalette.current
    val press by rememberUpdatedState(onLongPress)
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 40.dp)
            .pointerInput(Unit) { detectTapGestures(onLongPress = { press() }) }
            .semantics(mergeDescendants = true) { onLongClick { press(); true } }
            .padding(horizontal = 8.dp, vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        HorizontalDivider(color = p.hairline, modifier = Modifier.weight(1f))
        Text("$words · $time", color = p.t3, fontSize = 12.sp, textAlign = TextAlign.Center, modifier = Modifier.atMostTwoThirds())
        HorizontalDivider(color = p.hairline, modifier = Modifier.weight(1f))
    }
}
