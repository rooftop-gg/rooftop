package gg.rooftop.Rooftop.core.model

/** Why a call is not, or is no longer, on this phone. */
enum class VoiceRefusal {
    PRIVATE_ROOM, NO_GUESTS, ROOM_FULL, CALL_FULL, BANNED, NO_MEDIA, CALLS_DOWN, MOVED, NOT_FRIENDS, FORBIDDEN, NEEDS_INVITE, SUSPENDED, NO_ENCRYPTION, OTHER
}

/**
 * What an error on the voice connection of a server says of the call; null when it says nothing of it.
 * [waiting]: the call was asked for and the server has not let us in yet, so any answer but its media is a refusal.
 */
fun placeVoiceRefusal(code: String, channel: String?, waiting: Boolean): VoiceRefusal? {
    // Said with its room, only the camera or the screen is refused: the call goes on.
    if (channel != null) return null
    return when (code) {
        "call_moved" -> VoiceRefusal.MOVED
        "call_full" -> VoiceRefusal.ROOM_FULL
        "no_media" -> VoiceRefusal.NO_MEDIA
        // Answered to where one says one is, never to anything else: the server already took the seat back.
        "private_room" -> VoiceRefusal.PRIVATE_ROOM
        "no_guests" -> VoiceRefusal.NO_GUESTS
        "banned_room" -> VoiceRefusal.BANNED
        else -> when {
            !waiting -> null
            code == "forbidden" -> VoiceRefusal.FORBIDDEN
            else -> VoiceRefusal.OTHER
        }
    }
}

/**
 * The same for a private call. Friends and messages answer on that connection too: only what a call is answered
 * counts, and « full » or « friends » only while it is asked for (a group answers them as well).
 */
fun homeVoiceRefusal(code: String, nonce: String?, waiting: Boolean): VoiceRefusal? = when {
    code == "no_media" -> VoiceRefusal.CALLS_DOWN
    !waiting || nonce != null -> null
    code == "full" -> VoiceRefusal.CALL_FULL
    code == "friends" -> VoiceRefusal.NOT_FRIENDS
    else -> null
}

/** Turned away at the server's door itself (`refused`). */
fun doorRefusal(reason: String): VoiceRefusal = when (reason) {
    "banned" -> VoiceRefusal.SUSPENDED
    "invite" -> VoiceRefusal.NEEDS_INVITE
    else -> VoiceRefusal.OTHER
}
