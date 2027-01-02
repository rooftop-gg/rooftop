package gg.rooftop.Rooftop.ui.screens

import android.Manifest
import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.imeNestedScroll
import androidx.compose.foundation.layout.isImeVisible
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.interaction.collectIsDraggedAsState
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.itemsIndexed
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.automirrored.rounded.Reply
import androidx.compose.material.icons.automirrored.rounded.Send
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.AttachFile
import androidx.compose.material.icons.rounded.Block
import androidx.compose.material.icons.rounded.Bolt
import androidx.compose.material.icons.rounded.Call
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.ContentCopy
import androidx.compose.material.icons.rounded.Delete
import androidx.compose.material.icons.rounded.Description
import androidx.compose.material.icons.rounded.Edit
import androidx.compose.material.icons.rounded.Flag
import androidx.compose.material.icons.rounded.GifBox
import androidx.compose.material.icons.rounded.Group
import androidx.compose.material.icons.rounded.Image
import androidx.compose.material.icons.rounded.Info
import androidx.compose.material.icons.rounded.Key
import androidx.compose.material.icons.rounded.KeyboardArrowDown
import androidx.compose.material.icons.rounded.Lock
import androidx.compose.material.icons.rounded.LockOpen
import androidx.compose.material.icons.rounded.MoreVert
import androidx.compose.material.icons.rounded.Notifications
import androidx.compose.material.icons.rounded.NotificationsOff
import androidx.compose.material.icons.rounded.PhotoCamera
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material.icons.rounded.PushPin
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material.icons.rounded.Security
import androidx.compose.material.icons.rounded.Settings
import androidx.compose.material.icons.rounded.Share
import androidx.compose.material.icons.rounded.Tag
import androidx.compose.material.icons.rounded.Translate
import androidx.compose.material.icons.rounded.VerifiedUser
import androidx.compose.material.icons.rounded.VisibilityOff
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Switch
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SmallFloatingActionButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.withFrameMillis
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.semantics.Role as SemanticsRole
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.toggleableState
import androidx.compose.ui.state.ToggleableState
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import coil.compose.AsyncImage
import coil.compose.AsyncImagePainter
import gg.rooftop.Rooftop.core.media.cameraFileProviderAuthority
import gg.rooftop.Rooftop.core.media.cleanupCameraCapture
import gg.rooftop.Rooftop.core.media.createCameraCaptureFile
import gg.rooftop.Rooftop.core.model.ChatMessage
import gg.rooftop.Rooftop.core.model.DirectNote
import gg.rooftop.Rooftop.core.model.FileRef
import gg.rooftop.Rooftop.core.model.FILES_MAX
import gg.rooftop.Rooftop.core.model.FileStep
import gg.rooftop.Rooftop.core.model.GifItem
import gg.rooftop.Rooftop.core.model.GifParser
import gg.rooftop.Rooftop.core.model.Group
import gg.rooftop.Rooftop.core.model.JumpSettle
import gg.rooftop.Rooftop.core.model.JumpStep
import gg.rooftop.Rooftop.core.model.LinkPreview
import gg.rooftop.Rooftop.core.model.LinkPreviews
import gg.rooftop.Rooftop.core.model.MESSAGE_MAX_LEN
import gg.rooftop.Rooftop.core.model.MediaUrls
import gg.rooftop.Rooftop.core.model.Member
import gg.rooftop.Rooftop.core.model.MessagePersona
import gg.rooftop.Rooftop.core.model.OutgoingFile
import gg.rooftop.Rooftop.core.model.OutgoingMessage
import gg.rooftop.Rooftop.core.model.PlayedSound
import gg.rooftop.Rooftop.core.model.Reaction
import gg.rooftop.Rooftop.core.model.ReplyRef
import gg.rooftop.Rooftop.core.model.Role
import gg.rooftop.Rooftop.core.model.RoomNotify
import gg.rooftop.Rooftop.core.model.SettleStep
import gg.rooftop.Rooftop.core.model.Shown
import gg.rooftop.Rooftop.core.model.UserProfile
import gg.rooftop.Rooftop.core.model.WebhookEmbed
import gg.rooftop.Rooftop.core.model.cutUntil
import gg.rooftop.Rooftop.core.model.modeAt
import gg.rooftop.Rooftop.core.model.autoTranslateKey
import gg.rooftop.Rooftop.core.model.cardLinkOf
import gg.rooftop.Rooftop.core.model.findStarterSound
import gg.rooftop.Rooftop.core.model.jumpStep
import gg.rooftop.Rooftop.core.model.roomBanner
import gg.rooftop.Rooftop.core.model.roomOfConversation
import gg.rooftop.Rooftop.core.model.roomPicture
import gg.rooftop.Rooftop.core.model.tooLongToSend
import gg.rooftop.Rooftop.core.model.wasAtTheEnd
import gg.rooftop.Rooftop.core.text.ChatStyle
import gg.rooftop.Rooftop.core.text.ChatStyleView
import gg.rooftop.Rooftop.core.model.recentMentionsQuery
import gg.rooftop.Rooftop.core.text.MentionIndex
import gg.rooftop.Rooftop.core.text.RooftopChatStyleEngine
import gg.rooftop.Rooftop.core.text.myMentionAliases
import gg.rooftop.Rooftop.ui.Drafts
import gg.rooftop.Rooftop.ui.MainTab
import gg.rooftop.Rooftop.ui.PersonStep
import gg.rooftop.Rooftop.ui.PersonTarget
import gg.rooftop.Rooftop.ui.i18n.memberCount
import gg.rooftop.Rooftop.ui.i18n.wizzWhy
import gg.rooftop.Rooftop.ui.roomInvites
import gg.rooftop.Rooftop.ui.roomToJoin
import gg.rooftop.Rooftop.core.model.WhereInfo
import gg.rooftop.Rooftop.ui.RooftopUiState
import gg.rooftop.Rooftop.ui.RooftopViewModel
import gg.rooftop.Rooftop.ui.components.AvatarView
import gg.rooftop.Rooftop.ui.components.CHAT_INLINE_IMAGE_MAX_PX
import gg.rooftop.Rooftop.ui.components.ChatStyleSheet
import gg.rooftop.Rooftop.ui.components.DialogButton
import gg.rooftop.Rooftop.ui.components.DialogCancel
import gg.rooftop.Rooftop.ui.components.JustSent
import gg.rooftop.Rooftop.ui.components.LinkCard
import gg.rooftop.Rooftop.ui.components.MiniVoiceDock
import gg.rooftop.Rooftop.ui.components.voiceStart
import gg.rooftop.Rooftop.ui.components.RooftopMessageText
import gg.rooftop.Rooftop.ui.components.RoomPicture
import gg.rooftop.Rooftop.ui.components.SheetField
import gg.rooftop.Rooftop.ui.components.chatFontFamily
import gg.rooftop.Rooftop.ui.components.colorToHex
import gg.rooftop.Rooftop.ui.components.composerStyleVisualTransformation
import gg.rooftop.Rooftop.ui.components.connectionIsLost
import gg.rooftop.Rooftop.ui.components.formatFileSize
import gg.rooftop.Rooftop.ui.components.formatTimeShort
import gg.rooftop.Rooftop.ui.components.openWebLink
import gg.rooftop.Rooftop.ui.components.paletteChatSurfaces
import gg.rooftop.Rooftop.ui.components.parseStyleHex
import gg.rooftop.Rooftop.ui.components.rememberBoundedImageRequest
import gg.rooftop.Rooftop.ui.components.rememberGifImageLoader
import gg.rooftop.Rooftop.ui.components.styleRewards
import gg.rooftop.Rooftop.ui.dmName
import gg.rooftop.Rooftop.ui.i18n.UiStrings
import gg.rooftop.Rooftop.ui.i18n.dmWordsFor
import gg.rooftop.Rooftop.ui.i18n.lookWordsFor
import gg.rooftop.Rooftop.ui.i18n.messagesStringsFor
import gg.rooftop.Rooftop.ui.i18n.roomWordsFor
import gg.rooftop.Rooftop.ui.i18n.smallWordsFor
import gg.rooftop.Rooftop.ui.statusWord
import gg.rooftop.Rooftop.ui.linesShown
import gg.rooftop.Rooftop.ui.navigationSwipe
import gg.rooftop.Rooftop.ui.replyOffset
import gg.rooftop.Rooftop.ui.theme.LocalRooftopPalette
import gg.rooftop.Rooftop.ui.theme.RooftopBarlowFamily
import gg.rooftop.Rooftop.ui.theme.RooftopGlyph
import gg.rooftop.Rooftop.ui.theme.parseHexColor
import gg.rooftop.Rooftop.ui.viewer.ViewerAlbum
import gg.rooftop.Rooftop.ui.viewer.viewerAlbumOf
import gg.rooftop.Rooftop.ui.viewer.viewerAlbumOfGif
import gg.rooftop.Rooftop.voice.LiveVoiceState
import java.io.File
import java.text.NumberFormat
import java.util.Locale
import kotlin.math.roundToInt
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

private val QUICK_REACTIONS = listOf("👍", "❤️", "😂", "🔥", "👀", "🎉")

/**
 * Resolve the effective avatar ID for a chat message matching Web `lineAuthor` parity:
 * - Explicit persona avatar always wins.
 * - Default-profile persona (`id == null || id == "default"`) or plain message inherits the live account avatar.
 * - RP alt persona (`id != "default"`) without an explicit avatar returns null so it never leaks the real account avatar.
 */
internal fun resolveChatAuthorAvatar(persona: MessagePersona?, liveAvatar: String?): String? {
    val personaAvatar = persona?.avatar?.trim()?.takeIf { it.isNotEmpty() }
    if (personaAvatar != null) return personaAvatar
    val isDefaultOrPlain = persona == null || persona.id == null || persona.id == "default"
    return if (isDefaultOrPlain) liveAvatar?.trim()?.takeIf { it.isNotEmpty() } else null
}

private data class DmPersonMeta(
    val name: String,
    val avatar: String?,
    val color: String?,
    val official: Boolean,
)

/** Unified message view item for both Channel messages and DM/Group notes. */
internal data class DisplayMessage(
    val id: Long,
    val authorId: String,
    val isWebhook: Boolean = false,
    val authorName: String,
    val authorAvatar: String?,
    val authorColor: Color?,
    val isOfficial: Boolean = false,
    val text: String,
    val at: Long,
    val edited: Boolean,
    val isMine: Boolean,
    val reply: ReplyRef?,
    val quiet: Boolean = false,
    val files: List<FileRef>,
    val reactions: List<Reaction>,
    val embeds: List<WebhookEmbed>,
    val isSystem: Boolean,
    val translationKey: String,
    val sound: PlayedSound? = null,
    val wizz: Boolean = false,
    val pinned: Boolean = false,
    val isEncrypted: Boolean = false,
    val e2eeUnreadableReason: String? = null,
    val persona: MessagePersona? = null,
) {
    /** A wizz or a sound: written across the conversation, not in it. */
    val isAcross: Boolean get() = wizz || sound != null

    /** One's own words. In clear in a private conversation encrypted since, they stay as they are: the server takes neither form. */
    fun canEdit(isDm: Boolean, encryptedConversation: Boolean): Boolean =
        isMine && text.isNotBlank() && !(isDm && encryptedConversation && !isEncrypted)
}

/** A message on its way, and how it looks among the others. */
internal class WaitingMessage(val one: OutgoingMessage, val shown: DisplayMessage)

/** Its place in the list while the server has not given it a number: below zero, where no message is. */
private val OutgoingMessage.rowId: Long get() = -1L - (nonce.hashCode().toLong() and 0xffffffffL)

internal data class ActiveMention(
    val startIndex: Int,
    val query: String,
    val endIndex: Int = startIndex + 1 + query.length,
)

internal fun extractActiveMention(text: String, cursor: Int = text.length): ActiveMention? {
    if (text.isEmpty()) return null
    val safeCursor = cursor.coerceIn(0, text.length)
    var start = safeCursor
    while (start > 0 && !text[start - 1].isWhitespace()) {
        start--
    }
    if (start >= safeCursor || text[start] != '@') return null
    val query = text.substring(start + 1, safeCursor)
    if (query.contains('@')) return null
    return ActiveMention(startIndex = start, query = query, endIndex = safeCursor)
}

internal fun rankMentionCandidates(
    query: String,
    candidates: List<String>,
    maxCount: Int = 6,
): List<String> {
    val q = query.trim()
    val seen = LinkedHashSet<String>()
    val distinct = buildList {
        for (c in candidates) {
            val clean = c.trim()
            if (clean.isNotEmpty() && seen.add(clean.lowercase())) add(clean)
        }
    }
    if (q.isEmpty()) return distinct.sortedBy { it.lowercase() }.take(maxCount)
    val prefix = distinct.filter { it.startsWith(q, ignoreCase = true) }.sortedBy { it.lowercase() }
    val contains = distinct.filter { !it.startsWith(q, ignoreCase = true) && it.contains(q, ignoreCase = true) }
        .sortedBy { it.lowercase() }
    return (prefix + contains).take(maxCount)
}

internal fun applyMentionCandidate(text: String, mention: ActiveMention, candidate: String): String =
    applyMentionCandidateValue(TextFieldValue(text, TextRange(mention.endIndex.coerceIn(0, text.length))), mention, candidate).text

/**
 * Replaces the active `@query` span with `@candidate `, clears any active IME composition so
 * Android keyboards (Gboard/Samsung) never snap the caret back next to `@`, and places the cursor
 * strictly after the inserted mention and trailing space.
 */
internal fun applyMentionCandidateValue(
    value: TextFieldValue,
    mention: ActiveMention,
    candidate: String,
): TextFieldValue {
    val text = value.text
    val safeStart = mention.startIndex.coerceIn(0, text.length)
    val safeEnd = mention.endIndex.coerceIn(safeStart, text.length)
    val prefix = text.substring(0, safeStart)
    val suffix = text.substring(safeEnd)
    val insertion = "@$candidate "
    val nextText = if (suffix.startsWith(' ')) {
        prefix + insertion + suffix.substring(1)
    } else {
        prefix + insertion + suffix
    }
    val nextCursor = prefix.length + insertion.length
    return TextFieldValue(
        text = nextText,
        selection = TextRange(nextCursor),
        composition = null,
    )
}

internal val SWIPE_REPLY_TRIGGER_DP = 56.dp
internal val SWIPE_REPLY_MAX_DP = 84.dp

internal fun swipeReplyThresholdsPx(density: Float): Pair<Float, Float> {
    val d = density.coerceAtLeast(0.5f)
    return (SWIPE_REPLY_TRIGGER_DP.value * d) to (SWIPE_REPLY_MAX_DP.value * d)
}

internal fun formatTypingIndicator(
    typerIds: Set<String>,
    isTyping: String,
    meId: String,
    nameOf: (String) -> String?,
    fallbackTitle: String? = null,
): String? {
    val others = typerIds.filter { it.isNotBlank() && it != meId }
    if (others.isEmpty()) return null
    val names = others.mapNotNull { id -> nameOf(id)?.takeIf { it.isNotBlank() } }.distinct()
    val label = when {
        names.isNotEmpty() -> names.take(3).joinToString(", ")
        !fallbackTitle.isNullOrBlank() -> fallbackTitle
        else -> return null
    }
    return "$label $isTyping"
}

internal data class SearchHitRow(
    val id: Long,
    val author: String,
    val text: String,
    val at: Long,
)

/** What a found message shows: its text, or its files' names when it has none (« has:image » finds those). */
internal fun searchHitText(text: String, files: List<FileRef>): String =
    text.ifBlank { files.joinToString(", ") { it.name?.takeIf { name -> name.isNotBlank() } ?: it.type } }

