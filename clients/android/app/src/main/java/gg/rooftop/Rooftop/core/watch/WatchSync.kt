package gg.rooftop.Rooftop.core.watch

import gg.rooftop.Rooftop.core.model.WatchState
import kotlin.math.abs

private const val DRIFT_SEC = 1.5
/** The states of the YouTube player, as its own API numbers them. */
private const val UNKNOWN = -1
private const val ENDED = 0
private const val PLAYING = 1
private const val PAUSED = 2
private const val CUED = 5
/** How long after a finger touched the player what it does is that person's wish. */
private const val HAND_MS = 5_000L
/** How long a slow phone may take to go where it was sent. */
private const val JUMP_MS = 10_000L
/** A page where nothing moves for this long did not open; the second time, it is given twice as long. */
private const val SILENT_MS = 15_000L
/** Asked again to play this many times in a row, then left alone: the phone does not want to. */
private const val RESUMES_MAX = 4
/** Of those, the one that goes without sound: a phone that keeps its sound for the call only lets a silent video play. */
private const val RESUME_SILENT = 3
/** It plays for good once it has for this long: a phone that stops it again at once is not asked for ever. */
private const val STEADY_MS = 5_000L
/** A video asked to play that has not begun, an advert included, is asked again after this long. */
private const val START_MS = 12_000L
/** Between two jumps to catch the room up, twice as long each time: on a slow network each one loads, and falls behind again. */
private const val HOP_MS = 5_000L
private const val HOP_MAX_MS = 60_000L

val WatchState.isTwitch: Boolean get() = provider == TWITCH
val WatchState.isClip: Boolean get() = isTwitch && kind == "clip"
/** What plays, pauses and moves for everyone: a video, not a live channel nor a clip of Twitch. */
val WatchState.hasTransport: Boolean get() = !isTwitch || kind == "vod"
private val WatchState.key: String get() = "$provider:${kind.orEmpty()}:$videoId"
private val WatchState.moment: String get() = "$key|$playing|$live|$atMs|$updatedAt"

/** Where the room is in the video now. */
fun watchPositionMs(watch: WatchState, now: Long): Long = when {
    watch.live -> 0L
    watch.playing -> watch.atMs.coerceAtLeast(0) + (now - watch.updatedAt).coerceAtLeast(0)
    else -> watch.atMs.coerceAtLeast(0)
}

/** Under two seconds, from the very start: the opening is never cut. */
fun watchMountStartSec(expectedSec: Double, live: Boolean): Int = if (live || expectedSec < 2) 0 else expectedSec.toInt()

/** Whether the video moved more than time alone moves it. */
fun detectWatchScrub(prevSec: Double, nextSec: Double, elapsedMs: Long, playing: Boolean): Boolean {
    if (!prevSec.isFinite() || !nextSec.isFinite() || nextSec < 0) return false
    if (nextSec < prevSec - 0.8 || (nextSec <= 0.5 && prevSec >= 1.2)) return true
    val elapsed = (elapsedMs / 1000.0).coerceIn(0.0, 30.0)
    return nextSec - (if (playing) prevSec + elapsed else prevSec) > 2.0
}

/** What the player is given to open. [turn] comes back with all it says: words about an earlier video are dropped. */
data class WatchLoad(
    val turn: Int,
    val provider: String,
    val kind: String?,
    val videoId: String,
    val playing: Boolean,
    val startSec: Int,
    val volume: Int,
    val muted: Boolean,
    /** youtube.com, for a video its lighter address refuses. */
    val mainHost: Boolean,
    /** Twitch's bare frame, when its player could not be loaded. */
    val bare: Boolean,
)

/** Why nothing plays: its owner keeps it on YouTube, this phone holds it ([held]), or it stopped, with YouTube's own word for it. */
data class WatchTrouble(val blocked: Boolean, val detail: String, val held: Boolean = false)

