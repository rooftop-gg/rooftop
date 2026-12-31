package gg.rooftop.Rooftop.ui.screens

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ExitToApp
import androidx.compose.material.icons.automirrored.rounded.PhoneMissed
import androidx.compose.material.icons.automirrored.rounded.VolumeUp
import androidx.compose.material.icons.rounded.AttachFile
import androidx.compose.material.icons.rounded.Block
import androidx.compose.material.icons.rounded.Bolt
import androidx.compose.material.icons.rounded.Call
import androidx.compose.material.icons.rounded.ChatBubbleOutline
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.GifBox
import androidx.compose.material.icons.rounded.GraphicEq
import androidx.compose.material.icons.rounded.GroupAdd
import androidx.compose.material.icons.rounded.Groups
import androidx.compose.material.icons.rounded.Image
import androidx.compose.material.icons.rounded.Lock
import androidx.compose.material.icons.rounded.MarkChatRead
import androidx.compose.material.icons.rounded.MarkChatUnread
import androidx.compose.material.icons.rounded.NotificationsActive
import androidx.compose.material.icons.rounded.NotificationsOff
import androidx.compose.material.icons.rounded.Person
import androidx.compose.material.icons.rounded.PersonAdd
import androidx.compose.material.icons.rounded.PersonRemove
import androidx.compose.material.icons.rounded.PushPin
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material.icons.rounded.Videocam
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Checkbox
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.SwipeToDismissBox
import androidx.compose.material3.SwipeToDismissBoxValue
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.material3.rememberSwipeToDismissBoxState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import gg.rooftop.Rooftop.core.model.Group
import gg.rooftop.Rooftop.core.model.LastNotePreview
import gg.rooftop.Rooftop.core.model.MediaUrls
import gg.rooftop.Rooftop.core.model.Person
import gg.rooftop.Rooftop.ui.DecryptedPreview
import gg.rooftop.Rooftop.ui.Drafts
import gg.rooftop.Rooftop.ui.PersonStep
import gg.rooftop.Rooftop.ui.PersonTarget
import gg.rooftop.Rooftop.ui.RooftopUiState
import gg.rooftop.Rooftop.ui.components.AvatarView
import gg.rooftop.Rooftop.ui.components.DialogButton
import gg.rooftop.Rooftop.ui.components.DialogCancel
import gg.rooftop.Rooftop.ui.components.Kind
import gg.rooftop.Rooftop.ui.components.SheetButton
import gg.rooftop.Rooftop.ui.components.Trouble
import gg.rooftop.Rooftop.ui.i18n.memberCount
import gg.rooftop.Rooftop.ui.i18n.MessagesStrings
import gg.rooftop.Rooftop.ui.i18n.UiStrings
import gg.rooftop.Rooftop.ui.i18n.messagesStringsFor
import gg.rooftop.Rooftop.ui.i18n.smallWordsFor
import gg.rooftop.Rooftop.ui.statusWord
import gg.rooftop.Rooftop.ui.theme.LocalRooftopPalette
import java.text.DateFormat
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Date
import java.util.Locale

private val COLLAPSE_WS_RE = Regex("[\\r\\n\\t]+")

/**
 * mobile conversation entry unified mobile conversation entry:
 * pinned first -> latest message timestamp (`lastAt`) descending -> in voice/call -> online -> name.
 */
internal sealed interface ConversationListItem {
    val key: String
    val pinned: Boolean
    val unread: Int
    val lastAt: Long
    val activeTier: Int
    val sortName: String

    data class GroupItem(
        val group: Group,
        override val pinned: Boolean,
        override val lastAt: Long,
        val inCall: Boolean,
        val title: String,
    ) : ConversationListItem {
        override val key: String get() = group.id
        override val unread: Int get() = group.unread
        override val activeTier: Int get() = if (inCall) 0 else 1
        override val sortName: String get() = title.lowercase()
    }

    data class FriendItem(
        val person: Person,
        override val pinned: Boolean,
        override val lastAt: Long,
        val inCall: Boolean,
    ) : ConversationListItem {
        override val key: String get() = person.id
        override val unread: Int get() = person.unread
        override val activeTier: Int get() = when {
            inCall || (person.online && person.where?.room != null) -> 0
            person.online -> 1
            else -> 2
        }
        override val sortName: String get() = person.shownName.lowercase()
    }
}

internal fun orderRecentConversations(
    friends: List<Person>,
    groups: List<Group>,
    dmLastNoteAt: Map<String, Long> = emptyMap(),
    activeCallIds: Set<String> = emptySet(),
    meAccountId: String?,
    pinnedIds: Set<String> = emptySet(),
    hiddenIds: Set<String> = emptySet(),
): List<ConversationListItem> {
    val entries = ArrayList<ConversationListItem>(friends.size + groups.size)
    for (g in groups) {
        if (g.id in hiddenIds) continue
        val lastAt = maxOf(g.lastAt, dmLastNoteAt[g.id] ?: 0L)
        entries += ConversationListItem.GroupItem(g, g.id in pinnedIds, lastAt, g.id in activeCallIds, g.displayTitle(meAccountId))
    }
    for (f in friends) {
        if (f.id in hiddenIds) continue
        val lastAt = maxOf(f.lastAt, dmLastNoteAt[f.id] ?: 0L)
        entries += ConversationListItem.FriendItem(f, f.id in pinnedIds, lastAt, f.id in activeCallIds)
    }
    return entries.sortedWith(
        compareBy<ConversationListItem> { if (it.pinned) 0 else 1 }
            .thenByDescending { it.lastAt }
            .thenBy { it.activeTier }
            .thenBy { it.sortName },
    )
}

