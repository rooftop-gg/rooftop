package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.core.model.CarriedPhoto
import gg.rooftop.Rooftop.core.model.CarriedPhoto.Step
import gg.rooftop.Rooftop.core.model.SavedCustomServer
import gg.rooftop.Rooftop.core.model.normalizeCustomServers
import gg.rooftop.Rooftop.core.model.photoKindOf
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class CarriedPhotoTest {
    private val den = "https://den.example.com"
    private val photos = CarriedPhoto()

    private fun next(mine: String?, shown: Boolean = false, given: String? = null, ready: Boolean = true, base: String = den) =
        photos.next(base, ready, mine, shown, given)

    private fun arrived(photo: String, file: String? = "f1", mine: String? = photo, ready: Boolean = true) =
        photos.arrived(den, photo, file, ready, mine)

    @Test
    fun `a server that lacks my photo is given it once`() {
        assertEquals(Step.Give("me1"), next("me1"))
        assertEquals("on its way already", Step.Nothing, next("me1"))
        assertTrue(arrived("me1"))
        assertEquals("it shows it", Step.Nothing, next("me1", shown = true, given = "me1"))
        assertEquals("taken off over there", Step.Give("me1"), next("me1", shown = false, given = "me1"))
        assertEquals("another server has its own turn", Step.Give("me1"), next("me1", base = "https://other.example.com"))
    }

    @Test
    fun `another photo replaces the one given, and none takes it off`() {
        assertEquals(Step.Give("me2"), next("me2", shown = true, given = "me1"))
        assertTrue(arrived("me2"))
        for (none in listOf(null, "", "none")) assertEquals(Step.TakeOff, next(none, shown = true, given = "me2"))
        assertEquals("a photo put on by other means stays", Step.Nothing, next(null, shown = true, given = null))
    }

    @Test
    fun `nothing is done on what was known before the connection`() {
        assertEquals(Step.Nothing, next("me1", ready = false))
        assertEquals(Step.Nothing, next(null, shown = true, given = "me1", ready = false))
        assertEquals("and it is not held for sent", Step.Give("me1"), next("me1"))
    }

    @Test
    fun `a photo changed while it leaves does not come back over the new one`() {
        assertEquals(Step.Give("me1"), next("me1"))
        assertEquals(Step.Give("me2"), next("me2"))
        assertFalse("the first one is late", arrived("me1", mine = "me2"))
        assertTrue(arrived("me2"))

        assertEquals(Step.Give("me3"), next("me3"))
        assertEquals("removed meanwhile", Step.Nothing, next(null))
        assertFalse(arrived("me3", mine = null))
    }

    @Test
    fun `one that could not be put on is tried again`() {
        for (failed in listOf({ arrived("me1", file = null) }, { arrived("me1", ready = false) }, { arrived("me1", mine = "me9") })) {
            assertEquals(Step.Give("me1"), next("me1"))
            assertFalse(failed())
        }
        assertEquals(Step.Give("me1"), next("me1"))
    }

    @Test
    fun `what was given is kept with the server`() {
        val kept = SavedCustomServer(url = "$den/", name = "Den", addedAtMs = 1, carriedPhoto = "me1")
        assertEquals("me1", normalizeCustomServers(listOf(kept)).single().carriedPhoto)
        assertNull(normalizeCustomServers(listOf(kept.copy(carriedPhoto = ""))).single().carriedPhoto)
    }

    @Test
    fun `a picture is known by its first bytes`() {
        fun bytes(vararg of: Int) = ByteArray(of.size) { of[it].toByte() }
        assertEquals("jpg" to "image/jpeg", photoKindOf(bytes(0xFF, 0xD8, 0xFF, 0xE0)))
        assertEquals("png" to "image/png", photoKindOf(bytes(0x89, 0x50, 0x4E, 0x47, 0x0D)))
        assertEquals("gif" to "image/gif", photoKindOf("GIF89a".toByteArray()))
        assertEquals("webp" to "image/webp", photoKindOf("RIFF0000WEBPVP8 ".toByteArray()))
        for (not in listOf("", "RIFF", "RIFF0000WAVE", "<svg/>", "<html>")) assertNull(not, photoKindOf(not.toByteArray()))
    }

    /** It is looked at whenever either side may have changed, and only for a server of one's own list. */
    @Test
    fun `it is asked on both arrivals and when the photo changes`() {
        val path = "src/main/java/gg/rooftop/Rooftop/ui/RooftopViewModel.kt"
        val model = listOf(File(path), File("app/$path")).first { it.exists() }.readText()
        fun after(event: String) = model.substringAfterLast("is $event -> {").substringBefore("\n                    is ")
        for (event in listOf("HomeEvent.Welcome", "HomeEvent.SelfUpdated", "PlaceEvent.Welcome")) assertTrue(event, after(event).contains(" carryPhoto()\n"))
        assertTrue(model.substringAfter("private fun carryPhoto() {").substringBefore("when (").contains("customServerByUrl(space.baseUrl) ?: return"))
    }
}
