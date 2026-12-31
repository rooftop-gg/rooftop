package gg.rooftop.Rooftop.core.net

import android.app.ActivityManager
import android.app.ApplicationExitInfo
import android.content.Context
import android.content.SharedPreferences
import android.os.Build
import gg.rooftop.Rooftop.BuildConfig
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.ByteArrayOutputStream
import java.io.EOFException
import java.io.InputStream
import java.net.ConnectException
import java.net.NoRouteToHostException
import java.net.SocketException
import java.net.SocketTimeoutException
import java.net.URI
import java.net.UnknownHostException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import javax.net.ssl.SSLException

/**
 * Deduplicated, privacy-scrubbed Android native error and crash reporter routed through Rooftop's
 * server-side `POST {frontUrl}/api/report` -> Zenhook Errors (`ZENHOOK_ERRORS_URL`, `Rooftop · App error`).
 *
 * Security invariants:
 * - Never embeds any external webhook URL in the APK; all reports go through Rooftop's front server.
 * - Strips JWTs, Bearer tokens, URL query/fragment secrets, emails, and device storage paths before sending.
 * - Never reports to loopback/emulator hosts (`127.0.0.1`, `localhost`, `10.0.2.2`) in normal builds.
 * - Persists uncaught crashes synchronously via `SharedPreferences.commit()` and flushes them on next launch.
 */
object AndroidErrorReporter {

    private const val PREFS_NAME = "rooftop.error_reporter"
    private const val KEY_PENDING_CRASH = "pending_crash_json"
    private const val KEY_PENDING_CRASH_AT = "pending_crash_at_ms"
    private const val KEY_LAST_EXIT_TS = "last_exit_info_ts_ms"
    private const val MAX_PENDING_AGE_MS = 7L * 86_400_000L
    private const val SYSTEM_NAME = "android-native"
    private val CRASH_WHERE_TAGS = setOf(
        "android_crash",
        "android_native_crash",
        "android_anr",
        "android_oom",
        "android_cpu_kill",
    )
    private const val DEDUP_WINDOW_MS = 600_000L
    private const val DEDUP_MAX_KEYS = 128
    private const val MAX_MESSAGE_LEN = 396

    private val TEXT_PLAIN = "text/plain; charset=utf-8".toMediaType()
    private val SAFE_WHERE_RE = Regex("^[a-z0-9_.-]{1,40}$", RegexOption.IGNORE_CASE)
    private val CONTROL_CHARS_RE = Regex("[\\x00-\\x1f\\x7f]+")
    private val URL_SECRET_RE = Regex("((?:https?|wss?|rooftop)://[^\\s?#)'\"`]+)[?#][^\\s)'\"`]*", RegexOption.IGNORE_CASE)
    private val BEARER_RE = Regex("\\bBearer\\s+[A-Za-z0-9._~+/=-]{8,}", RegexOption.IGNORE_CASE)
    private val JWT_RE = Regex("\\beyJ[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}\\b")
    private val EMAIL_RE = Regex("\\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\\.[A-Z]{2,}\\b", RegexOption.IGNORE_CASE)
    private val DEVICE_PATH_RE = Regex("/(?:data/user/\\d+|storage/emulated/\\d+|Users|home)/[^\\s)'\"`]+")
    /** The main thread comes among the first ones, after a page or two about the memory. */
    private const val ANR_TRACE_MAX_BYTES = 512 * 1024
    private const val ANR_CALLS = 5
    private val CPU_MEASURE_RE = Regex("(?<!limit=)\\b\\d+\\b")
    private val TRANSIENT_MSG_RE = Regex(
        "\\b(?:ECONNRESET|ENETUNREACH|EHOSTUNREACH|EAI_NODATA|EAI_AGAIN|ETIMEDOUT|ECONNREFUSED|EPIPE)\\b|" +
            "unable to resolve host|failed to connect to|software caused connection abort|" +
            "network is unreachable|host is unreachable|connection reset|socket closed|broken pipe|" +
            "timed out|timeout|service_not_available|missing_instanceid_service|too_many_registrations|authentication_failed",
        RegexOption.IGNORE_CASE,
    )

