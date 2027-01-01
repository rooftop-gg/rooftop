package gg.rooftop.Rooftop.ui.screens

import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.isImeVisible
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.InputTransformation
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.foundation.text.input.setTextAndPlaceCursorAtEnd
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.ContentPaste
import androidx.compose.material.icons.rounded.Drafts
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.autofill.ContentType
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.contentType
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil.compose.AsyncImage
import coil.request.ImageRequest
import gg.rooftop.Rooftop.ui.AuthStep
import gg.rooftop.Rooftop.ui.RooftopUiState
import gg.rooftop.Rooftop.ui.SignIn
import gg.rooftop.Rooftop.ui.assets.RooftopAssets
import gg.rooftop.Rooftop.ui.components.RooftopBrandMark
import gg.rooftop.Rooftop.ui.components.RooftopName
import gg.rooftop.Rooftop.ui.i18n.FrStrings
import gg.rooftop.Rooftop.ui.i18n.SignInWords
import gg.rooftop.Rooftop.ui.i18n.UiStrings
import gg.rooftop.Rooftop.ui.i18n.selfHostWordsFor
import gg.rooftop.Rooftop.ui.i18n.signInWordsFor
import gg.rooftop.Rooftop.ui.i18n.why
import gg.rooftop.Rooftop.ui.theme.ObsidianPalette
import gg.rooftop.Rooftop.ui.theme.RooftopBarlowFamily

