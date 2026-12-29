package gg.rooftop.Rooftop.ui.viewer

import android.net.Uri
import android.os.Build
import android.view.ViewGroup
import android.view.WindowManager
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.AnimationState
import androidx.compose.animation.core.DecayAnimationSpec
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.VectorConverter
import androidx.compose.animation.core.animate
import androidx.compose.animation.core.animateDecay
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.splineBasedDecay
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.calculateCentroid
import androidx.compose.foundation.gestures.calculatePan
import androidx.compose.foundation.gestures.calculateZoom
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.systemBarsIgnoringVisibility
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.calculateEndPadding
import androidx.compose.foundation.layout.calculateStartPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Audiotrack
import androidx.compose.material.icons.rounded.CheckBox
import androidx.compose.material.icons.rounded.CheckBoxOutlineBlank
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.Code
import androidx.compose.material.icons.rounded.ContentCopy
import androidx.compose.material.icons.rounded.Description
import androidx.compose.material.icons.rounded.Download
import androidx.compose.material.icons.rounded.Share
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.FilterQuality
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.PointerInputScope
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChanged
import androidx.compose.ui.input.pointer.util.VelocityTracker
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.DialogWindowProvider
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import coil.compose.AsyncImage
import gg.rooftop.Rooftop.core.net.AndroidErrorReporter
import gg.rooftop.Rooftop.ui.components.LIGHTBOX_IMAGE_MAX_PX
import gg.rooftop.Rooftop.ui.components.rememberBoundedImageRequest
import gg.rooftop.Rooftop.ui.components.rememberGifImageLoader
import gg.rooftop.Rooftop.ui.i18n.ViewerWords
import gg.rooftop.Rooftop.ui.theme.LocalRooftopPalette
import java.io.File
import kotlin.math.roundToInt
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

private val TOP_BAR = 64.dp
private val BOTTOM_BAR = 76.dp
private val PAGE_GAP = 10.dp

/** Where everything stands: the file under the fingers, the album as it turns, and the whole as it is pulled away. */
@Stable
private class ViewerStage(start: Int, private val count: Int, private val density: Float, private val scope: CoroutineScope, private val close: () -> Unit) {
    var index by mutableIntStateOf(start)
    val rooms = mutableStateMapOf<Int, ViewerRoom>()
    var place by mutableStateOf(ViewerPlace())
    var turn by mutableFloatStateOf(0f)
    var drop by mutableFloatStateOf(0f)
    var leaving by mutableFloatStateOf(1f)
    var width = 0f
    var height = 0f
    private var moves: Job? = null

    val room: ViewerRoom? get() = rooms[index]
    val shade: Float get() = viewerShade(drop, density) * leaving

    fun placeOf(page: Int): ViewerPlace = if (page == index) place else rooms[page]?.rest() ?: ViewerPlace()

    /** A file said its size, or the screen turned. */
    fun fits(page: Int, room: ViewerRoom) {
        val before = rooms.put(page, room)
        if (page == index) place = if (before != null && place.zoomed) room.kept(place) else room.rest()
    }

    /** A finger stops what moves by itself, a file on its way out excepted. */
    fun hold(): Boolean {
        if (leaving < 1f) return false
        moves?.cancel()
        return true
    }

    fun pull(dx: Float) {
        turn = viewerPull(index, count, dx)
    }

    private fun go(move: suspend CoroutineScope.() -> Unit) {
        moves?.cancel()
        moves = scope.launch(block = move)
    }

    fun tapTwice(at: Offset) {
        val room = room ?: return
        val from = place
        val to = room.tappedTwice(from, at.x, at.y)
        go { animate(0f, 1f, animationSpec = tween(220)) { t, _ -> place = ViewerPlace(from.scale + (to.scale - from.scale) * t, from.x + (to.x - from.x) * t, from.y + (to.y - from.y) * t) } }
    }

    /** The file goes on by itself, and stops at its edges. */
    fun fling(speed: Offset, decay: DecayAnimationSpec<Offset>) {
        val room = room ?: return
        go {
            var last = Offset.Zero
            AnimationState(Offset.VectorConverter, Offset.Zero, speed).animateDecay(decay) {
                val before = place
                place = room.moved(before, value.x - last.x, value.y - last.y)
                val went = value != last
                last = value
                if (went && place == before) cancelAnimation()
            }
        }
    }

    fun land(speed: Float) = turnTo(viewerLanding(index, count, turn, speed, width, density), speed)

    fun turnTo(to: Int, speed: Float = 0f) {
        // The next one is at hand at once, wherever it still is on the screen: a second swipe turns from there.
        if (to != index) {
            turn += (to - index) * (width + PAGE_GAP.value * density)
            index = to
            place = rooms[to]?.rest() ?: ViewerPlace()
        }
        go { animate(turn, 0f, speed, spring(stiffness = Spring.StiffnessMediumLow, visibilityThreshold = 1f)) { v, _ -> turn = v } }
    }

    fun release(speed: Float) {
        if (!viewerCloses(drop, speed, density)) {
            go { animate(drop, 0f, speed, spring(Spring.DampingRatioLowBouncy, Spring.StiffnessMedium)) { v, _ -> drop = v } }
            return
        }
        val from = drop
        val to = if (drop > 0) height else -height
        go {
            animate(0f, 1f, animationSpec = tween(180)) { t, _ -> drop = from + (to - from) * t; leaving = 1f - t }
            close()
        }
    }
}

