package gg.rooftop.Rooftop.ui.screens

import android.text.format.DateFormat
import android.text.format.DateUtils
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
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.DeleteForever
import androidx.compose.material.icons.rounded.Group
import androidx.compose.material.icons.rounded.Link
import androidx.compose.material.icons.rounded.Notifications
import androidx.compose.material.icons.rounded.NotificationsOff
import androidx.compose.material.icons.rounded.Public
import androidx.compose.material.icons.rounded.Schedule
import androidx.compose.material.icons.rounded.UnfoldMore
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import gg.rooftop.Rooftop.BuildConfig
import gg.rooftop.Rooftop.core.model.ROOM_TOPIC_MAX
import gg.rooftop.Rooftop.core.model.RoomCut
import gg.rooftop.Rooftop.core.model.RoomNotify
import gg.rooftop.Rooftop.core.model.RoomWho
import gg.rooftop.Rooftop.core.model.SERVER_NAME_MAX
import gg.rooftop.Rooftop.core.model.ServerChange
import gg.rooftop.Rooftop.core.model.isAway
import gg.rooftop.Rooftop.core.model.buildServerInviteUrl
import gg.rooftop.Rooftop.core.model.cutUntil
import gg.rooftop.Rooftop.core.model.isCustomSpaceSlug
import gg.rooftop.Rooftop.core.model.modeAt
import gg.rooftop.Rooftop.core.model.oneLine
import gg.rooftop.Rooftop.core.model.roomLink
import gg.rooftop.Rooftop.core.model.roomRights
import gg.rooftop.Rooftop.ui.RooftopUiState
import gg.rooftop.Rooftop.ui.components.PageHeader
import gg.rooftop.Rooftop.ui.i18n.UiStrings
import gg.rooftop.Rooftop.ui.i18n.roomWordsFor
import gg.rooftop.Rooftop.ui.i18n.serverWordsFor
import gg.rooftop.Rooftop.ui.theme.LocalRooftopPalette
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlinx.coroutines.delay

/**
 * Everything about a room that is set on a phone, on one page: the same parts, in the same order, as the iPhone's
 * (`RoomSettingsView.swift`). Each shows with its right alone; what rings and the link are everyone's.
 */
