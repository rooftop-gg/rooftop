package gg.rooftop.Rooftop.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil.compose.AsyncImage
import coil.request.ImageRequest
import gg.rooftop.Rooftop.core.model.ReleaseNoteEntry
import gg.rooftop.Rooftop.ui.components.PageHeader
import gg.rooftop.Rooftop.ui.i18n.UiStrings
import gg.rooftop.Rooftop.ui.theme.LocalRooftopPalette

private data class DayReleaseGroup(
    val date: String,
    val newestVersion: String,
    val oldestVersion: String,
    val title: String?,
    val newItems: List<String>,
    val betterItems: List<String>,
    val fixedItems: List<String>,
)

private fun groupReleaseNotesByDay(notes: List<ReleaseNoteEntry>): List<DayReleaseGroup> {
    val out = mutableListOf<DayReleaseGroup>()
    for (rel in notes) {
        if (rel.newItems.isEmpty() && rel.betterItems.isEmpty() && rel.fixedItems.isEmpty()) continue
        val last = out.lastOrNull()
        if (last != null && rel.date.isNotBlank() && last.date == rel.date) {
            out[out.lastIndex] = last.copy(
                oldestVersion = rel.version,
                title = last.title ?: rel.title,
                newItems = (last.newItems + rel.newItems).distinct(),
                betterItems = (last.betterItems + rel.betterItems).distinct(),
                fixedItems = (last.fixedItems + rel.fixedItems).distinct(),
            )
        } else {
            out.add(
                DayReleaseGroup(
                    date = rel.date,
                    newestVersion = rel.version,
                    oldestVersion = rel.version,
                    title = rel.title,
                    newItems = rel.newItems.distinct(),
                    betterItems = rel.betterItems.distinct(),
                    fixedItems = rel.fixedItems.distinct(),
                ),
            )
        }
    }
    return out
}

