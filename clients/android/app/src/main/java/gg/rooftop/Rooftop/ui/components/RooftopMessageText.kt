package gg.rooftop.Rooftop.ui.components

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.OffsetMapping
import androidx.compose.ui.text.input.TransformedText
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp
import gg.rooftop.Rooftop.R
import gg.rooftop.Rooftop.core.model.MessagePersona
import gg.rooftop.Rooftop.core.model.messageLinks
import gg.rooftop.Rooftop.core.text.ChatColorMode
import gg.rooftop.Rooftop.core.text.ChatFont
import gg.rooftop.Rooftop.core.text.ChatStyleView
import gg.rooftop.Rooftop.core.text.ResolvedMessageStyle
import gg.rooftop.Rooftop.core.text.RooftopChatStyleEngine
import gg.rooftop.Rooftop.core.text.MentionIndex
import gg.rooftop.Rooftop.core.text.RooftopMarkdown
import gg.rooftop.Rooftop.core.text.RpKind
import gg.rooftop.Rooftop.ui.theme.LocalRooftopPalette
import gg.rooftop.Rooftop.ui.theme.RooftopAntonFamily
import gg.rooftop.Rooftop.ui.theme.RooftopBarlowFamily
import gg.rooftop.Rooftop.ui.theme.RooftopPalette
import java.util.Locale

private val chronicle = FontFamily(Font(R.font.noto_serif_display))
private val msn = FontFamily(Font(R.font.fantasque_sans_mono))
/** Under a mention: light enough to be read on one's own bubble, tinted already. */
internal const val MENTION_WASH = 0.10f

fun colorToHex(color: Color): String {
    val rgb = color.toArgb() and 0x00FFFFFF
    return String.format(Locale.US, "#%06X", rgb)
}

fun parseStyleHex(hex: String?, fallback: Color): Color {
    val cleaned = RooftopChatStyleEngine.cleanHex(hex) ?: return fallback
    return runCatching {
        Color(0xFF000000L or cleaned.substring(1).toLong(16)) // design-ok: dynamic user hex color
    }.getOrDefault(fallback)
}

fun paletteChatSurfaces(p: RooftopPalette, roomBg: String? = null): List<String> =
    RooftopChatStyleEngine.chatTextSurfaces(
        s0 = colorToHex(p.s0),
        s1 = colorToHex(p.s1),
        s2 = colorToHex(p.s2),
        accent = colorToHex(p.accent),
        roomBg = roomBg,
    )

fun chatFontFamily(font: ChatFont): FontFamily = when (font) {
    ChatFont.MODERN -> RooftopBarlowFamily
    ChatFont.CHRONICLE -> chronicle
    ChatFont.TERMINAL -> FontFamily.Monospace
    ChatFont.MSN -> msn
    ChatFont.IMPACT -> RooftopAntonFamily
}

/**
 * Canonical Android base message text renderer shared across room chat, DMs, and live style previews.
 * Executes `RooftopMarkdown.format()` (verified against `shared/format.cases.json`) and layers
 * `persona.style` via `RooftopChatStyleEngine.resolveStyleForView()` (verified against
 * `shared/text-style-contract.json`), matching Web, Desktop Rust GPUI, and iOS SwiftUI.
 */
