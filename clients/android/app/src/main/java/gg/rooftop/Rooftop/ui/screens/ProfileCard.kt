package gg.rooftop.Rooftop.ui.screens

import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.AddPhotoAlternate
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.Delete
import androidx.compose.material.icons.rounded.Edit
import androidx.compose.material.icons.rounded.Palette
import androidx.compose.material.icons.rounded.PhotoCamera
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.progressBarRangeInfo
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.setProgress
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.foundation.text.KeyboardOptions
import coil.compose.AsyncImage
import gg.rooftop.Rooftop.BuildConfig
import gg.rooftop.Rooftop.core.model.MediaUrls
import gg.rooftop.Rooftop.core.model.PresenceStatus
import gg.rooftop.Rooftop.core.text.RooftopChatStyleEngine
import gg.rooftop.Rooftop.ui.LineEdit
import gg.rooftop.Rooftop.ui.ProfileChange
import gg.rooftop.Rooftop.ui.ProfileEdit
import gg.rooftop.Rooftop.ui.RooftopUiState
import gg.rooftop.Rooftop.ui.assets.RooftopAssets
import gg.rooftop.Rooftop.ui.components.AvatarView
import gg.rooftop.Rooftop.ui.components.CardButton
import gg.rooftop.Rooftop.ui.components.CardLink
import gg.rooftop.Rooftop.ui.components.LineField
import gg.rooftop.Rooftop.ui.components.PhotoCrop
import gg.rooftop.Rooftop.ui.components.RooftopBadgeIcon
import gg.rooftop.Rooftop.ui.components.parseStyleHex
import gg.rooftop.Rooftop.ui.components.rememberBoundedImageRequest
import gg.rooftop.Rooftop.ui.i18n.ProfileWords
import gg.rooftop.Rooftop.ui.i18n.UiStrings
import gg.rooftop.Rooftop.ui.i18n.accountStringsFor
import gg.rooftop.Rooftop.ui.i18n.profileWordsFor
import gg.rooftop.Rooftop.ui.i18n.roomWordsFor
import gg.rooftop.Rooftop.ui.myProfile
import gg.rooftop.Rooftop.ui.theme.LocalRooftopPalette

/**
 * One's card, changed where it is seen: the picture and the colour, the name, the status, the message. No other window.
 * The same card is on the web (`src/app/settings/profile.ts`), the desktop (`native/src/ui/settings/profile`) and the iPhone.
 */
