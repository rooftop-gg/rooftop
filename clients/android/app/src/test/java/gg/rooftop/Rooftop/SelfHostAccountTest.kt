package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.core.crypto.DeviceIdentity
import gg.rooftop.Rooftop.core.net.PlaceEvent
import gg.rooftop.Rooftop.core.net.PlaceSocket
import gg.rooftop.Rooftop.core.net.RooftopHttp
import gg.rooftop.Rooftop.core.net.SelfHostAccount
import gg.rooftop.Rooftop.core.net.SelfHostPass
import gg.rooftop.Rooftop.core.net.SelfHostSession
import gg.rooftop.Rooftop.core.storage.AppPrefs
import java.io.InputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.security.MessageDigest
import java.util.Base64
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.concurrent.thread
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The account one has on a self-hosted server, against a server that answers for real on this machine. */
class SelfHostAccountTest {
    private class Said(val code: Int, val body: String = "{}", val headers: List<String> = emptyList())

    private val door = ServerSocket(0, 8, InetAddress.getByName("127.0.0.1"))
    private val base = "http://127.0.0.1:${door.localPort}"
    private val asked = CopyOnWriteArrayList<String>()
    private val heads = CopyOnWriteArrayList<String>()
    private val hellos = CopyOnWriteArrayList<String>()
    private var answers: (String, String) -> Said = { _, _ -> Said(404) }

    // Signed in to Rooftop: none of it may reach the server.
    private val http = RooftopHttp(AppPrefs(phoneKeeping(HashMap())), siteUrl = "https://rooftop.test", frontUrl = "https://rooftop.test")
        .apply { restoreSession("rooftop.session_token=ROOFTOP-SECRET") }
    private val accounts = http.selfHostAccount
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    init {
        thread(isDaemon = true) { while (!door.isClosed) runCatching { door.accept() }.getOrNull()?.let { thread(isDaemon = true) { runCatching { it.use(::serve) } } } }
    }

    @After
    fun close() {
        scope.cancel()
        door.close()
    }

    private fun serve(socket: Socket) {
        val input = socket.getInputStream().buffered()
        fun line() = buildString { while (true) { val c = input.read(); if (c < 0 || c == '\n'.code) break; append(c.toChar()) } }.trim()
        val (method, path) = line().split(' ')
        val head = generateSequence { line().ifEmpty { null } }.toList()
        heads += head.joinToString("\n")
        fun header(name: String) = head.firstOrNull { it.startsWith("$name:", true) }?.substringAfter(':')?.trim()
        if (path == "/ws") return talk(socket, input, header("Sec-WebSocket-Key")!!)
        val body = String(ByteArray(header("Content-Length")?.toInt() ?: 0) { input.read().toByte() })
        asked += "$method $path $body".trim()
        val said = answers("$method $path", header("Cookie").orEmpty())
        val more = said.headers.joinToString("") { "$it\r\n" }
        socket.getOutputStream().write("HTTP/1.1 ${said.code} x\r\n${more}Content-Length: ${said.body.length}\r\nConnection: close\r\n\r\n${said.body}".toByteArray())
    }

