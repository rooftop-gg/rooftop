package gg.rooftop.Rooftop.ui

import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.saveable.listSaver
import gg.rooftop.Rooftop.core.model.UserProfile
import gg.rooftop.Rooftop.core.text.RooftopChatStyleEngine
import gg.rooftop.Rooftop.ui.assets.RooftopAssets
import java.net.URLEncoder
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/** What changing one's profile knows without a screen. The limits are the server's (`shared/profiles.ts`). */
object ProfileEdit {
    const val NAME_MAX = 32
    const val MOOD_MAX = 80

    /** The pictures offered at first, spread over the whole set, as on the desktop. */
    private val FIRST_AVATARS = listOf(0, 3, 6, 8, 11, 14, 17, 19, 22, 25, 28, 30)

    /** The ready picture worn: the one chosen, the one everybody without a photo has, or none under a photo. */
    fun wornAvatar(avatar: String?, name: String): Int? = when {
        avatar.isNullOrBlank() -> RooftopAssets.avatarPresetSlotOf(name)
        avatar.startsWith("preset:") -> avatar.removePrefix("preset:").toIntOrNull()?.takeIf { it in 0 until RooftopAssets.AVATAR_PRESET_COUNT }
        else -> null
    }

    /** Twelve pictures or all of them; the one worn is always there. */
    fun avatars(worn: Int?, all: Boolean): List<Int> = when {
        all -> (0 until RooftopAssets.AVATAR_PRESET_COUNT).toList()
        worn == null || worn in FIRST_AVATARS -> FIRST_AVATARS
        else -> listOf(worn) + FIRST_AVATARS.dropLast(1)
    }

    fun friendLink(site: String, handle: String): String =
        "${site.trimEnd('/')}/i/@${URLEncoder.encode(handle, "UTF-8").replace("+", "%20")}"
}

/** One's profile, or what stands for it until the server has given it. */
fun RooftopUiState.myProfile(): UserProfile =
    profiles.firstOrNull { it.id == RooftopChatStyleEngine.DEFAULT_PROFILE_ID }
        ?: profiles.firstOrNull()
        ?: UserProfile(isDefault = true, name = account.name.orEmpty(), avatar = selfAvatar, mood = selfMood.takeIf { it.isNotBlank() })

/** One thing changed on the profile. The rest is not sent: another device may have changed it since. */
class ProfileChange private constructor(name: String, value: String?) {
    val fields: JsonObject = JsonObject(mapOf(name to (value?.let { JsonPrimitive(it) } ?: JsonNull)))

    companion object {
        fun name(name: String) = ProfileChange("name", name.trim().take(ProfileEdit.NAME_MAX))
        fun mood(mood: String) = ProfileChange("mood", mood.trim().take(ProfileEdit.MOOD_MAX).ifEmpty { null })
        fun color(hex: String) = ProfileChange("color", RooftopChatStyleEngine.bannerColor(hex))
        fun readyAvatar(slot: Int) = ProfileChange("avatar", "preset:$slot")
        fun banner(fileId: String?) = ProfileChange("profileBanner", fileId)
        fun photo(fileId: String) = ProfileChange("avatar", fileId)
        fun noAvatar() = ProfileChange("avatar", null)
    }
}

/** The changes sent and not answered yet: the server answers them in the order they came. */
class ProfileSaves {
    private class Asked(val done: (Boolean) -> Unit)

    private val asked = ArrayDeque<Asked>()

    /** Gives back what to call when the answer took too long. */
    fun sent(done: (Boolean) -> Unit): () -> Unit {
        val one = Asked(done)
        asked.addLast(one)
        return { if (asked.remove(one)) one.done(false) }
    }

    /** False when nothing was waiting for it. */
    fun answered(saved: Boolean): Boolean {
        val one = asked.removeFirstOrNull() ?: return false
        one.done(saved)
        return true
    }
}

/** A line changed where it is read: closed, being written, sent, or refused with the reason. */
data class LineEdit(val text: String = "", val open: Boolean = false, val sending: Boolean = false, val trouble: String? = null) {
    fun typed(raw: String, max: Int) = LineEdit(raw.replace('\n', ' ').take(max), open = true)
    fun sent() = copy(sending = true, trouble = null)

    /** Refused, it stays open with what was written. */
    fun answered(trouble: String?) = if (trouble == null) LineEdit() else copy(sending = false, trouble = trouble)

    companion object {
        fun of(text: String) = LineEdit(text, open = true)

        val Saver: Saver<LineEdit, Any> = listSaver<LineEdit, Any>(
            save = { listOf(it.text, it.open, it.trouble.orEmpty()) },
            restore = { LineEdit(it[0] as String, it[1] as Boolean, trouble = (it[2] as String).ifEmpty { null }) },
        )
    }
}

/**
 * How a photo sits in its round frame. Everything is counted in frames: 1 is the side of the frame, whatever its size on
 * screen. The photo always covers it (`AvatarCropState`, on the desktop).
 */
data class PhotoFrame(val photoWidth: Int, val photoHeight: Int, val zoom: Float = 1f, val x: Float = 0f, val y: Float = 0f, val banner: Boolean = false) {
    data class Square(val left: Int, val top: Int, val side: Int)

    // Offsets are measured in frame widths, even for the short banner.
    val ratio get() = if (banner) 3 else 1
    private val short = minOf(photoWidth, photoHeight * ratio).coerceAtLeast(1)
    val width: Float get() = photoWidth.toFloat() / short * zoom
    val height: Float get() = photoHeight.toFloat() / short * zoom

    private fun held(): PhotoFrame {
        val farX = ((width - 1f) / 2f).coerceAtLeast(0f)
        val farY = ((height - 1f / ratio) / 2f).coerceAtLeast(0f)
        return copy(x = x.coerceIn(-farX, farX), y = y.coerceIn(-farY, farY))
    }

    fun moved(dx: Float, dy: Float): PhotoFrame = copy(x = x + dx, y = y + dy).held()

    /** What is in the middle stays there. */
    fun zoomedTo(next: Float): PhotoFrame {
        val to = next.coerceIn(1f, MAX_ZOOM)
        return copy(zoom = to, x = x * to / zoom, y = y * to / zoom).held()
    }

    fun recentred(): PhotoFrame = PhotoFrame(photoWidth, photoHeight, banner = banner)

    /** The part of the photo to keep, in its own pixels. */
    fun square(): Square {
        val exact = short / zoom
        val side = exact.toInt().coerceAtLeast(1)
        val left = ((photoWidth - exact) / 2f - x * exact).toInt().coerceIn(0, photoWidth - side)
        val top = ((photoHeight - exact / ratio) / 2f - y * exact).toInt().coerceIn(0, photoHeight - (side / ratio).coerceAtLeast(1))
        return Square(left, top, side)
    }

    companion object {
        const val MAX_ZOOM = 3.5f

        /** By how much to divide a photo when it is read, so its long side holds in [max]. */
        fun sampleFor(width: Int, height: Int, max: Int = 2048): Int {
            var sample = 1
            while (maxOf(width, height) / sample > max) sample *= 2
            return sample
        }
    }
}
