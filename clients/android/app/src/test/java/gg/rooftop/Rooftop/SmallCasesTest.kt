package gg.rooftop.Rooftop

import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.unit.IntSize
import gg.rooftop.Rooftop.core.model.Category
import gg.rooftop.Rooftop.core.model.Channel
import gg.rooftop.Rooftop.core.model.ChannelCapabilities
import gg.rooftop.Rooftop.core.model.DirectNote
import gg.rooftop.Rooftop.core.model.FileDestination
import gg.rooftop.Rooftop.core.model.FileMeta
import gg.rooftop.Rooftop.core.model.FileRef
import gg.rooftop.Rooftop.core.model.Group
import gg.rooftop.Rooftop.core.model.LootCrate
import gg.rooftop.Rooftop.core.model.OutgoingFile
import gg.rooftop.Rooftop.core.model.OutgoingMessage
import gg.rooftop.Rooftop.core.model.Person
import gg.rooftop.Rooftop.core.model.ServerChange
import gg.rooftop.Rooftop.core.model.ServerInfo
import gg.rooftop.Rooftop.core.model.ServerShown
import gg.rooftop.Rooftop.core.model.found
import gg.rooftop.Rooftop.core.model.sendPlaces
import gg.rooftop.Rooftop.core.net.fileMetaOf
import gg.rooftop.Rooftop.ui.i18n.APP_LANGUAGES
import gg.rooftop.Rooftop.ui.i18n.SmallWords
import gg.rooftop.Rooftop.ui.i18n.smallWordsFor
import gg.rooftop.Rooftop.ui.i18n.stringsFor
import gg.rooftop.Rooftop.ui.screens.COLLECTION
import gg.rooftop.Rooftop.ui.screens.NEW_CATEGORY
import gg.rooftop.Rooftop.ui.screens.Pen
import gg.rooftop.Rooftop.ui.screens.badge
import gg.rooftop.Rooftop.ui.screens.crateName
import gg.rooftop.Rooftop.ui.screens.howToGet
import gg.rooftop.Rooftop.ui.screens.onShot
import gg.rooftop.Rooftop.ui.screens.roomAsked
import gg.rooftop.Rooftop.ui.screens.sharedDocumentsOf
import gg.rooftop.Rooftop.ui.screens.sharedLinksOf
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The windows brought together: new room, « Send to… », group info, crates, feedback, descriptions. */
class SmallCasesTest {
    private val fr = smallWordsFor(stringsFor("fr"))
    private val games = Category("c1", "Jeux")
    private val lobby = Channel("lobby", "Lobby", caps = ChannelCapabilities(write = true, attachFiles = true))
    private val picture = FileRef("f1", "image/png", name = "chat.png", alt = "Un chat", spoiler = true)

    @Test
    fun `the window asks for a room or a category, with what was chosen`() {
        fun asked(kind: String, name: String = " raid ", topic: String = "", category: String? = null, closed: Boolean = false, renamed: Category? = null) =
            roomAsked(kind, name, topic, category, closed, renamed, listOf(lobby), listOf(games))
        assertEquals(ServerChange.NewRoom("text", "raid", "On part", "c1", true, setOf("lobby")), asked("text", topic = " On part ", category = "c1", closed = true))
        assertNull("a category taken away meanwhile", (asked("voice", category = "gone") as ServerChange.NewRoom).categoryId)
        assertEquals(ServerChange.NewCategory("raid", setOf("c1")), asked(NEW_CATEGORY, topic = "x", closed = true))
        assertNull(asked("text", name = "  "))
        assertEquals(ServerChange.RenameCategory("c1", "raid"), asked(NEW_CATEGORY, renamed = games))
        assertNull("the same name is no change", asked(NEW_CATEGORY, name = "Jeux", renamed = games))
    }

    @Test
    fun `the topic is said once the new room is there`() {
        val asked = ServerChange.NewRoom("text", "Lobby", "On part", null, false, setOf("lobby"))
        assertFalse("the server is told no topic it would ignore", asked.message.toString().contains("On part"))
        val before = ServerShown(ServerInfo(), channels = listOf(lobby))
        assertNull("another room of that name was there already", asked.topicFor(before))
        val after = before.copy(channels = listOf(lobby, Channel("new", "Lobby")))
        assertTrue(asked.madeIn(after))
        assertEquals(ServerChange.Topic("new", "On part"), asked.topicFor(after))
        assertNull(asked.copy(topic = "").topicFor(after))
    }

