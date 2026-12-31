package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.core.model.ChatMessage
import gg.rooftop.Rooftop.core.model.InCall
import gg.rooftop.Rooftop.core.model.Member
import gg.rooftop.Rooftop.core.model.Person
import gg.rooftop.Rooftop.core.model.Role
import gg.rooftop.Rooftop.core.model.VoiceState
import gg.rooftop.Rooftop.core.net.blockMessage
import gg.rooftop.Rooftop.ui.ActiveSpaceState
import gg.rooftop.Rooftop.ui.PersonCard
import gg.rooftop.Rooftop.ui.PersonTarget
import gg.rooftop.Rooftop.ui.Relation
import gg.rooftop.Rooftop.ui.RooftopUiState
import gg.rooftop.Rooftop.ui.i18n.stringsFor
import gg.rooftop.Rooftop.ui.linesShown
import gg.rooftop.Rooftop.ui.personCardOf
import gg.rooftop.Rooftop.ui.screens.colorOfName
import gg.rooftop.Rooftop.ui.screens.volumeUnderFinger
import gg.rooftop.Rooftop.ui.silencedVoices
import gg.rooftop.Rooftop.ui.statusWord
import gg.rooftop.Rooftop.ui.toggledRoleIds
import gg.rooftop.Rooftop.voice.HeardVoice
import gg.rooftop.Rooftop.voice.LiveVoiceState
import gg.rooftop.Rooftop.voice.VoiceChoices
import gg.rooftop.Rooftop.voice.VoiceHearing
import gg.rooftop.Rooftop.voice.heardAt
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class PersonCardTest {
    private val base = "https://hub.rooftop.gg"

    @Test
    fun `the words say what the dot says`() {
        val fr = stringsFor("fr")
        fun word(who: Person) = fr.statusWord(who.effectiveStatus)
        assertEquals("Absent", word(Person("a", "Ana", online = true, afk = true)))
        assertEquals("Absent", word(Person("a", "Ana", online = true, status = "away")))
        assertEquals("Occupé", word(Person("a", "Ana", online = true, status = "busy")))
        assertEquals("En ligne", word(Person("a", "Ana", online = true)))
        assertEquals("Hors ligne", word(Person("a", "Ana", status = "away")))
    }
    private val theo = Member("m1", "Le Chat", player = true, accountHandle = "theo", voice = VoiceState(channel = "lobby"))
    private val me = Member("me", "Mia", player = true, accountHandle = "mia", voice = VoiceState(channel = "lobby"))
    private val inRoom = LiveVoiceState(active = true, targetId = "lobby", serverBase = base)

    private fun ui(vararg members: Member, at: String = base) = RooftopUiState(
        activeSpace = ActiveSpaceState(baseUrl = at, connected = true, meMemberId = "me", members = members.toList() + me),
        homeConnected = true,
        meAccountId = "a-mia",
    )

    private fun card(ui: RooftopUiState, voice: LiveVoiceState = LiveVoiceState(), id: String = "m1"): PersonCard =
        personCardOf(ui, voice, PersonTarget(memberId = id, base = ui.activeSpace.baseUrl))!!

    @Test
    fun someoneMetOnAServerIsBlockedByTheHandleItVerified() {
        assertEquals("name:theo", card(ui(theo)).blockId)
        assertEquals("a-theo", card(ui(theo).copy(friends = listOf(Person("a-theo", "theo")))).blockId)
        assertNull("without a verified handle there is no one to name", card(ui(theo.copy(accountHandle = null))).blockId)
        assertNull("another server can claim any handle", card(ui(theo, at = "https://elsewhere.example")).blockId)
        assertNull(card(ui(theo.copy(bot = true))).blockId)
        assertNull(card(ui(), id = "me").blockId)
        assertEquals("""{"t":"block","id":"name:theo","on":true,"nonce":"block-1"}""", blockMessage("name:theo", true, "block-1").toString())
    }

    @Test
    fun blockedIsWhatTheServerSaysAndNeverANickname() {
        val list = listOf(Person("a-theo", "Theo"))
        assertFalse(card(ui(theo)).blocked)
        assertTrue(card(ui(theo).copy(blockedUsers = list)).blocked)
        val namesake = Member("m2", "Theo", player = true, accountHandle = "someoneelse")
        assertFalse(card(ui(namesake).copy(blockedUsers = list), id = "m2").blocked)
        // Hidden and silent on a self-hosted server too, and unblocked from there by the account.
        val elsewhere = ui(theo, at = "https://elsewhere.example").copy(blockedUsers = list)
        assertTrue(card(elsewhere).blocked)
        assertEquals("a-theo", card(elsewhere).accountId)
        assertEquals(setOf("m1"), silencedVoices(elsewhere, false))
        val guest = theo.copy(player = false)
        assertFalse(card(ui(guest).copy(blockedUsers = list)).blocked)
    }

    @Test
    fun aBlockedPersonsLinesLeaveTheRoomAndComeBack() {
        val lines = listOf(ChatMessage(1, "lobby", "m1"), ChatMessage(2, "lobby", "me"), ChatMessage(3, "lobby", "gone"))
        val members = listOf(theo, me).associateBy { it.id }
        assertEquals(listOf(2L, 3L), linesShown(lines, members, listOf(Person("a-theo", "Theo"))).map { it.id })
        assertEquals(lines, linesShown(lines, members, emptyList()))
    }

    @Test
    fun volumeIsOnlyThereWhenInVoiceTogether() {
        assertEquals("m1", card(ui(theo), inRoom).voiceId)
        assertNull(card(ui(theo)).voiceId)
        assertNull(card(ui(theo.copy(voice = VoiceState(channel = "other"))), inRoom).voiceId)
        assertNull(card(ui(theo), inRoom, id = "me").voiceId)
        val friend = ui(theo).copy(friends = listOf(Person("a-theo", "theo")))
        assertEquals("opened from a conversation, they are the same person", "m1", personCardOf(friend, inRoom, PersonTarget(accountId = "a-theo"))!!.voiceId)
        val call = LiveVoiceState(active = true, isDmCall = true, targetId = "a-theo")
        assertNull("it still rings at theirs", personCardOf(friend, call, PersonTarget(accountId = "a-theo"))!!.voiceId)
        val answered = friend.copy(dmCalls = mapOf("a-theo" to listOf(InCall("a-mia"), InCall("a-theo"))))
        assertEquals("a-theo", personCardOf(answered, call, PersonTarget(accountId = "a-theo"))!!.voiceId)
    }

    @Test
    fun relationSaysWhatCanBeDone() {
        assertEquals(Relation.NONE, card(ui(theo)).relation)
        assertEquals("theo", card(ui(theo)).addHandle)
        val person = listOf(Person("a-theo", "theo"))
        assertEquals(Relation.FRIEND, card(ui(theo).copy(friends = person)).relation)
        assertEquals(Relation.ASKS_ME, card(ui(theo).copy(friendAsks = person)).relation)
        assertEquals(Relation.ASKED, card(ui(theo).copy(friendAsked = person)).relation)
        assertEquals(Relation.SELF, card(ui(), id = "me").relation)
    }

    @Test
    fun aBlockedPersonsVoiceIsSilentAndComesBackAsItWas() {
        val list = listOf(Person("a-theo", "theo"))
        assertEquals(emptySet<String>(), silencedVoices(ui(theo), false))
        assertEquals(setOf("m1"), silencedVoices(ui(theo).copy(blockedUsers = list), false))
        assertEquals(setOf("a-theo"), silencedVoices(ui(theo).copy(blockedUsers = list), true))

        var saved: String? = null
        val hearing = VoiceHearing({ saved }, { saved = it })
        hearing.choose("m1", HeardVoice(volume = 1.4f))
        val before = saved
        assertTrue(hearing.silence(setOf("m1")))
        assertFalse("nothing new", hearing.silence(setOf("m1")))
        assertEquals(0.0, hearing.gain("m1", false), 0.0)
        assertEquals(1.0, hearing.gain("m2", false), 0.0)
        assertEquals("what was chosen for them is not touched", before, saved)
        assertTrue(hearing.silence(emptySet()))
        assertEquals(1.4, hearing.gain("m1", false), 0.001)
    }

    @Test
    fun someoneBlockedOrMutedSendsNoSoundEither() {
        val hearing = VoiceHearing({ null }, {})
        assertTrue(hearing.hears("m1", false))
        assertTrue("one's own", hearing.hears(null, false))
        assertFalse("one's own sound off", hearing.hears("m1", true))
        hearing.choose("m1", HeardVoice(muted = true))
        assertFalse(hearing.hears("m1", false))
        hearing.choose("m1", HeardVoice(volume = 0f))
        assertFalse(hearing.hears("m1", false))
        hearing.choose("m1", HeardVoice(volume = 0.1f))
        assertTrue(hearing.hears("m1", false))
        hearing.silence(setOf("m1"))
        assertFalse(hearing.hears("m1", false))
        assertTrue(hearing.hears("m2", false))
    }

    @Test
    fun aPhoneCallSilencesTheWholeCallAndNothingBringsAVoiceBackBeforeItsEnd() {
        val hearing = VoiceHearing({ null }, {})
        hearing.choose("m1", HeardVoice(volume = 1.5f))
        hearing.choose("m2", HeardVoice(muted = true))
        val half = VoiceChoices(volume = 0.5f)
        val call = LiveVoiceState(active = true)
        fun heard(state: LiveVoiceState, id: String?, screen: Boolean = false) = state.heardAt(id, screen, hearing, half)
        assertEquals(0.75, heard(call, "m1"), 0.001)
        assertEquals(0.0, heard(call, "m2"), 0.0)
        assertEquals(0.5, heard(call, "m3"), 0.001)
        assertEquals(0.5, heard(call, "m1", screen = true), 0.001)
        // A shared screen has a volume of its own, under the one of the call.
        hearing.choose("m4", HeardVoice(muted = true, screenVolume = 0.5f))
        assertEquals(0.25, heard(call, "m4", screen = true), 0.001)
        hearing.choose("m4", HeardVoice(screenMuted = true))
        assertEquals(0.0, heard(call, "m4", screen = true), 0.0)
        assertEquals(0.5, heard(call, "m4"), 0.001)
        hearing.silence(setOf("m3"))
        assertEquals(0.0, heard(call, "m3"), 0.0)
        for (off in listOf(call.copy(phoneHeld = true), call.copy(deafened = true))) {
            for (screen in listOf(false, true)) assertEquals(0.0, heard(off, "m1", screen), 0.0)
        }
        // Someone comes in, or one opens one's microphone, during the phone call.
        assertEquals(0.0, heard(call.copy(phoneHeld = true, muted = false, deafened = false), "m4"), 0.0)
    }

    @Test
    fun volumeAndMuteAreKeptFromOneCallToTheNextUntilSigningOut() {
        var saved: String? = null
        fun opened() = VoiceHearing({ saved }, { saved = it })
        opened().choose("m1", HeardVoice(volume = 0.5f, muted = true))
        val again = opened()
        assertEquals(HeardVoice(0.5f, true), again.of("m1"))
        assertEquals(0.0, again.gain("m1", false), 0.0)
        again.choose("m1", HeardVoice(volume = 9f))
        assertEquals(2.0, opened().gain("m1", false), 0.0)
        assertEquals("one's own sound off wins", 0.0, opened().gain("m1", true), 0.0)
        again.choose("m1", HeardVoice())
        assertNull("as they send it, nothing is kept", saved)
        again.choose("m1", HeardVoice(muted = true))
        again.clear()
        assertNull(saved)
        assertEquals(HeardVoice(), opened().of("m1"))
        saved = "not json"
        assertEquals(HeardVoice(), opened().of("m1"))
    }

    @Test
    fun streamAudioVolumeIsIndependentOfVoiceAndDecodesLegacyJson() {
        var saved: String? = """{"m1":{"volume":0.6,"muted":true}}"""
        fun opened() = VoiceHearing({ saved }, { saved = it })
        // Legacy persisted entries default screen audio to 100% unmuted.
        val legacy = opened()
        assertEquals(HeardVoice(volume = 0.6f, muted = true, screenVolume = 1f, screenMuted = false), legacy.of("m1"))
        assertEquals(0.0, legacy.gain("m1", false), 0.0)
        assertEquals(1.0, legacy.screenGain("m1", false), 0.001)

        // Changing screen volume/mute leaves voice volume/mute intact.
        legacy.choose("m1", legacy.of("m1").copy(screenVolume = 1.6f, screenMuted = false))
        assertEquals(0.0, opened().gain("m1", false), 0.0)
        assertEquals(1.6, opened().screenGain("m1", false), 0.001)

        // Muting screen audio silences only screen audio, not voice.
        legacy.choose("m1", legacy.of("m1").copy(muted = false, screenMuted = true))
        assertEquals(0.6, opened().gain("m1", false), 0.001)
        assertEquals(0.0, opened().screenGain("m1", false), 0.0)

        // Clamping, deafen, and blocking override screen audio and restore cleanly.
        legacy.choose("m1", HeardVoice(volume = 0.8f, screenVolume = 5f, screenMuted = false))
        assertEquals(2.0, opened().screenGain("m1", false), 0.0)
        assertEquals(0.0, opened().screenGain("m1", true), 0.0)
        val blocked = opened()
        blocked.silence(setOf("m1"))
        assertEquals(0.0, blocked.screenGain("m1", false), 0.0)
        blocked.silence(emptySet())
        assertEquals(2.0, blocked.screenGain("m1", false), 0.0)

        // Resetting all four fields back to default clears persisted storage.
        legacy.choose("m1", HeardVoice())
        assertNull(saved)
    }

    @Test
    fun theFingerFindsTheMiddle() {
        assertEquals(1f, volumeUnderFinger(97f), 0f)
        assertEquals(1f, volumeUnderFinger(104f), 0f)
        assertEquals(1.1f, volumeUnderFinger(110f), 0f)
        assertEquals(2f, volumeUnderFinger(260f), 0f)
    }

    @Test
    fun withoutAColourTheNameGivesOneAsOnTheOtherApps() {
        assertEquals("#D97706", colorOfName("Theo"))
        assertEquals("#0891B2", colorOfName(" Anna "))
        assertEquals("#DC2626", colorOfName("Élodie 猫"))
    }

    @Test
    fun blockingIsAskedInTheCardAlone() {
        val main = listOf(File("src/main"), File("app/src/main"), File("clients/android/app/src/main")).first { it.isDirectory }
        val chat = File(main, "java/gg/rooftop/Rooftop/ui/screens/ChatScreens.kt").readText()
        for (gone in listOf("blockTarget", "showBlockConfirm", "showRemoveFriendConfirm", "viewModel.blockUser")) {
            assertFalse("$gone: the card asks", chat.contains(gone))
        }
        assertTrue(chat.contains("PersonStep.BLOCK"))
        val vm = File(main, "java/gg/rooftop/Rooftop/ui/RooftopViewModel.kt").readText()
        assertTrue("what one chose to hear leaves with the account", vm.contains("hearing.clear()"))
    }

    @Test
    fun profileCardExposesAssignableRolesForPermittedViewerOnly() {
        val roles = listOf(
            Role("owner", "Owner", "#FF8000", position = 100, hoist = true, perms = 12287, isSystem = true),
            Role("mod", "Mod", "#2E90FF", position = 60, hoist = true, perms = 3071, isSystem = true),
            Role("helper", "Helper", "#1EFF00", position = 11, hoist = true, perms = 820),
            Role("member", "Member", "#FFFFFF", position = 0, hoist = false, perms = 820, isDefault = true, isSystem = true),
        )
        val owner = Member("me", "Alex", admin = true, player = true)
        val jarvis = Member("m1", "Jarvis", player = true, roleIds = emptyList())
        val guest = Member("g1", "Jarvis", player = false, roleIds = emptyList())
        val bot = Member("b1", "Bot", bot = true)
        val ownerUi = RooftopUiState(
            activeSpace = ActiveSpaceState(baseUrl = base, connected = true, meMemberId = "me", members = listOf(owner, jarvis, guest, bot), roles = roles),
            homeConnected = true,
            meAccountId = "a-me",
        )
        val onMember = card(ownerUi, id = "m1")
        assertTrue(onMember.roles.isEmpty())
        assertEquals(listOf("mod", "helper"), onMember.assignableRoles.map { it.id })
        assertEquals(listOf("helper"), toggledRoleIds(jarvis, "helper"))
        assertTrue(card(ownerUi, id = "g1").assignableRoles.isEmpty())
        assertTrue(card(ownerUi, id = "b1").assignableRoles.isEmpty())
        // DM cards never expose server role pickers.
        val dmUi = ownerUi.copy(friends = listOf(Person("a-j", "jarvis")))
        assertTrue(personCardOf(dmUi, LiveVoiceState(), PersonTarget(accountId = "a-j"))!!.assignableRoles.isEmpty())

        // Regular member sees no assignable roles.
        val plainUi = ownerUi.copy(activeSpace = ownerUi.activeSpace.copy(members = listOf(owner.copy(admin = false), jarvis)))
        assertTrue(card(plainUi, id = "m1").assignableRoles.isEmpty())
    }
}
