package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.core.model.MediaUrls
import gg.rooftop.Rooftop.ui.assets.RooftopAssets
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class GraphicAssetsTest {
    @Test
    fun avatarPresetSlotMatchesWebHashVectors() {
        // Exact vectors generated from src/app/avatar.ts avatarPresetSlotOf()
        assertEquals(0, RooftopAssets.avatarPresetSlotOf(""))
        assertEquals(25, RooftopAssets.avatarPresetSlotOf("alex"))
        assertEquals(22, RooftopAssets.avatarPresetSlotOf("Rooftop"))
        assertEquals(0, RooftopAssets.avatarPresetSlotOf("Castella"))
        assertEquals(4, RooftopAssets.avatarPresetSlotOf("  HERI  "))
        assertEquals(4, RooftopAssets.avatarPresetSlotOf("étoile"))
        assertEquals(12, RooftopAssets.avatarPresetSlotOf("\uD83D\uDD25"))
    }

    @Test
    fun mediaUrlsResolvesPresetAndCanonicalAssetsLocally() {
        assertEquals(
            "file:///android_asset/rooftop/avatars/17.webp",
            MediaUrls.fileUrl("https://rooftop.gg", true, "preset:17"),
        )
        assertEquals(
            RooftopAssets.BRAND_MARK,
            MediaUrls.fileUrl("https://rooftop.gg", true, "assets/rooftop-mark.svg"),
        )
    }

    @Test
    fun allBundledRooftopAssetsExistInMainAssetsDir() {
        val candidates = listOf(
            File("src/main/assets/rooftop"),
            File("app/src/main/assets/rooftop"),
        )
        val root = candidates.firstOrNull { it.isDirectory }
            ?: error("Could not locate src/main/assets/rooftop from ${File(".").absolutePath}")

        val required = buildList {
            add("manifest.json")
            add("brand/rooftop-mark.png")
            add("brand/rooftop-logomark.png")
            add("brand/rooftop-logo-light.png")
            add("brand/rooftop-logo-dark.png")
            for (i in 0 until RooftopAssets.AVATAR_PRESET_COUNT) add("avatars/$i.webp")
            for (a in listOf("crepuscule", "matin", "nuit", "pluie")) add("ambiances/$a.webp")
            for (l in listOf("closed", "cracked", "open", "open-empty")) add("loot/lootbox-$l.webp")
            for (b in listOf(
                "early26-front-r-64px.png", "early26-spin-64px.webp",
                "o4b-front-64px.png", "o4b-spin-64px.webp",
                "werewolf-front-64px.png", "werewolf-spin-64px.webp",
            )) add("badges/$b")
        }

        for (rel in required) {
            val f = File(root, rel)
            assertTrue("Missing bundled Rooftop graphic asset: $rel", f.isFile && f.length() > 0L)
        }
    }
}
