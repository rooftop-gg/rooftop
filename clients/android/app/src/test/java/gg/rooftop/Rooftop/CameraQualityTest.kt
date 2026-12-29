package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.voice.CameraQuality
import org.junit.Assert.assertEquals
import org.junit.Test

class CameraQualityTest {
    @Test
    fun whatWasChosenComesBackAndAnythingElseIs720() {
        for (one in CameraQuality.entries) assertEquals(one, CameraQuality.of(one.wire))
        assertEquals(CameraQuality.HD, CameraQuality.of(null))
        assertEquals(CameraQuality.HD, CameraQuality.of("4k"))
    }
}
