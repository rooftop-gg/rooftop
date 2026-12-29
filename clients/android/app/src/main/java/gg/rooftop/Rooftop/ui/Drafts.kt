package gg.rooftop.Rooftop.ui

import androidx.compose.runtime.MutableState
import androidx.compose.runtime.mutableStateOf
import gg.rooftop.Rooftop.core.model.MESSAGE_MAX_LEN

/**
 * What is being written in each conversation, by its key.
 * The composer writes straight into the returned [MutableState]; mutations notify [onChange]
 * unless the conversation is currently in edit mode ([beginEditing] / [endEditing]), so
 * editing an existing message never clobbers or persists over the user's unsent draft.
 */
class Drafts(
    private val onChange: ((Map<String, String>) -> Unit)? = null,
) {
    private inner class TrackedState(
        var key: String,
        initial: String,
    ) : MutableState<String> {
        private val backing = mutableStateOf(initial)

        override var value: String
            get() = backing.value
            set(next) {
                if (backing.value == next) return
                backing.value = next
                if (key !in editingKeys) {
                    notifyChanged()
                }
            }

        fun setSilent(next: String) {
            if (backing.value != next) backing.value = next
        }

        override fun component1(): String = value
        override fun component2(): (String) -> Unit = { value = it }
    }

    private val held = LinkedHashMap<String, TrackedState>()
    private val editingKeys = HashSet<String>()
    private val stashedBeforeEdit = HashMap<String, String>()

    fun of(conversation: String): MutableState<String> = held.getOrPut(conversation) {
        TrackedState(conversation, "")
    }

    /** Enters edit mode for [conversation], preserving any unsent draft and suppressing persistence callbacks. */
    fun beginEditing(conversation: String) {
        if (conversation in editingKeys) return
        stashedBeforeEdit[conversation] = held[conversation]?.value.orEmpty()
        editingKeys.add(conversation)
    }

    /**
     * Exits edit mode for [conversation], silently restoring the pre-edit draft (or empty string)
     * without emitting a spurious persistence callback, and returns the restored draft text.
     */
    fun endEditing(conversation: String): String {
        val restored = stashedBeforeEdit.remove(conversation).orEmpty()
        held[conversation]?.setSilent(restored)
        editingKeys.remove(conversation)
        return restored
    }

    /** Hydrates persisted drafts without triggering [onChange]. */
    fun hydrate(saved: Map<String, String>) {
        if (saved.isEmpty()) return
        var count = 0
        for ((k, rawV) in saved) {
            if (count >= MAX_DRAFTS) break
            if (k.isBlank() || rawV.isBlank()) continue
            val clipped = rawV.take(MESSAGE_MAX_LEN)
            val existing = held[k]
            if (existing != null) {
                if (k !in editingKeys && existing.value.isBlank()) {
                    existing.setSilent(clipped)
                } else if (k in editingKeys && stashedBeforeEdit[k].isNullOrBlank()) {
                    stashedBeforeEdit[k] = clipped
                }
            } else {
                held[k] = TrackedState(k, clipped)
            }
            count++
        }
    }

    /** Returns an ordered snapshot of non-blank drafts (using stashed pre-edit drafts while editing). */
    fun snapshot(): Map<String, String> {
        val entries = ArrayList<Pair<String, String>>()
        for ((k, state) in held) {
            if (k.isBlank()) continue
            val raw = if (k in editingKeys) stashedBeforeEdit[k].orEmpty() else state.value
            if (raw.isNotBlank()) {
                entries.add(k to raw.take(MESSAGE_MAX_LEN))
            }
        }
        val kept = if (entries.size > MAX_DRAFTS) entries.takeLast(MAX_DRAFTS) else entries
        return LinkedHashMap<String, String>(kept.size).apply {
            for ((k, v) in kept) put(k, v)
        }
    }

    /** Clears all in-memory drafts and edit stashes without triggering [onChange]. */
    fun clear() {
        held.clear()
        editingKeys.clear()
        stashedBeforeEdit.clear()
    }

    /** The conversation got its real id: its words follow it, after those already waiting there. */
    fun renamed(from: String, to: String) {
        if (from == to) return
        val moving = held.remove(from) ?: return
        val wasEditing = editingKeys.remove(from)
        val stashed = stashedBeforeEdit.remove(from)
        val waiting = held[to]?.value.orEmpty()
        moving.key = to
        if (waiting.isNotBlank()) {
            moving.setSilent(if (moving.value.isBlank()) waiting else "$waiting\n${moving.value}")
        }
        held[to] = moving
        if (wasEditing) {
            editingKeys.add(to)
            stashedBeforeEdit[to] = stashed.orEmpty()
        } else {
            notifyChanged()
        }
    }

    private fun notifyChanged() {
        onChange?.invoke(snapshot())
    }

    companion object {
        const val MAX_DRAFTS = 50
        fun channelKey(slug: String, channelId: String) = "ch:$slug:$channelId"
    }
}
