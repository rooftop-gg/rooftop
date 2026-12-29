package gg.rooftop.Rooftop.core.model

/** Of how many conversations the language of one's answers is kept. */
const val DRAFT_LANGS_MAX = 100

/** The language one answers in, by conversation, once [code] is chosen for [conversation]; null forgets it. The oldest goes first. */
fun withDraftLang(langs: Map<String, String>, conversation: String, code: String?): Map<String, String> {
    val lang = translateLangOf(code)?.code
    if (conversation.isEmpty() || langs[conversation] == lang) return langs
    if (lang == null) return langs - conversation
    val kept = if (conversation in langs) langs else langs.entries.toList().takeLast(DRAFT_LANGS_MAX - 1).associate { it.key to it.value }
    return kept + (conversation to lang)
}

/** What becomes of a draft whose translation was asked, as in `src/app/chat/translate.ts`. */
enum class DraftAnswer { REPLACE, ALREADY, LEAVE }

/** [asked] is what was sent, [now] what is written as the answer comes: words changed meanwhile are never written over. */
fun draftAnswer(asked: String, now: String, reply: TranslateReply): DraftAnswer = when {
    now != asked -> DraftAnswer.LEAVE
    reply.sameLanguage -> DraftAnswer.ALREADY
    else -> DraftAnswer.REPLACE
}

/**
 * What is known of a draft's conversation at one moment. [open]: still the one on screen. [told]: the server said, on this
 * connection, whether it is encrypted. [encrypted]: it is, or the words being written come from an encrypted message.
 */
data class DraftPlace(val open: Boolean, val told: Boolean, val encrypted: Boolean)

/** Why a draft stayed on this phone. */
enum class DraftStay { GONE, ENCRYPTED, UNKNOWN }

class DraftStayed(val why: DraftStay) : java.io.IOException(why.name)

/** Null when the words may go to the server in clear. What is not known counts as encrypted. */
fun draftStay(place: DraftPlace): DraftStay? = when {
    !place.open -> DraftStay.GONE
    place.encrypted -> DraftStay.ENCRYPTED
    !place.told -> DraftStay.UNKNOWN
    else -> null
}

/** Runs [send] only if the words may leave: asked first, and again after [prepare], which can take a while. */
suspend fun <P, T> sendDraft(place: () -> DraftPlace, prepare: suspend () -> P, send: suspend (P) -> T): T {
    draftStay(place())?.let { throw DraftStayed(it) }
    val ready = prepare()
    draftStay(place())?.let { throw DraftStayed(it) }
    return send(ready)
}

/** Why the server did not translate. */
enum class TranslateRefusal {
    BURST, DAY, EVERYONE, OTHER;

    companion object {
        fun of(status: Int, error: String?, reason: String?): TranslateRefusal = when {
            status != 429 -> OTHER
            error == "quota_global" -> EVERYONE
            reason == "burst" -> BURST
            else -> DAY
        }
    }
}

class TranslateRefused(val why: TranslateRefusal) : java.io.IOException(why.name)
