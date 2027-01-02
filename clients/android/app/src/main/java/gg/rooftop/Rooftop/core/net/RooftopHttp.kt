package gg.rooftop.Rooftop.core.net

import dev.zenhook.feedback.Answer
import gg.rooftop.Rooftop.BuildConfig
import gg.rooftop.Rooftop.core.model.sendDraft
import gg.rooftop.Rooftop.core.model.DraftPlace
import gg.rooftop.Rooftop.core.model.TranslateRefused
import gg.rooftop.Rooftop.core.model.TranslateRefusal
import gg.rooftop.Rooftop.core.model.AccountDevice
import gg.rooftop.Rooftop.core.model.AccountInfo
import gg.rooftop.Rooftop.core.model.AccountPrefs
import gg.rooftop.Rooftop.core.model.CatchupResponse
import gg.rooftop.Rooftop.core.model.FileRef
import gg.rooftop.Rooftop.core.model.FrontInfo
import gg.rooftop.Rooftop.core.model.GifItem
import gg.rooftop.Rooftop.core.model.GoodbyeAnswer
import gg.rooftop.Rooftop.core.model.LinkPreview
import gg.rooftop.Rooftop.core.model.PublicPlace
import gg.rooftop.Rooftop.core.model.ReleaseNoteEntry
import gg.rooftop.Rooftop.core.model.TranslateReply
import gg.rooftop.Rooftop.core.model.UPLOAD_MULTIPART_THRESHOLD
import gg.rooftop.Rooftop.core.model.UPLOAD_STANDARD_MAX_BYTES
import gg.rooftop.Rooftop.core.model.createErrorCode
import gg.rooftop.Rooftop.core.storage.AppPrefs
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType
import okhttp3.MediaType.Companion.toMediaType
import java.net.InetAddress
import okhttp3.Dns
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okio.BufferedSink
import java.io.File
import gg.rooftop.Rooftop.core.storage.feedbackPass
import java.io.IOException
import java.net.URI
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit

/** A test's names, x.localhost, are this machine: an emulator knows it, a real phone does not. Any other name as usual. */
private val TEST_NAMES: Dns = if (!BuildConfig.DEBUG) Dns.SYSTEM else object : Dns {
    override fun lookup(hostname: String): List<InetAddress> =
        if (hostname.endsWith(".localhost")) listOf(InetAddress.getByAddress(hostname, byteArrayOf(127, 0, 0, 1))) else Dns.SYSTEM.lookup(hostname)
}

/**
 * Native HTTP client for every Rooftop REST service (account OTP sign-in, signed ES256 server passes,
 * server creation & discovery, raw streaming file/video/image uploads, KLIPY GIF search, translation,
 * catch-up feed, games catalog, and in-app feedback).
 */
