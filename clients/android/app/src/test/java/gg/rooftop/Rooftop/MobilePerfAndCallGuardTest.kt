package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.core.model.DmRequest
import gg.rooftop.Rooftop.core.model.Group
import gg.rooftop.Rooftop.core.model.GroupMember
import gg.rooftop.Rooftop.ui.RooftopUiState
import gg.rooftop.Rooftop.ui.components.CHAT_INLINE_IMAGE_MAX_PX
import gg.rooftop.Rooftop.ui.components.IMAGE_DISK_CACHE_MAX_BYTES
import gg.rooftop.Rooftop.ui.components.LIGHTBOX_IMAGE_MAX_PX
import gg.rooftop.Rooftop.ui.dmName
import gg.rooftop.Rooftop.ui.i18n.stringsFor
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * Deterministic guardrails for Android native multi-photo decoding bounds and lockscreen call controls.
 */
class MobilePerfAndCallGuardTest {

    private fun mainSrcRoot(): File {
        val candidates = listOf(File("src/main"), File("app/src/main"))
        return candidates.firstOrNull { it.isDirectory }
            ?: error("Could not locate android src/main from ${File(".").absolutePath}")
    }

    @Test
    fun imageCacheAndDownsampleBoundsAreStrictlyCapped() {
        assertTrue("Disk cache must be bounded to <= 100 MB", IMAGE_DISK_CACHE_MAX_BYTES in 1L..(100L * 1024L * 1024L))
        assertTrue("Inline chat image decode cap must stay <= 1024px", CHAT_INLINE_IMAGE_MAX_PX in 256..1024)
        assertTrue("Lightbox cap must exceed inline cap and stay <= 2560px", LIGHTBOX_IMAGE_MAX_PX in CHAT_INLINE_IMAGE_MAX_PX..2560)
    }

    /**
     * A flow read with `collectAsState` is laid out again at each change even with the app in the background: every message
     * of a busy room then redraws a screen nobody sees, and Android closes the app ("excessive cpu").
     */
    @Test
    fun screensStopReadingStateInTheBackground() {
        val readers = File(mainSrcRoot(), "java").walkTopDown()
            .filter { it.extension == "kt" }
            .flatMap { file -> file.readLines().map { file.name to it.trim() } }
            .filter { (_, line) -> !line.startsWith("//") && !line.startsWith("*") }
            .toList()
        val blind = readers.filter { (_, line) -> Regex("""\bcollectAsState\b""").containsMatchIn(line) }
        assertEquals("Use collectAsStateWithLifecycle", emptyList<Pair<String, String>>(), blind)
        assertTrue(readers.any { (name, line) -> name == "MainActivity.kt" && line.contains("viewModel.ui.collectAsStateWithLifecycle()") })
    }

    @Test
    fun aVideoOutOfSightWaits() {
        val src = File(mainSrcRoot(), "java/gg/rooftop/Rooftop/ui/viewer/ViewerPlayer.kt").readText()
        val dialog = src.substringAfter("fun rememberViewerPlayer(").substringBefore("\n}\n")
        val stop = dialog.substringAfter("LifecycleStartEffect(player)", "").substringAfter("onStopOrDispose {", "").substringBefore("}")
        assertTrue("A video must pause when the app leaves the screen", stop.contains("player.pause()"))
    }

    @Test
    fun applicationProvidesSingletonBoundedImageLoaderAndComposablesReuseIt() {
        val root = mainSrcRoot()
        val appSrc = File(root, "java/gg/rooftop/Rooftop/RooftopApplication.kt").readText()
        assertTrue("RooftopApplication must implement ImageLoaderFactory", appSrc.contains("ImageLoaderFactory"))
        assertTrue("RooftopApplication must bound MemoryCache", appSrc.contains("MemoryCache.Builder"))
        assertTrue("RooftopApplication must bound DiskCache", appSrc.contains("DiskCache.Builder"))

        val componentsSrc = File(root, "java/gg/rooftop/Rooftop/ui/components/CommonComponents.kt").readText()
        assertFalse(
            "CommonComponents must never construct a new ImageLoader.Builder inside a Composable",
            componentsSrc.contains("ImageLoader.Builder("),
        )
        assertTrue(
            "rememberGifImageLoader must delegate to LocalContext.current.imageLoader",
            componentsSrc.contains("LocalContext.current.imageLoader"),
        )

        val chatSrc = File(root, "java/gg/rooftop/Rooftop/ui/screens/ChatScreens.kt").readText()
        assertTrue(
            "ChatScreens inline images must use rememberBoundedImageRequest",
            chatSrc.contains("rememberBoundedImageRequest("),
        )
    }

