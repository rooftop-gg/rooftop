package gg.rooftop.Rooftop.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.ExperimentalFoundationApi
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
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Bolt
import androidx.compose.material.icons.rounded.GraphicEq
import androidx.compose.material.icons.rounded.FilterList
import androidx.compose.material.icons.rounded.Language
import androidx.compose.material.icons.rounded.Tag
import androidx.compose.material.icons.rounded.VisibilityOff
import androidx.compose.material.icons.automirrored.rounded.VolumeUp
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil.compose.AsyncImage
import gg.rooftop.Rooftop.R
import gg.rooftop.Rooftop.core.model.CatchupChannelItem
import gg.rooftop.Rooftop.core.model.HomeChat
import gg.rooftop.Rooftop.core.model.MediaUrls
import gg.rooftop.Rooftop.core.model.Person
import gg.rooftop.Rooftop.core.model.activeHiddenCatchupServerCount
import gg.rooftop.Rooftop.core.model.catchupServerFilters
import gg.rooftop.Rooftop.core.model.heroRoom
import gg.rooftop.Rooftop.core.model.homeFeed
import gg.rooftop.Rooftop.core.model.hookFace
import gg.rooftop.Rooftop.core.model.liveRooms
import gg.rooftop.Rooftop.core.model.picture
import gg.rooftop.Rooftop.ui.RooftopUiState
import gg.rooftop.Rooftop.ui.components.AvatarView
import gg.rooftop.Rooftop.ui.components.RooftopBrandMark
import gg.rooftop.Rooftop.ui.components.formatWhen
import gg.rooftop.Rooftop.ui.i18n.CatchupWords
import gg.rooftop.Rooftop.ui.i18n.UiStrings
import gg.rooftop.Rooftop.ui.i18n.catchupWordsFor
import gg.rooftop.Rooftop.ui.theme.LocalRooftopPalette
import gg.rooftop.Rooftop.ui.viewer.ViewerAlbum
import gg.rooftop.Rooftop.ui.viewer.ViewerItem
import gg.rooftop.Rooftop.ui.i18n.filled
import gg.rooftop.Rooftop.ui.i18n.homeWordsFor
import kotlinx.coroutines.delay

/**
 * Clean, well-structured native Rooftop Home screen (Desktop & iOS parity):
 * 1. One's friends (FriendsRail): in voice (1-tap join), online and offline (1-tap DM), « Invite »
 * 2. The live room of one's friends, else a friend to call and a room to open (HomeHero); the other live voice rooms across spaces (1-tap Join)
 * 3. Catch-up: server & unread filters, unread private conversations, and rich channel rows with icons & media previews
 */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalFoundationApi::class)
