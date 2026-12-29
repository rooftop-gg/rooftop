package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.core.model.AccountDevice
import gg.rooftop.Rooftop.ui.i18n.APP_LANGUAGES
import gg.rooftop.Rooftop.ui.i18n.EnStrings
import gg.rooftop.Rooftop.ui.i18n.accountStringsFor
import gg.rooftop.Rooftop.ui.i18n.stringsFor
import gg.rooftop.Rooftop.ui.screens.title
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Test

class AccountPageTest {
    @Test
    fun `a device shows the name given to it, or what it is`() {
        assertEquals("Salon", AccountDevice(id = "a", label = "Salon", kind = "web", os = "Linux").title())
        assertEquals("Safari · macOS", AccountDevice(id = "b", kind = "web", os = "macOS", browser = "Safari").title())
        assertEquals("Rooftop", AccountDevice(id = "c", kind = "desktop").title())
    }

    @Test
    fun `the page is said in every language`() {
        val en = accountStringsFor(EnStrings)
        for (lang in APP_LANGUAGES.filter { it.code != "en" }) {
            val words = accountStringsFor(stringsFor(lang.code))
            assertNotEquals(lang.code, en.whoCanWrite, words.whoCanWrite)
            assertNotEquals(lang.code, en.signOutOthers, words.signOutOthers)
            assertNotEquals(lang.code, en.notSaved, words.notSaved)
        }
    }
}
