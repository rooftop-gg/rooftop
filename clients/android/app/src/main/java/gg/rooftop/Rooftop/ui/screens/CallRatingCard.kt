package gg.rooftop.Rooftop.ui.screens

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import gg.rooftop.Rooftop.core.model.CallRatingProtocol
import gg.rooftop.Rooftop.core.model.CallRatingReason
import gg.rooftop.Rooftop.core.model.PendingCallRating
import gg.rooftop.Rooftop.ui.i18n.UiStrings
import gg.rooftop.Rooftop.ui.i18n.rateWordsFor
import gg.rooftop.Rooftop.ui.theme.LocalRooftopPalette
import kotlinx.coroutines.delay

/**
 * Non-blocking 0-5 post-call rating card matching Web (`clients/web/rate.ts`) & Desktop (`rate_card.rs`).
 * Auto-dismisses with `rate_skip` after 20 s if no score is tapped.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun CallRatingCard(
    pending: PendingCallRating,
    strings: UiStrings,
    onSubmit: (score: Int, reasons: Set<CallRatingReason>, text: String) -> Unit,
    onDismiss: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val p = LocalRooftopPalette.current
    val words = remember(strings) { rateWordsFor(strings) }
    var selectedScore by remember(pending.ask) { mutableStateOf<Int?>(null) }
    var selectedReasons by remember(pending.ask) { mutableStateOf<Set<CallRatingReason>>(emptySet()) }
    var comment by remember(pending.ask) { mutableStateOf("") }

    LaunchedEffect(pending.ask, selectedScore) {
        if (selectedScore == null) {
            delay(CallRatingProtocol.AUTO_DISMISS_MS)
            onDismiss()
        }
    }

    Box(
        modifier = modifier
            .fillMaxWidth()
            .navigationBarsPadding()
            .imePadding()
            .padding(horizontal = 14.dp, vertical = 12.dp),
        contentAlignment = Alignment.BottomCenter,
    ) {
        Column(
            modifier = Modifier
                .widthIn(max = 420.dp)
                .fillMaxWidth()
                .clip(RoundedCornerShape(16.dp))
                .background(p.s1)
                .border(1.dp, p.hairlineStrong, RoundedCornerShape(16.dp))
                .padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = words.title,
                    color = p.t1,
                    fontSize = 15.sp,
                    fontWeight = FontWeight.SemiBold,
                    modifier = Modifier.weight(1f),
                )
                IconButton(
                    onClick = {
                        val score = selectedScore
                        if (score == null) onDismiss()
                        else onSubmit(score, selectedReasons, comment)
                    },
                    modifier = Modifier.size(32.dp),
                ) {
                    Icon(
                        imageVector = Icons.Rounded.Close,
                        contentDescription = words.close,
                        tint = p.t3,
                        modifier = Modifier.size(18.dp),
                    )
                }
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                for (value in 0..5) {
                    val isPicked = selectedScore == value
                    val bg = when {
                        !isPicked -> p.s2
                        value <= 2 -> p.red
                        value == 3 -> p.amber
                        else -> p.accent
                    }
                    val fg = when {
                        !isPicked -> p.t1
                        value == 3 -> if (p.isDark) p.s0 else Color.White
                        value >= 4 -> p.accentInk
                        else -> Color.White
                    }
                    Box(
                        modifier = Modifier
                            .weight(1f)
                            .height(40.dp)
                            .clip(RoundedCornerShape(10.dp))
                            .background(bg)
                            .border(1.dp, if (isPicked) bg else p.hairline, RoundedCornerShape(10.dp))
                            .clickable {
                                selectedScore = value
                                if (value > 2) selectedReasons = emptySet()
                            },
                        contentAlignment = Alignment.Center,
                    ) {
                        Text(
                            text = value.toString(),
                            color = fg,
                            fontSize = 15.sp,
                            fontWeight = FontWeight.SemiBold,
                        )
                    }
                }
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Text(words.low, color = p.t3, fontSize = 11.sp)
                Text(words.high, color = p.t3, fontSize = 11.sp)
            }

            AnimatedVisibility(visible = selectedScore != null) {
                val score = selectedScore ?: 0
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(
                        text = if (score <= 2) words.whatWrong else words.aWord,
                        color = p.t2,
                        fontSize = 13.sp,
                        fontWeight = FontWeight.Medium,
                    )
                    if (score <= 2) {
                        FlowRow(
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                            verticalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            for (reason in CallRatingReason.entries) {
                                val active = reason in selectedReasons
                                Box(
                                    modifier = Modifier
                                        .clip(RoundedCornerShape(999.dp))
                                        .background(if (active) p.accent.copy(alpha = 0.20f) else p.s2)
                                        .border(
                                            1.dp,
                                            if (active) p.accent else p.hairline,
                                            RoundedCornerShape(999.dp),
                                        )
                                        .clickable {
                                            selectedReasons = if (active) selectedReasons - reason else selectedReasons + reason
                                        }
                                        .padding(horizontal = 10.dp, vertical = 6.dp),
                                ) {
                                    Text(
                                        text = words.reasonLabel(reason),
                                        color = if (active) p.accentSoft else p.t1,
                                        fontSize = 12.sp,
                                        fontWeight = FontWeight.Medium,
                                    )
                                }
                            }
                        }
                    }
                    OutlinedTextField(
                        value = comment,
                        onValueChange = { comment = it.take(CallRatingProtocol.TEXT_MAX) },
                        placeholder = {
                            Text(
                                text = if (score <= 2) words.whatPlaceholder else words.wordPlaceholder,
                                color = p.t3,
                                fontSize = 13.sp,
                            )
                        },
                        maxLines = 3,
                        colors = OutlinedTextFieldDefaults.colors(
                            focusedBorderColor = p.accent,
                            unfocusedBorderColor = p.hairline,
                            focusedTextColor = p.t1,
                            unfocusedTextColor = p.t1,
                            cursorColor = p.accent,
                        ),
                        shape = RoundedCornerShape(10.dp),
                        modifier = Modifier.fillMaxWidth(),
                    )
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.End,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        TextButton(onClick = { onSubmit(score, selectedReasons, "") }) {
                            Text(words.skip, color = p.t2, fontSize = 13.sp)
                        }
                        Spacer(Modifier.size(4.dp))
                        Button(
                            onClick = { onSubmit(score, selectedReasons, comment) },
                            colors = ButtonDefaults.buttonColors(
                                containerColor = p.accent,
                                contentColor = p.accentInk,
                            ),
                            shape = RoundedCornerShape(10.dp),
                        ) {
                            Text(words.send, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                        }
                    }
                }
            }
        }
    }
}
