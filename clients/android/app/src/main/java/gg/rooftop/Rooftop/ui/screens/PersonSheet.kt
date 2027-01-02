package gg.rooftop.Rooftop.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.Chat
import androidx.compose.material.icons.automirrored.rounded.Undo
import androidx.compose.material.icons.automirrored.rounded.VolumeOff
import androidx.compose.material.icons.automirrored.rounded.VolumeUp
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.Block
import androidx.compose.material.icons.rounded.Call
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.Edit
import androidx.compose.material.icons.rounded.Flag
import androidx.compose.material.icons.rounded.PersonAdd
import androidx.compose.material.icons.rounded.PersonRemove
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Slider
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import gg.rooftop.Rooftop.core.model.MediaUrls
import gg.rooftop.Rooftop.core.text.RooftopChatStyleEngine
import gg.rooftop.Rooftop.ui.PersonCard
import gg.rooftop.Rooftop.ui.PersonStep
import gg.rooftop.Rooftop.ui.Relation
import gg.rooftop.Rooftop.ui.components.Ask
import gg.rooftop.Rooftop.ui.components.AvatarView
import gg.rooftop.Rooftop.ui.components.Kind
import gg.rooftop.Rooftop.ui.components.RooftopBadgeIcon
import gg.rooftop.Rooftop.ui.components.Section
import gg.rooftop.Rooftop.ui.components.SheetButton
import gg.rooftop.Rooftop.ui.components.parseStyleHex
import gg.rooftop.Rooftop.ui.i18n.UiStrings
import gg.rooftop.Rooftop.ui.i18n.personWordsFor
import gg.rooftop.Rooftop.ui.i18n.profileWordsFor
import gg.rooftop.Rooftop.ui.statusWord
import gg.rooftop.Rooftop.ui.theme.LocalRooftopPalette
import gg.rooftop.Rooftop.ui.viewer.ViewerAlbum
import gg.rooftop.Rooftop.ui.viewer.ViewerItem
import gg.rooftop.Rooftop.voice.HeardVoice
import kotlin.math.abs
import kotlin.math.roundToInt

/** The least a report about someone says: the server refuses a shorter one. */
internal const val REPORT_DETAIL_MIN = 5

internal fun reportReasons(strings: UiStrings): List<Pair<String, String>> = listOf(
    "child" to strings.reportChild,
    "hate" to strings.reportHate,
    "sexual" to strings.reportSexual,
    "violence" to strings.reportViolence,
    "spam" to strings.reportSpam,
    "other" to strings.reportOther,
)

/** Near the middle, the finger finds 100 % by itself. */
internal fun volumeUnderFinger(raw: Float): Float {
    val percent = raw.roundToInt().coerceIn(0, 200)
    return (if (abs(percent - 100) <= 4) 100 else percent) / 100f
}

/**
 * Someone's card: who they are, how loud one hears them when in voice together, then what one does with them. Blocking,
 * removing a friend and reporting are asked in the card itself. The same card is on the web
 * (`src/app/friends/profile-card.ts`), the desktop (`native/src/ui/modals/user_profile.rs`) and the iPhone.
 */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