internal fun mergeLocalAndRemoteSearch(
    query: String,
    remote: List<SearchHitRow>,
    local: List<SearchHitRow>,
): List<SearchHitRow> {
    val q = query.trim()
    if (q.isEmpty()) return emptyList()
    val byId = LinkedHashMap<Long, SearchHitRow>()
    for (r in remote) byId[r.id] = r
    for (l in local) {
        if (l.text.contains(q, ignoreCase = true) && !byId.containsKey(l.id)) {
            byId[l.id] = l
        }
    }
    return byId.values.sortedByDescending { it.id }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ChannelChatScreen(
    channelId: String,
    ui: RooftopUiState,
    voice: LiveVoiceState,
    strings: UiStrings,
    viewModel: RooftopViewModel,
    onBack: () -> Unit,
    onView: (ViewerAlbum) -> Unit,
    onOpenPerson: (PersonTarget) -> Unit,
    onOpenVoice: () -> Unit,
    onOpenSettings: (String) -> Unit,
    onRetryWaiting: (String) -> Unit = viewModel::retryOutgoingMessage,
    onComposerHeight: (Int) -> Unit = {},
    lobbyGuide: (@Composable () -> Unit)? = null,
) {
    val p = LocalRooftopPalette.current
    val sp = ui.activeSpace
    val channel = sp.channels.firstOrNull { it.id == channelId || it.textId == channelId }
    val hasMore = sp.hasMoreByChannel[channelId] == true
    val membersById = remember(sp.members) { sp.members.associateBy { it.id } }
    val received = sp.messagesByChannel[channelId].orEmpty()
    val rawMessages = remember(received, membersById, ui.blockedUsers) { linesShown(received, membersById, ui.blockedUsers) }
    val rolesById = remember(sp.roles) { sp.roles.associateBy { it.id } }
    // A voice room's text is a channel of its own, which holds its pins.
    val pinnedIds = (sp.channels.firstOrNull { it.id == channelId } ?: channel)?.pins.orEmpty()
    val autoKey = autoTranslateKey(isDm = false, place = sp.slug, target = channelId)
    val effectiveStyleView = remember(ui.chatStyleView, channel?.stylePolicy) {
        RooftopChatStyleEngine.effectiveStyleView(ui.chatStyleView, ChatStyleView.fromWire(channel?.stylePolicy))
    }
    // The colour given to the room, made readable on this theme, as on the web and the desktop.
    val roomBg = remember(p.id, channel?.bg) {
        channel?.bg?.takeIf { it.isNotBlank() }?.let { RooftopChatStyleEngine.adaptBgSurface(it, !p.isDark).bg }
    }
    val chatSurfaces = remember(p.id, roomBg) { paletteChatSurfaces(p, roomBg) }

    val waiting = remember(ui.waitingMessages, sp.baseUrl, channelId) { ui.waitingMessages.filter { !it.isDm && it.base == sp.baseUrl && it.target == channelId } }
    val (displayMessages, waitingMessages) = remember(rawMessages, waiting, membersById, rolesById, pinnedIds, sp.baseUrl, sp.meMemberId, effectiveStyleView, chatSurfaces, p.id) {
        fun shown(m: ChatMessage): DisplayMessage {
            val mem = membersById[m.author]
            val topRole = mem?.roleIds?.mapNotNull { rolesById[it] }?.maxByOrNull { it.position }
            val explicitColorHex = if (m.webhook == null && effectiveStyleView != ChatStyleView.SOBER) {
                m.persona?.color?.takeIf { it.isNotBlank() } ?: mem?.color?.takeIf { it.isNotBlank() }
            } else {
                null
            }
            val rawColorHex = m.webhook?.color ?: explicitColorHex ?: topRole?.color
            val nameColor = rawColorHex?.let { hex ->
                val adapted = RooftopChatStyleEngine.adaptTextColor(hex, !p.isDark, chatSurfaces)
                parseStyleHex(adapted, p.t1)
            }
            val avatarFile = m.webhook?.avatar ?: resolveChatAuthorAvatar(m.persona, mem?.avatar)
            return DisplayMessage(
                id = m.id,
                authorId = m.author,
                isWebhook = m.webhook != null,
                authorName = m.webhook?.name?.takeIf { it.isNotBlank() } ?: m.persona?.name?.takeIf { it.isNotBlank() } ?: m.name.ifBlank { mem?.name ?: "?" },
                authorAvatar = MediaUrls.fileUrl(sp.baseUrl, false, avatarFile),
                authorColor = nameColor,
                text = m.text,
                at = m.at,
                edited = m.edited != null,
                isMine = m.author == sp.meMemberId,
                reply = m.reply,
                quiet = m.quiet,
                files = m.files,
                reactions = m.reactions,
                embeds = m.embeds,
                isSystem = m.event != null,
                translationKey = "ch:$channelId:${m.id}",
                sound = m.sound,
                wizz = m.wizz,
                pinned = m.id in pinnedIds,
                isEncrypted = m.e2ee != null,
                e2eeUnreadableReason = m.e2eeUnreadableReason,
                persona = m.persona,
            )
        }
        rawMessages.map(::shown) to waiting.map { one ->
            val replyRef = one.replyId?.let { id ->
                rawMessages.firstOrNull { it.id == id }?.let { ReplyRef(it.id, it.author, it.name, it.text) }
                    ?: if (!one.replyAuthor.isNullOrBlank() || !one.replyPreview.isNullOrBlank()) {
                        ReplyRef(id, "", one.replyAuthor.orEmpty(), one.replyPreview.orEmpty())
                    } else null
            }
            WaitingMessage(one, shown(ChatMessage(id = one.rowId, channel = channelId, author = sp.meMemberId, text = one.text, at = one.at, persona = one.persona, reply = replyRef)))
        }
    }

    val focusManager = LocalFocusManager.current
    val keyboardController = LocalSoftwareKeyboardController.current
    fun dismissIme() {
        focusManager.clearFocus()
        keyboardController?.hide()
    }

    var showMembersSheet by remember(sp.baseUrl, channelId) { mutableStateOf(false) }
    var showPinsSheet by remember(sp.baseUrl, channelId) { mutableStateOf(false) }
    var jumpTo by remember(sp.baseUrl, channelId) { mutableStateOf<Long?>(null) }
    val mentionsQuery = recentMentionsQuery(membersById[sp.meMemberId]?.name)
    var mentionsOnly by remember(sp.baseUrl, channelId) { mutableStateOf(false) }
    var showSearchSheet by remember(sp.baseUrl, channelId) { mutableStateOf(false) }
    var showE2eeSheet by remember(sp.baseUrl, channelId) { mutableStateOf(false) }
    var showMoreMenu by remember(sp.baseUrl, channelId) { mutableStateOf(false) }
    var showNotifySheet by remember(sp.baseUrl, channelId) { mutableStateOf(false) }
    val isChannelEncrypted = channel?.encrypted == true
    val isLoadingHistory = rawMessages.isEmpty() && channelId !in sp.loadedChannels && (sp.connected || ui.isNetworkAvailable)

    ChatScaffoldBody(
        conversationKey = Drafts.channelKey(sp.slug, channelId),
        // Not told by its server yet, it may be a voice room: neither « # » nor its id.
        title = channel?.name?.takeIf { it.isNotBlank() } ?: sp.info.name.ifBlank { "Rooftop" },
        subtitle = channel?.let { it.topic?.takeIf(String::isNotBlank) ?: sp.info.name }.orEmpty(),
        hash = channel != null,
        onComposerHeight = onComposerHeight,
        isDm = false,
        lobbyGuide = lobbyGuide,
        isConnected = sp.connected,
        isLoadingHistory = isLoadingHistory,
        pictureUrl = MediaUrls.fileUrl(sp.baseUrl, false, sp.channels.roomPicture(channelId)),
        bannerUrl = MediaUrls.fileUrl(sp.baseUrl, false, sp.channels.roomBanner(channelId)),
        isEncryptedConversation = isChannelEncrypted,
        onOpenE2eeSheet = if (isChannelEncrypted) { { dismissIme(); showE2eeSheet = true } } else null,
        baseUrl = sp.baseUrl,
        meId = sp.meMemberId,
        messages = displayMessages,
        hasMore = hasMore,
        typingText = formatTypingIndicator(
            typerIds = sp.typingByChannel[channelId].orEmpty(),
            isTyping = strings.isTyping,
            meId = sp.meMemberId,
            nameOf = { membersById[it]?.name },
        ),
        mentionCandidates = sp.members
            .filter { !it.left && !it.banned && it.id != sp.meMemberId }
            .map { it.name },
        mentionIndex = remember(sp.members, membersById, sp.meMemberId, ui.account.name, ui.profiles) {
            val others = sp.members
                .filter { it.id != sp.meMemberId }
                .map { it.name }
            val aliases = myMentionAliases(
                memberName = membersById[sp.meMemberId]?.name,
                accountName = ui.account.name,
                profiles = ui.profiles,
                otherMemberNames = others,
            )
            val known = (sp.members.map { it.name } + aliases)
                .map(String::trim).filter(String::isNotEmpty).distinct()
            MentionIndex(
                myAliases = aliases, knownNames = known, allowBroad = true,
                profiles = sp.members.map { it.name to it.id } + aliases.map { it to sp.meMemberId },
            )
        },
        ui = ui,
        voice = voice,
        strings = strings,
        onBack = onBack,
        onShowChannels = {
            onBack()
            viewModel.selectTab(MainTab.SERVERS)
        },
        onOpenVoice = onOpenVoice,
        onToggleMute = viewModel.voiceEngine::toggleMute,
        onToggleDeafen = viewModel.voiceEngine::toggleDeafen,
        onLeaveVoice = viewModel::leaveVoice,
        topActions = {
            if (isChannelEncrypted) {
                IconButton(onClick = {
                    dismissIme()
                    showE2eeSheet = true
                }) {
                    Icon(Icons.Rounded.Security, contentDescription = "E2EE", tint = p.green)
                }
            }
            IconButton(onClick = {
                dismissIme()
                showMembersSheet = true
            }) {
                Icon(Icons.Rounded.Group, contentDescription = strings.members, tint = p.t2)
            }
            // Match iOS: keep secondary actions behind one overflow button so the title never crushes to "...".
            Box {
                IconButton(onClick = {
                    dismissIme()
                    showMoreMenu = true
                }) {
                    Icon(
                        Icons.Rounded.MoreVert,
                        contentDescription = strings.parity.conversationInfo,
                        tint = if (ui.translateOn && !isChannelEncrypted && ui.autoTranslateChannels.contains(autoKey)) p.accent else p.t2,
                    )
                }
                DropdownMenu(
                    expanded = showMoreMenu,
                    onDismissRequest = { showMoreMenu = false },
                    containerColor = p.s2,
                ) {
                    sp.channels.roomOfConversation(channelId)?.let { room ->
                        val rWords = roomWordsFor(strings)
                        val now = System.currentTimeMillis()
                        val pref = ui.roomPrefs[room.id]
                        val mode = pref?.modeAt(now) ?: ui.usualNotify
                        val isMuted = pref?.cutUntil(now) != null || mode == RoomNotify.MUTED
                        val modeLabel = when {
                            isMuted -> rWords.muted
                            mode == RoomNotify.MENTIONS -> rWords.mentions
                            else -> rWords.allMessages
                        }
                        DropdownMenuItem(
                            text = {
                                Column {
                                    Text(rWords.notifications, color = p.t1, fontWeight = FontWeight.Medium)
                                    Text(modeLabel, color = if (isMuted) p.amber else p.t3, fontSize = 12.sp)
                                }
                            },
                            leadingIcon = {
                                Icon(
                                    if (isMuted) Icons.Rounded.NotificationsOff else Icons.Rounded.Notifications,
                                    contentDescription = null,
                                    tint = if (isMuted) p.amber else p.t2,
                                )
                            },
                            onClick = { showMoreMenu = false; showNotifySheet = true },
                        )
                        HorizontalDivider(color = p.hairline)
                    }
                    DropdownMenuItem(
                        text = { Text(strings.search, color = p.t1) },
                        leadingIcon = { Icon(Icons.Rounded.Search, contentDescription = null, tint = p.t2) },
                        onClick = { showMoreMenu = false; mentionsOnly = false; showSearchSheet = true },
                    )
                    if (mentionsQuery != null) {
                        DropdownMenuItem(
                            text = { Text(strings.recentMentions, color = p.t1) },
                            leadingIcon = { Text("@", color = p.t2, fontWeight = FontWeight.Bold) },
                            onClick = {
                                showMoreMenu = false
                                mentionsOnly = true
                                viewModel.searchRecentMentions(mentionsQuery)
                                showSearchSheet = true
                            },
                        )
                    }
                    DropdownMenuItem(
                        text = { Text(strings.pins, color = p.t1) },
                        leadingIcon = { Icon(Icons.Rounded.PushPin, contentDescription = null, tint = p.t2) },
                        onClick = { showMoreMenu = false; showPinsSheet = true },
                    )
                    if (ui.translateOn && !isChannelEncrypted) {
                        TranslateToggleItem(strings, on = ui.autoTranslateChannels.contains(autoKey)) {
                            showMoreMenu = false
                            viewModel.toggleAutoTranslate(isDm = false, target = channelId)
                        }
                    }
                    sp.channels.roomOfConversation(channelId)?.let { room ->
                        DropdownMenuItem(
                            text = { Text(roomWordsFor(strings).title, color = p.t1) },
                            leadingIcon = { Icon(Icons.Rounded.Settings, contentDescription = null, tint = p.t2) },
                            onClick = { showMoreMenu = false; onOpenSettings(room.id) },
                        )
                    }
                }
            }
        },
        waiting = waitingMessages,
        waitingActions = remember(viewModel, onRetryWaiting) { WaitingActions(onRetryWaiting, viewModel::takeBackWaiting, viewModel::removeWaitingFile, viewModel::waitingFileBytes) },
        onLoadOlder = { viewModel.loadOlderChannelMessages(channelId) },
        hasNewer = sp.hasNewerByChannel[channelId] == true,
        aroundMissId = sp.channelAroundMiss[channelId],
        onJumpAround = { targetId -> viewModel.jumpAroundChannel(channelId, targetId) },
        onJumpToPresent = { viewModel.jumpToPresentChannel(channelId) },
        onLoadNewer = { viewModel.loadNewerChannel(channelId) },
        onClearHighlight = viewModel::clearHighlightMessage,
        jumpTo = jumpTo,
        onJumped = { found ->
            jumpTo = null
            if (!found) viewModel.showToast(strings.messageGone)
        },
        onProfile = { onOpenPerson(PersonTarget(memberId = it, base = sp.baseUrl)) },
        onSend = { text, replyId -> viewModel.sendChannelMessage(channelId, text, replyId) },
        onEdit = { id, text -> viewModel.editChannelMessage(id, text) },
        onDelete = { id -> viewModel.deleteChannelMessage(id) },
        onReact = { id, emoji -> viewModel.reactChannelMessage(id, emoji) },
        onPin = { id -> viewModel.pinChannelMessage(channelId, id) },
        onUnpin = { id -> viewModel.unpinChannelMessage(channelId, id) },
        canPin = channel?.caps?.pinMessages == true,
        canDeleteOthers = channel?.caps?.deleteOthersMsg == true,
        onTyping = { viewModel.sendChannelTyping(channelId) },
        onAttachUris = { uris -> viewModel.attachUris(uris, isHome = false) },
        onRemoveStaged = viewModel::removeStagedAttachment,
        onDescribeStaged = viewModel::describeFile,
        onCoverStaged = viewModel::coverFile,
        onToggleHdStaged = viewModel::toggleHdFile,
        onSearchGifs = viewModel::searchGifs,
        onTranslate = { key, text -> viewModel.translateMessage(key, text) },
        onClearTranslation = viewModel::clearTranslation,
        draftTranslation = draftTranslationOf(ui, Drafts.channelKey(sp.slug, channelId), viewModel),
        onView = onView,
        drafts = viewModel.drafts,
        onConsumePendingComposerText = viewModel::consumePendingComposerText,
        onOpenVault = viewModel::openE2eeVaultSheet,
        onLoadEncryptedAttachment = { fileId -> viewModel.loadDecryptedAttachmentBytes(fileId, sp.baseUrl, isHome = false) },
        linkPreviews = viewModel.linkPreviews,
        onAskLinkPreview = viewModel::askLinkPreview,
        onReport = { msg, why, detail ->
            viewModel.reportChannelMessage(channelId, msg.id, msg.authorId, why, detail)
        },
        styleView = effectiveStyleView,
        roomBg = roomBg,
        activeProfile = viewModel.activeUserProfile(),
        onUpdateStyle = { col, st, clear -> viewModel.saveChatStyle(col, st, clear) },
        onSetReaderView = viewModel::setChatStyleView,
        onStyleNotice = viewModel::showToast,
    )

    if (showNotifySheet) {
        sp.channels.roomOfConversation(channelId)?.let { room ->
            RoomNotifySheet(
                roomId = room.id,
                ui = ui,
                strings = strings,
                onNotify = { notify, until -> viewModel.setRoomNotify(room.id, notify, until) },
                onUncut = { viewModel.uncutRoom(room.id) },
                onDismiss = { showNotifySheet = false },
            )
        }
    }

    if (showE2eeSheet) {
        val status = remember(ui.e2eeRevision, channelId) { viewModel.e2eeStatus(isDm = false, target = channelId) }
        E2eeSessionBottomSheet(
            isDm = false,
            isEncrypted = isChannelEncrypted,
            canToggle = false,
            vaultState = ui.e2eeVaultState,
            status = status,
            isFrench = ui.language.startsWith("fr"),
            onToggle = {},
            onOpenVault = {
                showE2eeSheet = false
                viewModel.openE2eeVaultSheet()
            },
            onCopySafetyCode = { viewModel.showToast(if (ui.language.startsWith("fr")) "Code de sécurité copié" else "Safety code copied") },
            onDismiss = { showE2eeSheet = false },
        )
    }

    // Right-side Online / Offline Members Panel
    if (showMembersSheet) {
        MembersSheet(
            members = sp.members.filter { !it.left && !it.banned },
            roles = sp.roles,
            baseUrl = sp.baseUrl,
            strings = strings,
            onDismiss = { showMembersSheet = false },
        )
    }

    if (showPinsSheet) {
        LaunchedEffect(channelId, pinnedIds) { viewModel.fetchChannelPins(channelId) }
        PinsSheet(
            pins = sp.pinsByChannel[channelId]?.map { m ->
                PinRow(m.id, m.webhook?.name?.takeIf { it.isNotBlank() } ?: m.persona?.name?.takeIf { it.isNotBlank() } ?: m.name, m.text, m.files, m.e2eeUnreadableReason != null)
            },
            emptyText = strings.noPinsChannel,
            strings = strings,
            onJump = { id -> showPinsSheet = false; jumpTo = id },
            onUnpin = if (channel?.caps?.pinMessages == true) { id -> viewModel.unpinChannelMessage(channelId, id) } else null,
            onDismiss = { showPinsSheet = false },
        )
    }

    if (showSearchSheet) {
        val remoteHits = remember(ui.searchResults, membersById, ui.blockedUsers, sp.channels, mentionsOnly) {
            linesShown(ui.searchResults, membersById, ui.blockedUsers).map { m ->
                val author = m.name.ifBlank { membersById[m.author]?.name ?: "?" }
                val room = if (mentionsOnly) sp.channels.firstOrNull { it.effectiveTextId == m.channel }?.name else null
                SearchHitRow(m.id, if (room != null) "$author · #$room" else author, searchHitText(m.text, m.files), m.at)
            }
        }
        val localHits = remember(displayMessages) {
            displayMessages.filter { !it.isSystem && it.e2eeUnreadableReason == null && it.text.isNotBlank() }
                .map { SearchHitRow(it.id, it.authorName, it.text, it.at) }
        }
        ChatSearchSheet(
            remoteHits = remoteHits,
            localHits = localHits,
            strings = strings,
            answeredFor = ui.searchResultsFor,
            mentionsQuery = if (mentionsOnly) mentionsQuery else null,
            onSearch = { q -> viewModel.searchChannel(channelId, q) },
            onJump = { id ->
                showSearchSheet = false
                val target = ui.searchResults.firstOrNull { it.id == id }?.channel
                viewModel.clearChannelSearch()
                if (mentionsOnly && target != null && target != channelId) {
                    viewModel.openMention(target, id)
                } else jumpTo = id
            },
            onDismiss = {
                showSearchSheet = false
                viewModel.clearChannelSearch()
            },
        )
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun DmChatScreen(
    withId: String,
    ui: RooftopUiState,
    voice: LiveVoiceState,
    frontUrl: String,
    strings: UiStrings,
    viewModel: RooftopViewModel,
    onBack: () -> Unit,
    onView: (ViewerAlbum) -> Unit,
    onOpenPerson: (PersonTarget) -> Unit,
    onOpenVoice: () -> Unit,
    onStartCall: () -> Unit,
    /** Asks for the microphone first, when it was not given yet. */
    withMicrophone: (() -> Unit) -> Unit,
    onRetryWaiting: (String) -> Unit = viewModel::retryOutgoingMessage,
    onComposerHeight: (Int) -> Unit = {},
) {
    val p = LocalRooftopPalette.current
    val friend = ui.friends.firstOrNull { it.id == withId }
    val group = ui.groups.firstOrNull { it.id == withId }
    val title = ui.dmName(withId, strings)
    val subtitle = when {
        friend != null -> friend.mood?.takeIf { friend.online && it.isNotBlank() } ?: strings.statusWord(friend.effectiveStatus)
        group != null -> memberCount(group.people.size, strings)
        else -> ""
    }
    val rawNotes = ui.dmNotes[withId].orEmpty()
    val hasMore = ui.dmHasMore[withId] == true
    val peopleMap = remember(ui.friends, group, ui.dmRequests, ui.meAccountId, ui.account.name, ui.selfAvatar) {
        buildMap<String, DmPersonMeta> {
            ui.friends.forEach {
                put(it.id, DmPersonMeta(it.shownName, it.avatar, it.color, it.official))
            }
            group?.people?.forEach {
                val existing = get(it.id)
                put(
                    it.id,
                    DmPersonMeta(
                        name = existing?.name ?: it.name,
                        avatar = it.avatar ?: existing?.avatar,
                        color = existing?.color,
                        official = existing?.official == true,
                    ),
                )
            }
            ui.dmRequests.forEach {
                if (!containsKey(it.from)) {
                    put(it.from, DmPersonMeta(it.name, it.avatar, null, false))
                }
            }
            put(ui.meAccountId, DmPersonMeta(ui.account.name ?: "Me", ui.selfAvatar, null, false))
        }
    }

    val effectiveStyleView = remember(ui.chatStyleView) {
        RooftopChatStyleEngine.effectiveStyleView(ui.chatStyleView, ChatStyleView.FULL)
    }
    val chatSurfaces = remember(p.id) { paletteChatSurfaces(p) }

    val waiting = remember(ui.waitingMessages, withId) { ui.waitingMessages.filter { it.isDm && it.target == withId } }
    val (displayMessages, waitingMessages) = remember(rawNotes, waiting, peopleMap, frontUrl, ui.meAccountId, effectiveStyleView, chatSurfaces, p.id, strings, ui.language) {
        fun shown(n: DirectNote): DisplayMessage {
            val meta = peopleMap[n.from]
            val authorName = meta?.name ?: strings.memberFallback
            val resolvedAvatarId = resolveChatAuthorAvatar(n.persona, meta?.avatar)
            val colorHex = if (effectiveStyleView != ChatStyleView.SOBER) {
                n.persona?.color?.takeIf { it.isNotBlank() } ?: meta?.color?.takeIf { it.isNotBlank() }
            } else {
                null
            }
            val isDefaultOrPlain = n.persona == null || n.persona.id == null || n.persona.id == "default"
            return DisplayMessage(
                id = n.id,
                authorId = n.from,
                authorName = n.persona?.name?.takeIf { it.isNotBlank() } ?: authorName,
                authorAvatar = MediaUrls.fileUrl(frontUrl, true, resolvedAvatarId),
                authorColor = colorHex?.let {
                    parseStyleHex(RooftopChatStyleEngine.adaptTextColor(it, !p.isDark, chatSurfaces), p.t1)
                },
                isOfficial = (meta?.official == true) && isDefaultOrPlain,
                text = if (n.call) callWords(n.callMissed, n.callDurationSec, messagesStringsFor(ui.language)) else n.text,
                at = n.at,
                edited = n.edited != null,
                isMine = n.from == ui.meAccountId,
                reply = n.reply,
                files = n.files,
                reactions = n.reactions,
                embeds = emptyList(),
                isSystem = n.system || n.call,
                translationKey = "dm:$withId:${n.id}",
                sound = n.sound ?: n.heard,
                wizz = n.wizz,
                pinned = n.pinned,
                isEncrypted = n.e2ee != null,
                e2eeUnreadableReason = n.e2eeUnreadableReason,
                persona = n.persona,
            )
        }
        rawNotes.map(::shown) to waiting.map { one ->
            val replyRef = one.replyId?.let { id ->
                rawNotes.firstOrNull { it.id == id }?.let { ReplyRef(it.id, it.from, peopleMap[it.from]?.name.orEmpty(), it.text) }
                    ?: if (!one.replyAuthor.isNullOrBlank() || !one.replyPreview.isNullOrBlank()) {
                        ReplyRef(id, "", one.replyAuthor.orEmpty(), one.replyPreview.orEmpty())
                    } else null
            }
            WaitingMessage(one, shown(DirectNote(id = one.rowId, from = ui.meAccountId, text = one.text, at = one.at, persona = one.persona, reply = replyRef)))
        }
    }

    val focusManager = LocalFocusManager.current
    val keyboardController = LocalSoftwareKeyboardController.current
    var showE2eeSheet by remember(withId) { mutableStateOf(false) }
    var showPinsSheet by remember(withId) { mutableStateOf(false) }
    var showSearchSheet by remember(withId) { mutableStateOf(false) }
    var showInfoSheet by remember(withId) { mutableStateOf(false) }
    var showMoreMenu by remember(withId) { mutableStateOf(false) }
    var jumpTo by remember(withId) { mutableStateOf<Long?>(null) }
    val isDmEncrypted = ui.dmE2eeTargets.contains(withId)
    val canToggleE2ee = viewModel.canEnableDmE2ee(withId)
    val isTranslated = ui.translateOn && !isDmEncrypted && ui.autoTranslateChannels.contains(autoTranslateKey(isDm = true, place = "", target = withId))
    val isLoadingHistory = rawNotes.isEmpty() && withId !in ui.loadedDms && (ui.homeConnected || ui.isNetworkAvailable)

    ChatScaffoldBody(
        conversationKey = "dm:$withId",
        title = title,
        subtitle = subtitle,
        onComposerHeight = onComposerHeight,
        isDm = true,
        bubbles = group == null && hasBubbles(withId),
        isConnected = ui.homeConnected,
        isLoadingHistory = isLoadingHistory,
        isEncryptedConversation = isDmEncrypted,
        onOpenE2eeSheet = if (canToggleE2ee || isDmEncrypted) {
            {
                focusManager.clearFocus()
                keyboardController?.hide()
                showE2eeSheet = true
            }
        } else null,
        baseUrl = frontUrl,
        meId = ui.meAccountId,
        messages = displayMessages,
        hasMore = hasMore,
        typingText = formatTypingIndicator(
            typerIds = ui.dmTyping[withId].orEmpty(),
            isTyping = strings.isTyping,
            meId = ui.meAccountId,
            nameOf = { peopleMap[it]?.name },
            fallbackTitle = if (group == null) title else null,
        ),
        mentionCandidates = group?.people
            ?.filter { it.id != ui.meAccountId }
            ?.map { it.name }
            ?: listOfNotNull(friend?.shownName),
        mentionIndex = remember(group, friend, ui.meAccountId, ui.account.name, ui.profiles) {
            val others = group?.people
                ?.filter { it.id != ui.meAccountId }
                ?.map { it.name }
                ?: listOfNotNull(friend?.shownName)
            val aliases = myMentionAliases(
                memberName = null,
                accountName = ui.account.name,
                profiles = ui.profiles,
                otherMemberNames = others,
            )
            val known = (others + aliases)
                .map(String::trim).filter(String::isNotEmpty).distinct()
            val people = group?.people?.map { it.name to it.id }
                ?: listOfNotNull(friend?.let { it.shownName to it.id })
            MentionIndex(
                myAliases = aliases, knownNames = known, allowBroad = group != null,
                profiles = people + aliases.map { it to ui.meAccountId },
            )
        },
        ui = ui,
        voice = voice,
        strings = strings,
        onBack = onBack,
        onOpenVoice = onOpenVoice,
        onToggleMute = viewModel.voiceEngine::toggleMute,
        onToggleDeafen = viewModel.voiceEngine::toggleDeafen,
        onLeaveVoice = viewModel::leaveVoice,
        topActions = {
            if (canToggleE2ee || isDmEncrypted) {
                IconButton(onClick = {
                    focusManager.clearFocus()
                    keyboardController?.hide()
                    showE2eeSheet = true
                }) {
                    Icon(
                        imageVector = if (isDmEncrypted) Icons.Rounded.Security else Icons.Rounded.LockOpen,
                        contentDescription = "E2EE",
                        tint = if (isDmEncrypted) p.green else p.t2,
                    )
                }
            }
            if (friend?.official != true) {
                IconButton(onClick = {
                    focusManager.clearFocus()
                    keyboardController?.hide()
                    onStartCall()
                }) {
                    Icon(Icons.Rounded.Call, contentDescription = strings.call, tint = p.green)
                }
            }
            // Match iOS: keep secondary actions behind one overflow button so the peer name never crushes to "...".
            Box {
                IconButton(onClick = {
                    focusManager.clearFocus()
                    keyboardController?.hide()
                    showMoreMenu = true
                }) {
                    Icon(Icons.Rounded.MoreVert, contentDescription = strings.parity.conversationInfo, tint = if (isTranslated) p.accent else p.t2)
                }
                DropdownMenu(
                    expanded = showMoreMenu,
                    onDismissRequest = { showMoreMenu = false },
                    containerColor = p.s2,
                ) {
                    if (friend?.official != true) {
                        val block = viewModel.dmWizzBlockNow(withId)
                        val canWizz = block == null
                        DropdownMenuItem(
                            text = {
                                Column {
                                    Text(strings.wizz, color = if (canWizz) p.t1 else p.t3)
                                    wizzWhy(strings, block)?.let { Text(it, color = p.t2, fontSize = 12.sp) }
                                }
                            },
                            leadingIcon = { Icon(Icons.Rounded.Bolt, contentDescription = null, tint = if (canWizz) p.amber else p.t3) },
                            enabled = canWizz,
                            onClick = { showMoreMenu = false; viewModel.wizzDm(withId) },
                        )
                    }
                    DropdownMenuItem(
                        text = { Text(strings.search, color = p.t1) },
                        leadingIcon = { Icon(Icons.Rounded.Search, contentDescription = null, tint = p.t2) },
                        onClick = { showMoreMenu = false; showSearchSheet = true },
                    )
                    DropdownMenuItem(
                        text = { Text(strings.pins, color = p.t1) },
                        leadingIcon = { Icon(Icons.Rounded.PushPin, contentDescription = null, tint = p.t2) },
                        onClick = { showMoreMenu = false; showPinsSheet = true },
                    )
                    if (ui.translateOn && !isDmEncrypted) {
                        TranslateToggleItem(strings, on = isTranslated) {
                            showMoreMenu = false
                            viewModel.toggleAutoTranslate(isDm = true, target = withId)
                        }
                    }
                    DropdownMenuItem(
                        text = { Text(strings.parity.conversationInfo, color = p.t1) },
                        leadingIcon = { Icon(Icons.Rounded.Info, contentDescription = null, tint = p.t2) },
                        onClick = { showMoreMenu = false; showInfoSheet = true },
                    )
                }
            }
        },
        waiting = waitingMessages,
        waitingActions = remember(viewModel, onRetryWaiting) { WaitingActions(onRetryWaiting, viewModel::takeBackWaiting, viewModel::removeWaitingFile, viewModel::waitingFileBytes) },
        onLoadOlder = { viewModel.loadOlderDmMessages(withId) },
        hasNewer = ui.dmHasNewer[withId] == true,
        aroundMissId = ui.dmAroundMiss[withId],
        onJumpAround = { targetId -> viewModel.jumpAroundDm(withId, targetId) },
        onJumpToPresent = { viewModel.jumpToPresentDm(withId) },
        onLoadNewer = { viewModel.loadNewerDm(withId) },
        onClearHighlight = viewModel::clearHighlightMessage,
        jumpTo = jumpTo,
        onJumped = { found ->
            jumpTo = null
            if (!found) viewModel.showToast(strings.messageGone)
        },
        onSend = { text, replyId -> viewModel.sendDmMessage(withId, text, replyId) },
        onEdit = { id, text -> viewModel.editDmMessage(withId, id, text) },
        onDelete = { id -> viewModel.deleteDmMessage(withId, id) },
        onReact = { id, emoji -> viewModel.reactDmMessage(withId, id, emoji) },
        onPin = { id -> viewModel.pinDmMessage(withId, id, true) },
        onUnpin = { id -> viewModel.pinDmMessage(withId, id, false) },
        onTyping = { viewModel.sendDmTyping(withId) },
        onAttachUris = { uris -> viewModel.attachUris(uris, isHome = true) },
        onRemoveStaged = viewModel::removeStagedAttachment,
        onDescribeStaged = viewModel::describeFile,
        onCoverStaged = viewModel::coverFile,
        onToggleHdStaged = viewModel::toggleHdFile,
        onSendWizz = { viewModel.wizzDm(withId) },
        canSendWizz = viewModel.dmWizzBlockNow(withId) == null,
        onSearchGifs = viewModel::searchGifs,
        onTranslate = { key, text -> viewModel.translateMessage(key, text) },
        onClearTranslation = viewModel::clearTranslation,
        draftTranslation = draftTranslationOf(ui, "dm:$withId", viewModel),
        onView = onView,
        drafts = viewModel.drafts,
        onConsumePendingComposerText = viewModel::consumePendingComposerText,
        onOpenVault = viewModel::openE2eeVaultSheet,
        onLoadEncryptedAttachment = { fileId -> viewModel.loadDecryptedAttachmentBytes(fileId, frontUrl, isHome = true) },
        linkPreviews = viewModel.linkPreviews,
        onAskLinkPreview = viewModel::askLinkPreview,
        onReport = { msg, why, detail ->
            viewModel.reportDmMessage(msg.authorId, msg.id, why, detail)
        },
        onProfile = { onOpenPerson(PersonTarget(accountId = it)) },
        onBlockAuthor = if (friend?.official != true) { authorId ->
            onOpenPerson(PersonTarget(accountId = authorId, step = PersonStep.BLOCK))
        } else null,
        styleView = effectiveStyleView,
        roomBg = null,
        activeProfile = viewModel.activeUserProfile(),
        onUpdateStyle = { col, st, clear -> viewModel.saveChatStyle(col, st, clear) },
        onSetReaderView = viewModel::setChatStyleView,
        onStyleNotice = viewModel::showToast,
    )

    if (showE2eeSheet) {
        val status = remember(ui.e2eeRevision, withId) { viewModel.e2eeStatus(isDm = true, target = withId) }
        E2eeSessionBottomSheet(
            isDm = true,
            isEncrypted = isDmEncrypted,
            canToggle = canToggleE2ee,
            vaultState = ui.e2eeVaultState,
            status = status,
            isFrench = ui.language.startsWith("fr"),
            onToggle = { enabled ->
                viewModel.setDmE2ee(withId, enabled)
                showE2eeSheet = false
            },
            onOpenVault = {
                showE2eeSheet = false
                viewModel.openE2eeVaultSheet()
            },
            onCopySafetyCode = { viewModel.showToast(if (ui.language.startsWith("fr")) "Code de sécurité copié" else "Safety code copied") },
            onDismiss = { showE2eeSheet = false },
        )
    }

    if (showPinsSheet) {
        LaunchedEffect(withId) { viewModel.fetchDmPins(withId) }
        PinsSheet(
            pins = ui.dmPins[withId]?.map { n ->
                PinRow(n.id, n.persona?.name?.takeIf { it.isNotBlank() } ?: peopleMap[n.from]?.name ?: strings.memberFallback, n.text, n.files, n.e2eeUnreadableReason != null)
            },
            emptyText = strings.noPinsDm,
            strings = strings,
            onJump = { id -> showPinsSheet = false; jumpTo = id },
            onUnpin = { id -> viewModel.pinDmMessage(withId, id, false) },
            onDismiss = { showPinsSheet = false },
        )
    }

    if (showSearchSheet) {
        val remoteHits = remember(ui.dmSearchResults, peopleMap, strings) {
            ui.dmSearchResults
                .filter { it.e2ee == null }
                .map { n ->
                    val author = n.persona?.name?.takeIf { it.isNotBlank() } ?: peopleMap[n.from]?.name ?: strings.memberFallback
                    SearchHitRow(n.id, author, searchHitText(n.text, n.files), n.at)
                }
        }
        val localHits = remember(displayMessages) {
            displayMessages.filter { !it.isSystem && it.e2eeUnreadableReason == null && it.text.isNotBlank() }
                .map { SearchHitRow(it.id, it.authorName, it.text, it.at) }
        }
        ChatSearchSheet(
            remoteHits = remoteHits,
            localHits = localHits,
            strings = strings,
            answeredFor = ui.dmSearchResultsFor,
            onSearch = { q -> viewModel.searchDm(withId, q) },
            onJump = { id ->
                showSearchSheet = false
                viewModel.clearDmSearch()
                jumpTo = id
            },
            onDismiss = {
                showSearchSheet = false
                viewModel.clearDmSearch()
            },
        )
    }

    if (showInfoSheet) {
        DmInfoSheet(
            withId = withId,
            title = title,
            friend = friend,
            group = group,
            allFriends = ui.friends,
            meAccountId = ui.meAccountId,
            rawNotes = rawNotes,
            frontUrl = frontUrl,
            isEncrypted = isDmEncrypted,
            canToggleE2ee = canToggleE2ee,
            strings = strings,
            onStartCall = {
                showInfoSheet = false
                onStartCall()
            },
            onOpenPins = {
                showInfoSheet = false
                showPinsSheet = true
            },
            onOpenE2ee = {
                showInfoSheet = false
                showE2eeSheet = true
            },
            onView = { album ->
                showInfoSheet = false
                onView(album)
            },
            onRenameGroup = { newName -> viewModel.renameGroup(withId, newName) },
            onAddGroupMembers = { ids -> viewModel.addFriendsToGroup(withId, ids) },
            onKickGroupMember = { memberId -> viewModel.kickGroupMember(withId, memberId) },
            onTransferGroup = { memberId -> viewModel.transferGroup(withId, memberId) },
            onLeaveGroup = {
                showInfoSheet = false
                viewModel.leaveGroup(withId)
            },
            onPerson = { id, step ->
                showInfoSheet = false
                onOpenPerson(PersonTarget(accountId = id, step = step))
            },
            person = friend?.takeIf { !it.official }?.let { one ->
                val context = LocalContext.current
                LaunchedEffect(one.id) { viewModel.askMutuals(one.id) }
                fun go(address: String, room: WhereInfo? = null) {
                    showInfoSheet = false
                    if (!viewModel.goToServer(address, room)) openWebLink(context, address)
                }
                DmPerson(
                    where = roomToJoin(one, voice),
                    invites = roomInvites(ui.activeSpace, voice),
                    seated = { room -> ui.activeSpace.members.count { it.voice?.channel == room } },
                    mutuals = ui.dmMutuals[one.id],
                    note = remember(one.id) { viewModel.friendNote(one.id) },
                    onJoin = { withMicrophone { go(it.base, it) } },
                    onInvite = { viewModel.inviteToRoom(one.id, it) },
                    onNote = { viewModel.setFriendNote(one.id, it) },
                    onFriend = viewModel::openDm,
                    onServer = { go(it) },
                )
            },
            onDismiss = { showInfoSheet = false },
        )
    }
}

private data class PinRow(val id: Long, val author: String, val text: String, val files: List<FileRef>, val unreadable: Boolean)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun ChatSearchSheet(
    remoteHits: List<SearchHitRow>,
    localHits: List<SearchHitRow>,
    answeredFor: String?,
    mentionsQuery: String? = null,
    strings: UiStrings,
    onSearch: (String) -> Unit,
    onJump: (Long) -> Unit,
    onDismiss: () -> Unit,
) {
    val p = LocalRooftopPalette.current
    var q by remember { mutableStateOf("") }
    val activeQuery = mentionsQuery ?: q.trim()
    // What the server found for other words is not shown under these.
    val answered = answeredFor == activeQuery
    val merged = remember(activeQuery, answered, remoteHits, localHits) {
        if (mentionsQuery != null) {
            if (answered) remoteHits else emptyList()
        } else mergeLocalAndRemoteSearch(activeQuery, if (answered) remoteHits else emptyList(), localHits)
    }
    LaunchedEffect(activeQuery, mentionsQuery) {
        if (mentionsQuery == null && activeQuery.length >= 2) {
            delay(250L)
            onSearch(activeQuery)
        }
    }
    val searchSheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = searchSheetState,
        containerColor = p.s1,
        contentWindowInsets = { WindowInsets(0, 0, 0, 0) },
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .windowInsetsPadding(WindowInsets.navigationBars.union(WindowInsets.ime))
                .padding(horizontal = 16.dp, vertical = 12.dp),
        ) {
            Text(if (mentionsQuery != null) strings.recentMentions else strings.search, color = p.t1, fontWeight = FontWeight.Bold, fontSize = 18.sp)
            Spacer(Modifier.height(10.dp))
            if (mentionsQuery == null) Row(verticalAlignment = Alignment.CenterVertically) {
                OutlinedTextField(
                    value = q,
                    onValueChange = { q = it },
                    placeholder = { Text(strings.search) },
                    singleLine = true,
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                    keyboardActions = KeyboardActions(onSearch = {
                        if (activeQuery.isNotEmpty()) {
                            onSearch(activeQuery)
                        }
                    }),
                    modifier = Modifier.weight(1f),
                    shape = RoundedCornerShape(12.dp),
                )
                Spacer(Modifier.width(8.dp))
                IconButton(onClick = {
                    if (activeQuery.isNotEmpty()) {
                        onSearch(activeQuery)
                    }
                }) {
                    Icon(Icons.Rounded.Search, contentDescription = strings.search, tint = p.accent)
                }
            }
            Spacer(Modifier.height(10.dp))
            if (mentionsQuery != null && !answered) {
                Text(strings.loading, color = p.t3)
            } else if (activeQuery.isNotEmpty() && merged.isEmpty() && answered) {
                Text(strings.noResults, color = p.t3, fontSize = 14.sp, modifier = Modifier.padding(vertical = 16.dp))
            } else {
                LazyColumn(
                    modifier = Modifier
                        .weight(1f, fill = false)
                        .heightIn(min = 120.dp, max = 340.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    items(merged, key = { it.id }) { m ->
                        Surface(
                            color = p.s2,
                            shape = RoundedCornerShape(12.dp),
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable(onClickLabel = strings.jump) { onJump(m.id) },
                        ) {
                            Column(modifier = Modifier.padding(12.dp)) {
                                Text("${m.author} · ${formatTimeShort(m.at)}", color = p.t3, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                Text(m.text, color = p.t1, fontSize = 14.sp, maxLines = 3, overflow = TextOverflow.Ellipsis)
                            }
                        }
                    }
                }
            }
            Spacer(Modifier.height(8.dp))
        }
    }
}

/** The pinned messages of a channel or a conversation, as they change: a tap goes to the message. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun PinsSheet(
    pins: List<PinRow>?,
    emptyText: String,
    strings: UiStrings,
    onJump: (Long) -> Unit,
    onUnpin: ((Long) -> Unit)?,
    onDismiss: () -> Unit,
) {
    val p = LocalRooftopPalette.current
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState,
        containerColor = p.s1,
        contentWindowInsets = { WindowInsets(0, 0, 0, 0) },
    ) {
        Column(modifier = Modifier.fillMaxWidth().navigationBarsPadding().padding(16.dp)) {
            Text(strings.pins, color = p.t1, fontWeight = FontWeight.Bold, fontSize = 18.sp)
            Spacer(Modifier.height(10.dp))
            if (pins.isNullOrEmpty()) {
                Text(if (pins == null) strings.loading else emptyText, color = p.t3, fontSize = 14.sp, modifier = Modifier.padding(vertical = 16.dp))
            } else {
                LazyColumn(modifier = Modifier.heightIn(max = 360.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    items(pins, key = { it.id }) { pin ->
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(12.dp))
                                .background(p.s2)
                                .clickable(onClickLabel = strings.jump) { onJump(pin.id) }
                                .padding(start = 12.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Column(modifier = Modifier.weight(1f).padding(vertical = 12.dp)) {
                                Text(pin.author, color = p.accentSoft, fontWeight = FontWeight.SemiBold, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                Spacer(Modifier.height(2.dp))
                                val said = when {
                                    pin.unreadable -> "🔒"
                                    pin.text.isNotBlank() -> pin.text
                                    else -> pin.files.joinToString(", ") { it.name ?: "📎" }
                                }
                                Text(said, color = p.t1, fontSize = 14.sp, maxLines = 6, overflow = TextOverflow.Ellipsis)
                            }
                            if (onUnpin != null) {
                                TextButton(onClick = { onUnpin(pin.id) }) {
                                    Text(strings.unpin, color = p.t2, fontSize = 13.sp)
                                }
                            }
                        }
                    }
                }
            }
            Spacer(Modifier.height(16.dp))
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
private fun ChatScaffoldBody(
    onShowChannels: (() -> Unit)? = null,
    conversationKey: String,
    title: String,
    subtitle: String,
    isDm: Boolean,
    hash: Boolean = false,
    bubbles: Boolean = false,
    isConnected: Boolean = true,
    isLoadingHistory: Boolean = false,
    pictureUrl: String? = null,
    bannerUrl: String? = null,
    isEncryptedConversation: Boolean = false,
    onOpenE2eeSheet: (() -> Unit)? = null,
    baseUrl: String,
    meId: String,
    messages: List<DisplayMessage>,
    hasMore: Boolean,
    typingText: String?,
    mentionCandidates: List<String>,
    mentionIndex: MentionIndex = MentionIndex.EMPTY,
    ui: RooftopUiState,
    voice: LiveVoiceState,
    strings: UiStrings,
    onBack: () -> Unit,
    onOpenVoice: () -> Unit,
    onToggleMute: () -> Unit,
    onToggleDeafen: () -> Unit,
    onLeaveVoice: () -> Unit,
    topActions: @Composable () -> Unit,
    waiting: List<WaitingMessage>,
    waitingActions: WaitingActions,
    onLoadOlder: () -> Unit,
    hasNewer: Boolean = false,
    aroundMissId: Long? = null,
    onJumpAround: (Long) -> Unit = {},
    onJumpToPresent: () -> Unit = {},
    onLoadNewer: () -> Unit = {},
    onClearHighlight: () -> Unit = {},
    jumpTo: Long? = null,
    onJumped: (found: Boolean) -> Unit = {},
    /** False when the words did not leave: they stay in the composer. */
    onSend: (String, Long?) -> Boolean,
    onEdit: (Long, String) -> Boolean,
    onDelete: (Long) -> Unit,
    onReact: (Long, String) -> Unit,
    onPin: (Long) -> Unit,
    onUnpin: ((Long) -> Unit)? = null,
    canPin: Boolean = true,
    canDeleteOthers: Boolean = false,
    onTyping: () -> Unit,
    onAttachUris: (List<Uri>) -> Unit,
    onRemoveStaged: (String) -> Unit,
    onDescribeStaged: (String, String) -> Unit,
    onCoverStaged: (String, Boolean) -> Unit,
    onToggleHdStaged: (String) -> Unit = {},
    onSendWizz: (() -> Unit)? = null,
    canSendWizz: Boolean = false,
    onSearchGifs: (String) -> Unit,
    onTranslate: (String, String) -> Unit,
    onClearTranslation: (String) -> Unit,
    onView: (ViewerAlbum) -> Unit,
    draftTranslation: DraftTranslation?,
    drafts: Drafts,
    onConsumePendingComposerText: () -> String? = { null },
    onOpenVault: () -> Unit = {},
    onLoadEncryptedAttachment: suspend (String) -> ByteArray? = { null },
    linkPreviews: LinkPreviews,
    onAskLinkPreview: suspend (String) -> LinkPreview?,
    onReport: ((DisplayMessage, String, String) -> Unit)? = null,
    onProfile: ((String) -> Unit)? = null,
    onBlockAuthor: ((String) -> Unit)? = null,
    styleView: ChatStyleView = ChatStyleView.FULL,
    roomBg: String? = null,
    activeProfile: UserProfile = UserProfile(),
    onUpdateStyle: (String?, ChatStyle?, Boolean) -> Unit = { _, _, _ -> },
    onSetReaderView: (ChatStyleView) -> Unit = {},
    onStyleNotice: (String) -> Unit = {},
    lobbyGuide: (@Composable () -> Unit)? = null,
    /** How tall the place where one writes is, keyboard included; 0 once the conversation is left. */
    onComposerHeight: (Int) -> Unit = {},
) {
    val p = LocalRooftopPalette.current
    DisposableEffect(Unit) { onDispose { onComposerHeight(0) } }
    val context = LocalContext.current
    val focusManager = LocalFocusManager.current
    val keyboardController = LocalSoftwareKeyboardController.current
    val composerFocusRequester = remember { FocusRequester() }
    val scope = rememberCoroutineScope()
    val listState = key(conversationKey) { rememberLazyListState() }
    val reversedMessages = remember(messages) { messages.asReversed() }
    // New words for a message already there are shown in its place; the others wait below the last one.
    val edits = remember(waiting) { waiting.mapNotNull { row -> row.one.editId?.let { it to row.one } }.toMap() }
    val outgoing = remember(waiting) { waiting.filter { it.one.editId == null }.asReversed() }
    val below by rememberUpdatedState(outgoing.size)

    fun dismissIme() {
        focusManager.clearFocus()
        keyboardController?.hide()
    }

    fun focusComposer() {
        runCatching { composerFocusRequester.requestFocus() }
        keyboardController?.show()
    }

    var composerText by remember(conversationKey) { drafts.of(conversationKey) }
    var composerField by remember(conversationKey) {
        mutableStateOf(TextFieldValue(composerText, TextRange(composerText.length)))
    }
    val activeComposerField = if (composerField.text == composerText) {
        composerField
    } else {
        TextFieldValue(composerText, TextRange(composerText.length))
    }
    LaunchedEffect(conversationKey, ui.pendingComposerText) {
        val shared = onConsumePendingComposerText()
        if (!shared.isNullOrBlank()) {
            composerText = if (composerText.isBlank()) shared else "$composerText\n$shared"
        }
    }
    var replyingTo by remember(conversationKey) { mutableStateOf<DisplayMessage?>(null) }
    var editingMsg by remember(conversationKey) { mutableStateOf<DisplayMessage?>(null) }
    // Going back is one swipe away: what was being written is there on return, but not a message's edit.
    DisposableEffect(conversationKey) {
        onDispose {
            if (editingMsg != null) {
                composerText = drafts.endEditing(conversationKey)
            }
        }
    }
    var actionTarget by remember(conversationKey) { mutableStateOf<DisplayMessage?>(null) }
    var reportTarget by remember(conversationKey) { mutableStateOf<DisplayMessage?>(null) }
    var showAttachMenu by remember(conversationKey) { mutableStateOf(false) }
    var editingStagedId by remember(conversationKey) { mutableStateOf<String?>(null) }
    var showGifPicker by remember(conversationKey) { mutableStateOf(false) }
    var lastTypingSentMs by remember(conversationKey) { mutableStateOf(0L) }

    // Native Android Photo & Video picker (ImageAndVideo)
    val mediaPicker = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.PickMultipleVisualMedia(maxItems = 10)
    ) { uris ->
        if (uris.isNotEmpty()) onAttachUris(uris)
    }

    // Native Android Document/File picker (*/*)
    val filePicker = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.OpenMultipleDocuments()
    ) { uris ->
        if (uris.isNotEmpty()) onAttachUris(uris)
    }

    // Native Android Camera capture via scoped FileProvider (survives camera rotation via rememberSaveable).
    var pendingCameraPath by rememberSaveable(conversationKey) { mutableStateOf<String?>(null) }
    val cameraLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.TakePicture()
    ) { saved ->
        val path = pendingCameraPath
        pendingCameraPath = null
        val file = path?.let(::File)
        if (saved && file != null && file.exists() && file.length() > 0L) {
            runCatching {
                FileProvider.getUriForFile(context, cameraFileProviderAuthority(context.packageName), file)
            }.onSuccess { uri ->
                onAttachUris(listOf(uri))
            }.onFailure {
                cleanupCameraCapture(path)
                onStyleNotice(strings.cameraUnavailable)
            }
        } else {
            cleanupCameraCapture(path)
        }
    }

    fun launchCameraCapture() {
        if (!context.packageManager.hasSystemFeature(PackageManager.FEATURE_CAMERA_ANY)) {
            onStyleNotice(strings.cameraUnavailable)
            return
        }
        val file = runCatching { createCameraCaptureFile(context.cacheDir) }.getOrNull()
        if (file == null) {
            onStyleNotice(strings.cameraUnavailable)
            return
        }
        val uri = runCatching {
            FileProvider.getUriForFile(context, cameraFileProviderAuthority(context.packageName), file)
        }.getOrNull()
        if (uri == null) {
            cleanupCameraCapture(file.absolutePath)
            onStyleNotice(strings.cameraUnavailable)
            return
        }
        pendingCameraPath = file.absolutePath
        try {
            cameraLauncher.launch(uri)
        } catch (_: ActivityNotFoundException) {
            pendingCameraPath = null
            cleanupCameraCapture(file.absolutePath)
            onStyleNotice(strings.cameraUnavailable)
        } catch (_: SecurityException) {
            pendingCameraPath = null
            cleanupCameraCapture(file.absolutePath)
            onStyleNotice(strings.cameraPermissionDenied)
        }
    }

    val cameraPermissionLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.RequestPermission()
    ) { granted ->
        if (granted) {
            launchCameraCapture()
        } else {
            onStyleNotice(strings.cameraPermissionDenied)
        }
    }

    fun requestAndLaunchCamera() {
        if (ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
            launchCameraCapture()
        } else {
            cameraPermissionLauncher.launch(Manifest.permission.CAMERA)
        }
    }

    // Unified jump state: reply quotes, pins, search results, and push notifications share one pipeline.
    var localJumpTo by remember(conversationKey) { mutableStateOf<Long?>(null) }
    var isSettlingJump by remember(conversationKey) { mutableStateOf(false) }
    val effectiveJumpTo = jumpTo ?: localJumpTo ?: ui.highlightMessageId

    // Bottom-anchored list (reverseLayout = true): index 0 is ALWAYS the newest message directly above the composer.
    val messagesNow by rememberUpdatedState(messages)
    val outgoingNow by rememberUpdatedState(outgoing)
    val isAtBottom by remember(listState) {
        derivedStateOf {
            (messagesNow.isEmpty() && outgoingNow.isEmpty()) || listState.firstVisibleItemIndex <= 1
        }
    }

    // Reset to newest message (index 0) when switching conversations, unless opening directly onto a target message.
    LaunchedEffect(conversationKey) {
        if (effectiveJumpTo == null && !hasNewer) {
            listState.scrollToItem(0)
        }
    }

    // When scrolled down to the bottom edge of a jumped `around` slice, page forward toward the present
    // via snapshotFlow so scrolling never triggers full-screen recomposition on every visible index change.
    LaunchedEffect(conversationKey, hasNewer, isSettlingJump, effectiveJumpTo) {
        if (!hasNewer || isSettlingJump || effectiveJumpTo != null) return@LaunchedEffect
        snapshotFlow { listState.firstVisibleItemIndex }
            .collect { idx ->
                if (idx <= 2 && messagesNow.isNotEmpty()) {
                    onLoadNewer()
                }
            }
    }

    // Auto-scroll to bottom (index 0) ONLY when a brand-new optimistic outgoing message is added,
    // never on pre-existing pending/failed items when opening a conversation or settling an older send.
    val seenOutgoingNonces = remember(conversationKey) { outgoing.mapTo(HashSet()) { it.one.nonce } }
    LaunchedEffect(conversationKey, outgoing) {
        val added = outgoing.any { it.one.nonce !in seenOutgoingNonces }
        seenOutgoingNonces.clear()
        outgoing.forEach { seenOutgoingNonces.add(it.one.nonce) }
        if (added) {
            isSettlingJump = false
            localJumpTo = null
            if (hasNewer) onJumpToPresent()
            listState.animateScrollToItem(0)
        }
    }

    // Keep pinned to newest message on incoming arrivals when already near bottom (never fighting an active jump or final forward page).
    val newestBefore = remember(conversationKey) { longArrayOf(messages.lastOrNull()?.id ?: 0L) }
    var wasHasNewer by remember(conversationKey) { mutableStateOf(hasNewer) }
    LaunchedEffect(conversationKey, hasNewer) {
        if (hasNewer) wasHasNewer = true
    }
    LaunchedEffect(conversationKey, messages.lastOrNull()?.id) {
        val newest = messages.lastOrNull()?.id ?: return@LaunchedEffect
        val prevNewest = newestBefore[0]
        val finishedForwardPaging = wasHasNewer && !hasNewer
        wasHasNewer = hasNewer
        if (newest <= prevNewest) {
            newestBefore[0] = newest
            return@LaunchedEffect
        }
        val suppress = effectiveJumpTo != null || isSettlingJump || hasNewer || finishedForwardPaging
        val near = listState.firstVisibleItemIndex <= 2
        val seen = listState.layoutInfo.visibleItemsInfo.firstOrNull()?.key as? Long
        val follow = wasAtTheEnd(reversedMessages.map { it.id }, seen, prevNewest) ?: near
        newestBefore[0] = newest
        if (suppress || !follow) return@LaunchedEffect
        if (near) listState.animateScrollToItem(0) else listState.scrollToItem(0)
    }

    // Unified jump-to-message: its page is asked for, then the list is held on it until it is at rest ([JumpSettle]).
    var litId by remember(conversationKey) { mutableStateOf<Long?>(null) }
    val held by rememberUpdatedState(reversedMessages)
    val more by rememberUpdatedState(hasMore)
    val miss by rememberUpdatedState(aroundMissId)
    val belowNow by rememberUpdatedState(below)
    val dragged by listState.interactionSource.collectIsDraggedAsState()
    LaunchedEffect(conversationKey, effectiveJumpTo) {
        val target = effectiveJumpTo ?: return@LaunchedEffect
        isSettlingJump = true
        val finishJump: (Boolean) -> Unit = { found ->
            localJumpTo = null
            if (jumpTo == target) onJumped(found)
            else if (!found) onJumped(false)
            if (ui.highlightMessageId == target) onClearHighlight()
            isSettlingJump = false
        }
        try {
            var askedAround = false
            while (true) {
                if (miss == target) {
                    finishJump(false)
                    return@LaunchedEffect
                }
                val idxInHeld = held.indexOfFirst { it.id == target }
                if (idxInHeld >= 0) {
                    val settle = JumpSettle(withFrameMillis { it })
                    while (true) {
                        val now = withFrameMillis { it }
                        // The finger decides.
                        if (dragged) break
                        val layout = listState.layoutInfo
                        val at = held.indexOfFirst { it.id == target }
                        val shown = layout.visibleItemsInfo.firstOrNull { it.key == target }?.let { Shown(it.offset, it.size) }
                        when (val step = settle.next(now, layout.viewportSize.height, held = at >= 0, shown)) {
                            SettleStep.Wait -> Unit
                            is SettleStep.Scroll -> {
                                listState.scrollToItem(belowNow + at, step.offset)
                                litId = target
                            }
                            SettleStep.Done -> break
                        }
                    }
                    finishJump(true)
                    return@LaunchedEffect
                }
                if (!askedAround) {
                    askedAround = true
                    onJumpAround(target)
                    val got = withTimeoutOrNull(4_500L) {
                        snapshotFlow { held.any { it.id == target } || miss == target }.first { it }
                    }
                    if (got == true) continue
                }
                when (val step = jumpStep(held.map { it.id }, target, more, pendingCount = belowNow)) {
                    is JumpStep.At -> continue
                    JumpStep.LoadOlder -> {
                        val oldest = held.lastOrNull()?.id
                        onLoadOlder()
                        val came = withTimeoutOrNull(8_000L) {
                            snapshotFlow { held.lastOrNull()?.id != oldest || held.any { it.id == target } || !more }.first { it }
                        }
                        if (came == null) {
                            finishJump(false)
                            return@LaunchedEffect
                        }
                    }
                    JumpStep.Gone -> {
                        if (held.isEmpty()) {
                            val loaded = withTimeoutOrNull(6_000L) { snapshotFlow { held.isNotEmpty() || miss == target }.first { it } }
                            if (loaded == true) continue
                        }
                        finishJump(false)
                        return@LaunchedEffect
                    }
                }
            }
        } finally {
            isSettlingJump = false
        }
    }
    LaunchedEffect(litId) {
        if (litId != null) {
            delay(1500)
            litId = null
        }
    }

    // @mention suggestion filter (only when selection is a collapsed caret, never mid-range selection)
    val activeMention = remember(activeComposerField.text, activeComposerField.selection) {
        if (!activeComposerField.selection.collapsed) null
        else extractActiveMention(activeComposerField.text, activeComposerField.selection.end)
    }
    val mentionMatches = remember(activeMention, mentionCandidates) {
        if (activeMention == null) emptyList()
        else rankMentionCandidates(activeMention.query, mentionCandidates, maxCount = 6)
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(parseHexColor(roomBg, p.s0))
            .statusBarsPadding(),
    ) {
        // Top Header
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .background(p.s1)
                .padding(horizontal = 6.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            IconButton(onClick = {
                dismissIme()
                onBack()
            }) {
                Icon(Icons.AutoMirrored.Rounded.ArrowBack, contentDescription = strings.back, tint = p.t1)
            }
            if (hash) {
                Icon(Icons.Rounded.Tag, contentDescription = null, tint = p.t3, modifier = Modifier.size(18.dp))
                Spacer(Modifier.width(4.dp))
            }
            if (pictureUrl != null) {
                RoomPicture(pictureUrl, size = RooftopGlyph.channelHeaderIcon)
                Spacer(Modifier.width(5.dp))
            }
            Column(modifier = Modifier.weight(1f)) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(
                        title,
                        color = p.t1,
                        fontWeight = FontWeight.Bold,
                        fontSize = 16.sp,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f, fill = false),
                    )
                    if (isEncryptedConversation) {
                        Surface(
                            color = p.green.copy(alpha = 0.16f),
                            shape = RoundedCornerShape(99.dp),
                            modifier = Modifier
                                .border(1.dp, p.green.copy(alpha = 0.45f), RoundedCornerShape(99.dp))
                                .clickable(enabled = onOpenE2eeSheet != null) { onOpenE2eeSheet?.invoke() },
                        ) {
                            Row(
                                modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(3.dp),
                            ) {
                                Icon(Icons.Rounded.Lock, contentDescription = null, tint = p.green, modifier = Modifier.size(10.dp))
                                Text("E2EE", color = p.green, fontSize = 10.sp, fontWeight = FontWeight.Bold)
                            }
                        }
                    }
                }
                // Who is writing is said here: nothing in the conversation moves for it.
                val connectionLine = if (connectionIsLost(conversationKey, isConnected, ui.isNetworkAvailable)) {
                    if (ui.isNetworkAvailable) strings.connecting else strings.offline
                } else null
                val line = typingText?.takeIf { it.isNotBlank() } ?: connectionLine ?: subtitle
                if (line.isNotBlank()) {
                    val lineColor = when {
                        line == typingText -> p.accent
                        line == connectionLine -> p.amber
                        else -> p.t3
                    }
                    Text(line, color = lineColor, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
            topActions()
        }
        HorizontalDivider(color = p.hairline)
        val imeVisible = WindowInsets.isImeVisible
        val showRoomBanner = bannerUrl != null && !imeVisible && isAtBottom && !voice.active
        AnimatedVisibility(
            visible = showRoomBanner,
            enter = expandVertically() + fadeIn(),
            exit = shrinkVertically() + fadeOut(),
        ) {
            Column(modifier = Modifier.fillMaxWidth()) {
                if (bannerUrl != null) {
                    AsyncImage(
                        model = rememberBoundedImageRequest(bannerUrl),
                        contentDescription = null,
                        contentScale = ContentScale.Crop,
                        modifier = Modifier.fillMaxWidth().aspectRatio(8f).background(p.s2),
                    )
                    HorizontalDivider(color = p.hairline)
                }
            }
        }

        // Optional compact voice bar when already in a call
        MiniVoiceDock(
            voice = voice,
            startedAt = ui.voiceStart(voice),
            strings = strings,
            onOpenVoice = onOpenVoice,
            onToggleMute = onToggleMute,
            onToggleDeafen = onToggleDeafen,
            onLeave = onLeaveVoice,
        )
        if (!imeVisible) lobbyGuide?.invoke()

        // Bottom-anchored Messages List: rides cleanly above the soft keyboard on every IME frame
        // so the keyboard NEVER covers the latest messages or the context you are replying to.
        val backAction by rememberUpdatedState(onShowChannels ?: onBack)
        Box(modifier = Modifier.weight(1f).fillMaxWidth().navigationSwipe(conversationKey, backOnly = true, edgeOnly = isDm) {
            dismissIme()
            backAction()
        }) {
            if (messages.isEmpty() && outgoing.isEmpty()) {
                if (isLoadingHistory) {
                    Box(modifier = Modifier.align(Alignment.Center).padding(24.dp), contentAlignment = Alignment.Center) {
                        CircularProgressIndicator(color = p.accent, modifier = Modifier.size(28.dp), strokeWidth = 2.5.dp)
                    }
                } else if (!isConnected && !ui.isNetworkAvailable) {
                    Column(
                        modifier = Modifier.align(Alignment.Center).padding(24.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                    ) {
                        Text(strings.offlineTitle, color = p.t2, fontWeight = FontWeight.SemiBold, fontSize = 15.sp, textAlign = TextAlign.Center)
                        Spacer(Modifier.height(4.dp))
                        Text(strings.offlineSubtitle, color = p.t3, fontSize = 13.sp, textAlign = TextAlign.Center)
                    }
                } else {
                    Column(
                        modifier = Modifier.align(Alignment.Center).padding(24.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                    ) {
                        Text(strings.noMessagesYet, color = p.t2, fontWeight = FontWeight.SemiBold, fontSize = 15.sp)
                        Spacer(Modifier.height(4.dp))
                        Text(strings.startConversation, color = p.t3, fontSize = 13.sp)
                    }
                }
            } else {
                LazyColumn(
                    state = listState,
                    reverseLayout = true,
                    modifier = Modifier
                        .fillMaxSize()
                        .imeNestedScroll(),
                    contentPadding = PaddingValues(start = 12.dp, end = 12.dp, top = 10.dp, bottom = 14.dp),
                    verticalArrangement = Arrangement.spacedBy(0.dp, Alignment.Bottom),
                ) {
                    itemsIndexed(outgoing, key = { _, row -> "out:${row.one.nonce}" }) { idx, row ->
                        MessageRowItem(
                            msg = row.shown,
                            grouped = shouldGroupWithPrevious(outgoing.getOrNull(idx + 1)?.shown ?: reversedMessages.firstOrNull(), row.shown),
                            isDm = isDm,
                            bubbles = bubbles,
                            baseUrl = baseUrl,
                            meId = meId,
                            translatedText = null,
                            isTranslating = false,
                            strings = strings,
                            onProfile = null,
                            onSwipeReply = {},
                            onLongPress = {},
                            onReact = {},
                            onView = {},
                            onOpenLink = { href -> openWebLink(context, href) },
                            onHideTranslation = {},
                            isFrench = ui.language.startsWith("fr"),
                            linkPreviews = linkPreviews,
                            onAskLinkPreview = onAskLinkPreview,
                            styleView = styleView,
                            roomBg = roomBg,
                            mentionIndex = mentionIndex,
                            outgoing = { OutgoingBody(row.one, strings, ui.language, waitingActions) },
                        )
                    }
                    itemsIndexed(reversedMessages, key = { _, m -> m.id }) { idx, written ->
                        val edit = edits[written.id]
                        val msg = if (edit == null) written else written.copy(text = edit.text, edited = true)
                        val prevChrono = reversedMessages.getOrNull(idx + 1)
                        val grouped = shouldGroupWithPrevious(prevChrono, msg)
                        MessageRowItem(
                            msg = msg,
                            grouped = grouped,
                            highlighted = ui.highlightMessageId == msg.id || msg.id == litId,
                            isDm = isDm,
                            bubbles = bubbles,
                            baseUrl = baseUrl,
                            meId = meId,
                            translatedText = ui.translations[msg.translationKey],
                            isTranslating = ui.translatingKeys.contains(msg.translationKey),
                            strings = strings,
                            onSwipeReply = {
                                if (editingMsg != null) {
                                    editingMsg = null
                                    composerText = drafts.endEditing(conversationKey)
                                }
                                replyingTo = msg
                                focusComposer()
                            },
                            onProfile = onProfile,
                            onLongPress = {
                                dismissIme()
                                actionTarget = msg
                            },
                            onReact = { emoji -> onReact(msg.id, emoji) },
                            onJumpToMessage = { targetId -> localJumpTo = targetId },
                            onView = { album ->
                                dismissIme()
                                onView(album)
                            },
                            onOpenLink = { href ->
                                dismissIme()
                                openWebLink(context, href)
                            },
                            onHideTranslation = { onClearTranslation(msg.translationKey) },
                            isFrench = ui.language.startsWith("fr"),
                            vaultLocked = ui.e2eeVaultState == "locked",
                            onOpenVault = onOpenVault,
                            onLoadEncryptedAttachment = onLoadEncryptedAttachment,
                            linkPreviews = linkPreviews,
                            onAskLinkPreview = onAskLinkPreview,
                            styleView = styleView,
                            roomBg = roomBg,
                            mentionIndex = mentionIndex,
                            onCopyCode = {
                                onStyleNotice(if (ui.language.startsWith("fr")) "Code copié" else "Code copied")
                            },
                            outgoing = edit?.let { { OutgoingBody(it, strings, ui.language, waitingActions) } },
                        )
                    }
                    if (hasMore) {
                        item(key = "load_older") {
                            Box(modifier = Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
                                TextButton(onClick = onLoadOlder) {
                                    Text(strings.loadOlder, color = p.accentSoft, fontSize = 13.sp)
                                }
                            }
                        }
                    }
                }
            }

            // Centered Jump-to-bottom / Jump-to-present button
            androidx.compose.animation.AnimatedVisibility(
                visible = (hasNewer || !isAtBottom) && (messages.isNotEmpty() || outgoing.isNotEmpty()),
                modifier = Modifier.align(Alignment.BottomCenter).padding(bottom = 12.dp),
            ) {
                SmallFloatingActionButton(
                    onClick = {
                        localJumpTo = null
                        if (hasNewer) onJumpToPresent()
                        scope.launch { listState.animateScrollToItem(0) }
                    },
                    containerColor = p.s2,
                    contentColor = p.t1,
                    shape = CircleShape,
                ) {
                    Icon(Icons.Rounded.KeyboardArrowDown, contentDescription = strings.jumpToBottom)
                }
            }
        }

        if (isDm && ui.dmRequests.any { it.mode == "history" && conversationKey == "dm:${it.from}" }) {
            Text(
                strings.dmReadOnlyHistory,
                color = p.t2,
                modifier = Modifier.fillMaxWidth().background(p.s1).windowInsetsPadding(WindowInsets.navigationBars).padding(16.dp),
            )
        } else
        // Bottom Composer Dock: unified navigationBars ∪ ime insets inside p.s1 surface (zero double-padding!)
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .onSizeChanged { onComposerHeight(it.height) }
                .background(p.s1)
                .windowInsetsPadding(WindowInsets.navigationBars.union(WindowInsets.ime)),
        ) {
            // @mention autocomplete bar
            if (activeMention != null && mentionMatches.isNotEmpty()) {
                LazyRow(
                    modifier = Modifier.fillMaxWidth().background(p.s1).padding(horizontal = 10.dp, vertical = 6.dp),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    items(mentionMatches, key = { it.lowercase() }) { candidate ->
                        Surface(
                            color = p.s2,
                            shape = RoundedCornerShape(99.dp),
                            modifier = Modifier.clickable {
                                val updated = applyMentionCandidateValue(activeComposerField, activeMention, candidate)
                                composerField = updated
                                composerText = updated.text
                            },
                        ) {
                            Text("@$candidate", color = p.accentSoft, fontSize = 13.sp, modifier = Modifier.padding(horizontal = 10.dp, vertical = 5.dp))
                        }
                    }
                }
            }

            // Compact SOTA 2026 Staged Attachments Strip (68 dp square tiles, tap to preview/edit HD/Spoiler/Alt-text)
            if (ui.stagedAttachments.isNotEmpty()) {
                val isFr = ui.language.startsWith("fr", ignoreCase = true)
                Column(
                    modifier = Modifier.fillMaxWidth().background(p.s1).padding(top = 8.dp, bottom = 4.dp),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    LazyRow(
                        modifier = Modifier.fillMaxWidth().padding(horizontal = 10.dp),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        items(ui.stagedAttachments, key = { it.localId }) { att ->
                            if (att.error != null) {
                                StagedAttachmentChip(att = att, s = strings, onRemove = { onRemoveStaged(att.localId) })
                            } else {
                                StagedCompactTile(
                                    att = att,
                                    s = strings,
                                    onTap = { editingStagedId = att.localId },
                                    onRemove = { onRemoveStaged(att.localId) },
                                )
                            }
                        }
                        if (ui.stagedAttachments.size < FILES_MAX) {
                            item(key = "staged-add-more") {
                                Box(
                                    modifier = Modifier
                                        .size(width = 56.dp, height = 68.dp)
                                        .clip(RoundedCornerShape(12.dp))
                                        .background(p.s2)
                                        .border(1.dp, p.hairlineStrong, RoundedCornerShape(12.dp))
                                        .clickable {
                                            dismissIme()
                                            showAttachMenu = true
                                        },
                                    contentAlignment = Alignment.Center,
                                ) {
                                    Icon(Icons.Rounded.Add, contentDescription = strings.anyFile, tint = p.t2, modifier = Modifier.size(22.dp))
                                }
                            }
                        }
                    }
                    Text(
                        text = if (isFr) "Touche une miniature pour modifier (HD, Spoiler, Alt-text)" else "Tap a thumbnail to edit (HD, Spoiler, Alt-text)",
                        color = p.t3,
                        fontSize = 11.sp,
                        modifier = Modifier.padding(horizontal = 12.dp),
                    )
                }
            }

            // Reply / Edit Banner above composer
            if (replyingTo != null || editingMsg != null) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(p.s2)
                        .padding(horizontal = 14.dp, vertical = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(
                        imageVector = if (editingMsg != null) Icons.Rounded.Edit else Icons.AutoMirrored.Rounded.Reply,
                        contentDescription = null,
                        tint = p.accentSoft,
                        modifier = Modifier.size(16.dp),
                    )
                    Spacer(Modifier.width(8.dp))
                    Text(
                        text = if (editingMsg != null) strings.editingMessage else strings.replyTo(replyingTo!!.authorName),
                        color = p.t2,
                        fontSize = 13.sp,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                    IconButton(
                        onClick = {
                            replyingTo = null
                            if (editingMsg != null) {
                                editingMsg = null
                                composerText = drafts.endEditing(conversationKey)
                            }
                        },
                        modifier = Modifier.size(28.dp),
                    ) {
                        Icon(Icons.Rounded.Close, contentDescription = strings.cancel, tint = p.t3, modifier = Modifier.size(16.dp))
                    }
                }
            }

            if (tooLongToSend(composerText)) {
                val number = remember(ui.language) { NumberFormat.getIntegerInstance(Locale.forLanguageTag(ui.language)) }
                Text(
                    text = "${number.format(composerText.trim().length)} / ${number.format(MESSAGE_MAX_LEN)}",
                    color = p.redHi,
                    fontSize = 12.sp,
                    fontWeight = FontWeight.SemiBold,
                    textAlign = TextAlign.End,
                    modifier = Modifier.fillMaxWidth().background(p.s1).padding(horizontal = 14.dp, vertical = 4.dp),
                )
            }

            HorizontalDivider(color = p.hairline)

            // Native Composer Bar (guaranteed visible flush above Android soft keyboard!)
            var showStyleSheet by remember { mutableStateOf(false) }
            val composerSurfaces = remember(p.id) { listOf(colorToHex(p.inputWell)) }
            val composerResolved = remember(activeProfile.style, activeProfile.color, p.id) {
                RooftopChatStyleEngine.resolveStyleForView(
                    rawStyle = activeProfile.style,
                    primaryHex = activeProfile.color,
                    view = ChatStyleView.FULL,
                    isLight = !p.isDark,
                    surfaces = composerSurfaces,
                )
            }
            val styleActive = composerResolved.expressive
            val styleAccent = parseStyleHex(composerResolved.accent, p.accentSoft)
            val composerVisualTransformation = remember(composerResolved, composerSurfaces, p.id) {
                composerStyleVisualTransformation(
                    resolved = composerResolved,
                    surfaces = composerSurfaces,
                    isLight = !p.isDark,
                    t1 = p.t1,
                    t2 = p.t2,
                    t3 = p.t3,
                )
            }
            val composerFrameOpen = composerResolved.frameOpen.trim()
            val composerFrameClose = composerResolved.frameClose.trim()
            val composerFrameColor = parseStyleHex(composerResolved.frameColor, styleAccent)
            val composerTextColor = when {
                !composerResolved.expressive -> p.t1
                composerResolved.pill != null -> parseStyleHex(composerResolved.pill.pillText, p.t1)
                composerResolved.mode != gg.rooftop.Rooftop.core.text.ChatColorMode.PLAIN -> styleAccent
                else -> p.t1
            }
            val composerFontFamily = if (composerResolved.expressive) chatFontFamily(composerResolved.font) else RooftopBarlowFamily
            val composerFontSize = if (composerResolved.expressive) (15f * composerResolved.font.scale).sp else 15.sp
            val composerLetterSpacing = if (composerResolved.expressive && composerResolved.font.letterSpacingEm != 0f) {
                composerResolved.font.letterSpacingEm.em
            } else {
                TextUnit.Unspecified
            }
            val composerCursorColor = if (composerResolved.expressive && composerResolved.mode != gg.rooftop.Rooftop.core.text.ChatColorMode.PLAIN) {
                styleAccent
            } else {
                p.accent
            }
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(p.s1)
                    .padding(horizontal = 6.dp, vertical = 7.dp),
                verticalAlignment = Alignment.Bottom,
                horizontalArrangement = Arrangement.spacedBy(2.dp),
            ) {
                Box(
                    modifier = Modifier
                        .size(44.dp)
                        .clip(CircleShape)
                        .background(p.s2)
                        .border(1.dp, p.hairlineStrong, CircleShape)
                        .clickable(role = SemanticsRole.Button, onClickLabel = strings.anyFile) {
                            dismissIme()
                            showAttachMenu = true
                        },
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(
                        Icons.Rounded.Add,
                        contentDescription = strings.anyFile,
                        tint = p.t1,
                        modifier = Modifier.size(22.dp),
                    )
                }
                if (composerText.isEmpty() && (isDm || ui.activeSpace.info.gifs)) {
                    Box(
                        modifier = Modifier
                            .size(30.dp)
                            .clip(RoundedCornerShape(8.dp))
                            .clickable(role = SemanticsRole.Button, onClickLabel = strings.sendGif) {
                                dismissIme()
                                showGifPicker = true
                            },
                        contentAlignment = Alignment.Center,
                    ) {
                        Icon(
                            Icons.Rounded.GifBox,
                            contentDescription = strings.sendGif,
                            tint = p.t2,
                            modifier = Modifier.size(20.dp),
                        )
                    }
                }
                Box(
                    modifier = Modifier
                        .size(width = 28.dp, height = 32.dp)
                        .clip(RoundedCornerShape(8.dp))
                        .background(if (styleActive) p.accent.copy(alpha = 0.18f) else Color.Transparent)
                        .clickable(role = SemanticsRole.Button, onClickLabel = "Aa") {
                            dismissIme()
                            showStyleSheet = true
                        },
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        text = "Aa",
                        color = if (styleActive) styleAccent else p.t2,
                        fontWeight = FontWeight.Bold,
                        fontSize = 12.sp,
                        maxLines = 1,
                    )
                }
                if (draftTranslation != null) DraftTranslateButton(draftTranslation, composerText, editingMsg?.isEncrypted == true, strings, onOpen = ::dismissIme)
                Spacer(Modifier.width(2.dp))
                Box(
                    modifier = Modifier
                        .weight(1f)
                        .clip(RoundedCornerShape(20.dp))
                        .background(p.inputWell)
                        .border(1.dp, p.hairlineStrong, RoundedCornerShape(20.dp))
                        .padding(horizontal = 12.dp, vertical = 9.dp),
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.Top,
                        horizontalArrangement = Arrangement.spacedBy(3.dp),
                    ) {
                        if (composerFrameOpen.isNotEmpty()) {
                            Text(
                                text = composerFrameOpen,
                                color = composerFrameColor.copy(alpha = if (composerText.isEmpty()) 0.45f else 1f),
                                fontSize = 15.sp,
                                fontWeight = FontWeight.SemiBold,
                                maxLines = 1,
                            )
                        }
                        Box(modifier = Modifier.weight(1f)) {
                            if (composerText.isEmpty()) {
                                Text(strings.messageHint, color = p.t3, fontSize = 15.sp)
                            }
                            BasicTextField(
                                value = activeComposerField,
                                onValueChange = { next ->
                                    composerField = next
                                    composerText = next.text
                                    val now = System.currentTimeMillis()
                                    if (next.text.isNotBlank() && now - lastTypingSentMs > 3000L) {
                                        lastTypingSentMs = now
                                        onTyping()
                                    }
                                },
                                textStyle = TextStyle(
                                    color = composerTextColor,
                                    fontFamily = if (composerText.isEmpty()) RooftopBarlowFamily else composerFontFamily,
                                    fontSize = if (composerText.isEmpty()) 15.sp else composerFontSize,
                                    letterSpacing = if (composerText.isEmpty()) TextUnit.Unspecified else composerLetterSpacing,
                                ),
                                cursorBrush = SolidColor(composerCursorColor),
                                visualTransformation = composerVisualTransformation,
                                keyboardOptions = KeyboardOptions(
                                    capitalization = KeyboardCapitalization.Sentences,
                                    imeAction = ImeAction.Default,
                                ),
                                maxLines = 4,
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .focusRequester(composerFocusRequester),
                            )
                        }
                        if (composerFrameClose.isNotEmpty()) {
                            Text(
                                text = composerFrameClose,
                                color = composerFrameColor.copy(alpha = if (composerText.isEmpty()) 0.45f else 1f),
                                fontSize = 15.sp,
                                fontWeight = FontWeight.SemiBold,
                                maxLines = 1,
                            )
                        }
                    }
                }
                Spacer(Modifier.width(6.dp))
                // Its files may still be on their way: the message goes with them.
                val canSend = composerText.isNotBlank() || ui.stagedAttachments.any { it.error == null }
                IconButton(
                    onClick = {
                        val editing = editingMsg
                        if (editing != null) {
                            if (!onEdit(editing.id, composerText)) return@IconButton
                            editingMsg = null
                            composerText = drafts.endEditing(conversationKey)
                        } else {
                            if (!onSend(composerText, replyingTo?.id)) return@IconButton
                            replyingTo = null
                            composerText = ""
                        }
                    },
                    enabled = canSend,
                    modifier = Modifier
                        .size(44.dp)
                        .clip(CircleShape)
                        .background(if (canSend) p.accent else p.s2),
                ) {
                    Icon(
                        Icons.AutoMirrored.Rounded.Send,
                        contentDescription = strings.send,
                        tint = if (canSend) p.accentInk else p.t3,
                        modifier = Modifier.size(20.dp),
                    )
                }
            }

            if (showStyleSheet) {
                val rewards = styleRewards(ui)
                ChatStyleSheet(
                    profile = activeProfile,
                    readerView = ui.chatStyleView,
                    hasO4bReward = rewards.o4b,
                    hasWerewolfReward = rewards.werewolf,
                    hasO4bCrate = rewards.o4bCrate,
                    hasWerewolfCrate = rewards.werewolfCrate,
                    sampleDraft = composerText,
                    isFrench = ui.language.startsWith("fr"),
                    onDismiss = { showStyleSheet = false },
                    onUpdateStyle = onUpdateStyle,
                    onSetReaderView = onSetReaderView,
                    onNotice = onStyleNotice,
                )
            }
        }
    }

    // SOTA 2026 Unified Attachment Picker Bottom Sheet (zero READ_MEDIA_* permissions: uses Android Photo Picker)
    if (showAttachMenu) {
        val isFr = ui.language.startsWith("fr", ignoreCase = true)
        val attachSheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
        ModalBottomSheet(
            onDismissRequest = { showAttachMenu = false },
            sheetState = attachSheetState,
            containerColor = p.s1,
            contentWindowInsets = { WindowInsets(0, 0, 0, 0) },
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .navigationBarsPadding()
                    .padding(horizontal = 16.dp)
                    .padding(bottom = 20.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Surface(
                    color = p.s2,
                    shape = RoundedCornerShape(16.dp),
                    modifier = Modifier
                        .fillMaxWidth()
                        .border(1.dp, p.hairlineStrong, RoundedCornerShape(16.dp))
                        .clickable {
                            showAttachMenu = false
                            mediaPicker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageAndVideo))
                        },
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 16.dp, vertical = 18.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Box(
                            modifier = Modifier.size(44.dp).clip(RoundedCornerShape(12.dp)).background(p.accent.copy(alpha = 0.16f)),
                            contentAlignment = Alignment.Center,
                        ) {
                            Icon(Icons.Rounded.Image, contentDescription = null, tint = p.accentSoft, modifier = Modifier.size(24.dp))
                        }
                        Spacer(Modifier.width(14.dp))
                        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                            Text(strings.photosAndVideos, color = p.t1, fontWeight = FontWeight.Bold, fontSize = 16.sp)
                            Text(
                                text = if (isFr) "Jusqu'à 10 médias · Vidéos jusqu'à 1,1 Go" else "Up to 10 items · Videos up to 1.1 GB",
                                color = p.t3,
                                fontSize = 12.sp,
                            )
                        }
                    }
                }

                // Thumb-zone bottom action dock: Camera · Files · GIF · Wizz (DM-only last), >= 64 dp touch height.
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    AttachDockButton(
                        label = strings.takePhoto,
                        icon = Icons.Rounded.PhotoCamera,
                        tint = p.accentSoft,
                        modifier = Modifier.weight(1f),
                    ) {
                        showAttachMenu = false
                        requestAndLaunchCamera()
                    }
                    AttachDockButton(
                        label = if (isFr) "Fichiers" else "Files",
                        icon = Icons.Rounded.AttachFile,
                        tint = p.green,
                        modifier = Modifier.weight(1f),
                    ) {
                        showAttachMenu = false
                        filePicker.launch(arrayOf("*/*"))
                    }
                    if (isDm || ui.activeSpace.info.gifs) {
                        AttachDockButton(
                            label = "GIF",
                            icon = Icons.Rounded.GifBox,
                            tint = p.amber,
                            modifier = Modifier.weight(1f),
                        ) {
                            showAttachMenu = false
                            showGifPicker = true
                        }
                    }
                    if (isDm && onSendWizz != null) {
                        AttachDockButton(
                            label = strings.wizz,
                            icon = Icons.Rounded.Bolt,
                            tint = if (canSendWizz) p.amber else p.t3,
                            enabled = canSendWizz,
                            modifier = Modifier.weight(1f),
                        ) {
                            showAttachMenu = false
                            onSendWizz()
                        }
                    }
                }
            }
        }
    }

    // On-demand preview & metadata editor opened by tapping a staged thumbnail in the compact tray.
    editingStagedId?.let { editId ->
        val targetAtt = ui.stagedAttachments.firstOrNull { it.localId == editId }
        if (targetAtt == null) {
            editingStagedId = null
        } else {
            val isFr = ui.language.startsWith("fr", ignoreCase = true)
            val words = smallWordsFor(strings)
            val editSheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
            ModalBottomSheet(
                onDismissRequest = { editingStagedId = null },
                sheetState = editSheetState,
                containerColor = p.s1,
                contentWindowInsets = { WindowInsets(0, 0, 0, 0) },
            ) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .navigationBarsPadding()
                        .verticalScroll(rememberScrollState())
                        .padding(horizontal = 16.dp)
                        .padding(bottom = 24.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    if (targetAtt.mimeType.startsWith("image/")) {
                        Box(
                            modifier = Modifier
                                .fillMaxWidth()
                                .heightIn(max = 220.dp)
                                .clip(RoundedCornerShape(14.dp))
                                .background(p.s2),
                            contentAlignment = Alignment.Center,
                        ) {
                            AsyncImage(
                                model = rememberBoundedImageRequest(targetAtt.uri, maxPx = 720),
                                contentDescription = targetAtt.alt.ifBlank { targetAtt.fileName },
                                contentScale = ContentScale.Fit,
                                modifier = Modifier.fillMaxWidth().alpha(if (targetAtt.spoiler) 0.25f else 1f),
                            )
                            if (targetAtt.spoiler) {
                                Icon(Icons.Rounded.VisibilityOff, contentDescription = null, tint = p.t1, modifier = Modifier.size(32.dp))
                            }
                        }
                    }
                    Text(
                        text = "${targetAtt.fileName} · ${formatFileSize(targetAtt.sizeBytes)}",
                        color = p.t2,
                        fontSize = 13.sp,
                        fontWeight = FontWeight.SemiBold,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    if (targetAtt.canHd) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(12.dp))
                                .background(p.s2)
                                .padding(horizontal = 14.dp, vertical = 8.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                text = if (isFr) "Envoyer en HD · Original" else "Send in HD · Original",
                                color = p.t1,
                                fontSize = 14.sp,
                                fontWeight = FontWeight.SemiBold,
                                modifier = Modifier.weight(1f),
                            )
                            Switch(checked = targetAtt.hd, onCheckedChange = { onToggleHdStaged(targetAtt.localId) })
                        }
                    }
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(12.dp))
                            .background(p.s2)
                            .padding(horizontal = 14.dp, vertical = 8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = if (targetAtt.spoiler) words.uncover else words.cover,
                            color = p.t1,
                            fontSize = 14.sp,
                            fontWeight = FontWeight.SemiBold,
                            modifier = Modifier.weight(1f),
                        )
                        Switch(checked = targetAtt.spoiler, onCheckedChange = { onCoverStaged(targetAtt.localId, it) })
                    }
                    if (targetAtt.mimeType.startsWith("image/")) {
                        SheetField(
                            value = targetAtt.alt,
                            label = if (isFr) "Description (alt-text, optionnel)" else "Description (alt-text, optional)",
                            onChange = { onDescribeStaged(targetAtt.localId, it) },
                            modifier = Modifier.fillMaxWidth(),
                            lines = 3,
                            keyboard = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
                        )
                    }
                    Surface(
                        color = p.red.copy(alpha = 0.14f),
                        shape = RoundedCornerShape(12.dp),
                        modifier = Modifier.fillMaxWidth().clickable {
                            editingStagedId = null
                            onRemoveStaged(targetAtt.localId)
                        },
                    ) {
                        Text(
                            text = if (isFr) "Retirer ce fichier" else "Remove this file",
                            color = p.redHi,
                            fontWeight = FontWeight.SemiBold,
                            fontSize = 14.sp,
                            textAlign = TextAlign.Center,
                            modifier = Modifier.fillMaxWidth().padding(vertical = 13.dp),
                        )
                    }
                }
            }
        }
    }

    // Native GIF Picker Sheet
    if (showGifPicker) {
        GifPickerSheet(
            gifs = ui.gifResults,
            loading = ui.gifLoading,
            strings = strings,
            onSearch = onSearchGifs,
            onPick = { gif ->
                showGifPicker = false
                onSend(gif.wireText(), replyingTo?.id)
                replyingTo = null
            },
            onDismiss = { showGifPicker = false },
        )
    }

    // Message Long-Press Action Sheet
    actionTarget?.let { target ->
        val actionSheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
        ModalBottomSheet(
            onDismissRequest = { actionTarget = null },
            sheetState = actionSheetState,
            containerColor = p.s1,
            contentWindowInsets = { WindowInsets(0, 0, 0, 0) },
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .navigationBarsPadding()
                    .verticalScroll(rememberScrollState())
                    .padding(horizontal = 16.dp)
                    .padding(bottom = 20.dp),
            ) {
                // Quick reactions row
                if (!target.isAcross) {
                    Row(
                        modifier = Modifier.fillMaxWidth().padding(bottom = 12.dp),
                        horizontalArrangement = Arrangement.SpaceEvenly,
                    ) {
                        QUICK_REACTIONS.forEach { emoji ->
                            Surface(
                                color = p.s2,
                                shape = CircleShape,
                                modifier = Modifier.size(44.dp).clickable {
                                    actionTarget = null
                                    onReact(target.id, emoji)
                                },
                            ) {
                                Box(contentAlignment = Alignment.Center) {
                                    Text(emoji, fontSize = 20.sp)
                                }
                            }
                        }
                    }
                    HorizontalDivider(color = p.hairline)
                    ActionSheetRow(Icons.AutoMirrored.Rounded.Reply, strings.reply) {
                        if (editingMsg != null) {
                            editingMsg = null
                            composerText = drafts.endEditing(conversationKey)
                        }
                        replyingTo = target
                        actionTarget = null
                        focusComposer()
                    }
                    if (target.text.isNotBlank()) {
                        val hasTrans = ui.translations.containsKey(target.translationKey)
                        if (ui.translateOn) {
                            ActionSheetRow(Icons.Rounded.Translate, if (hasTrans) strings.showOriginal else strings.translate) {
                                if (hasTrans) onClearTranslation(target.translationKey)
                                else onTranslate(target.translationKey, target.text)
                                actionTarget = null
                            }
                        }
                        ActionSheetRow(Icons.Rounded.ContentCopy, strings.copy) {
                            val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
                            cm?.setPrimaryClip(ClipData.newPlainText("Rooftop", target.text))
                            actionTarget = null
                        }
                        ActionSheetRow(Icons.Rounded.Share, strings.shareExternal) {
                            val send = Intent(Intent.ACTION_SEND).apply {
                                type = "text/plain"
                                putExtra(Intent.EXTRA_TEXT, target.text)
                            }
                            runCatching { context.startActivity(Intent.createChooser(send, strings.shareExternal)) }
                            actionTarget = null
                        }
                    }
                    if (canPin) {
                        val alreadyPinned = target.pinned && onUnpin != null
                        ActionSheetRow(Icons.Rounded.PushPin, if (alreadyPinned) strings.unpin else strings.pin) {
                            if (alreadyPinned) onUnpin?.invoke(target.id) else onPin(target.id)
                            actionTarget = null
                        }
                    }
                    if (target.canEdit(isDm, isEncryptedConversation)) {
                        ActionSheetRow(Icons.Rounded.Edit, strings.edit) {
                            replyingTo = null
                            drafts.beginEditing(conversationKey)
                            editingMsg = target
                            composerText = target.text
                            actionTarget = null
                            focusComposer()
                        }
                    }
                }
                if (target.isMine || canDeleteOthers) {
                    ActionSheetRow(Icons.Rounded.Delete, strings.delete, tint = p.redHi) {
                        onDelete(target.id)
                        actionTarget = null
                    }
                }
                if (!target.isMine && onReport != null) {
                    HorizontalDivider(color = p.hairline, modifier = Modifier.padding(vertical = 4.dp))
                    ActionSheetRow(Icons.Rounded.Flag, strings.report, tint = p.amber) {
                        reportTarget = target
                        actionTarget = null
                    }
                }
                if (!target.isMine && onBlockAuthor != null && target.authorId.isNotBlank()) {
                    ActionSheetRow(Icons.Rounded.Block, strings.blockUser, tint = p.redHi) {
                        actionTarget = null
                        onBlockAuthor(target.authorId)
                    }
                }
            }
        }
    }

    // Native Report Dialog (exact Rooftop REPORT_WHYS protocol values)
    reportTarget?.let { target ->
        var selectedWhy by remember(target.id) { mutableStateOf("spam") }
        var detailText by remember(target.id) { mutableStateOf("") }
        AlertDialog(
            onDismissRequest = { reportTarget = null },
            containerColor = p.s1,
            titleContentColor = p.t1,
            title = { Text(strings.reportTitle, fontWeight = FontWeight.Bold) },
            text = {
                Column(
                    modifier = Modifier.verticalScroll(rememberScrollState()),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    reportReasons(strings).forEach { (code, label) ->
                        val active = selectedWhy == code
                        Surface(
                            color = if (active) p.accent.copy(alpha = 0.2f) else p.s2,
                            shape = RoundedCornerShape(10.dp),
                            modifier = Modifier
                                .fillMaxWidth()
                                .border(1.dp, if (active) p.accent else Color.Transparent, RoundedCornerShape(10.dp))
                                .clickable { selectedWhy = code },
                        ) {
                            Text(
                                text = label,
                                color = if (active) p.t1 else p.t2,
                                fontSize = 13.sp,
                                fontWeight = if (active) FontWeight.SemiBold else FontWeight.Normal,
                                modifier = Modifier.padding(horizontal = 12.dp, vertical = 9.dp),
                            )
                        }
                    }
                    Spacer(Modifier.height(4.dp))
                    OutlinedTextField(
                        value = detailText,
                        onValueChange = { detailText = it.take(400) },
                        placeholder = { Text(strings.reportDetailHint, fontSize = 13.sp) },
                        maxLines = 3,
                        modifier = Modifier.fillMaxWidth(),
                        shape = RoundedCornerShape(12.dp),
                    )
                }
            },
            confirmButton = {
                DialogButton(strings.report, danger = true, strong = true) {
                    onReport?.invoke(target, selectedWhy, detailText.trim())
                    reportTarget = null
                }
            },
            dismissButton = { DialogCancel(strings.cancel) { reportTarget = null } },
        )
    }
}

