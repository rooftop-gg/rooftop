package gg.rooftop.Rooftop

import android.app.Application
import android.os.Build
import coil.ImageLoader
import coil.ImageLoaderFactory
import coil.decode.GifDecoder
import coil.decode.ImageDecoderDecoder
import coil.disk.DiskCache
import coil.memory.MemoryCache
import gg.rooftop.Rooftop.core.net.AndroidErrorReporter
import gg.rooftop.Rooftop.ui.components.IMAGE_DISK_CACHE_MAX_BYTES
import gg.rooftop.Rooftop.ui.viewer.ViewerFiles

/**
 * Application entry point for Rooftop Android Native.
 * Installs the global uncaught crash handler, flushes previous-session crashes to Zenhook,
 * and provides a single bounded Coil ImageLoader (memory + 50 MB disk cache + GIF/WebP decoder)
 * so multi-photo messages never allocate duplicate caches or stutter on re-open.
 */
class RooftopApplication : Application(), ImageLoaderFactory {
    override fun onCreate() {
        super.onCreate()
        AndroidErrorReporter.init(this)
        PushService.ensureChannels(this)
        Thread { ViewerFiles.sweep(cacheDir) }.start()
    }

    override fun newImageLoader(): ImageLoader {
        return ImageLoader.Builder(this)
            .memoryCache {
                MemoryCache.Builder(this)
                    .maxSizePercent(0.20)
                    .build()
            }
            .diskCache {
                DiskCache.Builder()
                    .directory(cacheDir.resolve("rooftop_image_cache"))
                    .maxSizeBytes(IMAGE_DISK_CACHE_MAX_BYTES)
                    .build()
            }
            .components {
                if (Build.VERSION.SDK_INT >= 28) add(ImageDecoderDecoder.Factory())
                else add(GifDecoder.Factory())
            }
            .crossfade(150)
            .build()
    }
}
