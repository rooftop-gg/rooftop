package gg.rooftop.Rooftop.ui.screens

import android.net.Uri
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
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.CloudOff
import androidx.compose.material.icons.rounded.Description
import androidx.compose.material.icons.rounded.ErrorOutline
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Schedule
import androidx.compose.material.icons.rounded.WifiOff
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil.compose.AsyncImage
import gg.rooftop.Rooftop.core.model.FileStep
import gg.rooftop.Rooftop.core.model.OutgoingFile
import gg.rooftop.Rooftop.core.model.OutgoingMessage
import gg.rooftop.Rooftop.core.model.SendPhase
import gg.rooftop.Rooftop.core.net.UploadRefusal
import gg.rooftop.Rooftop.ui.FILE_TOO_LARGE
import gg.rooftop.Rooftop.ui.FILE_UNREADABLE
import gg.rooftop.Rooftop.ui.FILE_VIDEO_TOO_LONG
import gg.rooftop.Rooftop.ui.components.JustSent
import gg.rooftop.Rooftop.ui.components.formatFileSize
import gg.rooftop.Rooftop.ui.components.rememberBoundedImageRequest
import gg.rooftop.Rooftop.ui.i18n.UiStrings
import gg.rooftop.Rooftop.ui.i18n.localizeServerError
import gg.rooftop.Rooftop.ui.i18n.said
import gg.rooftop.Rooftop.ui.i18n.uploadWordsFor
import gg.rooftop.Rooftop.ui.theme.LocalRooftopPalette
import kotlin.math.roundToInt
import kotlinx.coroutines.delay

/** What can be done with a message on its way, and where its pictures are read. */
internal class WaitingActions(
    val retry: (nonce: String) -> Unit,
    val takeBack: (nonce: String) -> Unit,
    val removeFile: (nonce: String, localId: String) -> Unit,
    val load: suspend (localId: String) -> ByteArray?,
)

/** Why a file will never go, in words. */
internal fun refusedBecause(error: String, s: UiStrings): String = when (error) {
    FILE_TOO_LARGE -> s.fileTooLarge
    FILE_VIDEO_TOO_LONG -> s.videoTooLong
    FILE_UNREADABLE -> s.fileUnreadable
    else -> UploadRefusal.entries.firstOrNull { it.name == error }?.said(s) ?: s.fileNotSent
}

/** What is said of a message, without how far it is: read aloud, a percentage would never stop. */
internal fun stateOf(phase: SendPhase, s: UiStrings): String = when (phase) {
    SendPhase.SENDING -> uploadWordsFor(s).sending
    SendPhase.OFFLINE -> uploadWordsFor(s).offline
    SendPhase.OURS -> uploadWordsFor(s).ours
    SendPhase.NOT_SENT -> "${s.fileNotSent} · ${s.retry}"
    SendPhase.REFUSED -> s.fileNotSent
}

/** Under the words of a message on its way: its files, then its state. */
@Composable
internal fun OutgoingBody(one: OutgoingMessage, s: UiStrings, language: String, actions: WaitingActions) {
    for (file in one.files) {
        Spacer(Modifier.height(6.dp))
        OutgoingFileTile(one, file, s, actions)
    }
    // Words leave in an instant: nothing is said of them unless they do not.
    var slow by remember(one.nonce) { mutableStateOf(one.files.isNotEmpty() || System.currentTimeMillis() - one.at > QUICK_MS) }
    LaunchedEffect(one.nonce) {
        delay(QUICK_MS)
        slow = true
    }
    if (one.phase != SendPhase.REFUSED && (slow || one.phase != SendPhase.SENDING)) OutgoingState(one, s, language, actions)
}

@Composable
private fun OutgoingState(one: OutgoingMessage, s: UiStrings, language: String, actions: WaitingActions) {
    val p = LocalRooftopPalette.current
    val failed = one.phase == SendPhase.NOT_SENT
    val tint = when (one.phase) {
        SendPhase.NOT_SENT, SendPhase.REFUSED -> p.redHi
        SendPhase.OFFLINE, SendPhase.OURS -> p.amber
        SendPhase.SENDING -> p.t3
    }
    val said = stateOf(one.phase, s)
    val why = one.refusal?.takeIf { failed }?.let { localizeServerError(it, language, s) }
    val percent = if (one.phase == SendPhase.SENDING && one.files.any { it.uploaded == null && it.step == FileStep.SENDING }) " ${(one.progress * 100).roundToInt()} %" else ""
    val aloud = listOfNotNull(said, why).joinToString(". ")
    Row(verticalAlignment = Alignment.CenterVertically) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier
                .weight(1f, fill = false)
                .clip(RoundedCornerShape(8.dp))
                .then(if (failed) Modifier.clickable { actions.retry(one.nonce) } else Modifier)
                .clearAndSetSemantics {
                    contentDescription = aloud
                    liveRegion = LiveRegionMode.Polite
                    if (failed) {
                        role = Role.Button
                        onClick(s.retry) { actions.retry(one.nonce); true }
                    }
                }
                .padding(vertical = if (failed) 10.dp else 6.dp),
        ) {
            Icon(
                when (one.phase) {
                    SendPhase.SENDING -> Icons.Rounded.Schedule
                    SendPhase.OFFLINE -> Icons.Rounded.WifiOff
                    SendPhase.OURS -> Icons.Rounded.CloudOff
                    else -> Icons.Rounded.ErrorOutline
                },
                contentDescription = null, tint = tint, modifier = Modifier.size(14.dp),
            )
            Spacer(Modifier.width(6.dp))
            Column {
                Text(said + percent, color = tint, fontSize = 12.sp, fontWeight = if (failed) FontWeight.SemiBold else FontWeight.Normal)
                if (why != null) Text(why, color = p.t3, fontSize = 12.sp)
            }
        }
        // Given to the server, it may be written already: taking it back would send it twice.
        if (!one.handedOver && one.editId == null) {
            IconButton(onClick = { actions.takeBack(one.nonce) }, modifier = Modifier.size(40.dp)) {
                Icon(Icons.Rounded.Close, contentDescription = uploadWordsFor(s).takeBack, tint = p.t3, modifier = Modifier.size(16.dp))
            }
        }
    }
}

