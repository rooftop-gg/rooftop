package gg.rooftop.Rooftop.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.KeyboardArrowRight
import androidx.compose.material.icons.rounded.GraphicEq
import androidx.compose.material.icons.rounded.Link
import androidx.compose.material.icons.rounded.Public
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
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
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import gg.rooftop.Rooftop.core.model.SERVER_NAME_MAX
import gg.rooftop.Rooftop.core.model.customServerHost
import gg.rooftop.Rooftop.ui.RooftopUiState
import gg.rooftop.Rooftop.ui.components.PageHeader
import gg.rooftop.Rooftop.ui.i18n.UiStrings
import gg.rooftop.Rooftop.ui.i18n.addServerWordsFor
import gg.rooftop.Rooftop.ui.i18n.discoverWordsFor
import gg.rooftop.Rooftop.ui.theme.LocalRooftopPalette

/**
 * Every way to add a server, on one focused page: quick voice room, create, invite/self-host,
 * plus a shortcut to the full-screen `/list` Discover directory (`DiscoverServersScreen.kt`).
 */
@Composable
fun AddServerScreen(
    ui: RooftopUiState,
    strings: UiStrings,
    onBack: () -> Unit,
    onLaunchVoice: (started: () -> Unit, done: (String?) -> Unit) -> Unit,
    onCreate: (name: String, isPrivate: Boolean, done: (String?) -> Unit) -> Unit,
    onJoinByInvite: (String, done: (String?) -> Unit) -> Unit,
    onSubmitSelfHostPassword: (String, done: (String?) -> Unit) -> Unit = { _, done -> done(null) },
    onCancelSelfHostPassword: () -> Unit = {},
    onOpenDiscover: (() -> Unit)? = null,
) {
    val p = LocalRooftopPalette.current
    val words = addServerWordsFor(strings)

    Column(modifier = Modifier.fillMaxSize().background(p.s0).statusBarsPadding().navigationBarsPadding().imePadding()) {
        PageHeader(words.title, strings.back, onBack)

        Column(modifier = Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 16.dp)) {
            VoiceInOneTap(strings, onLaunchVoice)
            Create(strings, onCreate)
            JoinByInvite(ui, strings, onJoinByInvite, onSubmitSelfHostPassword, onCancelSelfHostPassword)
            if (onOpenDiscover != null) {
                DiscoverShortcut(strings, onOpenDiscover)
            }
        }
    }
}

@Composable
private fun VoiceInOneTap(strings: UiStrings, onLaunch: (started: () -> Unit, done: (String?) -> Unit) -> Unit) {
    val p = LocalRooftopPalette.current
    val words = addServerWordsFor(strings)
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    SettingsCardGroup {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .clickable(enabled = !busy) {
                    // Busy once it runs only: a microphone that is refused never starts it.
                    onLaunch({ busy = true; error = null }) { why ->
                        busy = false
                        error = why
                    }
                }
                .padding(horizontal = 14.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(Icons.Rounded.GraphicEq, contentDescription = null, tint = p.t2, modifier = Modifier.size(22.dp))
            Spacer(Modifier.width(14.dp))
            Column(modifier = Modifier.weight(1f)) {
                Text(words.voice, color = p.t1, fontSize = 15.sp, fontWeight = FontWeight.Medium)
                Text(words.voiceHint, color = p.t3, fontSize = 12.sp, maxLines = 2, overflow = TextOverflow.Ellipsis)
            }
            if (busy) Waiting()
            else Icon(Icons.AutoMirrored.Rounded.KeyboardArrowRight, contentDescription = null, tint = p.t3, modifier = Modifier.size(18.dp))
        }
        error?.let { Refused(it) }
    }
}

