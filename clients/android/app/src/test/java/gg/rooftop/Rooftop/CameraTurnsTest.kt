package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.voice.CameraLine
import gg.rooftop.Rooftop.voice.CameraQuality.ECO
import gg.rooftop.Rooftop.voice.CameraQuality.FULL_HD
import gg.rooftop.Rooftop.voice.CameraQuality.HD
import gg.rooftop.Rooftop.voice.CameraTurns
import gg.rooftop.Rooftop.voice.CameraWish
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class CameraTurnsTest {
    private class Line : CameraLine {
        override var open = true
        override var published = false
        var encrypts = true
        var takes = true
        var follows = true
        var filming = false
        var sent: CameraWish? = null
        val done = mutableListOf<String>()
        override val covered get() = published && encrypts

        override suspend fun publish(wish: CameraWish): Boolean {
            assertFalse("published once at a time", published)
            assertFalse(filming)
            delay(100)
            if (!takes) return false
            done += "publish ${wish.quality} ${if (wish.front) "front" else "back"}"
            published = true
            sent = wish
            return true
        }

        override suspend fun turn(front: Boolean): Boolean {
            delay(100)
            if (follows) {
                done += "turn"
                sent = sent?.copy(front = front)
            }
            return follows
        }

        var looking = false

        override fun look(wish: CameraWish) {
            assertFalse("one camera at a time", filming)
            looking = true
        }

        override fun lookAway() {
            looking = false
        }

        override fun film() {
            assertFalse("one camera at a time", looking)
            assertTrue("never in clear", covered && open)
            filming = true
        }

        override fun rest() {
            filming = false
        }

        override fun drop() {
            rest()
            published = false
        }
    }

    private val turns = CameraTurns()
    private val line = Line()
    private var wanted: CameraWish? = CameraWish(HD, front = true)
    private suspend fun settle() = turns.settle(line) { wanted }

    @Test
    fun itFilmsOnlyOnceEncrypted() = runTest {
        line.encrypts = false
        assertTrue(runCatching { settle() }.isFailure)
        assertFalse(line.filming || line.published)
        line.encrypts = true
        settle()
        assertTrue(line.filming)
    }

    @Test
    fun aQualityChosenDuringACutWaitsForTheWayBack() = runTest {
        settle()
        line.open = false
        wanted = CameraWish(FULL_HD, front = true)
        settle()
        assertFalse(line.filming)
        assertEquals(HD, line.sent?.quality)
        // Started over, the room no longer has our picture.
        line.published = false
        line.open = true
        settle()
        assertTrue(line.filming)
        assertEquals(listOf("publish HD front", "publish FULL_HD front"), line.done)
    }

    @Test
    fun aFlipThenAQualityComeOneAfterTheOther() = runTest {
        settle()
        wanted = CameraWish(HD, front = false)
        launch { settle() }
        testScheduler.advanceTimeBy(50)
        wanted = CameraWish(ECO, front = false)
        launch { settle() }
        testScheduler.advanceUntilIdle()
        assertEquals(CameraWish(ECO, front = false), line.sent)
        assertEquals(listOf("publish HD front", "turn", "publish ECO back"), line.done)
        assertTrue(line.filming)
    }

    @Test
    fun aSideThatDoesNotFollowIsOpenedAnew() = runTest {
        settle()
        line.follows = false
        wanted = CameraWish(HD, front = false)
        settle()
        assertEquals("publish HD back", line.done.last())
    }

    @Test
    fun turnedOffWhileOpeningItStaysOff() = runTest {
        launch { settle() }
        testScheduler.advanceTimeBy(50)
        wanted = null
        testScheduler.advanceUntilIdle()
        assertFalse(line.filming)
    }

    @Test
    fun turnedOffItLeavesTheRoomAndComesBackAnew() = runTest {
        settle()
        val on = wanted
        wanted = null
        settle()
        assertFalse(line.filming || line.published)
        wanted = on
        settle()
        assertTrue(line.filming)
        assertEquals(listOf("publish HD front", "publish HD front"), line.done)
        // Turned off during a cut, it leaves once the way is back.
        line.open = false
        wanted = null
        settle()
        assertTrue(line.published)
        line.open = true
        settle()
        assertFalse(line.published)
    }

    @Test
    fun aRoomThatDoesNotTakeItIsAskedAgainThenSaid() = runTest {
        line.takes = false
        launch { delay(2_000); line.takes = true }
        settle()
        assertTrue(line.filming)
        line.drop()
        line.takes = false
        assertTrue(runCatching { settle() }.isFailure)
        assertFalse(line.filming)
    }

    @Test
    fun thePreviewIsNeverPublishedAndGivesItsPlace() = runTest {
        var asked = true
        val on = wanted
        wanted = null
        suspend fun preview() = turns.preview(line) { on.takeIf { asked && wanted == null } }
        preview()
        assertTrue(line.looking)
        assertFalse(line.published || line.filming)
        wanted = on
        settle()
        assertFalse(line.looking)
        // Asked for while the camera is on, or closed before its turn came: nothing opens.
        preview()
        assertFalse(line.looking)
        wanted = null
        settle()
        asked = false
        preview()
        assertFalse(line.looking || line.filming)
    }
}
