package gg.rooftop.Rooftop

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * Deterministic Android keyboard / IME layout guardrail.
 * Runs automatically during every `./gradlew :app:testDebugUnitTest` (including release builds)
 * so the soft keyboard can never regress to covering chat messages, composer bars, or sheet inputs.
 */
class KeyboardLayoutGuardTest {

    data class ChatImeGeometry(
        val screenHeight: Int,
        val headerTop: Int,
        val headerBottom: Int,
        val lastMessageTop: Int,
        val lastMessageBottom: Int,
        val composerTop: Int,
        val composerBottom: Int,
        val imeTop: Int,
    )

    companion object {
        fun checkChatImeGeometry(g: ChatImeGeometry): List<String> {
            val errors = mutableListOf<String>()
            if (g.imeTop >= g.screenHeight) errors += "IME must be visible (imeTop=${g.imeTop} >= screenHeight=${g.screenHeight})"
            if (g.headerTop < 0) errors += "Header pushed off-screen (headerTop=${g.headerTop})"
            if (g.headerBottom <= g.headerTop) errors += "Header has non-positive height"
            if (g.composerTop < g.headerBottom) errors += "Composer overlaps header (composerTop=${g.composerTop} < headerBottom=${g.headerBottom})"
            if (g.composerBottom > g.imeTop + 16) errors += "Composer covered by IME (composerBottom=${g.composerBottom} > imeTop=${g.imeTop})"
            if (g.lastMessageTop < g.headerBottom) errors += "Latest message clipped at top (lastMessageTop=${g.lastMessageTop} < headerBottom=${g.headerBottom})"
            if (g.lastMessageBottom > g.composerTop + 4) errors += "Latest message covered/clipped by composer & keyboard (lastMessageBottom=${g.lastMessageBottom} > composerTop=${g.composerTop})"
            if (g.lastMessageBottom <= g.lastMessageTop) errors += "Latest message has zero/negative visible height"
            return errors
        }
    }

    private fun mainSrcRoot(): File {
        val candidates = listOf(File("src/main"), File("app/src/main"))
        return candidates.firstOrNull { it.isDirectory }
            ?: error("Could not locate android src/main from ${File(".").absolutePath}")
    }

    private fun extractBraceBlock(src: String, openIdx: Int): String {
        var depth = 0
        var inStr = false
        var esc = false
        for (i in openIdx until src.length) {
            val ch = src[i]
            if (inStr) {
                if (esc) { esc = false; continue }
                if (ch == '\\') { esc = true; continue }
                if (ch == '"') inStr = false
                continue
            }
            if (ch == '"') { inStr = true; continue }
            if (ch == '{') depth++
            else if (ch == '}') {
                depth--
                if (depth == 0) return src.substring(openIdx, i + 1)
            }
        }
        return ""
    }

