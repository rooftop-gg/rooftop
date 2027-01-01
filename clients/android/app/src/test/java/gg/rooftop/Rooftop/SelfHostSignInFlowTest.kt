package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.core.model.PendingSelfHost
import gg.rooftop.Rooftop.core.model.SavedCustomServer
import gg.rooftop.Rooftop.core.model.SelfHostAuthMethods
import gg.rooftop.Rooftop.core.model.SelfHostAuthMode
import gg.rooftop.Rooftop.core.model.SelfHostTyped
import gg.rooftop.Rooftop.core.model.firstSelfHostMode
import gg.rooftop.Rooftop.core.model.normalizeCustomServers
import gg.rooftop.Rooftop.core.model.selfHostModes
import gg.rooftop.Rooftop.core.net.RooftopHttp
import gg.rooftop.Rooftop.core.model.AccountInfo
import gg.rooftop.Rooftop.ui.AuthStep
import gg.rooftop.Rooftop.ui.MainTab
import gg.rooftop.Rooftop.ui.RooftopUiState
import gg.rooftop.Rooftop.ui.SELF_HOST_ASKS
import gg.rooftop.Rooftop.ui.adjacentTab
import gg.rooftop.Rooftop.ui.doorWords
import gg.rooftop.Rooftop.ui.i18n.APP_LANGUAGES
import gg.rooftop.Rooftop.ui.i18n.selfHostWordsFor
import gg.rooftop.Rooftop.ui.i18n.stringsFor
import gg.rooftop.Rooftop.ui.selfHostMissing
import gg.rooftop.Rooftop.ui.selfHostRefusal
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Signing in on a self-hosted server: what is asked, and what is said when it does not open. */
class SelfHostSignInFlowTest {
    private val en = selfHostWordsFor(stringsFor("en"))
    private val both = SelfHostAuthMethods()

    private fun pending(
        mode: SelfHostAuthMode = SelfHostAuthMode.SIGN_IN,
        account: Boolean = true,
        password: Boolean = false,
        codeSent: Boolean = false,
        cookie: String? = null,
    ) = PendingSelfHost(base = "https://chat.example", name = "Clan", needsAccount = account, needsPassword = password, mode = mode, codeSent = codeSent, cookie = cookie)

    private fun missing(pending: PendingSelfHost, typed: SelfHostTyped) = selfHostMissing(pending, typed, en, "password?")

