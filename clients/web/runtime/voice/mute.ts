import type { Call, Voice } from './types'

/** Muted, deafened, the key held to talk: what we choose, and what a moderator sets. */
export const openMute = (call: Call) => {
  const { peers, settings, changed } = call
  const isDeaf = (): boolean => call.deafened || call.serverDeafened

  const mute: Voice['mute'] = (next) => {
    call.muteDeafenGen += 1
    call.muted = next
    if (next && call.deafened) call.mutedBeforeDeafen = true
    if (next) { call.unmutedSilentMs = 0; call.probe.cancelMicProbe() }
    // Speaking again takes the headphones back on.
    if (!next && call.deafened) {
      call.deafened = false
      call.mutedBeforeDeafen = false
      for (const peer of peers.values()) call.hearing.applyListen(peer)
      for (const who of call.room?.remoteParticipants.values() ?? []) call.hearing.subscribeAs(who)
    }
    if (!next && !isDeaf()) call.hearing.unblock()
    call.sending.applyTransmit()
    if (!next && !isDeaf() && call.on && call.sending.needsMicRecovery()) {
      void call.mics.micBack().catch((error) => console.warn('[voice] unmute micBack', error))
    }
    if (call.on) call.seat.announce()
    changed()
  }

  const deafen: Voice['deafen'] = (next) => {
    call.muteDeafenGen += 1
    const want = call.on && next
    if (want && !call.deafened) {
      call.mutedBeforeDeafen = call.muted
      call.muted = true
    } else if (!want && call.deafened) {
      if (!call.mutedBeforeDeafen && !(call.channel && call.line.silent(call.channel))) call.muted = false
      call.mutedBeforeDeafen = false
    }
    call.deafened = want
    if (call.deafened) { call.unmutedSilentMs = 0; call.probe.cancelMicProbe() }
    for (const peer of peers.values()) call.hearing.applyListen(peer)
    for (const who of call.room?.remoteParticipants.values() ?? []) call.hearing.subscribeAs(who)
    if (!isDeaf()) call.hearing.unblock()
    call.sending.applyTransmit()
    if (!isDeaf() && !call.muted && call.on && call.sending.needsMicRecovery()) {
      void call.mics.micBack().catch((error) => console.warn('[voice] undeafen micBack', error))
    }
    if (call.on) call.seat.announce()
    changed()
  }

  const setServerDeafened: Voice['setServerDeafened'] = (next) => {
    const want = Boolean(next)
    if (call.serverDeafened === want) return
    call.muteDeafenGen += 1
    call.serverDeafened = want
    if (call.serverDeafened) { call.unmutedSilentMs = 0; call.probe.cancelMicProbe() }
    for (const peer of peers.values()) call.hearing.applyListen(peer)
    for (const who of call.room?.remoteParticipants.values() ?? []) call.hearing.subscribeAs(who)
    if (!isDeaf()) call.hearing.unblock()
    call.sending.applyTransmit()
    if (!isDeaf() && !call.muted && call.on && call.sending.needsMicRecovery()) {
      void call.mics.micBack().catch((error) => console.warn('[voice] serverUndeafen micBack', error))
    }
    changed()
  }

  let pttReleaseTimer: ReturnType<typeof setTimeout> | null = null

  const resetHold = (): void => {
    if (pttReleaseTimer) clearTimeout(pttReleaseTimer)
    pttReleaseTimer = null
    call.pttHeld = false
    call.ptmHeld = false
  }

  const ptt: Voice['ptt'] = (held) => {
    // Open mic uses a separate gate. Never restore an old manual mute or apply the talk delay.
    if (settings.mode === 'voice') {
      const silent = !!settings.pushToMute && held
      if (call.ptmHeld === silent) return
      call.ptmHeld = silent
      call.sending.applyTransmit()
      changed()
      return
    }
    if (held) {
      if (pttReleaseTimer) {
        clearTimeout(pttReleaseTimer)
        pttReleaseTimer = null
      }
      if (call.pttHeld) return
      call.pttHeld = true
      call.sending.applyTransmit()
      changed()
      return
    }
    if (!call.pttHeld) return
    const delayMs = Math.max(0, Math.min(2000, Math.round(settings.pttReleaseMs ?? 200)))
    if (delayMs > 0) {
      if (pttReleaseTimer) clearTimeout(pttReleaseTimer)
      pttReleaseTimer = setTimeout(() => {
        pttReleaseTimer = null
        if (!call.pttHeld) return
        call.pttHeld = false
        call.sending.applyTransmit()
        changed()
      }, delayMs)
      return
    }
    call.pttHeld = false
    call.sending.applyTransmit()
    changed()
  }

  return { isDeaf, mute, deafen, setServerDeafened, ptt, resetHold }
}