@Composable
fun RooftopMessageText(
    text: String,
    persona: MessagePersona? = null,
    styleView: ChatStyleView = ChatStyleView.FULL,
    roomBg: String? = null,
    messageKey: Any = text,
    isFrench: Boolean = true,
    baseFontSize: TextUnit = 15.sp,
    baseLineHeight: TextUnit = 21.sp,
    onCopyCode: ((String) -> Unit)? = null,
    openLabel: String = "",
    onOpenLink: ((String) -> Unit)? = null,
    onLongPress: (() -> Unit)? = null,
    onProfile: ((String) -> Unit)? = null,
    mentionIndex: MentionIndex = MentionIndex.EMPTY,
    modifier: Modifier = Modifier,
) {
    val p = LocalRooftopPalette.current
    val context = LocalContext.current
    val isLight = !p.isDark

    val surfaces = remember(p.id, roomBg) { paletteChatSurfaces(p, roomBg) }
    val resolved = remember(persona?.style, persona?.color, styleView, isLight, surfaces) {
        RooftopChatStyleEngine.resolveStyleForView(
            rawStyle = persona?.style,
            primaryHex = persona?.color,
            view = styleView,
            isLight = isLight,
            surfaces = surfaces,
        )
    }

    val blocks = remember(text) {
        if (RooftopMarkdown.hasFormat(text)) {
            RooftopMarkdown.format(text)
        } else {
            listOf(RooftopMarkdown.Block.Para(listOf(RooftopMarkdown.Inline.Text(text))))
        }
    }
    val (firstWords, lastWords) = remember(blocks) { RooftopMarkdown.wordBlockEnds(blocks) }
    val revealedSpoilers = remember(messageKey) { mutableStateMapOf<Int, Boolean>() }

    val fontFamily = chatFontFamily(resolved.font)
    val fontSize = (baseFontSize.value * resolved.font.scale).sp
    val lineHeight = (baseLineHeight.value * resolved.font.scale).sp
    val letterSpacing = if (resolved.font.letterSpacingEm != 0f) resolved.font.letterSpacingEm.em else TextUnit.Unspecified
    val pillSurf = resolved.pill
    val pillModifier = if (pillSurf != null) {
        Modifier
            .clip(RoundedCornerShape(6.dp))
            .background(parseStyleHex(pillSurf.pillBg, p.s2))
            .border(1.dp, parseStyleHex(pillSurf.border, p.hairlineStrong), RoundedCornerShape(6.dp))
            .padding(horizontal = 8.dp, vertical = 3.dp)
    } else {
        Modifier
    }

    val wordsColor = pillSurf?.let { parseStyleHex(it.pillText, p.t1) } ?: p.t1
    val spoilerCounter = intArrayOf(0)

    // Not a composable: a spoiler uncovered must count again from the first one, so the whole message is read again.
    fun words(nodes: List<RooftopMarkdown.Inline>, openGlyph: String, closeGlyph: String) =
        buildInlineAnnotated(
            nodes = nodes,
            openGlyph = openGlyph,
            closeGlyph = closeGlyph,
            resolved = resolved,
            surfaces = surfaces,
            isLight = isLight,
            p = p,
            revealedSpoilers = revealedSpoilers,
            spoilerCounter = spoilerCounter,
            mentionIndex = mentionIndex,
            stylePalette = RooftopChatStyleEngine.resolveStylePalette(persona?.style, persona?.color),
        )

    fun style(color: Color, size: TextUnit = fontSize, line: TextUnit = lineHeight, weight: FontWeight? = null) =
        TextStyle(color = color, fontFamily = fontFamily, fontSize = size, lineHeight = line, fontWeight = weight, letterSpacing = letterSpacing)

    @Composable
    fun Words(words: AnnotatedString, style: TextStyle) = TouchableWords(
        words = words,
        style = style,
        openLabel = openLabel,
        revealLabel = if (isFrench) "Révéler" else "Reveal",
        onOpenLink = onOpenLink ?: { openWebLink(context, it) },
        onProfile = onProfile,
        onReveal = { revealedSpoilers[it] = true },
        onLongPress = onLongPress,
    )

    Column(
        modifier = modifier.then(pillModifier),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        blocks.forEachIndexed { idx, block ->
            val openGlyph = if (idx == firstWords) resolved.frameOpen else ""
            val closeGlyph = if (idx == lastWords) resolved.frameClose else ""
            when (block) {
                is RooftopMarkdown.Block.Para -> {
                    Words(words(block.children, openGlyph, closeGlyph), style(wordsColor))
                }

                is RooftopMarkdown.Block.Heading -> {
                    val (hSize, hLh, hWeight) = when (block.level) {
                        1 -> Triple(20.sp, 26.sp, FontWeight.Bold)
                        2 -> Triple(17.5.sp, 23.sp, FontWeight.Bold)
                        else -> Triple(15.5.sp, 21.sp, FontWeight.SemiBold)
                    }
                    Words(words(block.children, openGlyph, closeGlyph), style(wordsColor, hSize, hLh, hWeight))
                }

                is RooftopMarkdown.Block.Subtext -> {
                    Words(words(block.children, openGlyph, closeGlyph), style(p.t3, 12.sp, 16.5.sp))
                }

                is RooftopMarkdown.Block.BulletList -> {
                    Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                        block.items.forEachIndexed { ii, item ->
                            val itemOpen = if (ii == 0) openGlyph else ""
                            val itemClose = if (ii == block.items.lastIndex) closeGlyph else ""
                            val marker = item.marker ?: if (item.indent == 0) "•" else "◦"
                            val markerColor = if (resolved.expressive) parseStyleHex(resolved.accent, p.t1) else p.t3
                            val markerWeight = if (resolved.expressive && resolved.bold) FontWeight.Bold else FontWeight.SemiBold
                            val markerStyle = if (resolved.expressive && resolved.italic) FontStyle.Italic else FontStyle.Normal
                            Row(
                                modifier = Modifier.padding(start = (item.indent * 16).dp),
                                verticalAlignment = Alignment.Top,
                            ) {
                                if (itemOpen.isNotEmpty()) {
                                    Text(
                                        text = itemOpen,
                                        color = parseStyleHex(resolved.frameColor, markerColor),
                                        fontWeight = markerWeight,
                                        fontStyle = markerStyle,
                                        fontSize = fontSize,
                                        lineHeight = lineHeight,
                                    )
                                }
                                Text(
                                    text = marker,
                                    color = markerColor,
                                    fontWeight = markerWeight,
                                    fontStyle = markerStyle,
                                    fontSize = fontSize,
                                    lineHeight = lineHeight,
                                    modifier = Modifier.padding(end = 6.dp),
                                )
                                Words(words(item.children, "", itemClose), style(wordsColor))
                            }
                        }
                    }
                }

                is RooftopMarkdown.Block.Quote -> {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(IntrinsicSize.Min)
                            .padding(vertical = 2.dp),
                    ) {
                        Box(
                            modifier = Modifier
                                .width(3.dp)
                                .fillMaxHeight()
                                .clip(RoundedCornerShape(4.dp))
                                .background(p.t3),
                        )
                        Spacer(Modifier.width(10.dp))
                        Words(words(block.children, openGlyph, closeGlyph), style(p.t2))
                    }
                }

                is RooftopMarkdown.Block.CodeBlock -> {
                    CodeBlockCard(
                        code = block.text,
                        lang = block.lang,
                        isFrench = isFrench,
                        p = p,
                        onCopy = {
                            val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
                            cm?.setPrimaryClip(ClipData.newPlainText("code", block.text))
                            onCopyCode?.invoke(block.text)
                        },
                    )
                }
            }
        }
    }
}

