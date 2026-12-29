package gg.rooftop.Rooftop

import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Rect
import android.net.Uri
import androidx.core.app.Person
import androidx.core.content.pm.ShortcutInfoCompat
import androidx.core.content.pm.ShortcutManagerCompat
import androidx.core.graphics.drawable.IconCompat
import gg.rooftop.Rooftop.core.model.CatchupChannelItem
import gg.rooftop.Rooftop.core.model.Group
import gg.rooftop.Rooftop.core.model.Person as RooftopPerson

/**
 * Publishes Android Sharing Shortcuts (Direct Share) so top recent Rooftop friends, groups,
 * and server channels appear directly as 1-tap target bubbles inside the Android OS Share Sheet
 * (Chrome, Photos, YouTube, screenshots, files).
 */
object DirectShareShortcuts {

    const val SHARE_CATEGORY = "gg.rooftop.Rooftop.category.SHARE_TARGET"
    private const val MAX_DIRECT_SHARE_TARGETS = 8

    sealed interface Target {
        data class Dm(val withId: String) : Target
        data class Channel(val slug: String, val channelId: String) : Target
    }

    fun shortcutIdForDm(withId: String): String = "share_dm:$withId"

    fun shortcutIdForChannel(slug: String, channelId: String): String = "share_ch:$slug:$channelId"

    fun parseShortcutId(raw: String?): Target? {
        val id = raw?.trim().orEmpty()
        if (id.startsWith("share_dm:")) {
            val target = id.removePrefix("share_dm:").trim()
            return if (target.isNotEmpty()) Target.Dm(target) else null
        }
        if (id.startsWith("share_ch:")) {
            val rest = id.removePrefix("share_ch:")
            val idx = rest.indexOf(':')
            if (idx > 0 && idx < rest.length - 1) {
                return Target.Channel(rest.substring(0, idx), rest.substring(idx + 1))
            }
        }
        return null
    }

    internal fun clampShortcutQuota(systemMax: Int): Int =
        systemMax.coerceIn(0, MAX_DIRECT_SHARE_TARGETS)

    internal fun safeShortcutLabel(primary: String, fallback: String, maxLen: Int = 24): String {
        val clean = primary.trim().ifEmpty { fallback.trim() }.ifEmpty { "Rooftop" }
        return clean.take(maxLen)
    }

    internal fun firstGlyphForIcon(label: String): String {
        val trimmed = label.trim()
        if (trimmed.isEmpty()) return "R"
        val cp = Character.codePointAt(trimmed, 0)
        val glyph = String(Character.toChars(cp))
        return if (Character.isLetter(cp)) glyph.uppercase() else glyph
    }

    internal fun rankFriendTargets(
        friends: List<RooftopPerson>,
        blockedIds: Set<String> = emptySet(),
    ): List<RooftopPerson> = friends
        .filter { !it.official && it.id.isNotBlank() && it.id !in blockedIds }
        .sortedWith(
            compareByDescending<RooftopPerson> { it.unread > 0 }
                .thenByDescending { it.lastAt }
                .thenByDescending { it.online }
                .thenBy { it.shownName.lowercase() },
        )

