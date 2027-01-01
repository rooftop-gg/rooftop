package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.core.model.ChatEnterPlan
import gg.rooftop.Rooftop.core.model.IncomingScrollAction
import gg.rooftop.Rooftop.core.model.ResolvedAnchorTarget
import gg.rooftop.Rooftop.core.model.ScrollCause
import gg.rooftop.Rooftop.core.model.ScrollCauseGates
import gg.rooftop.Rooftop.core.model.ViewportScrollSession
import gg.rooftop.Rooftop.core.model.resolveAnchorTarget
import gg.rooftop.Rooftop.core.model.scrollCauseGates
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * Cross-platform SOTA 2026 scroll stability contract & Android Compose structural guardrails.
 * Executes every canonical case in `shared/scroll-contract.json` against Kotlin's
 * `ViewportScrollSession`, and verifies Android screens isolate scroll state by logical entity.
 */
class ScrollStabilityContractTest {

    private fun repoRoot(): File {
        var cur: File? = File(".").canonicalFile
        while (cur != null) {
            if (File(cur, "shared/scroll-contract.json").isFile) return cur
            cur = cur.parentFile
        }
        error("Could not locate repo root containing shared/scroll-contract.json from ${File(".").canonicalPath}")
    }

    @Test
    fun allSharedScrollContractCasesPassInKotlin() {
        val contractFile = File(repoRoot(), "shared/scroll-contract.json")
        val root = Json.parseToJsonElement(contractFile.readText()).jsonObject
        val cases = root["cases"]!!.jsonArray
        assertTrue("Expected at least 13 contract cases", cases.size >= 13)

        for (caseEl in cases) {
            val c = caseEl.jsonObject
            val id = c["id"]!!.jsonPrimitive.content
            val steps = c["steps"]!!.jsonArray
            val expected = c["expect"]!!.jsonObject

            val session = ViewportScrollSession()
            var lastPlan: ChatEnterPlan? = null
            var lastResolved: ResolvedAnchorTarget? = null
            var lastIncoming: IncomingScrollAction? = null
            var lastOutboxSnap: Boolean? = null
            var armedScope: String? = null
            var armedGen = 0L
            var lastSurfaceOffset: Int? = null
            var lastGates: ScrollCauseGates? = null

            for (stepEl in steps) {
                val s = stepEl.jsonObject
                when (val op = s["op"]!!.jsonPrimitive.content) {
                    "enter_chat" -> {
                        lastPlan = session.enterChat(
                            scope = s["scope"]!!.jsonPrimitive.content,
                            newestId = s["newestId"]!!.jsonPrimitive.long,
                            pendingNonces = s["pendingNonces"]!!.jsonArray.map { it.jsonPrimitive.content },
                        )
                    }
                    "user_scroll_chat" -> {
                        session.recordUserChatScroll(
                            scope = s["scope"]!!.jsonPrimitive.content,
                            pinnedBottom = s["pinnedBottom"]!!.jsonPrimitive.boolean,
                            anchorId = s["anchorId"]?.jsonPrimitive?.long,
                            offsetInItem = s["offsetInItem"]?.jsonPrimitive?.int ?: 0,
                            scrollTop = s["scrollTop"]?.jsonPrimitive?.int ?: 0,
                        )
                    }
                    "resolve_anchor" -> {
                        val visible = s["visibleIds"]!!.jsonArray.map { it.jsonPrimitive.long }
                        lastResolved = resolveAnchorTarget(
                            savedId = lastPlan!!.anchorId!!,
                            visibleIds = visible,
                            offsetInItem = lastPlan!!.offsetInItem,
                        )
                    }
                    "incoming_message" -> {
                        lastIncoming = session.onIncomingMessage(
                            scope = s["scope"]!!.jsonPrimitive.content,
                            newestId = s["newestId"]!!.jsonPrimitive.long,
                            hasNewer = s["hasNewer"]!!.jsonPrimitive.boolean,
                            isJumping = s["isJumping"]!!.jsonPrimitive.boolean,
                            isDragging = s["isDragging"]!!.jsonPrimitive.boolean,
                        )
                    }
                    "outbox_update" -> {
                        lastOutboxSnap = session.onOutboxUpdate(
                            scope = s["scope"]!!.jsonPrimitive.content,
                            pendingNonces = s["pendingNonces"]!!.jsonArray.map { it.jsonPrimitive.content },
                        )
                    }
                    "arm_jump" -> {
                        val scope = s["scope"]!!.jsonPrimitive.content
                        armedScope = scope
                        armedGen = session.armJump(scope)
                    }
                    "enter_surface" -> {
                        lastSurfaceOffset = session.enterSurface(
                            surface = s["surface"]!!.jsonPrimitive.content,
                            scope = s["scope"]!!.jsonPrimitive.content,
                        )
                    }
                    "user_scroll_surface" -> {
                        session.recordUserSurfaceScroll(
                            surface = s["surface"]!!.jsonPrimitive.content,
                            scope = s["scope"]!!.jsonPrimitive.content,
                            offset = s["offset"]!!.jsonPrimitive.int,
                        )
                    }
                    "assert_surface_offset" -> {
                        assertEquals(
                            "case $id surface offset",
                            s["expectedOffset"]!!.jsonPrimitive.int,
                            session.currentSurfaceOffset(s["surface"]!!.jsonPrimitive.content),
                        )
                    }
                    "check_cause_gates" -> {
                        lastGates = scrollCauseGates(ScrollCause.fromWire(s["cause"]!!.jsonPrimitive.content))
                    }
                    else -> error("Unknown contract op $op in case $id")
                }
            }

            expected["mode"]?.jsonPrimitive?.content?.let {
                assertEquals("case $id mode", it, session.activeChatMode.wire)
            }
            expected["animated"]?.jsonPrimitive?.boolean?.let {
                assertEquals("case $id animated", it, lastPlan?.animated)
            }
            expected["generation"]?.jsonPrimitive?.long?.let {
                assertEquals("case $id generation", it, session.activeChatGeneration)
            }
            expected["shouldFollowOnInit"]?.jsonPrimitive?.boolean?.let {
                assertEquals("case $id shouldFollowOnInit", it, lastPlan?.shouldFollowOnInit)
            }
            expected["anchorId"]?.jsonPrimitive?.long?.let {
                assertEquals("case $id anchorId", it, lastPlan?.anchorId)
            }
            expected["offsetInItem"]?.jsonPrimitive?.int?.let {
                assertEquals("case $id offsetInItem", it, lastPlan?.offsetInItem)
            }
            expected["resolvedId"]?.jsonPrimitive?.long?.let {
                assertEquals("case $id resolvedId", it, lastResolved?.id)
            }
            expected["resolvedOffsetInItem"]?.jsonPrimitive?.int?.let {
                assertEquals("case $id resolvedOffsetInItem", it, lastResolved?.offsetInItem)
            }
            expected["action"]?.jsonPrimitive?.content?.let {
                assertEquals("case $id incoming action", it, lastIncoming?.wire)
            }
            expected["outboxShouldSnap"]?.jsonPrimitive?.boolean?.let {
                assertEquals("case $id outboxShouldSnap", it, lastOutboxSnap)
            }
            expected["staleJumpAccepted"]?.jsonPrimitive?.boolean?.let {
                assertEquals("case $id staleJumpAccepted", it, session.isJumpCurrent(armedScope!!, armedGen))
            }
            expected["surfaceOffset"]?.jsonPrimitive?.int?.let {
                assertEquals("case $id surfaceOffset", it, lastSurfaceOffset)
            }
            expected["allowScrollbarReveal"]?.jsonPrimitive?.boolean?.let {
                assertEquals("case $id allowScrollbarReveal", it, lastGates?.allowScrollbarReveal)
            }
            expected["allowLoadOlder"]?.jsonPrimitive?.boolean?.let {
                assertEquals("case $id allowLoadOlder", it, lastGates?.allowLoadOlder)
            }
            expected["allowBannerCollapse"]?.jsonPrimitive?.boolean?.let {
                assertEquals("case $id allowBannerCollapse", it, lastGates?.allowBannerCollapse)
            }
        }
    }

