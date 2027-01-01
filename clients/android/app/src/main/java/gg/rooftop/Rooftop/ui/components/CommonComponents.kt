package gg.rooftop.Rooftop.ui.components

import android.text.format.DateFormat
import android.text.format.DateUtils
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.rounded.Call
import androidx.compose.material.icons.rounded.CallEnd
import androidx.compose.material.icons.rounded.HeadsetOff
import androidx.compose.material.icons.rounded.Headphones
import androidx.compose.material.icons.rounded.Mic
import androidx.compose.material.icons.rounded.MicOff
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil.ImageLoader
import coil.compose.AsyncImage
import coil.imageLoader
import coil.request.ImageRequest
import coil.size.Precision
import gg.rooftop.Rooftop.ui.IncomingCallBanner
import gg.rooftop.Rooftop.ui.assets.RooftopAssets
import gg.rooftop.Rooftop.ui.i18n.UiStrings
import gg.rooftop.Rooftop.ui.i18n.voiceBarWordsFor
import gg.rooftop.Rooftop.ui.theme.LocalRooftopPalette
import gg.rooftop.Rooftop.ui.theme.RooftopGlyph
import gg.rooftop.Rooftop.ui.theme.greenInk
import gg.rooftop.Rooftop.voice.LiveVoiceState
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/** Hard disk cache bound for Coil image caching (50 MB). */
const val IMAGE_DISK_CACHE_MAX_BYTES: Long = 50L * 1024L * 1024L
/** Max pixel decode dimension for inline chat photo attachments (keeps 7+ photo bursts smooth). */
const val CHAT_INLINE_IMAGE_MAX_PX: Int = 900
/** Max pixel decode dimension for fullscreen pinch-to-zoom lightbox. */
const val LIGHTBOX_IMAGE_MAX_PX: Int = 2048

/**
 * Returns the app-wide bounded singleton Coil ImageLoader (configured in RooftopApplication).
 * Never allocates a per-composable ImageLoader so caches are shared across chat re-opens and badges.
 */
@Composable
fun rememberGifImageLoader(): ImageLoader = LocalContext.current.imageLoader

/** Builds a downsampled Coil ImageRequest capped at [maxPx] so 12-48 MP photos never cause GC jank. */
@Composable
fun rememberBoundedImageRequest(
    data: Any?,
    maxPx: Int = CHAT_INLINE_IMAGE_MAX_PX,
    crossfade: Boolean = true,
    memoryKey: String? = null,
    /** A picture already in memory, shown while this one comes. */
    meanwhile: String? = null,
): ImageRequest {
    val context = LocalContext.current
    return remember(context, data, maxPx, crossfade, memoryKey, meanwhile) {
        ImageRequest.Builder(context)
            .data(data)
            .size(maxPx, maxPx)
            .precision(Precision.INEXACT)
            .crossfade(crossfade)
            .apply {
                memoryKey?.let { memoryCacheKey(it) }
                meanwhile?.let { placeholderMemoryCacheKey(it) }
            }
            .build()
    }
}

/** Official Rooftop R-Blade squircle mark (`src/public/assets/rooftop-mark.svg`). */
@Composable
fun RooftopBrandMark(
    size: Dp = 40.dp,
    cornerRadius: Dp = (size.value * 0.24f).dp,
    modifier: Modifier = Modifier,
) {
    AsyncImage(
        model = ImageRequest.Builder(LocalContext.current)
            .data(RooftopAssets.BRAND_MARK)
            .crossfade(false)
            .build(),
        contentDescription = "Rooftop",
        contentScale = ContentScale.Fit,
        modifier = modifier
            .size(size)
            .clip(RoundedCornerShape(cornerRadius)),
    )
}

/** The name beside or under the mark, in the app's own letters. */
@Composable
fun RooftopName(palette: gg.rooftop.Rooftop.ui.theme.RooftopPalette, fontSize: TextUnit = 20.sp, modifier: Modifier = Modifier) {
    Text(
        text = buildAnnotatedString {
            append("ROOFTOP")
            withStyle(SpanStyle(color = palette.accentSoft)) { append(".GG") }
        },
        color = palette.t1,
        fontSize = fontSize,
        fontWeight = FontWeight.Black,
        letterSpacing = 1.sp,
        modifier = modifier,
    )
}

