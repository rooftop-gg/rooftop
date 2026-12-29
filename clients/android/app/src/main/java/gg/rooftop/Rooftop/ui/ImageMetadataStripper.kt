package gg.rooftop.Rooftop.ui

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import java.io.ByteArrayOutputStream
import kotlin.math.max
import kotlin.math.roundToInt

internal const val SMART_UPLOAD_MAX_DIM = 2560
private const val SMART_UPLOAD_MAX_EXTREME_PIXELS = 2560.0 * 2560.0
private const val SMART_UPLOAD_MAX_EXTREME_EDGE = 8192
internal const val SMART_UPLOAD_THRESHOLD_BYTES = 600_000
private const val SMART_UPLOAD_JPEG_QUALITY = 85

/**
 * Aspect-safe target dimensions matching Desktop/Web/iOS:
 * - Standard aspect ratios (<= 3:1) cap longest edge at 2560 px.
 * - Ultra-tall/wide screenshots (> 3:1) bound pixel area to 2560*2560 and max edge to 8192 px.
 */
internal fun computeSmartTargetDims(width: Int, height: Int): Pair<Int, Int> {
    if (width <= 0 || height <= 0) return width to height
    val long = max(width, height)
    val short = minOf(width, height)
    if (long <= SMART_UPLOAD_MAX_DIM) return width to height
    val ratio = long.toDouble() / short.toDouble()
    val scale = if (ratio > 3.0) {
        val areaScale = kotlin.math.sqrt(SMART_UPLOAD_MAX_EXTREME_PIXELS / (width.toDouble() * height.toDouble()))
        val edgeScale = SMART_UPLOAD_MAX_EXTREME_EDGE.toDouble() / long.toDouble()
        minOf(areaScale, edgeScale, 1.0)
    } else {
        SMART_UPLOAD_MAX_DIM.toDouble() / long.toDouble()
    }
    if (scale >= 0.999) return width to height
    val tw = (width.toDouble() * scale).roundToInt().coerceAtLeast(1)
    val th = (height.toDouble() * scale).roundToInt().coerceAtLeast(1)
    return tw to th
}

internal fun jpegExifOrientation(bytes: ByteArray): Int {
    if (bytes.size < 4 || (bytes[0].toInt() and 0xFF) != 0xFF || (bytes[1].toInt() and 0xFF) != 0xD8) return 1
    var i = 2
    while (i + 3 < bytes.size) {
        if ((bytes[i].toInt() and 0xFF) != 0xFF) break
        while (i < bytes.size && (bytes[i].toInt() and 0xFF) == 0xFF) i++
        if (i >= bytes.size) break
        val marker = bytes[i].toInt() and 0xFF
        i++
        if (marker == 0xDA || marker == 0xD9) break
        if (marker == 0x01 || marker in 0xD0..0xD8) continue
        if (i + 1 >= bytes.size) break
        val segLen = ((bytes[i].toInt() and 0xFF) shl 8) or (bytes[i + 1].toInt() and 0xFF)
        if (segLen < 2 || i + segLen > bytes.size) break
        if (marker == 0xE1) {
            readExifOrientation(bytes, i + 2, segLen - 2)?.let { return it }
        }
        i += segLen
    }
    return 1
}

/** True when a WebP file carries multi-frame animation (`VP8X` animation bit `0x02` or `ANIM`/`ANMF`). */
internal fun isAnimatedWebpBytes(bytes: ByteArray): Boolean {
    if (bytes.size < 12) return false
    if (String(bytes, 0, 4, Charsets.US_ASCII) != "RIFF" ||
        String(bytes, 8, 4, Charsets.US_ASCII) != "WEBP"
    ) return false
    var pos = 12
    while (pos + 8 <= bytes.size) {
        val fourCC = String(bytes, pos, 4, Charsets.US_ASCII)
        val sizeLong = (bytes[pos + 4].toInt() and 0xFF).toLong() or
            ((bytes[pos + 5].toInt() and 0xFF).toLong() shl 8) or
            ((bytes[pos + 6].toInt() and 0xFF).toLong() shl 16) or
            ((bytes[pos + 7].toInt() and 0xFF).toLong() shl 24)
        val paddedLong = sizeLong + (sizeLong and 1L)
        if (pos.toLong() + 8L + paddedLong > bytes.size.toLong()) break
        if (fourCC == "ANIM" || fourCC == "ANMF") return true
        if (fourCC == "VP8X" && sizeLong >= 1L && (bytes[pos + 8].toInt() and 0x02) != 0) return true
        pos += (8L + paddedLong).toInt()
    }
    return false
}

