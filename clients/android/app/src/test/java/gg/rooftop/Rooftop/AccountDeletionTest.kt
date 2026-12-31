package gg.rooftop.Rooftop

import android.content.Context
import android.content.ContextWrapper
import android.content.SharedPreferences
import gg.rooftop.Rooftop.core.model.GoodbyeAnswer
import gg.rooftop.Rooftop.core.net.RooftopHttp
import gg.rooftop.Rooftop.core.storage.AppPrefs
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.lang.reflect.Proxy
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread

private const val COOKIE = "rooftop.session_token=one"

/** A phone whose preferences are [kept]. */
@Suppress("UNCHECKED_CAST")
internal fun phoneKeeping(kept: MutableMap<String, Any?>): Context {
    lateinit var editor: SharedPreferences.Editor
    editor = Proxy.newProxyInstance(AppPrefs::class.java.classLoader, arrayOf(SharedPreferences.Editor::class.java)) { _, method, args ->
        when {
            method.name.startsWith("put") -> editor.also { kept[args[0] as String] = args[1] }
            method.name == "remove" -> editor.also { kept.remove(args[0]) }
            method.name == "commit" -> true
            method.name == "apply" -> null
            else -> editor
        }
    } as SharedPreferences.Editor
    val prefs = Proxy.newProxyInstance(AppPrefs::class.java.classLoader, arrayOf(SharedPreferences::class.java)) { _, method, args ->
        when (method.name) {
            "edit" -> editor
            "contains" -> args[0] in kept
            "getAll" -> kept
            else -> if (method.name.startsWith("get")) kept[args[0]] ?: args[1] else null
        }
    } as SharedPreferences
    val folder = File(System.getProperty("java.io.tmpdir")!!)
    return object : ContextWrapper(null) {
        override fun getSharedPreferences(name: String?, mode: Int) = prefs
        override fun getFilesDir() = folder
    }
}

/** The account service answering for real, on this machine. */
class AccountDeletionTest {
    private val door = ServerSocket(0, 8, InetAddress.getByName("127.0.0.1"))
    private val asked = CopyOnWriteArrayList<String>()
    private var answer: (String) -> Pair<Int, String> = { 200 to "{}" }
    private val kept = HashMap<String, Any?>()
    private val http = RooftopHttp(AppPrefs(phoneKeeping(kept)), siteUrl = "http://127.0.0.1:${door.localPort}").apply { restoreSession(COOKIE) }

    init {
        thread(isDaemon = true) { while (!door.isClosed) runCatching { door.accept() }.getOrNull()?.let { thread(isDaemon = true) { it.use(::serve) } } }
    }

    @After
    fun close() = door.close()

    private fun serve(socket: Socket) {
        val input = socket.getInputStream().buffered()
        fun line() = buildString { while (true) { val c = input.read(); if (c < 0 || c == '\n'.code) break; append(c.toChar()) } }.trim()
        val path = line().split(' ')[1]
        val length = generateSequence { line().ifEmpty { null } }.toList().firstOrNull { it.startsWith("Content-Length:", true) }?.substringAfter(':')?.trim()?.toInt() ?: 0
        val body = String(ByteArray(length) { input.read().toByte() })
        asked += "$path $body".trim()
        val (code, said) = answer(path)
        socket.getOutputStream().write("HTTP/1.1 $code x\r\nSet-Cookie: rooftop.session_token=again; Path=/\r\nContent-Length: ${said.length}\r\nConnection: close\r\n\r\n$said".toByteArray())
    }

    @Test
    fun `deleted, the session is closed and the answer has reached the service`() = runBlocking {
        assertTrue(http.deleteAccount(GoodbyeAnswer().toggled("bugs").written("too loud"), "en").isSuccess)
        assertEquals(listOf("""/account/delete {"reasons":["bugs"],"why":"too loud"}"""), asked.toList())
        assertNull(http.currentCookie())
    }

    @Test
    fun `refused, the session goes on and the reason is given`() = runBlocking {
        answer = { 403 to """{"error":"stale"}""" }
        assertEquals("stale", http.deleteAccount(GoodbyeAnswer(), "en").exceptionOrNull()?.message)
        assertEquals(listOf("/account/delete {}"), asked.toList())
        assertEquals(COOKIE, http.currentCookie())
    }

    @Test
    fun `an answer that comes after the session was closed does not open it again`() = runBlocking {
        val (reached, closed) = CountDownLatch(1) to CountDownLatch(1)
        answer = { path ->
            if (path == "/account") { reached.countDown(); closed.await(5, TimeUnit.SECONDS) }
            200 to """{"signedIn":true}"""
        }
        val reading = async { http.getAccount("en") }
        kotlinx.coroutines.yield()
        assertTrue(reached.await(5, TimeUnit.SECONDS))
        http.clearSession()
        closed.countDown()
        reading.await()
        assertNull(http.currentCookie())
        assertTrue(kept.values.none { "session_token" in it.toString() })
    }

    @Test
    fun `during a session, a renewed cookie is kept, and so is that of the next sign-in`() = runBlocking {
        answer = { 200 to """{"signedIn":true}""" }
        http.getAccount("en")
        assertEquals("rooftop.session_token=again", http.currentCookie())
        http.clearSession()
        http.verifyOtp("mia@example.com", "123456", "en")
        assertEquals("rooftop.session_token=again", http.currentCookie())
    }
}