private fun formatIsoReleaseDate(iso: String, langCode: String): String {
    val parts = iso.trim().split('-')
    if (parts.size != 3) return iso
    val y = parts[0].toIntOrNull() ?: return iso
    val m = parts[1].toIntOrNull() ?: return iso
    val d = parts[2].toIntOrNull() ?: return iso
    if (m !in 1..12 || d !in 1..31) return iso
    return runCatching {
        val locale = java.util.Locale.forLanguageTag(langCode.ifBlank { "en" })
        val cal = java.util.Calendar.getInstance(java.util.TimeZone.getTimeZone("UTC"))
        cal.set(y, m - 1, d, 12, 0, 0)
        val df = java.text.DateFormat.getDateInstance(java.text.DateFormat.MEDIUM, locale)
        df.timeZone = java.util.TimeZone.getTimeZone("UTC")
        df.format(cal.time)
    }.getOrDefault(iso)
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun WhatsNewSheet(
    version: String,
    notes: List<ReleaseNoteEntry>,
    langCode: String,
    strings: UiStrings,
    onRefresh: () -> Unit = {},
    onDismiss: () -> Unit,
) {
    val p = LocalRooftopPalette.current
    val isFrench = langCode.startsWith("fr", ignoreCase = true)
    var filter by remember { mutableStateOf<String?>(null) }
    val grouped = remember(notes) { groupReleaseNotesByDay(notes) }

    LaunchedEffect(Unit) {
        if (notes.isEmpty()) onRefresh()
    }

    val allLabel = if (isFrench) "Tout" else "All"
    val newLabel = if (isFrench) "Nouveautés" else "New"
    val betterLabel = if (isFrench) "Améliorations" else "Improved"
    val fixedLabel = if (isFrench) "Correctifs" else "Fixed"
    val latestLabel = if (isFrench) "Actuelle" else "Latest"

    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState,
        containerColor = p.s1,
    ) {
        LazyColumn(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 20.dp),
            contentPadding = PaddingValues(bottom = 28.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            item {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Text(strings.whatsNew, color = p.t1, fontWeight = FontWeight.Bold, fontSize = 18.sp)
                        Surface(color = p.s2, shape = RoundedCornerShape(8.dp)) {
                            Text(
                                "Rooftop $version",
                                color = p.t3,
                                fontSize = 12.sp,
                                fontWeight = FontWeight.Medium,
                                modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                            )
                        }
                    }
                    LazyRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        val pills = listOf(
                            Triple(null, allLabel, null),
                            Triple("new", newLabel, p.green),
                            Triple("better", betterLabel, p.accentSoft),
                            Triple("fixed", fixedLabel, p.amber),
                        )
                        items(pills) { (kind, label, dot) ->
                            val selected = filter == kind
                            Surface(
                                color = if (selected) p.accent.copy(alpha = 0.22f) else p.s2,
                                shape = CircleShape,
                                modifier = Modifier
                                    .border(
                                        1.dp,
                                        if (selected) p.accent.copy(alpha = 0.55f) else p.hairline,
                                        CircleShape,
                                    )
                                    .clip(CircleShape)
                                    .clickable { filter = kind },
                            ) {
                                Row(
                                    modifier = Modifier.padding(horizontal = 11.dp, vertical = 6.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(5.dp),
                                ) {
                                    if (dot != null) {
                                        Box(
                                            modifier = Modifier
                                                .size(6.dp)
                                                .clip(CircleShape)
                                                .background(dot),
                                        )
                                    }
                                    Text(
                                        label,
                                        color = if (selected) p.t1 else p.t2,
                                        fontSize = 12.sp,
                                        fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium,
                                    )
                                }
                            }
                        }
                    }
                }
            }
            if (grouped.isEmpty()) {
                item {
                    Column(
                        modifier = Modifier.fillMaxWidth().padding(vertical = 20.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        Text(
                            if (isFrench) "Impossible de charger les nouveautés hors ligne." else "Couldn't load release notes offline.",
                            color = p.t3,
                            fontSize = 13.sp,
                        )
                        OutlinedButton(onClick = onRefresh) {
                            Text(strings.retry, color = p.t1)
                        }
                    }
                }
            } else {
                val filtered = grouped.mapIndexedNotNull { idx, day ->
                    val showNew = (filter == null || filter == "new") && day.newItems.isNotEmpty()
                    val showBetter = (filter == null || filter == "better") && day.betterItems.isNotEmpty()
                    val showFixed = (filter == null || filter == "fixed") && day.fixedItems.isNotEmpty()
                    if (!showNew && !showBetter && !showFixed) null else Triple(idx == 0, day, Triple(showNew, showBetter, showFixed))
                }
                items(filtered, key = { (_, day, _) -> "${day.date}:${day.newestVersion}" }) { (isLatest, day, flags) ->
                    val (showNew, showBetter, showFixed) = flags
                    val verBadge = if (day.newestVersion == day.oldestVersion) {
                        "Rooftop ${day.newestVersion}"
                    } else {
                        "Rooftop ${day.oldestVersion} → ${day.newestVersion}"
                    }
                    Surface(
                        color = p.s2,
                        shape = RoundedCornerShape(14.dp),
                        modifier = Modifier
                            .fillMaxWidth()
                            .border(
                                1.dp,
                                if (isLatest) p.accent.copy(alpha = 0.45f) else p.hairline,
                                RoundedCornerShape(14.dp),
                            ),
                    ) {
                        Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.SpaceBetween,
                            ) {
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(7.dp),
                                ) {
                                    Text(
                                        formatIsoReleaseDate(day.date, langCode),
                                        color = p.t1,
                                        fontWeight = FontWeight.Bold,
                                        fontSize = 14.sp,
                                    )
                                    if (isLatest) {
                                        Surface(
                                            color = p.green.copy(alpha = 0.16f),
                                            shape = CircleShape,
                                            modifier = Modifier.border(1.dp, p.green.copy(alpha = 0.4f), CircleShape),
                                        ) {
                                            Text(
                                                latestLabel,
                                                color = p.green,
                                                fontSize = 10.sp,
                                                fontWeight = FontWeight.SemiBold,
                                                modifier = Modifier.padding(horizontal = 7.dp, vertical = 2.dp),
                                            )
                                        }
                                    }
                                }
                                Surface(color = p.s3, shape = RoundedCornerShape(6.dp)) {
                                    Text(
                                        verBadge,
                                        color = p.t2,
                                        fontSize = 11.sp,
                                        fontWeight = FontWeight.SemiBold,
                                        modifier = Modifier.padding(horizontal = 7.dp, vertical = 2.dp),
                                    )
                                }
                            }
                            if (!day.title.isNullOrBlank()) {
                                Text(day.title, color = p.t1, fontWeight = FontWeight.SemiBold, fontSize = 14.sp)
                            }
                            if (showNew) WhatsNewGroup(newLabel, p.green, day.newItems)
                            if (showBetter) WhatsNewGroup(betterLabel, p.accentSoft, day.betterItems)
                            if (showFixed) WhatsNewGroup(fixedLabel, p.amber, day.fixedItems)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun WhatsNewGroup(label: String, color: Color, items: List<String>) {
    val p = LocalRooftopPalette.current
    Column(verticalArrangement = Arrangement.spacedBy(5.dp)) {
        Surface(
            color = color.copy(alpha = 0.14f),
            shape = CircleShape,
            modifier = Modifier.border(1.dp, color.copy(alpha = 0.35f), CircleShape),
        ) {
            Row(
                modifier = Modifier.padding(horizontal = 8.dp, vertical = 2.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(5.dp),
            ) {
                Box(modifier = Modifier.size(6.dp).clip(CircleShape).background(color))
                Text(label, color = color, fontSize = 11.sp, fontWeight = FontWeight.SemiBold)
            }
        }
        items.forEach { line ->
            Row(verticalAlignment = Alignment.Top) {
                Text("•", color = p.t3, modifier = Modifier.padding(end = 6.dp))
                Text(line, color = p.t2, fontSize = 13.sp)
            }
        }
    }
}
