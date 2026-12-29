package gg.rooftop.Rooftop.ui.screens

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.KeyboardArrowRight
import androidx.compose.material.icons.rounded.BrightnessAuto
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.Language
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material.icons.rounded.Translate
import androidx.compose.material3.Icon
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil.compose.AsyncImage
import coil.request.ImageRequest
import gg.rooftop.Rooftop.core.model.AMBIANCE_IDS
import gg.rooftop.Rooftop.core.model.UserProfile
import gg.rooftop.Rooftop.core.model.searchTranslateLangs
import gg.rooftop.Rooftop.core.model.translateLangOf
import gg.rooftop.Rooftop.core.model.translateTargetOf
import gg.rooftop.Rooftop.core.text.ChatStyle
import gg.rooftop.Rooftop.core.text.ChatStyleView
import gg.rooftop.Rooftop.core.text.RooftopChatStyleEngine
import gg.rooftop.Rooftop.ui.RooftopUiState
import gg.rooftop.Rooftop.ui.assets.RooftopAssets
import gg.rooftop.Rooftop.ui.components.ChatStyleSheet
import gg.rooftop.Rooftop.ui.components.PageHeader
import gg.rooftop.Rooftop.ui.components.styleRewards
import gg.rooftop.Rooftop.ui.i18n.APP_LANGUAGES
import gg.rooftop.Rooftop.ui.i18n.LangChoice
import gg.rooftop.Rooftop.ui.i18n.LookWords
import gg.rooftop.Rooftop.ui.i18n.UiStrings
import gg.rooftop.Rooftop.ui.i18n.lookWordsFor
import gg.rooftop.Rooftop.ui.theme.ALL_PALETTES
import gg.rooftop.Rooftop.ui.theme.LocalRooftopPalette

/** The two lists of languages: a page over the page. */
private enum class LangList { APP, CHAT }

/**
 * How the app looks and in which languages, on one page: the same parts, in the same order, as on the web
 * (`src/app/settings/look.ts`), the desktop (`native/src/ui/settings/appearance`) and the iPhone (`AppearanceSettingsView.swift`).
 */
