package gg.rooftop.Rooftop.core.media

import java.io.File
import java.util.UUID

internal const val CAMERA_CAPTURES_DIR = "camera-captures"
internal const val CAMERA_CAPTURE_TTL_MS = 60L * 60L * 1000L
internal const val CAMERA_CAPTURE_MAX_FILES = 16

internal fun cameraFileProviderAuthority(packageName: String): String = "$packageName.fileprovider"

/**
 * Creates a temporary JPEG destination inside cacheDir/camera-captures/ for ActivityResultContracts.TakePicture,
 * pruning expired (> 1 h) and excess (> 16) captures so cached photos stay strictly bounded on disk.
 */
internal fun createCameraCaptureFile(cacheDir: File, nowMs: Long = System.currentTimeMillis()): File {
    val dir = File(cacheDir, CAMERA_CAPTURES_DIR).apply { mkdirs() }
    pruneCameraCaptures(dir, nowMs)
    val suffix = UUID.randomUUID().toString().substring(0, 8)
    val file = File(dir, "rooftop-camera-$nowMs-$suffix.jpg")
    if (!file.exists()) file.createNewFile()
    file.setLastModified(nowMs)
    return file
}

internal fun pruneCameraCaptures(dir: File, nowMs: Long = System.currentTimeMillis()) {
    val files = dir.listFiles()?.filter { it.isFile } ?: return
    val kept = mutableListOf<File>()
    for (file in files) {
        if (nowMs - file.lastModified() > CAMERA_CAPTURE_TTL_MS) {
            file.delete()
        } else {
            kept.add(file)
        }
    }
    // Leave room for the new capture about to be created (at most CAMERA_CAPTURE_MAX_FILES total).
    val excess = kept.size - (CAMERA_CAPTURE_MAX_FILES - 1)
    if (excess > 0) {
        kept.sortedBy { it.lastModified() }.take(excess).forEach { it.delete() }
    }
}

internal fun cleanupCameraCapture(path: String?) {
    if (path.isNullOrBlank()) return
    runCatching { File(path).delete() }
}
