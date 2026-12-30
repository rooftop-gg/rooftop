package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.core.net.AndroidErrorReporter
import gg.rooftop.Rooftop.core.net.NativeTombstone
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** `tombstone.pb` is made up, field for field as AOSP's `tombstone.proto`: a crash in WebRTC, and someone's data around it. */
class NativeTombstoneTest {
    private val file = javaClass.getResource("/tombstone.pb")!!.readBytes()

    private fun said(bytes: ByteArray) = AndroidErrorReporter.formatHistoricalExitMessage(
        where = "android_native_crash", status = 11, importance = 100, pssKb = 0, rssKb = 159744, description = "crash",
        traceHead = NativeTombstone.summary(bytes),
    )

    @Test
    fun saysWhereItCrashed() {
        val words = said(file)
        assertTrue(
            words,
            words.startsWith(
                "sig=11 | imp=100 | pss=0MB | rss=156MB | crash | at=SEGV_MAPERR | null pointer dereference at 0x? | " +
                    "JNI DETECTED ERROR IN APPLICATION: input is not valid: | main | " +
                    "liblkjingle_peerconnection_so.so[5d1f0c9a77e0]+3f1a2c < " +
                    "liblkjingle_peerconnection_so.so+3f0008 Java_livekit_org_webrtc_FrameCry",
            ),
        )
    }

    @Test
    fun nothingOfThePersonNorOfThePhone() {
        val summary = NativeTombstone.summary(file).orEmpty()
        for (private in listOf("vivo", "2026", "Ada", "ada", "555", "secret", "deadbeef", "/data", "base.apk", "OkHttp", "libother")) {
            assertFalse("$private in $summary", summary.contains(private))
        }
    }

    /** Else each crash is an error of its own. */
    @Test
    fun theSameCrashAnotherDayGivesTheSameWords() {
        val text = String(file, Charsets.ISO_8859_1)
        val later = text.replace("2026-12-30 16:46:24.440129", "2026-12-31 09:01:02.000007").toByteArray(Charsets.ISO_8859_1)
        assertFalse(file.contentEquals(later))
        assertEquals(said(file), said(later))
    }

    @Test
    fun aFileCutShortOrBrokenNeverThrows() {
        assertNull(NativeTombstone.summary(ByteArray(0)))
        for (size in file.indices) NativeTombstone.summary(file.copyOf(size))
        for (at in file.indices) NativeTombstone.summary(file.copyOf().also { it[at] = -1 })
        // The memory map and the logs are at the end.
        assertEquals(NativeTombstone.summary(file), NativeTombstone.summary(file.copyOf(file.size - 60)))
    }
}