@Composable
fun LookScreen(
    ui: RooftopUiState,
    strings: UiStrings,
    activeProfile: UserProfile,
    onBack: () -> Unit,
    onSetPalette: (String) -> Unit,
    onSetAmbiance: (String) -> Unit,
    onSetFontScale: (Float) -> Unit,
    onUpdateChatStyle: (String?, ChatStyle?, Boolean) -> Unit,
    onSetChatStyleView: (ChatStyleView) -> Unit,
    onSetLanguage: (String) -> Unit,
    onSetTranslateOn: (Boolean) -> Unit,
    onSetTranslateLang: (String?) -> Unit,
    onNotice: (String) -> Unit,
) {
    val p = LocalRooftopPalette.current
    val words = lookWordsFor(strings)
    val isFrench = ui.language.startsWith("fr")
    var picking by rememberSaveable { mutableStateOf<LangList?>(null) }
    var styling by remember { mutableStateOf(false) }
    val scroll = rememberScrollState()
    BackHandler(enabled = picking != null) { picking = null }

    when (picking) {
        LangList.APP -> LanguagePage(
            title = words.appLanguage,
            strings = strings,
            words = words,
            languages = { APP_LANGUAGES },
            chosen = ui.language,
            onPick = { code -> picking = null; code?.let(onSetLanguage) },
            onBack = { picking = null },
        )
        LangList.CHAT -> LanguagePage(
            title = strings.translatorLang,
            strings = strings,
            words = words,
            languages = { asked -> searchTranslateLangs(asked).map { LangChoice(it.code, it.native) } },
            chosen = ui.translateLang,
            automatic = words.automaticAbout(translateLangOf(translateTargetOf(null, ui.language))?.native.orEmpty()),
            recent = ui.recentTranslateLangs.mapNotNull { code -> translateLangOf(code)?.let { LangChoice(it.code, it.native) } },
            search = true,
            onPick = { code -> picking = null; onSetTranslateLang(code) },
            onBack = { picking = null },
        )
        null -> Column(modifier = Modifier.fillMaxSize().background(p.s0).statusBarsPadding().navigationBarsPadding()) {
            PageHeader(words.title, strings.back, onBack)
            Column(modifier = Modifier.fillMaxSize().verticalScroll(scroll).padding(horizontal = 16.dp, vertical = 6.dp)) {
                Part(strings.appearance) {
                    Named(words.theme) { Themes(ui, strings, onSetPalette) }
                    Rule()
                    Named(strings.parity.ambiance) { Ambiances(ui, strings, onSetAmbiance) }
                    Rule()
                    Named(strings.textSize) {
                        Choices(
                            listOf(0.85f to "85%", 1.0f to "100%", 1.15f to "115%", 1.30f to "130%"),
                            isOn = { kotlin.math.abs(ui.fontScale - it) < 0.03f },
                            onPick = onSetFontScale,
                        )
                    }
                }

                Part(words.messageStyle) {
                    val about = if (RooftopChatStyleEngine.hasExpressiveStyle(activeProfile.style)) words.customActive else words.customizeAbout
                    Row(
                        modifier = Modifier.fillMaxWidth().clickable { styling = true }.padding(horizontal = 14.dp, vertical = 12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(words.customize, color = p.t1, fontSize = 15.sp, fontWeight = FontWeight.Medium)
                            Text(about, color = p.t3, fontSize = 12.sp)
                        }
                        Icon(Icons.AutoMirrored.Rounded.KeyboardArrowRight, contentDescription = null, tint = p.t3, modifier = Modifier.size(18.dp))
                    }
                    Rule()
                    Named(words.othersStyles) {
                        Choices(ChatStyleView.entries.map { it to if (isFrench) it.fr else it.en }, isOn = { it == ui.chatStyleView }, onPick = onSetChatStyleView)
                    }
                }

                Part(words.languages) {
                    SettingsRow(
                        icon = Icons.Rounded.Language,
                        title = words.appLanguage,
                        trailingText = APP_LANGUAGES.firstOrNull { it.code == ui.language }?.label ?: ui.language,
                        onClick = { picking = LangList.APP },
                    )
                    Rule()
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .toggleable(value = ui.translateOn, role = Role.Switch, onValueChange = onSetTranslateOn)
                            .padding(horizontal = 14.dp, vertical = 10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(14.dp),
                    ) {
                        Icon(Icons.Rounded.Translate, contentDescription = null, tint = p.t2, modifier = Modifier.size(22.dp))
                        Column(modifier = Modifier.weight(1f)) {
                            Text(words.chatTranslation, color = p.t1, fontSize = 15.sp, fontWeight = FontWeight.Medium)
                            Text(words.chatTranslationAbout, color = p.t3, fontSize = 12.sp)
                        }
                        Switch(checked = ui.translateOn, onCheckedChange = null)
                    }
                    if (ui.translateOn) {
                        Rule()
                        SettingsRow(
                            icon = Icons.Rounded.Translate,
                            title = strings.translatorLang,
                            trailingText = translateLangOf(ui.translateLang)?.native ?: words.automatic,
                            onClick = { picking = LangList.CHAT },
                        )
                    }
                }
                Spacer(Modifier.height(24.dp))
            }
        }
    }

    if (styling) {
        val rewards = styleRewards(ui)
        ChatStyleSheet(
            profile = activeProfile,
            readerView = ui.chatStyleView,
            hasO4bReward = rewards.o4b,
            hasWerewolfReward = rewards.werewolf,
            hasO4bCrate = rewards.o4bCrate,
            hasWerewolfCrate = rewards.werewolfCrate,
            sampleDraft = "",
            isFrench = isFrench,
            onDismiss = { styling = false },
            onUpdateStyle = onUpdateChatStyle,
            onSetReaderView = onSetChatStyleView,
            onNotice = onNotice,
        )
    }
}

