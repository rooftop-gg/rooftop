package gg.rooftop.Rooftop

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * Regression guardrails: local secret protection,
 * incoming-call notification safety, and Compose/DirectShare crash guards.
 */
class AndroidSecurityAndCrashGuardsTest {

    private fun findMainDir(): File {
        val candidates = listOf(File("src/main"), File("app/src/main"), File("clients/android/app/src/main"))
        return candidates.firstOrNull { it.isDirectory }
            ?: throw AssertionError("Could not locate android/app/src/main")
    }

    @Test
    fun manifestProtectsSecretsFromBackupAndDeviceTransfer() {
        val main = findMainDir()
        val manifest = File(main, "AndroidManifest.xml").readText()
        assertTrue(
            "AndroidManifest.xml must declare fullBackupContent to exclude secrets on API <= 30",
            manifest.contains("android:fullBackupContent=\"@xml/backup_rules\""),
        )
        assertTrue(
            "AndroidManifest.xml must declare dataExtractionRules to block API 31+ D2D secret transfer",
            manifest.contains("android:dataExtractionRules=\"@xml/data_extraction_rules\""),
        )
        val rulesXml = File(main, "res/xml/data_extraction_rules.xml").readText()
        assertTrue(
            "data_extraction_rules.xml must exclude device-transfer secrets",
            rulesXml.contains("<device-transfer>") && rulesXml.contains("domain=\"sharedpref\"") && rulesXml.contains("domain=\"file\""),
        )
    }

    @Test
    fun incomingCallNotificationBodyAndFullScreenIntentDoNotAutoAnswer() {
        val pushSrc = File(findMainDir(), "java/gg/rooftop/Rooftop/PushService.java").readText()
        assertFalse(
            "Tapping incoming call notification body must not auto-answer via answerPi",
            pushSrc.contains(".setContentIntent(answerPi)"),
        )
        assertFalse(
            "Full-screen incoming call intent must not auto-answer via answerPi",
            pushSrc.contains(".setFullScreenIntent(answerPi"),
        )
        assertTrue(
            "Incoming call notification must route body/full-screen open through non-answering call: key",
            pushSrc.contains("\"call:\" + targetId"),
        )
        assertTrue(
            "Explicit Answer button must still route through call_answer:",
            pushSrc.contains("\"call_answer:\" + targetId"),
        )
    }

    /** The ringtone is the notification: opening the app on a call that is not answered yet must not silence it. */
    @Test
    fun openingAnUnansweredCallKeepsItRinging() {
        assertEquals(listOf("dm:abc", "friend:abc"), PushService.tagsWhenOpened("dm:abc", true))
        assertEquals(listOf("dm:g:abc", "friend:g:abc"), PushService.tagsWhenOpened("dm:g:abc", true))
        assertEquals(listOf("dm:abc", "call:abc", "friend:abc"), PushService.tagsWhenOpened("dm:abc", false))
        assertEquals(listOf("call:abc"), PushService.tagsWhenOpened("call:abc", false))

        val push = File(findMainDir(), "java/gg/rooftop/Rooftop/PushService.java").readText()
        val built = push.substringAfter("private Notification buildIncomingCallNotification(").substringBefore("return built;")
        assertTrue("Tapping the call must not remove the notification that rings", built.contains(".setAutoCancel(false)"))

        val vm = File(findMainDir(), "java/gg/rooftop/Rooftop/ui/RooftopViewModel.kt").readText()
        val route = vm.substringAfter("is PushRoute.Call -> {").substringBefore("is PushRoute.Dm -> {")
        assertTrue(route.contains("openDm(resolvedId, callStillRings = true)"))
        assertFalse(
            "Only an answered call stops ringing, not the one that waits for the microphone",
            route.contains("cancelForKey(") || route.contains("joinDmCall("),
        )
        val app = File(findMainDir(), "java/gg/rooftop/Rooftop/ui/RooftopApp.kt").readText()
        assertTrue("The microphone is asked for first", app.contains("ensureVoicePermissionThen { viewModel.answerCallAsked(asked) }"))
        assertTrue(vm.substringAfter("fun answerCallAsked(").substringBefore("\n    }\n").contains("joinDmCall(asked.withId, asked.title)"))
        val resumed = vm.substringAfter("val openDm = st.openDmId").substringBefore("refreshHomeData()")
        assertTrue("Coming back to the app leaves the call ringing", resumed.contains("\"dm:\$openDm\", true)"))
        for (action in listOf("fun joinDmCall(", "fun declineIncomingCall(")) {
            val body = vm.substringAfter(action).substringBefore("\n    fun ")
            assertTrue("$action must stop the ringing", body.contains("cancelForKey(getApplication(), \"call:\$withId\")"))
        }
    }

