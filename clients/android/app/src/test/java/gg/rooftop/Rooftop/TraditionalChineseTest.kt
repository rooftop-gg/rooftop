package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.ui.i18n.APP_LANGUAGES
import gg.rooftop.Rooftop.ui.i18n.isRtlLanguage
import gg.rooftop.Rooftop.ui.i18n.stringsFor
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class TraditionalChineseTest {

    @Test
    fun zhTwIsListedInAppLanguages() {
        val entry = APP_LANGUAGES.firstOrNull { it.code == "zh-TW" }
        assertTrue("zh-TW must be listed in APP_LANGUAGES", entry != null)
        assertEquals("繁體中文", entry?.label)
    }

    @Test
    fun zhTwLocaleVariantsResolveToTraditionalChinese() {
        val tw = stringsFor("zh-TW")
        val cn = stringsFor("zh-CN")
        assertEquals("首頁", tw.tabHome)
        assertEquals("伺服器", tw.tabServers)
        assertEquals("繁體中文", APP_LANGUAGES.first { it.code == "zh-TW" }.label)
        assertNotEquals("zh-TW and zh-CN must have distinct scripts", cn.tabServers, tw.tabServers)
        assertEquals(tw.tabServers, stringsFor("zh_TW").tabServers)
        assertEquals(tw.tabServers, stringsFor("zh-HK").tabServers)
        assertEquals(tw.tabServers, stringsFor("zh-MO").tabServers)
        assertEquals(tw.tabServers, stringsFor("zh-Hant").tabServers)
        assertEquals(tw.tabServers, stringsFor("zh-Hant-TW").tabServers)
        assertEquals(cn.tabServers, stringsFor("zh-CN").tabServers)
        assertEquals(cn.tabServers, stringsFor("zh").tabServers)
        assertFalse(isRtlLanguage("zh-TW"))
    }
}
