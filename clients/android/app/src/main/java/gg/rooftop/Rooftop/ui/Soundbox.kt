package gg.rooftop.Rooftop.ui

import android.content.Context
import android.net.Uri
import gg.rooftop.Rooftop.CallPlugin
import gg.rooftop.Rooftop.core.model.Channel
import gg.rooftop.Rooftop.core.model.OWN_SOUNDS_MAX
import gg.rooftop.Rooftop.core.model.OwnSound
import gg.rooftop.Rooftop.core.model.PlayedSound
import gg.rooftop.Rooftop.core.model.SOUND_NAME_MAX
import gg.rooftop.Rooftop.core.model.ServerInfo
import gg.rooftop.Rooftop.core.model.SoundRoom
import gg.rooftop.Rooftop.core.model.UPLOAD_MAX_BYTES
import gg.rooftop.Rooftop.core.model.canTriggerSoundbox
import gg.rooftop.Rooftop.core.model.checked
import gg.rooftop.Rooftop.core.model.findStarterSound
import gg.rooftop.Rooftop.core.model.isAway
import gg.rooftop.Rooftop.core.model.key
import gg.rooftop.Rooftop.core.model.mayEnterWithSound
import gg.rooftop.Rooftop.core.model.maySound
import gg.rooftop.Rooftop.core.model.soundEmojiOf
import gg.rooftop.Rooftop.core.model.soundFavorites
import gg.rooftop.Rooftop.core.model.soundKey
import gg.rooftop.Rooftop.core.model.soundNameOf
import gg.rooftop.Rooftop.core.model.soundOf
import gg.rooftop.Rooftop.core.model.toggledFavorite
import gg.rooftop.Rooftop.core.net.AndroidErrorReporter
import gg.rooftop.Rooftop.core.net.HomeEvent
import gg.rooftop.Rooftop.core.net.HomeSocket
import gg.rooftop.Rooftop.core.net.PlaceEvent
import gg.rooftop.Rooftop.core.net.PlaceSocket
import gg.rooftop.Rooftop.core.net.RooftopHttp
import gg.rooftop.Rooftop.core.net.UploadRefusal
import gg.rooftop.Rooftop.core.net.downloadSound
import gg.rooftop.Rooftop.core.net.uploadRefusal
import gg.rooftop.Rooftop.core.net.uploadSound
import gg.rooftop.Rooftop.core.storage.AppPrefs
import gg.rooftop.Rooftop.ui.i18n.SoundboxWords
import gg.rooftop.Rooftop.ui.i18n.said
import gg.rooftop.Rooftop.ui.i18n.soundboxWordsFor
import gg.rooftop.Rooftop.ui.i18n.stringsFor
import gg.rooftop.Rooftop.voice.LiveVoiceState
import gg.rooftop.Rooftop.voice.SoundReader
import gg.rooftop.Rooftop.voice.SoundTrouble
import gg.rooftop.Rooftop.voice.SoundboxPlayer
import gg.rooftop.Rooftop.voice.VoiceHearing
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * The soundbox of a call: what one plays to everyone there, what the others play, one's own sounds and choices.
 * Its rules are in `SoundRules.kt`, what is heard in [SoundboxPlayer]. Main thread only.
 */
