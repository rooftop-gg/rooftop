package gg.rooftop.Rooftop.ui.watch

import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.content.pm.ActivityInfo
import android.widget.FrameLayout
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.OpenInNew
import androidx.compose.material.icons.automirrored.rounded.QueueMusic
import androidx.compose.material.icons.automirrored.rounded.VolumeOff
import androidx.compose.material.icons.automirrored.rounded.VolumeUp
import androidx.compose.material.icons.rounded.Delete
import androidx.compose.material.icons.rounded.Fullscreen
import androidx.compose.material.icons.rounded.FullscreenExit
import androidx.compose.material.icons.rounded.Lock
import androidx.compose.material.icons.rounded.LockOpen
import androidx.compose.material.icons.rounded.Pause
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.SkipNext
import androidx.compose.material.icons.rounded.Stop
import androidx.compose.material.icons.rounded.VisibilityOff
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.foundation.text.KeyboardOptions
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import coil.compose.AsyncImage
import gg.rooftop.Rooftop.core.model.Channel
import gg.rooftop.Rooftop.core.model.WatchQueueItem
import gg.rooftop.Rooftop.core.model.WatchState
import gg.rooftop.Rooftop.core.model.watchExternalUrl
import gg.rooftop.Rooftop.core.watch.WatchOp
import gg.rooftop.Rooftop.core.watch.WatchTrouble
import gg.rooftop.Rooftop.core.watch.controlsWatch
import gg.rooftop.Rooftop.core.watch.fitsPlayer
import gg.rooftop.Rooftop.core.watch.hasTransport
import gg.rooftop.Rooftop.core.watch.isClip
import gg.rooftop.Rooftop.core.watch.isPlayable
import gg.rooftop.Rooftop.core.watch.isTwitch
import gg.rooftop.Rooftop.core.watch.leadsWatch
import gg.rooftop.Rooftop.core.watch.watchPositionMs
import gg.rooftop.Rooftop.core.watch.watchThumbnailUrl
import gg.rooftop.Rooftop.ui.components.CardButton
import gg.rooftop.Rooftop.ui.components.Kind
import gg.rooftop.Rooftop.ui.components.Section
import gg.rooftop.Rooftop.ui.components.Sheet
import gg.rooftop.Rooftop.ui.components.SheetButton
import gg.rooftop.Rooftop.ui.components.SheetField
import gg.rooftop.Rooftop.ui.components.openWebLink
import gg.rooftop.Rooftop.ui.i18n.UiStrings
import gg.rooftop.Rooftop.ui.i18n.WatchWords
import gg.rooftop.Rooftop.ui.i18n.watchWordsFor
import gg.rooftop.Rooftop.ui.theme.LocalRooftopPalette
import kotlinx.coroutines.delay

/** The least height given to each player, by its own rules (`fitsPlayer`). */
private val YOUTUBE_MIN = 200.dp
private val TWITCH_MIN_HEIGHT = 300.dp

/** All a piece of the stage needs to know of the room's video. */
internal class WatchView(
    val room: Channel,
    val video: WatchState,
    val here: WatchHere,
    val deafened: Boolean,
    /** A phone call holds ours. */
    val phoneHeld: Boolean,
    val together: WatchTogether,
    val words: WatchWords,
    val strings: UiStrings,
) {
    val leads = leadsWatch(room)
    val controls = controlsWatch(room)
    val silent = here.muted || here.volume == 0 || deafened
}

internal class WatchOpen(val player: WatchPlayer, val trouble: WatchTrouble?)

/**
 * The player of a video one chose to see, kept from the room to full screen and back. Closed with the screen that shows
 * it: neither official player may play unseen, and a web view is the heaviest thing a call could leave behind.
 */
