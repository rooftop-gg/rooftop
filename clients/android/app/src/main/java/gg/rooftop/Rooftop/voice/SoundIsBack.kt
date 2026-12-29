package gg.rooftop.Rooftop.voice

import io.livekit.android.room.Room
import kotlinx.coroutines.delay
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeoutOrNull
import livekit.org.webrtc.RTCStatsReport
import kotlin.coroutines.resume

/** What came in by each path of one way to the media server, by the name of the path. Empty when nothing is known of it. */
typealias Received = Map<String, Long>

private const val LOOK_MS = 250L

/** What the network left behind still brings in its last moment says nothing of the new one. */
const val OLD_WAY_MS = 1_000L

/** Without any word of its paths, the call is taken to be back once the media library is done looking for its way in silence. */
const val BLIND_MS = 12_000L

/**
 * Returns once the media server is heard again, both by the way that carries our voice and by the one that brings the
 * others. The media library first takes the call up again without a word, for up to 20 s: only what arrives tells.
 */
suspend fun soundIsBack(look: suspend () -> List<Received>) {
    delay(OLD_WAY_MS)
    var before = look()
    val heard = HashSet<Int>()
    var waited = OLD_WAY_MS
    while (true) {
        delay(LOOK_MS)
        waited += LOOK_MS
        val now = look()
        now.forEachIndexed { way, paths -> if (paths.any { (path, received) -> received > (before.getOrNull(way).orEmpty()[path] ?: 0L) }) heard += way }
        before = now.mapIndexed { way, paths -> paths.ifEmpty { before.getOrNull(way).orEmpty() } }
        val known = before.indices.filter { before[it].isNotEmpty() }
        if (if (known.isEmpty()) waited >= BLIND_MS else heard.containsAll(known)) return
    }
}

/** The answers and the sounds the media server sent us, by each of our two ways to it. */
suspend fun Room.received(): List<Received> = listOf(
    told { getPublisherRTCStats { report -> it(report) } },
    told { getSubscriberRTCStats { report -> it(report) } },
)

private suspend fun told(ask: ((RTCStatsReport) -> Unit) -> Unit): Received {
    val report = withTimeoutOrNull(1_000L) {
        suspendCancellableCoroutine<RTCStatsReport> { wait -> ask { if (wait.isActive) wait.resume(it) } }
    } ?: return emptyMap()
    return report.statsMap.values.filter { it.type == "candidate-pair" }.associate { pair ->
        pair.id to listOf("bytesReceived", "responsesReceived").sumOf { (pair.members[it] as? Number)?.toLong() ?: 0L }
    }
}
