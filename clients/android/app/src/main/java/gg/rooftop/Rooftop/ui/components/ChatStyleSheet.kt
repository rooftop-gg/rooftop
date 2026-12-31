package gg.rooftop.Rooftop.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.Visibility
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import gg.rooftop.Rooftop.core.model.MessagePersona
import gg.rooftop.Rooftop.core.model.UserProfile
import gg.rooftop.Rooftop.core.text.ChatColorMode
import gg.rooftop.Rooftop.core.text.ChatFont
import gg.rooftop.Rooftop.core.text.ChatFrame
import gg.rooftop.Rooftop.core.text.ChatStyle
import gg.rooftop.Rooftop.core.text.ChatStyleView
import gg.rooftop.Rooftop.core.text.RooftopChatStyleEngine
import gg.rooftop.Rooftop.ui.RooftopUiState
import gg.rooftop.Rooftop.ui.theme.LocalRooftopPalette

/** The two writing styles one earns: had already, or still in a box to open. */
internal data class StyleRewards(val o4b: Boolean, val werewolf: Boolean, val o4bCrate: Boolean, val werewolfCrate: Boolean)

internal fun styleRewards(ui: RooftopUiState): StyleRewards {
    val me = ui.activeSpace.members.firstOrNull { it.id == ui.activeSpace.meMemberId }
    fun badge(id: String) = ui.inventory?.badges?.any { it.id == id } == true
    fun crate(id: String) = ui.inventory?.crates?.any { it.rewardId == id && it.openedAt == null } == true
    val o4b = me?.o4b == true || badge("o4b")
    val werewolf = me?.werewolf == true || badge("werewolf")
    return StyleRewards(o4b, werewolf, o4bCrate = !o4b && crate("o4b"), werewolfCrate = !werewolf && crate("werewolf"))
}

/**
 * Writing Style v2 mobile bottom sheet:
 * - Sticky live WYSIWYG preview pinned at top (never scrolls off-screen)
 * - 4 thumb-friendly tabs (Couleurs / Signes / Texte / Styles) with >= 44dp touch targets
 * - Decoupled 1..3 colors + free rainbow hue bar + 3 clean rhythms (Uni / Dégradé / Par mot)
 * - Custom 1-symbol prefix/suffix with auto-mirror + 16 clean typographic symbols + palette sign color
 * - Non-destructive Pause toggle + Undo + collapsible header Reader View
 */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