@Composable
private fun CodeBlockCard(
    code: String,
    lang: String?,
    isFrench: Boolean,
    p: RooftopPalette,
    onCopy: () -> Unit,
) {
    val tokens = remember(code, lang) { RooftopMarkdown.highlightCode(code, lang) }
    val highlighted = remember(tokens, p.id) {
        buildAnnotatedString {
            for (tok in tokens) {
                val style = when (tok.kind) {
                    RooftopMarkdown.CodeTokenKind.PLAIN -> SpanStyle(color = p.t1)
                    RooftopMarkdown.CodeTokenKind.KEYWORD -> SpanStyle(color = Color(0xFFC792EA), fontWeight = FontWeight.SemiBold) // design-ok: syntax highlight token
                    RooftopMarkdown.CodeTokenKind.STRING -> SpanStyle(color = Color(0xFFA5E075)) // design-ok: syntax highlight token
                    RooftopMarkdown.CodeTokenKind.COMMENT -> SpanStyle(color = p.t3, fontStyle = FontStyle.Italic)
                    RooftopMarkdown.CodeTokenKind.NUMBER -> SpanStyle(color = Color(0xFFF78C6C)) // design-ok: syntax highlight token
                    RooftopMarkdown.CodeTokenKind.TYPE -> SpanStyle(color = Color(0xFF82AAFF)) // design-ok: syntax highlight token
                }
                withStyle(style) { append(tok.text) }
            }
        }
    }
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(8.dp))
            .background(p.s2)
            .border(1.dp, p.hairlineStrong, RoundedCornerShape(8.dp)),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .background(p.s3.copy(alpha = 0.65f))
                .padding(horizontal = 10.dp, vertical = 5.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text = (lang ?: "code").uppercase(),
                color = p.t3,
                fontSize = 11.sp,
                fontWeight = FontWeight.SemiBold,
            )
            Text(
                text = if (isFrench) "Copier" else "Copy",
                color = p.t2,
                fontSize = 11.sp,
                fontWeight = FontWeight.SemiBold,
                modifier = Modifier
                    .clip(RoundedCornerShape(6.dp))
                    .background(p.s2)
                    .clickable(onClick = onCopy)
                    .padding(horizontal = 8.dp, vertical = 3.dp),
            )
        }
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .horizontalScroll(rememberScrollState())
                .padding(horizontal = 11.dp, vertical = 9.dp),
        ) {
            Text(
                text = highlighted,
                fontFamily = FontFamily.Monospace,
                fontSize = 12.5.sp,
                lineHeight = 18.5.sp,
            )
        }
    }
}

