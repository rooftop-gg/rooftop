package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.core.model.LinkPreview
import gg.rooftop.Rooftop.core.model.LinkPreviews
import gg.rooftop.Rooftop.core.model.cardLinkOf
import gg.rooftop.Rooftop.core.model.previewTarget
import gg.rooftop.Rooftop.core.model.safeRemotePicture
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class LinkCardsTest {
    @Test
    fun `the first link has the card, unless written not to`() {
        assertEquals("https://a.com/x", cardLinkOf("[https://a.com/x](https://a.com/x)", encrypted = false))
        assertEquals("https://b.com/y", cardLinkOf("<https://a.com/x> puis https://b.com/y", encrypted = false))
        for (none in listOf("bonjour", "<https://a.com/x>", "[t](<https://a.com/x>)", "||https://a.com/x||", "https://rooftop.gg/i/ma-place#clef", "https://ma-place.rooftop.gg/join#clef")) {
            assertNull(none, cardLinkOf(none, encrypted = false))
        }
    }

    @Test
    fun `an encrypted message never has a card`() {
        for (text in listOf("https://a.com/x", "[t](https://a.com/x)", "www.a.com", "bonjour")) {
            assertNull(text, cardLinkOf(text, encrypted = true))
        }
        assertEquals("https://a.com/x", cardLinkOf("https://a.com/x", encrypted = false))
    }

    @Test
    fun `what follows the hash is never sent`() {
        assertEquals("https://a.com/x?q=1", previewTarget("https://a.com/x?q=1#secret"))
    }

    @Test
    fun `pictures come from the open web over https only`() {
        assertEquals("https://cdn.a.com/x.png", safeRemotePicture("https://cdn.a.com/x.png"))
        for (bad in listOf(null, "", "http://a.com/x.png", "https://192.168.1.1/x", "https://[::1]/x", "https://localhost/x", "https://nas.local/x", "https://me:pw@a.com/x", "data:image/png;base64,AA")) {
            assertNull(bad, safeRemotePicture(bad))
        }
    }

    @Test
    fun `a preview is asked once, a miss again later, and only the latest are held`() {
        var now = 0L
        val held = LinkPreviews { now }
        assertTrue(held.shouldAsk("a"))
        held.keep("a", LinkPreview(title = "A"))
        held.keep("miss", null)
        now = LinkPreviews.RETRY_MS - 1
        assertFalse(held.shouldAsk("a"))
        assertFalse(held.shouldAsk("miss"))
        now++
        assertFalse(held.shouldAsk("a"))
        assertTrue(held.shouldAsk("miss"))
        repeat(LinkPreviews.MAX) { held.keep("n$it", LinkPreview(title = "N")) }
        assertNull(held.known("a"))
    }

    @Test
    fun `the site's name is read as the server writes it`() {
        val said = """{"url":"https://a.com","domain":"a.com","layout":"compact","title":"T","siteName":"Site"}"""
        assertEquals("Site", Json { ignoreUnknownKeys = true }.decodeFromString(LinkPreview.serializer(), said).siteName)
    }
}
