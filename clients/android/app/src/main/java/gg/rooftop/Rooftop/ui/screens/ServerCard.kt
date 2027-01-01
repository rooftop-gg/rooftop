package gg.rooftop.Rooftop.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Public
import androidx.compose.material.icons.rounded.Shield
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import coil.compose.AsyncImage
import gg.rooftop.Rooftop.core.model.MediaUrls
import gg.rooftop.Rooftop.core.model.cardNumbers
import gg.rooftop.Rooftop.core.model.siteParts
import gg.rooftop.Rooftop.ui.ActiveSpaceState
import gg.rooftop.Rooftop.ui.components.RooftopBrandMark
import gg.rooftop.Rooftop.ui.components.openWebLink
import gg.rooftop.Rooftop.ui.i18n.UiStrings
import gg.rooftop.Rooftop.ui.i18n.memberCount
import gg.rooftop.Rooftop.ui.i18n.serverCardWordsFor
import gg.rooftop.Rooftop.ui.i18n.serverWordsFor
import gg.rooftop.Rooftop.ui.theme.LocalRooftopPalette

/** The server's picture, Rooftop's mark on its own, else the letters of its name. */
@Composable
internal fun ServerCardLogo(space: ActiveSpaceState, size: Dp) {
    val url = MediaUrls.fileUrl(space.baseUrl, isHome = false, fileId = space.info.icon?.trim())
    if (url == null && space.info.open) RooftopBrandMark(size = size) else LogoTile(space.info.name, url, size)
}

/**
 * A server's card, under its name: its sentence, its numbers, then its site and its rules when it has them. The same as on
 * the web (`src/app/spaces/server-card.ts`) and the desktop.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun ServerCardBody(space: ActiveSpaceState, strings: UiStrings, onMembers: () -> Unit, onRules: () -> Unit) {
    val p = LocalRooftopPalette.current
    val words = serverCardWordsFor(strings)
    val context = LocalContext.current
    val info = space.info
    val site = siteParts(info.site)
    Column(modifier = Modifier.fillMaxWidth().padding(horizontal = 6.dp)) {
        if (!info.about.isNullOrBlank()) Text(directoryDescription(info.about), color = p.t2, fontSize = 13.sp, lineHeight = 18.sp)
        val numbers = if (space.connected) cardNumbers(info, space.members) else null
        if (numbers != null) {
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(12.dp),
                verticalArrangement = Arrangement.spacedBy(4.dp),
                modifier = Modifier.clip(RoundedCornerShape(8.dp)).clickable(onClickLabel = strings.members, role = Role.Button, onClick = onMembers).padding(vertical = 8.dp),
            ) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                    Box(Modifier.size(7.dp).clip(CircleShape).background(p.green))
                    Text(words.online.replace("{0}", "${numbers.online}"), color = p.t3, fontSize = 12.sp)
                }
                Text(memberCount(numbers.members, strings), color = p.t3, fontSize = 12.sp)
                Text(words.voice.replace("{0}", "${numbers.voice}"), color = p.t3, fontSize = 12.sp)
            }
        } else if (!space.connected) {
            Box(modifier = Modifier.height(32.dp))
        }
        if (site != null || info.rules.isNotEmpty()) {
            FlowRow(horizontalArrangement = Arrangement.spacedBy(14.dp)) {
                if (site != null) {
                    CardLink(Icons.Rounded.Public, { openWebLink(context, site.href) }) {
                        // The host is never cut: a look-alike is told by its end.
                        Text(site.host, color = p.accentSoft, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                        if (site.rest.isNotEmpty()) {
                            Text(site.rest, color = p.accentSoft, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                        }
                    }
                }
                if (info.rules.isNotEmpty()) {
                    CardLink(Icons.Rounded.Shield, onRules) {
                        Text(serverWordsFor(strings).rules, color = p.accentSoft, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                    }
                }
            }
        }
    }
}

@Composable
private fun CardLink(icon: ImageVector, onClick: () -> Unit, words: @Composable RowScope.() -> Unit) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier.clip(RoundedCornerShape(8.dp)).clickable(role = Role.Button, onClick = onClick).heightIn(min = 44.dp),
    ) {
        Icon(icon, contentDescription = null, tint = LocalRooftopPalette.current.accentSoft, modifier = Modifier.padding(end = 5.dp).size(15.dp))
        words()
    }
}

/** A server's rules on arrival. One way out, its button: what scrolls is above it, whatever the height of the screen. */
@Composable
internal fun ServerRulesWindow(space: ActiveSpaceState, strings: UiStrings, onRead: () -> Unit) {
    val p = LocalRooftopPalette.current
    val words = serverCardWordsFor(strings)
    val shape = RoundedCornerShape(16.dp)
    Dialog(onDismissRequest = {}, properties = DialogProperties(dismissOnBackPress = false, dismissOnClickOutside = false, usePlatformDefaultWidth = false)) {
        Column(modifier = Modifier.safeDrawingPadding().padding(16.dp).widthIn(max = 440.dp).clip(shape).background(p.s1).border(1.dp, p.hairlineStrong, shape)) {
            Column(modifier = Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState())) {
                MediaUrls.fileUrl(space.baseUrl, isHome = false, fileId = space.info.banner?.trim())?.let {
                    AsyncImage(model = it, contentDescription = null, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxWidth().height(110.dp).background(p.s2))
                }
                Column(modifier = Modifier.padding(20.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    ServerCardLogo(space, 48.dp)
                    Text(
                        words.welcome.replace("{0}", space.info.name),
                        color = p.t1, fontSize = 20.sp, lineHeight = 26.sp, fontWeight = FontWeight.Bold, modifier = Modifier.semantics { heading() },
                    )
                    Column {
                        space.info.rules.forEachIndexed { at, rule ->
                            HorizontalDivider(color = p.hairline)
                            Row(modifier = Modifier.fillMaxWidth().semantics(mergeDescendants = true) {}.padding(vertical = 10.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                                Box(Modifier.size(22.dp).clip(CircleShape).background(p.s2), contentAlignment = Alignment.Center) {
                                    Text("${at + 1}", color = p.t2, fontSize = 11.sp, lineHeight = 13.sp, fontWeight = FontWeight.SemiBold)
                                }
                                Text(rule, color = p.t1, fontSize = 14.sp, lineHeight = 20.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
                            }
                        }
                    }
                }
            }
            HorizontalDivider(color = p.hairline)
            Button(
                onClick = onRead,
                shape = RoundedCornerShape(12.dp),
                colors = ButtonDefaults.buttonColors(containerColor = p.accent, contentColor = p.accentInk),
                modifier = Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 12.dp).heightIn(min = 48.dp),
            ) {
                Text(words.enter, fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
            }
        }
    }
}
