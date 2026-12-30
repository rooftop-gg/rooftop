package gg.rooftop.Rooftop.ui.screens

import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.MoreVert
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import gg.rooftop.Rooftop.core.model.AccountDevice
import gg.rooftop.Rooftop.core.model.Goodbye
import gg.rooftop.Rooftop.core.model.GoodbyeAnswer
import gg.rooftop.Rooftop.ui.LineEdit
import gg.rooftop.Rooftop.ui.RooftopUiState
import gg.rooftop.Rooftop.ui.SignIn
import gg.rooftop.Rooftop.ui.SignInRefusal
import gg.rooftop.Rooftop.ui.components.ConfirmDialog
import gg.rooftop.Rooftop.ui.components.DialogButton
import gg.rooftop.Rooftop.ui.components.DialogCancel
import gg.rooftop.Rooftop.ui.components.LineField
import gg.rooftop.Rooftop.ui.components.PageHeader
import gg.rooftop.Rooftop.ui.emptyListNotice
import gg.rooftop.Rooftop.ui.i18n.UiStrings
import gg.rooftop.Rooftop.ui.i18n.accountStringsFor
import gg.rooftop.Rooftop.ui.i18n.signInWordsFor
import gg.rooftop.Rooftop.ui.i18n.why
import gg.rooftop.Rooftop.ui.theme.LocalRooftopPalette

/** The name given to a device, or what it is. */
internal fun AccountDevice.title(): String = label.ifBlank {
    when (kind) {
        "ios" -> "iPhone"
        "android" -> "Android"
        "web" -> listOfNotNull(browser, os).filter { it.isNotBlank() }.joinToString(" · ")
        else -> os
    }.ifBlank { "Rooftop" }
}

/**
 * Everything about the account on one page: the same parts, in the same order, as on the web
 * (`src/app/settings/page.ts`), the desktop (`native/src/ui/settings/account`) and the iPhone (`AccountSettingsView.swift`).
 */
