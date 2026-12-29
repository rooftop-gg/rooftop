package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.core.crypto.VOICE_MLS_SUITE
import gg.rooftop.Rooftop.voice.VoiceCryptoStart
import gg.rooftop.Rooftop.voice.voiceCryptoStart
import org.junit.Assert.assertEquals
import org.junit.Test

class VoiceEncryptionTest {
    private fun start(announced: String?, identity: String = "me", origin: String = "https://a.com", opens: Boolean = true) =
        voiceCryptoStart(announced, identity, origin) { opens }

    @Test
    fun `an announced encryption that cannot start stops the call`() {
        assertEquals(VoiceCryptoStart.ENCRYPTED, start(VOICE_MLS_SUITE))
        assertEquals(VoiceCryptoStart.STOP, start(VOICE_MLS_SUITE, opens = false))
    }

    @Test
    fun `an unknown suite or an unknown self never joins, in clear or not`() {
        assertEquals(VoiceCryptoStart.STOP, start("mls-of-tomorrow"))
        for (announced in listOf(VOICE_MLS_SUITE, null)) {
            assertEquals(VoiceCryptoStart.STOP, start(announced, identity = ""))
            assertEquals(VoiceCryptoStart.STOP, start(announced, origin = " "))
        }
    }

    @Test
    fun `only a server that announces nothing may be in clear`() {
        assertEquals(VoiceCryptoStart.ENCRYPTED, start(null))
        assertEquals(VoiceCryptoStart.CLEAR, start(null, opens = false))
    }
}
