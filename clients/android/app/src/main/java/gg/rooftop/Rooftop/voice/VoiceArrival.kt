package gg.rooftop.Rooftop.voice

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.mapLatest
import kotlinx.coroutines.withTimeoutOrNull

/** How long a call asked for has for its next step: the server lets us in, then gives a pass, then the sound is on. */
const val VOICE_STEP_MS = 30_000L

/** How long it has all told, however many steps it went through: a pass may be given again and again. */
const val VOICE_ARRIVAL_MS = 60_000L

/** How long the server that carries the sound has to let us in, each time it is asked. It may take the call and never answer. */
const val MEDIA_CONNECT_MS = 20_000L

/**
 * Waits for the call to be on, or left. False once [VOICE_STEP_MS] went by since the last of its [steps], or
 * [VOICE_ARRIVAL_MS] since it was asked for.
 */
@OptIn(ExperimentalCoroutinesApi::class)
suspend fun arrives(call: Flow<LiveVoiceState>, steps: Flow<Int>): Boolean = withTimeoutOrNull(VOICE_ARRIVAL_MS) {
    steps.mapLatest { withTimeoutOrNull(VOICE_STEP_MS) { call.first { !it.active || !it.connecting } } != null }.first()
} ?: false
