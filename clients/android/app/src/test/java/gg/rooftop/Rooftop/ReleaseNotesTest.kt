package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.core.net.RooftopHttp
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ReleaseNotesTest {
    @Test
    fun aLineAboutAnotherAppIsNotShown() {
        for (on in listOf(null, "all", "phones", "android", "web android")) assertTrue("$on", RooftopHttp.isForAndroid(on))
        for (on in listOf("ios", "desktop", "web mac", "linux")) assertFalse(on, RooftopHttp.isForAndroid(on))
    }

    @Test
    fun aVersionThisPhoneDoesNotHaveIsNotShown() {
        assertTrue(RooftopHttp.isHere("3219", "3219"))
        assertTrue(RooftopHttp.isHere("2996", "3219"))
        assertFalse(RooftopHttp.isHere("3232", "3219"))
        assertTrue(RooftopHttp.isHere("3232", "dev"))
    }

    @Test
    fun parsesAllLocalesAndNeverTriggersAutoPopupOnSilentBuilds() {
        val raw = """
            [
              {
                "version": "3520",
                "date": "2026-12-26",
                "on": { "new": ["android"] },
                "fr": { "new": ["Futur."] },
                "en": { "new": ["Future."] }
              },
              {
                "version": "3500",
                "date": "2026-12-25",
                "on": { "new": ["desktop"] },
                "fr": { "new": ["Bureau seul."] },
                "en": { "new": ["Desktop only."] }
              },
              {
                "version": "3499",
                "date": "2026-12-25",
                "on": { "new": ["phones", "desktop"] },
                "fr": { "new": ["Caméra native.", "Autre."] },
                "en": { "new": ["Native camera.", "Other."] },
                "i18n": {
                  "ja": { "new": ["ネイティブカメラ。", "その他。"] },
                  "es": { "new": ["Cámara nativa.", "Otro."] }
                }
              }
            ]
        """.trimIndent()

        val jaNotes = RooftopHttp.parseReleaseNotes(raw, "ja", "3505")
        assertEquals(1, jaNotes.size)
        assertEquals("3499", jaNotes[0].version)
        assertEquals(listOf("ネイティブカメラ。"), jaNotes[0].newItems)

        val es419Notes = RooftopHttp.parseReleaseNotes(raw, "es-419", "3505")
        assertEquals(listOf("Cámara nativa."), es419Notes[0].newItems)

        // Jumping 3500 -> 3505 when newest Android note is 3499 must NOT auto-open What's New.
        assertFalse(RooftopHttp.hasUnseenNotes(jaNotes, "3500", "3505"))
        // Jumping 3412 -> 3505 includes 3499 -> MUST auto-open once.
        assertTrue(RooftopHttp.hasUnseenNotes(jaNotes, "3412", "3505"))
    }
}