/**
 * Keeps one player in step with the room: the rules of the web's `watch-ui/player.ts`, `youtube.ts` and `twitch.ts`.
 * It holds no screen, so that it is tested on its own. Main thread only.
 */
class WatchSync(private val host: Host, private val now: () -> Long = System::currentTimeMillis) {
    interface Host {
        fun load(video: WatchLoad)
        fun unload()
        /** Shuts the page itself: the next [load] opens a new one. */
        fun shut()
        fun play()
        fun pause()
        fun seek(sec: Double)
        fun sound(volume: Int, muted: Boolean)
        fun send(op: WatchOp)
        /** The volume moved in the player itself. */
        fun soundMoved(volume: Int, muted: Boolean)
        /** Muted here so that the phone lets it play. */
        fun quieted(volume: Int)
        /** The phone keeps all its sound for the call: a page that wants to be heard is stopped at once. */
        fun soundRefused(): Boolean
        fun trouble(what: WatchTrouble?)
        /** True once, on the phone that just started the video. */
        fun startedHere(): Boolean
    }

    private var watch: WatchState? = null
    private var canControl = false
    private var volume = 100
    private var muted = false
    private var deafened = false

    private var turn = 0
    private var loaded: String? = null
    private var moment = ""
    private var ready = false
    private var bare = false
    private var barePlaying = true
    private var bareMuted = false
    private var mainHostFor: String? = null
    private var troubled = false
    private var retriedFor: String? = null
    private var retriedAt = 0L

    private var away = false
    private var localSec = 0.0
    private var timeAt = 0L
    private var state = UNKNOWN
    private var quietUntil = 0L
    private var soundQuietUntil = 0L
    private var touchedAt = Long.MIN_VALUE / 2
    private var resumes = 0
    private var endedMoment = ""
    private var playingSince = 0L
    private var askedAt = 0L
    private var pausedByHand = false
    private var held = false
    /** The last time the page opening moved forward, and how often one that did not was opened again. */
    private var movedAt = 0L
    private var reopened = 0
    private var lostFor: String? = null
    private var hops = 0
    private var hoppedAt = 0L
    /** Sent there by us and not yet arrived: until then, where it is says nothing of what anyone wants. */
    private var headingTo: Double? = null
    private var headingSince = 0L

    private val silent: Boolean get() = muted || deafened || volume == 0
    private fun quiet(ms: Long) { quietUntil = now() + ms }
    private fun expectedSec(w: WatchState) = watchPositionMs(w, now()) / 1000.0
    private fun byHand() = now() - touchedAt <= HAND_MS

    /** What the room watches, each time it is told: nothing moves when nothing changed. */
    fun show(next: WatchState?, canControl: Boolean) {
        this.canControl = canControl
        watch = next
        if (next == null) return close()
        if (away) return
        val key = next.key
        // Said, and left to « Réessayer »: what the room does next would only open it again and again.
        if (loaded == null && lostFor == key) return
        if (loaded != key) {
            retriedFor = null
            bare = next.isClip
            return load(next)
        }
        if (moment != next.moment) {
            resumes = 0
            if (held) calm()
        }
        if (next.isTwitch) return followTwitch(next)
        if (moment == next.moment) return keepYouTube(next)
        moment = next.moment
        quiet(1_400)
        val sec = expectedSec(next)
        if (!next.live && abs(localSec - sec) > DRIFT_SEC) moveTo(sec)
        if (next.playing) host.play() else host.pause()
    }

    private fun followTwitch(w: WatchState) {
        if (!w.hasTransport) return
        val changed = moment != w.moment
        if (bare) {
            moment = w.moment
            if (changed && (barePlaying != w.playing || abs(localSec - expectedSec(w)) > DRIFT_SEC)) load(w)
        } else if (changed && ready) {
            moment = w.moment
            alignVod(w)
        }
    }