@Composable
fun RoomSettingsScreen(
    onBanner: (String, String, ByteArray, (String?) -> Unit) -> Unit,
    roomId: String,
    ui: RooftopUiState,
    strings: UiStrings,
    onBack: () -> Unit,
    onChange: (ServerChange, (String?) -> Unit) -> Unit,
    onNotify: (RoomNotify, Long?) -> Unit,
    onUncut: () -> Unit,
    onSay: (String) -> Unit,
) {
    val p = LocalRooftopPalette.current
    val words = roomWordsFor(strings)
    val server = serverWordsFor(strings)
    val clipboard = LocalClipboardManager.current
    val space = ui.activeSpace
    val room = space.channels.firstOrNull { it.id == roomId }
    val opened = remember { space.baseUrl }
    LaunchedEffect(space.baseUrl, room == null) { if (space.baseUrl != opened || room == null) onBack() }
    if (room == null) return
    val rights = roomRights(room, space.info)

    var writing by remember { mutableStateOf<Writing?>(null) }
    var askDelete by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    fun ask(change: ServerChange) {
        busy = true
        onChange(change) { why ->
            busy = false
            if (why != null) onSay(why)
        }
    }

    val pref = ui.roomPrefs[roomId]
    // Moves when a cut ends, so that the page says so.
    var now by remember(pref) { mutableLongStateOf(System.currentTimeMillis()) }
    val cut = pref?.cutUntil(now)
    LaunchedEffect(cut) {
        if (cut != null) {
            delay(cut - System.currentTimeMillis() + 50)
            now = System.currentTimeMillis()
        }
    }

    Column(modifier = Modifier.fillMaxSize().background(p.s0).statusBarsPadding().navigationBarsPadding()) {
        PageHeader(words.title, strings.back, onBack) {
            if (busy) CircularProgressIndicator(color = p.accent, strokeWidth = 2.dp, modifier = Modifier.padding(end = 12.dp).size(18.dp))
        }

        Column(modifier = Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 6.dp)) {
            if (rights.rename || rights.topic) Part(words.room) {
                ValueRow(server.name, room.name, onClick = if (!rights.rename) null else {
                    {
                        writing = Writing(server.name, room.name, SERVER_NAME_MAX) { raw ->
                            oneLine(raw, SERVER_NAME_MAX).takeIf { it != room.name }?.let { ServerChange.RenameRoom(room.id, it) }
                        }
                    }
                })
                Rule()
                val topic = room.topic.orEmpty()
                ValueRow(words.topic, topic.ifBlank { words.noTopic }, onClick = if (!rights.topic) null else {
                    {
                        writing = Writing(words.topic, topic, ROOM_TOPIC_MAX, words.topicHint, lines = 3, mayBeEmpty = true) { raw ->
                            oneLine(raw, ROOM_TOPIC_MAX).takeIf { it != topic }?.let { ServerChange.Topic(room.id, it) }
                        }
                    }
                })
            }

            if (rights.topic && !room.isAway(space.info) && opened == space.baseUrl) {
                androidx.compose.runtime.key(opened, room.id) {
                    Part(words.banner) {
                        RoomBannerPicker(strings, busy, onSay) { bytes ->
                            busy = true
                            onBanner(opened, room.id, bytes) { why ->
                                busy = false
                                if (why != null) onSay(why)
                            }
                        }
                        if (!room.banner.isNullOrBlank()) {
                            Act(server.remove, !busy) { ask(ServerChange.Banner(room.id, null)) }
                        }
                    }
                }
            }

            Part(words.notifications) {
                val modes = listOf(RoomNotify.ALL to words.allMessages, RoomNotify.MENTIONS to words.mentions, RoomNotify.MUTED to words.muted)
                val mode = pref?.modeAt(now) ?: ui.usualNotify
                Choice(Icons.Rounded.Notifications, words.notifyMe, modes.first { it.first == mode }.second, modes.map { (one, label) -> label to { onNotify(one, null) } })
                Rule()
                val lengths = listOf(RoomCut.QUARTER to words.quarter, RoomCut.HOUR to words.hour, RoomCut.NIGHT to words.night, RoomCut.TOMORROW to words.tomorrow)
                Choice(
                    Icons.Rounded.NotificationsOff,
                    words.cutFor,
                    if (cut == null) words.no else "${words.mutedUntil} ${hourOf(cut, ui.language)}",
                    listOf(words.no to { if (cut != null) onUncut() }) +
                        lengths.map { (length, label) -> label to { onNotify(RoomNotify.MUTED, length.end(System.currentTimeMillis())) } },
                )
            }

            if (rights.link) Part(words.link) {
                val link = roomLink(buildServerInviteUrl(BuildConfig.ROOFTOP_SITE_URL, space.slug, space.inviteCode, space.baseUrl.takeIf { isCustomSpaceSlug(space.slug) }), room)
                // Its room and its keys are in what is copied: on screen they would hide the server's name.
                IconRow(Icons.Rounded.Link, link.substringAfter("://").substringBefore('#'), end = {
                    Act(server.copy) {
                        clipboard.setText(AnnotatedString(link))
                        onSay(words.linkCopied)
                    }
                })
            }

            if (rights.access) Part(words.access) {
                val who = RoomWho.of(room.access)
                val all = listOf(RoomWho.ALL to words.wholeServer, RoomWho.ROLES to words.chosenRoles)
                Choice(
                    Icons.Rounded.Group, words.whoComesIn, all.firstOrNull { it.first == who }?.second ?: words.chosenRoles,
                    all
                        .map { (one, label) -> label to { if (one != who) ask(ServerChange.Who(room.id, one)) } },
                    enabled = rights.changeWho && !busy,
                )
            }
            if (rights.access) RoomAccessParts(room, ui, words, busy = busy, onChange = ::ask)

            if (rights.bans) Part(words.banned) {
                val banned = room.bans.mapNotNull { id -> space.members.firstOrNull { it.id == id } }
                if (banned.isEmpty()) Text(words.noBans, color = p.t3, fontSize = 14.sp, modifier = Modifier.padding(14.dp))
                banned.forEachIndexed { i, member ->
                    if (i > 0) Rule()
                    Line(member.name) { Act(words.unban, !busy) { ask(ServerChange.UnbanFromRoom(room.id, member.id)) } }
                }
            }

            if (rights.elsewhere) Text(words.elsewhere, color = p.t3, fontSize = 12.sp, modifier = Modifier.padding(start = 4.dp, end = 4.dp, top = 14.dp))

            if (rights.delete) Part(server.danger) {
                IconRow(Icons.Rounded.DeleteForever, words.delete, color = p.redHi) { askDelete = true }
            }
            Spacer(Modifier.height(24.dp))
        }
    }

    writing?.let { WritingDialog(it, strings, onChange) { writing = null } }
    if (askDelete) {
        DeleteDialog(words.deleteAsk, words.deleteAbout, words.delete, strings, { done -> onChange(ServerChange.DeleteRoom(room.id), done) }) { askDelete = false }
    }
}

/** The day too, when it is not today. */
private fun hourOf(at: Long, language: String): String {
    val locale = Locale.forLanguageTag(language)
    val pattern = DateFormat.getBestDateTimePattern(locale, if (DateUtils.isToday(at)) "jmm" else "EEEjmm")
    return SimpleDateFormat(pattern, locale).format(Date(at))
}