/**
 * A picture, a video, a PDF or a text in full, over the app: the same window for all. Its name is at the top, what one
 * does with it at the bottom.
 */
@Composable
fun ViewerScreen(
    album: ViewerAlbum,
    words: ViewerWords,
    closeLabel: String,
    fetch: suspend (ViewerItem, File) -> Boolean,
    onClose: () -> Unit,
) {
    Dialog(onDismissRequest = onClose, properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
        val window = (LocalView.current.parent as? DialogWindowProvider)?.window
        val context = LocalContext.current
        val scope = rememberCoroutineScope()
        val density = LocalDensity.current
        val currentClose by rememberUpdatedState(onClose)
        val stage = remember(album) { ViewerStage(album.start, album.items.size, density.density, scope) { currentClose() } }
        val currentFetch by rememberUpdatedState(fetch)
        val files = remember(album) { ViewerFiles(context.cacheDir) { item, to -> currentFetch(item, to) } }
        DisposableEffect(files) { onDispose { Thread { files.close() }.start() } }

        var bars by remember { mutableStateOf(true) }
        val item = album.items[stage.index]
        // What the file at hand turned out to be: its words, once read, and whether it could be shown at all.
        var text by remember(item) { mutableStateOf<String?>(null) }
        var showRawMarkdown by remember(item) { mutableStateOf(false) }
        var page by remember(item) { mutableStateOf<Pair<Int, Int>?>(null) }
        var player by remember(item) { mutableStateOf<ViewerPlayer?>(null) }

        DisposableEffect(window) {
            window?.apply {
                setLayout(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
                setDimAmount(0f)
                if (Build.VERSION.SDK_INT >= 28) attributes = attributes.apply { layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES }
            }
            onDispose { }
        }
        LaunchedEffect(window, bars) {
            val shown = window?.let { WindowCompat.getInsetsController(it, it.decorView) } ?: return@LaunchedEffect
            shown.isAppearanceLightStatusBars = false
            shown.isAppearanceLightNavigationBars = false
            shown.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            if (bars) shown.show(WindowInsetsCompat.Type.systemBars()) else shown.hide(WindowInsetsCompat.Type.systemBars())
        }

        @OptIn(ExperimentalLayoutApi::class)
        val insets = WindowInsets.systemBarsIgnoringVisibility.asPaddingValues()
        val side = LocalLayoutDirection.current
        val room = PaddingValues(
            start = insets.calculateStartPadding(side),
            end = insets.calculateEndPadding(side),
            top = insets.calculateTopPadding() + TOP_BAR,
            bottom = insets.calculateBottomPadding() + BOTTOM_BAR,
        )
        val decay = remember(density) { splineBasedDecay<Offset>(density) }
        val scrolls = item.kind == ViewerKind.PDF
        val named = listOfNotNull(item.alt?.takeIf { it.isNotBlank() } ?: item.title(words), page?.let { words.paged(it.first, it.second) }).joinToString(", ")

        Box(Modifier.fillMaxSize().graphicsLayer { alpha = stage.shade }.background(Color.Black))
        BoxWithConstraints(
            Modifier
                .fillMaxSize()
                .semantics {
                    contentDescription = named
                    onClick(words.bars) { bars = !bars; true }
                    customActions = listOfNotNull(
                        CustomAccessibilityAction(words.previous) { stage.turnTo(stage.index - 1); true }.takeIf { stage.index > 0 },
                        CustomAccessibilityAction(words.next) { stage.turnTo(stage.index + 1); true }.takeIf { stage.index < album.items.lastIndex },
                        CustomAccessibilityAction(words.zoom) { stage.tapTwice(Offset(stage.width / 2, stage.height / 2)); true }.takeIf { stage.room != null },
                    )
                }
                .pointerInput(stage, item) { if (item.kind != ViewerKind.TEXT) viewerFingers(stage, album.items.size > 1, scrolls) { stage.fling(it, decay) } }
                .pointerInput(stage, item) {
                    detectTapGestures(
                        onDoubleTap = if (item.kind == ViewerKind.TEXT || item.kind == ViewerKind.OTHER || item.kind == ViewerKind.AUDIO) null else { at -> stage.tapTwice(at) },
                        onTap = { bars = !bars },
                    )
                },
        ) {
            stage.width = constraints.maxWidth.toFloat()
            stage.height = constraints.maxHeight.toFloat()
            // The next ones wait on each side, ready to be pulled in.
            for (i in (stage.index - 1).coerceAtLeast(0)..(stage.index + 1).coerceAtMost(album.items.lastIndex)) {
                key(album.items[i].id) {
                    val one = album.items[i]
                    val shift = { (i - stage.index) * (stage.width + PAGE_GAP.value * density.density) + stage.turn }
                    Box(Modifier.fillMaxSize().graphicsLayer { translationX = shift(); translationY = stage.drop }) {
                        when (one.kind) {
                            ViewerKind.IMAGE -> PicturePage(one, i, stage, files, words)
                            ViewerKind.VIDEO, ViewerKind.AUDIO -> VideoPage(one, i, stage, files, words, onPlayer = { if (i == stage.index) player = it })
                            ViewerKind.PDF -> PdfPage(one, i, stage, files, room, words) { at, of -> page = at to of }
                            ViewerKind.TEXT -> TextPage(one, files, room, words, showRaw = if (i == stage.index) showRawMarkdown else false) { text = it }
                            ViewerKind.OTHER -> Said(words.noPreview, Icons.Rounded.Description)
                        }
                    }
                }
            }
        }

        AnimatedVisibility(bars, enter = fadeIn(), exit = fadeOut(), modifier = Modifier.graphicsLayer { alpha = barsAlpha(stage) }) {
            Box(Modifier.fillMaxSize()) {
                TopBar(
                    item, words, closeLabel, insets, onClose,
                    count = if (album.items.size > 1) stage.index to album.items.size else null,
                    markdownToggle = if (item.kind == ViewerKind.TEXT && item.isMarkdown && text != null) {
                        showRawMarkdown to { showRawMarkdown = !showRawMarkdown }
                    } else null,
                    modifier = Modifier.align(Alignment.TopCenter).pointerInput(stage) { viewerFingers(stage, many = false, scrolls = false, closesOnly = true) {} },
                )
                Column(Modifier.align(Alignment.BottomCenter).fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
                    BottomBar(item, text, files, words, insets) {
                        player?.takeIf { !it.failed }?.let { ViewerPlayBar(it, words) }
                        page?.takeIf { it.second > 1 }?.let { Pill("${it.first} / ${it.second}", Modifier.padding(bottom = 12.dp).clearAndSetSemantics { }) }
                        if (album.items.size > 1) Dots(stage.index, album.items.size)
                    }
                }
            }
        }
    }
}

private fun barsAlpha(stage: ViewerStage): Float = ((stage.shade - 0.6f) / 0.4f).coerceIn(0f, 1f)

/** One finger or two on the file. What the gesture is gets settled once, at its start; two fingers always zoom. */
private suspend fun PointerInputScope.viewerFingers(stage: ViewerStage, many: Boolean, scrolls: Boolean, closesOnly: Boolean = false, onFling: (Offset) -> Unit) = awaitEachGesture {
    val first = awaitFirstDown(requireUnconsumed = false)
    if (!stage.hold()) return@awaitEachGesture
    val speed = VelocityTracker()
    speed.addPosition(first.uptimeMillis, first.position)
    var travelled = Offset.Zero
    var pulled = stage.turn
    var move: ViewerMove? = null
    var fingers: Int
    do {
        val event = awaitPointerEvent()
        fingers = event.changes.count { it.pressed }
        val pan = event.calculatePan()
        travelled += pan
        val room = stage.room.takeIf { !closesOnly }
        if (move == null || (move == ViewerMove.PAN && fingers > 1)) {
            val found = viewerMoveOf(if (room == null) 1 else fingers, travelled.x, travelled.y, viewConfiguration.touchSlop, stage.place.zoomed && !closesOnly, many, scrolls && room != null)
            if (found != null) move = found
            // The file follows from where the finger was when it was understood: no jump.
            if (move != null) speed.resetTracking()
        } else when (move) {
            ViewerMove.ZOOM, ViewerMove.PAN -> room?.let {
                val at = event.calculateCentroid(useCurrent = false)
                val grown = if (at == Offset.Unspecified) stage.place else it.zoomed(stage.place, event.calculateZoom(), at.x, at.y)
                stage.place = it.moved(grown, pan.x, pan.y)
            }
            ViewerMove.TURN -> { pulled += pan.x; stage.pull(pulled) }
            ViewerMove.CLOSE -> stage.drop += pan.y
            else -> {}
        }
        // Only a finger that stays alone tells a speed.
        if (fingers == 1) event.changes.first { it.pressed }.let { speed.addPosition(it.uptimeMillis, it.position) } else if (fingers > 1) speed.resetTracking()
        if (move != null) event.changes.forEach { if (it.positionChanged()) it.consume() }
    } while (fingers > 0)
    val end = speed.calculateVelocity()
    when (move) {
        ViewerMove.ZOOM, ViewerMove.PAN -> onFling(Offset(end.x, end.y))
        ViewerMove.TURN -> stage.land(end.x)
        ViewerMove.CLOSE -> stage.release(end.y)
        // Held in the middle of a move, then let go without another.
        else -> { if (stage.turn != 0f) stage.land(0f); if (stage.drop != 0f) stage.release(0f) }
    }
}

/** The file in clear on the phone: null while it comes, then it or a failure. */
private sealed interface Had {
    data class Ready(val file: File) : Had
    data object Failed : Had
}

@Composable
private fun rememberFile(item: ViewerItem, files: ViewerFiles, wanted: Boolean = true): Had? =
    produceState<Had?>(null, item.id, wanted) {
        if (wanted) value = files.file(item)?.let { Had.Ready(it) } ?: Had.Failed.also { reportViewer("viewer_fetch_failed", item) }
    }.value

/** What failed and on what kind of file, never its name or its address. */
private fun reportViewer(what: String, item: ViewerItem, more: String = "") =
    AndroidErrorReporter.report("viewer", "$what kind=${item.kind.name.lowercase()} locked=${item.encrypted}$more")

@Composable
private fun PicturePage(item: ViewerItem, index: Int, stage: ViewerStage, files: ViewerFiles, words: ViewerWords) {
    val had = rememberFile(item, files, item.encrypted)
    var size by remember(item) { mutableStateOf(item.width to item.height) }
    var drawn by remember(item) { mutableStateOf(false) }
    var failed by remember(item) { mutableStateOf(false) }
    val source: Any? = if (item.encrypted) (had as? Had.Ready)?.file else item.url
    if (failed || had is Had.Failed) {
        Said(words.notShown)
        return
    }
    if (source != null) {
        Held(index, stage, size) {
            AsyncImage(
                model = rememberBoundedImageRequest(source, maxPx = LIGHTBOX_IMAGE_MAX_PX, crossfade = false),
                imageLoader = rememberGifImageLoader(),
                contentDescription = null,
                contentScale = ContentScale.Fit,
                filterQuality = FilterQuality.High,
                onSuccess = {
                    drawn = true
                    // What was drawn says the shape, turned as the camera held it.
                    val (w, h) = it.painter.intrinsicSize.let { s -> if (s.isUnspecifiedOrEmpty()) 0 to 0 else s.width.roundToInt() to s.height.roundToInt() }
                    if (w > 0 && h > 0) size = w to h
                },
                onError = {
                    failed = true
                    reportViewer("viewer_picture_failed", item)
                },
                modifier = Modifier.fillMaxSize(),
            )
        }
    }
    if (!drawn) Waiting()
}

private fun Size.isUnspecifiedOrEmpty() = this == Size.Unspecified || width <= 0f || height <= 0f

@Composable
private fun VideoPage(item: ViewerItem, index: Int, stage: ViewerStage, files: ViewerFiles, words: ViewerWords, onPlayer: (ViewerPlayer?) -> Unit) {
    val here = index == stage.index
    val had = rememberFile(item, files, item.encrypted && here)
    val source = if (item.encrypted) (had as? Had.Ready)?.file?.let { Uri.fromFile(it).toString() } else item.url
    if (had is Had.Failed) {
        Said(words.notPlayed)
        return
    }
    // Only the one in front plays.
    val held = if (here && source != null) rememberViewerPlayer(source) { code -> reportViewer("viewer_play_failed", item, " code=$code") } else null
    LaunchedEffect(held) { if (here) onPlayer(held) }
    if (held?.failed == true) {
        Said(words.notPlayed)
        return
    }
    if (item.kind == ViewerKind.AUDIO) {
        Said(item.title(words), Icons.Rounded.Audiotrack)
        return
    }
    Held(index, stage, held?.size?.takeIf { it.first > 0 } ?: (item.width to item.height)) {
        if (held != null) ViewerVideoPicture(held, Modifier.fillMaxSize())
        if (held?.drawn != true && item.poster != null) {
            AsyncImage(model = rememberBoundedImageRequest(item.poster, maxPx = LIGHTBOX_IMAGE_MAX_PX, crossfade = false), contentDescription = null, contentScale = ContentScale.Fit, modifier = Modifier.fillMaxSize())
        }
    }
    if (here && (held == null || held.waits)) Waiting()
}

/** A picture fitted in the screen, then moved and zoomed as the fingers say. */
@Composable
private fun Held(index: Int, stage: ViewerStage, size: Pair<Int, Int>, content: @Composable () -> Unit) {
    val density = LocalDensity.current
    BoxWithConstraints(Modifier.fillMaxSize()) {
        val room = remember(constraints, size) { ViewerRoom.of(constraints.maxWidth.toFloat(), constraints.maxHeight.toFloat(), size.first, size.second) }
        LaunchedEffect(room) { stage.fits(index, room) }
        CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Ltr) {
            Box(Modifier.fillMaxSize()) {
                Box(
                    Modifier
                        .size(with(density) { room.fileWidth.toDp() }, with(density) { room.fileHeight.toDp() })
                        .graphicsLayer {
                            // Until its size is known to the stage, it stands at rest.
                            val at = if (stage.rooms[index] == room) stage.placeOf(index) else room.rest()
                            transformOrigin = TransformOrigin(0f, 0f)
                            scaleX = at.scale
                            scaleY = at.scale
                            translationX = at.x
                            translationY = at.y
                        },
                ) { content() }
            }
        }
    }
}