fun ChatStyleSheet(
    profile: UserProfile,
    readerView: ChatStyleView,
    hasO4bReward: Boolean,
    hasWerewolfReward: Boolean,
    hasO4bCrate: Boolean,
    hasWerewolfCrate: Boolean,
    sampleDraft: String,
    isFrench: Boolean,
    onDismiss: () -> Unit,
    onUpdateStyle: (color: String?, style: ChatStyle?, clearStyle: Boolean) -> Unit,
    onSetReaderView: (ChatStyleView) -> Unit,
    onNotice: (String) -> Unit,
) {
    val p = LocalRooftopPalette.current
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    val curStyle = RooftopChatStyleEngine.cleanChatStyle(profile.style)
    val curColor = RooftopChatStyleEngine.bannerColor(profile.color)
    val palette = RooftopChatStyleEngine.resolveStylePalette(curStyle, curColor)
    val curMode = ChatColorMode.fromWire(curStyle?.mode)
    val curFont = ChatFont.fromWire(curStyle?.font)
    val paused = curStyle?.paused == true
    val hasSaved = RooftopChatStyleEngine.hasSavedStyle(curStyle)

    var activeTab by remember { mutableIntStateOf(0) }
    var activeColorSlot by remember { mutableIntStateOf(0) }
    var autoMirror by remember { mutableStateOf(true) }
    var signSide by remember { mutableIntStateOf(0) }
    var readerOpen by remember { mutableStateOf(false) }
    val undoStack = remember { mutableStateListOf<ChatStyle?>() }

    fun commitStyle(nextRaw: ChatStyle?) {
        undoStack.add(curStyle)
        if (undoStack.size > 20) undoStack.removeAt(0)
        val cleaned = RooftopChatStyleEngine.cleanChatStyle(nextRaw)
        onUpdateStyle(null, cleaned, cleaned == null)
    }

    fun patchStyle(mutate: (ChatStyle) -> ChatStyle) {
        commitStyle(mutate(curStyle ?: ChatStyle()))
    }

    fun ensurePal(st: ChatStyle): List<String> = RooftopChatStyleEngine.resolveStylePalette(st, curColor)

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState,
        containerColor = p.s1,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp)
                .padding(bottom = 20.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            // 1) Compact Header: Title + Undo + Eye (Reader View) + Non-destructive Pause
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(7.dp)) {
                    Box(
                        modifier = Modifier
                            .size(8.dp)
                            .clip(CircleShape)
                            .background(if (paused) p.t3 else p.green),
                    )
                    Text(
                        text = if (isFrench) "Style d'écriture" else "Writing style",
                        color = p.t1,
                        fontWeight = FontWeight.Bold,
                        fontSize = 16.sp,
                    )
                }
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                    if (undoStack.isNotEmpty()) {
                        HeaderPill(label = "↶", active = false) {
                            val prev = undoStack.removeAt(undoStack.lastIndex)
                            onUpdateStyle(null, prev, prev == null)
                        }
                    }
                    Surface(
                        color = if (readerOpen) p.accent.copy(alpha = 0.22f) else p.s2,
                        shape = RoundedCornerShape(8.dp),
                        modifier = Modifier
                            .border(1.dp, if (readerOpen) p.accent else p.hairlineStrong, RoundedCornerShape(8.dp))
                            .clickable { readerOpen = !readerOpen },
                    ) {
                        Row(
                            modifier = Modifier.padding(horizontal = 8.dp, vertical = 6.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(4.dp),
                        ) {
                            Icon(Icons.Rounded.Visibility, contentDescription = null, tint = p.t2, modifier = Modifier.size(14.dp))
                            Text(if (isFrench) "Lecture" else "View", color = p.t2, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                        }
                    }
                    if (hasSaved) {
                        HeaderPill(
                            label = if (paused) (if (isFrench) "Reprendre" else "Resume") else "Pause",
                            active = paused,
                        ) {
                            patchStyle { it.copy(paused = if (it.paused == true) null else true) }
                        }
                    }
                }
            }

            // Collapsible Reader View (moved out of bottom wall)
            if (readerOpen) {
                Surface(
                    color = p.s0,
                    shape = RoundedCornerShape(10.dp),
                    modifier = Modifier
                        .fillMaxWidth()
                        .border(1.dp, p.accent.copy(alpha = 0.45f), RoundedCornerShape(10.dp)),
                ) {
                    Column(modifier = Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        StyleSectionLabel(if (isFrench) "STYLES DES AUTRES (LECTURE SEULE)" else "OTHERS' STYLES (YOUR VIEW)")
                        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            ChatStyleView.entries.forEach { view ->
                                val active = readerView == view
                                Surface(
                                    color = if (active) p.accent.copy(alpha = 0.22f) else p.s2,
                                    shape = RoundedCornerShape(8.dp),
                                    modifier = Modifier
                                        .weight(1f)
                                        .border(1.dp, if (active) p.accent else Color.Transparent, RoundedCornerShape(8.dp))
                                        .clickable { onSetReaderView(view) },
                                ) {
                                    Box(modifier = Modifier.padding(vertical = 8.dp), contentAlignment = Alignment.Center) {
                                        Text(
                                            text = if (isFrench) view.fr else view.en,
                                            color = if (active) p.t1 else p.t3,
                                            fontSize = 12.sp,
                                            fontWeight = FontWeight.SemiBold,
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
            }

            // 2) STICKY Live WYSIWYG Preview (pinned above tabs — NEVER scrolls off-screen!)
            val previewText = sampleDraft.trim().take(120).ifEmpty {
                if (isFrench) "On lance une game ce soir ?" else "Ready for a match tonight?"
            }
            val previewPersona = MessagePersona(
                id = profile.id,
                name = profile.name.ifBlank { "Rooftop" },
                color = curColor,
                style = curStyle,
            )
            val surfaces = paletteChatSurfaces(p)
            val adaptedAuthorColor = parseStyleHex(
                RooftopChatStyleEngine.adaptTextColor(curColor, !p.isDark, surfaces),
                p.t1,
            )
            Surface(
                color = p.s0,
                shape = RoundedCornerShape(12.dp),
                modifier = Modifier
                    .fillMaxWidth()
                    .border(1.dp, p.hairlineStrong, RoundedCornerShape(12.dp)),
            ) {
                Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(
                                text = previewPersona.name ?: "Rooftop",
                                color = adaptedAuthorColor,
                                fontWeight = FontWeight.SemiBold,
                                fontSize = 13.sp,
                            )
                            Spacer(Modifier.width(6.dp))
                            Text("21:42", color = p.t3, fontSize = 11.sp)
                        }
                        Text(
                            text = if (paused) (if (isFrench) "En pause" else "Paused")
                            else (if (isFrench) "Bannière intacte" else "Banner untouched"),
                            color = p.t3,
                            fontSize = 11.sp,
                        )
                    }
                    RooftopMessageText(
                        text = previewText,
                        persona = previewPersona,
                        styleView = ChatStyleView.FULL,
                        messageKey = "preview",
                        isFrench = isFrench,
                        baseFontSize = 14.sp,
                        baseLineHeight = 20.sp,
                    )
                }
            }

            // 3) 4 Thumb-Friendly Tabs (Couleurs · Signes · Texte · Styles)
            val tabLabels = if (isFrench) listOf("Couleurs", "Signes", "Texte", "Styles") else listOf("Colors", "Signs", "Text", "Styles")
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(10.dp))
                    .background(p.s0)
                    .border(1.dp, p.hairlineStrong, RoundedCornerShape(10.dp))
                    .padding(3.dp),
                horizontalArrangement = Arrangement.spacedBy(3.dp),
            ) {
                tabLabels.forEachIndexed { idx, lbl ->
                    val on = activeTab == idx
                    Surface(
                        color = if (on) p.s2 else Color.Transparent,
                        shape = RoundedCornerShape(8.dp),
                        modifier = Modifier
                            .weight(1f)
                            .height(42.dp)
                            .then(if (on) Modifier.border(1.dp, p.accent.copy(alpha = 0.65f), RoundedCornerShape(8.dp)) else Modifier)
                            .clickable { activeTab = idx },
                    ) {
                        Box(contentAlignment = Alignment.Center) {
                            Text(
                                text = lbl,
                                color = if (on) p.t1 else p.t3,
                                fontSize = 13.sp,
                                fontWeight = if (on) FontWeight.SemiBold else FontWeight.Medium,
                            )
                        }
                    }
                }
            }

            // 4) Compact Tab Body (fits cleanly in one screen; scrolls only on tiny devices while preview stays pinned!)
            val tabScrollState = key(activeTab) { rememberScrollState() }
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .verticalScroll(tabScrollState),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                when (activeTab) {
                    0 -> {
                        // COULEURS (1..3 decoupled colors + swatches + hue bar + 3 clean rhythms)
                        val slotIdx = activeColorSlot.coerceIn(0, palette.lastIndex)
                        val activeHex = palette[slotIdx]
                        StyleSectionLabel(if (isFrench) "TES COULEURS D'ÉCRITURE (1 À 3)" else "WRITING COLORS (1 TO 3)")
                        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            palette.forEachIndexed { idx, hex ->
                                val on = idx == slotIdx
                                Surface(
                                    color = if (on) p.s3 else p.s2,
                                    shape = RoundedCornerShape(10.dp),
                                    modifier = Modifier
                                        .weight(1f)
                                        .height(44.dp)
                                        .border(1.5.dp, if (on) p.t1 else p.hairlineStrong, RoundedCornerShape(10.dp))
                                        .clickable { activeColorSlot = idx },
                                ) {
                                    Row(
                                        modifier = Modifier.padding(horizontal = 8.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                                    ) {
                                        Box(
                                            modifier = Modifier
                                                .size(18.dp)
                                                .clip(RoundedCornerShape(4.dp))
                                                .background(parseStyleHex(hex, p.accent)),
                                        )
                                        Text("C${idx + 1}", color = p.t1, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                                        if (palette.size > 1) {
                                            Spacer(Modifier.weight(1f))
                                            Text(
                                                "×",
                                                color = p.t2,
                                                fontSize = 14.sp,
                                                modifier = Modifier
                                                    .clickable {
                                                        patchStyle { st ->
                                                            val nextPal = ensurePal(st).toMutableList()
                                                            if (idx < nextPal.size && nextPal.size > 1) nextPal.removeAt(idx)
                                                            activeColorSlot = activeColorSlot.coerceAtMost(nextPal.lastIndex)
                                                            val nextMode = if (nextPal.size == 1 && st.mode in listOf("gradient", "alt_word", "alt_char")) "solid" else st.mode
                                                            st.copy(colors = nextPal, color2 = null, mode = nextMode)
                                                        }
                                                    }
                                                    .padding(4.dp),
                                            )
                                        }
                                    }
                                }
                            }
                            if (palette.size < RooftopChatStyleEngine.STYLE_MAX_COLORS) {
                                Surface(
                                    color = Color.Transparent,
                                    shape = RoundedCornerShape(10.dp),
                                    modifier = Modifier
                                        .height(44.dp)
                                        .border(1.dp, p.hairlineStrong, RoundedCornerShape(10.dp))
                                        .clickable {
                                            patchStyle { st ->
                                                val nextPal = ensurePal(st).toMutableList()
                                                val pool = listOf("#34E58C", "#38BDF8", "#9E92FF", "#F6D277", "#EC4899")
                                                val pick = pool.firstOrNull { c -> nextPal.none { it.equals(c, ignoreCase = true) } } ?: "#F6D277"
                                                nextPal.add(pick)
                                                activeColorSlot = nextPal.lastIndex
                                                val nextMode = if (st.mode == null || st.mode == "plain" || st.mode == "solid") "gradient" else st.mode
                                                st.copy(colors = nextPal, color2 = null, mode = nextMode, paused = null)
                                            }
                                        },
                                ) {
                                    Box(modifier = Modifier.padding(horizontal = 10.dp), contentAlignment = Alignment.Center) {
                                        Text(if (isFrench) "+ Couleur" else "+ Color", color = p.t2, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                                    }
                                }
                            }
                            if (palette.size > 1) {
                                Surface(
                                    color = p.s2,
                                    shape = RoundedCornerShape(10.dp),
                                    modifier = Modifier
                                        .size(44.dp)
                                        .border(1.dp, p.hairlineStrong, RoundedCornerShape(10.dp))
                                        .clickable {
                                            patchStyle { st ->
                                                val nextPal = ensurePal(st).toMutableList()
                                                if (nextPal.size > 1) nextPal.add(nextPal.removeAt(0))
                                                st.copy(colors = nextPal, color2 = null)
                                            }
                                        },
                                ) {
                                    Box(contentAlignment = Alignment.Center) { Text("⇄", color = p.t1, fontSize = 15.sp) }
                                }
                            }
                        }

                        SwatchGrid(
                            selectedHex = activeHex,
                            onPick = { hex ->
                                patchStyle { st ->
                                    val nextPal = ensurePal(st).toMutableList()
                                    nextPal[slotIdx.coerceAtMost(nextPal.lastIndex)] = hex
                                    val nextMode = if (st.mode == null || st.mode == "plain") "solid" else st.mode
                                    st.copy(colors = nextPal, color2 = null, mode = nextMode, paused = null)
                                }
                            },
                        )

                        // Free rainbow hue bar
                        val rainbow = remember { (0..12).map { parseStyleHex(RooftopChatStyleEngine.hueColor(it / 12f), Color.Transparent) } }
                        Box(
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(26.dp)
                                .clip(RoundedCornerShape(999.dp))
                                .background(Brush.horizontalGradient(rainbow))
                                .border(1.dp, Color.White.copy(alpha = 0.2f), RoundedCornerShape(999.dp))
                                .pointerInput(slotIdx) {
                                    detectTapGestures { offset ->
                                        val hex = RooftopChatStyleEngine.hueColor((offset.x / size.width).coerceIn(0f, 1f))
                                        patchStyle { st ->
                                            val nextPal = ensurePal(st).toMutableList()
                                            nextPal[slotIdx.coerceAtMost(nextPal.lastIndex)] = hex
                                            val nextMode = if (st.mode == null || st.mode == "plain") "solid" else st.mode
                                            st.copy(colors = nextPal, color2 = null, mode = nextMode, paused = null)
                                        }
                                    }
                                },
                        )

                        // 3 clean rhythms (Uni / Dégradé / Par mot)
                        StyleSectionLabel(if (isFrench) "RENDU COULEUR" else "COLOR STYLE")
                        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            ChatColorMode.EDITOR_MODES.forEach { mode ->
                                val active = curMode == mode
                                val lbl = when (mode) {
                                    ChatColorMode.SOLID -> if (isFrench) "Uni" else "Solid"
                                    ChatColorMode.GRADIENT -> if (isFrench) "Dégradé" else "Gradient"
                                    ChatColorMode.ALT_WORD -> if (isFrench) "Par mot" else "By word"
                                    else -> if (isFrench) mode.fr else mode.en
                                }
                                Surface(
                                    color = if (active) p.accent.copy(alpha = 0.22f) else p.s2,
                                    shape = RoundedCornerShape(10.dp),
                                    modifier = Modifier
                                        .weight(1f)
                                        .height(44.dp)
                                        .border(1.dp, if (active) p.accent else p.hairlineStrong, RoundedCornerShape(10.dp))
                                        .clickable {
                                            patchStyle { st ->
                                                val nextPal = ensurePal(st).toMutableList()
                                                if (mode != ChatColorMode.SOLID && nextPal.size < 2) {
                                                    nextPal.add(RooftopChatStyleEngine.defaultSecondaryColor(nextPal[0]))
                                                }
                                                st.copy(colors = nextPal, color2 = null, mode = mode.id, paused = null)
                                            }
                                        },
                                ) {
                                    Box(contentAlignment = Alignment.Center) {
                                        Text(lbl, color = if (active) p.t1 else p.t2, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                                    }
                                }
                            }
                        }
                    }

                    1 -> {
                        // SIGNES (free 1-symbol Devant/Derrière + Miroir auto + 16 symbols + palette color)
                        StyleSectionLabel(if (isFrench) "TES PROPRES SIGNES (1 PAR CÔTÉ · 1× PAR BLOC)" else "YOUR OWN SIGNS (1 PER SIDE · ONCE PER GROUP)")
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            SignInputBox(
                                label = if (isFrench) "Devant" else "Before",
                                value = curStyle?.prefix.orEmpty(),
                                active = !autoMirror && signSide == 0,
                                modifier = Modifier.weight(1f),
                                onFocus = { signSide = 0 },
                                onValueChange = { raw ->
                                    val clean = RooftopChatStyleEngine.cleanStyleSign(raw)
                                    patchStyle { st ->
                                        st.copy(
                                            frame = null,
                                            paused = null,
                                            prefix = clean,
                                            suffix = if (autoMirror) clean?.let { RooftopChatStyleEngine.mirrorStyleSign(it) } else st.suffix,
                                        )
                                    }
                                },
                            )
                            Text(if (isFrench) "texte" else "text", color = p.t3, fontSize = 12.sp)
                            SignInputBox(
                                label = if (isFrench) "Derrière" else "After",
                                value = curStyle?.suffix.orEmpty(),
                                active = !autoMirror && signSide == 1,
                                modifier = Modifier.weight(1f),
                                onFocus = { signSide = 1 },
                                onValueChange = { raw ->
                                    autoMirror = false
                                    val clean = RooftopChatStyleEngine.cleanStyleSign(raw)
                                    patchStyle { it.copy(frame = null, paused = null, suffix = clean) }
                                },
                            )
                        }

                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(10.dp))
                                .background(p.s0)
                                .border(1.dp, p.hairlineStrong, RoundedCornerShape(10.dp))
                                .padding(horizontal = 12.dp, vertical = 4.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                text = if (isFrench) "Miroir auto (« → » · ✦ → ✦)" else "Auto-mirror (« → » · ✦ → ✦)",
                                color = p.t2,
                                fontSize = 12.5.sp,
                            )
                            Switch(
                                checked = autoMirror,
                                onCheckedChange = { on ->
                                    autoMirror = on
                                    if (on && !curStyle?.prefix.isNullOrEmpty()) {
                                        patchStyle { it.copy(suffix = RooftopChatStyleEngine.mirrorStyleSign(curStyle!!.prefix!!)) }
                                    }
                                },
                            )
                        }

                        // 16 clean typographic symbols (2 rows of 8)
                        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            RooftopChatStyleEngine.SIGN_SYMBOLS.chunked(8).forEach { rowSyms ->
                                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                    rowSyms.forEach { sym ->
                                        val on = curStyle?.prefix == sym || curStyle?.suffix == sym
                                        Surface(
                                            color = if (on) p.accent.copy(alpha = 0.22f) else p.s2,
                                            shape = RoundedCornerShape(8.dp),
                                            modifier = Modifier
                                                .weight(1f)
                                                .height(42.dp)
                                                .border(1.dp, if (on) p.accent else p.hairlineStrong, RoundedCornerShape(8.dp))
                                                .clickable {
                                                    patchStyle { st ->
                                                        if (autoMirror) {
                                                            st.copy(frame = null, paused = null, prefix = sym, suffix = RooftopChatStyleEngine.mirrorStyleSign(sym))
                                                        } else if (signSide == 1) {
                                                            st.copy(frame = null, paused = null, suffix = sym)
                                                        } else {
                                                            st.copy(frame = null, paused = null, prefix = sym)
                                                        }
                                                    }
                                                },
                                        ) {
                                            Box(contentAlignment = Alignment.Center) { Text(sym, color = p.t1, fontSize = 16.sp) }
                                        }
                                    }
                                }
                            }
                        }

                        // Palette sign color (Auto / C1 / C2 / C3 / Aucun)
                        StyleSectionLabel(if (isFrench) "COULEUR DES SIGNES" else "SIGN COLOR")
                        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            StyleChip(label = "Auto", active = curStyle?.signColor == null) {
                                patchStyle { it.copy(signColor = null) }
                            }
                            palette.forEachIndexed { idx, hex ->
                                val on = curStyle?.signColor == idx
                                Surface(
                                    color = if (on) p.accent.copy(alpha = 0.22f) else p.s2,
                                    shape = RoundedCornerShape(8.dp),
                                    modifier = Modifier
                                        .border(1.dp, if (on) p.accent else p.hairlineStrong, RoundedCornerShape(8.dp))
                                        .clickable { patchStyle { it.copy(signColor = idx) } },
                                ) {
                                    Row(
                                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 9.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(5.dp),
                                    ) {
                                        Box(Modifier.size(10.dp).clip(RoundedCornerShape(4.dp)).background(parseStyleHex(hex, p.accent)))
                                        Text("C${idx + 1}", color = p.t1, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                                    }
                                }
                            }
                            Spacer(Modifier.weight(1f))
                            StyleChip(label = if (isFrench) "Aucun" else "None", active = false) {
                                patchStyle { it.copy(prefix = null, suffix = null, frame = null) }
                            }
                        }
                    }

                    2 -> {
                        // TEXTE (4 clean readable fonts + Bold / Italic)
                        StyleSectionLabel(if (isFrench) "POLICE D'ÉCRITURE (4 VOIX LISIBLES)" else "FONT (4 READABLE VOICES)")
                        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            ChatFont.EDITOR_FONTS.chunked(2).forEach { pair ->
                                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    pair.forEach { font ->
                                        val active = curFont == font
                                        Surface(
                                            color = if (active) p.accent.copy(alpha = 0.22f) else p.s2,
                                            shape = RoundedCornerShape(10.dp),
                                            modifier = Modifier
                                                .weight(1f)
                                                .height(48.dp)
                                                .border(1.dp, if (active) p.accent else p.hairlineStrong, RoundedCornerShape(10.dp))
                                                .clickable {
                                                    patchStyle { it.copy(font = if (font == ChatFont.MODERN) null else font.id, paused = null) }
                                                },
                                        ) {
                                            Row(
                                                modifier = Modifier.padding(horizontal = 12.dp),
                                                horizontalArrangement = Arrangement.SpaceBetween,
                                                verticalAlignment = Alignment.CenterVertically,
                                            ) {
                                                Text(
                                                    text = if (isFrench) font.fr else font.en,
                                                    color = if (active) p.t1 else p.t2,
                                                    fontFamily = chatFontFamily(font),
                                                    fontSize = 14.sp,
                                                    fontWeight = if (active) FontWeight.SemiBold else FontWeight.Normal,
                                                )
                                                Text("Aa", color = p.t3, fontFamily = chatFontFamily(font), fontSize = 12.sp)
                                            }
                                        }
                                    }
                                }
                            }
                        }

                        StyleSectionLabel(if (isFrench) "FORMAT PERMANENT" else "PERMANENT FORMAT")
                        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            FormatToggleBtn(
                                label = if (isFrench) "Gras" else "Bold",
                                active = curStyle?.bold == true,
                                fontWeight = FontWeight.ExtraBold,
                                modifier = Modifier.weight(1f).height(44.dp),
                                onClick = { patchStyle { it.copy(bold = if (it.bold == true) null else true, paused = null) } },
                            )
                            FormatToggleBtn(
                                label = if (isFrench) "Italique" else "Italic",
                                active = curStyle?.italic == true,
                                fontStyle = FontStyle.Italic,
                                modifier = Modifier.weight(1f).height(44.dp),
                                onClick = { patchStyle { it.copy(italic = if (it.italic == true) null else true, paused = null) } },
                            )
                        }
                        Text(
                            text = if (isFrench) "Souligné et barré restent ponctuels dans un message."
                            else "Underline and strike stay per-message in Markdown.",
                            color = p.t3,
                            fontSize = 11.sp,
                        )
                    }

                    else -> {
                        // STYLES (Remix harmonieux + Clean Inspirations, never overwriting banner!)
                        Surface(
                            color = p.accent.copy(alpha = 0.24f),
                            shape = RoundedCornerShape(10.dp),
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(46.dp)
                                .border(1.dp, p.accent.copy(alpha = 0.65f), RoundedCornerShape(10.dp))
                                .clickable {
                                    val base = Math.random().toFloat()
                                    val count = if (Math.random() > 0.45) 3 else 2
                                    val spread = 0.11f + (Math.random() * 0.10).toFloat()
                                    val cols = (0 until count).map { i -> RooftopChatStyleEngine.hueColor((base + i * spread) % 1f) }
                                    val mode = if (Math.random() > 0.35) "gradient" else "alt_word"
                                    patchStyle { it.copy(colors = cols, color2 = null, mode = mode, paused = null) }
                                },
                        ) {
                            Box(contentAlignment = Alignment.Center) {
                                Text(
                                    text = if (isFrench) "Remix harmonieux (garde tes signes)" else "Harmonious remix (keeps signs)",
                                    color = p.t1,
                                    fontSize = 13.sp,
                                    fontWeight = FontWeight.SemiBold,
                                )
                            }
                        }

                        StyleSectionLabel(if (isFrench) "INSPIRATIONS (BANNIÈRE INTACTE)" else "INSPIRATIONS (BANNER UNTOUCHED)")
                        FlowRow(
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            verticalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            RooftopChatStyleEngine.STYLE_PRESETS.filter { preset ->
                                if (preset.id == "altchar" || preset.id == "pill") return@filter false
                                when (preset.rewardGame) {
                                    "out-4-blood" -> hasO4bReward || hasO4bCrate
                                    "werewolf" -> hasWerewolfReward || hasWerewolfCrate
                                    else -> true
                                }
                            }.forEach { preset ->
                                val locked = (preset.rewardGame == "out-4-blood" && !hasO4bReward) ||
                                    (preset.rewardGame == "werewolf" && !hasWerewolfReward)
                                Surface(
                                    color = p.s2,
                                    shape = RoundedCornerShape(999.dp),
                                    modifier = Modifier
                                        .border(1.dp, p.hairlineStrong, RoundedCornerShape(999.dp))
                                        .clickable {
                                            if (locked) {
                                                val gameName = if (preset.rewardGame == "werewolf") "Werewolf" else "Out 4 Blood"
                                                val msg = if (isFrench) "Ouvre ton coffre $gameName dans Inventaire & Loots pour activer ce style."
                                                else "Open your $gameName crate in Loot & Inventory to equip this style."
                                                onNotice(msg)
                                            } else if (preset.id == "clean") {
                                                commitStyle(null)
                                            } else {
                                                val st = preset.style ?: ChatStyle()
                                                val cols = listOfNotNull(preset.color, st.color2)
                                                val fr = ChatFrame.fromWire(st.frame)
                                                val pre = RooftopChatStyleEngine.cleanStyleSign(fr.open)
                                                val suf = RooftopChatStyleEngine.cleanStyleSign(fr.close)
                                                commitStyle(
                                                    st.copy(
                                                        colors = cols.ifEmpty { null },
                                                        color2 = null,
                                                        frame = null,
                                                        prefix = pre,
                                                        suffix = suf,
                                                        underline = null,
                                                        strike = null,
                                                        paused = null,
                                                    ),
                                                )
                                            }
                                        },
                                ) {
                                    Row(
                                        modifier = Modifier.padding(horizontal = 12.dp, vertical = 9.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                                    ) {
                                        Box(
                                            modifier = Modifier
                                                .size(8.dp)
                                                .clip(CircleShape)
                                                .background(parseStyleHex(preset.color ?: curColor, p.accent)),
                                        )
                                        Text(
                                            text = if (isFrench) preset.fr else preset.en,
                                            color = if (locked) p.t3 else p.t1,
                                            fontSize = 12.5.sp,
                                            fontWeight = FontWeight.Medium,
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
                Spacer(Modifier.height(4.dp))
            }
        }
    }
}

@Composable
private fun HeaderPill(label: String, active: Boolean, onClick: () -> Unit) {
    val p = LocalRooftopPalette.current
    Surface(
        color = if (active) p.accent.copy(alpha = 0.22f) else p.s2,
        shape = RoundedCornerShape(8.dp),
        modifier = Modifier
            .border(1.dp, if (active) p.accent else p.hairlineStrong, RoundedCornerShape(8.dp))
            .clickable(onClick = onClick),
    ) {
        Text(
            text = label,
            color = p.t1,
            fontSize = 12.sp,
            fontWeight = FontWeight.SemiBold,
            modifier = Modifier.padding(horizontal = 9.dp, vertical = 6.dp),
        )
    }
}

@Composable
private fun SignInputBox(
    label: String,
    value: String,
    active: Boolean,
    modifier: Modifier = Modifier,
    onFocus: () -> Unit,
    onValueChange: (String) -> Unit,
) {
    val p = LocalRooftopPalette.current
    Column(modifier = modifier, verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(label, color = p.t3, fontSize = 11.sp, fontWeight = FontWeight.SemiBold)
        Surface(
            color = p.s0,
            shape = RoundedCornerShape(10.dp),
            modifier = Modifier
                .fillMaxWidth()
                .height(44.dp)
                .border(1.5.dp, if (active) p.accent else p.hairlineStrong, RoundedCornerShape(10.dp))
                .clickable(onClick = onFocus),
        ) {
            Box(contentAlignment = Alignment.Center, modifier = Modifier.padding(horizontal = 10.dp)) {
                BasicTextField(
                    value = value,
                    onValueChange = { onFocus(); onValueChange(it) },
                    singleLine = true,
                    cursorBrush = SolidColor(p.accent),
                    textStyle = TextStyle(color = p.t1, fontSize = 17.sp, fontWeight = FontWeight.SemiBold, textAlign = TextAlign.Center),
                    modifier = Modifier.fillMaxWidth(),
                )
            }
        }
    }
}

@Composable
private fun StyleSectionLabel(text: String) {
    val p = LocalRooftopPalette.current
    Text(
        text = text,
        color = p.t3,
        fontSize = 11.sp,
        fontWeight = FontWeight.SemiBold,
        letterSpacing = 0.6.sp,
    )
}

@Composable
private fun SwatchGrid(
    selectedHex: String,
    onPick: (String) -> Unit,
) {
    val p = LocalRooftopPalette.current
    Column(verticalArrangement = Arrangement.spacedBy(7.dp)) {
        RooftopChatStyleEngine.QUICK_COLORS.chunked(6).forEach { rowColors ->
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                rowColors.forEach { hex ->
                    val selected = selectedHex.equals(hex, ignoreCase = true)
                    Box(
                        modifier = Modifier
                            .weight(1f)
                            .height(38.dp)
                            .clip(RoundedCornerShape(8.dp))
                            .background(parseStyleHex(hex, p.accent))
                            .border(
                                width = if (selected) 2.dp else 1.dp,
                                color = if (selected) p.t1 else Color.White.copy(alpha = 0.14f),
                                shape = RoundedCornerShape(8.dp),
                            )
                            .clickable { onPick(hex) },
                        contentAlignment = Alignment.Center,
                    ) {
                        if (selected) {
                            Icon(Icons.Rounded.Check, contentDescription = null, tint = Color.White, modifier = Modifier.size(14.dp))
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun FormatToggleBtn(
    label: String,
    active: Boolean,
    fontWeight: FontWeight = FontWeight.SemiBold,
    fontStyle: FontStyle = FontStyle.Normal,
    modifier: Modifier = Modifier,
    onClick: () -> Unit,
) {
    val p = LocalRooftopPalette.current
    Surface(
        color = if (active) p.accent.copy(alpha = 0.22f) else p.s2,
        shape = RoundedCornerShape(10.dp),
        modifier = modifier
            .border(1.dp, if (active) p.accent else p.hairlineStrong, RoundedCornerShape(10.dp))
            .clickable(onClick = onClick),
    ) {
        Box(contentAlignment = Alignment.Center) {
            Text(
                text = label,
                color = if (active) p.t1 else p.t2,
                fontSize = 14.sp,
                fontWeight = fontWeight,
                fontStyle = fontStyle,
            )
        }
    }
}

@Composable
private fun StyleChip(
    label: String,
    active: Boolean,
    onClick: () -> Unit,
) {
    val p = LocalRooftopPalette.current
    Surface(
        color = if (active) p.accent.copy(alpha = 0.22f) else p.s2,
        shape = RoundedCornerShape(8.dp),
        modifier = Modifier
            .border(1.dp, if (active) p.accent else p.hairlineStrong, RoundedCornerShape(8.dp))
            .clickable(onClick = onClick),
    ) {
        Text(
            text = label,
            color = if (active) p.t1 else p.t2,
            fontSize = 12.sp,
            fontWeight = if (active) FontWeight.SemiBold else FontWeight.Medium,
            modifier = Modifier.padding(horizontal = 11.dp, vertical = 9.dp),
        )
    }
}