/** Smart compact timestamp respecting locale & 11 shipped languages: today -> local time, yesterday -> localized, < 7d -> weekday, older -> day/month. */
internal fun formatConversationTime(
    epochMs: Long,
    nowMs: Long = System.currentTimeMillis(),
    locale: Locale = Locale.getDefault(),
    yesterdayLabel: String? = null,
): String {
    if (epochMs <= 0L) return ""
    val calNow = Calendar.getInstance(locale).apply { timeInMillis = nowMs }
    val calAt = Calendar.getInstance(locale).apply { timeInMillis = epochMs }
    val startNow = (calNow.clone() as Calendar).apply {
        set(Calendar.HOUR_OF_DAY, 0); set(Calendar.MINUTE, 0); set(Calendar.SECOND, 0); set(Calendar.MILLISECOND, 0)
    }
    val startAt = (calAt.clone() as Calendar).apply {
        set(Calendar.HOUR_OF_DAY, 0); set(Calendar.MINUTE, 0); set(Calendar.SECOND, 0); set(Calendar.MILLISECOND, 0)
    }
    val dayDiff = Math.round((startNow.timeInMillis - startAt.timeInMillis).toDouble() / 86_400_000.0).toInt()
    if (dayDiff == 0) {
        return DateFormat.getTimeInstance(DateFormat.SHORT, locale).format(Date(epochMs))
    }
    if (dayDiff == 1) {
        return yesterdayLabel ?: when (locale.language) {
            "fr" -> "Hier"
            "es" -> "Ayer"
            "pt" -> "Ontem"
            "de" -> "Gestern"
            "ja" -> "昨日"
            "zh" -> "昨天"
            "ar" -> "أمس"
            else -> "Yesterday"
        }
    }
    if (dayDiff in 2..6) {
        return SimpleDateFormat("EEE", locale).format(Date(epochMs))
            .replace(".", "")
            .replaceFirstChar { it.titlecase(locale) }
    }
    val sameYear = calNow.get(Calendar.YEAR) == calAt.get(Calendar.YEAR)
    val pattern = if (sameYear) "d MMM" else "d MMM yy"
    return SimpleDateFormat(pattern, locale).format(Date(epochMs))
}

private sealed interface ConversationSheetTarget {
    data class FriendTarget(val person: Person) : ConversationSheetTarget
    data class GroupTarget(val group: Group, val title: String) : ConversationSheetTarget
}

private data class ResolvedPreview(
    val prefix: String? = null,
    val prefixColor: Color? = null,
    val icon: ImageVector? = null,
    val iconColor: Color? = null,
    val body: String = "",
    val bodyColor: Color,
    val italic: Boolean = false,
)

