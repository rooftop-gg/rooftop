package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.core.model.Channel
import gg.rooftop.Rooftop.core.model.ChatMessage
import gg.rooftop.Rooftop.core.model.DirectNote
import gg.rooftop.Rooftop.core.text.ChatColorMode
import gg.rooftop.Rooftop.core.text.ChatFont
import gg.rooftop.Rooftop.core.text.ChatFrame
import gg.rooftop.Rooftop.core.text.ChatStyle
import gg.rooftop.Rooftop.core.text.ChatStyleView
import gg.rooftop.Rooftop.core.text.RooftopChatStyleEngine
import gg.rooftop.Rooftop.core.text.RooftopMarkdown
import gg.rooftop.Rooftop.ui.components.buildComposerStyledText
import gg.rooftop.Rooftop.ui.components.composerStyleVisualTransformation
import gg.rooftop.Rooftop.ui.theme.ObsidianPalette
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.input.OffsetMapping
import kotlinx.serialization.json.Json
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * Cross-platform contract verification for Android Kotlin/Compose against the canonical
 * shared fixtures (`shared/format.cases.json` and `shared/text-style-contract.json`).
 */
class TextStyleContractTest {

    private val json = Json { ignoreUnknownKeys = true }

    private fun resolveSharedFile(name: String): File {
        val candidates = listOf(
            File("../../../shared/$name"),
            File("../../shared/$name"),
            File("../shared/$name"),
            File("shared/$name"),
        )
        return candidates.firstOrNull { it.isFile }
            ?: error("Cannot locate shared/$name from working dir ${File(".").absolutePath}")
    }

    @Test
    fun markdownMatchesEverySharedFormatCase() {
        val raw = resolveSharedFile("format.cases.json").readText()
        val cases = JSONArray(raw)
        assertTrue("format.cases.json must not be empty", cases.length() >= 30)
        for (i in 0 until cases.length()) {
            val pair = cases.getJSONArray(i)
            val input = pair.getString(0)
            val expected = pair.getString(1)
            val actual = RooftopMarkdown.markup(RooftopMarkdown.format(input))
            assertEquals("Case #$i failed for input: $input", expected, actual)
        }
    }

    @Test
    fun markdownSyntaxHighlightAndWordBlockEndsWork() {
        val tokens = RooftopMarkdown.highlightCode("const x = 42 // hi\nval s: String = \"ok\"", "ts")
        assertTrue(tokens.any { it.kind == RooftopMarkdown.CodeTokenKind.KEYWORD && it.text == "const" })
        assertTrue(tokens.any { it.kind == RooftopMarkdown.CodeTokenKind.NUMBER && it.text == "42" })
        assertTrue(tokens.any { it.kind == RooftopMarkdown.CodeTokenKind.COMMENT && it.text == "// hi" })
        assertTrue(tokens.any { it.kind == RooftopMarkdown.CodeTokenKind.TYPE && it.text == "String" })
        assertTrue(tokens.any { it.kind == RooftopMarkdown.CodeTokenKind.STRING && it.text == "\"ok\"" })

        val blocks = RooftopMarkdown.format("avant\n```js\nconst a = 1\n```\naprès")
        assertEquals(0 to 2, RooftopMarkdown.wordBlockEnds(blocks))
    }

