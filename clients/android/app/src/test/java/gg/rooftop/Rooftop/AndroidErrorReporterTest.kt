package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.core.net.AndroidErrorReporter
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.io.BufferedReader
import java.io.File
import java.io.InputStreamReader
import java.net.ConnectException
import java.net.InetAddress
import java.net.ServerSocket
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

class AndroidErrorReporterTest {

    @Before
    fun setUp() {
        AndroidErrorReporter.resetForTests()
    }

    @After
    fun tearDown() {
        AndroidErrorReporter.resetForTests()
    }

    @Test
    fun scrubsTokensEmailsUrlsAndDevicePaths() {
        val raw = "Failed https://new.rooftop.gg/api/home?token=secret123#rk=abc " +
            "Bearer eyJhbGciOiJIUzI1NiJ9.payload12345.sig987654321 " +
            "user=alice@example.com path=/data/user/0/gg.rooftop.Rooftop/files/vault.db\r\nnext"
        val clean = AndroidErrorReporter.scrubMessage(raw)

        assertFalse("Must strip URL query/fragment secrets", clean.contains("secret123"))
        assertFalse("Must strip URL hash room keys", clean.contains("rk=abc"))
        assertTrue("Must keep origin/path", clean.contains("https://new.rooftop.gg/api/home"))
        assertFalse("Must redact Bearer JWT", clean.contains("eyJhbGciOiJIUzI1NiJ9"))
        assertTrue("Must show Bearer placeholder", clean.contains("Bearer [redacted]"))
        assertFalse("Must redact emails", clean.contains("alice@example.com"))
        assertTrue("Must replace email", clean.contains("[email]"))
        assertFalse("Must redact device paths", clean.contains("vault.db"))
        assertTrue("Must replace path", clean.contains("[path]"))
        assertFalse("Must strip newlines", clean.contains('\n') || clean.contains('\r'))
    }

    @Test
    fun extractsFirstRooftopStackFrame() {
        val ex = IllegalStateException("broken state")
        ex.stackTrace = arrayOf(
            StackTraceElement("io.livekit.android.Room", "connect", "Room.kt", 88),
            StackTraceElement("gg.rooftop.Rooftop.voice.LiveKitVoiceEngine", "connectMedia", "LiveKitVoiceEngine.kt", 192),
            StackTraceElement("gg.rooftop.Rooftop.ui.RooftopViewModel", "joinVoice", "RooftopViewModel.kt", 1180),
        )
        assertEquals("LiveKitVoiceEngine.kt:192", AndroidErrorReporter.firstRooftopFrame(ex))
        val formatted = AndroidErrorReporter.formatReportMessage("livekit_connect_failed", ex)
        assertNotNull(formatted)
        assertTrue(formatted!!.contains("LiveKitVoiceEngine.kt:192"))
        assertTrue(formatted.length <= 396)
    }

    @Test
    fun filtersTransientNetworkErrorsButKeepsRealBugs() {
        assertTrue(AndroidErrorReporter.isTransientNetwork(UnknownHostException("Unable to resolve host"), "ws_fail"))
        assertTrue(AndroidErrorReporter.isTransientNetwork(SocketTimeoutException("timeout"), "ws_fail"))
        assertTrue(AndroidErrorReporter.isTransientNetwork(ConnectException("ECONNREFUSED"), "ws_fail"))
        assertTrue(AndroidErrorReporter.isTransientNetwork(null, "java.io.IOException: SERVICE_NOT_AVAILABLE"))
        assertTrue(
            AndroidErrorReporter.isTransientNetwork(
                java.io.IOException(java.util.concurrent.ExecutionException(java.io.IOException("TOO_MANY_REGISTRATIONS"))),
                "fcm_token_failed",
            ),
        )
        assertTrue(AndroidErrorReporter.isTransientNetwork(java.io.IOException("AUTHENTICATION_FAILED"), "fcm_token_failed"))

        assertFalse(AndroidErrorReporter.isTransientNetwork(UnsatisfiedLinkError("nativeCreateFrameCryptorKeyProvider"), "android_voice_e2ee"))
        assertFalse(AndroidErrorReporter.isTransientNetwork(IllegalStateException("MLS group corrupted"), "voice_mls_failed"))
        assertFalse(AndroidErrorReporter.isTransientNetwork(NullPointerException("unexpected null"), "render_crash"))
    }