@Composable
internal fun ActionSheetRow(
    icon: androidx.compose.ui.graphics.vector.ImageVector,
    label: String,
    tint: Color? = null,
    onClick: () -> Unit,
) {
    val p = LocalRooftopPalette.current
    val c = tint ?: p.t1
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .clickable(onClick = onClick)
            .padding(horizontal = 12.dp, vertical = 14.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(icon, contentDescription = null, tint = c, modifier = Modifier.size(20.dp))
        Spacer(Modifier.width(14.dp))
        Text(label, color = c, fontSize = 15.sp, fontWeight = FontWeight.Medium)
    }
}

/**
 * Consecutive message grouping rule matching Rooftop iOS, Web, and Desktop Native:
 * groups same-author messages sent within 5 minutes (300 s) when neither is a system line,
 * the message is not a reply, and the displayed author name matches (handles webhooks/personas).
 */
internal fun shouldGroupWithPrevious(prev: DisplayMessage?, current: DisplayMessage): Boolean {
    if (prev == null) return false
    if (current.isSystem || prev.isSystem || current.isAcross || prev.isAcross) return false
    if (current.reply != null) return false
    if (prev.authorId.isBlank() || prev.authorId != current.authorId) return false
    if (prev.authorName != current.authorName) return false
    val delta = current.at - prev.at
    return delta in 0L..300_000L
}