/** A setting with its name above it. */
@Composable
private fun Named(name: String, content: @Composable () -> Unit) {
    Column(modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Text(name, color = LocalRooftopPalette.current.t1, fontWeight = FontWeight.Medium, fontSize = 15.sp)
        content()
    }
}

/** A few choices side by side, one of them on. */
@Composable
private fun <T> Choices(all: List<Pair<T, String>>, isOn: (T) -> Boolean, onPick: (T) -> Unit) {
    val p = LocalRooftopPalette.current
    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        all.forEach { (one, label) ->
            val on = isOn(one)
            Surface(
                color = if (on) p.accent.copy(alpha = 0.22f) else p.s2,
                shape = RoundedCornerShape(10.dp),
                modifier = Modifier
                    .weight(1f)
                    .border(1.dp, if (on) p.accent else Color.Transparent, RoundedCornerShape(10.dp))
                    .selectable(selected = on, role = Role.RadioButton) { onPick(one) },
            ) {
                Text(
                    text = label,
                    color = if (on) p.t1 else p.t3,
                    fontSize = 12.sp,
                    fontWeight = if (on) FontWeight.Bold else FontWeight.Medium,
                    textAlign = TextAlign.Center,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.padding(vertical = 8.dp),
                )
            }
        }
    }
}