    @Test
    fun deduplicatesIdenticalErrorsWithinTenMinutes() {
        var now = 1_000_000L
        AndroidErrorReporter.clockMs = { now }

        assertTrue(AndroidErrorReporter.takeDedupSlot("android_voice", "livekit_connect_failed: boom"))
        assertFalse(AndroidErrorReporter.takeDedupSlot("android_voice", "livekit_connect_failed: boom"))
        assertTrue(AndroidErrorReporter.takeDedupSlot("android_push", "push_decrypt_failed: bad tag"))

        now += 600_001L
        assertTrue(AndroidErrorReporter.takeDedupSlot("android_voice", "livekit_connect_failed: boom"))
    }

    @Test
    fun blocksLoopbackHostsOutsideTestsAndAllowsHttpsFront() {
        assertTrue(AndroidErrorReporter.shouldReportToFront("https://new.rooftop.gg"))
        assertFalse(AndroidErrorReporter.shouldReportToFront("http://127.0.0.1:8787"))
        assertFalse(AndroidErrorReporter.shouldReportToFront("http://localhost:3000"))
        assertFalse(AndroidErrorReporter.shouldReportToFront("http://10.0.2.2:8787"))
        assertFalse(AndroidErrorReporter.shouldReportToFront("http://new.rooftop.gg"))

        AndroidErrorReporter.allowLoopbackForTests = true
        assertTrue(AndroidErrorReporter.shouldReportToFront("http://127.0.0.1:8787"))
    }

    @Test
    fun filtersBenignServerCodesAndReportsUnexpectedOnes() {
        assertTrue(AndroidErrorReporter.isBenignServerErrorCode("slow"))
        assertTrue(AndroidErrorReporter.isBenignServerErrorCode("rate_limit"))
        assertTrue(AndroidErrorReporter.isBenignServerErrorCode("blocked"))
        for (code in listOf("private_room", "no_guests", "banned_room", "call_full", "no_media", "call_moved", "slow_down", "friends", "nobody", "pins_max")) {
            assertTrue("$code is a refusal, not a fault", AndroidErrorReporter.isBenignServerErrorCode(code))
        }
        assertFalse(AndroidErrorReporter.isBenignServerErrorCode("bad"))
        assertFalse(AndroidErrorReporter.isBenignServerErrorCode("internal_error"))
        assertFalse(AndroidErrorReporter.isBenignServerErrorCode("e2ee_protocol_mismatch"))
    }

    @Test
    fun postsExactServerContractPayloadToApiReport() {
        val capturedRequestLine = AtomicReference<String>()
        val capturedContentType = AtomicReference<String>()
        val capturedOrigin = AtomicReference<String>()
        val capturedBody = AtomicReference<String>()
        val latch = CountDownLatch(1)

        val server = ServerSocket(0, 1, InetAddress.getByName("127.0.0.1"))
        val worker = Thread {
            server.use { srv ->
                srv.accept().use { sock ->
                    val reader = BufferedReader(InputStreamReader(sock.getInputStream(), Charsets.UTF_8))
                    capturedRequestLine.set(reader.readLine())
                    var contentLength = 0
                    while (true) {
                        val line = reader.readLine() ?: break
                        if (line.isEmpty()) break
                        val idx = line.indexOf(':')
                        if (idx > 0) {
                            val name = line.substring(0, idx).trim().lowercase()
                            val value = line.substring(idx + 1).trim()
                            if (name == "content-type") capturedContentType.set(value)
                            if (name == "origin") capturedOrigin.set(value)
                            if (name == "content-length") contentLength = value.toIntOrNull() ?: 0
                        }
                    }
                    val buf = CharArray(contentLength)
                    var read = 0
                    while (read < contentLength) {
                        val n = reader.read(buf, read, contentLength - read)
                        if (n <= 0) break
                        read += n
                    }
                    capturedBody.set(String(buf, 0, read))
                    sock.getOutputStream().write("HTTP/1.1 204 No Content\r\nContent-Length: 0\r\n\r\n".toByteArray())
                    sock.getOutputStream().flush()
                    latch.countDown()
                }
            }
        }
        worker.isDaemon = true
        worker.start()

        val payload = AndroidErrorReporter.buildPayloadJson(
            where = "android_crash",
            message = "IllegalStateException: test boom (MainActivity.kt:42)",
            version = "2843",
        )
        val ok = AndroidErrorReporter.postSyncForTests("http://127.0.0.1:${server.localPort}", payload)

        assertTrue("HTTP POST to /api/report must succeed", ok)
        assertTrue("Mock server must receive request", latch.await(5, TimeUnit.SECONDS))
        assertEquals("POST /api/report HTTP/1.1", capturedRequestLine.get())
        assertTrue(capturedContentType.get().orEmpty().startsWith("text/plain"))
        assertNull("Native client must omit Origin header", capturedOrigin.get())

        val parsed = JSONObject(capturedBody.get()!!)
        assertEquals("android_crash", parsed.getString("where"))
        assertEquals("android-native", parsed.getString("system"))
        assertEquals("2843", parsed.getString("version"))
        assertEquals("IllegalStateException: test boom (MainActivity.kt:42)", parsed.getString("message"))
    }