    @Test
    fun androidComposeScreensScopeScrollStateByLogicalEntity() {
        val uiRoot = File(repoRoot(), "clients/android/app/src/main/java/gg/rooftop/Rooftop/ui")
        val appSrc = File(uiRoot, "RooftopApp.kt").readText()
        assertTrue("RooftopApp must preserve 4-tab scroll state with rememberSaveableStateHolder()", appSrc.contains("rememberSaveableStateHolder()"))
        assertTrue("RooftopApp must wrap mounted tabs in SaveableStateProvider", appSrc.contains("SaveableStateProvider(tab)"))
        assertTrue("RooftopApp must keep 4-tab Scaffold mounted underneath overlays", appSrc.contains("keepMountedWhenHidden(inTabbedScaffold)"))
        assertTrue("RooftopApp must keep visited tabs warm in memory", appSrc.contains("keepMountedWhenHidden(tab == ui.selectedTab)"))
        assertTrue("RooftopApp must key ChannelChatScreen by server + channelId", appSrc.contains("""key("channel:${'$'}{ui.activeSpace.baseUrl}:${'$'}{ui.openChannelId}")"""))
        assertTrue("RooftopApp must key DmChatScreen by dmId", appSrc.contains("""key("dm:${'$'}{ui.openDmId}")"""))

        val vmSrc = File(uiRoot, "RooftopViewModel.kt").readText()
        assertTrue("RooftopViewModel must hydrate uncached spaces off Main thread", vmSrc.contains("scheduleAsyncSpaceHydrate("))
        assertTrue("RooftopViewModel must background-prewarm recent spaces into RAM", vmSrc.contains("prewarmRecentSpacesAsync("))
        assertTrue("RooftopViewModel must throttle redundant Home tab refreshes", vmSrc.contains("HOME_REFRESH_MIN_AGE_MS"))
        assertTrue("RooftopViewModel must deduplicate DirectShare shortcut publishing", vmSrc.contains("lastPublishedShortcutsSig"))
        val selectSpaceIdx = vmSrc.indexOf("fun selectSpace(")
        val selectSpaceBody = vmSrc.substring(selectSpaceIdx, (selectSpaceIdx + 3600).coerceAtMost(vmSrc.length))
        assertFalse(
            "RooftopViewModel.selectSpace must never call hydrateSpaceFromDisk synchronously on Main thread",
            selectSpaceBody.contains("?: hydrateSpaceFromDisk("),
        )

        val chatSrc = File(uiRoot, "screens/ChatScreens.kt").readText()
        assertTrue("ChatScreens must key rememberLazyListState() on conversationKey", chatSrc.contains("key(conversationKey) { rememberLazyListState() }"))
        assertTrue("ChatScreens must seed newestBefore from messages.lastOrNull()?.id", chatSrc.contains("remember(conversationKey) { longArrayOf(messages.lastOrNull()?.id ?: 0L) }"))
        assertTrue("ChatScreens must seed seenOutgoingNonces from existing outgoing items", chatSrc.contains("remember(conversationKey) { outgoing.mapTo(HashSet()) { it.one.nonce } }"))
        assertFalse(
            "ChatScreens must never pass listState.firstVisibleItemIndex directly as a LaunchedEffect key",
            Regex("""LaunchedEffect\s*\([^)]*listState\.firstVisibleItemIndex""").containsMatchIn(chatSrc),
        )

        val serversSrc = File(uiRoot, "screens/ServersScreen.kt").readText()
        assertTrue("ServersScreen must key channel LazyListState by sp.slug", serversSrc.contains("key(sp.slug) { rememberLazyListState() }"))
    }
}
