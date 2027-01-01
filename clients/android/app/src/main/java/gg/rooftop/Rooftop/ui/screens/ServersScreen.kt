package gg.rooftop.Rooftop.ui.screens

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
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
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.KeyboardArrowRight
import androidx.compose.material.icons.automirrored.rounded.VolumeUp
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.ContentCopy
import androidx.compose.material.icons.rounded.DoneAll
import androidx.compose.material.icons.rounded.Edit
import androidx.compose.material.icons.rounded.KeyboardArrowDown
import androidx.compose.material.icons.rounded.Lock
import androidx.compose.material.icons.rounded.PersonAdd
import androidx.compose.material.icons.rounded.Radio
import androidx.compose.material.icons.rounded.Public
import androidx.compose.material.icons.rounded.Settings
import androidx.compose.material.icons.rounded.Share
import androidx.compose.material.icons.rounded.SmartDisplay
import androidx.compose.material.icons.rounded.Tag
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil.compose.AsyncImage
import coil.request.ImageRequest
import gg.rooftop.Rooftop.BuildConfig
import gg.rooftop.Rooftop.core.model.Category
import gg.rooftop.Rooftop.core.model.Channel
import gg.rooftop.Rooftop.core.model.ChannelRead
import gg.rooftop.Rooftop.core.model.MediaUrls
import gg.rooftop.Rooftop.core.model.Member
import gg.rooftop.Rooftop.core.model.ServerChange
import gg.rooftop.Rooftop.core.model.SpaceEntry
import gg.rooftop.Rooftop.core.model.SpaceRailItem
import gg.rooftop.Rooftop.core.model.SpaceShows
import gg.rooftop.Rooftop.core.model.buildServerInviteUrl
import gg.rooftop.Rooftop.core.model.canShareInvite
import gg.rooftop.Rooftop.core.model.groupChannelsByCategories
import gg.rooftop.Rooftop.core.model.isCustomSpaceSlug
import gg.rooftop.Rooftop.core.model.leadsThere
import gg.rooftop.Rooftop.core.model.mayBeLeft
import gg.rooftop.Rooftop.ui.isSpaceMuted
import gg.rooftop.Rooftop.core.model.serverRights
import gg.rooftop.Rooftop.core.net.KeptSpaceLayout
import gg.rooftop.Rooftop.ui.PersonTarget
import gg.rooftop.Rooftop.ui.RooftopUiState
import gg.rooftop.Rooftop.ui.SELF_HOST_ASKS
import gg.rooftop.Rooftop.ui.doorWords
import gg.rooftop.Rooftop.ui.components.AvatarView
import gg.rooftop.Rooftop.ui.components.DialogButton
import gg.rooftop.Rooftop.ui.components.RoomPicture
import gg.rooftop.Rooftop.ui.components.connectionIsLost
import gg.rooftop.Rooftop.ui.i18n.UiStrings
import gg.rooftop.Rooftop.ui.i18n.addServerWordsFor
import gg.rooftop.Rooftop.ui.i18n.discoverWordsFor
import gg.rooftop.Rooftop.ui.i18n.roomWordsFor
import gg.rooftop.Rooftop.ui.i18n.selfHostWordsFor
import gg.rooftop.Rooftop.ui.i18n.smallWordsFor
import gg.rooftop.Rooftop.ui.theme.LocalRooftopPalette
import gg.rooftop.Rooftop.ui.theme.RooftopGlyph

internal const val SERVER_BANNER_HEIGHT_DP = 120

