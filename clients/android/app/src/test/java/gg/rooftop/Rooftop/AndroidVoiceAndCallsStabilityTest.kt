package gg.rooftop.Rooftop

import android.Manifest
import android.media.AudioDeviceInfo
import gg.rooftop.Rooftop.ui.VoiceSwitchCleanup
import gg.rooftop.Rooftop.ui.canProceedWithVoicePermissions
import gg.rooftop.Rooftop.ui.components.callLine
import gg.rooftop.Rooftop.voice.LiveVoiceState
import gg.rooftop.Rooftop.ui.i18n.APP_LANGUAGES
import gg.rooftop.Rooftop.ui.i18n.stringsFor
import gg.rooftop.Rooftop.ui.mutedOnMove
import gg.rooftop.Rooftop.ui.planVoiceSwitch
import gg.rooftop.Rooftop.voice.shouldSendVoiceActivity
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * Regression guardrails of the voice rooms and calls: mic permissions enforcement,
 * DM <-> Server voice switching cleanup, reconnect resume flag, AFK voiceActivity heartbeat,
 * CallMoved / PlaceEvent.Moved handling, and wired headset audio routing.
 */
class AndroidVoiceAndCallsStabilityTest {

    private fun findMainDir(): File {
        val candidates = listOf(File("src/main"), File("app/src/main"), File("clients/android/app/src/main"))
        return candidates.firstOrNull { it.isDirectory }
            ?: throw AssertionError("Could not locate android/app/src/main")
    }

    @Test
    fun micPermissionMustBeGrantedToProceedWhileBluetoothIsOptional() {
        assertFalse(canProceedWithVoicePermissions(hasMicNow = false, grantResults = emptyMap()))
        assertFalse(
            canProceedWithVoicePermissions(
                hasMicNow = false,
                grantResults = mapOf(Manifest.permission.RECORD_AUDIO to false, Manifest.permission.BLUETOOTH_CONNECT to true),
            ),
        )
        assertTrue(
            canProceedWithVoicePermissions(
                hasMicNow = false,
                grantResults = mapOf(Manifest.permission.RECORD_AUDIO to true, Manifest.permission.BLUETOOTH_CONNECT to false),
            ),
        )
        assertTrue(canProceedWithVoicePermissions(hasMicNow = true, grantResults = mapOf(Manifest.permission.BLUETOOTH_CONNECT to false)))

        val appSrc = File(findMainDir(), "java/gg/rooftop/Rooftop/ui/RooftopApp.kt").readText()
        assertTrue("RooftopApp must gate pendingVoiceAction on canProceedWithVoicePermissions", appSrc.contains("if (canProceedWithVoicePermissions("))
        assertTrue("RooftopApp must inform user when mic permission is denied", appSrc.contains("strings.parity.micPermissionRequired"))
    }

    @Test
    fun voiceSwitchPlansCleanTeardownBetweenDmAndServerCalls() {
        // DM -> Server must leave Home call
        assertEquals(
            VoiceSwitchCleanup(sameTarget = false, leaveHomeCall = true, leavePlaceVoice = false, disconnectPlaceSocket = false),
            planVoiceSwitch(
                currentlyActive = true,
                currentInHome = true,
                currentBase = "https://rooftop.gg",
                currentTarget = "u-alice",
                nextInHome = false,
                nextBase = "https://hub.rooftop.gg",
                nextTarget = "v-lounge",
            ),
        )

        // Server -> DM must send setVoice(null) and disconnect place voice socket
        assertEquals(
            VoiceSwitchCleanup(sameTarget = false, leaveHomeCall = false, leavePlaceVoice = true, disconnectPlaceSocket = true),
            planVoiceSwitch(
                currentlyActive = true,
                currentInHome = false,
                currentBase = "https://hub.rooftop.gg",
                currentTarget = "v-lounge",
                nextInHome = true,
                nextBase = "https://rooftop.gg",
                nextTarget = "u-alice",
            ),
        )

        // Server A -> Server B must release seat on Server A
        assertEquals(
            VoiceSwitchCleanup(sameTarget = false, leaveHomeCall = false, leavePlaceVoice = true, disconnectPlaceSocket = false),
            planVoiceSwitch(
                currentlyActive = true,
                currentInHome = false,
                currentBase = "https://hub.rooftop.gg",
                currentTarget = "v-lounge",
                nextInHome = false,
                nextBase = "https://other.rooftop.gg",
                nextTarget = "v-raid",
            ),
        )

        // Same room tap simply re-opens voice screen without reconnecting
        assertEquals(
            VoiceSwitchCleanup(sameTarget = true),
            planVoiceSwitch(
                currentlyActive = true,
                currentInHome = false,
                currentBase = "https://hub.rooftop.gg",
                currentTarget = "v-lounge",
                nextInHome = false,
                nextBase = "https://hub.rooftop.gg",
                nextTarget = "v-lounge",
            ),
        )
    }

