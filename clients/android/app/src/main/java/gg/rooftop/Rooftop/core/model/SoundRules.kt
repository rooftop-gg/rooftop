package gg.rooftop.Rooftop.core.model

/** The rules of the soundbox beyond Rooftop's own sounds, the same as `shared/soundbox.ts`. */

/** How many sounds of one's own, how long, how heavy, and how long their name. The server holds to all four. */
const val OWN_SOUNDS_MAX = 24
const val SOUND_SECONDS = 5.0
const val SOUND_BYTES = 520_000
const val SOUND_NAME_MAX = 24
private const val SOUND_EMOJI_MAX = 24

const val SOUND_FAVORITES_MAX = 24
const val SOUND_VOLUME = 0.6f
const val ENTRANCE_SOUND_EVERY_MS = 10_000L

/** What a name is cut to when it comes from someone else. */
private const val HEARD_NAME_MAX = 40
private val SOUND_FILE = Regex("^[a-f0-9]{32}$")

fun isSoundFile(id: String?): Boolean = id != null && SOUND_FILE.matches(id)

/** What someone sent, as this app may play it; null for a sound it does not know, or that is none. */
fun PlayedSound.checked(): PlayedSound? = when {
    STARTER_SOUNDS.any { it.id == box } -> PlayedSound(box = box)
    isSoundFile(file) -> PlayedSound(name = name.take(HEARD_NAME_MAX), file = file)
    else -> null
}

fun OwnSound.played() = PlayedSound(name = name, file = file)

/** How a favourite or the entrance sound is kept. */
val PlayedSound.key: String get() = if (box.isNotEmpty()) "box:$box" else "file:${file.orEmpty()}"

/** `box:<id>`, one of Rooftop's bare id, or `file:<32 hex>`; null for anything else. */
fun soundKey(raw: String?): String? {
    val said = raw?.trim() ?: return null
    if (said.startsWith("file:")) return said.removePrefix("file:").lowercase().takeIf(::isSoundFile)?.let { "file:$it" }
    val id = said.removePrefix("box:")
    return if (STARTER_SOUNDS.any { it.id == id }) "box:$id" else null
}

/** The sound kept under a key, null once it is gone. */
fun soundOf(raw: String?, own: List<OwnSound>): PlayedSound? {
    val key = soundKey(raw) ?: return null
    if (key.startsWith("box:")) return PlayedSound(box = key.removePrefix("box:"))
    return own.firstOrNull { it.played().key == key }?.played()
}

fun soundFavorites(raw: List<String>): List<String> = raw.mapNotNull(::soundKey).distinct().take(SOUND_FAVORITES_MAX)

/** Past the most one keeps, the oldest makes room. */
fun toggledFavorite(list: List<String>, raw: String): List<String> {
    val clean = soundFavorites(list)
    val key = soundKey(raw) ?: return clean
    return if (key in clean) clean - key else (clean + key).takeLast(SOUND_FAVORITES_MAX)
}

/** What the room of the call lets one do. */
data class SoundRoom(
    /** Neither the away room, nor one whose microphones are locked. */
    val talk: Boolean = true,
    val mutedOnJoin: Boolean = false,
    val pausedUntil: Long = 0L,
)

/** [room] is null in a private call. [held]: by a moderator. */
fun maySound(room: SoundRoom?, held: Boolean, now: Long): Boolean =
    !held && (room == null || (room.talk && room.pausedUntil <= now))

/** The entrance sound is a voice room's: one comes quietly into a room that cuts the mic, or that this phone knows nothing of. */
fun mayEnterWithSound(room: SoundRoom?, held: Boolean, last: Long, now: Long): Boolean =
    room != null && !room.mutedOnJoin && maySound(room, held, now) && (last <= 0L || now - last >= ENTRANCE_SOUND_EVERY_MS)

/** The name of a new sound, from its file's. */
fun soundNameOf(fileName: String): String =
    fileName.substringBeforeLast('.').split(Regex("[_\\-\\s]+")).filter { it.isNotEmpty() }.joinToString(" ").take(SOUND_NAME_MAX).trim()

/**
 * The emojis of a sound, as many as the server takes (`isEmoji` in `shared/protocol/text.ts`), each whole: skin, family, flag
 * and all. One of a server's own, `:name:`, is left as it is.
 */
fun soundEmojiOf(raw: String): String {
    val said = raw.trim()
    if (said.length <= SOUND_EMOJI_MAX || (said.startsWith(':') && said.endsWith(':'))) return said
    var kept = 0
    while (kept < said.length) {
        val next = emojiEnd(said, kept)
        if (next > SOUND_EMOJI_MAX) break
        kept = next
    }
    return said.substring(0, kept).trimEnd()
}

/** Where the emoji that starts at [from] ends. */
private fun emojiEnd(said: String, from: Int): Int {
    val first = said.codePointAt(from)
    var end = from + Character.charCount(first)
    if (isFlagHalf(first) && end < said.length && isFlagHalf(said.codePointAt(end))) end += 2
    while (end < said.length) {
        val next = said.codePointAt(end)
        if (said[end - 1] != JOINER && !joinsEmoji(next)) break
        end += Character.charCount(next)
    }
    return end
}

private const val JOINER = '\u200D'

private fun isFlagHalf(code: Int) = code in 0x1F1E6..0x1F1FF

/** The joiner, the emoji look, a key's frame, a skin, or a piece of a region's flag. */
private fun joinsEmoji(code: Int) =
    code == JOINER.code || code == 0xFE0F || code == 0x20E3 || code in 0x1F3FB..0x1F3FF || code in 0xE0020..0xE007F
