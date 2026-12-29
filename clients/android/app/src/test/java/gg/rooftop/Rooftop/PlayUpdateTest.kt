package gg.rooftop.Rooftop

import com.google.android.play.core.install.model.UpdateAvailability
import gg.rooftop.Rooftop.ui.screens.UpdateState
import gg.rooftop.Rooftop.ui.screens.updateState
import org.junit.Assert.assertEquals
import org.junit.Test

class PlayUpdateTest {
    @Test fun onlyAnExplicitNoUpdateMeansCurrent() {
        assertEquals(UpdateState.Current, updateState(UpdateAvailability.UPDATE_NOT_AVAILABLE))
        assertEquals(UpdateState.Failed, updateState(UpdateAvailability.UNKNOWN))
        assertEquals(UpdateState.Failed, updateState(null))
        assertEquals(UpdateState.Failed, updateState(999))
    }

    @Test fun newAndInterruptedUpdatesLeadToPlay() {
        assertEquals(UpdateState.Available, updateState(UpdateAvailability.UPDATE_AVAILABLE))
        assertEquals(UpdateState.Available, updateState(UpdateAvailability.DEVELOPER_TRIGGERED_UPDATE_IN_PROGRESS))
    }
}
