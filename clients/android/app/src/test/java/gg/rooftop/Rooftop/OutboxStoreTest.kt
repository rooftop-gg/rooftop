package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.core.model.OutgoingMessage
import gg.rooftop.Rooftop.core.storage.OutboxStore
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class OutboxStoreTest {
    @get:Rule val phone = TemporaryFolder()

    private val keys = mapOf("me" to ByteArray(32) { 1 }, "other" to ByteArray(32) { 2 })
    private fun store() = OutboxStore(phone.root) { keys[it] }
    private val secret = "meet at the old bridge"
    private fun message() = OutgoingMessage(isDm = true, base = "", target = "amy", text = secret, encrypted = true)
    private fun onDisk() = phone.root.walkTopDown().filter { it.isFile }.toList()

    @Test
    fun `a restart finds everything, and nothing is on the phone in clear`() = runBlocking {
        val m = message()
        store().run { save("me", listOf(m)); keep("me", "a", secret.toByteArray()) }
        assertEquals(listOf(m), store().load("me"))
        assertArrayEquals(secret.toByteArray(), store().bytes("me", "a"))
        assertEquals(2, onDisk().size)
        for (file in onDisk()) {
            val read = file.readBytes().decodeToString()
            assertFalse(file.name, "bridge" in read || "amy" in read)
            assertFalse("Its account is not named", "me" == file.parentFile?.name)
        }
    }

    @Test
    fun `a message keeps its time, even kept in the very instant it was written`() = runBlocking {
        val store = store()
        repeat(40) {
            val m = message()
            store.save("me", listOf(m))
            Thread.sleep(2)
            assertEquals(m, store.load("me").single())
        }
    }

    @Test
    fun `another account reads nothing, and signing out erases`() = runBlocking {
        val store = store()
        store.save("me", listOf(message())); store.keep("me", "a", byteArrayOf(1))
        assertTrue(store.load("other").isEmpty())
        assertNull(store.bytes("other", "a"))
        store.erase("me")
        assertTrue(onDisk().isEmpty())
        assertTrue(store.load("me").isEmpty())
    }

    @Test
    fun `files sent are forgotten, those still waiting are not`() = runBlocking {
        val store = store()
        store.keep("me", "a", byteArrayOf(1)); store.keep("me", "b", byteArrayOf(2))
        store.keepOnly("me", setOf("b"))
        assertNull(store.bytes("me", "a"))
        assertArrayEquals(byteArrayOf(2), store.bytes("me", "b"))
    }

    @Test
    fun `without the phone's key nothing is written, and it waits in memory`() = runBlocking {
        val store = store()
        store.save("nokey", listOf(message())); store.keep("nokey", "a", byteArrayOf(3))
        assertTrue(onDisk().isEmpty())
        assertArrayEquals(byteArrayOf(3), store.bytes("nokey", "a"))
    }
}
