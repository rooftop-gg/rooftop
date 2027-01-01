package gg.rooftop.Rooftop.core.model

/** How one opens an account on a self-hosted server (`auth` of its `/api/info`). One that does not say offers them all. */
data class SelfHostAuthMethods(val emailCode: Boolean = true, val emailPassword: Boolean = true)

enum class SelfHostAuthMode { SIGN_IN, SIGN_UP, EMAIL_CODE }

/** The ways in to choose from, as the server allows. */
fun selfHostModes(auth: SelfHostAuthMethods): List<SelfHostAuthMode> = buildList {
    if (auth.emailPassword) {
        add(SelfHostAuthMode.SIGN_IN)
        add(SelfHostAuthMode.SIGN_UP)
    }
    if (auth.emailCode || isEmpty()) add(SelfHostAuthMode.EMAIL_CODE)
}

/** The way in shown first: whoever holds the owner's link has no account there yet. */
fun firstSelfHostMode(auth: SelfHostAuthMethods, owner: Boolean): SelfHostAuthMode =
    if (owner && auth.emailPassword) SelfHostAuthMode.SIGN_UP else selfHostModes(auth).first()

/** A self-hosted server that answered, and what it still asks for: an account there, its own password, or both. */
data class PendingSelfHost(
    val base: String,
    val name: String,
    val icon: String? = null,
    val invite: String? = null,
    val admin: String? = null,
    val channelId: String? = null,
    val roomKey: String? = null,
    val messageId: Long? = null,
    val auth: SelfHostAuthMethods = SelfHostAuthMethods(),
    val needsAccount: Boolean = false,
    val needsPassword: Boolean = false,
    val mode: SelfHostAuthMode = firstSelfHostMode(auth, owner = admin != null),
    val codeSent: Boolean = false,
    val busy: Boolean = false,
    /** Signed in there, with no handle yet: the handle is all that is left to ask. */
    val cookie: String? = null,
    val error: String? = null,
) {
    val asksHandle: Boolean
        get() = needsAccount && (cookie != null || mode == SelfHostAuthMode.SIGN_UP || (mode == SelfHostAuthMode.EMAIL_CODE && codeSent))

    // Never the keys nor the session: this may be written somewhere.
    override fun toString() = "PendingSelfHost($base)"
}

/** What was typed on the card of a [PendingSelfHost]. */
data class SelfHostTyped(
    val email: String = "",
    val password: String = "",
    val code: String = "",
    val handle: String = "",
    val serverPassword: String = "",
) {
    val digits: String get() = code.filter { it in '0'..'9' }

    override fun toString() = "SelfHostTyped"
}