    @Test
    fun manifestUsesAdjustResizeAndMainActivityAvoidsSideEffectEdgeToEdge() {
        val root = mainSrcRoot()
        val manifest = File(root, "AndroidManifest.xml").readText()
        assertTrue(
            "MainActivity must declare android:windowSoftInputMode=\"adjustResize\"",
            manifest.contains("android:windowSoftInputMode=\"adjustResize\""),
        )
        assertFalse(
            "Manifest must never use adjustPan or adjustNothing",
            Regex("""android:windowSoftInputMode="adjust(?:Pan|Nothing)"""").containsMatchIn(manifest),
        )

        val mainActivity = File(root, "java/gg/rooftop/Rooftop/MainActivity.kt").readText()
        assertTrue("MainActivity must enable edge-to-edge", mainActivity.contains("enableEdgeToEdge("))
        assertFalse(
            "MainActivity must not call enableEdgeToEdge() inside SideEffect (use LaunchedEffect)",
            Regex("""SideEffect\s*\{[\s\S]*?enableEdgeToEdge\s*\(""").containsMatchIn(mainActivity),
        )
    }

    @Test
    fun chatScreenAnchorsMessagesBottomUpAndUnifiesImeInsets() {
        val root = mainSrcRoot()
        val chat = File(root, "java/gg/rooftop/Rooftop/ui/screens/ChatScreens.kt").readText()
        assertTrue(
            "Chat LazyColumn must set reverseLayout = true so keyboard never covers latest context",
            Regex("""LazyColumn\s*\([\s\S]*?reverseLayout\s*=\s*true""").containsMatchIn(chat),
        )
        assertTrue(
            "Chat LazyColumn must render messages.asReversed() with reverseLayout = true",
            chat.contains("messages.asReversed()"),
        )
        assertTrue(
            "Chat LazyColumn must attach imeNestedScroll() for smooth interactive keyboard dismiss",
            chat.contains("imeNestedScroll()"),
        )
        assertTrue(
            "Chat composer dock must unify WindowInsets.navigationBars.union(WindowInsets.ime)",
            chat.contains("WindowInsets.navigationBars.union(WindowInsets.ime)"),
        )
        assertTrue(
            "Chat must reset scroll to index 0 on conversation switch and send",
            chat.contains("scrollToItem(0)") && chat.contains("animateScrollToItem(0)"),
        )

        val auth = File(root, "java/gg/rooftop/Rooftop/ui/screens/AuthScreen.kt").readText()
        assertTrue("AuthScreen OtpSixBoxField must render innerTextField() for Android Autofill", auth.contains("innerTextField()"))
        assertTrue("AuthScreen OtpSixBoxField must use synchronous InputTransformation", auth.contains("InputTransformation"))
        assertTrue("AuthScreen OtpSixBoxField must expose OTP ContentType semantics", auth.contains("ContentType.SmsOtpCode"))
    }

    @Test
    fun allModalBottomSheetsWithTextFieldsHandleImeAndFlexibleHeights() {
        val root = mainSrcRoot()
        val uiDir = File(root, "java/gg/rooftop/Rooftop/ui")
        val ktFiles = uiDir.walkTopDown().filter { it.isFile && it.extension == "kt" }.toList()
        assertTrue("Expected Kotlin UI files under ${uiDir.path}", ktFiles.isNotEmpty())

        val sheetRegex = Regex("""ModalBottomSheet\s*\(""")
        val fieldRegex = Regex("""\b(?:BasicTextField|OutlinedTextField|TextField)\s*\(""")
        val lazyRegex = Regex("""Lazy(?:Column|VerticalGrid)\s*\(""")
        val fixedHeightRegex = Regex("""\.height\s*\(\s*\d+\.dp\s*\)""")

        for (file in ktFiles) {
            val text = file.readText()
            for (m in sheetRegex.findAll(text)) {
                var pDepth = 0
                var bodyStart = -1
                for (i in (m.range.last) until text.length) {
                    when (text[i]) {
                        '(' -> pDepth++
                        ')' -> {
                            pDepth--
                            if (pDepth == 0) {
                                bodyStart = text.indexOf('{', i)
                                break
                            }
                        }
                    }
                }
                if (bodyStart < 0) continue
                val callHeader = text.substring((m.range.first - 220).coerceAtLeast(0), bodyStart)
                val body = extractBraceBlock(text, bodyStart)
                if (!fieldRegex.containsMatchIn(body)) continue

                assertTrue(
                    "${file.name}: ModalBottomSheet with text input must pass skipPartiallyExpanded = true",
                    callHeader.contains("skipPartiallyExpanded = true"),
                )
                assertTrue(
                    "${file.name}: ModalBottomSheet with text input must apply WindowInsets.ime or imePadding()",
                    body.contains("WindowInsets.ime") || body.contains("imePadding()"),
                )
                for (lm in lazyRegex.findAll(body)) {
                    var ld = 0
                    var lEnd = -1
                    for (i in (lm.range.last) until body.length) {
                        when (body[i]) {
                            '(' -> ld++
                            ')' -> {
                                ld--
                                if (ld == 0) {
                                    lEnd = i + 1
                                    break
                                }
                            }
                        }
                    }
                    if (lEnd < 0) continue
                    val lazyArgs = body.substring(lm.range.first, lEnd)
                    assertFalse(
                        "${file.name}: ModalBottomSheet with text input must not hardcode fixed .height(N.dp) on LazyColumn/LazyVerticalGrid",
                        fixedHeightRegex.containsMatchIn(lazyArgs),
                    )
                }
            }
        }
    }

    @Test
    fun chatImeGeometryInvariantCatchesCoveredMessagesAndPassesCleanLayout() {
        // Clean layout (keyboard open, latest message visible right above composer)
        val clean = ChatImeGeometry(
            screenHeight = 2400,
            headerTop = 136,
            headerBottom = 307,
            lastMessageTop = 1210,
            lastMessageBottom = 1340,
            composerTop = 1375,
            composerBottom = 1505,
            imeTop = 1517,
        )
        assertTrue("Clean IME layout must pass: ${checkChatImeGeometry(clean)}", checkChatImeGeometry(clean).isEmpty())

        // Regression snapshot from 2791 where Maya's message (bottom=1441) was sliced behind composer (top=1375)
        val coveredRegression = clean.copy(lastMessageTop = 1327, lastMessageBottom = 1441)
        val errs = checkChatImeGeometry(coveredRegression)
        assertTrue("Covered last message must fail geometry guard", errs.any { it.contains("covered/clipped") })

        // Regression where composer sits behind the keyboard
        val hiddenComposer = clean.copy(composerTop = 1450, composerBottom = 1600)
        assertTrue("Composer behind IME must fail geometry guard", checkChatImeGeometry(hiddenComposer).any { it.contains("Composer covered") })
    }

    @Test
    fun channelBannerCollapsesWhenKeyboardOpensOrHistoryScrolled() {
        val chat = File(mainSrcRoot(), "java/gg/rooftop/Rooftop/ui/screens/ChatScreens.kt").readText()
        assertTrue(
            "ChatScreens must observe WindowInsets.isImeVisible to collapse channel banner when keyboard opens",
            chat.contains("WindowInsets.isImeVisible"),
        )
        assertTrue(
            "Channel banner must hide whenever IME is visible or user scrolls up",
            Regex("""showRoomBanner\s*=\s*bannerUrl\s*!=\s*null\s*&&\s*!imeVisible""").containsMatchIn(chat),
        )
        assertFalse(
            "Channel banner must not stay pinned at 88.dp in mobile chat",
            Regex("""rememberBoundedImageRequest\(bannerUrl\)[\s\S]{0,180}\.height\(88\.dp\)""").containsMatchIn(chat),
        )
    }
}
