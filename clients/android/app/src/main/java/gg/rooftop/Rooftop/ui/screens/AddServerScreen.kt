package gg.rooftop.Rooftop.ui.screens

import androidx.activity.compose.BackHandler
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
import androidx.compose.foundation.selection.selectable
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
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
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
import androidx.compose.ui.autofill.ContentType
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.contentType
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import gg.rooftop.Rooftop.core.model.PendingSelfHost
import gg.rooftop.Rooftop.core.model.SERVER_NAME_MAX
import gg.rooftop.Rooftop.core.model.SelfHostAuthMode
import gg.rooftop.Rooftop.core.model.SelfHostTyped
import gg.rooftop.Rooftop.core.model.customServerHost
import gg.rooftop.Rooftop.core.model.selfHostModes
import gg.rooftop.Rooftop.ui.RooftopUiState
import gg.rooftop.Rooftop.ui.SignIn
import gg.rooftop.Rooftop.ui.components.PageHeader
import gg.rooftop.Rooftop.ui.i18n.SelfHostWords
import gg.rooftop.Rooftop.ui.i18n.UiStrings
import gg.rooftop.Rooftop.ui.i18n.addServerWordsFor
import gg.rooftop.Rooftop.ui.i18n.discoverWordsFor
import gg.rooftop.Rooftop.ui.i18n.selfHostWordsFor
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
    onSelfHostMode: (SelfHostAuthMode) -> Unit,
    onSubmitSelfHost: (SelfHostTyped) -> Unit,
    onCancelSelfHost: () -> Unit,
    onOpenDiscover: (() -> Unit)? = null,
) {
    val p = LocalRooftopPalette.current
    val own = selfHostWordsFor(strings)
    val pending = ui.pendingSelfHost
    // With no Rooftop account, a server of one's own is all there is to add.
    val onlyOwn = !ui.account.signedIn
    // Back to the address just typed; a server already in the list is left as it was.
    val back = {
        val typed = pending != null && ui.savedCustomServers.none { it.url.equals(pending.base, ignoreCase = true) }
        onCancelSelfHost()
        if (!typed) onBack()
    }
    BackHandler(onBack = back)

    Column(modifier = Modifier.fillMaxSize().background(p.s0).statusBarsPadding().navigationBarsPadding().imePadding()) {
        PageHeader(if (pending != null || onlyOwn) own.title else addServerWordsFor(strings).title, strings.back, back)

        // The address stays typed behind the card it led to.
        var link by rememberSaveable { mutableStateOf("") }
        Column(modifier = Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 16.dp)) {
            when {
                pending != null -> SelfHostCard(ui, pending, strings, onSelfHostMode, onSubmitSelfHost)
                onlyOwn -> {
                    JoinByInvite(own.address, own.example, strings.continueBtn, link, strings, { link = it }, onJoinByInvite)
                    Text(own.hint, color = p.t3, fontSize = 13.sp, modifier = Modifier.padding(horizontal = 14.dp))
                }
                else -> {
                    VoiceInOneTap(strings, onLaunchVoice)
                    Create(strings, onCreate)
                    JoinByInvite(strings.join, addServerWordsFor(strings).inviteOrServer, strings.join, link, strings, { link = it }, onJoinByInvite)
                    if (onOpenDiscover != null) DiscoverShortcut(strings, onOpenDiscover)
                }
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
    title: String,
    hint: String,
    go: String,
    link: String,
    strings: UiStrings,
    onLink: (String) -> Unit,
    onJoin: (String, (String?) -> Unit) -> Unit,
) {
    val words = addServerWordsFor(strings)
    val clipboard = LocalClipboardManager.current
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    fun join() {
        if (busy || link.isBlank()) return
        busy = true
        error = null
        onJoin(link) { why ->
            busy = false
            error = why
        }
    }
    Part(title) {
        Field(
            link, hint, { if (!busy) { onLink(it); error = null } }, icon = Icons.Rounded.Link,
            done = ::join, action = ImeAction.Go, keyboard = KeyboardType.Uri,
        ) {
            // The clipboard is read on this tap alone: Android tells the person each time an app looks at it.
            when {
                busy -> Waiting()
                link.isBlank() -> Act(words.paste) { clipboard.getText()?.text?.trim()?.let { onLink(it); error = null } }
                else -> Act(go) { join() }
            }
        }
        error?.let { Refused(it) }
    }
}

/** A self-hosted server that answered: one signs in to it with an account it holds, gives its password, or both. */
@Composable
private fun SelfHostCard(
    ui: RooftopUiState,
    pending: PendingSelfHost,
    strings: UiStrings,
    onMode: (SelfHostAuthMode) -> Unit,
    onSubmit: (SelfHostTyped) -> Unit,
) {
    val p = LocalRooftopPalette.current
    val words = selfHostWordsFor(strings)
    var email by rememberSaveable(pending.base) { mutableStateOf(ui.account.email.orEmpty()) }
    var handle by rememberSaveable(pending.base) { mutableStateOf(ui.account.name.orEmpty()) }
    // Never kept beyond the page.
    var password by remember(pending.base) { mutableStateOf("") }
    var code by remember(pending.base, pending.codeSent) { mutableStateOf("") }
    var serverPassword by remember(pending.base) { mutableStateOf("") }
    val signUp = pending.mode == SelfHostAuthMode.SIGN_UP
    val byCode = pending.mode == SelfHostAuthMode.EMAIL_CODE
    val signingIn = pending.needsAccount && pending.cookie == null
    val submit = { onSubmit(SelfHostTyped(email, password, code, handle, serverPassword)) }

    Part("${pending.name} · ${customServerHost(pending.base)}") {
        if (pending.needsAccount) {
            Text(words.isolated, color = p.t3, fontSize = 13.sp, modifier = Modifier.padding(start = 14.dp, end = 14.dp, top = 12.dp, bottom = 10.dp))
        }
        val modes = selfHostModes(pending.auth)
        if (signingIn && modes.size > 1) {
            Modes(modes, pending.mode, enabled = !pending.busy, words, onMode)
        }
        if (signingIn) {
            Field(email, words.email, { email = it }, keyboard = KeyboardType.Email, type = ContentType.EmailAddress, action = ImeAction.Next, enabled = !pending.busy)
            if (!byCode) {
                Rule()
                Field(
                    password, words.password, { password = it }, password = true,
                    type = if (signUp) ContentType.NewPassword else ContentType.Password,
                    action = if (signUp || pending.needsPassword) ImeAction.Next else ImeAction.Go,
                    done = submit.takeUnless { signUp || pending.needsPassword }, enabled = !pending.busy,
                )
            } else if (pending.codeSent) {
                Rule()
                Field(code, words.code, { code = it.take(12) }, keyboard = KeyboardType.Number, type = ContentType.SmsOtpCode, action = ImeAction.Next, enabled = !pending.busy)
            }
        }
        if (pending.asksHandle) {
            if (signingIn) Rule()
            Field(
                handle, words.handle, { handle = it.take(SignIn.PSEUDO_MAX) }, type = ContentType.NewUsername,
                action = if (pending.needsPassword) ImeAction.Next else ImeAction.Go, done = submit.takeUnless { pending.needsPassword }, enabled = !pending.busy,
            )
        }
        if (pending.needsPassword) {
            if (pending.needsAccount) Rule()
            Field(serverPassword, addServerWordsFor(strings).serverPassword, { serverPassword = it }, password = true, action = ImeAction.Go, done = submit, enabled = !pending.busy)
        }
        pending.error?.let { Refused(it) }
        Button(
            onClick = submit,
            enabled = !pending.busy,
            shape = RoundedCornerShape(12.dp),
            colors = ButtonDefaults.buttonColors(containerColor = p.accent, contentColor = p.accentInk),
            modifier = Modifier.fillMaxWidth().padding(start = 14.dp, end = 14.dp, top = 6.dp, bottom = 14.dp).heightIn(min = 46.dp),
        ) {
            Text(
                when {
                    pending.busy -> words.signingIn
                    pending.cookie != null -> words.saveHandle
                    !pending.needsAccount -> addServerWordsFor(strings).connect
                    byCode && !pending.codeSent -> words.sendCode
                    signUp -> words.createAccount
                    else -> words.signIn
                },
                fontSize = 15.sp,
                fontWeight = FontWeight.SemiBold,
            )
        }
    }
}

@Composable
private fun Modes(modes: List<SelfHostAuthMode>, chosen: SelfHostAuthMode, enabled: Boolean, words: SelfHostWords, onMode: (SelfHostAuthMode) -> Unit) {
    val p = LocalRooftopPalette.current
    // Three side by side on a phone: past this, larger letters would cut a word in two.
    val fits = (1.15f / LocalDensity.current.fontScale).coerceAtMost(1f)
    Row(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp).clip(RoundedCornerShape(10.dp)).background(p.inputWell).padding(3.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        for (mode in modes) {
            val on = mode == chosen
            Box(
                modifier = Modifier
                    .weight(1f)
                    .clip(RoundedCornerShape(8.dp))
                    .background(if (on) p.s3 else Color.Transparent)
                    .selectable(selected = on, enabled = enabled, role = Role.Tab) { if (!on) onMode(mode) }
                    .heightIn(min = 40.dp)
                    .padding(horizontal = 4.dp),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    when (mode) {
                        SelfHostAuthMode.SIGN_IN -> words.signIn
                        SelfHostAuthMode.SIGN_UP -> words.createAccount
                        SelfHostAuthMode.EMAIL_CODE -> words.emailCode
                    },
                    color = if (on) p.t1 else p.t3,
                    fontSize = 13.sp * fits,
                    fontWeight = FontWeight.SemiBold,
                    textAlign = TextAlign.Center,
                    maxLines = 2,
                    lineHeight = 15.sp * fits,
                )
            }
        }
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
    keyboard: KeyboardType = KeyboardType.Text,
    /** What the phone may fill it with. */
    type: ContentType? = null,
    enabled: Boolean = true,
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
            enabled = enabled,
            singleLine = true,
            textStyle = TextStyle(color = p.t1, fontSize = 15.sp),
            cursorBrush = SolidColor(p.accent),
            visualTransformation = if (password) PasswordVisualTransformation() else VisualTransformation.None,
            keyboardOptions = KeyboardOptions(
                capitalization = capitals,
                autoCorrectEnabled = !password && capitals != KeyboardCapitalization.None,
                keyboardType = if (password) KeyboardType.Password else keyboard,
                imeAction = action,
            ),
            keyboardActions = KeyboardActions(onAny = { done?.invoke() ?: defaultKeyboardAction(action) }),
            modifier = Modifier.weight(1f).semantics {
                contentDescription = name
                if (type != null) contentType = type
            },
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