    fun publishTargets(
        context: Context,
        meAccountId: String,
        friends: List<RooftopPerson>,
        groups: List<Group>,
        catchup: List<CatchupChannelItem>,
        blockedIds: Set<String> = emptySet(),
    ) {
        val appCtx = context.applicationContext ?: context
        runCatching {
            val maxAllowed = clampShortcutQuota(
                runCatching { ShortcutManagerCompat.getMaxShortcutCountPerActivity(appCtx) }
                    .getOrDefault(MAX_DIRECT_SHARE_TARGETS),
            )
            if (maxAllowed <= 0) return@runCatching

            val entries = mutableListOf<ShortcutInfoCompat>()
            val categories = setOf(SHARE_CATEGORY)

            // 1. Prioritize recent/active friends (excluding official bot & blocked users)
            val rankedFriends = rankFriendTargets(friends, blockedIds)
            for (f in rankedFriends.take(4)) {
                if (entries.size >= maxAllowed) break
                val sid = shortcutIdForDm(f.id)
                val label = safeShortcutLabel(f.shownName, f.name, 24)
                val icon = initialCircleIcon(firstGlyphForIcon(label), 0xFF6554FA.toInt())
                val person = Person.Builder().setName(label).setKey(sid).setIcon(icon).build()
                val intent = Intent(Intent.ACTION_VIEW, Uri.parse("rooftop://dm/${Uri.encode(f.id)}"), appCtx, MainActivity::class.java)
                entries.add(
                    ShortcutInfoCompat.Builder(appCtx, sid)
                        .setShortLabel(label)
                        .setLongLabel(label)
                        .setLongLived(true)
                        .setRank(entries.size)
                        .setCategories(categories)
                        .setPerson(person)
                        .setIcon(icon)
                        .setIntent(intent)
                        .build(),
                )
            }

            // 2. Recent groups sorted by recency
            val rankedGroups = groups
                .filter { it.id.isNotBlank() }
                .sortedWith(compareByDescending<Group> { it.unread > 0 }.thenByDescending { it.lastAt })
            for (g in rankedGroups.take(2)) {
                if (entries.size >= maxAllowed) break
                val sid = shortcutIdForDm(g.id)
                val label = safeShortcutLabel(g.displayTitle(meAccountId), g.name, 24)
                val icon = initialCircleIcon(firstGlyphForIcon(label), 0xFF3A64E0.toInt())
                val person = Person.Builder().setName(label).setKey(sid).setIcon(icon).build()
                val intent = Intent(Intent.ACTION_VIEW, Uri.parse("rooftop://dm/${Uri.encode(g.id)}"), appCtx, MainActivity::class.java)
                entries.add(
                    ShortcutInfoCompat.Builder(appCtx, sid)
                        .setShortLabel(label)
                        .setLongLabel(label)
                        .setLongLived(true)
                        .setRank(entries.size)
                        .setCategories(categories)
                        .setPerson(person)
                        .setIcon(icon)
                        .setIntent(intent)
                        .build(),
                )
            }

            // 3. Most recent text channels across all servers
            val recentChannels = catchup
                .filter { it.serverSlug.isNotBlank() && it.channelId.isNotBlank() }
                .distinctBy { "${it.serverSlug}:${it.textChannelId.ifBlank { it.channelId }}" }
            for (ch in recentChannels) {
                if (entries.size >= maxAllowed) break
                val targetChId = ch.textChannelId.ifBlank { ch.channelId }
                val sid = shortcutIdForChannel(ch.serverSlug, targetChId)
                val cleanChannelName = safeShortcutLabel(ch.channelName, targetChId, 23)
                val shortLabel = "#$cleanChannelName".take(24)
                val longLabel = safeShortcutLabel("#$cleanChannelName · ${ch.serverName}", shortLabel, 40)
                val icon = initialCircleIcon("#", 0xFF21222A.toInt())
                val person = Person.Builder().setName(shortLabel).setKey(sid).setIcon(icon).build()
                val intent = Intent(
                    Intent.ACTION_VIEW,
                    Uri.parse("rooftop://r/${Uri.encode(ch.serverSlug)}/${Uri.encode(targetChId)}"),
                    appCtx,
                    MainActivity::class.java,
                )
                entries.add(
                    ShortcutInfoCompat.Builder(appCtx, sid)
                        .setShortLabel(shortLabel)
                        .setLongLabel(longLabel)
                        .setLongLived(true)
                        .setRank(entries.size)
                        .setCategories(categories)
                        .setPerson(person)
                        .setIcon(icon)
                        .setIntent(intent)
                        .build(),
                )
            }

            if (entries.isEmpty()) {
                ShortcutManagerCompat.removeAllDynamicShortcuts(appCtx)
            } else {
                ShortcutManagerCompat.setDynamicShortcuts(appCtx, entries)
            }
        }
    }

    fun clearAll(context: Context) {
        val appCtx = context.applicationContext ?: context
        runCatching {
            val existingIds = ShortcutManagerCompat.getShortcuts(
                appCtx,
                ShortcutManagerCompat.FLAG_MATCH_DYNAMIC or ShortcutManagerCompat.FLAG_MATCH_CACHED,
            ).map { it.id }
            ShortcutManagerCompat.removeAllDynamicShortcuts(appCtx)
            if (existingIds.isNotEmpty()) {
                ShortcutManagerCompat.removeLongLivedShortcuts(appCtx, existingIds)
            }
        }
    }

    /** A letter in white on a disc: who has no picture, in a notification or among the share targets. */
    @JvmStatic
    fun initialCircleIcon(letter: String, bgColor: Int): IconCompat {
        val size = 96
        val bmp = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bmp)
        val bg = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = bgColor }
        canvas.drawCircle(size / 2f, size / 2f, size / 2f, bg)
        val txt = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = 0xFFFFFFFF.toInt()
            textSize = 42f
            isFakeBoldText = true
        }
        val bounds = Rect()
        txt.getTextBounds(letter, 0, letter.length, bounds)
        val x = (size - bounds.width()) / 2f - bounds.left
        val y = (size + bounds.height()) / 2f - bounds.bottom
        canvas.drawText(letter, x, y, txt)
        return IconCompat.createWithBitmap(bmp)
    }
}