/** True when a PNG file is an APNG (`acTL` animation control chunk before `IDAT`). */
internal fun isAnimatedPngBytes(bytes: ByteArray): Boolean {
    if (bytes.size < 8) return false
    if ((bytes[0].toInt() and 0xFF) != 0x89 || bytes[1] != 0x50.toByte() ||
        bytes[2] != 0x4E.toByte() || bytes[3] != 0x47.toByte()
    ) return false
    var pos = 8
    while (pos + 12 <= bytes.size) {
        val len = ((bytes[pos].toInt() and 0xFF) shl 24) or
            ((bytes[pos + 1].toInt() and 0xFF) shl 16) or
            ((bytes[pos + 2].toInt() and 0xFF) shl 8) or
            (bytes[pos + 3].toInt() and 0xFF)
        if (len < 0 || pos + 12L + len > bytes.size) break
        val type = String(bytes, pos + 4, 4, Charsets.US_ASCII)
        if (type == "acTL") return true
        if (type == "IDAT" || type == "IEND") break
        pos += 12 + len
    }
    return false
}

private fun replaceUploadExt(fileName: String, ext: String): String {
    val clean = fileName.trim().ifEmpty { "image" }
    val dot = clean.lastIndexOf('.')
    return if (dot > 0) "${clean.substring(0, dot)}.$ext" else "$clean.$ext"
}

private fun bitmapHasMeaningfulAlpha(bmp: Bitmap): Boolean {
    if (!bmp.hasAlpha()) return false
    val w = bmp.width
    val h = bmp.height
    if (w <= 0 || h <= 0) return false
    val row = IntArray(w)
    for (y in 0 until h) {
        bmp.getPixels(row, 0, w, 0, y, w, 1)
        for (px in row) {
            if (((px ushr 24) and 0xFF) < 250) return true
        }
    }
    return false
}

/**
 * Smart upload image preparation matching Desktop/Web/iOS:
 * - Animated GIF, animated WebP, and APNG keep their animation untouched (metadata stripped).
 * - Static images within target dimensions and `<= 600,000 B` keep their lossless/native metadata-stripped bytes.
 * - Oversized/heavy static images are downscaled upright (protecting extreme-aspect scrolling screenshots)
 *   and compressed (JPEG 85 when opaque; PNG preserving alpha when transparent), never bloating unresized uploads
 *   and safely falling back on `OutOfMemoryError`.
 */