@Composable
private fun OutgoingFileTile(one: OutgoingMessage, file: OutgoingFile, s: UiStrings, actions: WaitingActions) {
    val p = LocalRooftopPalette.current
    val refused = file.error?.let { refusedBecause(it, s) }
    val failed = one.phase == SendPhase.NOT_SENT
    val act: (() -> Unit)? = when {
        refused != null -> ({ actions.removeFile(one.nonce, file.localId) })
        failed -> ({ actions.retry(one.nonce) })
        else -> null
    }
    val shape = RoundedCornerShape(12.dp)
    val state = refused ?: if (file.uploaded != null) s.fileReady else stateOf(one.phase, s)
    Column(
        Modifier.clearAndSetSemantics {
            contentDescription = "${file.fileName}. $state"
            if (refused != null) liveRegion = LiveRegionMode.Polite
            if (act != null) {
                role = Role.Button
                onClick(if (refused != null) s.fileRemove else s.retry) { act(); true }
            }
        },
    ) {
        val frame = Modifier
            .clip(shape)
            .then(if (refused != null) Modifier.border(1.dp, p.red, shape) else Modifier)
            .background(p.s2)
            .then(if (act != null) Modifier.clickable(onClick = act) else Modifier)
        val isPicture = file.mimeType.startsWith("image/")
        if (isPicture || file.mimeType.startsWith("video/")) {
            Box(contentAlignment = Alignment.Center, modifier = Modifier.fillMaxWidth(0.82f).then(if (isPicture) Modifier.heightIn(min = 120.dp, max = 280.dp) else Modifier.height(190.dp)).then(frame)) {
                val done = file.uploaded != null && refused == null && !failed
                if (isPicture) OutgoingPicture(file, Modifier.fillMaxWidth().alpha(if (done) 1f else 0.55f), actions.load)
                when {
                    refused != null -> Badge { Icon(Icons.Rounded.Close, contentDescription = null, tint = Color.White, modifier = Modifier.size(24.dp)) }
                    failed -> Badge { Icon(Icons.Rounded.Refresh, contentDescription = null, tint = Color.White, modifier = Modifier.size(24.dp)) }
                    done && !isPicture -> Badge { Icon(Icons.Rounded.PlayArrow, contentDescription = null, tint = Color.White, modifier = Modifier.size(24.dp)) }
                    !done && one.phase == SendPhase.SENDING -> Badge { Turning(file, 26) }
                }
            }
        } else {
            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth().then(frame).padding(10.dp)) {
                if (refused == null && !failed && file.uploaded == null && one.phase == SendPhase.SENDING) Turning(file, 24)
                else Icon(if (failed) Icons.Rounded.Refresh else Icons.Rounded.Description, contentDescription = null, tint = if (refused != null || failed) p.redHi else p.accentSoft)
                Spacer(Modifier.width(10.dp))
                Column(modifier = Modifier.weight(1f)) {
                    Text(file.fileName, color = p.t1, fontSize = 13.sp, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    val size = formatFileSize(file.sizeBytes)
                    if (size.isNotBlank()) Text(size, color = p.t3, fontSize = 11.sp)
                }
            }
        }
        if (refused != null) {
            Text(refused, color = p.redHi, fontSize = 12.sp, modifier = Modifier.padding(top = 6.dp))
            Surface(color = p.s2, shape = CircleShape, modifier = Modifier.padding(vertical = 6.dp).clip(CircleShape).clickable { act?.invoke() }) {
                Text(s.fileRemove, color = p.t1, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(horizontal = 14.dp, vertical = 8.dp))
            }
        }
    }
}

@Composable
private fun Badge(inside: @Composable () -> Unit) = Box(
    modifier = Modifier.size(44.dp).clip(CircleShape).background(Color.Black.copy(alpha = 0.6f)),
    contentAlignment = Alignment.Center,
) { inside() }

/** How far a file is; turning while nothing is known. */
@Composable
private fun Turning(file: OutgoingFile, size: Int) {
    val p = LocalRooftopPalette.current
    if (file.progress > 0f && file.progress < 1f) {
        CircularProgressIndicator(progress = { file.progress }, modifier = Modifier.size(size.dp), color = p.accentSoft, trackColor = p.hairlineStrong, strokeWidth = 3.dp)
    } else {
        CircularProgressIndicator(modifier = Modifier.size(size.dp), color = p.accentSoft, strokeWidth = 3.dp)
    }
}

/** The picture itself: from where it was picked, else from what was kept of it. */
@Composable
private fun OutgoingPicture(file: OutgoingFile, modifier: Modifier, load: suspend (String) -> ByteArray?) {
    val data by produceState<Any?>(if (file.fresh) Uri.parse(file.uri) else null, file.localId) {
        if (value == null) value = load(file.localId)
    }
    AsyncImage(
        model = rememberBoundedImageRequest(data, crossfade = false, memoryKey = JustSent.keyOf(file.localId)),
        contentDescription = null,
        contentScale = ContentScale.Crop,
        modifier = modifier,
    )
}

/** Words not written by then are said to be on their way. */
private const val QUICK_MS = 1_500L
