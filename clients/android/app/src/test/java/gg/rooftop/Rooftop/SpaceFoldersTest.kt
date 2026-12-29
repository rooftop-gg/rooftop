package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.core.model.FolderVoice
import gg.rooftop.Rooftop.core.model.SpaceDrop
import gg.rooftop.Rooftop.core.model.SpaceFolder
import gg.rooftop.Rooftop.core.model.SpaceRailItem
import gg.rooftop.Rooftop.core.model.SpaceRef
import gg.rooftop.Rooftop.core.model.SpaceServer
import gg.rooftop.Rooftop.core.model.SpaceShows
import gg.rooftop.Rooftop.core.model.SpaceSync
import gg.rooftop.Rooftop.core.model.keepHiddenSpaces
import gg.rooftop.Rooftop.core.model.madeFolder
import gg.rooftop.Rooftop.core.model.moveInSpaceRail
import gg.rooftop.Rooftop.core.model.newSpaceFolder
import gg.rooftop.Rooftop.core.model.outOfSpaceFolder
import gg.rooftop.Rooftop.core.model.readSpaceFolders
import gg.rooftop.Rooftop.core.model.readSpaceLayout
import gg.rooftop.Rooftop.core.model.spaceFolderShows
import gg.rooftop.Rooftop.core.model.spaceLayoutMessage
import gg.rooftop.Rooftop.core.model.spaceRail
import gg.rooftop.Rooftop.core.model.spaceRailSlugs
import gg.rooftop.Rooftop.core.model.spaceSync
import gg.rooftop.Rooftop.core.model.stepInSpaceRail
import gg.rooftop.Rooftop.core.model.ungroupSpaces
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assume.assumeTrue
import org.junit.Test
import java.io.File

/** The cases of the web and the desktop (shared/space-folders.cases.json), of which this app keeps a copy. */
class SpaceFoldersTest {
    private val copy = javaClass.getResource("/space-folders.cases.json")!!.readText()
    private val cases = Json.parseToJsonElement(copy).jsonObject

    private fun words(s: String) = s.split(' ').filter { it.isNotEmpty() }

    private fun read(s: String): List<SpaceRailItem> = Regex("""\[(\w+): ([^\]]*)]|\S+""").findAll(s).map { m ->
        if (m.groupValues[1].isEmpty()) SpaceServer(m.value) else SpaceFolder(m.groupValues[1], slugs = words(m.groupValues[2]))
    }.toList()

    private fun write(items: List<SpaceRailItem>?): String? = items?.joinToString(" ") {
        when (it) {
            is SpaceServer -> it.slug
            is SpaceFolder -> "[${it.id}: ${it.slugs.joinToString(" ")}]"
        }
    }

    private fun ref(s: String) = if (s.startsWith("#")) SpaceRef.Folder(s.drop(1)) else SpaceRef.Server(s)
    private fun JsonObject.str(key: String) = getValue(key).jsonPrimitive.contentOrNull

    private fun each(kind: String, run: (JsonObject) -> Unit) {
        val all = cases.getValue(kind).jsonArray
        assertEquals(true, all.isNotEmpty())
        all.forEach { run(it.jsonObject) }
    }

    @Test
    fun theCopyOfTheCasesIsTheSharedOne() {
        val shared = listOf(File("../../../shared/space-folders.cases.json"), File("../../shared/space-folders.cases.json"), File("../shared/space-folders.cases.json")).firstOrNull { it.exists() }
        assumeTrue(shared != null)
        assertEquals(Json.parseToJsonElement(shared!!.readText()), cases)
    }

    @Test
    fun rail() = each("rail") { c ->
        val items = spaceRail(words(c.str("slugs")!!), words(c.str("order")!!), read(c.str("folders")!!).filterIsInstance<SpaceFolder>())
        assertEquals(c.str("about"), c.str("out"), write(items))
        // Sent and read again, the list is the same.
        val sent = spaceLayoutMessage(spaceRailSlugs(items), items.filterIsInstance<SpaceFolder>())
        val back = readSpaceLayout(JsonObject(sent + ("at" to Json.parseToJsonElement("7"))))!!
        assertEquals(c.str("about"), items, spaceRail(spaceRailSlugs(items), back.order, back.folders))
    }

    @Test
    fun move() = each("move") { c ->
        val target = c.str("target")!!
        val out = moveInSpaceRail(read(c.str("rail")!!), ref(c.str("drag")!!), if (target == "end") null else ref(target), SpaceDrop.valueOf(c.str("where")!!.uppercase()), "new")
        assertEquals(c.str("about"), c.str("out"), write(out))
    }

    @Test
    fun out() = each("out") { c -> assertEquals(c.str("about"), c.str("out"), write(outOfSpaceFolder(read(c.str("rail")!!), c.str("slug")!!))) }

    @Test
    fun new() = each("new") { c -> assertEquals(c.str("about"), c.str("out"), write(newSpaceFolder(read(c.str("rail")!!), c.str("slug")!!, "new"))) }

