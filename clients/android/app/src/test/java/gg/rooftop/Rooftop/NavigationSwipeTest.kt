package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.ui.MainTab
import gg.rooftop.Rooftop.ui.adjacentTab
import gg.rooftop.Rooftop.ui.navigationDirection
import gg.rooftop.Rooftop.ui.replyOffset
import org.junit.Assert.*
import org.junit.Test

class NavigationSwipeTest {
    @Test
    fun channelReplyAndBackNeverShareADirection() {
        assertEquals(-80f, replyOffset(-120f, false, 80f), 0f)
        assertNull(navigationDirection(-120f, 0f, true))
        assertEquals(0f, replyOffset(70f, false, 80f), 0f)
        assertEquals(-1, navigationDirection(70f, 0f, true))
        assertEquals(70f, replyOffset(70f, true, 80f), 0f)
        assertEquals(0f, replyOffset(-70f, true, 80f), 0f)
    }

    @Test
    fun onlyDeliberateHorizontalSwipesChangeTabsOrGoBack() {
        assertNull(navigationDirection(12f, 0f, false))
        assertNull(navigationDirection(80f, 48f, false))
        assertNull(navigationDirection(-96f, 0f, true))
        assertEquals(-1, navigationDirection(64f, 3f, true))
        assertEquals(1, navigationDirection(-70f, 4f, false))
        assertEquals(MainTab.MESSAGES, MainTab.SERVERS.adjacentTab(1))
        assertEquals(MainTab.MESSAGES, MainTab.PROFILE.adjacentTab(-1))
        assertNull(MainTab.PROFILE.adjacentTab(1))
        assertNull(MainTab.HOME.adjacentTab(-1))
    }
}
