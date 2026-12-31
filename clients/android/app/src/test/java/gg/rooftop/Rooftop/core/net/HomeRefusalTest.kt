package gg.rooftop.Rooftop.core.net

import gg.rooftop.Rooftop.core.storage.AppPrefs
import gg.rooftop.Rooftop.phoneKeeping
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.serialization.json.JsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test

/** What the front desk refuses, and what must not reach it late. */
class HomeRefusalTest {
    @Test
    fun `what a call asks without a connection is not kept for the next one`() {
        val home = HomeSocket(RooftopHttp(AppPrefs(phoneKeeping(HashMap()))), CoroutineScope(Dispatchers.Unconfined))
        assertFalse(home.requestMedia("amy"))
        assertFalse(home.sendMls("amy", JsonObject(emptyMap())))
        val queue = HomeSocket::class.java.getDeclaredField("sendQueue").apply { isAccessible = true }.get(home) as Collection<*>
        assertEquals(0, queue.size)
        // The other requests still wait for it.
        home.leaveCall()
        assertEquals(1, queue.size)
    }
}
