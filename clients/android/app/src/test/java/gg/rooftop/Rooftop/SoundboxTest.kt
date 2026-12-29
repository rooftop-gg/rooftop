package gg.rooftop.Rooftop

import android.media.AudioFormat
import gg.rooftop.Rooftop.core.model.OwnSound
import gg.rooftop.Rooftop.core.model.PlayedSound
import gg.rooftop.Rooftop.core.model.SOUND_BYTES
import gg.rooftop.Rooftop.core.model.SoundRoom
import gg.rooftop.Rooftop.core.model.checked
import gg.rooftop.Rooftop.core.model.key
import gg.rooftop.Rooftop.core.model.mayEnterWithSound
import gg.rooftop.Rooftop.core.model.maySound
import gg.rooftop.Rooftop.core.model.played
import gg.rooftop.Rooftop.core.model.soundEmojiOf
import gg.rooftop.Rooftop.core.model.soundFavorites
import gg.rooftop.Rooftop.core.model.soundKey
import gg.rooftop.Rooftop.core.model.soundNameOf
import gg.rooftop.Rooftop.core.model.soundOf
import gg.rooftop.Rooftop.core.model.toggledFavorite
import gg.rooftop.Rooftop.core.net.callSoundMessage
import gg.rooftop.Rooftop.core.net.keepSoundMessage
import gg.rooftop.Rooftop.core.net.readAtMost
import gg.rooftop.Rooftop.voice.Samples
import gg.rooftop.Rooftop.voice.SoundGatherer
import gg.rooftop.Rooftop.voice.SoundLoads
import gg.rooftop.Rooftop.voice.at
import gg.rooftop.Rooftop.voice.soundGain
import gg.rooftop.Rooftop.voice.wav
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException
import java.io.InputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.sin
import kotlin.math.sqrt

/** The soundbox as `shared/soundbox.ts` and the website hold it. */
class SoundboxTest {
    private val file = "0123456789abcdef0123456789abcdef"
    private val mine = OwnSound(file, "Porte", "🚪")

    @Test
    fun aSoundIsKeptUnderItsKeyUntilItIsRemoved() {
        assertEquals("box:airhorn", soundKey("airhorn"))
        assertEquals("box:airhorn", soundKey(" box:airhorn "))
        assertEquals("file:$file", soundKey("file:${file.uppercase()}"))
        listOf(null, "", "box:nope", "file:../secret", file).forEach { assertNull(it, soundKey(it)) }
        assertEquals(PlayedSound(name = "Porte", file = file), soundOf("file:$file", listOf(mine)))
        assertNull("removed since", soundOf("file:$file", emptyList()))
        assertEquals("file:$file", mine.played().key)
    }

    @Test
    fun theOldestFavoriteMakesRoom() {
        val many = (10..33).map { "file:${"a".repeat(30)}$it" }
        assertEquals(24, many.size)
        val next = toggledFavorite(many, "airhorn")
        assertEquals(24, next.size)
        assertEquals("box:airhorn", next.last())
        assertFalse(many.first() in next)
        assertEquals(many.drop(1), toggledFavorite(next, "box:airhorn"))
        assertEquals(listOf("box:boo"), soundFavorites(listOf("boo", "box:boo", "nope")))
    }

    @Test
    fun whatIsNoSoundIsNotPlayed() {
        assertNull(PlayedSound(box = "nope").checked())
        assertNull(PlayedSound(file = "https://elsewhere.example/a.mp3", name = "x").checked())
        assertEquals(40, PlayedSound(file = file, name = "x".repeat(200)).checked()!!.name.length)
        assertEquals(PlayedSound(box = "boo"), PlayedSound(box = "boo", name = "x").checked())
    }

    @Test
    fun oneComesQuietlyWhereOneMayNotBeHeard() {
        val now = 100_000L
        fun enters(room: SoundRoom?, held: Boolean = false, last: Long = 0L) = mayEnterWithSound(room, held, last, now)
        assertTrue(enters(SoundRoom()))
        assertFalse("nothing known of it", enters(null))
        assertFalse("the mic is cut on the way in", enters(SoundRoom(mutedOnJoin = true)))
        assertFalse("away, or locked", enters(SoundRoom(talk = false)))
        assertFalse("paused", enters(SoundRoom(pausedUntil = now + 1)))
        assertFalse("held by a moderator", enters(SoundRoom(), held = true))
        assertFalse("just heard", enters(SoundRoom(), last = now - 9_999))
        assertTrue(enters(SoundRoom(pausedUntil = now), last = now - 10_000))
        assertTrue("a private call, or a room that only cuts the mic", maySound(null, false, now) && maySound(SoundRoom(mutedOnJoin = true), false, now))
        assertFalse(maySound(null, true, now))
    }