/**
 * One screen for the three steps: the address, the code, the name. The logo holds still, and the address once given stays on
 * one line above the step at hand, with the way back to it.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun AuthScreen(
    ui: RooftopUiState,
    strings: UiStrings,
    onSendCode: (String) -> Unit,
    onVerifyCode: (String) -> Unit,
    onSubmitPseudo: (String) -> Unit,
    onChangeAddress: () -> Unit,
    onRemember: (Boolean) -> Unit,
    onForget: (String) -> Unit,
    onEdit: () -> Unit,
    onRetryBootstrap: () -> Unit = {},
    onSignOutOffline: () -> Unit = {},
    onOwnServer: () -> Unit = {},
    onBackToOwnServers: () -> Unit = {},
) {
    val p = ObsidianPalette
    val words = signInWordsFor(strings)
    var emailInput by rememberSaveable(ui.authEmail) { mutableStateOf(ui.authEmail) }
    fun changeEmail(value: String) {
        if (emailInput != value) onRemember(false)
        emailInput = value
        onEdit()
    }
    val codeState = key(ui.authCodesSent) { rememberTextFieldState() }
    var pseudoInput by rememberSaveable { mutableStateOf("") }
    // Low screens keep the field and the keyboard together with a smaller logo, the same at every step. Large letters make
    // a screen low too: what stands under the card would be out of sight, and nothing would tell.
    val low = LocalConfiguration.current.screenHeightDp < 640 * LocalDensity.current.fontScale.coerceAtLeast(1f)

    val keyboardShown = WindowInsets.isImeVisible
    val keyboard = LocalSoftwareKeyboardController.current
    BackHandler(enabled = ui.authStep == AuthStep.CODE || ui.authStep == AuthStep.PSEUDO) {
        // The keyboard stays up from one step to the next, so its own way out is under this one: it goes first.
        if (keyboardShown) keyboard?.hide() else if (!ui.authBusy) onChangeAddress()
    }
    BackHandler(enabled = ui.authStep == AuthStep.EMAIL && ui.savedCustomServers.isNotEmpty(), onBack = onBackToOwnServers)

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(p.s0),
    ) {
        // Canonical Rooftop night ambiance backdrop behind obsidian gradient scrim
        AsyncImage(
            model = ImageRequest.Builder(LocalContext.current)
                .data(RooftopAssets.ambianceUri("nuit"))
                .crossfade(false)
                .build(),
            contentDescription = null,
            contentScale = ContentScale.Crop,
            modifier = Modifier.fillMaxSize().alpha(0.28f),
        )
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(
                    Brush.verticalGradient(
                        colors = listOf(Color(0xCC121124), Color(0xEC111216), p.s0)
                    )
                )
                .statusBarsPadding()
                .windowInsetsPadding(WindowInsets.navigationBars.union(WindowInsets.ime)),
        ) {
            if (ui.authStep == AuthStep.LOADING) {
                Column(
                    modifier = Modifier.align(Alignment.Center),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    RooftopBrandMark(size = 72.dp)
                    Spacer(Modifier.height(16.dp))
                    CircularProgressIndicator(color = p.accent, modifier = Modifier.size(28.dp), strokeWidth = 2.5.dp)
                }
                return@Box
            }

            val authScrollState = key(ui.authStep) { rememberScrollState() }
            Column(
                modifier = Modifier
                    .fillMaxSize()
                    .verticalScroll(authScrollState)
                    .padding(horizontal = 24.dp)
                    .padding(top = if (low) 12.dp else 36.dp, bottom = 24.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                RooftopBrandMark(size = if (low) 48.dp else 64.dp)
                Spacer(Modifier.height(if (low) 8.dp else 12.dp))
                RooftopName(p)
                val (title, line) = when (ui.authStep) {
                    AuthStep.EMAIL -> strings.signInTitle to strings.signInLine
                    AuthStep.CODE -> words.codeTitle to words.codeLine
                    AuthStep.PSEUDO -> strings.choosePseudo to words.nameRule
                    else -> strings.offlineTitle to strings.offlineSubtitle
                }
                Spacer(Modifier.height(if (low) 12.dp else 20.dp))
                Text(title, color = p.t1, fontSize = 22.sp, fontWeight = FontWeight.Bold, textAlign = TextAlign.Center, modifier = Modifier.semantics { heading() })
                Spacer(Modifier.height(6.dp))
                Text(line, color = p.t3, fontSize = 14.sp, textAlign = TextAlign.Center)
                Spacer(Modifier.height(18.dp))

                Surface(
                    color = p.s1,
                    shape = RoundedCornerShape(20.dp),
                    modifier = Modifier
                        .widthIn(max = 440.dp)
                        .fillMaxWidth()
                        .border(1.dp, p.hairlineStrong, RoundedCornerShape(20.dp)),
                ) {
                    Column(
                        modifier = Modifier.padding(18.dp),
                        verticalArrangement = Arrangement.spacedBy(12.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                    ) {
                        when (ui.authStep) {
                            AuthStep.OFFLINE -> {
                                MainButton(strings.retry, busy = false, onClick = onRetryBootstrap)
                                TextButton(onClick = onSignOutOffline, modifier = Modifier.fillMaxWidth()) {
                                    Text(strings.signOut, color = p.t3, fontSize = 13.sp)
                                }
                            }

                            AuthStep.EMAIL -> {
                                AuthField(
                                    value = emailInput,
                                    onValue = ::changeEmail,
                                    hint = strings.emailHint,
                                    type = ContentType.EmailAddress,
                                    keyboard = KeyboardType.Email,
                                    onDone = { onSendCode(emailInput) },
                                )
                                Refusal(ui, words)
                                SignIn.emailFix(emailInput)?.let { fixed ->
                                    Text(
                                        text = "${words.meant} $fixed${if (strings === FrStrings) " ?" else "?"}",
                                        color = p.accentSoft,
                                        fontSize = 13.sp,
                                        fontWeight = FontWeight.Medium,
                                        modifier = Modifier.fillMaxWidth().clickable { changeEmail(fixed) },
                                    )
                                }
                                if (ui.recentEmails.isNotEmpty()) {
                                    FlowRow(
                                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                                        verticalArrangement = Arrangement.spacedBy(8.dp),
                                        modifier = Modifier.fillMaxWidth(),
                                    ) {
                                        ui.recentEmails.forEach { saved -> SavedAddress(saved, words, onPick = { changeEmail(saved); onSendCode(saved) }, onForget = { onForget(saved) }) }
                                    }
                                }
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    modifier = Modifier.fillMaxWidth().toggleable(value = ui.authRemember, role = Role.Switch, onValueChange = onRemember),
                                ) {
                                    Text(words.remember, color = p.t2, fontSize = 13.sp, modifier = Modifier.weight(1f).padding(end = 12.dp))
                                    Switch(
                                        checked = ui.authRemember,
                                        onCheckedChange = null,
                                        colors = SwitchDefaults.colors(checkedTrackColor = p.accent, checkedThumbColor = p.accentInk, uncheckedTrackColor = p.s3, uncheckedThumbColor = p.t2, uncheckedBorderColor = p.s3),
                                    )
                                }
                                MainButton(strings.sendCode, busy = ui.authBusy, enabled = SignIn.emailFits(emailInput)) { onSendCode(emailInput) }
                                RulesLine(words)
                            }

                            AuthStep.CODE -> {
                                val otpFocus = remember { FocusRequester() }
                                val code = codeState.text.toString()
                                val refused = code.isNotEmpty() && code == ui.authRefusedCode
                                LaunchedEffect(ui.authCodesSent) { runCatching { otpFocus.requestFocus() } }
                                LaunchedEffect(code) {
                                    // The refusal was about the code before.
                                    if (code.isNotEmpty() && !refused) onEdit()
                                    onVerifyCode(code)
                                }
                                GivenAddress(ui.authEmail, words, strings, enabled = !ui.authBusy, onChange = onChangeAddress)
                                OtpSixBoxField(codeState, p, otpFocus, ui.authRefusedCode, onDone = { onVerifyCode(code) })
                                Refusal(ui, words)
                                MainButton(strings.continueBtn, busy = ui.authBusy, enabled = code.length == SignIn.CODE_LENGTH && !refused) { onVerifyCode(code) }
                                MailAndPaste(words) { codeState.setTextAndPlaceCursorAtEnd(it) }
                                if (ui.otpCooldownSec > 0) {
                                    Text(words.resendIn.replace("{0}", ui.otpCooldownSec.toString()), color = p.t3, fontSize = 13.sp, textAlign = TextAlign.Center)
                                } else {
                                    FlowRow(horizontalArrangement = Arrangement.spacedBy(5.dp, Alignment.CenterHorizontally)) {
                                        Text(words.spam, color = p.t3, fontSize = 13.sp)
                                        Text(
                                            text = strings.resendCode,
                                            color = p.accentSoft,
                                            fontSize = 13.sp,
                                            fontWeight = FontWeight.SemiBold,
                                            modifier = Modifier.clickable(enabled = !ui.authBusy, role = Role.Button) { onSendCode(ui.authEmail) },
                                        )
                                    }
                                }
                            }

                            AuthStep.PSEUDO -> {
                                val nameFocus = remember { FocusRequester() }
                                LaunchedEffect(Unit) { runCatching { nameFocus.requestFocus() } }
                                GivenAddress(ui.account.email ?: ui.authEmail, words, strings, enabled = !ui.authBusy, onChange = { pseudoInput = ""; onChangeAddress() })
                                AuthField(
                                    value = pseudoInput,
                                    onValue = { pseudoInput = it.take(SignIn.PSEUDO_MAX); onEdit() },
                                    hint = strings.pseudoHint,
                                    type = ContentType.NewUsername,
                                    keyboard = KeyboardType.Text,
                                    onDone = { onSubmitPseudo(pseudoInput) },
                                    modifier = Modifier.focusRequester(nameFocus),
                                )
                                Refusal(ui, words)
                                MainButton(words.enter, busy = ui.authBusy, enabled = pseudoInput.trim().length >= 3) { onSubmitPseudo(pseudoInput) }
                            }

                            else -> Unit
                        }
                    }
                }

                if (ui.authStep == AuthStep.EMAIL) OwnServers(ui.savedCustomServers.isNotEmpty(), strings, onOwnServer, onBackToOwnServers)
                Spacer(Modifier.height(20.dp))
                Text("Rooftop ${ui.appVersion}", color = p.t3, fontSize = 12.sp)
            }
        }
    }
}

/** The way in with no Rooftop account: a self-hosted server, or the ones already saved here. */
@Composable
private fun OwnServers(saved: Boolean, strings: UiStrings, onAdd: () -> Unit, onBack: () -> Unit) {
    val words = selfHostWordsFor(strings)
    TextButton(onClick = if (saved) onBack else onAdd, modifier = Modifier.padding(top = 8.dp)) {
        Text(if (saved) words.backToMine else words.only, color = ObsidianPalette.accentSoft, fontSize = 14.sp, fontWeight = FontWeight.Medium, textAlign = TextAlign.Center)
    }
}

