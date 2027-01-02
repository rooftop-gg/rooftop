package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.core.model.TRANSLATE_BACKFILL_LIMIT
import gg.rooftop.Rooftop.core.model.TRANSLATE_LANGS
import gg.rooftop.Rooftop.core.model.ToTranslate
import gg.rooftop.Rooftop.core.model.autoTranslateKey
import gg.rooftop.Rooftop.core.model.hasWordsToTranslate
import gg.rooftop.Rooftop.core.model.keepRecentLangs
import gg.rooftop.Rooftop.core.model.searchTranslateLangs
import gg.rooftop.Rooftop.core.model.toTranslateAmong
import gg.rooftop.Rooftop.core.model.tooLongToTranslate
import gg.rooftop.Rooftop.core.model.translateLangOf
import gg.rooftop.Rooftop.core.model.translateTargetOf
import gg.rooftop.Rooftop.ui.i18n.APP_LANGUAGES
import gg.rooftop.Rooftop.ui.i18n.EnStrings
import gg.rooftop.Rooftop.ui.i18n.lookWordsFor
import gg.rooftop.Rooftop.ui.i18n.stringsFor
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class LookPageTest {
    private fun source(path: String): String =
        listOf(File("src/main/java/gg/rooftop/Rooftop/$path"), File("app/src/main/java/gg/rooftop/Rooftop/$path")).first { it.exists() }.readText()

    @Test
    fun `the page is said in the eleven languages`() {
        assertEquals(11, APP_LANGUAGES.size)
        val en = lookWordsFor(EnStrings)
        for (lang in APP_LANGUAGES.filter { it.code != "en" }) {
            val words = lookWordsFor(stringsFor(lang.code))
            assertNotEquals(lang.code, en.title, words.title)
            assertNotEquals(lang.code, en.languages, words.languages)
            assertNotEquals(lang.code, en.translateMessages, words.translateMessages)
            assertTrue(lang.code, words.automaticAbout("Français").contains("Français"))
        }
    }

    @Test
    fun `appearance, language and translation are on one page, and none is left in the profile or the chat`() {
        val look = source("ui/screens/LookScreen.kt")
        for (setting in listOf("onSetPalette", "onSetAmbiance", "onSetFontScale", "onSetChatStyleView", "onSetLanguage", "onSetTranslateOn", "onSetTranslateLang")) {
            assertTrue(setting, look.contains(setting))
            assertFalse(setting, source("ui/screens/ProfileScreen.kt").contains(setting))
        }
        val chat = source("ui/screens/ChatScreens.kt")
        assertFalse(chat.contains("TranslateSettingsSheet"))
        assertTrue(chat.contains("toggleAutoTranslate(isDm = false"))
        assertTrue(chat.contains("toggleAutoTranslate(isDm = true"))
    }

    @Test
    fun `without a choice the chat is translated into the app's language`() {
        assertEquals("fr", translateTargetOf(null, "fr"))
        assertEquals("pt", translateTargetOf(null, "pt-PT"))
        assertEquals("zh", translateTargetOf("", "zh-TW"))
        assertEquals("ja", translateTargetOf("ja", "fr"))
        for (lang in APP_LANGUAGES) assertEquals(lang.code.substringBefore('-'), translateTargetOf(null, lang.code))
    }

    @Test
    fun `a language kept by an older version that the server refuses counts as none`() {
        assertNull(translateLangOf("th"))
        assertNull(translateLangOf("sv"))
        assertEquals("en", translateTargetOf("sv", "en"))
        assertEquals("zh", translateLangOf("zh-CN")?.code)
        assertEquals(listOf("de", "zh", "en"), keepRecentLangs(listOf("zh-CN", "th", "zh-TW", "en"), "de"))
        assertEquals(4, keepRecentLangs(TRANSLATE_LANGS.map { it.code }).size)
    }

    @Test
    fun `a language is found by its own name, its French one, its English one or its code`() {
        for (asked in listOf("日本", "japonais", "Japanese", "ja")) assertTrue(asked, searchTranslateLangs(asked).any { it.code == "ja" })
        assertEquals(listOf("fr"), searchTranslateLangs("francais").map { it.code })
        assertEquals(TRANSLATE_LANGS, searchTranslateLangs(" "))
        assertTrue(searchTranslateLangs("zzz").isEmpty())
    }

    @Test
    fun `a private conversation is remembered apart from the rooms`() {
        assertEquals("dm:u1", autoTranslateKey(isDm = true, place = "ruche", target = "u1"))
        assertEquals("ruche:c1", autoTranslateKey(isDm = false, place = "ruche", target = "c1"))
    }

    @Test
    fun `a translated conversation asks for what others wrote in clear, the latest first`() {
        val said = listOf(
            ToTranslate(1, "Hello my friend", mine = false, encrypted = false),
            ToTranslate(2, "I wrote this one", mine = true, encrypted = false),
            ToTranslate(3, "This one is sealed", mine = false, encrypted = true),
            ToTranslate(4, "Mia pinned a message", mine = false, encrypted = false, system = true),
            ToTranslate(5, "https://rooftop.gg/i/ruche", mine = false, encrypted = false),
            ToTranslate(6, "See you tomorrow", mine = false, encrypted = false),
            ToTranslate(7, "Done before", mine = false, encrypted = false),
        )
        assertEquals(listOf(6L, 1L), toTranslateAmong(said) { it == 7L }.map { it.id })
        val many = (1L..60L).map { ToTranslate(it, "Message number $it", mine = false, encrypted = false) }
        val asked = toTranslateAmong(many) { false }
        assertEquals(TRANSLATE_BACKFILL_LIMIT, asked.size)
        assertEquals(60L, asked.first().id)
    }

    @Test
    fun `a message the server would read in part is never translated in part`() {
        val longest = "a ".repeat(499) + "ab"
        assertEquals(1000, longest.length)
        assertFalse(tooLongToTranslate(longest))
        assertFalse("blanks around do not count", tooLongToTranslate("\n  $longest  \n"))
        assertTrue(tooLongToTranslate(longest + "c"))
        // A long one does not take the place of one that can be: twenty short ones behind it are still asked for.
        val said = (1L..20L).map { ToTranslate(it, "Message number $it", mine = false, encrypted = false) } +
            (21L..40L).map { ToTranslate(it, longest + "c", mine = false, encrypted = false) }
        assertEquals((20L downTo 1L).toList(), toTranslateAmong(said) { false }.map { it.id })
        // By hand it is said, and nothing is cut before it leaves.
        val model = source("ui/RooftopViewModel.kt")
        assertFalse(model.contains("TRANSLATE_MAX_CHARS"))
        assertTrue(model.substringAfter("fun translateMessage(").substringBefore("viewModelScope.launch").contains("if (tooLongToTranslate(text)) return showToast("))
    }

    @Test
    fun `a link, a name or an emoji alone is not worth a translation`() {
        for (nothing in listOf("", "🔥🔥", "@Mia", "https://example.com/a/page", "k")) assertFalse(nothing, hasWordsToTranslate(nothing))
        assertTrue(hasWordsToTranslate("ok @Mia"))
        assertTrue(hasWordsToTranslate("元気"))
    }
}
