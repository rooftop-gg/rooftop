package gg.rooftop.Rooftop.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.GraphicEq
import androidx.compose.material.icons.rounded.MoreVert
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil.compose.AsyncImage
import gg.rooftop.Rooftop.core.model.DiscoverSort
import gg.rooftop.Rooftop.core.model.MediaUrls
import gg.rooftop.Rooftop.core.model.OFFICIAL_SLUG
import gg.rooftop.Rooftop.core.model.PublicPlace
import gg.rooftop.Rooftop.core.model.Member
import gg.rooftop.Rooftop.core.model.SpaceEntry
import gg.rooftop.Rooftop.core.model.discoverFilterAndSort
import gg.rooftop.Rooftop.core.model.leadsThere
import gg.rooftop.Rooftop.core.model.mayBeLeft
import gg.rooftop.Rooftop.core.model.serversOneIsIn
import gg.rooftop.Rooftop.ui.ListLoad
import gg.rooftop.Rooftop.ui.RooftopUiState
import gg.rooftop.Rooftop.ui.components.RooftopBrandMark
import gg.rooftop.Rooftop.ui.i18n.memberCount
import gg.rooftop.Rooftop.ui.i18n.UiStrings
import gg.rooftop.Rooftop.ui.i18n.addServerWordsFor
import gg.rooftop.Rooftop.ui.i18n.discoverWordsFor
import gg.rooftop.Rooftop.ui.i18n.soundboxWordsFor
import gg.rooftop.Rooftop.ui.theme.LocalRooftopPalette

/**
 * Full-screen public server directory (`/list`), opened from the Discover globe button in the server rail.
 */
