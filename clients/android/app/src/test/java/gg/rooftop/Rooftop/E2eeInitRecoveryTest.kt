package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.core.crypto.E2EE_FILES
import gg.rooftop.Rooftop.core.crypto.diagnoseE2eeOpenFailure
import gg.rooftop.Rooftop.core.crypto.e2eeStateFileName
import gg.rooftop.Rooftop.core.crypto.eraseUnsealedState
import gg.rooftop.Rooftop.core.crypto.hasStatesToOpen
import gg.rooftop.Rooftop.core.crypto.normalizeKtOrigin
import gg.rooftop.Rooftop.core.crypto.openPlaceE2eeWithKeyFallback
import gg.rooftop.Rooftop.core.crypto.setUnsealedStateAside
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.io.File
import java.nio.file.Files
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

class E2eeInitRecoveryTest {
    private val dir = Files.createTempDirectory("rooftop-e2ee-diag").toFile()

    @After
    fun cleanup() {
        dir.deleteRecursively()
    }

    private fun keyB64(byteVal: Int): String =
        Base64.getEncoder().encodeToString(ByteArray(32) { byteVal.toByte() })

    private fun sealV2Envelope(origin: String, ownerId: String, storageKeyB64: String): String {
        val cleanOrigin = normalizeKtOrigin(origin)
        val from64 = Base64.getDecoder()
        val parts = listOf("mobile-state-v2", cleanOrigin, ownerId.trim())
        fun scope(label: String) = (label + parts.joinToString("") { ":${it.toByteArray().size}:$it" }).toByteArray()
        fun hmac(key: ByteArray, data: ByteArray) =
            Mac.getInstance("HmacSHA256").run { init(SecretKeySpec(key, "HmacSHA256")); doFinal(data) }
        val sealKey = hmac(hmac("rooftop-amk-subkey-v1".toByteArray(), from64.decode(storageKeyB64)), scope("subkey") + 1)
        val iv = ByteArray(12) { 7 }
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(sealKey, "AES"), GCMParameterSpec(128, iv))
        cipher.updateAAD(scope("rooftop-vault-blob-v1"))
        val ct = cipher.doFinal("""{"v":1}""".toByteArray())
        val ivB64 = Base64.getEncoder().encodeToString(iv)
        val ctB64 = Base64.getEncoder().encodeToString(ct)
        return """{"v":2,"origin":"$cleanOrigin","owner_id":"$ownerId","sealed":{"v":1,"iv_b64":"$ivB64","ct_b64":"$ctB64"}}"""
    }

    @Test
    fun stateFileNameMatchesRustPartitionHash() {
        assertEquals("https://hub.rooftop.gg", normalizeKtOrigin("HTTPS://HUB.ROOFTOP.GG:443/room?x=1"))
        assertEquals("http://localhost:3000", normalizeKtOrigin("http://localhost:3000/abc"))
        assertEquals("e2ee-528e8add11bc35830afc6107353d382c.json", e2eeStateFileName("https://hub.rooftop.gg:443/room", "acc-42"))
    }

    @Test
    fun diagnosePinpointsEveryOpenFailureCause() {
        val origin = "https://hub.rooftop.gg"
        val owner = "m-123"
        val goodKey = keyB64(0x11)
        val wrongKey = keyB64(0x22)
        val stateFile = File(dir, e2eeStateFileName(origin, owner))

        assertEquals("missing_storage_key", diagnoseE2eeOpenFailure(dir.absolutePath, origin, owner, null))
        assertEquals("state_missing_native_error", diagnoseE2eeOpenFailure(dir.absolutePath, origin, owner, goodKey))

        stateFile.writeText("{not-json")
        assertEquals("corrupt_json", diagnoseE2eeOpenFailure(dir.absolutePath, origin, owner, goodKey))

        stateFile.writeText("""{"v":1,"origin":"$origin","owner_id":"$owner"}""")
        assertEquals("unsealed_or_legacy_v1", diagnoseE2eeOpenFailure(dir.absolutePath, origin, owner, goodKey))

        stateFile.writeText(sealV2Envelope("https://other.rooftop.gg", owner, goodKey))
        assertEquals("metadata_mismatch", diagnoseE2eeOpenFailure(dir.absolutePath, origin, owner, goodKey))

        stateFile.writeText(sealV2Envelope(origin, owner, goodKey))
        assertEquals("wrong_storage_key", diagnoseE2eeOpenFailure(dir.absolutePath, origin, owner, wrongKey))
        assertEquals("inner_state_or_mls_error", diagnoseE2eeOpenFailure(dir.absolutePath, origin, owner, goodKey))
    }

    /** The engine refuses one for good: the app stayed without encryption at every start. */
    @Test
    fun aStateFromBeforeTheSealsIsSetAsideWhole() {
        val origin = "https://hub.rooftop.gg"
        val stateFile = File(dir, e2eeStateFileName(origin, "acc-1"))
        fun old(key: String) = """{"v":1,"origin":"$origin","owner_id":"acc-1","device_id":"android-1","amk_b64":"AA==","recovery_key":$key,"vault_version":1,"sealed_client":null}"""

        stateFile.writeText(old("\"KEY-1\""))
        assertTrue(setUnsealedStateAside(dir.absolutePath, "$origin/", "acc-1", "acc-1"))
        assertFalse(stateFile.exists())
        assertFalse("Nothing left to set aside", setUnsealedStateAside(dir.absolutePath, origin, "acc-1", "acc-1"))

        // One already set aside is never written over.
        stateFile.writeText(old("null"))
        assertTrue(setUnsealedStateAside(dir.absolutePath, origin, "acc-1", "acc-1"))
        assertEquals(setOf(old("\"KEY-1\""), old("null")), dir.listFiles().orEmpty().map { it.readText() }.toSet())
    }

    /** What was set aside has no key: it must not keep the phone from making one. */
    @Test
    fun onlyAStateToOpenKeepsAKeyFromBeingMade() {
        val states = File(dir, E2EE_FILES).apply { mkdirs() }
        val origin = "https://hub.rooftop.gg"
        val stateFile = File(states, e2eeStateFileName(origin, "acc-1"))
        val old = """{"v":1,"origin":"$origin","owner_id":"acc-1"}"""
        // The key is asked for before the state is set aside: a phone whose keystore lost its own must get a new one.
        stateFile.writeText(old)
        assertFalse("Never sealed", hasStatesToOpen(dir))
        for (doubt in listOf("{cut", "", """{"v":3,"origin":"$origin","owner_id":"acc-1"}""", """{"v":1,"origin":"$origin","owner_id":"acc-2"}""")) {
            stateFile.writeText(doubt)
            assertTrue(doubt, hasStatesToOpen(dir))
        }
        stateFile.writeText(old)
        assertTrue(setUnsealedStateAside(states.absolutePath, origin, "acc-1", "acc-1"))
        assertFalse(hasStatesToOpen(dir))
        File(states, e2eeStateFileName(origin, "acc-2")).writeText(sealV2Envelope(origin, "acc-2", keyB64(1)))
        assertTrue("Someone else's", hasStatesToOpen(dir))
    }

    /** Its keys are in clear: once the new engine opened, only what is this person's on this server goes. */
    @Test
    fun whatWasSetAsideGoesOnceTheEngineOpened() {
        val origin = "https://hub.rooftop.gg"
        for (owner in listOf("acc-1", "acc-1", "acc-2")) {
            File(dir, e2eeStateFileName(origin, owner)).writeText("""{"v":1,"origin":"$origin","owner_id":"$owner"}""")
            assertTrue(setUnsealedStateAside(dir.absolutePath, origin, owner, owner))
        }
        val sealed = File(dir, e2eeStateFileName(origin, "acc-1")).apply { writeText(sealV2Envelope(origin, "acc-1", keyB64(1))) }
        eraseUnsealedState(dir.absolutePath, "$origin/", "acc-1")
        assertTrue(sealed.exists())
        assertEquals(listOf("acc-2"), dir.listFiles().orEmpty().filter { it != sealed }.map { if ("\"acc-2\"" in it.readText()) "acc-2" else it.name })
    }

    @Test
    fun anyOtherStateStaysWhereItIs() {
        val origin = "https://hub.rooftop.gg"
        val stateFile = File(dir, e2eeStateFileName(origin, "acc-1"))
        val sealed = sealV2Envelope(origin, "acc-1", keyB64(1))
        for (text in listOf(
            sealed, sealed.replace("\"v\":2", "\"v\":1"), "{not-json", "",
            """{"v":1,"origin":"https://other.test","owner_id":"acc-1"}""", """{"v":1,"origin":"$origin","owner_id":"acc-2"}""", """{"v":3,"origin":"$origin","owner_id":"acc-1"}""",
        )) {
            stateFile.writeText(text)
            assertFalse(text, setUnsealedStateAside(dir.absolutePath, origin, "acc-1", "acc-1"))
            assertEquals(text, stateFile.readText())
        }
    }

    @Test
    fun placeE2eeFallsBackReadOnlyToColdBootMemberKey() {
        val accountKey = keyB64(0x01)
        val memberKey = keyB64(0x02)
        val readCalls = mutableListOf<String>()

        val opened = openPlaceE2eeWithKeyFallback(
            primaryOwner = "acc-1",
            primaryKey = accountKey,
            memberId = "m-9",
            accountOwner = "acc-1",
            existingKeyOwners = setOf("acc-1", "m-9", "acc-other"),
            readExistingKey = { owner ->
                readCalls += owner
                when (owner) {
                    "m-9" -> memberKey
                    "acc-other" -> keyB64(0x03)
                    else -> null
                }
            },
            openEngine = { key ->
                if (key == memberKey) "recovered-engine"
                else throw IllegalStateException("Failed to open MobileE2eeEngine (wrong_storage_key)")
            },
        )

        assertEquals("recovered-engine", opened)
        assertEquals(listOf("m-9"), readCalls)
    }

    @Test
    fun placeE2eeRethrowsPrimaryDiagnosticWhenAllKeysFail() {
        try {
            openPlaceE2eeWithKeyFallback(
                primaryOwner = "acc-1",
                primaryKey = keyB64(0x01),
                memberId = "m-9",
                accountOwner = "acc-1",
                existingKeyOwners = setOf("acc-1", "m-9"),
                readExistingKey = { keyB64(0x02) },
                openEngine = { throw IllegalStateException("Failed to open MobileE2eeEngine (unsealed_or_legacy_v1)") },
            )
            fail("expected exception")
        } catch (err: IllegalStateException) {
            assertTrue(err.message.orEmpty().contains("unsealed_or_legacy_v1"))
        }
    }
}
