package gg.rooftop.Rooftop.core.net

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AbsenceTest {
    @Test fun `an update is not told as an error, and a long absence is told once`() {
        val absence = Absence()
        for (s in 0L..59L) assertFalse("after $s s", absence.failed(s * 1000))
        assertTrue(absence.failed(60_000))
        for (s in 61L..600L) assertFalse("told again after $s s", absence.failed(s * 1000))
        absence.over()
        assertFalse(absence.failed(700_000))
        // Asleep for an hour after a first failure: the next one is not an hour of absence.
        assertFalse(absence.failed(4_300_000))
    }
}
