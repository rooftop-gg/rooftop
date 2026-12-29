package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.core.model.FileMeta
import gg.rooftop.Rooftop.core.model.FileRef
import gg.rooftop.Rooftop.core.net.fileMetaOf
import gg.rooftop.Rooftop.ui.i18n.APP_LANGUAGES
import gg.rooftop.Rooftop.ui.i18n.stringsFor
import gg.rooftop.Rooftop.ui.i18n.viewerWordsFor
import gg.rooftop.Rooftop.ui.viewer.VIEWER_MAX_ZOOM
import gg.rooftop.Rooftop.ui.viewer.VIEWER_TAP_ZOOM
import gg.rooftop.Rooftop.ui.viewer.ViewerFiles
import gg.rooftop.Rooftop.ui.viewer.ViewerItem
import gg.rooftop.Rooftop.ui.viewer.ViewerKind
import gg.rooftop.Rooftop.ui.viewer.ViewerMove
import gg.rooftop.Rooftop.ui.viewer.ViewerPages
import gg.rooftop.Rooftop.ui.viewer.ViewerPlace
import gg.rooftop.Rooftop.ui.viewer.ViewerRoom
import gg.rooftop.Rooftop.ui.viewer.viewerAlbumOf
import gg.rooftop.Rooftop.ui.viewer.viewerClock
import gg.rooftop.Rooftop.ui.viewer.viewerCloses
import gg.rooftop.Rooftop.ui.viewer.viewerFileName
import gg.rooftop.Rooftop.ui.viewer.viewerKindOf
import gg.rooftop.Rooftop.ui.viewer.viewerLanding
import gg.rooftop.Rooftop.ui.viewer.viewerLines
import gg.rooftop.Rooftop.ui.viewer.viewerMoveOf
import gg.rooftop.Rooftop.ui.viewer.viewerPull
import gg.rooftop.Rooftop.ui.viewer.viewerShade
import gg.rooftop.Rooftop.ui.viewer.viewerSharedToDrop
import gg.rooftop.Rooftop.ui.viewer.viewerText
import java.io.File
import java.nio.file.Files
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The viewer without its screen: the fingers, the album of a message, and the files it keeps and hands out. */
class ViewerTest {
    private val wide = ViewerRoom.of(1080f, 2400f, 1600, 900)

    @Test
    fun aPictureRestsWholeInTheMiddle() {
        assertEquals(1080f, wide.fileWidth, 0.01f)
        assertEquals(607.5f, wide.fileHeight, 0.01f)
        assertEquals(ViewerPlace(1f, 0f, 896.25f), wide.rest())
        assertEquals(ViewerRoom(1080f, 2400f, 1080f, 2400f), ViewerRoom.of(1080f, 2400f, 0, 0))
    }

    @Test
    fun aPinchKeepsThePointBetweenTheFingers() {
        val tall = ViewerRoom.of(1080f, 2400f, 1080, 2400)
        for ((x, y) in listOf(300f to 700f, 540f to 1200f, 1000f to 2300f)) {
            val near = tall.zoomed(tall.rest(), 3f, x, y)
            assertEquals(3f, near.scale, 0.001f)
            assertEquals(x, near.x + x * 3f, 0.5f)
            assertEquals(y, near.y + y * 3f, 0.5f)
        }
        assertEquals(VIEWER_MAX_ZOOM, tall.zoomed(tall.rest(), 40f, 1f, 1f).scale, 0f)
        assertEquals(tall.rest(), tall.zoomed(tall.zoomed(tall.rest(), 3f, 900f, 100f), 0.01f, 5f, 5f))
    }

    @Test
    fun twoTapsZoomWhereTheyLandThenComeBack() {
        val near = wide.tappedTwice(wide.rest(), 200f, 1200f)
        assertEquals(VIEWER_TAP_ZOOM, near.scale, 0.001f)
        assertEquals(200f, near.x + 200f * VIEWER_TAP_ZOOM, 0.5f)
        assertEquals(wide.rest(), wide.tappedTwice(near, 900f, 10f))
    }

