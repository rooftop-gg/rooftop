package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.core.storage.E2eeStorageKeys
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test
import java.util.concurrent.CyclicBarrier
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey

class E2eeStorageKeysTest {
    private val disk = java.util.concurrent.ConcurrentHashMap<String, ByteArray>()
    private var full = false
    private var states = false
    private var failing = false
    @Volatile private var master: SecretKey? = null
    private var made = 0

    /** As at each start of the app. */
    private fun keys() = E2eeStorageKeys(
        store = object : E2eeStorageKeys.Store {
            override fun owners() = disk.keys.toSet()
            override fun wrapped(owner: String) = disk[owner]
            override fun keep(owner: String, wrapped: ByteArray?): Boolean {
                if (wrapped == null) disk.remove(owner) else disk[owner] = wrapped
                return !full
            }
        },
        keystore = object : E2eeStorageKeys.Keystore {
            override fun existing(): SecretKey? {
                if (failing) throw java.security.ProviderException("Keystore operation failed")
                return master
            }
            override fun make(): SecretKey {
                made++
                Thread.sleep(5)
                return KeyGenerator.getInstance("AES").apply { init(256) }.generateKey().also { master = it }
            }
        },
        hasStates = { states },
    )

    @Test
    fun theSameKeyAtEachStart() {
        val key = keys().readOrMake("ada")
        states = true
        assertArrayEquals(key, keys().readOrMake("ada"))
        assertArrayEquals(key, keys().read("ada"))
        assertNull("Reading makes nothing", keys().read("ben"))
        assertEquals(setOf("ada"), disk.keys.toSet())
    }

    /** The conversations and the messages on their way both ask for it, each from its thread: two keys, and one locks what the other sealed. */
    @Test
    fun askedForAtOnceItIsMadeOnce() {
        val threads = Executors.newFixedThreadPool(8)
        try {
            repeat(20) { round ->
                val start = CyclicBarrier(8)
                val got = (1..8).map { threads.submit<ByteArray?> { start.await(); keys().readOrMake("ada$round") } }.map { it.get(10, TimeUnit.SECONDS) }
                got.forEach { assertArrayEquals(got.first(), it) }
                assertArrayEquals(got.first(), keys().read("ada$round"))
            }
            assertEquals(1, made)
        } finally {
            threads.shutdownNow()
        }
    }

    /** Sealed with a key that is not written, a state would never open again. */
    @Test
    fun aKeyThatCannotBeWrittenIsNotHandedOut() {
        full = true
        assertNull(keys().readOrMake("ada"))
        full = false
        assertNotNull(keys().readOrMake("ada"))
    }

    /** Some phones lose sight of it for a moment. */
    @Test
    fun aKeystoreThatDoesNotFindItsKeyDoesNotGetAnother() {
        val key = keys().readOrMake("ada")
        states = true
        val kept = master
        master = null
        assertNull(keys().readOrMake("ada"))
        assertNull(keys().read("ada"))
        assertNull("Nor for someone else", keys().readOrMake("ben"))
        assertEquals(1, made)
        master = kept
        assertArrayEquals(key, keys().readOrMake("ada"))
    }

    /** Whatever is sealed or not, an error that passes never costs the key. */
    @Test
    fun aKeystoreInErrorChangesNothing() {
        val key = keys().readOrMake("ada")
        val good = master
        for (sealed in listOf(false, true)) {
            states = sealed
            failing = true
            assertNull(keys().readOrMake("ada"))
            assertNull(keys().read("ada"))
            failing = false
            // Found, but it refuses to work this time.
            master = object : SecretKey {
                override fun getAlgorithm() = "AES"
                override fun getFormat(): String? = null
                override fun getEncoded(): ByteArray? = null
            }
            assertNull(keys().readOrMake("ada"))
            master = good
            assertArrayEquals(key, keys().readOrMake("ada"))
        }
        assertEquals(1, made)
    }

    @Test
    fun withNothingSealedANewOneIsMade() {
        val key = keys().readOrMake("ada")
        master = null
        val next = keys().readOrMake("ada")
        assertNotNull(next)
        assertEquals(false, key.contentEquals(next))
    }
}
