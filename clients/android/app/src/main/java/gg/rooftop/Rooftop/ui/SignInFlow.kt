package gg.rooftop.Rooftop.ui

import gg.rooftop.Rooftop.core.model.AccountInfo
import java.text.Normalizer

/**
 * What the sign-in knows without a screen: the code as it is typed, the name the server takes, the address with a slip in it.
 * The web and the desktop keep the same rules (`shared/sign-in.ts`, `shared/email-typo.ts`).
 */
object SignIn {
    const val CODE_LENGTH = 6

    /** The longest name an account takes: `PSEUDO_RE`, on the server, refuses the next letter. */
    const val PSEUDO_MAX = 16

    private val PSEUDO = Regex("^[\\p{L}\\p{N}][\\p{L}\\p{N}_.-]{2,${PSEUDO_MAX - 1}}$")
    private val EMAIL_LOCAL = Regex("^[a-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}$")
    private val EMAIL_LABEL = Regex("^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$")
    private val EMAIL_TLD = Regex("^(?:[a-z]{2,63}|xn--[a-z0-9]{2,59})$")

    /**
     * The digits to show once the field holds [raw]. A full code takes no more, but after a refusal the next digit starts
     * a new one: nobody has to clear the six by hand. It takes the [refusedCode] itself, not whether the field is refused: a second
     * digit typed before the screen is drawn again is judged right.
     */
    fun nextCode(before: String, raw: String, refusedCode: String): String {
        val digits = raw.filter { it in '0'..'9' }
        val again = before.isNotEmpty() && before == refusedCode && digits.length > before.length && digits.startsWith(before)
        return (if (again) digits.drop(before.length) else digits).take(CODE_LENGTH)
    }

    /** Normalizes fullwidth IME punctuation (`＠`, `．`, `。`), spaces around `@`, and trailing dots on an email input. */
    fun normalizeEmail(raw: String): String {
        var s = raw
            .trim()
            .replace('\uFF20', '@')
            .replace('\uFF0E', '.')
            .replace('\u3002', '.')
            .lowercase()
        val at = s.indexOf('@')
        if (at >= 0) {
            s = s.substring(0, at).trimEnd() + "@" + s.substring(at + 1).trimStart()
        }
        return s.trimEnd('.')
    }

    /** Matches server `isValidEmail` so Android catches malformed addresses inline instead of sending failing OTP requests. */
    fun emailFits(raw: String): Boolean {
        val email = normalizeEmail(raw)
        if (email.isEmpty() || email.length > 254) return false
        val at = email.indexOf('@')
        if (at < 1 || at != email.lastIndexOf('@')) return false
        val local = email.substring(0, at)
        val domain = email.substring(at + 1)
        if (!EMAIL_LOCAL.matches(local) || local.startsWith('.') || local.endsWith('.') || ".." in local) return false
        if (domain.length > 253 || domain.startsWith('.') || domain.endsWith('.') || ".." in domain) return false
        val labels = domain.split('.')
        if (labels.size < 2 || !EMAIL_TLD.matches(labels.last())) return false
        return labels.all { EMAIL_LABEL.matches(it) }
    }

    /** Rejects mixed Latin/Cyrillic/Greek homoglyph combinations while allowing single-script and Latin+CJK handles. */
    fun hasConfusableMixedScripts(name: String): Boolean {
        var latin = false
        var cyrillic = false
        var greek = false
        for (ch in name) {
            val cp = ch.code
            when {
                cp in 0x0041..0x005A || cp in 0x0061..0x007A || cp in 0x00C0..0x024F || cp in 0x1E00..0x1EFF -> latin = true
                cp in 0x0400..0x052F -> cyrillic = true
                cp in 0x0370..0x03FF -> greek = true
            }
        }
        return (latin && cyrillic) || (latin && greek) || (cyrillic && greek)
    }

    /** Whether the server would take this name: 3 to 16 Unicode letters/digits plus `_ . -`, without mixed-script spoofing. */
    fun pseudoFits(name: String): Boolean {
        val clean = Normalizer.normalize(name.trim(), Normalizer.Form.NFC)
        return PSEUDO.matches(clean) && !hasConfusableMixedScripts(clean)
    }

    /** The address meant, when its domain is a slip on a common one. */
    fun emailFix(raw: String): String? {
        val parts = raw.trim().lowercase().split("@")
        if (parts.size != 2 || parts[0].isEmpty()) return null
        val (who, domain) = parts
        if ('.' !in domain || domain in MAJOR_DOMAINS || domain in OTHER_DOMAINS) return null
        TYPOS[domain]?.let { return "$who@$it" }
        val name = domain.substringBefore('.')
        val end = domain.substringAfter('.')
        if (domain.length < 6 || name.length < 4 || end.isEmpty()) return null
        return MAJOR_DOMAINS.firstOrNull { it.length >= 7 && it.substringAfter('.') == end && oneSlip(name, it.substringBefore('.')) }?.let { "$who@$it" }
    }

    /** One letter changed, added, missing, or two neighbours swapped. */
    private fun oneSlip(a: String, b: String): Boolean {
        if (a.length == b.length) {
            val off = a.indices.filter { a[it] != b[it] }
            return off.size == 1 || (off.size == 2 && off[1] == off[0] + 1 && a[off[0]] == b[off[1]] && a[off[1]] == b[off[0]])
        }
        val (short, long) = if (a.length < b.length) a to b else b to a
        if (long.length != short.length + 1) return false
        val same = short.commonPrefixWith(long).length
        return short.substring(same) == long.substring(same + 1)
    }