@Composable
internal fun rememberWatchPlayer(view: WatchView?, siteUrl: String): WatchOpen? {
    if (view == null || !view.here.joined || !isPlayable(view.video.provider, view.video.kind, view.video.videoId)) return null
    val context = LocalContext.current
    val together = view.together
    var trouble by remember { mutableStateOf<WatchTrouble?>(null) }
    val player = remember(together, siteUrl) { WatchPlayer(context, siteUrl, together::send, together::sound, together::quieted, { trouble = it }, together::startedHere) }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    DisposableEffect(player) { onDispose { player.close() } }
    // During a phone call too, nothing plays. Once it ends, the observer is told where the screen is, and the video comes back if it shows.
    DisposableEffect(player, lifecycle, view.phoneHeld) {
        if (view.phoneHeld) player.hidden()
        val seen = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_STOP) player.hidden() else if (event == Lifecycle.Event.ON_START && !view.phoneHeld) player.shown()
        }
        lifecycle.addObserver(seen)
        onDispose {
            lifecycle.removeObserver(seen)
        }
    }
    LaunchedEffect(player, view.here.volume, view.here.muted, view.deafened) { player.sync.sound(view.here.volume, view.here.muted, view.deafened) }
    LaunchedEffect(player, lifecycle) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (true) {
                delay(1_000)
                player.sync.tick()
            }
        }
    }
    val screen = LocalView.current
    DisposableEffect(screen, view.video.playing) {
        screen.keepScreenOn = view.video.playing
        onDispose { screen.keepScreenOn = false }
    }
    return WatchOpen(player, trouble)
}

@Composable
private fun WatchFrame(view: WatchView, open: WatchOpen, modifier: Modifier, onFullscreen: (() -> Unit)?) {
    val words = view.words
    BoxWithConstraints(modifier.background(Color.Black), contentAlignment = Alignment.Center) {
        val fits = fitsPlayer(view.video.provider, maxWidth.value, maxHeight.value)
        val player = open.player
        LaunchedEffect(player, view.video, view.controls, fits) { player.sync.show(view.video.takeIf { fits }, view.controls) }
        val trouble = open.trouble
        when {
            !fits -> WatchNote(view, view.video.title, if (view.video.isTwitch) words.tooSmall else words.tooSmallYouTube) {
                if (onFullscreen != null) CardButton(words.fullscreen, icon = Icons.Rounded.Fullscreen, main = true, onClick = onFullscreen)
            }
            view.video.isClip && view.silent -> WatchNote(view, view.video.title, if (view.deafened) words.clipDeafened else words.clipSilent) {}
            else -> {
                AndroidView(
                    factory = { FrameLayout(it) },
                    update = player::attach,
                    onRelease = player::detach,
                    modifier = Modifier.fillMaxSize().semantics { contentDescription = view.video.title },
                )
                if (trouble != null) {
                    val title = if (trouble.held) words.held else if (view.video.isTwitch) view.strings.errorGeneric else if (trouble.blocked) words.blocked else words.stopped
                    val about = if (trouble.held) words.heldAbout else if (view.video.isTwitch) null else if (trouble.blocked) words.blockedAbout else words.stoppedAbout.replace("{0}", trouble.detail)
                    WatchNote(view, title, about) { CardButton(view.strings.retry, icon = Icons.Rounded.Refresh, main = true, onClick = player.sync::again) }
                }
            }
        }
    }
}

/** In place of the player: why it is not there, and the way to the video outside. */
@Composable
private fun WatchNote(view: WatchView, title: String, about: String?, action: @Composable () -> Unit) {
    val p = LocalRooftopPalette.current
    val context = LocalContext.current
    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterVertically),
        modifier = Modifier.fillMaxSize().background(p.s0).verticalScroll(rememberScrollState()).padding(horizontal = 20.dp, vertical = 12.dp),
    ) {
        Text(title, color = p.t1, fontSize = 15.sp, fontWeight = FontWeight.SemiBold, textAlign = TextAlign.Center, maxLines = 2, overflow = TextOverflow.Ellipsis)
        if (about != null) Text(about, color = p.t2, fontSize = 13.sp, textAlign = TextAlign.Center)
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.horizontalScroll(rememberScrollState())) {
            action()
            CardButton(if (view.video.isTwitch) view.words.openTwitch else view.words.openYouTube) { openOutside(context, view.video) }
        }
    }
}