    private val BENIGN_SERVER_CODES = setOf(
        "slow", "busy", "rate_limit", "ratelimit", "too_fast",
        "not_found", "missing", "already", "already_friends", "blocked",
        "full", "limit", "forbidden", "permission", "denied", "unauthorized",
        "muted", "deafened", "kicked", "banned", "timeout", "timed_out",
        "wrong_password", "password", "expired", "invalid", "name",
        "too_long", "too_short", "empty", "offline", "declined", "cancel", "cancelled",
        "locked", "readonly", "read_only", "private", "closed",
        // What our servers answer to say no (shared/protocol.ts ErrorCode, shared/home.ts HomeError), but « bad ».
        "call_full", "no_media", "call_moved", "slow_down", "detail_required", "name_taken", "banned_room", "private_room",
        "paused", "no_guests", "pins_max", "webhooks_max", "emojis_max", "roles_max", "events_max",
        "nobody", "self", "friends", "unsure", "sound_limit", "request_pending", "request_text_only", "request_too_new",
    )

    private val json = Json { ignoreUnknownKeys = true }

    private val httpClient: OkHttpClient by lazy {
        OkHttpClient.Builder()
            .connectTimeout(5, TimeUnit.SECONDS)
            .readTimeout(5, TimeUnit.SECONDS)
            .writeTimeout(5, TimeUnit.SECONDS)
            .retryOnConnectionFailure(false)
            .build()
    }

    private val executor = Executors.newSingleThreadExecutor { runnable ->
        Thread(runnable, "rooftop-error-reporter").apply { isDaemon = true }
    }

    private val handlerInstalled = AtomicBoolean(false)
    private val dedupSeen = ConcurrentHashMap<String, Long>()

    @Volatile
    private var prefs: SharedPreferences? = null

    @Volatile
    private var frontUrl: String = BuildConfig.ROOFTOP_FRONT_URL.trimEnd('/')

    @Volatile
    private var appVersion: String = BuildConfig.ROOFTOP_VERSION

    @Volatile
    internal var allowLoopbackForTests: Boolean = false

    @Volatile
    internal var clockMs: () -> Long = { System.currentTimeMillis() }

    @JvmStatic
    fun init(
        context: Context,
        frontUrl: String = BuildConfig.ROOFTOP_FRONT_URL,
        version: String = BuildConfig.ROOFTOP_VERSION,
    ) {
        val appCtx = context.applicationContext ?: context
        this.prefs = appCtx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        this.frontUrl = frontUrl.trim().trimEnd('/')
        this.appVersion = version.trim()
        installCrashHandlerOnce()
        flushPendingCrashAsync()
        inspectHistoricalExitsAsync(appCtx)
    }

    @JvmStatic
    fun updateFrontUrl(url: String) {
        val clean = url.trim().trimEnd('/')
        if (clean.isNotEmpty()) {
            frontUrl = clean
        }
    }

    @JvmStatic
    fun isBenignServerErrorCode(code: String?): Boolean {
        val clean = code?.trim()?.lowercase().orEmpty()
        if (clean.isEmpty()) return true
        return clean in BENIGN_SERVER_CODES
    }

    @JvmStatic
    @JvmOverloads
    fun report(where: String, message: String, throwable: Throwable? = null) {
        val cleanWhere = where.trim()
        if (!SAFE_WHERE_RE.matches(cleanWhere)) return
        if (cleanWhere !in CRASH_WHERE_TAGS && isTransientNetwork(throwable, message)) return
        val formatted = formatReportMessage(message, throwable) ?: return
        val targetFront = frontUrl
        if (!shouldReportToFront(targetFront)) return
        if (!takeDedupSlot(cleanWhere, formatted)) return
        val payload = buildPayloadJson(cleanWhere, formatted, appVersion)
        postAsync(targetFront, payload)
    }