@Composable
private fun PdfPage(item: ViewerItem, index: Int, stage: ViewerStage, files: ViewerFiles, bars: PaddingValues, words: ViewerWords, onPage: (Int, Int) -> Unit) {
    val had = rememberFile(item, files)
    var failed by remember(item) { mutableStateOf(false) }
    var book by remember(item) { mutableStateOf<PdfBook?>(null) }
    LaunchedEffect(had) {
        val file = (had as? Had.Ready)?.file ?: return@LaunchedEffect
        book = PdfBook.open(file)
        failed = book == null
        if (failed) reportViewer("viewer_pdf_failed", item)
    }
    val open = book
    DisposableEffect(open) { onDispose { open?.close() } }
    if (failed || had is Had.Failed) {
        Said(words.notShown)
        return
    }
    if (open == null) {
        Waiting()
        return
    }
    val density = LocalDensity.current
    BoxWithConstraints(Modifier.fillMaxSize()) {
        val width = constraints.maxWidth.toFloat()
        val height = constraints.maxHeight.toFloat()
        val top = with(density) { bars.calculateTopPadding().toPx() }
        // Under the last page, its number stands.
        val bottom = with(density) { (bars.calculateBottomPadding() + if (open.sizes.size > 1) 48.dp else 0.dp).toPx() }
        val pages = remember(open, width) { ViewerPages(open.sizes, width, with(density) { 8.dp.toPx() }) }
        val room = remember(pages, height, top, bottom) { ViewerRoom(width, height, width, pages.height, top, bottom) }
        LaunchedEffect(room) { stage.fits(index, room) }
        val drawn = remember(pages) { mutableStateMapOf<Int, ImageBitmap>() }
        var close by remember(pages) { mutableStateOf<List<PdfDetail>>(emptyList()) }
        val ready by remember(room) { derivedStateOf { stage.rooms[index] == room } }

        LaunchedEffect(pages, ready) {
            if (ready) snapshotFlow { pages.current(stage.place, height / 2) }.collect { onPage(it + 1, pages.tops.size) }
        }
        LaunchedEffect(pages, ready) {
            if (!ready) return@LaunchedEffect
            snapshotFlow { pages.seen(stage.place, height) }.collectLatest { seen ->
                if (seen.isEmpty()) return@collectLatest
                val near = (seen.first - 1).coerceAtLeast(0)..(seen.last + 1).coerceAtMost(pages.tops.lastIndex)
                drawn.keys.filter { it !in near }.forEach(drawn::remove)
                for (i in seen + (near - seen.toSet())) if (i !in drawn) open.page(i, width)?.let { drawn[i] = it }
            }
        }
        // Zoomed and still: what the screen shows is drawn again at its real size.
        LaunchedEffect(pages, ready) {
            if (!ready) return@LaunchedEffect
            snapshotFlow { stage.place }.collectLatest { place ->
                if (!place.zoomed) { close = emptyList(); return@collectLatest }
                delay(120)
                close = pages.seen(place, height).mapNotNull { i ->
                    val shown = Rect(0f, 0f, width, pages.heights[i]).intersect(
                        Rect(-place.x / place.scale, -place.y / place.scale - pages.tops[i], (width - place.x) / place.scale, (height - place.y) / place.scale - pages.tops[i]),
                    )
                    if (shown.width <= 0 || shown.height <= 0) null else open.detail(i, shown, width, place.scale)
                }
            }
        }
        Canvas(Modifier.fillMaxSize()) {
            val place = if (ready) stage.place else room.rest()
            for (i in pages.seen(place, height)) {
                val at = Offset(place.x, place.y + pages.tops[i] * place.scale)
                val whole = IntSize((width * place.scale).roundToInt(), (pages.heights[i] * place.scale).roundToInt())
                drawRect(Color.White, at, Size(whole.width.toFloat(), whole.height.toFloat()))
                drawn[i]?.let { drawImage(it, dstOffset = IntOffset(at.x.roundToInt(), at.y.roundToInt()), dstSize = whole, filterQuality = FilterQuality.Medium) }
                close.firstOrNull { it.page == i }?.let {
                    drawImage(
                        it.image,
                        dstOffset = IntOffset((at.x + it.at.left * place.scale).roundToInt(), (at.y + it.at.top * place.scale).roundToInt()),
                        dstSize = IntSize((it.at.width * place.scale).roundToInt(), (it.at.height * place.scale).roundToInt()),
                    )
                }
            }
        }
    }
}

