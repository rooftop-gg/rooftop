package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.ui.stripImageMetadataBytes
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayOutputStream

class ImageMetadataStripTest {
    @Test
    fun jpegStripsGpsAndCommentsWhilePreservingOrientationAndIcc() {
        val gpsSecret = "GPS_LAT_48_8566_IPHONE_17_PRO".toByteArray(Charsets.US_ASCII)
        val exifPayload = ByteArrayOutputStream().apply {
            write("Exif\u0000\u0000".toByteArray(Charsets.US_ASCII))
            // Big-endian TIFF header + 1 IFD0 entry (Orientation = 6) + trailing GPS secret
            write(byteArrayOf(0x4D, 0x4D, 0x00, 0x2A, 0x00, 0x00, 0x00, 0x08))
            write(byteArrayOf(0x00, 0x01))
            write(byteArrayOf(0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, 0x06, 0x00, 0x00))
            write(byteArrayOf(0x00, 0x00, 0x00, 0x00))
            write(gpsSecret)
        }.toByteArray()

        val iccPayload = "ICC_PROFILE\u0000P3".toByteArray(Charsets.US_ASCII)
        val comPayload = "SECRET_COMMENT".toByteArray(Charsets.US_ASCII)
        val sosData = byteArrayOf(0x11, 0x22, 0x33, 0xFF.toByte(), 0xD9.toByte())

        fun seg(marker: Int, payload: ByteArray): ByteArray {
            val len = payload.size + 2
            return ByteArrayOutputStream().apply {
                write(0xFF); write(marker)
                write((len shr 8) and 0xFF); write(len and 0xFF)
                write(payload)
            }.toByteArray()
        }

        val jpeg = ByteArrayOutputStream().apply {
            write(0xFF); write(0xD8)
            write(seg(0xE1, exifPayload))
            write(seg(0xE2, iccPayload))
            write(seg(0xFE, comPayload))
            write(0xFF); write(0xDA)
            write(sosData)
        }.toByteArray()

        val cleaned = stripImageMetadataBytes(jpeg, "image/jpeg")
        val asText = String(cleaned, Charsets.ISO_8859_1)
        assertFalse("GPS/camera metadata must be stripped", asText.contains("GPS_LAT_48_8566"))
        assertFalse("JPEG COM comments must be stripped", asText.contains("SECRET_COMMENT"))
        assertTrue("ICC color profile must be preserved", asText.contains("ICC_PROFILE"))
        // Orientation=6 minimal 36-byte APP1 must be present right after SOI
        assertEquals(0xFF, cleaned[0].toInt() and 0xFF)
        assertEquals(0xD8, cleaned[1].toInt() and 0xFF)
        assertEquals(0xFF, cleaned[2].toInt() and 0xFF)
        assertEquals(0xE1, cleaned[3].toInt() and 0xFF)
        assertEquals(6, cleaned[31].toInt() and 0xFF)
        assertTrue("SOS payload preserved", cleaned.size >= sosData.size)
        assertArrayEquals(sosData, cleaned.copyOfRange(cleaned.size - sosData.size, cleaned.size))
    }

    @Test
    fun jpegKeepsWhatDrawsThePictureAndLosesEveryOtherSegment() {
        fun seg(marker: Int, payload: ByteArray): ByteArray = ByteArrayOutputStream().apply {
            write(0xFF); write(marker)
            write(((payload.size + 2) shr 8) and 0xFF); write((payload.size + 2) and 0xFF)
            write(payload)
        }.toByteArray()
        val head = byteArrayOf(0xFF.toByte(), 0xD8.toByte())
        val picture = byteArrayOf(0xFF.toByte(), 0xDA.toByte(), 0x01, 0x02, 0xFF.toByte(), 0xD9.toByte())
        val jfif = seg(0xE0, "JFIF".toByteArray())
        val icc = seg(0xE2, "ICC_PROFILE\u0000colours".toByteArray())
        val adobe = seg(0xEE, "Adobe".toByteArray())
        val tables = seg(0xDB, byteArrayOf(1, 2, 3))
        val dirty = head + jfif + seg(0xE2, "MPF, a second picture".toByteArray()) + icc + seg(0xED, "IPTC".toByteArray()) +
            adobe + seg(0xE3, "x".toByteArray()) + seg(0xEF, "y".toByteArray()) + tables + seg(0xFE, "words".toByteArray()) + picture
        assertArrayEquals(head + jfif + icc + adobe + tables + picture, stripImageMetadataBytes(dirty, "image/jpeg"))
    }

