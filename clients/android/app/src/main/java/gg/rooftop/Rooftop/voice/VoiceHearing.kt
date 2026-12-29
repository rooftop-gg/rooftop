package gg.rooftop.Rooftop.voice

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json

/** How loud one hears someone (voice and screen-share audio independently), for oneself alone: 1 is as they send it, 2 the most. */
@Serializable
data class HeardVoice(
    val volume: Float = 1f,
    val muted: Boolean = false,
    val screenVolume: Float = 1f,
    val screenMuted: Boolean = false,
)

/**
 * What one chose to hear of each person, kept on this phone from one call to the next, and whom one blocked: their voice
 * and shared screen audio are silent while they are, and come back as they were once they are not.
 */
class VoiceHearing(private val read: () -> String?, private val write: (String?) -> Unit) {
    private val json = Json { ignoreUnknownKeys = true }
    private val _chosen = MutableStateFlow(load())
    val chosen: StateFlow<Map<String, HeardVoice>> = _chosen.asStateFlow()

    @Volatile
    private var silenced: Set<String> = emptySet()

    fun of(id: String): HeardVoice = _chosen.value[id] ?: HeardVoice()

    fun choose(id: String, next: HeardVoice) {
        if (id.isBlank()) return
        val clean = next.copy(
            volume = next.volume.coerceIn(0f, VOLUME_MAX),
            screenVolume = next.screenVolume.coerceIn(0f, VOLUME_MAX),
        )
        // Last chosen, last forgotten.
        val rest = _chosen.value - id
        val all = if (clean == HeardVoice()) rest else rest + (id to clean)
        _chosen.value = all.entries.toList().takeLast(KEPT_MAX).associate { it.key to it.value }
        write(if (_chosen.value.isEmpty()) null else json.encodeToString(_chosen.value))
    }

    /** Whom one blocked, by their id in the call. False when nothing changes. */
    fun silence(ids: Set<String>): Boolean {
        if (ids == silenced) return false
        silenced = ids
        return true
    }

    /** What their voice is multiplied by. */
    fun gain(id: String?, deafened: Boolean): Double {
        if (deafened || id in silenced) return 0.0
        val heard = id?.let(::of) ?: return 1.0
        return if (heard.muted) 0.0 else heard.volume.toDouble()
    }

    /** Whether anything they send is heard here, their sounds as well as their voice. */
    fun hears(id: String?, deafened: Boolean): Boolean = gain(id, deafened) > INAUDIBLE

    /** What their shared screen audio is multiplied by. */
    fun screenGain(id: String?, deafened: Boolean): Double {
        if (deafened || id in silenced) return 0.0
        val heard = id?.let(::of) ?: return 1.0
        return if (heard.screenMuted) 0.0 else heard.screenVolume.toDouble()
    }

    /** Signed out: the next person here chooses for themselves. */
    fun clear() {
        silenced = emptySet()
        _chosen.value = emptyMap()
        write(null)
    }

    private fun load(): Map<String, HeardVoice> =
        read()?.let { raw -> runCatching { json.decodeFromString<Map<String, HeardVoice>>(raw) }.getOrNull() }.orEmpty()

    companion object {
        const val VOLUME_MAX = 2f
        private const val INAUDIBLE = 0.01
        private const val KEPT_MAX = 500
    }
}

/**
 * What a sound of the call is multiplied by, the only place that says it: none while a phone call holds ours or one's own
 * sound is off, else what one chose for its person, under the volume of the call. [screen]: the sound of their shared screen,
 * which has a volume of its own.
 */
fun LiveVoiceState.heardAt(id: String?, screen: Boolean, hearing: VoiceHearing, choices: VoiceChoices): Double {
    val off = deafened || phoneHeld
    return choices.loudness(if (screen) hearing.screenGain(id, off) else hearing.gain(id, off))
}
