package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.core.crypto.E2EE_FILES
import gg.rooftop.Rooftop.core.crypto.e2eeStateFileName
import gg.rooftop.Rooftop.core.crypto.sealedWith
import gg.rooftop.Rooftop.core.crypto.setUnsealedStateAside
import gg.rooftop.Rooftop.core.crypto.wipeE2eeFiles
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.nio.file.Files
import java.util.Base64

/** Two accounts of one phone, on real files. The engine is stood in for: as the true one, it refuses a state sealed with another key. */
class E2eeLeavingTest {
    private val files = Files.createTempDirectory("rooftop").toFile()
    private val states = File(files, E2EE_FILES)
    private val keys = mutableMapOf<String, String>()
    private var made = 0

    @After
    fun clean() {
        files.deleteRecursively()
    }

    private fun fileOf(origin: String, owner: String) = File(states, "e2ee-${"$origin $owner".hashCode()}.json")

    private fun opensWith(key: String, origin: String, owner: String): Boolean {
        val file = fileOf(origin, owner)
        if (file.exists()) return file.readText().contains("\"ct_b64\":\"$key\"")
        states.mkdirs()
        file.writeText("""{"v":2,"origin":"$origin","owner_id":"$owner","sealed":{"v":1,"iv_b64":"","ct_b64":"$key"}}""")
        return true
    }

    /** Opens the state of [account] on a server where it is known as [owner], with its key, made if it has none. */
    private fun open(account: String, origin: String, owner: String): Boolean =
        opensWith(keys.getOrPut(account) { "key${++made}" }, origin, owner)

    /** [doubt]: the states whose seal cannot be checked this time. */
    private fun leave(account: String, doubt: (owner: String) -> Boolean = { false }) {
        val gone = wipeE2eeFiles(files, account, keys.keys.toSet()) { state ->
            val owner = state.getValue("owner_id").jsonPrimitive.content
            if (doubt(owner)) null else state.getValue("sealed").jsonObject.getValue("ct_b64").jsonPrimitive.content == keys[account]
        }
        if (gone) keys.remove(account)
    }

    private fun adaAndBen() {
        assertTrue(open("ada", HOME, "ada") && open("ada", HUB, "m-1") && open("ben", HOME, "ben") && open("ben", HUB, "m-2"))
    }

    @Test
    fun whoLeavesTakesTheirOwnStatesOnlyAndMayComeBack() {
        adaAndBen()
        leave("ada")
        assertFalse(fileOf(HOME, "ada").exists() || fileOf(HUB, "m-1").exists())
        assertEquals("No key is left behind", setOf("ben"), keys.keys)
        assertTrue("Ben finds his states", open("ben", HOME, "ben") && open("ben", HUB, "m-2"))
        assertTrue("Ada comes back", open("ada", HOME, "ada") && open("ada", HUB, "m-1"))
    }

    @Test
    fun aKeyThatCannotBeTriedStaysWithItsStates() {
        adaAndBen()
        leave("ada") { true }
        assertEquals(4, states.listFiles().orEmpty().size)
        assertTrue("Ada comes back", open("ada", HOME, "ada") && open("ada", HUB, "m-1"))
    }

    @Test
    fun oneDoubtfulStateIsEnoughToKeepTheKey() {
        adaAndBen()
        leave("ada") { it == "m-1" }
        assertFalse(fileOf(HOME, "ada").exists())
        assertTrue("Ada comes back", open("ada", HOME, "ada") && open("ada", HUB, "m-1"))
    }

    @Test
    fun aStateThatCannotBeReadKeepsTheKey() {
        adaAndBen()
        File(states, "e2ee-unreadable.json").mkdirs()
        leave("ada")
        assertEquals(setOf("ada", "ben"), keys.keys)
    }

    /** `e2ee-state.json` was written by the true engine, with a key of 32 bytes 7. */
    @Test
    fun theSealOfTheEngineIsRecognised() {
        fun key(byte: Int) = Base64.getEncoder().encodeToString(ByteArray(32) { byte.toByte() })
        val text = javaClass.getResource("/e2ee-state.json")!!.readText()
        fun state(from: String = "", to: String = "") = Json.parseToJsonElement(text.replace(from, to)).jsonObject
        assertEquals(true, sealedWith(key(7), state()))
        assertEquals(false, sealedWith(key(8), state()))
        assertEquals("Said to be of someone else", false, sealedWith(key(7), state("m-é1", "m-é2")))
        assertNull("A seal of a later version", sealedWith(key(7), state("\"sealed\":{\"v\":1", "\"sealed\":{\"v\":2")))
        assertNull("Not a key", sealedWith("?", state()))
    }

    @Test
    fun oneAfterTheOtherNothingIsLeft() {
        adaAndBen()
        leave("ada")
        leave("ben")
        assertTrue(keys.isEmpty())
        assertFalse(states.exists())
    }

    @Test
    fun withoutKnowingWhoLeavesNothingGoes() {
        adaAndBen()
        leave("")
        assertEquals(4, states.listFiles().orEmpty().size)
        assertEquals(setOf("ada", "ben"), keys.keys)
        keys.clear()
        leave("")
        assertEquals(4, states.listFiles().orEmpty().size)
    }

    /** One from before the keys opens with any, a broken one with none: neither is taken, nor keeps a key here. */
    @Test
    fun aStateOfNoKeyIsLeftAlone() {
        adaAndBen()
        val old = File(states, "e2ee-old.json").apply { writeText("""{"v":1,"origin":"$HUB","owner_id":"m-3"}""") }
        val broken = File(states, "e2ee-broken.json").apply { writeText("{broken") }
        leave("ada")
        assertTrue(old.exists() && broken.exists())
        assertEquals(setOf("ben"), keys.keys)
    }

    /** Its recovery key is in clear. */
    @Test
    fun aStateOfNoKeyGoesWithTheAccountItNames() {
        adaAndBen()
        val hers = File(states, "e2ee-old.unsealed-1.json").apply { writeText("""{"v":1,"origin":"$HOME","owner_id":"ada"}""") }
        val his = File(states, "e2ee-old.unsealed-2.json").apply { writeText("""{"v":1,"origin":"$HOME","owner_id":"ben"}""") }
        leave("ada")
        assertFalse(hers.exists())
        assertTrue(his.exists())
        assertEquals(setOf("ben"), keys.keys)
    }

    /** On a server one is a member, under another name than the account's. */
    @Test
    fun aServerStateSetAsideGoesWithItsAccountOnly() {
        adaAndBen()
        fun aside(member: String, account: String): File {
            val before = states.list().orEmpty().toSet()
            File(states, e2eeStateFileName(HUB, member)).writeText("""{"v":1,"origin":"$HUB","owner_id":"$member"}""")
            assertTrue(setUnsealedStateAside(states.path, HUB, member, account))
            return File(states, (states.list().orEmpty().toSet() - before).single())
        }
        val hers = listOf(aside("m-1", "ada"), aside("m-1", "ada"))
        val his = aside("m-2", "ben")
        val unknown = aside("m-3", "")
        leave("ada")
        assertTrue(hers.none { it.exists() })
        assertTrue("Ben's, and one nobody can tell", his.exists() && unknown.exists())
        assertEquals(setOf("ben"), keys.keys)
        leave("ben")
        assertFalse(states.exists())
    }

    private companion object {
        const val HOME = "https://home.test"
        const val HUB = "https://hub.test"
    }
}