internal fun PersonSheet(
    card: PersonCard,
    openAt: PersonStep,
    heard: HeardVoice,
    baseUrl: String,
    frontUrl: String,
    /** Blocked or unblocked, and the server has not answered yet. */
    busy: Boolean,
    strings: UiStrings,
    onView: (ViewerAlbum) -> Unit,
    onHear: (HeardVoice) -> Unit,
    onWrite: () -> Unit,
    onCall: () -> Unit,
    onAdd: (String) -> Unit,
    onAccept: () -> Unit,
    onRemove: () -> Unit,
    onBlock: (Boolean) -> Unit,
    onReport: (why: String, detail: String) -> Unit,
    onToggleRole: (memberId: String, roleId: String) -> Unit = { _, _ -> },
    onEdit: () -> Unit,
    onClose: () -> Unit,
) {
    val p = LocalRooftopPalette.current
    val words = personWordsFor(strings)
    var step by remember { mutableStateOf(openAt) }
    var rolesOpen by remember(card.memberId) { mutableStateOf(false) }
    val shown = if (card.blocked && (step == PersonStep.BLOCK || step == PersonStep.UNFRIEND)) PersonStep.CARD else step
    val avatarUrl = MediaUrls.fileUrl(if (card.avatarHome) frontUrl else baseUrl, card.avatarHome, card.avatar)
    val back = { step = PersonStep.CARD }
    // Done: unblocked later, the card is theirs again and does not ask a second time.
    LaunchedEffect(card.blocked) { if (card.blocked && step == PersonStep.BLOCK) step = PersonStep.CARD }

    ModalBottomSheet(
        onDismissRequest = onClose,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = p.s1,
        contentColor = p.t1,
        dragHandle = null,
        contentWindowInsets = { WindowInsets(0, 0, 0, 0) },
    ) {
        val personScrollState = key(shown) { rememberScrollState() }
        Column(modifier = Modifier.fillMaxWidth().verticalScroll(personScrollState)) {
            BoxWithConstraints(Modifier.fillMaxWidth()) {
                val height = if (card.profileBanner == null) BANNER_HEIGHT else maxWidth / 3
                CardBanner(card, frontUrl, height)
                Box(
                    Modifier.align(Alignment.TopCenter).padding(top = 8.dp).size(width = 36.dp, height = 5.dp)
                        .clip(CircleShape).background(Color.White.copy(alpha = 0.55f)),
                )
                Box(modifier = Modifier.padding(start = 18.dp, top = height - FACE / 2).size(FACE).clip(CircleShape).background(p.s1).padding(3.dp)) {
                    AvatarView(
                        name = card.name,
                        imageUrl = avatarUrl,
                        size = FACE - 6.dp,
                        official = card.official,
                        modifier = if (avatarUrl == null || card.official) Modifier else Modifier.clip(CircleShape).clickable(role = Role.Image) {
                            onView(ViewerAlbum(listOf(ViewerItem(id = avatarUrl, name = "Rooftop.webp", type = "image/webp", url = avatarUrl, named = false))))
                        },
                    )
                }
                if (!card.blocked && !card.official) {
                    val dot = when (card.status) {
                        "online" -> p.green
                        "away" -> p.amber
                        "busy" -> p.red
                        else -> p.t3
                    }
                    Box(
                        Modifier.offset(x = 18.dp + FACE - 21.dp, y = height + FACE / 2 - 21.dp).size(18.dp)
                            .clip(CircleShape).background(p.s1).padding(3.dp).clip(CircleShape).background(dot),
                    )
                }
            }

            Column(
                modifier = Modifier
                    .windowInsetsPadding(WindowInsets.navigationBars.union(WindowInsets.ime))
                    .padding(start = 18.dp, end = 18.dp, top = 8.dp, bottom = 16.dp),
                verticalArrangement = Arrangement.spacedBy(14.dp),
            ) {
                Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(card.name, color = p.t1, fontSize = 20.sp, fontWeight = FontWeight.Bold, maxLines = 2, overflow = TextOverflow.Ellipsis)
                    card.handle?.let { Text("@$it", color = p.t3, fontSize = 14.sp, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis) }
                    val inCall = card.voiceId != null
                    val line = when {
                        card.blocked -> words.blockedLine(card.name)
                        inCall -> listOfNotNull(words.together, card.room).joinToString(" · ")
                        card.room != null -> "${words.inVoice} · ${card.room}"
                        card.official -> null
                        else -> strings.statusWord(card.status)
                    }
                    if (line != null) {
                        Text(
                            line,
                            color = if (card.blocked) p.redHi else if (inCall || card.room != null) p.green else p.t3,
                            fontSize = 14.sp,
                            fontWeight = if (inCall || card.room != null) FontWeight.SemiBold else FontWeight.Medium,
                        )
                    }
                }

                if (!card.blocked && shown != PersonStep.REPORT) {
                    card.mood?.let { Said(it) }
                    Tags(card)
                }

                when {
                    shown == PersonStep.REPORT -> ReportForm(strings, words.whatHappened, onCancel = back) { why, detail ->
                        onReport(why, detail)
                        back()
                    }

                    shown == PersonStep.BLOCK && card.blockId != null -> Ask(
                        title = words.blockAsk(card.name),
                        about = listOfNotNull(words.blockAbout, words.blockFriends.takeIf { card.relation == Relation.FRIEND }).joinToString(" "),
                        icon = Icons.Rounded.Block,
                        label = words.block,
                        cancel = strings.cancel,
                        busy = busy,
                        onCancel = back,
                    ) { onBlock(true) }

                    shown == PersonStep.UNFRIEND && card.relation == Relation.FRIEND -> Ask(
                        title = words.unfriendAsk(card.name),
                        about = null,
                        icon = Icons.Rounded.PersonRemove,
                        label = profileWordsFor(strings).remove,
                        cancel = strings.cancel,
                        busy = false,
                        onCancel = back,
                    ) {
                        onRemove()
                        back()
                    }

                    card.blocked -> {
                        Said(words.blockedAbout)
                        SheetButton(strings.unblockUser, Icons.AutoMirrored.Rounded.Undo, busy = busy, modifier = Modifier.fillMaxWidth()) { onBlock(false) }
                        Quiet { QuietAct(Icons.Rounded.Flag, strings.report) { step = PersonStep.REPORT } }
                    }

                    else -> {
                        if (card.roles.isNotEmpty() || card.assignableRoles.isNotEmpty()) {
                            Section(words.roles) {
                                Roles(
                                    card = card,
                                    rolesOpen = rolesOpen,
                                    manageLabel = words.roles,
                                    onToggleOpen = { rolesOpen = !rolesOpen },
                                    onToggleRole = onToggleRole,
                                )
                            }
                        }
                        if (card.voiceId != null) Volume(heard, words.volume, words.back100, words.muteForMe, words.unmuteForMe, onHear)
                        MainActs(card, strings, words.write, words.cancelAsk, words.editProfile, onWrite, onCall, onAdd, onAccept, onRemove, onEdit)
                        if (card.relation != Relation.SELF && !card.official && !card.bot) {
                            Quiet {
                                if (card.relation == Relation.FRIEND) QuietAct(Icons.Rounded.PersonRemove, strings.parity.removeFriend) { step = PersonStep.UNFRIEND }
                                QuietAct(Icons.Rounded.Flag, strings.report) { step = PersonStep.REPORT }
                                if (card.blockId != null) QuietAct(Icons.Rounded.Block, words.block, red = true) { step = PersonStep.BLOCK }
                            }
                        }
                    }
                }
            }
        }
    }
}