    @Test
    fun aZoomedPictureStopsAtItsEdges() {
        val near = wide.zoomed(wide.rest(), 5f, 540f, 1200f)
        val left = wide.moved(near, 99_999f, 99_999f)
        assertEquals(0f, left.x, 0f)
        assertEquals(0f, left.y, 0f)
        val right = wide.moved(near, -99_999f, -99_999f)
        assertEquals(1080f - 1080f * 5, right.x, 0.1f)
        assertEquals(2400f - 607.5f * 5, right.y, 0.1f)
        // Not as tall as the screen yet: it stays in the middle of it.
        val some = wide.moved(wide.zoomed(wide.rest(), 2f, 540f, 1200f), 0f, 500f)
        assertEquals((2400f - 1215f) / 2, some.y, 0.1f)
    }

    @Test
    fun oneGestureIsOneThing() {
        fun move(fingers: Int = 1, dx: Float = 0f, dy: Float = 0f, zoomed: Boolean = false, many: Boolean = true, scrolls: Boolean = false) = viewerMoveOf(fingers, dx, dy, 20f, zoomed, many, scrolls)
        assertNull("still a tap", move(dx = 10f, dy = 10f))
        assertEquals(ViewerMove.TURN, move(dx = 60f, dy = 20f))
        assertEquals(ViewerMove.CLOSE, move(dx = 20f, dy = 60f))
        assertEquals(ViewerMove.CLOSE, move(dx = 20f, dy = -60f))
        assertEquals("alone, nothing beside it", ViewerMove.NOTHING, move(dx = 60f, many = false))
        assertEquals(ViewerMove.ZOOM, move(fingers = 2))
        // Zoomed: neither the next picture nor the way out, whichever way it is pulled.
        for ((dx, dy) in listOf(300f to 0f, -300f to 5f, 0f to 300f, 0f to -300f)) assertEquals(ViewerMove.PAN, move(dx = dx, dy = dy, zoomed = true))
        assertEquals("a document scrolls", ViewerMove.PAN, move(dy = 300f, scrolls = true))
        assertTrue(ViewerPlace(1.01f).zoomed)
        assertFalse(ViewerPlace(1.0005f).zoomed)
    }

    @Test
    fun pulledFarOrThrownItCloses() {
        val d = 3f
        assertFalse(viewerCloses(119f * d, 0f, d))
        assertTrue(viewerCloses(121f * d, 0f, d))
        assertTrue(viewerCloses(-121f * d, 0f, d))
        assertTrue("a flick", viewerCloses(30f * d, 900f * d, d))
        assertTrue("a flick up", viewerCloses(-30f * d, -900f * d, d))
        assertFalse("thrown back to its place", viewerCloses(200f * d, -900f * d, d))
        assertFalse(viewerCloses(0f, 0f, d))
        assertEquals(1f, viewerShade(0f, d), 0f)
        assertEquals(0.5f, viewerShade(-200f * d, d), 0.001f)
        assertEquals(0.2f, viewerShade(4000f * d, d), 0.001f)
    }

    @Test
    fun theAlbumTurnsOneByOneAndHoldsAtItsEnds() {
        fun land(index: Int, dx: Float, speed: Float = 0f) = viewerLanding(index, 5, dx, speed, 1080f, 3f)
        assertEquals(1, land(1, -260f))
        assertEquals(2, land(1, -280f))
        assertEquals(0, land(1, 280f))
        assertEquals("a flick is enough", 2, land(1, -40f, -1600f))
        assertEquals("and one back undoes it", 1, land(1, -700f, 1600f))
        assertEquals(0, land(0, 900f))
        assertEquals(4, land(4, -900f, -9000f))
        assertEquals(30f, viewerPull(0, 5, 100f), 0.01f)
        assertEquals(-30f, viewerPull(4, 5, -100f), 0.01f)
        assertEquals(-100f, viewerPull(0, 5, -100f), 0f)
    }

