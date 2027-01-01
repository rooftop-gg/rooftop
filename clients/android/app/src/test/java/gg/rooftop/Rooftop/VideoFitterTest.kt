package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.core.media.VideoFitter
import gg.rooftop.Rooftop.core.model.UPLOAD_MAX_BYTES
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The same rules as the iPhone's (`OutgoingFilesTests.swift`). */
class VideoFitterTest {
    private val legacy25MbLimit = 25L * 1024L * 1024L
    private fun plan(seconds: Double, limit: Long = legacy25MbLimit) = VideoFitter.plan(2160, 3840, 60.0, seconds, hasAudio = true, limit = limit)

    @Test
    fun thePictureGetsSmallerAsTheVideoGetsLonger() {
        assertEquals(1920 to 60, plan(20.0)?.let { it.height to it.fps })
        assertEquals(Triple(720, 1280, 30), plan(60.0)?.let { Triple(it.width, it.height, it.fps) })
        assertEquals(640, plan(300.0)?.height)
        assertNull("twenty minutes would be mush: said, not sent", plan(1200.0))
        for (seconds in 5..500 step 5) {
            val plan = plan(seconds.toDouble())!!
            assertTrue((plan.videoBitrate + plan.audioBitrate).toDouble() * seconds / 8 < legacy25MbLimit * 0.92)
            assertEquals(0, plan.width % 2 + plan.height % 2)
        }
        // Under the new 1100 MiB trusted video cap, long clips stay sharp while still respecting byte budget.
        val long500 = plan(600.0, UPLOAD_MAX_BYTES)!!
        assertTrue((long500.videoBitrate + long500.audioBitrate).toDouble() * 600.0 / 8 < UPLOAD_MAX_BYTES * 0.92)
    }

    @Test
    fun aSmallPictureIsNeverMadeBigger() {
        assertEquals(Triple(640, 360, 24), VideoFitter.plan(640, 360, 24.0, 30.0, false, UPLOAD_MAX_BYTES)?.let { Triple(it.width, it.height, it.fps) })
        assertNull(VideoFitter.plan(0, 0, 30.0, 3.0, false, UPLOAD_MAX_BYTES))
    }
}
