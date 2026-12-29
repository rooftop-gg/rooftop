package gg.rooftop.Rooftop.ui.components

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LocalTextStyle
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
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
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import gg.rooftop.Rooftop.ui.LineEdit
import gg.rooftop.Rooftop.ui.theme.LocalRooftopPalette

/** A button inside a card: filled when it is the one that goes ahead. */
@Composable
internal fun CardButton(
    label: String,
    modifier: Modifier = Modifier,
    icon: ImageVector? = null,
    main: Boolean = false,
    enabled: Boolean = true,
    busy: Boolean = false,
    onClick: () -> Unit,
) {
    val p = LocalRooftopPalette.current
    Button(
        onClick = { if (!busy) onClick() },
        enabled = enabled,
        colors = ButtonDefaults.buttonColors(containerColor = if (main) p.accent else p.s2, contentColor = if (main) p.accentInk else p.t1),
        border = if (main) null else BorderStroke(1.dp, p.hairline),
        contentPadding = PaddingValues(horizontal = 14.dp),
        modifier = modifier,
    ) {
        if (busy) {
            CircularProgressIndicator(color = p.accentInk, strokeWidth = 2.dp, modifier = Modifier.size(14.dp))
            Spacer(Modifier.width(8.dp))
        } else if (icon != null) {
            Icon(icon, contentDescription = null, modifier = Modifier.size(16.dp))
            Spacer(Modifier.width(8.dp))
        }
        Text(label, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, maxLines = 1)
    }
}

/** A few words to tap. Small to the eye: Compose widens the place that answers the finger to 48 dp by itself. */
@Composable
internal fun CardLink(label: String, onClick: () -> Unit) {
    Text(
        label,
        color = LocalRooftopPalette.current.accentSoft,
        fontSize = 13.sp,
        fontWeight = FontWeight.SemiBold,
        modifier = Modifier.clip(RoundedCornerShape(6.dp)).clickable(role = Role.Button, onClick = onClick).padding(horizontal = 4.dp, vertical = 6.dp),
    )
}

/** Why it did not go through; read aloud when it appears. */
@Composable
internal fun Trouble(text: String) {
    Text(text, color = LocalRooftopPalette.current.redHi, fontSize = 12.sp, modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite })
}

/**
 * A line written where it is read: its field, « OK » and a cross once something is being written, then the rule or the
 * reason it was refused.
 */
@Composable
internal fun LineField(
    edit: LineEdit,
    shown: String,
    label: String,
    max: Int,
    cancel: String,
    modifier: Modifier = Modifier,
    hint: String? = null,
    placeholder: String? = null,
    keyboard: KeyboardOptions = KeyboardOptions.Default,
    focused: Boolean = false,
    canSend: Boolean = true,
    onEdit: (LineEdit) -> Unit,
    onSend: () -> Unit,
) {
    val p = LocalRooftopPalette.current
    val text = if (edit.open) edit.text else shown
    var typed by remember { mutableStateOf(TextFieldValue(text, TextRange(text.length))) }
    // Changed from outside the field: its cursor goes to the end.
    val value = if (typed.text == text) typed else TextFieldValue(text, TextRange(text.length))
    val focus = remember { FocusRequester() }
    if (focused) LaunchedEffect(Unit) { focus.requestFocus() }

    Column(modifier = modifier) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            OutlinedTextField(
                value = value,
                onValueChange = { raw ->
                    val next = edit.typed(raw.text, max)
                    typed = if (next.text == raw.text) raw else TextFieldValue(next.text, TextRange(next.text.length))
                    // Moving the cursor is not writing.
                    if (next.text != text) onEdit(next)
                },
                readOnly = edit.sending,
                singleLine = true,
                isError = edit.trouble != null,
                textStyle = LocalTextStyle.current.copy(fontSize = 15.sp),
                placeholder = placeholder?.let { { Text(it, color = p.t3, fontSize = 14.sp, maxLines = 1) } },
                keyboardOptions = keyboard.copy(imeAction = ImeAction.Done),
                keyboardActions = KeyboardActions(onDone = { if (edit.open && canSend && !edit.sending) onSend() }),
                colors = OutlinedTextFieldDefaults.colors(
                    focusedTextColor = p.t1,
                    unfocusedTextColor = p.t1,
                    errorTextColor = p.t1,
                    focusedBorderColor = p.accent,
                    unfocusedBorderColor = p.hairlineStrong,
                    errorBorderColor = p.redHi,
                    focusedContainerColor = p.inputWell,
                    unfocusedContainerColor = p.inputWell,
                    errorContainerColor = p.inputWell,
                    cursorColor = p.accent,
                ),
                shape = RoundedCornerShape(12.dp),
                modifier = Modifier.weight(1f).focusRequester(focus).semantics { contentDescription = label },
            )
            if (edit.open) {
                Spacer(Modifier.width(8.dp))
                CardButton("OK", main = true, enabled = canSend, busy = edit.sending, onClick = onSend)
                IconButton(onClick = { onEdit(LineEdit()) }, enabled = !edit.sending) {
                    Icon(Icons.Rounded.Close, contentDescription = cancel, tint = p.t2, modifier = Modifier.size(18.dp))
                }
            }
        }
        val under = edit.trouble ?: hint
        if (under != null) {
            Spacer(Modifier.height(4.dp))
            if (edit.trouble != null) Trouble(under) else Text(under, color = p.t3, fontSize = 12.sp, modifier = Modifier.fillMaxWidth())
        }
    }
}
