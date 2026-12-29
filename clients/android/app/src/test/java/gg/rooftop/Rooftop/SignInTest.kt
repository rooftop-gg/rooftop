package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.core.model.AccountInfo
import gg.rooftop.Rooftop.ui.SignIn
import gg.rooftop.Rooftop.ui.SignInRefusal
import gg.rooftop.Rooftop.ui.SignInRefusal.Asked
import gg.rooftop.Rooftop.ui.SignInRefusal.Trouble
import gg.rooftop.Rooftop.ui.i18n.APP_LANGUAGES
import gg.rooftop.Rooftop.ui.i18n.signInWordsFor
import gg.rooftop.Rooftop.ui.i18n.stringsFor
import gg.rooftop.Rooftop.ui.i18n.why
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The sign-in without its screen: the code as typed, the name as the server takes it, and why a step did not go through. */
class SignInTest {
    @Test
    fun theCodeKeepsSixDigitsHoweverTheyArePasted() {
        assertEquals("4", SignIn.nextCode("4", "4a", refusedCode = ""))
        assertEquals("482913", SignIn.nextCode("", "482 913", refusedCode = ""))
        assertEquals("482913", SignIn.nextCode("482913", "4829137", refusedCode = ""))
    }

    @Test
    fun afterARefusalTheNextDigitStartsAnotherCode() {
        assertEquals("7", SignIn.nextCode("482913", "4829137", refusedCode = "482913"))
        assertEquals("123456", SignIn.nextCode("482913", "482913123456", refusedCode = "482913"))
        assertEquals("48291", SignIn.nextCode("482913", "48291", refusedCode = "482913"))
        // Typed fast, all of them before the screen is drawn again: none is lost.
        assertEquals("123456", "123456".fold("482913") { shown, digit -> SignIn.nextCode(shown, shown + digit, refusedCode = "482913") })
    }

    @Test
    fun aNameIsThreeToSixteenUnicodeLettersWithoutMixedScriptSpoofing() {
        assertEquals(16, SignIn.PSEUDO_MAX)
        for (yes in listOf("Mia", "mia_01", "Zoé", "タロウ", "Kenta_健太", "민수01", "أحمد", "Иван", "a".repeat(16))) {
            assertTrue(yes, SignIn.pseudoFits(yes))
        }
        for (no in listOf("Mi", "_mia", "mia b", "Аyk", "Ρooftop", "a\u200Bbc", "a".repeat(17))) {
            assertFalse(no, SignIn.pseudoFits(no))
        }
    }

    @Test
    fun emailNormalizationAndValidationMatchServer() {
        assertEquals("user@gmail.com", SignIn.normalizeEmail("  User＠Gmail．com. "))
        assertEquals("user@outlook.fr", SignIn.normalizeEmail("user @outlook.fr"))
        assertTrue(SignIn.emailFits("user＠gmail．com."))
        assertFalse(SignIn.emailFits("user@gmail"))
        assertFalse(SignIn.emailFits("user@.com"))
        assertFalse(SignIn.emailFits("not-an-email"))
    }

    @Test
    fun theSlipsInAnAddress() {
        assertEquals("mia@gmail.com", SignIn.emailFix("mia@gmial.com"))
        assertEquals("mia@gmail.com", SignIn.emailFix("mia@gmxil.com"))
        for (fine in listOf("mia@gmail.com", "mia@ymail.com", "mia@example.com", "mia")) assertNull(fine, SignIn.emailFix(fine))
    }

    @Test
    fun theServersWordsAreRead() {
        val wrong = SignInRefusal.of(Asked.CODE, AccountInfo(error = "wrong", attemptsLeft = 2))
        assertEquals(SignInRefusal(Trouble.WRONG, Asked.CODE, attemptsLeft = 2), wrong)
        assertTrue(wrong.endsTheCode)
        assertEquals(Trouble.TAKEN, SignInRefusal.of(Asked.NAME, AccountInfo(error = "taken")).trouble)
        assertFalse("a code the server never heard can be sent again", SignInRefusal.of(Asked.CODE, AccountInfo(error = "down")).endsTheCode)
    }

    @Test
    fun whyItWasRefusedIsSaidInEveryLanguage() {
        val fr = signInWordsFor(stringsFor("fr"))
        assertEquals("Ce code ne marche pas (2 essais restants).", fr.why(SignInRefusal(Trouble.WRONG, Asked.CODE, attemptsLeft = 2)))
        assertEquals("Patiente 12 s avant de redemander un code.", fr.why(SignInRefusal(Trouble.BUSY, Asked.EMAIL, retryAfter = 12)))
        val en = signInWordsFor(stringsFor("en"))
        for (language in APP_LANGUAGES.map { it.code }) for (trouble in Trouble.entries) for (asked in Asked.entries) for (left in listOf(null, 1, 2)) {
            val refusal = SignInRefusal(trouble, asked, attemptsLeft = left, retryAfter = left)
            val said = signInWordsFor(stringsFor(language)).why(refusal)
            assertFalse(said, said.contains("{0}"))
            if (language != "en") assertNotEquals("$trouble in $language", en.why(refusal), said)
        }
    }

    /** An address is written on the phone in one place, once the code went through and the person asked for it. */
    @Test
    fun anAddressIsKeptOnlyWhenAsked() {
        val root = File("src/main/java/gg/rooftop/Rooftop").takeIf { it.isDirectory } ?: File("app/src/main/java/gg/rooftop/Rooftop")
        val model = File(root, "ui/RooftopViewModel.kt").readText()
        assertEquals(1, Regex("addRecentEmail\\(").findAll(model).count())
        assertTrue(model.contains("if (_ui.value.authRemember) prefs.addRecentEmail("))
        assertFalse(gg.rooftop.Rooftop.ui.RooftopUiState().authRemember)
    }
}