    @Test
    fun memoryTakenBackFromAnUnusedAppIsNotAnError() {
        val cached = android.app.ActivityManager.RunningAppProcessInfo.IMPORTANCE_CACHED
        assertNull(AndroidErrorReporter.classifyProcessExitReason(android.app.ApplicationExitInfo.REASON_LOW_MEMORY, cached))
        assertEquals("android_oom", AndroidErrorReporter.classifyProcessExitReason(android.app.ApplicationExitInfo.REASON_LOW_MEMORY, 125))
        // Cached memory reclaim under REASON_EXCESSIVE_RESOURCE_USAGE is normal OS housekeeping, not an OOM crash.
        assertNull(AndroidErrorReporter.classifyProcessExitReason(android.app.ApplicationExitInfo.REASON_EXCESSIVE_RESOURCE_USAGE, cached))
        // Real background CPU burn kills must still be surfaced so regressions are caught.
        assertEquals(
            "android_cpu_kill",
            AndroidErrorReporter.classifyProcessExitReason(
                android.app.ApplicationExitInfo.REASON_EXCESSIVE_RESOURCE_USAGE,
                cached,
                "[EXCESSIVE CPU USAGE] excessive cpu 14150 during 300127",
            ),
        )
        assertEquals("android_anr", AndroidErrorReporter.classifyProcessExitReason(android.app.ApplicationExitInfo.REASON_ANR, cached))
    }

    @Test
    fun aStopForTooMuchComputingIsOneErrorWhateverItsMeasures() {
        fun said(description: String) = AndroidErrorReporter.formatHistoricalExitMessage("android_cpu_kill", 0, 400, 0L, 190464L, description, null)
        val one = said("[EXCESSIVE CPU USAGE] excessive cpu 17830 during 300125 dur=1138817 limit=2")
        assertEquals("imp=400 | pss=0MB | rss=186MB | [EXCESSIVE CPU USAGE] excessive cpu N during N dur=N limit=2", one)
        assertEquals(one, said("[EXCESSIVE CPU USAGE] excessive cpu 9120 during 300127 dur=1500020 limit=2"))
    }

    @Test
    fun historicalExitReasonsMapNativeCrashAnrAndOomOnly() {
        assertEquals("android_native_crash", AndroidErrorReporter.classifyProcessExitReason(android.app.ApplicationExitInfo.REASON_CRASH_NATIVE, 100))
        assertEquals("android_anr", AndroidErrorReporter.classifyProcessExitReason(android.app.ApplicationExitInfo.REASON_ANR, 100))
        assertEquals("android_oom", AndroidErrorReporter.classifyProcessExitReason(android.app.ApplicationExitInfo.REASON_LOW_MEMORY, 100))
        assertEquals("android_oom", AndroidErrorReporter.classifyProcessExitReason(android.app.ApplicationExitInfo.REASON_EXCESSIVE_RESOURCE_USAGE, 100))
        assertNull(AndroidErrorReporter.classifyProcessExitReason(android.app.ApplicationExitInfo.REASON_EXIT_SELF, 100))
        assertNull(AndroidErrorReporter.classifyProcessExitReason(android.app.ApplicationExitInfo.REASON_USER_REQUESTED, 100))

        val formatted = AndroidErrorReporter.formatHistoricalExitMessage(
            where = "android_native_crash",
            status = 11,
            importance = 100,
            pssKb = 184320L,
            rssKb = 245760L,
            description = "Fatal signal 11 in /data/user/0/gg.rooftop.Rooftop/lib/librooftop_crypto.so",
            traceHead = "#00 pc 0x1234 librooftop_crypto.so",
        )
        assertTrue(formatted.contains("sig=11"))
        assertTrue(formatted.contains("pss=180MB"))
        assertTrue(formatted.contains("at=#00 pc 0x1234 librooftop_crypto.so"))
        assertFalse(formatted.contains("/data/user/0/"))
    }

