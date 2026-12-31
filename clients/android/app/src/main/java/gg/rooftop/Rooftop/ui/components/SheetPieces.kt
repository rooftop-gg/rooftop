package gg.rooftop.Rooftop.ui.components

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsFocusedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LocalTextStyle
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.ModalBottomSheetProperties
import androidx.compose.material3.SheetValue
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import gg.rooftop.Rooftop.ui.theme.LocalRooftopPalette
import gg.rooftop.Rooftop.ui.theme.RooftopBarlowFamily

/** A window from the bottom: its name, a cross, and what it holds, above the keyboard. [locked]: nothing closes it meanwhile. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun Sheet(title: String, close: String, onClose: () -> Unit, scrolls: Boolean = true, titleLines: Int = 1, locked: Boolean = false, fillHeight: Boolean = false, content: @Composable ColumnScope.() -> Unit) {
    val p = LocalRooftopPalette.current
    val density = LocalDensity.current
    // Read the Activity's exact status-bar inset outside ModalBottomSheet's dialog window so the sheet
    // surface always clears the clock/cutout whether the soft keyboard is closed or open.
    val statusBarTop = with(density) { WindowInsets.statusBars.getTop(density).toDp() }
    val state = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    var height by remember { mutableIntStateOf(0) }
    // What it holds may arrive once it is open. Taller, it would keep its top where it was, and its end would be off the screen.
    LaunchedEffect(height) { if (state.targetValue == SheetValue.Expanded) state.show() }
    ModalBottomSheet(
        onDismissRequest = onClose,
        modifier = Modifier
            .padding(top = statusBarTop + 8.dp)
            .semantics { paneTitle = title },
        sheetState = state,
        sheetGesturesEnabled = !locked,
        properties = ModalBottomSheetProperties(shouldDismissOnBackPress = !locked, shouldDismissOnClickOutside = !locked),
        containerColor = p.s1,
        contentColor = p.t1,
        dragHandle = {
            Box(Modifier.padding(top = 10.dp, bottom = 4.dp).size(width = 32.dp, height = 4.dp).clip(CircleShape).background(p.t3))
        },
        contentWindowInsets = { WindowInsets(0, 0, 0, 0) },
    ) {
        // The window keeps the answer to « back » it was opened with, whatever `properties` says since.
        BackHandler(enabled = locked) {}
        // Stop cleanly below the status bar (handle 18 dp + breathing gap included). IME padding lives inside
        // this outer cap so keyboard height is subtracted ONCE, never twice.
        val tallest = (with(density) { LocalWindowInfo.current.containerSize.height.toDp() } - statusBarTop - 28.dp).coerceAtLeast(160.dp)
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .then(if (fillHeight) Modifier.fillMaxHeight() else Modifier.heightIn(max = tallest))
                .windowInsetsPadding(WindowInsets.navigationBars.union(WindowInsets.ime))
                // Without the keyboard, that the sheet follows by itself.
                .onSizeChanged { height = it.height }
                .then(if (scrolls) Modifier.verticalScroll(rememberScrollState()) else Modifier)
                .padding(start = 18.dp, end = 18.dp, bottom = 16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(title, color = p.t1, fontSize = 20.sp, fontWeight = FontWeight.Bold, maxLines = titleLines, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                IconButton(onClick = onClose, enabled = !locked, modifier = Modifier.offset(x = 10.dp)) {
                    Icon(Icons.Rounded.Close, contentDescription = close, tint = p.t2, modifier = Modifier.size(20.dp))
                }
            }
            content()
        }
    }
}

/** A field with its name inside, above what is written. */
@Composable
internal fun SheetField(
    value: String,
    label: String,
    onChange: (String) -> Unit,
    modifier: Modifier = Modifier,
    lines: Int = 1,
    keyboard: KeyboardOptions = KeyboardOptions.Default,
    onDone: (() -> Unit)? = null,
) {
    val p = LocalRooftopPalette.current
    val touch = remember { MutableInteractionSource() }
    val focused by touch.collectIsFocusedAsState()
    val shape = RoundedCornerShape(12.dp)
    BasicTextField(
        value = value,
        onValueChange = onChange,
        singleLine = lines == 1,
        maxLines = lines,
        textStyle = LocalTextStyle.current.copy(color = p.t1, fontSize = 15.sp),
        cursorBrush = SolidColor(p.accent),
        keyboardOptions = keyboard,
        keyboardActions = KeyboardActions(onAny = { onDone?.invoke() ?: defaultKeyboardAction(keyboard.imeAction) }),
        interactionSource = touch,
        modifier = modifier.semantics { contentDescription = label },
        decorationBox = { field ->
            Column(
                verticalArrangement = Arrangement.spacedBy(2.dp),
                modifier = Modifier.fillMaxWidth().clip(shape).background(p.inputWell).border(1.dp, if (focused) p.accent else p.hairlineStrong, shape)
                    .padding(horizontal = 14.dp, vertical = 9.dp),
            ) {
                Text(label, color = p.t3, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.clearAndSetSemantics {})
                field()
            }
        },
    )
}