private data class ActiveMdState(
    val bold: Boolean = false,
    val italic: Boolean = false,
    val underline: Boolean = false,
    val strike: Boolean = false,
    val hiddenSpoiler: Boolean = false,
    val revealedSpoiler: Boolean = false,
)

private fun buildInlineAnnotated(
    nodes: List<RooftopMarkdown.Inline>,
    openGlyph: String,
    closeGlyph: String,
    resolved: ResolvedMessageStyle,
    surfaces: List<String>,
    isLight: Boolean,
    p: RooftopPalette,
    revealedSpoilers: MutableMap<Int, Boolean>,
    spoilerCounter: IntArray,
    mentionIndex: MentionIndex = MentionIndex.EMPTY,
    stylePalette: List<String> = emptyList(),
): AnnotatedString = buildAnnotatedString {
    val frameColor = parseStyleHex(resolved.frameColor, p.accentSoft)
    if (openGlyph.isNotEmpty()) {
        withStyle(SpanStyle(color = frameColor, fontWeight = FontWeight.SemiBold)) {
            append(openGlyph)
        }
    }

    fun combinedDecoration(u: Boolean, s: Boolean): TextDecoration = when {
        u && s -> TextDecoration.combine(listOf(TextDecoration.Underline, TextDecoration.LineThrough))
        u -> TextDecoration.Underline
        s -> TextDecoration.LineThrough
        else -> TextDecoration.None
    }

    fun appendStyledPlainChunk(chunk: String, md: ActiveMdState) {
        if (chunk.isEmpty()) return
        val effectiveBold = md.bold || resolved.bold
        val effectiveItalic = md.italic || resolved.italic
        val effectiveUnderline = md.underline || resolved.underline
        val effectiveStrike = md.strike || resolved.strike
        val dec = combinedDecoration(effectiveUnderline, effectiveStrike)

        if (md.hiddenSpoiler) {
            withStyle(
                SpanStyle(
                    color = p.t3,
                    background = p.t3,
                    fontWeight = if (effectiveBold) FontWeight.Bold else null,
                    fontStyle = if (effectiveItalic) FontStyle.Italic else null,
                ),
            ) {
                append(chunk)
            }
            return
        }

        val bg = if (md.revealedSpoiler) p.s3 else Color.Unspecified
        val baseSpan = SpanStyle(
            fontWeight = if (effectiveBold) FontWeight.Bold else null,
            fontStyle = if (effectiveItalic) FontStyle.Italic else null,
            textDecoration = if (dec != TextDecoration.None) dec else null,
            background = bg,
        )

        fun appendWithMentionsAndColor(piece: String) {
            if (piece.isEmpty()) return
            val rpSegs = if (resolved.rp) RooftopChatStyleEngine.parseRpSegments(piece) else listOf(gg.rooftop.Rooftop.core.text.RpSegment(RpKind.NORMAL, piece))
            for (seg in rpSegs) {
                when (seg.kind) {
                    RpKind.OOC -> {
                        withStyle(baseSpan.copy(color = p.t3, fontFamily = RooftopBarlowFamily)) {
                            append(seg.text)
                        }
                    }
                    RpKind.ACTION -> {
                        withStyle(baseSpan.copy(color = p.t2, fontStyle = FontStyle.Italic)) {
                            append(seg.text)
                        }
                    }
                    RpKind.NORMAL -> {
                        var last = 0
                        for (m in mentionIndex.findSpans(seg.text)) {
                            if (m.start > last) {
                                appendColorizedText(seg.text.substring(last, m.start), resolved, stylePalette, surfaces, isLight, baseSpan, p)
                            }
                            val mentionStyle = if (m.pingsMe) {
                                baseSpan.copy(
                                    color = p.amber,
                                    background = p.amber.copy(alpha = if (isLight) 0.12f else 0.18f),
                                    fontWeight = FontWeight.Bold,
                                )
                            } else {
                                baseSpan.copy(
                                    color = p.accentSoft,
                                    background = p.accent.copy(alpha = MENTION_WASH),
                                    fontWeight = FontWeight.SemiBold,
                                )
                            }
                            val profileId = mentionIndex.profileId(m)
                            if (profileId != null) pushStringAnnotation(MENTION, profileId)
                            withStyle(mentionStyle) {
                                append(seg.text.substring(m.start, m.end))
                            }
                            if (profileId != null) pop()
                            last = m.end
                        }
                        if (last < seg.text.length) {
                            appendColorizedText(seg.text.substring(last), resolved, stylePalette, surfaces, isLight, baseSpan, p)
                        }
                    }
                }
            }
        }

        // Every link shows its real site (`rooftop.gg@evil.example` reads evil.example); a masked [text](url) stays literal.
        for (one in messageLinks(chunk)) {
            if (one.href == null) {
                appendWithMentionsAndColor(one.text)
            } else {
                pushStringAnnotation(LINK, one.href)
                withStyle(baseSpan.copy(color = p.accentSoft, textDecoration = TextDecoration.Underline)) { append(one.display) }
                pop()
            }
        }
    }

    fun walk(list: List<RooftopMarkdown.Inline>, md: ActiveMdState) {
        for (node in list) {
            when (node) {
                is RooftopMarkdown.Inline.Text -> appendStyledPlainChunk(node.text, md)
                is RooftopMarkdown.Inline.Code -> {
                    val codeStyle = if (md.hiddenSpoiler) {
                        SpanStyle(color = p.t3, background = p.t3, fontFamily = FontFamily.Monospace)
                    } else {
                        SpanStyle(background = p.s3, fontFamily = FontFamily.Monospace, fontSize = 13.sp)
                    }
                    withStyle(codeStyle) { append(node.text) }
                }
                is RooftopMarkdown.Inline.Marked -> when (node.mark) {
                    RooftopMarkdown.Mark.BOLD -> walk(node.children, md.copy(bold = true))
                    RooftopMarkdown.Mark.ITALIC -> walk(node.children, md.copy(italic = true))
                    RooftopMarkdown.Mark.UNDERLINE -> walk(node.children, md.copy(underline = true))
                    RooftopMarkdown.Mark.STRIKE -> walk(node.children, md.copy(strike = true))
                    RooftopMarkdown.Mark.SPOILER -> {
                        val spIdx = spoilerCounter[0]++
                        val shown = revealedSpoilers[spIdx] == true
                        if (!shown) {
                            pushStringAnnotation(SPOILER, spIdx.toString())
                            walk(node.children, md.copy(hiddenSpoiler = true, revealedSpoiler = false))
                            pop()
                        } else {
                            walk(node.children, md.copy(hiddenSpoiler = false, revealedSpoiler = true))
                        }
                    }
                }
            }
        }
    }

    walk(nodes, ActiveMdState())

    if (closeGlyph.isNotEmpty()) {
        withStyle(SpanStyle(color = frameColor, fontWeight = FontWeight.SemiBold)) {
            append(closeGlyph)
        }
    }
}