    /** Hung up while the app was closed, the call is not rung again by the server: its notification stops. */
    @Test
    fun aCallThatEndedWhileAwayStopsRingingOnceConnected() {
        val shown = listOf("call:over", "call:g:live", "dm:over", null)
        assertEquals(listOf("call:over"), PushService.endedCallTags(shown, setOf("g:live")))
        assertEquals(listOf("call:over", "call:g:live"), PushService.endedCallTags(shown, emptySet()))

        val vm = File(findMainDir(), "java/gg/rooftop/Rooftop/ui/RooftopViewModel.kt").readText()
        val connected = vm.substringBefore("homeConnected = true,").substringAfterLast("is HomeEvent.")
        assertTrue(connected.contains("ringingCalls.clear()") && connected.contains("stopEndedCallsSoon()"))
        val route = vm.substringAfter("is PushRoute.Call -> {").substringBefore("is PushRoute.Dm -> {")
        assertTrue("A notification that came after the call ended stops too", route.contains("stopEndedCallsSoon()"))
        assertTrue(vm.substringAfter("is HomeEvent.Ring -> {").substringBefore("is HomeEvent.").contains("ringingCalls.add(evt.withId)"))
        assertTrue(vm.substringAfter("is HomeEvent.Unring -> {").substringBefore("is HomeEvent.").contains("ringingCalls.remove(evt.withId)"))
    }

    /** Signing out empties the share sheet: nothing publishes the friends again behind it. */
    @Test
    fun nothingIsPublishedToTheShareSheetWhileLeaving() {
        val vm = File(findMainDir(), "java/gg/rooftop/Rooftop/ui/RooftopViewModel.kt").readText()
        val publish = vm.substringAfter("private fun publishDirectShareShortcuts() {").substringBefore("DirectShareShortcuts.publishTargets(")
        assertTrue(publish.contains("if (leavingAccount) return"))
        assertTrue("One list at a time, the newest last", publish.contains("directShareLock.withLock {"))
    }

    @Test
    fun recoveryKeyClipboardMarksClipAsSensitive() {
        val profileSrc = File(findMainDir(), "java/gg/rooftop/Rooftop/ui/screens/ProfileScreen.kt").readText()
        assertTrue(
            "Copying the E2EE recovery key must mark the ClipData with EXTRA_IS_SENSITIVE",
            profileSrc.contains("EXTRA_IS_SENSITIVE") || profileSrc.contains("android.content.extra.IS_SENSITIVE"),
        )
    }

    @Test
    fun shareTargetAndGifPickerGuardAgainstDuplicateKeysAndQueryStorms() {
        val sendTo = File(findMainDir(), "java/gg/rooftop/Rooftop/ui/screens/SendToSheet.kt").readText()
        assertTrue("The same picture shared twice keeps two keys", sendTo.contains("itemsIndexed(uris, key = { index, uri -> \"\$index:\$uri\" })"))

        val chatSrc = File(findMainDir(), "java/gg/rooftop/Rooftop/ui/screens/ChatScreens.kt").readText()
        assertFalse(
            "GifPickerSheet must not key LazyVerticalGrid strictly by gif.url (crashes on duplicate URLs)",
            chatSrc.contains("items(gifs, key = { it.url })"),
        )
        assertTrue(
            "GifPickerSheet must debounce search queries before hitting the network",
            chatSrc.contains("delay(250"),
        )
    }

    @Test
    fun deleteAccountClearsDirectShareShortcutsAndResetRestoresFontScale() {
        val vmSrc = File(findMainDir(), "java/gg/rooftop/Rooftop/ui/RooftopViewModel.kt").readText()
        val deleteBlock = vmSrc.substringAfter("fun deleteAccount(").substringBefore("private fun resetToSignedOutState()")
        assertTrue(
            "deleteAccount() must cancel pending DirectShare publish and clear DirectShareShortcuts",
            deleteBlock.contains("directShareJob?.cancel()") && deleteBlock.contains("DirectShareShortcuts.clearAll("),
        )
        val signOutBlock = vmSrc.substringAfter("fun signOut()").substringBefore("fun deleteAccount(")
        assertTrue(
            "signOut() must cancel pending DirectShare publish before clearing shortcuts",
            signOutBlock.contains("directShareJob?.cancel()") && signOutBlock.contains("DirectShareShortcuts.clearAll("),
        )
        val directShareSrc = File(findMainDir(), "java/gg/rooftop/Rooftop/DirectShareShortcuts.kt").readText()
        assertTrue(
            "DirectShareShortcuts.clearAll must also purge long-lived cached shortcuts on API 30+",
            directShareSrc.contains("removeLongLivedShortcuts("),
        )
        assertTrue(
            "searchGifs must cancel prior in-flight requests to prevent stale results overwriting newer ones",
            vmSrc.contains("gifSearchJob?.cancel()"),
        )
        val resetBlock = vmSrc.substringAfter("private fun resetToSignedOutState()").substringBefore("// --- Home & Space Navigation ---")
        assertTrue(
            "resetToSignedOutState() must preserve prefs.fontScale",
            resetBlock.contains("fontScale = prefs.fontScale"),
        )
    }

