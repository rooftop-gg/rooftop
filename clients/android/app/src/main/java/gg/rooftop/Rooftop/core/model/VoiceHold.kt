package gg.rooftop.Rooftop.core.model

/** Whether a sanction said for [channel] of [base] is about the call we are in: never a private call, nor another server's. */
fun isOurRoomCall(inPrivateCall: Boolean, callBase: String?, callChannel: String?, base: String, channel: String): Boolean =
    !inPrivateCall && channel.isNotBlank() && callBase == base && callChannel == channel

/** What a moderator keeps cut for us in the room we are in, and what was open before: the lift gives back that, no more. */
data class VoiceHold(
    val mic: Boolean = false,
    val sound: Boolean = false,
    val micWasOn: Boolean = false,
    val soundWasOn: Boolean = false,
) {
    /** Deafened by a moderator, one does not talk either. */
    val holdsMic: Boolean get() = mic || sound

    /** Told again (another connection, coming back), it is already cut: what was open before is not forgotten. */
    fun cutMic(muted: Boolean): VoiceHold = if (mic) this else copy(mic = true, micWasOn = micWasOn || !muted)
    fun cutSound(deafened: Boolean): VoiceHold = if (sound) this else copy(sound = true, soundWasOn = soundWasOn || !deafened)

    /** Back in the same room: the server tells again what it still holds. One lifted meanwhile holds nothing. */
    fun reconnected(): VoiceHold = copy(mic = false, sound = false)

    /** All told: what is not held any more was lifted while we were away. The next sanction starts from what is open then. */
    fun allTold(): VoiceHold = copy(micWasOn = micWasOn && mic, soundWasOn = soundWasOn && sound)

    /** Cut by oneself since: it stays so. Without sound, one does not talk either. */
    fun mutedByOneself(): VoiceHold = copy(micWasOn = false)
    fun deafenedByOneself(): VoiceHold = copy(micWasOn = false, soundWasOn = false)

    fun micLifted(): VoiceHold = copy(mic = false, micWasOn = false)
    fun soundLifted(): VoiceHold = copy(sound = false, soundWasOn = false)

    fun micComesBack(deafened: Boolean): Boolean = mic && micWasOn && !sound && !deafened
    fun soundComesBack(): Boolean = sound && soundWasOn
}
