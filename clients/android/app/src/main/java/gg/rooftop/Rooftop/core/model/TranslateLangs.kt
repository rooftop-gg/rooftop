package gg.rooftop.Rooftop.core.model

import java.text.Normalizer

/** A language the chat can be translated into. */
data class TranslateLang(val code: String, val native: String, val english: String, val aliases: List<String> = emptyList())

/** The ones the server takes, in the order of `shared/translate.ts` (`shared/translate-phones.test.ts` compares them). */
val TRANSLATE_LANGS = listOf(
    TranslateLang("fr", "Français", "French"),
    TranslateLang("en", "English", "English", listOf("anglais")),
    TranslateLang("es", "Español", "Spanish", listOf("espagnol")),
    TranslateLang("pt", "Português", "Portuguese", listOf("portugais", "br")),
    TranslateLang("de", "Deutsch", "German", listOf("allemand")),
    TranslateLang("tr", "Türkçe", "Turkish", listOf("turc")),
    TranslateLang("it", "Italiano", "Italian", listOf("italien")),
    TranslateLang("nl", "Nederlands", "Dutch", listOf("neerlandais")),
    TranslateLang("pl", "Polski", "Polish", listOf("polonais")),
    TranslateLang("ru", "Русский", "Russian", listOf("russe")),
    TranslateLang("uk", "Українська", "Ukrainian", listOf("ukrainien", "ua")),
    TranslateLang("ar", "العربية", "Arabic", listOf("arabe")),
    TranslateLang("ja", "日本語", "Japanese", listOf("japonais", "jp")),
    TranslateLang("ko", "한국어", "Korean", listOf("coreen", "kr")),
    TranslateLang("zh", "中文", "Chinese", listOf("chinois", "cn", "mandarin")),
    TranslateLang("hi", "हिन्दी", "Hindi", listOf("in")),
    TranslateLang("vi", "Tiếng Việt", "Vietnamese", listOf("vietnamien", "vn")),
    TranslateLang("id", "Bahasa Indonesia", "Indonesian", listOf("indonesien")),
)

/** How many languages lately chosen are offered first. */
const val TRANSLATE_RECENT_MAX = 4

/** What the server reads of one message. */
const val TRANSLATE_MAX_CHARS = 1000

/** Never its beginning alone: nothing would say that the rest is missing. */
fun tooLongToTranslate(text: String): Boolean = text.trim().length > TRANSLATE_MAX_CHARS

/** How many messages are asked for together. */
const val TRANSLATE_AT_ONCE = 4

/** How many of the last messages are translated when a conversation starts being so, as on the web. */
const val TRANSLATE_BACKFILL_LIMIT = 20

/** The language named by a code (`pt-PT`, `zh_TW`, `FR`), or null when the server does not take it. */
fun translateLangOf(raw: String?): TranslateLang? {
    val primary = raw?.trim()?.lowercase()?.split('-', '_')?.firstOrNull().orEmpty()
    return TRANSLATE_LANGS.firstOrNull { it.code == primary }
}

/** The language to translate into: the one chosen, else the app's own. */
fun translateTargetOf(chosen: String?, appLang: String): String =
    (translateLangOf(chosen) ?: translateLangOf(appLang))?.code ?: "en"

/** The ones chosen lately, [picked] first. */
fun keepRecentLangs(current: List<String>, picked: String? = null): List<String> =
    (listOfNotNull(picked) + current).mapNotNull { translateLangOf(it)?.code }.distinct().take(TRANSLATE_RECENT_MAX)

private fun folded(text: String): String =
    Normalizer.normalize(text, Normalizer.Form.NFD).replace(Regex("[\\u0300-\\u036f]"), "").lowercase().trim()

/** By its own name, its French or English one, or its code; accents do not count. */
fun searchTranslateLangs(query: String): List<TranslateLang> {
    val asked = folded(query)
    if (asked.isEmpty()) return TRANSLATE_LANGS
    return TRANSLATE_LANGS.filter { lang -> (listOf(lang.code, lang.native, lang.english) + lang.aliases).any { asked in folded(it) } }
}

/** What a conversation translated as a whole is remembered by. */
fun autoTranslateKey(isDm: Boolean, place: String, target: String): String = if (isDm) "dm:$target" else "$place:$target"

private val NOT_WORDS = Regex("""https?://\S+|@[A-Za-z0-9_.-]{2,32}""")

/** Whether there is a sentence to translate: a link, a name or an emoji alone would spend the day's allowance for nothing. */
fun hasWordsToTranslate(text: String): Boolean = NOT_WORDS.replace(text, " ").count { it.isLetter() } >= 2

/** One message, as the translation of a whole conversation looks at it. */
data class ToTranslate(val id: Long, val text: String, val mine: Boolean, val encrypted: Boolean, val system: Boolean = false)

/**
 * The messages to translate by themselves among [messages], the latest first: the words of others, that came in clear and that the
 * server reads whole.
 * [known] says the ones already done or on their way.
 */
fun toTranslateAmong(messages: List<ToTranslate>, known: (Long) -> Boolean): List<ToTranslate> =
    messages.sortedByDescending { it.id }
        .filter { !it.mine && !it.encrypted && !it.system && it.id > 0 && hasWordsToTranslate(it.text) && !tooLongToTranslate(it.text) && !known(it.id) }
        .take(TRANSLATE_BACKFILL_LIMIT)
