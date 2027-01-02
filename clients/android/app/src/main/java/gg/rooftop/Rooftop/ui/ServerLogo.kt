package gg.rooftop.Rooftop.ui

import android.content.ContentResolver
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Matrix
import android.graphics.Paint
import android.media.ExifInterface
import android.net.Uri
import java.io.ByteArrayOutputStream

internal const val LOGO_SIDE = 512

/** How a photo is to be turned and mirrored to stand as it was taken, from its EXIF orientation. */
internal fun uprightOf(orientation: Int): Pair<Float, Boolean> = when (orientation) {
    ExifInterface.ORIENTATION_FLIP_HORIZONTAL -> 0f to true
    ExifInterface.ORIENTATION_ROTATE_180 -> 180f to false
    ExifInterface.ORIENTATION_FLIP_VERTICAL -> 180f to true
    ExifInterface.ORIENTATION_TRANSPOSE -> 90f to true
    ExifInterface.ORIENTATION_ROTATE_90 -> 90f to false
    ExifInterface.ORIENTATION_TRANSVERSE -> 270f to true
    ExifInterface.ORIENTATION_ROTATE_270 -> 270f to false
    else -> 0f to false
}

/** The middle of a picture, as a square of [LOGO_SIDE], drawn anew: nothing of the original file goes with it. */
internal fun squareLogo(resolver: ContentResolver, uri: Uri): ByteArray? = centeredPicture(resolver, uri, LOGO_SIDE, LOGO_SIDE)

internal const val BANNER_WIDTH = 1600
internal const val BANNER_HEIGHT = 200

internal fun centeredPicture(resolver: ContentResolver, uri: Uri, width: Int, height: Int): ByteArray? = runCatching {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    resolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, bounds) }
    val short = minOf(bounds.outWidth, bounds.outHeight)
    if (short <= 0) return null
    var sample = 1
    while (short / (sample * 2) >= width || maxOf(bounds.outWidth, bounds.outHeight) / sample > 4096) sample *= 2
    val photo = resolver.openInputStream(uri)?.use {
        BitmapFactory.decodeStream(it, null, BitmapFactory.Options().apply { inSampleSize = sample })
    } ?: return null
    val orientation = runCatching {
        resolver.openInputStream(uri)?.use { ExifInterface(it).getAttributeInt(ExifInterface.TAG_ORIENTATION, 0) }
    }.getOrNull() ?: 0
    val (turn, mirror) = uprightOf(orientation)
    val square = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
    val sideways = turn == 90f || turn == 270f
    val scale = maxOf(width.toFloat() / (if (sideways) photo.height else photo.width),
        height.toFloat() / (if (sideways) photo.width else photo.height))
    val place = Matrix().apply {
        postTranslate(-photo.width / 2f, -photo.height / 2f)
        postScale(scale, scale)
        postRotate(turn)
        if (mirror) postScale(-1f, 1f)
        postTranslate(width / 2f, height / 2f)
    }
    Canvas(square).drawBitmap(photo, place, Paint(Paint.FILTER_BITMAP_FLAG))
    photo.recycle()
    val out = ByteArrayOutputStream()
    square.compress(Bitmap.CompressFormat.PNG, 100, out)
    square.recycle()
    out.toByteArray()
}.getOrNull()
