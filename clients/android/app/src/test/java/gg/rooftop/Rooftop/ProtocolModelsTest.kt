package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.core.crypto.extractLiveKitTokenRoom
import gg.rooftop.Rooftop.core.crypto.voiceMlsScope
import gg.rooftop.Rooftop.core.model.Channel
import gg.rooftop.Rooftop.core.model.ChatMessage
import gg.rooftop.Rooftop.core.model.DirectNote
import gg.rooftop.Rooftop.core.model.GifParser
import gg.rooftop.Rooftop.core.model.MediaUrls
import gg.rooftop.Rooftop.core.model.Member
import gg.rooftop.Rooftop.core.model.PlaceCapabilities
import gg.rooftop.Rooftop.core.model.PresenceStatus
import gg.rooftop.Rooftop.core.model.SystemEvent
import gg.rooftop.Rooftop.core.model.roomBanner
import gg.rooftop.Rooftop.core.model.roomPicture
import gg.rooftop.Rooftop.core.net.RooftopHttp
import gg.rooftop.Rooftop.ui.theme.resolvePalette
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ProtocolModelsTest {

    @Test
    fun aPinLineNeverCountsAsUnread() {
        assertTrue(DirectNote(id = 1, from = "a", text = "salut").countsUnread)
        assertFalse(DirectNote(id = 2, from = "a", text = "Ada a épinglé un message.", system = true).countsUnread)
        assertTrue(ChatMessage(id = 3, channel = "c", author = "m").countsUnread)
        assertFalse(ChatMessage(id = 4, channel = "c", author = "m", event = SystemEvent(kind = "pin", target = "Ada")).countsUnread)
    }

    @Test
    fun parsesKlipyGifDimensionsSafely() {
        val parsed = GifParser.parse("https://static1.klipy.com/media/abc/cat.gif#480x270")
        assertNotNull(parsed)
        assertEquals("https://static1.klipy.com/media/abc/cat.gif", parsed!!.first)
        assertEquals(480, parsed.second)
        assertEquals(270, parsed.third)

        assertNull(GifParser.parse("https://evil.example.com/cat.gif#480x270"))
        assertNull(GifParser.parse("hello world"))
    }

    @Test
    fun resolvesFileAndMediaUrlsCorrectly() {
        assertEquals(
            "https://new.rooftop.gg/home/files/abc123",
            MediaUrls.fileUrl("https://new.rooftop.gg", true, "abc123"),
        )
        assertEquals(
            "https://demo.rooftop.gg/files/xyz789",
            MediaUrls.fileUrl("https://demo.rooftop.gg/", false, "xyz789"),
        )
        assertEquals(
            "https://cdn.example.com/a.png",
            MediaUrls.fileUrl("https://demo.rooftop.gg", false, "https://cdn.example.com/a.png"),
        )
        assertNull(MediaUrls.fileUrl("https://demo.rooftop.gg", false, ""))

        assertEquals(
            "wss://demo.rooftop.gg/livekit",
            MediaUrls.resolveMediaWsUrl("https://demo.rooftop.gg", "/livekit"),
        )
        assertEquals(
            "wss://media.rooftop.gg/rtc",
            MediaUrls.resolveMediaWsUrl("https://demo.rooftop.gg", "https://media.rooftop.gg/rtc"),
        )
        assertEquals(
            "wss://lk.rooftop.gg",
            MediaUrls.resolveMediaWsUrl("https://demo.rooftop.gg", "wss://lk.rooftop.gg"),
        )
    }

    @Test
    fun computesAudienceHostProperly() {
        assertEquals("new.rooftop.gg", RooftopHttp.audienceOf("https://new.rooftop.gg/api/home"))
        assertEquals("guild.rooftop.gg", RooftopHttp.audienceOf("https://guild.rooftop.gg"))
        assertEquals("demo.rooftop.gg", RooftopHttp.audienceOf("demo.rooftop.gg:8443/ws"))
    }

    @Test
    fun aConversationShowsThePictureAndBannerOfItsRoom() {
        val rooms = listOf(
            Channel(id = "v1-chat", name = "Lobby", image = "own"),
            Channel(id = "v1", name = "Lobby", kind = "voice", textId = "v1-chat", image = "room", banner = "wide"),
            Channel(id = "general", name = "general", image = "alone"),
            Channel(id = "bare", name = "bare", image = ""),
        )
        assertEquals("room", rooms.roomPicture("v1-chat"))
        assertEquals("wide", rooms.roomBanner("v1-chat"))
        assertEquals("alone", rooms.roomPicture("general"))
        assertEquals(null, rooms.roomPicture("bare"))
        assertEquals(null, rooms.roomBanner("general"))
    }

    @Test
    fun voiceChannelEffectiveTextIdUsesLinkedTextChannel() {
        val voice = Channel(id = "v1", name = "Lobby", kind = "voice", textId = "v1-chat")
        val text = Channel(id = "general", name = "general", kind = "text")
        assertEquals("v1-chat", voice.effectiveTextId)
        assertEquals("general", text.effectiveTextId)
    }

    @Test
    fun serverCapabilitiesDecodeFromWireJson() {
        val json = kotlinx.serialization.json.Json { ignoreUnknownKeys = true }
        val placeCaps = json.decodeFromString(
            PlaceCapabilities.serializer(),
            """{"manageChannels":true,"manageServer":true,"renameOthers":true,"setOthersMood":false}""",
        )
        assertTrue(placeCaps.manageChannels)
        assertTrue(placeCaps.manageServer)
        assertTrue(placeCaps.renameOthers)
        assertFalse(placeCaps.setOthersMood)
        assertFalse(placeCaps.deleteServer)

        val textLobby = json.decodeFromString(
            Channel.serializer(),
            """{"id":"t1","name":"Lobby","kind":"text","caps":{"rename":true,"delete":true,"lockWithKey":true,"pinMessages":true,"deleteOthersMsg":true,"permanentLobby":false}}""",
        )
        assertNotNull(textLobby.caps)
        assertTrue(textLobby.caps!!.rename)
        assertTrue(textLobby.caps!!.delete)
        assertTrue(textLobby.caps!!.pinMessages)
        assertTrue(textLobby.caps!!.deleteOthersMsg)
        assertFalse(textLobby.caps!!.permanentLobby)
    }

    @Test
    fun allSixOfficialPalettesResolve() {
        for (id in listOf("obsidian", "onyx", "sumi", "ruri", "hinoki", "paper")) {
            assertEquals(id, resolvePalette(id, systemDark = true).id)
        }
        assertEquals("obsidian", resolvePalette("system", systemDark = true).id)
        assertEquals("paper", resolvePalette("system", systemDark = false).id)
    }

    @Test
    fun presenceStatusHandlesWireValues() {
        assertEquals(PresenceStatus.ONLINE, PresenceStatus.fromWire("online"))
        assertEquals(PresenceStatus.BUSY, PresenceStatus.fromWire("busy"))
        assertEquals(PresenceStatus.AWAY, PresenceStatus.fromWire("away"))
        assertEquals(PresenceStatus.INVISIBLE, PresenceStatus.fromWire("invisible"))
    }

    @Test
    fun memberOnlineReflectsPresence() {
        val online = Member(id = "m1", name = "Alice", online = true)
        val offline = Member(id = "m2", name = "Bob", online = false)
        assertTrue(online.online)
        assertFalse(offline.online)
    }

    @Test
    fun voiceMlsScopeMatchesServerAndRustVectorsByteForByte() {
        assertEquals(
            "rooftop-voice-v1:22:https://hub.rooftop.gg:hub.lounge",
            voiceMlsScope("https://HUB.rooftop.gg/", "hub.lounge"),
        )
        assertEquals(
            "rooftop-voice-v1:21:http://127.0.0.1:4300:ch-1",
            voiceMlsScope("http://127.0.0.1:4300/ws", "ch-1"),
        )
        assertEquals(
            "rooftop-voice-v1:17:tauri://localhost:hub.lounge",
            voiceMlsScope("tauri://localhost", "hub.lounge"),
        )
        assertEquals(
            "rooftop-voice-v1:14:localhost:3000:hub.lounge",
            voiceMlsScope("localhost:3000/", "hub.lounge"),
        )
        assertTrue(voiceMlsScope("https://h:8080", "r") != voiceMlsScope("https://h", "8080:r"))

        // LiveKit JWT video.room extraction
        val payload = java.util.Base64.getUrlEncoder().withoutPadding()
            .encodeToString("""{"sub":"m1","video":{"room":"hub.lounge"}}""".toByteArray())
        assertEquals("hub.lounge", extractLiveKitTokenRoom("eyJhbGciOiJIUzI1NiJ9.$payload.sig"))
    }

    @Test
    fun otpClipboardExtractorHandlesRawSplitAndEmailSnippets() {
        assertEquals("482910", gg.rooftop.Rooftop.ui.screens.extractSixDigitOtp("482910"))
        assertEquals("482910", gg.rooftop.Rooftop.ui.screens.extractSixDigitOtp("Your Rooftop code is 482910."))
        assertEquals("482910", gg.rooftop.Rooftop.ui.screens.extractSixDigitOtp("Code: 482 910"))
        assertEquals("482910", gg.rooftop.Rooftop.ui.screens.extractSixDigitOtp("482-910"))
        assertEquals(null, gg.rooftop.Rooftop.ui.screens.extractSixDigitOtp("hello world 1234"))
    }

    @Test
    fun e2eeMessagingModelsAndEnvelopesDecodeCleanly() {
        val json = kotlinx.serialization.json.Json { ignoreUnknownKeys = true }
        val note = json.decodeFromString(
            DirectNote.serializer(),
            """{"id":9,"from":"alice","text":"","at":1734789000000,"e2ee":{"v":1,"suite":"mls-xwing-dm-v1","epoch":2,"sender_device":"ios-1","iv_b64":"AA==","ct_b64":"BB==","sig_b64":"CC=="}}""",
        )
        assertNotNull(note.e2ee)
        assertEquals("mls-xwing-dm-v1", note.e2ee!!["suite"]?.toString()?.trim('"'))
        assertTrue(note.countsUnread)

        val msg = json.decodeFromString(
            ChatMessage.serializer(),
            """{"id":10,"channel":"priv-1","author":"bob","text":"","at":1734789000000,"e2ee":{"v":1,"suite":"mls-xwing-dm-v1","epoch":1,"sender_device":"android-1","iv_b64":"AA==","ct_b64":"BB==","sig_b64":"CC=="}}""",
        )
        assertNotNull(msg.e2ee)

        val encChannel = json.decodeFromString(
            Channel.serializer(),
            """{"id":"priv-1","name":"secret","kind":"text","encrypted":true}""",
        )
        assertTrue(encChannel.encrypted)

        val encFile = json.decodeFromString(
            gg.rooftop.Rooftop.core.model.FileRef.serializer(),
            """{"id":"f-enc-1","type":"image/jpeg","encrypted":true}""",
        )
        assertTrue(encFile.encrypted)
        assertFalse(encFile.isImage)
    }

    @Test
    fun voiceRecordingAndNoClipsProtocolAndSignalParseCleanly() {
        val json = kotlinx.serialization.json.Json { ignoreUnknownKeys = true }
        val vs = json.decodeFromString(
            gg.rooftop.Rooftop.core.model.VoiceState.serializer(),
            """{"channel":"vc-1","muted":false,"deafened":false,"noClips":true,"recording":true}""",
        )
        assertEquals(true, vs.noClips)
        assertEquals(true, vs.recording)

        val ic = json.decodeFromString(
            gg.rooftop.Rooftop.core.model.InCall.serializer(),
            """{"id":"u2","muted":false,"deafened":false,"noClips":true,"recording":true}""",
        )
        assertEquals(true, ic.noClips)
        assertEquals(true, ic.recording)

        val onSig = gg.rooftop.Rooftop.voice.parseRecSignal("""{"on":true,"name":"Alice"}""".toByteArray())
        assertNotNull(onSig)
        assertTrue(onSig!!.on)
        assertEquals("Alice", onSig.name)

        val offSig = gg.rooftop.Rooftop.voice.parseRecSignal("""{"on":false}""".toByteArray())
        assertNotNull(offSig)
        assertFalse(offSig!!.on)
        assertEquals("", offSig.name)

        assertNull(gg.rooftop.Rooftop.voice.parseRecSignal("""{"x":1}""".toByteArray()))
        assertNull(gg.rooftop.Rooftop.voice.parseRecSignal("not-json".toByteArray()))
    }
}
