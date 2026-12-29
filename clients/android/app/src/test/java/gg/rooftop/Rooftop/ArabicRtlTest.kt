package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.ui.i18n.APP_LANGUAGES
import gg.rooftop.Rooftop.ui.i18n.isRtlLanguage
import gg.rooftop.Rooftop.ui.i18n.stringsFor
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class ArabicRtlTest {

    @Test
    fun arabicIsOfferedInAppLanguagesWithNativeName() {
        val choice = APP_LANGUAGES.firstOrNull { it.code == "ar" }
        assertEquals("العربية", choice?.label)
    }

    @Test
    fun rtlDirectionMatchesArabicLocalesOnly() {
        assertTrue(isRtlLanguage("ar"))
        assertTrue(isRtlLanguage("ar-SA"))
        assertTrue(isRtlLanguage("ar_EG"))
        assertFalse(isRtlLanguage("en"))
        assertFalse(isRtlLanguage("fr"))
        assertFalse(isRtlLanguage("ja"))
        assertFalse(isRtlLanguage("zh-CN"))
    }

    @Test
    fun arabicStringsUseArabicScriptAndPreserveFormatting() {
        val ar = stringsFor("ar")
        val en = stringsFor("en")
        assertNotEquals(en.tabHome, ar.tabHome)
        assertNotEquals(en.tabMessages, ar.tabMessages)
        assertNotEquals(en.signInTitle, ar.signInTitle)
        assertTrue(ar.tabHome.any { it in '\u0600'..'\u06FF' })
        assertTrue(ar.replyTo("Ayk").contains("Ayk"))
        assertEquals(8, ar.folderColorNames.size)
    }
}
