package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.core.crypto.E2eeStepOutcomeDto
import gg.rooftop.Rooftop.ui.shouldToastKtAlert
import gg.rooftop.Rooftop.ui.i18n.APP_LANGUAGES
import gg.rooftop.Rooftop.ui.i18n.ktAlert
import gg.rooftop.Rooftop.ui.i18n.localizeServerError
import gg.rooftop.Rooftop.ui.i18n.stringsFor
import gg.rooftop.Rooftop.voice.WizzFeedback
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.abs

class ServerSettingsAndToastI18nTest {

    @Test
    fun aKeyTransparencyAlertIsToldFromItsCodeWithoutAnyId() {
        val json = Json { ignoreUnknownKeys = true }
        val detail = """["New device detected on your account in Key Transparency: ios-abc", "acc-1: device ios-abc key missing", "acc-1: E2EE (rate_limited)"]"""
        val codes = listOf("new_device", "mismatch", "proof_refused")
        // From the codes, and from the text alone when the library was built before them.
        val now = json.decodeFromString<E2eeStepOutcomeDto>("""{"kt_alerts": $detail, "kt_codes": ["new_device", "mismatch", "proof_refused"]}""")
        assertEquals(codes, now.ktAlertCodes())
        assertEquals(codes, json.decodeFromString<E2eeStepOutcomeDto>("""{"kt_alerts": $detail}""").ktAlertCodes())

        for (lang in APP_LANGUAGES) {
            val said = codes.map { stringsFor(lang.code).ktAlert(it) }
            assertEquals("one text per alert in ${lang.code}", 3, said.toSet().size)
            if (lang.code != "en") assertFalse("${lang.code} reads English", said.any { it in codes.map(stringsFor("en")::ktAlert) })
        }
        assertEquals("Un nouvel appareil s'est connecté à ton compte. Si ce n'est pas toi, vérifie tes appareils.", stringsFor("fr").ktAlert("new_device"))
        // A code we do not know yet is the one that must not be missed.
        assertEquals(stringsFor("en").ktMismatch, stringsFor("en").ktAlert("something_new"))
    }

    @Test
    fun placeNewDeviceSuppressedWhenHomeIsAuthoritativeButTamperAlertsAlwaysShow() {
        assertFalse(shouldToastKtAlert("new_device", isPlace = true, hasHomeE2ee = true))
        assertTrue(shouldToastKtAlert("new_device", isPlace = false, hasHomeE2ee = true))
        assertTrue(shouldToastKtAlert("new_device", isPlace = true, hasHomeE2ee = false))
        assertTrue(shouldToastKtAlert("mismatch", isPlace = true, hasHomeE2ee = true))
        assertTrue(shouldToastKtAlert("proof_refused", isPlace = true, hasHomeE2ee = true))
    }

    @Test
    fun serverErrorCodesAreLocalizedInsteadOfRawTokens() {
        val enBad = localizeServerError("bad", "en")
        assertFalse(enBad.equals("bad", ignoreCase = true))
        val enForbidden = localizeServerError("forbidden", "en")
        assertTrue(enForbidden.isNotBlank() && !enForbidden.equals("forbidden", ignoreCase = true))
        val frSlow = localizeServerError("slow", "fr")
        assertTrue(frSlow.contains("Doucement"))
    }

    @Test
    fun serverSettingsStringsExistInEverySupportedLanguage() {
        for (lang in APP_LANGUAGES) {
            val s = stringsFor(lang.code)
            assertTrue("serverSettings blank for ${lang.code}", s.serverSettings.isNotBlank())
            assertTrue("inviteCopiedToast blank for ${lang.code}", s.inviteCopiedToast.isNotBlank())
        }
    }

    @Test
    fun msnWizzAudioSynthesizesAudibleBoundedWaveform() {
        val pcm = WizzFeedback.synthesizeMsnWizzPcm(48_000)
        assertTrue(pcm.size in 28_000..32_000)
        var peak = 0
        var energy = 0.0
        for (sample in pcm) {
            val a = abs(sample.toInt())
            if (a > peak) peak = a
            energy += sample.toDouble() * sample.toDouble()
        }
        assertTrue("MSN wizz PCM must be audible", peak > 4_000 && energy > 1e8)
        assertTrue("MSN wizz PCM must never clip", peak <= 32_767)
    }
}