internal fun smartCompressImageForUpload(
    rawBytes: ByteArray,
    fileName: String,
    mime: String,
): Triple<ByteArray, String, String> {
    val clean = stripImageMetadataBytes(rawBytes, mime)
    val lower = mime.trim().lowercase()
    val isGif = lower == "image/gif" || (clean.size >= 4 && String(clean, 0, 4, Charsets.US_ASCII) == "GIF8")
    if (isGif || isAnimatedWebpBytes(clean) || isAnimatedPngBytes(clean)) {
        return Triple(clean, fileName, mime)
    }

    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(clean, 0, clean.size, bounds)
    val srcW = bounds.outWidth
    val srcH = bounds.outHeight
    if (srcW <= 0 || srcH <= 0) return Triple(clean, fileName, mime)

    val orient = jpegExifOrientation(rawBytes)
    val (dispW, dispH) = if (orient in 5..8) srcH to srcW else srcW to srcH
    val (targetW, targetH) = computeSmartTargetDims(dispW, dispH)
    val needsResize = targetW != dispW || targetH != dispH
    val heavy = clean.size > SMART_UPLOAD_THRESHOLD_BYTES
    if (!needsResize && !heavy) return Triple(clean, fileName, mime)

    var decoded: Bitmap? = null
    var oriented: Bitmap? = null
    var work: Bitmap? = null
    return try {
        val longest = max(srcW, srcH)
        val maxTarget = max(targetW, targetH).coerceAtLeast(1)
        val decodeOpts = BitmapFactory.Options()
        var sample = 1
        while (longest / (sample * 2) >= maxTarget) {
            sample *= 2
        }
        decodeOpts.inSampleSize = sample
        decoded = BitmapFactory.decodeByteArray(clean, 0, clean.size, decodeOpts)
            ?: return Triple(clean, fileName, mime)

        oriented = if (orient in 2..8) {
            val m = Matrix()
            when (orient) {
                2 -> m.setScale(-1f, 1f)
                3 -> m.setRotate(180f)
                4 -> { m.setRotate(180f); m.postScale(-1f, 1f) }
                5 -> { m.setRotate(90f); m.postScale(-1f, 1f) }
                6 -> m.setRotate(90f)
                7 -> { m.setRotate(270f); m.postScale(-1f, 1f) }
                8 -> m.setRotate(270f)
            }
            Bitmap.createBitmap(decoded, 0, 0, decoded.width, decoded.height, m, true).also {
                if (it !== decoded) { decoded.recycle(); decoded = null }
            }
        } else {
            decoded.also { decoded = null }
        }

        val cur = oriented!!
        val (fitW, fitH) = computeSmartTargetDims(cur.width, cur.height)
        work = if (fitW != cur.width || fitH != cur.height) {
            Bitmap.createScaledBitmap(cur, fitW, fitH, true).also {
                if (it !== cur) { cur.recycle(); oriented = null }
            }
        } else {
            cur.also { oriented = null }
        }

        val finalBmp = work!!
        val hasAlpha = lower != "image/jpeg" && lower != "image/jpg" && bitmapHasMeaningfulAlpha(finalBmp)
        val out = ByteArrayOutputStream()
        if (hasAlpha) {
            finalBmp.compress(Bitmap.CompressFormat.PNG, 100, out)
            val pngBytes = out.toByteArray()
            if (!needsResize && pngBytes.size >= clean.size) {
                Triple(clean, fileName, mime)
            } else {
                Triple(pngBytes, replaceUploadExt(fileName, "png"), "image/png")
            }
        } else {
            finalBmp.compress(Bitmap.CompressFormat.JPEG, SMART_UPLOAD_JPEG_QUALITY, out)
            val jpegBytes = out.toByteArray()
            if (!needsResize && jpegBytes.size >= clean.size) {
                Triple(clean, fileName, mime)
            } else {
                Triple(jpegBytes, replaceUploadExt(fileName, "jpg"), "image/jpeg")
            }
        }
    } catch (_: OutOfMemoryError) {
        Triple(clean, fileName, mime)
    } finally {
        work?.recycle()
        oriented?.recycle()
        decoded?.recycle()
    }
}

private val SAFE_PNG_ANCILLARY = setOf(
    "tRNS", "gAMA", "cHRM", "sRGB", "iCCP", "pHYs", "bKGD", "sBIT", "hIST",
    "acTL", "fcTL", "fdAT",
)

/**
 * Lossless binary image metadata stripper matching shared/image-meta.ts:
 * strips JPEG EXIF/GPS/XMP/IPTC/COM while preserving ICC_PROFILE and non-default orientation
 * (re-emitted as a minimal 36-byte orientation-only APP1 with zero GPS/camera/timestamp fields),
 * strips PNG metadata chunks (eXIf/tEXt/zTXt/iTXt/tIME), and strips WebP EXIF/XMP chunks.
 */
internal fun stripImageMetadataBytes(bytes: ByteArray, mime: String): ByteArray {
    val lower = mime.trim().lowercase()
    val genericMime = lower.isEmpty() || lower == "application/octet-stream" || lower == "image/*"
    if ((lower == "image/jpeg" || lower == "image/jpg" || genericMime) && bytes.size >= 4 &&
        (bytes[0].toInt() and 0xFF) == 0xFF && (bytes[1].toInt() and 0xFF) == 0xD8
    ) {
        return stripJpegMetadataBytes(bytes)
    }
    if ((lower == "image/png" || genericMime) && bytes.size >= 8 &&
        (bytes[0].toInt() and 0xFF) == 0x89 && bytes[1] == 0x50.toByte() &&
        bytes[2] == 0x4E.toByte() && bytes[3] == 0x47.toByte() &&
        bytes[4] == 0x0D.toByte() && bytes[5] == 0x0A.toByte() &&
        bytes[6] == 0x1A.toByte() && bytes[7] == 0x0A.toByte()
    ) {
        return stripPngMetadataBytes(bytes)
    }
    if ((lower == "image/webp" || genericMime) && bytes.size >= 12 &&
        String(bytes, 0, 4, Charsets.US_ASCII) == "RIFF" &&
        String(bytes, 8, 4, Charsets.US_ASCII) == "WEBP"
    ) {
        return stripWebpMetadataBytes(bytes)
    }
    return bytes
}

