package gg.rooftop.Rooftop.voice

import android.content.Context
import android.media.AudioAttributes
import android.media.MediaPlayer
import android.os.SystemClock
import gg.rooftop.Rooftop.R
import gg.rooftop.Rooftop.core.model.PlayedSound
import gg.rooftop.Rooftop.core.model.isSoundFile
import gg.rooftop.Rooftop.core.model.key
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** Rooftop's own sounds, the same files as `src/runtime/sounds/box/`. */
private val STARTER_FILES: Map<String, Int> = mapOf(
    "airhorn" to R.raw.box_airhorn,
    "rimshot" to R.raw.box_rimshot,
    "applause" to R.raw.box_applause,
    "laugh" to R.raw.box_laugh,
    "trombone" to R.raw.box_trombone,
    "boo" to R.raw.box_boo,
    "crickets" to R.raw.box_crickets,
    "levelup" to R.raw.box_levelup,
)

/**
 * Plays the soundbox of a call: Rooftop's own sounds from the app, someone's own from the front desk, all as loud as each
 * other. Heard where the call is heard, at the call's volume; it never asks for the audio focus, which is the call's.
 * Main thread only.
 */
internal class SoundboxPlayer(
    private val context: Context,
    private val scope: CoroutineScope,
    private val fetch: suspend (String) -> ByteArray,
    private val failed: (Throwable) -> Unit,
) {
    /** A sound going on or about to, with who sent it, null for oneself. */
    private class Turn(val from: String?) {
        var job: Job? = null
        var player: MediaPlayer? = null
    }

    private val turns = mutableListOf<Turn>()
    private val loads = SoundLoads(scope, SystemClock::elapsedRealtime)

    /** Sounds ready to play, by their key, the one heard longest ago first. */
    private val ready = LinkedHashMap<String, ByteArray>(16, 0.75f, true)

    /** [mayPlay] is asked once the sound is there: the call may have ended meanwhile. */
    fun play(sound: PlayedSound, volume: Float, from: String?, mayPlay: () -> Boolean) {
        if (volume <= 0f) return
        val turn = Turn(from)
        turns += turn
        turn.job = scope.launch {
            try {
                val wav = wavOf(sound, mine = from == null)
                if (wav != null && mayPlay()) start(turn, wav, volume)
            } catch (stopped: CancellationException) {
                throw stopped
            } catch (error: Exception) {
                failed(error)
            } finally {
                if (turn.player == null) turns -= turn
            }
        }
    }

    /** Cuts what is going on or on its way from those [who] picks: null is oneself. */
    fun stopFrom(who: (String?) -> Boolean) = turns.filter { who(it.from) }.forEach(::end)

    fun stop() = stopFrom { true }

    /** The call is over: nothing plays, nothing comes, nothing is kept. */
    fun close() {
        stop()
        loads.cancel()
        ready.clear()
    }

    private fun end(turn: Turn) {
        turns -= turn
        turn.job?.cancel()
        turn.player?.release()
        turn.player = null
    }

    private fun start(turn: Turn, wav: ByteArray, volume: Float) {
        val player = MediaPlayer()
        turn.player = player
        try {
            player.setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .build(),
            )
            player.setDataSource(SoundBytes(wav))
            player.setVolume(volume, volume)
            player.setOnPreparedListener { it.start() }
            player.setOnCompletionListener { end(turn) }
            player.setOnErrorListener { _, what, extra ->
                end(turn)
                failed(IllegalStateException("player_error $what $extra"))
                true
            }
            player.prepareAsync()
        } catch (error: Exception) {
            end(turn)
            throw error
        }
        turns.filter { it.player != null }.dropLast(MAX_AT_ONCE).forEach(::end)
    }

    private suspend fun wavOf(sound: PlayedSound, mine: Boolean): ByteArray? =
        ready[sound.key] ?: loads.get(sound.key, mine) { made(sound).also { keep(sound.key, it) } }

    private suspend fun made(sound: PlayedSound): ByteArray {
        val starter = STARTER_FILES[sound.box]
        val file = sound.file
        if (starter != null) return withContext(Dispatchers.Default) {
            context.resources.openRawResourceFd(starter).use { own ->
                SoundReader.levelled { it.setDataSource(own.fileDescriptor, own.startOffset, own.length) }
            }
        }
        if (file == null || !isSoundFile(file)) throw SoundTrouble.Unreadable()
        val bytes = fetch(file)
        return withContext(Dispatchers.Default) { SoundReader.levelled { it.setDataSource(SoundBytes(bytes)) } }
    }

    private fun keep(key: String, wav: ByteArray) {
        ready[key] = wav
        val oldest = ready.entries.iterator()
        var kept = ready.values.sumOf { it.size }
        while (kept > KEPT_BYTES && oldest.hasNext()) {
            kept -= oldest.next().value.size
            oldest.remove()
        }
    }

    private companion object {
        const val MAX_AT_ONCE = 8
        const val KEPT_BYTES = 4_000_000
    }
}
