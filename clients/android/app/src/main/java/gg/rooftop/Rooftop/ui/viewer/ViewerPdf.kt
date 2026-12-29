package gg.rooftop.Rooftop.ui.viewer

import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.pdf.PdfRenderer
import android.os.ParcelFileDescriptor
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import java.io.File
import kotlin.math.sqrt
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** A page as large as this stays sharp at rest, and a phone holds a few of them. */
private const val PAGE_MAX_PIXELS = 6_000_000f

/** The part of a page the screen shows, drawn at its real size once zoomed: [at] is on the page, at rest. */
internal class PdfDetail(val page: Int, val at: Rect, val image: ImageBitmap)

/** An open PDF. The system draws one page at a time and stops the app otherwise: everything goes through one thread. */
@OptIn(ExperimentalCoroutinesApi::class)
internal class PdfBook private constructor(private val renderer: PdfRenderer, val sizes: List<Pair<Int, Int>>) {
    private var closed = false

    suspend fun page(index: Int, width: Float): ImageBitmap? {
        val (w, h) = sizes[index]
        if (w <= 0 || h <= 0) return null
        val scale = (width / w).let { it * minOf(1f, sqrt(PAGE_MAX_PIXELS / (w * it * h * it))) }
        return draw(index, (w * scale).toInt(), (h * scale).toInt(), Matrix().apply { setScale(scale, scale) })
    }

    /** [shown] is the part wanted, in points of the screen at rest where the page is [width] wide; [zoom] times larger. */
    suspend fun detail(index: Int, shown: Rect, width: Float, zoom: Float): PdfDetail? {
        val (w, _) = sizes[index]
        val scale = width / w * zoom
        val matrix = Matrix().apply { setScale(scale, scale); postTranslate(-shown.left * zoom, -shown.top * zoom) }
        return draw(index, (shown.width * zoom).toInt(), (shown.height * zoom).toInt(), matrix)?.let { PdfDetail(index, shown, it) }
    }

    private suspend fun draw(index: Int, width: Int, height: Int, matrix: Matrix): ImageBitmap? = withContext(thread) {
        if (closed || width <= 0 || height <= 0) return@withContext null
        runCatching {
            val image = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
            image.eraseColor(Color.WHITE)
            renderer.openPage(index).use { it.render(image, null, matrix, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY) }
            image.asImageBitmap()
        }.getOrNull()
    }

    /** Waits for the page being drawn. */
    fun close() {
        CoroutineScope(thread).launch {
            if (!closed) runCatching { renderer.close() }
            closed = true
        }
    }

    companion object {
        private val thread = Dispatchers.IO.limitedParallelism(1)

        /** Null for a file that is no PDF, or one locked with a password. */
        suspend fun open(file: File): PdfBook? = withContext(thread) {
            var held: ParcelFileDescriptor? = null
            var renderer: PdfRenderer? = null
            runCatching {
                held = ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)
                val made = PdfRenderer(held!!).also { renderer = it }
                PdfBook(made, List(made.pageCount) { i -> made.openPage(i).use { it.width to it.height } }.ifEmpty { error("empty") })
            }.onFailure { runCatching { renderer?.close() ?: held?.close() } }.getOrNull()
        }
    }
}