private val BANNER_HEIGHT = 96.dp
private val FACE = 76.dp

private val NAME_COLORS = listOf("#6C5BFF", "#2563EB", "#0891B2", "#059669", "#D97706", "#DC2626", "#9333EA", "#DB2777") // design-ok: the same eight on every app

/** Who chose no colour has one from their name, the same on every app. */
internal fun colorOfName(name: String): String {
    var h = 0L
    name.trim().lowercase().codePoints().forEach { h = (h * 37 + it) and 0xFFFFFFFFL }
    return NAME_COLORS[(h % NAME_COLORS.size).toInt()]
}

@Composable
private fun CardBanner(card: PersonCard, frontUrl: String, height: Dp) {
    val accent = LocalRooftopPalette.current.accent
    val (middle, bottom) = remember(card.color, card.name) { RooftopChatStyleEngine.bannerGradient(card.color ?: colorOfName(card.name)) }
    Box(Modifier.fillMaxWidth().height(height).background(Brush.linearGradient(listOf(parseStyleHex(middle, accent), parseStyleHex(bottom, accent))))) {
        ProfileBannerImage(frontUrl, card.profileBanner)
    }
}

@Composable
private fun Said(text: String) {
    val p = LocalRooftopPalette.current
    Text(
        text,
        color = p.t2,
        fontSize = 15.sp,
        lineHeight = 21.sp,
        modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).background(p.s2).padding(horizontal = 12.dp, vertical = 8.dp),
    )
}