    @Test
    fun callIsTakenBackAfterTheConnectionReturns() {
        val vm = File(mainSrcRoot(), "java/gg/rooftop/Rooftop/ui/RooftopViewModel.kt").readText()
        val home = vm.substringAfter("is HomeEvent.Welcome -> {").substringBefore("is HomeEvent.")
        assertTrue("A private call must be announced again on a new connection", home.contains("resumeVoiceAfterReconnect()"))
        val room = vm.substringAfter("is PlaceEvent.Welcome -> {").substringBefore("is PlaceEvent.")
        assertTrue("A room call must be announced again on a new connection", room.contains("resumeVoiceAfterReconnect()"))
    }

    @Test
    fun aCutCallWaitsForItsSeatAgainAndAMovedOneEndsOnlyHere() {
        val vm = File(mainSrcRoot(), "java/gg/rooftop/Rooftop/ui/RooftopViewModel.kt").readText()
        val home = vm.substringAfter("is HomeEvent.Disconnected -> {").substringBefore("is HomeEvent.")
        assertTrue("A private call cut off asks for its seat again: a refusal then ends it", home.contains("if (activeVoiceInHome) voiceSeat.cut()"))
        assertTrue("A room call cut off asks for its seat again: a refusal then ends it", vm.contains("is PlaceEvent.Disconnected -> if (!activeVoiceInHome) {\n                            voiceSeat.cut()"))
        val keys = vm.substringAfter("onMlsOutbound = {").substringBefore("onLeaveRequested")
        assertTrue("Keys sent without a seat are refused, which would end the call", keys.contains("voiceSeat.waiting -> false"))
        val back = vm.substringAfter("private fun resumeVoiceAfterReconnect() {").substringBefore("private fun askMediaAgain")
        assertTrue(
            "The keys' messages leave again only behind the seat",
            back.indexOf("syncVoiceStateToServer(") in 0 until back.indexOf("voiceSeat.asked()") && back.indexOf("voiceSeat.asked()") < back.indexOf("voiceEngine.signallingBack()"),
        )
        val leave = vm.substringAfter("fun leaveVoice(").substringBefore("private fun voiceTurnedAway")
        assertTrue("A private call moved away is not left on the server", leave.contains("if (tellServer) homeSocket.leaveCall()"))
        assertTrue("A room call moved away is not left on the server", leave.contains("if (tellServer) voicePlaceSocket.setVoice(null)"))
    }

    @Test
    fun encryptionReplacedAfterACutNoLongerSpeaksForTheCall() {
        val controller = File(mainSrcRoot(), "java/gg/rooftop/Rooftop/voice/VoiceE2eeController.kt").readText()
        val feed = controller.substringAfter("private fun feed(").substringBefore("private fun obey(")
        assertTrue("A closed controller could open the new call's mic before its keys", feed.contains("if (closed) return"))
    }

    @Test
    fun filesGoWhereTheyWerePickedForAsEncryptedAsItWasThen() {
        val vm = File(mainSrcRoot(), "java/gg/rooftop/Rooftop/ui/RooftopViewModel.kt").readText()
        val attach = vm.substringAfter("fun attachUris(").substringBefore("fun removeStagedAttachment(")
        val before = attach.substringBefore("viewModelScope.launch {")
        val later = attach.substringAfter("private suspend fun prepared(").substringBefore("private fun lighterCopy(")
        assertTrue("Whether to encrypt is read before any file waits", before.contains("val shouldEncrypt = if (isHome) wasDmEncrypted(target) else isChannelEncrypted(target)"))
        assertTrue("Unknown encryption holds the files, by the rule of the messages", later.contains("!serverTold(to.isHome, to.baseUrl, to.target)) return"))
        for (late in listOf("openDmId", "openChannelId", "activeSpace")) {
            assertFalse("A waiting file must not look at the conversation open now: $late", later.contains(late))
        }
        assertTrue("What was encrypted when picked is never sent in clear", later.contains("if (encrypt || to.encrypt || encryptedAt(to)) {"))
        assertTrue("A file taken off while it waited is not sent", attach.contains("fileOf(localId)?.let { prepared(it) }"))
        val hand = vm.substringAfter("private fun hand(written: OutgoingMessage)").substringBefore("\n    }\n")
        assertTrue("Files sent in clear are never said in an encrypted conversation", hand.contains("if (keys.size != message.files.size) return Outbox.Handed.IN_CLEAR"))
        val share = vm.substringAfter("fun sendTo(").substringBefore("private fun written(")
        assertTrue("A share leaves for the place chosen, whatever is open when its server answers", share.contains("isDm = place.isDm, base = base, target = target, text = text, files = files, encrypted = encrypted"))
    }

