package gg.rooftop.Rooftop.core.watch

import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import kotlin.math.roundToInt

/** What a pasted link points at, under the same rules as `shared/watch.ts`: YouTube and Twitch, nothing else. */
data class WatchTarget(
    val provider: String,
    val kind: String?,
    val videoId: String,
    val live: Boolean,
    val title: String? = null,
)

const val YOUTUBE = "youtube"
const val TWITCH = "twitch"

private const val LINK_MAX = 512
private val VIDEO_ID = Regex("^[A-Za-z0-9_-]{11}$")
private val YOUTUBE_PATHS = setOf("embed", "live", "shorts", "v")
private val TWITCH_CHANNEL = Regex("^[a-z0-9_]{2,32}$")
private val TWITCH_VOD = Regex("^\\d{5,15}$")
private val TWITCH_CLIP = Regex("^[A-Za-z0-9_-]{4,120}$")
private val TWITCH_SHORT = Regex("^twitch:/?/?@?([a-zA-Z0-9_]{2,32})$", RegexOption.IGNORE_CASE)
private val HAS_SCHEME = Regex("^https?://", RegexOption.IGNORE_CASE)
private val TWITCH_RESERVED = setOf(
    "directory", "downloads", "settings", "p", "search", "videos", "clip", "clips", "jobs", "turbo",
    "prime", "bits", "wallet", "subscriptions", "inventory", "drops", "friends", "messages", "login",
    "signup", "moderator", "popout", "embed", "u", "team", "communities", "collections", "store",
)

private fun linkOf(text: String): HttpUrl? = (if (HAS_SCHEME.containsMatchIn(text)) text else "https://$text").toHttpUrlOrNull()

private fun HttpUrl.parts(): List<String> = encodedPathSegments.filter { it.isNotEmpty() }

private fun isChannel(login: String) = TWITCH_CHANNEL.matches(login) && login !in TWITCH_RESERVED

private fun pasted(raw: String): String? = raw.trim().takeIf { it.isNotEmpty() && it.length <= LINK_MAX }

fun parseTwitchTarget(raw: String): WatchTarget? {
    val text = pasted(raw) ?: return null
    fun channel(name: String): WatchTarget? = name.lowercase().takeIf(::isChannel)?.let { WatchTarget(TWITCH, "live", it, true, "$name · Twitch") }
    TWITCH_SHORT.matchEntire(text)?.let { return channel(it.groupValues[1]) }

    val url = linkOf(text) ?: return null
    val host = url.host.removePrefix("www.")
    val parts = url.parts()
    val onSite = host == "twitch.tv" || host == "m.twitch.tv"
    if (host == "clips.twitch.tv" || (onSite && parts.getOrNull(1) == "clip" && parts.size > 2)) {
        val slug = if (onSite) parts[2] else parts.firstOrNull().orEmpty()
        if (!TWITCH_CLIP.matches(slug)) return null
        val from = if (onSite) parts[0].lowercase().takeIf(::isChannel) else null
        return WatchTarget(TWITCH, "clip", slug, false, if (from != null) "$from · Clip Twitch" else "Clip Twitch")
    }
    if (!onSite) return null
    val vod = parts.getOrNull(1)
    if (parts.firstOrNull() == "videos" && vod != null && TWITCH_VOD.matches(vod)) return WatchTarget(TWITCH, "vod", vod, false, "Twitch VOD #$vod")
    return parts.firstOrNull()?.let(::channel)
}

private fun youtubeHost(url: HttpUrl): String = url.host.removePrefix("www.").removePrefix("m.")

private fun isYouTube(host: String) = host == "youtube.com" || host == "music.youtube.com" || host == "youtube-nocookie.com"

fun parseYouTubeVideoId(raw: String): String? {
    val text = pasted(raw) ?: return null
    if (VIDEO_ID.matches(text)) return text
    val url = linkOf(text) ?: return null
    val host = youtubeHost(url)
    val parts = url.parts()
    val id = when {
        host == "youtu.be" -> parts.firstOrNull()
        !isYouTube(host) -> null
        else -> url.queryParameter("v")?.takeIf(VIDEO_ID::matches) ?: parts.getOrNull(1)?.takeIf { parts[0] in YOUTUBE_PATHS }
    }
    return id?.takeIf(VIDEO_ID::matches)
}

fun parseWatchTarget(raw: String): WatchTarget? =
    parseTwitchTarget(raw) ?: parseYouTubeVideoId(raw)?.let { WatchTarget(YOUTUBE, null, it, false) }

/** Whether what a server says to play has the shape of something its player can open: a server one added is anyone's. */
fun isPlayable(provider: String, kind: String?, videoId: String): Boolean = when {
    provider == YOUTUBE -> VIDEO_ID.matches(videoId)
    provider != TWITCH -> false
    kind == "vod" -> TWITCH_VOD.matches(videoId)
    kind == "clip" -> TWITCH_CLIP.matches(videoId)
    else -> isChannel(videoId.lowercase())
}

/** The picture of a video, asked for only when one opens the queue; Twitch has one for a live channel alone. */
fun watchThumbnailUrl(provider: String, kind: String?, videoId: String): String? = when {
    !isPlayable(provider, kind, videoId) -> null
    provider == YOUTUBE -> "https://i.ytimg.com/vi/$videoId/hqdefault.jpg"
    kind == null || kind == "live" -> "https://static-cdn.jtvnw.net/previews-ttv/live_user_${videoId.lowercase()}-320x180.jpg"
    else -> null
}

private val OUTSIDE = setOf("youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com", "youtu.be", "twitch.tv", "www.twitch.tv", "m.twitch.tv", "clips.twitch.tv")

/** Where the player's own page is served from. */
const val WATCH_PAGE = "/app/watch-player"

/** The one page that may fill the player's web view: this very address, asked for plainly. */
fun isWatchPage(site: String, link: String?, method: String = "GET"): Boolean = method == "GET" && link == site.trimEnd('/') + WATCH_PAGE

/** Each player's own rule on its smallest size, in dp: YouTube 200 × 200, Twitch 400 × 300. A dp cut in pixels may lose a hair. */
fun fitsPlayer(provider: String, width: Float, height: Float): Boolean =
    if (provider == TWITCH) width.roundToInt() >= 400 && height.roundToInt() >= 300 else width.roundToInt() >= 200 && height.roundToInt() >= 200

/** A link touched inside a player: it opens in the phone's browser, and only to the site of that player. */
fun opensOutside(link: String): Boolean = link.toHttpUrlOrNull()?.let { it.isHttps && it.host in OUTSIDE } == true
