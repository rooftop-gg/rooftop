package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.core.model.AccountInfo
import gg.rooftop.Rooftop.core.model.UserProfile
import gg.rooftop.Rooftop.core.text.RooftopChatStyleEngine
import gg.rooftop.Rooftop.ui.LineEdit
import gg.rooftop.Rooftop.ui.PhotoFrame
import gg.rooftop.Rooftop.ui.ProfileChange
import gg.rooftop.Rooftop.ui.ProfileEdit
import gg.rooftop.Rooftop.ui.ProfileSaves
import gg.rooftop.Rooftop.ui.RooftopUiState
import gg.rooftop.Rooftop.ui.SignInRefusal
import gg.rooftop.Rooftop.ui.i18n.APP_LANGUAGES
import gg.rooftop.Rooftop.ui.i18n.ProfileWords
import gg.rooftop.Rooftop.ui.i18n.profileWordsFor
import gg.rooftop.Rooftop.ui.i18n.signInWordsFor
import gg.rooftop.Rooftop.ui.i18n.stringsFor
import gg.rooftop.Rooftop.ui.i18n.why
import gg.rooftop.Rooftop.ui.myProfile
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The profile card without its screen: the photo in its frame, what is sent, and what happens when it is refused. */
class ProfileCardTest {
    @Test fun bannerCropStaysInsideThePhoto() {
        val frame = PhotoFrame(900, 1200, banner = true)
        assertEquals(450, frame.square().top)
        assertEquals(900, frame.moved(0f, -100f).square().top)
        assertEquals(0, frame.moved(0f, 100f).square().top)
        assertEquals(frame, frame.zoomedTo(2f).recentred())
        assertEquals(600, PhotoFrame(1600, 200, banner = true).square().side)
    }

    @Test
    fun aPhotoStartsInTheMiddleAndAlwaysFillsItsFrame() {
        val wide = PhotoFrame(4000, 2000)
        assertEquals(PhotoFrame.Square(1000, 0, 2000), wide.square())
        // As far as it goes: its left edge, never an empty band.
        assertEquals(PhotoFrame.Square(0, 0, 2000), wide.moved(9f, 9f).square())
        assertEquals(PhotoFrame.Square(2000, 0, 2000), wide.moved(-9f, -9f).square())
        assertEquals(PhotoFrame.Square(0, 1000, 2000), PhotoFrame(2000, 4000).square())
        assertEquals(wide, wide.moved(0.2f, 0f).zoomedTo(2f).recentred())
    }

    @Test
    fun zoomingKeepsTheMiddleAndStaysInBounds() {
        val near = PhotoFrame(1000, 1000).zoomedTo(2f)
        assertEquals(PhotoFrame.Square(250, 250, 500), near.square())
        assertEquals(PhotoFrame.Square(0, 250, 500), near.moved(5f, 0f).square())
        assertEquals(PhotoFrame.MAX_ZOOM, near.zoomedTo(40f).zoom, 0f)
        // Back to the whole photo, there is nowhere left to be off to the side.
        assertEquals(PhotoFrame(1000, 1000), near.moved(5f, 5f).zoomedTo(0.1f))
        for (frame in listOf(PhotoFrame(1, 1), PhotoFrame(3, 4001), near.moved(-7f, 3f), PhotoFrame(777, 333).zoomedTo(3.3f).moved(1f, -1f))) {
            val part = frame.square()
            assertTrue("$part", part.side >= 1 && part.left >= 0 && part.top >= 0)
            assertTrue("$part in $frame", part.left + part.side <= frame.photoWidth && part.top + part.side <= frame.photoHeight)
        }
    }

    @Test
    fun aHugePhotoIsReadSmaller() {
        assertEquals(1, PhotoFrame.sampleFor(2048, 1000))
        assertEquals(2, PhotoFrame.sampleFor(4000, 3000))
        assertEquals(8, PhotoFrame.sampleFor(3000, 12000))
    }

