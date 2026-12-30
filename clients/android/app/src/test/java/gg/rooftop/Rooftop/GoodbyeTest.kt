package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.core.model.AccountInfo
import gg.rooftop.Rooftop.core.model.GOODBYE_REASONS
import gg.rooftop.Rooftop.core.model.GOODBYE_WHY_MAX
import gg.rooftop.Rooftop.core.model.Goodbye
import gg.rooftop.Rooftop.core.model.GoodbyeAnswer
import gg.rooftop.Rooftop.ui.i18n.APP_LANGUAGES
import gg.rooftop.Rooftop.ui.i18n.EnStrings
import gg.rooftop.Rooftop.ui.i18n.goodbyeWordsFor
import gg.rooftop.Rooftop.ui.i18n.signInWordsFor
import gg.rooftop.Rooftop.ui.i18n.stringsFor
import gg.rooftop.Rooftop.ui.screens.goodbyeNote
import gg.rooftop.Rooftop.ui.screens.goodbyeRefusal
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class GoodbyeTest {
    private val words = goodbyeWordsFor(EnStrings)
    private val json = Json { ignoreUnknownKeys = true }

    private fun source(path: String) = listOf("src/main", "app/src/main", "clients/android/app/src/main")
        .map { File("$it/java/gg/rooftop/Rooftop/$path") }.first { it.isFile }.readText()

    @Test
    fun `saying nothing sends what older apps send`() {
        assertEquals("{}", GoodbyeAnswer().body())
        assertEquals("{}", GoodbyeAnswer().written("  \n ").body())
        assertFalse(GoodbyeAnswer().written("  \n ").given)
    }

    @Test
    fun `an answer sends its reasons and its words, trimmed`() {
        val said = GoodbyeAnswer().toggled("trying").toggled("bugs").toggled("friends").toggled("friends").written(" too \"loud\" ")
        assertTrue(said.given)
        assertEquals("""{"reasons":["bugs","trying"],"why":"too \"loud\""}""", said.body())
        assertEquals("""{"reasons":["missing"]}""", GoodbyeAnswer().toggled("missing").body())
        assertEquals("""{"why":"no"}""", GoodbyeAnswer().written("no").body())
        assertEquals(listOf("friends", "bugs", "complicated", "missing", "trying"), GOODBYE_REASONS)
    }

    @Test
    fun `what is written stops at 500 characters, never through an emoji`() {
        assertEquals(500, GOODBYE_WHY_MAX)
        assertEquals(500, GoodbyeAnswer().written("a".repeat(501)).why.length)
        assertEquals("a".repeat(499), GoodbyeAnswer().written("a".repeat(499) + "\uD83D\uDE00").why)
    }

    @Test
    fun `only a service that asks why gets the question`() {
        fun read(goodbye: String) = json.decodeFromString<AccountInfo>("""{"signedIn":true$goodbye}""").goodbye
        assertNull(read(""))
        assertEquals(Goodbye(mail = true), read(""","goodbye":{"mail":true}"""))
        assertEquals(Goodbye(mail = false), read(""","goodbye":{"mail":false,"later":1}"""))
        assertNull("A read that failed asks nothing", AccountInfo(down = true).goodbye)
    }

    @Test
    fun `the note tells the truth about the email`() {
        val said = GoodbyeAnswer().toggled("bugs")
        assertEquals(words.noteMail, goodbyeNote(Goodbye(true), GoodbyeAnswer(), words))
        assertEquals(words.noteMail, goodbyeNote(Goodbye(true), GoodbyeAnswer().written("  "), words))
        assertEquals(words.noteNoMail, goodbyeNote(Goodbye(true), said, words))
        assertNull(goodbyeNote(Goodbye(false), GoodbyeAnswer(), words))
        assertNull(goodbyeNote(Goodbye(false), said, words))
    }

    @Test
    fun `a refusal is said in words, never by its code`() {
        assertEquals(signInWordsFor(EnStrings).signedOut, goodbyeRefusal("stale", EnStrings))
        assertEquals(EnStrings.errorGeneric, goodbyeRefusal("http_500", EnStrings))
        assertEquals(EnStrings.errorGeneric, goodbyeRefusal(null, EnStrings))
    }

    @Test
    fun `it is said in every language`() {
        assertEquals(11, APP_LANGUAGES.map { goodbyeWordsFor(stringsFor(it.code)) }.toSet().size)
        for (lang in APP_LANGUAGES) {
            val said = goodbyeWordsFor(stringsFor(lang.code))
            val reasons = GOODBYE_REASONS.map(said::reason)
            assertEquals(lang.code, 5, reasons.toSet().size)
            assertTrue(lang.code, reasons.none { it in GOODBYE_REASONS })
            for (text in reasons + listOf(said.why, said.optional, said.placeholder, said.noteMail, said.noteNoMail, said.deleted, said.thanks)) assertTrue(lang.code, text.isNotBlank())
            if (lang.code != "en") {
                assertNotEquals(lang.code, words.why, said.why)
                assertNotEquals(lang.code, words.noteMail, said.noteMail)
                assertNotEquals(lang.code, words.deleted, said.deleted)
            }
        }
    }

    @Test
    fun `the answer leaves with the deletion, and only the request holds the window`() {
        val deleting = source("ui/RooftopViewModel.kt").substringAfter("fun deleteAccount(").substringBefore("\n    }\n")
        assertTrue(deleting.contains("http.deleteAccount(answer,"))
        for (step in listOf("leaveVoice()", "unregisterPushDevice")) assertTrue("A refusal cuts nothing: $step", deleting.indexOf(step) > deleting.indexOf("res.onSuccess {"))
        assertTrue("The next sign-in opens on the home", source("ui/RooftopApp.kt").substringAfter("onDeleteAccount = ").substringBefore("onDone(").contains("subScreen = ProfileSubScreen.NONE"))
        assertTrue("Said once signed out, or it would be wiped", deleting.indexOf("showToast(") > deleting.indexOf("resetToSignedOutState()"))
        val sheet = source("ui/screens/GoodbyeSheet.kt")
        assertTrue(sheet.contains("locked = busy"))
        assertFalse("The delete button never waits for an answer", sheet.substringAfter("SheetButton(strings.deleteAccountConfirm").substringBefore(") {").contains("enabled"))
    }

    /** The count of messages starting over could give the next one the number of the last shown: it would stay unseen. */
    @Test
    fun `signing out counts its messages on`() {
        val reset = source("ui/RooftopViewModel.kt").substringAfter("private fun resetToSignedOutState()").substringBefore("\n    }\n")
        assertTrue(reset.contains("toastSeq = it.toastSeq"))
    }
}
