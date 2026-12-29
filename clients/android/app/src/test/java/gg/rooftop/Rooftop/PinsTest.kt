package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.core.model.AroundAsked
import gg.rooftop.Rooftop.core.model.DirectNote
import gg.rooftop.Rooftop.core.model.JumpSettle
import gg.rooftop.Rooftop.core.model.JumpStep
import gg.rooftop.Rooftop.core.model.SettleStep
import gg.rooftop.Rooftop.core.model.Shown
import gg.rooftop.Rooftop.core.model.centerScrollOffset
import gg.rooftop.Rooftop.core.model.isReverseListItemSettled
import gg.rooftop.Rooftop.core.model.jumpStep
import gg.rooftop.Rooftop.core.model.pinsAfter
import gg.rooftop.Rooftop.core.model.wasAtTheEnd
import gg.rooftop.Rooftop.core.net.buildHomeOpenPayload
import gg.rooftop.Rooftop.core.net.buildPlaceHistoryPayload
import gg.rooftop.Rooftop.core.net.parseHomeNotesPageEvent
import gg.rooftop.Rooftop.core.net.parsePlaceHistoryEvent
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class PinsTest {
    private fun note(id: Long) = DirectNote(id = id, from = "a", at = id)

    @Test
    fun `a jump goes to the message, through older pages if need be`() {
        assertEquals(JumpStep.At(1), jumpStep(listOf(30, 20, 10), 20, hasMore = true))
        assertEquals(JumpStep.LoadOlder, jumpStep(listOf(30, 20, 10), 5, hasMore = true))
        assertEquals(JumpStep.Gone, jumpStep(listOf(30, 20, 10), 5, hasMore = false))
        // Deleted: what surrounds it is held, no older page can have it.
        assertEquals(JumpStep.Gone, jumpStep(listOf(30, 20, 10), 15, hasMore = true))
        assertEquals(JumpStep.Gone, jumpStep(emptyList(), 15, hasMore = true))
    }

    @Test
    fun `back from the background, whoever read the end sees the newest message`() {
        val many = (60L downTo 1L).toList()
        assertEquals(true, wasAtTheEnd(many, seen = 3, newestBefore = 3))
        assertEquals(true, wasAtTheEnd(many, seen = 2, newestBefore = 3))
        // Reading further up: what comes in does not take them away from there.
        assertEquals(false, wasAtTheEnd(many, seen = 10, newestBefore = 30))
        assertNull(wasAtTheEnd(many, seen = 99, newestBefore = 3))
        assertNull(wasAtTheEnd(many, seen = null, newestBefore = 3))
    }

    @Test
    fun `an open panel follows what is pinned and taken off`() {
        val pins = listOf(note(2), note(1))
        assertEquals(listOf(1L), pinsAfter(pins, 2, on = false, held = null)!!.map { it.id })
        assertEquals(listOf(3L, 2L, 1L), pinsAfter(pins, 3, on = true, held = note(3))!!.map { it.id })
        assertEquals(pins, pinsAfter(pins, 2, on = true, held = null))
        assertNull(pinsAfter(pins, 9, on = true, held = null))
    }

    @Test
    fun `reverse-layout jump centering and viewport guardrail catch off-center drift`() {
        val scrollOffset = centerScrollOffset(viewportHeightPx = 900, itemHeightPx = 100)
        assertEquals(-400, scrollOffset)
        assertTrue(isReverseListItemSettled(itemOffsetPx = 400, itemSizePx = 100, viewportHeightPx = 900))
        assertFalse(isReverseListItemSettled(itemOffsetPx = 0, itemSizePx = 100, viewportHeightPx = 900))
        assertFalse(isReverseListItemSettled(itemOffsetPx = 850, itemSizePx = 100, viewportHeightPx = 900))
        val tallOffset = centerScrollOffset(viewportHeightPx = 900, itemHeightPx = 1200)
        assertEquals(316, tallOffset)
        assertTrue(isReverseListItemSettled(itemOffsetPx = -316, itemSizePx = 1200, viewportHeightPx = 900))
    }

    @Test
    fun `history and home open payloads carry around and parsers decode around`() {
        val placeReq = buildPlaceHistoryPayload("ch-1", around = 500L)
        assertEquals(500L, placeReq["around"]?.jsonPrimitive?.longOrNull)
        val homeReq = buildHomeOpenPayload("friend-1", around = 700L)
        assertEquals(700L, homeReq["around"]?.jsonPrimitive?.longOrNull)

        val json = Json { ignoreUnknownKeys = true }
        val placeEvt = parsePlaceHistoryEvent(
            "https://hub.rooftop.gg",
            buildJsonObject {
                put("channel", "ch-1")
                put("messages", buildJsonArray {})
                put("more", true)
                put("newer", true)
                put("around", 500L)
            },
            json,
        )
        assertEquals(500L, placeEvt.around)
        assertTrue(placeEvt.newer)

        val homeEvt = parseHomeNotesPageEvent(
            buildJsonObject {
                put("with", "friend-1")
                put("notes", buildJsonArray {})
                put("more", true)
                put("newer", true)
                put("around", 700L)
            },
            json,
        )
        assertEquals(700L, homeEvt.around)
        assertTrue(homeEvt.newer)
    }

    /** A list of [rows], the newest at the bottom, drawn as the phone does: a message is only known once it is on screen. */
    private class Drawn(var viewport: Int, val row: Int = 100) {
        var first = 0
        var offset = 0
        fun scroll(index: Int, by: Int) {
            first = index
            offset = by
        }
        fun shown(index: Int): Shown? = Shown((index - first) * row - offset, row).takeIf { viewport > 0 && it.offset < viewport && it.offset + row > 0 }
    }

    private fun JumpSettle.goesTo(list: Drawn, index: Int, from: Long, until: Long, eachFrame: (Long) -> Unit = {}): Long {
        for (now in from..until step 16L) {
            eachFrame(now)
            when (val step = next(now, list.viewport, held = true, list.shown(index))) {
                SettleStep.Wait -> Unit
                is SettleStep.Scroll -> list.scroll(index, step.offset)
                SettleStep.Done -> return now
            }
        }
        return -1
    }

    @Test
    fun `a message asked for before the list is drawn ends in the middle of it`() {
        val list = Drawn(viewport = 0)
        val end = JumpSettle(0).goesTo(list, index = 40, from = 0, until = 5_000) { now ->
            // The app opens: no height for a second, then the place where one writes takes some of it.
            if (now >= 1_000) list.viewport = 1_800
            if (now >= 1_200) list.viewport = 900
        }
        assertTrue("$end", end in 1_200 + JumpSettle.STILL_MS..2_000)
        assertEquals(Shown(400, 100), list.shown(40))
    }

    @Test
    fun `a page that comes during a jump does not take the message away`() {
        val list = Drawn(viewport = 900)
        JumpSettle(0).goesTo(list, index = 40, from = 0, until = 5_000) { now -> if (now in 300..315) list.scroll(3, 0) }
        assertTrue(list.shown(40).let { it != null && isReverseListItemSettled(it.offset, it.size, 900) })
    }

    @Test
    fun `the newest message is reached though it cannot be in the middle, and a message that goes is not waited for`() {
        val settle = JumpSettle(0)
        val bottom = Shown(0, 100)
        assertEquals(SettleStep.Scroll(-400), settle.next(16, 900, held = true, bottom))
        assertEquals(SettleStep.Wait, settle.next(32, 900, held = true, bottom))
        assertEquals(SettleStep.Done, settle.next(16 + JumpSettle.STILL_MS, 900, held = true, bottom))
        val gone = JumpSettle(0)
        assertEquals(SettleStep.Wait, gone.next(16, 900, held = false, null))
        assertEquals(SettleStep.Done, gone.next(JumpSettle.GIVES_UP_MS, 900, held = false, null))
    }

    @Test
    fun `the newest page does not take the place of the one around a message`() {
        var now = 0L
        val asked = AroundAsked { now }
        assertTrue(asked.lets("c", listOf(110, 109)))
        asked.ask("c", 12)
        assertEquals(12L, asked.waitsFor("c"))
        assertFalse(asked.lets("c", listOf(110, 109)))
        assertTrue(asked.lets("c", listOf(13, 12)))
        assertTrue("another conversation", asked.lets("d", listOf(110, 109)))
        asked.answered("c", 11)
        assertFalse("the answer to an older request", asked.lets("c", listOf(110, 109)))
        asked.answered("c", 12)
        assertTrue(asked.lets("c", listOf(110, 109)))
        asked.ask("c", 12)
        now = AroundAsked.LOST_MS
        assertTrue("an answer that never comes", asked.lets("c", listOf(110, 109)))
    }

    @Test
    fun `a page around a message that never comes is given up, once`() {
        var now = 0L
        val asked = AroundAsked { now }
        asked.ask("room", 50)
        now = AroundAsked.LOST_MS - 1
        assertFalse(asked.lost("room", 50))
        now = AroundAsked.LOST_MS
        assertFalse("another one was asked for since", asked.lost("room", 40))
        assertTrue(asked.lost("room", 50))
        assertFalse(asked.lost("room", 50))
        asked.ask("room", 60)
        asked.answered("room", 60)
        now += AroundAsked.LOST_MS
        assertFalse("it came", asked.lost("room", 60))
    }

    @Test
    fun `the page around a message is translated and kept, and without it the room is not left empty`() {
        val model = source("ui/RooftopViewModel.kt")
        val answer = model.substringAfter("if (evt.around != null) {\n                            channelAround.answered(").substringBefore("return@collect")
        val (found, missed) = answer.substringAfter("if (found) {\n                                if (evt.newer)").split("} else {\n                                showWithoutAround(evt.channel)").also { assertEquals(2, it.size) }
        assertTrue(found.contains("translateConversation(isDm = false, target = evt.channel)"))
        assertTrue(found.contains("scheduleSpaceCacheSave()"))
        assertFalse(missed.contains("translateConversation"))
        assertTrue(model.contains("if (channelAround.lost(channelId, targetId)) showWithoutAround(channelId)"))
    }

    @Test
    fun `the conversation holds its list on the message asked for until it is at rest`() {
        val jump = source("ui/screens/ChatScreens.kt").substringAfter("LaunchedEffect(conversationKey, effectiveJumpTo) {").substringBefore("finishJump(true)")
        assertTrue(jump.contains("JumpSettle(withFrameMillis { it })"))
        assertTrue(jump.contains("settle.next(now, layout.viewportSize.height, held = at >= 0, shown)"))
        assertTrue(jump.contains("listState.scrollToItem(belowNow + at, step.offset)"))
        assertFalse("nothing goes by the clock", jump.contains("delay("))
    }

    private fun source(path: String) =
        listOf("src/main", "app/src/main").map { File("$it/java/gg/rooftop/Rooftop/$path") }.first { it.isFile }.readText()

    @Test
    fun `a link to a message asks for its page, held or not, and the newest page waits`() {
        val model = listOf("src/main", "app/src/main").map { File("$it/java/gg/rooftop/Rooftop/ui/RooftopViewModel.kt") }.first { it.isFile }.readText()
        fun body(start: String) = model.substringAfter(start).substringBefore("\n    }\n")
        assertTrue(body("private fun openAsked(").contains("openChannel(asked.room, asked.message)"))
        assertTrue(body("fun openChannel(").contains("bringChannel(textId, message)"))
        assertTrue(body("private fun bringChannel(").contains("if (message == null || !askAroundChannel(channelId, message)) requestChannelSync(channelId)"))
        assertTrue(body("private fun requestChannelSync(").contains("if (channelAround.waitsFor(channelId) != null) return"))
        assertTrue(model.contains("if (!channelAround.lets(evt.channel, decMsgs.map { it.id })) return@collect"))
    }
}
