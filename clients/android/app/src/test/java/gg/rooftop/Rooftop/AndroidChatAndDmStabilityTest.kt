package gg.rooftop.Rooftop

import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import gg.rooftop.Rooftop.core.model.FileRef
import gg.rooftop.Rooftop.core.model.UserProfile
import gg.rooftop.Rooftop.core.model.channelSearchQuery
import gg.rooftop.Rooftop.core.model.recentMentionsQuery
import gg.rooftop.Rooftop.core.text.MentionIndex
import gg.rooftop.Rooftop.core.text.findMentionSpans
import gg.rooftop.Rooftop.core.text.linePingsMe
import gg.rooftop.Rooftop.core.text.myMentionAliases
import gg.rooftop.Rooftop.ui.screens.ActiveMention
import gg.rooftop.Rooftop.ui.screens.SearchHitRow
import gg.rooftop.Rooftop.ui.screens.applyMentionCandidate
import gg.rooftop.Rooftop.ui.screens.applyMentionCandidateValue
import gg.rooftop.Rooftop.ui.screens.extractActiveMention
import gg.rooftop.Rooftop.ui.screens.formatTypingIndicator
import gg.rooftop.Rooftop.ui.screens.mergeLocalAndRemoteSearch
import gg.rooftop.Rooftop.ui.screens.rankMentionCandidates
import gg.rooftop.Rooftop.ui.screens.searchHitText
import gg.rooftop.Rooftop.ui.screens.swipeReplyThresholdsPx
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * What a conversation keeps to itself: composer state, pins, search,
 * who is writing, @mentions and the swipe that answers.
 */
class AndroidChatAndDmStabilityTest {

    private fun findMainDir(): File {
        val candidates = listOf(File("src/main"), File("app/src/main"), File("clients/android/app/src/main"))
        return candidates.firstOrNull { it.isDirectory }
            ?: throw AssertionError("Could not locate android/app/src/main")
    }

    @Test
    fun composerAndModalStatesAreKeyedByConversationToPreventCrossChatLeaks() {
        val chatSrc = File(findMainDir(), "java/gg/rooftop/Rooftop/ui/screens/ChatScreens.kt").readText()
        val body = chatSrc.substringAfter("private fun ChatScaffoldBody(").substringBefore("val mediaPicker =")
        for (stateVar in listOf("composerText", "replyingTo", "editingMsg", "actionTarget", "reportTarget", "showAttachMenu", "showGifPicker", "lastTypingSentMs")) {
            assertTrue(
                "$stateVar must be remembered with conversationKey to avoid leaking state across chats",
                body.contains("var $stateVar by remember(conversationKey)"),
            )
        }
    }

    @Test
    fun mentionsParserHandlesStartOfTextSpacesNewlinesBareAtAndIgnoresEmails() {
        assertEquals(ActiveMention(0, ""), extractActiveMention("@"))
        assertEquals(ActiveMention(0, "ay"), extractActiveMention("@ay"))
        assertEquals(ActiveMention(6, "ca"), extractActiveMention("salut @ca"))
        assertEquals(ActiveMention(6, "ja"), extractActiveMention("salut\n@ja"))
        assertEquals(ActiveMention(6, ""), extractActiveMention("salut\t@"))
        assertNull(extractActiveMention("contact@rooftop.gg"))
        assertNull(extractActiveMention("hello @ayk world"))
        assertNull(extractActiveMention("@@double"))
        assertNull(extractActiveMention(""))

        val ranked = rankMentionCandidates(
            query = "a",
            candidates = listOf("Maya", "Ayk", "ayk", "Castella", "Alex", " "),
            maxCount = 4,
        )
        // Prefix matches (Alex, Ayk) come before substring matches (Castella, Maya), deduplicated
        assertEquals(listOf("Alex", "Ayk", "Castella", "Maya"), ranked)

        val bare = rankMentionCandidates("", listOf("Zoe", "Ayk", "Bob"), maxCount = 2)
        assertEquals(listOf("Ayk", "Bob"), bare)

        val applied = applyMentionCandidate("coucou\n@ay", ActiveMention(7, "ay"), "Ayk")
        assertEquals("coucou\n@Ayk ", applied)

        // Cursor placement after inserting a mention:
        // selection must land strictly at the end of "@Pseudo " and clear IME composition.
        val bareField = TextFieldValue("@", selection = TextRange(1), composition = TextRange(0, 1))
        val bareMention = extractActiveMention(bareField.text, bareField.selection.end)!!
        val bareApplied = applyMentionCandidateValue(bareField, bareMention, "Ludus")
        assertEquals("@Ludus ", bareApplied.text)
        assertEquals(TextRange(7), bareApplied.selection)
        assertNull(bareApplied.composition)

        // Mid-sentence mention insertion places cursor right after "@Ludus " without double space.
        val midField = TextFieldValue("salut @lu tu viens ?", selection = TextRange(9), composition = TextRange(6, 9))
        val midMention = extractActiveMention(midField.text, midField.selection.end)!!
        assertEquals(ActiveMention(6, "lu", 9), midMention)
        val midApplied = applyMentionCandidateValue(midField, midMention, "Ludus")
        assertEquals("salut @Ludus tu viens ?", midApplied.text)
        assertEquals(TextRange(13), midApplied.selection)
        assertNull(midApplied.composition)
    }