@Composable
fun DiscoverServersScreen(
    ui: RooftopUiState,
    strings: UiStrings,
    onBack: () -> Unit,
    onLoadDiscover: (String) -> Unit,
    onOpenPublic: (String) -> Unit,
    onOpenAddServer: () -> Unit,
    onLeaveServer: (String, (String?) -> Unit) -> Unit = { _, _ -> },
    meIn: (String) -> Member? = { null },
) {
    val p = LocalRooftopPalette.current
    val addWords = addServerWordsFor(strings)
    val words = discoverWordsFor(strings)

    var query by rememberSaveable { mutableStateOf("") }
    var sort by rememberSaveable { mutableStateOf(DiscoverSort.ACTIVE) }
    var activeTag by rememberSaveable { mutableStateOf<String?>(null) }

    val asked = query.trim()
    LaunchedEffect(asked) { onLoadDiscover(asked) }

    val mine = remember(ui.spaces, ui.hubLeft) { serversOneIsIn(ui.spaces, ui.hubLeft) }
    var leaving by remember { mutableStateOf<SpaceEntry?>(null) }
    leaving?.let { entry ->
        LeaveServerDialog(entry, remember(entry.slug) { meIn(entry.slug)?.leadsThere() == true }, strings, onLeaveServer) { leaving = null }
    }
    val result = remember(ui.discoverPlaces, query, sort, activeTag) {
        discoverFilterAndSort(ui.discoverPlaces, query = query, sort = sort, tag = activeTag)
    }

    val summaryText = if (ui.discoverLoad == ListLoad.LOADING && ui.discoverPlaces.isEmpty()) {
        strings.loading
    } else {
        buildList {
            val srvWord = if (result.totalServers == 1) words.publicServer else words.publicServers
            add("${result.totalServers} $srvWord")
            if (result.totalOnline > 0) add("${result.totalOnline} ${strings.online.lowercase()}")
            if (result.totalVoice > 0) add("${result.totalVoice} ${words.inVoiceLower}")
        }.joinToString(" · ")
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(p.s0)
            .statusBarsPadding()
            .navigationBarsPadding()
            .imePadding(),
    ) {
        // Header with /list badge, Refresh and + Add Server
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 8.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            IconButton(onClick = onBack) {
                Icon(Icons.AutoMirrored.Rounded.ArrowBack, contentDescription = strings.back, tint = p.t1)
            }
            Column(modifier = Modifier.weight(1f)) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(
                        addWords.discover,
                        color = p.t1,
                        fontSize = 18.sp,
                        fontWeight = FontWeight.Bold,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                Text(
                    summaryText,
                    color = p.t3,
                    fontSize = 12.sp,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            IconButton(onClick = { onLoadDiscover(asked) }) {
                Icon(Icons.Rounded.Refresh, contentDescription = words.refresh, tint = p.t2)
            }
            IconButton(onClick = onOpenAddServer) {
                Icon(Icons.Rounded.Add, contentDescription = addWords.title, tint = p.accentSoft)
            }
        }
        HorizontalDivider(color = p.hairline)

        // Search input + Sort pills + Dynamic tag pills
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 12.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = 44.dp)
                    .clip(RoundedCornerShape(10.dp))
                    .background(p.s1)
                    .border(1.dp, p.hairlineStrong, RoundedCornerShape(10.dp))
                    .padding(horizontal = 12.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(Icons.Rounded.Search, contentDescription = null, tint = p.t3, modifier = Modifier.size(18.dp))
                Spacer(Modifier.width(8.dp))
                BasicTextField(
                    value = query,
                    onValueChange = { query = it },
                    singleLine = true,
                    textStyle = TextStyle(color = p.t1, fontSize = 14.sp),
                    cursorBrush = SolidColor(p.accent),
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                    keyboardActions = KeyboardActions(onSearch = { onLoadDiscover(query.trim()) }),
                    modifier = Modifier
                        .weight(1f)
                        .semantics { contentDescription = addWords.search },
                    decorationBox = { inner ->
                        Box(contentAlignment = Alignment.CenterStart) {
                            if (query.isEmpty()) {
                                Text(addWords.search, color = p.t3, fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            }
                            inner()
                        }
                    },
                )
                if (query.isNotEmpty()) {
                    IconButton(onClick = { query = "" }, modifier = Modifier.size(28.dp)) {
                        Icon(Icons.Rounded.Close, contentDescription = words.clearFilters, tint = p.t3, modifier = Modifier.size(16.dp))
                    }
                } else if (ui.discoverLoad == ListLoad.LOADING && ui.discoverPlaces.isNotEmpty()) {
                    CircularProgressIndicator(color = p.accent, modifier = Modifier.size(16.dp), strokeWidth = 2.dp)
                }
            }

            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                val voiceLabel = if (result.totalVoice > 0) "${words.inVoice} (${result.totalVoice})" else words.inVoice
                DiscoverSortChip(words.active, sort == DiscoverSort.ACTIVE) { sort = DiscoverSort.ACTIVE }
                DiscoverSortChip(voiceLabel, sort == DiscoverSort.VOICE) { sort = DiscoverSort.VOICE }
                DiscoverSortChip(words.popular, sort == DiscoverSort.POPULAR) { sort = DiscoverSort.POPULAR }
            }

            if (result.tags.isNotEmpty()) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    DiscoverTagChip(words.allTags, activeTag == null) { activeTag = null }
                    for (tag in result.tags) {
                        val on = activeTag?.equals(tag, ignoreCase = true) == true
                        DiscoverTagChip("#$tag", on) { activeTag = if (on) null else tag }
                    }
                }
            }
        }

        // Server list
        val discoverListState = key(sort, activeTag) { rememberLazyListState() }
        LazyColumn(
            state = discoverListState,
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth(),
        ) {
            if (result.rows.isNotEmpty()) {
                items(result.rows, key = { it.slug }) { place ->
                    val joined = place.slug.lowercase() in mine
                    val act = if (joined) addWords.open else strings.join
                    // The official one may not be on the list yet: it is everyone's until they leave it.
                    val entry = remember(place, ui.spaces, ui.activeSpace.members, joined) { if (!joined) null else (ui.spaces.firstOrNull { it.slug.equals(place.slug, ignoreCase = true) }
                        ?: SpaceEntry(slug = place.slug, name = place.name)).takeIf { it.mayBeLeft(meIn(it.slug)) } }
                    DiscoverServerRow(
                        place = place,
                        joined = joined,
                        act = act,
                        strings = strings,
                        words = words,
                        onLeave = entry?.let { { leaving = it } },
                        onClick = { onOpenPublic(place.slug) },
                    )
                    HorizontalDivider(color = p.hairline, modifier = Modifier.padding(horizontal = 16.dp))
                }
            } else {
                item {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 24.dp, vertical = 36.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        when (ui.discoverLoad) {
                            ListLoad.LOADING -> {
                                CircularProgressIndicator(color = p.accent, modifier = Modifier.size(24.dp), strokeWidth = 2.dp)
                                Text(strings.loading, color = p.t3, fontSize = 13.sp)
                            }
                            ListLoad.FAILED -> {
                                Text(addWords.notLoaded, color = p.t2, fontSize = 14.sp)
                                Text(
                                    strings.retry,
                                    color = p.accentSoft,
                                    fontSize = 14.sp,
                                    fontWeight = FontWeight.SemiBold,
                                    modifier = Modifier
                                        .clip(RoundedCornerShape(8.dp))
                                        .background(p.s2)
                                        .clickable { onLoadDiscover(asked) }
                                        .padding(horizontal = 14.dp, vertical = 8.dp),
                                )
                            }
                            ListLoad.READY -> {
                                val hasFilters = query.isNotBlank() || sort != DiscoverSort.ACTIVE || activeTag != null
                                val msg = if (sort == DiscoverSort.VOICE && query.isBlank() && activeTag == null) {
                                    words.noVoiceNow
                                } else {
                                    addWords.none
                                }
                                Text(msg, color = p.t3, fontSize = 14.sp)
                                if (hasFilters) {
                                    Text(
                                        words.clearFilters,
                                        color = p.accentSoft,
                                        fontSize = 13.sp,
                                        fontWeight = FontWeight.SemiBold,
                                        modifier = Modifier
                                            .clip(RoundedCornerShape(8.dp))
                                            .background(p.s2)
                                            .clickable {
                                                query = ""
                                                sort = DiscoverSort.ACTIVE
                                                activeTag = null
                                            }
                                            .padding(horizontal = 14.dp, vertical = 8.dp),
                                    )
                                }
                            }
                        }
                    }
                }
            }
            item { Spacer(Modifier.height(32.dp)) }
        }
    }
}