@Composable
private fun Tag(label: String, round: Boolean = false, sign: (@Composable () -> Unit)? = null) {
    val p = LocalRooftopPalette.current
    val shape = if (round) CircleShape else RoundedCornerShape(8.dp)
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        modifier = Modifier.clip(shape).background(p.s2).border(1.dp, p.s3, shape).padding(horizontal = 10.dp, vertical = 6.dp),
    ) {
        sign?.invoke()
        Text(label, color = p.t1, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun Tags(card: PersonCard) {
    if (!card.team && !card.bot && card.badges.isEmpty()) return
    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        if (card.team) Tag("TEAM")
        if (card.bot) Tag("BOT")
        card.badges.forEach { id -> Tag(memberBadgeLabel(id)) { RooftopBadgeIcon(badgeId = id, size = 16.dp, animated = false) } }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun Roles(
    card: PersonCard,
    rolesOpen: Boolean,
    manageLabel: String,
    onToggleOpen: () -> Unit,
    onToggleRole: (memberId: String, roleId: String) -> Unit,
) {
    val p = LocalRooftopPalette.current
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            card.roles.forEach { role -> Tag(role.name, round = true) { Box(Modifier.size(8.dp).clip(CircleShape).background(parseStyleHex(role.color, p.t2))) } }
            if (card.assignableRoles.isNotEmpty()) {
                Box(
                    contentAlignment = Alignment.Center,
                    modifier = Modifier
                        .size(30.dp)
                        .clip(CircleShape)
                        .background(if (rolesOpen) p.accent.copy(alpha = 0.18f) else p.s2)
                        .border(1.dp, if (rolesOpen) p.accent else p.s3, CircleShape)
                        .clickable(role = Role.Button, onClickLabel = manageLabel, onClick = onToggleOpen),
                ) {
                    Icon(
                        Icons.Rounded.Add,
                        contentDescription = manageLabel,
                        tint = if (rolesOpen) p.t1 else p.t2,
                        modifier = Modifier.size(16.dp),
                    )
                }
            }
        }
        val memberId = card.memberId
        if (rolesOpen && card.assignableRoles.isNotEmpty() && memberId != null) {
            val held = remember(card.roles) { card.roles.mapTo(HashSet()) { it.id } }
            Column(
                verticalArrangement = Arrangement.spacedBy(3.dp),
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(10.dp))
                    .background(p.s1)
                    .border(1.dp, p.s3, RoundedCornerShape(10.dp))
                    .padding(6.dp),
            ) {
                card.assignableRoles.forEach { role ->
                    val has = role.id in held
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(8.dp))
                            .background(if (has) p.s2 else Color.Transparent)
                            .clickable(role = Role.Checkbox) { onToggleRole(memberId, role.id) }
                            .padding(horizontal = 10.dp, vertical = 8.dp),
                    ) {
                        Box(Modifier.size(8.dp).clip(CircleShape).background(parseStyleHex(role.color, p.t2)))
                        Text(
                            role.name,
                            color = if (has) p.t1 else p.t2,
                            fontSize = 14.sp,
                            fontWeight = if (has) FontWeight.SemiBold else FontWeight.Medium,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f),
                        )
                        if (has) {
                            Icon(Icons.Rounded.Check, contentDescription = null, tint = p.accent, modifier = Modifier.size(16.dp))
                        }
                    }
                }
            }
        }
    }
}