    @Test
    fun profileTapsResolveOnlyUniquePeopleInThisConversation() {
        val people = listOf("François Lee" to "42", "Zoé" to "1", "Zoe" to "2", "everyone" to "3")
        val index = MentionIndex(knownNames = people.map { it.first }, profiles = people)
        val spans = index.findSpans("@francois Lee @Zoe @everyone @unknown")
        assertEquals(listOf("42", null, null, null), spans.map(index::profileId))
    }

    @Test
    fun notifyingMentionsAndRowPingsMatchDesktopAndSharedContract() {
        val known = listOf("Castella", "Jean", "Jean Pierre", "Ayk", "AykAuPaicCitron", "hereford", "Heri")
        val myAliases = listOf("Castella", "Heri")

        // Direct self-mention (accent-folded) + other member mention in one message
        val spans = findMentionSpans("Salut @Héri et @Ayk !", myAliases, known, allowBroad = true)
        assertEquals(2, spans.size)
        assertTrue(spans[0].pingsMe)
        assertEquals("Héri", spans[0].name)
        assertFalse(spans[1].pingsMe)
        assertEquals("Ayk", spans[1].name)

        // Multi-word member name wins over shorter prefix; prefix does not false-trigger inside longer handle
        val multi = findMentionSpans("ping @Jean Pierre et @AykAuPaicCitron et @hereford", listOf("Jean", "Ayk"), known, allowBroad = true)
        assertEquals(listOf("Jean Pierre", "AykAuPaicCitron", "hereford"), multi.map { it.name })
        assertTrue(multi.none { it.pingsMe })

        // Broad tags ping only when allowBroad is enabled; emails never match
        val broad = findMentionSpans("contact@rooftop.gg @here @tous", listOf("Castella"), known, allowBroad = true)
        assertEquals(listOf("here", "tous"), broad.map { it.name })
        assertTrue(broad.all { it.pingsMe && it.isBroad })
        val dmBroad = findMentionSpans("@here @everyone", listOf("Castella"), known, allowBroad = false)
        assertTrue(dmBroad.none { it.pingsMe })

        // Reply-to-me pings the row unless quiet or deleted
        assertTrue(linePingsMe("ok", replyAuthorId = "me-1", replyGone = false, quiet = false, meId = "me-1", myAliases = myAliases, knownNames = known, allowBroad = true))
        assertFalse(linePingsMe("ok", replyAuthorId = "me-1", replyGone = false, quiet = true, meId = "me-1", myAliases = myAliases, knownNames = known, allowBroad = true))
        assertFalse(linePingsMe("ok", replyAuthorId = "me-1", replyGone = true, quiet = false, meId = "me-1", myAliases = myAliases, knownNames = known, allowBroad = true))

        // Non-Latin diacritics (Japanese dakuten, Arabic hamza) must NOT collapse into false pings
        val jpSpans = findMentionSpans("@がく @ぱぱ", myAliases = listOf("かく", "はは"), knownNames = listOf("がく", "かく", "ぱぱ", "はは"), allowBroad = true)
        assertTrue("Japanese dakuten names must remain distinct", jpSpans.none { it.pingsMe })
        val arSpans = findMentionSpans("@أحمد", myAliases = listOf("احمد"), knownNames = listOf("أحمد", "احمد"), allowBroad = true)
        assertTrue("Arabic hamza names must remain distinct", arSpans.none { it.pingsMe })

        // myMentionAliases includes all non-colliding RP profiles and skips names owned by other members
        val aliases = myMentionAliases(
            memberName = "Castella",
            accountName = "Castella",
            profiles = listOf(
                UserProfile(id = "default", name = "Castella"),
                UserProfile(id = "rp1", name = "ShadowAlt"),
                UserProfile(id = "rp2", name = "Ayk"), // collides with another member -> must be excluded
            ),
            otherMemberNames = listOf("Ayk", "Ludus"),
        )
        assertEquals(listOf("Castella", "ShadowAlt"), aliases)
    }

