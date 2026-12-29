package gg.rooftop.Rooftop.ui.watch

import gg.rooftop.Rooftop.core.model.WatchState
import gg.rooftop.Rooftop.core.watch.WatchOp
import gg.rooftop.Rooftop.core.watch.WatchSeat
import gg.rooftop.Rooftop.core.watch.parseWatchTarget
import gg.rooftop.Rooftop.ui.i18n.WatchWords
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update

/** What this phone does with the room's video. */
data class WatchHere(
    val joined: Boolean = false,
    val volume: Int = 100,
    val muted: Boolean = false,
    /** The room can watch something: a call between friends cannot, nor the room of those who are away. */
    val offered: Boolean = false,
)

/** Watch Together in the voice room one sits in: whether the video is open here, its sound, and what is asked of the room. */
class WatchTogether(
    private val link: Link,
    now: () -> Long = System::currentTimeMillis,
) {
    interface Link {
        /** False when it could not leave: not in the room yet, or cut off. */
        fun send(roomId: String, op: WatchOp): Boolean
        fun say(words: (WatchWords) -> String)
    }

    private val seat = WatchSeat(now)
    private val _here = MutableStateFlow(WatchHere())
    val here: StateFlow<WatchHere> = _here.asStateFlow()

    /** The room one sits in, null outside a call, and what it watches. */
    fun follow(roomId: String?, watch: WatchState?, offered: Boolean) {
        seat.sit(roomId)
        if (roomId != null) seat.told(watch)
        shown()
        _here.update { it.copy(offered = offered) }
    }

    private fun shown() = _here.update { it.copy(joined = seat.joined) }

    fun join() { seat.join(); shown() }
    fun hide() { seat.hide(); shown() }
    fun startedHere(): Boolean = seat.takeFresh()

    fun sound(volume: Int, muted: Boolean) = _here.update { it.copy(volume = volume.coerceIn(0, 100), muted = muted) }

    /** The phone only lets the video play without its sound: said once, and the sound button gives it back. */
    fun quieted(volume: Int) {
        sound(volume, muted = true)
        link.say { it.quieted }
    }

    fun toggleMute() = _here.update {
        when {
            !it.muted && it.volume > 0 -> it.copy(muted = true)
            else -> it.copy(muted = false, volume = if (it.volume == 0) 80 else it.volume)
        }
    }

    fun send(op: WatchOp) {
        val room = seat.roomId ?: return
        if (link.send(room, op) && op == WatchOp.Stop) hide()
    }

    /** A link pasted: played now, or put in the queue. [done] once the room was asked for it. */
    fun submit(text: String, start: Boolean, done: () -> Unit) {
        val room = seat.roomId ?: return
        val video = parseWatchTarget(text) ?: return link.say { it.badLink }
        if (!link.send(room, if (start) WatchOp.Start(video) else WatchOp.Add(video))) return
        if (start) {
            seat.started()
            shown()
        }
        done()
    }
}