    private fun load(w: WatchState) {
        if (!silent && host.soundRefused()) hush()
        // Another video asked for while the page still opens does not give that page more time.
        if (loaded == null || ready) movedAt = now()
        turn += 1
        loaded = w.key
        lostFor = null
        // The Twitch player takes its orders only once ready: until then the room may have moved on.
        moment = if (w.isTwitch && !bare) "" else w.moment
        ready = false
        state = UNKNOWN
        resumes = 0
        askedAt = now()
        pausedByHand = false
        hops = 0
        quiet(if (w.isTwitch) 2_500 else 1_400)
        val start = watchMountStartSec(expectedSec(w), w.live)
        localSec = start.toDouble()
        timeAt = now()
        headingTo = start.toDouble()
        headingSince = now()
        barePlaying = w.playing
        bareMuted = silent
        calm()
        // A clip has no volume of its own: silent, it is not opened at all.
        if (w.isClip && silent) return host.unload()
        host.load(WatchLoad(turn, w.provider, w.kind, w.videoId, w.playing || !w.hasTransport, start, volume, silent, mainHostFor == w.key, bare))
    }

    private fun close() {
        if (loaded == null) return
        turn += 1
        loaded = null
        ready = false
        calm()
        host.unload()
    }

    private fun calm() {
        if (troubled) host.trouble(null)
        troubled = false
        held = false
    }

    private fun moveTo(sec: Double) {
        localSec = sec
        timeAt = now()
        headingTo = sec
        headingSince = now()
        host.seek(sec)
    }

    /** The page is gone, or closed to give its memory back: the next look opens the video again, where the room is. */
    fun dropped() {
        turn += 1
        loaded = null
        ready = false
    }

    /** Its page stopped by itself: said, and opened again when asked. */
    fun lost(why: String) {
        dropped()
        lostFor = watch?.key
        troubled = true
        host.trouble(WatchTrouble(blocked = false, detail = why))
    }

    /** « Réessayer », and « Re-sync » on Twitch. */
    fun again() {
        val w = watch ?: return
        if (away) return
        reopened = 0
        resumes = 0
        hops = 0
        if (w.isTwitch && w.hasTransport && ready && !bare) {
            calm()
            return alignVod(w)
        }
        retriedFor = w.key
        retriedAt = now()
        load(w)
    }

    /** Nobody sees it any more: nothing plays unseen, as YouTube asks, and nothing is said to the room. */
    fun leave() {
        if (away) return
        away = true
        if (loaded == null) return
        if (bare) {
            host.unload()
            dropped()
        } else {
            host.pause()
        }
    }

    fun comeBack() {
        if (!away) return
        away = false
        val w = watch ?: return
        if (loaded != null && ready) {
            soundQuietUntil = now() + 900
            host.sound(volume, silent)
        }
        // A live channel has no place to go back to: it only plays again.
        if (loaded == w.key && w.isTwitch && !w.hasTransport) return host.play()
        moment = ""
        show(w, canControl)
    }

    fun sound(volume: Int, muted: Boolean, deafened: Boolean) {
        if (volume == this.volume && muted == this.muted && deafened == this.deafened) return
        val wasSilent = silent
        this.volume = volume.coerceIn(0, 100)
        this.muted = muted
        this.deafened = deafened
        val w = watch ?: return
        if (loaded == null || away) return
        // Asked for all the same, the sound would stop the video: it goes on without.
        if (wasSilent && !silent && host.soundRefused()) return hush()
        if (bare) {
            if (bareMuted != silent) load(w)
        } else {
            soundQuietUntil = now() + 900
            host.sound(this.volume, silent)
        }
    }

    fun touched() { touchedAt = now() }

    /** Its page took one more step in opening. */
    fun moved() { movedAt = now() }

    // --- What the player says ---

    fun onReady(turn: Int) {
        val w = watch ?: return
        if (turn != this.turn || loaded == null) return
        ready = true
        reopened = 0
        askedAt = now()
        if (away) return host.pause()
        soundQuietUntil = now() + 900
        host.sound(volume, silent)
        if (w.isTwitch) {
            if (!w.hasTransport) return
            moment = w.moment
            alignVod(w)
            localSec = expectedSec(w)
            timeAt = now()
        } else {
            quiet(1_200)
            if (w.playing) host.play() else host.pause()
        }
    }

