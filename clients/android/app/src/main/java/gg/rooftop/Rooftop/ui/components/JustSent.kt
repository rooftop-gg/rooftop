package gg.rooftop.Rooftop.ui.components

import android.util.LruCache

/** Which files of a conversation this phone sent just now: their picture is already drawn, and stays while the server's comes. */
object JustSent {
    private val drawn = LruCache<String, String>(40)

    fun keep(fileId: String, localId: String) { drawn.put(fileId, localId) }

    /** The name of the picture in memory for a file on its way. */
    fun keyOf(localId: String): String = "outgoing:$localId"

    fun keyFor(fileId: String): String? = drawn.get(fileId)?.let(::keyOf)
}
