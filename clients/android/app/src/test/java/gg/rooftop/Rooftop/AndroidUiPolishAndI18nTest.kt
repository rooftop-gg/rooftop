package gg.rooftop.Rooftop

import androidx.compose.ui.graphics.Color
import gg.rooftop.Rooftop.core.storage.AppPrefs
import gg.rooftop.Rooftop.ui.ListLoad
import gg.rooftop.Rooftop.ui.RooftopUiState
import gg.rooftop.Rooftop.ui.emptyListNotice
import gg.rooftop.Rooftop.ui.i18n.APP_LANGUAGES
import gg.rooftop.Rooftop.ui.i18n.stringsFor
import gg.rooftop.Rooftop.ui.loadOf
import gg.rooftop.Rooftop.ui.theme.ALL_PALETTES
import gg.rooftop.Rooftop.ui.theme.HinokiPalette
import gg.rooftop.Rooftop.ui.theme.PaperPalette
import gg.rooftop.Rooftop.ui.theme.greenInk
import gg.rooftop.Rooftop.ui.withToast
import gg.rooftop.Rooftop.ui.withoutToast
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.util.Locale
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow

/**
 * Regression guardrails for Lot B: WCAG contrast on Paper/Hinoki,
 * SnackbarHost coverage & toast sequencing, scrollable/IME-safe sheets, and es-419 / i18n parity.
 */
class AndroidUiPolishAndI18nTest {

    private fun findMainDir(): File {
        val candidates = listOf(File("src/main"), File("app/src/main"), File("clients/android/app/src/main"))
        return candidates.firstOrNull { it.isDirectory }
            ?: throw AssertionError("Could not locate android/app/src/main")
    }

    private fun relativeLuminance(c: Color): Double {
        fun lin(v: Float): Double =
            if (v <= 0.03928f) v / 12.92 else ((v + 0.055) / 1.055).pow(2.4)
        return 0.2126 * lin(c.red) + 0.7152 * lin(c.green) + 0.0722 * lin(c.blue)
    }

    private fun contrastRatio(fg: Color, bg: Color): Double {
        val l1 = relativeLuminance(fg)
        val l2 = relativeLuminance(bg)
        return (max(l1, l2) + 0.05) / (min(l1, l2) + 0.05)
    }

    @Test
    fun allSixPalettesMeetReadableContrastForAccentGreenRedAndText() {
        for (p in ALL_PALETTES) {
            val accentRatio = contrastRatio(p.accentInk, p.accent)
            assertTrue("${p.id}: accentInk on accent contrast=${"%.2f".format(accentRatio)} < 4.5", accentRatio >= 4.5)

            val greenRatio = contrastRatio(p.greenInk, p.green)
            assertTrue("${p.id}: greenInk on green contrast=${"%.2f".format(greenRatio)} < 4.5", greenRatio >= 4.5)

            val redRatio = contrastRatio(Color.White, p.red)
            assertTrue("${p.id}: white on red contrast=${"%.2f".format(redRatio)} < 4.5", redRatio >= 4.5)

            val t1Ratio = contrastRatio(p.t1, p.s1)
            assertTrue("${p.id}: t1 on s1 contrast=${"%.2f".format(t1Ratio)} < 7.0", t1Ratio >= 7.0)

            val t2Ratio = contrastRatio(p.t2, p.s1)
            assertTrue("${p.id}: t2 on s1 contrast=${"%.2f".format(t2Ratio)} < 4.5", t2Ratio >= 4.5)
        }
        // Explicitly verify the two historically broken palettes (Paper greenInk & Hinoki accentInk)
        assertEquals(Color.White, PaperPalette.greenInk)
        assertNotEquals(Color.White, HinokiPalette.accentInk)
    }

    /** The key vault and encryption sheets keep their own look: they are not covered here. */
    private fun withoutEncryptionSheets(src: String): String =
        listOf("fun E2eeVaultCard(", "private fun E2eeSessionBottomSheet(").fold(src) { text, start ->
            val from = text.indexOf(start)
            if (from < 0) text else text.removeRange(from, text.indexOf("\n}\n", from))
        }

    @Test
    fun noHardcodedUnsafeContrastOnGreenAccentOrRedHiButtons() {
        val uiRoot = File(findMainDir(), "java/gg/rooftop/Rooftop/ui")
        val files = uiRoot.walkTopDown().filter { it.isFile && it.extension == "kt" }.toList()

        val redHiButtons = files.filter { withoutEncryptionSheets(it.readText()).contains("containerColor = p.redHi") }.map { it.name }
        assertTrue("Buttons must use p.red (not pastel p.redHi) as containerColor; offenders=$redHiButtons", redHiButtons.isEmpty())

        val blackOnGreen = files.filter { src ->
            val t = withoutEncryptionSheets(src.readText())
            t.contains("containerColor = p.green, contentColor = Color(") ||
                t.contains("Badge(containerColor = p.green) { Text(\"\$crates\", color = Color.Black)")
        }.map { it.name }
        assertTrue("Green surfaces must use p.greenInk for Paper readability; offenders=$blackOnGreen", blackOnGreen.isEmpty())

        val whiteOnAccentButtons = files.filter { src ->
            src.name != "AuthScreen.kt" && withoutEncryptionSheets(src.readText()).contains("containerColor = p.accent, contentColor = Color.White")
        }.map { it.name }
        assertTrue("Accent buttons must use p.accentInk for Hinoki readability; offenders=$whiteOnAccentButtons", whiteOnAccentButtons.isEmpty())
    }