private fun openOutside(context: Context, video: WatchState) {
    val at = watchPositionMs(video, System.currentTimeMillis()) / 1000
    val link = watchExternalUrl(video) ?: return
    openWebLink(context, if (!video.isTwitch && at > 1) "$link&t=${at}s" else link)
}

/** What the room watches, in the room: the player for who chose it, and « Regarder » for the others. */
@Composable
internal fun WatchPanel(view: WatchView, open: WatchOpen?, onFullscreen: () -> Unit, onQueue: () -> Unit) {
    val p = LocalRooftopPalette.current
    val words = view.words
    val video = view.video
    Column(Modifier.fillMaxWidth().background(p.s1)) {
        if (open != null) {
            // Never the whole screen of a phone held sideways, never under what the player asks for.
            val least: Dp = if (video.isTwitch) TWITCH_MIN_HEIGHT else YOUTUBE_MIN
            val most = (LocalConfiguration.current.screenHeightDp * 0.42f).dp.coerceAtLeast(least)
            BoxWithConstraints(Modifier.fillMaxWidth().background(Color.Black)) {
                WatchFrame(view, open, Modifier.fillMaxWidth().height((maxWidth * 9 / 16).coerceIn(least, most)), onFullscreen)
            }
        }
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
            modifier = Modifier.fillMaxWidth().padding(start = 14.dp, end = 6.dp, top = 8.dp, bottom = if (open == null) 8.dp else 0.dp),
        ) {
            Column(Modifier.weight(1f)) {
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text(badgeOf(video), color = p.accentSoft, fontSize = 11.sp, fontWeight = FontWeight.Bold)
                    Text(
                        if (open == null) "${words.running} · ${words.by} ${video.by}" else "${momentOf(video, words)} · ${words.by} ${video.by}",
                        color = p.t3, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis,
                    )
                }
                Text(video.title, color = p.t1, fontSize = 14.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            if (view.leads) {
                Act(if (video.hostOnly) Icons.Rounded.Lock else Icons.Rounded.LockOpen, if (video.hostOnly) words.lockedAbout else words.unlockedAbout, on = video.hostOnly) {
                    view.together.send(WatchOp.HostOnly(!video.hostOnly))
                }
            } else if (!view.controls) {
                Icon(Icons.Rounded.Lock, contentDescription = null, tint = p.amber, modifier = Modifier.size(14.dp))
                Text(words.hostOnly, color = p.amber, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
            }
            if (open == null) CardButton(words.watch, icon = Icons.Rounded.PlayArrow, main = true, onClick = view.together::join)
        }
        if (open != null) {
            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = 4.dp)) {
                Transport(view, open)
                if (view.controls && video.queue.isNotEmpty()) {
                    CardButton("${words.skip} (${video.queue.size})", Modifier.semantics { contentDescription = words.skipAbout }, Icons.Rounded.SkipNext) { view.together.send(WatchOp.Next()) }
                }
                Act(Icons.AutoMirrored.Rounded.QueueMusic, if (video.queue.isEmpty()) words.change else "${words.queue} (${video.queue.size})", onClick = onQueue)
                Act(Icons.Rounded.Fullscreen, words.fullscreen, onClick = onFullscreen)
                if (video.isTwitch && !video.isClip) Act(Icons.Rounded.Refresh, if (video.hasTransport) words.resyncVod else words.resyncLive, onClick = open.player.sync::again)
                if (video.isTwitch) {
                    val context = LocalContext.current
                    Act(Icons.AutoMirrored.Rounded.OpenInNew, words.openTwitch) { openOutside(context, video) }
                }
                Act(Icons.Rounded.VisibilityOff, words.hide, onClick = view.together::hide)
            }
        }
    }
}

private fun badgeOf(video: WatchState): String = when {
    !video.isTwitch -> if (video.live) "LIVE" else "WATCH"
    video.kind == "vod" -> "TWITCH VOD"
    video.isClip -> "TWITCH CLIP"
    else -> "TWITCH LIVE"
}