    internal fun shouldReportToFront(url: String): Boolean {
        val clean = url.trim().trimEnd('/')
        if (clean.isEmpty()) return false
        val uri = runCatching { URI(clean) }.getOrNull() ?: return false
        val scheme = uri.scheme?.lowercase() ?: return false
        val host = uri.host?.lowercase() ?: return false
        val isLoopback = host == "localhost" || host == "127.0.0.1" || host == "10.0.2.2" || host == "::1" || host == "[::1]"
        if (isLoopback) return allowLoopbackForTests && (scheme == "http" || scheme == "https")
        return scheme == "https"
    }

    internal fun scrubMessage(raw: String): String {
        return raw
            .replace(CONTROL_CHARS_RE, " ")
            .replace(URL_SECRET_RE, "$1")
            .replace(BEARER_RE, "Bearer [redacted]")
            .replace(JWT_RE, "[redacted]")
            .replace(EMAIL_RE, "[email]")
            .replace(DEVICE_PATH_RE, "[path]")
            .trim()
            .take(MAX_MESSAGE_LEN)
    }

    internal fun firstRooftopFrame(throwable: Throwable?): String? {
        var cur = throwable
        var fallback: String? = null
        var depth = 0
        while (cur != null && depth < 5) {
            for (el in cur.stackTrace) {
                val file = el.fileName?.takeIf { it.isNotBlank() } ?: continue
                val loc = if (el.lineNumber > 0) "$file:${el.lineNumber}" else file
                if (fallback == null) fallback = loc
                if (el.className.startsWith("gg.rooftop.Rooftop.")) {
                    return loc
                }
            }
            cur = cur.cause
            depth += 1
        }
        return fallback
    }

    internal fun isTransientNetwork(throwable: Throwable?, rawMessage: String): Boolean {
        var cur = throwable
        var depth = 0
        while (cur != null && depth < 6) {
            when (cur) {
                is UnknownHostException,
                is SocketTimeoutException,
                is ConnectException,
                is NoRouteToHostException,
                is EOFException -> return true
                is SocketException,
                is SSLException -> {
                    val m = cur.message.orEmpty()
                    if (m.isEmpty() || TRANSIENT_MSG_RE.containsMatchIn(m)) return true
                }
            }
            val msg = cur.message.orEmpty()
            if (msg.isNotEmpty() && TRANSIENT_MSG_RE.containsMatchIn(msg)) return true
            cur = cur.cause
            depth += 1
        }
        return TRANSIENT_MSG_RE.containsMatchIn(rawMessage)
    }

    internal fun formatReportMessage(message: String, throwable: Throwable?): String? {
        val base = message.trim()
        val combined = buildString {
            if (base.isNotEmpty()) append(base)
            if (throwable != null) {
                val cls = throwable.javaClass.simpleName.ifBlank { "Throwable" }
                val detail = throwable.message?.trim().orEmpty()
                val suffix = if (detail.isNotEmpty()) "$cls: $detail" else cls
                if (base.isEmpty()) {
                    append(suffix)
                } else if (!base.contains(cls)) {
                    append(": ")
                    append(suffix)
                }
            }
        }
        val frame = firstRooftopFrame(throwable)
        val clean = scrubMessage(combined)
        val withFrame = if (frame != null && !clean.contains(frame)) {
            val suffix = " ($frame)"
            val maxHead = (MAX_MESSAGE_LEN - suffix.length).coerceAtLeast(32)
            clean.take(maxHead).trimEnd() + suffix
        } else {
            clean
        }
        return withFrame.takeIf { it.length >= 4 }
    }

