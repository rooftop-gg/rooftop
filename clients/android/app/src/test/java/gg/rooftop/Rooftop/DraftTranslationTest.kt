package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.core.model.DRAFT_LANGS_MAX
import gg.rooftop.Rooftop.core.model.DraftAnswer
import gg.rooftop.Rooftop.core.model.DraftPlace
import gg.rooftop.Rooftop.core.model.DraftStay
import gg.rooftop.Rooftop.core.model.DraftStayed
import gg.rooftop.Rooftop.core.model.TranslateRefusal
import gg.rooftop.Rooftop.core.model.TranslateReply
import gg.rooftop.Rooftop.core.model.draftAnswer
import gg.rooftop.Rooftop.core.model.sendDraft
import gg.rooftop.Rooftop.core.model.withDraftLang
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Test

/** An answer translated before it is sent, held to `src/app/chat/translate.ts`. */
class DraftTranslationTest {
    @Test
    fun eachConversationKeepsItsLanguage() {
        val two = withDraftLang(withDraftLang(emptyMap(), "dm:a", "pt-PT"), "dm:b", "de")
        assertEquals(mapOf("dm:a" to "pt", "dm:b" to "de"), two)
        assertEquals(mapOf("dm:b" to "de"), withDraftLang(two, "dm:a", null))
        assertEquals("one the server does not take is none", mapOf("dm:a" to "pt"), withDraftLang(two, "dm:b", "xx"))
        val full = (1..DRAFT_LANGS_MAX).fold(emptyMap<String, String>()) { langs, n -> withDraftLang(langs, "dm:$n", "de") }
        val more = withDraftLang(full, "dm:new", "ja")
        assertEquals(DRAFT_LANGS_MAX, more.size)
        assertEquals("dm:2", more.keys.first())
    }

    @Test
    fun wordsChangedMeanwhileAreNeverWrittenOver() {
        assertEquals(DraftAnswer.REPLACE, draftAnswer("salut", "salut", TranslateReply("hi")))
        assertEquals(DraftAnswer.LEAVE, draftAnswer("salut", "salut toi", TranslateReply("hi")))
        assertEquals(DraftAnswer.LEAVE, draftAnswer("salut", "", TranslateReply("hi", sameLanguage = true)))
        assertEquals(DraftAnswer.ALREADY, draftAnswer("hi", "hi", TranslateReply("hi", sameLanguage = true)))
    }

    private val clear = DraftPlace(open = true, told = true, encrypted = false)

    /** Why the words stayed, null when they left. [then] is what becomes of the conversation while the pass is asked for. */
    private fun stay(before: DraftPlace, then: DraftPlace = before): DraftStay? = runBlocking {
        var place = before
        var sent = 0
        val why = try {
            sendDraft({ place }, { place = then }) { sent++ }
            null
        } catch (kept: DraftStayed) {
            kept.why
        }
        assertEquals(if (why == null) 1 else 0, sent)
        why
    }

    @Test
    fun aDraftInClearLeaves() = assertEquals(null, stay(clear))

    @Test
    fun aDraftOfAnEncryptedConversationNeverLeaves() = assertEquals(DraftStay.ENCRYPTED, stay(clear.copy(encrypted = true)))

    @Test
    fun aConversationEncryptedMeanwhileKeepsItsDraft() = assertEquals(DraftStay.ENCRYPTED, stay(clear, clear.copy(encrypted = true)))

    @Test
    fun whatIsNotKnownYetCountsAsEncrypted() {
        assertEquals(DraftStay.UNKNOWN, stay(clear.copy(told = false)))
        assertEquals("the connection fell meanwhile", DraftStay.UNKNOWN, stay(clear, clear.copy(told = false)))
    }

    @Test
    fun aConversationLeftMeanwhileKeepsItsDraft() = assertEquals(DraftStay.GONE, stay(clear, clear.copy(open = false)))

    @Test
    fun aRefusalSaysWhy() {
        assertEquals(TranslateRefusal.EVERYONE, TranslateRefusal.of(429, "quota_global", null))
        assertEquals(TranslateRefusal.BURST, TranslateRefusal.of(429, "quota_user", "burst"))
        assertEquals(TranslateRefusal.DAY, TranslateRefusal.of(429, "quota_user", "daily"))
        assertEquals(TranslateRefusal.OTHER, TranslateRefusal.of(502, "quota_global", "burst"))
    }
}