class RooftopHttp(
    private val prefs: AppPrefs,
    @Volatile var siteUrl: String = BuildConfig.ROOFTOP_SITE_URL.trimEnd('/'),
    @Volatile var frontUrl: String = BuildConfig.ROOFTOP_FRONT_URL.trimEnd('/'),
    val appVersion: String = BuildConfig.ROOFTOP_VERSION,
) {
    val json = Json {
        ignoreUnknownKeys = true
        isLenient = true
        encodeDefaults = false
        explicitNulls = false
    }

    val client: OkHttpClient = OkHttpClient.Builder()
        .dns(TEST_NAMES)
        .connectTimeout(12, TimeUnit.SECONDS)
        .readTimeout(20, TimeUnit.SECONDS)
        .writeTimeout(30, TimeUnit.SECONDS)
        .pingInterval(25, TimeUnit.SECONDS)
        .build()

    private val selfHostProbeClient: OkHttpClient = client.newBuilder()
        .followRedirects(false)
        .followSslRedirects(false)
        .connectTimeout(5, TimeUnit.SECONDS)
        .readTimeout(8, TimeUnit.SECONDS)
        .callTimeout(8, TimeUnit.SECONDS)
        .build()

    private val selfHostHostingClient: OkHttpClient = client.newBuilder()
        .followRedirects(false)
        .followSslRedirects(false)
        .connectTimeout(6, TimeUnit.SECONDS)
        .readTimeout(20, TimeUnit.SECONDS)
        .callTimeout(25, TimeUnit.SECONDS)
        .build()

    /** The accounts one has on self-hosted servers, apart from Rooftop's. */
    val selfHostAccount = SelfHostAccount(client, appVersion) { prefs.language }

    private val transferClient: OkHttpClient = OkHttpClient.Builder()
        .dns(TEST_NAMES)
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(180, TimeUnit.SECONDS)
        .writeTimeout(180, TimeUnit.SECONDS)
        .build()

    private data class CachedPass(val pass: String, val expiresAtMs: Long)
    private val passCache = ConcurrentHashMap<String, CachedPass>()
    private val cookieLock = Any()

    /** Which session a request was made in: one more each time it is closed. */
    private class SessionTag(val number: Int)
    private var sessionNumber = 0

    @Volatile
    private var cookieHeader: String? = prefs.sessionCookie

    @Volatile
    var frontPlacesDomain: String = "rooftop.gg"

    fun frontAudience(): String {
        val raw = audienceOf(frontUrl)
        return if (raw == "127.0.0.1" || raw == "localhost" || raw == "10.0.2.2") "new.$frontPlacesDomain" else raw
    }

    fun placeAudience(slug: String, baseUrl: String): String {
        val raw = audienceOf(baseUrl)
        return if (raw == "127.0.0.1" || raw == "localhost" || raw == "10.0.2.2") "${slug.lowercase()}.$frontPlacesDomain" else raw
    }

    fun currentCookie(): String? = cookieHeader

    /** A session opened elsewhere, for a debug build under test (tests/phones.mjs). */
    fun restoreSession(cookie: String) {
        synchronized(cookieLock) {
            cookieHeader = cookie
            prefs.sessionCookie = cookie
        }
    }

    fun clearSession() {
        synchronized(cookieLock) {
            sessionNumber += 1
            cookieHeader = null
            prefs.sessionCookie = null
            passCache.clear()
        }
    }

    fun invalidatePass(audienceOrUrl: String) {
        passCache.remove(audienceOf(audienceOrUrl))
    }

    private fun deviceHeaderValue(): String =
        """{"kind":"android","os":"Android","version":"$appVersion"}"""

    private fun accountRequestBuilder(path: String, lang: String): Request.Builder {
        val builder = Request.Builder()
            .url("$siteUrl$path")
            .header("Origin", siteUrl)
            .header("X-Rooftop-Device", deviceHeaderValue())
            .header("X-Lang", lang)
            .header("User-Agent", "RooftopAndroid/$appVersion")
        synchronized(cookieLock) {
            builder.tag(SessionTag::class.java, SessionTag(sessionNumber))
            cookieHeader?.let { builder.header("Cookie", it) }
        }
        return builder
    }

    private fun absorbCookies(res: Response) {
        val setCookies = res.headers("Set-Cookie")
        if (setCookies.isEmpty()) return
        synchronized(cookieLock) {
            // Asked before the session was closed: its answer never opens it again.
            if (res.request.tag(SessionTag::class.java)?.number != sessionNumber) return
            val jar = LinkedHashMap<String, String>()
            cookieHeader?.split(';')?.forEach { part ->
                val idx = part.indexOf('=')
                if (idx > 0) {
                    jar[part.substring(0, idx).trim()] = part.substring(idx + 1).trim()
                }
            }
            var changed = false
            for (raw in setCookies) {
                val segments = raw.split(';')
                val pair = segments.firstOrNull() ?: continue
                val eq = pair.indexOf('=')
                if (eq <= 0) continue
                val name = pair.substring(0, eq).trim()
                val value = pair.substring(eq + 1).trim()
                val expired = segments.drop(1).any { attr ->
                    val trimmed = attr.trim()
                    trimmed.startsWith("Max-Age=", ignoreCase = true) &&
                        (trimmed.substringAfter('=').trim().toLongOrNull() ?: 1L) <= 0L
                }
                if (expired || value.isEmpty()) {
                    if (jar.remove(name) != null) changed = true
                } else if (jar[name] != value) {
                    jar[name] = value
                    changed = true
                }
            }
            if (changed) {
                val joined = jar.entries.joinToString("; ") { "${it.key}=${it.value}" }.takeIf { it.isNotBlank() }
                cookieHeader = joined
                prefs.sessionCookie = joined
                passCache.clear()
            }
        }
    }

    suspend fun getAccount(lang: String = prefs.language): AccountInfo = withContext(Dispatchers.IO) {
        runCatching {
            val req = accountRequestBuilder("/account", lang).get().build()
            client.newCall(req).execute().use { res ->
                absorbCookies(res)
                if (!res.isSuccessful) return@use AccountInfo(down = true)
                val body = res.body?.string().orEmpty()
                val info = json.decodeFromString<AccountInfo>(body)
                if (!info.signedIn && cookieHeader != null) {
                    clearSession()
                }
                info
            }
        }.getOrElse { AccountInfo(down = true) }
    }

    suspend fun sendOtp(email: String, lang: String = prefs.language): AccountInfo = withContext(Dispatchers.IO) {
        runCatching {
            val payload = buildJsonObject {
                put("email", email.trim())
                put("type", "sign-in")
            }.toString()
            val req = accountRequestBuilder("/account/auth/email-otp/send-verification-otp", lang)
                .post(payload.toRequestBody(JSON_MEDIA))
                .build()
            client.newCall(req).execute().use { res ->
                absorbCookies(res)
                val body = res.body?.string().orEmpty()
                val obj = runCatching { json.parseToJsonElement(body).jsonObject }.getOrNull()
                if (res.isSuccessful) {
                    AccountInfo(cooldownSec = obj?.get("cooldownSec")?.jsonPrimitive?.intOrNull ?: 30)
                } else {
                    val err = obj?.get("error")?.jsonPrimitive?.content
                    val retryAfter = obj?.get("retryAfter")?.jsonPrimitive?.intOrNull
                    val mapped = when {
                        res.code == 429 || err == "busy" -> "busy"
                        err in setOf("disposable", "no_mx", "invalid") -> err
                        else -> "down"
                    }
                    AccountInfo(error = mapped, retryAfter = retryAfter)
                }
            }
        }.getOrElse { AccountInfo(error = "down") }
    }

    suspend fun verifyOtp(email: String, otp: String, lang: String = prefs.language): AccountInfo = withContext(Dispatchers.IO) {
        runCatching {
            val digits = otp.filter { it.isDigit() }
            val payload = buildJsonObject {
                put("email", email.trim())
                put("otp", digits)
            }.toString()
            val req = accountRequestBuilder("/account/auth/sign-in/email-otp", lang)
                .post(payload.toRequestBody(JSON_MEDIA))
                .build()
            client.newCall(req).execute().use { res ->
                absorbCookies(res)
                if (!res.isSuccessful) {
                    val body = res.body?.string().orEmpty()
                    val obj = runCatching { json.parseToJsonElement(body).jsonObject }.getOrNull()
                    val err = obj?.get("error")?.jsonPrimitive?.content
                    val code = obj?.get("code")?.jsonPrimitive?.content
                    val retryAfter = obj?.get("retryAfter")?.jsonPrimitive?.intOrNull
                    val attemptsLeft = obj?.get("attemptsLeft")?.jsonPrimitive?.intOrNull
                    val mapped = when {
                        err == "expired" || code == "OTP_EXPIRED" -> "expired"
                        err == "max_attempts" -> "max_attempts"
                        res.code == 429 || err == "busy" -> "busy"
                        res.code >= 500 -> "down"
                        else -> "wrong"
                    }
                    return@use AccountInfo(error = mapped, retryAfter = retryAfter, attemptsLeft = attemptsLeft)
                }
                passCache.clear()
                getAccount(lang)
            }
        }.getOrElse { AccountInfo(error = "down") }
    }

    suspend fun saveAccount(name: String? = null, lang: String? = null, prefs: AccountPrefs? = null): AccountInfo = withContext(Dispatchers.IO) {
        runCatching {
            val payload = buildJsonObject {
                name?.let { put("name", it) }
                lang?.let { put("lang", it) }
                prefs?.let { p ->
                    val prefsObj = buildJsonObject {
                        p.theme?.let { put("theme", it) }
                        p.fontSize?.let { put("fontSize", it) }
                        p.chatStyleView?.let { put("chatStyleView", it) }
                        p.ambiance?.let { put("ambiance", it) }
                        p.accent?.let { put("accent", it) }
                    }
                    if (prefsObj.isNotEmpty()) put("prefs", prefsObj)
                }
            }.toString()
            val req = accountRequestBuilder("/account", lang ?: this@RooftopHttp.prefs.language)
                .post(payload.toRequestBody(JSON_MEDIA))
                .build()
            client.newCall(req).execute().use { res ->
                absorbCookies(res)
                val body = res.body?.string().orEmpty()
                if (res.isSuccessful) {
                    if (name != null) passCache.clear()
                    json.decodeFromString<AccountInfo>(body)
                } else {
                    val err = runCatching { json.parseToJsonElement(body).jsonObject["error"]?.jsonPrimitive?.content }.getOrNull()
                    AccountInfo(error = err ?: "down")
                }
            }
        }.getOrElse { AccountInfo(error = "down") }
    }

    suspend fun signOut(lang: String = prefs.language) = withContext(Dispatchers.IO) {
        runCatching {
            val req = accountRequestBuilder("/account/signout", lang)
                .post("{}".toRequestBody(JSON_MEDIA))
                .build()
            client.newCall(req).execute().close()
        }
        clearSession()
    }

    /** Permanently delete the signed-in Rooftop account (`POST /account/delete`). */
    suspend fun deleteAccount(answer: GoodbyeAnswer, lang: String = prefs.language, diag: String = ""): Result<Unit> = withContext(Dispatchers.IO) {
        runCatching {
            val cleanDiag = diag.trim().take(1200)
            val payload = if (answer.given && cleanDiag.isNotEmpty()) {
                val base = json.parseToJsonElement(answer.body()).jsonObject
                buildJsonObject {
                    for ((k, v) in base) put(k, v)
                    put("diag", cleanDiag)
                }.toString()
            } else {
                answer.body()
            }
            val req = accountRequestBuilder("/account/delete", lang)
                .post(payload.toRequestBody(JSON_MEDIA))
                .build()
            client.newCall(req).execute().use { res ->
                if (!res.isSuccessful) {
                    val body = res.body?.string().orEmpty()
                    val err = runCatching { json.parseToJsonElement(body).jsonObject["error"]?.jsonPrimitive?.content }.getOrNull()
                    return@use Result.failure(IOException(err ?: "http_${res.code}"))
                }
                clearSession()
                Result.success(Unit)
            }
        }.getOrElse { Result.failure(it) }
    }

    /** Mint a short-lived ES256 pass bound to `audience` (hostname of target server). Cached 4 minutes. */
    suspend fun getPass(audienceOrUrl: String, lang: String = prefs.language): String? = withContext(Dispatchers.IO) {
        val aud = audienceOf(audienceOrUrl)
        val now = System.currentTimeMillis()
        passCache[aud]?.takeIf { it.expiresAtMs > now }?.let { return@withContext it.pass }
        if (cookieHeader == null) return@withContext null
        runCatching {
            val payload = buildJsonObject { put("aud", aud) }.toString()
            val req = accountRequestBuilder("/account/token", lang)
                .post(payload.toRequestBody(JSON_MEDIA))
                .build()
            client.newCall(req).execute().use { res ->
                absorbCookies(res)
                if (res.code == 401) {
                    clearSession()
                    return@use null
                }
                if (!res.isSuccessful) return@use null
                val body = res.body?.string().orEmpty()
                val tok = json.parseToJsonElement(body).jsonObject["token"]?.jsonPrimitive?.content
                if (!tok.isNullOrBlank()) {
                    passCache[aud] = CachedPass(tok, now + 240_000L)
                }
                tok
            }
        }.getOrNull()
    }

    /** Null when the server could not be asked, which is not the same as nothing there. */
    suspend fun listDevices(lang: String = prefs.language): List<AccountDevice>? = withContext(Dispatchers.IO) {
        runCatching {
            val req = accountRequestBuilder("/account/devices", lang).get().build()
            client.newCall(req).execute().use { res ->
                if (!res.isSuccessful) return@use null
                val obj = json.parseToJsonElement(res.body?.string().orEmpty()).jsonObject
                val arr = obj["devices"]?.jsonArray ?: return@use null
                arr.mapNotNull { runCatching { json.decodeFromJsonElement(AccountDevice.serializer(), it) }.getOrNull() }
            }
        }.getOrNull()
    }

    suspend fun revokeDevice(id: String, lang: String = prefs.language): Boolean =
        askDevices("revoke", buildJsonObject { put("id", id) }, lang)

    /** An empty name gives the device back its own. */
    suspend fun renameDevice(id: String, label: String, lang: String = prefs.language): Boolean =
        askDevices("rename", buildJsonObject { put("id", id); put("label", label) }, lang)

    suspend fun revokeOtherDevices(lang: String = prefs.language): Boolean =
        askDevices("revoke-others", buildJsonObject {}, lang)

    private suspend fun askDevices(what: String, body: JsonObject, lang: String): Boolean = withContext(Dispatchers.IO) {
        runCatching {
            val payload = body.toString()
            val req = accountRequestBuilder("/account/devices/$what", lang)
                .post(payload.toRequestBody(JSON_MEDIA))
                .build()
            client.newCall(req).execute().use { it.isSuccessful }
        }.getOrDefault(false)
    }

    suspend fun frontInfo(): FrontInfo = withContext(Dispatchers.IO) {
        runCatching {
            val req = Request.Builder().url("$frontUrl/api/info").get().build()
            client.newCall(req).execute().use { res ->
                if (!res.isSuccessful) return@use FrontInfo()
                val info = json.decodeFromString<FrontInfo>(res.body?.string().orEmpty())
                if (info.places.isNotBlank()) frontPlacesDomain = info.places
                info
            }
        }.getOrElse { FrontInfo() }
    }

    /** Null when the server could not be asked, which is not the same as nothing there. */
    suspend fun discoverPlaces(query: String = "", tag: String = ""): List<PublicPlace>? = withContext(Dispatchers.IO) {
        runCatching {
            val httpUrl = "$frontUrl/api/places".toHttpUrlOrNull()?.newBuilder()?.apply {
                if (query.isNotBlank()) addQueryParameter("q", query.trim())
                if (tag.isNotBlank()) addQueryParameter("tag", tag.trim())
            }?.build() ?: return@runCatching null
            val req = Request.Builder().url(httpUrl).get().build()
            client.newCall(req).execute().use { res ->
                if (!res.isSuccessful) return@use null
                val obj = json.parseToJsonElement(res.body?.string().orEmpty()).jsonObject
                val arr = obj["places"]?.jsonArray ?: return@use null
                arr.mapNotNull { runCatching { json.decodeFromJsonElement(PublicPlace.serializer(), it) }.getOrNull() }
            }
        }.getOrNull()
    }

    /** Checks whether a third-party address runs a standalone Rooftop server: no auth, no cookies, no redirects, 64 KB cap. */
    suspend fun probeSelfHost(base: String): gg.rooftop.Rooftop.core.model.SelfHostProbe? = withContext(Dispatchers.IO) {
        runCatching {
            val clean = base.trim().trimEnd('/')
            val req = Request.Builder()
                .url("$clean/api/info")
                .header("User-Agent", "RooftopAndroid/$appVersion")
                .get()
                .build()
            selfHostProbeClient.newCall(req).execute().use { res ->
                if (!res.isSuccessful) return@use null
                val body = res.body ?: return@use null
                val len = body.contentLength()
                if (len > gg.rooftop.Rooftop.core.model.SELF_HOST_PROBE_MAX_BYTES) return@use null
                val bytes = body.source().use { src ->
                    src.request(gg.rooftop.Rooftop.core.model.SELF_HOST_PROBE_MAX_BYTES.toLong() + 1L)
                    if (src.buffer.size > gg.rooftop.Rooftop.core.model.SELF_HOST_PROBE_MAX_BYTES) return@use null
                    src.buffer.readByteArray()
                } ?: return@use null
                parseStandaloneRooftopInfo(
                    String(bytes, Charsets.UTF_8),
                    fallbackHost = gg.rooftop.Rooftop.core.model.customServerHost(clean),
                )
            }
        }.getOrNull()
    }

    // ---- Owner-only self-hosted VPS API (`/api/server/hosting*`, Bearer-only, zero cookies) ----

    private fun parseHostingError(code: Int, body: String): String {
        val parsed = runCatching {
            val obj = json.parseToJsonElement(body).jsonObject
            (obj["error"] ?: obj["message"])?.jsonPrimitive?.content?.trim()
        }.getOrNull()
        if (!parsed.isNullOrEmpty()) return parsed
        return when (code) {
            401 -> "unauthorized"
            403 -> "owner_required"
            404 -> "not_found"
            429 -> "busy"
            else -> "http_$code"
        }
    }

    private suspend fun hostingRequest(
        baseUrl: String,
        path: String,
        method: String,
        uploadToken: String,
        jsonBody: String? = null,
    ): Result<String> = withContext(Dispatchers.IO) {
        runCatching {
            val clean = baseUrl.trim().trimEnd('/')
            val url = "$clean$path".toHttpUrlOrNull() ?: throw IOException("invalid_server")
            val reqBuilder = Request.Builder()
                .url(url)
                .header("Authorization", "Bearer ${uploadToken.trim()}")
                .header("x-rooftop-device", "android")
                .header("x-lang", prefs.language)
            val body = jsonBody?.toRequestBody("application/json; charset=utf-8".toMediaType())
            when (method) {
                "GET" -> reqBuilder.get()
                "POST" -> reqBuilder.post(body ?: "{}".toRequestBody("application/json; charset=utf-8".toMediaType()))
                "DELETE" -> if (body != null) reqBuilder.delete(body) else reqBuilder.delete()
                else -> reqBuilder.method(method, body)
            }
            selfHostHostingClient.newCall(reqBuilder.build()).execute().use { res ->
                val text = res.body?.string().orEmpty()
                if (!res.isSuccessful) throw IOException(parseHostingError(res.code, text))
                text
            }
        }
    }

    suspend fun fetchHosting(baseUrl: String, uploadToken: String): Result<gg.rooftop.Rooftop.core.model.HostingSnapshot> =
        hostingRequest(baseUrl, "/api/server/hosting", "GET", uploadToken).mapCatching {
            json.decodeFromString<gg.rooftop.Rooftop.core.model.HostingSnapshot>(it)
        }

    suspend fun saveHostingAuth(
        baseUrl: String,
        uploadToken: String,
        auth: gg.rooftop.Rooftop.core.model.HostingAuthMethods,
    ): Result<Unit> = hostingRequest(
        baseUrl,
        "/api/server/hosting/auth-methods",
        "POST",
        uploadToken,
        buildJsonObject {
            put("emailCode", auth.emailCode)
            put("emailPassword", auth.emailPassword)
            put("passkey", auth.passkey)
        }.toString(),
    ).map { }

    suspend fun saveHostingUploadLimit(
        baseUrl: String,
        uploadToken: String,
        maxMb: Int,
    ): Result<Unit> = hostingRequest(
        baseUrl,
        "/api/server/hosting/upload-limit",
        "POST",
        uploadToken,
        buildJsonObject { put("maxMb", maxMb) }.toString(),
    ).map { }

    suspend fun saveHostingSmtp(
        baseUrl: String,
        uploadToken: String,
        req: gg.rooftop.Rooftop.core.model.HostingSmtpSaveRequest,
    ): Result<Unit> = hostingRequest(
        baseUrl,
        "/api/server/hosting/smtp",
        "POST",
        uploadToken,
        json.encodeToString(gg.rooftop.Rooftop.core.model.HostingSmtpSaveRequest.serializer(), req),
    ).map { }

    suspend fun clearHostingSmtp(baseUrl: String, uploadToken: String): Result<Unit> =
        hostingRequest(baseUrl, "/api/server/hosting/smtp", "DELETE", uploadToken).map { }

    suspend fun testHostingSmtp(baseUrl: String, uploadToken: String, to: String): Result<Unit> =
        hostingRequest(
            baseUrl,
            "/api/server/hosting/smtp/test",
            "POST",
            uploadToken,
            buildJsonObject { put("to", to.trim()) }.toString(),
        ).map { }

    suspend fun setHostingAccountBan(
        baseUrl: String,
        uploadToken: String,
        accountId: String,
        banned: Boolean,
    ): Result<Unit> = hostingRequest(
        baseUrl,
        "/api/server/hosting/accounts/${java.net.URLEncoder.encode(accountId, "UTF-8")}/ban",
        "POST",
        uploadToken,
        buildJsonObject { put("on", banned) }.toString(),
    ).map { }

    suspend fun deleteHostingAccount(
        baseUrl: String,
        uploadToken: String,
        accountId: String,
    ): Result<Unit> = hostingRequest(
        baseUrl,
        "/api/server/hosting/accounts/${java.net.URLEncoder.encode(accountId, "UTF-8")}",
        "DELETE",
        uploadToken,
    ).map { }

    /**
     * Create a new hosted Rooftop server (`POST /api/places`).
     * Fixes `215th` Android server creation failure: authenticates cleanly with Bearer pass
     * (no browser CORS block) and surfaces exact server error codes ([createErrorCode], read by [createRefusal]).
     */
    suspend fun createPlace(name: String, isPrivate: Boolean, lang: String = prefs.language): Result<String> =
        withContext(Dispatchers.IO) {
            runCatching {
                val pass = getPass(frontAudience(), lang) ?: return@runCatching Result.failure(IOException("account"))
                val payload = buildJsonObject {
                    put("name", name.trim())
                    put("access", if (isPrivate) "private" else "public")
                    put("lang", lang.substringBefore('-'))
                }.toString()
                val req = Request.Builder()
                    .url("$frontUrl/api/places")
                    .header("Authorization", "Bearer $pass")
                    .header("Origin", siteUrl)
                    .post(payload.toRequestBody(JSON_MEDIA))
                    .build()
                client.newCall(req).apply { timeout().timeout(15, TimeUnit.SECONDS) }.execute().use { res ->
                    val body = res.body?.string().orEmpty()
                    val obj = runCatching { json.parseToJsonElement(body).jsonObject }.getOrNull()
                    if (!res.isSuccessful) {
                        val code = createErrorCode(res.code, obj?.get("error")?.jsonPrimitive?.contentOrNull, obj?.get("max")?.jsonPrimitive?.intOrNull)
                        return@use Result.failure(IOException(code))
                    }
                    val address = obj?.get("address")?.jsonPrimitive?.content
                        ?: return@use Result.failure(IOException("missing_address"))
                    Result.success(address)
                }
            }.getOrElse { Result.failure(it) }
        }

    /** Leaves a server for good (`/api/leave`, `server/place/answers/directory.ts`). What it answered, 0 when it could not be asked. */
    suspend fun leavePlace(slug: String, baseUrl: String): Int = withContext(Dispatchers.IO) {
        runCatching {
            val pass = getPass(placeAudience(slug, baseUrl)) ?: return@runCatching 0
            val req = Request.Builder()
                .url("${baseUrl.trimEnd('/')}/api/leave")
                .post(pass.toRequestBody("text/plain".toMediaType()))
                .build()
            client.newCall(req).apply { timeout().timeout(10, TimeUnit.SECONDS) }.execute().use { it.code }
        }.getOrDefault(0)
    }

    /** One use, counted without who (`server/counts/steps.ts`). It never holds nor fails what it counts. */
    suspend fun countUse(event: String, detail: String) {
        withContext(Dispatchers.IO) {
            runCatching {
                val pass = getPass(frontAudience()) ?: return@runCatching
                val payload = buildJsonObject {
                    put("event", event)
                    put("system", "android")
                    put("detail", detail)
                }.toString()
                val req = Request.Builder()
                    .url("$frontUrl/api/telemetry")
                    .header("Authorization", "Bearer $pass")
                    .post(payload.toRequestBody("text/plain".toMediaType()))
                    .build()
                client.newCall(req).apply { timeout().timeout(4, TimeUnit.SECONDS) }.execute().close()
            }
        }
    }

    suspend fun fetchCatchupOrNull(lang: String = prefs.language, serverSlug: String? = null): CatchupResponse? = withContext(Dispatchers.IO) {
        runCatching {
            val pass = getPass(frontAudience(), lang) ?: return@runCatching null
            val cleanServer = serverSlug?.trim()?.takeIf { it.isNotEmpty() }
            val query = if (cleanServer != null) "limit=40&server=${java.net.URLEncoder.encode(cleanServer, "UTF-8")}" else "limit=40"
            val req = Request.Builder()
                .url("$frontUrl/api/home/catchup?$query")
                .header("Authorization", "Bearer $pass")
                .get()
                .build()
            client.newCall(req).execute().use { res ->
                if (!res.isSuccessful) return@use null
                json.decodeFromString<CatchupResponse>(res.body?.string().orEmpty())
            }
        }.getOrNull()
    }

    suspend fun searchGifs(query: String, lang: String = prefs.language): List<GifItem> = withContext(Dispatchers.IO) {
        runCatching {
            val httpUrl = "$frontUrl/api/gifs".toHttpUrlOrNull()?.newBuilder()
                ?.addQueryParameter("q", query.trim())
                ?.addQueryParameter("lang", lang.substringBefore('-'))
                ?.build() ?: return@runCatching emptyList()
            val req = Request.Builder().url(httpUrl).get().build()
            client.newCall(req).execute().use { res ->
                if (!res.isSuccessful) return@use emptyList()
                val obj = json.parseToJsonElement(res.body?.string().orEmpty()).jsonObject
                val arr = obj["gifs"]?.jsonArray ?: return@use emptyList()
                arr.mapNotNull { runCatching { json.decodeFromJsonElement(GifItem.serializer(), it) }.getOrNull() }
            }
        }.getOrDefault(emptyList())
    }

    suspend fun translateText(text: String, targetLang: String, lang: String = prefs.language): Result<TranslateReply> =
        withContext(Dispatchers.IO) {
            runCatching { postTranslation(getPass(frontAudience(), lang), text, targetLang) }.getOrElse { Result.failure(it) }
        }

    /** What one is writing: [place] is looked at just before the words leave, and they stay here if it is encrypted ([sendDraft]). */
    suspend fun translateDraft(text: String, targetLang: String, lang: String, place: () -> DraftPlace): Result<TranslateReply> =
        withContext(Dispatchers.IO) {
            runCatching { sendDraft(place, { getPass(frontAudience(), lang) }) { postTranslation(it, text, targetLang) } }
                .getOrElse { Result.failure(it) }
        }

    private fun postTranslation(pass: String?, text: String, targetLang: String): Result<TranslateReply> =
        runCatching {
            if (pass == null) return@runCatching Result.failure(IOException("auth"))
            val payload = buildJsonObject {
                put("text", text)
                put("targetLang", targetLang)
            }.toString()
            val req = Request.Builder()
                .url("$frontUrl/api/translate")
                .header("Authorization", "Bearer $pass")
                .post(payload.toRequestBody(JSON_MEDIA))
                .build()
            client.newCall(req).execute().use { res ->
                val body = res.body?.string().orEmpty()
                val obj = runCatching { json.parseToJsonElement(body).jsonObject }.getOrNull()
                if (!res.isSuccessful) {
                    fun said(key: String) = (obj?.get(key) as? JsonPrimitive)?.contentOrNull
                    return@use Result.failure(TranslateRefused(TranslateRefusal.of(res.code, said("error"), said("reason"))))
                }
                Result.success(
                    TranslateReply(
                        text = obj?.get("text")?.jsonPrimitive?.content?.trim().orEmpty(),
                        sameLanguage = obj?.get("sameLanguage")?.jsonPrimitive?.booleanOrNull ?: false,
                    )
                )
            }
        }.getOrElse { Result.failure(it) }

    suspend fun linkPreview(targetUrl: String): LinkPreview? = withContext(Dispatchers.IO) {
        runCatching {
            val httpUrl = "$frontUrl/api/preview".toHttpUrlOrNull()?.newBuilder()
                ?.addQueryParameter("url", targetUrl)
                ?.build() ?: return@runCatching null
            val req = Request.Builder().url(httpUrl).get().build()
            client.newCall(req).execute().use { res ->
                if (!res.isSuccessful) return@use null
                val root = json.parseToJsonElement(res.body?.string().orEmpty()).jsonObject
                val inner = root["preview"] as? JsonObject ?: return@use null
                val lp = json.decodeFromJsonElement(LinkPreview.serializer(), inner)
                if (lp.title == null && lp.description == null && lp.image == null) null else lp
            }
        }.getOrNull()
    }

    private fun abortDirectMultipart(
        origin: String,
        endpoint: String,
        encrypted: Boolean,
        uploadToken: String,
        id: String,
        uploadId: String,
        totalSize: Long,
        contentType: String,
        fileName: String,
        width: Int,
        height: Int,
        expiresAt: Long,
        confirmToken: String,
    ) {
        val suffix = if (encrypted) "?encrypted=1&abort=1" else "?abort=1"
        val payload = buildJsonObject {
            put("id", id)
            put("uploadId", uploadId)
            put("size", totalSize)
            if (!encrypted) {
                put("contentType", contentType)
                put("name", fileName)
                put("width", width)
                put("height", height)
            }
            put("expiresAt", expiresAt)
            put("confirmToken", confirmToken)
        }.toString()
        val req = Request.Builder()
            .url("$origin$endpoint$suffix")
            .header("Authorization", "Bearer $uploadToken")
            .post(payload.toRequestBody(JSON_MEDIA))
            .build()
        runCatching { transferClient.newCall(req).execute().close() }
    }

    private suspend fun performDirectMultipart(
        origin: String,
        endpoint: String,
        encrypted: Boolean,
        uploadToken: String,
        grant: JsonObject,
        totalSize: Long,
        fileName: String,
        width: Int,
        height: Int,
        sourceFile: File?,
        sourceBytes: ByteArray?,
        onProgress: (Float) -> Unit,
    ): Result<FileRef> {
        val id = grant["id"]?.jsonPrimitive?.contentOrNull.orEmpty()
        val uploadId = grant["uploadId"]?.jsonPrimitive?.contentOrNull.orEmpty()
        val confirmToken = grant["confirmToken"]?.jsonPrimitive?.contentOrNull.orEmpty()
        val contentType = grant["contentType"]?.jsonPrimitive?.contentOrNull ?: "application/octet-stream"
        val expiresAt = grant["expiresAt"]?.jsonPrimitive?.longOrNull ?: 0L
        val partSize = grant["partSize"]?.jsonPrimitive?.longOrNull ?: 0L
        val parts = grant["parts"]?.jsonArray.orEmpty()
        if (id.isBlank() || uploadId.isBlank() || confirmToken.isBlank() || partSize <= 0L || parts.isEmpty()) {
            return Result.failure(IOException("invalid_multipart_grant"))
        }

        val initLen = sourceFile?.length()
        val initMod = sourceFile?.lastModified()
        val raf = sourceFile?.let { java.io.RandomAccessFile(it, "r") }
        try {
            val completed = mutableListOf<JsonObject>()
            var uploadedTotal = 0L
            for (partEl in parts) {
                currentCoroutineContext().ensureActive()
                val pObj = partEl.jsonObject
                val partNumber = pObj["partNumber"]?.jsonPrimitive?.intOrNull ?: continue
                val expectedLen = (pObj["size"]?.jsonPrimitive?.longOrNull ?: partSize)
                    .coerceAtMost((totalSize - (partNumber - 1).toLong() * partSize).coerceAtLeast(0L))
                    .toInt()
                val offset = (partNumber - 1).toLong() * partSize
                val slice = ByteArray(expectedLen)
                if (raf != null) {
                    raf.seek(offset)
                    raf.readFully(slice)
                } else if (sourceBytes != null) {
                    System.arraycopy(sourceBytes, offset.toInt(), slice, 0, expectedLen)
                } else {
                    throw IOException("missing_upload_source")
                }

                var putUrl = pObj["putUrl"]?.jsonPrimitive?.contentOrNull.orEmpty()
                var etag: String? = null
                var lastErr: Exception = IOException("part_${partNumber}_failed")
                for (attempt in 0 until 3) {
                    currentCoroutineContext().ensureActive()
                    val putReq = Request.Builder()
                        .url(putUrl)
                        .put(slice.toRequestBody(null))
                        .build()
                    try {
                        transferClient.newCall(putReq).execute().use { r ->
                            if (r.isSuccessful) {
                                val raw = r.header("ETag")?.trim().orEmpty()
                                if (raw.isNotEmpty()) {
                                    etag = raw
                                } else {
                                    lastErr = IOException("missing_part_etag")
                                }
                            } else if ((r.code == 400 || r.code == 403) && attempt < 2) {
                                val renewSuffix = if (encrypted) "?encrypted=1&presign_part=1" else "?presign_part=1"
                                val renewPayload = buildJsonObject {
                                    put("id", id)
                                    put("uploadId", uploadId)
                                    put("size", totalSize)
                                    if (!encrypted) {
                                        put("contentType", contentType)
                                        put("name", fileName)
                                        put("width", width)
                                        put("height", height)
                                    }
                                    put("expiresAt", expiresAt)
                                    put("confirmToken", confirmToken)
                                    put("partNumber", partNumber)
                                }.toString()
                                val renewReq = Request.Builder()
                                    .url("$origin$endpoint$renewSuffix")
                                    .header("Authorization", "Bearer $uploadToken")
                                    .post(renewPayload.toRequestBody(JSON_MEDIA))
                                    .build()
                                runCatching {
                                    transferClient.newCall(renewReq).execute().use { rr ->
                                        if (rr.isSuccessful) {
                                            val renewed = json.parseToJsonElement(rr.body?.string().orEmpty()).jsonObject
                                            renewed["putUrl"]?.jsonPrimitive?.contentOrNull?.takeIf { it.isNotBlank() }?.let {
                                                putUrl = it
                                            }
                                        }
                                    }
                                }
                                lastErr = IOException("part_${partNumber}_expired_${r.code}")
                            } else {
                                lastErr = IOException("part_${partNumber}_http_${r.code}")
                            }
                        }
                    } catch (e: Exception) {
                        lastErr = e
                    }
                    if (etag != null) break
                    if (attempt < 2) delay(600L * (attempt + 1))
                }
                val finalEtag = etag ?: throw lastErr
                uploadedTotal += slice.size.toLong()
                onProgress((uploadedTotal.toFloat() / totalSize.coerceAtLeast(1L).toFloat()).coerceIn(0f, 0.98f))
                completed.add(buildJsonObject {
                    put("partNumber", partNumber)
                    put("etag", finalEtag)
                })
            }

            if (sourceFile != null && (sourceFile.length() != initLen || sourceFile.lastModified() != initMod)) {
                throw IOException("source_file_changed_during_upload")
            }

            val confirmSuffix = if (encrypted) "?encrypted=1&confirm=1" else "?confirm=1"
            val confPayload = buildJsonObject {
                put("id", id)
                put("uploadId", uploadId)
                put("size", totalSize)
                if (!encrypted) {
                    put("contentType", contentType)
                    put("name", fileName)
                    put("width", width)
                    put("height", height)
                }
                put("expiresAt", expiresAt)
                put("confirmToken", confirmToken)
                put("parts", kotlinx.serialization.json.JsonArray(completed))
            }.toString()
            val confReq = Request.Builder()
                .url("$origin$endpoint$confirmSuffix")
                .header("Authorization", "Bearer $uploadToken")
                .post(confPayload.toRequestBody(JSON_MEDIA))
                .build()
            transferClient.newCall(confReq).execute().use { res ->
                val text = res.body?.string().orEmpty()
                if (!res.isSuccessful) throw IOException("upload_http_${res.code}: $text")
                onProgress(1f)
                return Result.success(json.decodeFromString<FileRef>(text))
            }
        } catch (err: Exception) {
            abortDirectMultipart(origin, endpoint, encrypted, uploadToken, id, uploadId, totalSize, contentType, fileName, width, height, expiresAt, confirmToken)
            if (err is CancellationException) throw err
            return Result.failure(err)
        } finally {
            runCatching { raf?.close() }
        }
    }

    /**
     * Streams a large public file straight from disk to R2 via presigned PUT / resumable 8 MiB multipart (up to 1100 MiB),
     * never loading 1100 MiB into RAM. Falls back cleanly to disk-streamed POST on self-hosted servers (<= 100 MiB).
     */
    suspend fun uploadFileFromFile(
        baseUrl: String,
        isHome: Boolean,
        uploadToken: String,
        file: File,
        fileName: String,
        mimeType: String,
        width: Int = 0,
        height: Int = 0,
        again: Boolean = true,
        onProgress: (Float) -> Unit = {},
    ): Result<FileRef> = withContext(Dispatchers.IO) {
        runCatching {
            val totalSize = file.length()
            if (totalSize <= 0L) return@runCatching Result.failure(IOException("upload_http_400: {\"code\":\"file_empty\"}"))
            val origin = baseUrl.trimEnd('/')
            val endpoint = if (isHome) "/api/home/files" else "/api/files"
            val isImage = mimeType.startsWith("image/")
            if (!isImage && totalSize >= 256L * 1024L) {
                val wantsMultipart = totalSize >= UPLOAD_MULTIPART_THRESHOLD
                val prePayload = buildJsonObject {
                    put("size", totalSize)
                    put("name", fileName)
                    put("contentType", mimeType)
                    put("width", width)
                    put("height", height)
                    put("multipart", wantsMultipart)
                }.toString()
                val preReq = Request.Builder()
                    .url("$origin$endpoint?presign=1")
                    .header("Authorization", "Bearer $uploadToken")
                    .post(prePayload.toRequestBody(JSON_MEDIA))
                    .build()
                val preOutcome = runCatching {
                    transferClient.newCall(preReq).execute().use { res -> res.code to res.body?.string().orEmpty() }
                }.getOrNull()
                if (preOutcome != null) {
                    val (code, bodyStr) = preOutcome
                    if (code in listOf(401, 403, 413, 429, 507)) {
                        return@runCatching Result.failure(IOException("upload_http_$code: $bodyStr"))
                    }
                    if (code in 200..299) {
                        val grant = runCatching { json.parseToJsonElement(bodyStr).jsonObject }.getOrNull()
                        if (grant != null) {
                            val direct = grant["direct"]?.jsonPrimitive?.booleanOrNull == true
                            val multipart = grant["multipart"]?.jsonPrimitive?.booleanOrNull == true
                            if (direct && multipart) {
                                return@runCatching performDirectMultipart(
                                    origin, endpoint, false, uploadToken, grant, totalSize, fileName, width, height, file, null, onProgress
                                )
                            }
                            if (direct) {
                                val putUrl = grant["putUrl"]?.jsonPrimitive?.contentOrNull.orEmpty()
                                val id = grant["id"]?.jsonPrimitive?.contentOrNull.orEmpty()
                                val confirmToken = grant["confirmToken"]?.jsonPrimitive?.contentOrNull.orEmpty()
                                val ct = grant["contentType"]?.jsonPrimitive?.contentOrNull ?: mimeType
                                val expiresAt = grant["expiresAt"]?.jsonPrimitive?.longOrNull ?: 0L
                                if (putUrl.isNotBlank() && id.isNotBlank() && confirmToken.isNotBlank()) {
                                    val mt = runCatching { ct.toMediaType() }.getOrElse { "application/octet-stream".toMediaType() }
                                    val putReq = Request.Builder().url(putUrl).put(ProgressFileRequestBody(file, mt, onProgress)).build()
                                    val putOk = transferClient.newCall(putReq).execute().use { it.isSuccessful }
                                    if (putOk) {
                                        val confPayload = buildJsonObject {
                                            put("id", id)
                                            put("size", totalSize)
                                            put("contentType", ct)
                                            put("name", fileName)
                                            put("width", width)
                                            put("height", height)
                                            put("expiresAt", expiresAt)
                                            put("confirmToken", confirmToken)
                                        }.toString()
                                        val confReq = Request.Builder()
                                            .url("$origin$endpoint?confirm=1")
                                            .header("Authorization", "Bearer $uploadToken")
                                            .post(confPayload.toRequestBody(JSON_MEDIA))
                                            .build()
                                        return@runCatching sendOnce(confReq, onProgress)
                                    }
                                }
                            }
                        }
                    }
                }
            }
            if (totalSize > UPLOAD_STANDARD_MAX_BYTES) {
                return@runCatching Result.failure(IOException("upload_http_413: {\"code\":\"file_too_large\"}"))
            }
            val httpUrl = "$origin$endpoint".toHttpUrlOrNull()?.newBuilder()?.apply {
                if (fileName.isNotBlank()) addQueryParameter("name", fileName)
                if (width > 0) addQueryParameter("w", width.toString())
                if (height > 0) addQueryParameter("h", height.toString())
            }?.build() ?: return@runCatching Result.failure(IOException("bad_url"))
            val mediaType = runCatching { mimeType.toMediaType() }.getOrElse { "application/octet-stream".toMediaType() }
            val req = Request.Builder()
                .url(httpUrl)
                .header("Authorization", "Bearer $uploadToken")
                .post(ProgressFileRequestBody(file, mediaType, onProgress))
                .build()
            sendFile(req, again, onProgress)
        }.getOrElse { Result.failure(it) }
    }

    /**
     * Stream an image, video, or arbitrary document to `/api/files` (place) or `/api/home/files` (DM/group).
     * Negotiates direct-to-R2 presigned PUT (>= 256 KiB non-image) or resumable multipart (>= 16 MiB),
     * falling back cleanly to POST on self-hosted servers.
     */
    suspend fun uploadFile(
        baseUrl: String,
        isHome: Boolean,
        uploadToken: String,
        bytes: ByteArray,
        fileName: String,
        mimeType: String,
        width: Int = 0,
        height: Int = 0,
        /** Asks again by itself for a moment. A message on its way has its own patience ([gg.rooftop.Rooftop.core.model.Outbox]). */
        again: Boolean = true,
        onProgress: (Float) -> Unit = {},
    ): Result<FileRef> = withContext(Dispatchers.IO) {
        runCatching {
            val origin = baseUrl.trimEnd('/')
            val endpoint = if (isHome) "/api/home/files" else "/api/files"
            val isImage = mimeType.startsWith("image/")
            if (!isImage && bytes.size >= 256 * 1024) {
                val wantsMultipart = bytes.size.toLong() >= UPLOAD_MULTIPART_THRESHOLD
                val prePayload = buildJsonObject {
                    put("size", bytes.size)
                    put("name", fileName)
                    put("contentType", mimeType)
                    put("width", width)
                    put("height", height)
                    put("multipart", wantsMultipart)
                }.toString()
                val preReq = Request.Builder()
                    .url("$origin$endpoint?presign=1")
                    .header("Authorization", "Bearer $uploadToken")
                    .post(prePayload.toRequestBody(JSON_MEDIA))
                    .build()
                val preOutcome = runCatching {
                    transferClient.newCall(preReq).execute().use { res -> res.code to res.body?.string().orEmpty() }
                }.getOrNull()
                if (preOutcome != null) {
                    val (code, bodyStr) = preOutcome
                    if (code in listOf(401, 403, 413, 429, 507)) {
                        return@runCatching Result.failure(IOException("upload_http_$code: $bodyStr"))
                    }
                    if (code in 200..299) {
                        val grant = runCatching { json.parseToJsonElement(bodyStr).jsonObject }.getOrNull()
                        if (grant != null) {
                            val direct = grant["direct"]?.jsonPrimitive?.booleanOrNull == true
                            val multipart = grant["multipart"]?.jsonPrimitive?.booleanOrNull == true
                            if (direct && multipart) {
                                return@runCatching performDirectMultipart(
                                    origin, endpoint, false, uploadToken, grant, bytes.size.toLong(), fileName, width, height, null, bytes, onProgress
                                )
                            }
                            if (direct) {
                                val putUrl = grant["putUrl"]?.jsonPrimitive?.contentOrNull.orEmpty()
                                val id = grant["id"]?.jsonPrimitive?.contentOrNull.orEmpty()
                                val confirmToken = grant["confirmToken"]?.jsonPrimitive?.contentOrNull.orEmpty()
                                val ct = grant["contentType"]?.jsonPrimitive?.contentOrNull ?: mimeType
                                val expiresAt = grant["expiresAt"]?.jsonPrimitive?.longOrNull ?: 0L
                                if (putUrl.isNotBlank() && id.isNotBlank() && confirmToken.isNotBlank()) {
                                    val mt = runCatching { ct.toMediaType() }.getOrElse { "application/octet-stream".toMediaType() }
                                    val putReq = Request.Builder().url(putUrl).put(ProgressByteRequestBody(bytes, mt, onProgress)).build()
                                    val putOk = transferClient.newCall(putReq).execute().use { it.isSuccessful }
                                    if (putOk) {
                                        val confPayload = buildJsonObject {
                                            put("id", id)
                                            put("size", bytes.size)
                                            put("contentType", ct)
                                            put("name", fileName)
                                            put("width", width)
                                            put("height", height)
                                            put("expiresAt", expiresAt)
                                            put("confirmToken", confirmToken)
                                        }.toString()
                                        val confReq = Request.Builder()
                                            .url("$origin$endpoint?confirm=1")
                                            .header("Authorization", "Bearer $uploadToken")
                                            .post(confPayload.toRequestBody(JSON_MEDIA))
                                            .build()
                                        return@runCatching sendOnce(confReq, onProgress)
                                    }
                                }
                            }
                        }
                    }
                }
            }
            val httpUrl = "$origin$endpoint".toHttpUrlOrNull()?.newBuilder()?.apply {
                if (fileName.isNotBlank()) addQueryParameter("name", fileName)
                if (width > 0) addQueryParameter("w", width.toString())
                if (height > 0) addQueryParameter("h", height.toString())
            }?.build() ?: return@runCatching Result.failure(IOException("bad_url"))

            val mediaType = runCatching { mimeType.toMediaType() }.getOrElse { "application/octet-stream".toMediaType() }
            val body = ProgressByteRequestBody(bytes, mediaType, onProgress)
            val req = Request.Builder()
                .url(httpUrl)
                .header("Authorization", "Bearer $uploadToken")
                .post(body)
                .build()
            sendFile(req, again, onProgress)
        }.getOrElse { Result.failure(it) }
    }

    internal suspend fun sendFile(req: Request, again: Boolean = true, onProgress: (Float) -> Unit = {}): Result<FileRef> = withContext(Dispatchers.IO) {
        runCatching {
            var answer = sendOnce(req, onProgress)
            for (wait in if (again) UNCHECKED_WAITS_MS else emptyList()) {
                if (uploadRefusal(answer.exceptionOrNull()?.message) != UploadRefusal.UNCHECKED) break
                delay(wait)
                answer = sendOnce(req, onProgress)
            }
            answer
        }.getOrElse { Result.failure(it) }
    }

    private fun sendOnce(req: Request, onProgress: (Float) -> Unit): Result<FileRef> =
        transferClient.newCall(req).execute().use { res ->
            val text = res.body?.string().orEmpty()
            if (!res.isSuccessful) return@use Result.failure(IOException("upload_http_${res.code}: $text"))
            onProgress(1f)
            Result.success(json.decodeFromString<FileRef>(text))
        }

    /** Upload an opaque client-side AES-256-GCM encrypted blob (`?encrypted=1`) for E2EE DMs or channels. */
    suspend fun uploadEncrypted(
        baseUrl: String,
        isHome: Boolean,
        uploadToken: String,
        ciphertext: ByteArray,
        onProgress: (Float) -> Unit = {},
    ): Result<FileRef> = withContext(Dispatchers.IO) {
        runCatching {
            val origin = baseUrl.trimEnd('/')
            val endpoint = if (isHome) "/api/home/files" else "/api/files"
            if (ciphertext.size >= 64 * 1024) {
                val wantsMultipart = ciphertext.size.toLong() >= UPLOAD_MULTIPART_THRESHOLD
                val prePayload = buildJsonObject {
                    put("size", ciphertext.size)
                    put("multipart", wantsMultipart)
                }.toString()
                val preReq = Request.Builder()
                    .url("$origin$endpoint?encrypted=1&presign=1")
                    .header("Authorization", "Bearer $uploadToken")
                    .post(prePayload.toRequestBody(JSON_MEDIA))
                    .build()
                val preOutcome = runCatching {
                    transferClient.newCall(preReq).execute().use { res -> res.code to res.body?.string().orEmpty() }
                }.getOrNull()
                if (preOutcome != null) {
                    val (code, bodyStr) = preOutcome
                    if (code in listOf(401, 403, 413, 429, 507)) {
                        return@runCatching Result.failure(IOException("upload_http_$code: $bodyStr"))
                    }
                    if (code in 200..299) {
                        val grant = runCatching { json.parseToJsonElement(bodyStr).jsonObject }.getOrNull()
                        if (grant != null) {
                            val direct = grant["direct"]?.jsonPrimitive?.booleanOrNull == true
                            val multipart = grant["multipart"]?.jsonPrimitive?.booleanOrNull == true
                            if (direct && multipart) {
                                return@runCatching performDirectMultipart(
                                    origin, endpoint, true, uploadToken, grant, ciphertext.size.toLong(), "", 0, 0, null, ciphertext, onProgress
                                )
                            }
                            if (direct) {
                                val putUrl = grant["putUrl"]?.jsonPrimitive?.contentOrNull.orEmpty()
                                val id = grant["id"]?.jsonPrimitive?.contentOrNull.orEmpty()
                                val confirmToken = grant["confirmToken"]?.jsonPrimitive?.contentOrNull.orEmpty()
                                val expiresAt = grant["expiresAt"]?.jsonPrimitive?.longOrNull ?: 0L
                                if (putUrl.isNotBlank() && id.isNotBlank() && confirmToken.isNotBlank()) {
                                    val putReq = Request.Builder()
                                        .url(putUrl)
                                        .put(ProgressByteRequestBody(ciphertext, "application/octet-stream".toMediaType(), onProgress))
                                        .build()
                                    val putOk = transferClient.newCall(putReq).execute().use { it.isSuccessful }
                                    if (putOk) {
                                        val confPayload = buildJsonObject {
                                            put("id", id)
                                            put("size", ciphertext.size)
                                            put("expiresAt", expiresAt)
                                            put("confirmToken", confirmToken)
                                        }.toString()
                                        val confReq = Request.Builder()
                                            .url("$origin$endpoint?encrypted=1&confirm=1")
                                            .header("Authorization", "Bearer $uploadToken")
                                            .post(confPayload.toRequestBody(JSON_MEDIA))
                                            .build()
                                        return@runCatching sendOnce(confReq, onProgress)
                                    }
                                }
                            }
                        }
                    }
                }
            }
            val httpUrl = "$origin$endpoint".toHttpUrlOrNull()?.newBuilder()
                ?.addQueryParameter("encrypted", "1")
                ?.build() ?: return@runCatching Result.failure(IOException("bad_url"))
            val body = ProgressByteRequestBody(ciphertext, "application/octet-stream".toMediaType(), onProgress)
            val req = Request.Builder()
                .url(httpUrl)
                .header("Authorization", "Bearer $uploadToken")
                .post(body)
                .build()
            sendOnce(req, onProgress)
        }.getOrElse { Result.failure(it) }
    }

    /** Download raw bytes for in-memory AES-256-GCM decryption of E2EE attachments. */
    suspend fun downloadRawBytes(url: String): Result<ByteArray> = withContext(Dispatchers.IO) {
        runCatching {
            val req = Request.Builder()
                .url(url)
                .header("User-Agent", "RooftopAndroid/$appVersion")
                .get()
                .build()
            transferClient.newCall(req).execute().use { res ->
                if (!res.isSuccessful) return@use Result.failure(IOException("download_http_${res.code}"))
                Result.success(res.body?.bytes() ?: ByteArray(0))
            }
        }.getOrElse { Result.failure(it) }
    }

    /** A file of a message into [to], as it comes: a long video never stands in memory. */
    suspend fun downloadTo(url: String, to: File): Result<Unit> = withContext(Dispatchers.IO) {
        runCatching {
            val req = Request.Builder().url(url).header("User-Agent", "RooftopAndroid/$appVersion").get().build()
            transferClient.newCall(req).execute().use { res ->
                if (!res.isSuccessful) throw IOException("download_http_${res.code}")
                val from = res.body?.byteStream() ?: throw IOException("download_empty")
                to.outputStream().use { out ->
                    val some = ByteArray(64 * 1024)
                    while (true) {
                        // The viewer closed: the rest is not wanted.
                        ensureActive()
                        val n = from.read(some)
                        if (n < 0) break
                        out.write(some, 0, n)
                    }
                }
            }
        }
    }

    /** Sound of the feedback sheet, for the words in it. `live`: the sentence is still being said. */
    suspend fun transcribeFeedbackAudio(wav: ByteArray, live: Boolean, lang: String = prefs.language): Answer = withContext(Dispatchers.IO) {
        runCatching {
            val pass = getPass(frontAudience(), lang) ?: return@withContext Answer(403)
            val req = Request.Builder()
                .url("$frontUrl/api/f/stt?lang=${lang.take(2).lowercase()}${if (live) "&live=1" else ""}")
                .header("Authorization", "Bearer $pass")
                .post(wav.toRequestBody("application/octet-stream".toMediaType()))
                .build()
            client.newCall(req).execute().use { res -> Answer(res.code, res.body?.string().orEmpty()) }
        }.getOrDefault(Answer(0))
    }

    /** [id] is the same from one try to the next: the server files it once. */
    suspend fun sendFeedback(
        id: String,
        text: String,
        shotsDataUrls: List<String> = emptyList(),
        videoDataUrl: String? = null,
        spoken: Boolean = false,
        view: String = "native-android",
        size: String = "",
        diagnostics: String = "",
        lang: String = prefs.language,
    ): Result<Unit> = withContext(Dispatchers.IO) {
        runCatching {
            val pass = feedbackPass(getPass(frontAudience(), lang))
            val payload = buildJsonObject {
                put("id", id)
                put("text", text.trim())
                put("version", appVersion)
                put("platform", "android")
                put("view", view.ifBlank { "native-android" })
                if (size.isNotBlank()) put("size", size)
                put("source", "native")
                put("spoken", spoken)
                if (shotsDataUrls.isNotEmpty()) {
                    put("shots", buildJsonArray { shotsDataUrls.take(6).forEach { add(kotlinx.serialization.json.JsonPrimitive(it)) } })
                }
                if (!videoDataUrl.isNullOrBlank()) {
                    put("video", videoDataUrl)
                }
                if (diagnostics.isNotBlank()) put("diagnostics", diagnostics)
            }.toString()
            val req = Request.Builder()
                .url("$frontUrl/api/feedback")
                .header("Authorization", "Bearer $pass")
                .post(payload.toRequestBody(JSON_MEDIA))
                .build()
            transferClient.newCall(req).execute().use { res ->
                if (res.isSuccessful) Result.success(Unit)
                else Result.failure(IOException("feedback_http_${res.code}"))
            }
        }.getOrElse { Result.failure(it) }
    }

    /** Automatically report a fatal voice/media failure to `POST /api/audio-incident` (Bearer pass auth). */
    suspend fun sendAudioIncident(
        kind: String,
        detail: String,
        view: String = "android-voice",
        diagnostics: String = "",
        lang: String = prefs.language,
    ): Boolean = withContext(Dispatchers.IO) {
        if (!AndroidErrorReporter.shouldReportToFront(frontUrl)) return@withContext false
        runCatching {
            val pass = getPass(frontAudience(), lang) ?: return@runCatching false
            val payload = buildJsonObject {
                put("kind", kind.trim().take(40))
                put("detail", AndroidErrorReporter.scrubMessage(detail).take(240))
                put("version", appVersion)
                put("platform", "android-api${android.os.Build.VERSION.SDK_INT}")
                put("view", view.take(80))
                if (diagnostics.isNotBlank()) put("diagnostics", AndroidErrorReporter.scrubMessage(diagnostics))
            }.toString()
            val req = Request.Builder()
                .url("$frontUrl/api/audio-incident")
                .header("Authorization", "Bearer $pass")
                .header("User-Agent", "RooftopAndroid/$appVersion")
                .post(payload.toRequestBody(JSON_MEDIA))
                .build()
            client.newCall(req).execute().use { it.isSuccessful }
        }.getOrDefault(false)
    }

    /** Single-source What's New release notes from `https://dl.rooftop.gg/notes.json`, with local disk cache fallback. */
    suspend fun fetchReleaseNotes(langCode: String, cacheFile: File? = null): List<ReleaseNoteEntry> = withContext(Dispatchers.IO) {
        val raw = runCatching {
            val req = Request.Builder()
                .url("https://dl.rooftop.gg/notes.json?at=${System.currentTimeMillis() / 1000}")
                .header("User-Agent", "RooftopAndroid/$appVersion")
                .header("Cache-Control", "no-cache")
                .get()
                .build()
            client.newCall(req).execute().use { res ->
                if (!res.isSuccessful) return@use null
                res.body?.string()?.takeIf { it.isNotBlank() }
            }
        }.getOrNull()

        if (raw != null) {
            val parsed = parseReleaseNotes(raw, langCode, appVersion)
            if (parsed.isNotEmpty() && cacheFile != null) {
                runCatching {
                    cacheFile.parentFile?.mkdirs()
                    val tmp = File(cacheFile.parentFile, "${cacheFile.name}.tmp")
                    tmp.writeText(raw)
                    if (!tmp.renameTo(cacheFile)) {
                        cacheFile.writeText(raw)
                        tmp.delete()
                    }
                }
            }
            if (parsed.isNotEmpty()) return@withContext parsed
        }

        if (cacheFile != null && cacheFile.exists()) {
            val cached = runCatching { cacheFile.readText() }.getOrNull()
            if (!cached.isNullOrBlank()) {
                val parsed = parseReleaseNotes(cached, langCode, appVersion)
                if (parsed.isNotEmpty()) return@withContext parsed
            }
        }
        emptyList()
    }

    companion object {
        private val probeJson = Json { ignoreUnknownKeys = true; isLenient = true }

        /** Parses and validates `/api/info` from a standalone Rooftop server (never a multi-tenant hub carrying `places`). */
        internal fun parseStandaloneRooftopInfo(
            body: String,
            fallbackHost: String = "",
        ): gg.rooftop.Rooftop.core.model.SelfHostProbe? {
            if (body.toByteArray(Charsets.UTF_8).size > gg.rooftop.Rooftop.core.model.SELF_HOST_PROBE_MAX_BYTES) return null
            val obj = runCatching { probeJson.parseToJsonElement(body).jsonObject }.getOrNull() ?: return null
            if (obj["app"]?.jsonPrimitive?.contentOrNull != "rooftop") return null
            val places = obj["places"]
            if (places != null && places !is kotlinx.serialization.json.JsonNull) {
                val prim = places as? kotlinx.serialization.json.JsonPrimitive ?: return null
                if (!prim.isString || prim.content.isNotBlank()) return null
            }
            val rawName = obj["name"]?.jsonPrimitive?.contentOrNull?.trim().orEmpty()
            val name = rawName.ifEmpty { fallbackHost.ifEmpty { "Rooftop" } }
            val icon = obj["icon"]?.jsonPrimitive?.contentOrNull?.trim()?.takeIf { it.isNotEmpty() }
            val password = obj["password"]?.jsonPrimitive?.booleanOrNull == true
            val access = obj["access"]?.jsonPrimitive?.contentOrNull?.trim()?.takeIf { it.isNotEmpty() }
            val auth = obj["auth"] as? JsonObject
            fun allows(method: String) = (auth?.get(method) as? JsonPrimitive)?.booleanOrNull ?: true
            return gg.rooftop.Rooftop.core.model.SelfHostProbe(
                name = name,
                icon = icon,
                password = password,
                access = access,
                auth = gg.rooftop.Rooftop.core.model.SelfHostAuthMethods(emailCode = allows("emailCode"), emailPassword = allows("emailPassword")),
            )
        }

        /** True when `/api/info` answers as a standalone Rooftop server (never a multi-tenant hub carrying `places`). */
        internal fun isStandaloneRooftopInfo(body: String): Boolean =
            parseStandaloneRooftopInfo(body) != null

        /** Is a release note's line about this app (`shared/notes.ts` `Release.on`)? One that names no app is about all of them. */
        fun isForAndroid(on: String?): Boolean =
            on == null || on.split(' ').any { it == "all" || it == "phones" || it == "android" }

        /** Does this app have what version `note` changed? The list is the newest one, and a store is often behind it. */
        fun isHere(note: String, app: String): Boolean {
            val own = app.substringBefore('.').toIntOrNull() ?: return true
            return (note.substringBefore('.').toIntOrNull() ?: return true) <= own
        }

        /** Parse single-source `notes.json` for Android across all 11 locales, filtered to `<= currentAppVer`. */
        fun parseReleaseNotes(raw: String, langCode: String, currentAppVer: String): List<ReleaseNoteEntry> =
            runCatching {
                val arr = probeJson.parseToJsonElement(raw).jsonArray
                arr.asSequence().mapNotNull { el ->
                    runCatching {
                        val obj = el.jsonObject
                        val ver = obj["version"]?.jsonPrimitive?.contentOrNull ?: return@mapNotNull null
                        if (!isHere(ver, currentAppVer)) return@mapNotNull null
                        val date = obj["date"]?.jsonPrimitive?.contentOrNull ?: ""
                        val i18n = obj["i18n"]?.jsonObject
                        val said = when {
                            langCode.startsWith("fr", ignoreCase = true) -> obj["fr"]?.jsonObject
                            langCode.startsWith("en", ignoreCase = true) -> obj["en"]?.jsonObject
                            else -> i18n?.get(langCode)?.jsonObject
                                ?: (if (langCode.equals("es-419", ignoreCase = true)) i18n?.get("es")?.jsonObject else null)
                                ?: obj["en"]?.jsonObject
                        } ?: obj["en"]?.jsonObject ?: return@mapNotNull null
                        val on = obj["on"]?.jsonObject
                        fun list(key: String) = said[key]?.jsonArray?.mapNotNull { it.jsonPrimitive.contentOrNull }.orEmpty()
                            .filterIndexed { at, _ -> isForAndroid(on?.get(key)?.jsonArray?.getOrNull(at)?.jsonPrimitive?.contentOrNull) }
                        ReleaseNoteEntry(
                            version = ver,
                            date = date,
                            title = said["title"]?.jsonPrimitive?.contentOrNull?.takeIf { it.isNotBlank() },
                            newItems = list("new"),
                            betterItems = list("better"),
                            fixedItems = list("fixed"),
                        )
                    }.getOrNull()
                }.filter { it.newItems.isNotEmpty() || it.betterItems.isNotEmpty() || it.fixedItems.isNotEmpty() }
                    .take(30).toList()
            }.getOrDefault(emptyList())

        /** True only when `notes` has at least one Android-visible entry in `(prevSeen, currentAppVer]`. */
        fun hasUnseenNotes(notes: List<ReleaseNoteEntry>, prevSeen: String, currentAppVer: String): Boolean {
            val prevNum = prevSeen.substringBefore('.').toIntOrNull() ?: return false
            val curNum = currentAppVer.substringBefore('.').toIntOrNull() ?: return false
            if (curNum <= prevNum) return false
            return notes.any { entry ->
                val v = entry.version.substringBefore('.').toIntOrNull() ?: return@any false
                v > prevNum && v <= curNum &&
                    (entry.newItems.isNotEmpty() || entry.betterItems.isNotEmpty() || entry.fixedItems.isNotEmpty())
            }
        }

        private val JSON_MEDIA = "application/json; charset=utf-8".toMediaType()

        fun audienceOf(raw: String): String =
            runCatching { URI(raw).host?.lowercase()?.takeIf { it.isNotBlank() } }.getOrNull()
                ?: raw.removePrefix("https://").removePrefix("http://").substringBefore('/').substringBefore(':').lowercase()
    }
}