internal class Choice<T>(val value: T, val label: String, val icon: ImageVector)

/** One of a few, side by side. */
@Composable
internal fun <T> Segments(choices: List<Choice<T>>, chosen: T, modifier: Modifier = Modifier, onChoose: (T) -> Unit) {
    val p = LocalRooftopPalette.current
    Row(modifier.clip(RoundedCornerShape(12.dp)).background(p.inputWell).padding(4.dp).selectableGroup(), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        choices.forEach { one ->
            val on = one.value == chosen
            val ink = if (on) p.t1 else p.t2
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp, Alignment.CenterHorizontally),
                modifier = Modifier.weight(1f).clip(RoundedCornerShape(8.dp)).background(if (on) p.s3 else Color.Transparent)
                    .selectable(selected = on, role = Role.RadioButton) { onChoose(one.value) }
                    .heightIn(min = 40.dp).padding(horizontal = 6.dp),
            ) {
                Icon(one.icon, contentDescription = null, tint = ink, modifier = Modifier.size(16.dp))
                Text(one.label, color = ink, fontSize = 14.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
    }
}

@Composable
internal fun Section(title: String, content: @Composable () -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(title, color = LocalRooftopPalette.current.t3, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
        content()
    }
}

/** A choice asked where it was pressed, with what it changes. */
@Composable
internal fun Ask(title: String, about: String?, icon: ImageVector?, label: String, cancel: String, busy: Boolean, onCancel: () -> Unit, onSure: () -> Unit) {
    val p = LocalRooftopPalette.current
    val shape = RoundedCornerShape(12.dp)
    Column(modifier = Modifier.fillMaxWidth().clip(shape).background(p.s2).border(1.dp, p.red, shape).padding(14.dp)) {
        Text(title, color = p.t1, fontSize = 16.sp, fontWeight = FontWeight.Bold)
        if (about != null) Text(about, color = p.t2, fontSize = 15.sp, lineHeight = 21.sp, modifier = Modifier.padding(top = 6.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.padding(top = 14.dp)) {
            SheetButton(cancel, Icons.Rounded.Close.takeIf { icon != null }, modifier = Modifier.weight(1f), onClick = onCancel)
            SheetButton(label, icon, Kind.DANGER, Modifier.weight(1f), busy = busy, onClick = onSure)
        }
    }
}

internal enum class Kind { SOFT, MAIN, DANGER }

@Composable
internal fun SheetButton(label: String, icon: ImageVector? = null, kind: Kind = Kind.SOFT, modifier: Modifier = Modifier, enabled: Boolean = true, busy: Boolean = false, onClick: () -> Unit) {
    val p = LocalRooftopPalette.current
    val ink = when (kind) {
        Kind.MAIN -> p.accentInk
        Kind.DANGER -> Color.White
        Kind.SOFT -> p.t1
    }
    Button(
        onClick = { if (!busy) onClick() },
        enabled = enabled,
        colors = ButtonDefaults.buttonColors(
            containerColor = when (kind) {
                Kind.MAIN -> p.accent
                Kind.DANGER -> p.red
                Kind.SOFT -> p.s3
            },
            contentColor = ink,
            disabledContainerColor = p.s2,
            disabledContentColor = p.t3,
        ),
        contentPadding = PaddingValues(horizontal = 12.dp),
        modifier = modifier.heightIn(min = 48.dp),
    ) {
        if (busy) CircularProgressIndicator(color = ink, strokeWidth = 2.dp, modifier = Modifier.size(16.dp))
        else if (icon != null) Icon(icon, contentDescription = null, modifier = Modifier.size(16.dp))
        Text(label, fontFamily = RooftopBarlowFamily, fontSize = 15.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(start = if (busy || icon != null) 8.dp else 0.dp))
    }
}