private fun readExifOrientation(bytes: ByteArray, start: Int, count: Int): Int? {
    if (count < 14) return null
    if (bytes[start] != 0x45.toByte() || bytes[start + 1] != 0x78.toByte() ||
        bytes[start + 2] != 0x69.toByte() || bytes[start + 3] != 0x66.toByte() ||
        bytes[start + 4] != 0x00.toByte() || bytes[start + 5] != 0x00.toByte()
    ) return null
    val tiff = start + 6
    val tiffLen = count - 6
    if (tiffLen < 8) return null
    val little = when {
        bytes[tiff] == 0x49.toByte() && bytes[tiff + 1] == 0x49.toByte() -> true
        bytes[tiff] == 0x4D.toByte() && bytes[tiff + 1] == 0x4D.toByte() -> false
        else -> return null
    }
    fun u16(off: Int): Int {
        val a = bytes[tiff + off].toInt() and 0xFF
        val b = bytes[tiff + off + 1].toInt() and 0xFF
        return if (little) (a or (b shl 8)) else ((a shl 8) or b)
    }
    fun u32(off: Int): Long {
        val a = (bytes[tiff + off].toInt() and 0xFF).toLong()
        val b = (bytes[tiff + off + 1].toInt() and 0xFF).toLong()
        val c = (bytes[tiff + off + 2].toInt() and 0xFF).toLong()
        val d = (bytes[tiff + off + 3].toInt() and 0xFF).toLong()
        return if (little) (a or (b shl 8) or (c shl 16) or (d shl 24))
        else ((a shl 24) or (b shl 16) or (c shl 8) or d)
    }
    if (u16(2) != 0x002A) return null
    val ifd0Long = u32(4)
    if (ifd0Long < 8L || ifd0Long + 2L > tiffLen.toLong()) return null
    val ifd0 = ifd0Long.toInt()
    val entries = u16(ifd0)
    for (idx in 0 until entries) {
        val entryLong = ifd0Long + 2L + idx.toLong() * 12L
        if (entryLong + 12L > tiffLen.toLong()) break
        val entry = entryLong.toInt()
        if (u16(entry) == 0x0112) {
            if (u16(entry + 2) == 3 && u32(entry + 4) >= 1L) {
                val value = u16(entry + 8)
                return if (value in 1..8) value else null
            }
            return null
        }
    }
    return null
}

private fun orientationApp1(orientation: Int): ByteArray = byteArrayOf(
    0xFF.toByte(), 0xE1.toByte(), 0x00, 0x22,
    0x45, 0x78, 0x69, 0x66, 0x00, 0x00,
    0x4D, 0x4D, 0x00, 0x2A, 0x00, 0x00, 0x00, 0x08,
    0x00, 0x01,
    0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, (orientation and 0xFF).toByte(), 0x00, 0x00,
    0x00, 0x00, 0x00, 0x00,
)

private fun stripJpegMetadataBytes(bytes: ByteArray): ByteArray {
    val segments = ArrayList<ByteArray>()
    var orientation: Int? = null
    var strippedAny = false
    var i = 2
    while (i + 1 < bytes.size) {
        if ((bytes[i].toInt() and 0xFF) != 0xFF) return bytes
        while (i < bytes.size && (bytes[i].toInt() and 0xFF) == 0xFF) i++
        if (i >= bytes.size) return bytes
        val marker = bytes[i].toInt() and 0xFF
        i++
        if (marker == 0x01 || marker in 0xD0..0xD9) {
            segments.add(byteArrayOf(0xFF.toByte(), marker.toByte()))
            if (marker == 0xD9) break
            continue
        }
        if (marker == 0xDA) {
            if (!strippedAny) return bytes
            val out = ByteArrayOutputStream(bytes.size)
            out.write(0xFF); out.write(0xD8)
            val o = orientation
            if (o != null && o in 2..8) out.write(orientationApp1(o))
            for (seg in segments) out.write(seg)
            out.write(0xFF); out.write(marker)
            out.write(bytes, i, bytes.size - i)
            return out.toByteArray()
        }
        if (i + 1 >= bytes.size) return bytes
        val segLen = ((bytes[i].toInt() and 0xFF) shl 8) or (bytes[i + 1].toInt() and 0xFF)
        if (segLen < 2 || i + segLen > bytes.size) return bytes
        val payloadStart = i + 2
        val payloadLen = segLen - 2
        fun keep() {
            val seg = ByteArray(segLen + 2)
            seg[0] = 0xFF.toByte(); seg[1] = marker.toByte()
            System.arraycopy(bytes, i, seg, 2, segLen)
            segments.add(seg)
        }
        when {
            marker == 0xE1 -> {
                if (orientation == null) orientation = readExifOrientation(bytes, payloadStart, payloadLen)
                strippedAny = true
            }
            marker == 0xE2 -> {
                val isIcc = payloadLen >= 12 &&
                    String(bytes, payloadStart, 12, Charsets.US_ASCII) == "ICC_PROFILE\u0000"
                if (isIcc) keep() else strippedAny = true
            }
            marker == 0xE0 || marker == 0xEE -> keep()
            marker in 0xE3..0xEF || marker == 0xFE -> strippedAny = true
            else -> keep()
        }
        i += segLen
    }
    if (!strippedAny) return bytes
    val out = ByteArrayOutputStream(bytes.size)
    out.write(0xFF); out.write(0xD8)
    val o = orientation
    if (o != null && o in 2..8) out.write(orientationApp1(o))
    for (seg in segments) out.write(seg)
    return out.toByteArray()
}

