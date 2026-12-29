package gg.rooftop.Rooftop.ui.screens

import android.app.Activity
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas as AndroidCanvas
import android.graphics.Paint as AndroidPaint
import android.graphics.Path as AndroidPath
import android.graphics.Rect
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.view.PixelCopy
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import gg.rooftop.Rooftop.ui.theme.LocalRooftopPalette
import java.io.File
import java.io.FileOutputStream
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** Six pictures as they were taken, and the six that leave with their marks. */
private const val MAX_CACHED_FEEDBACK_SHOTS = 12

/**
 * Hardware-accelerated, zero-permission capture of the current Rooftop Activity window via `PixelCopy`
 * (API 26+) with clean software fallback. Never captures outside Rooftop's own window.
 */
fun captureActivityWindowBitmap(activity: Activity, onResult: (Bitmap?) -> Unit) {
    val window = activity.window ?: run {
        onResult(null)
        return
    }
    val decor = window.decorView
    val w = decor.width
    val h = decor.height
    if (w <= 0 || h <= 0) {
        onResult(null)
        return
    }
    val bmp = runCatching { Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888) }.getOrNull() ?: run {
        onResult(null)
        return
    }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        try {
            PixelCopy.request(
                window,
                Rect(0, 0, w, h),
                bmp,
                { copyResult ->
                    if (copyResult == PixelCopy.SUCCESS) {
                        onResult(bmp)
                    } else {
                        bmp.recycle()
                        onResult(fallbackDrawView(decor))
                    }
                },
                Handler(Looper.getMainLooper()),
            )
            return
        } catch (_: Throwable) {
            bmp.recycle()
        }
    } else {
        bmp.recycle()
    }
    onResult(fallbackDrawView(decor))
}

private fun fallbackDrawView(view: android.view.View): Bitmap? = runCatching {
    val bmp = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888)
    val canvas = AndroidCanvas(bmp)
    view.draw(canvas)
    bmp
}.getOrNull()

/**
 * Persists a captured/annotated feedback screenshot into `cacheDir/feedback-shots/` while strictly
 * bounding cached files to `MAX_CACHED_FEEDBACK_SHOTS` (zero unbounded disk growth).
 */
fun saveFeedbackBitmapToCache(context: Context, bitmap: Bitmap): Uri? = runCatching {
    val dir = File(context.cacheDir, "feedback-shots")
    if (!dir.exists()) dir.mkdirs()
    pruneFeedbackShotCache(dir, MAX_CACHED_FEEDBACK_SHOTS - 1)
    val outFile = File(dir, "shot-${System.currentTimeMillis()}.jpg")
    FileOutputStream(outFile).use { fos ->
        bitmap.compress(Bitmap.CompressFormat.JPEG, 86, fos)
    }
    Uri.fromFile(outFile)
}.getOrNull()

internal fun pruneFeedbackShotCache(dir: File, keepMax: Int) {
    val files = dir.listFiles()?.filter { it.isFile }?.sortedByDescending { it.lastModified() } ?: return
    if (files.size <= keepMax) return
    files.drop(keepMax).forEach { runCatching { it.delete() } }
}

/** What one draws on a picture: around something, or over it. [width]: a part of the picture's longest side. */
internal enum class Pen(val color: Color, val width: Float) {
    CIRCLE(Color(0xFFFF3B30), 0.009f), // design-ok: must show on any screenshot, whatever the theme
    HIDE(Color(0xFF000000), 0.036f), // design-ok: nothing shows through
}

/** A line drawn on a picture, in parts of its width and height (0 to 1): the same at any size. */
internal data class Mark(val pen: Pen, val points: List<Offset>)

/** Where a finger is on a picture shown at [size], kept within it. */
internal fun onShot(at: Offset, size: IntSize): Offset? =
    if (size.width <= 0 || size.height <= 0) null
    else Offset((at.x / size.width).coerceIn(0f, 1f), (at.y / size.height).coerceIn(0f, 1f))

