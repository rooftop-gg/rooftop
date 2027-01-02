package gg.rooftop.Rooftop.ui.components

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.ImageDecoder
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Rect
import android.media.ExifInterface
import android.net.Uri
import android.os.Build
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.Remove
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect as Area
import androidx.compose.ui.graphics.ClipOp
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.FilterQuality
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import gg.rooftop.Rooftop.ui.PhotoFrame
import gg.rooftop.Rooftop.ui.i18n.ProfileWords
import gg.rooftop.Rooftop.ui.theme.LocalRooftopPalette
import java.io.ByteArrayOutputStream
import kotlin.math.roundToInt
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** The side of a profile picture as it is sent, as on the desktop. */
private const val SENT_SIDE = 512

/** The round frame, in the height of the box around it. */
private const val FRAME_PART = 0.86f

/** The photo picked, upright, small enough to be held in memory; null when the phone cannot read it. */
private suspend fun readPhoto(context: Context, uri: Uri): Bitmap? = withContext(Dispatchers.IO) {
    runCatching { if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) decodeUpright(context, uri) else decodeThenTurn(context, uri) }.getOrNull()
}

@androidx.annotation.RequiresApi(Build.VERSION_CODES.P)
private fun decodeUpright(context: Context, uri: Uri): Bitmap =
    ImageDecoder.decodeBitmap(ImageDecoder.createSource(context.contentResolver, uri)) { decoder, info, _ ->
        // A picture kept by the graphics card cannot be drawn again into the one that is sent.
        decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
        decoder.setTargetSampleSize(PhotoFrame.sampleFor(info.size.width, info.size.height))
    }

/** Before Android 9 the decoder leaves the photo as the sensor held it: the camera's note says how to turn it. */
private fun decodeThenTurn(context: Context, uri: Uri): Bitmap? {
    val resolver = context.contentResolver
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    resolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, bounds) }
    if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
    val options = BitmapFactory.Options().apply { inSampleSize = PhotoFrame.sampleFor(bounds.outWidth, bounds.outHeight) }
    val raw = resolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, options) } ?: return null
    val held = resolver.openInputStream(uri)?.use {
        ExifInterface(it).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL)
    }
    val turn = Matrix().apply {
        when (held) {
            ExifInterface.ORIENTATION_FLIP_HORIZONTAL -> postScale(-1f, 1f)
            ExifInterface.ORIENTATION_ROTATE_180 -> postRotate(180f)
            ExifInterface.ORIENTATION_FLIP_VERTICAL -> postScale(1f, -1f)
            ExifInterface.ORIENTATION_TRANSPOSE -> { postRotate(90f); postScale(-1f, 1f) }
            ExifInterface.ORIENTATION_ROTATE_90 -> postRotate(90f)
            ExifInterface.ORIENTATION_TRANSVERSE -> { postRotate(270f); postScale(-1f, 1f) }
            ExifInterface.ORIENTATION_ROTATE_270 -> postRotate(270f)
        }
    }
    return if (turn.isIdentity) raw else Bitmap.createBitmap(raw, 0, 0, raw.width, raw.height, turn, true)
}

/** The framed part, drawn on its own: nothing of the file it comes from is left in it. */
private suspend fun framedJpeg(photo: Bitmap, frame: PhotoFrame): ByteArray = withContext(Dispatchers.Default) {
    val part = frame.square()
    val width = if (frame.banner) 1200 else SENT_SIDE
    val out = Bitmap.createBitmap(width, width / frame.ratio, Bitmap.Config.ARGB_8888)
    android.graphics.Canvas(out).apply {
        // A JPEG has no transparency: what is empty would come out black.
        drawColor(android.graphics.Color.WHITE)
        drawBitmap(
            photo,
            Rect(part.left, part.top, part.left + part.side, part.top + (part.side / frame.ratio).coerceAtLeast(1)),
            Rect(0, 0, out.width, out.height),
            Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG),
        )
    }
    ByteArrayOutputStream().use { bytes ->
        out.compress(Bitmap.CompressFormat.JPEG, 90, bytes)
        out.recycle()
        bytes.toByteArray()
    }
}

/** The photo under a frame of [side] pixels whose middle is at [middle]. */
private fun DrawScope.drawPhoto(image: ImageBitmap, frame: PhotoFrame, side: Float, middle: Offset) {
    val width = frame.width * side
    val height = frame.height * side
    drawImage(
        image = image,
        dstOffset = IntOffset((middle.x + frame.x * side - width / 2f).roundToInt(), (middle.y + frame.y * side - height / 2f).roundToInt()),
        dstSize = IntSize(width.roundToInt(), height.roundToInt()),
        filterQuality = FilterQuality.Medium,
    )
}