    internal fun buildPayloadJson(where: String, message: String, version: String): String =
        buildJsonObject {
            put("where", where)
            put("message", message.take(MAX_MESSAGE_LEN))
            put("version", version)
            put("system", SYSTEM_NAME)
        }.toString()

    internal fun takeDedupSlot(where: String, message: String): Boolean {
        val now = clockMs()
        val key = "$where:${message.take(96)}"
        val prev = dedupSeen[key]
        if (prev != null && now - prev < DEDUP_WINDOW_MS) return false
        if (dedupSeen.size >= DEDUP_MAX_KEYS) {
            val it = dedupSeen.entries.iterator()
            while (it.hasNext()) {
                val e = it.next()
                if (now - e.value >= DEDUP_WINDOW_MS) it.remove()
            }
            if (dedupSeen.size >= DEDUP_MAX_KEYS) dedupSeen.clear()
        }
        dedupSeen[key] = now
        return true
    }

    internal fun resetForTests() {
        dedupSeen.clear()
        allowLoopbackForTests = false
        clockMs = { System.currentTimeMillis() }
        frontUrl = BuildConfig.ROOFTOP_FRONT_URL.trimEnd('/')
        appVersion = BuildConfig.ROOFTOP_VERSION
    }

    internal fun postSyncForTests(targetFront: String, payload: String): Boolean =
        postBlocking(targetFront, payload)

    private fun installCrashHandlerOnce() {
        if (!handlerInstalled.compareAndSet(false, true)) return
        val previous = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { thread, throwable ->
            runCatching {
                val label = "uncaught[${thread.name}]"
                val msg = formatReportMessage(label, throwable)
                if (msg != null) {
                    val payload = buildPayloadJson("android_crash", msg, appVersion)
                    prefs?.edit()
                        ?.putString(KEY_PENDING_CRASH, payload)
                        ?.putLong(KEY_PENDING_CRASH_AT, clockMs())
                        ?.commit()
                }
            }
            previous?.uncaughtException(thread, throwable)
        }
    }

    internal fun flushPendingCrashBlocking(
        store: SharedPreferences,
        targetFront: String,
        sender: (String, String) -> Boolean = ::postBlocking,
    ): Boolean {
        val pending = store.getString(KEY_PENDING_CRASH, null)?.takeIf { it.isNotBlank() } ?: return false
        if (!shouldReportToFront(targetFront)) return false
        val savedAt = store.getLong(KEY_PENDING_CRASH_AT, 0L)
        val expired = savedAt > 0L && (clockMs() - savedAt) > MAX_PENDING_AGE_MS
        val valid = !expired && runCatching {
            val obj = json.parseToJsonElement(pending).jsonObject
            val w = obj["where"]?.jsonPrimitive?.content.orEmpty()
            val m = obj["message"]?.jsonPrimitive?.content.orEmpty()
            SAFE_WHERE_RE.matches(w) && m.length >= 4
        }.getOrDefault(false)
        if (!valid) {
            store.edit().remove(KEY_PENDING_CRASH).remove(KEY_PENDING_CRASH_AT).apply()
            return false
        }
        // Only clear persisted crash after confirmed HTTP 2xx so offline launches retry cleanly.
        val delivered = sender(targetFront, pending)
        if (delivered) {
            store.edit().remove(KEY_PENDING_CRASH).remove(KEY_PENDING_CRASH_AT).apply()
        }
        return delivered
    }

    private fun flushPendingCrashAsync() {
        val store = prefs ?: return
        val targetFront = frontUrl
        runCatching {
            executor.execute {
                flushPendingCrashBlocking(store, targetFront)
            }
        }
    }

