package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.voice.SHARE_SMALL
import gg.rooftop.Rooftop.voice.sendAgain
import gg.rooftop.Rooftop.voice.sharedSize
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ScreenShareTest {
    @Test
    fun aScreenKeepsItsProportionsAndIsNeverEnlarged() {
        assertEquals(864 to 1920, sharedSize(1080, 2400))
        assertEquals(1920 to 864, sharedSize(2400, 1080))
        assertEquals(720 to 1278, sharedSize(720, 1280))
    }

    @Test
    fun theChipTakesTheScreenAndItsSmallCopy() {
        // A Pixel 10a, a Pixel 10 Pro, a Galaxy S, a tablet, a single app in a corner.
        for ((w, h) in listOf(1080 to 2424, 1280 to 2856, 1343 to 2991, 1440 to 3088, 1600 to 2560, 411 to 733, 3 to 5)) {
            for ((width, height) in listOf(sharedSize(w, h), sharedSize(h, w))) {
                for (side in listOf(width, height)) {
                    assertTrue(
                        "$w x $h goes out at $width x $height",
                        side in 2..1920 && side % 2 == 0 && side % SHARE_SMALL == 0 && side / SHARE_SMALL % 2 == 0,
                    )
                }
            }
        }
    }

    @Test
    fun theEndOfAMovementIsSentAndAStillScreenGoesOnceASecond() {
        val ms = 1_000_000L
        assertFalse(sendAgain(10 * ms, leftOut = true))
        assertTrue(sendAgain(50 * ms, leftOut = true))
        assertFalse(sendAgain(500 * ms, leftOut = false))
        assertTrue(sendAgain(1_000 * ms, leftOut = false))
    }
}