@OptIn(ExperimentalMaterial3Api::class, ExperimentalFoundationApi::class)
@Composable
fun MessagesScreen(
    ui: RooftopUiState,
    frontUrl: String,
    strings: UiStrings,
    drafts: Drafts = remember { Drafts() },
    onOpenDm: (String) -> Unit,
    /** A voice room in one tap, its link copied; answers why when there is none. */
    onStartVoice: (done: (String?) -> Unit) -> Unit,
    onAddFriend: (String) -> Unit,
    onAcceptFriend: (String) -> Unit,
    onRemoveFriend: (String) -> Unit,
    onHandleDmRequest: (String, String) -> Unit,
    onCreateGroup: (List<String>, String) -> Unit,
    onToggleDmPin: (String) -> Unit = {},
    onToggleDmMute: (String) -> Unit = {},
    onToggleDmRead: (String) -> Unit = {},
    onOpenPerson: (PersonTarget) -> Unit = {},
    onLeaveGroup: (String) -> Unit = {},
    onOpenFeedback: () -> Unit = {},
) {
    val p = LocalRooftopPalette.current
    val msgStrings = remember(ui.language) { messagesStringsFor(ui.language) }
    val rowLocale = remember(ui.language) {
        if (ui.language.isNotBlank()) Locale.forLanguageTag(ui.language) else Locale.getDefault()
    }
    var subTab by remember { mutableIntStateOf(0) } // 0 = Chats, 1 = Friends
    var searchQuery by remember { mutableStateOf("") }
    val chatsListState = rememberLazyListState()
    val friendsListState = rememberLazyListState()
    LaunchedEffect(searchQuery) {
        if (searchQuery.isNotEmpty()) {
            chatsListState.scrollToItem(0)
            friendsListState.scrollToItem(0)
        }
    }
    var showAddFriend by remember { mutableStateOf(false) }
    var showNewGroup by remember { mutableStateOf(false) }
    var menuTarget by remember { mutableStateOf<ConversationSheetTarget?>(null) }
    var confirmLeaveGroup by remember { mutableStateOf<Group?>(null) }

    val pinnedIds = remember(ui.dmPrefs) {
        ui.dmPrefs.values.filter { it.pinned }.map { it.withId }.toSet()
    }
    val hiddenIds = remember(ui.dmPrefs) {
        ui.dmPrefs.values.filter { it.hidden }.map { it.withId }.toSet()
    }
    val todayBucket = remember { System.currentTimeMillis() / 86_400_000L }

    fun isMuted(id: String): Boolean = ui.dmPrefs[id]?.isMutedNow() == true

    fun mediaMeta(kind: String, count: Int): Pair<ImageVector, String> {
        val (icon, base) = when (kind) {
            "image" -> Icons.Rounded.Image to msgStrings.photo
            "video" -> Icons.Rounded.Videocam to msgStrings.video
            "audio" -> Icons.Rounded.GraphicEq to msgStrings.audio
            else -> Icons.Rounded.AttachFile to msgStrings.file
        }
        return icon to (if (count > 1) "$base ($count)" else base)
    }

    fun resolvePreview(
        id: String,
        isGroup: Boolean,
        serverPreview: LastNotePreview?,
        fallbackSubtitle: String,
        fallbackAccent: Boolean,
    ): ResolvedPreview {
        val typers = ui.dmTyping[id].orEmpty()
        if (typers.isNotEmpty()) {
            val line = if (isGroup) {
                val first = typers.first()
                val name = ui.friends.firstOrNull { it.id == first }?.shownName ?: ""
                if (name.isNotBlank()) "$name ${strings.isTyping}" else strings.isTyping
            } else {
                strings.isTyping
            }
            return ResolvedPreview(body = line, bodyColor = p.accentSoft)
        }

        val draftText = drafts.of("dm:$id").value.trim()
        if (draftText.isNotEmpty()) {
            return ResolvedPreview(
                prefix = msgStrings.draftPrefix,
                prefixColor = p.redHi,
                body = draftText.replace(COLLAPSE_WS_RE, " "),
                bodyColor = p.t2,
            )
        }

        if (ui.dmCalls[id]?.isNotEmpty() == true) {
            return ResolvedPreview(
                icon = Icons.Rounded.Call,
                iconColor = p.green,
                body = strings.liveCall,
                bodyColor = p.green,
            )
        }

        // Single source of truth: `serverPreview` (maintained atomically by RooftopViewModel across welcome, note, edit, delete, page).
        if (serverPreview != null) {
            val kind = serverPreview.kind ?: "text"
            val isMine = serverPreview.from == ui.meAccountId
            val authorName = when {
                serverPreview.from == "deleted" -> msgStrings.deletedAccount
                !serverPreview.fromName.isNullOrBlank() -> serverPreview.fromName
                else -> ui.friends.firstOrNull { it.id == serverPreview.from }?.shownName ?: ""
            }
            val prefix = when {
                kind == "system" || kind == "call" || kind == "call_missed" -> null
                isMine && kind != "pin" -> msgStrings.youPrefix
                isGroup && authorName.isNotBlank() -> "$authorName${msgStrings.authorColon}"
                else -> null
            }
            if (serverPreview.e2ee != null || kind == "e2ee") {
                val iv = serverPreview.e2ee?.get("iv_b64")?.toString()?.trim('"').orEmpty()
                val dec: DecryptedPreview? = ui.decryptedLastPreviews[id]?.takeIf {
                    it.noteId == serverPreview.id && (iv.isEmpty() || it.iv == iv)
                }
                if (dec != null) {
                    if (dec.kind == "gif") {
                        return ResolvedPreview(prefix = prefix, prefixColor = p.t2, icon = Icons.Rounded.GifBox, iconColor = p.t2, body = "GIF", bodyColor = p.t2)
                    }
                    if (dec.text.isNotBlank()) {
                        return ResolvedPreview(prefix = prefix, prefixColor = p.t2, body = dec.text, bodyColor = p.t2)
                    }
                    if (dec.kind != null && dec.kind != "text") {
                        val (ic, lbl) = mediaMeta(dec.kind, dec.fileCount ?: 1)
                        return ResolvedPreview(prefix = prefix, prefixColor = p.t2, icon = ic, iconColor = p.t2, body = lbl, bodyColor = p.t2)
                    }
                }
                return ResolvedPreview(
                    prefix = prefix,
                    prefixColor = p.t2,
                    icon = Icons.Rounded.Lock,
                    iconColor = p.t3,
                    body = msgStrings.encryptedMessage,
                    bodyColor = p.t3,
                    italic = true,
                )
            }
            return when (kind) {
                "wizz" -> ResolvedPreview(prefix = prefix, prefixColor = p.t2, icon = Icons.Rounded.Bolt, iconColor = p.amber, body = "Wizz", bodyColor = p.t2)
                "sound" -> ResolvedPreview(
                    prefix = prefix,
                    prefixColor = p.t2,
                    icon = Icons.AutoMirrored.Rounded.VolumeUp,
                    iconColor = p.t2,
                    body = serverPreview.text.ifBlank { msgStrings.sound },
                    bodyColor = p.t2,
                )
                "call" -> ResolvedPreview(icon = Icons.Rounded.Call, iconColor = p.t2, body = msgStrings.voiceCall, bodyColor = p.t2)
                "call_missed" -> ResolvedPreview(icon = Icons.AutoMirrored.Rounded.PhoneMissed, iconColor = p.redHi, body = msgStrings.missedCall, bodyColor = p.redHi)
                "pin" -> ResolvedPreview(prefix = prefix, prefixColor = p.t2, icon = Icons.Rounded.PushPin, iconColor = p.t3, body = msgStrings.pinnedMessage, bodyColor = p.t3, italic = true)
                "gif" -> ResolvedPreview(prefix = prefix, prefixColor = p.t2, icon = Icons.Rounded.GifBox, iconColor = p.t2, body = "GIF", bodyColor = p.t2)
                "image", "video", "audio", "file" -> {
                    val (ic, lbl) = mediaMeta(kind, serverPreview.fileCount ?: 1)
                    ResolvedPreview(prefix = prefix, prefixColor = p.t2, icon = ic, iconColor = p.t2, body = lbl, bodyColor = p.t2)
                }
                else -> ResolvedPreview(prefix = prefix, prefixColor = p.t2, body = serverPreview.text, bodyColor = p.t2)
            }
        }

        return ResolvedPreview(body = fallbackSubtitle, bodyColor = if (fallbackAccent) p.green else p.t3)
    }

    fun friendPresenceSubtitle(f: Person): Pair<String, Boolean> = when {
        ui.dmCalls[f.id]?.isNotEmpty() == true -> strings.liveCall to true
        !f.mood.isNullOrBlank() -> "${f.moodEmoji.orEmpty()} ${f.mood}".trim() to false
        f.where?.room != null && f.online -> "${f.where.server} · ${f.where.room}" to true
        else -> strings.statusWord(if (f.official) "online" else f.effectiveStatus) to false
    }

    @Composable
    fun ConversationRow(
        id: String,
        title: String,
        avatarUrl: String?,
        status: String?,
        isGroup: Boolean,
        official: Boolean,
        rooftopTeam: Boolean,
        encrypted: Boolean,
        unread: Int,
        lastAt: Long,
        inCall: Boolean,
        pinned: Boolean,
        muted: Boolean,
        preview: ResolvedPreview,
        onClick: () -> Unit,
        onLongClick: () -> Unit,
    ) {
        val hasUnread = unread > 0
        val activeUnread = hasUnread && !muted
        val timeLabel = remember(lastAt, rowLocale, todayBucket, msgStrings.yesterday) {
            formatConversationTime(lastAt, locale = rowLocale, yesterdayLabel = msgStrings.yesterday)
        }
        val dismissState = rememberSwipeToDismissBoxState(positionalThreshold = { it * 0.30f })

        // Fire swipe action exactly once upon settling, then snap back cleanly (avoids deprecated confirmValueChange double-firing).
        LaunchedEffect(dismissState.currentValue) {
            when (dismissState.currentValue) {
                SwipeToDismissBoxValue.StartToEnd -> {
                    onToggleDmPin(id)
                    dismissState.snapTo(SwipeToDismissBoxValue.Settled)
                }
                SwipeToDismissBoxValue.EndToStart -> {
                    if (hasUnread) onToggleDmRead(id) else onToggleDmMute(id)
                    dismissState.snapTo(SwipeToDismissBoxValue.Settled)
                }
                SwipeToDismissBoxValue.Settled -> Unit
            }
        }

        SwipeToDismissBox(
            state = dismissState,
            modifier = Modifier.semantics {
                customActions = listOf(
                    CustomAccessibilityAction(if (pinned) strings.unpin else strings.pin) { onToggleDmPin(id); true },
                    CustomAccessibilityAction(if (muted) msgStrings.unmute else msgStrings.mute) { onToggleDmMute(id); true },
                    CustomAccessibilityAction(if (hasUnread) msgStrings.markRead else msgStrings.markUnread) { onToggleDmRead(id); true },
                )
            },
            backgroundContent = {
                val dir = dismissState.dismissDirection
                val bg = when (dir) {
                    SwipeToDismissBoxValue.StartToEnd -> p.accent
                    SwipeToDismissBoxValue.EndToStart -> if (hasUnread) p.accentSoft else p.amber
                    SwipeToDismissBoxValue.Settled -> Color.Transparent
                }
                val fg = when (dir) {
                    SwipeToDismissBoxValue.StartToEnd -> p.accentInk
                    SwipeToDismissBoxValue.EndToStart -> if (p.isDark) p.s0 else p.accentInk
                    SwipeToDismissBoxValue.Settled -> Color.Transparent
                }
                val align = when (dir) {
                    SwipeToDismissBoxValue.StartToEnd -> Alignment.CenterStart
                    else -> Alignment.CenterEnd
                }
                val icon = when (dir) {
                    SwipeToDismissBoxValue.StartToEnd -> Icons.Rounded.PushPin
                    SwipeToDismissBoxValue.EndToStart -> if (hasUnread) {
                        Icons.Rounded.MarkChatRead
                    } else if (muted) {
                        Icons.Rounded.NotificationsActive
                    } else {
                        Icons.Rounded.NotificationsOff
                    }
                    SwipeToDismissBoxValue.Settled -> Icons.Rounded.PushPin
                }
                val label = when (dir) {
                    SwipeToDismissBoxValue.StartToEnd -> if (pinned) strings.unpin else strings.pin
                    SwipeToDismissBoxValue.EndToStart -> if (hasUnread) {
                        msgStrings.markReadShort
                    } else if (muted) {
                        msgStrings.unmuteShort
                    } else {
                        msgStrings.muteShort
                    }
                    SwipeToDismissBoxValue.Settled -> ""
                }
                Box(
                    modifier = Modifier.fillMaxSize().background(bg).padding(horizontal = 22.dp),
                    contentAlignment = align,
                ) {
                    if (dir != SwipeToDismissBoxValue.Settled) {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Icon(icon, contentDescription = label, tint = fg, modifier = Modifier.size(20.dp))
                            Text(label, color = fg, fontWeight = FontWeight.SemiBold, fontSize = 13.sp)
                        }
                    }
                }
            },
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(if (pinned) p.s1.copy(alpha = 0.55f) else p.s0)
                    .combinedClickable(onClick = onClick, onLongClick = onLongClick),
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Box {
                        AvatarView(
                            name = title,
                            imageUrl = avatarUrl,
                            size = 52.dp,
                            status = status,
                            official = official,
                        )
                        if (isGroup) {
                            Box(
                                modifier = Modifier
                                    .align(Alignment.BottomEnd)
                                    .size(18.dp)
                                    .clip(CircleShape)
                                    .background(p.s0)
                                    .padding(2.dp)
                                    .clip(CircleShape)
                                    .background(p.s3),
                                contentAlignment = Alignment.Center,
                            ) {
                                Icon(Icons.Rounded.Groups, contentDescription = null, tint = p.t1, modifier = Modifier.size(11.dp))
                            }
                        }
                    }
                    Spacer(Modifier.width(12.dp))
                    Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Row(
                                modifier = Modifier.weight(1f),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(
                                    text = title,
                                    color = p.t1,
                                    fontWeight = if (activeUnread) FontWeight.SemiBold else FontWeight.Medium,
                                    fontSize = 16.sp,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.weight(1f, fill = false),
                                )
                                if (encrypted) {
                                    Spacer(Modifier.width(5.dp))
                                    Icon(Icons.Rounded.Lock, contentDescription = msgStrings.encryptedDesc, tint = p.green, modifier = Modifier.size(13.dp))
                                }
                                if (official || rooftopTeam) {
                                    Spacer(Modifier.width(5.dp))
                                    Text("✓", color = p.accentSoft, fontSize = 12.sp, fontWeight = FontWeight.Bold)
                                }
                            }
                            if (timeLabel.isNotEmpty()) {
                                Spacer(Modifier.width(8.dp))
                                Text(
                                    text = timeLabel,
                                    color = if (activeUnread) p.accentSoft else p.t3,
                                    fontSize = 12.sp,
                                    fontWeight = if (activeUnread) FontWeight.SemiBold else FontWeight.Normal,
                                    maxLines = 1,
                                )
                            }
                        }

                        Row(verticalAlignment = Alignment.CenterVertically) {
                            if (preview.icon != null) {
                                Icon(
                                    preview.icon,
                                    contentDescription = null,
                                    tint = if (muted) p.t3 else (preview.iconColor ?: p.t2),
                                    modifier = Modifier.size(14.dp),
                                )
                                Spacer(Modifier.width(4.dp))
                            }
                            val bodyColor = when {
                                muted -> p.t3
                                activeUnread && preview.bodyColor == p.t2 -> p.t1
                                else -> preview.bodyColor
                            }
                            val line = buildAnnotatedString {
                                if (!preview.prefix.isNullOrEmpty()) {
                                    withStyle(
                                        SpanStyle(
                                            color = if (muted) p.t3 else (preview.prefixColor ?: p.t2),
                                            fontWeight = FontWeight.Medium,
                                        ),
                                    ) {
                                        append(preview.prefix)
                                    }
                                }
                                withStyle(
                                    SpanStyle(
                                        color = bodyColor,
                                        fontWeight = if (activeUnread) FontWeight.Medium else FontWeight.Normal,
                                        fontStyle = if (preview.italic) FontStyle.Italic else FontStyle.Normal,
                                    ),
                                ) {
                                    append(preview.body)
                                }
                            }
                            Text(
                                text = line,
                                fontSize = 14.sp,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.weight(1f),
                            )
                            if (inCall) {
                                Spacer(Modifier.width(6.dp))
                                Icon(Icons.Rounded.Call, contentDescription = strings.liveCall, tint = p.green, modifier = Modifier.size(14.dp))
                            }
                            if (muted) {
                                Spacer(Modifier.width(6.dp))
                                Icon(Icons.Rounded.NotificationsOff, contentDescription = msgStrings.mutedDesc, tint = p.t3, modifier = Modifier.size(14.dp))
                            }
                            if (pinned) {
                                Spacer(Modifier.width(6.dp))
                                Icon(Icons.Rounded.PushPin, contentDescription = msgStrings.pinnedDesc, tint = p.t3, modifier = Modifier.size(13.dp))
                            }
                            if (hasUnread) {
                                Spacer(Modifier.width(6.dp))
                                Box(
                                    modifier = Modifier
                                        .clip(CircleShape)
                                        .background(if (muted) p.s3 else p.accent)
                                        .padding(horizontal = 7.dp, vertical = 2.dp),
                                ) {
                                    Text(
                                        text = if (unread > 99) "99+" else "$unread",
                                        color = if (muted) p.t2 else Color.White,
                                        fontSize = 11.sp,
                                        fontWeight = FontWeight.Bold,
                                    )
                                }
                            }
                        }
                    }
                }
                HorizontalDivider(
                    modifier = Modifier.padding(start = 80.dp),
                    thickness = 0.5.dp,
                    color = p.hairline,
                )
            }
        }
    }

    @Composable
    fun FriendPresenceRow(f: Person) {
        val (subtitle, isVoice) = friendPresenceSubtitle(f)
        val muted = isMuted(f.id)
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .background(p.s0)
                .combinedClickable(
                    onClick = { onOpenDm(f.id) },
                    onLongClick = { menuTarget = ConversationSheetTarget.FriendTarget(f) },
                ),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 9.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                AvatarView(
                    name = f.shownName,
                    imageUrl = MediaUrls.fileUrl(frontUrl, true, f.avatar),
                    size = 46.dp,
                    status = if (f.official) "online" else f.effectiveStatus,
                    official = f.official,
                )
                Spacer(Modifier.width(12.dp))
                Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(f.shownName, color = p.t1, fontWeight = FontWeight.Medium, fontSize = 15.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        if (f.official || f.rooftopTeam) {
                            Spacer(Modifier.width(5.dp))
                            Text("✓", color = p.accentSoft, fontSize = 12.sp, fontWeight = FontWeight.Bold)
                        }
                    }
                    Text(
                        subtitle,
                        color = if (isVoice) p.green else p.t3,
                        fontSize = 13.sp,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                if (f.unread > 0) {
                    Spacer(Modifier.width(8.dp))
                    Box(
                        modifier = Modifier
                            .clip(CircleShape)
                            .background(if (muted) p.s3 else p.accent)
                            .padding(horizontal = 7.dp, vertical = 2.dp),
                    ) {
                        Text(
                            text = if (f.unread > 99) "99+" else "${f.unread}",
                            color = if (muted) p.t2 else Color.White,
                            fontSize = 11.sp,
                            fontWeight = FontWeight.Bold,
                        )
                    }
                }
            }
            HorizontalDivider(modifier = Modifier.padding(start = 74.dp), thickness = 0.5.dp, color = p.hairline)
        }
    }

    val cleanQuery = searchQuery.trim().lowercase()
    val filteredFriends = remember(ui.friends, cleanQuery) {
        if (cleanQuery.isEmpty()) ui.friends
        else ui.friends.filter { it.shownName.lowercase().contains(cleanQuery) || it.name.lowercase().contains(cleanQuery) }
    }
    val filteredGroups = remember(ui.groups, cleanQuery, ui.meAccountId) {
        if (cleanQuery.isEmpty()) ui.groups
        else ui.groups.filter { it.displayTitle(ui.meAccountId).lowercase().contains(cleanQuery) }
    }

    Column(modifier = Modifier.fillMaxSize().background(p.s0)) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(strings.tabMessages, color = p.t1, fontWeight = FontWeight.Bold, fontSize = 20.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
            IconButton(onClick = { showNewGroup = true }) {
                Icon(Icons.Rounded.GroupAdd, contentDescription = strings.newGroup, tint = p.t2)
            }
            IconButton(onClick = { showAddFriend = true }) {
                Icon(Icons.Rounded.PersonAdd, contentDescription = strings.addFriend, tint = p.t2)
            }
            FeedbackMenu(strings, onOpenFeedback)
        }

        // Segmented switch: Discussions | Amis
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp)
                .clip(RoundedCornerShape(12.dp))
                .background(p.s1)
                .padding(4.dp),
            horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            listOf(strings.conversations, "${strings.friends} (${ui.friends.count { !it.official }})").forEachIndexed { idx, label ->
                val active = subTab == idx
                Box(
                    modifier = Modifier
                        .weight(1f)
                        .clip(RoundedCornerShape(9.dp))
                        .background(if (active) p.s3 else Color.Transparent)
                        .semantics {
                            role = Role.Tab
                            selected = active
                        }
                        .clickable { subTab = idx }
                        .padding(vertical = 8.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(label, color = if (active) p.t1 else p.t3, fontWeight = if (active) FontWeight.Bold else FontWeight.Medium, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
        }

        // Compact search bar (includes hidden DMs and groups when searching, matching iOS)
        if (ui.friends.isNotEmpty() || ui.groups.isNotEmpty()) {
            OutlinedTextField(
                value = searchQuery,
                onValueChange = { searchQuery = it },
                placeholder = { Text(msgStrings.searchHint, color = p.t3, fontSize = 14.sp) },
                leadingIcon = { Icon(Icons.Rounded.Search, contentDescription = null, tint = p.t3, modifier = Modifier.size(18.dp)) },
                trailingIcon = if (searchQuery.isNotEmpty()) {
                    {
                        IconButton(onClick = { searchQuery = "" }) {
                            Icon(Icons.Rounded.Close, contentDescription = strings.cancel, tint = p.t3, modifier = Modifier.size(18.dp))
                        }
                    }
                } else null,
                singleLine = true,
                shape = RoundedCornerShape(12.dp),
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp),
            )
        } else {
            Spacer(Modifier.height(8.dp))
        }

        if (subTab == 0) {
            val activeCallIds = remember(ui.dmCalls) {
                ui.dmCalls.filterValues { it.isNotEmpty() }.keys
            }
            val effectiveHidden = if (cleanQuery.isNotEmpty()) emptySet() else hiddenIds
            val recentConversations = remember(filteredFriends, filteredGroups, activeCallIds, ui.meAccountId, pinnedIds, effectiveHidden) {
                orderRecentConversations(
                    friends = filteredFriends,
                    groups = filteredGroups,
                    dmLastNoteAt = emptyMap(),
                    activeCallIds = activeCallIds,
                    meAccountId = ui.meAccountId,
                    pinnedIds = pinnedIds,
                    hiddenIds = effectiveHidden,
                )
            }
            LazyColumn(
                state = chatsListState,
                modifier = Modifier.fillMaxSize(),
                contentPadding = PaddingValues(bottom = 16.dp),
            ) {
                if (ui.friends.none { !it.official } && ui.groups.isEmpty() && ui.dmRequests.isEmpty()) {
                    item(key = "nobody") { NoFriends(strings, onStartVoice) { showAddFriend = true } }
                }
                if (ui.dmRequests.isNotEmpty() && cleanQuery.isEmpty()) {
                    items(ui.dmRequests, key = { "req:${it.from}" }) { req ->
                        if (req.mode != null) {
                            TextButton(onClick = { onOpenDm(req.from) }, modifier = Modifier.fillMaxWidth()) {
                                val history = strings.dmReadOnlyHistory
                                Text(if (req.mode == "history") "${req.name} · $history" else req.name, color = p.t1)
                            }
                            return@items
                        }
                        Surface(
                            color = p.s1,
                            shape = RoundedCornerShape(14.dp),
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 16.dp, vertical = 6.dp)
                                .border(1.dp, p.accent.copy(alpha = 0.4f), RoundedCornerShape(14.dp)),
                        ) {
                            Row(modifier = Modifier.padding(12.dp), verticalAlignment = Alignment.CenterVertically) {
                                AvatarView(req.name, MediaUrls.fileUrl(frontUrl, true, req.avatar), size = 44.dp)
                                Spacer(Modifier.width(10.dp))
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(req.name, color = p.t1, fontWeight = FontWeight.SemiBold, fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                    Text(req.preview, color = p.t3, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                }
                                TextButton(onClick = { onHandleDmRequest(req.from, "accept") }) { Text(msgStrings.accept, color = p.green) }
                                TextButton(onClick = { onHandleDmRequest(req.from, "ignore") }) { Text(msgStrings.ignore, color = p.t3) }
                            }
                        }
                    }
                }
                items(recentConversations, key = { it.key }) { entry ->
                    when (entry) {
                        is ConversationListItem.GroupItem -> {
                            val g = entry.group
                            val preview = resolvePreview(
                                id = g.id,
                                isGroup = true,
                                serverPreview = g.lastPreview,
                                fallbackSubtitle = memberCount(g.people.size, strings),
                                fallbackAccent = false,
                            )
                            ConversationRow(
                                id = g.id,
                                title = entry.title,
                                avatarUrl = MediaUrls.fileUrl(frontUrl, true, g.icon),
                                status = null,
                                isGroup = true,
                                official = false,
                                rooftopTeam = false,
                                encrypted = g.id in ui.dmE2eeTargets,
                                unread = g.unread,
                                lastAt = entry.lastAt,
                                inCall = entry.inCall,
                                pinned = entry.pinned,
                                muted = isMuted(g.id),
                                preview = preview,
                                onClick = { onOpenDm(g.id) },
                                onLongClick = { menuTarget = ConversationSheetTarget.GroupTarget(g, entry.title) },
                            )
                        }
                        is ConversationListItem.FriendItem -> {
                            val f = entry.person
                            val fallback = friendPresenceSubtitle(f)
                            val preview = resolvePreview(
                                id = f.id,
                                isGroup = false,
                                serverPreview = f.lastPreview,
                                fallbackSubtitle = fallback.first,
                                fallbackAccent = fallback.second,
                            )
                            ConversationRow(
                                id = f.id,
                                title = f.shownName,
                                avatarUrl = MediaUrls.fileUrl(frontUrl, true, f.avatar),
                                status = if (f.official) "online" else f.effectiveStatus,
                                isGroup = false,
                                official = f.official,
                                rooftopTeam = f.rooftopTeam,
                                encrypted = f.id in ui.dmE2eeTargets,
                                unread = f.unread,
                                lastAt = entry.lastAt,
                                inCall = entry.inCall,
                                pinned = entry.pinned,
                                muted = isMuted(f.id),
                                preview = preview,
                                onClick = { onOpenDm(f.id) },
                                onLongClick = { menuTarget = ConversationSheetTarget.FriendTarget(f) },
                            )
                        }
                    }
                }
            }
        } else {
            // Friends directory: Pending requests + Online + Offline (presence rows) + Groups section (so hidden groups stay reachable).
            val online = filteredFriends.filter { it.online && !it.official }.sortedBy { it.shownName.lowercase() }
            val offline = filteredFriends.filter { !it.online && !it.official }.sortedBy { it.shownName.lowercase() }
            val sortedGroups = filteredGroups.sortedByDescending { it.lastAt }
            LazyColumn(
                state = friendsListState,
                modifier = Modifier.fillMaxSize(),
                contentPadding = PaddingValues(bottom = 16.dp),
            ) {
                if (ui.friendAsks.isNotEmpty() && cleanQuery.isEmpty()) {
                    item(key = "friend-asks-header") {
                        Text(
                            strings.friendRequests.uppercase(),
                            color = p.accentSoft,
                            fontSize = 11.sp,
                            fontWeight = FontWeight.Bold,
                            modifier = Modifier.padding(horizontal = 16.dp, vertical = 6.dp),
                        )
                    }
                    items(ui.friendAsks, key = { "ask:${it.id}" }) { ask ->
                        Row(
                            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            AvatarView(ask.shownName, MediaUrls.fileUrl(frontUrl, true, ask.avatar), size = 44.dp)
                            Spacer(Modifier.width(12.dp))
                            Text(ask.shownName, color = p.t1, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                            TextButton(onClick = { onAcceptFriend(ask.id) }) { Text(msgStrings.accept, color = p.green) }
                            TextButton(onClick = { onRemoveFriend(ask.id) }) { Text(strings.decline, color = p.redHi) }
                        }
                    }
                }
                item(key = "online-header") {
                    Text(
                        "${strings.online.uppercase()} (${online.size})",
                        color = p.green,
                        fontSize = 11.sp,
                        fontWeight = FontWeight.Bold,
                        modifier = Modifier.padding(horizontal = 16.dp, vertical = 6.dp),
                    )
                }
                items(online, key = { "fon:${it.id}" }) { f -> FriendPresenceRow(f) }
                item(key = "offline-header") {
                    Text(
                        "${strings.offline.uppercase()} (${offline.size})",
                        color = p.t3,
                        fontSize = 11.sp,
                        fontWeight = FontWeight.Bold,
                        modifier = Modifier.padding(start = 16.dp, end = 16.dp, top = 12.dp, bottom = 6.dp),
                    )
                }
                items(offline, key = { "foff:${it.id}" }) { f -> FriendPresenceRow(f) }
                if (sortedGroups.isNotEmpty()) {
                    item(key = "groups-header") {
                        Text(
                            "${msgStrings.groups.uppercase()} (${sortedGroups.size})",
                            color = p.t3,
                            fontSize = 11.sp,
                            fontWeight = FontWeight.Bold,
                            modifier = Modifier.padding(start = 16.dp, end = 16.dp, top = 12.dp, bottom = 6.dp),
                        )
                    }
                    items(sortedGroups, key = { "fgrp:${it.id}" }) { g ->
                        val title = g.displayTitle(ui.meAccountId)
                        ConversationRow(
                            id = g.id,
                            title = title,
                            avatarUrl = MediaUrls.fileUrl(frontUrl, true, g.icon),
                            status = null,
                            isGroup = true,
                            official = false,
                            rooftopTeam = false,
                            encrypted = g.id in ui.dmE2eeTargets,
                            unread = g.unread,
                            lastAt = g.lastAt,
                            inCall = ui.dmCalls[g.id]?.isNotEmpty() == true,
                            pinned = g.id in pinnedIds,
                            muted = isMuted(g.id),
                            preview = resolvePreview(g.id, true, g.lastPreview, memberCount(g.people.size, strings), false),
                            onClick = { onOpenDm(g.id) },
                            onLongClick = { menuTarget = ConversationSheetTarget.GroupTarget(g, title) },
                        )
                    }
                }
            }
        }
    }

    // Long-press action sheet (Pin, Mute, Read/Unread, Profile, and destructive Remove/Block/Leave safely tucked here)
    menuTarget?.let { target ->
        val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
        ModalBottomSheet(
            onDismissRequest = { menuTarget = null },
            sheetState = sheetState,
            containerColor = p.s1,
        ) {
            Column(modifier = Modifier.fillMaxWidth().padding(bottom = 24.dp)) {
                when (target) {
                    is ConversationSheetTarget.FriendTarget -> {
                        val f = target.person
                        val pinned = f.id in pinnedIds
                        val muted = isMuted(f.id)
                        val hasUnread = f.unread > 0
                        Text(
                            f.shownName,
                            color = p.t1,
                            fontWeight = FontWeight.Bold,
                            fontSize = 16.sp,
                            modifier = Modifier.padding(horizontal = 20.dp, vertical = 8.dp),
                        )
                        SheetActionRow(Icons.Rounded.PushPin, if (pinned) strings.unpin else strings.pin, p.t1) {
                            onToggleDmPin(f.id)
                            menuTarget = null
                        }
                        SheetActionRow(
                            if (muted) Icons.Rounded.NotificationsActive else Icons.Rounded.NotificationsOff,
                            if (muted) msgStrings.unmute else msgStrings.mute,
                            p.t1,
                        ) {
                            onToggleDmMute(f.id)
                            menuTarget = null
                        }
                        SheetActionRow(
                            if (hasUnread) Icons.Rounded.MarkChatRead else Icons.Rounded.MarkChatUnread,
                            if (hasUnread) msgStrings.markRead else msgStrings.markUnread,
                            p.t1,
                        ) {
                            onToggleDmRead(f.id)
                            menuTarget = null
                        }
                        if (!f.official) {
                            SheetActionRow(Icons.Rounded.Person, msgStrings.viewProfile, p.t1) {
                                menuTarget = null
                                onOpenPerson(PersonTarget(accountId = f.id))
                            }
                            HorizontalDivider(color = p.hairline, modifier = Modifier.padding(vertical = 6.dp))
                            SheetActionRow(Icons.Rounded.PersonRemove, msgStrings.removeFriend, p.redHi) {
                                menuTarget = null
                                onOpenPerson(PersonTarget(accountId = f.id, step = PersonStep.UNFRIEND))
                            }
                            SheetActionRow(Icons.Rounded.Block, msgStrings.block, p.redHi) {
                                menuTarget = null
                                onOpenPerson(PersonTarget(accountId = f.id, step = PersonStep.BLOCK))
                            }
                        }
                    }
                    is ConversationSheetTarget.GroupTarget -> {
                        val g = target.group
                        val pinned = g.id in pinnedIds
                        val muted = isMuted(g.id)
                        val hasUnread = g.unread > 0
                        Text(
                            target.title,
                            color = p.t1,
                            fontWeight = FontWeight.Bold,
                            fontSize = 16.sp,
                            modifier = Modifier.padding(horizontal = 20.dp, vertical = 8.dp),
                        )
                        SheetActionRow(Icons.Rounded.PushPin, if (pinned) strings.unpin else strings.pin, p.t1) {
                            onToggleDmPin(g.id)
                            menuTarget = null
                        }
                        SheetActionRow(
                            if (muted) Icons.Rounded.NotificationsActive else Icons.Rounded.NotificationsOff,
                            if (muted) msgStrings.unmute else msgStrings.mute,
                            p.t1,
                        ) {
                            onToggleDmMute(g.id)
                            menuTarget = null
                        }
                        SheetActionRow(
                            if (hasUnread) Icons.Rounded.MarkChatRead else Icons.Rounded.MarkChatUnread,
                            if (hasUnread) msgStrings.markRead else msgStrings.markUnread,
                            p.t1,
                        ) {
                            onToggleDmRead(g.id)
                            menuTarget = null
                        }
                        HorizontalDivider(color = p.hairline, modifier = Modifier.padding(vertical = 6.dp))
                        SheetActionRow(Icons.AutoMirrored.Rounded.ExitToApp, msgStrings.leaveGroup, p.redHi) {
                            menuTarget = null
                            confirmLeaveGroup = g
                        }
                    }
                }
            }
        }
    }

    confirmLeaveGroup?.let { grp ->
        AlertDialog(
            onDismissRequest = { confirmLeaveGroup = null },
            containerColor = p.s1,
            titleContentColor = p.t1,
            title = { Text(msgStrings.leaveGroupConfirmTitle, fontWeight = FontWeight.Bold) },
            text = { Text(msgStrings.leaveGroupConfirmBody, color = p.t2) },
            confirmButton = {
                DialogButton(msgStrings.leaveGroup) {
                    onLeaveGroup(grp.id)
                    confirmLeaveGroup = null
                }
            },
            dismissButton = { DialogCancel(strings.cancel) { confirmLeaveGroup = null } },
        )
    }

    if (showAddFriend) {
        var pseudo by remember { mutableStateOf("") }
        AlertDialog(
            onDismissRequest = { showAddFriend = false },
            containerColor = p.s1,
            titleContentColor = p.t1,
            title = { Text(strings.addFriend, fontWeight = FontWeight.Bold) },
            text = {
                OutlinedTextField(
                    value = pseudo,
                    onValueChange = { pseudo = it },
                    label = { Text(strings.addFriendHint) },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
            },
            confirmButton = {
                DialogButton(strings.addFriend, enabled = pseudo.trim().length >= 2) {
                    onAddFriend(pseudo)
                    showAddFriend = false
                }
            },
            dismissButton = { DialogCancel(strings.cancel) { showAddFriend = false } },
        )
    }

    if (showNewGroup) {
        var groupName by remember { mutableStateOf("") }
        var picked by remember { mutableStateOf(setOf<String>()) }
        val realFriends = ui.friends.filter { !it.official }
        AlertDialog(
            onDismissRequest = { showNewGroup = false },
            containerColor = p.s1,
            titleContentColor = p.t1,
            title = { Text(strings.newGroup, fontWeight = FontWeight.Bold) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(
                        value = groupName,
                        onValueChange = { groupName = it.take(32) },
                        label = { Text(strings.newGroup) },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                    )
                    Text(msgStrings.pickTwoFriends, color = p.t2, fontSize = 13.sp)
                    LazyColumn(modifier = Modifier.heightIn(max = 220.dp)) {
                        items(realFriends, key = { it.id }) { f ->
                            val checked = picked.contains(f.id)
                            Row(
                                modifier = Modifier.fillMaxWidth().clickable {
                                    picked = if (checked) picked - f.id else picked + f.id
                                },
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Checkbox(checked = checked, onCheckedChange = {
                                    picked = if (checked) picked - f.id else picked + f.id
                                })
                                Text(f.shownName, color = p.t1, fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                            }
                        }
                    }
                }
            },
            confirmButton = {
                DialogButton(strings.create, enabled = picked.size >= GROUP_FRIENDS_MIN) {
                    onCreateGroup(picked.toList(), groupName)
                    showNewGroup = false
                }
            },
            dismissButton = { DialogCancel(strings.cancel) { showNewGroup = false } },
        )
    }
}

/** With fewer it is a conversation between two: the server refuses to make a group of it. */
internal const val GROUP_FRIENDS_MIN = 2

@Composable
private fun SheetActionRow(icon: ImageVector, label: String, color: Color, onClick: () -> Unit) {
    Row(
        modifier = Modifier.fillMaxWidth().clickable(onClick = onClick).padding(horizontal = 20.dp, vertical = 13.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        Icon(icon, contentDescription = null, tint = color, modifier = Modifier.size(20.dp))
        Text(label, color = color, fontSize = 15.sp, fontWeight = FontWeight.Medium)
    }
}

/** Nobody yet: what one can do now, alone. */
@Composable
private fun NoFriends(strings: UiStrings, onStartVoice: (done: (String?) -> Unit) -> Unit, onAdd: () -> Unit) {
    val p = LocalRooftopPalette.current
    val words = smallWordsFor(strings)
    var busy by remember { mutableStateOf(false) }
    var why by remember { mutableStateOf<String?>(null) }
    Column(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 18.dp, vertical = 72.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Box(Modifier.size(44.dp).clip(RoundedCornerShape(12.dp)).background(p.s2), contentAlignment = Alignment.Center) {
            Icon(Icons.Rounded.ChatBubbleOutline, contentDescription = null, tint = p.t2, modifier = Modifier.size(20.dp))
        }
        Text(words.noFriends, color = p.t1, fontSize = 18.sp, fontWeight = FontWeight.Bold, textAlign = TextAlign.Center)
        Text(words.noFriendsAbout, color = p.t2, fontSize = 14.sp, lineHeight = 20.sp, textAlign = TextAlign.Center)
        SheetButton(words.startVoice, Icons.Rounded.GraphicEq, Kind.MAIN, Modifier.fillMaxWidth(), busy = busy) {
            why = null
            busy = true
            onStartVoice { err ->
                busy = false
                why = err
            }
        }
        if (why != null) Trouble(why!!)
        SheetButton(strings.addFriend, Icons.Rounded.PersonAdd, Kind.SOFT, Modifier.fillMaxWidth()) { onAdd() }
    }
}