@Composable
private fun momentOf(video: WatchState, words: WatchWords): String {
    if (video.live) return words.live
    if (video.isClip) return "Clip"
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(video.playing, video.updatedAt, lifecycle) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            do {
                now = System.currentTimeMillis()
                delay(1_000)
            } while (video.playing)
        }
    }
    return watchTime(watchPositionMs(video, now))
}

/** « 1:02:03 », or « 2:03 » under an hour. */
internal fun watchTime(ms: Long): String {
    val sec = ms.coerceAtLeast(0) / 1000
    fun two(n: Long) = n.toString().padStart(2, '0')
    return if (sec >= 3600) "${sec / 3600}:${two(sec % 3600 / 60)}:${two(sec % 60)}" else "${sec / 60}:${two(sec % 60)}"
}

@Composable
private fun Act(icon: ImageVector, label: String, on: Boolean = false, onClick: () -> Unit) {
    val p = LocalRooftopPalette.current
    IconButton(onClick = onClick) { Icon(icon, contentDescription = label, tint = if (on) p.amber else p.t1, modifier = Modifier.size(22.dp)) }
}

/** « Lecture » or « Pause », and one's own sound. */
@Composable
private fun Transport(view: WatchView, open: WatchOpen) {
    val words = view.words
    val video = view.video
    if (view.controls) {
        if (video.hasTransport) {
            Act(if (video.playing) Icons.Rounded.Pause else Icons.Rounded.PlayArrow, if (video.playing) words.pause else words.play) {
                val at = open.player.sync.localMs()
                view.together.send(if (video.playing) WatchOp.Pause(at) else WatchOp.Play(at))
            }
        }
    }
    Sound(view)
}

@Composable
private fun Sound(view: WatchView) {
    val words = view.words
    val label = if (view.deafened) words.clipDeafened else if (view.silent) words.soundOn else words.soundOff
    Act(if (view.silent) Icons.AutoMirrored.Rounded.VolumeOff else Icons.AutoMirrored.Rounded.VolumeUp, label, onClick = view.together::toggleMute)
}

private tailrec fun Context.activity(): Activity? = when (this) {
    is Activity -> this
    is ContextWrapper -> baseContext.activity()
    else -> null
}

/** The player over the whole screen, sideways. Its buttons are beside it: nothing may cover an official player. */
@Composable
internal fun WatchFullscreen(view: WatchView, open: WatchOpen, onClose: () -> Unit) {
    val activity = LocalContext.current.activity()
    BackHandler(onBack = onClose)
    DisposableEffect(activity) {
        val before = activity?.requestedOrientation ?: ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
        activity?.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
        val bars = activity?.window?.let { WindowCompat.getInsetsController(it, it.decorView) }
        bars?.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        bars?.hide(WindowInsetsCompat.Type.systemBars())
        onDispose {
            bars?.show(WindowInsetsCompat.Type.systemBars())
            activity?.requestedOrientation = before
        }
    }
    val buttons = @Composable {
        Act(Icons.Rounded.FullscreenExit, view.words.exitFullscreen, onClick = onClose)
        Transport(view, open)
    }
    BoxWithConstraints(Modifier.fillMaxSize().background(LocalRooftopPalette.current.s0)) {
        // A phone in two halves, or held upright by its own settings, stays tall.
        if (maxWidth > maxHeight) {
            Row(Modifier.fillMaxSize()) {
                WatchFrame(view, open, Modifier.weight(1f).fillMaxHeight(), null)
                Column(Modifier.fillMaxHeight().navigationBarsPadding(), verticalArrangement = Arrangement.Center) { buttons() }
            }
        } else {
            Column(Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding()) {
                WatchFrame(view, open, Modifier.weight(1f).fillMaxWidth(), null)
                Row { buttons() }
            }
        }
    }
}