    @Test
    fun swipeToReplyScalesWithScreenDensityInDpInsteadOfRawPixels() {
        val (trig1, max1) = swipeReplyThresholdsPx(1.0f)
        val (trig3, max3) = swipeReplyThresholdsPx(3.0f)
        assertEquals(56f, trig1, 0.01f)
        assertEquals(84f, max1, 0.01f)
        assertEquals(trig1 * 3f, trig3, 0.01f)
        assertEquals(max1 * 3f, max3, 0.01f)
        assertTrue(max3 > trig3)

        val chatSrc = File(findMainDir(), "java/gg/rooftop/Rooftop/ui/screens/ChatScreens.kt").readText()
        assertFalse("MessageRowItem must not compare dragX against raw 64f pixels", chatSrc.contains("if (dragX > 64f)"))
        assertFalse("MessageRowItem must not clamp dragX to raw 96f pixels", chatSrc.contains(".coerceIn(0f, 96f)"))
    }

    @Test
    fun typingIndicatorResolvesGroupMemberNamesFiltersSelfAndViewModelCancelsStaleTimers() {
        val names = mapOf("u1" to "Alice", "u2" to "Bob", "me" to "Me")
        val say = { ids: Set<String>, title: String? -> formatTypingIndicator(ids, "is typing…", "me", { names[it] }, title) }
        assertNull(say(setOf("me"), null))
        assertEquals("Alice is typing…", say(setOf("u1", "me"), null))
        assertEquals("Alice, Bob is typing…", say(linkedSetOf("u1", "u2"), null))
        assertEquals("DirectFriend is typing…", say(setOf("u99"), "DirectFriend"))
        assertNull(say(setOf("u99"), null))

        val vmSrc = File(findMainDir(), "java/gg/rooftop/Rooftop/ui/RooftopViewModel.kt").readText()
        assertTrue("Incoming DM note must immediately clear sender typing state", vmSrc.contains("dmTypingStopped(evt.withId, decNote.from)"))
        assertTrue("Incoming channel message must immediately clear author typing state", vmSrc.contains("channelTypingStopped(m.channel, m.author)"))
    }

    @Test
    fun dmAndChannelSearchMergeDecryptedLocalMessagesDedupeAndWireUi() {
        val remote = listOf(
            SearchHitRow(10L, "Alice", "hello rooftop server", 1000L),
            SearchHitRow(20L, "Bob", "another rooftop match", 2000L),
        )
        val local = listOf(
            SearchHitRow(20L, "Bob", "another rooftop match", 2000L), // duplicate of remote
            SearchHitRow(30L, "Alice", "secret E2EE Rooftop note", 3000L), // local decrypted only
            SearchHitRow(40L, "Alice", "unrelated message", 4000L),
        )
        val merged = mergeLocalAndRemoteSearch("rooftop", remote, local)
        assertEquals(listOf(30L, 20L, 10L), merged.map { it.id })
        assertTrue(mergeLocalAndRemoteSearch("   ", remote, local).isEmpty())

        val chatSrc = File(findMainDir(), "java/gg/rooftop/Rooftop/ui/screens/ChatScreens.kt").readText()
        val dmSection = chatSrc.substringAfter("fun DmChatScreen(").substringBefore("private data class PinRow(")
        assertTrue("DmChatScreen must expose search button and ChatSearchSheet", dmSection.contains("ChatSearchSheet(") && dmSection.contains("viewModel.searchDm("))
        assertTrue("DmChatScreen must support unpinning messages from action sheet", dmSection.contains("onUnpin = { id -> viewModel.pinDmMessage(withId, id, false) }"))
    }

