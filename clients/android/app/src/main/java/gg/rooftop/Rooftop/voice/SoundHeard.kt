package gg.rooftop.Rooftop.voice

import android.util.Log
import livekit.org.webrtc.AudioTrackSink
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.abs

/**
 * Debug builds only: says in the log how loud the sound of a call is once decrypted, about every second, for
 * tests/phones.mjs. Sound whose keys are wrong comes out silent, so a peak proves the whole way.
 */
internal class SoundHeard : AudioTrackSink {
    private var peak = 0
    private var frames = 0

    override fun onData(audioData: ByteBuffer, bitsPerSample: Int, sampleRate: Int, numberOfChannels: Int, numberOfFrames: Int, absoluteCaptureTimestampMs: Long) {
        if (bitsPerSample != 16) return
        val samples = audioData.duplicate().order(ByteOrder.nativeOrder()).asShortBuffer()
        while (samples.hasRemaining()) peak = maxOf(peak, abs(samples.get().toInt()))
        frames += numberOfFrames
        if (frames < sampleRate) return
        Log.i("RooftopTest", "heard peak=$peak")
        peak = 0
        frames = 0
    }
}
