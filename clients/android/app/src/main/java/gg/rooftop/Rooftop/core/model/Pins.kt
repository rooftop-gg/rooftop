package gg.rooftop.Rooftop.core.model

/** The next step towards a message asked for, in what is held of its conversation. */
sealed interface JumpStep {
    data class At(val index: Int) : JumpStep
    data object LoadOlder : JumpStep
    data object Gone : JumpStep
}

/** [newestFirst]: the messages held, as the list shows them. Older pages are asked one after the other, until it is there. */
fun jumpStep(newestFirst: List<Long>, target: Long, hasMore: Boolean, pendingCount: Int = 0): JumpStep {
    val index = newestFirst.indexOf(target)
    if (index >= 0) return JumpStep.At(index + pendingCount.coerceAtLeast(0))
    val oldest = newestFirst.lastOrNull() ?: return JumpStep.Gone
    return if (hasMore && oldest > target) JumpStep.LoadOlder else JumpStep.Gone
}

/**
 * Scroll offset for Jetpack Compose `LazyColumn(reverseLayout = true)` to center an item of
 * [itemHeightPx] inside a viewport of [viewportHeightPx].
 * In `reverseLayout = true`, `scrollOffset = -itemBottomOffsetFromViewportBottom`, so negative
 * offsets lift a normal item up to the exact middle, while tall items align near the top edge.
 */
fun centerScrollOffset(viewportHeightPx: Int, itemHeightPx: Int): Int {
    if (viewportHeightPx <= 0) return 0
    val h = itemHeightPx.coerceAtLeast(0)
    return if (h >= viewportHeightPx) {
        (h - viewportHeightPx + 16).coerceAtLeast(0)
    } else {
        -((viewportHeightPx - h) / 2)
    }
}

/**
 * Viewport guardrail for `LazyColumn(reverseLayout = true)`: returns true iff an item at
 * [itemOffsetPx] with measured height [itemSizePx] is visibly framed inside `[0, viewportHeightPx]`
 * and close to its centered target offset (never hugging the bottom composer or clipped off-screen).
 */
fun isReverseListItemSettled(itemOffsetPx: Int, itemSizePx: Int, viewportHeightPx: Int): Boolean {
    if (viewportHeightPx <= 0) return false
    val wantOffset = -centerScrollOffset(viewportHeightPx, itemSizePx)
    if (kotlin.math.abs(itemOffsetPx - wantOffset) <= 24) return true
    return if (itemSizePx >= viewportHeightPx) {
        val top = itemOffsetPx + itemSizePx
        top in (viewportHeightPx - 48)..(viewportHeightPx + 32)
    } else {
        itemOffsetPx >= 8 &&
            itemOffsetPx + itemSizePx <= viewportHeightPx - 8 &&
            kotlin.math.abs(itemOffsetPx - wantOffset) <= viewportHeightPx / 5
    }
}

/** Where a message is on screen: how far its bottom is from the bottom of the list, and its height. */
data class Shown(val offset: Int, val size: Int)

/** What to do now with the list for the message asked for ([JumpSettle]). */
sealed interface SettleStep {
    data object Wait : SettleStep
    data class Scroll(val offset: Int) : SettleStep
    data object Done : SettleStep
}

/**
 * Brings a message to the middle of the list and holds it there until the list is at rest: when the app opens on it, the list
 * has no height yet, then the rest of the page, the messages around it and the pictures come one after the other.
 */
class JumpSettle(private val startedAt: Long) {
    private var last: Pair<Int, Shown?>? = null
    private var stillSince: Long? = null

    /** [viewport] is 0 while the list was not drawn, [held] false while the message is not in the list, [shown] null while it is not on screen. */
    fun next(now: Long, viewport: Int, held: Boolean, shown: Shown?): SettleStep {
        if (now - startedAt >= GIVES_UP_MS) return SettleStep.Done
        if (viewport <= 0 || !held) {
            stillSince = null
            return SettleStep.Wait
        }
        val here = viewport to shown
        val placed = shown != null && isReverseListItemSettled(shown.offset, shown.size, viewport)
        // At an end of the conversation the list goes no further: asked again, it would stay where it is.
        val moved = here != last
        last = here
        if (!placed && (shown == null || moved)) {
            stillSince = now
            return SettleStep.Scroll(centerScrollOffset(viewport, shown?.size ?: (viewport / 6)))
        }
        val since = stillSince ?: now.also { stillSince = it }
        return if (now - since >= STILL_MS) SettleStep.Done else SettleStep.Wait
    }

    companion object {
        const val STILL_MS = 400L
        const val GIVES_UP_MS = 4_000L
    }
}

/**
 * The messages asked for with what surrounds them, one for each conversation, until the server answers. Meanwhile the newest
 * page does not take their place, and is not asked for. An answer that never comes holds nothing back for long.
 */
class AroundAsked(private val now: () -> Long) {
    private val asked = mutableMapOf<String, Pair<Long, Long>>()

    fun ask(conversation: String, message: Long) {
        asked[conversation] = message to now()
    }

    fun waitsFor(conversation: String): Long? = asked[conversation]?.takeIf { now() - it.second < LOST_MS }?.first

    fun answered(conversation: String, message: Long) {
        if (asked[conversation]?.first == message) asked.remove(conversation)
    }

    /** Whether the answer for [message] never came: it is not waited for any more, and the newest page is to be asked for. */
    fun lost(conversation: String, message: Long): Boolean {
        val lost = asked[conversation]?.first == message && waitsFor(conversation) == null
        if (lost) asked.remove(conversation)
        return lost
    }

    fun forget(conversation: String) {
        asked.remove(conversation)
    }

    fun clear() = asked.clear()

    /** Whether [page], the newest of [conversation], may be shown now. */
    fun lets(conversation: String, page: List<Long>): Boolean = waitsFor(conversation).let { it == null || it in page }

    companion object {
        const val LOST_MS = 10_000L
    }
}

/**
 * Whether someone reading at [seen], the lowest message on their screen, was at the end of the conversation when
 * [newestBefore] was its last message: however many came since (all at once when the app is back from the background),
 * the list then goes to the newest. Null when one of the two is no longer held.
 */
fun wasAtTheEnd(newestFirst: List<Long>, seen: Long?, newestBefore: Long?): Boolean? {
    val at = newestFirst.indexOf(seen ?: return null)
    val end = newestFirst.indexOf(newestBefore ?: return null)
    return if (at < 0 || end < 0) null else at - end <= 1
}

/** A conversation's pins once a message was pinned or taken off; null when only the server can say. */
fun pinsAfter(pins: List<DirectNote>, id: Long, on: Boolean, held: DirectNote?): List<DirectNote>? = when {
    !on -> pins.filterNot { it.id == id }
    pins.any { it.id == id } -> pins
    held == null -> null
    else -> listOf(held) + pins
}
