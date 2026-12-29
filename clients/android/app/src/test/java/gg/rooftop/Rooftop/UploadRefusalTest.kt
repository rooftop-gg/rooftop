package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.core.net.UploadRefusal
import gg.rooftop.Rooftop.core.net.uploadRefusal
import gg.rooftop.Rooftop.ui.i18n.APP_LANGUAGES
import gg.rooftop.Rooftop.ui.i18n.said
import gg.rooftop.Rooftop.ui.i18n.stringsFor
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Test

class UploadRefusalTest {

    @Test
    fun theServersCodeSaysWhy() {
        fun of(status: Int, code: String) = uploadRefusal("upload_http_$status: {\"error\":\"x\",\"code\":\"$code\"}")
        assertEquals(UploadRefusal.UNCHECKED, of(503, "scan_unavailable"))
        assertEquals(UploadRefusal.MALWARE, of(422, "malware"))
        assertEquals(UploadRefusal.ACTIVE, of(422, "active_content"))
        assertEquals(UploadRefusal.LOCKED, of(422, "archive_threat"))
        assertEquals(UploadRefusal.BLOCKED, of(422, "later_code"))
        assertEquals(UploadRefusal.BAD_TYPE, of(415, "file_type_unsupported"))
        assertEquals(UploadRefusal.TOO_LARGE, of(413, "file_too_large"))
        // A server from before the codes, a busy one, and what is no refusal.
        assertEquals(UploadRefusal.UNCHECKED, uploadRefusal("upload_http_503: {\"error\":\"antivirus unavailable\"}"))
        assertNull(uploadRefusal("upload_http_503: {\"error\":\"server busy, retry shortly\"}"))
        assertNull(uploadRefusal("timeout"))
        assertNull(uploadRefusal(null))
    }

    @Test
    fun everyRefusalIsSaidInEveryLanguageWithoutJargon() {
        val english = stringsFor("en")
        for (refusal in UploadRefusal.entries) {
            for ((code, _) in APP_LANGUAGES) {
                val words = refusal.said(stringsFor(code))
                assertFalse("$refusal $code", Regex("antivirus|clamd|\\b(4|5)\\d\\d\\b", RegexOption.IGNORE_CASE).containsMatchIn(words))
                if (!code.startsWith("en")) assertNotEquals("$refusal $code", refusal.said(english), words)
            }
        }
    }
}