/**
 * Framing the photo just picked, inside the profile card. [onSend] gives the picture to send and says whether it went:
 * when it did not, the frame stays as it was.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun PhotoCrop(
    banner: Boolean,
    uri: Uri,
    name: String,
    words: ProfileWords,
    cancel: String,
    onSend: (ByteArray, (Boolean) -> Unit) -> Unit,
    onOther: () -> Unit,
    onClose: () -> Unit,
) {
    val p = LocalRooftopPalette.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var photo by remember(uri) { mutableStateOf<Bitmap?>(null) }
    var frame by remember(uri) { mutableStateOf(PhotoFrame(1, 1)) }
    var trouble by remember(uri) { mutableStateOf<String?>(null) }
    var sending by remember(uri) { mutableStateOf(false) }
    val image = remember(photo) { photo?.asImageBitmap() }

    LaunchedEffect(uri) {
        val read = readPhoto(context, uri)
        if (read == null) trouble = words.notRead else {
            frame = PhotoFrame(read.width, read.height, banner = banner)
            photo = read
        }
    }

    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Column {
            Text(if (banner) words.cropBanner else words.cropTitle, color = p.t1, fontSize = 15.sp, fontWeight = FontWeight.Bold)
            Text(words.cropHint, color = p.t3, fontSize = 12.sp)
        }
        Box(modifier = Modifier.fillMaxWidth().height(260.dp).clip(RoundedCornerShape(14.dp)).background(p.s0), contentAlignment = Alignment.Center) {
            if (image != null) {
                Canvas(
                    modifier = Modifier
                        .fillMaxSize()
                        .semantics { contentDescription = if (banner) words.cropBanner else words.cropTitle }
                        .pointerInput(image) {
                            detectTransformGestures { _, pan, zoom, _ ->
                                if (sending) return@detectTransformGestures
                                val side = minOf(size.width, size.height) * FRAME_PART
                                frame = frame.moved(pan.x / side, pan.y / side).let { if (zoom == 1f) it else it.zoomedTo(it.zoom * zoom) }
                            }
                        },
                ) {
                    val side = size.minDimension * FRAME_PART
                    val ring = Path().apply {
                        if (banner) addRect(Area(center.x - side / 2, center.y - side / 6, center.x + side / 2, center.y + side / 6))
                        else addOval(Area(center, side / 2f))
                    }
                    drawPhoto(image, frame, side, center)
                    clipPath(ring, ClipOp.Difference) { drawRect(Color.Black.copy(alpha = 0.6f)) }
                    drawPath(ring, Color.White, style = Stroke(2.dp.toPx()))
                }
            } else if (trouble == null) {
                CircularProgressIndicator(color = p.accent)
            }
        }

        if (image != null) {
            if (!banner) Row(verticalAlignment = Alignment.CenterVertically) {
                Canvas(modifier = Modifier.size(44.dp).clip(CircleShape)) { drawPhoto(image, frame, size.minDimension, center) }
                Spacer(Modifier.width(10.dp))
                Column(modifier = Modifier.weight(1f)) {
                    Text(name, color = p.t1, fontSize = 14.sp, fontWeight = FontWeight.Bold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Text(words.preview, color = p.t3, fontSize = 12.sp)
                }
            }
            Row(verticalAlignment = Alignment.CenterVertically) {
                IconButton(onClick = { frame = frame.zoomedTo(frame.zoom - 0.25f) }, enabled = !sending) {
                    Icon(Icons.Rounded.Remove, contentDescription = words.zoomOut, tint = p.t2)
                }
                Slider(
                    value = frame.zoom,
                    onValueChange = { frame = frame.zoomedTo(it) },
                    valueRange = 1f..PhotoFrame.MAX_ZOOM,
                    enabled = !sending,
                    colors = SliderDefaults.colors(thumbColor = p.accent, activeTrackColor = p.accent, inactiveTrackColor = p.s3),
                    modifier = Modifier.weight(1f).semantics { contentDescription = words.zoomIn },
                )
                IconButton(onClick = { frame = frame.zoomedTo(frame.zoom + 0.25f) }, enabled = !sending) {
                    Icon(Icons.Rounded.Add, contentDescription = words.zoomIn, tint = p.t2)
                }
                CardLink(words.recenter) { if (!sending) frame = frame.recentred() }
            }
        }

        trouble?.let { Trouble(it) }

        FlowRow(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            CardButton(words.otherImage, enabled = !sending, onClick = onOther)
            Spacer(Modifier.weight(1f))
            CardButton(cancel, enabled = !sending, onClick = onClose)
            photo?.let { held ->
                CardButton(words.apply, main = true, busy = sending) {
                    sending = true
                    trouble = null
                    scope.launch {
                        onSend(framedJpeg(held, frame)) { sent ->
                            sending = false
                            if (sent) onClose() else trouble = words.notSent
                        }
                    }
                }
            }
        }
    }
}
