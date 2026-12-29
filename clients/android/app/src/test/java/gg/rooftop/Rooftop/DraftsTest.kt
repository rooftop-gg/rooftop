package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.ui.Drafts
import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Test

class DraftsTest {
    @Test
    fun `each conversation finds its own words again`() {
        val drafts = Drafts()
        drafts.of("a").value = "hello"
        assertEquals("hello", drafts.of("a").value)
        assertEquals("", drafts.of("b").value)
    }

    @Test
    fun `words written before the real id is known follow it, and so does the open composer`() {
        val drafts = Drafts()
        val composer = drafts.of("raw")
        composer.value = "shared"
        drafts.renamed("raw", "real")
        assertSame(composer, drafts.of("real"))
        // What still writes through the old screen lands in the same place.
        composer.value = "shared, and more"
        assertEquals("shared, and more", drafts.of("real").value)
        assertEquals("", drafts.of("raw").value)
    }

    @Test
    fun `a draft already waiting under the real id is not lost`() {
        val drafts = Drafts()
        drafts.of("real").value = "before"
        drafts.of("raw")
        drafts.renamed("raw", "real")
        assertEquals("before", drafts.of("real").value)
        drafts.of("raw").value = "after"
        drafts.renamed("raw", "real")
        assertEquals("before\nafter", drafts.of("real").value)
        drafts.renamed("real", "real")
        drafts.renamed("unknown", "real")
        assertEquals("before\nafter", drafts.of("real").value)
    }

    @Test
    fun `persisted drafts hydrate silently, notify on changes, and clip to bounds`() {
        val emitted = mutableListOf<Map<String, String>>()
        val drafts = Drafts { emitted.add(it) }

        val seed = LinkedHashMap<String, String>()
        for (i in 1..60) seed["dm:u$i"] = "draft-$i"
        seed["ch:hub:long"] = "x".repeat(5000)
        seed["ch:hub:blank"] = "   "

        drafts.hydrate(seed)
        assertEquals("hydrate must not trigger persistence callback", 0, emitted.size)
        val snap = drafts.snapshot()
        assertEquals(Drafts.MAX_DRAFTS, snap.size)
        assertEquals("draft-1", drafts.of("dm:u1").value)
        assertEquals("", drafts.of("ch:hub:blank").value)

        // Mutating a draft triggers callback with bounded snapshot.
        drafts.of("dm:u1").value = "y".repeat(4500)
        assertEquals(1, emitted.size)
        assertEquals(4000, emitted.last()["dm:u1"]?.length)

        // Clear wipes in-memory state without firing persistence callback.
        drafts.clear()
        assertEquals(1, emitted.size)
        assertEquals(emptyMap<String, String>(), drafts.snapshot())
    }

    @Test
    fun `editing a message never persists edit text or clobbers the saved draft`() {
        val emitted = mutableListOf<Map<String, String>>()
        val drafts = Drafts { emitted.add(it) }
        val key = Drafts.channelKey("hub", "general")

        // User writes an unsent draft.
        val composer = drafts.of(key)
        composer.value = "unsent draft"
        assertEquals(1, emitted.size)
        assertEquals(mapOf(key to "unsent draft"), emitted.last())

        // User enters edit mode on an existing message.
        drafts.beginEditing(key)
        composer.value = "existing message being edited"
        composer.value = "existing message edited v2"

        // No persistence callback fired during editing, and snapshot still holds the original draft!
        assertEquals(1, emitted.size)
        assertEquals(mapOf(key to "unsent draft"), drafts.snapshot())

        // Exiting edit mode restores the unsent draft cleanly without spurious callbacks.
        val restored = drafts.endEditing(key)
        assertEquals("unsent draft", restored)
        assertEquals("unsent draft", composer.value)
        assertEquals(1, emitted.size)

        // Subsequent typing resumes persistence normally.
        composer.value = "unsent draft updated"
        assertEquals(2, emitted.size)
        assertEquals(mapOf(key to "unsent draft updated"), emitted.last())
    }
}
