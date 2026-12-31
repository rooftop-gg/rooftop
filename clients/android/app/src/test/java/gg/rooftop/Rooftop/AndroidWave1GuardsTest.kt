package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.ui.i18n.APP_LANGUAGES
import gg.rooftop.Rooftop.ui.i18n.stringsFor
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class AndroidWave1GuardsTest {

    private fun findMainDir(): File {
        val candidates = listOf(File("src/main"), File("app/src/main"), File("clients/android/app/src/main"))
        return candidates.firstOrNull { it.isDirectory }
            ?: throw AssertionError("Could not locate android/app/src/main")
    }

    @Test
    fun allSelectableLanguagesRenderDistinctNativeStrings() {
        val en = stringsFor("en")
        assertEquals(11, APP_LANGUAGES.size)
        for (choice in APP_LANGUAGES) {
            val s = stringsFor(choice.code)
            if (choice.code != "en") {
                assertNotEquals(
                    "Language ${choice.code} must not silently fall back to English",
                    en.signInTitle,
                    s.signInTitle,
                )
                assertNotEquals(
                    "Language ${choice.code} deleteAccount must be translated",
                    en.deleteAccount,
                    s.deleteAccount,
                )
            }
        }
        assertNotEquals("pt-BR and pt-PT must have distinct European/Brazilian copy", stringsFor("pt").deleteAccount, stringsFor("pt-PT").deleteAccount)
        assertNotEquals("es and es-419 must have distinct Spain/LatAm copy", stringsFor("es").addFriend, stringsFor("es-419").addFriend)
    }

    @Test
    fun voiceWidgetSerializationRoundTripsCleanlyAndHandlesEmpty() {
        assertTrue(RooftopVoiceWidgetProvider.deserializeRooms(null).isEmpty())
        assertTrue(RooftopVoiceWidgetProvider.deserializeRooms("").isEmpty())
        assertTrue(RooftopVoiceWidgetProvider.deserializeRooms("[]").isEmpty())

        val rooms = listOf(
            RooftopVoiceWidgetProvider.WidgetVoiceRoom("hub", "Rooftop Hub", "v1", "Lounge", 3, "Ayk, Mat, Ludus"),
            RooftopVoiceWidgetProvider.WidgetVoiceRoom("raid", "Raid Guild", "v2", "Boss", 2, "Heri, Solix"),
        )
        val raw = RooftopVoiceWidgetProvider.serializeRooms(rooms)
        val decoded = RooftopVoiceWidgetProvider.deserializeRooms(raw)
        assertEquals(rooms, decoded)
    }

    @Test
    fun pushThreadTagCollapsesPerRoomMentions() {
        assertEquals("tag:ch1:https://hub.rooftop.gg", PushService.threadTagFor("tag:ch1:9921:https://hub.rooftop.gg"))
        assertEquals("dm:abc", PushService.threadTagFor("dm:abc"))
        assertEquals("call:abc", PushService.threadTagFor("call:abc"))
    }

    /** Reading a message on the computer must not silence the phone that rings for a call of the same person. */
    @Test
    fun aMessageReadElsewhereLeavesTheCallRinging() {
        assertEquals(listOf("dm:abc"), PushService.tagsWhenRead("abc"))
        assertEquals(listOf("dm:g:abc"), PushService.tagsWhenRead("g:abc"))
        assertEquals(listOf("dm:abc", "call:abc", "friend:abc"), PushService.tagsWhenOpened("dm:abc"))
        assertEquals(listOf("call:abc"), PushService.tagsWhenOpened("call:abc"))
        assertEquals(listOf("tag:ch1:https://hub.rooftop.gg"), PushService.tagsWhenOpened("tag:ch1:9921:https://hub.rooftop.gg"))
        val vm = File(findMainDir(), "java/gg/rooftop/Rooftop/ui/RooftopViewModel.kt").readText()
        val read = vm.substringAfter("is HomeEvent.Read -> {").substringBefore("is HomeEvent.")
        assertTrue(read.contains("PushService.cancelRead("))
        assertFalse(read.contains("cancelForKey("))
        val unring = vm.substringAfter("is HomeEvent.Unring -> {").substringBefore("is HomeEvent.")
        assertTrue("The call is over or taken elsewhere: it stops ringing here", unring.contains("cancelForKey(getApplication(), \"call:"))
    }

    /** Deleted, the account leaves no name of a friend in the system's share sheet, as when signing out. */
    @Test
    fun aDeletedAccountLeavesNoShareShortcut() {
        val vm = File(findMainDir(), "java/gg/rooftop/Rooftop/ui/RooftopViewModel.kt").readText()
        for (way in listOf("fun signOut() {", "fun deleteAccount(")) {
            assertTrue(way, vm.substringAfter(way).substringBefore("\n    }\n").contains("DirectShareShortcuts.clearAll("))
        }
    }

    /** The server only takes a report about a person: the id of a group is refused, and nobody would see it. */
    @Test
    fun aMessageOfAGroupIsReportedByItsAuthor() {
        val chat = File(findMainDir(), "java/gg/rooftop/Rooftop/ui/screens/ChatScreens.kt").readText()
        assertTrue(chat.contains("viewModel.reportDmMessage(msg.authorId, msg.id, why, detail)"))
    }

    @Test
    fun leavingAnAccountWipesItsStatesOnceTheEnginesAreClosed() {
        val vm = File(findMainDir(), "java/gg/rooftop/Rooftop/ui/RooftopViewModel.kt").readText()
        for (way in listOf("fun signOut() {", "fun deleteAccount(")) {
            val leaving = vm.substringAfter(way).substringBefore("\n    }\n")
            assertTrue("$way after the engines are closed", leaving.indexOf("forgetE2eeStates(") > leaving.indexOf("placeE2ee?.close()"))
            val forgets = leaving.indexOf("forgetE2eeStates(")
            assertTrue("$way after the last connection", forgets > leaving.indexOf("homeSocket.disconnect()"))
            assertTrue("$way before one may sign in again", forgets < leaving.indexOf("resetToSignedOutState()"))
            assertTrue("$way opens no engine meanwhile", leaving.indexOf("leavingAccount = true") in 0 until leaving.indexOf("homeE2ee?.close()"))
            assertFalse("$way keeps the key until the states are gone", leaving.contains("clearE2eeStorageKey("))
        }
        for (way in listOf("private fun initHomeE2ee(", "private fun initPlaceE2ee(")) {
            assertTrue(way, vm.substringAfter(way).substringBefore("E2eeEngineHandle(").contains("|| leavingAccount) return"))
        }
    }

    /** How many phones it happens to, and nothing about them. */
    @Test
    fun aStateSetAsideIsSaidWithoutAnyData() {
        val vm = File(findMainDir(), "java/gg/rooftop/Rooftop/ui/RooftopViewModel.kt").readText()
        assertTrue(vm.contains("""fun unsealedStateSetAside() = AndroidErrorReporter.report("android_e2ee", "unsealed_state_set_aside")"""))
        val opened = vm.split("E2eeEngineHandle(\n").drop(1).map { it.substringBefore("\n                    )").substringBefore("\n            )") }
        assertEquals(3, opened.size)
        for (one in opened) assertTrue(one, one.contains("onSetAside = ::unsealedStateSetAside") && one.contains("account = "))
    }

    @Test
    fun theSameNotificationLineIsCountedNotRepeated() {
        assertEquals("sent you a message", PushService.countedLine("sent you a message", 1))
        assertEquals("sent you a message (8)", PushService.countedLine("sent you a message", 8))
    }

    /** A phone with 16 KB memory pages cannot load a library whose LOAD segments are aligned on less. */
    @Test
    fun ourNativeLibrariesLoadOnPhonesWith16KbPages() {
        val libs = File(findMainDir(), "jniLibs").walkTopDown().filter { it.extension == "so" }.toList()
        assertEquals(2, libs.size)
        for (lib in libs) {
            val elf = java.nio.ByteBuffer.wrap(lib.readBytes()).order(java.nio.ByteOrder.LITTLE_ENDIAN)
            val table = elf.getLong(32).toInt()
            val size = elf.getShort(54).toInt()
            val loads = (0 until elf.getShort(56).toInt()).map { table + it * size }.filter { elf.getInt(it) == 1 }
            assertTrue("${lib.path} has no LOAD segment", loads.isNotEmpty())
            for (at in loads) {
                val align = elf.getLong(at + 48)
                assertTrue("${lib.path}: segment aligned on $align, 16384 needed", align >= 16384L && align % 16384L == 0L)
            }
        }
        // build.gradle abiFilters must match the exact jniLibs ABI directories so Play never serves
        // an unsupported 32-bit split missing librooftop_crypto.so.
        val jniAbis = libs.mapNotNull { it.absoluteFile.parentFile?.name }.toSet()
        val gradle = File(requireNotNull(findMainDir().absoluteFile.parentFile?.parentFile), "build.gradle").readText()
        val filterBlock = Regex("""abiFilters\s+([^\n]+)""").find(gradle)?.groupValues?.get(1).orEmpty()
        val configuredAbis = Regex(""""([^"]+)"""").findAll(filterBlock).map { it.groupValues[1] }.toSet()
        assertEquals("build.gradle abiFilters must match shipped jniLibs ABIs", jniAbis, configuredAbis)
    }

    @Test
    fun storeCompliancePushSotaPipAndWidgetInvariantsLocked() {
        val main = findMainDir()
        val manifest = File(main, "AndroidManifest.xml").readText()
        assertTrue("MainActivity must enable PiP", manifest.contains("android:supportsPictureInPicture=\"true\""))
        assertTrue("Manifest must register PushQuickActionReceiver", manifest.contains("PushQuickActionReceiver"))
        assertTrue("Manifest must register RooftopVoiceWidgetProvider", manifest.contains("RooftopVoiceWidgetProvider"))

        val pushService = File(main, "java/gg/rooftop/Rooftop/PushService.java").readText()
        assertTrue("Incoming calls must use CallStyle.forIncomingCall", pushService.contains("CallStyle.forIncomingCall"))
        assertTrue("DM notifications must support inline RemoteInput", pushService.contains("RemoteInput"))
        assertTrue("Message threads must stack existing MessagingStyle", pushService.contains("extractMessagingStyleFromNotification"))
        assertTrue("Notifications must post GroupSummary", pushService.contains("setGroupSummary(true)"))
        assertTrue("Notifications must publish Conversation shortcuts", pushService.contains("ShortcutManagerCompat"))

        val callService = File(main, "java/gg/rooftop/Rooftop/CallService.java").readText()
        assertTrue("CallService must use CallStyle.forOngoingCall", callService.contains("CallStyle.forOngoingCall"))
        assertTrue("CallService must provide Mute quick action", callService.contains("TOGGLE_MUTE"))
        assertTrue("CallService must provide Speaker quick action", callService.contains("TOGGLE_SPEAKER"))

        val voiceScreen = File(main, "java/gg/rooftop/Rooftop/ui/screens/VoiceRoomScreen.kt").readText()
        assertTrue("LiveKitVideoSurface must remember TextureViewRenderer", voiceScreen.contains("remember { mutableStateOf<TextureViewRenderer?>(null) }"))
        assertTrue("VoiceRoomScreen must support clean PiP layout", voiceScreen.contains("ui.isInPipMode"))
        assertFalse("LiveKitVideoSurface must not use unremembered local rendererRef", voiceScreen.contains("var rendererRef: TextureViewRenderer? = null"))

        val profileScreen = File(main, "java/gg/rooftop/Rooftop/ui/screens/ProfileScreen.kt").readText()
        assertTrue("ProfileScreen must lead to the account page", profileScreen.contains("onClick = onOpenAccount"))
        assertTrue("ProfileScreen must lead to the look and language page", profileScreen.contains("onClick = onOpenLook"))
        val lookScreen = File(main, "java/gg/rooftop/Rooftop/ui/screens/LookScreen.kt").readText()
        val app = File(main, "java/gg/rooftop/Rooftop/ui/RooftopApp.kt").readText()
        assertTrue("A conversation opened from its notification must not stay behind a page of the profile", Regex("""LaunchedEffect\(ui\.openDmId, ui\.openChannelId\) \{\s+if \(ui\.openDmId != null \|\| ui\.openChannelId != null\) subScreen = ProfileSubScreen\.NONE""").containsMatchIn(app))
        assertTrue("LookScreen must expose System theme", lookScreen.contains("onSetPalette(\"system\")"))

        val accountScreen = File(main, "java/gg/rooftop/Rooftop/ui/screens/AccountScreen.kt").readText()
        assertTrue("AccountScreen must expose Delete Account", accountScreen.contains("onDeleteAccount"))
        assertTrue("AccountScreen must expose Blocked Users", accountScreen.contains("ui.blockedUsers"))
        assertTrue("AccountScreen must ask before signing out", accountScreen.contains("askSignOut = true"))

        val chatScreens = File(main, "java/gg/rooftop/Rooftop/ui/screens/ChatScreens.kt").readText()
        assertTrue("ChatScreens must expose Report dialog", chatScreens.contains("strings.reportTitle"))
        assertTrue("ChatScreens must expose Block user action", chatScreens.contains("strings.blockUser"))

        val vm = File(main, "java/gg/rooftop/Rooftop/ui/RooftopViewModel.kt").readText()
        assertTrue("signOut must unregister push device", vm.contains("unregisterPushDevice"))
        assertTrue("uploadAvatar must strip EXIF metadata", vm.contains("stripImageMetadataBytes"))
        assertTrue("cross-server voice must connect voicePlaceSocket", vm.contains("voicePlaceSocket.connect("))
        assertTrue("bootstrap must support offline mode", vm.contains("AuthStep.OFFLINE"))
        assertNotNull(vm)

        val feedbackCapture = File(main, "java/gg/rooftop/Rooftop/ui/screens/FeedbackCapture.kt").readText()
        assertTrue("Feedback must capture via PixelCopy", feedbackCapture.contains("PixelCopy.request"))
        assertTrue("Feedback shot cache must be bounded", feedbackCapture.contains("pruneFeedbackShotCache"))

        val extras = File(main, "java/gg/rooftop/Rooftop/ui/screens/FeedbackSheet.kt").readText()
        assertTrue("FeedbackSheet must support up to 6 shots", extras.contains("maxItems = 6"))
        assertTrue("FeedbackSheet must support video clip attachment", extras.contains("PickVisualMedia.VideoOnly"))
        assertTrue("FeedbackSheet must toggle diagnostics", extras.contains("includeDiagnostics"))
        assertTrue("FeedbackSheet must wire native voice dictation", extras.contains("FeedbackDictationController"))

        assertTrue("Manifest must register Android Direct Share shortcuts metadata", manifest.contains("android.app.shortcuts"))
        assertTrue("Manifest must accept any shared MIME type", manifest.contains("android:mimeType=\"*/*\""))
        assertFalse("Manifest must NOT declare creepy DETECT_SCREEN_CAPTURE permission", manifest.contains("DETECT_SCREEN_CAPTURE"))
        val mainActivity = File(main, "java/gg/rooftop/Rooftop/MainActivity.kt").readText()
        assertFalse("MainActivity must NOT register ScreenCaptureCallback", mainActivity.contains("registerScreenCaptureCallback"))
        assertTrue("MainActivity must sync per-app night mode for keyboard theme parity", mainActivity.contains("setApplicationNightMode"))
        val shortcutsXml = File(main, "res/xml/shortcuts.xml").readText()
        assertTrue("shortcuts.xml must declare share-target", shortcutsXml.contains("share-target"))
        assertTrue("shortcuts.xml must declare SHARE_TARGET category", shortcutsXml.contains("gg.rooftop.Rooftop.category.SHARE_TARGET"))
        assertTrue("ChatScreens must expose outbound Share action", chatScreens.contains("strings.shareExternal"))
        assertTrue("ChatScreens must group consecutive messages", chatScreens.contains("shouldGroupWithPrevious"))
        assertFalse("RooftopViewModel must preserve canonical server space order instead of re-sorting by maxOf(talked, added)", vm.contains("sortedByDescending { maxOf(it.talked, it.added) }"))
        assertFalse("RooftopViewModel must preserve canonical server space order on Spaces update", vm.contains("sortedByDescending { s -> maxOf(s.talked, s.added) }"))
        assertTrue("PushService must set unique Intent action per notification tag", pushService.contains("gg.rooftop.Rooftop.OPEN_"))
        assertTrue("PushService must route room/at pushes to mentions channel", pushService.contains("key.startsWith(\"room:\")"))
    }

    @Test
    fun pushRouteParserHandlesEveryServerNotificationFormatIncludingHttpsColons() {
        assertEquals(
            gg.rooftop.Rooftop.core.net.PushRoute.Room("c-general", "https://squad.rooftop.gg"),
            gg.rooftop.Rooftop.core.net.PushRouteParser.parse("room:c-general:https://squad.rooftop.gg"),
        )
        assertEquals(
            gg.rooftop.Rooftop.core.net.PushRoute.Room("c-dev", "https://squad.rooftop.gg:8443", 42L),
            gg.rooftop.Rooftop.core.net.PushRouteParser.parse("tag:c-dev:42:https://squad.rooftop.gg:8443"),
        )
        assertEquals(
            gg.rooftop.Rooftop.core.net.PushRoute.Room("c-dev", "https://squad.rooftop.gg", null),
            gg.rooftop.Rooftop.core.net.PushRouteParser.parse("tag:c-dev:https://squad.rooftop.gg"),
        )
        assertEquals(
            gg.rooftop.Rooftop.core.net.PushRoute.Room("c-news", "https://hub.rooftop.gg"),
            gg.rooftop.Rooftop.core.net.PushRouteParser.parse("msg:c-news:https://hub.rooftop.gg"),
        )
        assertEquals(
            gg.rooftop.Rooftop.core.net.PushRoute.Dm("g:squad-1"),
            gg.rooftop.Rooftop.core.net.PushRouteParser.parse("dm:g:squad-1"),
        )
        assertEquals(
            gg.rooftop.Rooftop.core.net.PushRoute.Call("user-7", autoAnswer = false),
            gg.rooftop.Rooftop.core.net.PushRouteParser.parse("call:user-7"),
        )
        assertEquals(
            gg.rooftop.Rooftop.core.net.PushRoute.Call("user-7", autoAnswer = true),
            gg.rooftop.Rooftop.core.net.PushRouteParser.parse("call_answer:user-7"),
        )
        assertEquals(
            gg.rooftop.Rooftop.core.net.PushRoute.FriendRequests,
            gg.rooftop.Rooftop.core.net.PushRouteParser.parse("ask:u-new"),
        )
        assertEquals(
            gg.rooftop.Rooftop.core.net.PushRoute.Dm("u-pal"),
            gg.rooftop.Rooftop.core.net.PushRouteParser.parse("friend:u-pal"),
        )
        assertEquals(
            gg.rooftop.Rooftop.core.net.PushRoute.FriendVoice("https://hub.rooftop.gg", "v-lobby"),
            gg.rooftop.Rooftop.core.net.PushRouteParser.parse("friendvoice:Maya|https://hub.rooftop.gg|v-lobby"),
        )
        assertEquals(
            gg.rooftop.Rooftop.core.net.PushRoute.Room("c-chat", null),
            gg.rooftop.Rooftop.core.net.PushRouteParser.parse("at:c-chat"),
        )
        assertEquals(
            gg.rooftop.Rooftop.core.net.PushRoute.MessagesHome,
            gg.rooftop.Rooftop.core.net.PushRouteParser.parse("test"),
        )
        assertEquals(
            "squad",
            gg.rooftop.Rooftop.core.net.PushRouteParser.resolveSlug(
                rawBase = "https://squad.rooftop.gg/",
                spaces = emptyList(),
                frontUrl = "https://new.rooftop.gg",
                fallbackSlug = "hub",
            ),
        )
        val den = gg.rooftop.Rooftop.core.model.SpaceEntry(slug = "den", name = "Den")
        fun from(base: String?, kept: List<gg.rooftop.Rooftop.core.model.SavedCustomServer> = emptyList()) =
            gg.rooftop.Rooftop.core.net.PushRouteParser.resolveSlug(base, listOf(den), "https://new.rooftop.gg", "pub", kept)
        assertEquals("den", from("https://den.rooftop.gg"))
        assertEquals("pub", from(null))
        assertEquals("Another site is never a server of Rooftop", null, from("https://den.autre.com"))
        assertEquals(null, from("https://den.rooftop.gg.autre.com"))
        val own = gg.rooftop.Rooftop.core.model.SavedCustomServer(url = "https://den.autre.com", name = "Den")
        assertEquals(own.slug, from("https://den.autre.com/", listOf(own)))
    }

    @Test
    fun consecutiveMessagesGroupUnderFiveMinutesMatchingIosAndDesktop() {
        fun msg(id: Long, author: String, name: String, at: Long, system: Boolean = false, hasReply: Boolean = false) =
            gg.rooftop.Rooftop.ui.screens.DisplayMessage(
                id = id,
                authorId = author,
                authorName = name,
                authorAvatar = null,
                authorColor = null,
                text = "hi $id",
                at = at,
                edited = false,
                isMine = false,
                reply = if (hasReply) gg.rooftop.Rooftop.core.model.ReplyRef(1L, "u1", "Ayk", "prev") else null,
                files = emptyList(),
                reactions = emptyList(),
                embeds = emptyList(),
                isSystem = system,
                translationKey = "k:$id",
            )

        val base = 1_700_000_000_000L
        val m1 = msg(1, "u1", "Ayk", base)
        val m2 = msg(2, "u1", "Ayk", base + 60_000L)
        val m3Late = msg(3, "u1", "Ayk", base + 301_000L)
        val m4Other = msg(4, "u2", "Castella", base + 10_000L)
        val m5Reply = msg(5, "u1", "Ayk", base + 10_000L, hasReply = true)
        val m6System = msg(6, "u1", "Ayk", base + 10_000L, system = true)
        val m7Persona = msg(7, "u1", "WebhookBot", base + 10_000L)

        assertFalse(gg.rooftop.Rooftop.ui.screens.shouldGroupWithPrevious(null, m1))
        assertTrue(gg.rooftop.Rooftop.ui.screens.shouldGroupWithPrevious(m1, m2))
        assertFalse(gg.rooftop.Rooftop.ui.screens.shouldGroupWithPrevious(m1, m3Late))
        assertFalse(gg.rooftop.Rooftop.ui.screens.shouldGroupWithPrevious(m1, m4Other))
        assertFalse(gg.rooftop.Rooftop.ui.screens.shouldGroupWithPrevious(m1, m5Reply))
        assertFalse(gg.rooftop.Rooftop.ui.screens.shouldGroupWithPrevious(m1, m6System))
        assertFalse(gg.rooftop.Rooftop.ui.screens.shouldGroupWithPrevious(m1, m7Persona))
    }

    @Test
    fun recentConversationsOrderMatchesDesktopRecencyAcrossFriendsAndGroups() {
        val alice = gg.rooftop.Rooftop.core.model.Person(id = "u-alice", name = "Alice", online = true, unread = 0, lastAt = 1_000L)
        val bob = gg.rooftop.Rooftop.core.model.Person(id = "u-bob", name = "Bob", online = false, unread = 0, lastAt = 5_000L)
        val zoeUnread = gg.rooftop.Rooftop.core.model.Person(id = "u-zoe", name = "Zoe", online = false, unread = 2, lastAt = 500L)
        val hidden = gg.rooftop.Rooftop.core.model.Person(id = "u-hidden", name = "Hidden", online = true, unread = 0, lastAt = 9_000L)
        val squad = gg.rooftop.Rooftop.core.model.Group(id = "g:squad", name = "Squad", unread = 0, lastAt = 3_000L)

        val ordered = gg.rooftop.Rooftop.ui.screens.orderRecentConversations(
            friends = listOf(alice, bob, zoeUnread, hidden),
            groups = listOf(squad),
            dmLastNoteAt = mapOf("u-alice" to 6_000L), // local newer note overrides older server timestamp
            activeCallIds = emptySet(),
            meAccountId = "u-me",
            pinnedIds = setOf("g:squad"),
            hiddenIds = setOf("u-hidden"),
        )
        // Pinned first (Squad), then strictly descending lastAt (Alice 6000 > offline Bob 5000 > older unread Zoe 500); hidden excluded.
        assertEquals(listOf("g:squad", "u-alice", "u-bob", "u-zoe"), ordered.map { it.key })

        // E2EE preview disk stripping never writes decrypted plaintext to disk.
        val e2eePrev = gg.rooftop.Rooftop.core.model.LastNotePreview(
            id = 42L,
            from = "u-alice",
            fromName = "Alice",
            text = "secret",
            at = 10_000L,
            kind = "text",
            e2ee = kotlinx.serialization.json.buildJsonObject { put("v", kotlinx.serialization.json.JsonPrimitive(1)) },
        )
        val stripped = e2eePrev.stripE2eePlaintextForDisk()
        assertEquals("", stripped.text)
        assertEquals("e2ee", stripped.kind)
        assertNotNull(stripped.e2ee)

        // Smart compact timestamps (today -> HH:mm, yesterday -> Hier/Yesterday, 3d -> weekday, 0 -> empty).
        val cal = java.util.Calendar.getInstance(java.util.Locale.FRENCH).apply {
            set(2026, java.util.Calendar.DECEMBER, 26, 14, 30, 0)
            set(java.util.Calendar.MILLISECOND, 0)
        }
        val nowMs = cal.timeInMillis
        assertEquals("", gg.rooftop.Rooftop.ui.screens.formatConversationTime(0L, nowMs, java.util.Locale.FRENCH))
        assertEquals("14:30", gg.rooftop.Rooftop.ui.screens.formatConversationTime(nowMs, nowMs, java.util.Locale.FRENCH))
        assertEquals("Hier", gg.rooftop.Rooftop.ui.screens.formatConversationTime(nowMs - 86_400_000L, nowMs, java.util.Locale.FRENCH))
        assertEquals("Yesterday", gg.rooftop.Rooftop.ui.screens.formatConversationTime(nowMs - 86_400_000L, nowMs, java.util.Locale.US))
        assertTrue(gg.rooftop.Rooftop.ui.screens.formatConversationTime(nowMs - 3 * 86_400_000L, nowMs, java.util.Locale.FRENCH).isNotBlank())

        // All 11 shipped languages have translated MessagesStrings (zero English fallback on non-EN locales).
        val nonEn = listOf("fr", "es", "es-419", "pt", "pt-PT", "de", "ja", "zh-CN", "zh-TW", "ar")
        val en = gg.rooftop.Rooftop.ui.i18n.messagesStringsFor("en")
        for (code in nonEn) {
            val s = gg.rooftop.Rooftop.ui.i18n.messagesStringsFor(code)
            assertTrue("Missing draftPrefix for $code", s.draftPrefix != en.draftPrefix)
            assertTrue("Missing encryptedMessage for $code", s.encryptedMessage != en.encryptedMessage)
            assertTrue("Missing yesterday for $code", s.yesterday != en.yesterday)
            assertTrue("Missing pickTwoFriends for $code", s.pickTwoFriends != en.pickTwoFriends)
        }
    }

    @Test
    fun directShareShortcutIdsRoundTripCleanly() {
        val dm = DirectShareShortcuts.parseShortcutId(DirectShareShortcuts.shortcutIdForDm("usr_42"))
        assertEquals(DirectShareShortcuts.Target.Dm("usr_42"), dm)

        val ch = DirectShareShortcuts.parseShortcutId(DirectShareShortcuts.shortcutIdForChannel("hub", "general"))
        assertEquals(DirectShareShortcuts.Target.Channel("hub", "general"), ch)

        assertNull(DirectShareShortcuts.parseShortcutId(null))
        assertNull(DirectShareShortcuts.parseShortcutId("unknown:123"))
        assertNull(DirectShareShortcuts.parseShortcutId("share_ch:missing_colon"))
    }

    @Test
    fun feedbackShotCachePrunesOldFilesToBound() {
        val dir = java.nio.file.Files.createTempDirectory("rooftop-fb-cache-test").toFile()
        try {
            for (i in 1..15) {
                val f = File(dir, "shot-$i.jpg")
                f.writeText("jpg-$i")
                f.setLastModified(1_000_000L + i * 1000L)
            }
            gg.rooftop.Rooftop.ui.screens.pruneFeedbackShotCache(dir, 9)
            val remaining = dir.listFiles()?.map { it.name }?.sorted().orEmpty()
            assertEquals(9, remaining.size)
            assertTrue("Must retain newest shot", remaining.contains("shot-15.jpg"))
            assertFalse("Must evict oldest shot", remaining.contains("shot-1.jpg"))
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test
    fun tabBarUserAvatarResolvesPresenceDotsAndFallbackPresetDeterministically() {
        assertEquals(
            gg.rooftop.Rooftop.ui.components.TabBarPresenceDotKind.ONLINE,
            gg.rooftop.Rooftop.ui.components.tabBarPresenceDotKind(gg.rooftop.Rooftop.core.model.PresenceStatus.ONLINE),
        )
        assertEquals(
            gg.rooftop.Rooftop.ui.components.TabBarPresenceDotKind.AWAY,
            gg.rooftop.Rooftop.ui.components.tabBarPresenceDotKind(gg.rooftop.Rooftop.core.model.PresenceStatus.AWAY),
        )
        assertEquals(
            gg.rooftop.Rooftop.ui.components.TabBarPresenceDotKind.BUSY,
            gg.rooftop.Rooftop.ui.components.tabBarPresenceDotKind(gg.rooftop.Rooftop.core.model.PresenceStatus.BUSY),
        )
        assertEquals(
            gg.rooftop.Rooftop.ui.components.TabBarPresenceDotKind.INVISIBLE,
            gg.rooftop.Rooftop.ui.components.tabBarPresenceDotKind(gg.rooftop.Rooftop.core.model.PresenceStatus.INVISIBLE),
        )

        val (customPrimary, customFallback) = gg.rooftop.Rooftop.ui.components.resolveTabBarAvatarUris(
            name = "Ayk",
            avatarUrl = "https://rooftop.gg/home/files/abc123",
        )
        assertEquals("https://rooftop.gg/home/files/abc123", customPrimary)
        assertTrue(
            "Fallback must be bundled illustrated preset (got $customFallback)",
            customFallback.startsWith("file:///android_asset/rooftop/avatars/") && customFallback.endsWith(".webp"),
        )

        val (defaultPrimary, defaultFallback) = gg.rooftop.Rooftop.ui.components.resolveTabBarAvatarUris(
            name = "Ayk",
            avatarUrl = null,
        )
        assertEquals(defaultFallback, defaultPrimary)
        assertEquals(customFallback, defaultFallback)
    }

    @Test
    fun reconcileSpacesWithActiveReadsAndSpaceActivityPreventStuckBadges() {
        val spaces = listOf(
            gg.rooftop.Rooftop.core.model.SpaceEntry(slug = "squad", name = "Squad", unread = 9, mentions = 2),
            gg.rooftop.Rooftop.core.model.SpaceEntry(slug = "hub", name = "Rooftop", unread = 0, mentions = 0),
        )
        val prefs = gg.rooftop.Rooftop.ui.activeRoomNotifyPrefs(
            listOf(
                gg.rooftop.Rooftop.core.model.RoomPref(room = "ch-muted", notify = "muted"),
                gg.rooftop.Rooftop.core.model.RoomPref(room = "ch-mentions", notify = "mentions"),
                gg.rooftop.Rooftop.core.model.RoomPref(room = "ch-expired", notify = "muted", until = 100L),
            ),
            nowMs = 1_000L,
        )
        assertEquals("muted", prefs["ch-muted"])
        assertEquals("mentions", prefs["ch-mentions"])
        assertNull("Expired mute timer must not stay muted", prefs["ch-expired"])

        // When Squad's channels are read except a muted one, active space unread drops to 0.
        val activeRead = gg.rooftop.Rooftop.ui.ActiveSpaceState(
            slug = "squad",
            baseUrl = "https://squad.rooftop.gg",
            connected = true,
            reads = mapOf(
                "ch-rooftop" to gg.rooftop.Rooftop.core.model.ChannelRead("ch-rooftop", upTo = 42, unread = 0, tagged = 0),
                "ch-deploys" to gg.rooftop.Rooftop.core.model.ChannelRead("ch-deploys", upTo = 88, unread = 0, tagged = 0),
                "ch-muted" to gg.rooftop.Rooftop.core.model.ChannelRead("ch-muted", upTo = 10, unread = 5, tagged = 1),
            ),
        )
        val afterClear = gg.rooftop.Rooftop.ui.reconcileSpacesWithActiveReads(spaces, activeRead, prefs)
        assertEquals(0, afterClear.first { it.slug == "squad" }.unread)
        assertEquals(0, afterClear.first { it.slug == "squad" }.mentions)

        // Mentions-only room with unread > 0 latches unread to 1 (matching server spaceSyncUnread).
        val activeMentions = activeRead.copy(
            reads = activeRead.reads + ("ch-mentions" to gg.rooftop.Rooftop.core.model.ChannelRead("ch-mentions", upTo = 1, unread = 4, tagged = 1))
        )
        val afterMentions = gg.rooftop.Rooftop.ui.reconcileSpacesWithActiveReads(afterClear, activeMentions, prefs)
        assertEquals(1, afterMentions.first { it.slug == "squad" }.unread)
        assertEquals(1, afterMentions.first { it.slug == "squad" }.mentions)

        // HomeEvent.SpaceActivity updates inactive server live and ignores muted rooms.
        val afterHubActivity = gg.rooftop.Rooftop.ui.applySpaceActivity(
            afterClear,
            activeRead,
            gg.rooftop.Rooftop.core.net.HomeEvent.SpaceActivity(slug = "hub", roomId = "ch-lobby", unread = 3, mentions = 1),
            prefs,
        )
        assertEquals(3, afterHubActivity.first { it.slug == "hub" }.unread)
        assertEquals(1, afterHubActivity.first { it.slug == "hub" }.mentions)

        val afterMutedActivity = gg.rooftop.Rooftop.ui.applySpaceActivity(
            afterClear,
            activeRead,
            gg.rooftop.Rooftop.core.net.HomeEvent.SpaceActivity(slug = "hub", roomId = "ch-muted", unread = 7, mentions = 0),
            prefs,
        )
        assertEquals(0, afterMutedActivity.first { it.slug == "hub" }.unread)
    }

    @Test
    fun feedbackRequiresALabelledMenuChoiceAndSendStaysAboveKeyboard() {
        val mainDir = findMainDir()
        val screensDir = File(mainDir, "java/gg/rooftop/Rooftop/ui/screens")
        val serversSrc = File(screensDir, "ServersScreen.kt").readText()
        val messagesSrc = File(screensDir, "MessagesScreen.kt").readText()
        val homeSrc = File(screensDir, "HomeScreen.kt").readText()
        val feedbackSrc = File(screensDir, "FeedbackSheet.kt").readText()

        for (screen in listOf(serversSrc, messagesSrc, homeSrc)) {
            assertFalse(screen.contains("IconButton(onClick = onOpenFeedback)"))
            assertTrue(screen.contains("FeedbackMenu(strings, onOpenFeedback)"))
        }
        val menu = feedbackSrc.substringAfter("fun FeedbackMenu(").substringBefore("fun FeedbackSheet(")
        assertTrue(menu.contains("DropdownMenuItem("))
        assertTrue(menu.contains("Text(strings.feedback"))
        assertTrue(menu.substringAfter("DropdownMenuItem(").contains("onOpenFeedback()"))
        assertTrue(File(screensDir, "ProfileScreen.kt").readText().contains("onClick = onOpenFeedback"))

        // What scrolls ends before the buttons: they stay above the keyboard.
        val body = feedbackSrc.substringAfter("Sheet(strings.feedback").substringBefore("private fun chip(")
        assertTrue(body.startsWith(", strings.close, ::close, scrolls = false)"))
        assertTrue(body.contains("\n        }\n        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {\n            SheetButton(strings.cancel"))
        assertTrue(body.substringAfter("SheetButton(strings.cancel").contains("strings.sendFeedback"))
    }

    @Test
    fun feedbackAutoScreenshotAloneNeverEnablesSend() {
        // Untouched sheet with only an auto-captured screenshot blocks accidental empty or 1-char sends.
        assertFalse(gg.rooftop.Rooftop.ui.screens.canSubmitFeedback("", transcribing = false, hasManualShot = false, hasMarkedShot = false, hasVideo = false))
        assertFalse(gg.rooftop.Rooftop.ui.screens.canSubmitFeedback("1", transcribing = false, hasManualShot = false, hasMarkedShot = false, hasVideo = false))
        assertFalse(gg.rooftop.Rooftop.ui.screens.canSubmitFeedback("  ab  ", transcribing = false, hasManualShot = false, hasMarkedShot = false, hasVideo = false))

        // Real text (3+ Latin chars or 2+ CJK/Hangul chars), drawing on auto-shot, manual media, or video enables Send.
        assertTrue(gg.rooftop.Rooftop.ui.screens.canSubmitFeedback("bug", transcribing = false, hasManualShot = false, hasMarkedShot = false, hasVideo = false))
        assertTrue(gg.rooftop.Rooftop.ui.screens.canSubmitFeedback("バグ", transcribing = false, hasManualShot = false, hasMarkedShot = false, hasVideo = false))
        assertTrue(gg.rooftop.Rooftop.ui.screens.canSubmitFeedback("卡顿", transcribing = false, hasManualShot = false, hasMarkedShot = false, hasVideo = false))
        assertTrue(gg.rooftop.Rooftop.ui.screens.canSubmitFeedback("", transcribing = false, hasManualShot = true, hasMarkedShot = false, hasVideo = false))
        assertTrue(gg.rooftop.Rooftop.ui.screens.canSubmitFeedback("", transcribing = false, hasManualShot = false, hasMarkedShot = true, hasVideo = false))
        assertTrue(gg.rooftop.Rooftop.ui.screens.canSubmitFeedback("", transcribing = false, hasManualShot = false, hasMarkedShot = false, hasVideo = true))

        // Active transcription always blocks Send until dictation settles.
        assertFalse(gg.rooftop.Rooftop.ui.screens.canSubmitFeedback("real bug report", transcribing = true, hasManualShot = true, hasMarkedShot = true, hasVideo = true))
    }

    @Test
    fun incomingCallNotificationFallsBackWhenFullScreenIntentDeniedOnAndroid14Plus() {
        assertTrue("Pre-Android 14 may use CallStyle directly", PushService.shouldUseCallStyle(33, false))
        assertTrue("Android 14+ with FSI permission may use CallStyle", PushService.shouldUseCallStyle(34, true))
        assertFalse("Android 14+ without FSI must avoid CallStyle IllegalArgumentException", PushService.shouldUseCallStyle(34, false))
        assertFalse("Android 16 without FSI must avoid CallStyle IllegalArgumentException", PushService.shouldUseCallStyle(36, false))
    }
}
