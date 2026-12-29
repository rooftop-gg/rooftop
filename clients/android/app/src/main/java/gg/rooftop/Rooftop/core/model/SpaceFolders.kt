package gg.rooftop.Rooftop.core.model

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.add
import kotlinx.serialization.json.addJsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray

/*
 * Folders of servers and the order of the servers. The rules are those of shared/space-folders.ts, and the tests run
 * the same cases (space-folders.cases.json). A folder shows where the first of its servers is in the order.
 */

/** One place of the servers list: a server, or a folder with its servers in order. */
sealed interface SpaceRailItem

data class SpaceServer(val slug: String) : SpaceRailItem

/** `name` is '' when nobody named it, `color` is `#RRGGBB` or '' for the plain one. */
@Serializable
data class SpaceFolder(
    val id: String,
    val name: String = "",
    val color: String = "",
    val slugs: List<String> = emptyList(),
) : SpaceRailItem

/** What is moved, or what it is moved by. */
sealed interface SpaceRef {
    data class Server(val slug: String) : SpaceRef
    data class Folder(val id: String) : SpaceRef
}

enum class SpaceDrop { BEFORE, AFTER, INTO }

const val SPACE_FOLDER_NAME_MAX = 32
private const val SPACE_FOLDER_NAMES_CUT = 64
private val FOLDER_COLOR = Regex("^#[0-9a-fA-F]{6}$")

/** A name cut at its longest, never in the middle of an emoji. */
fun cutFolderName(raw: String): String =
    raw.take(SPACE_FOLDER_NAME_MAX).let { if (it.lastOrNull()?.isHighSurrogate() == true) it.dropLast(1) else it }

