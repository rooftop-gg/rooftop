package gg.rooftop.Rooftop.ui.viewer

import kotlin.math.abs
import kotlin.math.hypot
import kotlin.math.min

/** What the fingers do in the viewer, without the screen: where the file stands, and what a release means. */

internal const val VIEWER_MAX_ZOOM = 5f
internal const val VIEWER_TAP_ZOOM = 2.5f
private const val CLOSE_AT_DP = 120f
private const val CLOSE_FLICK_DP = 800f
private const val FADE_OVER_DP = 400f
private const val TURN_AT = 0.25f
private const val TURN_FLICK_DP = 500f

/** Where the top left corner of the file is on the screen, in pixels, and how much larger than at rest it is. */
internal data class ViewerPlace(val scale: Float = 1f, val x: Float = 0f, val y: Float = 0f) {
    val zoomed: Boolean get() = scale > 1.001f
}

/** The screen, the file at rest in it, and what the bars take from a document at the top and at the bottom. */
internal data class ViewerRoom(
    val width: Float,
    val height: Float,
    val fileWidth: Float,
    val fileHeight: Float,
    val top: Float = 0f,
    val bottom: Float = 0f,
) {
    /** Smaller than the screen: in its middle. Larger: its edges never come inside the screen. */
    fun kept(place: ViewerPlace): ViewerPlace = place.copy(
        x = along(place.x, fileWidth * place.scale, 0f, width),
        y = along(place.y, fileHeight * place.scale, top, height - bottom),
    )

    private fun along(at: Float, length: Float, from: Float, to: Float): Float =
        if (length <= to - from) from + (to - from - length) / 2f else at.coerceIn(to - length, from)

    /** A document larger than the screen starts at its top. */
    fun rest(): ViewerPlace = kept(ViewerPlace(1f, 0f, top))

    fun moved(place: ViewerPlace, dx: Float, dy: Float): ViewerPlace = kept(place.copy(x = place.x + dx, y = place.y + dy))

    /** The point of the file under ([atX], [atY]) stays under it. */
    fun zoomed(place: ViewerPlace, by: Float, atX: Float, atY: Float): ViewerPlace {
        val to = (place.scale * by).coerceIn(1f, VIEWER_MAX_ZOOM)
        val grown = to / place.scale
        return kept(ViewerPlace(to, atX - (atX - place.x) * grown, atY - (atY - place.y) * grown))
    }

    /** Two taps: closer to the point touched, then back to rest. A document keeps the line that was touched. */
    fun tappedTwice(place: ViewerPlace, atX: Float, atY: Float): ViewerPlace =
        zoomed(place, (if (place.zoomed) 1f else VIEWER_TAP_ZOOM) / place.scale, atX, atY)

    companion object {
        /** A picture fitted whole in the screen. */
        fun of(width: Float, height: Float, pictureWidth: Int, pictureHeight: Int): ViewerRoom {
            if (pictureWidth <= 0 || pictureHeight <= 0) return ViewerRoom(width, height, width, height)
            val fit = min(width / pictureWidth, height / pictureHeight)
            return ViewerRoom(width, height, pictureWidth * fit, pictureHeight * fit)
        }
    }
}

/** One gesture does one thing until the fingers leave. */
internal enum class ViewerMove { ZOOM, PAN, TURN, CLOSE, NOTHING }

/**
 * What a gesture is, once it is clear; null while it may still be a tap. A document scrolls under one finger ([scrolls]);
 * a picture larger than at rest is moved, and neither closed nor left for the next one.
 */
internal fun viewerMoveOf(fingers: Int, dx: Float, dy: Float, slop: Float, zoomed: Boolean, many: Boolean, scrolls: Boolean): ViewerMove? = when {
    fingers >= 2 -> ViewerMove.ZOOM
    hypot(dx, dy) < slop -> null
    zoomed || scrolls -> ViewerMove.PAN
    abs(dx) > abs(dy) -> if (many) ViewerMove.TURN else ViewerMove.NOTHING
    else -> ViewerMove.CLOSE
}

/** Speeds are in pixels a second. A flick back towards the middle keeps the file open. */
internal fun viewerCloses(dy: Float, speed: Float, density: Float): Boolean {
    if (dy == 0f) return false
    val along = speed * if (dy > 0) 1 else -1
    return along > CLOSE_FLICK_DP * density || (abs(dy) > CLOSE_AT_DP * density && along > -CLOSE_FLICK_DP * density)
}

/** How dark it stays behind the file as it leaves. */
internal fun viewerShade(dy: Float, density: Float): Float = 1f - min(abs(dy) / (FADE_OVER_DP * density), 0.8f)

/** How far the album follows the finger: less past its ends. */
internal fun viewerPull(index: Int, count: Int, dx: Float): Float =
    if ((index == 0 && dx > 0) || (index == count - 1 && dx < 0)) dx * 0.3f else dx

/** The picture an album stops on. */
internal fun viewerLanding(index: Int, count: Int, dx: Float, speed: Float, width: Float, density: Float): Int {
    val flick = TURN_FLICK_DP * density
    val turn = when {
        speed <= -flick -> if (dx < 0) 1 else 0
        speed >= flick -> if (dx > 0) -1 else 0
        abs(dx) > width * TURN_AT -> if (dx < 0) 1 else -1
        else -> 0
    }
    return (index + turn).coerceIn(0, (count - 1).coerceAtLeast(0))
}

/** The pages of a PDF, one under the other, at the width of the screen. */
internal class ViewerPages(sizes: List<Pair<Int, Int>>, width: Float, private val gap: Float) {
    val heights: List<Float> = sizes.map { (w, h) -> if (w <= 0 || h <= 0) width * 1.414f else width * h / w }
    val tops: List<Float> = heights.runningFold(0f) { at, height -> at + height + gap }.dropLast(1)
    val height: Float = if (heights.isEmpty()) 0f else tops.last() + heights.last()

    /** Those the screen shows, and none else is drawn. */
    fun seen(place: ViewerPlace, screen: Float): IntRange {
        val from = -place.y / place.scale
        val to = (screen - place.y) / place.scale
        val first = tops.indices.firstOrNull { tops[it] + heights[it] > from } ?: return IntRange.EMPTY
        val last = tops.indices.lastOrNull { tops[it] < to } ?: return IntRange.EMPTY
        return first..last
    }

    /** The page in the middle of the screen. */
    fun current(place: ViewerPlace, middle: Float): Int {
        val at = (middle - place.y) / place.scale
        return tops.indexOfLast { it - gap / 2 <= at }.coerceAtLeast(0)
    }
}