/** The address given, folded into one line; « Change » goes back to it. */
@Composable
private fun GivenAddress(email: String, words: SignInWords, strings: UiStrings, enabled: Boolean, onChange: () -> Unit) {
    val p = ObsidianPalette
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier.fillMaxWidth().background(p.s2, RoundedCornerShape(12.dp)).heightIn(min = 46.dp).padding(start = 14.dp),
    ) {
        Icon(Icons.Rounded.Check, contentDescription = null, tint = p.green, modifier = Modifier.size(18.dp))
        Text(email, color = p.t2, fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f).padding(start = 10.dp))
        TextButton(onClick = onChange, enabled = enabled, modifier = Modifier.semantics { contentDescription = strings.changeEmail }) { Text(words.change, color = p.accentSoft, fontSize = 14.sp, fontWeight = FontWeight.SemiBold) }
    }
}

/** An address this phone was asked to remember: a tap sends the code, the cross forgets it. */
@Composable
private fun SavedAddress(email: String, words: SignInWords, onPick: () -> Unit, onForget: () -> Unit) {
    val p = ObsidianPalette
    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.clip(RoundedCornerShape(99.dp)).background(p.s2)) {
        Text(
            text = email,
            color = p.t2,
            fontSize = 13.sp,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f, fill = false).clickable(role = Role.Button, onClick = onPick).padding(start = 14.dp, top = 10.dp, bottom = 10.dp, end = 4.dp),
        )
        Icon(
            Icons.Rounded.Close,
            contentDescription = "${words.forget} $email",
            tint = p.t3,
            modifier = Modifier.clickable(role = Role.Button, onClick = onForget).padding(horizontal = 11.dp, vertical = 11.dp).size(16.dp),
        )
    }
}

