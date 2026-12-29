package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.core.model.isLocalTestAddress
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class LocalTestAddressTest {
    @Test
    fun `a test only ever sends a debug build to this machine`() {
        listOf("http://127.0.0.1:47330", "http://localhost:47330", "http://new.localhost:47330").forEach { assertTrue(it, isLocalTestAddress(it)) }
        listOf(
            "https://new.rooftop.gg", "http://new.rooftop.gg:80", "http://localhost.rooftop.gg:80",
            "http://127.0.0.1:80@rooftop.gg", "http://localhost:80/x", "http://127.0.0.1", "",
        ).forEach { assertFalse(it, isLocalTestAddress(it)) }
    }
}