    @Test
    fun recentMentionsSearchUsesTheWholeNameAcrossRooms() {
        assertEquals("mentions:\"Ada Lee\"", recentMentionsQuery(" Ada Lee "))
        assertNull(recentMentionsQuery(null))
        assertNull(recentMentionsQuery(" "))
        assertNull(recentMentionsQuery("Ada\" in:elsewhere"))
    }

    @Test
    fun aChannelSearchIsKeptToItsChannelByTheServer() {
        assertEquals("in:\"#general chat\" hello", channelSearchQuery("hello", "general chat"))
        // First, so that a quote left open does not swallow the filter.
        assertEquals("in:\"#general\" \"hello wor", channelSearchQuery("\"hello wor", "general"))
        assertEquals("hello", channelSearchQuery("hello", null))
        assertEquals("hello", channelSearchQuery("hello", "the \"best\" room"))
        assertEquals("hello", channelSearchQuery("hello", "le « salon »"))
    }

    @Test
    fun aPictureFoundWithoutWordsIsShownByItsName() {
        val shown = searchHitText("", listOf(FileRef(id = "f1", type = "image/png", name = "roof.png"), FileRef(id = "f2", type = "image/png")))
        assertEquals("roof.png, image/png", shown)
        assertEquals("hello", searchHitText("hello", emptyList()))
        val hit = SearchHitRow(5L, "Alice", shown, 1L)
        assertEquals(listOf(hit), mergeLocalAndRemoteSearch("has:image", listOf(hit), emptyList()))
    }

    @Test
    fun aSearchShowsOnlyWhatWasFoundForTheWordsTyped() {
        val vm = File(findMainDir(), "java/gg/rooftop/Rooftop/ui/RooftopViewModel.kt").readText()
        assertTrue("a late answer in a channel is dropped", vm.contains("searchAsked?.takeIf { it.sent == evt.query }"))
        assertTrue("a late answer in a conversation is dropped", vm.contains("dmSearchAsked?.takeIf { it.where == evt.withId && it.sent == evt.query }"))
        val chat = File(findMainDir(), "java/gg/rooftop/Rooftop/ui/screens/ChatScreens.kt").readText()
        assertTrue(chat.contains("if (answered) remoteHits else emptyList()"))
    }

    @Test
    fun aChannelMessageIsPinnedAsTheChannelSaysNotAsTheSheetLastLoaded() {
        val chat = File(findMainDir(), "java/gg/rooftop/Rooftop/ui/screens/ChatScreens.kt").readText()
        val screen = chat.substringAfter("fun ChannelChatScreen(").substringBefore("fun DmChatScreen(")
        assertTrue(screen.contains("val pinnedIds = (sp.channels.firstOrNull { it.id == channelId } ?: channel)?.pins.orEmpty()"))
        assertTrue(screen.contains("pinned = m.id in pinnedIds"))
    }

