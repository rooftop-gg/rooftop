package gg.rooftop.Rooftop.voice

import gg.rooftop.Rooftop.core.crypto.VOICE_MLS_SUITE

/** How a call starts: encrypted, in clear on a server that never spoke of encryption, or not at all. */
enum class VoiceCryptoStart { ENCRYPTED, CLEAR, STOP }

/**
 * [announced]: the encryption the server asked for with this call's media pass, null from a server older than it.
 * [openSession]: starts the encryption itself, false when this phone cannot.
 * A call the server wants encrypted is never in clear: without its encryption, it does not start.
 */
fun voiceCryptoStart(announced: String?, identity: String, origin: String, openSession: () -> Boolean): VoiceCryptoStart = when {
    identity.isBlank() || origin.isBlank() -> VoiceCryptoStart.STOP
    !announced.isNullOrBlank() && announced != VOICE_MLS_SUITE -> VoiceCryptoStart.STOP
    openSession() -> VoiceCryptoStart.ENCRYPTED
    announced.isNullOrBlank() -> VoiceCryptoStart.CLEAR
    else -> VoiceCryptoStart.STOP
}
