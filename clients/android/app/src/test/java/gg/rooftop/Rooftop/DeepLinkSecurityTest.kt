package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.core.model.SpaceEntry
import gg.rooftop.Rooftop.core.model.isTrustedRooftopHost
import gg.rooftop.Rooftop.core.model.isValidSpaceSlug
import gg.rooftop.Rooftop.core.model.parseInviteLinkOrCode
import gg.rooftop.Rooftop.core.model.spaceSlugFromAddress
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class DeepLinkSecurityTest {
    @Test
    fun spaceSlugValidationRejectsHostInjection() {
        assertTrue(isValidSpaceSlug("hub"))
        assertTrue(isValidSpaceSlug("raid-2026"))
        assertTrue(isValidSpaceSlug("central-legend.ap"))
        assertTrue(isValidSpaceSlug("raid-2026.us-east"))
        assertFalse(isValidSpaceSlug(""))
        assertFalse(isValidSpaceSlug(".ap"))
        assertFalse(isValidSpaceSlug("guild."))
        assertFalse(isValidSpaceSlug("a..b"))
        assertFalse(isValidSpaceSlug("a.b.c"))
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
        val regional = SpaceEntry(slug = "central-legend.ap", name = "Central Legend")
        assertEquals("https://central-legend.ap.rooftop.gg", regional.baseUrl("https://new.rooftop.gg"))
        assertEquals("central-legend.ap", spaceSlugFromAddress("https://central-legend.ap.rooftop.gg", "https://new.rooftop.gg"))
        assertNull(spaceSlugFromAddress("https://evil.example", "https://new.rooftop.gg"))

        val inviteAp = parseInviteLinkOrCode("https://rooftop.gg/i/central-legend.ap#secret")
        assertEquals("central-legend.ap", inviteAp?.slug)
        assertEquals("secret", inviteAp?.inviteCode)
        val joinAp = parseInviteLinkOrCode("https://central-legend.ap.rooftop.gg/join#secret")
        assertEquals("central-legend.ap", joinAp?.slug)
        assertEquals("secret", joinAp?.inviteCode)
        // Bare dotted domains remain self-hosted addresses, never hijacked as regional slugs.
        assertNull(parseInviteLinkOrCode("paul.fr"))
        assertNull(parseInviteLinkOrCode("https://rooftop.gg/i/a.b.c#secret"))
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
