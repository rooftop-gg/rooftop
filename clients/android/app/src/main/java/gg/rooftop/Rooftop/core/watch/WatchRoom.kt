package gg.rooftop.Rooftop.core.watch

import gg.rooftop.Rooftop.core.model.Channel
import gg.rooftop.Rooftop.core.model.WatchState
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** What a person asks of the room's video (`WatchClientOp` in `shared/watch.ts`). */
sealed interface WatchOp {
    data class Start(val video: WatchTarget) : WatchOp
    data class Add(val video: WatchTarget) : WatchOp
    data class Remove(val itemId: String) : WatchOp
    data class Play(val atMs: Long) : WatchOp
    data class Pause(val atMs: Long) : WatchOp
    data class Seek(val atMs: Long) : WatchOp
    /** [ended]: the video that just came to its end; null when someone skips it. */
    data class Next(val ended: String? = null) : WatchOp
    data object Stop : WatchOp
    data class HostOnly(val on: Boolean) : WatchOp
}

fun watchMessage(channelId: String, op: WatchOp): JsonObject = buildJsonObject {
    fun video(name: String, target: WatchTarget) {
        put("op", name)
        put("videoId", target.videoId)
        if (target.provider == TWITCH) {
            put("provider", TWITCH)
            target.kind?.let { put("kind", it) }
        }
        target.title?.let { put("title", it) }
        if (target.live) put("live", true)
    }
    put("t", "watch")
    put("channel", channelId)
    when (op) {
        is WatchOp.Start -> video("start", op.video)
        is WatchOp.Add -> video("queue_add", op.video)
        is WatchOp.Remove -> { put("op", "queue_remove"); put("itemId", op.itemId) }
        is WatchOp.Play -> { put("op", "play"); put("atMs", op.atMs) }
        is WatchOp.Pause -> { put("op", "pause"); put("atMs", op.atMs) }
        is WatchOp.Seek -> { put("op", "seek"); put("atMs", op.atMs) }
        is WatchOp.Next -> { put("op", "next"); op.ended?.let { put("videoId", it) } }
        WatchOp.Stop -> put("op", "stop")
        is WatchOp.HostOnly -> { put("op", "policy"); put("hostOnly", op.on) }
    }
}

/** Whoever leads the room, as the web reads it from the rights the server gives. */
fun leadsWatch(room: Channel): Boolean = room.caps?.let { it.moderate || it.edit } == true

/** « Hôte seul » holds the video, and what one would start in place of the radio. */
fun controlsWatch(room: Channel): Boolean = leadsWatch(room) || !(room.watch?.hostOnly ?: room.radio?.hostOnly ?: false)

/**
 * Whether this phone shows the video. Nothing opens by itself: one starts it or presses « Regarder », and another room,
 * or the end of the session, closes it.
 */
class WatchSeat(private val now: () -> Long = System::currentTimeMillis) {
    var roomId: String? = null
        private set
    var joined = false
        private set
    private var on = false
    /** A video started here is on its way back from the server. */
    private var expectedUntil = 0L
    private var fresh = false

    fun sit(room: String?) {
        if (room == roomId) return
        roomId = room
        on = false
        hide()
    }

    fun told(watch: WatchState?) {
        val awaited = now() < expectedUntil
        when {
            watch == null -> if (!awaited) hide()
            !on && !awaited -> hide()
            else -> {
                if (watch.isTwitch || watch.live) fresh = false
                expectedUntil = 0
            }
        }
        on = watch != null
    }

    fun started() {
        joined = true
        expectedUntil = now() + 10_000
        fresh = true
    }

    fun join() { joined = true }

    fun hide() {
        joined = false
        expectedUntil = 0
        fresh = false
    }

    /** True once after a start from here. */
    fun takeFresh(): Boolean = fresh.also { fresh = false }
}
