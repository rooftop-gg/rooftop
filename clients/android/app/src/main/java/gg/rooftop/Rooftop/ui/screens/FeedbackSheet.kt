package gg.rooftop.Rooftop.ui.screens

import android.Manifest
import android.content.ClipboardManager
import android.content.Context
import android.content.pm.PackageManager
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.Undo
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.ContentPaste
import androidx.compose.material.icons.rounded.DeleteOutline
import androidx.compose.material.icons.rounded.Edit
import androidx.compose.material.icons.rounded.Image
import androidx.compose.material.icons.rounded.Mic
import androidx.compose.material.icons.rounded.MoreVert
import androidx.compose.material.icons.rounded.Screenshot
import androidx.compose.material.icons.rounded.Stop
import androidx.compose.material.icons.rounded.Videocam
import androidx.compose.material.icons.rounded.VisibilityOff
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import coil.compose.AsyncImage
import dev.zenhook.feedback.Answer
import gg.rooftop.Rooftop.ui.components.Choice
import gg.rooftop.Rooftop.ui.components.Kind
import gg.rooftop.Rooftop.ui.components.Segments
import gg.rooftop.Rooftop.ui.components.Sheet
import gg.rooftop.Rooftop.ui.components.SheetButton
import gg.rooftop.Rooftop.ui.components.SheetField
import gg.rooftop.Rooftop.ui.components.Trouble
import gg.rooftop.Rooftop.ui.i18n.UiStrings
import gg.rooftop.Rooftop.ui.i18n.smallWordsFor
import gg.rooftop.Rooftop.ui.theme.LocalRooftopPalette
import gg.rooftop.Rooftop.voice.DictationStatus
import gg.rooftop.Rooftop.voice.FeedbackDictationController
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** Opening or dismissing the menu alone must never capture the screen. */
@Composable
internal fun FeedbackMenu(strings: UiStrings, onOpenFeedback: () -> Unit, more: @Composable (close: () -> Unit) -> Unit = {}) {
    val p = LocalRooftopPalette.current
    var expanded by remember { mutableStateOf(false) }
    Box {
        IconButton(onClick = { expanded = true }) {
            Icon(Icons.Rounded.MoreVert, contentDescription = strings.feedback, tint = p.t2)
        }
        DropdownMenu(expanded = expanded, onDismissRequest = { expanded = false }, containerColor = p.s2) {
            DropdownMenuItem(
                text = { Text(strings.feedback, color = p.t1) },
                onClick = {
                    expanded = false
                    onOpenFeedback()
                },
            )
            more { expanded = false }
        }
    }
}

/** How many pictures a feedback takes. */
private const val SHOTS_MAX = 6

private data class FeedbackShotItem(val uri: Uri, val auto: Boolean)

/** True when [draft] carries real text (2+ characters for CJK/Hangul scripts, 3+ otherwise). */
internal fun hasFeedbackText(draft: String): Boolean {
    val trimmed = draft.trim()
    if (trimmed.length >= 3) return true
    if (trimmed.length < 2) return false
    return trimmed.any { ch ->
        when (Character.UnicodeBlock.of(ch)) {
            Character.UnicodeBlock.CJK_UNIFIED_IDEOGRAPHS,
            Character.UnicodeBlock.CJK_UNIFIED_IDEOGRAPHS_EXTENSION_A,
            Character.UnicodeBlock.HIRAGANA,
            Character.UnicodeBlock.KATAKANA,
            Character.UnicodeBlock.HANGUL_SYLLABLES -> true
            else -> false
        }
    }
}

/** Auto-captured screenshots alone never enable Send: the user must type, draw, or attach media. */
internal fun canSubmitFeedback(
    draft: String,
    transcribing: Boolean,
    hasManualShot: Boolean,
    hasMarkedShot: Boolean,
    hasVideo: Boolean,
): Boolean = !transcribing && (hasFeedbackText(draft) || hasManualShot || hasMarkedShot || hasVideo)

/** Cancel the sheet's job to abandon the send, including during the last second. */
internal suspend fun feedbackCountdown(tick: (Int) -> Unit) {
    for (seconds in 5 downTo 1) {
        tick(seconds)
        delay(1_000)
    }
}

