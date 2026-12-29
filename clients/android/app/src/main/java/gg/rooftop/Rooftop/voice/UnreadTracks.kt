package gg.rooftop.Rooftop.voice

import android.os.SystemClock
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** What is known of a track that could not be read. */
sealed interface TrackLook {
    /** Stopped, or no longer listened to. */
    data object Gone : TrackLook

    /** No telling right now whether more of it arrives. */
    data object Unknown : TrackLook

    /** All that ever arrived of it. */
    data class Arrived(val bytes: Long) : TrackLook
}

/**
 * What reaches us and cannot be read, track by track (on the desktop: `room/unread.rs`).
 *
 * The media library speaks only when the reading of a track changes. When the last thing someone sent before going quiet
 * came just ahead of its key, nothing follows to say that the key is good now. So what failed is unreadable only while
 * more of it arrives. Used from one thread; [scope] ends with the call.
 */
class UnreadTracks(
    private val scope: CoroutineScope,
    private val look: suspend (who: String, sid: String) -> TrackLook,
    /** Whether all that arrives of someone can be read. */
    private val heard: (who: String, ok: Boolean) -> Unit,
    private val now: () -> Long = SystemClock::elapsedRealtime,
) {
    private class Unread(val who: String, var since: Long) {
        var bytes: Long? = null
        var quiet = false
    }

    private val tracks = LinkedHashMap<String, Unread>()
    private var watch: Job? = null

    fun changed(who: String, sid: String, readable: Boolean) {
        if (readable) {
            tracks.remove(sid)
        } else {
            tracks.getOrPut(sid) { Unread(who, now()) }.apply {
                since = now()
                quiet = false
            }
            if (watch?.isActive != true) watch = scope.launch { watch() }
        }
        tell(who)
    }

    private fun tell(who: String) = heard(who, tracks.values.none { it.who == who && !it.quiet })

    private suspend fun watch() {
        while (tracks.isNotEmpty()) {
            for ((sid, track) in tracks.toList()) {
                val seen = look(track.who, sid)
                // Read again, or replaced, while we looked.
                if (tracks[sid] !== track) continue
                val was = track.quiet
                when (seen) {
                    TrackLook.Gone -> tracks.remove(sid)
                    TrackLook.Unknown -> Unit
                    is TrackLook.Arrived -> {
                        val before = track.bytes
                        track.bytes = seen.bytes
                        when {
                            // The first look only says where to count from.
                            before == null -> track.since = now()
                            seen.bytes > before -> {
                                track.since = now()
                                track.quiet = false
                            }
                            now() - track.since >= QUIET_MS -> track.quiet = true
                        }
                    }
                }
                if (seen == TrackLook.Gone || track.quiet != was) tell(track.who)
            }
            delay(LOOK_MS)
        }
    }

    private companion object {
        const val LOOK_MS = 1_000L

        /** Nothing more of it for this long: quiet, not unreadable. */
        const val QUIET_MS = 2_000L
    }
}