    @Test
    fun aPdfDrawsOnlyThePagesSeen() {
        val pages = ViewerPages(List(300) { 595 to 842 }, 1080f, 20f)
        val room = ViewerRoom(1080f, 2400f, 1080f, pages.height, 200f, 300f)
        val start = room.rest()
        assertEquals(200f, start.y, 0f)
        assertEquals(0..1, pages.seen(start, 2400f))
        assertEquals(0, pages.current(start, 1200f))
        val end = room.moved(start, 0f, -9_999_999f)
        assertEquals(299, pages.seen(end, 2400f).last)
        assertEquals(299, pages.current(end, 1200f))
        assertTrue(pages.seen(room.zoomed(start, 5f, 0f, 1000f), 2400f).count() <= 2)
        assertEquals("short, it stands between the bars", 200f + (1900f - 1000f) / 2, ViewerRoom(1080f, 2400f, 1080f, 1000f, 200f, 300f).rest().y, 0.01f)
    }

    private val message = listOf(
        FileRef("a", "image/png", 10, 10, "a.png", 5),
        FileRef("doc", "application/pdf", name = "b.pdf"),
        FileRef("v", "video/mp4", name = "c.mp4", poster = "p"),
        FileRef("hidden", "image/png", name = "d.png", spoiler = true),
        FileRef("locked", "image/jpeg", name = "e.jpg", encrypted = true),
        FileRef("lockedv", "video/mp4", name = "f.mp4", encrypted = true),
    )

    @Test
    fun theAlbumIsThePicturesAndVideosOfTheMessage() {
        val album = viewerAlbumOf(message, "v", emptyList(), "https://x.example/", false)!!
        assertEquals(listOf("a", "v", "locked", "lockedv"), album.items.map { it.id })
        assertEquals(1, album.start)
        assertEquals("https://x.example/files/v", album.items[1].url)
        assertEquals("https://x.example/files/p", album.items[1].poster)
        assertTrue(album.items[2].encrypted)
        assertEquals("one uncovered joins it", listOf("a", "v", "hidden", "locked", "lockedv"), viewerAlbumOf(message, "a", listOf("hidden"), "https://x", true)!!.items.map { it.id })
        assertEquals("a document opens alone", listOf("doc"), viewerAlbumOf(message, "doc", emptyList(), "https://x", true)!!.items.map { it.id })
        assertFalse("sent without a name", viewerAlbumOf(listOf(FileRef("n", "image/png")), "n", emptyList(), "https://x", true)!!.items[0].named)
        assertNull(viewerAlbumOf(message, "gone", emptyList(), "https://x", true))
    }

    @Test
    fun theNameOfAPictureGoesWithItsMessage() {
        assertEquals("""{"a":{"name":"été.jpg"}}""", fileMetaOf(listOf("a", "b", "c"), mapOf("a" to FileMeta(" été.jpg "), "b" to FileMeta(" "), "z" to FileMeta("other.png"))).toString())
        assertNull(fileMetaOf(listOf("a"), emptyMap()))
    }

    @Test
    fun aFileIsShownForWhatItIs() {
        assertEquals(ViewerKind.PDF, viewerKindOf("a.PDF", "application/octet-stream"))
        assertEquals(ViewerKind.TEXT, viewerKindOf("a", "text/x-python; charset=utf-8"))
        assertEquals(ViewerKind.AUDIO, viewerKindOf("a.ogg", "audio/ogg"))
        assertEquals(ViewerKind.OTHER, viewerKindOf("a.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"))
        // The same list as on the web.
        val web = listOf(File("../../../clients/web"), File("../../clients/web")).first { it.isDirectory }.walkTopDown().filter { it.extension == "ts" }
            .firstNotNullOf { Regex("PREVIEW_TEXT_EXTS = new Set\\(\\[([^\\]]+)").find(it.readText()) }.groupValues[1]
        val ends = Regex("'(\\w+)'").findAll(web).map { it.groupValues[1] }.toList()
        assertTrue(ends.size > 8)
        for (end in ends) assertEquals(end, ViewerKind.TEXT, viewerKindOf("a.$end", ""))
    }