    @Test
    fun directShareHelpersHandleBlankLabelsEmojiSurrogatesLowQuotaAndBlockedUsers() {
        assertEquals("Rooftop", DirectShareShortcuts.safeShortcutLabel("", ""))
        assertEquals("Fallback", DirectShareShortcuts.safeShortcutLabel("   ", "Fallback"))
        assertEquals("🔥", DirectShareShortcuts.firstGlyphForIcon("🔥Fire"))
        assertEquals("A", DirectShareShortcuts.firstGlyphForIcon("alice"))
        assertEquals("R", DirectShareShortcuts.firstGlyphForIcon("   "))
        assertEquals(2, DirectShareShortcuts.clampShortcutQuota(2))
        assertEquals(0, DirectShareShortcuts.clampShortcutQuota(0))
        assertEquals(8, DirectShareShortcuts.clampShortcutQuota(20))

        val friends = listOf(
            gg.rooftop.Rooftop.core.model.Person(id = "u-blocked", name = "Blocked", online = true, unread = 5, lastAt = 9_000L),
            gg.rooftop.Rooftop.core.model.Person(id = "u-bot", name = "Rooftop", official = true, online = true, unread = 9, lastAt = 9_999L),
            gg.rooftop.Rooftop.core.model.Person(id = "u-recent", name = "Alice", online = false, unread = 0, lastAt = 8_000L),
            gg.rooftop.Rooftop.core.model.Person(id = "u-unread", name = "Bob", online = false, unread = 1, lastAt = 1_000L),
            gg.rooftop.Rooftop.core.model.Person(id = "u-old", name = "Carl", online = true, unread = 0, lastAt = 2_000L),
        )
        val ranked = DirectShareShortcuts.rankFriendTargets(friends, blockedIds = setOf("u-blocked"))
        assertEquals(listOf("u-unread", "u-recent", "u-old"), ranked.map { it.id })
    }

    @Test
    fun mainActivityRejectsUntrustedInternalPushIntentsAndDeepLinkVoiceJoinsMuted() {
        val main = findMainDir()
        val mainAct = File(main, "java/gg/rooftop/Rooftop/MainActivity.kt").readText()
        assertTrue(
            "MainActivity must gate PushService.OPEN and EXTRA_UNSENT on PushService.isTrustedInternalIntent",
            mainAct.contains("PushService.isTrustedInternalIntent("),
        )
        val debugBlock = mainAct.substringAfter("if (BuildConfig.DEBUG) {").substringBefore("val trustedInternal =")
        assertTrue(
            "rooftop_debug_open must remain strictly gated inside BuildConfig.DEBUG",
            debugBlock.contains("\"rooftop_debug_open\"") && !mainAct.substringAfter("val trustedInternal =").contains("\"rooftop_debug_open\""),
        )
        val pushSrc = File(main, "java/gg/rooftop/Rooftop/PushService.java").readText()
        assertTrue(
            "PushService must authenticate internal notification intents with EXTRA_INTERNAL_TOKEN",
            pushSrc.contains("EXTRA_INTERNAL_TOKEN") && pushSrc.contains("isTrustedInternalIntent"),
        )
        val vm = File(main, "java/gg/rooftop/Rooftop/ui/RooftopViewModel.kt").readText()
        val deepLink = vm.substringAfter("fun handleDeepLink(").substringBefore("\n    fun ")
        assertTrue(
            "External rooftop://join-voice deep links must not silently join voice without trusted internal intent",
            deepLink.contains("if (allowDirectVoiceJoin)") && deepLink.contains("selectSpace(slug, openChannelId = chId)"),
        )
    }

    @Test
    fun nothingThatWaitedForAnAccountOpensForTheNextOne() {
        val main = findMainDir()
        val vm = File(main, "java/gg/rooftop/Rooftop/ui/RooftopViewModel.kt").readText()
        assertTrue(vm.substringAfter("private fun resetToSignedOutState() {").substringBefore("\n    }\n").contains("forgetWaiting("))
        val forget = vm.substringAfter("private fun forgetWaiting(").substringBefore("\n    }\n")
        for (what in listOf("waitingLink.signedOut(named)", "pendingIncomingShare = null", "pendingPushOpenKey = null", "roomAsked = null")) assertTrue(what, forget.contains(what))
        val sounds = File(main, "java/gg/rooftop/Rooftop/ui/Soundbox.kt").readText().substringAfter("fun forget() {").substringBefore("\n    }\n")
        assertTrue(sounds.contains("prefs.entranceSound = null") && sounds.contains("prefs.soundFavorites = emptyList()"))
    }

    @Test
    fun anIntentAlreadyFollowedDoesNothingAndTheWidgetEntersCut() {
        val main = findMainDir()
        val activity = File(main, "java/gg/rooftop/Rooftop/MainActivity.kt").readText().substringAfter("private fun handleIncomingIntent(")
        assertTrue(activity.substringBefore("PushService.isTrustedInternalIntent(").contains("if (!isNew) return"))
        val vm = File(main, "java/gg/rooftop/Rooftop/ui/RooftopViewModel.kt").readText()
        assertTrue(vm.contains("fun enterVoiceAsked(asked: VoiceAsked) = joinVoiceBySlugAndChannel(asked.slug, asked.room, cutBy = CutBy.HAND)"))
        assertFalse(vm.substringAfter("private fun openFromPush(").substringBefore("\n    }\n").contains("joinVoice"))
    }
}