    private val TYPOS = mapOf(
        "gmial.com" to "gmail.com", "gamil.com" to "gmail.com", "gmal.com" to "gmail.com",
        "gnail.com" to "gmail.com", "gmaill.com" to "gmail.com", "gmai.com" to "gmail.com",
        "gmaul.com" to "gmail.com", "gmil.com" to "gmail.com", "gimail.com" to "gmail.com",
        "gmail.co" to "gmail.com", "gmail.con" to "gmail.com", "gmail.cm" to "gmail.com", "gmail.om" to "gmail.com",
        "gmail.cim" to "gmail.com", "gmail.fr" to "gmail.com", "gmail.cpm" to "gmail.com",
        "outlok.com" to "outlook.com", "outllok.com" to "outlook.com", "outloo.com" to "outlook.com",
        "outloook.com" to "outlook.com", "outlook.con" to "outlook.com", "outlook.co" to "outlook.com",
        "outlook.cm" to "outlook.com", "outlok.fr" to "outlook.fr", "outlok.jp" to "outlook.jp",
        "hotmial.com" to "hotmail.com", "hotmal.com" to "hotmail.com", "hotamil.com" to "hotmail.com",
        "hotmaill.com" to "hotmail.com", "hotmail.con" to "hotmail.com", "hotmail.co" to "hotmail.com",
        "hotmial.fr" to "hotmail.fr", "hotmal.fr" to "hotmail.fr", "live.con" to "live.com",
        "iclod.com" to "icloud.com", "icoud.com" to "icloud.com", "iclould.com" to "icloud.com",
        "icluod.com" to "icloud.com", "icloud.con" to "icloud.com", "icloud.co" to "icloud.com",
        "protonmial.com" to "protonmail.com", "protonmal.com" to "protonmail.com",
        "protonmail.con" to "protonmail.com", "proton.em" to "proton.me", "protn.me" to "proton.me",
        "yaho.com" to "yahoo.com", "yahooo.com" to "yahoo.com", "yhoo.com" to "yahoo.com",
        "yahoo.con" to "yahoo.com", "yaho.fr" to "yahoo.fr", "yahoo.co.j" to "yahoo.co.jp",
        "yaho.co.jp" to "yahoo.co.jp", "orang.fr" to "orange.fr", "ornage.fr" to "orange.fr",
        "wanado.fr" to "wanadoo.fr", "lapost.net" to "laposte.net", "free.f" to "free.fr",
        "navre.com" to "naver.com", "naver.con" to "naver.com", "qq.con" to "qq.com", "qq.cm" to "qq.com",
    )

    private val MAJOR_DOMAINS = listOf(
        "gmail.com", "outlook.com", "outlook.fr", "outlook.jp", "hotmail.com", "hotmail.fr", "icloud.com",
        "proton.me", "protonmail.com", "yahoo.com", "yahoo.fr", "yahoo.co.jp", "naver.com", "orange.fr",
        "wanadoo.fr", "laposte.net", "free.fr", "sfr.fr", "live.com", "live.fr", "qq.com", "163.com", "web.de",
        "gmx.de", "t-online.de",
    )

    /** Real domains one letter away from a common one: left alone. */
    private val OTHER_DOMAINS = setOf(
        "mail.com", "ymail.com", "email.com", "gmx.com", "gmx.net", "gmx.fr", "gmx.at", "gmx.ch", "msn.com",
        "me.com", "mac.com", "pm.me", "inbox.com", "fastmail.com", "hey.com", "aol.com", "zoho.com", "mail.ru",
        "yandex.ru", "yandex.com", "googlemail.com", "hotmail.co.uk", "outlook.de", "outlook.es", "yahoo.de",
        "yahoo.es", "yahoo.co.uk", "live.de", "live.co.uk", "live.jp", "icloud.fr", "126.com", "sina.com",
        "foxmail.com",
    )
}

/** Why a step of the sign-in did not go through, read from the server's one word; the screen says it in its language. */
data class SignInRefusal(val trouble: Trouble, val asked: Asked, val attemptsLeft: Int? = null, val retryAfter: Int? = null) {
    /** What was asked: the same silence does not read the same at each step. */
    enum class Asked { EMAIL, CODE, NAME }

    enum class Trouble { BAD_EMAIL, DISPOSABLE, NO_MAIL, NOT_ACCEPTED, WRONG, EXPIRED, TOO_MANY_TRIES, BUSY, TAKEN, RESERVED, CHARS, SIGNED_OUT, DOWN }

    /** A code the server knows to be wrong is not sent twice; one it never heard can be. */
    val endsTheCode: Boolean get() = trouble == Trouble.WRONG || trouble == Trouble.EXPIRED || trouble == Trouble.TOO_MANY_TRIES

    companion object {
        fun of(asked: Asked, answer: AccountInfo): SignInRefusal {
            val trouble = when (answer.error) {
                "disposable" -> Trouble.DISPOSABLE
                "no_mx" -> Trouble.NO_MAIL
                "invalid" -> Trouble.NOT_ACCEPTED
                "wrong" -> Trouble.WRONG
                "expired" -> Trouble.EXPIRED
                "max_attempts" -> Trouble.TOO_MANY_TRIES
                "busy" -> Trouble.BUSY
                "taken" -> Trouble.TAKEN
                "reserved" -> Trouble.RESERVED
                "chars" -> Trouble.CHARS
                "signed out" -> Trouble.SIGNED_OUT
                else -> Trouble.DOWN
            }
            return SignInRefusal(trouble, asked, answer.attemptsLeft, answer.retryAfter)
        }
    }
}