    @Test
    fun chatStyleEngineMatchesSharedTextStyleContractJson() {
        val contract = JSONObject(resolveSharedFile("text-style-contract.json").readText())

        // 1. Contrast constants
        val contrastCfg = contract.getJSONObject("contrast")
        assertEquals(contrastCfg.getString("darkSurfaceRef"), RooftopChatStyleEngine.DARK_SURFACE_REF)
        assertEquals(contrastCfg.getString("lightSurfaceRef"), RooftopChatStyleEngine.LIGHT_SURFACE_REF)
        assertEquals(contrastCfg.getDouble("minContrast"), RooftopChatStyleEngine.TEXT_MIN_CONTRAST, 0.0001)
        assertEquals(contrastCfg.getString("bannerDefault"), RooftopChatStyleEngine.BANNER_DEFAULT)

        // 2. Fonts, modes, frames, quickColors, presets
        val fonts = contract.getJSONArray("fonts")
        assertEquals(fonts.length(), ChatFont.entries.size)
        for (i in 0 until fonts.length()) {
            val f = fonts.getJSONObject(i)
            val kt = ChatFont.entries[i]
            assertEquals(f.getString("id"), kt.id)
            assertEquals(f.getDouble("scale").toFloat(), kt.scale, 0.001f)
            assertEquals(f.getDouble("letterSpacingEm").toFloat(), kt.letterSpacingEm, 0.001f)
            assertFalse("uppercase must stay false for ${kt.id}", f.getBoolean("uppercase"))
        }

        val modes = contract.getJSONArray("colorModes")
        assertEquals(modes.length(), ChatColorMode.entries.size)
        for (i in 0 until modes.length()) {
            val m = modes.getJSONObject(i)
            val kt = ChatColorMode.entries[i]
            assertEquals(m.getString("id"), kt.id)
            assertEquals(m.getBoolean("needsColor2"), kt.needsColor2)
        }

        val frames = contract.getJSONArray("frames")
        assertEquals(frames.length(), ChatFrame.entries.size)
        for (i in 0 until frames.length()) {
            val fr = frames.getJSONObject(i)
            val kt = ChatFrame.entries[i]
            assertEquals(fr.getString("id"), kt.id)
            assertEquals(fr.getString("open"), kt.open)
            assertEquals(fr.getString("close"), kt.close)
        }

        val quick = contract.getJSONArray("quickColors")
        assertEquals(quick.length(), RooftopChatStyleEngine.QUICK_COLORS.size)
        for (i in 0 until quick.length()) {
            assertEquals(quick.getString(i), RooftopChatStyleEngine.QUICK_COLORS[i])
        }

        val presets = contract.getJSONArray("presets")
        assertEquals(presets.length(), RooftopChatStyleEngine.STYLE_PRESETS.size)
        for (i in 0 until presets.length()) {
            val jp = presets.getJSONObject(i)
            val kt = RooftopChatStyleEngine.STYLE_PRESETS[i]
            assertEquals(jp.getString("id"), kt.id)
            assertEquals(if (jp.has("color") && !jp.isNull("color")) jp.getString("color") else null, kt.color)
            assertEquals(if (jp.has("rewardGame") && !jp.isNull("rewardGame")) jp.getString("rewardGame") else null, kt.rewardGame)
            val expectedStyle = if (jp.isNull("style")) null else RooftopChatStyleEngine.cleanChatStyle(
                json.decodeFromString(ChatStyle.serializer(), jp.getJSONObject("style").toString()),
            )
            assertEquals("Preset style mismatch for ${kt.id}", expectedStyle, RooftopChatStyleEngine.cleanChatStyle(kt.style))
        }

        // 3. Golden vectors
        val golden = contract.getJSONObject("golden")

        val views = golden.getJSONArray("effectiveStyleView")
        for (i in 0 until views.length()) {
            val c = views.getJSONObject(i)
            val got = RooftopChatStyleEngine.effectiveStyleView(
                ChatStyleView.fromWire(c.getString("reader")),
                ChatStyleView.fromWire(c.getString("channelPolicy")),
            )
            assertEquals(ChatStyleView.fromWire(c.getString("expected")), got)
        }

        val adapts = golden.getJSONArray("adaptTextColor")
        for (i in 0 until adapts.length()) {
            val c = adapts.getJSONObject(i)
            val hex = c.getString("hex")
            assertEquals("adapt dark $hex", c.getString("dark"), RooftopChatStyleEngine.adaptTextColor(hex, false))
            assertEquals("adapt light $hex", c.getString("light"), RooftopChatStyleEngine.adaptTextColor(hex, true))
        }

        val bgSurfaces = golden.getJSONArray("adaptBgSurface")
        for (i in 0 until bgSurfaces.length()) {
            val c = bgSurfaces.getJSONObject(i)
            val hex = c.getString("hex")
            for ((isLight, key) in listOf(false to "dark", true to "light")) {
                val got = RooftopChatStyleEngine.adaptBgSurface(hex, isLight)
                val want = c.getJSONObject(key)
                assertEquals("bg $key $hex", want.getString("bg"), got.bg)
                assertEquals("border $key $hex", want.getString("border"), got.border)
                assertEquals("pillBg $key $hex", want.getString("pillBg"), got.pillBg)
                assertEquals("pillText $key $hex", want.getString("pillText"), got.pillText)
            }
        }

        val secondaries = golden.getJSONArray("defaultSecondaryColor")
        for (i in 0 until secondaries.length()) {
            val c = secondaries.getJSONObject(i)
            assertEquals(c.getString("expected"), RooftopChatStyleEngine.defaultSecondaryColor(c.getString("hex")))
        }

        val colorizeCases = golden.getJSONArray("colorizeRun")
        for (i in 0 until colorizeCases.length()) {
            val c = colorizeCases.getJSONObject(i)
            val got = RooftopChatStyleEngine.colorizeRun(
                text = c.getString("text"),
                mode = ChatColorMode.fromWire(c.getString("mode")),
                primary = c.getString("primary"),
                secondary = c.getString("secondary"),
                isLight = c.getBoolean("isLight"),
            )
            val want = c.getJSONArray("expected")
            assertEquals("colorize len ${c.getString("mode")}", want.length(), got.size)
            for (j in 0 until want.length()) {
                val w = want.getJSONObject(j)
                assertEquals(w.getString("text"), got[j].text)
                assertEquals(if (w.has("color") && !w.isNull("color")) w.getString("color") else null, got[j].color)
            }
        }

        val rpCases = golden.getJSONArray("parseRpSegments")
        for (i in 0 until rpCases.length()) {
            val c = rpCases.getJSONObject(i)
            val got = RooftopChatStyleEngine.parseRpSegments(c.getString("text"))
            val want = c.getJSONArray("expected")
            assertEquals(want.length(), got.size)
            for (j in 0 until want.length()) {
                val w = want.getJSONObject(j)
                assertEquals(w.getString("kind"), got[j].kind.id)
                assertEquals(w.getString("text"), got[j].text)
            }
        }

        val resolveCases = golden.getJSONArray("resolveStyleForView")
        for (i in 0 until resolveCases.length()) {
            val c = resolveCases.getJSONObject(i)
            val name = c.getString("name")
            val style = if (c.isNull("style")) null else json.decodeFromString(ChatStyle.serializer(), c.getJSONObject("style").toString())
            val primary = if (c.isNull("primary")) null else c.getString("primary")
            val view = ChatStyleView.fromWire(c.getString("view"))
            val isLight = c.getBoolean("isLight")
            val got = RooftopChatStyleEngine.resolveStyleForView(style, primary, view, isLight)
            val want = c.getJSONObject("expected")
            assertEquals("$name expressive", want.getBoolean("expressive"), got.expressive)
            assertEquals("$name authorColor", if (want.isNull("authorColor")) null else want.getString("authorColor"), got.authorColor)
            assertEquals("$name font", want.getString("font"), got.font.id)
            assertEquals("$name mode", want.getString("mode"), got.mode.id)
            assertEquals("$name accent", want.getString("accent"), got.accent)
            assertEquals("$name bold", want.getBoolean("bold"), got.bold)
            assertEquals("$name italic", want.getBoolean("italic"), got.italic)
            assertEquals("$name underline", want.getBoolean("underline"), got.underline)
            assertEquals("$name strike", want.getBoolean("strike"), got.strike)
            assertEquals("$name frame", want.getString("frame"), got.frame.id)
            assertEquals("$name frameOpen", want.getString("frameOpen"), got.frameOpen)
            assertEquals("$name frameClose", want.getString("frameClose"), got.frameClose)
            assertEquals("$name frameColor", want.getString("frameColor"), got.frameColor)
            assertEquals("$name pill", !want.isNull("pill"), got.pill != null)
            assertEquals("$name rp", want.getBoolean("rp"), got.rp)
        }
    }