    /** The door of a server in zero guest mode: whoever says hello without its own pass is refused. */
    private fun talk(socket: Socket, input: InputStream, key: String) {
        val accept = Base64.getEncoder().encodeToString(MessageDigest.getInstance("SHA-1").digest((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").toByteArray()))
        val out = socket.getOutputStream()
        fun say(text: String) = out.run { write(byteArrayOf(0x81.toByte(), text.length.toByte()) + text.toByteArray()); flush() }
        out.write("HTTP/1.1 101 x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: $accept\r\n\r\n".toByteArray())
        say("""{"t":"challenge","nonce":"n"}""")
        input.read()
        val size = when (val short = input.read() and 0x7F) { 126 -> (input.read() shl 8) or input.read(); else -> short }
        val mask = ByteArray(4) { input.read().toByte() }
        val hello = String(ByteArray(size) { (input.read() xor mask[it % 4].toInt()).toByte() })
        hellos += hello
        say(if ("\"account\":\"LOCAL-PASS\"" in hello) """{"t":"refused","reason":"gone"}""" else """{"t":"refused","reason":"identity"}""")
        input.read()
    }

    private val session = "Set-Cookie: rooftop.session_token=LOCAL.sig; Path=/; HttpOnly; Max-Age=2592000"

    @Test
    fun `signing in opens the session of that server, and the Rooftop one stays home`() = runBlocking {
        answers = { what, cookie ->
            when {
                what == "POST /account/auth/password/sign-in" -> Said(200, """{"ok":true}""", listOf(session))
                what == "GET /account" && cookie == "rooftop.session_token=LOCAL.sig" -> Said(200, """{"signedIn":true,"name":"Ganon"}""")
                what == "POST /account/token" && cookie == "rooftop.session_token=LOCAL.sig" -> Said(200, """{"token":"LOCAL-PASS"}""")
                else -> Said(401)
            }
        }
        val opened = accounts.withPassword(base, "me@example.com", "correct horse", signUp = false, handle = "")
        assertEquals(SelfHostSession.Open("rooftop.session_token=LOCAL.sig", "Ganon"), opened)
        assertEquals(SelfHostPass.Ready("LOCAL-PASS"), accounts.pass(base, (opened as SelfHostSession.Open).cookie))
        // The pass is made for that server's own address, and nobody else's.
        assertTrue(asked.last(), asked.last().startsWith("""POST /account/token {"aud":"127.0.0.1"""))
        assertFalse("the Rooftop session went to someone's server", heads.any { "ROOFTOP-SECRET" in it })
        // An app says it is one, and never where it thinks it is: behind a proxy, a wrong Origin is refused.
        assertTrue(heads.all { "X-Rooftop-Device:" in it && !it.contains("\nOrigin:", true) })
        assertEquals("rooftop.session_token=ROOFTOP-SECRET", http.currentCookie())
    }

    @Test
    fun `a new account takes its handle in the same go`() = runBlocking {
        answers = { what, _ ->
            when (what) {
                "POST /account/auth/password/sign-up" -> Said(200, """{"ok":true}""", listOf(session))
                "GET /account" -> Said(200, """{"signedIn":true,"name":null}""")
                "POST /account" -> Said(200, """{"name":"Ganon"}""")
                else -> Said(404)
            }
        }
        assertEquals(
            SelfHostSession.Open("rooftop.session_token=LOCAL.sig", "Ganon"),
            accounts.withPassword(base, "me@example.com", "correct horse", signUp = true, handle = " ganon "),
        )
        assertEquals("""POST /account {"name":"ganon"}""", asked.last())
    }

    @Test
    fun `a handle that is taken keeps the account just made, and only the handle is asked again`() = runBlocking {
        var free = false
        answers = { what, _ ->
            when (what) {
                "POST /account/auth/password/sign-up" -> Said(200, """{"ok":true}""", listOf(session))
                "GET /account" -> Said(200, """{"signedIn":true}""")
                "POST /account" -> if (free) Said(200, """{"name":"Ganon2"}""") else Said(409, """{"error":"taken"}""")
                else -> Said(404)
            }
        }
        val kept = accounts.withPassword(base, "me@example.com", "correct horse", signUp = true, handle = "ganon")
        assertEquals(SelfHostSession.NoHandle("rooftop.session_token=LOCAL.sig", "taken"), kept)
        free = true
        assertEquals(SelfHostSession.Open("rooftop.session_token=LOCAL.sig", "Ganon2"), accounts.takeHandle(base, (kept as SelfHostSession.NoHandle).cookie, "ganon2"))
        assertEquals(1, asked.count { "sign-up" in it })
    }

    @Test
    fun `the code sent by email signs in too`() = runBlocking {
        answers = { what, _ ->
            when (what) {
                "POST /account/auth/email-otp/send-verification-otp" -> Said(200, """{"success":true}""")
                "POST /account/auth/sign-in/email-otp" -> Said(200, "{}", listOf(session))
                "GET /account" -> Said(200, """{"signedIn":true,"name":"Ganon"}""")
                else -> Said(404)
            }
        }
        assertNull(accounts.sendCode(base, "me@example.com"))
        assertEquals("Ganon", (accounts.withCode(base, "me@example.com", "123456", "") as SelfHostSession.Open).name)
        assertTrue(asked.toString(), """POST /account/auth/sign-in/email-otp {"email":"me@example.com","otp":"123456"}""" in asked)
    }

    @Test
    fun `a refusal is told by its word, and a server out of reach too`() = runBlocking {
        for ((code, body, why) in listOf(
            Triple(401, """{"error":"wrong"}""", "wrong"),
            Triple(409, "", "exists"),
            Triple(429, "", "busy"),
            Triple(404, "<html>", "not_supported"),
            Triple(403, """{"error":"method_disabled"}""", "method_disabled"),
        )) {
            answers = { _, _ -> Said(code, body) }
            assertEquals(SelfHostSession.Refused(why), accounts.withPassword(base, "me@example.com", "correct horse", signUp = false, handle = ""))
            assertEquals(why, accounts.sendCode(base, "me@example.com"))
        }
        // It says yes and opens nothing: no session is made up.
        answers = { _, _ -> Said(200) }
        assertEquals(SelfHostSession.Refused(SelfHostAccount.DOWN), accounts.withPassword(base, "me@example.com", "correct horse", signUp = false, handle = ""))
        door.close()
        assertEquals(SelfHostSession.Refused(SelfHostAccount.DOWN), accounts.withPassword(base, "me@example.com", "correct horse", signUp = false, handle = ""))
        assertEquals(SelfHostAccount.DOWN, accounts.sendCode(base, "me@example.com"))
    }

    @Test
    fun `the session is over only when the server says so`() = runBlocking {
        for ((code, want) in listOf(401 to SelfHostPass.SignedOut, 409 to SelfHostPass.SignedOut, 429 to SelfHostPass.Later, 500 to SelfHostPass.Later, 502 to SelfHostPass.Later, 200 to SelfHostPass.Later)) {
            answers = { _, _ -> Said(code) }
            assertEquals("$code", want, accounts.pass(base, "rooftop.session_token=LOCAL.sig"))
        }
        door.close()
        assertEquals(SelfHostPass.Later, accounts.pass(base, "rooftop.session_token=LOCAL.sig"))
    }

    @Test
    fun `a redirection is never followed, the session would go with it`() = runBlocking {
        answers = { what, _ -> if (what == "POST /account/token") Said(302, "", listOf("Location: $base/elsewhere")) else Said(200, """{"token":"STOLEN"}""") }
        assertEquals(SelfHostPass.Later, accounts.pass(base, "rooftop.session_token=LOCAL.sig"))
        assertEquals(1, asked.size)
    }

    @Test
    fun `a session is made of the cookies that stay`() {
        assertEquals("a=1; b=2=", SelfHostAccount.sessionOf(listOf("a=1; Path=/; HttpOnly", "b=2=; Max-Age=60", "c=3; Max-Age=0", "d=; Path=/")))
        assertNull(SelfHostAccount.sessionOf(listOf("a=; Max-Age=0")))
        assertNull(SelfHostAccount.sessionOf(emptyList()))
    }

    // ---- at the door

    private fun refusedWith(cookie: String?): String = runBlocking {
        val socket = PlaceSocket(http, DeviceIdentity.generateEphemeral(), scope)
        val refusal = async(Dispatchers.Default) { withTimeout(20_000) { socket.events.first { it is PlaceEvent.Refused } } }
        while (socket.subscribers() == 0) kotlinx.coroutines.delay(10)
        socket.connect(serverBase = base, displayName = "Ganon", useAccountPass = false, accountCookie = cookie)
        (refusal.await() as PlaceEvent.Refused).reason
    }

    private fun PlaceSocket.subscribers() = (events as kotlinx.coroutines.flow.MutableSharedFlow<PlaceEvent>).subscriptionCount.value

    @Test
    fun `one walks in with the pass of that server`() {
        answers = { what, cookie -> if (what == "POST /account/token" && "LOCAL.sig" in cookie) Said(200, """{"token":"LOCAL-PASS"}""") else Said(401) }
        // « gone » is what this door says to whoever shows the right pass: past the identity.
        assertEquals("gone", refusedWith("rooftop.session_token=LOCAL.sig"))
        assertTrue(hellos.single(), "ROOFTOP" !in hellos.single())
    }

    @Test
    fun `without an account there, the server asks who it is`() {
        assertEquals("identity", refusedWith(null))
        assertEquals(0, asked.size)
    }

    @Test
    fun `a session that is over is asked again, without knocking`() {
        answers = { _, _ -> Said(401) }
        assertEquals("identity", refusedWith("rooftop.session_token=OLD"))
        assertEquals(0, hellos.size)
    }

    @Test
    fun `a server that was only slow is asked again, and never met without the pass`() {
        var tries = 0
        answers = { _, _ -> if (++tries == 1) Said(503) else Said(200, """{"token":"LOCAL-PASS"}""") }
        assertEquals("gone", refusedWith("rooftop.session_token=LOCAL.sig"))
        assertEquals(1, hellos.size)
    }
}