    @Test
    fun onlyWhatChangedIsSent() {
        assertEquals("""{"name":"Mia"}""", ProfileChange.name("  Mia ").fields.toString())
        assertEquals("""{"mood":"En vol"}""", ProfileChange.mood("En vol").fields.toString())
        assertEquals("""{"mood":null}""", ProfileChange.mood("  ").fields.toString())
        assertEquals("""{"color":"#18A866"}""", ProfileChange.color("#18a866").fields.toString())
        assertEquals("""{"avatar":"preset:21"}""", ProfileChange.readyAvatar(21).fields.toString())
        assertEquals("""{"avatar":null}""", ProfileChange.noAvatar().fields.toString())
        assertEquals(""""${"a".repeat(32)}"""", ProfileChange.name("a".repeat(40)).fields["name"].toString())
        assertEquals(""""${"a".repeat(80)}"""", ProfileChange.mood("a".repeat(90)).fields["mood"].toString())
    }

    @Test
    fun aLineStopsAtItsLimit() {
        assertEquals(32, LineEdit().typed("a".repeat(40), ProfileEdit.NAME_MAX).text.length)
        assertEquals(80, LineEdit().typed("a".repeat(90), ProfileEdit.MOOD_MAX).text.length)
        assertEquals("a b", LineEdit().typed("a\nb", ProfileEdit.MOOD_MAX).text)
    }

    @Test
    fun aNameAlreadyTakenLeavesTheFieldOpenAndSaysWhy() {
        val words = signInWordsFor(stringsFor("fr"))
        val refusal = SignInRefusal.of(SignInRefusal.Asked.NAME, AccountInfo(error = "taken"))
        val refused = LineEdit.of("mia").sent().answered(words.why(refusal))
        assertEquals(LineEdit("mia", open = true, trouble = "Ce pseudo est déjà pris."), refused)
        assertNull("writing again clears the reason", refused.typed("mia2", 16).trouble)
        assertFalse(LineEdit.of("mia").sent().answered(null).open)
    }

    @Test
    fun eachChangeGetsItsOwnAnswerOnce() {
        val said = mutableListOf<String>()
        val saves = ProfileSaves()
        assertFalse("nothing was asked", saves.answered(false))
        val giveUp = saves.sent { said += "name $it" }
        saves.sent { said += "color $it" }
        assertTrue(saves.answered(true))
        assertTrue(saves.answered(false))
        giveUp()
        assertEquals(listOf("name true", "color false"), said)
        val late = saves.sent { said += "late $it" }
        late()
        assertEquals("late false", said.last())
        assertFalse(saves.answered(true))
    }

    @Test
    fun theAvatarWornIsAlwaysAmongThoseShown() {
        assertEquals(21, ProfileEdit.wornAvatar("preset:21", "mia"))
        assertNull(ProfileEdit.wornAvatar("0123456789abcdef0123456789abcdef", "mia"))
        assertTrue(ProfileEdit.wornAvatar(null, "mia") in 0..31)
        val few = ProfileEdit.avatars(21, all = false)
        assertEquals(12, few.size)
        assertEquals(21, few.first())
        assertEquals(12, ProfileEdit.avatars(null, all = false).size)
        assertEquals((0..31).toList(), ProfileEdit.avatars(21, all = true))
    }

    /** The values `shared/banners.ts` gives. */
    @Test
    fun theRainbowAndTheBannerAreThoseOfTheWeb() {
        val engine = RooftopChatStyleEngine
        assertEquals(listOf("#D62929", "#80D629", "#29D6D6", "#8029D6", "#D62929"), listOf(0f, 0.25f, 0.5f, 0.75f, 1f).map(engine::hueColor))
        assertEquals(0.68497f, engine.huePlace("#5643F0"), 0.0001f)
        assertEquals("#5643F0" to "#211B50", engine.bannerGradient("#5643F0"))
        assertEquals("#C9A227" to "#433814", engine.bannerGradient("#C9A227"))
        assertEquals("#282833" to "#131318", engine.bannerGradient("#24242E"))
        assertEquals("#B8B8B8" to "#3E3E3F", engine.bannerGradient("#FFFFFF"))
    }

    @Test
    fun theLinkAndTheNameBeforeTheServerAnswers() {
        assertEquals("https://rooftop.gg/i/@mia_01", ProfileEdit.friendLink("https://rooftop.gg/", "mia_01"))
        val ui = RooftopUiState(account = AccountInfo(name = "mia"), selfMood = "En vol")
        assertEquals("mia", ui.myProfile().name)
        assertEquals("En vol", ui.myProfile().mood)
        assertEquals("Mia", ui.copy(profiles = listOf(UserProfile(name = "Mia"))).myProfile().name)
    }

    @Test
    fun theCardIsSaidInEveryLanguage() {
        val said: (ProfileWords) -> List<String> = { listOf(it.upload, it.allAvatars, it.color, it.cropTitle, it.cropHint, it.nameHint, it.copyLink, it.addMood, it.notSent) }
        val en = said(profileWordsFor(stringsFor("en")))
        for (code in APP_LANGUAGES.map { it.code }.filter { it != "en" }) {
            said(profileWordsFor(stringsFor(code))).zip(en).forEach { (here, there) -> assertNotEquals(code, there, here) }
        }
    }

    /** One's profile is changed on its card: no window for it, and no way to write a bio. */
    @Test
    fun noOtherWindowChangesTheProfile() {
        val root = File("src/main/java/gg/rooftop/Rooftop").takeIf { it.isDirectory } ?: File("app/src/main/java/gg/rooftop/Rooftop")
        val code = root.walkTopDown().filter { it.extension == "kt" }.joinToString("\n") { it.readText() }
        assertFalse(code.contains("EditProfileDialog"))
        assertFalse(File(root, "ui/screens/ProfileCard.kt").readText().contains("Dialog("))
        assertTrue(File(root, "ui/screens/AccountScreen.kt").readText().contains("edit = handle"))
    }
}
