package gg.rooftop.Rooftop.ui.screens

import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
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
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.KeyboardArrowRight
import androidx.compose.material.icons.automirrored.rounded.Logout
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.DeleteForever
import androidx.compose.material.icons.rounded.Edit
import androidx.compose.material.icons.rounded.Group
import androidx.compose.material.icons.rounded.Hub
import androidx.compose.material.icons.rounded.Link
import androidx.compose.material.icons.rounded.Lock
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Security
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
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
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil.compose.AsyncImage
import gg.rooftop.Rooftop.BuildConfig
import gg.rooftop.Rooftop.core.model.SpaceEntry
import gg.rooftop.Rooftop.core.model.OFFICIAL_SLUG
import gg.rooftop.Rooftop.core.model.Category
import gg.rooftop.Rooftop.core.model.MediaUrls
import gg.rooftop.Rooftop.core.model.SERVER_ABOUT_MAX
import gg.rooftop.Rooftop.core.model.SERVER_NAME_MAX
import gg.rooftop.Rooftop.core.model.SERVER_RULES_MAX
import gg.rooftop.Rooftop.core.model.SERVER_RULE_MAX
import gg.rooftop.Rooftop.core.model.ServerChange
import gg.rooftop.Rooftop.core.model.buildServerInviteUrl
import gg.rooftop.Rooftop.core.model.canShareInvite
import gg.rooftop.Rooftop.core.model.isCustomSpaceSlug
import gg.rooftop.Rooftop.core.model.isPrivate
import gg.rooftop.Rooftop.core.model.oneLine
import gg.rooftop.Rooftop.core.model.rulesOf
import gg.rooftop.Rooftop.core.model.serverRights
import gg.rooftop.Rooftop.ui.ActiveSpaceState
import gg.rooftop.Rooftop.ui.components.DialogButton
import gg.rooftop.Rooftop.ui.components.DialogCancel
import gg.rooftop.Rooftop.ui.components.PageHeader
import gg.rooftop.Rooftop.ui.i18n.UiStrings
import gg.rooftop.Rooftop.ui.i18n.addServerWordsFor
import gg.rooftop.Rooftop.ui.i18n.leaveAbout
import gg.rooftop.Rooftop.ui.i18n.smallWordsFor
import gg.rooftop.Rooftop.ui.i18n.serverWordsFor
import gg.rooftop.Rooftop.ui.theme.LocalRooftopPalette

/** What is being written, in a window of its own: what the server tells meanwhile never touches it. */
internal data class Writing(
    val title: String,
    val text: String,
    val max: Int,
    val hint: String = "",
    val about: String = "",
    val lines: Int = 1,
    val mayBeEmpty: Boolean = false,
    /** null when nothing changes. */
    val change: (String) -> ServerChange?,
)

/**
 * Everything about a server that is set on a phone, on one page: the same parts, in the same order, as the iPhone's
 * (`ServerSettingsView.swift`). Each shows with its right alone. Emojis, away room and log are on the web and the desktop.
 */
