package dev.zenhook.feedback

import android.annotation.SuppressLint
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.delay
import kotlinx.coroutines.joinAll
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject

/** A microphone that is on. [read] waits for the next block and answers its size, under 0 when it broke. */
internal interface Sound {
    val rate: Int
    suspend fun read(block: FloatArray): Int
    fun close()
}

/**
 * One press on Dictate, until Stop: the sentence so far is sent over and over while
 * the person speaks, each time as soon as the last answer is back, and shown at once.
 * Everything here runs on [scope]'s thread; only the microphone and the encoding leave it.
 */
internal class Dictation(
    private val scope: CoroutineScope,
    private val io: CoroutineDispatcher,
    private val now: () -> Long,
    private val transcript: Transcript,
    /** The press before this one: its microphone is off before this one opens. */
    before: Dictation?,
    private val open: () -> Sound?,
    private val ask: suspend (wav: ByteArray, live: Boolean) -> Answer,
    private val on: Listener,
) {
    interface Listener {
        fun mic(on: Boolean)
        fun level(level: Float)
        /** The transcript has new words. */
        fun words()
        fun off(why: Note)
    }

    private val first = transcript.session()
    private var opened = false
    private var rate = WAV_RATE
    private val finals = ArrayList<Job>()
    private var stopping = false
    private var refused = false
    private var busy = false
    private var askedAt = 0L
    private var took = 0L

    private val loop: Job = scope.launch {
        before?.loop?.join()
        if (stopping) return@launch
        val sound = withContext(io) { runCatching(open).getOrNull() }
        if (sound == null) { if (!stopping) on.off(Note.DENIED); return@launch }
        try {
            if (stopping) return@launch
            opened = true
            on.mic(true)
            rate = sound.rate
            // Half a second of silence wakes a speech server that went to sleep, before the first words.
            scope.launch { ask(withContext(io) { wav(listOf(FloatArray(rate / 2)), rate) }, true) }
            val cutter = Sentences(rate, first)
            val block = FloatArray(rate / 25)
            while (!stopping) {
                val n = runCatching { sound.read(block) }.getOrElse { if (it is CancellationException) throw it else -1 }
                if (n < 0) { on.off(Note.DENIED); break }
                val heard = cutter.hear(block.copyOf(n), !busy && now() - askedAt > maxOf(300L, took * 3 / 2))
                on.level(heard.level)
                heard.finished?.let(::finish)
                heard.soFar?.let(::sendSoFar)
            }
            cutter.end()?.let(::finish)
        } finally {
            withContext(NonCancellable + io) { runCatching(sound::close) }
            if (opened) on.mic(false)
        }
    }

    /** From the press on Dictate until the microphone is off. */
    val active get() = loop.isActive

    fun stopSoon() { stopping = true }

    /** Turns the microphone off and waits for the words of what was said. */
    suspend fun stop() {
        stopping = true
        loop.join()
        finals.toList().joinAll()
    }

    private fun sendSoFar(said: Said) {
        busy = true
        askedAt = now()
        scope.launch {
            val answer = ask(encode(said), true)
            took = now() - askedAt
            busy = false
            if (answer.code == 503) refuse()
            else if (answer.ok) { transcript.live(said.turn, words(answer)); on.words() }
        }
    }

    private fun finish(said: Said) {
        transcript.ended(said.turn)
        finals += scope.launch {
            val sound = encode(said)
            var answer = ask(sound, false)
            var again = 0
            // Busy: the sentence is the feedback itself, so it is asked for again.
            while (answer.code == 429 && again++ < 4) { delay(600); answer = ask(sound, false) }
            if (answer.code == 503) refuse()
            transcript.settled(said.turn, if (answer.ok) words(answer) else null)
            on.words()
        }
    }

    private fun refuse() {
        stopping = true
        if (!refused) { refused = true; on.off(Note.NOSTT) }
    }

    private suspend fun encode(said: Said) = withContext(io) { wav(raised(said.sound), rate) }
    private fun words(answer: Answer) = runCatching { JSONObject(answer.body).optString("text") }.getOrDefault("")
}

/** The phone's microphone at 16 kHz, or at the 44.1 kHz every Android phone has. */
internal class Microphone private constructor(private val record: AudioRecord, override val rate: Int) : Sound {
    private var raw = ShortArray(0)

    override suspend fun read(block: FloatArray): Int = withContext(Dispatchers.IO) {
        if (raw.size < block.size) raw = ShortArray(block.size)
        val n = record.read(raw, 0, block.size)
        for (i in 0 until n) block[i] = raw[i] / 32768f
        n
    }

    override fun close() {
        runCatching { record.stop() }
        record.release()
    }

    companion object {
        /** Null when the phone gives no microphone: refused, or held by a call. */
        @SuppressLint("MissingPermission") // The panel asks before it calls this.
        fun open(): Sound? {
            for (rate in intArrayOf(WAV_RATE, 44_100)) for (source in intArrayOf(MediaRecorder.AudioSource.VOICE_RECOGNITION, MediaRecorder.AudioSource.MIC)) {
                val least = AudioRecord.getMinBufferSize(rate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
                if (least <= 0) continue
                // Two seconds of room: a busy screen must not lose a word.
                val record = runCatching { AudioRecord(source, rate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, maxOf(least, rate * 4)) }.getOrNull() ?: continue
                if (record.state == AudioRecord.STATE_INITIALIZED) {
                    runCatching { record.startRecording() }
                    if (record.recordingState == AudioRecord.RECORDSTATE_RECORDING) return Microphone(record, rate)
                }
                record.release()
            }
            return null
        }
    }
}