@Composable
internal fun ProfileCard(
    ui: RooftopUiState,
    frontUrl: String,
    strings: UiStrings,
    onSetPresence: (PresenceStatus) -> Unit,
    onChange: (ProfileChange, (Boolean) -> Unit) -> Unit,
    onUploadAvatar: (ByteArray, Boolean, (Boolean) -> Unit) -> Unit,
    onSay: (String) -> Unit,
) {
    val p = LocalRooftopPalette.current
    val words = profileWordsFor(strings)
    val notSaved = accountStringsFor(strings).notSaved
    val clipboard = LocalClipboardManager.current
    val profile = ui.myProfile()
    val handle = ui.account.name.orEmpty()
    val name = profile.name.ifBlank { handle.ifBlank { strings.memberFallback } }
    val equipped = remember(ui.inventory) { ui.inventory?.badges.orEmpty().filter { it.equipped }.take(3) }

    var panel by rememberSaveable(ui.account.email) { mutableStateOf(false) }
    var banner by rememberSaveable(ui.account.email) { mutableStateOf(false) }
    var picked by rememberSaveable(ui.account.email) { mutableStateOf<Uri?>(null) }
    var naming by rememberSaveable(ui.account.email, stateSaver = LineEdit.Saver) { mutableStateOf(LineEdit()) }
    var mood by rememberSaveable(ui.account.email, stateSaver = LineEdit.Saver) { mutableStateOf(LineEdit()) }
    // The colour under the finger, then the one sent, until the server has it.
    var tried by remember { mutableStateOf<String?>(null) }
    val kept = RooftopChatStyleEngine.bannerColor(profile.color)
    val color = tried ?: kept

    val picker = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri -> if (uri != null) picked = uri }
    val pick = { picker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) }
    val change = { one: ProfileChange -> onChange(one) { saved -> if (!saved) onSay(notSaved) } }
    val openPanel = {
        panel = !panel || picked != null
        picked = null
        naming = LineEdit()
    }

    Surface(
        color = p.s1,
        shape = RoundedCornerShape(20.dp),
        modifier = Modifier.fillMaxWidth().border(1.dp, p.hairline, RoundedCornerShape(20.dp)),
    ) {
        Column {
            BoxWithConstraints(Modifier.fillMaxWidth()) {
                val height = if (profile.profileBanner == null) BANNER else maxWidth / 3
                Banner(color, frontUrl, profile.profileBanner, height)
                RoundAct(words.openPanel, openPanel, Modifier.align(Alignment.TopEnd).padding(10.dp))
                Row(modifier = Modifier.padding(start = 16.dp, end = 10.dp, top = height - AVATAR_OVER), verticalAlignment = Alignment.Bottom) {
                    Box(modifier = Modifier.clip(RoundedCornerShape(20.dp)).clickable(onClickLabel = words.openPanel, role = Role.Button, onClick = openPanel)) {
                        Box(modifier = Modifier.size(AVATAR).clip(CircleShape).background(p.s1).padding(4.dp)) {
                            AvatarView(name = name, imageUrl = MediaUrls.fileUrl(frontUrl, true, ui.selfAvatar), size = AVATAR - 8.dp)
                        }
                        Box(
                            modifier = Modifier.align(Alignment.BottomEnd).size(28.dp).clip(CircleShape).background(p.s1).padding(2.dp).clip(CircleShape).background(p.accent),
                            contentAlignment = Alignment.Center,
                        ) { Icon(Icons.Rounded.PhotoCamera, contentDescription = null, tint = p.accentInk, modifier = Modifier.size(14.dp)) }
                    }
                    Spacer(Modifier.width(12.dp))
                    if (!naming.open) {
                        Column(modifier = Modifier.weight(1f).padding(bottom = 2.dp)) {
                            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                Text(name, color = p.t1, fontSize = 18.sp, fontWeight = FontWeight.Bold, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                                equipped.forEach { RooftopBadgeIcon(badgeId = it.id, size = 18.dp, animated = false) }
                                Box(
                                    modifier = Modifier.size(28.dp).clip(CircleShape).clickable(role = Role.Button) { naming = LineEdit.of(name) },
                                    contentAlignment = Alignment.Center,
                                ) { Icon(Icons.Rounded.Edit, contentDescription = words.editName, tint = p.t2, modifier = Modifier.size(16.dp)) }
                            }
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Text("@$handle", color = p.t3, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                                Spacer(Modifier.width(6.dp))
                                CardLink(words.copyLink) {
                                    clipboard.setText(AnnotatedString(ProfileEdit.friendLink(BuildConfig.ROOFTOP_SITE_URL, handle)))
                                    onSay(words.friendLinkCopied)
                                }
                            }
                        }
                    }
                }
            }

            if (naming.open) {
                LineField(
                    edit = naming,
                    shown = name,
                    label = words.editName,
                    max = ProfileEdit.NAME_MAX,
                    cancel = strings.cancel,
                    hint = words.nameHint,
                    keyboard = KeyboardOptions(capitalization = KeyboardCapitalization.Words),
                    focused = true,
                    canSend = naming.text.isNotBlank(),
                    onEdit = { naming = it },
                    onSend = {
                        if (naming.text.trim() == name) naming = LineEdit() else {
                            naming = naming.sent()
                            onChange(ProfileChange.name(naming.text)) { saved -> naming = naming.answered(if (saved) null else notSaved) }
                        }
                    },
                    modifier = Modifier.padding(start = 16.dp, end = 8.dp, top = 12.dp),
                )
            }

            val uri = picked
            if (uri != null || panel) HorizontalDivider(color = p.hairline, modifier = Modifier.padding(top = 14.dp))
            Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                when {
                    uri != null -> PhotoCrop(
                        uri = uri,
                        name = name,
                        words = words,
                        cancel = strings.cancel,
                        banner = banner,
                        onSend = { bytes, done -> onUploadAvatar(bytes, banner, done) },
                        onOther = { pick() },
                        onClose = { picked = null },
                    )

                    panel -> {
                        Pictures(ui.selfAvatar, name, words, onImport = { banner = false; pick() }, onChange = change)
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            CardButton(words.bannerTitle, icon = Icons.Rounded.AddPhotoAlternate, modifier = Modifier.weight(1f)) {
                                banner = true
                                pick()
                            }
                            if (profile.profileBanner != null) CardButton(words.remove, icon = Icons.Rounded.Delete) {
                                change(ProfileChange.banner(null))
                            }
                        }
                        Colors(
                            color = color,
                            words = words,
                            onTry = { tried = it },
                            onKeep = { hex ->
                                tried = hex
                                onChange(ProfileChange.color(hex)) { saved ->
                                    // Another one may be under the finger by now.
                                    if (tried == hex) tried = null
                                    if (!saved) onSay(notSaved)
                                }
                            },
                        )
                        CardButton(words.done, modifier = Modifier.align(Alignment.End)) { panel = false }
                    }

                    else -> {
                        Statuses(ui.selfStatus, strings, onSetPresence)
                        LineField(
                            edit = mood,
                            shown = ui.selfMood,
                            label = words.addMood,
                            max = ProfileEdit.MOOD_MAX,
                            cancel = strings.cancel,
                            placeholder = words.addMood,
                            keyboard = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
                            onEdit = { mood = it },
                            onSend = {
                                if (mood.text.trim() == ui.selfMood) mood = LineEdit() else {
                                    mood = mood.sent()
                                    onChange(ProfileChange.mood(mood.text)) { saved -> mood = mood.answered(if (saved) null else notSaved) }
                                }
                            },
                        )
                    }
                }
            }
        }
    }
}

