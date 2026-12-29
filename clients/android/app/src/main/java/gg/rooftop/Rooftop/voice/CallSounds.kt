package gg.rooftop.Rooftop.voice

import android.content.Context
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.exoplayer.ExoPlayer

/** The radio of the voice room one sits in, going on while one browses the app. Main thread only. */
class RoomRadioPlayer(private val context: Context, private val onFailed: () -> Unit) {
    private var player: ExoPlayer? = null
    private var url: String? = null

    /** What should be heard now: another address changes the station, null stops it. */
    fun tune(wanted: String?, muted: Boolean) {
        if (wanted != url) {
            player?.release()
            player = null
            url = wanted
            if (wanted != null) {
                val next = ExoPlayer.Builder(context).build()
                player = next
                // Any public address can be a room's radio: a kind of stream this app does not read throws right here.
                runCatching {
                    next.addListener(object : Player.Listener {
                        override fun onPlayerError(error: PlaybackException) = failed(next)
                    })
                    next.setMediaItem(MediaItem.fromUri(wanted))
                    next.prepare()
                    next.playWhenReady = true
                }.onFailure { failed(next) }
            }
        }
        player?.volume = if (muted) 0f else VOLUME
    }

    private fun failed(one: ExoPlayer) {
        if (player !== one) return
        one.release()
        player = null
        url = null
        onFailed()
    }

    private companion object {
        const val VOLUME = 0.5f
    }
}