    @Test
    fun spanishLatinAmericaLocaleEs419IsSupportedAndResolved() {
        val codes = APP_LANGUAGES.map { it.code }
        assertEquals(11, codes.size)
        assertTrue("APP_LANGUAGES must include es-419", codes.contains("es-419"))
        assertTrue("APP_LANGUAGES must include es", codes.contains("es"))

        val esSpain = stringsFor("es")
        val esEs = stringsFor("es-ES")
        val es419 = stringsFor("es-419")
        val esMx = stringsFor("es-MX")
        val esAr = stringsFor("es_AR")

        assertEquals(esSpain, esEs)
        assertEquals(es419, esMx)
        assertEquals(es419, esAr)
        assertNotEquals("es-419 must differ from Spain Spanish", esSpain.addFriend, es419.addFriend)
        assertEquals("Agregar amigo", es419.addFriend)
        assertEquals("Añadir amigo", esSpain.addFriend)

        assertEquals("es", AppPrefs.defaultDeviceLang(Locale.forLanguageTag("es-ES")))
        assertEquals("es", AppPrefs.defaultDeviceLang(Locale.forLanguageTag("es")))
        assertEquals("es-419", AppPrefs.defaultDeviceLang(Locale.forLanguageTag("es-MX")))
        assertEquals("es-419", AppPrefs.defaultDeviceLang(Locale.forLanguageTag("es-AR")))
        assertEquals("es-419", AppPrefs.defaultDeviceLang(Locale.forLanguageTag("es-419")))
        assertEquals("pt-PT", AppPrefs.defaultDeviceLang(Locale.forLanguageTag("pt-PT")))
        assertEquals("pt", AppPrefs.defaultDeviceLang(Locale.forLanguageTag("pt-BR")))
    }

    @Test
    fun snackbarHostCoversAuthTabbedScaffoldAndRepeatedToasts() {
        val appSrc = File(findMainDir(), "java/gg/rooftop/Rooftop/ui/RooftopApp.kt").readText()
        val vmSrc = File(findMainDir(), "java/gg/rooftop/Rooftop/ui/RooftopViewModel.kt").readText()

        assertTrue("RooftopUiState must sequence toasts with toastSeq", vmSrc.contains("val toastSeq: Long = 0L"))
        assertTrue("RooftopApp must launch snackbar effect on ui.toastSeq", appSrc.contains("LaunchedEffect(ui.toastSeq)"))
        assertTrue("Tabbed Scaffold must mount snackbarHost above bottomBar", appSrc.contains("snackbarHost = {"))
        val authBlock = appSrc.substringAfter("if (ui.authStep != AuthStep.READY)").substringBefore("val inTabbedScaffold")
        assertTrue("AuthScreen branch must also mount RooftopSnackbarHost", authBlock.contains("RooftopSnackbarHost("))
    }

    @Test
    fun aMessageThatEndsNeverTakesAwayTheNextOne() {
        val first = RooftopUiState().withToast("one")
        val second = first.withToast("two")
        assertEquals("two", second.withoutToast(first.toastSeq).toastMessage)
        assertNull(second.withoutToast(second.toastSeq).toastMessage)
        val again = first.withToast("one")
        assertNotEquals("The same message twice must show twice", first.toastSeq, again.toastSeq)
        val retry = RooftopUiState().withToast("no answer") {}
        assertNotNull(retry.toastRetry)
        assertNull("« Retry » goes with its message", retry.withToast("two").toastRetry)
        assertNull(retry.withoutToast(retry.toastSeq).toastRetry)
    }

    @Test
    fun anEmptyListSaysWhyItIsEmpty() {
        val s = stringsFor("fr")
        assertEquals(s.loading, emptyListNotice(ListLoad.LOADING, s))
        assertEquals(s.offlineTitle, emptyListNotice(loadOf(null), s))
        assertEquals(s.noResults, emptyListNotice(loadOf(emptyList<String>()), s))
    }

    @Test
    fun modalBottomSheetsHandleScrollAndInsetsProperly() {
        val lookSrc = File(findMainDir(), "java/gg/rooftop/Rooftop/ui/screens/LookScreen.kt").readText()
        val chatSrc = File(findMainDir(), "java/gg/rooftop/Rooftop/ui/screens/ChatScreens.kt").readText()

        assertTrue("The look page and its language lists must scroll and keep clear of the keyboard", lookSrc.contains("verticalScroll(") && lookSrc.contains("LazyColumn(") && lookSrc.contains("imePadding()"))

        val actionSheet = chatSrc.substringAfter("actionTarget?.let { target ->").substringBefore("reportTarget?.let")
        assertTrue("Message action sheet must be scrollable", actionSheet.contains("verticalScroll(") && actionSheet.contains("navigationBarsPadding()"))
    }
}