/**
 * Native 2-pane mobile Servers screen:
 * - Left vertical Server Rail (Hub + spaces + a server to add)
 * - Right Channel List with Collapsible Categories, Text & Voice channels, live voice members,
 *   Watch/Radio indicators, Server Invite sheet, and `+` create channel with category selection.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ServersScreen(
    onOpenPerson: (PersonTarget) -> Unit,
    ui: RooftopUiState,
    frontUrl: String,
    strings: UiStrings,
    spaceLayout: KeptSpaceLayout,
    onChangeRail: (List<SpaceRailItem>) -> Boolean,
    onToggleFolder: (String) -> Unit,
    onMarkSpacesRead: (List<String>) -> Unit,
    onSelectSpace: (String) -> Unit,
    onOpenChannel: (String) -> Unit,
    onJoinVoice: (Channel) -> Unit,
    onOpenDiscover: () -> Unit = {},
    onAddServer: () -> Unit,
    onChange: (ServerChange, (String?) -> Unit) -> Unit,
    onOpenSettings: () -> Unit = {},
    onOpenRoomSettings: (String) -> Unit = {},
    onCopyNotice: (String) -> Unit = {},
    onMarkAllRead: () -> Unit = {},
    onOpenFeedback: () -> Unit = {},
    onRemoveCustomServer: (String) -> Unit = {},
    onLeaveServer: (String, (String?) -> Unit) -> Unit = { _, _ -> },
    meIn: (String) -> Member? = { null },
    onOpenRules: () -> Unit = {},
) {
    val p = LocalRooftopPalette.current
    val roomWords = roomWordsFor(strings)
    val sp = ui.activeSpace
    var showMembers by remember(sp.slug, ui.meAccountId) { mutableStateOf(false) }
    val open = { id: String -> onOpenPerson(PersonTarget(memberId = id, base = sp.baseUrl)) }
    if (showMembers) ServerMembers(ui, strings, { showMembers = false; open(it) }) { showMembers = false }
    var showCreateChannel by remember { mutableStateOf(false) }
    var renamingCategory by remember { mutableStateOf<Category?>(null) }
    var showInviteSheet by remember { mutableStateOf(false) }
    var collapsedCategories by remember(sp.slug) { mutableStateOf(emptySet<String>()) }

    val spaces = remember(ui.spaces, ui.hubLeft, ui.savedCustomServers, ui.ownServersOnly) {
        val hosted = if (ui.ownServersOnly || ui.hubLeft || ui.spaces.any { it.slug == "hub" }) ui.spaces
        else listOf(SpaceEntry(slug = "hub", name = "Rooftop")) + ui.spaces
        val existing = hosted.mapTo(HashSet()) { it.slug.lowercase() }
        val customEntries = ui.savedCustomServers
            .filterNot { it.slug.lowercase() in existing }
            .map { SpaceEntry(slug = it.slug, name = it.name, kind = "mine", added = it.addedAtMs, access = "private", icon = it.icon, customUrl = it.url) }
        hosted + customEntries
    }

    var leaving by remember { mutableStateOf<SpaceEntry?>(null) }
    leaving?.let { entry ->
        LeaveServerDialog(entry, remember(entry.slug) { meIn(entry.slug)?.leadsThere() == true }, strings, onLeaveServer) { leaving = null }
    }

    // It goes up with the rooms: the header alone stays.
    fun LazyListScope.card() {
        item(key = "server-card") { ServerCardBody(sp, strings, onMembers = { showMembers = true }, onRules = onOpenRules) }
    }

    @Composable
    fun ChannelRow(ch: Channel) {
        if (ch.kind == "voice") {
            VoiceChannelRow(
                ch = ch,
                onMember = open,
                seated = sp.members.filter { it.voice?.channel == ch.id },
                baseUrl = sp.baseUrl,
                onJoinVoice = { onJoinVoice(ch) },
                settingsLabel = roomWords.title,
                onSettings = { onOpenRoomSettings(ch.id) },
            )
        } else {
            val chMuted = isSpaceMuted(sp.slug, ui.roomNotifyPrefs) || ui.roomNotifyPrefs[ch.id] == "muted"
            TextChannelRow(
                ch = ch,
                read = if (chMuted) null else sp.reads[ch.id],
                baseUrl = sp.baseUrl,
                onOpen = { onOpenChannel(ch.id) },
                settingsLabel = roomWords.title,
                onSettings = { onOpenRoomSettings(ch.id) },
            )
        }
    }

    Row(modifier = Modifier.fillMaxSize().background(p.s0)) {
        // Left Server Rail
        ServerRail(
            spaces = spaces,
            layout = spaceLayout,
            selectedSlug = sp.slug,
            frontUrl = frontUrl,
            strings = strings,
            showsOf = { entry ->
                val here = entry.slug.equals(sp.slug, ignoreCase = true)
                val muted = isSpaceMuted(entry.slug, ui.roomNotifyPrefs)
                SpaceShows(
                    name = entry.name,
                    // The server on screen and muted spaces show no badge of their own.
                    mentions = if (here || muted) 0 else entry.mentions,
                    unread = !here && !muted && entry.unread > 0,
                    mine = ui.voiceSpaceBaseUrl.isNotBlank() && ui.voiceSpaceBaseUrl == entry.baseUrl(frontUrl),
                    live = if (here && sp.connected) sp.members.count { it.voice?.channel != null }
                    else ui.catchupItems.filter { it.serverSlug == entry.slug }.sumOf { it.liveCount },
                )
            },
            onSelectSpace = onSelectSpace,
            onChange = onChangeRail,
            onToggleFolder = onToggleFolder,
            onMarkRead = onMarkSpacesRead,
            onRemoveCustomServer = onRemoveCustomServer,
            mayLeave = { it.mayBeLeft(meIn(it.slug)) },
            onLeave = { leaving = it },
            before = {
                // The directory and its servers are Rooftop's.
                if (ui.ownServersOnly) return@ServerRail
                item {
                    Box(
                        modifier = Modifier
                            .size(44.dp)
                            .clip(CircleShape)
                            .background(p.s2)
                            .clickable(onClick = onOpenDiscover),
                        contentAlignment = Alignment.Center,
                    ) {
                        Icon(
                            Icons.Rounded.Public,
                            contentDescription = "${discoverWordsFor(strings).discoverServers} (/list)",
                            tint = p.accentSoft,
                        )
                    }
                }
                item {
                    HorizontalDivider(modifier = Modifier.width(32.dp), color = p.hairlineStrong)
                }
            },
        ) {
            item {
                HorizontalDivider(modifier = Modifier.width(32.dp), color = p.hairlineStrong)
            }
            item {
                Box(
                    modifier = Modifier
                        .size(44.dp)
                        .clip(CircleShape)
                        .background(p.s2)
                        .clickable(onClick = onAddServer),
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(Icons.Rounded.Add, contentDescription = addServerWordsFor(strings).title, tint = p.green)
                }
            }
        }

        // Vertical divider
        Box(modifier = Modifier.width(1.dp).fillMaxHeight().background(p.hairline))

        if (sp.slug.isBlank() && ui.homeConnected) {
            NoServerShown(strings, onOpenDiscover, Modifier.weight(1f))
            return@Row
        }

        // Right Channel Panel
        Column(modifier = Modifier.weight(1f).fillMaxHeight()) {
            val bannerUrl = remember(sp.baseUrl, sp.info.banner) {
                MediaUrls.fileUrl(sp.baseUrl, isHome = false, fileId = sp.info.banner?.trim())
            }
            if (bannerUrl != null) {
                val context = LocalContext.current
                AsyncImage(
                    model = ImageRequest.Builder(context)
                        .data(bannerUrl)
                        .crossfade(true)
                        .build(),
                    contentDescription = null,
                    contentScale = ContentScale.Crop,
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(SERVER_BANNER_HEIGHT_DP.dp)
                        .background(p.s1),
                )
            }
            // Space header
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(p.s0)
                    .padding(horizontal = 16.dp, vertical = 14.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                ServerCardLogo(sp, 24.dp)
                Spacer(Modifier.width(8.dp))
                Column(modifier = Modifier.weight(1f).clickable(enabled = sp.connected, onClickLabel = strings.members) { showMembers = true }) {
                    Text(
                        text = sp.info.name.ifBlank { sp.slug.ifBlank { "Rooftop" } },
                        color = p.t1,
                        fontWeight = FontWeight.Bold,
                        fontSize = 17.sp,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    // Its numbers are on its card.
                    if (sp.refused == null && connectionIsLost(sp.baseUrl, sp.connected, ui.isNetworkAvailable)) Text(
                        text = if (ui.isNetworkAvailable) strings.connecting else strings.offline,
                        color = p.amber,
                        fontSize = 12.sp,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                if (sp.reads.values.any { it.unread > 0 || it.tagged > 0 }) {
                    IconButton(onClick = onMarkAllRead) {
                        Icon(Icons.Rounded.DoneAll, contentDescription = strings.markAsRead, tint = p.accentSoft)
                    }
                }
                if (serverRights(sp.caps, sp.info, sp.slug, isOwner = sp.members.any { it.id == sp.meMemberId && it.admin }).any) {
                    IconButton(onClick = onOpenSettings) {
                        Icon(Icons.Rounded.Settings, contentDescription = strings.serverSettings, tint = p.t2)
                    }
                }
                if (sp.connected && sp.slug.isNotBlank() && canShareInvite(sp.info.access, sp.inviteCode, sp.caps?.createInvite == true)) {
                    IconButton(onClick = { showInviteSheet = true }) {
                        Icon(Icons.Rounded.PersonAdd, contentDescription = strings.parity.invite, tint = p.accentSoft)
                    }
                }
                if (sp.caps?.manageChannels == true) {
                    IconButton(onClick = { showCreateChannel = true }) {
                        Icon(Icons.Rounded.Add, contentDescription = smallWordsFor(strings).newRoom, tint = p.t2)
                    }
                }
                val here = spaces.firstOrNull { it.slug.equals(sp.slug, ignoreCase = true) }?.takeIf { it.mayBeLeft(meIn(it.slug)) }
                FeedbackMenu(strings, onOpenFeedback) { close ->
                    if (here != null) {
                        HorizontalDivider(color = p.hairlineStrong)
                        LeaveServerRow(strings) { close(); leaving = here }
                    }
                }
            }
            HorizontalDivider(color = p.hairline)

            if (!sp.connected && sp.refused != null) {
                TurnedAway(sp.refused, isCustomSpaceSlug(sp.slug), strings) { onSelectSpace(sp.slug) }
            } else if (!sp.connected && sp.channels.isEmpty()) {
                if (ui.isNetworkAvailable) {
                    Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                        CircularProgressIndicator(color = p.accent, modifier = Modifier.size(28.dp), strokeWidth = 2.5.dp)
                    }
                } else {
                    Column(
                        modifier = Modifier.fillMaxSize().padding(24.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.Center,
                    ) {
                        Text(strings.offlineTitle, color = p.t2, fontWeight = FontWeight.SemiBold, fontSize = 15.sp)
                        Spacer(Modifier.height(4.dp))
                        Text(strings.offlineSubtitle, color = p.t3, fontSize = 13.sp)
                    }
                }
            } else if (sp.categories.isNotEmpty()) {
                val channelListState = key(sp.slug) { rememberLazyListState() }
                val sections = remember(sp.channels, sp.categories) {
                    groupChannelsByCategories(sp.channels, sp.categories)
                }
                LazyColumn(
                    state = channelListState,
                    modifier = Modifier.fillMaxSize(),
                    contentPadding = PaddingValues(horizontal = 10.dp, vertical = 12.dp),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    card()
                    sections.forEachIndexed { secIdx, section ->
                        val catKey = section.categoryId ?: "__uncategorized__"
                        val isCollapsed = section.categoryId != null && catKey in collapsedCategories
                        val sectionUnread = section.channels.any { (sp.reads[it.id]?.unread ?: 0) > 0 }
                        val sectionMentions = section.channels.sumOf { sp.reads[it.id]?.tagged ?: 0 }

                        if (section.title != null) {
                            item(key = "cat-$catKey") {
                                if (secIdx > 0) Spacer(Modifier.height(10.dp))
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .clip(RoundedCornerShape(8.dp))
                                        .clickable {
                                            collapsedCategories = if (isCollapsed) {
                                                collapsedCategories - catKey
                                            } else {
                                                collapsedCategories + catKey
                                            }
                                        }
                                        .padding(horizontal = 6.dp, vertical = 6.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Icon(
                                        imageVector = if (isCollapsed) Icons.AutoMirrored.Rounded.KeyboardArrowRight else Icons.Rounded.KeyboardArrowDown,
                                        contentDescription = null,
                                        tint = p.t3,
                                        modifier = Modifier.size(16.dp),
                                    )
                                    Spacer(Modifier.width(4.dp))
                                    Text(
                                        text = section.title.uppercase(),
                                        color = if (isCollapsed && sectionUnread) p.t1 else p.t3,
                                        fontSize = 11.sp,
                                        fontWeight = FontWeight.Bold,
                                        letterSpacing = 0.7.sp,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                        modifier = Modifier.weight(1f),
                                    )
                                    if (isCollapsed && sectionMentions > 0) {
                                        Box(
                                            modifier = Modifier
                                                .clip(CircleShape)
                                                .background(p.red)
                                                .padding(horizontal = 6.dp, vertical = 1.dp),
                                        ) {
                                            Text("@$sectionMentions", color = Color.White, fontSize = 10.sp, fontWeight = FontWeight.Bold)
                                        }
                                    } else if (isCollapsed && sectionUnread) {
                                        Box(modifier = Modifier.size(7.dp).clip(CircleShape).background(p.t1))
                                    }
                                    val catObj = section.categoryId?.let { cid -> sp.categories.firstOrNull { it.id == cid } }
                                    if (sp.caps?.manageChannels == true && catObj != null) {
                                        IconButton(
                                            onClick = { renamingCategory = catObj },
                                            modifier = Modifier.size(28.dp),
                                        ) {
                                            Icon(
                                                imageVector = Icons.Rounded.Edit,
                                                contentDescription = strings.renameCategory,
                                                tint = p.t3,
                                                modifier = Modifier.size(15.dp),
                                            )
                                        }
                                    }
                                }
                            }
                        } else if (sections.size > 1) {
                            item(key = "cat-$catKey") {
                                SectionTitle(strings.parity.uncategorized)
                            }
                        }

                        if (!isCollapsed) {
                            items(section.channels, key = { it.id }) { ch ->
                                ChannelRow(ch)
                            }
                        }
                    }
                }
            } else {
                val textChannels = sp.channels
                    .filter { it.kind == "text" && sp.channels.none { v -> v.textId == it.id } }
                    .sortedWith(compareBy<Channel> { it.position }.thenBy { it.name.lowercase() })
                val voiceChannels = sp.channels
                    .filter { it.kind == "voice" }
                    .sortedWith(compareBy<Channel> { it.position }.thenBy { it.name.lowercase() })
                val voiceFirst = voiceChannels.isNotEmpty() && textChannels.isNotEmpty() &&
                    voiceChannels.first().position < textChannels.first().position
                val channelListState = key(sp.slug) { rememberLazyListState() }

                LazyColumn(
                    state = channelListState,
                    modifier = Modifier.fillMaxSize(),
                    contentPadding = PaddingValues(horizontal = 10.dp, vertical = 12.dp),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    card()
                    val sectionOrder = if (voiceFirst) listOf("voice", "text") else listOf("text", "voice")
                    sectionOrder.forEachIndexed { secIdx, secKind ->
                        if (secKind == "text" && textChannels.isNotEmpty()) {
                            item(key = "sec-text") {
                                if (secIdx > 0) Spacer(Modifier.height(10.dp))
                                SectionTitle(strings.textChannels)
                            }
                            items(textChannels, key = { it.id }) { ch ->
                                ChannelRow(ch)
                            }
                        }

                        if (secKind == "voice" && voiceChannels.isNotEmpty()) {
                            item(key = "sec-voice") {
                                if (secIdx > 0) Spacer(Modifier.height(10.dp))
                                SectionTitle(strings.voiceChannels)
                            }
                            items(voiceChannels, key = { it.id }) { ch ->
                                ChannelRow(ch)
                            }
                        }
                    }
                }
            }
        }
    }

    if (sp.caps?.manageChannels == true && (showCreateChannel || renamingCategory != null)) {
        RoomSheet(sp.channels, sp.categories, renamingCategory, strings, onChange) {
            showCreateChannel = false
            renamingCategory = null
        }
    }

    if (showInviteSheet) {
        ServerInviteSheet(
            serverName = sp.info.name.ifBlank { sp.slug },
            inviteUrl = buildServerInviteUrl(
                BuildConfig.ROOFTOP_SITE_URL,
                sp.slug,
                sp.inviteCode,
                customBase = sp.baseUrl.takeIf { isCustomSpaceSlug(sp.slug) },
            ),
            strings = strings,
            onCopied = { onCopyNotice(strings.parity.inviteCopied) },
            onDismiss = { showInviteSheet = false },
        )
    }
}

/** The server that was on screen was left. */
/** The server said no: why, and the way to try again or to sign in to it. */
@Composable
private fun TurnedAway(reason: String, own: Boolean, strings: UiStrings, onAgain: () -> Unit) {
    Column(
        modifier = Modifier.fillMaxSize().padding(24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        Text(doorWords(reason, own, strings), color = LocalRooftopPalette.current.t2, fontSize = 15.sp, textAlign = TextAlign.Center)
        Spacer(Modifier.height(14.dp))
        DialogButton(if (own && reason in SELF_HOST_ASKS) selfHostWordsFor(strings).signIn else strings.retry, onClick = onAgain)
    }
}

@Composable
private fun NoServerShown(strings: UiStrings, onOpenDiscover: () -> Unit, modifier: Modifier) {
    Column(
        modifier = modifier.fillMaxHeight().padding(24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        DialogButton(discoverWordsFor(strings).discoverServers, onClick = onOpenDiscover)
    }
}

@Composable
private fun SectionTitle(text: String) {
    Text(
        text = text.uppercase(),
        color = LocalRooftopPalette.current.t3,
        fontSize = 11.sp,
        fontWeight = FontWeight.Bold,
        letterSpacing = 0.7.sp,
        modifier = Modifier.padding(horizontal = 8.dp, vertical = 6.dp),
    )
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun TextChannelRow(
    ch: Channel,
    read: ChannelRead?,
    baseUrl: String,
    onOpen: () -> Unit,
    settingsLabel: String,
    onSettings: () -> Unit,
) {
    val p = LocalRooftopPalette.current
    val unread = (read?.unread ?: 0) > 0
    val tagged = read?.tagged ?: 0
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(10.dp))
            .combinedClickable(onLongClickLabel = settingsLabel, onLongClick = onSettings, onClick = onOpen)
            .padding(horizontal = 10.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(
            imageVector = if (ch.closed || ch.encrypted) Icons.Rounded.Lock else Icons.Rounded.Tag,
            contentDescription = null,
            tint = if (unread) p.t1 else p.t3,
            modifier = Modifier.size(18.dp),
        )
        Spacer(Modifier.width(10.dp))
        ch.image?.let {
            RoomPicture(MediaUrls.fileUrl(baseUrl, false, it), size = RooftopGlyph.channelIcon)
            Spacer(Modifier.width(5.dp))
        }
        Text(
            text = ch.name,
            color = if (unread) p.t1 else p.t2,
            fontWeight = if (unread) FontWeight.Bold else FontWeight.Medium,
            fontSize = 15.sp,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
        )
        if (tagged > 0) {
            Box(
                modifier = Modifier
                    .clip(CircleShape)
                    .background(p.red)
                    .padding(horizontal = 6.dp, vertical = 1.dp),
            ) {
                Text("@$tagged", color = Color.White, fontSize = 11.sp, fontWeight = FontWeight.Bold)
            }
        } else if (unread) {
            Box(modifier = Modifier.size(7.dp).clip(CircleShape).background(p.t1))
        }
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun VoiceChannelRow(
    onMember: (String) -> Unit,
    ch: Channel,
    seated: List<Member>,
    baseUrl: String,
    onJoinVoice: () -> Unit,
    settingsLabel: String,
    onSettings: () -> Unit,
) {
    val p = LocalRooftopPalette.current
    val hasWatch = !ch.watch?.videoId.isNullOrBlank()
    val hasRadio = !ch.radio?.url.isNullOrBlank()
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .background(if (seated.isNotEmpty() || hasWatch || hasRadio) p.s1 else Color.Transparent)
            .combinedClickable(onLongClickLabel = settingsLabel, onLongClick = onSettings, onClick = onJoinVoice)
            .padding(horizontal = 10.dp, vertical = 10.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Icon(
                Icons.AutoMirrored.Rounded.VolumeUp,
                contentDescription = null,
                tint = if (seated.isNotEmpty()) p.green else p.t3,
                modifier = Modifier.size(18.dp),
            )
            Spacer(Modifier.width(10.dp))
            ch.image?.let {
                RoomPicture(MediaUrls.fileUrl(baseUrl, false, it), size = RooftopGlyph.channelIcon)
                Spacer(Modifier.width(5.dp))
            }
            Text(
                text = ch.name,
                color = p.t1,
                fontWeight = FontWeight.Medium,
                fontSize = 15.sp,
                modifier = Modifier.weight(1f),
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            if (hasWatch) {
                Icon(
                    Icons.Rounded.SmartDisplay,
                    contentDescription = "Watch",
                    tint = p.accentSoft,
                    modifier = Modifier.padding(end = 4.dp).size(16.dp),
                )
            }
            if (hasRadio) {
                Icon(
                    Icons.Rounded.Radio,
                    contentDescription = "Radio",
                    tint = p.amber,
                    modifier = Modifier.padding(end = 4.dp).size(16.dp),
                )
            }
        }
        if (seated.isNotEmpty()) {
            Spacer(Modifier.height(6.dp))
            seated.forEach { m ->
                VoiceSeatedMemberRow(member = m, baseUrl = baseUrl) { onMember(m.id) }
            }
        }
    }
}

@Composable
internal fun VoiceSeatedMemberRow(member: Member, baseUrl: String, onClick: () -> Unit) {
    val p = LocalRooftopPalette.current
    Row(
        modifier = Modifier.clickable(onClick = onClick).padding(start = 26.dp, top = 6.dp, bottom = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        AvatarView(
            name = member.name,
            imageUrl = MediaUrls.fileUrl(baseUrl, false, member.avatar),
            size = 24.dp,
        )
        Spacer(Modifier.width(8.dp))
        Text(member.name, color = p.t2, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
        if (member.voice?.screen == true) {
            Spacer(Modifier.width(6.dp))
            Box(
                modifier = Modifier
                    .clip(RoundedCornerShape(4.dp))
                    .background(p.red)
                    .padding(horizontal = 5.dp, vertical = 1.dp),
            ) {
                Text("LIVE", color = Color.White, fontSize = 9.sp, fontWeight = FontWeight.Black)
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun ServerInviteSheet(
    serverName: String,
    inviteUrl: String,
    strings: UiStrings,
    onCopied: () -> Unit,
    onDismiss: () -> Unit,
) {
    val p = LocalRooftopPalette.current
    val ctx = LocalContext.current
    ModalBottomSheet(onDismissRequest = onDismiss, containerColor = p.s1) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .windowInsetsPadding(WindowInsets.navigationBars)
                .padding(horizontal = 16.dp, vertical = 12.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text("${strings.parity.invite} · $serverName", color = p.t1, fontWeight = FontWeight.Bold, fontSize = 18.sp)
            Text(strings.parity.inviteLink, color = p.t3, fontSize = 12.sp)
            Surface(
                color = p.s2,
                shape = RoundedCornerShape(12.dp),
                modifier = Modifier
                    .fillMaxWidth()
                    .border(1.dp, p.hairlineStrong, RoundedCornerShape(12.dp)),
            ) {
                Text(
                    text = inviteUrl,
                    color = p.accentSoft,
                    fontFamily = FontFamily.Monospace,
                    fontSize = 13.sp,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.padding(12.dp),
                )
            }
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                Button(
                    onClick = {
                        val cm = ctx.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
                        cm?.setPrimaryClip(ClipData.newPlainText("Rooftop Invite", inviteUrl))
                        onCopied()
                        onDismiss()
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = p.accent, contentColor = p.accentInk),
                    modifier = Modifier.weight(1f),
                ) {
                    Icon(Icons.Rounded.ContentCopy, contentDescription = null, modifier = Modifier.size(16.dp))
                    Spacer(Modifier.width(6.dp))
                    Text(strings.parity.copyLink, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
                OutlinedButton(
                    onClick = {
                        val send = Intent(Intent.ACTION_SEND).apply {
                            type = "text/plain"
                            putExtra(Intent.EXTRA_TEXT, inviteUrl)
                        }
                        runCatching { ctx.startActivity(Intent.createChooser(send, strings.parity.shareLink)) }
                        onDismiss()
                    },
                    modifier = Modifier.weight(1f),
                ) {
                    Icon(Icons.Rounded.Share, contentDescription = null, tint = p.t1, modifier = Modifier.size(16.dp))
                    Spacer(Modifier.width(6.dp))
                    Text(strings.parity.shareLink, color = p.t1, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
            Spacer(Modifier.height(8.dp))
        }
    }
}
