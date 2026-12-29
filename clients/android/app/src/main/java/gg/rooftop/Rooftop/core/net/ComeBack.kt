package gg.rooftop.Rooftop.core.net

import kotlinx.coroutines.withTimeoutOrNull
import kotlin.random.Random

/** Inbound frame recency threshold below which a foreground-resumed WebSocket is already proven live. */
internal const val FOREGROUND_PING_FRESH_MS = 3_000L

/** Maximum time to wait for a pong after returning from background/Doze before resetting a dead socket. */
internal const val FOREGROUND_PROBE_TIMEOUT_MS = 2_500L

/**
 * How long before trying a server that went away again: the same pace in every app (`src/runtime/comeback.ts`).
 * It is nearly always an update, over in seconds: asked each second at first, so that the people of a call come back
 * together (after a crash, those already back speak with new keys that the others do not have yet), then at leisure
 * and never everyone at the same instant.
 */
internal fun comeBackIn(tries: Int, chance: Double = Random.nextDouble()): Long =
    if (tries < 30) (950 + chance * 100).toLong()
    else ((if (tries < 45) 4000 else 15_000) * (0.75 + chance / 2)).toLong()

/**
 * A server that has not let us in for a while. An update is over in seconds and is nobody's error: it is told once, when
 * it lasts (the same rule in every app: `ws.rs`, `ComeBack.swift`). The tries count too: a phone that slept through the
 * minute has not been refused for a minute.
 */
internal class Absence {
    private var since = -1L
    private var fails = 0
    private var told = false

    @Synchronized fun over() { since = -1L; fails = 0; told = false }

    /** One more try that failed. True the one time it is to be told. */
    @Synchronized fun failed(nowMs: Long): Boolean {
        if (since < 0) since = nowMs
        fails += 1
        val tell = !told && fails >= 10 && nowMs - since >= 60_000
        if (tell) told = true
        return tell
    }
}

internal fun needsForegroundProbe(
    nowMs: Long,
    lastInboundAtMs: Long,
    freshMs: Long = FOREGROUND_PING_FRESH_MS,
): Boolean = lastInboundAtMs <= 0L || (nowMs - lastInboundAtMs) >= freshMs

/** Sleeps up to [delayMs] unless [wake] completes early (e.g. app resumed in foreground). Returns true if woken early. */
internal suspend fun awaitComeBackOrWake(delayMs: Long, wake: CompletableSignal): Boolean =
    withTimeoutOrNull(delayMs) {
        wake.await()
        true
    } == true