private fun AnnotatedString.Builder.appendColorizedText(
    text: String,
    resolved: ResolvedMessageStyle,
    stylePalette: List<String>,
    surfaces: List<String>,
    isLight: Boolean,
    baseSpan: SpanStyle,
    p: RooftopPalette,
) {
    if (!resolved.expressive || resolved.mode == ChatColorMode.PLAIN || resolved.mode == ChatColorMode.PILL) {
        val pillColor = resolved.pill?.let { parseStyleHex(it.pillText, p.t1) }
        val span = if (pillColor != null) baseSpan.copy(color = pillColor) else baseSpan
        if (span == SpanStyle()) append(text) else withStyle(span) { append(text) }
        return
    }
    val runs = RooftopChatStyleEngine.colorizeRun(
        text = text,
        mode = resolved.mode,
        primary = resolved.primary,
        secondary = resolved.secondary,
        isLight = isLight,
        surfaces = surfaces,
        palette = stylePalette.ifEmpty { null },
    )
    for (run in runs) {
        val col = run.color?.let { parseStyleHex(it, p.t1) }
        val span = if (col != null) baseSpan.copy(color = col) else baseSpan
        if (span == SpanStyle()) append(run.text) else withStyle(span) { append(run.text) }
    }
}

private const val MAX_INLINE_COMPOSER_PER_CHAR = 600