    @Test
    fun aNewSoundIsNamedAfterItsFile() {
        assertEquals("ma super porte", soundNameOf("ma_super-porte.final.mp3").removeSuffix(".final"))
        assertEquals(24, soundNameOf("a".repeat(60) + ".wav").length)
        assertEquals("", soundNameOf("__.wav"))
    }

    @Test
    fun whatIsSentIsTheServersOwnMessage() {
        assertEquals(
            Json.parseToJsonElement("""{"t":"say","to":"a","text":"","sound":{"file":"$file","name":"Porte"},"call":true}"""),
            callSoundMessage("a", mine.played()),
        )
        assertEquals(Json.parseToJsonElement("""{"t":"sound","file":"$file","name":"Porte"}"""), keepSoundMessage(file, "Porte", ""))
        assertEquals(Json.parseToJsonElement("""{"t":"sound","file":"$file","name":"Porte","emoji":"🚪"}"""), keepSoundMessage(file, "Porte", "🚪"))
    }

    private class Endless(private val most: Int) : InputStream() {
        var given = 0
        override fun read(): Int = if (given >= most) -1 else 0.also { given++ }
        override fun read(into: ByteArray, from: Int, size: Int): Int =
            if (given >= most) -1 else minOf(size, 8_192, most - given).also { given += it }
    }

    @Test
    fun aDownloadIsCutOnceItIsHeavierThanASound() {
        assertEquals(SOUND_BYTES, Endless(SOUND_BYTES).readAtMost(SOUND_BYTES).size)
        assertThrows(IOException::class.java) { Endless(SOUND_BYTES + 1).readAtMost(SOUND_BYTES) }
        val endless = Endless(Int.MAX_VALUE)
        assertThrows(IOException::class.java) { endless.readAtMost(SOUND_BYTES) }
        assertEquals("nothing more is taken", SOUND_BYTES + 1, endless.given)
    }

    private fun bytes(size: Int, put: ByteBuffer.() -> Unit): ByteBuffer {
        val all = ByteBuffer.allocate(size).order(ByteOrder.LITTLE_ENDIAN)
        all.put()
        all.rewind()
        return all
    }

    @Test
    fun samplesThatAreNoNumberAreSilence() {
        val from = SoundGatherer(48_000, 1, AudioFormat.ENCODING_PCM_FLOAT, 1.0, null)
        from.take(bytes(20) { putFloat(Float.NaN).putFloat(Float.POSITIVE_INFINITY).putFloat(Float.NEGATIVE_INFINITY).putFloat(0.5f).putFloat(-0.5f) })
        val heard = from.samples()
        assertEquals(listOf(0f, 0f, 0f, 0.5f, -0.5f), heard.mono.toList())
        assertTrue(soundGain(heard.mono).isFinite())
    }

    @Test
    fun everyKindOfSampleIsReadTheSame() {
        fun one(encoding: Int, size: Int, put: ByteBuffer.() -> Unit) =
            SoundGatherer(8_000, 1, encoding, 1.0, null).also { it.take(bytes(size, put)) }.samples().mono.single()
        assertEquals(-0.5f, one(AudioFormat.ENCODING_PCM_16BIT, 2) { putShort(-16_384) }, 0.001f)
        assertEquals(-0.5f, one(AudioFormat.ENCODING_PCM_8BIT, 1) { put(64) }, 0.001f)
        assertEquals(-0.5f, one(AudioFormat.ENCODING_PCM_24BIT_PACKED, 3) { put(0).put(0).put(0xc0.toByte()) }, 0.001f)
        assertEquals(-0.5f, one(AudioFormat.ENCODING_PCM_32BIT, 4) { putInt(-1_073_741_824) }, 0.001f)
    }

