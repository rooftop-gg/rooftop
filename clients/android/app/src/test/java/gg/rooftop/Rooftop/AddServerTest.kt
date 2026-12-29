package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.core.model.CUSTOM_SERVERS_MAX
import gg.rooftop.Rooftop.core.model.Channel
import gg.rooftop.Rooftop.core.model.CreateTrouble
import gg.rooftop.Rooftop.core.model.DiscoverSort
import gg.rooftop.Rooftop.core.model.ParsedSelfHostUrl
import gg.rooftop.Rooftop.core.model.PlaceCapabilities
import gg.rooftop.Rooftop.core.model.PublicPlace
import gg.rooftop.Rooftop.core.model.SavedCustomServer
import gg.rooftop.Rooftop.core.model.SelfHostProbe
import gg.rooftop.Rooftop.core.model.ServerInfo
import gg.rooftop.Rooftop.core.model.SpaceEntry
import gg.rooftop.Rooftop.core.model.SpaceFolder
import gg.rooftop.Rooftop.core.model.buildSelfHostJoinUrl
import gg.rooftop.Rooftop.core.model.buildSelfHostShareUrl
import gg.rooftop.Rooftop.core.model.buildServerInviteUrl
import gg.rooftop.Rooftop.core.model.createErrorCode
import gg.rooftop.Rooftop.core.model.createRefusal
import gg.rooftop.Rooftop.core.model.customServerHost
import gg.rooftop.Rooftop.core.model.customSpaceSlug
import gg.rooftop.Rooftop.core.model.directoryShown
import gg.rooftop.Rooftop.core.model.discoverFilterAndSort
import gg.rooftop.Rooftop.core.model.firstVoiceRoom
import gg.rooftop.Rooftop.core.model.isCustomSpaceSlug
import gg.rooftop.Rooftop.core.model.madeAnyway
import gg.rooftop.Rooftop.core.model.normalizeCustomServers
import gg.rooftop.Rooftop.core.model.ownedServerToReuse
import gg.rooftop.Rooftop.core.model.parseInviteLinkOrCode
import gg.rooftop.Rooftop.core.model.parseSelfHostUrl
import gg.rooftop.Rooftop.core.model.quickVoiceRoomName
import gg.rooftop.Rooftop.core.model.serverRights
import gg.rooftop.Rooftop.core.model.serversOneIsIn
import gg.rooftop.Rooftop.core.model.stripCustomSlugs
import gg.rooftop.Rooftop.core.net.RooftopHttp
import gg.rooftop.Rooftop.ui.i18n.APP_LANGUAGES
import gg.rooftop.Rooftop.ui.i18n.addServerWordsFor
import gg.rooftop.Rooftop.ui.i18n.discoverWordsFor
import gg.rooftop.Rooftop.ui.i18n.stringsFor
import gg.rooftop.Rooftop.ui.i18n.why
import gg.rooftop.Rooftop.ui.i18n.whyNoVoice
import java.io.IOException
import java.io.InterruptedIOException
import java.net.UnknownHostException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AddServerTest {
    private fun place(slug: String) = PublicPlace(slug = slug, name = slug, address = "https://$slug.example", members = 1)
    private val places = listOf("a", "b", "c", "d", "e").map(::place)
    private fun slugs(mine: Set<String>, searching: Boolean, all: Boolean, of: List<PublicPlace> = places) =
        directoryShown(of, mine, searching, all).rows.joinToString("") { it.slug }

    /** The cases of `shared/spaces.test.ts`. */
    @Test
    fun aRoomInOneTapBearsTheNameOfWhoMakesIt() {
        assertEquals("Salon de Alex", quickVoiceRoomName("Alex", true))
        assertEquals("Alex's room", quickVoiceRoomName("Alex", false))
        assertEquals("Mon salon", quickVoiceRoomName("   ", true))
        assertEquals("My room", quickVoiceRoomName("", false))
        assertTrue(quickVoiceRoomName("A".repeat(40), false).length <= 32)
        assertEquals("Salon de A B", quickVoiceRoomName(" A\u0000\n  B ", true))
        // Cut between characters, never inside one.
        val faces = quickVoiceRoomName("\uD83D\uDE00".repeat(40), true)
        assertEquals(32, faces.codePointCount(0, faces.length))
        assertFalse(faces.last().isHighSurrogate())
    }

    @Test
    fun aRoomInOneTapOpensOnesOwnServerAgainNeverTheOfficialOne() {
        val hub = SpaceEntry(slug = "hub", name = "Rooftop", owner = true)
        val friends = SpaceEntry(slug = "guild", name = "Guild")
        val mine = SpaceEntry(slug = "salon", name = "Salon de Alex", owner = true)
        assertEquals("salon", ownedServerToReuse(listOf(hub, friends, mine))?.slug)
        assertNull(ownedServerToReuse(listOf(hub, friends)))
        assertNull(ownedServerToReuse(emptyList()))
    }

    @Test
    fun discoverFilterAndSortMatchesSharedRulesAndAllLocalesHaveWords() {
        val list = listOf(
            PublicPlace(slug = "hub", name = "Rooftop", address = "https://hub.example", about = "Official", online = 21, voice = 0, members = 982, tags = listOf("Community")),
            PublicPlace(slug = "t4", name = "T4", address = "https://t4.example", about = "FPS squad", online = 3, voice = 3, members = 10, tags = listOf("FPS", "Gaming")),
            PublicPlace(slug = "raid", name = "Raid", address = "https://raid.example", about = "WoW raids", online = 6, voice = 5, members = 40, tags = listOf("gaming")),
        )
        val active = discoverFilterAndSort(list, sort = DiscoverSort.ACTIVE)
        assertEquals(listOf("raid", "t4", "hub"), active.rows.map { it.slug })
        assertEquals(3, active.totalServers)
        assertEquals(30, active.totalOnline)
        assertEquals(8, active.totalVoice)
        assertEquals(listOf("raid", "t4"), discoverFilterAndSort(list, sort = DiscoverSort.VOICE).rows.map { it.slug })
        assertEquals(listOf("hub", "raid", "t4"), discoverFilterAndSort(list, sort = DiscoverSort.POPULAR).rows.map { it.slug })
        assertEquals(listOf("raid", "t4"), discoverFilterAndSort(list, sort = DiscoverSort.POPULAR, tag = "GAMING").rows.map { it.slug })
        assertEquals(listOf("raid"), discoverFilterAndSort(list, query = "wow").rows.map { it.slug })
        for (lang in APP_LANGUAGES) {
            val w = discoverWordsFor(stringsFor(lang.code))
            assertTrue(w.discoverServers.isNotBlank())
            assertTrue(w.browsePublic.isNotBlank())
            assertTrue(w.clearFilters.isNotBlank())
        }
    }

    @Test
    fun itEntersTheFirstVoiceRoomThatIsNotTheAwayRoom() {
        val rooms = listOf(
            Channel(id = "t", name = "general", kind = "text", position = 0),
            Channel(id = "z", name = "Later", kind = "voice", position = 3),
            Channel(id = "afk", name = "AFK", kind = "voice", position = 1),
            Channel(id = "v", name = "Voice", kind = "voice", position = 2),
        )
        assertEquals("v", firstVoiceRoom(rooms, ServerInfo())?.id)
        assertNull(firstVoiceRoom(rooms.take(1), ServerInfo()))
    }

    /** The cases of `shared/directory.test.ts`. */
    @Test
    fun threePublicServersThenAll() {
        assertEquals("acd", slugs(setOf("b"), searching = false, all = false))
        assertTrue(directoryShown(places, setOf("b"), searching = false, all = false).more)
        assertFalse(directoryShown(places.take(3), emptySet(), searching = false, all = false).more)
        assertEquals("acde", slugs(setOf("b"), searching = false, all = true))
        assertEquals("abcde", slugs(setOf("b"), searching = true, all = false))
        assertFalse(directoryShown(places, setOf("b"), searching = true, all = false).more)
    }

    @Test
    fun theOfficialServerComesFirstForWhoLeftIt() {
        val withHub = places + place("hub")
        val guild = listOf(SpaceEntry(slug = "a", name = "A"))
        assertEquals("hubbc", slugs(serversOneIsIn(guild, leftOfficial = true), searching = false, all = false, of = withHub))
        assertEquals("bcd", slugs(serversOneIsIn(guild, leftOfficial = false), searching = false, all = false, of = withHub))
        assertEquals("abcdehub", slugs(serversOneIsIn(guild, leftOfficial = true), searching = true, all = false, of = withHub))
    }

    @Test
    fun anInvitationThatLeadsNowhereIsRefused() {
        assertEquals("guild", parseInviteLinkOrCode("https://rooftop.gg/i/guild#key")?.slug)
        assertEquals("guild", parseInviteLinkOrCode("rooftop.gg/i/guild")?.slug)
        assertEquals("guild", parseInviteLinkOrCode("guild")?.slug)
        for (wrong in listOf("", "   ", "my server!", "https://example.com/i/guild", "https://rooftop.gg/i/@alex", "https://rooftop.gg/download"))
            assertNull(wrong, parseInviteLinkOrCode(wrong))
    }

    @Test
    fun aSelfHostedAddressIsParsedAndNormalized() {
        assertEquals(ParsedSelfHostUrl("https://voice.example.com"), parseSelfHostUrl("voice.example.com"))
        assertEquals(ParsedSelfHostUrl("https://voice.example.com:8443", "abc123"), parseSelfHostUrl("https://voice.example.com:8443/join#i=abc123"))
        assertEquals(ParsedSelfHostUrl("https://voice.example.com", "abc123", "own99"), parseSelfHostUrl("https://voice.example.com/join#i=abc123&owner=own99"))
        assertEquals(ParsedSelfHostUrl("https://voice.example.com", "abc123", "adm99"), parseSelfHostUrl("https://voice.example.com/join#i=abc123&admin=adm99"))
        assertEquals(ParsedSelfHostUrl("http://127.0.0.1:4301", null, "ownerKey"), parseSelfHostUrl("http://127.0.0.1:4301/#a=ownerKey"))
        assertEquals(ParsedSelfHostUrl("https://voice.example.com", "secretKey99"), parseSelfHostUrl("https://voice.example.com:443/#secretKey99"))
        assertEquals(ParsedSelfHostUrl("http://localhost:4301"), parseSelfHostUrl("http://localhost:4301"))
        assertEquals(ParsedSelfHostUrl("http://127.0.0.1:4301"), parseSelfHostUrl("http://127.0.0.1:4301/"))
        assertEquals(ParsedSelfHostUrl("http://[::1]:4301"), parseSelfHostUrl("http://[::1]:4301/"))
        for (wrong in listOf(
            "", "   ", "not a url", "my_bad_word", "http://voice.example.com", "https://user:pass@voice.example.com",
            "javascript:alert(1)", "https://rooftop.gg/download", "https://new.rooftop.gg", "https://hub.rooftop.gg",
        )) {
            assertNull(wrong, parseSelfHostUrl(wrong))
        }
    }

    @Test
    fun aSelfHostedInfoAnswerIsValidated() {
        assertEquals(
            SelfHostProbe(name = "My server", icon = null, password = false, access = null),
            RooftopHttp.parseStandaloneRooftopInfo("""{"app":"rooftop","name":"My server"}"""),
        )
        assertEquals(
            SelfHostProbe(name = "Guild", icon = "ic1", password = true, access = "private"),
            RooftopHttp.parseStandaloneRooftopInfo("""{"app":"rooftop","name":"Guild","icon":"ic1","password":true,"access":"private"}"""),
        )
        assertTrue(RooftopHttp.isStandaloneRooftopInfo("""{"app":"rooftop","places":null}"""))
        assertFalse(RooftopHttp.isStandaloneRooftopInfo("""{"app":"rooftop","places":"rooftop.gg"}"""))
        assertFalse(RooftopHttp.isStandaloneRooftopInfo("""{"app":"other"}"""))
        assertFalse(RooftopHttp.isStandaloneRooftopInfo("not json"))
        val huge = """{"app":"rooftop","name":"${"a".repeat(70_000)}"}"""
        assertNull(RooftopHttp.parseStandaloneRooftopInfo(huge))
    }

    @Test
    fun customServersCanonicalizeDedupBoundAndStayIsolated() {
        val slugA = customSpaceSlug("https://PAUL.FR:443/")
        val slugB = customSpaceSlug("https://paul.fr")
        assertEquals(slugA, slugB)
        assertTrue(isCustomSpaceSlug(slugA))
        assertEquals(4 + 16, slugA.length)
        assertEquals("paul.fr:8443", customServerHost("https://paul.fr:8443"))
        assertEquals("https://paul.fr/join#i=inv1", buildSelfHostShareUrl("https://paul.fr/", "inv1"))
        assertEquals(
            "https://paul.fr/join#i=inv1",
            buildServerInviteUrl("https://rooftop.gg", slugA, "inv1", customBase = "https://paul.fr"),
        )

        // Cap at 32 evicting oldest entries.
        val many = (0 until 40).map { i ->
            SavedCustomServer(url = "https://srv$i.example.com", name = "S$i", addedAtMs = 1000L + i)
        }
        val normalized = normalizeCustomServers(many)
        assertEquals(CUSTOM_SERVERS_MAX, normalized.size)
        assertEquals("https://srv8.example.com", normalized.first().url)
        assertEquals("https://srv39.example.com", normalized.last().url)

        // Custom `ext:` slugs never leak into Home SpaceLayout sync.
        val (cleanOrder, cleanFolders) = stripCustomSlugs(
            order = listOf("hub", slugA, "guild"),
            folders = listOf(
                SpaceFolder(id = "f1", name = "Mix", color = "#fff", slugs = listOf("guild", slugA)),
                SpaceFolder(id = "f2", name = "OnlyExt", color = "#fff", slugs = listOf(slugA)),
            ),
        )
        assertEquals(listOf("hub", "guild"), cleanOrder)
        assertEquals(1, cleanFolders.size)
        assertEquals(listOf("guild"), cleanFolders.first().slugs)

        // Custom servers never expose hosted Delete server right.
        val caps = PlaceCapabilities(manageServer = true, deleteServer = true)
        val info = ServerInfo(name = "Paul", invitation = true, removable = true)
        assertTrue(serverRights(caps, info, "guild").delete)
        assertFalse(serverRights(caps, info, slugA).delete)
    }

    @Test
    fun aSelfHostedJoinLinkCarriesLanguageAndKey() {
        assertEquals("https://chat.example.com/join?lang=fr", buildSelfHostJoinUrl("https://chat.example.com/", null, "fr"))
        assertEquals("https://chat.example.com:8443/join?lang=zh-CN#i=k_1-2", buildSelfHostJoinUrl("https://chat.example.com:8443", "k_1-2", "zh-CN"))
    }

    @Test
    fun eachRefusalIsToldApart() {
        assertEquals("limit:7", createErrorCode(403, "limit", 7))
        assertEquals("account", createErrorCode(401, null, null))
        assertEquals("slow", createErrorCode(429, "whatever", null))
        assertEquals("full", createErrorCode(503, null, null))
        assertEquals("http:500", createErrorCode(500, null, null))
        assertEquals(7, createRefusal(IOException("limit:7")).max)
        assertEquals(5, createRefusal(IOException("limit")).max)
        assertEquals(CreateTrouble.NAME, createRefusal(IOException("name")).trouble)
        assertEquals(CreateTrouble.TIMEOUT, createRefusal(InterruptedIOException("timeout")).trouble)
        assertEquals(CreateTrouble.NETWORK, createRefusal(UnknownHostException("host")).trouble)
        // Reported only when nobody expects it.
        assertNull(createRefusal(IOException("slow")).report)
        assertEquals("http:500", createRefusal(IOException("http:500")).report)
        // Gateway 502/504 are uncertain timeouts so madeAnyway can recover if the server was created anyway.
        val gw504 = createRefusal(IOException("http:504"))
        assertEquals(CreateTrouble.TIMEOUT, gw504.trouble)
        assertEquals("http:504", gw504.report)
        assertEquals(CreateTrouble.TIMEOUT, createRefusal(IOException("http:502")).trouble)
    }

    @Test
    fun aServerMadeWhileItsAnswerWasLostIsTheOneAskedFor() {
        val spaces = listOf(SpaceEntry(slug = "x", name = "Guild"), SpaceEntry(slug = "g", name = "guild ", owner = true))
        assertEquals("g", madeAnyway(CreateTrouble.TIMEOUT, "Guild", spaces)?.slug)
        assertEquals("g", madeAnyway(CreateTrouble.NAME, "Guild", spaces)?.slug)
        assertNull(madeAnyway(CreateTrouble.LIMIT, "Guild", spaces))
        assertNull(madeAnyway(CreateTrouble.TIMEOUT, "Guild", spaces.take(1)))
    }

    @Test
    fun thePageSpeaksEveryLanguage() {
        val en = addServerWordsFor(stringsFor("en"))
        val limit = createRefusal(IOException("limit:7"))
        assertEquals("You reached the limit of 7 servers. Delete one of your servers to create a new one.", en.why(limit))
        assertEquals(en.voiceFailed, en.whyNoVoice(createRefusal(IOException("name"))))
        for (lang in APP_LANGUAGES) {
            val words = addServerWordsFor(stringsFor(lang.code))
            assertTrue(lang.code, "7" in words.why(limit) && "{0}" !in words.why(limit))
            if (lang.code.startsWith("en")) continue
            assertNotEquals(lang.code, en.title, words.title)
            assertNotEquals(lang.code, en.voiceHint, words.voiceHint)
            assertNotEquals(lang.code, en.badInvite, words.badInvite)
            assertNotEquals(lang.code, en.inviteOrServer, words.inviteOrServer)
            assertNotEquals(lang.code, en.noRooftopServer, words.noRooftopServer)
            assertNotEquals(lang.code, en.serverPassword, words.serverPassword)
            assertNotEquals(lang.code, en.connect, words.connect)
            assertNotEquals(lang.code, en.passwordRequired, words.passwordRequired)
            assertNotEquals(lang.code, en.passwordWrong, words.passwordWrong)
            assertNotEquals(lang.code, en.serverAdded, words.serverAdded)
            assertNotEquals(lang.code, en.removeServer, words.removeServer)
            assertNotEquals(lang.code, en.serverRemoved, words.serverRemoved)
        }
    }
}