/**
 * Build an identity-length [AnnotatedString] reflecting the user's active Aa writing style
 * directly inside the chat composer without any separate preview bar or layout shift.
 */
fun buildComposerStyledText(
    raw: String,
    resolved: ResolvedMessageStyle,
    surfaces: List<String>,
    isLight: Boolean,
    t1: Color,
    t2: Color,
    t3: Color,
): AnnotatedString {
    if (raw.isEmpty() || !resolved.expressive) return AnnotatedString(raw)

    val deco = when {
        resolved.underline && resolved.strike -> TextDecoration.combine(
            listOf(TextDecoration.Underline, TextDecoration.LineThrough),
        )
        resolved.underline -> TextDecoration.Underline
        resolved.strike -> TextDecoration.LineThrough
        else -> null
    }
    val baseSpan = SpanStyle(
        fontWeight = if (resolved.bold) FontWeight.Bold else null,
        fontStyle = if (resolved.italic) FontStyle.Italic else null,
        textDecoration = deco,
    )
    val pillSurf = resolved.pill
    val pillTextColor = pillSurf?.let { parseStyleHex(it.pillText, t1) }
    val pillBgColor = pillSurf?.let { parseStyleHex(it.pillBg, Color.Transparent) }
    val tailColor = if (resolved.mode == ChatColorMode.GRADIENT) {
        parseStyleHex(RooftopChatStyleEngine.adaptTextColor(resolved.secondary, isLight, surfaces), t1)
    } else {
        parseStyleHex(resolved.accent, t1)
    }
    val perCharMode = resolved.mode == ChatColorMode.ALT_CHAR || resolved.mode == ChatColorMode.GRADIENT
    var remainingPerChar = MAX_INLINE_COMPOSER_PER_CHAR

    return buildAnnotatedString {
        for (seg in RooftopChatStyleEngine.parseRpSegments(raw)) {
            when (seg.kind) {
                RpKind.OOC -> withStyle(SpanStyle(color = t3)) { append(seg.text) }
                RpKind.ACTION -> withStyle(SpanStyle(color = t2, fontStyle = FontStyle.Italic)) { append(seg.text) }
                RpKind.NORMAL -> {
                    if (resolved.mode == ChatColorMode.PLAIN || resolved.mode == ChatColorMode.PILL) {
                        val span = baseSpan.copy(
                            color = pillTextColor ?: Color.Unspecified,
                            background = pillBgColor ?: Color.Unspecified,
                        )
                        if (span == SpanStyle()) append(seg.text) else withStyle(span) { append(seg.text) }
                        continue
                    }
                    var head = seg.text
                    var tail = ""
                    if (perCharMode) {
                        var cpCount = 0
                        var splitIdx = -1
                        var i = 0
                        while (i < seg.text.length) {
                            if (cpCount == remainingPerChar) {
                                splitIdx = i
                                break
                            }
                            i += Character.charCount(seg.text.codePointAt(i))
                            cpCount += 1
                        }
                        if (splitIdx >= 0) {
                            head = seg.text.substring(0, splitIdx)
                            tail = seg.text.substring(splitIdx)
                            remainingPerChar = 0
                        } else {
                            remainingPerChar -= cpCount
                        }
                    }
                    if (head.isNotEmpty()) {
                        val runs = RooftopChatStyleEngine.colorizeRun(
                            text = head,
                            mode = resolved.mode,
                            primary = resolved.primary,
                            secondary = resolved.secondary,
                            isLight = isLight,
                            surfaces = surfaces,
                        )
                        for (run in runs) {
                            val col = run.color?.let { parseStyleHex(it, t1) } ?: Color.Unspecified
                            val span = baseSpan.copy(color = col)
                            if (span == SpanStyle()) append(run.text) else withStyle(span) { append(run.text) }
                        }
                    }
                    if (tail.isNotEmpty()) {
                        withStyle(baseSpan.copy(color = tailColor)) { append(tail) }
                    }
                }
            }
        }
    }
}

fun composerStyleVisualTransformation(
    resolved: ResolvedMessageStyle,
    surfaces: List<String>,
    isLight: Boolean,
    t1: Color,
    t2: Color,
    t3: Color,
): VisualTransformation {
    if (!resolved.expressive) return VisualTransformation.None
    return VisualTransformation { text ->
        TransformedText(
            buildComposerStyledText(text.text, resolved, surfaces, isLight, t1, t2, t3),
            OffsetMapping.Identity,
        )
    }
}