private class ProgressFileRequestBody(
    private val file: File,
    private val mediaType: MediaType,
    private val onProgress: (Float) -> Unit,
) : RequestBody() {
    override fun contentType(): MediaType = mediaType
    override fun contentLength(): Long = file.length()
    override fun writeTo(sink: BufferedSink) {
        val total = file.length().coerceAtLeast(1L)
        var sent = 0L
        val buf = ByteArray(64 * 1024)
        file.inputStream().use { input ->
            while (true) {
                val n = input.read(buf)
                if (n <= 0) break
                sink.write(buf, 0, n)
                sent += n
                onProgress((sent.toFloat() / total.toFloat()).coerceIn(0f, 0.99f))
            }
        }
    }
}

private class ProgressByteRequestBody(
    private val bytes: ByteArray,
    private val mediaType: MediaType,
    private val onProgress: (Float) -> Unit,
) : RequestBody() {
    override fun contentType(): MediaType = mediaType
    override fun contentLength(): Long = bytes.size.toLong()
    override fun writeTo(sink: BufferedSink) {
        val total = bytes.size.coerceAtLeast(1)
        var offset = 0
        val chunk = 16 * 1024
        while (offset < bytes.size) {
            val count = minOf(chunk, bytes.size - offset)
            sink.write(bytes, offset, count)
            offset += count
            onProgress((offset.toFloat() / total).coerceIn(0f, 0.99f))
        }
    }
}