    @Test
    fun ungroup() = each("ungroup") { c -> assertEquals(c.str("about"), c.str("out"), write(ungroupSpaces(read(c.str("rail")!!), c.str("id")!!))) }

    @Test
    fun hidden() = each("hidden") { c ->
        val out = keepHiddenSpaces(read(c.str("rail")!!), words(c.str("order")!!), read(c.str("folders")!!).filterIsInstance<SpaceFolder>())
        assertEquals(c.str("about"), c.str("out"), write(out))
    }

    @Test
    fun shows() = each("shows") { c ->
        val shown = spaceFolderShows(c.str("name")!!, c.getValue("servers").jsonArray.map { it.jsonObject }.map { one ->
            SpaceShows(
                name = one.str("name")!!,
                mentions = one["mentions"]?.jsonPrimitive?.int ?: 0,
                unread = one["unread"]?.jsonPrimitive?.booleanOrNull == true,
                mine = one["mine"]?.jsonPrimitive?.booleanOrNull == true,
                live = one["live"]?.jsonPrimitive?.int ?: 0,
            )
        })
        assertEquals(c.str("about"), c.str("title"), shown.title)
        assertEquals(c.str("about"), c.getValue("mentions").jsonPrimitive.int, shown.mentions)
        assertEquals(c.str("about"), c.getValue("unread").jsonPrimitive.booleanOrNull, shown.unread)
        assertEquals(c.str("about"), FolderVoice.valueOf(c.str("voice")!!.uppercase().ifEmpty { "NONE" }), shown.voice)
    }

    @Test
    fun sync() = each("sync") { c ->
        val own = c.getValue("own").jsonObject
        fun yes(o: JsonObject, key: String) = o.getValue(key).jsonPrimitive.boolean
        val out = spaceSync(own.getValue("at").jsonPrimitive.long, yes(own, "changed"), c.getValue("at").jsonPrimitive.long, yes(c, "ordered"), yes(c, "welcome"), yes(c, "order"), yes(c, "folders"))
        assertEquals(c.str("about"), SpaceSync.valueOf(c.str("out")!!.uppercase()), out)
    }

    @Test
    fun oneStepUpOrDown() {
        val items = read("a [k: b c] d")
        fun step(s: String, up: Boolean) = write(stepInSpaceRail(items, ref(s), up))
        assertEquals("[k: b c] a d", step("a", up = false))
        assertEquals("a d [k: b c]", step("d", up = true))
        assertEquals("[k: b c] a d", step("#k", up = true))
        assertEquals("a d [k: b c]", step("#k", up = false))
        assertEquals("a [k: c b] d", step("c", up = true))
        // At an end of the list, or of its folder.
        listOf("a" to true, "d" to false, "b" to true, "c" to false, "gone" to true).forEach { (s, up) -> assertNull(s, step(s, up)) }
    }

    @Test
    fun onlyAFolderJustMadeAsksItsName() {
        val items = read("a [k: b c] d")
        fun made(next: List<SpaceRailItem>?) = madeFolder(items, next!!)?.id
        assertEquals("new", made(newSpaceFolder(items, "a", "new")))
        assertEquals("out of a folder, in a new one", "new", made(newSpaceFolder(items, "b", "new")))
        assertEquals("a server on another", "new", made(moveInSpaceRail(items, SpaceRef.Server("a"), SpaceRef.Server("d"), SpaceDrop.INTO, "new")))
        assertNull("in a folder already there", made(moveInSpaceRail(items, SpaceRef.Server("a"), SpaceRef.Folder("k"), SpaceDrop.INTO, "new")))
        assertNull("put in order", made(stepInSpaceRail(items, SpaceRef.Server("a"), up = false)))
        assertNull("out of its folder", made(outOfSpaceFolder(items, "b")))
        assertNull("undone", made(ungroupSpaces(items, "k")))
    }

    @Test
    fun whatIsNotAFolderIsLeftOut() {
        assertEquals(emptyList<SpaceFolder>(), readSpaceFolders(null))
        assertEquals(emptyList<SpaceFolder>(), readSpaceFolders(JsonNull))
        val kept = """[null, 3, {"id":"","slugs":[]}, {"id":"k"}, {"id":"k","slugs":["a",1,""],"color":"red","name":" ${"x".repeat(40)}"}]"""
        assertEquals(listOf(SpaceFolder("k", "x".repeat(32), "", listOf("a"))), readSpaceFolders(Json.parseToJsonElement(kept)))
    }

    @Test
    fun layoutOfTheServer() {
        assertNull(readSpaceLayout(null))
        assertNull(readSpaceLayout(Json.parseToJsonElement("""{"order":["a"]}""")))
        val empty = readSpaceLayout(Json.parseToJsonElement("""{"order":[],"folders":[],"at":0}"""))!!
        assertEquals(0L, empty.at)
        assertEquals(
            """{"t":"space_layout","order":["a","b"],"folders":[{"id":"k","name":"","color":"","slugs":["b"]}]}""",
            spaceLayoutMessage(listOf("a", "b"), listOf(SpaceFolder("k", slugs = listOf("b")))).toString(),
        )
    }
}
