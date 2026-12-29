package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.core.model.FileRef
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class SpoilerPictureTest {

    @Test
    fun aSpoilerPictureIsCoveredEncryptedOrNot() {
        assertTrue(FileRef(id = "f1", type = "image/png", spoiler = true).isCovered)
        assertTrue(FileRef(id = "f1", type = "image/png", spoiler = true, encrypted = true).isCovered)
        assertTrue(FileRef(id = "f1", type = "video/mp4", spoiler = true).isCovered)
        assertFalse(FileRef(id = "f1", type = "image/png").isCovered)
        assertFalse(FileRef(id = "f1", type = "application/pdf", spoiler = true).isCovered)
    }

    /** Covered comes first: until the tap nothing of the picture is asked for, in clear or encrypted, nor opened. */
    @Test
    fun aCoveredPictureIsNotLoaded() {
        val root = listOf(File("src/main"), File("app/src/main")).first { it.isDirectory }
        val chat = File(root, "java/gg/rooftop/Rooftop/ui/screens/ChatScreens.kt").readText()
        val files = chat.substringAfter("msg.files.forEach { file ->").substringBefore("// Webhook Embeds")
        val covered = files.indexOf("CoveredAttachment(")
        assertTrue(covered >= 0)
        for (shown in listOf("EncryptedAttachmentRow(", "AsyncImage(", "view(file)")) {
            assertTrue(shown, covered < files.indexOf(shown))
        }
    }
}