/** « Send feedback »: the words, the pictures, and what one circles or hides on them, all in one window. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun FeedbackSheet(
    draft: String,
    sending: Boolean,
    initialShots: List<Uri> = emptyList(),
    strings: UiStrings,
    updateVersion: Int? = null,
    onUpdateClick: (() -> Unit)? = null,
    onDraftChange: (String) -> Unit,
    onCaptureCurrentScreen: ((Uri?) -> Unit) -> Unit = { it(null) },
    onTranscribeAudio: suspend (wav: ByteArray, live: Boolean) -> Answer = { _, _ -> Answer(503) },
    onIsolateVoiceRoom: (Boolean) -> Boolean = { false },
    onSubmit: (text: String, shots: List<Uri>, videoUri: Uri?, spoken: Boolean, includeDiagnostics: Boolean) -> Unit,
    onDismiss: () -> Unit,
) {
    val p = LocalRooftopPalette.current
    val ctx = LocalContext.current
    val words = smallWordsFor(strings)
    var shots by remember(initialShots) {
        mutableStateOf(initialShots.distinct().take(SHOTS_MAX).map { FeedbackShotItem(it, auto = true) })
    }
    /** What is drawn on each picture. */
    var marks by remember(initialShots) { mutableStateOf(emptyMap<Uri, List<Mark>>()) }
    var opened by remember(initialShots) { mutableStateOf(shots.firstOrNull()?.uri) }
    var pen by remember { mutableStateOf(Pen.CIRCLE) }
    var videoUri by remember { mutableStateOf<Uri?>(null) }
    var includeDiagnostics by remember { mutableStateOf(true) }
    /** The marks are being put into the pictures. */
    var drawing by remember { mutableStateOf(false) }
    var why by remember { mutableStateOf<String?>(null) }
    fun add(more: List<Uri>) {
        val existing = shots.mapTo(mutableSetOf()) { it.uri }
        val fresh = more.distinct().filter { it !in existing }.take(SHOTS_MAX - shots.size)
        if (fresh.isEmpty()) return
        shots = shots + fresh.map { FeedbackShotItem(it, auto = false) }
        opened = fresh.last()
    }
    fun remove(uri: Uri) {
        shots = shots.filterNot { it.uri == uri }
        marks = marks - uri
        if (opened == uri) opened = shots.lastOrNull()?.uri
    }
    val focusRequester = remember { FocusRequester() }
    val latestOnDraftChange by rememberUpdatedState(onDraftChange)
    val latestTranscribe by rememberUpdatedState(onTranscribeAudio)
    val latestIsolate by rememberUpdatedState(onIsolateVoiceRoom)

    val dictation = remember {
        FeedbackDictationController(
            draft = draft,
            transcribe = { wav, live -> latestTranscribe(wav, live) },
            isolateVoiceRoom = { active -> latestIsolate(active) },
            onDraftUpdate = { next -> latestOnDraftChange(next) },
        )
    }
    val dictState by dictation.state.collectAsStateWithLifecycle()
    val scope = rememberCoroutineScope()

    DisposableEffect(dictation) {
        onDispose { dictation.release() }
    }

    val micPermissionLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted ->
        if (granted) dictation.start() else dictation.markPermissionDenied()
    }

    fun toggleDictation() {
        if (dictState.isActive) {
            dictation.stop()
            return
        }
        if (dictState.status == DictationStatus.TRANSCRIBING) return
        val hasPerm = ContextCompat.checkSelfPermission(ctx, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
        if (hasPerm) {
            dictation.start()
        } else {
            micPermissionLauncher.launch(Manifest.permission.RECORD_AUDIO)
        }
    }

    LaunchedEffect(Unit) {
        runCatching { focusRequester.requestFocus() }
    }

    val shotPicker = rememberLauncherForActivityResult(
        ActivityResultContracts.PickMultipleVisualMedia(maxItems = 6)
    ) { uris ->
        if (uris.isNotEmpty()) add(uris)
    }
    val videoPicker = rememberLauncherForActivityResult(
        ActivityResultContracts.PickVisualMedia()
    ) { uri ->
        if (uri != null) videoUri = uri
    }

    fun pasteFromClipboard() {
        val cm = ctx.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager ?: return
        val clip = cm.primaryClip ?: return
        for (i in 0 until clip.itemCount) {
            val item = clip.getItemAt(i)
            val uri = item.uri
            if (uri != null) {
                val mime = ctx.contentResolver.getType(uri)
                if (mime != null && mime.startsWith("image/", ignoreCase = true) && shots.size < 6) {
                    add(listOf(uri))
                    continue
                }
            }
            val pasted = item.coerceToText(ctx)?.toString()?.trim()
            if (!pasted.isNullOrEmpty()) {
                val merged = if (draft.isBlank()) pasted else "$draft\n$pasted"
                dictation.type(merged)
                onDraftChange(merged)
            }
        }
    }

    var secondsLeft by remember { mutableStateOf(0) }
    var pending by remember { mutableStateOf<Job?>(null) }
    val busy = sending || drawing
    val transcribing = dictState.status == DictationStatus.TRANSCRIBING
    val hasManualShot = shots.any { !it.auto }
    val hasMarkedShot = marks.values.any { it.isNotEmpty() }
    val canSubmit = canSubmitFeedback(
        draft = draft,
        transcribing = transcribing,
        hasManualShot = hasManualShot,
        hasMarkedShot = hasMarkedShot,
        hasVideo = videoUri != null,
    )

    fun send() {
        if (!canSubmit || sending || drawing) return
        drawing = true
        why = null
        pending = scope.launch {
            // Pressed while speaking: the end of the sentence is waited for.
            val text = dictation.finish()
            if (!canSubmitFeedback(text, transcribing = false, hasManualShot = hasManualShot, hasMarkedShot = hasMarkedShot, hasVideo = videoUri != null)) {
                drawing = false
                return@launch
            }
            feedbackCountdown { secondsLeft = it }
            secondsLeft = 0
            val ready = shots.map { shot -> marks[shot.uri].orEmpty().let { drawn -> if (drawn.isEmpty()) shot.uri else markedShot(ctx, shot.uri, drawn) } }
            drawing = false
            // A picture whose hidden part would show does not leave.
            if (ready.any { it == null }) why = words.notMarked
            else onSubmit(text, ready.filterNotNull(), videoUri, dictation.state.value.spokenUsed, includeDiagnostics)
        }
    }
    fun undoSend() {
        if (secondsLeft == 0) return
        pending?.cancel()
        secondsLeft = 0
        drawing = false
    }
    fun close() {
        pending?.cancel()
        dictation.stop()
        onDismiss()
    }

    Sheet(strings.feedback, strings.close, ::close, scrolls = false) {
        Column(Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            if (updateVersion != null && onUpdateClick != null) {
                FeedbackUpdateHint(strings = strings, latestVersion = updateVersion, onUpdate = onUpdateClick)
            }
            Text(words.feedbackToTeam, color = p.t3, fontSize = 12.sp)
            val trouble = when (dictState.status) {
                DictationStatus.DENIED -> strings.dictateMicDenied
                DictationStatus.ERROR -> strings.dictateUnavailable
                else -> null
            }
            if (trouble != null) Trouble(trouble)
            else if (dictState.roomPaused) Text(strings.dictateRoomPaused, color = p.t2, fontSize = 12.sp)

            SheetField(
                draft, strings.feedbackHint,
                { next ->
                    dictation.type(next)
                    onDraftChange(next)
                },
                modifier = Modifier.fillMaxWidth().focusRequester(focusRequester),
                lines = 6,
                keyboard = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
            )

            opened?.takeIf { uri -> shots.any { it.uri == uri } }?.let { uri ->
                val drawn = marks[uri].orEmpty()
                MarkedShot(uri, drawn, pen, strings.delete, onRemove = { remove(uri) }) { marks = marks + (uri to drawn + it) }
                if (shots.size > 1) LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    items(shots, key = { it.uri.toString() }) { one ->
                        AsyncImage(
                            model = one.uri,
                            contentDescription = words.image,
                            contentScale = ContentScale.Crop,
                            modifier = Modifier.size(width = 44.dp, height = 60.dp).clip(RoundedCornerShape(8.dp)).background(p.s2)
                                .border(1.5.dp, if (one.uri == uri) p.accent else p.hairlineStrong, RoundedCornerShape(8.dp)).clickable { opened = one.uri },
                        )
                    }
                }
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Segments(
                        listOf(Choice(Pen.CIRCLE, words.circle, Icons.Rounded.Edit), Choice(Pen.HIDE, words.hide, Icons.Rounded.VisibilityOff)),
                        pen, Modifier.weight(1f),
                    ) { pen = it }
                    IconButton(onClick = { marks = marks + (uri to drawn.dropLast(1)) }, enabled = drawn.isNotEmpty()) {
                        Icon(Icons.AutoMirrored.Rounded.Undo, contentDescription = words.undoMark, tint = if (drawn.isEmpty()) p.t3 else p.t1, modifier = Modifier.size(20.dp))
                    }
                    IconButton(onClick = { marks = marks - uri }, enabled = drawn.isNotEmpty(), modifier = Modifier.offset(x = 8.dp)) {
                        Icon(Icons.Rounded.DeleteOutline, contentDescription = words.eraseAll, tint = if (drawn.isEmpty()) p.t3 else p.t1, modifier = Modifier.size(20.dp))
                    }
                }
            }

            if (videoUri != null) Row(
                modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(p.s2).padding(start = 12.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(Icons.Rounded.Videocam, contentDescription = null, tint = p.t2, modifier = Modifier.size(16.dp))
                Text(words.video, color = p.t1, fontSize = 14.sp, modifier = Modifier.weight(1f).padding(start = 8.dp))
                IconButton(onClick = { videoUri = null }) {
                    Icon(Icons.Rounded.Close, contentDescription = strings.delete, tint = p.t2, modifier = Modifier.size(16.dp))
                }
            }

            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                val room = shots.size < SHOTS_MAX
                ActionChip(Icons.Rounded.Screenshot, words.screenshot, enabled = room) { onCaptureCurrentScreen { taken -> taken?.let { add(listOf(it)) } } }
                ActionChip(Icons.Rounded.Image, words.image, enabled = room) { shotPicker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) }
                ActionChip(Icons.Rounded.Videocam, words.video) { videoPicker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.VideoOnly)) }
                Dictate(dictState.isActive, transcribing, dictState.level, if (dictState.isActive) strings.dictateStop else if (transcribing) strings.dictateTranscribing else strings.dictate, !sending) { toggleDictation() }
                ActionChip(Icons.Rounded.ContentPaste, words.paste) { pasteFromClipboard() }
                Row(
                    modifier = chip(if (includeDiagnostics) p.accent else p.hairlineStrong).toggleable(includeDiagnostics, role = Role.Checkbox) { includeDiagnostics = it }.padding(horizontal = 12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    if (includeDiagnostics) Icon(Icons.Rounded.Check, contentDescription = null, tint = p.accentSoft, modifier = Modifier.size(16.dp))
                    Text(words.details, color = if (includeDiagnostics) p.t1 else p.t2, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
                }
            }
            why?.let { Trouble(it) }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            SheetButton(strings.cancel, modifier = Modifier.weight(1f), onClick = ::close)
            SheetButton(strings.sendFeedback, kind = Kind.MAIN, modifier = Modifier.weight(1f), enabled = canSubmit, busy = busy, onClick = ::send)
        }
    }
    if (secondsLeft > 0) {
        AlertDialog(
            onDismissRequest = ::undoSend,
            title = { Text("${strings.sendFeedback} ($secondsLeft s)") },
            confirmButton = { SheetButton(strings.cancel, kind = Kind.MAIN, onClick = ::undoSend) },
            containerColor = p.s2,
            titleContentColor = p.t1,
        )
    }
}

