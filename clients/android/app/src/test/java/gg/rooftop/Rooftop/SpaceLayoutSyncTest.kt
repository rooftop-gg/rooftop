package gg.rooftop.Rooftop

import gg.rooftop.Rooftop.core.model.OpenFolderSettings
import gg.rooftop.Rooftop.core.model.SpaceFolder
import gg.rooftop.Rooftop.core.model.SpaceLayout
import gg.rooftop.Rooftop.core.model.SpaceRailItem
import gg.rooftop.Rooftop.core.model.SpaceServer
import gg.rooftop.Rooftop.core.net.KeptSpaceLayout
import gg.rooftop.Rooftop.core.net.SpaceLayoutSync
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class SpaceLayoutSyncTest {
    private var disk: KeptSpaceLayout? = null
    private val sent = mutableListOf<List<String>>()
    private val orders = mutableListOf<List<String>>()

    private fun TestScope.sync() = SpaceLayoutSync(
        this,
        load = { account -> disk?.takeIf { it.account == account } ?: KeptSpaceLayout(account) },
        save = { disk = it },
        send = { order, _ -> sent += order },
        sendOrder = { orders += it },
    )

    private fun SpaceLayoutSync.welcome(account: String, sent: SpaceLayout?) = welcome(account, sent, emptyList())

    private fun rail(vararg slugs: String): List<SpaceRailItem> = slugs.map(::SpaceServer)
    private fun account(at: Long, vararg order: String) = SpaceLayout(order.toList(), emptyList(), at)

    @Test
    fun changesAreSentOnceTheyRest() = runTest {
        val s = sync()
        s.welcome("me", account(0))
        assertEquals(emptyList<List<String>>(), sent)
        s.change(rail("b", "a"))
        advanceTimeBy(400)
        s.change(rail("b", "c", "a"))
        advanceTimeBy(400)
        assertEquals(emptyList<List<String>>(), sent)
        advanceUntilIdle()
        assertEquals(listOf(listOf("b", "c", "a")), sent)
        // Its own echo, then another device's: nothing is sent back.
        s.received(account(10, "b", "c", "a"))
        assertEquals(false, s.state.value.changed)
        s.received(account(20, "c"))
        assertEquals(listOf("c"), s.state.value.order)
        s.received(account(15, "old"))
        assertEquals(listOf("c"), s.state.value.order)
        advanceUntilIdle()
        assertEquals(1, sent.size)
    }

    @Test
    fun anotherDeviceDoesNotUndoAChangeAboutToBeSent() = runTest {
        val s = sync()
        s.welcome("me", account(5, "a", "b"))
        s.change(rail("b", "a"))
        s.received(account(6, "a", "b", "c"))
        assertEquals(listOf("b", "a"), s.state.value.order)
        advanceUntilIdle()
        assertEquals(listOf(listOf("b", "a")), sent)
    }

    @Test
    fun theAccountAnsweringLeavesTheSettingsOfAFolderJustMadeOpen() = runTest {
        val s = sync()
        assertEquals("before the servers are known", false, s.change(rail("a", "b")))
        s.welcome("me", account(5, "a", "b"))
        val made = SpaceFolder("new", slugs = listOf("a", "b"))
        assertEquals(true, s.change(listOf(made)))
        fun OpenFolderSettings?.now() = this?.after(s.state.value.folders, s.state.value.changed)
        var open = OpenFolderSettings(made, unsaid = true).now()
        advanceUntilIdle()
        // Another device's list, sent before the account had this folder.
        s.received(account(6, "b", "a"))
        open = open.now()
        assertEquals(made, open?.folder)
        s.received(SpaceLayout(listOf("a", "b"), listOf(made), 7))
        open = open.now()
        assertEquals(OpenFolderSettings(made), open)
        // Undone on another device: its settings close.
        s.received(account(8, "a", "b"))
        assertNull(open.now())
    }

    @Test
    fun theEchoOfAChangeDoesNotUndoTheNextOne() = runTest {
        val s = sync()
        s.welcome("me", account(5, "a", "b", "c"))
        s.change(rail("b", "a", "c"))
        advanceTimeBy(501)
        s.change(rail("c", "b", "a"))
        s.received(account(6, "b", "a", "c"))
        assertEquals(listOf("c", "b", "a"), s.state.value.order)
        assertEquals(6L, s.state.value.at)
        assertEquals(true, s.state.value.changed)
        advanceUntilIdle()
        assertEquals(listOf(listOf("b", "a", "c"), listOf("c", "b", "a")), sent)
        // Nothing waits any more: what comes back is applied.
        s.received(account(7, "c", "b"))
        assertEquals(listOf("c", "b"), s.state.value.order)
        assertEquals(false, s.state.value.changed)
    }

    @Test
    fun aChangeKeepsWhatIsNotShownYet() = runTest {
        val folder = SpaceFolder("k", name = "Games", color = "#2EE69C", slugs = listOf("b", "c"))
        val s = sync()
        s.welcome("me", SpaceLayout(listOf("a", "b", "c", "hub"), listOf(folder), 5))
        s.change(listOf(SpaceFolder("new", slugs = listOf("hub"))))
        advanceUntilIdle()
        assertEquals(listOf(listOf("a", "b", "c", "hub")), sent)
        assertEquals(listOf(folder, SpaceFolder("new", slugs = listOf("hub"))), s.state.value.folders)
    }

    @Test
    fun theNextAccountIsNotSentTheFoldersOfTheLast() = runTest {
        val s = sync()
        s.welcome("me", SpaceLayout(listOf("a"), listOf(SpaceFolder("k", slugs = listOf("a"))), 5))
        s.toggle("k")
        s.change(rail("b", "a"))
        s.clear()
        advanceUntilIdle()
        s.welcome("other", account(0))
        advanceUntilIdle()
        assertEquals(emptyList<List<String>>(), sent)
        assertEquals(KeptSpaceLayout("other"), s.state.value)
    }

    @Test
    fun offlineChangeGoesOnlyWhenTheAccountHasNotMoved() = runTest {
        val s = sync()
        s.welcome("me", account(5, "a", "b"))
        s.disconnected()
        s.change(rail("b", "a"))
        advanceUntilIdle()
        assertEquals(0, sent.size)
        // The app is closed, then opened again.
        val again = sync()
        again.welcome("me", account(5, "a", "b"))
        assertEquals(listOf(listOf("b", "a")), sent)
        assertEquals(listOf("b", "a"), again.state.value.order)
        again.disconnected()
        again.change(rail("a", "b"))
        advanceUntilIdle()
        again.welcome("me", account(9, "c"))
        assertEquals(listOf("c"), again.state.value.order)
        assertEquals(1, sent.size)
    }

    @Test
    fun anOlderServerIsSentTheOrderAloneAndTheFirstThatKnowsGetsAllOnce() = runTest {
        val s = sync()
        s.welcome("me", null)
        assertEquals(emptyList<String>(), s.state.value.order)
        s.change(rail("b", "a"))
        advanceUntilIdle()
        assertEquals(0, sent.size)
        assertEquals(listOf(listOf("b", "a")), orders)
        s.welcome("me", account(0))
        assertEquals(listOf(listOf("b", "a")), sent)
        s.received(account(3, "b", "a"))
        s.welcome("me", account(3, "b", "a"))
        advanceUntilIdle()
        assertEquals(1, sent.size)
    }

    @Test
    fun theAccountReplacesWhatThePhoneHad() = runTest {
        disk = KeptSpaceLayout("me", order = listOf("a"))
        val s = sync()
        s.welcome("me", account(4, "z"))
        assertEquals(listOf("z"), s.state.value.order)
        assertEquals(0, sent.size)
    }

    @Test
    fun openFoldersStayOnThePhoneAndGoWithTheirFolder() = runTest {
        val s = sync()
        s.toggle("k")
        assertNull(disk)
        s.welcome("me", SpaceLayout(listOf("a", "b"), listOf(SpaceFolder("k", slugs = listOf("a")), SpaceFolder("m", slugs = listOf("b"))), 4))
        s.toggle("k")
        s.toggle("m")
        assertEquals(setOf("k", "m"), disk!!.open)
        runCurrent()
        assertEquals(0, sent.size)
        s.received(SpaceLayout(listOf("a", "b"), listOf(SpaceFolder("m", slugs = listOf("b"))), 5))
        assertEquals(setOf("m"), disk!!.open)
        s.clear()
        assertNull(disk)
        assertEquals(KeptSpaceLayout(), s.state.value)
        // Nothing can be changed before the servers are known.
        s.change(rail("hub"))
        assertNull(disk)
    }

    @Test
    fun anOlderServerKeepsTheOrderAndThePhoneItsFolders() = runTest {
        val folder = SpaceFolder("k", slugs = listOf("b", "c"))
        val s = sync()
        s.welcome("me", null, listOf("c", "a", "b"))
        assertEquals(listOf("c", "a", "b"), s.state.value.order)
        assertEquals(0, orders.size)
        s.change(listOf(SpaceServer("a"), folder))
        s.ordered(listOf("c", "a", "b"))
        assertEquals(listOf("a", "b", "c"), s.state.value.order)
        advanceUntilIdle()
        assertEquals(listOf(listOf("a", "b", "c")), orders)
        s.ordered(emptyList())
        s.ordered(listOf("b", "a", "c"))
        assertEquals(listOf("b", "a", "c"), s.state.value.order)
        assertEquals(listOf(folder), s.state.value.folders)
        // Back with nothing said for the account: this phone's order goes, as from the other apps.
        s.welcome("me", null, emptyList())
        assertEquals(listOf("b", "a", "c"), orders.last())
        assertEquals(emptyList<List<String>>(), sent)
    }

    @Test
    fun anOrderTheAccountHadBeforeFoldersStaysAndGetsThisPhonesFolders() = runTest {
        disk = KeptSpaceLayout("me", order = listOf("a", "b"))
        sync().welcome("me", account(0, "b", "a"))
        assertEquals(listOf("b", "a"), disk!!.order)
        assertEquals(0, sent.size)
        disk = KeptSpaceLayout("me", order = listOf("a", "b"), folders = listOf(SpaceFolder("k", slugs = listOf("a"))))
        sync().welcome("me", account(0, "b", "a"))
        assertEquals(listOf(listOf("b", "a")), sent)
        assertEquals(listOf("k"), disk!!.folders.map { it.id })
        assertEquals(0, orders.size)
    }

    @Test
    fun aServerThatKeepsFoldersNeverGetsTheOrderAlone() = runTest {
        val s = sync()
        s.welcome("me", account(5, "a", "b"), listOf("a", "b"))
        s.change(rail("b", "a"))
        advanceUntilIdle()
        s.ordered(listOf("a", "b"))
        assertEquals(listOf("b", "a"), s.state.value.order)
        assertEquals(1, sent.size)
        assertEquals(0, orders.size)
    }
}