private fun stripPngMetadataBytes(bytes: ByteArray): ByteArray {
    val out = ByteArrayOutputStream(bytes.size)
    out.write(bytes, 0, 8)
    var strippedAny = false
    var i = 8
    while (i + 12 <= bytes.size) {
        val len = ((bytes[i].toInt() and 0xFF) shl 24) or
            ((bytes[i + 1].toInt() and 0xFF) shl 16) or
            ((bytes[i + 2].toInt() and 0xFF) shl 8) or
            (bytes[i + 3].toInt() and 0xFF)
        if (len < 0 || i + 12L + len > bytes.size) return bytes
        val type = String(bytes, i + 4, 4, Charsets.US_ASCII)
        val total = 12 + len
        val isCritical = (bytes[i + 4].toInt() and 0x20) == 0
        if (isCritical || type in SAFE_PNG_ANCILLARY) {
            out.write(bytes, i, total)
        } else {
            strippedAny = true
        }
        i += total
        if (type == "IEND") break
    }
    return if (strippedAny) out.toByteArray() else bytes
}

private fun stripWebpMetadataBytes(bytes: ByteArray): ByteArray {
    if (bytes.size < 12) return bytes
    if (String(bytes, 0, 4, Charsets.US_ASCII) != "RIFF" ||
        String(bytes, 8, 4, Charsets.US_ASCII) != "WEBP"
    ) return bytes

    val body = ByteArrayOutputStream(bytes.size)
    var pos = 12
    var strippedAny = false
    while (pos + 8 <= bytes.size) {
        val fourCC = String(bytes, pos, 4, Charsets.US_ASCII)
        val sizeLong = (bytes[pos + 4].toInt() and 0xFF).toLong() or
            ((bytes[pos + 5].toInt() and 0xFF).toLong() shl 8) or
            ((bytes[pos + 6].toInt() and 0xFF).toLong() shl 16) or
            ((bytes[pos + 7].toInt() and 0xFF).toLong() shl 24)
        val paddedLong = sizeLong + (sizeLong and 1L)
        if (pos.toLong() + 8L + paddedLong > bytes.size.toLong()) return bytes
        val chunkTotal = (8L + paddedLong).toInt()
        when {
            fourCC == "EXIF" || fourCC == "XMP " -> strippedAny = true
            fourCC == "VP8X" && sizeLong >= 10L -> {
                val copy = bytes.copyOfRange(pos, pos + chunkTotal)
                val flags = copy[8].toInt() and 0xFF
                if ((flags and 0x0C) != 0) {
                    copy[8] = (flags and 0x0C.inv()).toByte()
                    strippedAny = true
                }
                body.write(copy)
            }
            else -> body.write(bytes, pos, chunkTotal)
        }
        pos += chunkTotal
    }
    if (!strippedAny) return bytes
    val bodyBytes = body.toByteArray()
    val out = ByteArray(12 + bodyBytes.size)
    System.arraycopy(bytes, 0, out, 0, 12)
    System.arraycopy(bodyBytes, 0, out, 12, bodyBytes.size)
    val riffSize = out.size - 8
    out[4] = (riffSize and 0xFF).toByte()
    out[5] = ((riffSize ushr 8) and 0xFF).toByte()
    out[6] = ((riffSize ushr 16) and 0xFF).toByte()
    out[7] = ((riffSize ushr 24) and 0xFF).toByte()
    return out
}
