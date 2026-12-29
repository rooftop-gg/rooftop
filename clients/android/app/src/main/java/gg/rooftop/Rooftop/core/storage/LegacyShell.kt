package gg.rooftop.Rooftop.core.storage

import android.annotation.SuppressLint
import android.content.Context
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebStorage
import android.webkit.WebView
import android.webkit.WebViewClient
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import java.io.File

/** What the app from before 2786 (a web page in a shell) left on this phone. */
data class LegacyShellState(
    /** The account's session, as a Cookie header. */
    val cookie: String?,
    /** Recovery keys of the encryption vault, by the name of the database each was in. */
    val recoveryKeys: Map<String, String>,
) {
    fun recoveryKeyFor(origin: String, ownerId: String): String? =
        recoveryKeys["${LegacyShell.VAULT_DB_PREFIX}${origin.trim().lowercase()}:$ownerId"]
}

/**
 * Reads, once, the session and the vault's key that the web shell kept in its page's storage. Android keeps those files
 * through the update, but only a WebView can read them: one is opened off screen on the shell's own address, answered
 * from here and never from the network, and closed.
 */
class LegacyShell(private val context: Context) {

    fun isPresent(): Boolean = File(context.applicationInfo.dataDir, "app_webview").isDirectory

    /** Null when it could not be read this time. */
    @SuppressLint("SetJavaScriptEnabled")
    suspend fun read(): LegacyShellState? = withContext(Dispatchers.Main) {
        val answer = CompletableDeferred<String>()
        val view = runCatching { WebView(context) }.getOrNull() ?: return@withContext null
        try {
            view.settings.javaScriptEnabled = true
            view.settings.domStorageEnabled = true
            view.addJavascriptInterface(Listener(answer), "RooftopLegacy")
            view.webViewClient = object : WebViewClient() {
                override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse =
                    WebResourceResponse(
                        "text/html",
                        "utf-8",
                        (if (request.url.toString() == ADDRESS) PAGE else "").byteInputStream(),
                    )
            }
            view.loadUrl(ADDRESS)
            withTimeoutOrNull(READ_TIMEOUT_MS) { answer.await() }?.let(::parse)
        } finally {
            view.destroy()
        }
    }

    /** Once everything has been taken over: the session and the key do not stay behind in a second copy. */
    suspend fun erase() = withContext(Dispatchers.Main) {
        runCatching { WebStorage.getInstance().deleteAllData() }
        Unit
    }

    private class Listener(private val answer: CompletableDeferred<String>) {
        @JavascriptInterface
        fun done(said: String) {
            answer.complete(said)
        }
    }

    companion object {
        /** The address the shell gave its page (Capacitor, https scheme): storage belongs to it. */
        private const val ADDRESS = "https://localhost/"
        private const val READ_TIMEOUT_MS = 8_000L
        const val VAULT_DB_PREFIX = "rooftop-e2ee-state-v1:"

        private val PAGE = """
            <!doctype html><script>
            (async () => {
              const out = { cookies: null, vaults: [], error: null }
              try {
                out.cookies = localStorage.getItem('rooftop.cookies')
                for (const { name } of await indexedDB.databases()) {
                  if (!name || !name.startsWith('$VAULT_DB_PREFIX')) continue
                  const db = await new Promise((ok, no) => { const r = indexedDB.open(name); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error) })
                  if (db.objectStoreNames.contains('kv')) {
                    const kept = await new Promise((ok, no) => { const r = db.transaction('kv').objectStore('kv').getAll(); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error) })
                    for (const one of kept) if (one && one.recoveryKey) out.vaults.push({ name, recoveryKey: one.recoveryKey })
                  }
                  db.close()
                }
              } catch (e) { out.error = String(e) }
              RooftopLegacy.done(JSON.stringify(out))
            })()
            </script>
        """.trimIndent()

        /** Null when the page said it could not read: nothing is concluded from half an answer. */
        internal fun parse(said: String): LegacyShellState? = runCatching {
            val root = Json.parseToJsonElement(said).jsonObject
            if (root.text("error") != null) return null
            val cookie = root.text("cookies")
                ?.let { Json.parseToJsonElement(it).jsonObject }
                ?.mapNotNull { (name, value) ->
                    (value as? JsonPrimitive)?.contentOrNull?.takeIf { it.isNotBlank() }?.let { "$name=$it" }
                }
                ?.joinToString("; ")
                ?.takeIf { it.isNotBlank() && it.none { c -> c == '\r' || c == '\n' } }
            val keys = root["vaults"]?.jsonArray.orEmpty().mapNotNull { one ->
                val name = one.jsonObject.text("name") ?: return@mapNotNull null
                val key = one.jsonObject.text("recoveryKey") ?: return@mapNotNull null
                name to key
            }.toMap()
            LegacyShellState(cookie, keys)
        }.getOrNull()

        private fun JsonObject.text(name: String): String? =
            (this[name] as? JsonPrimitive)?.contentOrNull?.takeIf { it.isNotBlank() }
    }
}