@Composable
private fun TextPage(item: ViewerItem, files: ViewerFiles, bars: PaddingValues, words: ViewerWords, showRaw: Boolean, onText: (String) -> Unit) {
    val p = LocalRooftopPalette.current
    // Its size is said before it is fetched: a huge log is not read for nothing.
    val had = rememberFile(item, files, (item.size ?: 0) <= VIEWER_TEXT_MAX_BYTES)
    var lines by remember(item) { mutableStateOf<List<String>?>(null) }
    var blocks by remember(item) { mutableStateOf<List<MdBlock>?>(null) }
    var tooLong by remember(item) { mutableStateOf((item.size ?: 0) > VIEWER_TEXT_MAX_BYTES) }
    LaunchedEffect(had) {
        val file = (had as? Had.Ready)?.file ?: return@LaunchedEffect
        if (file.length() > VIEWER_TEXT_MAX_BYTES) { tooLong = true; return@LaunchedEffect }
        val (read, cut, parsed) = withContext(Dispatchers.IO) {
            val raw = viewerText(file.readBytes())
            Triple(raw, viewerLines(raw), if (item.isMarkdown) parseMarkdownDoc(raw) else null)
        }
        onText(read)
        lines = cut
        blocks = parsed
    }
    val shown = lines
    val mdBlocks = blocks
    when {
        tooLong -> Said(words.tooLong, Icons.Rounded.Description)
        had is Had.Failed -> Said(words.notShown)
        shown == null -> Waiting()
        else -> Box(Modifier.fillMaxSize().padding(bars).padding(horizontal = 12.dp, vertical = 8.dp).clip(RoundedCornerShape(14.dp)).background(p.s1).border(1.dp, p.hairlineStrong, RoundedCornerShape(14.dp))) {
            // A file reads from the left, whatever the language of the app.
            CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Ltr) {
                SelectionContainer {
                    if (mdBlocks != null && !showRaw) {
                        LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(horizontal = 18.dp, vertical = 20.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                            items(mdBlocks) { block -> MarkdownBlockItem(block) }
                        }
                    } else {
                        LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(16.dp)) {
                            items(shown) { Text(it, color = p.t1, fontSize = 13.sp, lineHeight = 21.sp, fontFamily = FontFamily.Monospace, modifier = Modifier.fillMaxWidth()) }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun MarkdownBlockItem(block: MdBlock) {
    val p = LocalRooftopPalette.current
    when (block) {
        is MdBlock.Heading -> {
            val size = when (block.level) {
                1 -> 23.sp
                2 -> 19.sp
                3 -> 17.sp
                else -> 15.sp
            }
            Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(
                    buildMarkdownAnnotated(block.children, p.t1, p.t2, p.accentSoft, p.s2, baseBold = true),
                    color = if (block.level >= 4) p.t2 else p.t1,
                    fontSize = size,
                    fontWeight = FontWeight.Bold,
                    lineHeight = size * 1.3f,
                )
                if (block.level <= 2) HorizontalDivider(color = p.hairline)
            }
        }
        is MdBlock.Paragraph -> Text(
            buildMarkdownAnnotated(block.children, p.t1, p.t2, p.accentSoft, p.s2, baseBold = false),
            color = p.t1,
            fontSize = 15.sp,
            lineHeight = 23.sp,
            modifier = Modifier.fillMaxWidth(),
        )
        is MdBlock.Code -> Column(
            Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).background(p.s0).border(1.dp, p.hairline, RoundedCornerShape(10.dp)),
        ) {
            if (!block.lang.isNullOrBlank()) {
                Text(
                    block.lang.uppercase(),
                    color = p.t3,
                    fontSize = 11.sp,
                    fontWeight = FontWeight.SemiBold,
                    fontFamily = FontFamily.Monospace,
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
                )
                HorizontalDivider(color = p.hairline)
            }
            Text(
                block.text,
                color = p.t1,
                fontSize = 13.sp,
                lineHeight = 20.sp,
                fontFamily = FontFamily.Monospace,
                modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(12.dp),
            )
        }
        is MdBlock.Quote -> Row(
            Modifier.fillMaxWidth().height(IntrinsicSize.Min).clip(RoundedCornerShape(8.dp)).background(p.s2).padding(horizontal = 10.dp, vertical = 8.dp),
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Box(Modifier.width(3.dp).fillMaxHeight().clip(CircleShape).background(p.accent))
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                for (line in block.lines) {
                    Text(
                        buildMarkdownAnnotated(line, p.t2, p.t3, p.accentSoft, p.s1, baseBold = false),
                        color = p.t2,
                        fontSize = 14.sp,
                        lineHeight = 21.sp,
                    )
                }
            }
        }
        is MdBlock.BulletList -> Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            for (li in block.items) {
                Row(
                    Modifier.fillMaxWidth().padding(start = (li.indent * 16).dp),
                    verticalAlignment = Alignment.Top,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    if (li.checked != null) {
                        Icon(
                            if (li.checked) Icons.Rounded.CheckBox else Icons.Rounded.CheckBoxOutlineBlank,
                            contentDescription = null,
                            tint = if (li.checked) p.green else p.t3,
                            modifier = Modifier.padding(top = 2.dp).size(18.dp),
                        )
                    } else {
                        Text(
                            if (block.ordered) (li.marker ?: "1.") else "•",
                            color = p.t3,
                            fontSize = 14.sp,
                            fontWeight = FontWeight.SemiBold,
                            modifier = Modifier.widthIn(min = 16.dp),
                        )
                    }
                    Text(
                        buildMarkdownAnnotated(li.children, p.t1, p.t2, p.accentSoft, p.s2, baseBold = false),
                        color = p.t1,
                        fontSize = 15.sp,
                        lineHeight = 22.sp,
                        modifier = Modifier.weight(1f),
                    )
                }
            }
        }
        is MdBlock.Table -> Box(
            Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).background(p.s0).border(1.dp, p.hairline, RoundedCornerShape(10.dp)).horizontalScroll(rememberScrollState()),
        ) {
            Column {
                MarkdownTableRow(block.headers, block.align, header = true)
                for (row in block.rows) {
                    HorizontalDivider(color = p.hairline)
                    MarkdownTableRow(row, block.align, header = false)
                }
            }
        }
        MdBlock.Hr -> HorizontalDivider(Modifier.padding(vertical = 4.dp), color = p.hairline)
    }
}

