package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.core.model.messageLinks
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The cases of `shared/links-markdown.test.ts` and `shared/links.ts`. */
class MessageLinksTest {
    private val yt = "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
    private val wiki = "https://en.wikipedia.org/wiki/Warcraft_(film)"

    private fun hrefs(text: String) = messageLinks(text).mapNotNull { it.href }

    @Test
    fun aLinkPastedAsMarkdownOpensItsAddress() {
        for (text in listOf("[Ma vidéo]($yt)", "**[Ma vidéo]($yt)**", "[Ma vidéo]($yt)!", "voilà $yt.", "($yt)")) {
            assertEquals(text, listOf(yt), hrefs(text))
        }
        assertEquals(listOf(yt, yt), hrefs("[$yt]($yt)"))
        assertEquals(listOf("https://a.com/x", "https://b.com/y"), hrefs("[a](https://a.com/x),[b](https://b.com/y)"))
    }

    @Test
    fun aTitleNeverHidesTheAddressThatOpens() {
        val shown = messageLinks("[https://rooftop.gg](https://evil.example/login)")
        assertEquals("[rooftop.gg](evil.example/login)", shown.joinToString("") { it.display })
        assertEquals(listOf("https://rooftop.gg/", "https://evil.example/login"), shown.mapNotNull { it.href })
        // The name before the @ is not the site.
        assertEquals("evil.example", messageLinks("https://rooftop.gg@evil.example").single().display)
        // A path cannot turn the line around, nor break it.
        assertEquals("evil.example/%E2%80%AEgg", messageLinks("https://evil.example/%E2%80%AEgg").single().display)
        assertEquals("evil.example/a%0Ab", messageLinks("https://evil.example/a%0Ab").single().display)
    }

    @Test
    fun nothingOfTheMessageIsLostAroundLinks() {
        for (text in listOf("[$yt]($yt) ok", "**[t]($yt)**", "[a](https://a.com/x),[b](https://b.com/y)", "x <$yt fin", "rien ici")) {
            assertEquals(text, messageLinks(text).joinToString("") { it.text })
        }
        assertEquals("avant $yt après", messageLinks("avant <$yt> après").joinToString("") { it.text })
    }

    @Test
    fun balancedParenthesesStayInTheLink() {
        for (text in listOf(wiki, "($wiki)", "[film]($wiki)", "[film]($wiki), vu", "$wiki.")) {
            assertEquals(text, listOf(wiki), hrefs(text))
        }
    }

    @Test
    fun angleBracketsTurnTheCardOffInMarkdownToo() {
        for (text in listOf("<$yt>", "[t](<$yt>)", "[$yt](<$yt>)")) {
            val links = messageLinks(text).filter { it.href != null }
            assertTrue(text, links.isNotEmpty() && links.all { it.href == yt && it.suppressed })
        }
        assertFalse(messageLinks("[t]($yt)")[1].suppressed)
    }

    @Test
    fun onlyTheWebOpens() {
        for (text in listOf("javascript:alert(1)", "[x](javascript:alert(1))", "file:///sdcard/a", "intent://x#Intent;end", "rooftop://i/a", "ftp://a.com", "a.com", "http://localhost", "foo.www.bar.com", "https://")) {
            assertEquals(text, emptyList<String>(), hrefs(text))
        }
        assertEquals(listOf("https://www.a.com/"), hrefs("www.a.com"))
        assertEquals(listOf("http://a.com/"), hrefs("HTTP://A.com"))
    }

    @Test
    fun theAddressIsShownShortWithoutWhatFollowsPeople() {
        assertEquals("youtube.com/watch?v=a", messageLinks("https://www.youtube.com/watch?v=a&si=zzz&utm_source=x").single().display)
        val long = messageLinks("https://example.com/" + "a".repeat(38) + "🎉".repeat(10)).single().display
        assertEquals(52, long.codePointCount(0, long.length))
        assertTrue(long.endsWith("🎉…"))
    }
}
