package gg.rooftop.Rooftop.voice

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioTrack
import android.os.Build
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import kotlin.concurrent.thread
import kotlin.math.PI
import kotlin.math.exp
import kotlin.math.max
import kotlin.math.roundToInt
import kotlin.math.sin

/**
 * Nostalgic 2005 MSN-style nudge/zumbido audio & haptic feedback for Android.
 * DSP math mirrors `src/runtime/sounds.ts` and `native/crates/rooftop-audio/src/sounds/mod.rs`.
 */
object WizzFeedback {
    private const val SAMPLE_RATE = 48_000
    private val cachedPcm: ShortArray by lazy { synthesizeMsnWizzPcm(SAMPLE_RATE) }

    internal fun synthesizeMsnWizzPcm(sampleRate: Int = SAMPLE_RATE): ShortArray {
        val sr = sampleRate.toDouble()
        val duration = 0.62
        val len = (sr * duration).roundToInt().coerceAtLeast(1)
        val dt = 1.0 / sr
        val tau = 2.0 * PI
        val raw = DoubleArray(len)
        var ph1 = 0.0
        var ph2 = 0.0

        for (i in 0 until len) {
            val t = i * dt
            val burstEnv = when {
                t < 0.24 -> (1.0 - exp(-t * 260.0)) * exp(-max(0.0, t - 0.14) * 26.0)
                t in 0.29..0.59 -> {
                    val u = t - 0.29
                    (1.0 - exp(-u * 260.0)) * exp(-max(0.0, u - 0.17) * 20.0)
                }
                else -> 0.0
            }
            val rattle = 0.52 + 0.48 * sin(tau * 28.0 * t)
            val baseHz = 188.0 - 44.0 * (t / duration) + 22.0 * sin(tau * 14.0 * t)
            ph1 += tau * baseHz * dt
            ph2 += tau * (baseHz * 2.02) * dt
            val body = 0.42 * sin(ph1) + 0.26 * sin(ph2) + 0.14 * sin(ph1 * 3.0)
            val tapPhase = (t * 28.0) % 1.0
            val tap = if (tapPhase < 0.16) 0.18 * sin(tau * 860.0 * t) * exp(-tapPhase * 28.0) else 0.0
            raw[i] = (body + tap) * burstEnv * rattle
        }

        val fadeLen = (0.025 * sr).roundToInt().coerceAtLeast(1)
        val out = ShortArray(len)
        for (i in 0 until len) {
            var v = raw[i]
            val rem = len - 1 - i
            if (rem < fadeLen) v *= rem.toDouble() / fadeLen.toDouble()
            val clamped = v.coerceIn(-0.96, 0.96)
            out[i] = (clamped * 32767.0).roundToInt().coerceIn(-32768, 32767).toShort()
        }
        return out
    }

    fun play(context: Context) {
        triggerHaptic(context)
        thread(name = "rooftop-wizz-audio", isDaemon = true) {
            runCatching {
                val pcm = cachedPcm
                val attrs = AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_NOTIFICATION_EVENT)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .build()
                val format = AudioFormat.Builder()
                    .setSampleRate(SAMPLE_RATE)
                    .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                    .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                    .build()
                val track = AudioTrack.Builder()
                    .setAudioAttributes(attrs)
                    .setAudioFormat(format)
                    .setTransferMode(AudioTrack.MODE_STATIC)
                    .setBufferSizeInBytes(pcm.size * 2)
                    .build()
                try {
                    track.setVolume(0.72f)
                    track.write(pcm, 0, pcm.size)
                    track.play()
                    Thread.sleep(680)
                } finally {
                    runCatching { track.stop() }
                    runCatching { track.release() }
                }
            }
        }
    }

    private fun triggerHaptic(context: Context) {
        runCatching {
            val vibrator: Vibrator? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                (context.getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as? VibratorManager)?.defaultVibrator
            } else {
                @Suppress("DEPRECATION")
                context.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
            }
            if (vibrator == null || !vibrator.hasVibrator()) return
            // Dual-burst MSN nudge vibration synced to the 600 ms diagonal screen shake.
            val timings = longArrayOf(0, 120, 70, 140, 60, 90)
            val amplitudes = intArrayOf(0, 210, 0, 240, 0, 170)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                vibrator.vibrate(VibrationEffect.createWaveform(timings, amplitudes, -1))
            } else {
                @Suppress("DEPRECATION")
                vibrator.vibrate(timings, -1)
            }
        }
    }
}