    @Test
    fun ongoingCallNotificationExposesPublicLockscreenControls() {
        val root = mainSrcRoot()
        val callSvc = File(root, "java/gg/rooftop/Rooftop/CallService.java").readText()
        assertTrue("CallService must mark ongoing call notification VISIBILITY_PUBLIC for lockscreen controls", callSvc.contains("VISIBILITY_PUBLIC"))
        assertTrue("CallService must expose TOGGLE_MUTE action", callSvc.contains("TOGGLE_MUTE"))
        assertTrue("CallService must expose TOGGLE_SPEAKER action", callSvc.contains("TOGGLE_SPEAKER"))
        assertTrue("CallService must expose hang-up LEAVE action", callSvc.contains("gg.rooftop.Rooftop.LEAVE"))
    }

    @Test
    fun androidProfileNeverShowsNotesDerivedStoreUpdateBanner() {
        val root = mainSrcRoot()
        val vmSrc = File(root, "java/gg/rooftop/Rooftop/ui/RooftopViewModel.kt").readText()
        val profileSrc = File(root, "java/gg/rooftop/Rooftop/ui/screens/ProfileScreen.kt").readText()
        assertFalse(
            "Android must not derive a store update banner from desktop/web notes.json",
            vmSrc.contains("latestStoreVersion"),
        )
        assertFalse(
            "ProfileScreen must not prompt users to update on Google Play using notes.json",
            profileSrc.contains("latestStoreVersion") || profileSrc.contains("play.google.com/store/apps/details"),
        )
    }

    @Test
    fun anAccountNobodyKnowsIsNeverShownByItsId() {
        val strings = stringsFor("fr")
        val ui = RooftopUiState(
            groups = listOf(Group(id = "g:1", name = "La bande", people = listOf(GroupMember(id = "membre-1", name = "Léa")))),
            dmRequests = listOf(DmRequest(from = "demande-1", name = "Max")),
        )
        assertEquals("La bande", ui.dmName("g:1", strings))
        assertEquals("Léa", ui.dmName("membre-1", strings))
        assertEquals("Max", ui.dmName("demande-1", strings))
        assertEquals("Membre", ui.dmName("inconnu-1", strings))
        assertEquals("Group", ui.dmName("g:2", strings))
        val chat = File(mainSrcRoot(), "java/gg/rooftop/Rooftop/ui/screens/ChatScreens.kt").readText()
        assertFalse("a line falls back on its author's id", chat.contains("?: n.from"))
    }

    @Test
    fun dmAndChannelAuthorAvatarResolutionMatchesWeb() {
        val customAvatar = "135d49f7b8443b11b873bdffd2091fc5"
        assertEquals(
            customAvatar,
            gg.rooftop.Rooftop.ui.screens.resolveChatAuthorAvatar(null, customAvatar),
        )
        assertEquals(
            customAvatar,
            gg.rooftop.Rooftop.ui.screens.resolveChatAuthorAvatar(
                gg.rooftop.Rooftop.core.model.MessagePersona(id = "default", name = "sam", color = "#EAB308"),
                customAvatar,
            ),
        )
        assertEquals(
            "preset:17",
            gg.rooftop.Rooftop.ui.screens.resolveChatAuthorAvatar(
                gg.rooftop.Rooftop.core.model.MessagePersona(id = "alt-1", name = "Kael", avatar = "preset:17"),
                customAvatar,
            ),
        )
        assertNull(
            gg.rooftop.Rooftop.ui.screens.resolveChatAuthorAvatar(
                gg.rooftop.Rooftop.core.model.MessagePersona(id = "alt-1", name = "Kael", avatar = null),
                customAvatar,
            ),
        )

        val chatSrc = File(mainSrcRoot(), "java/gg/rooftop/Rooftop/ui/screens/ChatScreens.kt").readText()
        assertTrue(
            "DmChatScreen peopleMap remember() must depend on ui.selfAvatar so live avatar updates propagate",
            chatSrc.contains("remember(ui.friends, group, ui.dmRequests, ui.meAccountId, ui.account.name, ui.selfAvatar)"),
        )
    }

    @Test
    fun androidServerBannerRendersWithGenerousMobileHeight() {
        val serversSrc = File(mainSrcRoot(), "java/gg/rooftop/Rooftop/ui/screens/ServersScreen.kt").readText()
        assertTrue(
            "ServersScreen must render the active server's banner image when configured",
            serversSrc.contains("sp.info.banner") && serversSrc.contains("SERVER_BANNER_HEIGHT_DP"),
        )
        assertTrue(
            "Android server banner height must be at least 112dp on mobile",
            gg.rooftop.Rooftop.ui.screens.SERVER_BANNER_HEIGHT_DP >= 112,
        )
    }
}