/** A picture to choose, its name under it. */
@Composable
private fun Swatch(name: String, on: Boolean, onPick: () -> Unit, picture: @Composable () -> Unit) {
    val p = LocalRooftopPalette.current
    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(4.dp),
        modifier = Modifier.selectable(selected = on, role = Role.RadioButton, onClick = onPick),
    ) {
        picture()
        Text(
            text = name,
            color = if (on) p.t1 else p.t3,
            fontSize = 11.sp,
            fontWeight = if (on) FontWeight.Bold else FontWeight.Normal,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

@Composable
private fun Themes(ui: RooftopUiState, strings: UiStrings, onSetPalette: (String) -> Unit) {
    val p = LocalRooftopPalette.current
    LazyRow(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        item(key = "system") {
            val on = ui.paletteId == "system"
            Swatch(strings.systemTheme, on, { onSetPalette("system") }) {
                Box(
                    modifier = Modifier.size(44.dp).clip(CircleShape).background(p.s2)
                        .border(if (on) 2.5.dp else 1.dp, if (on) p.accent else p.hairlineStrong, CircleShape),
                    contentAlignment = Alignment.Center,
                ) { Icon(Icons.Rounded.BrightnessAuto, contentDescription = null, tint = p.accentSoft, modifier = Modifier.size(20.dp)) }
            }
        }
        items(ALL_PALETTES, key = { it.id }) { pal ->
            val on = ui.paletteId == pal.id
            Swatch(pal.labelEn.substringBefore(' '), on, { onSetPalette(pal.id) }) {
                Box(
                    modifier = Modifier.size(44.dp).clip(CircleShape).background(pal.s0)
                        .border(if (on) 2.5.dp else 1.dp, if (on) pal.accent else p.hairlineStrong, CircleShape),
                    contentAlignment = Alignment.Center,
                ) { Box(modifier = Modifier.size(16.dp).clip(CircleShape).background(pal.accent)) }
            }
        }
    }
}

@Composable
private fun Ambiances(ui: RooftopUiState, strings: UiStrings, onSetAmbiance: (String) -> Unit) {
    val p = LocalRooftopPalette.current
    LazyRow(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        items(AMBIANCE_IDS, key = { it }) { id ->
            val on = ui.ambianceId == id
            val name = when (id) {
                "nuit" -> strings.parity.ambianceNight
                "crepuscule" -> strings.parity.ambianceDusk
                "pluie" -> strings.parity.ambianceRain
                "matin" -> strings.parity.ambianceMorning
                else -> strings.parity.ambianceNone
            }
            Swatch(name, on, { onSetAmbiance(id) }) {
                Box(
                    modifier = Modifier.size(width = 64.dp, height = 42.dp).clip(RoundedCornerShape(10.dp)).background(p.s2)
                        .border(if (on) 2.dp else 1.dp, if (on) p.accent else p.hairlineStrong, RoundedCornerShape(10.dp)),
                ) {
                    if (id != "none") {
                        AsyncImage(
                            model = ImageRequest.Builder(LocalContext.current).data(RooftopAssets.ambianceUri(id)).build(),
                            contentDescription = null,
                            contentScale = ContentScale.Crop,
                            modifier = Modifier.fillMaxSize(),
                        )
                    }
                }
            }
        }
    }
}

/** One language among [languages]: the app's, or the one the chat is translated into ([automatic] is then the first line). */
@Composable
private fun LanguagePage(
    title: String,
    strings: UiStrings,
    words: LookWords,
    languages: (String) -> List<LangChoice>,
    chosen: String?,
    automatic: String? = null,
    recent: List<LangChoice> = emptyList(),
    search: Boolean = false,
    onPick: (String?) -> Unit,
    onBack: () -> Unit,
) {
    val p = LocalRooftopPalette.current
    var asked by rememberSaveable { mutableStateOf("") }
    val found = remember(asked, languages) { languages(asked) }
    Column(modifier = Modifier.fillMaxSize().background(p.s0).statusBarsPadding().navigationBarsPadding().imePadding()) {
        PageHeader(title, strings.back, onBack)
        if (search) {
            OutlinedTextField(
                value = asked,
                onValueChange = { asked = it },
                placeholder = { Text(strings.searchLanguage) },
                leadingIcon = { Icon(Icons.Rounded.Search, contentDescription = null, tint = p.t3) },
                singleLine = true,
                shape = RoundedCornerShape(12.dp),
                modifier = Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 12.dp),
            )
        }
        LazyColumn(modifier = Modifier.fillMaxSize(), contentPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp)) {
            if (asked.isBlank() && recent.isNotEmpty()) {
                item(key = "recent") {
                    Text(words.recent, color = p.t3, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(start = 4.dp, top = 6.dp, bottom = 6.dp))
                    LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.padding(bottom = 10.dp)) {
                        items(recent, key = { it.code }) { one ->
                            Surface(
                                color = p.s2,
                                shape = RoundedCornerShape(999.dp),
                                modifier = Modifier.clip(RoundedCornerShape(999.dp)).clickable { onPick(one.code) },
                            ) { Text(one.label, color = p.t1, fontSize = 14.sp, modifier = Modifier.padding(horizontal = 14.dp, vertical = 8.dp)) }
                        }
                    }
                }
            }
            if (asked.isBlank() && automatic != null) {
                item(key = "automatic") { LanguageLine(words.automatic, chosen == null, automatic) { onPick(null) } }
            }
            items(found, key = { "lang:${it.code}" }) { one -> LanguageLine(one.label, one.code == chosen) { onPick(one.code) } }
            if (found.isEmpty()) {
                item(key = "none") { Text(words.noLanguage, color = p.t3, fontSize = 14.sp, modifier = Modifier.padding(14.dp)) }
            }
        }
    }
}

@Composable
internal fun LanguageLine(name: String, on: Boolean, about: String? = null, onPick: () -> Unit) {
    val p = LocalRooftopPalette.current
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(10.dp))
            .selectable(selected = on, role = Role.RadioButton, onClick = onPick)
            .padding(horizontal = 14.dp, vertical = 13.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(modifier = Modifier.weight(1f)) {
            Text(name, color = p.t1, fontSize = 15.sp, fontWeight = if (on) FontWeight.Bold else FontWeight.Medium)
            if (about != null) Text(about, color = p.t3, fontSize = 12.sp)
        }
        if (on) Icon(Icons.Rounded.Check, contentDescription = null, tint = p.accentSoft, modifier = Modifier.size(20.dp))
    }
}