@Composable
private fun MarkdownTableRow(cells: List<List<MdInline>>, align: List<MdAlign>, header: Boolean) {
    val p = LocalRooftopPalette.current
    Row(Modifier.background(if (header) p.s2 else Color.Transparent)) {
        cells.forEachIndexed { idx, cell ->
            val al = align.getOrElse(idx) { MdAlign.LEFT }
            val textAlign = when (al) {
                MdAlign.CENTER -> TextAlign.Center
                MdAlign.RIGHT -> TextAlign.End
                MdAlign.LEFT -> TextAlign.Start
            }
            Text(
                buildMarkdownAnnotated(cell, p.t1, p.t2, p.accentSoft, p.s1, baseBold = header),
                color = p.t1,
                fontSize = 13.sp,
                fontWeight = if (header) FontWeight.SemiBold else FontWeight.Normal,
                lineHeight = 19.sp,
                textAlign = textAlign,
                modifier = Modifier.widthIn(min = 96.dp, max = 220.dp).padding(horizontal = 12.dp, vertical = 8.dp),
            )
        }
    }
}

private fun buildMarkdownAnnotated(
    items: List<MdInline>,
    ink: Color,
    muted: Color,
    linkInk: Color,
    chipBg: Color,
    baseBold: Boolean,
): AnnotatedString = buildAnnotatedString {
    fun appendItems(list: List<MdInline>, bold: Boolean, italic: Boolean, strike: Boolean) {
        for (item in list) {
            when (item) {
                is MdInline.Text -> withStyle(
                    SpanStyle(
                        color = ink,
                        fontWeight = if (bold) FontWeight.Bold else null,
                        fontStyle = if (italic) FontStyle.Italic else null,
                        textDecoration = if (strike) TextDecoration.LineThrough else null,
                    ),
                ) { append(item.text) }
                is MdInline.Code -> withStyle(
                    SpanStyle(
                        color = ink,
                        background = chipBg,
                        fontFamily = FontFamily.Monospace,
                        fontWeight = if (bold) FontWeight.SemiBold else null,
                    ),
                ) { append(" ${item.text} ") }
                is MdInline.Bold -> appendItems(item.children, true, italic, strike)
                is MdInline.Italic -> appendItems(item.children, bold, true, strike)
                is MdInline.Strike -> appendItems(item.children, bold, italic, true)
                is MdInline.Link -> {
                    val start = length
                    append(item.label)
                    addLink(
                        LinkAnnotation.Url(
                            item.href,
                            TextLinkStyles(
                                SpanStyle(
                                    color = linkInk,
                                    fontWeight = if (bold) FontWeight.Bold else null,
                                    textDecoration = TextDecoration.Underline,
                                ),
                            ),
                        ),
                        start,
                        length,
                    )
                }
                is MdInline.Image -> withStyle(SpanStyle(color = muted, background = chipBg)) {
                    append("[${item.alt}]")
                }
            }
        }
    }
    appendItems(items, baseBold, italic = false, strike = false)
}

