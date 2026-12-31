package gg.rooftop.Rooftop.ui.theme

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import gg.rooftop.Rooftop.R

@Immutable
data class RooftopPalette(
    val id: String,
    val labelEn: String,
    val isDark: Boolean,
    val s0: Color, // Primary ground
    val s1: Color, // Card / panel
    val s2: Color, // Elevated surface / input
    val s3: Color, // Hover / raised pill
    val s4: Color, // Selected / pressed
    val t1: Color, // Primary text
    val t2: Color, // Secondary text
    val t3: Color, // Metadata / muted text
    val accent: Color,
    val accentInk: Color,
    val accentSoft: Color,
    val red: Color,
    val redHi: Color,
    val green: Color,
    val amber: Color,
    val hairline: Color,
    val hairlineStrong: Color,
    val inputWell: Color,
)

val ObsidianPalette = RooftopPalette(
    id = "obsidian", labelEn = "Obsidian", isDark = true,
    s0 = Color(0xFF111216), s1 = Color(0xFF18191F), s2 = Color(0xFF21222A),
    s3 = Color(0xFF2A2C36), s4 = Color(0xFF353744),
    t1 = Color(0xFFE8E9EF), t2 = Color(0xFFB8BAC7), t3 = Color(0xFFA6A9B8),
    accent = Color(0xFF6554FA), accentInk = Color(0xFFFFFFFF), accentSoft = Color(0xFFA499FF),
    red = Color(0xFFD63042), redHi = Color(0xFFFF8F99),
    green = Color(0xFF34E58C), amber = Color(0xFFFFB830),
    hairline = Color(0x12FFFFFF), hairlineStrong = Color(0x20FFFFFF),
    inputWell = Color(0xFF0E0F14),
)

val OnyxPalette = RooftopPalette(
    id = "onyx", labelEn = "Onyx (OLED)", isDark = true,
    s0 = Color(0xFF000000), s1 = Color(0xFF0A0A0D), s2 = Color(0xFF141419),
    s3 = Color(0xFF1E1E26), s4 = Color(0xFF2A2A34),
    t1 = Color(0xFFF2F2F6), t2 = Color(0xFFC2C2CE), t3 = Color(0xFF9C9CAE),
    accent = Color(0xFF6D5CFF), accentInk = Color(0xFFFFFFFF), accentSoft = Color(0xFFA59BFF),
    red = Color(0xFFD63042), redHi = Color(0xFFFF8590),
    green = Color(0xFF34E58C), amber = Color(0xFFFFB830),
    hairline = Color(0x17FFFFFF), hairlineStrong = Color(0x29FFFFFF),
    inputWell = Color(0xFF050507),
)

val SumiPalette = RooftopPalette(
    id = "sumi", labelEn = "Sumi", isDark = true,
    s0 = Color(0xFF131516), s1 = Color(0xFF1A1D1E), s2 = Color(0xFF222628),
    s3 = Color(0xFF2C3133), s4 = Color(0xFF373D40),
    t1 = Color(0xFFF0F2EF), t2 = Color(0xFFC1C7C3), t3 = Color(0xFFA2ACA7),
    accent = Color(0xFF487088), accentInk = Color(0xFFFFFFFF), accentSoft = Color(0xFF8DB6CC),
    red = Color(0xFFD63042), redHi = Color(0xFFFF8A94),
    green = Color(0xFF48DC92), amber = Color(0xFFF5BE4F),
    hairline = Color(0x17D2DCDA), hairlineStrong = Color(0x29D2DCDA),
    inputWell = Color(0xFF0A0C0D),
)

val RuriPalette = RooftopPalette(
    id = "ruri", labelEn = "Ruri", isDark = true,
    s0 = Color(0xFF090E1D), s1 = Color(0xFF10172C), s2 = Color(0xFF17213E),
    s3 = Color(0xFF202E54), s4 = Color(0xFF2A3B6A),
    t1 = Color(0xFFF2F5FC), t2 = Color(0xFFBDCBE8), t3 = Color(0xFF94A8D1),
    accent = Color(0xFF3A64E0), accentInk = Color(0xFFFFFFFF), accentSoft = Color(0xFF8CB0FF),
    red = Color(0xFFD63042), redHi = Color(0xFFFF8D98),
    green = Color(0xFF4AE89B), amber = Color(0xFFFFC447),
    hairline = Color(0x1F87AEDE), hairlineStrong = Color(0x3387AEDE),
    inputWell = Color(0xFF050812),
)

val HinokiPalette = RooftopPalette(
    id = "hinoki", labelEn = "Hinoki", isDark = true,
    s0 = Color(0xFF13100D), s1 = Color(0xFF1B1713), s2 = Color(0xFF251F1A),
    s3 = Color(0xFF312922), s4 = Color(0xFF3D332B),
    t1 = Color(0xFFF6F0E8), t2 = Color(0xFFCFC0AD), t3 = Color(0xFFB19F8B),
    accent = Color(0xFFC7925B), accentInk = Color(0xFF16100A), accentSoft = Color(0xFFE0B280),
    red = Color(0xFFD63042), redHi = Color(0xFFFF919B),
    green = Color(0xFF4AE095), amber = Color(0xFFFFC145),
    hairline = Color(0x1FD7BE94), hairlineStrong = Color(0x33D7BE94),
    inputWell = Color(0xFF0A0806),
)

