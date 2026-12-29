package gg.rooftop.Rooftop.core.storage

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** What the web shell of before 2786 left is taken over as it wrote it. */
class LegacyShellTest {

    private val vault = "rooftop-e2ee-state-v1:https://new.rooftop.gg:r-1"

    @Test
    fun theSessionAndTheVaultKeyAreRead() {
        val left = LegacyShell.parse(
            """{"cookies":"{\"__Secure-a.session\":\"x.y%3D\",\"b\":\"2\"}","vaults":[{"name":"$vault","recoveryKey":"AAAAA-BBBBB"}],"error":null}""",
        )!!
        assertEquals("__Secure-a.session=x.y%3D; b=2", left.cookie)
        assertEquals("AAAAA-BBBBB", left.recoveryKeyFor("https://new.rooftop.gg", "r-1"))
        assertNull("another account's key is never tried", left.recoveryKeyFor("https://new.rooftop.gg", "r-2"))
    }

    @Test
    fun someoneSignedOutHasNoSession() {
        for (cookies in listOf("null", "\"{}\"")) {
            assertNull(LegacyShell.parse("""{"cookies":$cookies,"vaults":[],"error":null}""")!!.cookie)
        }
    }

    @Test
    fun aPageThatCouldNotReadSaysNothing() {
        assertNull(LegacyShell.parse("""{"cookies":"{\"a\":\"1\"}","vaults":[],"error":"UnknownError"}"""))
        assertNull(LegacyShell.parse("nonsense"))
    }
}