    /** Map Android 11+ `ApplicationExitInfo` reason codes to Rooftop crash `where` tags (null for normal exits). */
    internal fun classifyProcessExitReason(
        reason: Int,
        importance: Int,
        description: String? = null,
    ): String? = when (reason) {
        ApplicationExitInfo.REASON_CRASH_NATIVE -> "android_native_crash"
        ApplicationExitInfo.REASON_ANR -> "android_anr"
        // Android takes back the memory of an app nobody is using: that is its everyday work, not a fault of ours.
        ApplicationExitInfo.REASON_LOW_MEMORY ->
            if (importance >= ActivityManager.RunningAppProcessInfo.IMPORTANCE_CACHED) null else "android_oom"
        ApplicationExitInfo.REASON_EXCESSIVE_RESOURCE_USAGE -> when {
            // Stopped for the battery, whatever its memory.
            description?.contains("CPU", ignoreCase = true) == true -> "android_cpu_kill"
            importance >= ActivityManager.RunningAppProcessInfo.IMPORTANCE_CACHED -> null
            else -> "android_oom"
        }
        else -> null
    }

    internal fun formatHistoricalExitMessage(
        where: String,
        status: Int,
        importance: Int,
        pssKb: Long,
        rssKb: Long,
        description: String?,
        traceHead: String?,
    ): String {
        val parts = mutableListOf<String>()
        if (where == "android_native_crash") parts.add("sig=$status")
        parts.add("imp=$importance")
        if (pssKb > 0L || rssKb > 0L) {
            parts.add("pss=${pssKb / 1024}MB")
            parts.add("rss=${rssKb / 1024}MB")
        }
        val cleanDesc = description?.trim().orEmpty().let {
            // "excessive cpu 17830 during 300125 dur=1138817 limit=2": measures never twice the same, for one and the same cause.
            if (where == "android_cpu_kill") it.replace(CPU_MEASURE_RE, "N") else it
        }
        if (cleanDesc.isNotEmpty()) parts.add(cleanDesc.take(140))
        val cleanTrace = traceHead?.trim().orEmpty()
        if (cleanTrace.isNotEmpty()) parts.add("at=${cleanTrace.take(if (where == "android_native_crash" || where == "android_anr") MAX_MESSAGE_LEN else 120)}")
        return scrubMessage(parts.joinToString(" | "))
    }

    /**
     * What the main thread of a frozen app was at, out of the threads Android wrote down: the first call of ours (the top
     * one when none is), then its state and the calls on top. These change with the phone and the moment: they come after
     * "more:", which the server leaves out when it groups reports. Code only: no path, no lock, no other thread.
     */
    internal fun mainThreadOf(trace: String): String? {
        val lines = trace.lineSequence().dropWhile { !it.startsWith("\"main\" ") }.takeWhile { it.isNotBlank() }.toList()
        val state = lines.firstOrNull()?.substringAfterLast(' ') ?: return null
        val calls = lines.map { it.trim() }.filter { it.startsWith("at ") }.map { it.removePrefix("at ") }
        val at = calls.firstOrNull { it.startsWith("gg.rooftop.") } ?: calls.firstOrNull() ?: return state
        val more = listOf(state) + calls.take(ANR_CALLS).map(::shortCall)
        return "${shortCall(at).substringBefore(':')} more: ${more.joinToString(" < ")}"
    }

    /** "a.b.Thing.run(Thing.kt:12)" as "Thing.run:12". */
    private fun shortCall(call: String): String {
        val name = call.substringBefore('(').split('.').takeLast(2).joinToString(".")
        val line = call.substringAfterLast(':', "").removeSuffix(")")
        return if (line.isNotEmpty() && line.all { it.isDigit() }) "$name:$line" else name
    }