class Soundbox(
    private val context: Context,
    private val scope: CoroutineScope,
    private val http: RooftopHttp,
    private val prefs: AppPrefs,
    private val hearing: VoiceHearing,
    private val home: HomeSocket,
    private val place: PlaceSocket,
    private val link: Link,
) {
    /** What the app knows of the call. */
    interface Link {
        val voice: StateFlow<LiveVoiceState>
        /** Let in by the server, which can be reached. */
        val seated: Boolean
        /** By a moderator. */
        val held: Boolean
        /** The rooms of the server of the call, and who one is there. */
        val rooms: List<Channel>
        val member: String
        val account: String
        val uploadToken: String
        fun nameOf(account: String): String
        /** The name and the size of a file of the phone. */
        suspend fun about(uri: Uri): Pair<String, Long>
        fun toast(words: String)
    }

    data class State(
        val own: List<OwnSound> = emptyList(),
        val favorites: List<String> = emptyList(),
        /** The sound played when one comes into a voice room, by its key. */
        val entrance: String? = null,
        val volume: Float = 0f,
        /** What was refused or played, for a moment. */
        val note: String? = null,
        val adding: Boolean = false,
    )

    private val _state = MutableStateFlow(State(favorites = soundFavorites(prefs.soundFavorites), entrance = soundKey(prefs.entranceSound), volume = prefs.soundVolume))
    val state: StateFlow<State> = _state.asStateFlow()

    /** Who just played a sound, by their id in the call; null is oneself. */
    private val _glowing = MutableStateFlow<Set<String?>>(emptySet())
    val glowing: StateFlow<Set<String?>> = _glowing.asStateFlow()

    private val player = SoundboxPlayer(context, scope, http::downloadSound) { AndroidErrorReporter.report("android_soundbox", "sound_not_played", it) }
    private val glows = HashMap<String?, Job>()
    private var noteJob: Job? = null
    /** When one last played a sound to the others. */
    var lastPlayedMs = 0L
        private set
    private var lastEntranceMs = 0L
    private var target: String? = null
    /** The server of the call. */
    private var server: ServerInfo? = null
    /** Coming back after a cut is not coming in. */
    private var entered = false
    /** The sound just uploaded and when, until the server keeps it. */
    private var pending: Pair<String, Long>? = null

    private val strings get() = stringsFor(prefs.language)
    private val words: SoundboxWords get() = soundboxWordsFor(strings)

    fun follow() {
        scope.launch { link.voice.collect(::followed) }
    }

    // --- The call ---

    private fun followed(voice: LiveVoiceState) {
        if (!voice.active) return left()
        val here = "${voice.isDmCall} ${voice.serverBase} ${voice.targetId}"
        if (here != target) {
            hush()
            target = here
            entered = false
        }
        if (voice.deafened) player.stop()
        if (voice.connecting || !link.seated || entered) return
        entered = true
        if (!voice.isDmCall) comeIn()
    }

    /** Nothing goes on once the call is left. */
    fun left() {
        hush()
        player.close()
        target = null
        entered = false
        lastPlayedMs = 0L
    }

    private fun hush() {
        player.stop()
        glows.values.forEach { it.cancel() }
        glows.clear()
        _glowing.value = emptySet()
    }

    /** What the voice room of the call lets one do; null when this phone does not know it. */
    private fun room(): SoundRoom? {
        val away = server ?: return null
        val seen = link.rooms.firstOrNull { it.id == link.voice.value.targetId } ?: return null
        return SoundRoom(talk = !seen.micLocked && !seen.isAway(away), mutedOnJoin = seen.muteOnJoin, pausedUntil = seen.pauses[link.member] ?: 0L)
    }

    private fun comeIn() {
        val sound = soundOf(state.value.entrance, state.value.own) ?: return
        val now = System.currentTimeMillis()
        if (!mayEnterWithSound(room(), link.held, lastEntranceMs, now)) return
        if (send(sound)) lastEntranceMs = now
    }

    /** Someone was blocked, or cut for oneself: what they played stops there. */
    fun hearingChanged() = silence { it != null && !hearing.hears(it, deafened = false) }

    /** A phone call took the sound: what is going on is not played over it. */
    fun phoneHeld() = player.stop()

    private fun silence(who: (String?) -> Boolean) {
        player.stopFrom(who)
        glowing.value.filter(who).forEach(::fade)
    }

    // --- Playing ---

    /** Whether the others may hear one's sounds, as far as this phone knows: the server has the last word. */
    fun mayPlay(): Boolean = maySound(if (link.voice.value.isDmCall) null else room(), link.held, System.currentTimeMillis())

    fun play(sound: PlayedSound) {
        if (canTriggerSoundbox(lastPlayedMs, System.currentTimeMillis())) send(sound)
    }

    private fun send(sound: PlayedSound): Boolean {
        val voice = link.voice.value
        // Not let in yet, or cut off: the server would refuse the sound, and that reads as the call refused.
        if (!voice.active || !link.seated) return false
        if (!mayPlay()) {
            say(words.listenOnly)
            return false
        }
        val sent = if (voice.isDmCall) home.sendCallSound(voice.targetId, sound) else place.sendSound(voice.targetId, sound)
        if (!sent) return false
        lastPlayedMs = System.currentTimeMillis()
        glow(null)
        hear(sound, null)
        return true
    }

    /** On this phone alone. */
    fun preview(sound: PlayedSound) = hear(sound, null)

    private fun hear(sound: PlayedSound, from: String?) {
        if (mayHear(from)) player.play(sound, state.value.volume, from) { mayHear(from) }
    }

    /** A phone call that holds ours takes the sound: nothing is played over it. */
    private fun mayHear(from: String?): Boolean =
        link.voice.value.let { it.active && hearing.hears(from, it.deafened) } && CallPlugin.ownsVolumeKeys()

    private fun received(raw: PlayedSound, from: String, streamed: Boolean): PlayedSound? {
        val sound = raw.checked() ?: return null
        if (!hearing.hears(from, deafened = false)) return null
        glow(from)
        if (!streamed) hear(sound, from)
        return sound
    }

    fun home(evt: HomeEvent) {
        val voice = link.voice.value
        when (evt) {
            is HomeEvent.Welcome -> told(evt.sounds)
            is HomeEvent.Sounds -> told(evt.sounds)
            is HomeEvent.SoundPlayed -> if (voice.active && voice.isDmCall && voice.targetId == evt.withId) {
                // In a room the sound and the glow say enough; a private call names it.
                received(evt.sound, evt.from, evt.streamed)?.let { say("${link.nameOf(evt.from)} : ${emoji(it)} ${name(it)}") }
            }
            else -> Unit
        }
    }

    /** From the server of the call. */
    fun place(evt: PlaceEvent) {
        if (evt is PlaceEvent.Welcome) server = evt.info
        if (evt is PlaceEvent.Info) server = evt.info
        val voice = link.voice.value
        if (!voice.active || voice.isDmCall) return
        when (evt) {
            is PlaceEvent.SoundPlayed -> if (voice.targetId == evt.channel) received(evt.sound, evt.from, evt.streamed)
            is PlaceEvent.PutOut -> silence { it == evt.member }
            else -> Unit
        }
    }

    private fun glow(who: String?) {
        _glowing.update { it + who }
        glows[who]?.cancel()
        glows[who] = scope.launch {
            delay(GLOW_MS)
            fade(who)
        }
    }

    private fun fade(who: String?) {
        _glowing.update { it - who }
        glows.remove(who)?.cancel()
    }

    // --- What is said of a sound ---

    fun name(sound: PlayedSound): String = findStarterSound(sound.box)?.label(prefs.language.startsWith("fr")) ?: sound.name

    fun emoji(sound: PlayedSound): String =
        findStarterSound(sound.box)?.emoji ?: state.value.own.firstOrNull { it.file == sound.file }?.emoji?.takeIf { it.isNotBlank() } ?: OWN_EMOJI

    /** Said in the soundbox's window, which covers the app's own notices, and there for whoever closed it. */
    private fun say(words: String) {
        link.toast(words)
        _state.update { it.copy(note = words) }
        noteJob?.cancel()
        noteJob = scope.launch {
            delay(NOTE_MS)
            _state.update { it.copy(note = null) }
        }
    }

    // --- Refusals ---

    private fun justPlayed() = System.currentTimeMillis() - lastPlayedMs < ANSWER_MS

    /** True when [code] was about the sound just played in a room, and was said. */
    fun refusedInRoom(code: String): Boolean {
        if (link.voice.value.isDmCall || !justPlayed()) return false
        say(
            when (code) {
                "forbidden" -> words.listenOnly
                "paused" -> words.paused
                "bad" -> words.notFound
                else -> return false
            },
        )
        return true
    }

    /** The same for one's account: a sound of a private call, or one being added. */
    fun refusedAtHome(code: String): Boolean {
        val adding = pending?.takeIf { System.currentTimeMillis() - it.second < KEEP_MS } != null
        when {
            code == "sound_limit" -> say(full())
            code == "bad" && adding -> say(words.failed)
            code == "bad" && justPlayed() && link.voice.value.isDmCall -> return true.also { say(words.notFound) }
            else -> return false
        }
        pending = null
        return true
    }

    // --- One's choices ---

    fun toggleFavorite(sound: PlayedSound) {
        val next = toggledFavorite(state.value.favorites, sound.key)
        prefs.soundFavorites = next
        _state.update { it.copy(favorites = next) }
    }

    fun setEntrance(key: String?) {
        prefs.entranceSound = key
        _state.update { it.copy(entrance = key) }
    }

    fun setVolume(volume: Float) {
        prefs.soundVolume = volume
        _state.update { it.copy(volume = volume) }
    }

    // --- One's own sounds ---

    /** Signed out: the next person's sounds are not these. */
    fun forget() {
        pending = null
        prefs.soundFavorites = emptyList()
        prefs.entranceSound = null
        _state.update { it.copy(own = emptyList(), favorites = emptyList(), entrance = null) }
    }

    private fun told(sounds: List<OwnSound>) {
        _state.update { it.copy(own = sounds) }
        if (sounds.none { it.file == pending?.first }) return
        pending = null
        say(words.added)
    }

    fun rename(sound: OwnSound, name: String, emoji: String) {
        val clean = name.trim().take(SOUND_NAME_MAX).trim()
        if (clean.isNotEmpty()) home.keepSound(sound.file, clean, soundEmojiOf(emoji))
    }

    fun remove(sound: OwnSound) = home.dropSound(sound.file)

    private fun full() = words.full.replace("{0}", OWN_SOUNDS_MAX.toString())

    /** A file of the phone becomes a sound of one's own, kept by the server for every device. */
    fun add(uri: Uri) {
        if (state.value.adding) return
        if (state.value.own.size >= OWN_SOUNDS_MAX) return say(full())
        _state.update { it.copy(adding = true) }
        scope.launch {
            try {
                made(uri)?.let(::say)
            } finally {
                _state.update { it.copy(adding = false) }
            }
        }
    }

    /** What went wrong, or null. */
    private suspend fun made(uri: Uri): String? {
        val account = link.account
        val (name, size) = link.about(uri)
        if (size > UPLOAD_MAX_BYTES) return words.tooBig
        val wav = try {
            withContext(Dispatchers.Default) { SoundReader.make { it.setDataSource(context, uri, null) } }
        } catch (trouble: SoundTrouble) {
            return if (trouble is SoundTrouble.Silent) words.silent else words.badType
        }
        val answer = http.uploadSound(wav, link.uploadToken)
        // Someone else signed in meanwhile: it is not theirs.
        if (account != link.account) return null
        val file = answer.getOrElse { return why(it.message) }.id
        pending = file to System.currentTimeMillis()
        home.keepSound(file, soundNameOf(name).ifEmpty { "Soundbox" })
        return null
    }

    private fun why(message: String?): String = when (uploadRefusal(message)) {
        UploadRefusal.UNCHECKED -> UploadRefusal.UNCHECKED.said(strings)
        UploadRefusal.BAD_TYPE -> words.badType
        UploadRefusal.TOO_LARGE -> words.tooBig
        UploadRefusal.EMPTY -> words.silent
        null -> when {
            message?.startsWith("upload_http_409") == true -> full()
            message?.startsWith("upload_http_429") == true -> words.tooFast
            else -> words.failed
        }
        else -> words.blocked
    }

    private companion object {
        const val GLOW_MS = 2_400L
        const val NOTE_MS = 3_000L
        /** How long an answer of the server may be about the sound just played, or just added. */
        const val ANSWER_MS = 3_000L
        const val KEEP_MS = 10_000L
        const val OWN_EMOJI = "🔊"
    }
}