@Composable
private fun Create(strings: UiStrings, onCreate: (String, Boolean, (String?) -> Unit) -> Unit) {
    val p = LocalRooftopPalette.current
    val words = addServerWordsFor(strings)
    var name by rememberSaveable { mutableStateOf("") }
    var isPrivate by rememberSaveable { mutableStateOf(true) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val ready = !busy && name.trim().length >= 2
    fun create() {
        busy = true
        error = null
        onCreate(name.trim(), isPrivate) { why ->
            busy = false
            error = why
        }
    }
    Part(strings.createServer) {
        Field(name, strings.serverName, { name = it.take(SERVER_NAME_MAX); error = null }, capitals = KeyboardCapitalization.Sentences, done = { if (ready) create() })
        Rule()
        Line(words.invitation) { Switch(checked = isPrivate, onCheckedChange = { isPrivate = it }, enabled = !busy, modifier = Modifier.semantics { contentDescription = words.invitation }) }
        Rule()
        Row(
            modifier = Modifier.fillMaxWidth().clickable(enabled = ready, onClick = ::create).heightIn(min = 48.dp).padding(horizontal = 14.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(if (busy) words.creating else strings.create, color = if (ready) p.accentSoft else p.t3, fontSize = 15.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
            if (busy) Waiting()
        }
        error?.let { Refused(it) }
    }
}

@Composable
private fun JoinByInvite(
    ui: RooftopUiState,
    strings: UiStrings,
    onJoin: (String, (String?) -> Unit) -> Unit,
    onSubmitPassword: (String, (String?) -> Unit) -> Unit,
    onCancelPassword: () -> Unit,
) {
    val p = LocalRooftopPalette.current
    val words = addServerWordsFor(strings)
    val clipboard = LocalClipboardManager.current
    var link by rememberSaveable { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var password by remember(ui.pendingSelfHostPassword?.base) { mutableStateOf("") }
    var pwError by remember(ui.pendingSelfHostPassword?.base, ui.pendingSelfHostPassword?.error) {
        mutableStateOf(ui.pendingSelfHostPassword?.error)
    }
    fun join() {
        if (busy || link.isBlank()) return
        busy = true
        error = null
        onJoin(link) { why ->
            busy = false
            error = why
        }
    }
    fun submitPw() {
        pwError = null
        onSubmitPassword(password) { why ->
            pwError = why
            if (why == null) password = ""
        }
    }
    Part(strings.join) {
        Field(
            link, words.inviteOrServer, { if (!busy) { link = it; error = null } }, icon = Icons.Rounded.Link,
            done = { if (!busy && link.isNotBlank()) join() }, action = ImeAction.Go,
        ) {
            // The clipboard is read on this tap alone: Android tells the person each time an app looks at it.
            when {
                busy -> Waiting()
                link.isBlank() -> Act(words.paste) { clipboard.getText()?.text?.trim()?.let { link = it; error = null } }
                else -> Act(strings.join) { join() }
            }
        }
        ui.pendingSelfHostPassword?.let { pending ->
            Rule()
            Text(
                "${pending.name} · ${customServerHost(pending.base)}",
                color = p.t2,
                fontSize = 12.sp,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.padding(start = 14.dp, end = 14.dp, top = 10.dp),
            )
            Field(
                password,
                words.serverPassword,
                { password = it; pwError = null },
                done = ::submitPw,
                action = ImeAction.Go,
                password = true,
            ) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Act(words.connect) { submitPw() }
                    Act(strings.cancel) {
                        password = ""
                        pwError = null
                        onCancelPassword()
                    }
                }
            }
            pwError?.let { Refused(it) }
        }
        error?.let { Refused(it) }
    }
}

@Composable
private fun DiscoverShortcut(strings: UiStrings, onOpenDiscover: () -> Unit) {
    val p = LocalRooftopPalette.current
    val words = discoverWordsFor(strings)
    SettingsCardGroup {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .clickable(onClick = onOpenDiscover)
                .padding(horizontal = 14.dp, vertical = 14.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(Icons.Rounded.Public, contentDescription = null, tint = p.accentSoft, modifier = Modifier.size(22.dp))
            Spacer(Modifier.width(12.dp))
            Text(
                words.browsePublic,
                color = p.t1,
                fontSize = 15.sp,
                fontWeight = FontWeight.Medium,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            Spacer(Modifier.width(8.dp))
            Text(
                "/list",
                color = p.accentSoft,
                fontSize = 11.sp,
                fontWeight = FontWeight.SemiBold,
                fontFamily = FontFamily.Monospace,
                modifier = Modifier
                    .clip(RoundedCornerShape(6.dp))
                    .background(p.s2)
                    .padding(horizontal = 6.dp, vertical = 2.dp),
            )
            Spacer(Modifier.width(6.dp))
            Icon(Icons.AutoMirrored.Rounded.KeyboardArrowRight, contentDescription = null, tint = p.t3, modifier = Modifier.size(20.dp))
        }
    }
}

/** A field that is a row of its card: its name shows inside while it is empty. */
@Composable
private fun Field(
    value: String,
    name: String,
    onChange: (String) -> Unit,
    icon: ImageVector? = null,
    capitals: KeyboardCapitalization = KeyboardCapitalization.None,
    action: ImeAction = ImeAction.Done,
    done: (() -> Unit)? = null,
    password: Boolean = false,
    end: @Composable () -> Unit = {},
) {
    val p = LocalRooftopPalette.current
    Row(modifier = Modifier.fillMaxWidth().heightIn(min = 50.dp).padding(start = 14.dp, end = 6.dp), verticalAlignment = Alignment.CenterVertically) {
        if (icon != null) {
            Icon(icon, contentDescription = null, tint = p.t2, modifier = Modifier.size(20.dp))
            Spacer(Modifier.width(12.dp))
        }
        BasicTextField(
            value = value,
            onValueChange = onChange,
            singleLine = true,
            textStyle = TextStyle(color = p.t1, fontSize = 15.sp),
            cursorBrush = SolidColor(p.accent),
            visualTransformation = if (password) PasswordVisualTransformation() else VisualTransformation.None,
            keyboardOptions = KeyboardOptions(capitalization = capitals, autoCorrectEnabled = !password && capitals != KeyboardCapitalization.None, imeAction = action),
            keyboardActions = KeyboardActions(onAny = { done?.invoke() ?: defaultKeyboardAction(action) }),
            modifier = Modifier.weight(1f).semantics { contentDescription = name },
            decorationBox = { field ->
                Box(modifier = Modifier.heightIn(min = 48.dp), contentAlignment = Alignment.CenterStart) {
                    if (value.isEmpty()) Text(name, color = p.t3, fontSize = 15.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    field()
                }
            },
        )
        end()
    }
}

@Composable
private fun Said(text: String, end: @Composable () -> Unit = {}) {
    Row(modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).padding(start = 14.dp, end = 6.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(text, color = LocalRooftopPalette.current.t3, fontSize = 14.sp, modifier = Modifier.weight(1f))
        end()
    }
}

@Composable
private fun Refused(text: String) =
    Text(text, color = LocalRooftopPalette.current.redHi, fontSize = 13.sp, modifier = Modifier.padding(start = 14.dp, end = 14.dp, bottom = 12.dp))

@Composable
private fun Waiting() =
    CircularProgressIndicator(color = LocalRooftopPalette.current.accent, strokeWidth = 2.dp, modifier = Modifier.padding(end = 8.dp).size(18.dp))
