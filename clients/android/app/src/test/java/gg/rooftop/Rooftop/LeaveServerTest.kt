package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.core.model.CatchupChannelItem
import gg.rooftop.Rooftop.core.model.CatchupServerSummary
import gg.rooftop.Rooftop.core.model.Member
import gg.rooftop.Rooftop.core.model.SpaceEntry
import gg.rooftop.Rooftop.core.model.leadsThere
import gg.rooftop.Rooftop.core.model.mayBeLeft
import gg.rooftop.Rooftop.core.net.RooftopHttp
import gg.rooftop.Rooftop.core.storage.AppPrefs
import gg.rooftop.Rooftop.ui.ActiveSpaceState
import gg.rooftop.Rooftop.ui.MainTab
import gg.rooftop.Rooftop.ui.RooftopUiState
import gg.rooftop.Rooftop.ui.i18n.APP_LANGUAGES
import gg.rooftop.Rooftop.ui.i18n.addServerWordsFor
import gg.rooftop.Rooftop.ui.i18n.leaveAbout
import gg.rooftop.Rooftop.ui.i18n.localizeServerError
import gg.rooftop.Rooftop.ui.i18n.smallWordsFor
import gg.rooftop.Rooftop.ui.i18n.stringsFor
import gg.rooftop.Rooftop.ui.meIn
import gg.rooftop.Rooftop.ui.serversGone
import gg.rooftop.Rooftop.ui.withoutServer
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.concurrent.thread

class LeaveServerTest {
    private val hub = SpaceEntry(slug = "hub", name = "Rooftop")
    private val guild = SpaceEntry(slug = "guild", name = "Guild", access = "private")

    // ---- the account service and the server, answering for real on this machine

    private val door = ServerSocket(0, 8, InetAddress.getByName("127.0.0.1"))
    private val address = "http://127.0.0.1:${door.localPort}"
    private val asked = CopyOnWriteArrayList<String>()
    private var leaving = 204
    private val http = RooftopHttp(AppPrefs(phoneKeeping(HashMap())), siteUrl = address, frontUrl = address).apply { restoreSession("rooftop.session_token=one") }

    init {
        thread(isDaemon = true) { while (!door.isClosed) runCatching { door.accept() }.getOrNull()?.let { thread(isDaemon = true) { it.use(::serve) } } }
    }

    @After
    fun close() = door.close()

    private fun serve(socket: Socket) {
        val input = socket.getInputStream().buffered()
        fun line() = buildString { while (true) { val c = input.read(); if (c < 0 || c == '\n'.code) break; append(c.toChar()) } }.trim()
        val (method, path) = line().split(' ')
        val length = generateSequence { line().ifEmpty { null } }.toList().firstOrNull { it.startsWith("Content-Length:", true) }?.substringAfter(':')?.trim()?.toInt() ?: 0
        val body = String(ByteArray(length) { input.read().toByte() })
        asked += "$method $path $body"
        val (code, said) = if (path == "/account/token") 200 to """{"token":"pass-for-it"}""" else leaving to ""
        val size = if (code == 204) "" else "Content-Length: ${said.length}\r\n"
        socket.getOutputStream().write("HTTP/1.1 $code x\r\n${size}Connection: close\r\n\r\n$said".toByteArray())
    }

    @Test
    fun `leaving gives the server the pass made for it`() = runBlocking {
        assertEquals(204, http.leavePlace("hub", address))
        assertEquals(listOf("""POST /account/token {"aud":"hub.rooftop.gg"}""", "POST /api/leave pass-for-it"), asked.toList())
    }

    @Test
    fun `refused, broken or out of reach, it is told apart`() = runBlocking {
        for (code in listOf(403, 500)) {
            leaving = code
            assertEquals(code, http.leavePlace("guild", address))
        }
        door.close()
        assertEquals(0, http.leavePlace("guild", address))
    }

    // ---- who may leave, and what is said before

    @Test
    fun `every server may be left, the official one too, but one's own`() {
        assertTrue(hub.mayBeLeft())
        assertTrue(guild.mayBeLeft())
        assertTrue(guild.copy(kind = "recent").mayBeLeft())
        assertFalse(hub.copy(owner = true).mayBeLeft())
        assertFalse(hub.mayBeLeft(Member(id = "a", name = "A", admin = true)))
        assertTrue(hub.mayBeLeft(Member(id = "a", name = "A", mod = true, roleIds = listOf("admin"))))
        // Added by its address: « Remove server » is for it.
        assertFalse(SpaceEntry(slug = "ext:1a2b3c", name = "Home", customUrl = "https://chat.example").mayBeLeft())
    }