/** What to watch, what comes next, one's own volume, and the end: for oneself, or for the whole room. */
@Composable
internal fun WatchChoices(
    room: Channel,
    ownerName: String?,
    here: WatchHere,
    deafened: Boolean,
    together: WatchTogether,
    strings: UiStrings,
    onClose: () -> Unit,
) {
    val p = LocalRooftopPalette.current
    val words = watchWordsFor(strings)
    val video = room.watch
    val controls = controlsWatch(room)
    // The video hidden here, who does not lead leaves it to those who watch.
    val acts = controls && (video == null || here.joined || leadsWatch(room))
    var link by rememberSaveable { mutableStateOf("") }
    fun submit(start: Boolean) = together.submit(link, start) {
        link = ""
        onClose()
    }
    Sheet(words.title, strings.close, onClose) {
        if (video == null) Text(words.about, color = p.t2, fontSize = 14.sp)
        if (!controls) Text(ownerName?.let { words.onlyHost.replace("{0}", it) } ?: words.onlyLeads, color = p.amber, fontSize = 14.sp)
        if (acts) {
            SheetField(link, words.linkHint, { link = it }, keyboard = KeyboardOptions(keyboardType = KeyboardType.Uri, imeAction = ImeAction.Go), onDone = { if (link.isNotBlank()) submit(start = true) })
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                if (video != null) SheetButton(words.add, modifier = Modifier.weight(1f), enabled = link.isNotBlank()) { submit(start = false) }
                SheetButton(if (video != null) words.playNow else words.start, Icons.Rounded.PlayArrow, Kind.MAIN, Modifier.weight(1f), enabled = link.isNotBlank()) { submit(start = true) }
            }
        }
        if (video == null) return@Sheet
        if (here.joined) {
            Section(words.volume) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    val silent = here.muted || deafened
                    Act(
                        if (silent || here.volume == 0) Icons.AutoMirrored.Rounded.VolumeOff else Icons.AutoMirrored.Rounded.VolumeUp,
                        if (deafened) words.clipDeafened else if (silent || here.volume == 0) words.soundOn else words.soundOff,
                        onClick = together::toggleMute,
                    )
                    Slider(
                        value = if (silent) 0f else here.volume.toFloat(),
                        onValueChange = { together.sound(it.toInt(), it.toInt() == 0) },
                        valueRange = 0f..100f,
                        enabled = !deafened,
                        colors = SliderDefaults.colors(thumbColor = p.accent, activeTrackColor = p.accent, inactiveTrackColor = p.s3),
                        modifier = Modifier.weight(1f).semantics { contentDescription = words.volume },
                    )
                    Text("${if (silent) 0 else here.volume} %", color = p.t2, fontSize = 13.sp, modifier = Modifier.padding(start = 10.dp))
                }
            }
        }
        if (video.queue.isNotEmpty()) {
            Section("${words.upNext} (${video.queue.size})") {
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    video.queue.forEach { item -> Queued(item, words, onRemove = if (acts) ({ together.send(WatchOp.Remove(item.id)) }) else null) }
                }
            }
        }
        val wide = Modifier.fillMaxWidth()
        if (here.joined) {
            SheetButton(words.hide, Icons.Rounded.VisibilityOff, modifier = wide) { together.hide(); onClose() }
        } else {
            SheetButton(words.watch, Icons.Rounded.PlayArrow, Kind.MAIN, wide) { together.join(); onClose() }
        }
        if (acts) SheetButton(words.stopAll, Icons.Rounded.Stop, Kind.DANGER, wide) { together.send(WatchOp.Stop); onClose() }
    }
}

@Composable
private fun Queued(item: WatchQueueItem, words: WatchWords, onRemove: (() -> Unit)?) {
    val p = LocalRooftopPalette.current
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        AsyncImage(
            model = watchThumbnailUrl(item.provider, item.kind, item.videoId),
            contentDescription = null,
            contentScale = ContentScale.Crop,
            modifier = Modifier.size(width = 64.dp, height = 36.dp).clip(RoundedCornerShape(6.dp)).background(p.s2),
        )
        Column(Modifier.weight(1f)) {
            Text(item.title, color = p.t1, fontSize = 14.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text("${words.addedBy} ${item.addedBy}", color = p.t3, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        if (onRemove != null) Act(Icons.Rounded.Delete, "${words.remove} ${item.title}", onClick = onRemove)
    }
}
