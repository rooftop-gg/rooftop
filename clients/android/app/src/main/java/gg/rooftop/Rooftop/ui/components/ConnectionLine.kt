package gg.rooftop.Rooftop.ui.components

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import gg.rooftop.Rooftop.core.net.SHORT_CUT_MS
import kotlinx.coroutines.delay

/**
 * Whether « Connecting… » is said: at once the first time and without a network, but a server we were on is most likely
 * being updated, which is over in seconds.
 */
@Composable
internal fun connectionIsLost(key: String, connected: Boolean, hasNetwork: Boolean): Boolean {
    var wasHere by remember(key) { mutableStateOf(false) }
    var lasts by remember(key) { mutableStateOf(false) }
    LaunchedEffect(key, connected) {
        lasts = false
        if (connected) {
            wasHere = true
        } else if (wasHere) {
            delay(SHORT_CUT_MS)
            lasts = true
        }
    }
    return !connected && (!hasNetwork || !wasHere || lasts)
}