    @Test
    fun protocolDecodesPersonaStyleAndChannelStylePolicy() {
        val msg = json.decodeFromString(
            ChatMessage.serializer(),
            """{"id":1,"channel":"c1","author":"u1","name":"Ayk","text":"**ok**","at":1000,"persona":{"id":"default","name":"Ayk","handle":"Ayk","color":"#EC4899","style":{"font":"msn","mode":"gradient","color2":"#8B5CF6","italic":true,"frame":"stars"}}}""",
        )
        assertNotNull(msg.persona?.style)
        assertEquals("msn", msg.persona?.style?.font)
        assertEquals("gradient", msg.persona?.style?.mode)
        assertEquals("#8B5CF6", msg.persona?.style?.color2)
        assertEquals("stars", msg.persona?.style?.frame)

        val note = json.decodeFromString(
            DirectNote.serializer(),
            """{"id":2,"from":"u1","text":"hi","at":2000,"persona":{"id":"default","name":"Ayk","color":"#14B8A6","style":{"mode":"pill","bold":true}}}""",
        )
        assertEquals("pill", note.persona?.style?.mode)
        assertEquals(true, note.persona?.style?.bold)

        val ch = json.decodeFromString(
            Channel.serializer(),
            """{"id":"c1","name":"Lobby","kind":"text","stylePolicy":"subtle","bg":"#171429"}""",
        )
        assertEquals("subtle", ch.stylePolicy)
        assertEquals("#171429", ch.bg)
    }

