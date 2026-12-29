package gg.rooftop.Rooftop

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.w3c.dom.Element
import java.io.File
import javax.xml.parsers.DocumentBuilderFactory

/** Keys, the session and what tells who was where never leave the phone, neither in the Google backup nor in a transfer to a new phone. */
class BackupRulesTest {

    private val main = listOf(File("src/main"), File("app/src/main"), File("clients/android/app/src/main")).first { it.isDirectory }
    private val code = File(main, "java/gg/rooftop/Rooftop")

    /** Read from the code, so a renamed file cannot slip back into the backup. */
    private fun named(file: String, pattern: String): String =
        Regex(pattern).find(File(code, file).readText())?.groupValues?.get(1) ?: throw AssertionError("$pattern not found in $file")

    private val kept = setOf(
        // What the web shell of before 2786 kept: its session and its recovery key, until they are taken over.
        "root:" + named("core/storage/LegacyShell.kt", """dataDir, "([^"]+)""""),
        "file:" + named("core/crypto/NativeE2eeEngine.kt", """E2EE_FILES = "([^"]+)""""),
        "file:" + named("core/storage/LocalDiskCache.kt", """CACHE_DIR = "([^"]+)""""),
        "file:" + named("core/storage/MessageOutboxStore.kt", """OUTBOX_FILE = "([^"]+)""""),
        "file:" + named("core/storage/MessageOutboxStore.kt", """OUTBOX_TMP_FILE = "([^"]+)""""),
        "sharedpref:" + named("core/crypto/DeviceIdentity.kt", """PREFS_NAME = "([^"]+)"""") + ".xml",
        "sharedpref:" + named("core/storage/AppPrefs.kt", """PREFS_NAME = "([^"]+)"""") + ".xml",
        "sharedpref:" + named("PushService.java", """PREFS_PUSH = "([^"]+)"""") + ".xml",
        "sharedpref:" + named("RooftopVoiceWidgetProvider.kt", """PREFS_NAME = "([^"]+)"""") + ".xml",
        "sharedpref:" + named("core/net/AndroidErrorReporter.kt", """PREFS_NAME = "([^"]+)"""") + ".xml",
    )

    private fun root(path: String): Element =
        DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(File(main, path)).documentElement

    private fun excluded(rules: Element): Set<String> {
        assertEquals("an include would change what the excludes mean", 0, rules.getElementsByTagName("include").length)
        val nodes = rules.getElementsByTagName("exclude")
        return (0 until nodes.length).map { nodes.item(it) as Element }
            .map { it.getAttribute("domain") + ":" + it.getAttribute("path") }.toSet()
    }

    @Test
    fun theManifestUsesBothRuleFiles() {
        val app = root("AndroidManifest.xml").getElementsByTagName("application").item(0) as Element
        assertEquals("@xml/data_extraction_rules", app.getAttribute("android:dataExtractionRules"))
        assertEquals("@xml/backup_rules", app.getAttribute("android:fullBackupContent"))
    }

    @Test
    fun privateFilesStayOutOfTheBackupAndOfTheTransfer() {
        val rules = root("res/xml/data_extraction_rules.xml")
        for (section in listOf("cloud-backup", "device-transfer")) {
            val found = excluded(rules.getElementsByTagName(section).item(0) as Element)
            assertTrue("$section misses ${kept - found}", found.containsAll(kept))
        }
        val old = excluded(root("res/xml/backup_rules.xml"))
        assertTrue("backup_rules misses ${kept - old}", old.containsAll(kept))
    }
}
