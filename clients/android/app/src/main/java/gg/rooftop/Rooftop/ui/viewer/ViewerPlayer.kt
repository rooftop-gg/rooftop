package gg.rooftop.Rooftop.ui.viewer

import android.view.TextureView
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Pause
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Slider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.VideoSize
import androidx.media3.exoplayer.ExoPlayer
import gg.rooftop.Rooftop.ui.i18n.ViewerWords
import gg.rooftop.Rooftop.ui.theme.LocalRooftopPalette
import java.util.Locale
import kotlinx.coroutines.delay

private val SPEEDS = listOf(1f, 1.5f, 2f, 0.5f)

internal fun viewerNextSpeed(now: Float): Float = SPEEDS[(SPEEDS.indexOf(now) + 1) % SPEEDS.size]

internal fun viewerSpeedLabel(speed: Float): String = (if (speed % 1f == 0f) speed.toInt().toString() else speed.toString()) + "×"

/** « 0:12 », « 1:02:09 ». */
internal fun viewerClock(ms: Long): String {
    val s = ms.coerceAtLeast(0) / 1000
    return if (s >= 3600) String.format(Locale.ROOT, "%d:%02d:%02d", s / 3600, s / 60 % 60, s % 60) else String.format(Locale.ROOT, "%d:%02d", s / 60, s % 60)
}

/** What plays, and what its buttons show of it. */
@Stable
internal class ViewerPlayer(val player: ExoPlayer) {
    var plays by mutableStateOf(false)
    var waits by mutableStateOf(true)
    var drawn by mutableStateOf(false)
    var failed by mutableStateOf(false)
    var size by mutableStateOf(0 to 0)
    var at by mutableLongStateOf(0L)
    var length by mutableLongStateOf(0L)
    var speed by mutableFloatStateOf(1f)

    fun toggle() {
        if (player.playbackState == Player.STATE_ENDED) player.seekTo(0)
        player.playWhenReady = !plays
    }

    fun seek(to: Long) {
        at = to
        player.seekTo(to)
    }

    fun faster() {
        speed = viewerNextSpeed(speed)
        player.setPlaybackSpeed(speed)
    }
}

/** Plays [source], an address or a file of the phone, as soon as it is shown. */
@Composable
internal fun rememberViewerPlayer(source: String, onFailed: (Int) -> Unit): ViewerPlayer {
    val context = LocalContext.current
    val view = LocalView.current
    val held = remember(source) {
        ViewerPlayer(ExoPlayer.Builder(context).build().apply { setMediaItem(MediaItem.fromUri(source)); prepare() })
    }
    val player = held.player
    DisposableEffect(player) {
        player.addListener(object : Player.Listener {
            override fun onEvents(p: Player, events: Player.Events) {
                held.plays = p.playWhenReady && p.playbackState != Player.STATE_ENDED
                held.waits = p.playbackState == Player.STATE_BUFFERING
                held.length = p.duration.coerceAtLeast(0)
            }

            override fun onIsPlayingChanged(isPlaying: Boolean) {
                view.keepScreenOn = isPlaying
            }

            override fun onVideoSizeChanged(videoSize: VideoSize) {
                if (videoSize.width > 0) held.size = (videoSize.width * videoSize.pixelWidthHeightRatio).toInt() to videoSize.height
            }

            override fun onRenderedFirstFrame() {
                held.drawn = true
            }

            override fun onPlayerError(error: PlaybackException) {
                held.failed = true
                onFailed(error.errorCode)
            }
        })
        onDispose {
            view.keepScreenOn = false
            player.release()
        }
    }
    // Out of sight it waits, and goes on from there when the app is back.
    var playing by remember(player) { mutableStateOf(true) }
    LifecycleStartEffect(player) {
        player.playWhenReady = playing
        onStopOrDispose {
            playing = player.playWhenReady
            player.pause()
        }
    }
    LaunchedEffect(held.plays) {
        while (true) {
            held.at = player.currentPosition
            if (!held.plays) break
            delay(200)
        }
    }
    return held
}

/** The picture of the video: a texture, which follows the finger and fades, as a surface of its own does not. */
@Composable
internal fun ViewerVideoPicture(held: ViewerPlayer, modifier: Modifier) {
    AndroidView(
        factory = { TextureView(it) },
        update = { held.player.setVideoTextureView(it) },
        onRelease = { held.player.clearVideoTextureView(it) },
        modifier = modifier,
    )
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ViewerPlayBar(held: ViewerPlayer, words: ViewerWords) {
    val p = LocalRooftopPalette.current
    var pulled by remember(held) { mutableStateOf<Float?>(null) }
    val length = held.length.coerceAtLeast(1)
    val at = pulled ?: (held.at.toFloat() / length).coerceIn(0f, 1f)
    Row(modifier = Modifier.fillMaxWidth().padding(horizontal = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        IconButton(onClick = held::toggle) {
            Icon(if (held.plays) Icons.Rounded.Pause else Icons.Rounded.PlayArrow, contentDescription = if (held.plays) words.pause else words.play, tint = Color.White)
        }
        Clock(viewerClock((at * length).toLong()))
        Slider(
            value = at,
            onValueChange = { pulled = it },
            onValueChangeFinished = { pulled?.let { held.seek((it * length).toLong()) }; pulled = null },
            enabled = held.length > 0,
            thumb = { Box(Modifier.size(14.dp).background(Color.White, CircleShape)) },
            track = {
                Box(Modifier.fillMaxWidth().height(4.dp).clip(CircleShape).background(Color.White.copy(alpha = 0.25f))) {
                    Box(Modifier.fillMaxWidth(at).height(4.dp).background(p.accentSoft))
                }
            },
            interactionSource = remember { MutableInteractionSource() },
            modifier = Modifier.weight(1f).padding(horizontal = 8.dp).semantics { contentDescription = words.position },
        )
        Clock(viewerClock(held.length))
        Text(
            text = viewerSpeedLabel(held.speed),
            color = Color.White,
            fontSize = 13.sp,
            fontWeight = FontWeight.SemiBold,
            textAlign = TextAlign.Center,
            modifier = Modifier
                .clip(CircleShape)
                .clickable(role = Role.Button, onClickLabel = words.speed, onClick = held::faster)
                .widthIn(min = 48.dp)
                .heightIn(min = 48.dp)
                .padding(vertical = 15.dp),
        )
    }
}

@Composable
private fun Clock(text: String) {
    Text(text, color = Color.White, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, style = TABULAR)
}

/** Figures of one width: the bar beside them does not tremble. */
private val TABULAR = TextStyle(fontFeatureSettings = "tnum")