val PaperPalette = RooftopPalette(
    id = "paper", labelEn = "Paper (Light)", isDark = false,
    s0 = Color(0xFFF4F2ED), s1 = Color(0xFFFCFBF9), s2 = Color(0xFFECE9E2),
    s3 = Color(0xFFE2DED5), s4 = Color(0xFFD6D1C6),
    t1 = Color(0xFF18181B), t2 = Color(0xFF484852), t3 = Color(0xFF585863),
    accent = Color(0xFF5645E8), accentInk = Color(0xFFFFFFFF), accentSoft = Color(0xFF4635D2),
    red = Color(0xFFC42739), redHi = Color(0xFFA61B2B),
    green = Color(0xFF0A6638), amber = Color(0xFF824C00),
    hairline = Color(0x1418181B), hairlineStrong = Color(0x2418181B),
    inputWell = Color(0xFFEAE6DE),
)

val ALL_PALETTES = listOf(
    ObsidianPalette,
    OnyxPalette,
    SumiPalette,
    RuriPalette,
    HinokiPalette,
    PaperPalette,
)

/** Accessible foreground ink for `p.green` surfaces (dark on bright dark-mode greens, white on Paper). */
val RooftopPalette.greenInk: Color get() = if (isDark) Color(0xFF0A140F) else Color.White // design-ok: WCAG AA ink on palette green

fun resolvePalette(choice: String, systemDark: Boolean): RooftopPalette {
    if (choice == "system") return if (systemDark) ObsidianPalette else PaperPalette
    return ALL_PALETTES.firstOrNull { it.id == choice } ?: ObsidianPalette
}

val LocalRooftopPalette = staticCompositionLocalOf { ObsidianPalette }

val RooftopBarlowFamily = FontFamily(
    Font(R.font.barlow_regular, FontWeight.Normal),
    Font(R.font.barlow_medium, FontWeight.Medium),
    Font(R.font.barlow_semibold, FontWeight.SemiBold),
    Font(R.font.barlow_bold, FontWeight.Bold),
)

val RooftopCondensedFamily = FontFamily(
    Font(R.font.barlow_condensed_medium, FontWeight.Medium),
    Font(R.font.barlow_condensed_semibold, FontWeight.SemiBold),
)

val RooftopAntonFamily = FontFamily(
    Font(R.font.anton_regular, FontWeight.Normal),
)

val RooftopTypography = Typography(
    headlineMedium = TextStyle(fontFamily = RooftopAntonFamily, fontSize = 26.sp, fontWeight = FontWeight.Normal, letterSpacing = 0.6.sp),
    titleLarge = TextStyle(fontFamily = RooftopBarlowFamily, fontSize = 20.sp, fontWeight = FontWeight.Bold, letterSpacing = (-0.2).sp),
    titleMedium = TextStyle(fontFamily = RooftopBarlowFamily, fontSize = 16.sp, fontWeight = FontWeight.SemiBold),
    titleSmall = TextStyle(fontFamily = RooftopBarlowFamily, fontSize = 14.sp, fontWeight = FontWeight.SemiBold),
    bodyLarge = TextStyle(fontFamily = RooftopBarlowFamily, fontSize = 15.sp, fontWeight = FontWeight.Normal, lineHeight = 21.sp),
    bodyMedium = TextStyle(fontFamily = RooftopBarlowFamily, fontSize = 14.sp, fontWeight = FontWeight.Normal, lineHeight = 19.sp),
    bodySmall = TextStyle(fontFamily = RooftopBarlowFamily, fontSize = 12.sp, fontWeight = FontWeight.Normal, lineHeight = 16.sp),
    labelLarge = TextStyle(fontFamily = RooftopCondensedFamily, fontSize = 14.sp, fontWeight = FontWeight.SemiBold),
    labelMedium = TextStyle(fontFamily = RooftopBarlowFamily, fontSize = 12.sp, fontWeight = FontWeight.Medium),
    labelSmall = TextStyle(fontFamily = RooftopBarlowFamily, fontSize = 11.sp, fontWeight = FontWeight.Medium),
)

@Composable
fun RooftopTheme(
    paletteChoice: String = "obsidian",
    fontScaleMultiplier: Float = 1.0f,
    content: @Composable () -> Unit,
) {
    val systemDark = isSystemInDarkTheme()
    val p = resolvePalette(paletteChoice, systemDark)
    val baseDensity = LocalDensity.current
    val scaledDensity = Density(
        density = baseDensity.density,
        fontScale = (baseDensity.fontScale * fontScaleMultiplier.coerceIn(0.85f, 1.30f)),
    )
    val scheme = (if (p.isDark) darkColorScheme() else lightColorScheme()).copy(
        primary = p.accent,
        // Follows `primary` when a scheme is made, not when it is copied.
        surfaceTint = p.accent,
        onPrimary = p.accentInk,
        secondary = p.accentSoft,
        background = p.s0,
        onBackground = p.t1,
        surface = p.s1,
        onSurface = p.t1,
        surfaceVariant = p.s2,
        onSurfaceVariant = p.t2,
        outline = p.hairlineStrong,
        error = p.red,
        onError = Color.White,
    )

    CompositionLocalProvider(
        LocalRooftopPalette provides p,
        LocalDensity provides scaledDensity,
    ) {
        MaterialTheme(
            colorScheme = scheme,
            typography = RooftopTypography,
            content = content,
        )
    }
}

fun parseHexColor(raw: String?, fallback: Color): Color {
    if (raw.isNullOrBlank()) return fallback
    val hex = raw.trim().removePrefix("#")
    val parsed = hex.toLongOrNull(16) ?: return fallback
    return when (hex.length) {
        6 -> Color(0xFF000000 or parsed)
        8 -> Color(parsed)
        else -> fallback
    }
}

// <glyph> written by tools/design-tokens.mjs
/** Canonical channel-icon sizes from shared/design/tokens.json. */
object RooftopGlyph {
    val channelIcon = 15.dp
    val channelHeaderIcon = 16.dp
}
// </glyph>