private val BANNER = 84.dp
private val AVATAR = 84.dp

/** How much of the picture lies over the banner. */
private val AVATAR_OVER = 34.dp

@Composable
private fun Banner(hex: String, front: String, file: String?, height: Dp) {
    val (middle, bottom) = remember(hex) { RooftopChatStyleEngine.bannerGradient(hex) }
    val accent = LocalRooftopPalette.current.accent
    Box(modifier = Modifier.fillMaxWidth().height(height).background(Brush.verticalGradient(listOf(parseStyleHex(middle, accent), parseStyleHex(bottom, accent))))) {
        ProfileBannerImage(front, file)
    }
}

@Composable
internal fun ProfileBannerImage(front: String, file: String?) {
    if (file == null || !file.matches(Regex("[a-f0-9]{32}"))) return
    val url = MediaUrls.fileUrl(front, true, file) ?: return
    AsyncImage(
        model = rememberBoundedImageRequest(url, maxPx = 1200),
        contentDescription = null,
        modifier = Modifier.fillMaxSize(),
        contentScale = ContentScale.Crop,
    )
}

@Composable
private fun RoundAct(label: String, onClick: () -> Unit, modifier: Modifier = Modifier) {
    Box(
        modifier = modifier.size(38.dp).clip(CircleShape).background(Color.Black.copy(alpha = 0.55f)).clickable(role = Role.Button, onClick = onClick),
        contentAlignment = Alignment.Center,
    ) { Icon(Icons.Rounded.Palette, contentDescription = label, tint = Color.White, modifier = Modifier.size(18.dp)) }
}

