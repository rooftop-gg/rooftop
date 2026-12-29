package gg.rooftop.Rooftop

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import gg.rooftop.Rooftop.core.crypto.VOICE_MLS_SUITE
import gg.rooftop.Rooftop.core.net.AndroidErrorReporter
import gg.rooftop.Rooftop.voice.LiveKitVoiceEngine
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Test
import org.junit.runner.RunWith

/** The first call of a process, before anything else loaded WebRTC. Only proves it when this class runs alone. */
@RunWith(AndroidJUnit4::class)
class VoiceFirstCallAndroidTest {

    @Test
    fun theFirstEncryptedCallOfTheProcessGoesPastItsEncryption() {
        // Nothing of this test is reported.
        AndroidErrorReporter.updateFrontUrl("http://127.0.0.1:9")
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
        var stopped = false
        lateinit var engine: LiveKitVoiceEngine
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        instrumentation.runOnMainSync {
            engine = LiveKitVoiceEngine(
                context = instrumentation.targetContext,
                scope = scope,
                onStateSynced = { _, _, _ -> },
                onMlsOutbound = { _, _, _ -> true },
                onLeaveRequested = {},
                onCryptoUnavailable = { stopped = true },
            )
            // Nobody listens there: the encryption then the room are made before the connection is even tried.
            engine.connectMedia("http://127.0.0.1:9", "ws://127.0.0.1:9", "token", "m-alice", "http://127.0.0.1:9", VOICE_MLS_SUITE)
        }
        try {
            runBlocking {
                withTimeout(30_000L) { while (!stopped && engine.room == null) delay(50L) }
            }
            assertFalse("The call stopped for want of encryption", stopped)
            assertNotNull("The call had no room", engine.room)
        } finally {
            instrumentation.runOnMainSync { engine.leave() }
            scope.cancel()
        }
    }
}
