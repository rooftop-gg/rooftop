package gg.rooftop.Rooftop.core.model

import java.util.Locale

/** The server's start of a call, else the moment we came in (`shared/voice-timer.ts`). */
fun voiceTimerStart(serverStart: Long?, joinedAt: Long): Long? =
    serverStart?.takeIf { it > 0 } ?: joinedAt.takeIf { it > 0 }

/** `MM:SS`, then `H:MM:SS` from one hour on. A phone whose clock is behind the server's reads `00:00`, never less. */
fun voiceTimerText(startedAt: Long, now: Long): String {
    val seconds = (now - startedAt).coerceAtLeast(0) / 1000
    val (hours, minutes, rest) = Triple(seconds / 3600, seconds % 3600 / 60, seconds % 60)
    return if (hours > 0) String.format(Locale.ROOT, "%d:%02d:%02d", hours, minutes, rest)
    else String.format(Locale.ROOT, "%02d:%02d", minutes, rest)
}