@Composable
private fun DiscoverSortChip(label: String, selected: Boolean, onClick: () -> Unit) {
    val p = LocalRooftopPalette.current
    Text(
        text = label,
        color = if (selected) Color.White else p.t2,
        fontSize = 12.5.sp,
        fontWeight = FontWeight.SemiBold,
        modifier = Modifier
            .clip(RoundedCornerShape(8.dp))
            .background(if (selected) p.accent else p.s1)
            .border(1.dp, if (selected) p.accent else p.hairlineStrong, RoundedCornerShape(8.dp))
            .clickable(onClick = onClick)
            .padding(horizontal = 12.dp, vertical = 7.dp),
    )
}

@Composable
private fun DiscoverTagChip(label: String, selected: Boolean, onClick: () -> Unit) {
    val p = LocalRooftopPalette.current
    Text(
        text = label,
        color = if (selected) p.accentSoft else p.t2,
        fontSize = 11.5.sp,
        fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium,
        modifier = Modifier
            .clip(CircleShape)
            .background(if (selected) p.accent.copy(alpha = 0.18f) else p.s1)
            .border(1.dp, if (selected) p.accent else p.hairlineStrong, CircleShape)
            .clickable(onClick = onClick)
            .padding(horizontal = 10.dp, vertical = 5.dp),
    )
}

private val descriptionTag = Regex("""\[(accent|green|gold):([^\[\]]+)]""")

@Composable
internal fun directoryDescription(raw: String): androidx.compose.ui.text.AnnotatedString {
    val p = LocalRooftopPalette.current
    return buildAnnotatedString {
        var offset = 0
        for (match in descriptionTag.findAll(raw)) {
            append(raw.substring(offset, match.range.first))
            val color = when (match.groupValues[1]) {
                "green" -> p.green
                "gold" -> p.amber
                else -> p.accentSoft
            }
            withStyle(SpanStyle(color = color)) { append(match.groupValues[2]) }
            offset = match.range.last + 1
        }
        append(raw.substring(offset))
    }
}