/** One of a few, picked in a menu at the end of its row. */
@Composable
private fun Choice(icon: ImageVector, label: String, value: String, options: List<Pair<String, () -> Unit>>, enabled: Boolean = true) {
    val p = LocalRooftopPalette.current
    var open by remember { mutableStateOf(false) }
    Row(modifier = Modifier.fillMaxWidth().clickable(enabled = enabled) { open = true }.padding(14.dp), verticalAlignment = Alignment.CenterVertically) {
        Icon(icon, contentDescription = null, tint = p.t2, modifier = Modifier.size(20.dp))
        Spacer(Modifier.width(12.dp))
        Text(label, color = p.t1, fontSize = 15.sp, fontWeight = FontWeight.Medium)
        Spacer(Modifier.width(16.dp))
        Box(modifier = Modifier.weight(1f), contentAlignment = Alignment.CenterEnd) {
            // The menu opens under the value, not under the empty space before it.
            Box {
                Text(value, color = p.t3, fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                DropdownMenu(expanded = open, onDismissRequest = { open = false }, containerColor = p.s2) {
                    options.forEach { (name, pick) ->
                        DropdownMenuItem(text = { Text(name, color = if (name == value) p.accentSoft else p.t1) }, onClick = { open = false; pick() })
                    }
                }
            }
        }
        if (enabled) Icon(Icons.Rounded.UnfoldMore, contentDescription = null, tint = p.t3, modifier = Modifier.padding(start = 4.dp).size(18.dp))
    }
}

/** Quick bottom sheet to switch a channel's notification mode (`All` / `@mentions` / `Muted` + snooze durations). */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun RoomNotifySheet(
    roomId: String,
    ui: RooftopUiState,
    strings: UiStrings,
    onNotify: (RoomNotify, Long?) -> Unit,
    onUncut: () -> Unit,
    onDismiss: () -> Unit,
) {
    val p = LocalRooftopPalette.current
    val words = roomWordsFor(strings)
    val now = System.currentTimeMillis()
    val pref = ui.roomPrefs[roomId]
    val mode = pref?.modeAt(now) ?: ui.usualNotify
    val cut = pref?.cutUntil(now)
    val isMuted = cut != null || mode == RoomNotify.MUTED

    ModalBottomSheet(onDismissRequest = onDismiss, containerColor = p.s1) {
        Column(modifier = Modifier.fillMaxWidth().navigationBarsPadding().padding(bottom = 16.dp)) {
            Text(
                words.notifications,
                color = p.t1,
                fontWeight = FontWeight.Bold,
                fontSize = 16.sp,
                modifier = Modifier.padding(horizontal = 20.dp, vertical = 8.dp),
            )
            NotifySheetOption(
                icon = Icons.Rounded.Notifications,
                label = words.allMessages,
                selected = !isMuted && mode == RoomNotify.ALL,
            ) { onNotify(RoomNotify.ALL, null); onDismiss() }
            NotifySheetOption(
                icon = Icons.Rounded.Notifications,
                label = words.mentions,
                selected = !isMuted && mode == RoomNotify.MENTIONS,
            ) { onNotify(RoomNotify.MENTIONS, null); onDismiss() }
            HorizontalDivider(color = p.hairline, modifier = Modifier.padding(vertical = 6.dp))
            if (isMuted) {
                NotifySheetOption(
                    icon = Icons.Rounded.Notifications,
                    label = if (cut != null) "${words.mutedUntil} ${hourOf(cut, ui.language)} · ${words.no}" else words.allMessages,
                    selected = false,
                ) { onUncut(); onDismiss() }
            } else {
                val lengths = listOf(
                    RoomCut.QUARTER to words.quarter,
                    RoomCut.HOUR to words.hour,
                    RoomCut.NIGHT to words.night,
                    RoomCut.TOMORROW to words.tomorrow,
                )
                lengths.forEach { (length, label) ->
                    NotifySheetOption(
                        icon = Icons.Rounded.Schedule,
                        label = "${words.cutFor} · $label",
                        selected = false,
                    ) { onNotify(RoomNotify.MUTED, length.end(System.currentTimeMillis())); onDismiss() }
                }
                NotifySheetOption(
                    icon = Icons.Rounded.NotificationsOff,
                    label = words.muted,
                    selected = false,
                ) { onNotify(RoomNotify.MUTED, null); onDismiss() }
            }
        }
    }
}

@Composable
private fun NotifySheetOption(
    icon: ImageVector,
    label: String,
    selected: Boolean,
    onClick: () -> Unit,
) {
    val p = LocalRooftopPalette.current
    Row(
        modifier = Modifier.fillMaxWidth().clickable(onClick = onClick).padding(horizontal = 20.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(icon, contentDescription = null, tint = if (selected) p.accent else p.t2, modifier = Modifier.size(20.dp))
        Spacer(Modifier.width(12.dp))
        Text(
            label,
            color = if (selected) p.accent else p.t1,
            fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
            fontSize = 15.sp,
            modifier = Modifier.weight(1f),
        )
        if (selected) {
            Icon(Icons.Rounded.Check, contentDescription = null, tint = p.accent, modifier = Modifier.size(18.dp))
        }
    }
}