@Composable
private fun chip(edge: Color): Modifier =
    Modifier.clip(CircleShape).background(LocalRooftopPalette.current.s2).border(1.dp, edge, CircleShape).height(36.dp)

@Composable
private fun Dictate(active: Boolean, transcribing: Boolean, level: Float, label: String, enabled: Boolean, onClick: () -> Unit) {
    val p = LocalRooftopPalette.current
    val ink = if (active) p.redHi else p.t1
    Row(
        modifier = chip(if (active) p.red else p.hairlineStrong).clickable(enabled = enabled && !transcribing, role = Role.Button, onClick = onClick).padding(horizontal = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        if (transcribing) CircularProgressIndicator(color = ink, modifier = Modifier.size(14.dp), strokeWidth = 2.dp)
        else Icon(if (active) Icons.Rounded.Stop else Icons.Rounded.Mic, contentDescription = null, tint = if (active) ink else p.t2, modifier = Modifier.size(16.dp))
        if (active) DictationLevelBars(level = level, color = ink)
        Text(label, color = ink, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
    }
}

@Composable
private fun ActionChip(icon: ImageVector, label: String, enabled: Boolean = true, onClick: () -> Unit) {
    val p = LocalRooftopPalette.current
    Row(
        modifier = chip(p.hairlineStrong).clickable(enabled = enabled, role = Role.Button, onClick = onClick).padding(horizontal = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Icon(icon, contentDescription = null, tint = if (enabled) p.t2 else p.t3, modifier = Modifier.size(16.dp))
        Text(label, color = if (enabled) p.t1 else p.t3, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
    }
}

@Composable
private fun DictationLevelBars(level: Float, color: Color) {
    val weights = floatArrayOf(0.55f, 1.0f, 0.8f, 0.45f)
    Row(
        horizontalArrangement = Arrangement.spacedBy(2.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        weights.forEach { w ->
            val h = (4f + (level.coerceIn(0f, 1f) * w * 11f)).dp
            Box(
                modifier = Modifier
                    .width(2.5.dp)
                    .height(h)
                    .clip(CircleShape)
                    .background(color),
            )
        }
    }
}
