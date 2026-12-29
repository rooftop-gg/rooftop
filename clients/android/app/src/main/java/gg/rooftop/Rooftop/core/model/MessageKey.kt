package gg.rooftop.Rooftop.core.model

/** Which message a screen's key names: `dm:<conversation>:<id>` or `ch:<room>:<id>`. */
data class MessageKey(val isDm: Boolean, val target: String, val id: Long)

/** The id is what follows the last « : »: a group's own id has one too (`g:…`). Null when it names no message. */
fun messageKeyOf(key: String): MessageKey? {
    val isDm = key.startsWith("dm:")
    if (!isDm && !key.startsWith("ch:")) return null
    val rest = key.substring(3)
    val target = rest.substringBeforeLast(':', "")
    val id = rest.substringAfterLast(':').toLongOrNull()
    return if (target.isBlank() || id == null) null else MessageKey(isDm, target, id)
}

/**
 * Whether the words of [key] may go to the server to be translated: only those of a message we hold, that came in clear,
 * in a conversation in clear. [messageEncrypted] is null when we do not hold it. Anything not understood stays here.
 */
fun mayLeaveInClear(
    key: String,
    conversationEncrypted: (MessageKey) -> Boolean,
    messageEncrypted: (MessageKey) -> Boolean?,
): Boolean {
    val said = messageKeyOf(key) ?: return false
    return !conversationEncrypted(said) && messageEncrypted(said) == false
}