@Composable
fun AccountScreen(
    ui: RooftopUiState,
    strings: UiStrings,
    onBack: () -> Unit,
    onUpdateUsername: (String, (SignInRefusal?) -> Unit) -> Unit,
    onSetDmPrivacy: (String) -> Unit,
    onUnblockUser: (String) -> Unit,
    onUnlockVault: (String, (Boolean, String?) -> Unit) -> Unit,
    onResetVault: ((Boolean, String?) -> Unit) -> Unit,
    onCopyNotice: (String) -> Unit,
    onLoadDevices: () -> Unit,
    onRenameDevice: (String, String) -> Unit,
    onRevokeDevice: (String) -> Unit,
    onRevokeOtherDevices: () -> Unit,
    onSignOut: () -> Unit,
    onAskGoodbye: suspend () -> Goodbye?,
    onDeleteAccount: (GoodbyeAnswer, (Boolean, String?) -> Unit) -> Unit,
) {
    val p = LocalRooftopPalette.current
    val words = accountStringsFor(strings)
    val context = LocalContext.current
    var handle by rememberSaveable(stateSaver = LineEdit.Saver) { mutableStateOf(LineEdit()) }
    var renaming by remember { mutableStateOf<AccountDevice?>(null) }
    var askSignOut by remember { mutableStateOf(false) }
    var askDelete by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) { onLoadDevices() }

    Column(modifier = Modifier.fillMaxSize().background(p.s0).statusBarsPadding().navigationBarsPadding()) {
        PageHeader(words.title, strings.back, onBack)

        Column(modifier = Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 6.dp)) {
            Part(words.signIn) {
                Line(words.email, ui.account.email.orEmpty())
                Rule()
                val name = ui.account.name.orEmpty()
                if (!handle.open) {
                    Line(words.username, "@$name") { Act(words.edit) { handle = LineEdit.of(name) } }
                } else {
                    Column(modifier = Modifier.padding(start = 14.dp, end = 6.dp, top = 10.dp, bottom = 12.dp)) {
                        val door = signInWordsFor(strings)
                        Text(words.username, color = p.t1, fontSize = 15.sp, fontWeight = FontWeight.Medium, modifier = Modifier.padding(bottom = 6.dp))
                        LineField(
                            edit = handle,
                            shown = name,
                            label = words.username,
                            max = SignIn.PSEUDO_MAX,
                            cancel = strings.cancel,
                            hint = door.nameRule,
                            keyboard = KeyboardOptions(autoCorrectEnabled = false, keyboardType = KeyboardType.Ascii),
                            focused = true,
                            canSend = SignIn.pseudoFits(handle.text.trim()),
                            onEdit = { handle = it },
                            onSend = {
                                if (handle.text.trim() == name) handle = LineEdit() else {
                                    handle = handle.sent()
                                    onUpdateUsername(handle.text) { refusal -> handle = handle.answered(refusal?.let { door.why(it) }) }
                                }
                            },
                        )
                    }
                }
            }

            Part(words.privacy) {
                Column(modifier = Modifier.padding(top = 12.dp, bottom = 6.dp)) {
                    Text(words.whoCanWrite, color = p.t1, fontSize = 15.sp, fontWeight = FontWeight.Medium, modifier = Modifier.padding(horizontal = 14.dp))
                    Text(words.whoCanWriteAbout, color = p.t3, fontSize = 12.sp, modifier = Modifier.padding(horizontal = 14.dp))
                    listOf("friends" to words.friendsOnly, "private_servers" to words.privateServers, "servers" to words.sharedServers, "everyone" to words.everyone).forEach { (mode, label) ->
                        Row(
                            modifier = Modifier.fillMaxWidth().clickable(enabled = ui.dmPrivacy != null) { onSetDmPrivacy(mode) }.padding(horizontal = 4.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            RadioButton(selected = ui.dmPrivacy == mode, onClick = null, modifier = Modifier.padding(10.dp))
                            Text(label, color = p.t1, fontSize = 14.sp)
                        }
                    }
                }
                Rule()
                if (ui.blockedUsers.isEmpty()) {
                    Line(words.blockedPeople, words.noneBlocked)
                } else {
                    Text(words.blockedPeople, color = p.t3, fontSize = 12.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(start = 14.dp, top = 10.dp))
                    ui.blockedUsers.forEach { person -> Line(person.shownName) { Act(strings.unblockUser) { onUnblockUser(person.id) } } }
                }
            }

            Spacer(Modifier.height(18.dp))
            E2eeVaultCard(
                vaultState = ui.e2eeVaultState,
                recoveryKey = ui.e2eeRecoveryKey,
                isFrench = ui.language.startsWith("fr"),
                onUnlockVault = onUnlockVault,
                onResetVault = onResetVault,
                onCopyNotice = onCopyNotice,
            )

            val devices = ui.devices.filter { it.kind != "agent" }
            Part(words.devices) {
                if (devices.isEmpty()) {
                    Text(emptyListNotice(ui.devicesLoad, strings), color = p.t3, fontSize = 14.sp, modifier = Modifier.padding(14.dp))
                }
                devices.forEachIndexed { i, device ->
                    if (i > 0) Rule()
                    Line(device.title(), if (device.current) strings.thisPhone else device.location ?: device.version.orEmpty(), if (device.current) p.green else p.t3) {
                        DeviceMenu(words.rename, strings.revoke.takeIf { !device.current }, device.title(), { renaming = device }, { onRevokeDevice(device.id) })
                    }
                }
                if (devices.any { !it.current }) {
                    Rule()
                    Danger(words.signOutOthers, onRevokeOtherDevices)
                }
            }

            Part(words.application) {
                Text(
                    words.rules,
                    color = p.t1,
                    fontSize = 15.sp,
                    fontWeight = FontWeight.Medium,
                    modifier = Modifier.fillMaxWidth()
                        .clickable { runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("https://rooftop.gg/rules"))) } }
                        .padding(14.dp),
                )
            }

            Part(words.dangerZone) {
                Danger(strings.signOut) { askSignOut = true }
                Rule()
                Danger(strings.deleteAccount) { askDelete = true }
            }
            Spacer(Modifier.height(24.dp))
        }
    }

    renaming?.let { device ->
        var name by remember(device.id) { mutableStateOf(device.label) }
        AlertDialog(
            onDismissRequest = { renaming = null },
            containerColor = p.s1,
            titleContentColor = p.t1,
            title = { Text(words.deviceName, fontWeight = FontWeight.Bold) },
            text = { OutlinedTextField(value = name, onValueChange = { name = it.take(32) }, placeholder = { Text(device.title()) }, singleLine = true, modifier = Modifier.fillMaxWidth()) },
            confirmButton = {
                DialogButton(strings.save) {
                    onRenameDevice(device.id, name)
                    renaming = null
                }
            },
            dismissButton = { DialogCancel(strings.cancel) { renaming = null } },
        )
    }

    if (askSignOut) {
        ConfirmDialog(
            title = words.signOutAsk,
            label = strings.signOut,
            cancel = strings.cancel,
            onConfirm = {
                askSignOut = false
                onSignOut()
            },
            onDismiss = { askSignOut = false },
        )
    }

    if (askDelete) GoodbyeSheet(strings, onAskGoodbye, onDeleteAccount) { askDelete = false }
}