@Composable
fun HomeScreen(
    ui: RooftopUiState,
    frontUrl: String,
    strings: UiStrings,
    onRefresh: () -> Unit,
    onSelectServer: (String?) -> Unit,
    onToggleHiddenServer: (String) -> Unit = {},
    onResetHiddenServers: () -> Unit = {},
    onOpenDm: (String) -> Unit,
    onJoinFriend: (Person) -> Unit,
    onOpenCatchup: (CatchupChannelItem) -> Unit,
    onOpenMedia: (ViewerAlbum) -> Unit,
    onJoinVoiceCatchup: (CatchupChannelItem) -> Unit,
    onReturnVoice: () -> Unit,
    onOpenFeedback: () -> Unit,
    onFriendsMoved: (serverSlug: String?) -> Unit,
    /** The server and the room one talks in. */
    voiceAt: Pair<String, String>?,
    baseOf: (slug: String) -> String,
    starts: HomeStarts,
) {
    val p = LocalRooftopPalette.current
    val cw = remember(strings) { catchupWordsFor(strings) }
    val feed = remember(ui.friends, ui.groups, ui.catchupItems, ui.meAccountId) {
        homeFeed(ui.friends, ui.groups, ui.catchupItems, ui.meAccountId)
    }
    val servers = remember(ui.catchupServers, ui.catchupItems) {
        catchupServerFilters(ui.catchupServers, ui.catchupItems)
    }
    var serverFilter by rememberSaveable { mutableStateOf<String?>(null) }
    var unreadOnly by rememberSaveable { mutableStateOf(false) }
    var showServerFilterSheet by rememberSaveable { mutableStateOf(false) }
    val haptic = LocalHapticFeedback.current
    val hiddenServers = ui.homeCatchupHiddenServers
    val activeHiddenCount = remember(servers, hiddenServers) {
        activeHiddenCatchupServerCount(servers, hiddenServers)
    }
    val activeSlug = serverFilter?.takeIf { slug -> servers.any { it.slug == slug } }
    val visibleRooms = remember(feed, activeSlug, unreadOnly, hiddenServers) {
        feed.filteredRooms(activeSlug, unreadOnly, hiddenServers)
    }
    val showChats = activeSlug == null
    val hasAnyVisible = (showChats && feed.chats.isNotEmpty()) || visibleRooms.isNotEmpty()
    val sp = ui.activeSpace
    val hero = remember(sp.slug, sp.connected, sp.info, sp.channels, sp.members, ui.catchupItems, ui.friends, voiceAt) {
        heroRoom(liveRooms(sp.slug, sp.info.takeIf { sp.connected }, sp.channels, sp.members, ui.catchupItems, ui.friends, baseOf, { verifiedHandle(sp.baseUrl, it) }) { slug, room -> voiceAt == baseOf(slug) to room })
    }
    /** The server where one may make a room. */
    val making = sp.takeIf { it.connected && it.caps?.manageChannels == true }
    /**
     * The server a room is being named on. The window is the page's own, not the card's: a room coming alive or a connection
     * that drops never takes away what is typed.
     */
    var namingOn by rememberSaveable { mutableStateOf<String?>(null) }
    val onName = { namingOn = sp.slug }
    LaunchedEffect(sp.slug) { if (namingOn != sp.slug) namingOn = null }
    if (namingOn != null && namingOn == sp.slug) RoomSheet(sp.channels, sp.categories, null, strings, starts.launch, "voice") { namingOn = null }
    val whereabouts = remember(ui.friends) { ui.friends.mapNotNull { it.where?.roomId }.sorted() }
    var known by remember { mutableStateOf(whereabouts) }
    LaunchedEffect(whereabouts) {
        if (known == whereabouts) return@LaunchedEffect
        // Several move together: they are asked once.
        delay(1_000L)
        known = whereabouts
        onFriendsMoved(activeSlug)
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(p.s0)
    ) {
        // Header bar
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 14.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            RooftopBrandMark(size = 32.dp)
            Spacer(Modifier.width(10.dp))
            Column(modifier = Modifier.weight(1f)) {
                Text("Rooftop", color = p.t1, fontWeight = FontWeight.Bold, fontSize = 18.sp)
                Text(
                    text = if (ui.homeConnected) "${feed.voice.size + feed.online.size} ${strings.online.lowercase()}"
                    else if (ui.isNetworkAvailable) strings.connecting else strings.offline,
                    color = if (ui.homeConnected) p.green else p.amber,
                    fontSize = 12.sp,
                )
            }
            FeedbackMenu(strings, onOpenFeedback)
        }

        PullToRefreshBox(isRefreshing = ui.homePulled, onRefresh = onRefresh, modifier = Modifier.fillMaxSize()) {
            LazyColumn(
                modifier = Modifier.fillMaxSize(),
                contentPadding = PaddingValues(bottom = 24.dp),
                verticalArrangement = Arrangement.spacedBy(14.dp),
            ) {
                item(key = "friends-rail") {
                    FriendsRail(feed, frontUrl, ui.account.name.orEmpty(), ui.homeConnected, strings, onOpenDm = onOpenDm, onJoin = onJoinFriend)
                }

                when {
                    hero != null -> {
                        item(key = "hero") {
                            LiveHero(hero, baseOf(hero.item.serverSlug), strings, onOpen = { onOpenCatchup(hero.item) }, onJoin = { onJoinVoiceCatchup(hero.item) })
                        }
                        if (making != null && voiceAt == null && feed.online.isNotEmpty()) item(key = "free") { FreeFriendsBar(feed.online, strings, starts) }
                    }
                    ui.friends.none { !it.official } -> if (ui.homeConnected) item(key = "nobody") { NoFriendHero(making, strings, starts, onName) }
                    making != null || feed.online.isNotEmpty() -> item(key = "launch") {
                        LaunchHero(feed.online, making, frontUrl, strings, starts, onName)
                    }
                }

                // Section 2: Live Voice Rooms
                val live = feed.live.filter { it.serverSlug != hero?.item?.serverSlug || it.channelId != hero.item.channelId }
                if (live.isNotEmpty()) {
                    item(key = "live-header") {
                        SectionHeader(title = strings.liveVoiceRooms, count = live.size)
                    }
                    items(live, key = { "live:${it.serverSlug}:${it.channelId}" }) { room ->
                        val inThisVoice = voiceAt == baseOf(room.serverSlug) to room.channelId
                        LiveVoiceRoomCard(
                            item = room,
                            actionLabel = if (inThisVoice) cw.returnLabel else strings.join,
                            strings = strings,
                            onJoin = { if (inThisVoice) onReturnVoice() else onJoinVoiceCatchup(room) },
                        )
                    }
                }

                // Section 3: Recent Activity / Catch-up (Desktop parity)
                item(key = "catchup-header") {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 16.dp, vertical = 4.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = strings.catchUp.uppercase(),
                            color = p.t3,
                            fontSize = 11.sp,
                            fontWeight = FontWeight.Bold,
                            letterSpacing = 0.8.sp,
                        )
                        val headerMissed = feed.missedCount(activeSlug, hiddenServers)
                        if (headerMissed > 0) {
                            Spacer(Modifier.width(6.dp))
                            Box(
                                modifier = Modifier
                                    .clip(CircleShape)
                                    .background(p.s2)
                                    .padding(horizontal = 7.dp, vertical = 1.dp),
                            ) {
                                Text("$headerMissed", color = p.t2, fontSize = 11.sp, lineHeight = 14.sp, fontWeight = FontWeight.SemiBold)
                            }
                        }
                        Spacer(Modifier.weight(1f))
                        if (servers.size >= 2 || activeHiddenCount > 0) {
                            Surface(
                                color = if (activeHiddenCount > 0) p.accent.copy(alpha = 0.22f) else p.s1,
                                shape = CircleShape,
                                modifier = Modifier
                                    .border(1.dp, if (activeHiddenCount > 0) p.accent.copy(alpha = 0.65f) else p.hairline, CircleShape)
                                    .clip(CircleShape)
                                    .clickable { showServerFilterSheet = true },
                            ) {
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
                                ) {
                                    Icon(
                                        imageVector = if (activeHiddenCount > 0) Icons.Rounded.VisibilityOff else Icons.Rounded.FilterList,
                                        contentDescription = null,
                                        tint = if (activeHiddenCount > 0) p.t1 else p.t3,
                                        modifier = Modifier.size(13.dp),
                                    )
                                    Spacer(Modifier.width(4.dp))
                                    Text(
                                        text = if (activeHiddenCount > 0) cw.formatHidden(activeHiddenCount) else cw.filter,
                                        color = if (activeHiddenCount > 0) p.t1 else p.t3,
                                        fontSize = 12.sp,
                                        fontWeight = if (activeHiddenCount > 0) FontWeight.Bold else FontWeight.Medium,
                                    )
                                }
                            }
                            Spacer(Modifier.width(6.dp))
                        }
                        if (feed.rooms.isNotEmpty() || unreadOnly) {
                            Surface(
                                color = if (unreadOnly) p.accent.copy(alpha = 0.22f) else p.s1,
                                shape = CircleShape,
                                modifier = Modifier
                                    .border(1.dp, if (unreadOnly) p.accent.copy(alpha = 0.65f) else p.hairline, CircleShape)
                                    .clip(CircleShape)
                                    .clickable { unreadOnly = !unreadOnly },
                            ) {
                                Text(
                                    text = cw.unread,
                                    color = if (unreadOnly) p.t1 else p.t3,
                                    fontSize = 12.sp,
                                    fontWeight = if (unreadOnly) FontWeight.Bold else FontWeight.Medium,
                                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
                                )
                            }
                        }
                    }
                }

                if (servers.size >= 2) {
                    item(key = "server-filters") {
                        LazyRow(
                            contentPadding = PaddingValues(horizontal = 16.dp),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            item(key = "srv-all") {
                                ServerFilterPill(
                                    title = cw.all,
                                    selected = activeSlug == null,
                                    iconUrl = null,
                                    isHub = false,
                                    showGlobe = true,
                                    dotColor = null,
                                    onClick = {
                                        serverFilter = null
                                        onSelectServer(null)
                                    },
                                )
                            }
                            items(servers, key = { "srv:${it.slug}" }) { srv ->
                                val base = baseOf(srv.slug)
                                val iconUrl = MediaUrls.fileUrl(base, false, srv.icon)
                                val dot = when {
                                    srv.mentions > 0 -> p.red
                                    srv.unread > 0 -> p.accent
                                    srv.liveCount > 0 -> p.green
                                    else -> null
                                }
                                val isHidden = srv.slug.lowercase() in hiddenServers
                                ServerFilterPill(
                                    title = srv.name.ifBlank { srv.slug },
                                    selected = activeSlug == srv.slug,
                                    iconUrl = iconUrl,
                                    isHub = srv.slug == "hub",
                                    showGlobe = false,
                                    dotColor = dot,
                                    excludedFromAll = isHidden && activeSlug != srv.slug,
                                    onClick = {
                                        val nextSlug = if (activeSlug == srv.slug) null else srv.slug
                                        serverFilter = nextSlug
                                        onSelectServer(nextSlug)
                                    },
                                    onLongClick = {
                                        haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                                        onToggleHiddenServer(srv.slug)
                                    },
                                )
                            }
                        }
                    }
                }

                if (!hasAnyVisible) {
                    item(key = "catchup-empty") {
                        if (ui.catchupError && feed.rooms.isEmpty()) {
                            ActionHintCard(text = cw.loadFailed, actionLabel = strings.retry, onAction = onRefresh)
                        } else if (!ui.catchupLoadedOnce && feed.rooms.isEmpty()) {
                            EmptyHintCard(cw.loading)
                        } else if (unreadOnly || activeSlug != null) {
                            ActionHintCard(
                                text = if (unreadOnly) strings.allCaughtUp else cw.noServerActivity,
                                actionLabel = cw.showAll,
                                onAction = {
                                    unreadOnly = false
                                    serverFilter = null
                                    onSelectServer(null)
                                },
                            )
                        } else if (activeHiddenCount > 0) {
                            ActionHintCard(
                                text = cw.someServersHiddenFromAll,
                                actionLabel = cw.showAllServers,
                                onAction = onResetHiddenServers,
                            )
                        } else {
                            EmptyHintCard(strings.allCaughtUp)
                        }
                    }
                } else {
                    if (showChats) {
                        items(feed.chats, key = { "chat:${it.id}" }) { chat ->
                            ChatCard(chat = chat, avatarUrl = MediaUrls.fileUrl(frontUrl, true, chat.avatar), onClick = { onOpenDm(chat.id) })
                        }
                    }
                    items(visibleRooms, key = { "feed:${it.serverSlug}:${it.channelId}" }) { item ->
                        CatchupCard(
                            item = item,
                            spaceBase = baseOf(item.serverSlug),
                            showServerBadge = activeSlug == null,
                            words = cw,
                            onClick = { onOpenCatchup(item) },
                            onOpenMedia = onOpenMedia,
                        )
                    }
                }
            }
        }

        if (showServerFilterSheet) {
            ModalBottomSheet(
                onDismissRequest = { showServerFilterSheet = false },
                containerColor = p.s1,
            ) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 20.dp)
                        .padding(bottom = 28.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = cw.serversShownInAll,
                            color = p.t1,
                            fontSize = 16.sp,
                            fontWeight = FontWeight.Bold,
                            modifier = Modifier.weight(1f),
                        )
                        if (activeHiddenCount > 0) {
                            TextButton(onClick = onResetHiddenServers) {
                                Text(cw.showAllServers, color = p.accentSoft, fontSize = 13.sp)
                            }
                        }
                    }
                    servers.forEach { srv ->
                        val isVisible = srv.slug.lowercase() !in hiddenServers
                        val base = baseOf(srv.slug)
                        val iconUrl = MediaUrls.fileUrl(base, false, srv.icon)
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(12.dp))
                                .clickable { onToggleHiddenServer(srv.slug) }
                                .padding(horizontal = 8.dp, vertical = 6.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            if (!iconUrl.isNullOrBlank()) {
                                AsyncImage(
                                    model = iconUrl,
                                    contentDescription = null,
                                    contentScale = ContentScale.Crop,
                                    modifier = Modifier.size(28.dp).clip(CircleShape),
                                )
                            } else if (srv.slug == "hub") {
                                RooftopBrandMark(size = 28.dp)
                            } else {
                                Box(
                                    modifier = Modifier.size(28.dp).clip(CircleShape).background(p.s2),
                                    contentAlignment = Alignment.Center,
                                ) {
                                    Text(
                                        text = srv.name.ifBlank { srv.slug }.take(2).uppercase(),
                                        color = p.t1,
                                        fontSize = 11.sp,
                                        fontWeight = FontWeight.Bold,
                                    )
                                }
                            }
                            Spacer(Modifier.width(12.dp))
                            Text(
                                text = srv.name.ifBlank { srv.slug },
                                color = p.t1,
                                fontSize = 14.sp,
                                fontWeight = FontWeight.Medium,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.weight(1f),
                            )
                            Switch(
                                checked = isVisible,
                                onCheckedChange = { onToggleHiddenServer(srv.slug) },
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
internal fun SectionHeader(title: String, count: Int) {
    val p = LocalRooftopPalette.current
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            text = title.uppercase(),
            color = p.t3,
            fontSize = 11.sp,
            fontWeight = FontWeight.Bold,
            letterSpacing = 0.8.sp,
        )
        if (count > 0) {
            Spacer(Modifier.width(6.dp))
            Box(
                modifier = Modifier
                    .clip(RoundedCornerShape(99.dp))
                    .background(p.s2)
                    .padding(horizontal = 7.dp, vertical = 1.dp),
            ) {
                Text("$count", color = p.t2, fontSize = 11.sp, lineHeight = 14.sp, fontWeight = FontWeight.SemiBold)
            }
        }
    }
}

