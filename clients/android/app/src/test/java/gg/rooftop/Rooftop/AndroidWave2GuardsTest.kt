package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.core.model.AccountInfo
import gg.rooftop.Rooftop.core.model.AccountPrefs
import gg.rooftop.Rooftop.core.model.fontScaleToPx
import gg.rooftop.Rooftop.core.model.fontSizePxToScale
import gg.rooftop.Rooftop.core.net.CompletableSignal
import gg.rooftop.Rooftop.core.net.FOREGROUND_PING_FRESH_MS
import gg.rooftop.Rooftop.core.net.awaitComeBackOrWake
import gg.rooftop.Rooftop.core.net.needsForegroundProbe
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class AndroidWave2GuardsTest {

    private fun findMainDir(): File {
        val candidates = listOf(File("src/main"), File("app/src/main"), File("clients/android/app/src/main"))
        return candidates.firstOrNull { it.isDirectory }
            ?: throw AssertionError("Could not locate android/app/src/main")
    }

    @Test
    fun accountPrefsRoundTripAndFontScaleMappingStayConsistent() {
        val json = Json { ignoreUnknownKeys = true }
        val decoded = json.decodeFromString<AccountInfo>(
            """{"signedIn":true,"name":"Capponuts","lang":"fr","prefs":{"theme":"ruri","fontSize":16,"chatStyleView":"subtle","ambiance":"pluie"}}"""
        )
        assertEquals(AccountPrefs(theme = "ruri", fontSize = 16, chatStyleView = "subtle", ambiance = "pluie"), decoded.prefs)

        for (px in listOf(12, 14, 16, 18, 20)) {
            assertEquals("px=$px round-trips via Android fontScale", px, fontScaleToPx(fontSizePxToScale(px)))
        }
    }

    @Test
    fun voiceRoomEmbedsWebcamInParticipantTileAndSupportsFullscreenStream() {
        val voice = File(findMainDir(), "java/gg/rooftop/Rooftop/ui/screens/VoiceRoomScreen.kt").readText()
        assertTrue(
            "Local camera must only show fallback box when self is not yet in the participant grid",
            voice.contains("voice.cameraOn && voice.localVideoTrack != null && !selfShownInGrid"),
        )
        assertTrue(
            "Voice room must embed tileVideoTrack directly inside participant cards",
            voice.contains("tile.isSelf && voice.cameraOn && voice.localVideoTrack != null"),
        )
        assertTrue(
            "Voice room must expose fullscreen viewer Dialog with pinch/double-tap zoom and landscape support",
            voice.contains("private fun FullscreenVideoDialog(") &&
                voice.contains("Icons.Rounded.Fullscreen") &&
                voice.contains("SCREEN_ORIENTATION_SENSOR_LANDSCAPE") &&
                voice.contains("detectTransformGestures"),
        )
        assertTrue(
            "Voice room header renders room picture when channel image is set",
            voice.contains("activeVoiceChannel?.image"),
        )
    }

    @Test
    fun serverVoiceRoomsExposeNoLinkedChatConversation() {
        val voice = File(findMainDir(), "java/gg/rooftop/Rooftop/ui/screens/VoiceRoomScreen.kt").readText()
        assertTrue(
            "VoiceRoomScreen chat button must only appear for DM calls",
            voice.contains("onChat = onOpenChat.takeIf { voice.isDmCall }"),
        )
        val servers = File(findMainDir(), "java/gg/rooftop/Rooftop/ui/screens/ServersScreen.kt").readText()
        val voiceRow = servers.substringAfter("private fun VoiceChannelRow(").substringBefore("@Composable")
        assertFalse(
            "VoiceChannelRow must not offer a voice-linked text chat button",
            voiceRow.contains("ch.textId") || voiceRow.contains("onOpenText"),
        )
        val app = File(findMainDir(), "java/gg/rooftop/Rooftop/ui/RooftopApp.kt").readText()
        val openChatBlock = app.substringAfter("onOpenChat = {").substringBefore("),")
        assertFalse(
            "RooftopApp voice onOpenChat must not open server voice effectiveTextId",
            openChatBlock.contains("effectiveTextId"),
        )
    }

    @Test
    fun foregroundResumeWakesReconnectBackoffAndProbesStaleSockets() = runBlocking {
        assertFalse(needsForegroundProbe(nowMs = 10_000L, lastInboundAtMs = 8_500L))
        assertTrue(needsForegroundProbe(nowMs = 10_000L, lastInboundAtMs = 10_000L - FOREGROUND_PING_FRESH_MS))
        assertTrue(needsForegroundProbe(nowMs = 10_000L, lastInboundAtMs = 0L))

        val wake = CompletableSignal()
        val start = System.currentTimeMillis()
        launch { wake.complete() }
        val woken = awaitComeBackOrWake(15_000L, wake)
        val elapsed = System.currentTimeMillis() - start
        assertTrue("Foreground wake must interrupt backoff sleep immediately", woken)
        assertTrue("Wake elapsed=${elapsed}ms must be well below 15s backoff", elapsed < 2_000L)

        val vm = File(findMainDir(), "java/gg/rooftop/Rooftop/ui/RooftopViewModel.kt").readText()
        val fg = vm.substringAfter("fun setAppForeground(").substringBefore("fun showToast(")
        assertTrue(fg.contains("homeSocket.onForegroundResume()"))
        assertTrue(fg.contains("viewPlaceSocket.onForegroundResume()"))
        assertTrue(fg.contains("voicePlaceSocket.onForegroundResume()"))
    }

    @Test
    fun chatComposerKeepsTextStyleButtonCompactSoInputFieldStaysWide() {
        val chat = File(findMainDir(), "java/gg/rooftop/Rooftop/ui/screens/ChatScreens.kt").readText()
        val composer = chat.substringAfter("// Native Composer Bar").substringBefore("BasicTextField(")
        assertFalse(
            "Left composer controls must not use Material3 IconButton (which pads to 48dp each and squeezes the input)",
            composer.contains("IconButton("),
        )
        assertTrue("Aa text style trigger must stay compact (width = 28.dp, 12.sp)", composer.contains("width = 28.dp") && composer.contains("fontSize = 12.sp"))
        assertTrue("GIF picker button hides while typing to maximize typing space", composer.contains("if (composerText.isEmpty())"))
    }
}
