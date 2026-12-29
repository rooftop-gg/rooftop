package gg.rooftop.Rooftop.voice

import dev.zenhook.feedback.Answer
import dev.zenhook.feedback.FeedbackDictation
import dev.zenhook.feedback.Note
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/** Louder than this, someone speaks. */
private const val SPEAKING_LEVEL = 0.075f

enum class DictationStatus {
    IDLE,
    LISTENING,
    SPEAKING,
    TRANSCRIBING,
    DENIED,
    ERROR,
}

data class FeedbackDictationState(
    val status: DictationStatus = DictationStatus.IDLE,
    val level: Float = 0f,
    val roomPaused: Boolean = false,
    val spokenUsed: Boolean = false,
) {
    val isActive: Boolean
        get() = status == DictationStatus.LISTENING || status == DictationStatus.SPEAKING
}

/**
 * The feedback sheet's microphone: the shared dictation (dev.zenhook.feedback, copied as it comes), and the voice
 * room, silent both ways from the press on Dictate until the microphone is off.
 */
class FeedbackDictationController(
    draft: String,
    transcribe: suspend (wav: ByteArray, live: Boolean) -> Answer,
    private val isolateVoiceRoom: (Boolean) -> Boolean,
    private val onDraftUpdate: (String) -> Unit,
    dictation: (CoroutineScope, (Boolean) -> Unit) -> FeedbackDictation = { scope, onMic -> FeedbackDictation(scope, onMic, transcribe) },
) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val words = dictation(scope) { on -> if (!on) giveRoomBack() }
    private val _state = MutableStateFlow(FeedbackDictationState())
    val state: StateFlow<FeedbackDictationState> = _state.asStateFlow()
    private var isolated = false
    /** From the press on Dictate until the microphone answers. */
    private var opening = false

    init {
        words.type(draft)
        scope.launch {
            var shown = words.state.value.text
            words.state.collect { now ->
                // No microphone or no server: the room comes back even when the microphone never opened.
                if (now.note != null) giveRoomBack()
                if (now.listening || now.note != null) opening = false
                _state.update {
                    it.copy(
                        status = when {
                            now.listening && now.level > SPEAKING_LEVEL -> DictationStatus.SPEAKING
                            now.listening || opening -> DictationStatus.LISTENING
                            now.note == Note.DENIED || now.note == Note.NOSTT -> DictationStatus.ERROR
                            !now.settled -> DictationStatus.TRANSCRIBING
                            it.status == DictationStatus.DENIED -> DictationStatus.DENIED
                            else -> DictationStatus.IDLE
                        },
                        level = now.level,
                        spokenUsed = now.spoken,
                    )
                }
                if (now.text != shown) {
                    shown = now.text
                    onDraftUpdate(now.text)
                }
            }
        }
    }

    fun markPermissionDenied() = _state.update { it.copy(status = DictationStatus.DENIED, level = 0f) }

    /** The person typed or pasted: what they changed is never written over. */
    fun type(text: String) = words.type(text)

    fun start() {
        if (_state.value.isActive) return
        opening = true
        if (!isolated) {
            isolated = true
            _state.update { it.copy(roomPaused = isolateVoiceRoom(true)) }
        }
        words.start()
    }

    /** Off at once; the last words still come. */
    fun stop() {
        opening = false
        words.stop()
    }

    /** Off, then the whole text once its last words are written. */
    suspend fun finish(): String {
        opening = false
        return words.finish()
    }

    /** The sheet is gone. */
    fun release() {
        words.stop()
        giveRoomBack()
        scope.cancel()
    }

    private fun giveRoomBack() {
        if (!isolated) return
        isolated = false
        isolateVoiceRoom(false)
        _state.update { it.copy(roomPaused = false) }
    }
}