    @Test
    fun pngStripsTextAndExifChunksWhileKeepingImageAndSrgb() {
        fun chunk(type: String, payload: ByteArray): ByteArray {
            val len = payload.size
            return ByteArrayOutputStream().apply {
                write((len shr 24) and 0xFF)
                write((len shr 16) and 0xFF)
                write((len shr 8) and 0xFF)
                write(len and 0xFF)
                write(type.toByteArray(Charsets.US_ASCII))
                write(payload)
                write(byteArrayOf(0, 0, 0, 0)) // dummy CRC
            }.toByteArray()
        }

        val png = ByteArrayOutputStream().apply {
            write(byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A))
            write(chunk("IHDR", ByteArray(13)))
            write(chunk("sRGB", byteArrayOf(0)))
            write(chunk("tEXt", "Author\u0000PrivateUser".toByteArray(Charsets.US_ASCII)))
            write(chunk("eXIf", "GPS_PRIVATE".toByteArray(Charsets.US_ASCII)))
            write(chunk("IDAT", byteArrayOf(1, 2, 3, 4)))
            write(chunk("IEND", ByteArray(0)))
        }.toByteArray()

        val cleaned = stripImageMetadataBytes(png, "image/png")
        val asText = String(cleaned, Charsets.ISO_8859_1)
        assertFalse("tEXt chunk must be stripped", asText.contains("PrivateUser"))
        assertFalse("eXIf chunk must be stripped", asText.contains("GPS_PRIVATE"))
        assertTrue("IHDR preserved", asText.contains("IHDR"))
        assertTrue("sRGB preserved", asText.contains("sRGB"))
        assertTrue("IDAT preserved", asText.contains("IDAT"))
        assertTrue("IEND preserved", asText.contains("IEND"))
    }

    @Test
    fun jpegMalformedIfd0MaxIntDoesNotCrashAndStillStripsMetadata() {
        val gpsSecret = "GPS_MALFORMED_OVERFLOW_SECRET".toByteArray(Charsets.US_ASCII)
        val exifPayload = ByteArrayOutputStream().apply {
            write("Exif\u0000\u0000".toByteArray(Charsets.US_ASCII))
            // Big-endian TIFF header with ifd0 = 0x7FFFFFFF (causes signed Int overflow on ifd0 + 2)
            write(byteArrayOf(0x4D, 0x4D, 0x00, 0x2A, 0x7F, 0xFF.toByte(), 0xFF.toByte(), 0xFF.toByte()))
            write(gpsSecret)
        }.toByteArray()
        val len = exifPayload.size + 2
        val jpeg = ByteArrayOutputStream().apply {
            write(0xFF); write(0xD8)
            write(0xFF); write(0xE1)
            write((len shr 8) and 0xFF); write(len and 0xFF)
            write(exifPayload)
            write(0xFF); write(0xDA)
            write(byteArrayOf(0x01, 0x02, 0xFF.toByte(), 0xD9.toByte()))
        }.toByteArray()

        val cleaned = stripImageMetadataBytes(jpeg, "image/jpeg")
        val asText = String(cleaned, Charsets.ISO_8859_1)
        assertFalse("GPS secret must be stripped even with malformed IFD0", asText.contains("GPS_MALFORMED_OVERFLOW_SECRET"))
    }

    @Test
    fun webpStripsExifAndXmpChunksAndClearsVp8xFlags() {
        fun u32le(v: Int): ByteArray = byteArrayOf(
            (v and 0xFF).toByte(),
            ((v ushr 8) and 0xFF).toByte(),
            ((v ushr 16) and 0xFF).toByte(),
            ((v ushr 24) and 0xFF).toByte(),
        )
        fun chunk(fourCC: String, payload: ByteArray): ByteArray = ByteArrayOutputStream().apply {
            write(fourCC.toByteArray(Charsets.US_ASCII))
            write(u32le(payload.size))
            write(payload)
            if ((payload.size and 1) == 1) write(0)
        }.toByteArray()

        val vp8xPayload = ByteArray(10).apply {
            this[0] = (0x04 or 0x08 or 0x10).toByte() // XMP + EXIF + Alpha flags
        }
        val body = ByteArrayOutputStream().apply {
            write(chunk("VP8X", vp8xPayload))
            write(chunk("VP8 ", byteArrayOf(0x30, 0x01, 0x00, 0x9D.toByte(), 0x01, 0x2A)))
            write(chunk("EXIF", "GPS_WEBP_EXIF_SECRET".toByteArray(Charsets.US_ASCII)))
            write(chunk("XMP ", "XMP_WEBP_SECRET".toByteArray(Charsets.US_ASCII)))
        }.toByteArray()

        val webp = ByteArrayOutputStream().apply {
            write("RIFF".toByteArray(Charsets.US_ASCII))
            write(u32le(4 + body.size))
            write("WEBP".toByteArray(Charsets.US_ASCII))
            write(body)
        }.toByteArray()

        val cleaned = stripImageMetadataBytes(webp, "image/webp")
        val asText = String(cleaned, Charsets.ISO_8859_1)
        assertFalse("WebP EXIF must be stripped", asText.contains("GPS_WEBP_EXIF_SECRET"))
        assertFalse("WebP XMP must be stripped", asText.contains("XMP_WEBP_SECRET"))
        assertTrue("WebP VP8 image data must remain", asText.contains("VP8 "))
        // VP8X flags byte at offset 12 (RIFF+size+WEBP) + 8 (chunk header) = 20
        val flags = cleaned[20].toInt() and 0xFF
        assertEquals(0x10, flags) // Alpha preserved, EXIF (0x08) & XMP (0x04) cleared
        val riffSize = (cleaned[4].toInt() and 0xFF) or
            ((cleaned[5].toInt() and 0xFF) shl 8) or
            ((cleaned[6].toInt() and 0xFF) shl 16) or
            ((cleaned[7].toInt() and 0xFF) shl 24)
        assertEquals(cleaned.size - 8, riffSize)
    }

    @Test
    fun genericOctetStreamMimeStillStripsJpegMetadataByMagicBytes() {
        val secret = "OCTET_STREAM_GPS_SECRET".toByteArray(Charsets.US_ASCII)
        val len = secret.size + 2
        val jpeg = ByteArrayOutputStream().apply {
            write(0xFF); write(0xD8)
            write(0xFF); write(0xFE)
            write((len shr 8) and 0xFF); write(len and 0xFF)
            write(secret)
            write(0xFF); write(0xDA)
            write(byteArrayOf(0x01, 0xFF.toByte(), 0xD9.toByte()))
        }.toByteArray()

        val cleaned = stripImageMetadataBytes(jpeg, "application/octet-stream")
        assertFalse(
            "application/octet-stream JPEG must still have metadata stripped via magic bytes",
            String(cleaned, Charsets.ISO_8859_1).contains("OCTET_STREAM_GPS_SECRET"),
        )
    }

    @Test
    fun pngWithoutItsEndOrWithBytesAfterItStillLosesItsMetadata() {
        fun chunk(type: String, payload: ByteArray): ByteArray = ByteArrayOutputStream().apply {
            val len = payload.size
            write((len shr 24) and 0xFF); write((len shr 16) and 0xFF)
            write((len shr 8) and 0xFF); write(len and 0xFF)
            write(type.toByteArray(Charsets.US_ASCII))
            write(payload)
            write(byteArrayOf(0, 0, 0, 0))
        }.toByteArray()

        val truncatedPng = ByteArrayOutputStream().apply {
            write(byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A))
            write(chunk("IHDR", ByteArray(13)))
            write(chunk("tEXt", "Key\u0000GPS_PNG_SECRET".toByteArray(Charsets.US_ASCII)))
            write(chunk("IDAT", byteArrayOf(1, 2, 3)))
            // Missing IEND chunk
        }.toByteArray()

        val cleaned = stripImageMetadataBytes(truncatedPng, "image/png")
        assertFalse(String(cleaned, Charsets.ISO_8859_1).contains("GPS_PNG_SECRET"))

        val leftover = "CROPPED_IMAGE_LEFTOVER".toByteArray(Charsets.US_ASCII)
        val withLeftover = String(
            stripImageMetadataBytes(truncatedPng + chunk("IEND", ByteArray(0)) + leftover, "image/png"),
            Charsets.ISO_8859_1,
        )
        assertTrue(withLeftover.contains("IEND"))
        assertFalse(withLeftover.contains("GPS_PNG_SECRET"))
        assertFalse(withLeftover.contains("CROPPED_IMAGE_LEFTOVER"))
    }

    @Test
    fun whatTheBytesAreDecidesAndNotTheAnnouncedType() {
        val place = "PLACE_48_85N"
        val secret = place.toByteArray(Charsets.US_ASCII)
        fun chunk(type: String, payload: ByteArray): ByteArray = ByteArrayOutputStream().apply {
            write(byteArrayOf(0, 0, 0, payload.size.toByte()))
            write(type.toByteArray(Charsets.US_ASCII)); write(payload); write(ByteArray(4))
        }.toByteArray()
        fun riff(type: String, payload: ByteArray): ByteArray =
            type.toByteArray(Charsets.US_ASCII) + byteArrayOf(payload.size.toByte(), 0, 0, 0) + payload
        val jpegEnd = byteArrayOf(0xFF.toByte(), 0xDA.toByte(), 1, 0xFF.toByte(), 0xD9.toByte())
        val jpegStart = byteArrayOf(0xFF.toByte(), 0xD8.toByte())
        val pngHead = byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A) + chunk("IHDR", ByteArray(13))
        val pngEnd = chunk("IDAT", byteArrayOf(1, 2, 3)) + chunk("IEND", ByteArray(0))
        val webpBody = "WEBP".toByteArray(Charsets.US_ASCII) + riff("VP8 ", ByteArray(4)) + riff("EXIF", secret)
        val pictures = mapOf(
            "JPEG" to jpegStart + byteArrayOf(0xFF.toByte(), 0xE1.toByte(), 0, (secret.size + 2).toByte()) + secret + jpegEnd,
            "PNG" to pngHead + chunk("tEXt", secret) + pngEnd,
            "WebP" to "RIFF".toByteArray(Charsets.US_ASCII) + byteArrayOf(webpBody.size.toByte(), 0, 0, 0) + webpBody,
        )
        val announced = listOf(
            "image/jpeg", "image/jpg", "image/png", "image/webp", "image/gif", "image/heic",
            "IMAGE/PNG", "image/png; charset=binary", "video/mp4", "image/*", "",
        )
        for ((kind, bytes) in pictures) {
            assertTrue("$kind holds the place before", String(bytes, Charsets.ISO_8859_1).contains(place))
            val honest = stripImageMetadataBytes(bytes, "")
            for (mime in announced) {
                val cleaned = stripImageMetadataBytes(bytes, mime)
                assertFalse("$kind announced as '$mime' keeps its place", String(cleaned, Charsets.ISO_8859_1).contains(place))
                assertArrayEquals("$kind announced as '$mime'", honest, cleaned)
            }
        }
        // Not a picture, whatever it is called, or too short to tell: left as it is.
        val others = listOf(ByteArray(0), jpegStart, "RIFF".toByteArray(), secret, "GIF89a$place".toByteArray())
        for (bytes in others) for (mime in announced) assertArrayEquals(bytes, stripImageMetadataBytes(bytes, mime))
    }

    private fun assertEquals(expected: Int, actual: Int) {
        org.junit.Assert.assertEquals(expected, actual)
    }
}