    private fun places(files: Boolean = false, sent: Map<String, Long> = emptyMap()) = sendPlaces(
        server = "hub", serverName = "Rooftop",
        channels = listOf(
            lobby,
            Channel("read", "Annonces", caps = ChannelCapabilities(write = false)),
            Channel("nofile", "Texte", caps = ChannelCapabilities(write = true, attachFiles = false)),
            Channel("voice", "Vocal", kind = "voice", caps = ChannelCapabilities(write = true, attachFiles = true)),
        ),
        friends = listOf(Person("on", "Online", online = true), Person("theo", "Théo", lastAt = 50), Person("bot", "Rooftop", official = true, lastAt = 99)),
        groups = listOf(Group("g:1", "Soirée jeux", lastAt = 20)),
        me = "me", lastSaid = mapOf("g:1" to 30L), sent = sent, withFiles = files, privately = "Message privé", group = "Groupe",
    )

    @Test
    fun `places are the last ones first, and only those one may write in`() {
        assertEquals(listOf("theo", "g:1", "lobby", "on", "nofile"), places().map { it.id })
        assertEquals(listOf("theo", "g:1", "lobby", "on"), places(files = true).map { it.id })
        assertEquals("what was sent from here counts", "lobby", places(sent = mapOf("channel:hub:lobby" to 60L)).first().id)
        assertEquals(listOf("theo"), places().found(" THEO ").map { it.id })
        assertEquals("by the server's name too", listOf("lobby", "nofile"), places().found("rooftop").map { it.id })
    }

    @Test
    fun `a description and a spoiler leave with their picture`() {
        val file = OutgoingFile(uri = "content://a", fileName = "chat.webp", mimeType = "image/webp", sizeBytes = 1, to = FileDestination(false, "https://a", "lobby", false), uploaded = FileRef("srv"), alt = " Un chat noir ", spoiler = true)
        val one = OutgoingMessage(isDm = false, base = "https://a", target = "lobby", text = "", files = listOf(file))
        assertEquals("""{"srv":{"spoiler":true,"alt":"Un chat noir","name":"chat.webp"}}""", fileMetaOf(listOf("srv"), one.fileMeta).toString())
        assertEquals(FileMeta("chat.webp", true, " Un chat noir "), one.fileMeta["srv"])
    }

    @Test
    fun `files and links of a conversation, the latest first and each once`() {
        val doc = FileRef("d", "application/pdf", name = "a.pdf")
        val notes = listOf(
            DirectNote(id = 1, from = "x", text = "https://a.example/x", files = listOf(doc, picture)),
            DirectNote(id = 2, from = "x", text = "voir https://b.example/y et https://a.example/x", files = listOf(doc, FileRef("e", "application/pdf", encrypted = true))),
        )
        assertEquals(listOf("d"), sharedDocumentsOf(notes).map { it.id })
        assertEquals(listOf("https://b.example/y", "https://a.example/x"), sharedLinksOf(notes).map { it.first })
    }

    @Test
    fun `a crate and its badge go by their names, never by a code`() {
        val early = LootCrate("1", "early26_crate", rewardId = "early26")
        assertEquals("Coffre Early Adopter '26", fr.crateName(early))
        assertEquals("the kind alone says it", "o4b", LootCrate("2", "o4b_crate").badge())
        for (code in APP_LANGUAGES.map { it.code }) {
            val words = smallWordsFor(stringsFor(code))
            for (id in COLLECTION) {
                assertFalse("$code $id", words.crateName(LootCrate("1", "${id}_crate", rewardId = id)).contains(id, ignoreCase = false) && id != "werewolf")
                assertTrue(words.howToGet(id).isNotBlank())
            }
        }
        assertEquals(3, COLLECTION.map { fr.howToGet(it) }.toSet().size)
    }

    @Test
    fun `a mark stays on the picture, and what hides lets nothing through`() {
        assertEquals(Offset(0.5f, 0.25f), onShot(Offset(50f, 50f), IntSize(100, 200)))
        assertEquals(Offset(0f, 1f), onShot(Offset(-9f, 900f), IntSize(100, 200)))
        assertNull(onShot(Offset(1f, 1f), IntSize(0, 0)))
        assertEquals(1f, Pen.HIDE.color.alpha)
        assertEquals("circle and hide, no highlighter", 2, Pen.entries.size)
    }

    @Test
    fun `every language has its own words`() {
        val get = SmallWords::class.java.declaredFields.filter { it.type == String::class.java }.onEach { it.isAccessible = true }
        assertTrue(get.size > 50)
        val en = smallWordsFor(stringsFor("en"))
        for (code in APP_LANGUAGES.map { it.code }) {
            val words = smallWordsFor(stringsFor(code))
            get.forEach { assertTrue("$code ${it.name}", (it.get(words) as String).isNotBlank()) }
            if (code != "en") assertFalse(code, words == en || words.sendTo == en.sendTo)
        }
    }
}
