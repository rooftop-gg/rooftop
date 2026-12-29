package gg.rooftop.Rooftop.core.model

/**
 * Canonical Rooftop Soundbox starter catalog matching `shared/soundbox.ts` (`STARTERS` & `ROOM_SOUND_EVERY`)
 * plus canonical ambiance choices bundled in `assets/rooftop/ambiances/`.
 */
data class StarterSound(
    val id: String,
    val emoji: String,
    val labelFr: String,
    val labelEn: String,
    val category: String, // "rooftop"
) {
    fun label(isFrench: Boolean): String = if (isFrench) labelFr else labelEn
}

const val SOUNDBOX_COOLDOWN_MS = 500L

val STARTER_SOUNDS: List<StarterSound> = listOf(
    StarterSound("airhorn", "📯", "Klaxon", "Air horn", "rooftop"),
    StarterSound("rimshot", "🥁", "Ba dum tss", "Ba dum tss", "rooftop"),
    StarterSound("applause", "👏", "Bravo", "Applause", "rooftop"),
    StarterSound("laugh", "😂", "Rires", "Laughs", "rooftop"),
    StarterSound("trombone", "🎺", "Raté", "Sad trombone", "rooftop"),
    StarterSound("boo", "👎", "Hou", "Boo", "rooftop"),
    StarterSound("crickets", "🦗", "Grillons", "Crickets", "rooftop"),
    StarterSound("levelup", "⬆️", "Level up", "Level up", "rooftop"),
)

fun findStarterSound(id: String): StarterSound? =
    STARTER_SOUNDS.firstOrNull { it.id.equals(id.trim(), ignoreCase = true) }

fun canTriggerSoundbox(lastTriggeredMs: Long, nowMs: Long): Boolean =
    lastTriggeredMs <= 0L || (nowMs - lastTriggeredMs) >= SOUNDBOX_COOLDOWN_MS

val AMBIANCE_IDS: List<String> = listOf("none", "nuit", "crepuscule", "pluie", "matin")

fun normalizeAmbianceId(raw: String?): String = when (raw?.trim()?.lowercase()) {
    "nuit", "night" -> "nuit"
    "crepuscule", "dusk" -> "crepuscule"
    "pluie", "rain" -> "pluie"
    "matin", "morning" -> "matin"
    else -> "none"
}
