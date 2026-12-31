package gg.rooftop.Rooftop.core.net

import gg.rooftop.Rooftop.core.storage.AppPrefs
import gg.rooftop.Rooftop.phoneKeeping
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Test

/** What the front desk refuses, and what must not reach it late. */
class HomeRefusalTest {
    private fun error(raw: String) = parseHomeError(Json.parseToJsonElement(raw).jsonObject)

    @Test
    fun `a refusal is reported with the kind of request, and as before by an older server`() {
        assertEquals("home_ws_error: bad about=group", error("""{"t":"error","code":"bad","about":"group"}""").report)
        assertEquals("home_ws_error: bad", error("""{"t":"error","code":"bad"}""").report)
        // Nothing but the name of a kind of request.
        for (odd in listOf("\"Ada says hi\"", "\"\"", "12", "null", "{\"a\":1}")) {
            assertEquals("home_ws_error: bad", error("""{"t":"error","code":"bad","about":$odd}""").report)
        }
    }

    @Test
    fun `a message no longer there is told apart from what is wrongly asked`() {
        val gone = error("""{"t":"error","code":"bad","about":"react","gone":{"with":"amy","id":42}}""").gone
        assertEquals(HomeEvent.NoteDeleted(withId = "amy", id = 42L), gone)
        assertNull(error("""{"t":"error","code":"bad","about":"react"}""").gone)
        assertNull(error("""{"t":"error","code":"bad","gone":{"with":"amy"}}""").gone)
    }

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
        // A server left while offline still goes off the list.
        home.dropSpace("guild")
        assertEquals("""{"t":"space_drop","slug":"guild"}""", queue.last())
    }
}