@Composable
internal fun Part(title: String, content: @Composable () -> Unit) {
    val p = LocalRooftopPalette.current
    Text(title, color = p.t3, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(start = 4.dp, top = 18.dp, bottom = 6.dp))
    SettingsCardGroup(content)
}

@Composable
internal fun Rule() = HorizontalDivider(color = LocalRooftopPalette.current.hairline, modifier = Modifier.padding(start = 14.dp))

@Composable
internal fun Line(title: String, about: String = "", aboutColor: Color? = null, end: @Composable () -> Unit = {}) {
    val p = LocalRooftopPalette.current
    Row(modifier = Modifier.fillMaxWidth().padding(start = 14.dp, end = 6.dp, top = 10.dp, bottom = 10.dp), verticalAlignment = Alignment.CenterVertically) {
        Column(modifier = Modifier.weight(1f)) {
            Text(title, color = p.t1, fontSize = 15.sp, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (about.isNotBlank()) Text(about, color = aboutColor ?: p.t3, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        end()
    }
}

@Composable
internal fun Act(label: String, enabled: Boolean = true, onClick: () -> Unit) {
    TextButton(onClick = onClick, enabled = enabled) { Text(label, color = LocalRooftopPalette.current.accentSoft, style = MaterialTheme.typography.titleSmall) }
}

@Composable
internal fun Danger(label: String, onClick: () -> Unit) {
    Text(
        label,
        color = LocalRooftopPalette.current.redHi,
        fontSize = 15.sp,
        fontWeight = FontWeight.Medium,
        modifier = Modifier.fillMaxWidth().clickable(onClick = onClick).padding(14.dp),
    )
}

@Composable
private fun DeviceMenu(rename: String, revoke: String?, device: String, onRename: () -> Unit, onRevoke: () -> Unit) {
    val p = LocalRooftopPalette.current
    var open by remember { mutableStateOf(false) }
    Box {
        IconButton(onClick = { open = true }) { Icon(Icons.Rounded.MoreVert, contentDescription = device, tint = p.t2) }
        DropdownMenu(expanded = open, onDismissRequest = { open = false }, containerColor = p.s2) {
            DropdownMenuItem(text = { Text(rename, color = p.t1) }, onClick = { open = false; onRename() })
            if (revoke != null) DropdownMenuItem(text = { Text(revoke, color = p.redHi) }, onClick = { open = false; onRevoke() })
        }
    }
}
