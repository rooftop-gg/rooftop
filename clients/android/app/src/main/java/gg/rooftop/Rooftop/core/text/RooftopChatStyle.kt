package gg.rooftop.Rooftop.core.text

import kotlinx.serialization.Serializable
import java.util.Locale
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow

/**
 * Canonical cross-platform expressive writing style, WCAG AA contrast engine, and presets.
 * Mirrored 1:1 with `shared/profiles.ts`, `native/crates/rooftop-core/src/profiles.rs`,
 * `ios/.../Core/RooftopChatStyle.swift`, and verified against `shared/text-style-contract.json`.
 */

@Serializable
data class ChatStyle(
    val font: String? = null,
    val mode: String? = null,
    val color2: String? = null,
    val bold: Boolean? = null,
    val italic: Boolean? = null,
    val underline: Boolean? = null,
    val strike: Boolean? = null,
    val frame: String? = null,
)

enum class ChatFont(
    val id: String,
    val fr: String,
    val en: String,
    val scale: Float,
    val letterSpacingEm: Float,
) {
    MODERN("modern", "Moderne", "Modern", 1.0f, 0.0f),
    CHRONICLE("chronicle", "Chronique", "Chronicle", 1.0f, 0.0f),
    TERMINAL("terminal", "Terminal", "Terminal", 0.94f, 0.0f),
    MSN("msn", "MSN", "MSN", 1.0f, 0.01f),
    IMPACT("impact", "Impact", "Impact", 1.0f, 0.04f);

    companion object {
        fun fromWire(raw: String?): ChatFont =
            entries.firstOrNull { it.id == raw } ?: MODERN
        fun isValid(raw: String?): Boolean =
            raw != null && entries.any { it.id == raw }
    }
}

enum class ChatColorMode(
    val id: String,
    val fr: String,
    val en: String,
    val needsColor2: Boolean,
) {
    PLAIN("plain", "Standard", "Standard", false),
    SOLID("solid", "Uni", "Solid", false),
    ALT_CHAR("alt_char", "1 lettre / 2", "Alt letters", true),
    ALT_WORD("alt_word", "1 mot / 2", "Alt words", true),
    GRADIENT("gradient", "Dégradé", "Gradient", true),
    PILL("pill", "Surligné", "Highlight", false);

    companion object {
        fun fromWire(raw: String?): ChatColorMode =
            entries.firstOrNull { it.id == raw } ?: PLAIN
        fun isValid(raw: String?): Boolean =
            raw != null && entries.any { it.id == raw }
    }
}

enum class ChatFrame(
    val id: String,
    val open: String,
    val close: String,
    val fr: String,
    val en: String,
) {
    NONE("none", "", "", "Aucune", "None"),
    GUILLEMETS("guillemets", "« ", " »", "« abc »", "« abc »"),
    STARS("stars", "✦ ", " ✦", "✦ abc ✦", "✦ abc ✦"),
    BRACKETS("brackets", "[ ", " ]", "[ abc ]", "[ abc ]"),
    SLASH("slash", "// ", "", "// abc", "// abc"),
    QUOTE("quote", "» ", "", "» abc", "» abc"),
    BAR("bar", ":: ", " ::", ":: abc ::", ":: abc ::");

    companion object {
        fun fromWire(raw: String?): ChatFrame =
            entries.firstOrNull { it.id == raw } ?: NONE
        fun isValid(raw: String?): Boolean =
            raw != null && entries.any { it.id == raw }
    }
}

enum class ChatStyleView(
    val id: String,
    val rank: Int,
    val fr: String,
    val en: String,
) {
    FULL("full", 2, "Complet", "Full"),
    SUBTLE("subtle", 1, "Subtil", "Subtle"),
    SOBER("sober", 0, "Sobre", "Sober");

    companion object {
        fun fromWire(raw: String?): ChatStyleView = when (raw) {
            "sober" -> SOBER
            "subtle" -> SUBTLE
            else -> FULL
        }
    }
}

data class StylePreset(
    val id: String,
    val fr: String,
    val en: String,
    val color: String? = null,
    val style: ChatStyle? = null,
    val rewardGame: String? = null,
)