    @Test
    fun aBluetoothSpeakerForMusicIsNotAHeadset() {
        assertFalse(AudioRoutePlugin.isCallHeadset(AudioDeviceInfo.TYPE_BLUETOOTH_A2DP, true))
        assertFalse(AudioRoutePlugin.isCallHeadset(AudioDeviceInfo.TYPE_BUILTIN_SPEAKER, true))
        assertTrue(AudioRoutePlugin.isCallHeadset(AudioDeviceInfo.TYPE_BLUETOOTH_SCO, true))
        assertFalse("Bluetooth not allowed", AudioRoutePlugin.isCallHeadset(AudioDeviceInfo.TYPE_BLUETOOTH_SCO, false))
        assertTrue(AudioRoutePlugin.isCallHeadset(AudioDeviceInfo.TYPE_WIRED_HEADSET, false))
    }

    @Test
    fun movedIntoAListeningRoomTheMicGoesOff() {
        assertEquals(true, mutedOnMove("v1", "v2", afk = false, muteOnJoin = true, muted = false))
        assertEquals(true, mutedOnMove("v1", "v2", afk = true, muteOnJoin = false, muted = false))
        assertEquals("Our own mute is kept", true, mutedOnMove("v1", "v2", afk = false, muteOnJoin = false, muted = true))
        assertEquals(false, mutedOnMove("v1", "v2", afk = false, muteOnJoin = false, muted = false))
    }

    @Test
    fun movedWhereWeAlreadyAreNothingStartsOver() {
        assertNull(mutedOnMove("v1", "v1", afk = false, muteOnJoin = true, muted = false))
    }

    @Test
    fun voiceActivityHeartbeatRespectsThrottleMuteDeafenAndServerOnlyScope() {
        assertTrue(shouldSendVoiceActivity(nowMs = 10_000L, lastSentMs = 0L, isDmCall = false, muted = false, deafened = false))
        assertFalse(shouldSendVoiceActivity(nowMs = 15_000L, lastSentMs = 10_000L, isDmCall = false, muted = false, deafened = false))
        assertTrue(shouldSendVoiceActivity(nowMs = 25_000L, lastSentMs = 10_000L, isDmCall = false, muted = false, deafened = false))
        assertFalse("DM calls do not send server AFK voice_activity", shouldSendVoiceActivity(nowMs = 30_000L, lastSentMs = 0L, isDmCall = true, muted = false, deafened = false))
        assertFalse("Muted mic must not send voice_activity", shouldSendVoiceActivity(nowMs = 30_000L, lastSentMs = 0L, isDmCall = false, muted = true, deafened = false))
        assertFalse("Deafened state must not send voice_activity", shouldSendVoiceActivity(nowMs = 30_000L, lastSentMs = 0L, isDmCall = false, muted = false, deafened = true))
    }

    @Test
    fun resumeMovedAndWiredRouteGuardsAreInPlace() {
        val main = findMainDir()
        val engineSrc = File(main, "java/gg/rooftop/Rooftop/voice/LiveKitVoiceEngine.kt").readText()
        assertTrue("LiveKitVoiceEngine must respect external wired/BT headset on join", engineSrc.contains("AudioRoutePlugin.applyInitialRoute("))
        assertTrue("LiveKitVoiceEngine must notify local voice activity for AFK", engineSrc.contains("notifyLocalVoiceActivity()"))

        val vmSrc = File(main, "java/gg/rooftop/Rooftop/ui/RooftopViewModel.kt").readText()
        val sync = vmSrc.substringAfter("private fun syncVoiceStateToServer(").substringBefore("\n    }\n")
        assertEquals("A mute or a reconnect never takes the call from another device", 2, Regex("resume = true").findAll(sync).count())
        assertTrue("ViewModel must send voicePlaceSocket.voiceActivity() for AFK", vmSrc.contains("voicePlaceSocket.voiceActivity()"))
        assertTrue("ViewModel must handle PlaceEvent.Moved", vmSrc.contains("is PlaceEvent.Moved ->"))
        assertTrue("CallMoved must also handle empty withId fallback", vmSrc.contains("evt.withId.isBlank() || voiceTargetChannel == evt.withId"))

        val audioSrc = File(main, "java/gg/rooftop/Rooftop/AudioRoutePlugin.java").readText()
        assertTrue("AudioRoutePlugin must expose applyInitialRoute", audioSrc.contains("applyInitialRoute(boolean defaultSpeaker)"))
        assertTrue("AudioRoutePlugin must auto-switch to wired headset when plugged mid-call", audioSrc.contains("Intent.ACTION_HEADSET_PLUG.equals(intent.getAction())"))

        for (lang in APP_LANGUAGES) {
            val s = stringsFor(lang.code)
            assertTrue("${lang.code} wiredHeadset must be non-blank", s.parity.wiredHeadset.isNotBlank())
            assertEquals("the call names a wired headset", "Hub · ${s.parity.wiredHeadset}", LiveVoiceState(active = true, subtitle = "Hub", audioRoute = "wired").callLine(s))
            assertTrue("${lang.code} micPermissionRequired must be non-blank", s.parity.micPermissionRequired.isNotBlank())
        }
    }
}
