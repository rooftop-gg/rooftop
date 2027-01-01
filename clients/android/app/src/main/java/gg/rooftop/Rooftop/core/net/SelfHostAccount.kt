package gg.rooftop.Rooftop.core.net

import gg.rooftop.Rooftop.core.model.SELF_HOST_PROBE_MAX_BYTES
import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody

/** What a self-hosted server answers to someone opening an account on it. */
sealed interface SelfHostSession {
    data class Open(val cookie: String, val name: String) : SelfHostSession {
        override fun toString() = "Open($name)"
    }

    /** Signed in, but it still has no handle to go by: [why] is the server's word on the one given, if any was. */
    data class NoHandle(val cookie: String, val why: String) : SelfHostSession {
        override fun toString() = "NoHandle($why)"
    }

    data class Refused(val code: String) : SelfHostSession
}

/** The pass that says who one is at the door of a self-hosted server. */
sealed interface SelfHostPass {
    data class Ready(val token: String) : SelfHostPass {
        override fun toString() = "Ready"
    }

    /** The session is over: one signs in again. */
    data object SignedOut : SelfHostPass

    /** It did not answer, or not now: asked again later, and the session stays. */
    data object Later : SelfHostPass
}

/**
 * The accounts of self-hosted servers, each on its own (`/account` of that server, as `self_host_auth.rs` of Desktop).
 * It shares nothing with the Rooftop account: no cookie, no pass, and a redirection is never followed.
 */
class SelfHostAccount(from: OkHttpClient, private val appVersion: String, private val lang: () -> String) {
    private val client = from.newBuilder()
        .followRedirects(false)
        .followSslRedirects(false)
        .connectTimeout(6, TimeUnit.SECONDS)
        .readTimeout(15, TimeUnit.SECONDS)
        .callTimeout(20, TimeUnit.SECONDS)
        .build()
    private val json = Json { ignoreUnknownKeys = true; isLenient = true }

    private class Answer(val code: Int, val body: JsonObject?, val cookie: String?) {
        val fine get() = code in 200..299
        fun text(key: String) = (body?.get(key) as? JsonPrimitive)?.contentOrNull?.trim()?.takeIf { it.isNotEmpty() }
        val refusal: String
            get() = text("error") ?: when (code) {
                401 -> "unauthorized"
                403 -> "forbidden"
                404, 405 -> "not_supported"
                409 -> "exists"
                429 -> "busy"
                else -> "http_$code"
            }
    }

    /** No `Origin`: behind a proxy the server cannot tell its own, and `x-rooftop-device` says an app is asking. */
    private fun ask(base: String, path: String, cookie: String?, body: JsonObject?): Answer {
        val request = Request.Builder()
            .url(base.trimEnd('/') + path)
            .header("User-Agent", "RooftopAndroid/$appVersion")
            .header("X-Rooftop-Device", """{"kind":"android","os":"Android","version":"$appVersion"}""")
            .header("X-Lang", lang())
        cookie?.let { request.header("Cookie", it) }
        if (body != null) request.post(body.toString().toRequestBody(JSON_TYPE))
        client.newCall(request.build()).execute().use { res ->
            val text = res.body?.source()?.let { src ->
                src.request(SELF_HOST_PROBE_MAX_BYTES + 1L)
                if (src.buffer.size > SELF_HOST_PROBE_MAX_BYTES) throw IOException("too_large")
                src.buffer.readUtf8()
            }.orEmpty()
            val said = runCatching { json.parseToJsonElement(text).jsonObject }.getOrNull()
            return Answer(res.code, said, sessionOf(res.headers("Set-Cookie")))
        }
    }

    private suspend fun <T> asking(otherwise: T, what: () -> T): T =
        withContext(Dispatchers.IO) { runCatching(what).getOrDefault(otherwise) }