/** Official 64px collectible badge (`early26`, `o4b`, `werewolf`), optionally animated WebP. */
@Composable
fun RooftopBadgeIcon(
    badgeId: String,
    size: Dp = 24.dp,
    animated: Boolean = false,
    modifier: Modifier = Modifier,
) {
    val uri = RooftopAssets.badgeUri(badgeId, animated = animated) ?: return
    val loader = rememberGifImageLoader()
    AsyncImage(
        model = ImageRequest.Builder(LocalContext.current)
            .data(uri)
            .crossfade(false)
            .build(),
        imageLoader = loader,
        contentDescription = badgeId,
        contentScale = ContentScale.Fit,
        modifier = modifier.size(size),
    )
}

/** The top of a page: « back », its name, and what stands at its end. */
@Composable
fun PageHeader(title: String, back: String, onBack: () -> Unit, end: @Composable () -> Unit = {}) {
    val p = LocalRooftopPalette.current
    Row(
        modifier = Modifier.fillMaxWidth().background(p.s1).padding(horizontal = 8.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        IconButton(onClick = onBack) {
            Icon(Icons.AutoMirrored.Rounded.ArrowBack, contentDescription = back, tint = p.t1)
        }
        Text(title, color = p.t1, fontWeight = FontWeight.Bold, fontSize = 18.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
        end()
    }
    HorizontalDivider(color = p.hairline)
}

/** The answer of a dialog that goes ahead, in red when it takes something away, a little bolder when [strong]. */
@Composable
fun DialogButton(label: String, enabled: Boolean = true, danger: Boolean = false, strong: Boolean = false, onClick: () -> Unit) {
    val p = LocalRooftopPalette.current
    Button(
        onClick = onClick,
        enabled = enabled,
        colors = if (danger) ButtonDefaults.buttonColors(containerColor = p.red, contentColor = Color.White)
        else ButtonDefaults.buttonColors(containerColor = p.accent, contentColor = p.accentInk),
    ) { Text(label, fontWeight = if (strong) FontWeight.SemiBold else null) }
}

@Composable
fun DialogCancel(label: String, enabled: Boolean = true, onClick: () -> Unit) {
    TextButton(onClick = onClick, enabled = enabled) { Text(label, color = LocalRooftopPalette.current.t2) }
}

/** « Are you sure? », before what takes something away. */
@Composable
fun ConfirmDialog(title: String, label: String, cancel: String, about: String? = null, onConfirm: () -> Unit, onDismiss: () -> Unit) {
    val p = LocalRooftopPalette.current
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = p.s1,
        titleContentColor = p.t1,
        title = { Text(title, fontWeight = FontWeight.Bold) },
        text = about?.let { { Text(it, color = p.t2, fontSize = 13.sp) } },
        confirmButton = { DialogButton(label, danger = true, onClick = onConfirm) },
        dismissButton = { DialogCancel(cancel, onClick = onDismiss) },
    )
}

private fun roomPicturePlate(modifier: Modifier, size: Dp, dark: Boolean): Modifier {
    val shape = RoundedCornerShape(if (size <= 18.dp) 4.dp else 6.dp)
    if (!dark) return modifier.size(size).clip(shape)
    return modifier.size(size).clip(shape)
        .background(Color(0xFF666A73), shape) // design-ok: neutral WCAG backing plate for dark/light icons on OLED
        .border(0.5.dp, Color.White.copy(alpha = 0.14f), shape)
        .padding(1.5.dp)
}

/** A room's picture, beside its name: square, rounded. Nothing for a room without one. */
@Composable
fun RoomPicture(url: String?, size: Dp = RooftopGlyph.channelIcon, modifier: Modifier = Modifier) {
    if (url == null) return
    AsyncImage(
        model = rememberBoundedImageRequest(url, maxPx = 128),
        contentDescription = null,
        contentScale = ContentScale.Fit,
        modifier = roomPicturePlate(modifier, size, LocalRooftopPalette.current.isDark),
    )
}

@Composable
fun AvatarView(
    name: String,
    imageUrl: String?,
    size: Dp = 40.dp,
    status: String? = null,
    speaking: Boolean = false,
    official: Boolean = false,
    modifier: Modifier = Modifier,
) {
    val p = LocalRooftopPalette.current
    val context = LocalContext.current
    val fallbackPresetUri = remember(name) {
        RooftopAssets.avatarPresetUri(RooftopAssets.avatarPresetSlotOf(name))
    }
    val effectiveUri = when {
        official -> RooftopAssets.BRAND_MARK
        !imageUrl.isNullOrBlank() -> imageUrl
        else -> fallbackPresetUri
    }
    val ringModifier = if (speaking) {
        Modifier.border(2.5.dp, p.green, CircleShape).padding(2.dp)
    } else Modifier

    Box(modifier = modifier.size(size)) {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .then(ringModifier)
                .clip(CircleShape)
                .background(p.s2),
            contentAlignment = Alignment.Center,
        ) {
            // Instant illustrated Rooftop preset portrait sits behind remote photos so custom avatars never flash blanks.
            if (!official && effectiveUri != fallbackPresetUri) {
                AsyncImage(
                    model = ImageRequest.Builder(context)
                        .data(fallbackPresetUri)
                        .crossfade(false)
                        .build(),
                    contentDescription = null,
                    contentScale = ContentScale.Crop,
                    modifier = Modifier.fillMaxSize().clip(CircleShape),
                )
            }
            AsyncImage(
                model = ImageRequest.Builder(context)
                    .data(effectiveUri)
                    .crossfade(!effectiveUri.startsWith("file:///android_asset/"))
                    .build(),
                contentDescription = name,
                contentScale = ContentScale.Crop,
                modifier = Modifier.fillMaxSize().clip(CircleShape),
            )
        }
        if (status != null) {
            val dotColor = when (status) {
                "online" -> p.green
                "away" -> p.amber
                "busy" -> p.red
                else -> p.t3.copy(alpha = 0.55f)
            }
            Box(
                modifier = Modifier
                    .align(Alignment.BottomEnd)
                    .size((size.value * 0.32f).coerceIn(10f, 14f).dp)
                    .clip(CircleShape)
                    .background(p.s1)
                    .padding(2.dp)
                    .clip(CircleShape)
                    .background(dotColor)
            )
        }
    }
}

