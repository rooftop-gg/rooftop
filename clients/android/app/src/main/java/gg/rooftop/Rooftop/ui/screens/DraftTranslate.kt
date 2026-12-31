package gg.rooftop.Rooftop.ui.screens

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Language
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import gg.rooftop.Rooftop.core.model.TranslateLang
import gg.rooftop.Rooftop.core.model.searchTranslateLangs
import gg.rooftop.Rooftop.core.model.translateLangOf
import gg.rooftop.Rooftop.ui.RooftopUiState
import gg.rooftop.Rooftop.ui.RooftopViewModel
import gg.rooftop.Rooftop.ui.i18n.UiStrings
import gg.rooftop.Rooftop.ui.i18n.dmWordsFor
import gg.rooftop.Rooftop.ui.theme.LocalRooftopPalette

/** What the composer needs to translate an answer before it is sent; null when the translation is off. */
class DraftTranslation(
    /** The language of the answers in this conversation, null while none is chosen. */
    val lang: String?,
    val recent: List<String>,
    val busy: Boolean,
    /** Whether the words stay here, being encrypted; says so. Each is given whether they come from an encrypted message. */
    val isSealed: (Boolean) -> Boolean,
    val onPick: (String?, Boolean) -> Unit,
    val onTranslate: (Boolean) -> Unit,
)

internal fun draftTranslationOf(ui: RooftopUiState, conversation: String, viewModel: RooftopViewModel): DraftTranslation? =
    if (!ui.translateOn) null else DraftTranslation(
        lang = ui.draftTranslateLangs[conversation],
        recent = ui.recentTranslateLangs,
        busy = ui.draftTranslating == conversation,
        isSealed = { viewModel.draftIsSealed(conversation, it) },
        onPick = { code, sealed -> viewModel.pickDraftLang(conversation, code, sealed) },
        onTranslate = { viewModel.translateDraft(conversation, it) },
    )

/** Translates what is written, or asks for the language first. Held down, it always asks. Nothing is sent to the conversation. */
@OptIn(ExperimentalFoundationApi::class)
@Composable
fun DraftTranslateButton(draft: DraftTranslation, written: String, sealed: Boolean, strings: UiStrings, onOpen: () -> Unit) {
    val p = LocalRooftopPalette.current
    val w = dmWordsFor(strings)
    var picking by remember { mutableStateOf(false) }
    val chosen = translateLangOf(draft.lang)
    val name = chosen?.let { "${w.replyTo} ${it.native}" } ?: w.translateReply
    val ask = {
        if (!draft.isSealed(sealed)) {
            onOpen()
            picking = true
        }
    }
    Box(
        modifier = Modifier
            .size(width = 30.dp, height = 32.dp)
            .clip(RoundedCornerShape(8.dp))
            .background(if (chosen != null) p.accent.copy(alpha = 0.18f) else androidx.compose.ui.graphics.Color.Transparent)
            .combinedClickable(
                role = Role.Button,
                onLongClickLabel = w.replyTo,
                onLongClick = ask,
                onClick = { if (chosen != null && written.isNotBlank()) draft.onTranslate(sealed) else ask() },
            )
            .semantics { contentDescription = name },
        contentAlignment = Alignment.Center,
    ) {
        when {
            draft.busy -> CircularProgressIndicator(color = p.accentSoft, strokeWidth = 2.dp, modifier = Modifier.size(16.dp))
            chosen != null -> Text(chosen.code.uppercase(), color = p.accentSoft, fontWeight = FontWeight.Bold, fontSize = 12.sp, maxLines = 1)
            else -> Icon(Icons.Rounded.Language, contentDescription = null, tint = p.t2, modifier = Modifier.size(20.dp))
        }
    }
    if (picking) DraftLangSheet(draft, sealed, strings, onClose = { picking = false })
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun DraftLangSheet(draft: DraftTranslation, sealed: Boolean, strings: UiStrings, onClose: () -> Unit) {
    val p = LocalRooftopPalette.current
    val w = dmWordsFor(strings)
    var asked by remember { mutableStateOf("") }
    val found = remember(asked) { searchTranslateLangs(asked) }
    val recent = remember(draft.recent) { draft.recent.mapNotNull(::translateLangOf) }
    fun pick(lang: TranslateLang?) {
        onClose()
        draft.onPick(lang?.code, sealed)
    }
    ModalBottomSheet(onDismissRequest = onClose, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true), containerColor = p.s1) {
        Column(modifier = Modifier.fillMaxWidth().imePadding().navigationBarsPadding()) {
            Row(modifier = Modifier.fillMaxWidth().padding(horizontal = 20.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(w.replyTo, color = p.t1, fontSize = 17.sp, fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f))
                if (draft.lang != null) TextButton(onClick = { pick(null) }) { Text(w.clear, color = p.accentSoft) }
            }
            OutlinedTextField(
                value = asked,
                onValueChange = { asked = it },
                placeholder = { Text(w.search) },
                leadingIcon = { Icon(Icons.Rounded.Search, contentDescription = null, tint = p.t3) },
                singleLine = true,
                shape = RoundedCornerShape(12.dp),
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp),
            )
            LazyColumn(contentPadding = PaddingValues(start = 16.dp, end = 16.dp, bottom = 20.dp)) {
                if (asked.isBlank() && recent.isNotEmpty()) {
                    item(key = "recent") {
                        Heading(w.recent)
                        LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            items(recent, key = { it.code }) { one ->
                                Surface(onClick = { pick(one) }, color = p.s2, shape = RoundedCornerShape(999.dp)) {
                                    Text(one.native, color = p.t1, fontSize = 14.sp, modifier = Modifier.padding(horizontal = 14.dp, vertical = 8.dp))
                                }
                            }
                        }
                    }
                    item(key = "all") { Heading(w.allLanguages) }
                }
                items(found, key = { "lang:${it.code}" }) { one -> LanguageLine(one.native, one.code == draft.lang) { pick(one) } }
                if (found.isEmpty()) item(key = "none") { Text(w.noLanguage, color = p.t3, fontSize = 14.sp, modifier = Modifier.padding(14.dp)) }
            }
        }
    }
}

@Composable
private fun Heading(words: String) {
    Text(words, color = LocalRooftopPalette.current.t3, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(start = 4.dp, top = 10.dp, bottom = 6.dp))
}