    @Test
    fun composerInlineStylePreservesIdentityLengthAndRendersGradientPillAndRp() {
        val p = ObsidianPalette
        val surfaces = listOf("#181A20")
        val gradResolved = RooftopChatStyleEngine.resolveStyleForView(
            rawStyle = ChatStyle(mode = "gradient", color2 = "#EC4899", bold = true, underline = true, frame = "guillemets"),
            primaryHex = "#3B82F6",
            view = ChatStyleView.FULL,
            isLight = false,
            surfaces = surfaces,
        )
        val sample = "Bonjour café 😊 *regarde* (( hrp ))"
        val vt = composerStyleVisualTransformation(gradResolved, surfaces, false, p.t1, p.t2, p.t3)
        val transformed = vt.filter(AnnotatedString(sample))
        assertEquals(sample, transformed.text.text)
        assertEquals(OffsetMapping.Identity, transformed.offsetMapping)
        val distinctColors = transformed.text.spanStyles
            .map { it.item.color }
            .filter { it != Color.Unspecified }
            .toSet()
        assertTrue("expected multiple gradient + RP colors, got ${distinctColors.size}", distinctColors.size > 3)

        val pillResolved = RooftopChatStyleEngine.resolveStyleForView(
            rawStyle = ChatStyle(mode = "pill"),
            primaryHex = "#14B8A6",
            view = ChatStyleView.FULL,
            isLight = false,
            surfaces = surfaces,
        )
        val pillStyled = buildComposerStyledText("salut", pillResolved, surfaces, false, p.t1, p.t2, p.t3)
        assertEquals("salut", pillStyled.text)
        assertTrue(pillStyled.spanStyles.any { it.item.background != Color.Unspecified })

        val altResolved = RooftopChatStyleEngine.resolveStyleForView(
            rawStyle = ChatStyle(mode = "alt_char", color2 = "#F59E0B"),
            primaryHex = "#3B82F6",
            view = ChatStyleView.FULL,
            isLight = false,
            surfaces = surfaces,
        )
        val huge = "é".repeat(1200)
        val hugeStyled = buildComposerStyledText(huge, altResolved, surfaces, false, p.t1, p.t2, p.t3)
        assertEquals(huge, hugeStyled.text)
        assertTrue("huge paste must bound per-char span count", hugeStyled.spanStyles.size <= 605)
    }
}
