package gg.rooftop.Rooftop.core.model

import java.util.UUID

/** What became of a report, as it is said to whoever made it. */
sealed interface ReportAnswer {
    data object Sent : ReportAnswer
    data class Wait(val seconds: Int) : ReportAnswer
    data object Enough : ReportAnswer
    data object Unconfirmed : ReportAnswer
}

/**
 * The reports the server has not answered yet, on the private side ([home]) or on a server. It gives back the nonce of
 * the one it answers; an older one gives none, and then answers the first that waits.
 */
class ReportWait {
    private val waiting = LinkedHashMap<String, Boolean>()

    fun asked(home: Boolean): String = "rep-${UUID.randomUUID()}".also { waiting[it] = home }

    fun reported(home: Boolean, nonce: String?): ReportAnswer? = if (take(home, nonce)) ReportAnswer.Sent else null

    /** Null when the refusal is about something else. */
    fun refused(home: Boolean, nonce: String?, code: String, wait: Int?): ReportAnswer? {
        val slow = code == "slow_down" || code == "slow"
        if (nonce == null && !slow) return null
        if (!take(home, nonce)) return null
        return when {
            slow && wait != null && wait > 0 -> ReportAnswer.Wait(wait)
            slow -> ReportAnswer.Enough
            else -> ReportAnswer.Unconfirmed
        }
    }

    /** No answer came for this one: true once, and never after its answer. */
    fun givenUp(nonce: String): Boolean = waiting.remove(nonce) != null

    fun clear() = waiting.clear()

    private fun take(home: Boolean, nonce: String?): Boolean {
        val key = nonce ?: waiting.entries.firstOrNull { it.value == home }?.key ?: return false
        return waiting[key] == home && waiting.remove(key) != null
    }
}
