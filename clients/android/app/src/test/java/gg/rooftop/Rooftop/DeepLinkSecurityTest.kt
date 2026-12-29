package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.core.model.SpaceEntry
import gg.rooftop.Rooftop.core.model.isTrustedRooftopHost
import gg.rooftop.Rooftop.core.model.isValidSpaceSlug
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class DeepLinkSecurityTest {
    @Test
    fun spaceSlugValidationRejectsHostInjection() {
        assertTrue(isValidSpaceSlug("hub"))
        assertTrue(isValidSpaceSlug("raid-2026"))
        assertFalse(isValidSpaceSlug(""))
        assertFalse(isValidSpaceSlug("https://evil.example"))
        assertFalse(isValidSpaceSlug("evil.example/"))
        assertFalse(isValidSpaceSlug("evil.example?"))
        assertFalse(isValidSpaceSlug("evil.example@hub"))
        assertFalse(isValidSpaceSlug("../hub"))
        assertFalse(isValidSpaceSlug("-bad"))
        assertFalse(isValidSpaceSlug("bad-"))
    }

    @Test
    fun baseUrlNeverInterpolatesInjectedSlugIntoAttackerHost() {
        val injected = SpaceEntry(slug = "evil.example/", name = "Evil")
        assertEquals("https://hub.rooftop.gg", injected.baseUrl("https://new.rooftop.gg"))
        val valid = SpaceEntry(slug = "guild-1", name = "Guild")
        assertEquals("https://guild-1.rooftop.gg", valid.baseUrl("https://new.rooftop.gg"))
    }

    @Test
    fun trustedRooftopHostRejectsAttackerOriginsAndCleartext() {
        assertTrue(isTrustedRooftopHost("https://hub.rooftop.gg", "https://new.rooftop.gg"))
        assertTrue(isTrustedRooftopHost("https://guild.rooftop.gg", "https://new.rooftop.gg"))
        assertFalse(isTrustedRooftopHost("https://evil.example/.rooftop.gg", "https://new.rooftop.gg"))
        assertFalse(isTrustedRooftopHost("https://rooftop.gg.evil.example", "https://new.rooftop.gg"))
        assertFalse(isTrustedRooftopHost("http://hub.rooftop.gg", "https://new.rooftop.gg"))
        assertTrue(isTrustedRooftopHost("http://127.0.0.1:4301", "http://127.0.0.1:4301"))
        assertTrue(isTrustedRooftopHost("http://hub.localhost:47331", "http://new.localhost:47331"))
        assertFalse(isTrustedRooftopHost("http://hub.localhost:47331", "https://new.rooftop.gg"))
        assertFalse(isTrustedRooftopHost("https://localhost.evil.example", "http://new.localhost:47331"))
        assertFalse(isTrustedRooftopHost("http://evil.example", "http://new.localhost:47331"))
    }
}
