package gg.rooftop.Rooftop

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.graphics.luminance
import gg.rooftop.Rooftop.core.model.PlayedSound
import gg.rooftop.Rooftop.ui.components.MENTION_WASH
import gg.rooftop.Rooftop.ui.i18n.dmWordsFor
import gg.rooftop.Rooftop.ui.i18n.messagesStringsFor
import gg.rooftop.Rooftop.ui.i18n.stringsFor
import gg.rooftop.Rooftop.ui.screens.DisplayMessage
import gg.rooftop.Rooftop.ui.screens.DmSide
import gg.rooftop.Rooftop.ui.screens.acrossWords
import gg.rooftop.Rooftop.ui.screens.bubbleFill
import gg.rooftop.Rooftop.ui.screens.callWords
import gg.rooftop.Rooftop.ui.screens.foldedLines
import gg.rooftop.Rooftop.ui.screens.hasBubbles
import gg.rooftop.Rooftop.ui.screens.shouldGroupWithPrevious
import gg.rooftop.Rooftop.ui.theme.ALL_PALETTES
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class DmBubbleTest {
    @org.junit.Test
    fun reopeningMovesOneShortcutToTheFrontAndEvictsOnlyTheOldest() {
        val ids = listOf("a", "b", "c", "d", "e")
        val recent = gg.rooftop.Rooftop.ui.recentDmIds(ids, "c")
        org.junit.Assert.assertEquals(listOf("c", "a", "b", "d", "e"), recent)
        org.junit.Assert.assertEquals(listOf("f", "c", "a", "b", "d"), gg.rooftop.Rooftop.ui.recentDmIds(recent, "f"))
    }

    private fun contrast(a: Color, b: Color): Double {
        val (x, y) = listOf(a.luminance() + 0.05, b.luminance() + 0.05)
        return maxOf(x, y) / minOf(x, y)
    }

    @Test
    fun aGroupStaysFlat() {
        assertTrue(hasBubbles("u1"))
        assertFalse(hasBubbles("g:team"))
    }

    @Test
    fun wordsAreReadableInBothBubblesOfEveryTheme() {
        for (p in ALL_PALETTES) for (side in DmSide.entries) {
            val fill = bubbleFill(p, side)
            for ((name, ink) in listOf("t1" to p.t1, "t2" to p.t2, "t3" to p.t3, "accentSoft" to p.accentSoft)) {
                assertTrue("${p.id} $side $name ${contrast(ink, fill)}", contrast(ink, fill) >= 4.5)
            }
            val mention = contrast(p.accentSoft, p.accent.copy(alpha = MENTION_WASH).compositeOver(fill))
            assertTrue("${p.id} $side mention $mention", mention >= 4.5)
        }
    }

    private fun said(mine: Boolean, wizz: Boolean = false, sound: PlayedSound? = null) = DisplayMessage(
        id = 1, authorId = "u1", authorName = "Ana", authorAvatar = null, authorColor = null, text = "Wizz !", at = 1000, edited = false, isMine = mine,
        reply = null, files = emptyList(), reactions = emptyList(), embeds = emptyList(), isSystem = false, translationKey = "dm:u1:1",
        sound = sound, wizz = wizz,
    )

    @Test
    fun wordsInClearAreNotEditedOnceTheConversationIsEncrypted() {
        val clear = said(mine = true)
        val sealed = clear.copy(isEncrypted = true)
        assertTrue(clear.canEdit(isDm = true, encryptedConversation = false))
        assertFalse(clear.canEdit(isDm = true, encryptedConversation = true))
        assertTrue(sealed.canEdit(isDm = true, encryptedConversation = true))
        assertTrue("Turned off since, it is still written sealed", sealed.canEdit(isDm = true, encryptedConversation = false))
        // A room takes them, sealed.
        assertTrue(clear.canEdit(isDm = false, encryptedConversation = true))
        assertFalse(said(mine = false).canEdit(isDm = true, encryptedConversation = false))
    }

    @Test
    fun aCallSaysHowItWent() {
        val fr = messagesStringsFor("fr")
        assertEquals("📞 Appel manqué", callWords(missed = true, null, fr))
        assertEquals("📞 Appel vocal (3:12)", callWords(missed = false, 192, fr))
        assertEquals("📞 Appel vocal", callWords(missed = false, null, fr))
    }

    @Test
    fun aWizzAndASoundAreWrittenAcross() {
        val fr = dmWordsFor(stringsFor("fr"))
        assertNull(acrossWords(said(mine = true), true, fr, true))
        assertEquals("Tu as envoyé un wizz", acrossWords(said(mine = true, wizz = true), true, fr, true))
        assertEquals("Ana t'a envoyé un wizz", acrossWords(said(mine = false, wizz = true), true, fr, true))
        assertEquals("Ana a envoyé un wizz", acrossWords(said(mine = false, wizz = true), false, fr, true))
        assertEquals("Tu as joué le son 📯 Klaxon", acrossWords(said(mine = true, sound = PlayedSound(box = "airhorn")), true, fr, true))
        assertEquals("Ana a joué le son 🔊 Mon {0}", acrossWords(said(mine = false, sound = PlayedSound(name = "Mon {0}", file = "f")), true, fr, true))
        assertFalse(shouldGroupWithPrevious(said(mine = true, wizz = true), said(mine = true)))
    }

    /** The cases of `shared/dm-ui.test.ts`. */
    @Test
    fun aLongMessageFoldsAsOnTheWeb() {
        assertNull(foldedLines(""))
        assertNull(foldedLines("Salut, chaud pour un vocal ?"))
        assertNull(foldedLines((1..14).joinToString("\n") { "Point $it" }))
        assertEquals(20, foldedLines((1..20).joinToString("\n") { "Item $it avec détails complets" }))
        assertEquals(15, foldedLines("🔥".repeat(851)))
        assertNull(foldedLines("🔥".repeat(850)))
    }
}