    suspend fun withPassword(base: String, email: String, password: String, signUp: Boolean, handle: String): SelfHostSession =
        asking(SelfHostSession.Refused(DOWN)) {
            val res = ask(base, "/account/auth/password/" + if (signUp) "sign-up" else "sign-in", null, buildJsonObject {
                put("email", email)
                put("password", password)
            })
            opened(base, res, handle)
        }

    /** Null once the code is on its way, or why it is not. */
    suspend fun sendCode(base: String, email: String): String? = asking(DOWN) {
        val res = ask(base, "/account/auth/email-otp/send-verification-otp", null, buildJsonObject {
            put("email", email)
            put("type", "sign-in")
        })
        if (res.fine) null else res.refusal
    }

    suspend fun withCode(base: String, email: String, code: String, handle: String): SelfHostSession =
        asking(SelfHostSession.Refused(DOWN)) {
            val res = ask(base, "/account/auth/sign-in/email-otp", null, buildJsonObject {
                put("email", email)
                put("otp", code)
            })
            opened(base, res, handle)
        }

    suspend fun takeHandle(base: String, cookie: String, handle: String): SelfHostSession =
        asking(SelfHostSession.NoHandle(cookie, DOWN)) { named(base, cookie, handle) }

    private fun opened(base: String, res: Answer, handle: String): SelfHostSession {
        if (!res.fine) return SelfHostSession.Refused(res.refusal)
        val cookie = res.cookie ?: return SelfHostSession.Refused(DOWN)
        val account = ask(base, "/account", cookie, null)
        if (!account.fine || (account.body?.get("signedIn") as? JsonPrimitive)?.booleanOrNull != true) return SelfHostSession.Refused(DOWN)
        account.text("name")?.let { return SelfHostSession.Open(cookie, it) }
        return if (handle.isBlank()) SelfHostSession.NoHandle(cookie, "handle_required") else named(base, cookie, handle)
    }

    private fun named(base: String, cookie: String, handle: String): SelfHostSession {
        val res = ask(base, "/account", cookie, buildJsonObject { put("name", handle.trim()) })
        return if (res.fine) SelfHostSession.Open(cookie, res.text("name") ?: handle.trim()) else SelfHostSession.NoHandle(cookie, res.refusal)
    }

    suspend fun pass(base: String, cookie: String): SelfHostPass = asking(SelfHostPass.Later) {
        val res = ask(base, "/account/token", cookie, buildJsonObject { put("aud", RooftopHttp.audienceOf(base)) })
        val token = res.text("token")
        when {
            // 409: signed in, without the handle a pass is made of. Signing in again asks for it.
            res.code == 401 || res.code == 409 -> SelfHostPass.SignedOut
            res.fine && token != null -> SelfHostPass.Ready(token)
            else -> SelfHostPass.Later
        }
    }

    /** Best effort: the server is going from the list, its session with it. */
    suspend fun signOut(base: String, cookie: String) {
        asking(Unit) { ask(base, "/account/signout", cookie, buildJsonObject {}) }
    }

    companion object {
        /** It did not answer, or not as a Rooftop server does. */
        const val DOWN = "down"
        private val JSON_TYPE = "application/json; charset=utf-8".toMediaType()

        /** The `Cookie` header of the session these `Set-Cookie` open; null when they open none. */
        internal fun sessionOf(setCookies: List<String>): String? {
            val jar = LinkedHashMap<String, String>()
            for (raw in setCookies) {
                val parts = raw.split(';')
                val name = parts[0].substringBefore('=', "").trim()
                val value = parts[0].substringAfter('=', "").trim()
                val over = parts.drop(1).any { it.trim().startsWith("Max-Age=", true) && (it.substringAfter('=').trim().toLongOrNull() ?: 1L) <= 0L }
                if (name.isEmpty()) continue
                if (over || value.isEmpty()) jar.remove(name) else jar[name] = value
            }
            return jar.entries.joinToString("; ") { "${it.key}=${it.value}" }.ifEmpty { null }
        }
    }
}
