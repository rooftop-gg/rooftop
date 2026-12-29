package gg.rooftop.Rooftop.core.net

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SocketDeltaSyncTest {

    private val json = Json { ignoreUnknownKeys = true }

    @Test
    fun placeHistoryRequestBuildsBeforeAfterAndLatestPayloads() {
        val latest = buildPlaceHistoryPayload("ch-1")
        assertEquals("history", latest["t"]?.jsonPrimitive?.content)
        assertEquals("ch-1", latest["channel"]?.jsonPrimitive?.content)
        assertNull(latest["before"])
        assertNull(latest["after"])

        val older = buildPlaceHistoryPayload("ch-1", before = 40L)
        assertEquals(40L, older["before"]?.jsonPrimitive?.longOrNull)
        assertNull(older["after"])

        val delta = buildPlaceHistoryPayload("ch-1", after = 99L)
        assertNull(delta["before"])
        assertEquals(99L, delta["after"]?.jsonPrimitive?.longOrNull)
    }

    @Test
    fun placeHistoryParserHandlesDeltaNewerAndLegacyResponses() {
        val deltaObj = json.parseToJsonElement(
            """
            {
              "t": "history",
              "channel": "ch-1",
              "messages": [
                { "id": 100, "channel": "ch-1", "author": "m1", "name": "Alice", "text": "hi", "at": 1000 }
              ],
              "more": true,
              "newer": true,
              "after": 99
            }
            """.trimIndent()
        ).jsonObject

        val deltaEvt = parsePlaceHistoryEvent("https://hub.rooftop.gg", deltaObj, json)
        assertEquals("ch-1", deltaEvt.channel)
        assertEquals(1, deltaEvt.messages.size)
        assertEquals(100L, deltaEvt.messages[0].id)
        assertTrue(deltaEvt.more)
        assertNull(deltaEvt.before)
        assertEquals(99L, deltaEvt.after)
        assertTrue(deltaEvt.newer)

        val legacyObj = json.parseToJsonElement(
            """
            {
              "t": "history",
              "channel": "ch-1",
              "messages": [],
              "more": false
            }
            """.trimIndent()
        ).jsonObject

        val legacyEvt = parsePlaceHistoryEvent("https://hub.rooftop.gg", legacyObj, json)
        assertFalse(legacyEvt.more)
        assertNull(legacyEvt.before)
        assertNull(legacyEvt.after)
        assertFalse(legacyEvt.newer)
    }

    @Test
    fun homeOpenRequestAndNotesParserHandleDeltaAndOlderServersBackwardsCompatibly() {
        val openLatest = buildHomeOpenPayload("friend-1")
        assertEquals("open", openLatest["t"]?.jsonPrimitive?.content)
        assertEquals("friend-1", openLatest["with"]?.jsonPrimitive?.content)
        assertNull(openLatest["after"])

        val openDelta = buildHomeOpenPayload("friend-1", after = 55L)
        assertEquals("open", openDelta["t"]?.jsonPrimitive?.content)
        assertEquals("friend-1", openDelta["with"]?.jsonPrimitive?.content)
        assertEquals(55L, openDelta["after"]?.jsonPrimitive?.longOrNull)

        // New Home server delta reply with `after` + `newer`
        val deltaObj = json.parseToJsonElement(
            """
            {
              "t": "notes",
              "with": "friend-1",
              "notes": [
                { "id": 56, "from": "friend-1", "text": "new dm", "at": 2000 }
              ],
              "more": true,
              "newer": false,
              "after": 55
            }
            """.trimIndent()
        ).jsonObject
        val deltaEvt = parseHomeNotesPageEvent(deltaObj, json)
        assertEquals("friend-1", deltaEvt.withId)
        assertEquals(listOf(56L), deltaEvt.notes.map { it.id })
        assertTrue(deltaEvt.more)
        assertNull(deltaEvt.before)
        assertEquals(55L, deltaEvt.after)
        assertFalse(deltaEvt.newer)

        // Gap response (`newer: true`)
        val gapObj = json.parseToJsonElement(
            """
            {
              "t": "notes",
              "with": "friend-1",
              "notes": [],
              "more": true,
              "newer": true,
              "after": 55
            }
            """.trimIndent()
        ).jsonObject
        val gapEvt = parseHomeNotesPageEvent(gapObj, json)
        assertEquals(55L, gapEvt.after)
        assertTrue(gapEvt.newer)

        // Older Home server ignoring `after` (returns `after == null`, `newer == false`)
        val olderServerObj = json.parseToJsonElement(
            """
            {
              "t": "notes",
              "with": "friend-1",
              "notes": [
                { "id": 50, "from": "friend-1", "text": "older", "at": 1500 }
              ],
              "more": false
            }
            """.trimIndent()
        ).jsonObject
        val olderEvt = parseHomeNotesPageEvent(olderServerObj, json)
        assertEquals(listOf(50L), olderEvt.notes.map { it.id })
        assertFalse(olderEvt.more)
        assertNull(olderEvt.after)
        assertFalse(olderEvt.newer)
    }
}