/** The arrow uncovered by a swipe. It reads the drag itself, so that a frame of it redraws the arrow and not the message. */
@Composable
private fun BoxScope.SwipeReplyMark(drag: () -> Float, triggerPx: Float, label: String) {
    val p = LocalRooftopPalette.current
    val x = drag()
    if (x == 0f) return
    val progress = (kotlin.math.abs(x) / triggerPx).coerceIn(0f, 1f)
    Icon(
        imageVector = Icons.AutoMirrored.Rounded.Reply,
        contentDescription = label,
        tint = if (progress >= 1f) p.accent else p.t3,
        modifier = Modifier
            .align(if (x > 0f) Alignment.CenterStart else Alignment.CenterEnd)
            .padding(horizontal = 10.dp)
            .size(20.dp)
            .alpha(progress),
    )
}

@OptIn(ExperimentalFoundationApi::class, ExperimentalLayoutApi::class)
@Composable
private fun MessageRowItem(
    msg: DisplayMessage,
    grouped: Boolean = false,
    highlighted: Boolean = false,
    isDm: Boolean,
    bubbles: Boolean = false,
    baseUrl: String,
    meId: String,
    translatedText: String?,
    isTranslating: Boolean,
    strings: UiStrings,
    onProfile: ((String) -> Unit)?,
    onSwipeReply: () -> Unit,
    onLongPress: () -> Unit,
    onReact: (String) -> Unit,
    onJumpToMessage: (Long) -> Unit = {},
    onView: (ViewerAlbum) -> Unit,
    onOpenLink: (String) -> Unit,
    onHideTranslation: () -> Unit,
    isFrench: Boolean = true,
    vaultLocked: Boolean = false,
    onOpenVault: () -> Unit = {},
    onLoadEncryptedAttachment: suspend (String) -> ByteArray? = { null },
    linkPreviews: LinkPreviews,
    onAskLinkPreview: suspend (String) -> LinkPreview?,
    styleView: ChatStyleView = ChatStyleView.FULL,
    roomBg: String? = null,
    mentionIndex: MentionIndex = MentionIndex.EMPTY,
    onCopyCode: ((String) -> Unit)? = null,
    /** Its files and its state, while it is on its way. */
    outgoing: (@Composable () -> Unit)? = null,
) {
    val p = LocalRooftopPalette.current
    val density = LocalDensity.current
    val haptics = LocalHapticFeedback.current
    val gifLoader = rememberGifImageLoader()
    val (swipeTriggerPx, swipeMaxPx) = remember(density.density) { swipeReplyThresholdsPx(density.density) }
    var dragX by remember(msg.id) { mutableFloatStateOf(0f) }
    var hapticFired by remember(msg.id) { mutableStateOf(false) }
    val replyAction by rememberUpdatedState(onSwipeReply)

    if (msg.isSystem) {
        Text(
            text = "${msg.text} · ${formatTimeShort(msg.at)}",
            color = p.t3,
            fontSize = 12.sp,
            textAlign = if (bubbles) TextAlign.Center else TextAlign.Start,
            modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp, horizontal = 8.dp),
        )
        return
    }

    acrossWords(msg, isDm, dmWordsFor(strings), isFrench)?.let { words ->
        AcrossLine(words, formatTimeShort(msg.at), onLongPress)
        return
    }

    val parsedGif = remember(msg.text) { GifParser.parse(msg.text) }
    val isTagged = remember(msg.isMine, msg.isSystem, msg.e2eeUnreadableReason, msg.text, msg.reply, msg.quiet, meId, mentionIndex) {
        !msg.isMine &&
            !msg.isSystem &&
            msg.e2eeUnreadableReason == null &&
            mentionIndex.linePingsMe(
                text = msg.text,
                replyAuthorId = msg.reply?.author,
                replyGone = msg.reply?.gone == true,
                quiet = msg.quiet,
                meId = meId,
            )
    }
    val rowBg = when {
        highlighted -> p.accent.copy(alpha = 0.18f)
        isTagged -> p.amber.copy(alpha = if (p.isDark) 0.10f else 0.08f)
        else -> Color.Transparent
    }
    val rowShape = if (isTagged && !highlighted) {
        RoundedCornerShape(topEnd = 8.dp, bottomEnd = 8.dp)
    } else {
        RoundedCornerShape(12.dp)
    }
    val side = if (!bubbles) null else if (msg.isMine) DmSide.MINE else DmSide.THEIRS
    // What lies on the message stands out from its bubble as it does from the page.
    val inner = if (side == null) p.s2 else p.s3

    Box(modifier = Modifier.fillMaxWidth()) {
        SwipeReplyMark({ dragX }, swipeTriggerPx, strings.reply)
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .offset { IntOffset(dragX.roundToInt(), 0) }
                .pointerInput(msg.id, isDm, swipeTriggerPx, swipeMaxPx, outgoing != null) {
                    // The server does not know it yet: there is nothing to answer.
                    if (outgoing == null) detectHorizontalDragGestures(
                        onDragEnd = {
                            if (kotlin.math.abs(dragX) >= swipeTriggerPx) replyAction()
                            dragX = 0f
                            hapticFired = false
                        },
                        onDragCancel = {
                            dragX = 0f
                            hapticFired = false
                        },
                        onHorizontalDrag = { _, delta ->
                            val next = replyOffset(dragX + delta, isDm, swipeMaxPx)
                            val nextAbs = kotlin.math.abs(next)
                            if (nextAbs >= swipeTriggerPx && !hapticFired) {
                                hapticFired = true
                                haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                            } else if (nextAbs < swipeTriggerPx * 0.8f) {
                                hapticFired = false
                            }
                            dragX = next
                        },
                    )
                }
                .clip(rowShape)
                .background(rowBg)
                .drawBehind {
                    if (isTagged && !highlighted) {
                        val barW = 3.dp.toPx()
                        val barX = if (layoutDirection == LayoutDirection.Rtl) size.width - barW else 0f
                        drawRect(
                            color = p.amber,
                            topLeft = Offset(barX, 0f),
                            size = Size(barW, size.height),
                        )
                    }
                }
                .combinedClickable(
                    onClick = {},
                    onLongClick = onLongPress,
                )
                .padding(
                    start = 4.dp,
                    end = 4.dp,
                    top = if (side != null) (if (grouped) 3.dp else 12.dp) else if (grouped) 1.dp else 10.dp,
                    bottom = if (msg.reactions.isNotEmpty()) 6.dp else if (side != null) 0.dp else 2.dp,
                ),
            verticalAlignment = Alignment.Top,
        ) {
        val face = if (side == null) 36.dp else BUBBLE_FACE
        val author: @Composable () -> Unit = {
            if (grouped) {
                Spacer(Modifier.width(face))
            } else {
                val profile = if (onProfile != null && !msg.isWebhook && msg.authorId.isNotBlank()) {
                    Modifier.combinedClickable(onClick = { onProfile(msg.authorId) }, onLongClick = onLongPress)
                } else Modifier
                Box(profile) {
                    AvatarView(name = msg.authorName, imageUrl = msg.authorAvatar, size = face, official = msg.isOfficial)
                }
            }
        }
        if (side != DmSide.MINE) {
            author()
            Spacer(Modifier.width(if (side == null) 10.dp else 8.dp))
        }
        val bubble = if (side == null) Modifier else Modifier.dmBubble(side, grouped, leaving = msg.id < 0)
        Column(modifier = Modifier.weight(1f).then(bubble)) {
            if (side != null && !grouped) BubbleHead(msg, side, strings, if (side == DmSide.MINE) Modifier.align(Alignment.End) else Modifier)
            // Reply Quote Preview — clickable to jump straight to the quoted message.
            msg.reply?.let { rep ->
                Row(
                    modifier = (if (side == null) Modifier.fillMaxWidth() else Modifier)
                        .padding(bottom = 4.dp)
                        .clip(RoundedCornerShape(8.dp))
                        .background(if (side == null) p.s2 else p.s0.copy(alpha = 0.42f))
                        .then(
                            if (!rep.gone && rep.id > 0L) {
                                Modifier.clickable { onJumpToMessage(rep.id) }
                            } else {
                                Modifier
                            },
                        )
                        .padding(horizontal = 8.dp, vertical = 4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(Icons.AutoMirrored.Rounded.Reply, contentDescription = null, tint = p.accentSoft, modifier = Modifier.size(14.dp))
                    Spacer(Modifier.width(6.dp))
                    Text(
                        text = if (rep.gone) strings.messageGone else "${rep.name}: ${rep.text}",
                        color = p.t3,
                        fontSize = 12.sp,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }

            // Author & timestamp (shown only on the first message of a grouped run)
            if (!grouped && side == null) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        text = msg.authorName,
                        color = msg.authorColor ?: p.t1,
                        fontWeight = FontWeight.SemiBold,
                        fontSize = 14.sp,
                    )
                    Spacer(Modifier.width(8.dp))
                    Text(formatTimeShort(msg.at), color = p.t3, fontSize = 11.sp)
                    if (msg.edited) {
                        Spacer(Modifier.width(5.dp))
                        Text("(${strings.editedTag})", color = p.t3, fontSize = 11.sp)
                    }
                }
            } else if (msg.edited && grouped) {
                Text("(${strings.editedTag})", color = p.t3, fontSize = 10.sp)
            }

            // Unreadable E2EE card OR GIF OR Text Body
            if (msg.isEncrypted && msg.e2eeUnreadableReason != null) {
                val reason = msg.e2eeUnreadableReason
                val notice = when (reason) {
                    "pre_join_vault_locked" -> if (isFrench) "Message chiffré. Déverrouille ton coffre de clés pour lire l'historique." else "Encrypted message. Unlock your key vault to read history."
                    "waiting_for_peer_invite" -> if (isFrench) "Message chiffré en attente de synchronisation depuis un autre appareil." else "Encrypted message waiting for session sync from another device."
                    "pre_join_no_key" -> if (isFrench) "Message chiffré avant que cet appareil rejoigne la session." else "Encrypted message sent before this device joined the session."
                    else -> if (isFrench) "Synchronisation des clés de chiffrement en cours…" else "Syncing encryption keys…"
                }
                Spacer(Modifier.height(4.dp))
                Surface(
                    color = p.s2,
                    shape = RoundedCornerShape(10.dp),
                    modifier = Modifier.fillMaxWidth().border(1.dp, p.hairlineStrong, RoundedCornerShape(10.dp)),
                ) {
                    Column(modifier = Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            Icon(Icons.Rounded.Lock, contentDescription = null, tint = p.amber, modifier = Modifier.size(14.dp))
                            Text(notice, color = p.t2, fontSize = 12.sp)
                        }
                        if (reason == "pre_join_vault_locked" || vaultLocked) {
                            Surface(
                                color = p.accent,
                                shape = RoundedCornerShape(99.dp),
                                modifier = Modifier.clickable(onClick = onOpenVault),
                            ) {
                                Text(
                                    text = if (isFrench) "Déverrouiller le coffre" else "Unlock key vault",
                                    color = Color.White,
                                    fontSize = 12.sp,
                                    fontWeight = FontWeight.SemiBold,
                                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 5.dp),
                                )
                            }
                        }
                    }
                }
            } else if (parsedGif != null) {
                Spacer(Modifier.height(4.dp))
                AsyncImage(
                    model = parsedGif.first,
                    imageLoader = gifLoader,
                    contentDescription = "GIF",
                    contentScale = ContentScale.Fit,
                    modifier = Modifier
                        .fillMaxWidth(if (side == null) 0.75f else 1f)
                        .height(180.dp)
                        .clip(RoundedCornerShape(12.dp))
                        .background(p.s2)
                        .clickable { onView(viewerAlbumOfGif(parsedGif.first)) },
                )
            } else if (msg.text.isNotBlank()) {
                Spacer(Modifier.height(2.dp))
                Folded(msg.text, msg.id, strings) {
                    RooftopMessageText(
                        text = msg.text,
                        persona = msg.persona,
                        styleView = styleView,
                        roomBg = roomBg,
                        messageKey = msg.id,
                        isFrench = isFrench,
                        onCopyCode = onCopyCode,
                        openLabel = strings.openLink,
                        onOpenLink = onOpenLink,
                        onLongPress = onLongPress,
                        onProfile = onProfile,
                        mentionIndex = mentionIndex,
                    )
                }
                val link = remember(msg.text, msg.isEncrypted) { cardLinkOf(msg.text, msg.isEncrypted) }
                if (link != null) {
                    LinkCard(link, linkPreviews, onAsk = onAskLinkPreview, onOpen = { onOpenLink(link) }, onLongPress = onLongPress)
                }
            }

            // Inline Translation Box
            if (isTranslating) {
                Spacer(Modifier.height(4.dp))
                LinearProgressIndicator(modifier = Modifier.width(80.dp).height(2.dp), color = p.accent)
            } else if (!translatedText.isNullOrBlank()) {
                Spacer(Modifier.height(4.dp))
                Surface(
                    color = p.accent.copy(alpha = 0.12f),
                    shape = RoundedCornerShape(10.dp),
                    modifier = Modifier.fillMaxWidth().clickable(onClick = onHideTranslation),
                ) {
                    Column(modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp)) {
                        Text(strings.translatedBadge, color = p.accentSoft, fontSize = 10.sp, fontWeight = FontWeight.Bold)
                        Text(translatedText, color = p.t1, fontSize = 14.sp)
                    }
                }
            }

            // Attachments: each opens in the viewer, a picture or a video with the others of its message.
            var uncovered by rememberSaveable(msg.id) { mutableStateOf(listOf<String>()) }
            val view = { file: FileRef -> viewerAlbumOf(msg.files, file.id, uncovered, baseUrl, isDm)?.let(onView) ?: Unit }
            msg.files.forEach { file ->
                if (file.isCovered && file.id !in uncovered) {
                    Spacer(Modifier.height(6.dp))
                    CoveredAttachment(strings.tapToReveal) { uncovered = uncovered + file.id }
                    return@forEach
                }
                if (file.encrypted) {
                    Spacer(Modifier.height(6.dp))
                    EncryptedAttachmentRow(
                        file = file,
                        isFrench = isFrench,
                        onLoadBytes = { onLoadEncryptedAttachment(file.id) },
                        onOpen = { view(file) },
                    )
                    if (file.type.startsWith("image/", ignoreCase = true)) PictureWords(file.alt)
                    return@forEach
                }
                val url = MediaUrls.fileUrl(baseUrl, isDm, file.id) ?: return@forEach
                Spacer(Modifier.height(6.dp))
                when {
                    file.isImage -> {
                        var imgState by remember(url) { mutableStateOf<AsyncImagePainter.State>(AsyncImagePainter.State.Empty) }
                        var retryCount by remember(url) { mutableStateOf(0) }
                        val (fitW, fitH) = chatImageFittedSizeDp(file.width, file.height)
                        val reqUrl = if (retryCount == 0) url else "$url${if (url.contains('?')) '&' else '?'}r=$retryCount"
                        val isLoading = imgState is AsyncImagePainter.State.Loading || imgState is AsyncImagePainter.State.Empty
                        val isError = imgState is AsyncImagePainter.State.Error
                        Box(
                            modifier = Modifier
                                .size(width = fitW.dp, height = fitH.dp)
                                .clip(RoundedCornerShape(12.dp))
                                .background(inner)
                                .clickable {
                                    if (isError) {
                                        imgState = AsyncImagePainter.State.Loading(null)
                                        retryCount += 1
                                    } else {
                                        view(file)
                                    }
                                },
                            contentAlignment = Alignment.Center,
                        ) {
                            if (isLoading) {
                                ChatMediaSkeletonBox(Modifier.fillMaxSize())
                            }
                            AsyncImage(
                                model = rememberBoundedImageRequest(reqUrl, maxPx = CHAT_INLINE_IMAGE_MAX_PX, crossfade = true, meanwhile = JustSent.keyFor(file.id)),
                                imageLoader = gifLoader,
                                contentDescription = file.alt ?: file.name,
                                contentScale = ContentScale.Fit,
                                onState = { state -> imgState = state },
                                modifier = Modifier.fillMaxSize(),
                            )
                            if (isError) {
                                Column(
                                    horizontalAlignment = Alignment.CenterHorizontally,
                                    verticalArrangement = Arrangement.spacedBy(4.dp),
                                ) {
                                    Icon(
                                        imageVector = Icons.Rounded.Refresh,
                                        contentDescription = strings.retry,
                                        tint = p.t3,
                                        modifier = Modifier.size(20.dp),
                                    )
                                    Text(strings.retry, color = p.t3, fontSize = 11.sp)
                                }
                            }
                        }
                        PictureWords(file.alt)
                    }
                    file.isVideo -> {
                        val posterUrl = MediaUrls.fileUrl(baseUrl, isDm, file.poster)
                        Box(
                            modifier = Modifier
                                .fillMaxWidth(if (side == null) 0.82f else 1f)
                                .height(190.dp)
                                .clip(RoundedCornerShape(12.dp))
                                .background(inner)
                                .clickable { view(file) },
                            contentAlignment = Alignment.Center,
                        ) {
                            if (posterUrl != null) {
                                AsyncImage(
                                    model = rememberBoundedImageRequest(posterUrl, maxPx = CHAT_INLINE_IMAGE_MAX_PX, crossfade = true),
                                    contentDescription = file.name,
                                    contentScale = ContentScale.Crop,
                                    modifier = Modifier.fillMaxSize(),
                                )
                            }
                            Box(
                                modifier = Modifier
                                    .size(52.dp)
                                    .clip(CircleShape)
                                    .background(Color.Black.copy(alpha = 0.65f)),
                                contentAlignment = Alignment.Center,
                            ) {
                                Icon(Icons.Rounded.PlayArrow, contentDescription = strings.playVideo, tint = Color.White, modifier = Modifier.size(32.dp))
                            }
                        }
                    }
                    else -> {
                        Surface(
                            color = inner,
                            shape = RoundedCornerShape(12.dp),
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable { view(file) },
                        ) {
                            Row(modifier = Modifier.padding(10.dp), verticalAlignment = Alignment.CenterVertically) {
                                Icon(Icons.Rounded.Description, contentDescription = null, tint = p.accentSoft)
                                Spacer(Modifier.width(10.dp))
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(file.name ?: "File", color = p.t1, fontSize = 13.sp, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                    val sz = formatFileSize(file.size)
                                    if (sz.isNotBlank()) Text(sz, color = p.t3, fontSize = 11.sp)
                                }
                            }
                        }
                    }
                }
            }

            outgoing?.invoke()

            // Webhook Embeds
            msg.embeds.forEach { emb ->
                val thumbId = emb.thumbnail?.trim()?.lowercase()?.takeIf { it.length == 32 && it.all { c -> c in '0'..'9' || c in 'a'..'f' } }
                val authorAvId = emb.authorAvatar?.trim()?.lowercase()?.takeIf { it.length == 32 && it.all { c -> c in '0'..'9' || c in 'a'..'f' } }
                val thumbUrl = thumbId?.let { MediaUrls.fileUrl(baseUrl, isDm, it) }
                val authorAvUrl = authorAvId?.let { MediaUrls.fileUrl(baseUrl, isDm, it) }
                Spacer(Modifier.height(6.dp))
                Surface(
                    color = p.s1,
                    shape = RoundedCornerShape(10.dp),
                    modifier = Modifier.fillMaxWidth().border(1.dp, p.hairlineStrong, RoundedCornerShape(10.dp)),
                ) {
                    Column(modifier = Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        if (!emb.title.isNullOrBlank() || thumbUrl != null) {
                            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                if (thumbUrl != null) {
                                    AsyncImage(
                                        model = thumbUrl,
                                        contentDescription = null,
                                        contentScale = ContentScale.Crop,
                                        modifier = Modifier
                                            .size(22.dp)
                                            .clip(RoundedCornerShape(6.dp))
                                            .background(p.s3)
                                            .border(1.dp, p.hairline, RoundedCornerShape(6.dp)),
                                    )
                                }
                                if (!emb.title.isNullOrBlank()) {
                                    Text(emb.title, color = p.t1, fontWeight = FontWeight.SemiBold, fontSize = 14.sp)
                                }
                            }
                        }
                        if (!emb.description.isNullOrBlank()) Text(emb.description, color = p.t2, fontSize = 13.sp)
                        if (!emb.footer.isNullOrBlank()) {
                            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                if (authorAvUrl != null) {
                                    AsyncImage(
                                        model = authorAvUrl,
                                        contentDescription = null,
                                        contentScale = ContentScale.Crop,
                                        modifier = Modifier
                                            .size(18.dp)
                                            .clip(CircleShape)
                                            .background(p.s3)
                                            .border(1.dp, p.hairline, CircleShape),
                                    )
                                }
                                Text(emb.footer, color = p.t3, fontSize = 11.sp)
                            }
                        }
                    }
                }
            }

            // Reactions
            if (msg.reactions.isNotEmpty()) {
                Spacer(Modifier.height(6.dp))
                FlowRow(
                    modifier = if (side == DmSide.MINE) Modifier.align(Alignment.End) else if (side == null) Modifier.fillMaxWidth() else Modifier,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    msg.reactions.forEach { r ->
                        val mine = r.by.contains(meId)
                        Surface(
                            color = if (mine) p.accent.copy(alpha = 0.22f) else inner,
                            shape = RoundedCornerShape(99.dp),
                            modifier = Modifier
                                .defaultMinSize(minHeight = 28.dp)
                                .border(1.dp, if (mine) p.accent else p.hairline, RoundedCornerShape(99.dp))
                                .clickable { onReact(r.emoji) },
                        ) {
                            Row(
                                modifier = Modifier.padding(horizontal = 9.dp, vertical = 4.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(4.dp),
                            ) {
                                Text(
                                    text = r.emoji,
                                    color = p.t1,
                                    fontSize = 13.sp,
                                    lineHeight = 16.sp,
                                )
                                Text(
                                    text = "${r.by.size}",
                                    color = if (mine) p.accent else p.t2,
                                    fontSize = 12.sp,
                                    lineHeight = 16.sp,
                                    fontWeight = FontWeight.SemiBold,
                                )
                            }
                        }
                    }
                }
            }
        }
        if (side == DmSide.MINE) {
            Spacer(Modifier.width(8.dp))
            author()
        }
    }
    }
}

