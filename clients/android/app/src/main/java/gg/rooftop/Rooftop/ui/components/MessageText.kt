package gg.rooftop.Rooftop.ui.components

import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.TextStyle
import gg.rooftop.Rooftop.BuildConfig
import gg.rooftop.Rooftop.MainActivity
import gg.rooftop.Rooftop.core.model.opensHere

internal const val MENTION = "mention"
internal const val LINK = "link"
internal const val SPOILER = "spoiler"

/** A link of a message, opened outside but for our own invites: only the web ever is, whatever was written. */
fun openWebLink(context: Context, href: String) {
    val uri = Uri.parse(href)
    if (uri.scheme != "https" && uri.scheme != "http") return
    val asked = Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE)
    if (opensHere(href, BuildConfig.ROOFTOP_SITE_URL)) asked.setClass(context, MainActivity::class.java)
    runCatching { context.startActivity(asked) }
}

/**
 * Words of a message, its links and spoilers ready to be touched. A tap acts on what is under the finger; a long
 * press is the message's own, on a link as beside it, which a Compose link would keep for itself.
 */
@Composable
internal fun TouchableWords(
    words: AnnotatedString,
    style: TextStyle,
    openLabel: String,
    revealLabel: String,
    onOpenLink: (String) -> Unit,
    onProfile: ((String) -> Unit)?,
    onReveal: (Int) -> Unit,
    onLongPress: (() -> Unit)?,
) {
    val links = words.getStringAnnotations(LINK, 0, words.length)
    val spoilers = words.getStringAnnotations(SPOILER, 0, words.length)
    val mentions = if (onProfile == null) emptyList() else words.getStringAnnotations(MENTION, 0, words.length)
    if (links.isEmpty() && spoilers.isEmpty() && mentions.isEmpty()) {
        Text(text = words, style = style)
        return
    }
    val haptics = LocalHapticFeedback.current
    val open by rememberUpdatedState(onOpenLink)
    val profile by rememberUpdatedState(onProfile)
    val reveal by rememberUpdatedState(onReveal)
    val press by rememberUpdatedState(onLongPress)
    val layout = remember { arrayOfNulls<TextLayoutResult>(1) }
    Text(
        text = words,
        style = style,
        onTextLayout = { layout[0] = it },
        modifier = Modifier
            .semantics {
                customActions = links.map { one ->
                    CustomAccessibilityAction("$openLabel ${words.text.substring(one.start, one.end)}") { open(one.item); true }
                } + mentions.map { one ->
                    CustomAccessibilityAction("$openLabel ${words.text.substring(one.start, one.end)}") { profile?.invoke(one.item); true }
                } + spoilers.map { it.item }.distinct().map { index ->
                    CustomAccessibilityAction(revealLabel) { reveal(index.toInt()); true }
                }
            }
            .pointerInput(words) {
                detectTapGestures(
                    onLongPress = {
                        press?.let {
                            haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                            it()
                        }
                    },
                    onTap = { at ->
                        val char = layout[0]?.charAt(at) ?: return@detectTapGestures
                        val spoiler = words.getStringAnnotations(SPOILER, char, char + 1).firstOrNull()
                        if (spoiler != null) {
                            reveal(spoiler.item.toInt())
                        } else {
                            words.getStringAnnotations(MENTION, char, char + 1).firstOrNull()?.let { profile?.invoke(it.item) }
                            words.getStringAnnotations(LINK, char, char + 1).firstOrNull()?.let { open(it.item) }
                        }
                    },
                )
            },
    )
}

/** The character under the finger; null beside the words (after the end of a line). */
private fun TextLayoutResult.charAt(at: Offset): Int? {
    if (at.y < 0f || at.y > size.height) return null
    val line = getLineForVerticalPosition(at.y)
    if (at.x < getLineLeft(line) || at.x > getLineRight(line)) return null
    val near = getOffsetForPosition(at)
    // The nearest gap between two letters: the letter touched is on one side of it or the other.
    return listOf(near, near - 1).firstOrNull { it in 0 until layoutInput.text.length && getBoundingBox(it).contains(at) } ?: near
}