    /** Twitch's player could not be loaded: its bare frame is shown instead. */
    fun onNoPlayer(turn: Int) {
        val w = watch ?: return
        if (turn != this.turn || bare || away) return
        bare = true
        load(w)
    }

    fun onSound(turn: Int, volume: Int?, muted: Boolean?) {
        if (turn != this.turn || away || now() <= soundQuietUntil) return
        val nextVolume = volume?.coerceIn(0, 100) ?: this.volume
        val nextMuted = if (deafened || muted == null) this.muted else muted
        if (deafened && muted == false) {
            soundQuietUntil = now() + 900
            host.sound(this.volume, true)
        } else if (this.muted && !nextMuted && host.soundRefused()) {
            // Unmuted in the player itself, which the phone stops for it. One still opening says nothing sure of its sound.
            if (!ready) return
            hush()
            watch?.let(::load)
        } else if (nextVolume != this.volume || nextMuted != this.muted) {
            this.volume = nextVolume
            this.muted = nextMuted
            host.soundMoved(nextVolume, nextMuted)
        }
    }

    fun onTime(turn: Int, sec: Double) {
        val w = watch ?: return
        if (turn != this.turn || !sec.isFinite() || sec < 0) return
        val at = now()
        val previous = localSec
        val elapsed = if (timeAt > 0) (at - timeAt).coerceAtLeast(0) else 0
        localSec = sec
        timeAt = at
        val arriving = arriving(sec, at)
        if (away || w.live || !w.hasTransport || at <= quietUntil || arriving) return
        val running = if (w.isTwitch) w.playing else state == PLAYING
        if (canControl && byHand() && (w.isTwitch || state != UNKNOWN) && detectWatchScrub(previous, sec, elapsed, running)) {
            quiet(1_500)
            host.send(WatchOp.Seek((sec * 1000).toLong()))
        } else if (w.isTwitch && ready && w.playing) {
            catchUp(w, sec)
        }
    }

    /** True up to its arrival, that one included: the jump it ends is ours. */
    private fun arriving(sec: Double, at: Long): Boolean {
        val target = headingTo ?: return false
        val since = at - headingSince
        if (since > JUMP_MS || sec - target in -DRIFT_SEC..(since / 1000.0 + DRIFT_SEC)) headingTo = null
        return true
    }

    fun onState(turn: Int, next: Int) {
        val w = watch ?: return
        if (turn != this.turn || next == state) return
        state = next
        if (next == PLAYING) {
            playingSince = now()
            pausedByHand = false
        }
        if (away) return
        // A live channel is each one's to stop.
        if (!w.hasTransport) {
            if (next == PLAYING) calm()
            if (next == PAUSED) pausedByHand = byHand()
            return
        }
        if (next == PLAYING) {
            calm()
            if (anchorStart(w)) return
        }
        if (now() <= quietUntil) return
        when {
            next == ENDED -> ended(w)
            next == PLAYING && !w.playing -> {
                quiet(900)
                if (canControl && byHand()) host.send(WatchOp.Play(localMs())) else host.pause()
            }
            next == PAUSED && w.playing -> {
                quiet(900)
                // A call, another app or the phone itself can stop it too: only a finger stops the whole room.
                if (canControl && byHand()) host.send(WatchOp.Pause(localMs())) else resume()
            }
        }
    }

    /** Freshly started here, it took a while to come: the room's clock goes back to where it really began. */
    private fun anchorStart(w: WatchState): Boolean {
        if (w.isTwitch || w.live || !canControl || w.atMs != 0L || !host.startedHere()) return false
        if (localSec >= 1.5 || expectedSec(w) !in 1.5..15.0) return false
        quiet(1_500)
        host.send(WatchOp.Seek(localMs()))
        return true
    }