/** What a call says under its name: whether it is on its way or comes back, else where it is and what it plays on. */
internal fun LiveVoiceState.callLine(strings: UiStrings): String = when {
    reconnecting -> strings.reconnecting
    connecting -> strings.connecting
    else -> "$subtitle · " + when (audioRoute) {
        "bluetooth" -> strings.bluetooth
        "wired" -> strings.parity.wiredHeadset
        "speaker" -> strings.speaker
        else -> strings.earpiece
    }
}

/**
 * Stable, zero-flicker persistent mini voice bar anchored cleanly above the bottom navigation bar.
 * Prevents bottom-bar icon flicker when browsing profile/tabs during an active call.
 */
@Composable
fun MiniVoiceDock(
    voice: LiveVoiceState,
    startedAt: Long?,
    strings: UiStrings,
    onOpenVoice: () -> Unit,
    onToggleMute: () -> Unit,
    onToggleDeafen: () -> Unit,
    onLeave: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val p = LocalRooftopPalette.current
    AnimatedVisibility(visible = voice.active, modifier = modifier) {
        Surface(
            color = p.s1,
            shape = RoundedCornerShape(topStart = 16.dp, topEnd = 16.dp),
            modifier = Modifier
                .fillMaxWidth()
                .border(1.dp, (if (voice.reconnecting) p.amber else p.green).copy(alpha = 0.35f), RoundedCornerShape(topStart = 16.dp, topEnd = 16.dp))
                .clickable(onClick = onOpenVoice),
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(start = 14.dp, end = 8.dp, top = 6.dp, bottom = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Box(
                    modifier = Modifier
                        .size(10.dp)
                        .clip(CircleShape)
                        .background(if (voice.connecting || voice.reconnecting) p.amber else p.green)
                )
                Spacer(Modifier.width(10.dp))
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = voice.title.ifBlank { voiceBarWordsFor(strings).room },
                        color = p.t1,
                        fontWeight = FontWeight.SemiBold,
                        fontSize = 14.sp,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text(
                            text = voice.callLine(strings),
                            color = if (voice.reconnecting) p.amber else p.green,
                            fontSize = 12.sp,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f, fill = false),
                        )
                        VoiceTimerText(startedAt, p.t3, strings)
                    }
                }
                IconButton(onClick = onToggleMute) {
                    Icon(
                        imageVector = if (voice.muted) Icons.Rounded.MicOff else Icons.Rounded.Mic,
                        contentDescription = if (voice.muted) strings.unmute else strings.mute,
                        tint = if (voice.muted) p.redHi else p.t1,
                    )
                }
                IconButton(onClick = onToggleDeafen) {
                    Icon(
                        imageVector = if (voice.deafened) Icons.Rounded.HeadsetOff else Icons.Rounded.Headphones,
                        contentDescription = if (voice.deafened) strings.undeafen else strings.deafen,
                        tint = if (voice.deafened) p.redHi else p.t1,
                    )
                }
                RoundButton(Icons.Rounded.CallEnd, strings.disconnect, p.red, onLeave)
            }
        }
    }
}