private fun JsonElement?.text(): String? = (this as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull

private fun texts(raw: JsonElement?): List<String> =
    (raw as? JsonArray).orEmpty().mapNotNull { it.text()?.takeIf(String::isNotEmpty) }

/** Folders as they came, without what is not a folder. */
fun readSpaceFolders(raw: JsonElement?): List<SpaceFolder> = (raw as? JsonArray).orEmpty().mapNotNull { one ->
    val o = one as? JsonObject ?: return@mapNotNull null
    val id = o["id"].text()?.takeIf { it.isNotEmpty() } ?: return@mapNotNull null
    if (o["slugs"] !is JsonArray) return@mapNotNull null
    SpaceFolder(
        id = id,
        name = cutFolderName(o["name"].text().orEmpty().trim()),
        color = o["color"].text()?.takeIf { FOLDER_COLOR.matches(it) }.orEmpty(),
        slugs = texts(o["slugs"]),
    )
}

/** The account's order and folders as the server sends them, `at` its clock; null when it sent none. */
data class SpaceLayout(val order: List<String>, val folders: List<SpaceFolder>, val at: Long)

fun readSpaceLayout(raw: JsonElement?): SpaceLayout? {
    val o = raw as? JsonObject ?: return null
    val at = (o["at"] as? JsonPrimitive)?.longOrNull ?: return null
    return SpaceLayout(texts(o["order"]), readSpaceFolders(o["folders"]), at)
}

/** What is sent when the person changed the list. An empty name and colour are said too. */
fun spaceLayoutMessage(order: List<String>, folders: List<SpaceFolder>): JsonObject = buildJsonObject {
    put("t", "space_layout")
    putJsonArray("order") { order.forEach(::add) }
    putJsonArray("folders") {
        folders.forEach { folder ->
            addJsonObject {
                put("id", folder.id)
                put("name", folder.name)
                put("color", folder.color)
                putJsonArray("slugs") { folder.slugs.forEach(::add) }
            }
        }
    }
}

/** The list: the servers one has now, in the kept order and folders. A server just joined comes last, in no folder. */
fun spaceRail(slugs: List<String>, order: List<String>, folders: List<SpaceFolder>): List<SpaceRailItem> {
    val mine = slugs.filter { it.isNotEmpty() }.distinct()
    val ordered = (order.filter { it in mine } + mine).distinct()
    val folderOf = HashMap<String, SpaceFolder>()
    folders.distinctBy { it.id }.forEach { folder -> folder.slugs.forEach { folderOf.putIfAbsent(it, folder) } }
    return ordered.groupBy { slug -> folderOf[slug]?.let { SpaceRef.Folder(it.id) } ?: SpaceRef.Server(slug) }.values.map { inside ->
        folderOf[inside.first()]?.copy(slugs = inside) ?: SpaceServer(inside.first())
    }
}

/** Every server of the list, from top to bottom, folders open or not. */
fun spaceRailSlugs(items: List<SpaceRailItem>): List<String> = items.flatMap {
    when (it) {
        is SpaceServer -> listOf(it.slug)
        is SpaceFolder -> it.slugs
    }
}

fun folderHolding(items: List<SpaceRailItem>, slug: String): SpaceFolder? =
    items.firstOrNull { it is SpaceFolder && slug in it.slugs } as SpaceFolder?

private fun placeOf(items: List<SpaceRailItem>, ref: SpaceRef): Int = items.indexOfFirst {
    when (ref) {
        is SpaceRef.Server -> it is SpaceServer && it.slug == ref.slug
        is SpaceRef.Folder -> it is SpaceFolder && it.id == ref.id
    }
}

/**
 * The list as it was changed on screen, with the servers and folders this phone knows and does not show now (a list not
 * all there yet, a server away): each stays in its folder, or under what it was under. Only shown ones move.
 */
fun keepHiddenSpaces(items: List<SpaceRailItem>, order: List<String>, folders: List<SpaceFolder>): List<SpaceRailItem> {
    val shown = spaceRailSlugs(items).toSet()
    val known = (order + folders.flatMap { it.slugs }).distinct()
    val out = items.toMutableList()
    var next = 0
    for (one in spaceRail(known, order, folders)) {
        val slugs = spaceRailSlugs(listOf(one))
        val hidden = slugs.filter { it !in shown }
        val still = if (one is SpaceFolder) placeOf(out, SpaceRef.Folder(one.id)) else -1
        val place = if (still >= 0) still else out.indexOfFirst { x -> spaceRailSlugs(listOf(x)).any { it in slugs } }
        if (place >= 0) next = place + 1
        val folder = out.getOrNull(still) as? SpaceFolder
        if (folder != null) {
            val inside = folder.slugs.toMutableList()
            var at = 0
            for (slug in slugs) {
                val here = inside.indexOf(slug)
                if (here >= 0) at = here + 1
                else if (slug !in shown) inside.add(at++, slug)
            }
            out[still] = folder.copy(slugs = inside)
        } else if (hidden.isNotEmpty()) {
            // A folder of hidden servers alone stays one; one undone on screen is undone for them too.
            val kept = if (hidden.size == slugs.size) listOf(one) else hidden.map(::SpaceServer)
            out.addAll(next, kept)
            next += kept.size
        }
    }
    return out
}

/**
 * The list after `dragged` is put before, after or into `target` (null: at the very end, in no folder). A server into a
 * server makes the folder `newId`. A folder never goes into another: by a server of one, it goes beside that folder.
 * Null when nothing changes.
 */
fun moveInSpaceRail(items: List<SpaceRailItem>, dragged: SpaceRef, target: SpaceRef?, where: SpaceDrop, newId: String): List<SpaceRailItem>? {
    val next = items.toMutableList()
    val from = placeOf(next, dragged)
    val moving: SpaceRailItem
    when (dragged) {
        is SpaceRef.Folder -> {
            if (from < 0 || (target != null && where == SpaceDrop.INTO)) return null
            moving = next.removeAt(from)
        }
        is SpaceRef.Server -> {
            val holder = folderHolding(next, dragged.slug)
            if (holder != null) next[next.indexOf(holder)] = holder.copy(slugs = holder.slugs - dragged.slug)
            else if (from < 0) return null
            else next.removeAt(from)
            moving = SpaceServer(dragged.slug)
        }
    }
    val holder = (target as? SpaceRef.Server)?.let { folderHolding(next, it.slug) }
    if (target == null) {
        next.add(moving)
    } else if (holder != null && moving is SpaceServer) {
        val at = holder.slugs.indexOf((target as SpaceRef.Server).slug) + if (where == SpaceDrop.BEFORE) 0 else 1
        next[next.indexOf(holder)] = holder.copy(slugs = holder.slugs.take(at) + moving.slug + holder.slugs.drop(at))
    } else {
        val at = placeOf(next, if (holder != null) SpaceRef.Folder(holder.id) else target)
        if (at < 0) return null
        val on = next[at]
        if (where != SpaceDrop.INTO || moving !is SpaceServer) {
            next.add(if (where == SpaceDrop.BEFORE) at else at + 1, moving)
        } else when (on) {
            is SpaceServer -> next[at] = SpaceFolder(id = newId, slugs = listOf(on.slug, moving.slug))
            is SpaceFolder -> {
                // Already in this folder: it keeps its place there.
                if (folderHolding(items, moving.slug)?.id == on.id) return null
                next[at] = on.copy(slugs = on.slugs + moving.slug)
            }
        }
    }
    // A folder goes with its last server, not before.
    return next.filter { it !is SpaceFolder || it.slugs.isNotEmpty() }.takeIf { it != items }
}

/** A server out of its folder, right under it. */
fun outOfSpaceFolder(items: List<SpaceRailItem>, slug: String): List<SpaceRailItem>? =
    folderHolding(items, slug)?.let { moveInSpaceRail(items, SpaceRef.Server(slug), SpaceRef.Folder(it.id), SpaceDrop.AFTER, "") }

/** A server in a new folder, there where it is; right under its folder when it was in one with others. */
fun newSpaceFolder(items: List<SpaceRailItem>, slug: String, newId: String): List<SpaceRailItem>? {
    if (folderHolding(items, slug)?.slugs?.size == 1) return null
    val next = (outOfSpaceFolder(items, slug) ?: items).toMutableList()
    val at = placeOf(next, SpaceRef.Server(slug))
    if (at < 0) return null
    next[at] = SpaceFolder(id = newId, slugs = listOf(slug))
    return next
}

/** The folder a change of the list made, null when it made none. */
fun madeFolder(before: List<SpaceRailItem>, after: List<SpaceRailItem>): SpaceFolder? =
    after.filterIsInstance<SpaceFolder>().firstOrNull { placeOf(before, SpaceRef.Folder(it.id)) < 0 }

/** The folder whose settings are open. `unsaid`: just made here, and the account has not said it back yet. */
data class OpenFolderSettings(val folder: SpaceFolder, val unsaid: Boolean = false) {
    /**
     * Once the kept list is `folders`. Null: the folder was undone elsewhere, its settings go with it. A list without a
     * folder not said back yet was sent before the account had it.
     */
    fun after(folders: List<SpaceFolder>, changed: Boolean): OpenFolderSettings? = when {
        folders.none { it.id == folder.id } -> takeIf { unsaid }
        changed -> this
        else -> copy(unsaid = false)
    }
}

/** A folder's servers, each by itself again. */
fun ungroupSpaces(items: List<SpaceRailItem>, id: String): List<SpaceRailItem>? {
    if (placeOf(items, SpaceRef.Folder(id)) < 0) return null
    return items.flatMap { if (it is SpaceFolder && it.id == id) it.slugs.map(::SpaceServer) else listOf(it) }
}

/** One place up or down: a server within its folder when it is in one, else past the server or the whole folder beside it. */
fun stepInSpaceRail(items: List<SpaceRailItem>, ref: SpaceRef, up: Boolean): List<SpaceRailItem>? {
    val beside = if (up) -1 else 1
    val holder = (ref as? SpaceRef.Server)?.let { folderHolding(items, it.slug) }
    val target = if (holder != null) {
        holder.slugs.getOrNull(holder.slugs.indexOf((ref as SpaceRef.Server).slug) + beside)?.let { SpaceRef.Server(it) }
    } else {
        val at = placeOf(items, ref)
        if (at < 0) return null
        when (val one = items.getOrNull(at + beside)) {
            is SpaceServer -> SpaceRef.Server(one.slug)
            is SpaceFolder -> SpaceRef.Folder(one.id)
            null -> null
        }
    } ?: return null
    return moveInSpaceRail(items, ref, target, if (up) SpaceDrop.BEFORE else SpaceDrop.AFTER, "")
}

/** What a server shows now. `mine`: one is in voice there; `live`: how many are, oneself included. */
data class SpaceShows(val name: String, val mentions: Int = 0, val unread: Boolean = false, val mine: Boolean = false, val live: Int = 0)

enum class FolderVoice { NONE, MINE, OTHERS }

/** What a closed folder shows for its servers together. */
data class SpaceFolderShows(val title: String, val mentions: Int, val unread: Boolean, val voice: FolderVoice)

/** What a folder is called: its name, else its servers' names, cut when they are long. */
fun spaceFolderTitle(name: String, servers: List<String>): String {
    if (name.isNotEmpty()) return name
    val all = servers.joinToString(", ")
    if (all.codePointCount(0, all.length) <= SPACE_FOLDER_NAMES_CUT) return all
    return all.substring(0, all.offsetByCodePoints(0, SPACE_FOLDER_NAMES_CUT - 1)).trimEnd() + "…"
}

fun spaceFolderShows(name: String, servers: List<SpaceShows>) = SpaceFolderShows(
    title = spaceFolderTitle(name, servers.map { it.name }),
    mentions = servers.sumOf { it.mentions },
    unread = servers.any { it.unread || it.mentions > 0 },
    voice = when {
        servers.any { it.mine } -> FolderVoice.MINE
        servers.any { it.live > 0 } -> FolderVoice.OTHERS
        else -> FolderVoice.NONE
    },
)

enum class SpaceSync { TAKE, KEEP, SEND, JOIN }

/**
 * What to do with the account's list of time `at`: take it, keep one's own, send one's own, or `JOIN`: take its order and
 * send it back with one's own folders. `ownAt` and `changed`: what this phone holds. `ordered`: the account has an order,
 * which an app without folders may have saved. `welcome`: it came with the connection. `order`, `folders`: this phone has some.
 */
fun spaceSync(ownAt: Long, changed: Boolean, at: Long, ordered: Boolean, welcome: Boolean, order: Boolean, folders: Boolean): SpaceSync = when {
    !welcome -> if (at < ownAt) SpaceSync.KEEP else SpaceSync.TAKE
    // The account never kept folders: the first device that has some gives its own.
    at == 0L -> when {
        folders -> if (ordered) SpaceSync.JOIN else SpaceSync.SEND
        ordered -> SpaceSync.TAKE
        else -> if (order) SpaceSync.SEND else SpaceSync.KEEP
    }
    // Changed while away: sent if nobody changed the account's meanwhile.
    else -> if (changed && at == ownAt) SpaceSync.SEND else SpaceSync.TAKE
}