@Composable
private fun ActionHintCard(text: String, actionLabel: String, onAction: () -> Unit) {
    val p = LocalRooftopPalette.current
    Surface(
        color = p.s1,
        shape = RoundedCornerShape(14.dp),
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp)
            .border(1.dp, p.hairline, RoundedCornerShape(14.dp)),
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 14.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(text, color = p.t3, fontSize = 13.sp, modifier = Modifier.weight(1f))
            Spacer(Modifier.width(10.dp))
            Surface(
                color = p.s2,
                shape = CircleShape,
                modifier = Modifier
                    .border(1.dp, p.hairline, CircleShape)
                    .clip(CircleShape)
                    .clickable(onClick = onAction),
            ) {
                Text(
                    text = actionLabel,
                    color = p.t1,
                    fontSize = 12.sp,
                    fontWeight = FontWeight.SemiBold,
                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 5.dp),
                )
            }
        }
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun ServerFilterPill(
    title: String,
    selected: Boolean,
    iconUrl: String?,
    isHub: Boolean,
    showGlobe: Boolean,
    dotColor: Color?,
    excludedFromAll: Boolean = false,
    onClick: () -> Unit,
    onLongClick: (() -> Unit)? = null,
) {
    val p = LocalRooftopPalette.current
    Surface(
        color = if (selected) p.accent.copy(alpha = 0.22f) else p.s1,
        shape = CircleShape,
        modifier = Modifier
            .alpha(if (excludedFromAll) 0.55f else 1f)
            .border(1.dp, if (selected) p.accent.copy(alpha = 0.65f) else p.hairline, CircleShape)
            .clip(CircleShape)
            .combinedClickable(onClick = onClick, onLongClick = onLongClick),
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (!iconUrl.isNullOrBlank()) {
                AsyncImage(
                    model = iconUrl,
                    contentDescription = null,
                    contentScale = ContentScale.Crop,
                    modifier = Modifier.size(16.dp).clip(CircleShape),
                )
                Spacer(Modifier.width(6.dp))
            } else if (isHub) {
                RooftopBrandMark(size = 16.dp)
                Spacer(Modifier.width(6.dp))
            } else if (showGlobe) {
                Icon(Icons.Rounded.Language, contentDescription = null, tint = if (selected) p.accentSoft else p.t3, modifier = Modifier.size(14.dp))
                Spacer(Modifier.width(5.dp))
            }
            Text(
                text = title,
                color = if (selected) p.t1 else p.t2,
                fontSize = 12.sp,
                fontWeight = if (selected) FontWeight.Bold else FontWeight.SemiBold,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            if (excludedFromAll) {
                Spacer(Modifier.width(5.dp))
                Icon(Icons.Rounded.VisibilityOff, contentDescription = null, tint = p.t3, modifier = Modifier.size(12.dp))
            } else if (dotColor != null) {
                Spacer(Modifier.width(6.dp))
                Box(modifier = Modifier.size(6.dp).clip(CircleShape).background(dotColor))
            }
        }
    }
}