@Composable
private fun DiscoverServerRow(
    place: PublicPlace,
    joined: Boolean,
    act: String,
    strings: UiStrings,
    words: gg.rooftop.Rooftop.ui.i18n.DiscoverWords,
    onLeave: (() -> Unit)?,
    onClick: () -> Unit,
) {
    val p = LocalRooftopPalette.current
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClickLabel = act, onClick = onClick)
            .padding(horizontal = 16.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        DiscoverLogo(place)
        Spacer(Modifier.width(12.dp))
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(
                    place.name,
                    color = p.t1,
                    fontSize = 15.sp,
                    fontWeight = FontWeight.SemiBold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f, fill = false),
                )
                if (place.slug == OFFICIAL_SLUG) {
                    Text(
                        words.official,
                        color = p.accentSoft,
                        fontSize = 10.5.sp,
                        fontWeight = FontWeight.SemiBold,
                        modifier = Modifier
                            .clip(RoundedCornerShape(6.dp))
                            .background(p.accent.copy(alpha = 0.18f))
                            .padding(horizontal = 6.dp, vertical = 1.dp),
                    )
                }
            }
            if (place.about.isNotBlank()) {
                Text(directoryDescription(place.about), color = p.t2, fontSize = 12.5.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                if (place.voice > 0) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(3.dp),
                        modifier = Modifier
                            .clip(CircleShape)
                            .background(p.green.copy(alpha = 0.15f))
                            .padding(horizontal = 6.dp, vertical = 2.dp),
                    ) {
                        Icon(Icons.Rounded.GraphicEq, contentDescription = null, tint = p.green, modifier = Modifier.size(12.dp))
                        Text("${place.voice} ${words.inVoiceLower}", color = p.green, fontSize = 11.sp, fontWeight = FontWeight.SemiBold)
                    }
                }
                if (place.members > 0 || place.online > 0) {
                    Text(
                        "${place.online} ${strings.online.lowercase()} · ${memberCount(place.members, strings)}",
                        color = p.t3,
                        fontSize = 12.sp,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
        }
        Spacer(Modifier.width(10.dp))
        Text(
            act,
            color = if (joined) p.t1 else Color.White,
            fontSize = 13.sp,
            fontWeight = FontWeight.SemiBold,
            maxLines = 1,
            modifier = Modifier
                .clip(RoundedCornerShape(8.dp))
                .background(if (joined) p.s2 else p.accent)
                .padding(horizontal = 12.dp, vertical = 7.dp),
        )
        if (onLeave != null) {
            var open by remember { mutableStateOf(false) }
            Box {
                IconButton(onClick = { open = true }) {
                    Icon(Icons.Rounded.MoreVert, contentDescription = "${soundboxWordsFor(strings).options}, ${place.name}", tint = p.t2)
                }
                DropdownMenu(expanded = open, onDismissRequest = { open = false }, containerColor = p.s2) {
                    LeaveServerRow(strings) { open = false; onLeave() }
                }
            }
        }
    }
}

@Composable
private fun DiscoverLogo(place: PublicPlace) {
    val p = LocalRooftopPalette.current
    val picture = MediaUrls.fileUrl(place.address, false, place.icon)
    if (picture.isNullOrBlank() && place.slug == OFFICIAL_SLUG) {
        RooftopBrandMark(size = 42.dp, cornerRadius = 12.dp)
        return
    }
    Box(
        modifier = Modifier
            .size(42.dp)
            .clip(RoundedCornerShape(12.dp))
            .background(p.s2),
        contentAlignment = Alignment.Center,
    ) {
        Text(place.name.trim().take(1).uppercase(), color = p.t1, fontSize = 15.sp, fontWeight = FontWeight.Bold)
        if (!picture.isNullOrBlank()) {
            AsyncImage(model = picture, contentDescription = null, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
        }
    }
}