/** A small round button: its circle stays inside the space a finger needs, so it never touches its neighbour nor an edge. */
@Composable
fun RoundButton(icon: ImageVector, description: String, color: Color, onClick: () -> Unit, modifier: Modifier = Modifier) {
    IconButton(onClick = onClick, modifier = modifier) {
        Box(modifier = Modifier.size(36.dp).clip(CircleShape).background(color), contentAlignment = Alignment.Center) {
            Icon(icon, contentDescription = description, tint = Color.White, modifier = Modifier.size(18.dp))
        }
    }
}

@Composable
fun IncomingCallOverlay(
    call: IncomingCallBanner,
    strings: UiStrings,
    avatarUrl: String?,
    onAnswer: () -> Unit,
    onDecline: () -> Unit,
) {
    val p = LocalRooftopPalette.current
    Surface(
        color = p.s2,
        shape = RoundedCornerShape(18.dp),
        shadowElevation = 12.dp,
        modifier = Modifier
            .fillMaxWidth()
            .statusBarsPadding()
            .padding(12.dp)
            .border(1.dp, p.green.copy(alpha = 0.5f), RoundedCornerShape(18.dp)),
    ) {
        Row(
            modifier = Modifier.padding(14.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            AvatarView(name = call.fromName, imageUrl = avatarUrl, size = 44.dp, status = "online")
            Spacer(Modifier.width(12.dp))
            Column(modifier = Modifier.weight(1f)) {
                Text(call.fromName, color = p.t1, fontWeight = FontWeight.Bold, fontSize = 15.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text(strings.incomingCall, color = p.green, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            IconButton(
                onClick = onDecline,
                modifier = Modifier.size(40.dp).clip(CircleShape).background(p.red),
            ) {
                Icon(Icons.Rounded.CallEnd, contentDescription = strings.decline, tint = Color.White)
            }
            Spacer(Modifier.width(8.dp))
            IconButton(
                onClick = onAnswer,
                modifier = Modifier.size(40.dp).clip(CircleShape).background(p.green),
            ) {
                Icon(Icons.Rounded.Call, contentDescription = strings.answer, tint = p.greenInk)
            }
        }
    }
}

fun formatTimeShort(epochMs: Long): String {
    if (epochMs <= 0L) return ""
    val fmt = SimpleDateFormat("HH:mm", Locale.getDefault())
    return fmt.format(Date(epochMs))
}

/** The hour today, then « Yesterday », then the day. */
fun formatWhen(epochMs: Long): String {
    if (epochMs <= 0L || DateUtils.isToday(epochMs)) return formatTimeShort(epochMs)
    if (DateUtils.isToday(epochMs + DateUtils.DAY_IN_MILLIS)) {
        return DateUtils.getRelativeTimeSpanString(epochMs, System.currentTimeMillis(), DateUtils.DAY_IN_MILLIS).toString()
            .replaceFirstChar { it.titlecase(Locale.getDefault()) }
    }
    return SimpleDateFormat(DateFormat.getBestDateTimePattern(Locale.getDefault(), "Md"), Locale.getDefault()).format(Date(epochMs))
}

fun formatFileSize(bytes: Long?): String {
    if (bytes == null || bytes <= 0L) return ""
    return when {
        bytes < 1024L -> "$bytes B"
        bytes < 1024L * 1024L -> "${bytes / 1024L} KB"
        else -> String.format(Locale.US, "%.1f MB", bytes / (1024.0 * 1024.0))
    }
}
