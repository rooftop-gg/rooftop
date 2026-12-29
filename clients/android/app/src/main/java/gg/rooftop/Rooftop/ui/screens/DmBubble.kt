package gg.rooftop.Rooftop.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import gg.rooftop.Rooftop.ui.components.formatTimeShort
import gg.rooftop.Rooftop.ui.i18n.UiStrings
import gg.rooftop.Rooftop.ui.i18n.dmWordsFor
import gg.rooftop.Rooftop.ui.theme.LocalRooftopPalette
import gg.rooftop.Rooftop.ui.theme.RooftopPalette
import kotlin.math.roundToInt

/** Whose bubble a message is in. Between two only: a group and a room stay flat, as on the web (`chat-lines.ts` `is1to1Dm`). */
internal enum class DmSide { MINE, THEIRS }

internal fun hasBubbles(withId: String): Boolean = withId.isNotBlank() && !withId.startsWith("g:")

/** The widest a bubble grows, of the width of the conversation (`dms.css`, compact). */
private const val BUBBLE_SHARE = 0.84f
internal val BUBBLE_FACE = 26.dp

/** The corner by the speaker is sharp, and so is the one that touches the bubble before. */
internal fun bubbleShape(side: DmSide, grouped: Boolean): RoundedCornerShape {
    val before = if (grouped) 4.dp else 14.dp
    return if (side == DmSide.MINE) RoundedCornerShape(topStart = 14.dp, topEnd = before, bottomEnd = 4.dp, bottomStart = 14.dp)
    else RoundedCornerShape(topStart = before, topEnd = 14.dp, bottomEnd = 14.dp, bottomStart = 4.dp)
}

internal fun bubbleFill(p: RooftopPalette, side: DmSide): Color =
    if (side == DmSide.MINE) lerp(p.s2, p.accent, if (p.isDark) 0.20f else 0.13f) else p.s2

/** The bubble of a message, on its side of the row. One that is still leaving is paler; its words are not. */
@Composable
internal fun Modifier.dmBubble(side: DmSide, grouped: Boolean, leaving: Boolean): Modifier {
    val p = LocalRooftopPalette.current
    val shape = bubbleShape(side, grouped)
    val fill = bubbleFill(p, side)
    val edge = if (side == DmSide.MINE) p.accent.copy(alpha = if (p.isDark) 0.36f else 0.28f) else p.hairline
    return layout { measurable, space ->
        val room = space.maxWidth
        val widest = ((room + (BUBBLE_FACE + 8.dp).roundToPx()) * BUBBLE_SHARE).roundToInt().coerceAtMost(minOf(room, 560.dp.roundToPx()))
        val bubble = measurable.measure(space.copy(minWidth = 56.dp.roundToPx().coerceAtMost(widest), maxWidth = widest))
        layout(room, bubble.height) { bubble.placeRelative(if (side == DmSide.MINE) room - bubble.width else 0, 0) }
    }
        .clip(shape)
        .background(if (leaving) fill.copy(alpha = 0.6f) else fill)
        .border(1.dp, edge, shape)
        .padding(horizontal = 12.dp, vertical = 8.dp)
}

/** The first line of a bubble: when it was written. Whose it is, its side says; read aloud, its name does. */
@Composable
internal fun BubbleHead(msg: DisplayMessage, side: DmSide, strings: UiStrings, modifier: Modifier = Modifier) {
    val p = LocalRooftopPalette.current
    Row(modifier.padding(bottom = 2.dp), Arrangement.spacedBy(6.dp), Alignment.CenterVertically) {
        val time = formatTimeShort(msg.at)
        val named = side == DmSide.THEIRS && !msg.persona?.handle.isNullOrBlank()
        if (named) Text(msg.authorName, color = msg.authorColor ?: p.t1, fontWeight = FontWeight.SemiBold, fontSize = 14.sp, modifier = Modifier.weight(1f, fill = false))
        Text(time, color = p.t3, fontSize = 11.sp, modifier = if (named) Modifier else Modifier.semantics { contentDescription = "${msg.authorName}, $time" })
        if (msg.edited) Text("(${strings.editedTag})", color = p.t3, fontSize = 11.sp)
    }
}

private const val FOLD_COLS = 72
private const val FOLD_LINES = 14
private const val FOLD_CHARS = 850

/** How many lines a long message is said to hold, null when it is not long enough to be folded (`shared/dm-ui.ts` `longMessageStats`). */
internal fun foldedLines(text: String): Int? {
    val words = text.trim()
    if (words.isEmpty()) return null
    val lines = words.split('\n').sumOf { line -> maxOf(1, (line.codePointCount(0, line.length) + FOLD_COLS - 1) / FOLD_COLS) }
    if (lines <= FOLD_LINES && words.codePointCount(0, words.length) <= FOLD_CHARS) return null
    return maxOf(lines, FOLD_LINES + 1)
}

/** A long message shows its beginning until one asks for the rest: in a room as between two. */
@Composable
internal fun Folded(text: String, messageId: Long, strings: UiStrings, content: @Composable () -> Unit) {
    val lines = remember(text) { foldedLines(text) }
    if (lines == null || messageId <= 0) return content()
    val p = LocalRooftopPalette.current
    val w = dmWordsFor(strings)
    var open by rememberSaveable(messageId) { mutableStateOf(false) }
    // Follows the size of the letters: as many lines are read whatever it is.
    val height = with(LocalDensity.current) { 236.sp.toDp() }
    Column {
        Box(
            if (open) Modifier else Modifier
                .heightIn(max = height)
                .clipToBounds()
                .graphicsLayer(compositingStrategy = CompositingStrategy.Offscreen)
                .drawWithContent {
                    drawContent()
                    drawRect(Brush.verticalGradient(0.73f to Color.Black, 1f to Color.Transparent), blendMode = BlendMode.DstIn)
                },
        ) { content() }
        Box(
            Modifier.heightIn(min = 44.dp).clip(RoundedCornerShape(8.dp)).clickable(role = Role.Button) { open = !open }.padding(horizontal = 4.dp),
            contentAlignment = Alignment.CenterStart,
        ) {
            Text(if (open) w.showLess else w.showMore.replace("{0}", "$lines"), color = p.accentSoft, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
        }
    }
}
