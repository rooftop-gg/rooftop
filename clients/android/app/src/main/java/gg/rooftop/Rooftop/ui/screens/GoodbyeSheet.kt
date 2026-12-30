package gg.rooftop.Rooftop.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import gg.rooftop.Rooftop.core.model.GOODBYE_REASONS
import gg.rooftop.Rooftop.core.model.Goodbye
import gg.rooftop.Rooftop.core.model.GoodbyeAnswer
import gg.rooftop.Rooftop.ui.components.Kind
import gg.rooftop.Rooftop.ui.components.Sheet
import gg.rooftop.Rooftop.ui.components.SheetButton
import gg.rooftop.Rooftop.ui.components.SheetField
import gg.rooftop.Rooftop.ui.components.Trouble
import gg.rooftop.Rooftop.ui.i18n.GoodbyeWords
import gg.rooftop.Rooftop.ui.i18n.UiStrings
import gg.rooftop.Rooftop.ui.i18n.goodbyeWordsFor
import gg.rooftop.Rooftop.ui.i18n.signInWordsFor
import gg.rooftop.Rooftop.ui.theme.LocalRooftopPalette
import kotlinx.coroutines.delay

/** Whether an email will ask why. Nothing is said to someone who would get none anyway. */
internal fun goodbyeNote(asked: Goodbye, answer: GoodbyeAnswer, words: GoodbyeWords): String? = when {
    !asked.mail -> null
    answer.given -> words.noteNoMail
    else -> words.noteMail
}

/** Why the account was not deleted: signed in too long ago, or anything else. */
internal fun goodbyeRefusal(code: String?, strings: UiStrings): String =
    if (code == "stale" || code == "signed out") signInWordsFor(strings).signedOut else strings.errorGeneric

/** Deleting one's account: asked once more, and why, if the service asks. The answer never holds the deletion back. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun GoodbyeSheet(strings: UiStrings, onAsk: suspend () -> Goodbye?, onDelete: (GoodbyeAnswer, (Boolean, String?) -> Unit) -> Unit, onClose: () -> Unit) {
    val p = LocalRooftopPalette.current
    val words = goodbyeWordsFor(strings)
    var asked by remember { mutableStateOf<Goodbye?>(null) }
    var answer by remember { mutableStateOf(GoodbyeAnswer()) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(Unit) { asked = onAsk() }

    val end = remember { BringIntoViewRequester() }

    Sheet(strings.deleteAccountTitle, strings.close, onClose, titleLines = 4, locked = busy) {
        // The keyboard takes half of a small phone: the field stays in sight with all that follows it, down to the buttons.
        val keyboard = WindowInsets.ime.getBottom(LocalDensity.current)
        LaunchedEffect(keyboard, error) {
            if (keyboard == 0 && error == null) return@LaunchedEffect
            // Once the keyboard is up: while it rises, the field alone is followed, and would have the last word.
            delay(150)
            end.bringIntoView()
        }
        Text(strings.deleteAccountBody, color = p.t2, fontSize = 14.sp, lineHeight = 20.sp)
        if (asked != null) {
            FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), itemVerticalAlignment = Alignment.CenterVertically) {
                Text(words.why, color = p.t1, fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
                Text(words.optional, color = p.t3, fontSize = 13.sp)
            }
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                GOODBYE_REASONS.forEach { code -> ReasonChip(words.reason(code), code in answer.reasons) { answer = answer.toggled(code) } }
            }
        }
        Column(Modifier.bringIntoViewRequester(end), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            asked?.let {
                SheetField(
                    answer.why, words.placeholder, { text -> answer = answer.written(text) },
                    modifier = Modifier.fillMaxWidth(),
                    lines = 3,
                    keyboard = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
                )
                goodbyeNote(it, answer, words)?.let { note ->
                    Text(note, color = p.t3, fontSize = 13.sp, modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite })
                }
            }
            error?.let { Trouble(it) }
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                SheetButton(strings.deleteAccountConfirm, kind = Kind.DANGER, modifier = Modifier.fillMaxWidth(), busy = busy) {
                    busy = true
                    error = null
                    onDelete(answer) { done, why ->
                        busy = false
                        if (done) onClose() else error = goodbyeRefusal(why, strings)
                    }
                }
                SheetButton(strings.cancel, modifier = Modifier.fillMaxWidth(), enabled = !busy, onClick = onClose)
            }
        }
    }
}

@Composable
private fun ReasonChip(label: String, on: Boolean, onToggle: () -> Unit) {
    val p = LocalRooftopPalette.current
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier.clip(CircleShape).background(if (on) Color.Transparent else p.s2).border(1.dp, if (on) p.accent else p.hairlineStrong, CircleShape)
            .toggleable(on, role = Role.Checkbox) { onToggle() }.heightIn(min = 44.dp).padding(horizontal = 14.dp, vertical = 6.dp),
    ) {
        Text(label, color = if (on) p.t1 else p.t2, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
    }
}
