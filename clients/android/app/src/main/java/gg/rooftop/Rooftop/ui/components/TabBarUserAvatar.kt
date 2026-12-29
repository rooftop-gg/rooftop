package gg.rooftop.Rooftop.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import coil.compose.AsyncImage
import gg.rooftop.Rooftop.core.model.PresenceStatus
import gg.rooftop.Rooftop.ui.assets.RooftopAssets
import gg.rooftop.Rooftop.ui.theme.LocalRooftopPalette

private const val TAB_BAR_AVATAR_MAX_PX = 128

enum class TabBarPresenceDotKind {
    ONLINE,
    AWAY,
    BUSY,
    INVISIBLE,
}

fun tabBarPresenceDotKind(status: PresenceStatus): TabBarPresenceDotKind = when (status) {
    PresenceStatus.ONLINE -> TabBarPresenceDotKind.ONLINE
    PresenceStatus.AWAY -> TabBarPresenceDotKind.AWAY
    PresenceStatus.BUSY -> TabBarPresenceDotKind.BUSY
    PresenceStatus.INVISIBLE -> TabBarPresenceDotKind.INVISIBLE
}

/**
 * Resolves the primary avatar URI and deterministic illustrated preset fallback URI
 * so custom avatars never flash an empty circle while loading.
 */
fun resolveTabBarAvatarUris(name: String, avatarUrl: String?): Pair<String, String> {
    val fallback = RooftopAssets.avatarPresetUri(RooftopAssets.avatarPresetSlotOf(name))
    val primary = if (!avatarUrl.isNullOrBlank()) avatarUrl else fallback
    return primary to fallback
}

/**
 * Reusable circular user avatar designed for bottom navigation bars:
 * - Instant illustrated Rooftop preset fallback underneath remote custom photos (zero blank flash)
 * - Active accent ring when selected, subtle hairline ring when unselected so dark avatars stand out
 * - Live presence status indicator at bottom-right with a transparent BlendMode.Clear cutout notch
 *   that blends cleanly over both solid bars and translucent Material 3 selection pills
 */
@Composable
fun TabBarUserAvatar(
    name: String,
    avatarUrl: String?,
    status: PresenceStatus = PresenceStatus.ONLINE,
    selected: Boolean = false,
    size: Dp = 26.dp,
    contentDescription: String? = null,
    modifier: Modifier = Modifier,
) {
    val p = LocalRooftopPalette.current
    val (primaryUri, fallbackUri) = remember(name, avatarUrl) {
        resolveTabBarAvatarUris(name, avatarUrl)
    }
    val ringWidth = if (selected) 1.75.dp else 1.dp
    val ringColor = if (selected) p.accent else p.t3.copy(alpha = 0.45f)
    val ringPadding = if (selected) 2.5.dp else 1.5.dp
    val dotSize = (size.value * 0.34f).coerceIn(8f, 10f).dp
    val dotKind = tabBarPresenceDotKind(status)

    Box(modifier = modifier.size(size)) {
        // Offscreen compositing lets BlendMode.Clear carve a true transparent notch behind the status dot.
        Box(
            modifier = Modifier
                .fillMaxSize()
                .graphicsLayer(compositingStrategy = CompositingStrategy.Offscreen)
                .drawWithContent {
                    drawContent()
                    val dotRadius = dotSize.toPx() / 2f
                    val cutoutRadius = dotRadius + 1.5.dp.toPx()
                    val center = Offset(
                        x = this.size.width - dotRadius,
                        y = this.size.height - dotRadius,
                    )
                    drawCircle(
                        color = androidx.compose.ui.graphics.Color.Transparent,
                        radius = cutoutRadius,
                        center = center,
                        blendMode = BlendMode.Clear,
                    )
                }
                .border(ringWidth, ringColor, CircleShape)
                .padding(ringPadding)
                .clip(CircleShape)
                .background(p.s2),
            contentAlignment = Alignment.Center,
        ) {
            if (primaryUri != fallbackUri) {
                AsyncImage(
                    model = rememberBoundedImageRequest(
                        data = fallbackUri,
                        maxPx = TAB_BAR_AVATAR_MAX_PX,
                        crossfade = false,
                    ),
                    contentDescription = null,
                    contentScale = ContentScale.Crop,
                    modifier = Modifier.fillMaxSize().clip(CircleShape),
                )
            }
            AsyncImage(
                model = rememberBoundedImageRequest(
                    data = primaryUri,
                    maxPx = TAB_BAR_AVATAR_MAX_PX,
                    crossfade = !primaryUri.startsWith("file:///android_asset/"),
                ),
                contentDescription = contentDescription ?: name,
                contentScale = ContentScale.Crop,
                modifier = Modifier.fillMaxSize().clip(CircleShape),
            )
        }

        // Crisp live presence indicator sitting inside the carved bottom-right notch.
        when (dotKind) {
            TabBarPresenceDotKind.INVISIBLE -> {
                Box(
                    modifier = Modifier
                        .align(Alignment.BottomEnd)
                        .size(dotSize)
                        .border(1.75.dp, p.t3, CircleShape)
                )
            }
            else -> {
                val dotColor = when (dotKind) {
                    TabBarPresenceDotKind.ONLINE -> p.green
                    TabBarPresenceDotKind.AWAY -> p.amber
                    TabBarPresenceDotKind.BUSY -> p.red
                    TabBarPresenceDotKind.INVISIBLE -> p.t3
                }
                Box(
                    modifier = Modifier
                        .align(Alignment.BottomEnd)
                        .size(dotSize)
                        .clip(CircleShape)
                        .background(dotColor)
                )
            }
        }
    }
}