    @Test
    fun securityGuardNoDirectZenhookUrlInAndroidSources() {
        val candidates = listOf(
            File("src/main"),
            File("app/src/main"),
            File("clients/android/app/src/main"),
        )
        val mainDir = candidates.firstOrNull { it.isDirectory }
        assertNotNull("Could not locate android/app/src/main", mainDir)
        val offenders = mutableListOf<String>()
        mainDir!!.walkTopDown()
            .filter { it.isFile && (it.extension in setOf("kt", "java", "xml", "json")) }
            .forEach { f ->
                val txt = f.readText()
                if (txt.contains("zenhook.dev", ignoreCase = true)) {
                    offenders.add(f.path)
                }
            }
        assertTrue(
            "APK sources must never embed direct zenhook.dev webhook URLs (route via /api/report): $offenders",
            offenders.isEmpty(),
        )
    }

    @Test
    fun aFrozenAppSaysWhatItsMainThreadWasAt() {
        val trace = """
            ----- pid 4242 at 2026-12-31 08:12:01 -----
            Cmd line: gg.rooftop.Rooftop
            Build fingerprint: 'brand/phone:16/ABC/1:user/release-keys'

            suspend all histogram: Sum: 1ms

            "Signal Catcher" daemon prio=10 tid=6 Runnable
              at dalvik.system.VMStack.getThreadStackTrace(Native method)

            "main" prio=5 tid=1 Blocked
              | group="main" sCount=1 ucsCount=0 flags=1 obj=0x72a1 self=0xb4
              native: #00 pc 0004f0ac  /apex/com.android.runtime/lib64/bionic/libc.so (syscall+28)
              at android.app.SharedPreferencesImpl.awaitLoadedLocked(SharedPreferencesImpl.java:288)
              - waiting to lock <0x0a1b2c3d> (a java.lang.Object) held by thread 12
              at a.One.run(One.java:1)
              at a.Two.run(Two.java:2)
              at a.Three.run(Three.java:3)
              at java.lang.reflect.Method.invoke(Native method)
              at a.Six.run(Six.java:6)
              at gg.rooftop.Rooftop.RooftopApplication.onCreate(RooftopApplication.kt:22)
              at gg.rooftop.Rooftop.Other.onCreate(Other.kt:9)

            "OkHttp secret.example" prio=5 tid=12 Native
              at gg.rooftop.Rooftop.Elsewhere.run(Elsewhere.kt:5)
        """.trimIndent()
        val said = AndroidErrorReporter.mainThreadOf(trace)
        assertEquals("RooftopApplication.onCreate more: Blocked < SharedPreferencesImpl.awaitLoadedLocked:288 < One.run:1 < Two.run:2 < Three.run:3 < Method.invoke", said)
        val msg = AndroidErrorReporter.formatHistoricalExitMessage(
            where = "android_anr", status = 0, importance = 400, pssKb = 101_376, rssKb = 133_120,
            description = "bg anr: Broadcast of Intent { act=com.google.android.c2dm.intent.RECEIVE flg=0x11000010 pkg=gg.rooftop.Rooftop }",
            traceHead = said,
        )
        assertTrue(msg, msg.contains("c2dm.intent.RECEIVE") && msg.contains("at=RooftopApplication.onCreate more: Blocked"))
        // The same freeze on another phone: only what follows "more:" differs, and the server does not group on it.
        val elsewhere = AndroidErrorReporter.mainThreadOf(trace.replace(":288)", ":301)").replace("tid=1 Blocked", "tid=1 Waiting"))
        assertEquals(said?.substringBefore(" more: "), elsewhere?.substringBefore(" more: "))
        // None of our calls: the top one names the freeze.
        assertEquals("MessageQueue.nativePollOnce more: Native < MessageQueue.nativePollOnce", AndroidErrorReporter.mainThreadOf("\"main\" prio=5 tid=1 Native\n  at android.os.MessageQueue.nativePollOnce(Native method)\n"))
        assertEquals(null, AndroidErrorReporter.mainThreadOf("Cmd line: gg.rooftop.Rooftop\n"))
    }
}