data class AdaptedBgSurface(
    val bg: String,
    val border: String,
    val pillBg: String,
    val pillText: String,
)

enum class RpKind(val id: String) {
    NORMAL("normal"),
    ACTION("action"),
    OOC("ooc"),
}

data class RpSegment(val kind: RpKind, val text: String)

data class StyledRun(val text: String, val color: String? = null)

data class ResolvedMessageStyle(
    val view: ChatStyleView,
    val expressive: Boolean,
    val authorColor: String?,
    val font: ChatFont,
    val mode: ChatColorMode,
    val primary: String,
    val secondary: String,
    val accent: String,
    val bold: Boolean,
    val italic: Boolean,
    val underline: Boolean,
    val strike: Boolean,
    val frame: ChatFrame,
    val frameOpen: String,
    val frameClose: String,
    val frameColor: String,
    val pill: AdaptedBgSurface?,
    val rp: Boolean,
)

object RooftopChatStyleEngine {
    const val DEFAULT_PROFILE_ID = "default"
    const val BANNER_DEFAULT = "#5643F0"
    const val DARK_SURFACE_REF = "#131317"
    const val LIGHT_SURFACE_REF = "#F4F2ED"
    const val TEXT_MIN_CONTRAST = 4.5

    /** 12 canonical quick swatches matching `shared/text-style-contract.json::quickColors`. */
    val QUICK_COLORS: List<String> = listOf(
        "#C72844", "#E85D3F", "#D98422", "#C9A227",
        "#7CB518", "#18A866", "#14B8A6", "#1D8FD8",
        "#3B5BDB", "#5643F0", "#9D4EDD", "#D9468F",
    )

    val OLD_BANNERS: Map<String, String> = mapOf(
        "violet" to "#5643F0", "emerald" to "#18A866", "amber" to "#D98422", "ruby" to "#C72844",
        "cyan" to "#1D8FD8", "obsidian" to "#24242E", "rose" to "#D9468F", "teal" to "#14B8A6",
        "sunset" to "#E85D3F", "indigo" to "#3B5BDB", "plum" to "#9D4EDD", "gold" to "#C9A227",
    )

    /** 9 curated 1-click presets mirrored 1:1 with `shared/profiles.ts::STYLE_PRESETS`. */
    val STYLE_PRESETS: List<StylePreset> = listOf(
        StylePreset(id = "clean", fr = "Sobre", en = "Clean", color = null, style = null),
        StylePreset(
            id = "mirc",
            fr = "mIRC 2002",
            en = "mIRC 2002",
            color = "#14B8A6",
            style = ChatStyle(mode = "alt_word", color2 = "#3B82F6", bold = true, frame = "bar"),
        ),
        StylePreset(
            id = "msn",
            fr = "MSN Plus!",
            en = "MSN Plus!",
            color = "#EC4899",
            style = ChatStyle(font = "msn", mode = "gradient", color2 = "#8B5CF6", italic = true, frame = "stars"),
        ),
        StylePreset(
            id = "altchar",
            fr = "1 lettre / 2",
            en = "Alt letters",
            color = "#F59E0B",
            style = ChatStyle(mode = "alt_char", color2 = "#A78BFA", underline = true),
        ),
        StylePreset(
            id = "chronicle",
            fr = "RP Chronique",
            en = "RP Chronicle",
            color = "#EAB308",
            style = ChatStyle(font = "chronicle", mode = "solid", frame = "guillemets"),
        ),
        StylePreset(
            id = "terminal",
            fr = "Terminal //",
            en = "Terminal //",
            color = "#10B981",
            style = ChatStyle(font = "terminal", mode = "gradient", color2 = "#38BDF8", frame = "slash"),
        ),
        StylePreset(
            id = "pill",
            fr = "Surligné",
            en = "Highlight",
            color = null,
            style = ChatStyle(mode = "pill", bold = true),
        ),
        StylePreset(
            id = "o4b",
            fr = "Out 4 Blood",
            en = "Out 4 Blood",
            color = "#E5DFD3",
            style = ChatStyle(mode = "gradient", color2 = "#DC2626", bold = true, frame = "slash"),
            rewardGame = "out-4-blood",
        ),
        StylePreset(
            id = "werewolf",
            fr = "Werewolf",
            en = "Werewolf",
            color = "#C7D2FE",
            style = ChatStyle(mode = "gradient", color2 = "#6366F1", bold = true, frame = "stars"),
            rewardGame = "werewolf",
        ),
    )

