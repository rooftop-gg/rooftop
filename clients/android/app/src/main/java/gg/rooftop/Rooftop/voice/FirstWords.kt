package gg.rooftop.Rooftop.voice

import android.content.Context
import livekit.org.webrtc.PeerConnectionFactory

/** LiveKit turns this on by itself: the encryption of the line starts inside the very first packets. */
const val FIRST_WORDS_SMALL = "WebRTC-IceHandshakeDtls/Disabled/"

private var said = false

/**
 * The media server closes a TCP line whose first packet is over 512 bytes, and the start of the encryption alone is
 * bigger. After a few cuts, or on a network without UDP, it offers TCP only: the call then stayed silent for a minute.
 * To call once LiveKit is loaded, before its first room: what is set last is what each room reads. Said once: LiveKit
 * says its own only once too, and a call that goes on still reads it.
 */
@Synchronized
fun keepFirstWordsSmall(context: Context) {
    if (said) return
    PeerConnectionFactory.initialize(
        PeerConnectionFactory.InitializationOptions.builder(context)
            .setNativeLibraryName("lkjingle_peerconnection_so")
            .setFieldTrials(FIRST_WORDS_SMALL)
            .createInitializationOptions(),
    )
    said = true
}
