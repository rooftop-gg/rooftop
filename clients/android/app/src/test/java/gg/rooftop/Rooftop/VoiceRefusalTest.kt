package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.core.model.VoiceRefusal
import gg.rooftop.Rooftop.core.model.doorRefusal
import gg.rooftop.Rooftop.core.model.homeVoiceRefusal
import gg.rooftop.Rooftop.core.model.placeVoiceRefusal
import gg.rooftop.Rooftop.ui.i18n.APP_LANGUAGES
import gg.rooftop.Rooftop.ui.i18n.stringsFor
import gg.rooftop.Rooftop.ui.i18n.voiceRefusal
import gg.rooftop.Rooftop.voice.mediaEndsCall
import io.livekit.android.events.DisconnectReason
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class VoiceRefusalTest {

    @Test
    fun everyRefusalOfAJoinEndsTheWait() {
        val said = mapOf(
            "private_room" to VoiceRefusal.PRIVATE_ROOM,
            "no_guests" to VoiceRefusal.NO_GUESTS,
            "call_full" to VoiceRefusal.ROOM_FULL,
            "banned_room" to VoiceRefusal.BANNED,
            "no_media" to VoiceRefusal.NO_MEDIA,
            "call_moved" to VoiceRefusal.MOVED,
            "forbidden" to VoiceRefusal.FORBIDDEN,
            "bad" to VoiceRefusal.OTHER,
            "slow_down" to VoiceRefusal.OTHER,
        )
        for ((code, why) in said) assertEquals(code, why, placeVoiceRefusal(code, null, waiting = true))
        assertEquals(VoiceRefusal.CALL_FULL, homeVoiceRefusal("full", null, waiting = true))
        assertEquals(VoiceRefusal.NOT_FRIENDS, homeVoiceRefusal("friends", null, waiting = true))
        assertEquals(VoiceRefusal.CALLS_DOWN, homeVoiceRefusal("no_media", null, waiting = true))
        assertEquals(VoiceRefusal.SUSPENDED, doorRefusal("banned"))
        assertEquals(VoiceRefusal.NEEDS_INVITE, doorRefusal("invite"))
        assertEquals(VoiceRefusal.OTHER, doorRefusal("protocol"))
    }

    @Test
    fun anErrorOfSomethingElseLeavesACallThatHoldsAlone() {
        for (code in listOf("bad", "forbidden", "slow_down", "paused", "readonly", "unknown")) {
            assertNull(code, placeVoiceRefusal(code, null, waiting = false))
        }
        // The camera refused, whether or not the media is there yet.
        assertNull(placeVoiceRefusal("forbidden", "v1", waiting = true))
        assertNull(placeVoiceRefusal("forbidden", "v1", waiting = false))
        // A group that is full, a message to someone who is no longer a friend.
        assertNull(homeVoiceRefusal("full", null, waiting = false))
        assertNull(homeVoiceRefusal("friends", null, waiting = false))
        assertNull(homeVoiceRefusal("friends", "n1", waiting = true))
        assertNull(homeVoiceRefusal("nobody", null, waiting = true))
        // The seat itself taken back does end it.
        assertEquals(VoiceRefusal.MOVED, placeVoiceRefusal("call_moved", null, waiting = false))
        assertEquals(VoiceRefusal.BANNED, placeVoiceRefusal("banned_room", null, waiting = false))
    }

    @Test
    fun everyRefusalIsSaidInEveryLanguage() {
        val en = stringsFor("en")
        for (why in VoiceRefusal.entries) {
            for (choice in APP_LANGUAGES.filter { it.code != "en" }) {
                assertNotEquals("${choice.code} $why", en.voiceRefusal(why), stringsFor(choice.code).voiceRefusal(why))
            }
        }
    }

    @Test
    fun aCallWithoutSoundAsksForItAgainWhateverClosedItExceptARoomThatIsGone() {
        for (reason in DisconnectReason.entries) assertEquals("$reason", reason == DisconnectReason.ROOM_DELETED, mediaEndsCall(reason))
    }
}