/** Why it was refused, under the field it is about. */
@Composable
private fun Refusal(ui: RooftopUiState, words: SignInWords) {
    val refusal = ui.authRefusal ?: return
    Text(
        text = words.why(refusal),
        color = ObsidianPalette.redHi,
        fontSize = 13.sp,
        textAlign = TextAlign.Center,
        modifier = Modifier.fillMaxWidth().semantics { liveRegion = LiveRegionMode.Polite },
    )
}

@Composable
private fun MainButton(label: String, busy: Boolean, enabled: Boolean = true, onClick: () -> Unit) {
    val p = ObsidianPalette
    Button(
        onClick = onClick,
        enabled = !busy && enabled,
        shape = RoundedCornerShape(14.dp),
        colors = ButtonDefaults.buttonColors(
            containerColor = p.accent,
            contentColor = p.accentInk,
            disabledContainerColor = p.accent.copy(alpha = 0.5f),
            disabledContentColor = p.accentInk.copy(alpha = 0.55f),
        ),
        modifier = Modifier.fillMaxWidth().height(48.dp),
    ) {
        if (busy) CircularProgressIndicator(color = p.accentInk, modifier = Modifier.size(20.dp), strokeWidth = 2.dp)
        else Text(label, fontWeight = FontWeight.SemiBold, fontSize = 15.sp)
    }
}

@Composable
private fun AuthField(
    value: String,
    onValue: (String) -> Unit,
    hint: String,
    type: ContentType,
    keyboard: KeyboardType,
    onDone: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val p = ObsidianPalette
    OutlinedTextField(
        value = value,
        onValueChange = onValue,
        placeholder = { Text(hint, color = p.t3) },
        singleLine = true,
        keyboardOptions = KeyboardOptions(autoCorrectEnabled = false, keyboardType = keyboard, imeAction = ImeAction.Done),
        keyboardActions = KeyboardActions(onDone = { onDone() }),
        colors = OutlinedTextFieldDefaults.colors(
            focusedTextColor = p.t1,
            unfocusedTextColor = p.t1,
            focusedBorderColor = p.accent,
            unfocusedBorderColor = p.hairlineStrong,
            focusedContainerColor = p.inputWell,
            unfocusedContainerColor = p.inputWell,
            cursorColor = p.accent,
        ),
        shape = RoundedCornerShape(14.dp),
        modifier = modifier
            .fillMaxWidth()
            .semantics { contentType = type; contentDescription = hint },
    )
}

/** Coming in is agreeing to the rules, which say what may be reported and what is done about it. */
@Composable
private fun RulesLine(words: SignInWords) {
    val p = ObsidianPalette
    val context = LocalContext.current
    Text(
        text = buildAnnotatedString {
            append(words.rulesLead)
            withStyle(SpanStyle(color = p.t1, textDecoration = TextDecoration.Underline)) { append(words.rulesLink) }
            append(".")
        },
        color = p.t3,
        fontSize = 13.sp,
        textAlign = TextAlign.Center,
        modifier = Modifier.fillMaxWidth().clickable(role = Role.Button) {
            runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("https://rooftop.gg/rules"))) }
        },
    )
}

/** The way to the mail, and the code brought back from it. */
@Composable
private fun MailAndPaste(words: SignInWords, onCode: (String) -> Unit) {
    val context = LocalContext.current
    // Without a mail app on the phone, the button leaves.
    var hasMail by remember { mutableStateOf(true) }
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally), modifier = Modifier.fillMaxWidth()) {
        if (hasMail) SmallAction(Icons.Rounded.Drafts, words.openMail) {
            val mail = Intent.makeMainSelectorActivity(Intent.ACTION_MAIN, Intent.CATEGORY_APP_EMAIL).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            hasMail = runCatching { context.startActivity(mail) }.isSuccess
        }
        SmallAction(Icons.Rounded.ContentPaste, words.paste) {
            val clip = (context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager)?.primaryClip
            val raw = clip?.takeIf { it.itemCount > 0 }?.getItemAt(0)?.coerceToText(context)?.toString().orEmpty()
            extractSixDigitOtp(raw)?.let(onCode)
        }
    }
}

