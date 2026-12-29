package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.core.model.MessagePersona
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class WritingFontTest {
    @Test
    fun personaKeepsTheFontAlongsideOtherWritingOptions() {
        val json = Json { ignoreUnknownKeys = true }
        for (font in listOf("msn", "chronicle")) {
            val persona = json.decodeFromString<MessagePersona>("""{"style":{"font":"$font","bold":true}}""")
            assertEquals(font, persona.style?.font)
        }
        assertNull(json.decodeFromString<MessagePersona>("{}").style)
    }
}
