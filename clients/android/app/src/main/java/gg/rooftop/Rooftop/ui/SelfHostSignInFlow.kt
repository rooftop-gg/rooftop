package gg.rooftop.Rooftop.ui

import gg.rooftop.Rooftop.core.model.PendingSelfHost
import gg.rooftop.Rooftop.core.model.SelfHostAuthMode
import gg.rooftop.Rooftop.core.model.SelfHostTyped
import gg.rooftop.Rooftop.ui.i18n.SelfHostWords
import gg.rooftop.Rooftop.ui.i18n.UiStrings
import gg.rooftop.Rooftop.ui.i18n.addServerWordsFor
import gg.rooftop.Rooftop.ui.i18n.selfHostWordsFor

/** What is still missing on the card before anything leaves, said as is; null when it may leave. */
internal fun selfHostMissing(pending: PendingSelfHost, typed: SelfHostTyped, words: SelfHostWords, passwordRequired: String): String? {
    val handle = words.handleChars.takeUnless { SignIn.pseudoFits(typed.handle) }
    val account = when {
        !pending.needsAccount -> null
        pending.cookie != null -> handle
        !SignIn.emailFits(typed.email) -> words.badEmail
        pending.mode == SelfHostAuthMode.SIGN_IN -> words.passwordMissing.takeIf { typed.password.isBlank() }
        pending.mode == SelfHostAuthMode.SIGN_UP -> if (typed.password.length < 8) words.passwordLength else handle
        pending.codeSent -> words.codeMissing.takeIf { typed.digits.length != SignIn.CODE_LENGTH }
        else -> null
    }
    return account ?: passwordRequired.takeIf { pending.needsPassword && typed.serverPassword.isBlank() }
}

/** Why the server did not open the account, from its one word (`server/account/service.ts`), in the words of Desktop. */
internal fun selfHostRefusal(code: String, mode: SelfHostAuthMode, words: SelfHostWords): String = when (code) {
    "exists" -> words.exists
    "wrong", "unauthorized" -> if (mode == SelfHostAuthMode.EMAIL_CODE) words.wrongCode else words.wrongPassword
    "expired", "max_attempts", "invalid_otp" -> words.wrongCode
    "weak_password" -> words.passwordLength
    "method_disabled" -> words.methodDisabled
    "invalid", "disposable", "no_mx" -> words.badEmail
    "taken" -> words.handleTaken
    "reserved" -> words.handleReserved
    "chars", "bad" -> words.handleChars
    "handle_required" -> words.handleNeeded
    "busy", "slow", "rate_limit" -> words.slow
    "mail_off", "no_mail" -> words.noMail
    "not_supported" -> words.noAccounts
    else -> words.failed
}

/** What a self-hosted server can be asked again for, from its door: an account on it, or its password. */
internal val SELF_HOST_ASKS = setOf("identity", "password")

/** Why a server did not let us in (`Refusal` of `shared/protocol.ts`). Its one word is never shown. [own]: a self-hosted one. */
internal fun doorWords(reason: String, own: Boolean, strings: UiStrings): String {
    val words = selfHostWordsFor(strings)
    return when (reason) {
        "identity" -> if (own) words.signInHere else words.refusedSession
        "password" -> addServerWordsFor(strings).passwordWrong
        "left" -> addServerWordsFor(strings).youLeft
        "removed" -> if (own) words.refusedRemovedHere else words.refusedRemoved
        "banned" -> if (own) words.refusedBannedHere else strings.voiceSuspended
        "invite" -> strings.voiceNeedsInvite
        "name" -> words.refusedName
        "code" -> words.refusedCode
        "passkey" -> words.refusedPasskey
        "gone" -> words.refusedGone
        "protocol" -> words.refusedVersion
        else -> words.refusedOther
    }
}