    @Test
    fun `an admin or a moderator is told the role goes too`() {
        assertTrue(Member(id = "a", name = "A", mod = true).leadsThere())
        assertTrue(Member(id = "a", name = "A", roleIds = listOf("admin")).leadsThere())
        assertFalse(Member(id = "a", name = "A", roleIds = listOf("raider")).leadsThere())
        val en = addServerWordsFor(stringsFor("en"))
        assertEquals("You'll stop getting its notifications. You can come back anytime.", en.leaveAbout(private = false, leads = false))
        assertEquals("You'll stop getting its notifications. You'll need an invite to come back. You'll lose your role.", en.leaveAbout(private = true, leads = true))
        val fr = addServerWordsFor(stringsFor("fr"))
        assertEquals("Tu ne recevras plus ses notifications. Tu peux revenir quand tu veux. Tu perdras ton rôle.", fr.leaveAbout(private = false, leads = true))
    }

    @Test
    fun `every language has its words`() {
        for (lang in APP_LANGUAGES) {
            val w = addServerWordsFor(stringsFor(lang.code))
            if (!lang.code.startsWith("en")) assertFalse(lang.code, w.leaveServer == addServerWordsFor(stringsFor("en")).leaveServer)
        }
    }

    @Test
    fun `left from another device, it is said so and not that the server refused`() {
        assertEquals("Tu as quitté ce serveur.", localizeServerError("left", "fr"))
        assertEquals("You left this server.", localizeServerError("left", "en"))
    }

    /** « Salida » and « Saída » are the way out of a call: a button does something. */
    @Test
    fun `the button that leaves is a verb`() {
        for ((lang, verb) in listOf("fr" to "Quitter", "es" to "Salir", "es-419" to "Salir", "pt-BR" to "Sair", "pt-PT" to "Sair", "de" to "Verlassen")) {
            assertEquals(lang, verb, smallWordsFor(stringsFor(lang)).leave)
        }
    }

    // ---- once out

    private val inBoth = RooftopUiState(
        spaces = listOf(hub, guild),
        catchupItems = listOf(CatchupChannelItem(serverSlug = "hub"), CatchupChannelItem(serverSlug = "guild")),
        catchupServers = listOf(CatchupServerSummary(slug = "hub"), CatchupServerSummary(slug = "guild")),
        activeSpace = ActiveSpaceState(slug = "hub", baseUrl = "https://hub.example", connected = true),
        openChannelId = "general",
        selectedTab = MainTab.SERVERS,
    )

    @Test
    fun `the official server left is off every list, and the home takes its place`() {
        val out = inBoth.withoutServer("hub")
        assertTrue(out.hubLeft)
        assertEquals(listOf("guild"), out.spaces.map { it.slug })
        assertEquals(listOf("guild"), out.catchupItems.map { it.serverSlug })
        assertEquals(listOf("guild"), out.catchupServers.map { it.slug })
        assertEquals(ActiveSpaceState(), out.activeSpace)
        assertEquals(null, out.openChannelId)
        assertEquals(MainTab.HOME, out.selectedTab)
    }

    @Test
    fun `a recent server off the list by itself stays on screen, one's own and the official one do not`() {
        val recent = SpaceEntry(slug = "raid", name = "Raid", kind = "recent")
        val on = { slug: String -> RooftopUiState(spaces = listOf(hub, guild, recent), activeSpace = ActiveSpaceState(slug = slug)) }
        assertEquals(emptySet<String>(), on("raid").serversGone(listOf(hub, guild), left = false))
        assertEquals(setOf("raid"), on("guild").serversGone(listOf(hub, guild), left = false))
        assertEquals(setOf("guild"), on("guild").serversGone(listOf(hub, recent), left = false))
        assertEquals(setOf("hub"), on("hub").serversGone(listOf(guild, recent), left = true))
    }

    @Test
    fun `the owner of the official server cannot leave it, whatever server is on screen`() {
        val official = ActiveSpaceState(slug = "hub", meMemberId = "me", members = listOf(Member(id = "me", name = "Me", platformOwner = true)))
        val away = RooftopUiState(activeSpace = ActiveSpaceState(slug = "guild", meMemberId = "x", members = listOf(Member(id = "x", name = "Me"))))
        assertFalse(hub.mayBeLeft(away.meIn("hub") { official }))
        assertFalse(hub.mayBeLeft(away.copy(activeSpace = official).meIn("hub") { null }))
        assertTrue(guild.mayBeLeft(away.meIn("guild") { official }))
    }

    @Test
    fun `leaving another server keeps the one on screen as it is`() {
        val out = inBoth.withoutServer("guild")
        assertFalse(out.hubLeft)
        assertEquals(listOf("hub"), out.spaces.map { it.slug })
        assertEquals(inBoth.activeSpace, out.activeSpace)
        assertEquals("general", out.openChannelId)
        assertEquals(MainTab.SERVERS, out.selectedTab)
    }
}
