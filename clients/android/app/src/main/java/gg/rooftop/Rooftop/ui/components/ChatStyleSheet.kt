package gg.rooftop.Rooftop.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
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
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.Lock
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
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
 * Mobile-first Chat Style customizer bottom sheet mirroring `shared/text-style-contract.json::mobileFirstSections`:
 * preview -> presets -> color -> formats -> effects -> color2 -> font -> frame -> readerView.
 * Uses the exact same `RooftopMessageText` base component as chat rows for zero-drift WYSIWYG preview.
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
    val curMode = ChatColorMode.fromWire(curStyle?.mode)
    val curFont = ChatFont.fromWire(curStyle?.font)
    val curFrame = ChatFrame.fromWire(curStyle?.frame)
    val isExpressive = RooftopChatStyleEngine.hasExpressiveStyle(curStyle)

    fun patchStyle(mutate: (ChatStyle) -> ChatStyle) {
        val next = RooftopChatStyleEngine.cleanChatStyle(mutate(curStyle ?: ChatStyle()))
        onUpdateStyle(null, next, next == null)
    }

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState,
        containerColor = p.s1,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 16.dp)
                .padding(bottom = 28.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            // Header + Reset
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = if (isFrench) "Style d'écriture" else "Writing style",
                    color = p.t1,
                    fontWeight = FontWeight.Bold,
                    fontSize = 17.sp,
                )
                if (isExpressive) {
                    Text(
                        text = if (isFrench) "Réinitialiser" else "Reset",
                        color = p.accentSoft,
                        fontWeight = FontWeight.SemiBold,
                        fontSize = 13.sp,
                        modifier = Modifier
                            .clip(RoundedCornerShape(8.dp))
                            .clickable { onUpdateStyle(null, null, true) }
                            .padding(horizontal = 8.dp, vertical = 4.dp),
                    )
                }
            }

            // 1) Live WYSIWYG preview using the canonical RooftopMessageText component
            val previewText = sampleDraft.trim().take(120).ifEmpty {
                if (isFrench) "On tient la ligne ! *regarde* (( hrp ))" else "Hold the line! *looks* (( ooc ))"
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

            // 2) 1-click Quick Presets (all 9 presets, reward lock aware)
            StyleSectionLabel(if (isFrench) "STYLES RAPIDES" else "QUICK STYLES")
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                RooftopChatStyleEngine.STYLE_PRESETS.filter { preset ->
                    when (preset.rewardGame) {
                        "out-4-blood" -> hasO4bReward || hasO4bCrate
                        "werewolf" -> hasWerewolfReward || hasWerewolfCrate
                        else -> true
                    }
                }.forEach { preset ->
                    val locked = (preset.rewardGame == "out-4-blood" && !hasO4bReward) ||
                        (preset.rewardGame == "werewolf" && !hasWerewolfReward)
                    val presetClean = RooftopChatStyleEngine.cleanChatStyle(preset.style)
                    val sameStyle = curStyle == presetClean
                    val sameColor = preset.color == null || curColor.equals(preset.color, ignoreCase = true)
                    val active = !locked && sameStyle && sameColor
                    Surface(
                        color = if (active) p.accent.copy(alpha = 0.22f) else p.s2,
                        shape = RoundedCornerShape(999.dp),
                        modifier = Modifier
                            .border(
                                width = if (active) 1.5.dp else 1.dp,
                                color = if (active) p.accent else p.hairlineStrong,
                                shape = RoundedCornerShape(999.dp),
                            )
                            .clickable {
                                if (locked) {
                                    val gameName = if (preset.rewardGame == "werewolf") "Werewolf" else "Out 4 Blood"
                                    val msg = if (isFrench) "Ouvre ton coffre $gameName dans Inventaire & Loots pour activer ce style."
                                        else "Open your $gameName crate in Loot & Inventory to equip this style."
                                    onNotice(msg)
                                } else {
                                    onUpdateStyle(preset.color, presetClean, presetClean == null)
                                }
                            },
                    ) {
                        Row(
                            modifier = Modifier.padding(horizontal = 12.dp, vertical = 7.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            if (locked) {
                                Icon(Icons.Rounded.Lock, contentDescription = null, tint = p.t3, modifier = Modifier.size(12.dp))
                            } else {
                                Box(
                                    modifier = Modifier
                                        .size(8.dp)
                                        .clip(CircleShape)
                                        .background(parseStyleHex(preset.color ?: curColor, p.accent)),
                                )
                            }
                            Text(
                                text = if (isFrench) preset.fr else preset.en,
                                color = if (locked) p.t3 else if (active) p.t1 else p.t2,
                                fontSize = 12.sp,
                                fontWeight = if (active) FontWeight.SemiBold else FontWeight.Medium,
                            )
                        }
                    }
                }
            }

            // 3) Main Color (12 canonical swatches)
            StyleSectionLabel(if (isFrench) "COULEUR PRINCIPALE" else "MAIN COLOR")
            SwatchGrid(
                selectedHex = curColor,
                onPick = { hex -> onUpdateStyle(hex, null, false) },
            )

            // 4) Formats (B / I / U / S)
            StyleSectionLabel(if (isFrench) "FORMAT" else "FORMAT")
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                FormatToggleBtn(
                    label = if (isFrench) "G" else "B",
                    active = curStyle?.bold == true,
                    fontWeight = FontWeight.ExtraBold,
                    modifier = Modifier.weight(1f),
                    onClick = { patchStyle { it.copy(bold = if (it.bold == true) null else true) } },
                )
                FormatToggleBtn(
                    label = "I",
                    active = curStyle?.italic == true,
                    fontStyle = FontStyle.Italic,
                    modifier = Modifier.weight(1f),
                    onClick = { patchStyle { it.copy(italic = if (it.italic == true) null else true) } },
                )
                FormatToggleBtn(
                    label = if (isFrench) "S" else "U",
                    active = curStyle?.underline == true,
                    textDecoration = TextDecoration.Underline,
                    modifier = Modifier.weight(1f),
                    onClick = { patchStyle { it.copy(underline = if (it.underline == true) null else true) } },
                )
                FormatToggleBtn(
                    label = if (isFrench) "B" else "S",
                    active = curStyle?.strike == true,
                    textDecoration = TextDecoration.LineThrough,
                    modifier = Modifier.weight(1f),
                    onClick = { patchStyle { it.copy(strike = if (it.strike == true) null else true) } },
                )
            }

            // 5) Color Modes (6 modes)
            StyleSectionLabel(if (isFrench) "EFFET SUR LE TEXTE" else "TEXT EFFECT")
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                ChatColorMode.entries.forEach { mode ->
                    val active = curMode == mode
                    StyleChip(
                        label = if (isFrench) mode.fr else mode.en,
                        active = active,
                        onClick = {
                            patchStyle { st ->
                                val nextColor2 = if (mode.needsColor2 && st.color2 == null) {
                                    RooftopChatStyleEngine.defaultSecondaryColor(curColor)
                                } else {
                                    st.color2
                                }
                                st.copy(
                                    mode = if (mode == ChatColorMode.PLAIN) null else mode.id,
                                    color2 = nextColor2,
                                )
                            }
                        },
                    )
                }
            }

            // 6) Secondary Color (conditional when mode needs color2)
            if (curMode.needsColor2) {
                StyleSectionLabel(if (isFrench) "COULEUR 2" else "SECOND COLOR")
                val curC2 = RooftopChatStyleEngine.cleanHex(curStyle?.color2)
                    ?: RooftopChatStyleEngine.defaultSecondaryColor(curColor)
                SwatchGrid(
                    selectedHex = curC2,
                    onPick = { hex -> patchStyle { it.copy(color2 = hex) } },
                )
            }

            // 7) Fonts (5 fonts, each previewed in its own family)
            StyleSectionLabel(if (isFrench) "POLICE" else "FONT")
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                ChatFont.entries.forEach { font ->
                    val active = curFont == font
                    Surface(
                        color = if (active) p.accent.copy(alpha = 0.22f) else p.s2,
                        shape = RoundedCornerShape(8.dp),
                        modifier = Modifier
                            .border(1.dp, if (active) p.accent else p.hairlineStrong, RoundedCornerShape(8.dp))
                            .clickable {
                                patchStyle { it.copy(font = if (font == ChatFont.MODERN) null else font.id) }
                            },
                    ) {
                        Text(
                            text = if (isFrench) font.fr else font.en,
                            color = if (active) p.t1 else p.t2,
                            fontFamily = chatFontFamily(font),
                            fontSize = 13.sp,
                            fontWeight = if (active) FontWeight.SemiBold else FontWeight.Normal,
                            modifier = Modifier.padding(horizontal = 11.dp, vertical = 7.dp),
                        )
                    }
                }
            }

            // 8) Inline Frames (7 frames)
            StyleSectionLabel(if (isFrench) "DÉCORATION INLINE" else "INLINE DECORATION")
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                ChatFrame.entries.forEach { frame ->
                    StyleChip(
                        label = if (isFrench) frame.fr else frame.en,
                        active = curFrame == frame,
                        onClick = {
                            patchStyle { it.copy(frame = if (frame == ChatFrame.NONE) null else frame.id) }
                        },
                    )
                }
            }

            HorizontalDivider(color = p.hairline)

            // 9) Reader Comfort View (Full / Subtle / Sober)
            StyleSectionLabel(if (isFrench) "STYLES DES AUTRES (LECTURE SEULE)" else "OTHERS' STYLES (YOUR VIEW)")
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                ChatStyleView.entries.forEach { view ->
                    val active = readerView == view
                    Surface(
                        color = if (active) p.accent.copy(alpha = 0.22f) else p.s2,
                        shape = RoundedCornerShape(10.dp),
                        modifier = Modifier
                            .weight(1f)
                            .border(1.dp, if (active) p.accent else Color.Transparent, RoundedCornerShape(10.dp))
                            .clickable { onSetReaderView(view) },
                    ) {
                        Box(
                            modifier = Modifier.padding(vertical = 8.dp),
                            contentAlignment = Alignment.Center,
                        ) {
                            Text(
                                text = if (isFrench) view.fr else view.en,
                                color = if (active) p.t1 else p.t3,
                                fontSize = 12.sp,
                                fontWeight = if (active) FontWeight.Bold else FontWeight.Medium,
                            )
                        }
                    }
                }
            }
            Text(
                text = if (isFrench) "Sobre masque les couleurs, polices et cadres des autres." else "Sober hides others' colors, fonts, and frames.",
                color = p.t3,
                fontSize = 11.sp,
            )
            Spacer(Modifier.height(4.dp))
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
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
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
                            .height(28.dp)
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
    textDecoration: TextDecoration = TextDecoration.None,
    modifier: Modifier = Modifier,
    onClick: () -> Unit,
) {
    val p = LocalRooftopPalette.current
    Surface(
        color = if (active) p.accent.copy(alpha = 0.22f) else p.s2,
        shape = RoundedCornerShape(8.dp),
        modifier = modifier
            .border(1.dp, if (active) p.accent else p.hairlineStrong, RoundedCornerShape(8.dp))
            .clickable(onClick = onClick),
    ) {
        Box(modifier = Modifier.padding(vertical = 8.dp), contentAlignment = Alignment.Center) {
            Text(
                text = label,
                color = if (active) p.t1 else p.t2,
                fontSize = 14.sp,
                fontWeight = fontWeight,
                fontStyle = fontStyle,
                textDecoration = textDecoration,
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
            modifier = Modifier.padding(horizontal = 11.dp, vertical = 7.dp),
        )
    }
}