@Composable
private fun EmptyHintCard(text: String) {
    val p = LocalRooftopPalette.current
    Surface(
        color = p.s1,
        shape = RoundedCornerShape(14.dp),
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp)
            .border(1.dp, p.hairline, RoundedCornerShape(14.dp)),
    ) {
        Text(
            text = text,
            color = p.t3,
            fontSize = 13.sp,
            modifier = Modifier.padding(16.dp),
        )
    }
}

@Composable
private fun LiveVoiceRoomCard(
    item: CatchupChannelItem,
    actionLabel: String,
    strings: UiStrings,
    onJoin: () -> Unit,
) {
    val p = LocalRooftopPalette.current
    Surface(
        color = p.s1,
        shape = RoundedCornerShape(16.dp),
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp)
            .border(1.dp, p.green.copy(alpha = 0.3f), RoundedCornerShape(16.dp))
            .clickable(onClick = onJoin),
    ) {
        Row(
            modifier = Modifier.padding(14.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(
                modifier = Modifier
                    .size(40.dp)
                    .clip(CircleShape)
                    .background(p.green.copy(alpha = 0.16f)),
                contentAlignment = Alignment.Center,
            ) {
                Icon(Icons.Rounded.GraphicEq, contentDescription = null, tint = p.green)
            }
            Spacer(Modifier.width(12.dp))
            Column(modifier = Modifier.weight(1f)) {
                Text(item.channelName, color = p.t1, fontWeight = FontWeight.SemiBold, fontSize = 15.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                val who = item.liveMembers.joinToString(", ") { it.name }.ifBlank { homeWordsFor(strings).inVoice.filled(item.liveCount) }
                Text("${item.serverName} · $who", color = p.t2, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            JoinButton(actionLabel, onClick = onJoin)
        }
    }
}

@Composable
private fun ChatCard(chat: HomeChat, avatarUrl: String?, onClick: () -> Unit) {
    val p = LocalRooftopPalette.current
    Surface(
        color = p.s1,
        shape = RoundedCornerShape(14.dp),
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp)
            .border(1.dp, p.hairline, RoundedCornerShape(14.dp))
            .clickable(onClick = onClick),
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 14.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            AvatarView(name = chat.title, imageUrl = avatarUrl, size = 36.dp)
            Spacer(Modifier.width(12.dp))
            Text(
                text = chat.title,
                color = p.t1,
                fontWeight = FontWeight.Bold,
                fontSize = 14.sp,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            Spacer(Modifier.width(8.dp))
            Column(horizontalAlignment = Alignment.End) {
                if (chat.lastAt > 0L) Text(formatWhen(chat.lastAt), color = p.t3, fontSize = 11.sp)
                Spacer(Modifier.height(4.dp))
                CountBadge("${chat.unread}", p.red)
            }
        }
    }
}

@Composable
internal fun CountBadge(text: String, color: Color, modifier: Modifier = Modifier) {
    Box(
        modifier = modifier
            .clip(CircleShape)
            .background(color)
            .padding(horizontal = 6.dp, vertical = 2.dp),
    ) {
        Text(text, color = Color.White, fontSize = 11.sp, lineHeight = 14.sp, fontWeight = FontWeight.Bold)
    }
}

@Composable
private fun CatchupCard(
    item: CatchupChannelItem,
    spaceBase: String,
    showServerBadge: Boolean,
    words: CatchupWords,
    onClick: () -> Unit,
    onOpenMedia: (ViewerAlbum) -> Unit,
) {
    val p = LocalRooftopPalette.current
    val serverIconUrl = remember(spaceBase, item.serverIcon) { MediaUrls.fileUrl(spaceBase, false, item.serverIcon) }
    val authorAvatarUrl = remember(spaceBase, item.lastAuthorAvatar) { if (item.lastAuthorIsWebhook) item.hookFace(spaceBase) else MediaUrls.fileUrl(spaceBase, false, item.lastAuthorAvatar) }
    val mediaUrl = remember(spaceBase, item.lastMediaUrl) { item.picture(spaceBase) }
    val isUnread = item.unread > 0 || item.mentions > 0
    val mediaLabel = words.mediaLabel(item.lastMediaKind)

    Surface(
        color = p.s1,
        shape = RoundedCornerShape(14.dp),
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp)
            .border(1.dp, if (item.mentions > 0) p.accent.copy(alpha = 0.45f) else p.hairline, RoundedCornerShape(14.dp))
            .clickable(onClick = onClick),
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 14.dp, vertical = 12.dp),
            verticalAlignment = if (mediaUrl != null) Alignment.Top else Alignment.CenterVertically,
        ) {
            Box(modifier = Modifier.size(36.dp)) {
                Box(
                    modifier = Modifier
                        .size(36.dp)
                        .clip(RoundedCornerShape(10.dp))
                        .background(p.s2),
                    contentAlignment = Alignment.Center,
                ) {
                    if (!serverIconUrl.isNullOrBlank()) {
                        AsyncImage(
                            model = serverIconUrl,
                            contentDescription = null,
                            contentScale = ContentScale.Crop,
                            modifier = Modifier.fillMaxSize(),
                        )
                    } else if (item.serverSlug == "hub") {
                        RooftopBrandMark(size = 36.dp)
                    } else {
                        val letters = item.serverName.trim().take(2).uppercase().ifEmpty { "R" }
                        Text(letters, color = p.t1, fontSize = 13.sp, fontWeight = FontWeight.Bold)
                    }
                }
                if (item.liveCount > 0) {
                    Box(
                        modifier = Modifier
                            .align(Alignment.BottomEnd)
                            .size(10.dp)
                            .clip(CircleShape)
                            .background(p.green)
                            .border(2.dp, p.s1, CircleShape),
                    )
                }
            }
            Spacer(Modifier.width(12.dp))
            Column(modifier = Modifier.weight(1f)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Icon(
                        imageVector = if (item.channelKind == "voice") Icons.AutoMirrored.Rounded.VolumeUp else Icons.Rounded.Tag,
                        contentDescription = null,
                        tint = if (item.liveCount > 0) p.green else if (isUnread) p.accentSoft else p.t3,
                        modifier = Modifier.size(13.dp),
                    )
                    Spacer(Modifier.width(4.dp))
                    Text(
                        text = item.channelName,
                        color = if (isUnread) p.t1 else p.t2,
                        fontWeight = if (isUnread) FontWeight.Bold else FontWeight.SemiBold,
                        fontSize = 14.sp,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f, fill = false),
                    )
                    if (showServerBadge && item.serverName.isNotBlank()) {
                        Spacer(Modifier.width(6.dp))
                        Box(
                            modifier = Modifier
                                .clip(RoundedCornerShape(6.dp))
                                .background(p.s2)
                                .padding(horizontal = 6.dp, vertical = 1.dp),
                        ) {
                            Text(item.serverName, color = p.t3, fontSize = 11.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                    }
                }
                val author = item.lastAuthor?.trim().orEmpty()
                val snippet = item.lastSnippet?.trim().orEmpty()
                if (author.isNotEmpty() || snippet.isNotEmpty() || mediaLabel != null) {
                    Spacer(Modifier.height(4.dp))
                    Row(verticalAlignment = Alignment.Top) {
                        if (author.isNotEmpty()) {
                            if (item.lastAuthorIsWebhook) {
                                Box(
                                    modifier = Modifier
                                        .size(16.dp)
                                        .clip(CircleShape)
                                        .background(p.accent.copy(alpha = 0.2f)),
                                    contentAlignment = Alignment.Center,
                                ) {
                                    if (!authorAvatarUrl.isNullOrBlank()) {
                                        AsyncImage(model = authorAvatarUrl, contentDescription = null, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
                                    } else {
                                        Icon(Icons.Rounded.Bolt, contentDescription = null, tint = p.accentSoft, modifier = Modifier.size(10.dp))
                                    }
                                }
                            } else {
                                AvatarView(name = author, imageUrl = authorAvatarUrl, size = 16.dp)
                            }
                            Spacer(Modifier.width(6.dp))
                        }
                        val extraAuthors = (item.unreadAuthors ?: 0).takeIf { it > 1 }?.let { " · ${words.formatMoreAuthors(it - 1)}" }.orEmpty()
                        val lineText = when {
                            author.isNotEmpty() && snippet.isNotEmpty() && mediaLabel != null -> "$author: [$mediaLabel] $snippet$extraAuthors"
                            author.isNotEmpty() && snippet.isNotEmpty() -> "$author: $snippet$extraAuthors"
                            author.isNotEmpty() && mediaLabel != null -> "$author · $mediaLabel$extraAuthors"
                            snippet.isNotEmpty() && mediaLabel != null -> "[$mediaLabel] $snippet$extraAuthors"
                            snippet.isNotEmpty() -> "$snippet$extraAuthors"
                            mediaLabel != null -> "$mediaLabel$extraAuthors"
                            else -> "$author$extraAuthors"
                        }
                        Text(
                            text = lineText,
                            color = p.t2,
                            fontSize = 13.sp,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
                if (!mediaUrl.isNullOrBlank()) {
                    Spacer(Modifier.height(6.dp))
                    Box(
                        modifier = Modifier
                            .width(196.dp)
                            .height(110.dp)
                            .clip(RoundedCornerShape(10.dp))
                            .background(p.s2)
                            .border(1.dp, p.hairline, RoundedCornerShape(10.dp))
                            .clickable {
                                val rawId = item.lastMediaUrl ?: mediaUrl
                                val mime = if (item.lastMediaKind == "video") "video/mp4" else "image/jpeg"
                                onOpenMedia(
                                    ViewerAlbum(
                                        items = listOf(
                                            ViewerItem(
                                                id = rawId,
                                                name = if (item.lastMediaKind == "video") "video.mp4" else "image.jpg",
                                                type = mime,
                                                url = mediaUrl,
                                                named = false,
                                            ),
                                        ),
                                        start = 0,
                                    ),
                                )
                            },
                    ) {
                        AsyncImage(
                            model = mediaUrl,
                            contentDescription = null,
                            contentScale = ContentScale.Crop,
                            modifier = Modifier.fillMaxSize(),
                        )
                        val count = item.lastMediaCount ?: 0
                        if (count > 1) {
                            Box(
                                modifier = Modifier
                                    .align(Alignment.BottomEnd)
                                    .padding(6.dp)
                                    .clip(RoundedCornerShape(6.dp))
                                    .background(Color.Black.copy(alpha = 0.75f))
                                    .padding(horizontal = 6.dp, vertical = 2.dp),
                            ) {
                                Text("+${count - 1}", color = Color.White, fontSize = 11.sp, fontWeight = FontWeight.Bold)
                            }
                        }
                    }
                }
            }
            Spacer(Modifier.width(8.dp))
            Column(horizontalAlignment = Alignment.End) {
                if (item.lastAt > 0L) {
                    Text(formatWhen(item.lastAt), color = p.t3, fontSize = 11.sp)
                }
                if (item.mentions > 0 || item.unread > 0) {
                    Spacer(Modifier.height(4.dp))
                    if (item.mentions > 0) CountBadge("@${item.mentions}", p.red) else CountBadge("${item.unread}", p.accent)
                }
            }
        }
    }
}
