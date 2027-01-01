package gg.rooftop.Rooftop.ui

import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.unit.dp
import kotlin.math.abs

internal fun MainTab.adjacentTab(direction: Int, tabs: List<MainTab> = MainTab.entries): MainTab? =
    tabs.getOrNull(tabs.indexOf(this) + direction)

internal fun navigationDirection(dx: Float, dy: Float, backOnly: Boolean): Int? {
    if (abs(dx) < 48f || abs(dx) <= 2 * abs(dy)) return null
    if (dx > 0) return -1
    return if (backOnly) null else 1
}

// In channels, left replies and right opens the channel list. DMs keep right to reply.
internal fun replyOffset(dx: Float, isDm: Boolean, limit: Float): Float =
    if (isDm) dx.coerceIn(0f, limit) else dx.coerceIn(-limit, 0f)

internal fun Modifier.navigationSwipe(key: Any, backOnly: Boolean, edgeOnly: Boolean = true, navigate: (Int) -> Unit): Modifier =
    pointerInput(key, backOnly, edgeOnly) {
        val edge = 24.dp.toPx()
        awaitEachGesture {
            val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
            if (backOnly && edgeOnly && down.position.x > edge) return@awaitEachGesture
            var claimed = false
            while (true) {
                val event = awaitPointerEvent(PointerEventPass.Initial)
                val change = event.changes.singleOrNull() ?: return@awaitEachGesture
                if (change.id != down.id || change.isConsumed) return@awaitEachGesture
                val delta = change.position - down.position
                if (!claimed && delta.getDistance() >= viewConfiguration.touchSlop) {
                    if (abs(delta.x) <= 2 * abs(delta.y) || (backOnly && delta.x <= 0)) return@awaitEachGesture
                    claimed = true
                }
                if (claimed) change.consume()
                if (!change.pressed) {
                    if (claimed) navigationDirection(delta.x / density, delta.y / density, backOnly)?.let(navigate)
                    return@awaitEachGesture
                }
            }
        }
    }