@Composable
fun ServerSettingsScreen(
    space: ActiveSpaceState,
    strings: UiStrings,
    onBack: () -> Unit,
    onChange: (ServerChange, (String?) -> Unit) -> Unit,
    onPickLogo: (Uri, (String?) -> Unit) -> Unit,
    onSay: (String) -> Unit,
    hostingActions: HostingActions? = null,
) {
    val p = LocalRooftopPalette.current
    val words = serverWordsFor(strings)
    val clipboard = LocalClipboardManager.current
    val info = space.info
    val isOwner = space.members.any { it.id == space.meMemberId && it.admin }
    val rights = serverRights(space.caps, info, space.slug, isOwner = isOwner)
    val opened = remember { space.baseUrl }
    LaunchedEffect(space.baseUrl, rights.any) { if (space.baseUrl != opened || !rights.any) onBack() }

    val mainScrollState = rememberScrollState()
    var rolesOpen by remember { mutableStateOf(false) }
    if (rolesOpen && rights.roles) {
        ServerRolesScreen(
            space = space,
            strings = strings,
            onBack = { rolesOpen = false },
            onChange = onChange,
            onSay = onSay,
        )
        return
    }
    var hostingPage by remember { mutableStateOf<HostingSubPage?>(null) }
    val activeHostingPage = hostingPage
    if (activeHostingPage != null && rights.hosting && hostingActions != null) {
        HostingSettingsSubScreen(
            page = activeHostingPage,
            strings = strings,
            actions = hostingActions,
            onBack = { hostingPage = null },
            onSay = onSay,
        )
        return
    }

    var writing by remember { mutableStateOf<Writing?>(null) }
    var renaming by remember { mutableStateOf<Category?>(null) }
    var newCategory by remember { mutableStateOf(false) }
    var askDelete by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    fun ask(change: ServerChange) {
        busy = true
        onChange(change) { why ->
            busy = false
            if (why != null) onSay(why)
        }
    }
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri ->
        if (uri != null) {
            busy = true
            onPickLogo(uri) { why ->
                busy = false
                if (why != null) onSay(why)
            }
        }
    }

    Column(modifier = Modifier.fillMaxSize().background(p.s0).statusBarsPadding().navigationBarsPadding()) {
        PageHeader(words.title, strings.back, onBack) {
            if (busy) CircularProgressIndicator(color = p.accent, strokeWidth = 2.dp, modifier = Modifier.padding(end = 12.dp).size(18.dp))
        }

        Column(modifier = Modifier.fillMaxSize().verticalScroll(mainScrollState).padding(horizontal = 16.dp, vertical = 6.dp)) {
            if (rights.general) Part(words.general) {
                Row(modifier = Modifier.fillMaxWidth().padding(start = 14.dp, end = 6.dp, top = 10.dp, bottom = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                    LogoTile(info.name, MediaUrls.fileUrl(space.baseUrl, false, info.icon))
                    Spacer(Modifier.width(12.dp))
                    Text(words.logo, color = p.t1, fontSize = 15.sp, fontWeight = FontWeight.Medium, modifier = Modifier.weight(1f))
                    if (!info.icon.isNullOrBlank()) Act(words.remove, !busy) { ask(ServerChange.Logo(null)) }
                    Act(words.change, !busy) { picker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) }
                }
                Rule()
                ValueRow(words.name, info.name) {
                    writing = Writing(words.name, info.name, SERVER_NAME_MAX) { raw ->
                        oneLine(raw, SERVER_NAME_MAX).takeIf { it != space.info.name }?.let(ServerChange::Name)
                    }
                }
                Rule()
                ValueRow(words.about, info.about.orEmpty().ifBlank { words.aboutHint }) {
                    writing = Writing(words.about, info.about.orEmpty(), SERVER_ABOUT_MAX, words.aboutHint + "  [accent:★] [green:GG] [gold:⚡]", lines = 3, mayBeEmpty = true) { raw ->
                        oneLine(raw, SERVER_ABOUT_MAX).takeIf { it != info.about.orEmpty() }?.let(ServerChange::About)
                    }
                }
                Rule()
                ValueRow(words.rules, if (info.rules.isEmpty()) words.noRules else "${info.rules.size}", arrow = true) {
                    writing = Writing(
                        words.rules, info.rules.joinToString("\n"), SERVER_RULES_MAX * (SERVER_RULE_MAX + 1),
                        words.rulesHint, words.rulesAbout, lines = 8, mayBeEmpty = true,
                    ) { raw -> rulesOf(raw).takeIf { it != info.rules }?.let(ServerChange::Rules) }
                }
                if (rights.access) {
                    Rule()
                    Line(words.privateServer, words.inviteOnly) {
                        Switch(checked = info.isPrivate(), enabled = !busy, onCheckedChange = { ask(ServerChange.Access(it)) }, modifier = Modifier.padding(end = 8.dp))
                    }
                }
            }

            val mayShare = canShareInvite(info.access, space.inviteCode, space.caps?.createInvite == true)
            if (mayShare || rights.resetLink) Part(words.link) {
                val link = buildServerInviteUrl(
                    BuildConfig.ROOFTOP_SITE_URL,
                    space.slug,
                    space.inviteCode,
                    customBase = space.baseUrl.takeIf { isCustomSpaceSlug(space.slug) },
                )
                if (mayShare) IconRow(Icons.Rounded.Link, link.substringAfter("://"), end = {
                    Act(words.copy) {
                        clipboard.setText(AnnotatedString(link))
                        onSay(strings.inviteCopiedToast)
                    }
                })
                if (mayShare && rights.resetLink) Rule()
                if (rights.resetLink) IconRow(Icons.Rounded.Refresh, words.resetLink, enabled = !busy) { ask(ServerChange.NewLink(space.inviteCode)) }
            }

            if (rights.roles) {
                val isFr = strings == gg.rooftop.Rooftop.ui.i18n.FrStrings
                Part(if (isFr) "Rôles" else "Roles") {
                    IconRow(
                        Icons.Rounded.Security,
                        if (isFr) "Gérer les rôles et permissions (${space.roles.size})" else "Manage roles & permissions (${space.roles.size})",
                    ) { rolesOpen = true }
                }
            }

            if (rights.categories) Part(words.categories) {
                space.categories.sortedBy { it.position }.forEach { category ->
                    Row(
                        modifier = Modifier.fillMaxWidth().clickable { renaming = category }.padding(14.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(category.name, color = p.t1, fontSize = 15.sp, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                        Icon(Icons.Rounded.Edit, contentDescription = words.renameCategory, tint = p.t2, modifier = Modifier.size(18.dp))
                    }
                    Rule()
                }
                IconRow(Icons.Rounded.Add, words.newCategory) {
                    newCategory = true
                }
            }

            if (rights.bans) Part(words.banned) {
                val banned = space.members.filter { it.banned }.sortedBy { it.name.lowercase() }
                if (banned.isEmpty()) Text(words.noBans, color = p.t3, fontSize = 14.sp, modifier = Modifier.padding(14.dp))
                banned.forEachIndexed { i, member ->
                    if (i > 0) Rule()
                    Line(member.name) { Act(words.lift, !busy) { ask(ServerChange.Unban(member.id)) } }
                }
            }

            if (rights.hosting && hostingActions != null) {
                val isFr = strings == gg.rooftop.Rooftop.ui.i18n.FrStrings
                Part(if (isFr) "VPS auto-hébergé" else "Self-hosted VPS") {
                    IconRow(Icons.Rounded.Lock, if (isFr) "Connexion & SMTP" else "Login & SMTP") {
                        hostingPage = HostingSubPage.AUTH
                    }
                    Rule()
                    IconRow(Icons.Rounded.Group, if (isFr) "Comptes locaux" else "Local accounts") {
                        hostingPage = HostingSubPage.ACCOUNTS
                    }
                    Rule()
                    IconRow(Icons.Rounded.Hub, if (isFr) "Santé & mise à jour" else "Health & update") {
                        hostingPage = HostingSubPage.HEALTH
                    }
                }
            }

            if (rights.elsewhere) Text(words.elsewhere, color = p.t3, fontSize = 12.sp, modifier = Modifier.padding(start = 4.dp, end = 4.dp, top = 14.dp))

            if (rights.delete) Part(words.danger) {
                IconRow(Icons.Rounded.DeleteForever, words.delete, color = p.redHi) { askDelete = true }
            }
            Spacer(Modifier.height(24.dp))
        }
    }

    writing?.let { WritingDialog(it, strings, onChange) { writing = null } }
    if (rights.categories && (newCategory || renaming != null)) RoomSheet(space.channels, space.categories, renaming, strings, onChange, NEW_CATEGORY) {
        newCategory = false
        renaming = null
    }
    if (askDelete) DeleteDialog(words.deleteAsk, words.deleteAbout, words.delete, strings, { done -> onChange(ServerChange.Delete, done) }) { askDelete = false }
}

/** Closes once the server shows the change. Refused, it stays with what was written and says why. */
@Composable
internal fun WritingDialog(writing: Writing, strings: UiStrings, onChange: (ServerChange, (String?) -> Unit) -> Unit, onDismiss: () -> Unit) {
    val p = LocalRooftopPalette.current
    var text by remember(writing) { mutableStateOf(writing.text) }
    var busy by remember(writing) { mutableStateOf(false) }
    var error by remember(writing) { mutableStateOf<String?>(null) }
    AlertDialog(
        onDismissRequest = { if (!busy) onDismiss() },
        modifier = Modifier.imePadding(),
        containerColor = p.s1,
        titleContentColor = p.t1,
        title = { Text(writing.title, fontWeight = FontWeight.Bold) },
        text = {
            Column {
                OutlinedTextField(
                    value = text,
                    onValueChange = { text = it.take(writing.max) },
                    placeholder = { if (writing.hint.isNotEmpty()) Text(writing.hint) },
                    singleLine = writing.lines == 1,
                    minLines = minOf(writing.lines, 4),
                    maxLines = writing.lines,
                    enabled = !busy,
                    modifier = Modifier.fillMaxWidth(),
                )
                if (writing.about.isNotEmpty()) Text(writing.about, color = p.t3, fontSize = 12.sp, modifier = Modifier.padding(top = 8.dp))
                error?.let { Text(it, color = p.redHi, fontSize = 12.sp, modifier = Modifier.padding(top = 8.dp)) }
            }
        },
        confirmButton = {
            DialogButton(strings.save, enabled = !busy && (writing.mayBeEmpty || text.isNotBlank())) {
                val change = writing.change(text) ?: return@DialogButton onDismiss()
                busy = true
                error = null
                onChange(change) { why ->
                    busy = false
                    if (why == null) onDismiss() else error = why
                }
            }
        },
        dismissButton = { DialogCancel(strings.cancel, enabled = !busy, onClick = onDismiss) },
    )
}

/** What cannot be undone: asked once more, and closed once it is done. */
@Composable
internal fun DeleteDialog(ask: String, about: String, label: String, strings: UiStrings, onDelete: ((String?) -> Unit) -> Unit, icon: ImageVector = Icons.Rounded.DeleteForever, onDismiss: () -> Unit) {
    val p = LocalRooftopPalette.current
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    AlertDialog(
        onDismissRequest = { if (!busy) onDismiss() },
        containerColor = p.s1,
        titleContentColor = p.t1,
        icon = { Icon(icon, contentDescription = null, tint = p.red) },
        title = { Text(ask, fontWeight = FontWeight.Bold) },
        text = {
            Column {
                Text(about, color = p.t2, fontSize = 13.sp)
                error?.let { Text(it, color = p.redHi, fontSize = 12.sp, modifier = Modifier.padding(top = 8.dp)) }
            }
        },
        confirmButton = {
            DialogButton(label, enabled = !busy, danger = true, strong = true) {
                busy = true
                error = null
                onDelete { why ->
                    busy = false
                    if (why == null) onDismiss() else error = why
                }
            }
        },
        dismissButton = { DialogCancel(strings.cancel, enabled = !busy, onClick = onDismiss) },
    )
}

@Composable
internal fun LeaveServerDialog(entry: SpaceEntry, leads: Boolean, strings: UiStrings, onLeave: (String, (String?) -> Unit) -> Unit, onDismiss: () -> Unit) {
    val small = smallWordsFor(strings)
    val private = entry.access == "private" && entry.slug != OFFICIAL_SLUG
    DeleteDialog(
        ask = small.leaveAsk(entry.name),
        about = addServerWordsFor(strings).leaveAbout(private, leads),
        label = small.leave,
        strings = strings,
        onDelete = { done -> onLeave(entry.slug, done) },
        icon = Icons.AutoMirrored.Rounded.Logout,
        onDismiss = onDismiss,
    )
}

@Composable
internal fun LogoTile(name: String, url: String?, size: Dp = 42.dp) {
    val p = LocalRooftopPalette.current
    Box(modifier = Modifier.size(size).clip(RoundedCornerShape(if (size < 40.dp) 8.dp else 12.dp)).background(p.accent), contentAlignment = Alignment.Center) {
        Text(name.take(2).uppercase(), color = p.accentInk, fontWeight = FontWeight.Bold, fontSize = (size.value * 0.36f).sp, lineHeight = (size.value * 0.5f).sp)
        if (!url.isNullOrBlank()) AsyncImage(model = url, contentDescription = null, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize().background(p.s2))
    }
}

@Composable
internal fun ValueRow(title: String, value: String, arrow: Boolean = false, onClick: (() -> Unit)?) {
    val p = LocalRooftopPalette.current
    Row(modifier = (if (onClick != null) Modifier.clickable(onClick = onClick) else Modifier).fillMaxWidth().padding(14.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(title, color = p.t1, fontSize = 15.sp, fontWeight = FontWeight.Medium)
        Spacer(Modifier.width(16.dp))
        Box(modifier = Modifier.weight(1f), contentAlignment = Alignment.CenterEnd) {
            Text(value, color = p.t3, fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        if (arrow) Icon(Icons.AutoMirrored.Rounded.KeyboardArrowRight, contentDescription = null, tint = p.t3, modifier = Modifier.padding(start = 4.dp).size(18.dp))
    }
}

@Composable
internal fun IconRow(icon: ImageVector, label: String, color: Color? = null, enabled: Boolean = true, end: (@Composable () -> Unit)? = null, onClick: (() -> Unit)? = null) {
    val p = LocalRooftopPalette.current
    val room = if (end == null) Modifier.padding(14.dp) else Modifier.padding(start = 14.dp, end = 6.dp, top = 2.dp, bottom = 2.dp)
    Row(modifier = (if (onClick != null) Modifier.clickable(enabled = enabled, onClick = onClick) else Modifier).fillMaxWidth().then(room), verticalAlignment = Alignment.CenterVertically) {
        Icon(icon, contentDescription = null, tint = color ?: p.t2, modifier = Modifier.size(20.dp))
        Spacer(Modifier.width(12.dp))
        Text(label, color = color ?: p.t1, fontSize = 15.sp, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
        end?.invoke()
    }
}
