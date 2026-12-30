package gg.rooftop.Rooftop.core.model

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray

/** Said by a service that asks why someone leaves. [mail]: with no answer, an email would really go to them. */
@Serializable
data class Goodbye(val mail: Boolean = false)

val GOODBYE_REASONS = listOf("friends", "bugs", "complicated", "missing", "trying")
const val GOODBYE_WHY_MAX = 500

/** Why someone deletes their account: they may say nothing. */
data class GoodbyeAnswer(val reasons: Set<String> = emptySet(), val why: String = "") {
    val given: Boolean get() = reasons.isNotEmpty() || why.isNotBlank()

    fun toggled(reason: String) = copy(reasons = if (reason in reasons) reasons - reason else reasons + reason)

    /** Cut at what the service keeps, never through an emoji. */
    fun written(raw: String) = copy(why = raw.take(GOODBYE_WHY_MAX).let { if (it.lastOrNull()?.isHighSurrogate() == true) it.dropLast(1) else it })

    /** What `POST /account/delete` is sent: `{}` when nothing was said. */
    fun body(): String = buildJsonObject {
        if (reasons.isNotEmpty()) putJsonArray("reasons") { GOODBYE_REASONS.filter { it in reasons }.forEach { add(it) } }
        if (why.isNotBlank()) put("why", why.trim())
    }.toString()
}
