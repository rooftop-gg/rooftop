package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.core.model.AMBIANCE_IDS
import gg.rooftop.Rooftop.core.model.Category
import gg.rooftop.Rooftop.core.model.Channel
import gg.rooftop.Rooftop.core.model.SOUNDBOX_COOLDOWN_MS
import gg.rooftop.Rooftop.core.model.PlayedSound
import gg.rooftop.Rooftop.core.model.DirectNote
import gg.rooftop.Rooftop.core.model.FileRef
import gg.rooftop.Rooftop.core.model.WatchState
import gg.rooftop.Rooftop.core.model.canShareInvite
import gg.rooftop.Rooftop.core.model.watchExternalUrl
import gg.rooftop.Rooftop.ui.screens.sharedMediaOf
import gg.rooftop.Rooftop.core.model.STARTER_SOUNDS
import gg.rooftop.Rooftop.core.model.buildServerInviteUrl
import gg.rooftop.Rooftop.core.model.canTriggerSoundbox
import gg.rooftop.Rooftop.core.model.findStarterSound
import gg.rooftop.Rooftop.core.model.groupChannelsByCategories
import gg.rooftop.Rooftop.core.model.normalizeAmbianceId
import gg.rooftop.Rooftop.core.model.parseInviteLinkOrCode
import gg.rooftop.Rooftop.core.model.roomRadioUrl
import gg.rooftop.Rooftop.core.net.callSoundMessage
import gg.rooftop.Rooftop.core.net.roomSoundMessage
import gg.rooftop.Rooftop.ui.assets.RooftopAssets
import gg.rooftop.Rooftop.ui.i18n.APP_LANGUAGES
import gg.rooftop.Rooftop.ui.i18n.stringsFor
import kotlinx.serialization.json.Json
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class AndroidWindowsIosParityTest {

    private val wire = Json { ignoreUnknownKeys = true }

    // --- 1. Server Categories & Invites ---

    @Test
    fun `groupChannelsByCategories sorts categories places uncategorized first and excludes voice text companions`() {
        val categories = listOf(
            Category(id = "c2", name = "Vocal", position = 2),
            Category(id = "c1", name = "Général", position = 1),
        )
        val channels = listOf(
            Channel(id = "v1", name = "Salon Vocal", kind = "voice", position = 0, categoryId = "c2", textId = "v1-txt"),
            Channel(id = "v1-txt", name = "Salon Vocal", kind = "text", position = 1, categoryId = "c2"),
            Channel(id = "t1", name = "annonces", kind = "text", position = 0, categoryId = null),
            Channel(id = "t2", name = "blabla", kind = "text", position = 1, categoryId = "c1"),
            Channel(id = "t0", name = "accueil", kind = "text", position = 0, categoryId = "c1"),
        )
        val sections = groupChannelsByCategories(channels, categories)
        assertEquals(3, sections.size)
        assertNull(sections[0].categoryId)
        assertEquals(listOf("t1"), sections[0].channels.map { it.id })
        assertEquals("c1", sections[1].categoryId)
        assertEquals(listOf("t0", "t2"), sections[1].channels.map { it.id })
        assertEquals("c2", sections[2].categoryId)
        assertEquals(listOf("v1"), sections[2].channels.map { it.id })
    }

    @Test
    fun `server invite builder and parser handle web links custom scheme subdomains and plain slugs`() {
        assertEquals(
            "https://rooftop.gg/i/mon-serveur#abc123",
            buildServerInviteUrl("https://rooftop.gg/", "Mon-Serveur", "abc123"),
        )
        assertEquals(
            "https://rooftop.gg/i/hub",
            buildServerInviteUrl("https://rooftop.gg", "hub", null),
        )

        val p1 = parseInviteLinkOrCode("https://rooftop.gg/i/cyber-cafe#i=secret99")
        assertEquals("cyber-cafe", p1?.slug)
        assertEquals("secret99", p1?.inviteCode)

        val p2 = parseInviteLinkOrCode("https://rooftop.gg/r/dev-room/general")
        assertEquals("dev-room", p2?.slug)
        assertEquals("general", p2?.channelId)

        val p3 = parseInviteLinkOrCode("rooftop://i/gaming#xyz")
        assertEquals("gaming", p3?.slug)
        assertEquals("xyz", p3?.inviteCode)

        val p4 = parseInviteLinkOrCode("https://ma-place.rooftop.gg/join#k42")
        assertEquals("ma-place", p4?.slug)
        assertEquals("k42", p4?.inviteCode)

        val p5 = parseInviteLinkOrCode("mon-club#inv7")
        assertEquals("mon-club", p5?.slug)
        assertEquals("inv7", p5?.inviteCode)

        assertNull(parseInviteLinkOrCode("not a valid invite link !!!"))
        assertNull(parseInviteLinkOrCode("https://rooftop.gg/i/@alice"))

        val p6 = parseInviteLinkOrCode("rooftop://rooftop.gg/i/squad#i=abc&r=room1")
        assertEquals("squad", p6?.slug)
        assertEquals("abc", p6?.inviteCode)

        // What the app gives, the app takes back.
        val given = parseInviteLinkOrCode(buildServerInviteUrl("https://rooftop.gg", "hub", "k_-9"))
        assertEquals("hub", given?.slug)
        assertEquals("k_-9", given?.inviteCode)
    }

    @Test
    fun `a link of another address never opens a Rooftop server of the same name`() {
        assertNull(parseInviteLinkOrCode("https://voice.example.org/join#i=xyz"))
        assertNull(parseInviteLinkOrCode("https://example.org/i/squad#xyz"))
        assertNull(parseInviteLinkOrCode("voice.example.org/join#xyz"))
        assertNull(parseInviteLinkOrCode("https://rooftop.gg.evil.example/i/squad#xyz"))
        assertNull(parseInviteLinkOrCode("https://notrooftop.gg/i/squad#xyz"))
        assertEquals("club", parseInviteLinkOrCode("https://club.site.test/join#k", "https://site.test")?.slug)
    }

    @Test
    fun `an empty category stays in the list`() {
        val sections = groupChannelsByCategories(emptyList(), listOf(Category(id = "c1", name = "Neuve", position = 0)))
        assertEquals(listOf("c1"), sections.map { it.categoryId })
    }

    @Test
    fun `a sound of a voice room leaves as the server's sound message`() {
        assertEquals(
            Json.parseToJsonElement("""{"t":"sound","channel":"v1","sound":{"box":"airhorn"}}"""),
            roomSoundMessage("v1", PlayedSound(box = "airhorn")),
        )
        assertEquals(
            Json.parseToJsonElement("""{"t":"say","to":"a","text":"","sound":{"box":"airhorn"},"call":true}"""),
            callSoundMessage("a", PlayedSound(box = "airhorn")),
        )
    }

    @Test
    fun `a sound received names its starter or its own file`() {
        val json = Json { ignoreUnknownKeys = true }
        val starter = json.decodeFromString<PlayedSound>("""{"box":"airhorn"}""")
        assertEquals("Klaxon", findStarterSound(starter.box)?.labelFr)
        val own = json.decodeFromString<PlayedSound>("""{"file":"${"a".repeat(32)}","name":"Moi"}""")
        assertNull(findStarterSound(own.box))
        assertEquals("Moi", own.name)
    }

    @Test
    fun `the room's radio is heard only while it plays there`() {
        // As `shared/radio.ts` and the server's `start` make it: no field says that it plays.
        val on = """{"id":"v1","name":"v1","kind":"voice","radio":{"url":"https://radio.example/v1","title":"FIP","by":"Ada","hostOnly":false,"startedAt":1}}"""
        val rooms = listOf(wire.decodeFromString<Channel>(on), Channel(id = "v2", name = "v2", kind = "voice"))
        assertEquals("https://radio.example/v1", roomRadioUrl(rooms, "v1"))
        assertNull(roomRadioUrl(rooms, "v2"))
        assertNull(roomRadioUrl(rooms, null))
    }

    @Test
    fun `what a room watches opens where the server says it is`() {
        fun url(watch: String) = watchExternalUrl(wire.decodeFromString<WatchState>(watch))
        val rest = """"title":"T","playing":true,"atMs":0,"updatedAt":1,"by":"Ada","queue":[]"""
        assertEquals("https://www.youtube.com/watch?v=dQw4w9WgXcQ", url("""{"videoId":"dQw4w9WgXcQ",$rest}"""))
        assertEquals("https://www.twitch.tv/ada", url("""{"videoId":"ada","provider":"twitch","kind":"live",$rest}"""))
        assertEquals("https://www.twitch.tv/videos/42", url("""{"videoId":"42","provider":"twitch","kind":"vod",$rest}"""))
        assertEquals("https://clips.twitch.tv/Abc", url("""{"videoId":"Abc","provider":"twitch","kind":"clip",$rest}"""))
        assertNull(watchExternalUrl(null))
    }

    @Test
    fun `shared media holds a picture sent twice once, and no spoiler`() {
        val picture = FileRef(id = "a", type = "image/webp")
        val notes = listOf(
            DirectNote(id = 1, from = "x", files = listOf(picture)),
            DirectNote(id = 2, from = "x", files = listOf(FileRef(id = "b", type = "image/webp", spoiler = true))),
            DirectNote(id = 3, from = "x", files = listOf(picture)),
        )
        assertEquals(listOf("a"), sharedMediaOf(notes).map { it.id })
    }

    @Test
    fun `an invite is offered only with a link that lets someone in`() {
        assertTrue(canShareInvite("public", null, mayInvite = false))
        assertTrue(canShareInvite("private", "k", mayInvite = true))
        assertFalse(canShareInvite("private", null, mayInvite = true))
        assertFalse(canShareInvite("private", "k", mayInvite = false))
        assertEquals("k9", parseInviteLinkOrCode("https://club.rooftop.gg/?invite=k9")?.inviteCode)
    }

    @Test
    fun `the starters and their files are those of the shared soundbox`() {
        var repo = File(System.getProperty("user.dir") ?: ".").absoluteFile
        while (!File(repo, "shared/soundbox.ts").exists()) repo = repo.parentFile
        val line = Regex("""\{ id: '(\w+)', emoji: '(.+?)', fr: '(.+?)', en: '(.+?)', group: '(\w+)' }""")
        val shared = line.findAll(File(repo, "shared/soundbox.ts").readText()).map { it.groupValues.drop(1) }.toList()
        assertEquals(shared, STARTER_SOUNDS.map { listOf(it.id, it.emoji, it.labelFr, it.labelEn, it.category) })
        for ((id) in shared) {
            assertArrayEquals(
                "box_$id.mp3 differs from the shared one",
                File(repo, "clients/web/runtime/sounds/box/$id.mp3").readBytes(),
                File(repo, "clients/android/app/src/main/res/raw/box_$id.mp3").readBytes(),
            )
        }
    }

    // --- 3. Soundbox & Ambiances ---

    @Test
    fun `soundbox starter catalog matches canonical 8 starters and enforces 500ms cooldown`() {
        assertEquals(8, STARTER_SOUNDS.size)
        assertEquals(8, STARTER_SOUNDS.map { it.id }.distinct().size)
        assertNotNull(findStarterSound("airhorn"))
        assertNotNull(findStarterSound("levelup"))
        assertNull(findStarterSound("retired_clip"))
        assertNull(findStarterSound("unknown_clip"))

        assertTrue(canTriggerSoundbox(0L, 1000L))
        assertFalse(canTriggerSoundbox(1000L, 1000L + SOUNDBOX_COOLDOWN_MS - 1L))
        assertTrue(canTriggerSoundbox(1000L, 1000L + SOUNDBOX_COOLDOWN_MS))
    }

    @Test
    fun `ambiances normalize cleanly and map to bundled webp assets`() {
        assertEquals(listOf("none", "nuit", "crepuscule", "pluie", "matin"), AMBIANCE_IDS)
        assertEquals("none", normalizeAmbianceId(null))
        assertEquals("nuit", normalizeAmbianceId("night"))
        assertEquals("crepuscule", normalizeAmbianceId("dusk"))
        assertEquals("pluie", normalizeAmbianceId("rain"))
        assertEquals("matin", normalizeAmbianceId("morning"))

        for (id in listOf("nuit", "crepuscule", "pluie", "matin")) {
            val uri = RooftopAssets.ambianceUri(id)
            assertTrue("Expected bundled webp for $id, got $uri", uri.endsWith("/ambiances/$id.webp"))
        }
    }

    // --- 4. Localization & Structural Parity Guards ---

    @Test
    fun `all app languages populate non-blank parity strings`() {
        for (lang in APP_LANGUAGES) {
            val p = stringsFor(lang.code).parity
            assertTrue("Missing invite for ${lang.code}", p.invite.isNotBlank())
            assertTrue("Missing conversationInfo for ${lang.code}", p.conversationInfo.isNotBlank())
            assertTrue("Missing ambiance for ${lang.code}", p.ambiance.isNotBlank())
            assertTrue("Missing soundbox for ${lang.code}", p.soundbox.isNotBlank())
            assertTrue("Missing watchParty for ${lang.code}", p.watchParty.isNotBlank())
            assertTrue("Missing radioLive for ${lang.code}", p.radioLive.isNotBlank())
        }
    }

    @Test
    fun `viewModel and screens wire Watch Radio Soundbox DmInfo and Invites`() {
        val root = File(System.getProperty("user.dir") ?: ".").let {
            if (File(it, "app/src/main/java").exists()) it else it.parentFile
        }
        val vm = File(root, "app/src/main/java/gg/rooftop/Rooftop/ui/RooftopViewModel.kt").readText()
        assertTrue(vm.contains("is PlaceEvent.WatchUpdated"))
        assertTrue(vm.contains("is PlaceEvent.RadioUpdated"))
        assertTrue(vm.contains("soundbox.place(evt)"))
        assertTrue(vm.contains("fun renameGroup("))
        assertTrue(vm.contains("fun setAmbiance("))
        assertTrue(vm.contains("fun joinByInvite("))

        val chat = File(root, "app/src/main/java/gg/rooftop/Rooftop/ui/screens/ChatScreens.kt").readText()
        assertTrue(chat.contains("        DmInfoSheet("))

        val voice = File(root, "app/src/main/java/gg/rooftop/Rooftop/ui/screens/VoiceRoomScreen.kt").readText()
        assertTrue(voice.contains("SoundboxSheet(soundbox"))
        assertTrue(voice.contains("onWatch = { showWatchChoices = true }"))
        assertTrue(voice.contains("strings.parity.radioLive"))

        val servers = File(root, "app/src/main/java/gg/rooftop/Rooftop/ui/screens/ServersScreen.kt").readText()
        assertTrue(servers.contains("private fun ServerInviteSheet("))
        assertTrue(servers.contains("groupChannelsByCategories("))
    }
}