/** How loud one hears them, for oneself alone. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun Volume(heard: HeardVoice, title: String, back100: String, mute: String, unmute: String, onHear: (HeardVoice) -> Unit) {
    val p = LocalRooftopPalette.current
    val percent = (heard.volume * 100).roundToInt()
    Column(
        modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(p.s2).padding(12.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(title, color = p.t3, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
            Text(
                "$percent %",
                color = p.t1,
                fontSize = 13.sp,
                fontWeight = FontWeight.SemiBold,
                modifier = Modifier.offset(x = 6.dp).clip(RoundedCornerShape(6.dp))
                    .clickable(enabled = percent != 100, onClickLabel = back100, role = Role.Button) { onHear(heard.copy(volume = 1f)) }
                    .padding(horizontal = 6.dp, vertical = 4.dp),
            )
        }
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Icon(if (heard.muted) Icons.AutoMirrored.Rounded.VolumeOff else Icons.AutoMirrored.Rounded.VolumeUp, contentDescription = null, tint = p.t1, modifier = Modifier.size(18.dp))
            Slider(
                value = percent.toFloat(),
                onValueChange = { onHear(heard.copy(volume = volumeUnderFinger(it))) },
                valueRange = 0f..200f,
                thumb = { Box(Modifier.size(24.dp).clip(CircleShape).background(Color.White)) },
                track = {
                    Box(Modifier.fillMaxWidth().height(14.dp), contentAlignment = Alignment.CenterStart) {
                        Box(Modifier.fillMaxWidth().height(5.dp).clip(CircleShape).background(p.s4))
                        Box(Modifier.fillMaxWidth(percent / 200f).height(5.dp).clip(CircleShape).background(p.accent))
                        // The mark of 100 %.
                        Box(Modifier.align(Alignment.Center).size(width = 2.dp, height = 14.dp).background(p.t3))
                    }
                },
                modifier = Modifier.weight(1f).semantics {
                    contentDescription = title
                    stateDescription = "$percent %"
                },
            )
        }
        SheetButton(if (heard.muted) unmute else mute, if (heard.muted) Icons.AutoMirrored.Rounded.VolumeUp else Icons.AutoMirrored.Rounded.VolumeOff, modifier = Modifier.fillMaxWidth().padding(top = 4.dp)) {
            onHear(heard.copy(muted = !heard.muted))
        }
    }
}

@Composable
private fun MainActs(
    card: PersonCard,
    strings: UiStrings,
    write: String,
    cancelAsk: String,
    edit: String,
    onWrite: () -> Unit,
    onCall: () -> Unit,
    onAdd: (String) -> Unit,
    onAccept: () -> Unit,
    onRemove: () -> Unit,
    onEdit: () -> Unit,
) {
    val wide = Modifier.fillMaxWidth()
    when (card.relation) {
        Relation.SELF -> SheetButton(edit, Icons.Rounded.Edit, Kind.MAIN, wide, onClick = onEdit)
        Relation.FRIEND -> Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            SheetButton(write, Icons.AutoMirrored.Rounded.Chat, Kind.MAIN, Modifier.weight(1f), onClick = onWrite)
            if (!card.official) SheetButton(strings.call, Icons.Rounded.Call, modifier = Modifier.weight(1f), onClick = onCall)
        }
        Relation.ASKS_ME -> Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            SheetButton(strings.accept, Icons.Rounded.Check, Kind.MAIN, Modifier.weight(1f), onClick = onAccept)
            SheetButton(strings.decline, Icons.Rounded.Close, modifier = Modifier.weight(1f), onClick = onRemove)
        }
        Relation.ASKED -> {
            if (card.addHandle != null) {
                SheetButton(write, Icons.AutoMirrored.Rounded.Chat, modifier = wide, onClick = onWrite)
            }
            SheetButton(cancelAsk, Icons.Rounded.Close, modifier = wide, onClick = onRemove)
        }
        Relation.NONE -> card.addHandle?.let { handle ->
            SheetButton(write, Icons.AutoMirrored.Rounded.Chat, modifier = wide, onClick = onWrite)
            SheetButton(strings.addFriend, Icons.Rounded.PersonAdd, Kind.MAIN, wide) { onAdd(handle) }
        }
    }
}

@Composable
private fun ReportForm(strings: UiStrings, whatHappened: String, onCancel: () -> Unit, onSend: (String, String) -> Unit) {
    val p = LocalRooftopPalette.current
    var why by remember { mutableStateOf("spam") }
    var detail by remember { mutableStateOf("") }
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(strings.report, color = p.t1, fontSize = 16.sp, fontWeight = FontWeight.Bold)
        Column(modifier = Modifier.selectableGroup(), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            reportReasons(strings).forEach { (code, label) ->
                val on = why == code
                val shape = RoundedCornerShape(10.dp)
                Text(
                    label,
                    color = if (on) p.t1 else p.t2,
                    fontSize = 14.sp,
                    fontWeight = if (on) FontWeight.SemiBold else FontWeight.Normal,
                    modifier = Modifier.fillMaxWidth().clip(shape).background(if (on) p.accent.copy(alpha = 0.2f) else p.s2)
                        .border(1.dp, if (on) p.accent else Color.Transparent, shape)
                        .selectable(selected = on, role = Role.RadioButton) { why = code }
                        .padding(horizontal = 12.dp, vertical = 11.dp),
                )
            }
        }
        OutlinedTextField(
            value = detail,
            onValueChange = { detail = it.take(400) },
            placeholder = { Text(whatHappened, fontSize = 13.sp) },
            maxLines = 3,
            shape = RoundedCornerShape(12.dp),
            modifier = Modifier.fillMaxWidth(),
        )
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.padding(top = 6.dp)) {
            SheetButton(strings.cancel, Icons.Rounded.Close, modifier = Modifier.weight(1f), onClick = onCancel)
            SheetButton(strings.report, Icons.Rounded.Flag, Kind.DANGER, Modifier.weight(1f), enabled = detail.trim().length >= REPORT_DETAIL_MIN) { onSend(why, detail.trim()) }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun Quiet(content: @Composable () -> Unit) {
    FlowRow(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceAround) { content() }
}

@Composable
private fun QuietAct(icon: ImageVector, label: String, red: Boolean = false, onClick: () -> Unit) {
    val p = LocalRooftopPalette.current
    val tint = if (red) p.redHi else p.t2
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(7.dp),
        modifier = Modifier.height(48.dp).clip(RoundedCornerShape(10.dp)).clickable(role = Role.Button, onClick = onClick).padding(horizontal = 8.dp),
    ) {
        Icon(icon, contentDescription = null, tint = tint, modifier = Modifier.size(16.dp))
        Text(label, color = tint, fontSize = 14.sp, fontWeight = FontWeight.SemiBold, maxLines = 1)
    }
}