    /** Asked of the server once: it goes on to the next only if this one is still what the room watches. */
    private fun ended(w: WatchState) {
        if (!canControl || w.live || endedMoment == w.moment) return
        endedMoment = w.moment
        quiet(1_500)
        host.send(WatchOp.Next(w.videoId))
    }

    private fun hush() {
        muted = true
        host.quieted(volume)
    }

    private fun resume() {
        val w = watch ?: return
        if (resumes >= RESUMES_MAX) {
            if (troubled) return
            troubled = true
            held = true
            return host.trouble(WatchTrouble(blocked = false, detail = "held", held = true))
        }
        resumes += 1
        askedAt = now()
        if (resumes == RESUME_SILENT && !silent) {
            hush()
            // Heard once, a page is held to be heard for good, muted or not: only a new one is let play in silence.
            load(w)
            resumes = RESUME_SILENT
            return
        }
        host.play()
    }

    fun onError(turn: Int, code: Int, detail: String) {
        val w = watch ?: return
        if (turn != this.turn || w.isTwitch || troubled || away) return
        if ((detail == "auth" || code == 153) && mainHostFor != w.key) {
            mainHostFor = w.key
            return load(w)
        }
        val passing = code == 5 || detail.startsWith("ump.", ignoreCase = true)
        if (passing && w.playing && (retriedFor != w.key || now() - retriedAt > 30_000)) return again()
        troubled = true
        host.trouble(WatchTrouble(code == 100 || code == 101 || code == 150, detail.ifBlank { code.toString() }))
    }

    /** Once a second while it is seen. */
    fun tick() {
        val w = watch ?: return
        if (away || loaded == null) return
        val at = now()
        if (!ready && !bare && at - movedAt > SILENT_MS shl reopened) return reopen(w)
        if (state == PLAYING && at - playingSince > STEADY_MS) resumes = 0
        if (!w.isTwitch) return keepYouTube(w)
        if (state == PAUSED && !pausedByHand && at > quietUntil && (w.playing || !w.hasTransport)) {
            quiet(1_400)
            resume()
        }
    }

    private fun reopen(w: WatchState) {
        host.shut()
        if (reopened > 0) return lost("no answer")
        reopened += 1
        dropped()
        load(w)
    }

    private fun keepYouTube(w: WatchState) {
        val at = now()
        if (at <= quietUntil) return
        if (state == UNKNOWN || state == CUED) {
            if (ready && w.playing && !w.live && at - askedAt > START_MS) resume()
            return
        }
        when {
            w.playing && state == PAUSED -> { quiet(1_400); resume() }
            !w.playing && state == PLAYING -> { quiet(1_400); host.pause() }
            w.playing && state == ENDED -> ended(w)
            w.live || !w.playing || state != PLAYING || at - timeAt > 2_500 -> Unit
            else -> catchUp(w, localSec + (at - timeAt) / 1000.0)
        }
    }

    private fun catchUp(w: WatchState, sec: Double) {
        val since = now() - hoppedAt
        if (abs(sec - expectedSec(w)) <= DRIFT_SEC) {
            // Just after a jump it always looks right.
            if (since > 2 * HOP_MS) hops = 0
        } else if (hops == 0 || since > (HOP_MS shl (hops - 1).coerceAtMost(4)).coerceAtMost(HOP_MAX_MS)) {
            hops += 1
            hoppedAt = now()
            quiet(1_400)
            moveTo(expectedSec(w))
        }
    }

    private fun alignVod(w: WatchState) {
        quiet(1_400)
        val sec = expectedSec(w)
        if (abs(localSec - sec) > DRIFT_SEC) moveTo(sec)
        if (w.playing) host.play() else host.pause()
    }

    /** Where this phone is, for « Lecture » and « Pause » pressed outside the player; where the room is until it plays here. */
    fun localMs(): Long {
        val w = watch ?: return 0
        val here = if (ready && headingTo == null) localSec else expectedSec(w)
        return (here * 1000).toLong().coerceAtLeast(0)
    }
}