@Composable
private fun Statuses(current: PresenceStatus, strings: UiStrings, onPick: (PresenceStatus) -> Unit) {
    val p = LocalRooftopPalette.current
    Row(modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(p.s0).padding(3.dp).selectableGroup()) {
        listOf(
            Triple(PresenceStatus.ONLINE, strings.online, p.green),
            Triple(PresenceStatus.AWAY, strings.away, p.amber),
            Triple(PresenceStatus.BUSY, strings.busy, p.red),
            Triple(PresenceStatus.INVISIBLE, strings.invisible, p.t3),
        ).forEach { (status, label, dot) ->
            val on = status == current
            Row(
                modifier = Modifier
                    .weight(1f)
                    .height(42.dp)
                    .clip(RoundedCornerShape(10.dp))
                    .background(if (on) p.s3 else Color.Transparent)
                    .selectable(selected = on, role = Role.RadioButton) { onPick(status) }
                    .padding(horizontal = 3.dp),
                horizontalArrangement = Arrangement.Center,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                val round = Modifier.size(8.dp)
                Box(if (status == PresenceStatus.INVISIBLE) round.border(2.dp, dot, CircleShape) else round.clip(CircleShape).background(dot))
                Spacer(Modifier.width(5.dp))
                Text(label, color = if (on) p.t1 else p.t2, fontSize = 12.sp, fontWeight = if (on) FontWeight.Bold else FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
    }
}

/** One's own photo, or one of the ready pictures. */
@Composable
private fun Pictures(avatar: String?, name: String, words: ProfileWords, onImport: () -> Unit, onChange: (ProfileChange) -> Unit) {
    val p = LocalRooftopPalette.current
    var all by rememberSaveable { mutableStateOf(false) }
    val worn = ProfileEdit.wornAvatar(avatar, name)
    Label(words.photo)
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        CardButton(words.upload, icon = Icons.Rounded.AddPhotoAlternate, main = true, modifier = Modifier.weight(1f), onClick = onImport)
        if (!avatar.isNullOrBlank()) CardButton(words.remove, icon = Icons.Rounded.Delete) { onChange(ProfileChange.noAvatar()) }
    }
    Column(modifier = Modifier.selectableGroup(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        ProfileEdit.avatars(worn, all).chunked(IN_A_ROW).forEach { row ->
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                row.forEach { slot ->
                    val on = slot == worn
                    AsyncImage(
                        model = rememberBoundedImageRequest(RooftopAssets.avatarPresetUri(slot), maxPx = 160, crossfade = false),
                        contentDescription = "${words.avatar} ${slot + 1}",
                        contentScale = ContentScale.Crop,
                        modifier = Modifier
                            .weight(1f)
                            .aspectRatio(1f)
                            .clip(CircleShape)
                            .background(p.s2)
                            .selectable(selected = on, role = Role.RadioButton) { if (avatar != "preset:$slot") onChange(ProfileChange.readyAvatar(slot)) }
                            .then(if (on) Modifier.border(2.5.dp, p.accentSoft, CircleShape) else Modifier),
                    )
                }
                repeat(IN_A_ROW - row.size) { Spacer(Modifier.weight(1f)) }
            }
        }
    }
    CardLink(if (all) words.fewer else words.allAvatars) { all = !all }
}

private const val IN_A_ROW = 6

/** The colour of the card and of the name: twelve to tap, or any on the rainbow. */
@Composable
private fun Colors(color: String, words: ProfileWords, onTry: (String?) -> Unit, onKeep: (String) -> Unit) {
    val p = LocalRooftopPalette.current
    Label(words.color)
    Column(modifier = Modifier.selectableGroup(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        RooftopChatStyleEngine.QUICK_COLORS.chunked(IN_A_ROW).forEachIndexed { line, row ->
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                row.forEachIndexed { i, hex ->
                    val on = hex.equals(color, ignoreCase = true)
                    Box(
                        modifier = Modifier
                            .weight(1f)
                            .height(34.dp)
                            .clip(RoundedCornerShape(8.dp))
                            .background(parseStyleHex(hex, p.accent))
                            .border(if (on) 2.dp else 1.dp, if (on) p.t1 else p.hairlineStrong, RoundedCornerShape(8.dp))
                            .selectable(selected = on, role = Role.RadioButton) { onKeep(hex) }
                            .semantics { contentDescription = "${words.color} ${line * IN_A_ROW + i + 1}" },
                        contentAlignment = Alignment.Center,
                    ) { if (on) Icon(Icons.Rounded.Check, contentDescription = null, tint = Color.White, modifier = Modifier.size(16.dp)) }
                }
            }
        }
    }
    Rainbow(color, words.freeColor, onTry, onKeep)
}

/** Seen on the banner under the finger, kept when it lets go. */
@Composable
private fun Rainbow(color: String, label: String, onTry: (String?) -> Unit, onKeep: (String) -> Unit) {
    val p = LocalRooftopPalette.current
    val free = RooftopChatStyleEngine.QUICK_COLORS.none { it.equals(color, ignoreCase = true) }
    val place = RooftopChatStyleEngine.huePlace(color)
    val rainbow = remember { (0..12).map { parseStyleHex(RooftopChatStyleEngine.hueColor(it / 12f), Color.Transparent) } }
    val tryIt by rememberUpdatedState(onTry)
    val keepIt by rememberUpdatedState(onKeep)
    Canvas(
        modifier = Modifier
            .fillMaxWidth()
            .height(48.dp)
            .semantics {
                contentDescription = label
                progressBarRangeInfo = ProgressBarRangeInfo(place, 0f..1f)
                setProgress { to -> keepIt(RooftopChatStyleEngine.hueColor(to)); true }
            }
            .pointerInput(Unit) { detectTapGestures { keepIt(RooftopChatStyleEngine.hueColor(it.x / size.width)) } }
            .pointerInput(Unit) {
                var last: String? = null
                detectHorizontalDragGestures(
                    onDragStart = { last = null },
                    onDragEnd = { last?.let { keepIt(it) } },
                    onDragCancel = { tryIt(null) },
                ) { change, _ ->
                    change.consume()
                    last = RooftopChatStyleEngine.hueColor(change.position.x / size.width).also { tryIt(it) }
                }
            },
    ) {
        val thick = 16.dp.toPx()
        drawRoundRect(Brush.horizontalGradient(rainbow), topLeft = Offset(0f, center.y - thick / 2f), size = Size(size.width, thick), cornerRadius = CornerRadius(thick / 2f))
        if (free) {
            val r = 11.dp.toPx()
            val at = Offset((place * size.width).coerceIn(r, size.width - r), center.y)
            drawCircle(parseStyleHex(color, Color.Transparent), r, at)
            drawCircle(p.t1, r, at, style = Stroke(2.5.dp.toPx()))
        }
    }
}

@Composable
private fun Label(text: String) {
    Text(text, color = LocalRooftopPalette.current.t2, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
}
