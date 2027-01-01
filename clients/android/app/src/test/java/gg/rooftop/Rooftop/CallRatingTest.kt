package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.core.model.CallRatingProtocol
import gg.rooftop.Rooftop.core.model.CallRatingReason
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class CallRatingTest {

    @Test
    fun `low score includes deduplicated reasons and bounded text`() {
        val longText = "a".repeat(1200)
        val payload = CallRatingProtocol.buildRatePayload(
            ask = "ask-42",
            score = 1,
            reasons = listOf(CallRatingReason.SOUND, CallRatingReason.CRASH, CallRatingReason.SOUND),
            text = "  $longText  ",
        )
        assertEquals("rate", payload["t"]?.jsonPrimitive?.content)
        assertEquals("ask-42", payload["ask"]?.jsonPrimitive?.content)
        assertEquals(1, payload["score"]?.jsonPrimitive?.int)
        assertEquals(
            listOf("sound", "crash"),
            payload["reasons"]?.jsonArray?.map { it.jsonPrimitive.content },
        )
        assertEquals(CallRatingProtocol.TEXT_MAX, payload["text"]?.jsonPrimitive?.content?.length)
    }

    @Test
    fun `high score omits reasons and clamps out-of-range score`() {
        val payload = CallRatingProtocol.buildRatePayload(
            ask = "ask-99",
            score = 9,
            reasons = listOf(CallRatingReason.SOUND),
            text = "  ",
        )
        assertEquals(5, payload["score"]?.jsonPrimitive?.int)
        assertNull(payload["reasons"])
        assertNull(payload["text"])
    }

    @Test
    fun `skip payload matches wire protocol`() {
        val payload = CallRatingProtocol.buildRateSkipPayload("ask-skip")
        assertEquals("rate_skip", payload["t"]?.jsonPrimitive?.content)
        assertEquals("ask-skip", payload["ask"]?.jsonPrimitive?.content)
    }
}
