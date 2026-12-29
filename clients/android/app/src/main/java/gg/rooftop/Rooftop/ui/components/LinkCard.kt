package gg.rooftop.Rooftop.ui.components

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Link
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil.compose.AsyncImage
import gg.rooftop.Rooftop.core.model.LinkPreview
import gg.rooftop.Rooftop.core.model.LinkPreviews
import gg.rooftop.Rooftop.core.model.messageLinks
import gg.rooftop.Rooftop.core.model.safeRemotePicture
import gg.rooftop.Rooftop.ui.theme.LocalRooftopPalette
import kotlinx.coroutines.delay

private const val CARD_PICTURE_MAX_PX = 256

/**
 * The card of a message's link: its site, title and picture. Drawn at once from the link alone and never of another
 * height once the server has answered, so the list does not jump. Asked for only while its message is on screen.
 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
fun LinkCard(href: String, previews: LinkPreviews, onAsk: suspend (String) -> LinkPreview?, onOpen: () -> Unit, onLongPress: () -> Unit) {
    val p = LocalRooftopPalette.current
    var preview by remember(href) { mutableStateOf(previews.known(href)) }
    LaunchedEffect(href) {
        if (!previews.shouldAsk(href)) return@LaunchedEffect
        delay(150) // A message only flung past asks nothing.
        preview = onAsk(href)
    }
    val address = remember(href) { messageLinks(href).firstOrNull()?.display ?: href }
    val picture = remember(preview) { safeRemotePicture(preview?.image) }
    // Follows the size of the letters, so three lines always fit.
    val height = with(LocalDensity.current) { 64.sp.toDp() }
    Row(
        modifier = Modifier
            .padding(top = 6.dp)
            .widthIn(max = 340.dp)
            .fillMaxWidth()
            .height(height)
            .clip(RoundedCornerShape(12.dp))
            .background(p.s2)
            .border(1.dp, p.hairline, RoundedCornerShape(12.dp))
            .combinedClickable(onClick = onOpen, onLongClick = onLongPress),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(modifier = Modifier.size(height).background(p.s1), contentAlignment = Alignment.Center) {
            Icon(Icons.Rounded.Link, contentDescription = null, tint = p.t3, modifier = Modifier.size(20.dp))
            if (picture != null) {
                AsyncImage(
                    model = rememberBoundedImageRequest(picture, maxPx = CARD_PICTURE_MAX_PX, crossfade = true),
                    contentDescription = null,
                    contentScale = ContentScale.Crop,
                    modifier = Modifier.fillMaxSize(),
                )
            }
        }
        Column(modifier = Modifier.weight(1f).padding(horizontal = 10.dp)) {
            val site = preview?.siteName?.takeIf { it.isNotBlank() } ?: address.substringBefore('/').substringBefore('?')
            Text(site, color = p.accentSoft, fontSize = 11.sp, lineHeight = 15.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(preview?.title?.takeIf { it.isNotBlank() } ?: address, color = p.t1, fontSize = 13.sp, lineHeight = 18.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
            preview?.description?.takeIf { it.isNotBlank() }?.let {
                Text(it, color = p.t3, fontSize = 11.sp, lineHeight = 15.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
    }
}