@Composable
private fun Waiting() = Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { CircularProgressIndicator(color = Color.White, strokeWidth = 3.dp) }

/** In place of the file, when there is nothing to draw: said, and what one can still do with it stays below. */
@Composable
private fun Said(what: String, icon: ImageVector = Icons.Rounded.Description) = Column(
    Modifier.fillMaxSize().padding(horizontal = 40.dp),
    verticalArrangement = Arrangement.Center,
    horizontalAlignment = Alignment.CenterHorizontally,
) {
    Icon(icon, contentDescription = null, tint = Color.White.copy(alpha = 0.6f), modifier = Modifier.size(44.dp))
    Spacer(Modifier.height(14.dp))
    Text(what, color = Color.White, fontSize = 15.sp, textAlign = TextAlign.Center)
}

@Composable
private fun TopBar(
    item: ViewerItem,
    words: ViewerWords,
    closeLabel: String,
    insets: PaddingValues,
    onClose: () -> Unit,
    count: Pair<Int, Int>?,
    markdownToggle: Pair<Boolean, () -> Unit>?,
    modifier: Modifier,
) {
    Row(
        modifier
            .fillMaxWidth()
            .background(shadow(item, up = true))
            .padding(insets.top())
            .height(TOP_BAR)
            .padding(horizontal = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        IconButton(onClick = onClose, modifier = Modifier.size(48.dp)) { Icon(Icons.Rounded.Close, contentDescription = closeLabel, tint = Color.White) }
        Spacer(Modifier.size(6.dp))
        Column(Modifier.weight(1f)) {
            Text(item.title(words), color = Color.White, fontSize = 16.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.MiddleEllipsis)
            val about = listOfNotNull(words.sized(item.size).ifEmpty { null }, count?.let { words.counted(it.first + 1, it.second) }).joinToString(" · ")
            if (about.isNotEmpty()) Text(about, color = Color.White.copy(alpha = 0.65f), fontSize = 13.sp, maxLines = 1)
        }
        if (markdownToggle != null) {
            val (raw, toggle) = markdownToggle
            val label = if (raw) words.rendered else words.raw
            Row(
                Modifier
                    .padding(end = 6.dp)
                    .clip(CircleShape)
                    .background(Color.White.copy(alpha = 0.14f))
                    .clickable(role = Role.Button, onClick = toggle)
                    .padding(horizontal = 12.dp, vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Icon(if (raw) Icons.Rounded.Description else Icons.Rounded.Code, contentDescription = null, tint = Color.White, modifier = Modifier.size(16.dp))
                Text(label, color = Color.White, fontSize = 12.sp, fontWeight = FontWeight.SemiBold, maxLines = 1)
            }
        }
    }
}

/** A picture sent without its name says what it is. */
private fun ViewerItem.title(words: ViewerWords): String = if (named) name else if (kind == ViewerKind.IMAGE) words.image else words.file

private fun PaddingValues.top() = PaddingValues(top = calculateTopPadding())

private enum class Act { COPY, SAVE, SHARE }

@Composable
private fun BottomBar(item: ViewerItem, text: String?, files: ViewerFiles, words: ViewerWords, insets: PaddingValues, above: @Composable () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var busy by remember(item) { mutableStateOf<Act?>(null) }
    var said by remember(item) { mutableStateOf<String?>(null) }
    LaunchedEffect(said) { if (said != null) { delay(2600); said = null } }
    // Before Android 10 the phone's own store asks for a permission over every file: the owner picks the place instead.
    val pick = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument(remember(item) { viewerMime(item) })) { to ->
        if (to != null) scope.launch {
            val done = files.file(item)?.let { withContext(Dispatchers.IO) { runCatching { viewerWrite(context, it, to) }.isSuccess } } ?: false
            said = if (done) words.saved else words.notHad
        }
    }
    fun act(what: Act) {
        if (busy != null) return
        busy = what
        scope.launch {
            try {
                val file = if (what == Act.SAVE) files.file(item) else files.handedOut(item)
                val done = file != null && when (what) {
                    Act.COPY -> viewerCopy(context, item, file, text)
                    Act.SHARE -> runCatching { context.startActivity(viewerShareIntent(context, item, file)) }.isSuccess
                    Act.SAVE -> if (Build.VERSION.SDK_INT >= 29) viewerSave(context, item, file) else runCatching { pick.launch(item.name) }.isSuccess
                }
                if (!done) reportViewer("viewer_${what.name.lowercase()}_failed", item)
                said = when {
                    !done -> words.notHad
                    // Android 13 says itself what was copied.
                    what == Act.COPY -> words.copied.takeIf { Build.VERSION.SDK_INT < 33 }
                    what == Act.SAVE && Build.VERSION.SDK_INT >= 29 -> if (item.kind == ViewerKind.IMAGE || item.kind == ViewerKind.VIDEO) words.inGallery else words.inDownloads
                    else -> null
                }
            } finally {
                busy = null
            }
        }
    }
    said?.let { Pill(it, Modifier.padding(bottom = 12.dp).semantics { liveRegion = LiveRegionMode.Polite }) }
    Column(
        Modifier
            .fillMaxWidth()
            .then(if (item.kind == ViewerKind.PDF) Modifier else Modifier.background(shadow(item, up = false))),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        above()
        Column(Modifier.then(if (item.kind == ViewerKind.PDF) Modifier.background(shadow(item, up = false)) else Modifier).padding(bottom = insets.calculateBottomPadding())) {
            HorizontalDivider(Modifier.padding(horizontal = 14.dp), color = Color.White.copy(alpha = 0.16f))
            Row(Modifier.fillMaxWidth().heightIn(min = BOTTOM_BAR), horizontalArrangement = Arrangement.SpaceEvenly, verticalAlignment = Alignment.CenterVertically) {
                if (item.kind == ViewerKind.IMAGE || text != null) Do(Icons.Rounded.ContentCopy, words.copy, busy == Act.COPY) { act(Act.COPY) }
                Do(Icons.Rounded.Download, words.save, busy == Act.SAVE) { act(Act.SAVE) }
                Do(Icons.Rounded.Share, words.share, busy == Act.SHARE) { act(Act.SHARE) }
            }
        }
    }
}

/** What the buttons stand on: they are read over a white picture too, and lines of a page never run through them. */
private fun shadow(item: ViewerItem, up: Boolean): Brush {
    if (item.kind == ViewerKind.PDF) return SolidColor(Color.Black)
    val dark = listOf(Color.Black.copy(alpha = 0.8f), Color.Black.copy(alpha = 0.7f), Color.Transparent)
    return Brush.verticalGradient(if (up) dark else dark.reversed())
}

@Composable
private fun Do(icon: ImageVector, label: String, busy: Boolean, onClick: () -> Unit) = Column(
    Modifier.clip(RoundedCornerShape(14.dp)).clickable(role = Role.Button, onClick = onClick).padding(horizontal = 18.dp, vertical = 10.dp),
    horizontalAlignment = Alignment.CenterHorizontally,
    verticalArrangement = Arrangement.spacedBy(4.dp),
) {
    if (busy) CircularProgressIndicator(Modifier.size(22.dp).padding(1.dp), color = Color.White, strokeWidth = 2.dp)
    else Icon(icon, contentDescription = null, tint = Color.White, modifier = Modifier.size(22.dp))
    Text(label, color = Color.White, fontSize = 12.sp, fontWeight = FontWeight.Medium, maxLines = 1)
}

@Composable
private fun Pill(text: String, modifier: Modifier = Modifier) {
    val p = LocalRooftopPalette.current
    Text(
        text, color = p.t1, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, textAlign = TextAlign.Center,
        modifier = modifier.clip(CircleShape).background(p.s2).border(1.dp, p.hairlineStrong, CircleShape).padding(horizontal = 14.dp, vertical = 7.dp),
    )
}

@Composable
private fun Dots(at: Int, count: Int) = CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Ltr) {
    Row(Modifier.padding(bottom = 14.dp).clearAndSetSemantics { }, horizontalArrangement = Arrangement.spacedBy(7.dp)) {
        repeat(count) { Box(Modifier.size(7.dp).background(Color.White.copy(alpha = if (it == at) 1f else 0.3f), CircleShape)) }
    }
}
