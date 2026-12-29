package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.core.media.CAMERA_CAPTURES_DIR
import gg.rooftop.Rooftop.core.media.CAMERA_CAPTURE_MAX_FILES
import gg.rooftop.Rooftop.core.media.CAMERA_CAPTURE_TTL_MS
import gg.rooftop.Rooftop.core.media.cameraFileProviderAuthority
import gg.rooftop.Rooftop.core.media.cleanupCameraCapture
import gg.rooftop.Rooftop.core.media.createCameraCaptureFile
import gg.rooftop.Rooftop.ui.i18n.stringsFor
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.nio.file.Files

class CameraCaptureTest {

    private fun findMainDir(): File {
        val candidates = listOf(File("src/main"), File("app/src/main"), File("clients/android/app/src/main"))
        return candidates.firstOrNull { it.isDirectory }
            ?: throw AssertionError("Could not locate android/app/src/main")
    }

    @Test
    fun createCameraCaptureFileCreatesBoundedJpegAndPrunesStaleCaptures() {
        val tmpCache = Files.createTempDirectory("rooftop-camera-test").toFile()
        try {
            val baseNow = 1_800_000_000_000L
            val dir = File(tmpCache, CAMERA_CAPTURES_DIR).apply { mkdirs() }

            val stale = File(dir, "rooftop-camera-stale.jpg").apply {
                writeBytes(byteArrayOf(1, 2, 3))
                setLastModified(baseNow - CAMERA_CAPTURE_TTL_MS - 1_000L)
            }
            for (i in 1..20) {
                File(dir, "rooftop-camera-recent-$i.jpg").apply {
                    writeBytes(byteArrayOf(i.toByte()))
                    setLastModified(baseNow - (25 - i) * 1_000L)
                }
            }

            val created = createCameraCaptureFile(tmpCache, nowMs = baseNow)
            assertTrue(created.exists())
            assertTrue(created.name.endsWith(".jpg"))
            assertEquals(CAMERA_CAPTURES_DIR, created.parentFile?.name)
            assertFalse("Expired capture (> 1 h) must be pruned", stale.exists())

            val remaining = dir.listFiles()?.filter { it.isFile }.orEmpty()
            assertTrue(
                "Capture cache must stay bounded to <= $CAMERA_CAPTURE_MAX_FILES files (was ${remaining.size})",
                remaining.size <= CAMERA_CAPTURE_MAX_FILES,
            )

            cleanupCameraCapture(created.absolutePath)
            assertFalse("Cancelled capture file must be deleted cleanly", created.exists())
        } finally {
            tmpCache.deleteRecursively()
        }
    }

    @Test
    fun manifestDeclaresScopedNonExportedFileProviderAndChatMenuWiresTakePicture() {
        val main = findMainDir()
        val manifest = File(main, "AndroidManifest.xml").readText()
        assertTrue(
            "AndroidManifest.xml must declare androidx.core.content.FileProvider",
            manifest.contains("androidx.core.content.FileProvider"),
        )
        assertTrue(
            "FileProvider authority must use applicationId.fileprovider",
            manifest.contains("android:authorities=\"\${applicationId}.fileprovider\""),
        )
        assertTrue(
            "FileProvider must stay non-exported",
            manifest.contains("android:exported=\"false\""),
        )

        val pathsXml = File(main, "res/xml/file_paths.xml").readText()
        assertTrue("file_paths.xml must scope to camera-captures/", pathsXml.contains("path=\"camera-captures/\""))
        assertFalse("file_paths.xml must never expose files-path (private app storage)", pathsXml.contains("<files-path"))
        assertFalse("file_paths.xml must never expose root-path", pathsXml.contains("<root-path"))

        assertEquals("gg.rooftop.Rooftop.fileprovider", cameraFileProviderAuthority("gg.rooftop.Rooftop"))

        val chatSrc = File(main, "java/gg/rooftop/Rooftop/ui/screens/ChatScreens.kt").readText()
        assertTrue("ChatScreens must wire ActivityResultContracts.TakePicture", chatSrc.contains("ActivityResultContracts.TakePicture()"))
        assertTrue("ChatScreens attach sheet must expose strings.takePhoto", chatSrc.contains("strings.takePhoto"))
    }

    @Test
    fun allSupportedLocalesTranslateCameraStrings() {
        val locales = listOf("fr", "en", "es", "es-419", "de", "pt-br", "pt-pt", "ja", "zh-cn", "zh-tw", "ar")
        for (lang in locales) {
            val s = stringsFor(lang)
            assertTrue("takePhoto missing for $lang", s.takePhoto.isNotBlank())
            assertTrue("cameraUnavailable missing for $lang", s.cameraUnavailable.isNotBlank())
            assertTrue("cameraPermissionDenied missing for $lang", s.cameraPermissionDenied.isNotBlank())
        }
    }
}
