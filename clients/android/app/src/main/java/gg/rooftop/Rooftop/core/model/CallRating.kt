package gg.rooftop.Rooftop.core.model

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** Wire reason identifiers matching `shared/protocol/reports.ts` (`RATE_REASONS`). */
enum class CallRatingReason(val wire: String) {
    SOUND("sound"),
    CRASH("crash"),
    COMPLICATED("complicated"),
    OTHER("other"),
}

/** Pending post-call 0-5 rating prompt requested by the server (`rate_ask`). */
data class PendingCallRating(
    val ask: String,
    val isHome: Boolean,
    val serverBase: String = "",
)

/**
 * Pure wire contract for Rooftop's « C'était comment ? » call rating card (`shared/protocol/reports.ts`).
 * - Score is clamped to `0..5`.
 * - `reasons` are included only when `score <= 2`.
 * - `text` is trimmed and bounded to `TEXT_MAX` (1000) characters.
 * - Unanswered dismissals send `rate_skip`.
 */
object CallRatingProtocol {
    const val AUTO_DISMISS_MS: Long = 20_000L
    const val TEXT_MAX: Int = 1_000

    fun buildRatePayload(
        ask: String,
        score: Int,
        reasons: Collection<CallRatingReason> = emptyList(),
        text: String = "",
    ): JsonObject {
        val clamped = score.coerceIn(0, 5)
        val cleanText = text.trim().take(TEXT_MAX)
        val cleanReasons = if (clamped <= 2) {
            reasons.map { it.wire }.distinct()
        } else {
            emptyList()
        }
        return buildJsonObject {
            put("t", "rate")
            put("ask", ask)
            put("score", clamped)
            if (cleanReasons.isNotEmpty()) {
                put("reasons", JsonArray(cleanReasons.map(::JsonPrimitive)))
            }
            if (cleanText.isNotEmpty()) {
                put("text", cleanText)
            }
        }
    }

    fun buildRateSkipPayload(ask: String): JsonObject = buildJsonObject {
        put("t", "rate_skip")
        put("ask", ask)
    }
}