    @Test
    fun personalProfileDeepLinksDecodeHandlesAndRejectForeignOrUnsafePaths() {
        assertEquals("Ayk", gg.rooftop.Rooftop.ui.extractFriendHandleFromLink("https", "rooftop.gg", "/i/@Ayk", "https://new.rooftop.gg"))
        assertEquals("a.b-c_d", gg.rooftop.Rooftop.ui.extractFriendHandleFromLink("https", "rooftop.gg", "/i/%40a.b-c_d/", "https://new.rooftop.gg"))
        assertEquals("Héri", gg.rooftop.Rooftop.ui.extractFriendHandleFromLink("https", "rooftop.gg", "/u/H%C3%A9ri", "https://new.rooftop.gg"))
        // Android Uri.path is already decoded by android.net.Uri: verify decoded paths work cleanly too.
        assertEquals("Héri", gg.rooftop.Rooftop.ui.extractFriendHandleFromLink("https", "rooftop.gg", "/i/@Héri", "https://new.rooftop.gg"))
        assertEquals("Capponuts", gg.rooftop.Rooftop.ui.extractFriendHandleFromLink("https", "rooftop.gg", "/u/@Capponuts", "https://new.rooftop.gg"))
        assertEquals("Ayk", gg.rooftop.Rooftop.ui.extractFriendHandleFromLink("rooftop", "u", "/Ayk", "https://new.rooftop.gg"))
        assertEquals("Ayk", gg.rooftop.Rooftop.ui.extractFriendHandleFromLink("rooftop", "i", "/@Ayk", "https://new.rooftop.gg"))
        assertNull(gg.rooftop.Rooftop.ui.extractFriendHandleFromLink("https", "example.com", "/u/Ayk", "https://new.rooftop.gg"))
        assertNull(gg.rooftop.Rooftop.ui.extractFriendHandleFromLink("https", "rooftop.gg", "/i/@bad%2Fslash", "https://new.rooftop.gg"))
        assertNull(gg.rooftop.Rooftop.ui.extractFriendHandleFromLink("https", "rooftop.gg", "/i/@bad%ZZ", "https://new.rooftop.gg"))
        assertNull(gg.rooftop.Rooftop.core.model.cardLinkOf("https://rooftop.gg/u/Héri", encrypted = false))
    }

    @Test
    fun profileCardCopyLinkAndProgressiveMediaHelpersAreWiredCleanly() {
        val fr = gg.rooftop.Rooftop.ui.i18n.profileWordsFor(gg.rooftop.Rooftop.ui.i18n.FrStrings)
        val en = gg.rooftop.Rooftop.ui.i18n.profileWordsFor(gg.rooftop.Rooftop.ui.i18n.EnStrings)
        assertTrue(fr.copyLink.contains("ami", ignoreCase = true))
        assertTrue(en.copyLink.contains("friend", ignoreCase = true))
        assertTrue(fr.friendLinkCopied.isNotBlank())
        assertTrue(en.friendLinkCopied.isNotBlank())

        // Progressive image fitted size honors 280 dp cap for tall portraits (never balloons to 490 dp!).
        val (landW, landH) = gg.rooftop.Rooftop.ui.screens.chatImageFittedSizeDp(1920, 1080)
        assertEquals(260f, landW, 0.5f)
        assertEquals(146.25f, landH, 0.5f)
        val (portW, portH) = gg.rooftop.Rooftop.ui.screens.chatImageFittedSizeDp(1080, 1920)
        assertEquals(280f, portH, 0.5f)
        assertEquals(157.5f, portW, 0.5f)
        val (unkW, unkH) = gg.rooftop.Rooftop.ui.screens.chatImageFittedSizeDp(0, 0)
        assertEquals(240f, unkW, 0.5f)
        assertEquals(160f, unkH, 0.5f)

        // Extreme scrolling screenshot keeps readable width instead of collapsing to 230 px.
        val (tallW, tallH) = gg.rooftop.Rooftop.ui.computeSmartTargetDims(1080, 12_000)
        assertTrue("expected readable width >= 650, got $tallW", tallW >= 650)
        assertTrue("expected bounded height <= 8192, got $tallH", tallH <= 8192)

        // Animated WebP / APNG detection guards smart upload compression against breaking animation.
        val animWebp = byteArrayOf(
            0x52, 0x49, 0x46, 0x46, 26, 0, 0, 0,
            0x57, 0x45, 0x42, 0x50,
            0x56, 0x50, 0x38, 0x58, 10, 0, 0, 0,
            0x02, 0, 0, 0, 0, 0, 0, 0, 0, 0,
        )
        assertTrue(gg.rooftop.Rooftop.ui.isAnimatedWebpBytes(animWebp))
        val staticWebp = animWebp.copyOf().also { it[20] = 0x10 }
        assertFalse(gg.rooftop.Rooftop.ui.isAnimatedWebpBytes(staticWebp))

        val apng = byteArrayOf(
            0x89.toByte(), 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A,
            0, 0, 0, 0, 0x61, 0x63, 0x54, 0x4C, 0, 0, 0, 0,
            0, 0, 0, 0, 0x49, 0x44, 0x41, 0x54, 0, 0, 0, 0,
        )
        assertTrue(gg.rooftop.Rooftop.ui.isAnimatedPngBytes(apng))
    }
}