@Composable
private fun SmallAction(icon: ImageVector, label: String, onClick: () -> Unit) {
    val p = ObsidianPalette
    TextButton(onClick = onClick) {
        Icon(icon, contentDescription = null, tint = p.accentSoft, modifier = Modifier.size(16.dp))
        Spacer(Modifier.width(7.dp))
        Text(label, color = p.accentSoft, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
    }
}

/** Extracts a 6-digit OTP code from raw clipboard or autofill text (supports "482 910", "482-910", or email snippets). */
fun extractSixDigitOtp(raw: String): String? {
    val exact = Regex("""\b(\d{6})\b""").find(raw)?.groupValues?.getOrNull(1)
    if (exact != null) return exact
    val split = Regex("""\b(\d{3})[\s\-](\d{3})\b""").find(raw)
    if (split != null) return split.groupValues[1] + split.groupValues[2]
    val digits = raw.filter { it.isDigit() }
    return if (digits.length == 6) digits else null
}

@Composable
private fun OtpSixBoxField(
    textState: TextFieldState,
    palette: gg.rooftop.Rooftop.ui.theme.RooftopPalette,
    focusRequester: FocusRequester,
    refusedCode: String,
    onDone: () -> Unit,
) {
    val refused = refusedCode.isNotEmpty() && textState.text.toString() == refusedCode
    val otpContentType = remember {
        ContentType.SmsOtpCode + ContentType("emailOTPCode") + ContentType("2faAppOTPCode")
    }
    val lastRefused by rememberUpdatedState(refusedCode)
    val otpFilter = remember {
        InputTransformation {
            val raw = asCharSequence().toString()
            // A whole mail pasted holds the code among other words.
            val clean = extractSixDigitOtp(raw) ?: SignIn.nextCode(before = originalText.toString(), raw = raw, refusedCode = lastRefused)
            if (clean != raw) {
                replace(0, length, clean)
            }
        }
    }

    BasicTextField(
        state = textState,
        inputTransformation = otpFilter,
        lineLimits = TextFieldLineLimits.SingleLine,
        textStyle = TextStyle(color = Color.Transparent, fontSize = 18.sp),
        cursorBrush = SolidColor(Color.Transparent),
        keyboardOptions = KeyboardOptions(
            keyboardType = KeyboardType.Number,
            imeAction = ImeAction.Done,
            autoCorrectEnabled = false,
        ),
        onKeyboardAction = { onDone() },
        modifier = Modifier
            .fillMaxWidth()
            .focusRequester(focusRequester)
            .semantics { contentType = otpContentType },
        decorator = { innerTextField ->
            val current = textState.text.toString()
            Box(modifier = Modifier.fillMaxWidth()) {
                // Always compose innerTextField() with full-width visible bounds so Android AutofillManager
                // and Gboard see a real editable ViewStructure node and can anchor inline OTP suggestions.
                Box(
                    modifier = Modifier
                        .matchParentSize()
                        .alpha(0.01f),
                    contentAlignment = Alignment.CenterStart,
                ) {
                    innerTextField()
                }
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    for (i in 0 until SignIn.CODE_LENGTH) {
                        val ch = current.getOrNull(i)?.toString() ?: ""
                        val active = i == current.length
                        Box(
                            modifier = Modifier
                                .weight(1f)
                                .height(54.dp)
                                .background(palette.inputWell, RoundedCornerShape(12.dp))
                                .border(
                                    width = if (active) 1.8.dp else 1.dp,
                                    color = if (refused) palette.red else if (active) palette.accent else if (ch.isNotEmpty()) palette.accentSoft.copy(alpha = 0.55f) else palette.hairlineStrong,
                                    shape = RoundedCornerShape(12.dp),
                                ),
                            contentAlignment = Alignment.Center,
                        ) {
                            Text(
                                text = ch,
                                color = palette.t1,
                                fontFamily = RooftopBarlowFamily,
                                fontWeight = FontWeight.Bold,
                                fontSize = 22.sp,
                            )
                        }
                    }
                }
            }
        },
    )
}
