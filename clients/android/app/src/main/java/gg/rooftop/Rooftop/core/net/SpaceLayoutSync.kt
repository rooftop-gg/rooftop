package gg.rooftop.Rooftop.core.net

import gg.rooftop.Rooftop.core.model.SpaceFolder
import gg.rooftop.Rooftop.core.model.SpaceLayout
import gg.rooftop.Rooftop.core.model.SpaceRailItem
import gg.rooftop.Rooftop.core.model.SpaceSync
import gg.rooftop.Rooftop.core.model.keepHiddenSpaces
import gg.rooftop.Rooftop.core.model.spaceRailSlugs
import gg.rooftop.Rooftop.core.model.spaceSync
import gg.rooftop.Rooftop.core.model.stripCustomSlugs
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable

/**
 * The order and folders of the servers as this phone keeps them, for one account. `at`: the account's version they come
 * from. `changed`: something was changed here that the account has not confirmed. `open`: the open folders, of this phone alone.
 */
@Serializable
data class KeptSpaceLayout(
    val account: String = "",
    val order: List<String> = emptyList(),
    val folders: List<SpaceFolder> = emptyList(),
    val at: Long = 0L,
    val changed: Boolean = false,
    val open: Set<String> = emptySet(),
) {
    internal fun with(order: List<String>, folders: List<SpaceFolder>, at: Long, changed: Boolean): KeptSpaceLayout {
        val ids = folders.map { it.id }.toSet()
        return copy(order = order, folders = folders, at = at, changed = changed, open = open.filter { it in ids }.toSet())
    }
}

/** Keeps the servers' order and folders the same on every device of the account. Only what the person changes is sent. */
class SpaceLayoutSync(
    private val scope: CoroutineScope,
    private val load: (account: String) -> KeptSpaceLayout,
    private val save: (KeptSpaceLayout?) -> Unit,
    private val send: (order: List<String>, folders: List<SpaceFolder>) -> Unit,
    private val sendOrder: (order: List<String>) -> Unit,
) {
    private val _state = MutableStateFlow(KeptSpaceLayout())
    val state: StateFlow<KeptSpaceLayout> = _state

    private var connected = false

    /** The server of this connection keeps folders; an older one keeps the order alone, and the folders stay here. */
    private var keepsFolders = false
    private var waiting: Job? = null

    private fun keep(next: KeptSpaceLayout) {
        _state.value = next
        save(next)
    }

    /** Loads the kept local space layout before the first online welcome so folders and order show immediately offline. */
    fun hydrateOffline(account: String) {
        if (account.isBlank() || _state.value.account == account) return
        _state.value = load(account)
    }

    /** `order`: the account's, from a server that does not keep folders. */
    fun welcome(account: String, sent: SpaceLayout?, order: List<String>) {
        waiting?.cancel()
        connected = true
        keepsFolders = sent != null
        val kept = if (_state.value.account == account) _state.value else load(account)
        _state.value = kept
        if (sent == null) {
            if (order.isNotEmpty()) keep(kept.copy(order = order))
            else if (kept.order.isNotEmpty()) {
                val (cleanOrder, _) = stripCustomSlugs(kept.order, kept.folders)
                if (cleanOrder.isNotEmpty()) sendOrder(cleanOrder)
            }
            return
        }
        val does = spaceSync(kept.at, kept.changed, sent.at, sent.order.isNotEmpty(), welcome = true, order = kept.order.isNotEmpty(), folders = kept.folders.isNotEmpty())
        when (does) {
            SpaceSync.TAKE -> keep(kept.with(sent.order, sent.folders, sent.at, changed = false))
            SpaceSync.KEEP -> keep(kept)
            SpaceSync.SEND, SpaceSync.JOIN -> {
                val own = if (does == SpaceSync.JOIN) kept.copy(order = sent.order) else kept
                keep(own.copy(at = sent.at, changed = true))
                val (cleanOrder, cleanFolders) = stripCustomSlugs(own.order, own.folders)
                send(cleanOrder, cleanFolders)
            }
        }
    }

    /** The account's order changed on a server that does not keep folders; the others say it with the folders. */
    fun ordered(order: List<String>) {
        val kept = _state.value
        if (!connected || keepsFolders || order.isEmpty() || waiting?.isActive == true) return
        keep(kept.copy(order = order))
    }

    fun received(sent: SpaceLayout) {
        val kept = _state.value
        if (kept.account.isEmpty() || sent.at < kept.at) return
        // A change still waiting to be sent is the last one: it stays on screen and follows in a moment.
        if (waiting?.isActive == true) keep(kept.copy(at = sent.at))
        else keep(kept.with(sent.order, sent.folders, sent.at, changed = false))
    }

    fun disconnected() {
        connected = false
    }

    /** What the person made of the list. False: nothing can be changed before the servers are known. */
    fun change(items: List<SpaceRailItem>): Boolean {
        val kept = _state.value
        if (kept.account.isEmpty()) return false
        val next = keepHiddenSpaces(items, kept.order, kept.folders)
        keep(kept.with(spaceRailSlugs(next), next.filterIsInstance<SpaceFolder>(), kept.at, changed = true))
        waiting?.cancel()
        waiting = scope.launch {
            delay(SEND_AFTER_MS)
            // Offline, it goes with the next welcome instead.
            if (!connected) return@launch
            _state.value.let {
                val (cleanOrder, cleanFolders) = stripCustomSlugs(it.order, it.folders)
                if (keepsFolders) send(cleanOrder, cleanFolders) else sendOrder(cleanOrder)
            }
        }
        return true
    }

    fun toggle(id: String) {
        val kept = _state.value
        if (kept.account.isEmpty()) return
        keep(kept.copy(open = if (id in kept.open) kept.open - id else kept.open + id))
    }

    fun clear() {
        waiting?.cancel()
        connected = false
        _state.value = KeptSpaceLayout()
        save(null)
    }

    private companion object {
        const val SEND_AFTER_MS = 500L
    }
}