    private val HEX_RE = Regex("^#[0-9a-fA-F]{6}$")
    private val RP_RE = Regex("\\(\\(([^()\\n]+?)\\)\\)|\\*([^*\\n]+?)\\*")
    private val WS_SPLIT_RE = Regex("(\\s+)")

    fun cleanHex(raw: String?): String? {
        val t = raw?.trim() ?: return null
        return if (HEX_RE.matches(t)) t.uppercase() else null
    }

    fun bannerColor(raw: String?): String {
        val cleaned = cleanHex(raw)
        if (cleaned != null) return cleaned
        return (raw?.let { OLD_BANNERS[it] }) ?: BANNER_DEFAULT
    }

    fun cleanChatStyle(raw: ChatStyle?): ChatStyle? {
        if (raw == null) return null
        val font = raw.font?.takeIf { ChatFont.isValid(it) && it != ChatFont.MODERN.id }
        val mode = raw.mode?.takeIf { ChatColorMode.isValid(it) && it != ChatColorMode.PLAIN.id }
        val color2 = cleanHex(raw.color2)
        val bold = if (raw.bold == true) true else null
        val italic = if (raw.italic == true) true else null
        val underline = if (raw.underline == true) true else null
        val strike = if (raw.strike == true) true else null
        val frame = raw.frame?.takeIf { ChatFrame.isValid(it) && it != ChatFrame.NONE.id }
        if (font == null && mode == null && color2 == null && bold == null && italic == null && underline == null && strike == null && frame == null) {
            return null
        }
        return ChatStyle(font = font, mode = mode, color2 = color2, bold = bold, italic = italic, underline = underline, strike = strike, frame = frame)
    }

    fun hasExpressiveStyle(style: ChatStyle?): Boolean {
        if (style == null) return false
        return (style.font != null && style.font != ChatFont.MODERN.id) ||
            (style.mode != null && style.mode != ChatColorMode.PLAIN.id) ||
            style.bold == true ||
            style.italic == true ||
            style.underline == true ||
            style.strike == true ||
            (style.frame != null && style.frame != ChatFrame.NONE.id)
    }

    fun effectiveStyleView(reader: ChatStyleView, channelPolicy: ChatStyleView = ChatStyleView.FULL): ChatStyleView =
        if (reader.rank <= channelPolicy.rank) reader else channelPolicy

    private fun hexRgb(hex: String): DoubleArray {
        val r = hex.substring(1, 3).toInt(16) / 255.0
        val g = hex.substring(3, 5).toInt(16) / 255.0
        val b = hex.substring(5, 7).toInt(16) / 255.0
        return doubleArrayOf(r, g, b)
    }

    private fun roundHalfUp(v: Double): Int = floor(v.coerceIn(0.0, 1.0) * 255.0 + 0.5).toInt()

    private fun rgbHex(c: DoubleArray): String {
        val r = roundHalfUp(c[0])
        val g = roundHalfUp(c[1])
        val b = roundHalfUp(c[2])
        return String.format(Locale.US, "#%02X%02X%02X", r, g, b)
    }

    private fun rgbHsl(c: DoubleArray): DoubleArray {
        val r = c[0]
        val g = c[1]
        val b = c[2]
        val mx = max(r, max(g, b))
        val mn = min(r, min(g, b))
        val l = (mx + mn) / 2.0
        if (mx == mn) return doubleArrayOf(0.0, 0.0, l)
        val d = mx - mn
        val s = if (l > 0.5) d / (2.0 - mx - mn) else d / (mx + mn)
        val h = when (mx) {
            r -> (g - b) / d + (if (g < b) 6.0 else 0.0)
            g -> (b - r) / d + 2.0
            else -> (r - g) / d + 4.0
        }
        return doubleArrayOf(h * 60.0, s, l)
    }

