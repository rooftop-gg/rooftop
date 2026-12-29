package gg.rooftop.Rooftop.ui.assets

import java.util.Locale

/**
 * Canonical bundled Rooftop graphical assets synced from `src/public/assets/` and `native/assets/`
 * by `tools/sync-android-assets.mjs` (enforced by `shared/graphic-assets.test.ts` and `tools/check-web-gate.mjs`).
 */
object RooftopAssets {
    private const val BASE = "file:///android_asset/rooftop"

    const val AVATAR_PRESET_COUNT = 32

    const val BRAND_MARK = "$BASE/brand/rooftop-mark.png"
    const val BRAND_LOGO_LIGHT = "$BASE/brand/rooftop-logo-light.png"
    const val BRAND_LOGO_DARK = "$BASE/brand/rooftop-logo-dark.png"

    /**
     * Exact 1:1 port of Web `src/app/avatar.ts` `avatarPresetSlotOf(name)` so every member gets
     * the exact same illustrated default portrait across Web, Desktop, and Android.
     */
    fun avatarPresetSlotOf(name: String): Int {
        val clean = name.trim().lowercase(Locale.ROOT)
        var hash = 0u
        var i = 0
        while (i < clean.length) {
            val cp = clean.codePointAt(i)
            hash = hash * 73u + cp.toUInt()
            i += Character.charCount(cp)
        }
        val mixed = (hash shr 5) xor hash
        return (mixed % AVATAR_PRESET_COUNT.toUInt()).toInt()
    }

    fun avatarPresetUri(slot: Int): String = "$BASE/avatars/${slot.coerceIn(0, AVATAR_PRESET_COUNT - 1)}.webp"

    fun ambianceUri(id: String): String {
        val key = when (id.trim().lowercase(Locale.ROOT)) {
            "crepuscule", "dusk" -> "crepuscule"
            "matin", "morning" -> "matin"
            "pluie", "rain" -> "pluie"
            else -> "nuit"
        }
        return "$BASE/ambiances/$key.webp"
    }

    fun lootboxUri(stage: String = "closed"): String {
        val file = when (stage.trim().lowercase(Locale.ROOT)) {
            "cracked" -> "lootbox-cracked.webp"
            "open" -> "lootbox-open.webp"
            "open-empty", "empty" -> "lootbox-open-empty.webp"
            else -> "lootbox-closed.webp"
        }
        return "$BASE/loot/$file"
    }

    fun badgeUri(badgeId: String, animated: Boolean = false): String? {
        val id = badgeId.trim().lowercase(Locale.ROOT)
        return when {
            id.contains("early26") || id.contains("early") ->
                if (animated) "$BASE/badges/early26-spin-64px.webp" else "$BASE/badges/early26-front-r-64px.png"
            id.contains("o4b") || id.contains("out-4-blood") || id.contains("out4blood") ->
                if (animated) "$BASE/badges/o4b-spin-64px.webp" else "$BASE/badges/o4b-front-64px.png"
            id.contains("werewolf") || id.contains("wolf") ->
                if (animated) "$BASE/badges/werewolf-spin-64px.webp" else "$BASE/badges/werewolf-front-64px.png"
            else -> null
        }
    }

    /** Resolves server-sent `preset:N` or canonical `assets/...` references to bundled Android asset URIs. */
    fun resolveLocalAsset(raw: String?): String? {
        val v = raw?.trim().orEmpty()
        if (v.isEmpty()) return null
        if (v.startsWith("file:///android_asset/")) return v
        if (v.startsWith("preset:")) {
            val n = v.removePrefix("preset:").toIntOrNull() ?: return null
            if (n in 0 until AVATAR_PRESET_COUNT) return avatarPresetUri(n)
            return null
        }
        val rel = v.removePrefix("/")
        return when {
            rel == "assets/rooftop-mark.svg" || rel == "assets/rooftop-logomark.svg" -> BRAND_MARK
            rel == "assets/rooftop-logo-light.svg" -> BRAND_LOGO_LIGHT
            rel == "assets/rooftop-logo-dark.svg" -> BRAND_LOGO_DARK
            rel.startsWith("assets/avatars/") -> "$BASE/${rel.removePrefix("assets/")}"
            rel.startsWith("assets/ambiances/") -> "$BASE/${rel.removePrefix("assets/")}"
            rel.startsWith("assets/loot/") -> "$BASE/${rel.removePrefix("assets/")}"
            rel.startsWith("assets/badges/") -> {
                val baseName = rel.substringAfterLast('/')
                badgeUri(baseName, animated = baseName.endsWith(".webp"))
            }
            else -> null
        }
    }
}
