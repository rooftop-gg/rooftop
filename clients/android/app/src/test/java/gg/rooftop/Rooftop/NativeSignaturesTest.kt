package gg.rooftop.Rooftop

import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** What each function of the encryption library gives back, said the same on both sides: another type closes the app. */
class NativeSignaturesTest {
    @Test
    fun `Kotlin and Rust give back the same types`() {
        val repo = generateSequence(File("").absoluteFile) { it.parentFile }.first { File(it, "clients/desktop/crates/rooftop-crypto").isDirectory }
        val rust = File(repo, "clients/desktop/crates/rooftop-crypto/src/android_jni.rs").readText()
        val given = Regex("""fn Java_gg_rooftop_Rooftop_core_crypto_(Native\w+?)_(native\w+)\([^{]*?\)(?:\s*->\s*J(\w+))?\s*\{""").findAll(rust)
            .associate { "${it.groupValues[1]}.${it.groupValues[2]}" to it.groupValues[3].ifEmpty { "Unit" } }
        val expected = File(repo, "clients/android/app/src/main/java/gg/rooftop/Rooftop/core/crypto").listFiles()!!.filter { it.name.startsWith("Native") }.flatMap { file ->
            Regex("""external fun (native\w+)\([^)]*\)(?:: (\w+))?""").findAll(file.readText()).map { "${file.nameWithoutExtension}.${it.groupValues[1]}" to it.groupValues[2].ifEmpty { "Unit" } }
        }.toMap()
        assertTrue(expected.size > 10)
        assertEquals(expected, given.filterKeys { it in expected })
    }
}