    private fun hslRgb(hsl: DoubleArray): DoubleArray {
        val h = hsl[0]
        val s = hsl[1]
        val l = hsl[2]
        val a = s * min(l, 1.0 - l)
        fun f(n: Double): Double {
            val k = (n + h / 30.0) % 12.0
            return l - a * max(-1.0, min(min(k - 3.0, 9.0 - k), 1.0))
        }
        return doubleArrayOf(f(0.0), f(8.0), f(4.0))
    }

    /** The colour at a place on the rainbow bar, 0 (left) to 1 (right), as `shared/banners.ts`. */
    fun hueColor(place: Float): String = rgbHex(hslRgb(doubleArrayOf(place.coerceIn(0f, 1f) * 360.0, 0.68, 0.5)))

    /** Where a colour sits on the rainbow bar, 0 to 1. */
    fun huePlace(hex: String): Float = (rgbHsl(hexRgb(bannerColor(hex)))[0] / 360.0).toFloat()

    /** The two colours of a banner, middle and bottom: white text reads on the bottom (`bannerGradient` of `shared/banners.ts`). */
    fun bannerGradient(hex: String): Pair<String, String> {
        val (h, s, l) = rgbHsl(hexRgb(bannerColor(hex)))
        val mid = hslRgb(doubleArrayOf(h, s, l.coerceIn(0.18, 0.72)))
        val end = hexRgb("#0A0A0C")
        fun mix(t: Double): String = rgbHex(DoubleArray(3) { mid[it] + (end[it] - mid[it]) * t })
        var step = 0
        var bottom = mix(0.7)
        while (contrast("#FFFFFF", bottom) < TEXT_MIN_CONTRAST && step < 15) {
            step++
            bottom = mix(min(1.0, 0.7 + step * 0.02))
        }
        return rgbHex(mid) to bottom
    }

