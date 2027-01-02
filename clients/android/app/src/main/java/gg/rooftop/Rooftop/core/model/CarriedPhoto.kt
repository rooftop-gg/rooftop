package gg.rooftop.Rooftop.core.model

/**
 * My photo on a server somebody runs themselves: Rooftop's own servers read it from the account, that one has to be
 * given it, as the web (`carryPhoto`) and Desktop (`carried_photo.rs`) do.
 */
class CarriedPhoto {
    sealed interface Step {
        data object Nothing : Step

        /** The one given before is no longer mine. */
        data object TakeOff : Step

        data class Give(val photo: String) : Step
    }

    /** The photo on its way to each server. */
    private val going = mutableMapOf<String, String>()

    /**
     * What to do for the server at [base]. [mine] is the photo of the account, [shown] whether that server shows one
     * of me, [given] the last one it got from here. [ready] is false as long as either side is not connected: what is
     * known of the account may then be old.
     */
    fun next(base: String, ready: Boolean, mine: String?, shown: Boolean, given: String?): Step {
        if (!ready) return Step.Nothing
        val photo = mine?.takeIf { it.isNotBlank() && it != "none" }
        if (photo == null) {
            going.remove(base)
            // Only what came from here is taken off: a photo put on by other means is not ours to remove.
            return if (given != null) Step.TakeOff else Step.Nothing
        }
        if ((shown && given == photo) || going[base] == photo) return Step.Nothing
        going[base] = photo
        return Step.Give(photo)
    }

    /**
     * The sending of [photo] is over. True when it can be put on: [file] arrived, it is still [mine], and that server
     * is still the one open. Otherwise it is tried again the next time.
     */
    fun arrived(base: String, photo: String, file: String?, ready: Boolean, mine: String?): Boolean {
        if (going[base] != photo) return false
        going.remove(base)
        return file != null && ready && mine == photo
    }
}

/** What a picture is by its first bytes, as (extension, type), or null for anything a profile photo cannot be. */
fun photoKindOf(bytes: ByteArray): Pair<String, String>? {
    fun at(from: Int, text: String) =
        bytes.size >= from + text.length && text.indices.all { bytes[from + it] == text[it].code.toByte() }
    return when {
        at(0, "\u00FF\u00D8\u00FF") -> "jpg" to "image/jpeg"
        at(0, "\u0089PNG") -> "png" to "image/png"
        at(0, "GIF8") -> "gif" to "image/gif"
        at(0, "RIFF") && at(8, "WEBP") -> "webp" to "image/webp"
        else -> null
    }
}