    @Test
    fun aNewSoundStartsWhereItIsHeardAndHoldsFiveSeconds() {
        val from = SoundGatherer(1_000, 2, AudioFormat.ENCODING_PCM_16BIT, 5.0, 0.003f)
        from.take(bytes(4 * 1_000) {})
        assertTrue("silence is passed over", from.empty)
        // On one side only: a channel is enough.
        from.take(bytes(4 * 9_000) { repeat(9_000) { putShort(0).putShort(8_000) } })
        assertTrue(from.full)
        assertEquals(5_000, from.samples().mono.size)
        assertEquals(4_000 / 32_768f, from.samples().mono.first(), 0.0001f)
    }

    private fun tone(level: Float, size: Int = 48_000) = FloatArray(size) { (sin(2 * PI * 440 * it / 48_000) * level).toFloat() }
    private fun rms(all: FloatArray) = sqrt(all.sumOf { (it * it).toDouble() } / all.size)

    @Test
    fun aLoudSoundAndASoftOneAreHeardAlike() {
        val loud = tone(0.9f)
        assertEquals(0.159, rms(loud) * soundGain(loud), 0.002) // no less than a quarter
        val mid = tone(0.3f)
        assertEquals(0.125, rms(mid) * soundGain(mid), 0.01)
        assertEquals("no more than three times", 3f, soundGain(tone(0.03f)), 0f)
        assertEquals(1f, soundGain(FloatArray(100)), 0f)
        val click = FloatArray(1_000) { if (it == 0) 0.9f else 0.02f }
        assertTrue("never past its peak", 0.9f * soundGain(click) <= 0.951f)
    }

    @Test
    fun aSoundOfFiveSecondsFitsAndEndsOnNothing() {
        val made = Samples(tone(0.5f, 44_100 * 5), 44_100).at(48_000)
        assertTrue(abs(made.mono.size - 240_000) <= 1)
        val wav = made.wav(1f, fade = 960)
        assertTrue(wav.size <= SOUND_BYTES)
        val read = ByteBuffer.wrap(wav).order(ByteOrder.LITTLE_ENDIAN)
        assertEquals("RIFF", String(wav, 0, 4))
        assertEquals(wav.size - 8, read.getInt(4))
        assertEquals(48_000, read.getInt(24))
        assertEquals(wav.size - 44, read.getInt(40))
        assertTrue(abs(read.getShort(wav.size - 2).toInt()) < 40)
    }

    @Test
    fun anEmojiIsKeptWholeOrNotAtAll() {
        val family = "\uD83D\uDC68\u200D\uD83D\uDC69\u200D\uD83D\uDC67\u200D\uD83D\uDC66"
        val scotland = "\uD83C\uDFF4" + "gbsct".map { String(Character.toChars(0xE0000 + it.code)) }.joinToString("") + String(Character.toChars(0xE007F))
        val france = "\uD83C\uDDEB\uD83C\uDDF7"
        val wave = "\uD83D\uDC4B\uD83C\uDFFD"
        val key = "1\uFE0F\u20E3"
        listOf(family, scotland, france, wave, key, "\u2764\uFE0F").forEach {
            assertEquals(it, soundEmojiOf(" $it "))
            val many = soundEmojiOf(it.repeat(20))
            assertTrue(many.length in 1..24)
            assertEquals("no piece of one", many, it.repeat(many.length / it.length))
        }
        assertTrue(family.length > 8)
        assertEquals("too long for the server", "", soundEmojiOf(List(9) { "\uD83D\uDC68" }.joinToString("\u200D")))
        assertEquals("", soundEmojiOf("  "))
        val ours = ":a_long_name_of_one_of_a_server:"
        assertEquals(ours, soundEmojiOf(ours))
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun onesOwnSoundPassesSlowOnesAndALateOneIsNotPlayed() = runTest {
        var now = 0L
        val loads = SoundLoads(backgroundScope) { now }
        val slow = CompletableDeferred<ByteArray>()
        val wav = ByteArray(1)
        val others = List(SoundLoads.AT_ONCE) { async { loads.get("other$it", false) { slow.await() } } }
        runCurrent()
        assertNull("one too many", loads.get("fifth", false) { wav })
        assertEquals("one's own", wav, loads.get("mine", true) { wav })
        now = SoundLoads.LATE_MS
        val justAsked = async { loads.get("other0", false) { error("already on its way") } }
        runCurrent()
        now++
        slow.complete(wav)
        assertTrue("too late", others.all { it.await() == null })
        assertEquals("asked since", wav, justAsked.await())
        assertEquals("there is room again", wav, loads.get("fifth", false) { wav })
    }
}