    private fun luminance(c: DoubleArray): Double {
        fun lin(v: Double): Double = if (v <= 0.03928) v / 12.92 else ((v + 0.055) / 1.055).pow(2.4)
        return 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2])
    }

    fun contrast(a: String, b: String): Double {
        val x = luminance(hexRgb(bannerColor(a)))
        val y = luminance(hexRgb(bannerColor(b)))
        return (max(x, y) + 0.05) / (min(x, y) + 0.05)
    }

    fun lerpHex(a: String, b: String, t: Double): String {
        val ca = hexRgb(bannerColor(a))
        val cb = hexRgb(bannerColor(b))
        val u = t.coerceIn(0.0, 1.0)
        return rgbHex(
            doubleArrayOf(
                ca[0] + (cb[0] - ca[0]) * u,
                ca[1] + (cb[1] - ca[1]) * u,
                ca[2] + (cb[2] - ca[2]) * u,
            ),
        )
    }

    fun adaptTextColor(
        rawHex: String?,
        isLight: Boolean,
        surfaces: List<String> = emptyList(),
        minRatio: Double = TEXT_MIN_CONTRAST,
    ): String {
        val hex = bannerColor(rawHex)
        val listed = surfaces.mapNotNull { cleanHex(it) }
        val bgs = listed.ifEmpty { listOf(if (isLight) LIGHT_SURFACE_REF else DARK_SURFACE_REF) }
        fun readable(cand: String): Boolean = bgs.all { contrast(cand, it) >= minRatio }
        if (readable(hex)) return hex
        val hsl = rgbHsl(hexRgb(hex))
        val h = hsl[0]
        val s = min(1.0, hsl[1])
        val l0 = hsl[2]
        if (isLight) {
            for (step in 1..48) {
                val l = max(0.06, l0 - step * 0.02)
                val cand = rgbHex(hslRgb(doubleArrayOf(h, s, l)))
                if (readable(cand)) return cand
            }
            return "#14141A"
        }
        for (step in 1..48) {
            val l = min(0.95, l0 + step * 0.02)
            val cand = rgbHex(hslRgb(doubleArrayOf(h, s, l)))
            if (readable(cand)) return cand
        }
        return "#F7F7FA"
    }

    fun chatTextSurfaces(s0: String, s1: String, s2: String, accent: String, roomBg: String? = null): List<String> {
        val bases = buildList {
            add(s0)
            add(s1)
            if (!roomBg.isNullOrBlank()) cleanHex(roomBg)?.let { add(it) }
        }
        val out = mutableListOf<String>()
        for (b in bases) {
            out.add(b)
            out.add(lerpHex(b, s2, 0xB0 / 255.0))
            for (amber in listOf("#F59E0B", "#D97706")) {
                out.add(lerpHex(b, amber, 0.06))
                out.add(lerpHex(b, amber, 0.12))
            }
        }
        out.add(s2)
        out.add(lerpHex(s2, accent, 0.13))
        out.add(lerpHex(s2, accent, 0.25))
        return out
    }

    fun adaptBgSurface(rawHex: String?, isLight: Boolean): AdaptedBgSurface {
        val hex = cleanHex(rawHex) ?: BANNER_DEFAULT
        val hsl = rgbHsl(hexRgb(hex))
        val h = hsl[0]
        val s = min(0.55, max(0.14, hsl[1] * 0.72))
        if (isLight) {
            val bg = rgbHex(hslRgb(doubleArrayOf(h, min(0.52, s), 0.94)))
            val border = rgbHex(hslRgb(doubleArrayOf(h, min(0.50, s), 0.80)))
            val pillBg = rgbHex(hslRgb(doubleArrayOf(h, min(0.55, s), 0.89)))
            val pillText = adaptTextColor(hex, true, listOf(pillBg), TEXT_MIN_CONTRAST)
            return AdaptedBgSurface(bg = bg, border = border, pillBg = pillBg, pillText = pillText)
        }
        val bg = rgbHex(hslRgb(doubleArrayOf(h, s, 0.11)))
        val border = rgbHex(hslRgb(doubleArrayOf(h, min(0.65, s * 1.15), 0.28)))
        val pillBg = rgbHex(hslRgb(doubleArrayOf(h, min(0.62, s * 1.10), 0.17)))
        val pillText = adaptTextColor(hex, false, listOf(pillBg), TEXT_MIN_CONTRAST)
        return AdaptedBgSurface(bg = bg, border = border, pillBg = pillBg, pillText = pillText)
    }

    fun defaultSecondaryColor(primaryHex: String): String {
        val hsl = rgbHsl(hexRgb(bannerColor(primaryHex)))
        return rgbHex(
            hslRgb(
                doubleArrayOf(
                    (hsl[0] + 52.0) % 360.0,
                    max(0.55, hsl[1]),
                    min(0.68, max(0.45, hsl[2])),
                ),
            ),
        )
    }

    fun parseRpSegments(text: String): List<RpSegment> {
        if (text.isEmpty()) return emptyList()
        val out = mutableListOf<RpSegment>()
        var last = 0
        for (m in RP_RE.findAll(text)) {
            val idx = m.range.first
            if (idx > last) out.add(RpSegment(RpKind.NORMAL, text.substring(last, idx)))
            val oocGroup = m.groups[1]?.value
            val actGroup = m.groups[2]?.value
            when {
                oocGroup != null && oocGroup.trim().isNotEmpty() -> out.add(RpSegment(RpKind.OOC, m.value))
                actGroup != null && actGroup.trim().isNotEmpty() -> out.add(RpSegment(RpKind.ACTION, m.value))
                else -> out.add(RpSegment(RpKind.NORMAL, m.value))
            }
            last = m.range.last + 1
        }
        if (last < text.length) out.add(RpSegment(RpKind.NORMAL, text.substring(last)))
        return out
    }

    private fun codePointStrings(text: String): List<String> {
        val out = ArrayList<String>(text.length)
        var i = 0
        while (i < text.length) {
            val cp = text.codePointAt(i)
            val count = Character.charCount(cp)
            out.add(text.substring(i, i + count))
            i += count
        }
        return out
    }

    private fun isSingleWs(s: String): Boolean = s.length == 1 && s[0].isWhitespace()

    fun colorizeRun(
        text: String,
        mode: ChatColorMode,
        primary: String,
        secondary: String,
        isLight: Boolean,
        surfaces: List<String> = emptyList(),
    ): List<StyledRun> {
        if (text.isEmpty()) return emptyList()
        if (mode == ChatColorMode.PLAIN) return listOf(StyledRun(text = text, color = null))
        val c1 = adaptTextColor(primary, isLight, surfaces)
        if (mode == ChatColorMode.SOLID || mode == ChatColorMode.PILL) return listOf(StyledRun(text = text, color = c1))
        val c2 = adaptTextColor(secondary, isLight, surfaces)
        if (mode == ChatColorMode.ALT_WORD) {
            val out = mutableListOf<StyledRun>()
            var last = 0
            var wi = 0
            for (m in WS_SPLIT_RE.findAll(text)) {
                if (m.range.first > last) {
                    val word = text.substring(last, m.range.first)
                    out.add(StyledRun(word, if (wi % 2 == 0) c1 else c2))
                    wi += 1
                }
                out.add(StyledRun(m.value, null))
                last = m.range.last + 1
            }
            if (last < text.length) {
                val word = text.substring(last)
                out.add(StyledRun(word, if (wi % 2 == 0) c1 else c2))
            }
            return out
        }
        val chars = codePointStrings(text)
        if (mode == ChatColorMode.ALT_CHAR) {
            var ci = 0
            return chars.map { ch ->
                if (isSingleWs(ch)) StyledRun(ch, null)
                else {
                    val col = if (ci % 2 == 0) c1 else c2
                    ci += 1
                    StyledRun(ch, col)
                }
            }
        }
        // GRADIENT
        val visible = chars.count { !isSingleWs(it) }
        val denom = max(1, visible - 1).toDouble()
        var vi = 0
        return chars.map { ch ->
            if (isSingleWs(ch)) StyledRun(ch, null)
            else {
                val col = adaptTextColor(lerpHex(c1, c2, vi / denom), isLight, surfaces)
                vi += 1
                StyledRun(ch, col)
            }
        }
    }

    fun resolveStyleForView(
        rawStyle: ChatStyle?,
        primaryHex: String?,
        view: ChatStyleView,
        isLight: Boolean,
        surfaces: List<String> = emptyList(),
    ): ResolvedMessageStyle {
        val primary = bannerColor(primaryHex)
        val accent = adaptTextColor(primary, isLight, surfaces)
        val cleaned = cleanChatStyle(rawStyle)
        val expressive = view != ChatStyleView.SOBER && hasExpressiveStyle(cleaned)
        val secondary = cleaned?.color2?.let { bannerColor(it) } ?: defaultSecondaryColor(primary)
        val authorColor = if (view != ChatStyleView.SOBER && !primaryHex.isNullOrBlank()) accent else null
        if (!expressive || cleaned == null) {
            return ResolvedMessageStyle(
                view = view,
                expressive = false,
                authorColor = authorColor,
                font = ChatFont.MODERN,
                mode = ChatColorMode.PLAIN,
                primary = primary,
                secondary = secondary,
                accent = accent,
                bold = false,
                italic = false,
                underline = false,
                strike = false,
                frame = ChatFrame.NONE,
                frameOpen = "",
                frameClose = "",
                frameColor = accent,
                pill = null,
                rp = false,
            )
        }
        val rawMode = ChatColorMode.fromWire(cleaned.mode)
        val mode = if (view == ChatStyleView.SUBTLE) {
            if (rawMode == ChatColorMode.PLAIN) ChatColorMode.PLAIN else ChatColorMode.SOLID
        } else {
            rawMode
        }
        val font = if (view == ChatStyleView.FULL) ChatFont.fromWire(cleaned.font) else ChatFont.MODERN
        val frame = if (view == ChatStyleView.FULL) ChatFrame.fromWire(cleaned.frame) else ChatFrame.NONE
        val pill = if (view == ChatStyleView.FULL && mode == ChatColorMode.PILL) adaptBgSurface(primary, isLight) else null
        val frameColor = pill?.pillText ?: accent
        return ResolvedMessageStyle(
            view = view,
            expressive = true,
            authorColor = authorColor,
            font = font,
            mode = mode,
            primary = primary,
            secondary = secondary,
            accent = accent,
            bold = cleaned.bold == true,
            italic = cleaned.italic == true,
            underline = cleaned.underline == true,
            strike = cleaned.strike == true,
            frame = frame,
            frameOpen = frame.open,
            frameClose = frame.close,
            frameColor = frameColor,
            pill = pill,
            rp = true,
        )
    }
}
