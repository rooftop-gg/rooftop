package dev.zenhook.feedback

import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Semaphore

/** A line said to the person. */
enum class Note { DENIED, NOSTT, EMPTY, FAIL, SENT, NOPIC, NOPICS }

internal const val MOST_TEXT = 4000

/** What a server said: its HTTP code and body. Code 0: it could not be reached. */
class Answer(val code: Int, val body: String = "") {
    val ok get() = code in 200..299
}

/** The server hears two requests at once from one person, and refuses the others. */
private const val MOST_HEARD = 2

/**
 * Keeps to [MOST_HEARD]. A finished sentence waits for its place. A live one does not:
 * by then its words would be old, so it is answered as a busy server would.
 */
internal class Polite(private val ask: suspend (wav: ByteArray, live: Boolean) -> Answer) {
    private val places = Semaphore(MOST_HEARD)
    suspend fun hear(wav: ByteArray, live: Boolean): Answer {
        if (!live) places.acquire() else if (!places.tryAcquire()) return Answer(429)
        return try { ask(wav, live) } finally { places.release() }
    }
}

data class DictationState(
    /** The whole text, live words included. */
    val text: String = "",
    val listening: Boolean = false,
    val level: Float = 0f,
    /** Every sentence said has its last words. */
    val settled: Boolean = true,
    /** Some of the text was dictated. */
    val spoken: Boolean = false,
    /** [Note.DENIED], no microphone, or [Note.NOSTT], no speech server. */
    val note: Note? = null,
)

/**
 * The dictation alone, for an app that keeps its own window and sends by itself. This file, Dictation.kt,
 * Sentences.kt, Transcript.kt and Wav.kt need nothing else of the module: such an app copies the five.
 *
 * [ask] posts 16 kHz sound and answers `{"text": …}`; `live` says the sentence is still being said.
 * The app holds RECORD_AUDIO before [start]. Everything is called from [scope]'s thread, the main one.
 */
class FeedbackDictation internal constructor(
    private val scope: CoroutineScope,
    private val onMic: (Boolean) -> Unit,
    private val io: CoroutineDispatcher,
    private val now: () -> Long,
    private val microphone: () -> Sound?,
    ask: suspend (wav: ByteArray, live: Boolean) -> Answer,
) {
    constructor(scope: CoroutineScope, onMic: (Boolean) -> Unit, ask: suspend (wav: ByteArray, live: Boolean) -> Answer) :
        this(scope, onMic, Dispatchers.IO, { System.nanoTime() / 1_000_000 }, Microphone::open, ask)

    private val ear = Polite(ask)
    private val _state = MutableStateFlow(DictationState())
    val state: StateFlow<DictationState> = _state.asStateFlow()
    private var transcript = Transcript("")
    private var dictation: Dictation? = null
    private var stopped = true
    private val hearing = ArrayList<Dictation>()

    /** The person typed, or a draft came back. */
    fun type(text: String) {
        if (text == _state.value.text) return
        transcript.typed(text.take(MOST_TEXT))
        _state.update { it.copy(text = transcript.text) }
    }

    fun start() {
        if (dictation?.active == true && !stopped) return
        stopped = false
        _state.update { it.copy(note = null, settled = false) }
        val here = transcript
        dictation = Dictation(scope, io, now, here, dictation, microphone, ear::hear, object : Dictation.Listener {
            override fun mic(on: Boolean) {
                _state.update { it.copy(listening = on, level = 0f) }
                runCatching { onMic(on) }
            }
            override fun level(level: Float) = _state.update { it.copy(level = level) }
            override fun words() {
                // Of a text that was sent already.
                if (here === transcript && here.text != _state.value.text) _state.update { it.copy(text = here.text, spoken = true) }
            }
            override fun off(why: Note) {
                _state.update { it.copy(note = why) }
                stop()
            }
        }).also(hearing::add)
    }

    /** The microphone goes off at once; the words of what was said still come. */
    fun stop() {
        stopped = true
        hearing.forEach(Dictation::stopSoon)
        scope.launch { settle() }
    }

    /** Turns the microphone off, waits for the last words, and gives the whole text. */
    suspend fun finish(): String {
        stopped = true
        hearing.forEach(Dictation::stopSoon)
        settle()
        return _state.value.text
    }

    /** It was sent, or it is no longer this person's: nothing said for it is written any more. */
    fun clear() {
        stop()
        transcript = Transcript("")
        _state.update { DictationState(listening = it.listening, settled = it.settled) }
    }

    private suspend fun settle() {
        hearing.toList().forEach { it.stop(); hearing -= it }
        if (hearing.isEmpty()) _state.update { it.copy(settled = true) }
    }
}