    @Test
    fun aFileKeepsItsNameAndNeverLeavesItsFolder() {
        assertEquals("Soirée jeux.pdf", viewerFileName("Soirée jeux.pdf", "application/pdf"))
        assertEquals("passwd", viewerFileName("../../etc/passwd", "application/octet-stream"))
        assertEquals("b.png", viewerFileName("a\\b.png", "image/png"))
        assertEquals("photo.jpg", viewerFileName("photo", "image/jpeg"))
        assertEquals("Rooftop.mp4", viewerFileName(null, "video/mp4"))
        assertEquals("Rooftop", viewerFileName("..", "application/zip"))
        assertEquals("env.txt", viewerFileName(".env", "text/plain"))
        assertTrue(viewerFileName("x".repeat(400) + ".pdf", "").let { it.length <= 104 && it.endsWith(".pdf") })
    }

    private fun withFiles(fetch: suspend (ViewerItem, File) -> Boolean, test: suspend (ViewerFiles, File) -> Unit) = runBlocking {
        val cache = Files.createTempDirectory("viewer").toFile()
        try { test(ViewerFiles(cache, fetch), cache) } finally { cache.deleteRecursively() }
    }

    private fun item(name: String, type: String, encrypted: Boolean = false) = ViewerItem("id/$name", name, type, "https://x/files/1", encrypted = encrypted)

    /** What another app reads is the unlocked file, with its name; it outlives the viewer, which leaves nothing of its own. */
    @Test
    fun aLockedDocumentIsUnlockedOnceAndHandedOutWhole() {
        var asked = 0
        withFiles({ it, to -> asked += 1; assertTrue(it.encrypted); to.writeText("%PDF-1.7 in clear"); true }) { files, cache ->
            val doc = item("Contrat été.pdf", "application/pdf", encrypted = true)
            val open = List(4) { kotlinx.coroutines.coroutineScope { async { files.file(doc) } } }.awaitAll()
            assertEquals(1, open.toSet().size)
            assertEquals("%PDF-1.7 in clear", open.first()!!.readText())
            val shared = files.handedOut(doc)!!
            assertEquals(1, asked)
            assertEquals("Contrat été.pdf", shared.name)
            assertEquals(File(cache, "shared"), shared.parentFile!!.parentFile)
            files.close()
            assertFalse(open.first()!!.exists())
            assertEquals("%PDF-1.7 in clear", shared.readText())
            ViewerFiles.sweep(cache)
            assertTrue("just handed out: the other app may still read it", shared.exists())
            ViewerFiles.forget(cache)
            assertEquals(emptyList<File>(), cache.walkTopDown().filter { it.isFile }.toList())
        }
    }

    @Test
    fun aFileThatDoesNotComeLeavesNothing() {
        for (fetch in listOf<suspend (ViewerItem, File) -> Boolean>({ _, to -> to.writeText("half"); false }, { _, to -> to.writeText("half"); error("cut") }, { _, _ -> true })) {
            withFiles(fetch) { files, cache ->
                assertNull(files.file(item("a.png", "image/png")))
                assertNull(files.handedOut(item("a.png", "image/png")))
                assertEquals(emptyList<File>(), cache.walkTopDown().filter { it.isFile }.toList())
            }
        }
    }

    @Test
    fun twoFilesOfOneNameStayApart() = withFiles({ it, to -> to.writeText(it.id); true }) { files, _ ->
        val a = ViewerItem("1", "image.png", "image/png", "")
        val b = ViewerItem("2", "image.png", "image/png", "")
        assertEquals("1", files.file(a)!!.readText())
        assertEquals("2", files.file(b)!!.readText())
        assertEquals("1", files.file(a)!!.readText())
    }

