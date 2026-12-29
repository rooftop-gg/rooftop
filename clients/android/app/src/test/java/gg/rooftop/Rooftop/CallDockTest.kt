package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.ui.screens.DockFit
import gg.rooftop.Rooftop.ui.screens.dockFit
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class CallDockTest {
    /** « Couper le micro », « Couper le son », « Haut-parleur », « Caméra », « Quitter » at the usual size of the text. */
    private val names = listOf(72f, 62f, 58f, 36f, 32f)

    @Test
    fun `the names show while they all fit, the circles alone after`() {
        assertEquals(DockFit(54f, true), dockFit(380f, names))
        for (scale in listOf(1.5f, 2f)) assertEquals(DockFit(54f, false), dockFit(380f, names.map { it * scale }))
        assertEquals(DockFit(54f, false), dockFit(328f, names.map { it * 1.3f }))
    }

    @Test
    fun `the five buttons are whole and wide enough for a finger on every phone`() {
        for (screen in 280..600 step 4) for (scale in listOf(1f, 1.3f, 1.5f, 2f)) {
            val width = screen - 32f
            val fit = dockFit(width, names.map { it * scale })
            assertTrue("$screen", fit.circleDp >= 48f && fit.circleDp * 5 <= width)
        }
    }
}
