package gg.rooftop.Rooftop.core.net

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network

/** Whether this phone has a network at all, and a word when that changes. Without an answer it counts as having one. */
class NetworkWatch(context: Context, private val onChange: () -> Unit) {
    private val manager = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager

    @Volatile
    var online: Boolean = runCatching { manager == null || manager.activeNetwork != null }.getOrDefault(true)
        private set

    private val callback = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) = told(true)
        override fun onLost(network: Network) = told(runCatching { manager == null || manager.activeNetwork != null }.getOrDefault(false))
    }

    init {
        runCatching { manager?.registerDefaultNetworkCallback(callback) }
    }

    private fun told(now: Boolean) {
        online = now
        onChange()
    }

    fun close() {
        runCatching { manager?.unregisterNetworkCallback(callback) }
    }
}