/** One picture of a feedback, drawn on with a finger; [marks] are put into it as it leaves. */
@Composable
internal fun MarkedShot(uri: Uri, marks: List<Mark>, pen: Pen, removeLabel: String, onRemove: () -> Unit, onMark: (Mark) -> Unit) {
    val p = LocalRooftopPalette.current
    val ctx = LocalContext.current
    var picture by remember(uri) { mutableStateOf<Bitmap?>(null) }
    var line by remember(uri) { mutableStateOf(emptyList<Offset>()) }
    val drawn by rememberUpdatedState(onMark)
    LaunchedEffect(uri) { picture = withContext(Dispatchers.IO) { decodeBoundedFeedbackBitmap(ctx, uri, SHOT_SIDE) } }

    val shape = RoundedCornerShape(12.dp)
    val shown = picture
    Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
        if (shown == null) Box(Modifier.size(width = 142.dp, height = 300.dp).clip(shape).background(p.s2))
        else {
            val ratio = shown.width.toFloat() / shown.height
            Box((if (ratio < 1f) Modifier.height(300.dp).aspectRatio(ratio, matchHeightConstraintsFirst = true) else Modifier.fillMaxWidth().aspectRatio(ratio)).clip(shape).border(1.dp, p.hairlineStrong, shape)) {
                Image(shown.asImageBitmap(), contentDescription = null, contentScale = ContentScale.FillBounds, modifier = Modifier.matchParentSize())
                Canvas(
                    Modifier.matchParentSize().pointerInput(uri, pen) {
                        detectDragGestures(
                            onDragStart = { at -> line = listOfNotNull(onShot(at, size)) },
                            onDrag = { change, _ ->
                                change.consume()
                                onShot(change.position, size)?.let { line = line + it }
                            },
                            onDragEnd = {
                                if (line.isNotEmpty()) drawn(Mark(pen, line))
                                line = emptyList()
                            },
                            onDragCancel = { line = emptyList() },
                        )
                    },
                ) {
                    (if (line.isEmpty()) marks else marks + Mark(pen, line)).forEach { mark ->
                        val path = Path()
                        mark.points.forEachIndexed { index, at ->
                            if (index == 0) path.moveTo(at.x * size.width, at.y * size.height) else path.lineTo(at.x * size.width, at.y * size.height)
                        }
                        drawPath(
                            path, mark.pen.color,
                            style = Stroke(maxOf(size.width, size.height) * mark.pen.width, cap = if (mark.pen == Pen.HIDE) StrokeCap.Square else StrokeCap.Round, join = StrokeJoin.Round),
                        )
                    }
                }
                IconButton(onClick = onRemove, modifier = Modifier.align(Alignment.TopEnd)) {
                    Icon(Icons.Rounded.Close, contentDescription = removeLabel, tint = Color.White, modifier = Modifier.size(22.dp).clip(CircleShape).background(Color.Black.copy(alpha = 0.72f)).padding(4.dp))
                }
            }
        }
    }
}

/** The longest side of a picture one draws on. */
private const val SHOT_SIDE = 1440

/** The picture with its [marks] in it for good, without what it was: null when that could not be done. */
internal suspend fun markedShot(context: Context, uri: Uri, marks: List<Mark>): Uri? = withContext(Dispatchers.IO) {
    val source = decodeBoundedFeedbackBitmap(context, uri, SHOT_SIDE) ?: return@withContext null
    runCatching {
        val marked = source.copy(Bitmap.Config.ARGB_8888, true)
        burn(marked, marks)
        saveFeedbackBitmapToCache(context, marked).also { marked.recycle() }
    }.getOrNull().also { source.recycle() }
}

internal fun burn(picture: Bitmap, marks: List<Mark>) {
    val canvas = AndroidCanvas(picture)
    val paint = AndroidPaint(AndroidPaint.ANTI_ALIAS_FLAG).apply {
        style = AndroidPaint.Style.STROKE
        strokeJoin = AndroidPaint.Join.ROUND
    }
    marks.forEach { mark ->
        paint.color = mark.pen.color.toArgb()
        paint.strokeWidth = maxOf(picture.width, picture.height) * mark.pen.width
        paint.strokeCap = if (mark.pen == Pen.HIDE) AndroidPaint.Cap.SQUARE else AndroidPaint.Cap.ROUND
        val path = AndroidPath()
        mark.points.forEachIndexed { index, at ->
            if (index == 0) path.moveTo(at.x * picture.width, at.y * picture.height) else path.lineTo(at.x * picture.width, at.y * picture.height)
        }
        // A single point has no length: a line to itself draws its end.
        mark.points.singleOrNull()?.let { path.lineTo(it.x * picture.width + 0.1f, it.y * picture.height) }
        canvas.drawPath(path, paint)
    }
}

internal fun decodeBoundedFeedbackBitmap(context: Context, uri: Uri, maxSide: Int): Bitmap? = runCatching {
    val resolver = context.contentResolver
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    resolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, bounds) }
    val rawW = bounds.outWidth
    val rawH = bounds.outHeight
    if (rawW <= 0 || rawH <= 0) return null
    var sample = 1
    while (maxOf(rawW / sample, rawH / sample) > maxSide * 2) {
        sample *= 2
    }
    val opts = BitmapFactory.Options().apply { inSampleSize = sample }
    val decoded = resolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, opts) } ?: return null
    val scale = minOf(1f, maxSide.toFloat() / maxOf(decoded.width, decoded.height).coerceAtLeast(1))
    if (scale < 1f) {
        val scaled = Bitmap.createScaledBitmap(
            decoded,
            (decoded.width * scale).toInt().coerceAtLeast(1),
            (decoded.height * scale).toInt().coerceAtLeast(1),
            true,
        )
        if (scaled !== decoded) decoded.recycle()
        scaled
    } else {
        decoded
    }
}.getOrNull()