    private fun extractTraceHead(info: ApplicationExitInfo): String? {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return null
        if (info.reason == ApplicationExitInfo.REASON_CRASH_NATIVE) return runCatching {
            info.traceInputStream?.use { NativeTombstone.summary(readAtMost(it, NativeTombstone.MAX_BYTES)) }
        }.getOrNull()
        if (info.reason == ApplicationExitInfo.REASON_ANR) return runCatching {
            info.traceInputStream?.use { mainThreadOf(readAtMost(it, ANR_TRACE_MAX_BYTES).decodeToString()) }
        }.getOrNull()
        return runCatching {
            info.traceInputStream?.bufferedReader()?.use { reader ->
                var fallback: String? = null
                var scanned = 0
                while (scanned < 120) {
                    val line = reader.readLine() ?: break
                    scanned += 1
                    val t = line.trim()
                    if (t.isEmpty()) continue
                    if (t.contains("gg.rooftop.Rooftop") || t.contains("librooftop") || t.contains("libwebrtc")) {
                        return@use t
                    }
                    if (fallback == null && (t.startsWith("signal ") || t.startsWith("Abort message:") || t.startsWith("#00 ") || t.startsWith("at "))) {
                        fallback = t
                    }
                }
                fallback
            }
        }.getOrNull()
    }

    private fun readAtMost(from: InputStream, max: Int): ByteArray {
        val out = ByteArrayOutputStream()
        val part = ByteArray(16 * 1024)
        while (out.size() < max) {
            val n = from.read(part, 0, minOf(part.size, max - out.size()))
            if (n < 0) break
            out.write(part, 0, n)
        }
        return out.toByteArray()
    }

    private fun inspectHistoricalExitsAsync(appCtx: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return
        val store = prefs ?: return
        val targetFront = frontUrl
        if (!shouldReportToFront(targetFront)) return
        runCatching {
            executor.execute {
                val am = appCtx.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager ?: return@execute
                val reasons = runCatching { am.getHistoricalProcessExitReasons(appCtx.packageName, 0, 5) }
                    .getOrNull().orEmpty()
                if (reasons.isEmpty()) return@execute
                val lastReportedTs = store.getLong(KEY_LAST_EXIT_TS, 0L)
                val now = clockMs()
                // Process oldest-first so advancing KEY_LAST_EXIT_TS never skips an undelivered exit.
                val candidates = reasons
                    .filter { it.timestamp > lastReportedTs && (now - it.timestamp) <= MAX_PENDING_AGE_MS }
                    .sortedBy { it.timestamp }
                var newestHandledTs = lastReportedTs
                for (exit in candidates) {
                    val where = classifyProcessExitReason(exit.reason, exit.importance, exit.description)
                    if (where == null) {
                        newestHandledTs = maxOf(newestHandledTs, exit.timestamp)
                        continue
                    }
                    val msg = formatHistoricalExitMessage(
                        where = where,
                        status = exit.status,
                        importance = exit.importance,
                        pssKb = exit.pss,
                        rssKb = exit.rss,
                        description = exit.description,
                        traceHead = extractTraceHead(exit),
                    )
                    if (msg.length < 4) {
                        newestHandledTs = maxOf(newestHandledTs, exit.timestamp)
                        continue
                    }
                    val payload = buildPayloadJson(where, msg, appVersion)
                    if (postBlocking(targetFront, payload)) {
                        newestHandledTs = maxOf(newestHandledTs, exit.timestamp)
                    } else {
                        // Offline or 5xx: stop advancing watermark so next launch retries this exit.
                        break
                    }
                }
                if (newestHandledTs > lastReportedTs) {
                    store.edit().putLong(KEY_LAST_EXIT_TS, newestHandledTs).apply()
                }
            }
        }
    }

    private fun postAsync(targetFront: String, payload: String) {
        runCatching {
            executor.execute {
                postBlocking(targetFront, payload)
            }
        }
    }

    private fun postBlocking(targetFront: String, payload: String): Boolean {
        return runCatching {
            val req = Request.Builder()
                .url("${targetFront.trimEnd('/')}/api/report")
                .header("User-Agent", "RooftopAndroid/$appVersion")
                .post(payload.toRequestBody(TEXT_PLAIN))
                .build()
            httpClient.newCall(req).execute().use { it.isSuccessful }
        }.getOrDefault(false)
    }
}