    @Test
    fun whatWasSharedDoesNotPileUp() {
        val now = 100 * 3600_000L
        val hour = 3600_000L
        assertEquals(listOf("old"), viewerSharedToDrop(listOf(Triple("old", now - 25 * hour, 1), Triple("new", now, 1), Triple("mid", now - hour, 1)), now))
        assertEquals("the last one stays, however large", listOf("b"), viewerSharedToDrop(listOf(Triple("a", now, 900L), Triple("b", now - hour, 200L)), now, most = 1000))
        assertEquals(emptyList<String>(), viewerSharedToDrop(listOf(Triple("a", now - 99 * hour, 9_999_999_999)), now))
    }

    @Test
    fun otherAppsReadTwoCacheFoldersAndNothingElse() {
        val main = listOf(File("src/main"), File("app/src/main")).first { it.isDirectory }
        val paths = Regex("<([\\w-]*path)\\s+name=\"\\w+\"\\s+path=\"([^\"]+)\"").findAll(File(main, "res/xml/file_paths.xml").readText()).map { "${it.groupValues[1]} ${it.groupValues[2]}" }.toSet()
        assertEquals(setOf("cache-path camera-captures/", "cache-path ${ViewerFiles.SHARED}/"), paths)
        val providers = File(main, "AndroidManifest.xml").readText().split("<provider").drop(1).map { it.substringBefore("</provider>") }
        assertEquals("one provider, two would fight for the same address", 1, providers.size)
        assertTrue(providers[0].contains("android:exported=\"false\""))
        // Without this line every address asked for is refused, and neither copy nor share works.
        assertTrue(Regex("FILE_PROVIDER_PATHS\"\\s+android:resource=\"@xml/file_paths\"").containsMatchIn(providers[0]))
        assertFalse("saving asks for no permission", File(main, "AndroidManifest.xml").readText().contains("WRITE_EXTERNAL_STORAGE"))
    }

    @Test
    fun aTextIsReadWhateverItsMark() {
        assertEquals("été", viewerText("été".toByteArray()))
        assertEquals("été", viewerText(byteArrayOf(0xEF.toByte(), 0xBB.toByte(), 0xBF.toByte()) + "été".toByteArray()))
        assertEquals("été", viewerText(byteArrayOf(0xFF.toByte(), 0xFE.toByte()) + "été".toByteArray(Charsets.UTF_16LE)))
        assertEquals("", viewerText(ByteArray(0)))
        assertEquals(listOf("a", "", "b"), viewerLines("a\r\n\r\nb"))
        assertEquals(listOf(2000, 2000, 1), viewerLines("x".repeat(4001)).map { it.length })
    }

    @Test
    fun theViewerSpeaksEveryLanguage() {
        val said = APP_LANGUAGES.associate { it.code to viewerWordsFor(stringsFor(it.code)) }
        val english = said.getValue("en")
        for ((code, words) in said) if (code != "en") {
            for (of in listOf<(gg.rooftop.Rooftop.ui.i18n.ViewerWords) -> String>({ it.save }, { it.share }, { it.inGallery }, { it.notShown }, { it.noPreview }, { it.notHad }, { it.bars })) assertFalse("$code: ${of(words)}", of(words) == of(english))
            assertTrue(words.counted(2, 5).let { "2" in it && "5" in it })
        }
        val french = said.getValue("fr")
        assertEquals("2 sur 4", french.counted(2, 4))
        assertEquals("1,2 Mo", french.sized(1_258_291))
        assertEquals("310 Ko", french.sized(317_440))
        assertEquals("", french.sized(null))
        assertEquals("1.2 MB", english.sized(1_258_291))
        assertEquals("0:12", viewerClock(12_900))
        assertEquals("1:02:09", viewerClock(3_729_000))
    }
}