@Composable
private fun StagedAttachmentChip(att: OutgoingFile, s: UiStrings, onRemove: () -> Unit) {
    val p = LocalRooftopPalette.current
    val problem = att.error?.let { refusedBecause(it, s) }
    val percent = "${(att.progress * 100).roundToInt()} %"
    val state = when {
        problem != null -> problem
        att.uploaded != null -> "${s.fileReady} · ${formatFileSize(att.sizeBytes)}"
        att.step == FileStep.PREPARING -> "${s.filePreparing} $percent"
        att.step == FileStep.SENDING -> "${s.fileUploading} $percent"
        else -> formatFileSize(att.sizeBytes).ifBlank { s.fileWaiting }
    }
    Surface(
        color = p.s2,
        shape = RoundedCornerShape(12.dp),
        modifier = Modifier.width(if (problem != null) 300.dp else 220.dp).border(1.dp, if (problem != null) p.red else p.hairlineStrong, RoundedCornerShape(12.dp)),
    ) {
        Row(modifier = Modifier.padding(start = 12.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(modifier = Modifier.weight(1f).padding(vertical = 8.dp)) {
                Text(att.fileName, color = p.t1, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text(state, color = if (problem != null) p.redHi else p.t3, fontSize = 11.sp, maxLines = if (problem != null) 6 else 2, overflow = TextOverflow.Ellipsis)
                if (problem == null && att.uploaded == null && att.step != FileStep.WAITING) {
                    Spacer(Modifier.height(4.dp))
                    LinearProgressIndicator(progress = { att.progress }, modifier = Modifier.fillMaxWidth().height(3.dp), color = p.accent)
                }
            }
            IconButton(onClick = onRemove, modifier = Modifier.size(40.dp)) {
                Icon(Icons.Rounded.Close, contentDescription = s.fileRemove, tint = p.t3, modifier = Modifier.size(16.dp))
            }
        }
    }
}

/** What a picture shows, in its sender's words: read by sight too. TalkBack says it on the picture. */
@Composable
private fun PictureWords(alt: String?) {
    if (alt.isNullOrBlank()) return
    Text(alt, color = LocalRooftopPalette.current.t2, fontSize = 13.sp, lineHeight = 18.sp, modifier = Modifier.padding(top = 4.dp).clearAndSetSemantics {})
}

@Composable
private fun AttachDockButton(
    label: String,
    icon: androidx.compose.ui.graphics.vector.ImageVector,
    tint: Color,
    enabled: Boolean = true,
    modifier: Modifier = Modifier,
    onClick: () -> Unit,
) {
    val p = LocalRooftopPalette.current
    Surface(
        color = p.s2,
        shape = RoundedCornerShape(14.dp),
        modifier = modifier
            .heightIn(min = 64.dp)
            .border(1.dp, p.hairlineStrong, RoundedCornerShape(14.dp))
            .alpha(if (enabled) 1f else 0.45f)
            .clickable(enabled = enabled, onClick = onClick),
    ) {
        Column(
            modifier = Modifier.padding(vertical = 10.dp, horizontal = 4.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(5.dp),
        ) {
            Icon(icon, contentDescription = label, tint = tint, modifier = Modifier.size(22.dp))
            Text(label, color = p.t1, fontSize = 11.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}

/** Compact 68 dp square thumbnail tile above the composer; tapping opens the preview/HD/Spoiler/Alt-text sheet. */
@Composable
private fun StagedCompactTile(
    att: OutgoingFile,
    s: UiStrings,
    onTap: () -> Unit,
    onRemove: () -> Unit,
) {
    val p = LocalRooftopPalette.current
    val shape = RoundedCornerShape(12.dp)
    Box(modifier = Modifier.padding(top = 4.dp, end = 4.dp)) {
        Box(
            modifier = Modifier
                .size(68.dp)
                .clip(shape)
                .background(p.s2)
                .border(1.dp, p.hairlineStrong, shape)
                .clickable(onClick = onTap),
            contentAlignment = Alignment.Center,
        ) {
            if (att.mimeType.startsWith("image/")) {
                AsyncImage(
                    model = rememberBoundedImageRequest(att.uri, maxPx = 220),
                    contentDescription = att.alt.ifBlank { att.fileName },
                    contentScale = ContentScale.Crop,
                    modifier = Modifier.fillMaxSize().alpha(if (att.spoiler) 0.25f else 1f),
                )
            } else {
                Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Icon(
                        imageVector = if (att.mimeType.startsWith("video/")) Icons.Rounded.PlayArrow else Icons.Rounded.AttachFile,
                        contentDescription = null,
                        tint = p.t2,
                        modifier = Modifier.size(22.dp),
                    )
                    Text(
                        text = att.fileName.substringAfterLast('.', "FILE").uppercase().take(5),
                        color = p.t3,
                        fontSize = 9.sp,
                        fontWeight = FontWeight.Bold,
                        maxLines = 1,
                    )
                }
            }
            if (att.spoiler) {
                Icon(Icons.Rounded.VisibilityOff, contentDescription = null, tint = Color.White, modifier = Modifier.size(20.dp))
            }
            if (att.hd) {
                Text(
                    text = "HD",
                    color = Color.White,
                    fontSize = 9.sp,
                    fontWeight = FontWeight.Bold,
                    modifier = Modifier
                        .align(Alignment.TopStart)
                        .padding(4.dp)
                        .clip(RoundedCornerShape(4.dp))
                        .background(p.accent)
                        .padding(horizontal = 4.dp, vertical = 1.dp),
                )
            }
            if (att.alt.isNotBlank()) {
                Text(
                    text = "ALT",
                    color = Color.White,
                    fontSize = 9.sp,
                    fontWeight = FontWeight.Bold,
                    modifier = Modifier
                        .align(Alignment.BottomStart)
                        .padding(4.dp)
                        .clip(RoundedCornerShape(4.dp))
                        .background(Color.Black.copy(alpha = 0.72f))
                        .padding(horizontal = 4.dp, vertical = 1.dp),
                )
            }
            if (att.uploaded == null && att.step != FileStep.WAITING) {
                LinearProgressIndicator(
                    progress = { att.progress },
                    modifier = Modifier.align(Alignment.BottomCenter).fillMaxWidth().height(3.dp),
                    color = p.accent,
                )
            }
        }
        Box(
            modifier = Modifier
                .align(Alignment.TopEnd)
                .size(22.dp)
                .clip(CircleShape)
                .background(Color.Black.copy(alpha = 0.72f))
                .clickable(onClick = onRemove),
            contentAlignment = Alignment.Center,
        ) {
            Icon(Icons.Rounded.Close, contentDescription = s.fileRemove, tint = Color.White, modifier = Modifier.size(13.dp))
        }
    }
}

/** Where a spoiler's picture will be. The picture itself is only asked for once it is revealed. */
@Composable
private fun CoveredAttachment(label: String, onReveal: () -> Unit) {
    val p = LocalRooftopPalette.current
    Box(
        modifier = Modifier
            .fillMaxWidth(0.82f)
            .height(190.dp)
            .clip(RoundedCornerShape(12.dp))
            .background(p.s2)
            .clickable(onClick = onReveal),
        contentAlignment = Alignment.Center,
    ) {
        Row(
            modifier = Modifier
                .clip(CircleShape)
                .background(Color.Black.copy(alpha = 0.65f))
                .padding(horizontal = 12.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(Icons.Rounded.VisibilityOff, contentDescription = null, tint = Color.White, modifier = Modifier.size(16.dp))
            Spacer(Modifier.width(6.dp))
            Text(label, color = Color.White, fontSize = 12.sp, fontWeight = FontWeight.Bold)
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun EncryptedAttachmentRow(
    file: FileRef,
    isFrench: Boolean,
    onLoadBytes: suspend () -> ByteArray?,
    onOpen: () -> Unit,
) {
    val p = LocalRooftopPalette.current
    val isImg = file.type.startsWith("image/", ignoreCase = true)
    var bytes by remember(file.id) { mutableStateOf<ByteArray?>(null) }
    var failed by remember(file.id) { mutableStateOf(false) }

    LaunchedEffect(file.id, isImg) {
        if (isImg && bytes == null) {
            bytes = onLoadBytes()
            failed = bytes == null
        }
    }

    if (isImg) {
        val (fitW, fitH) = chatImageFittedSizeDp(file.width, file.height)
        var retryTick by remember(file.id) { mutableStateOf(0) }
        LaunchedEffect(file.id, isImg, retryTick) {
            if (isImg && bytes == null) {
                failed = false
                bytes = onLoadBytes()
                failed = bytes == null
            }
        }
        Box(
            modifier = Modifier
                .size(width = fitW.dp, height = fitH.dp)
                .clip(RoundedCornerShape(12.dp))
                .background(p.s2)
                .clickable {
                    if (bytes != null) onOpen()
                    else if (failed) retryTick += 1
                },
            contentAlignment = Alignment.Center,
        ) {
            if (bytes != null) {
                AsyncImage(
                    model = rememberBoundedImageRequest(bytes, maxPx = CHAT_INLINE_IMAGE_MAX_PX, crossfade = true),
                    contentDescription = file.alt ?: file.name,
                    contentScale = ContentScale.Fit,
                    modifier = Modifier.fillMaxSize(),
                )
                Box(
                    modifier = Modifier
                        .padding(6.dp)
                        .size(22.dp)
                        .clip(CircleShape)
                        .background(Color.Black.copy(alpha = 0.6f))
                        .align(Alignment.TopStart),
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(Icons.Rounded.Lock, contentDescription = "E2EE", tint = p.green, modifier = Modifier.size(12.dp))
                }
            } else if (failed) {
                Column(
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                    modifier = Modifier.padding(horizontal = 12.dp),
                ) {
                    Icon(Icons.Rounded.Lock, contentDescription = null, tint = p.t3, modifier = Modifier.size(18.dp))
                    Text(
                        if (isFrench) "Image chiffrée indisponible" else "Encrypted image unavailable",
                        color = p.t3,
                        fontSize = 11.sp,
                        textAlign = TextAlign.Center,
                    )
                }
            } else {
                ChatMediaSkeletonBox(Modifier.fillMaxSize())
            }
        }
    } else {
        Surface(
            color = p.s2,
            shape = RoundedCornerShape(12.dp),
            modifier = Modifier
                .fillMaxWidth()
                .clickable(onClick = onOpen),
        ) {
            Row(modifier = Modifier.padding(10.dp), verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.Rounded.Lock, contentDescription = null, tint = p.green, modifier = Modifier.size(18.dp))
                Spacer(Modifier.width(10.dp))
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        file.name ?: if (isFrench) "Fichier chiffré" else "Encrypted file",
                        color = p.t1,
                        fontSize = 13.sp,
                        fontWeight = FontWeight.Medium,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    val sz = formatFileSize(file.size)
                    if (sz.isNotBlank()) Text(sz, color = p.t3, fontSize = 11.sp)
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun E2eeSessionBottomSheet(
    isDm: Boolean,
    isEncrypted: Boolean,
    canToggle: Boolean,
    vaultState: String,
    status: gg.rooftop.Rooftop.core.crypto.E2eeStatusDto?,
    isFrench: Boolean,
    onToggle: (Boolean) -> Unit,
    onOpenVault: () -> Unit,
    onCopySafetyCode: () -> Unit,
    onDismiss: () -> Unit,
) {
    val p = LocalRooftopPalette.current
    val ctx = LocalContext.current

    ModalBottomSheet(onDismissRequest = onDismiss, containerColor = p.s1) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp)
                .padding(bottom = 28.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                Icon(
                    imageVector = if (isEncrypted) Icons.Rounded.Security else Icons.Rounded.LockOpen,
                    contentDescription = null,
                    tint = if (isEncrypted) p.green else p.accentSoft,
                    modifier = Modifier.size(26.dp),
                )
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = if (isEncrypted) {
                            if (isFrench) "Chiffrement de bout en bout actif" else "End-to-end encryption active"
                        } else {
                            if (isFrench) "Messages synchronisés sur tous tes appareils" else "Messages synced across all your devices"
                        },
                        color = p.t1,
                        fontWeight = FontWeight.Bold,
                        fontSize = 16.sp,
                    )
                    Text(
                        text = if (isEncrypted) {
                            if (isFrench) "OpenMLS X-Wing post-quantique (ML-KEM-768 + X25519). Le serveur ne peut pas lire ces messages."
                            else "Post-quantum OpenMLS X-Wing (ML-KEM-768 + X25519). The server cannot read these messages."
                        } else {
                            if (isFrench) "Les appels vocaux et vidéo sont chiffrés de bout en bout sur serveurs compatibles. Tu peux activer l'E2EE à tout moment ici."
                            else "Voice and video calls are end-to-end encrypted on compatible servers. You can turn on E2EE anytime here."
                        },
                        color = p.t3,
                        fontSize = 12.sp,
                    )
                }
            }

            if (isDm && canToggle) {
                Button(
                    onClick = { onToggle(!isEncrypted) },
                    colors = ButtonDefaults.buttonColors(
                        containerColor = if (isEncrypted) p.s2 else p.green,
                        contentColor = if (isEncrypted) p.amber else Color.Black,
                    ),
                    shape = RoundedCornerShape(12.dp),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Text(
                        text = if (isEncrypted) {
                            if (isFrench) "Désactiver pour les nouveaux messages" else "Turn off for new messages"
                        } else {
                            if (isFrench) "Activer le chiffrement" else "Enable encryption"
                        },
                        fontWeight = FontWeight.SemiBold,
                    )
                }
            }

            status?.session?.let { sess ->
                Surface(
                    color = p.s2,
                    shape = RoundedCornerShape(12.dp),
                    modifier = Modifier.fillMaxWidth().border(1.dp, p.hairline, RoundedCornerShape(12.dp)),
                ) {
                    Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(
                                if (isFrench) "Code de sécurité (X-Wing)" else "Safety Code (X-Wing)",
                                color = p.t2,
                                fontWeight = FontWeight.SemiBold,
                                fontSize = 12.sp,
                                modifier = Modifier.weight(1f),
                            )
                            Text(
                                "${if (isFrench) "Époque" else "Epoch"} ${sess.epoch} · ${sess.device_count}",
                                color = p.t3,
                                fontSize = 11.sp,
                            )
                        }
                        Text(
                            text = sess.safety_code,
                            color = p.t1,
                            fontFamily = FontFamily.Monospace,
                            fontWeight = FontWeight.SemiBold,
                            fontSize = 14.sp,
                            modifier = Modifier.clickable {
                                val cm = ctx.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
                                cm?.setPrimaryClip(ClipData.newPlainText("Rooftop Safety Code", sess.safety_code))
                                onCopySafetyCode()
                            },
                        )
                    }
                }
            }

            status?.kt?.let { kt ->
                Surface(
                    color = p.s2,
                    shape = RoundedCornerShape(12.dp),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Row(
                        modifier = Modifier.padding(12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        Icon(
                            Icons.Rounded.VerifiedUser,
                            contentDescription = null,
                            tint = if (kt.verified) p.green else p.redHi,
                            modifier = Modifier.size(20.dp),
                        )
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = if (kt.verified) {
                                    if (isFrench) "Transparence des clés vérifiée" else "Key Transparency verified"
                                } else {
                                    kt.mismatch ?: if (isFrench) "Alerte de transparence des clés" else "Key Transparency mismatch"
                                },
                                color = p.t1,
                                fontWeight = FontWeight.SemiBold,
                                fontSize = 13.sp,
                            )
                            Text("Tree #${kt.tree_size} · ${kt.device_count} ${if (isFrench) "appareils" else "devices"}", color = p.t3, fontSize = 11.sp)
                        }
                    }
                }
            }

            if (isDm) {
                Surface(
                    color = p.s2,
                    shape = RoundedCornerShape(12.dp),
                    modifier = Modifier.fillMaxWidth().clickable(onClick = onOpenVault),
                ) {
                    Row(
                        modifier = Modifier.padding(12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        Icon(Icons.Rounded.Key, contentDescription = null, tint = if (vaultState == "ready") p.green else p.amber, modifier = Modifier.size(20.dp))
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                if (isFrench) "Coffre de clés du compte" else "Account Key Vault",
                                color = p.t1,
                                fontWeight = FontWeight.SemiBold,
                                fontSize = 13.sp,
                            )
                            Text(
                                when (vaultState) {
                                    "ready" -> if (isFrench) "Déverrouillé · Gérer la clé de récupération" else "Unlocked · Manage recovery key"
                                    "locked" -> if (isFrench) "Verrouillé · Déverrouiller avec ta clé" else "Locked · Unlock with recovery key"
                                    else -> if (isFrench) "Initialisation…" else "Initializing…"
                                },
                                color = if (vaultState == "ready") p.green else p.amber,
                                fontSize = 12.sp,
                            )
                        }
                    }
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun GifPickerSheet(
    gifs: List<GifItem>,
    loading: Boolean,
    strings: UiStrings,
    onSearch: (String) -> Unit,
    onPick: (GifItem) -> Unit,
    onDismiss: () -> Unit,
) {
    val p = LocalRooftopPalette.current
    val loader = rememberGifImageLoader()
    var query by remember { mutableStateOf("") }
    LaunchedEffect(query) {
        if (query.isNotEmpty()) delay(250L)
        onSearch(query)
    }

    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState,
        containerColor = p.s1,
        contentWindowInsets = { WindowInsets(0, 0, 0, 0) },
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .windowInsetsPadding(WindowInsets.navigationBars.union(WindowInsets.ime))
                .padding(horizontal = 16.dp)
                .padding(bottom = 16.dp),
        ) {
            OutlinedTextField(
                value = query,
                onValueChange = { query = it },
                placeholder = { Text(strings.searchGifs) },
                singleLine = true,
                shape = RoundedCornerShape(12.dp),
                modifier = Modifier.fillMaxWidth(),
            )
            Spacer(Modifier.height(12.dp))
            if (loading && gifs.isEmpty()) {
                Box(modifier = Modifier.fillMaxWidth().height(180.dp), contentAlignment = Alignment.Center) {
                    CircularProgressIndicator(color = p.accent)
                }
            } else {
                LazyVerticalGrid(
                    columns = GridCells.Fixed(2),
                    modifier = Modifier
                        .weight(1f, fill = false)
                        .heightIn(min = 140.dp, max = 340.dp),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    itemsIndexed(gifs, key = { index, gif -> "$index:${gif.url}" }) { _, gif ->
                        AsyncImage(
                            model = gif.preview.ifBlank { gif.url },
                            imageLoader = loader,
                            contentDescription = gif.title,
                            contentScale = ContentScale.Crop,
                            modifier = Modifier
                                .fillMaxWidth()
                                .aspectRatio(1.3f)
                                .clip(RoundedCornerShape(10.dp))
                                .background(p.s2)
                                .clickable { onPick(gif) },
                        )
                    }
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun MembersSheet(
    members: List<Member>,
    roles: List<Role>,
    baseUrl: String,
    strings: UiStrings,
    onDismiss: () -> Unit,
) {
    val p = LocalRooftopPalette.current
    val rolesById = remember(roles) { roles.associateBy { it.id } }
    val online = remember(members) { members.filter { it.online }.sortedBy { it.name.lowercase() } }
    val offline = remember(members) { members.filter { !it.online }.sortedBy { it.name.lowercase() } }

    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState,
        containerColor = p.s1,
        contentWindowInsets = { WindowInsets(0, 0, 0, 0) },
    ) {
        Column(modifier = Modifier.fillMaxWidth().navigationBarsPadding().padding(horizontal = 16.dp).padding(bottom = 24.dp)) {
            Text("${strings.members} (${online.size}/${members.size})", color = p.t1, fontWeight = FontWeight.Bold, fontSize = 18.sp)
            Spacer(Modifier.height(10.dp))
            LazyColumn(modifier = Modifier.heightIn(max = 440.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                item {
                    Text("${strings.online.uppercase()} · ${online.size}", color = p.green, fontSize = 11.sp, fontWeight = FontWeight.Bold)
                }
                items(online, key = { "on:${it.id}" }) { m ->
                    val role = m.roleIds.mapNotNull { rolesById[it] }.maxByOrNull { it.position }
                    MemberRow(m, role, baseUrl, online = true)
                }
                if (offline.isNotEmpty()) {
                    item {
                        Spacer(Modifier.height(8.dp))
                        Text("${strings.offline.uppercase()} · ${offline.size}", color = p.t3, fontSize = 11.sp, fontWeight = FontWeight.Bold)
                    }
                    items(offline.take(100), key = { "off:${it.id}" }) { m ->
                        val role = m.roleIds.mapNotNull { rolesById[it] }.maxByOrNull { it.position }
                        MemberRow(m, role, baseUrl, online = false)
                    }
                }
            }
        }
    }
}

@Composable
private fun MemberRow(member: Member, topRole: Role?, baseUrl: String, online: Boolean) {
    val p = LocalRooftopPalette.current
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .alpha(if (online) 1f else 0.52f)
            .padding(vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        AvatarView(
            name = member.name,
            imageUrl = MediaUrls.fileUrl(baseUrl, false, member.avatar),
            size = 34.dp,
            status = if (!online) "offline" else member.status ?: "online",
        )
        Spacer(Modifier.width(10.dp))
        Column(modifier = Modifier.weight(1f)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    text = member.name,
                    color = if (online) parseHexColor(topRole?.color ?: member.color, p.t1) else p.t3,
                    fontWeight = FontWeight.Medium,
                    fontSize = 14.sp,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f, fill = false),
                )
                if (member.rooftopTeam) {
                    Spacer(Modifier.width(6.dp))
                    Text("✓", color = p.accentSoft, fontSize = 12.sp, fontWeight = FontWeight.Bold)
                }
            }
            if (!member.mood.isNullOrBlank()) {
                Text(member.mood, color = p.t3, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
    }
}

/** The globe: the whole conversation in one's language, or as it was written. The language is chosen in the settings. */
@Composable
private fun TranslateToggleItem(strings: UiStrings, on: Boolean, onToggle: () -> Unit) {
    val p = LocalRooftopPalette.current
    DropdownMenuItem(
        text = { Text(lookWordsFor(strings).translateMessages, color = p.t1) },
        leadingIcon = { Icon(Icons.Rounded.Translate, contentDescription = null, tint = if (on) p.accent else p.t2) },
        trailingIcon = if (on) { { Icon(Icons.Rounded.Check, contentDescription = null, tint = p.accent) } } else null,
        onClick = onToggle,
        modifier = Modifier.semantics { toggleableState = ToggleableState(on) },
    )
}

/**
 * Exact non-cropping fitted display box `(widthDp, heightDp)` for inline chat images/GIFs
 * (matches iOS `ChatMediaSizing.fittedSize`), strictly honoring `maxHeightDp = 280` for portraits.
 */
internal fun chatImageFittedSizeDp(
    width: Int,
    height: Int,
    maxWidthDp: Float = 260f,
    maxHeightDp: Float = 280f,
): Pair<Float, Float> {
    val boundW = maxWidthDp.coerceAtLeast(120f)
    val boundH = maxHeightDp.coerceAtLeast(120f)
    if (width <= 0 || height <= 0) {
        return minOf(boundW, 240f) to 160f
    }
    val natW = width.toFloat()
    val natH = height.toFloat()
    val scale = minOf(boundW / natW, boundH / natH, 1f)
    val fitW = (natW * scale).coerceIn(64f, boundW)
    val fitH = (natH * scale).coerceIn(44f, boundH)
    return fitW to fitH
}

/** Soft pulsing placeholder while inline chat media downloads/decodes (replaces blank/spinner loaders). */
@Composable
private fun ChatMediaSkeletonBox(modifier: Modifier = Modifier) {
    val p = LocalRooftopPalette.current
    val transition = rememberInfiniteTransition(label = "chat-media-skeleton")
    val pulse by transition.animateFloat(
        initialValue = 0.54f,
        targetValue = 0.94f,
        animationSpec = infiniteRepeatable(
            animation = tween(durationMillis = 900),
            repeatMode = RepeatMode.Reverse,
        ),
        label = "chat-media-pulse",
    )
    Box(
        modifier = modifier.alpha(pulse).background(p.s2),
        contentAlignment = Alignment.Center,
    ) {
        Icon(
            imageVector = Icons.Rounded.Image,
            contentDescription = null,
            tint = p.t3.copy(alpha = 0.45f),
            modifier = Modifier.size(22.dp),
        )
    }
}
