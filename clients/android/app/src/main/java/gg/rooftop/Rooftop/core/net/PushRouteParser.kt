package gg.rooftop.Rooftop.core.net

import gg.rooftop.Rooftop.core.model.SavedCustomServer
import gg.rooftop.Rooftop.core.model.SpaceEntry
import gg.rooftop.Rooftop.core.model.slugAt

/**
 * Canonical Rooftop push notification key parser matching `server/home/` and `src/app/friends/friend-events.ts`.
 * Safely preserves `https://` colons inside server base URLs.
 */
sealed interface PushRoute {
    data class Dm(val targetId: String) : PushRoute
    data class Call(val targetId: String, val autoAnswer: Boolean) : PushRoute
    data class Room(val channelId: String, val rawBase: String?, val messageId: Long? = null) : PushRoute
    data class FriendVoice(val rawBase: String, val roomId: String) : PushRoute
    data object FriendRequests : PushRoute
    data object WhatsNew : PushRoute
    data object MessagesHome : PushRoute
}

object PushRouteParser {

    fun parse(rawKey: String?): PushRoute? {
        val key = rawKey?.trim().orEmpty()
        if (key.isEmpty()) return null
        return when {
            key == "update" -> PushRoute.WhatsNew
            key == "test" || key == "fallback" -> PushRoute.MessagesHome
            key.startsWith("call_answer:") -> {
                val id = key.removePrefix("call_answer:").trim()
                if (id.isNotEmpty()) PushRoute.Call(id, autoAnswer = true) else null
            }
            key.startsWith("call:") -> {
                val id = key.removePrefix("call:").trim()
                if (id.isNotEmpty()) PushRoute.Call(id, autoAnswer = false) else null
            }
            key.startsWith("dm:") -> {
                val id = key.removePrefix("dm:").trim()
                if (id.isNotEmpty()) PushRoute.Dm(id) else null
            }
            key.startsWith("group:") -> {
                val id = key.removePrefix("group:").trim()
                if (id.isNotEmpty()) PushRoute.Dm(id) else null
            }
            key.startsWith("friend:") -> {
                val id = key.removePrefix("friend:").trim()
                if (id.isNotEmpty()) PushRoute.Dm(id) else PushRoute.MessagesHome
            }
            key.startsWith("ask:") -> PushRoute.FriendRequests
            key.startsWith("room:") -> {
                val rest = key.removePrefix("room:")
                val sep = rest.indexOf(':')
                val channelId = (if (sep > 0) rest.substring(0, sep) else rest).trim()
                val rawBase = if (sep > 0) rest.substring(sep + 1).trim().takeIf { it.isNotEmpty() } else null
                if (channelId.isNotEmpty()) PushRoute.Room(channelId, rawBase) else null
            }
            key.startsWith("msg:") -> {
                val rest = key.removePrefix("msg:")
                val sep = rest.indexOf(':')
                val channelId = (if (sep > 0) rest.substring(0, sep) else rest).trim()
                val rawBase = if (sep > 0) rest.substring(sep + 1).trim().takeIf { it.isNotEmpty() } else null
                if (channelId.isNotEmpty()) PushRoute.Room(channelId, rawBase) else null
            }
            key.startsWith("tag:") -> {
                // `tag:<channel>:<msgId>:<base>` or collapsed `tag:<channel>:<base>`
                val rest = key.removePrefix("tag:")
                val firstSep = rest.indexOf(':')
                if (firstSep <= 0) return null
                val channelId = rest.substring(0, firstSep).trim()
                val tail = rest.substring(firstSep + 1)
                if (tail.startsWith("http://", ignoreCase = true) || tail.startsWith("https://", ignoreCase = true)) {
                    return if (channelId.isNotEmpty()) PushRoute.Room(channelId, tail.trim()) else null
                }
                val secondSep = tail.indexOf(':')
                val msgId = (if (secondSep > 0) tail.substring(0, secondSep) else tail).toLongOrNull()
                val rawBase = if (secondSep > 0) tail.substring(secondSep + 1).trim().takeIf { it.isNotEmpty() } else null
                if (channelId.isNotEmpty()) PushRoute.Room(channelId, rawBase, msgId) else null
            }
            key.startsWith("at:") -> {
                val channelId = key.removePrefix("at:").substringBefore(':').trim()
                if (channelId.isNotEmpty()) PushRoute.Room(channelId, rawBase = null) else null
            }
            key.startsWith("friendvoice:") -> {
                val parts = key.removePrefix("friendvoice:").split('|')
                val rawBase = parts.getOrNull(1)?.trim().orEmpty()
                val roomId = parts.getOrNull(2)?.trim().orEmpty()
                if (rawBase.isNotEmpty() && roomId.isNotEmpty()) PushRoute.FriendVoice(rawBase, roomId) else null
            }
            else -> null
        }
    }

    /** The server a notification comes from. Null when it is neither known here nor one of Rooftop's. */
    fun resolveSlug(
        rawBase: String?,
        spaces: List<SpaceEntry>,
        frontUrl: String,
        fallbackSlug: String,
        kept: List<SavedCustomServer> = emptyList(),
    ): String? =
        if (rawBase.isNullOrBlank()) fallbackSlug.ifBlank { "hub" } else slugAt(rawBase, frontUrl, spaces, kept)
}
