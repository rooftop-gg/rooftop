package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.core.model.Category
import gg.rooftop.Rooftop.core.model.Member
import gg.rooftop.Rooftop.core.model.PlaceCapabilities
import gg.rooftop.Rooftop.core.model.SERVER_NAME_MAX
import gg.rooftop.Rooftop.core.model.ServerAnswer
import gg.rooftop.Rooftop.core.model.ServerChange
import gg.rooftop.Rooftop.core.model.ServerChangeWait
import gg.rooftop.Rooftop.core.model.ServerInfo
import gg.rooftop.Rooftop.core.model.ServerShown
import gg.rooftop.Rooftop.core.model.isPrivate
import gg.rooftop.Rooftop.core.model.oneLine
import gg.rooftop.Rooftop.core.model.rulesOf
import gg.rooftop.Rooftop.core.model.serverRights
import gg.rooftop.Rooftop.ui.i18n.APP_LANGUAGES
import gg.rooftop.Rooftop.ui.i18n.serverWordsFor
import gg.rooftop.Rooftop.ui.i18n.stringsFor
import gg.rooftop.Rooftop.ui.uprightOf
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ServerSettingsTest {
    private val json = Json { ignoreUnknownKeys = true }

    @Test
    fun `each change is the message the server reads`() {
        fun sent(change: ServerChange) = change.message.toString()
        assertEquals("""{"t":"server","name":"Guilde"}""", sent(ServerChange.Name("Guilde")))
        assertEquals("""{"t":"server","about":""}""", sent(ServerChange.About("")))
        assertEquals("""{"t":"server","rules":["Un","Deux"]}""", sent(ServerChange.Rules(listOf("Un", "Deux"))))
        assertEquals("""{"t":"server","access":"private"}""", sent(ServerChange.Access(true)))
        assertEquals("""{"t":"server","access":"public"}""", sent(ServerChange.Access(false)))
        assertEquals("""{"t":"server","icon":"f1"}""", sent(ServerChange.Logo("f1")))
        assertEquals("""{"t":"server","icon":null}""", sent(ServerChange.Logo(null)))
        assertEquals("""{"t":"server","newInvite":true}""", sent(ServerChange.NewLink("a")))
        assertEquals("""{"t":"server","remove":true}""", sent(ServerChange.Delete))
        assertEquals("""{"t":"category","op":"create","name":"Raid"}""", sent(ServerChange.NewCategory("Raid", emptySet())))
        assertEquals("""{"t":"category","op":"rename","id":"c","name":"Raid"}""", sent(ServerChange.RenameCategory("c", "Raid")))
        assertEquals("""{"t":"moderate","op":"unban","member":"z"}""", sent(ServerChange.Unban("z")))
    }

    @Test
    fun `each part shows with its right alone, and nothing on a server that tells none`() {
        val hosted = json.decodeFromString<ServerInfo>("""{"name":"Guilde","invitation":true,"removable":true,"access":"private"}""")
        assertFalse(serverRights(null, hosted).any)
        assertFalse(serverRights(PlaceCapabilities(), hosted).any)
        // Roles are now editable natively on mobile; emojis alone stay web/desktop only.
        serverRights(PlaceCapabilities(manageRoles = true), hosted).let { assertTrue(it.roles); assertTrue(it.any); assertFalse(it.elsewhere) }
        serverRights(PlaceCapabilities(manageEmojis = true), hosted).let { assertTrue(it.elsewhere); assertFalse(it.any) }
        serverRights(PlaceCapabilities(manageServer = true), hosted).let {
            assertTrue(it.general && it.access && it.resetLink)
            assertFalse(it.categories || it.bans || it.delete || it.elsewhere)
        }
        serverRights(PlaceCapabilities(manageChannels = true), hosted).let { assertTrue(it.categories); assertFalse(it.general || it.bans) }
        serverRights(PlaceCapabilities(banMembers = true), hosted).let { assertTrue(it.bans); assertFalse(it.general || it.categories) }
        // The shared server: neither private nor deleted, and its link has no key.
        serverRights(PlaceCapabilities(manageServer = true, deleteServer = true), ServerInfo(open = true)).let {
            assertTrue(it.general)
            assertFalse(it.access || it.resetLink || it.delete)
        }
        val owner = PlaceCapabilities(deleteServer = true)
        assertTrue(serverRights(owner, hosted).delete)
        assertTrue("before `removable`, an invitation says it", serverRights(owner, ServerInfo(invitation = true)).delete)
        assertFalse(serverRights(owner, ServerInfo(invitation = true, removable = false)).delete)
        // Self-hosted VPS section shows strictly on standalone servers for the owner.
        val standalone = json.decodeFromString<ServerInfo>("""{"name":"MyVPS","standalone":true}""")
        assertTrue(serverRights(null, standalone, isOwner = true).hosting)
        assertTrue(serverRights(null, standalone, isOwner = true).any)
        assertFalse(serverRights(owner, standalone, isOwner = false).hosting)
        assertFalse(serverRights(owner, hosted, isOwner = true).hosting)
    }

    @Test
    fun `hosting snapshot decodes server payload`() {
        // Exact canonical wire shape returned by `server/host/hosting.ts` (`shared/protocol/rooms.ts`).
        val raw = """{"version":"3514","url":"https://chat.example.com","upgradeCommand":"cd ~/rooftop && docker compose pull && docker compose up -d","authMethods":{"emailCode":true,"emailPassword":true,"passkey":true,"source":"admin"},"smtp":{"configured":true,"source":"admin","host":"smtp.example.com","port":587,"secure":false,"user":"u","hasPass":true,"from":"Rooftop <noreply@example.com>"},"health":{"online":2,"voice":1,"streaming":0,"accounts":4,"voiceReady":true,"voiceNodes":[{"id":"local","label":"Local","up":true,"latencyMs":12,"rooms":1,"participants":1}]},"accounts":[{"id":"r-owner-1","name":"Alex","email":"alex@example.com","createdAt":1700000000000,"role":"owner","banned":false,"online":true}]}"""
        val snap = json.decodeFromString<gg.rooftop.Rooftop.core.model.HostingSnapshot>(raw)
        assertEquals("3514", snap.version)
        assertEquals("https://chat.example.com", snap.url)
        assertTrue(snap.authMethods.emailPassword)
        assertTrue(snap.authMethods.emailCode)
        assertEquals(587, snap.smtp.port)
        assertFalse(snap.smtp.secure)
        assertTrue(snap.smtp.hasPass)
        assertTrue(snap.health.voiceReady)
        assertEquals("owner", snap.accounts.first().role)
    }

    @Test
    fun `private is read as the web reads it`() {
        assertTrue(ServerInfo(access = "private").isPrivate())
        assertFalse(ServerInfo(access = "public", invitation = true).isPrivate())
        assertTrue(ServerInfo(invitation = true).isPrivate())
        assertFalse(ServerInfo().isPrivate())
    }

    @Test
    fun `what is written is cut as the server keeps it`() {
        assertEquals("La Guilde", oneLine("  La \n Guilde ", SERVER_NAME_MAX))
        // Never through an emoji: the server would keep another text, and the change would never show as made.
        assertEquals("a".repeat(31), oneLine("a".repeat(31) + "😀", SERVER_NAME_MAX))
        assertEquals(listOf("Un", "Deux trois"), rulesOf("Un\n\n  Deux   trois \n"))
        assertEquals(10, rulesOf((1..14).joinToString("\n")).size)
    }

    @Test
    fun `a change is made once the server shows it, not before`() {
        val answers = mutableListOf<ServerAnswer>()
        val wait = ServerChangeWait()
        assertTrue(wait.ask("a", ServerChange.Name("Neuf"), answers::add))
        assertFalse("one at a time", wait.ask("a", ServerChange.About("x"), answers::add))
        wait.shown("a", ServerShown(ServerInfo(name = "Vieux")))
        wait.shown("b", ServerShown(ServerInfo(name = "Neuf")))
        assertTrue(answers.isEmpty())
        wait.shown("a", ServerShown(ServerInfo(name = "Neuf")))
        assertEquals(listOf<ServerAnswer>(ServerAnswer.Made), answers)
        assertNull(wait.asked)
    }

    @Test
    fun `a refusal is this change's own unless it names a room or a message`() {
        val answers = mutableListOf<ServerAnswer>()
        val wait = ServerChangeWait()
        assertFalse(wait.refused("a", "forbidden", null, null))
        wait.ask("a", ServerChange.Access(false), answers::add)
        assertFalse(wait.refused("a", "too_long", "room", null))
        assertFalse(wait.refused("a", "too_long", null, "n1"))
        assertFalse(wait.refused("b", "forbidden", null, null))
        assertTrue(wait.refused("a", "forbidden", null, null))
        assertEquals(listOf<ServerAnswer>(ServerAnswer.Refused("forbidden")), answers)
    }

    @Test
    fun `categories, bans and the link are made when they show`() {
        val now = ServerShown(ServerInfo(), listOf(Category("c1", "Raid", 0)), listOf(Member(id = "z", name = "Zed", banned = true)), "k1")
        assertFalse("one of that name was there", ServerChange.NewCategory("Raid", setOf("c1")).madeIn(now))
        assertTrue(ServerChange.NewCategory("Raid", emptySet()).madeIn(now))
        assertFalse(ServerChange.RenameCategory("c1", "PvP").madeIn(now))
        assertFalse(ServerChange.Unban("z").madeIn(now))
        assertTrue(ServerChange.Unban("z").madeIn(now.copy(members = listOf(Member(id = "z", name = "Zed")))))
        assertFalse(ServerChange.NewLink("k1").madeIn(now))
        assertTrue(ServerChange.NewLink("k0").madeIn(now))
    }

    @Test
    fun `a server is deleted once it left the list, a lost connection is not enough`() {
        val answers = mutableListOf<ServerAnswer>()
        val wait = ServerChangeWait()
        wait.ask("a", ServerChange.Delete, answers::add)
        wait.shown("a", ServerShown(ServerInfo()))
        wait.servers(setOf("a", "b"))
        assertTrue(answers.isEmpty())
        wait.servers(setOf("b"))
        assertEquals(listOf<ServerAnswer>(ServerAnswer.Made), answers)
        // Another change does not end because a list came without that server.
        wait.ask("a", ServerChange.Name("x"), answers::add)
        wait.servers(emptySet())
        assertEquals(1, answers.size)
        wait.silent()
        assertEquals(ServerAnswer.Silent, answers.last())
    }

    @Test
    fun `a photo taken upright stays upright as a logo`() {
        assertEquals(90f to false, uprightOf(6))
        assertEquals(270f to false, uprightOf(8))
        assertEquals(0f to false, uprightOf(0))
    }

    @Test
    fun `the page and its refusals are said in every language`() {
        val en = serverWordsFor(stringsFor("en"))
        for (lang in APP_LANGUAGES.filter { it.code != "en" }) {
            val words = serverWordsFor(stringsFor(lang.code))
            assertNotEquals(lang.code, en.title, words.title)
            assertNotEquals(lang.code, en.elsewhere, words.elsewhere)
            assertEquals(lang.code, 3, setOf(words.refusal("forbidden"), words.refusal("slow_down"), words.refusal("bad")).size)
            assertNotEquals(lang.code, en.refusal("bad"), words.refusal("bad"))
        }
    }

    @Test
    fun `mobile role changes emit permsV2 wire format and respect hierarchy and unknown bits`() {
        val create = ServerChange.CreateRole("Mod", "#2E90FF", true, gg.rooftop.Rooftop.core.model.RolePerm.DEFAULT_MOD, setOf("owner", "member"))
        val createJson = create.message.toString()
        assertTrue(createJson.contains(""""op":"create""""))
        assertTrue(createJson.contains(""""permsV2":true"""))
        val update = ServerChange.UpdateRole("r1", "Mod", "#2E90FF", true, gg.rooftop.Rooftop.core.model.RolePerm.DEFAULT_MOD)
        assertTrue(update.message.toString().contains(""""permsV2":true"""))
        val del = ServerChange.DeleteRole("r1")
        assertTrue(del.message.toString().contains(""""op":"delete""""))

        val ownerRole = gg.rooftop.Rooftop.core.model.Role(id = "owner", name = "Owner", position = 100, perms = gg.rooftop.Rooftop.core.model.RolePerm.ALL, isSystem = true)
        val modRole = gg.rooftop.Rooftop.core.model.Role(id = "mod", name = "Mod", position = 60, perms = gg.rooftop.Rooftop.core.model.RolePerm.DEFAULT_MOD or gg.rooftop.Rooftop.core.model.RolePerm.MANAGE_ROLES, isSystem = true)
        val helperRole = gg.rooftop.Rooftop.core.model.Role(id = "helper", name = "Helper", position = 30, perms = gg.rooftop.Rooftop.core.model.RolePerm.DEFAULT_MEMBER, isSystem = false)
        val roles = listOf(ownerRole, modRole, helperRole)

        val ownerMember = gg.rooftop.Rooftop.core.model.Member(id = "m1", name = "Owner", admin = true)
        val modMember = gg.rooftop.Rooftop.core.model.Member(id = "m2", name = "Mod", roleIds = listOf("mod"))

        assertFalse(gg.rooftop.Rooftop.core.model.canManageRole(ownerMember, ownerRole, roles))
        assertTrue(gg.rooftop.Rooftop.core.model.canManageRole(ownerMember, modRole, roles))
        assertFalse(gg.rooftop.Rooftop.core.model.canManageRole(modMember, modRole, roles))
        assertTrue(gg.rooftop.Rooftop.core.model.canManageRole(modMember, helperRole, roles))
        assertFalse(gg.rooftop.Rooftop.core.model.canDeleteRole(ownerMember, modRole, roles))
        assertTrue(gg.rooftop.Rooftop.core.model.canDeleteRole(modMember, helperRole, roles))

        // Unknown future bit (1 shl 20) must be preserved when toggling a known bit.
        val futureBit = 1 shl 20
        val withTimeout = gg.rooftop.Rooftop.core.model.toggleRolePerm(futureBit or gg.rooftop.Rooftop.core.model.RolePerm.SEND_MESSAGES, gg.rooftop.Rooftop.core.model.RolePerm.TIMEOUT, true)
        assertTrue((withTimeout and futureBit) != 0)
        assertTrue((withTimeout and gg.rooftop.Rooftop.core.model.RolePerm.TIMEOUT) != 0)

        // Non-owner cannot escalate a permission bit they do not hold.
        val narrowMod = gg.rooftop.Rooftop.core.model.Role(id = "nmod", name = "Narrow", position = 50, perms = gg.rooftop.Rooftop.core.model.RolePerm.MANAGE_ROLES)
        val narrowMember = gg.rooftop.Rooftop.core.model.Member(id = "m3", name = "N", roleIds = listOf("nmod"))
        assertFalse(gg.rooftop.Rooftop.core.model.canToggleRolePerm(narrowMember, helperRole, listOf(ownerRole, narrowMod, helperRole), helperRole.perms, gg.rooftop.Rooftop.core.model.RolePerm.TIMEOUT_BAN, true))
    }

    @Test
    fun `server tab mention badge counts mentions only and skips muted spaces`() {
        val spaces = listOf(
            gg.rooftop.Rooftop.core.model.SpaceEntry(slug = "hub", name = "Hub", unread = 14, mentions = 0),
            gg.rooftop.Rooftop.core.model.SpaceEntry(slug = "guild", name = "Guild", unread = 5, mentions = 2),
            gg.rooftop.Rooftop.core.model.SpaceEntry(slug = "muted", name = "Muted", unread = 9, mentions = 3),
        )
        assertEquals(2, gg.rooftop.Rooftop.ui.totalVisibleServerMentions(spaces, mapOf("space:muted" to "muted")))
    }
}
