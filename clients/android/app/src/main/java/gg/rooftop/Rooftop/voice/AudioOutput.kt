package gg.rooftop.Rooftop.voice

/** Where the sound of a call may go. Android takes the microphone of the same device: there is no other choice to give. */
data class AudioOutput(
    val id: String,
    /** « speaker », « earpiece », « wired » or « bluetooth », as `LiveVoiceState.audioRoute`. */
    val kind: String,
    /** The name of a Bluetooth device; null for those that everybody names the same. */
    val name: String?,
    val used: Boolean,
)
