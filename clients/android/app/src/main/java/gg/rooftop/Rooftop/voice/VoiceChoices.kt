package gg.rooftop.Rooftop.voice

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json

/** What one set for every call on this phone, as the voice settings of the web (`src/runtime/voice/settings.ts`). */
@Serializable
data class VoiceChoices(
    /** How loud everybody is heard, from 0 to 1, over the volume of each person. */
    val volume: Float = 1f,
    /** Our own picture as in a mirror, for us alone: the others see it as it is. */
    val mirror: Boolean = true,
    /** Heard only while a button is held, instead of all the time. */
    val holdToTalk: Boolean = false,
) {
    /** What a sound of the call, already set for its person, is multiplied by here. */
    fun loudness(gain: Double): Double = gain * volume.coerceIn(0f, 1f)

    /** Whether one is heard: a cut microphone stays so, whatever is held. */
    fun opensMic(cut: Boolean, held: Boolean): Boolean = !cut && (held || !holdToTalk)
}

/** How long the microphone stays open once the button is let go: the end of a word is not lost (`pttReleaseMs`). */
const val TALK_RELEASE_MS = 200L

/** Those choices, kept from one call to the next. */
class VoiceChoicesKept(read: () -> String?, private val write: (String?) -> Unit) {
    private val _now = MutableStateFlow(
        read()?.let { raw -> runCatching { json.decodeFromString<VoiceChoices>(raw) }.getOrNull() } ?: VoiceChoices(),
    )
    val now: StateFlow<VoiceChoices> = _now.asStateFlow()

    fun choose(next: VoiceChoices) {
        if (next == _now.value) return
        _now.value = next
        write(if (next == VoiceChoices()) null else json.encodeToString(next))
    }

    private companion object {
        val json = Json { ignoreUnknownKeys = true }
    }
}