    @Test
    fun `a server says which ways in it offers, and one that does not offers them all`() {
        fun auth(said: String) = RooftopHttp.parseStandaloneRooftopInfo("""{"app":"rooftop","name":"Clan"$said}""")!!.auth
        assertEquals(both, auth(""))
        assertEquals(SelfHostAuthMethods(emailCode = false), auth(""","auth":{"emailCode":false,"emailPassword":true}"""))
        assertEquals(SelfHostAuthMethods(emailPassword = false), auth(""","auth":{"emailPassword":false}"""))
        assertEquals(both, auth(""","auth":"yes""""))
        assertEquals(listOf(SelfHostAuthMode.SIGN_IN, SelfHostAuthMode.SIGN_UP, SelfHostAuthMode.EMAIL_CODE), selfHostModes(both))
        assertEquals(listOf(SelfHostAuthMode.SIGN_IN, SelfHostAuthMode.SIGN_UP), selfHostModes(SelfHostAuthMethods(emailCode = false)))
        // Never a card with no way in.
        assertEquals(listOf(SelfHostAuthMode.EMAIL_CODE), selfHostModes(SelfHostAuthMethods(emailCode = false, emailPassword = false)))
    }

    @Test
    fun `whoever holds the owner's link makes an account first`() {
        assertEquals(SelfHostAuthMode.SIGN_UP, firstSelfHostMode(both, owner = true))
        assertEquals(SelfHostAuthMode.SIGN_IN, firstSelfHostMode(both, owner = false))
        assertEquals(SelfHostAuthMode.EMAIL_CODE, firstSelfHostMode(SelfHostAuthMethods(emailPassword = false), owner = true))
    }

    @Test
    fun `nothing leaves while something is missing`() {
        val signIn = pending()
        assertEquals(en.badEmail, missing(signIn, SelfHostTyped(email = "me", password = "correct horse")))
        assertEquals(en.passwordMissing, missing(signIn, SelfHostTyped(email = "me@example.com")))
        assertNull(missing(signIn, SelfHostTyped(email = "me@example.com", password = "short")))

        val signUp = pending(SelfHostAuthMode.SIGN_UP)
        assertEquals(en.passwordLength, missing(signUp, SelfHostTyped("me@example.com", "1234567", handle = "ganon")))
        assertEquals(en.handleChars, missing(signUp, SelfHostTyped("me@example.com", "correct horse", handle = "ab")))
        assertNull(missing(signUp, SelfHostTyped("me@example.com", "correct horse", handle = "ganon")))

        val code = pending(SelfHostAuthMode.EMAIL_CODE)
        assertNull(missing(code, SelfHostTyped("me@example.com")))
        assertEquals(en.codeMissing, missing(code.copy(codeSent = true), SelfHostTyped("me@example.com", code = "12 34")))
        // Pasted as the email shows it.
        assertNull(missing(code.copy(codeSent = true), SelfHostTyped("me@example.com", code = "123 456")))

        // Signed in already: only the handle is left.
        val named = pending(cookie = "s=1")
        assertEquals(en.handleChars, missing(named, SelfHostTyped()))
        assertNull(missing(named, SelfHostTyped(handle = "ganon")))

        assertEquals("password?", missing(pending(account = false, password = true), SelfHostTyped()))
        assertNull(missing(pending(account = false, password = true), SelfHostTyped(serverPassword = "s3cr3t")))
    }

    @Test
    fun `the handle is asked when there is none yet`() {
        assertFalse(pending().asksHandle)
        assertTrue(pending(SelfHostAuthMode.SIGN_UP).asksHandle)
        assertFalse(pending(SelfHostAuthMode.EMAIL_CODE).asksHandle)
        assertTrue(pending(SelfHostAuthMode.EMAIL_CODE, codeSent = true).asksHandle)
        assertTrue(pending(cookie = "s=1").asksHandle)
        assertFalse(pending(account = false, password = true).asksHandle)
    }

    @Test
    fun `no key, password or session is ever written out`() {
        val secret = "SECRET"
        val said = PendingSelfHost("https://chat.example", "Clan", invite = secret, admin = secret, roomKey = secret, cookie = secret).toString() +
            SelfHostTyped(secret, secret, secret, secret, secret)
        assertFalse(said, secret in said)
    }

    /** Ganonduff read « identity » on the screen: no word meant for the app reaches anyone, in any language. */
    @Test
    fun `every refusal is a sentence, in every language`() {
        val doors = listOf("password", "protocol", "identity", "name", "removed", "left", "banned", "passkey", "code", "invite", "gone", "something_new")
        val accounts = listOf(
            "exists", "wrong", "unauthorized", "expired", "max_attempts", "invalid_otp", "weak_password", "method_disabled", "invalid", "disposable",
            "no_mx", "taken", "reserved", "chars", "bad", "handle_required", "busy", "slow", "rate_limit", "mail_off", "no_mail", "not_supported", "down", "http_500",
        )
        for (lang in APP_LANGUAGES.map { it.code }) {
            val strings = stringsFor(lang)
            val words = selfHostWordsFor(strings)
            for (own in listOf(true, false)) for (reason in doors) {
                val said = doorWords(reason, own, strings)
                assertTrue("$lang $reason: $said", said.length >= 4 && reason != said && "_" !in said && "{" !in said)
            }
            for (mode in SelfHostAuthMode.entries) for (code in accounts) {
                val said = selfHostRefusal(code, mode, words)
                assertTrue("$lang $code: $said", said.length >= 4 && code != said && ("_" !in code || code !in said) && "{" !in said)
            }
        }
        val fr = stringsFor("fr")
        assertNotEquals(doorWords("identity", own = true, strings = fr), doorWords("identity", own = false, strings = fr))
        assertEquals(setOf("identity", "password"), SELF_HOST_ASKS)
    }

    @Test
    fun `the refusals said here are those of the protocol`() {
        val file = generateSequence(File("").absoluteFile) { it.parentFile }.map { File(it, "shared/protocol.ts") }.firstOrNull { it.isFile } ?: return
        val named = Regex("""type Refusal\s*=([^\n]*(?:\n\s*\|[^\n]*)*)""").find(file.readText())?.groupValues?.get(1).orEmpty()
        val reasons = Regex("'([a-z]+)'").findAll(named).map { it.groupValues[1] }.toList()
        assertTrue("$reasons", "identity" in reasons)
        val en = stringsFor("en")
        val unknown = doorWords("something_new", own = true, strings = en)
        for (reason in reasons) assertNotEquals(reason, unknown, doorWords(reason, own = true, strings = en))
    }

    @Test
    fun `the account of a server is kept with it`() {
        val kept = SavedCustomServer("https://CHAT.example/", "Clan", addedAtMs = 1, accountCookie = " s=1 ", accountName = " Ganon ")
        val clean = normalizeCustomServers(listOf(kept)).single()
        assertEquals("s=1" to "Ganon", clean.accountCookie to clean.accountName)
        assertNull(normalizeCustomServers(listOf(kept.copy(accountCookie = "  ", accountName = ""))).single().let { it.accountCookie ?: it.accountName })
    }

    @Test
    fun `without a Rooftop account, one's own servers and nothing that needs it`() {
        val guest = RooftopUiState(authStep = AuthStep.READY, account = AccountInfo(signedIn = false))
        assertTrue(guest.ownServersOnly)
        assertEquals(listOf(MainTab.SERVERS, MainTab.PROFILE), guest.tabs)
        assertEquals(MainTab.PROFILE, MainTab.SERVERS.adjacentTab(1, guest.tabs))
        assertNull(MainTab.SERVERS.adjacentTab(-1, guest.tabs))
        assertEquals(MainTab.SERVERS, MainTab.PROFILE.adjacentTab(-1, guest.tabs))

        val member = guest.copy(account = AccountInfo(signedIn = true))
        assertFalse(member.ownServersOnly)
        assertEquals(MainTab.entries.toList(), member.tabs)
        assertFalse(guest.copy(authStep = AuthStep.EMAIL).ownServersOnly)
    }
}
