import { hasLiveAudioTrack } from '../call-mode'
import { safeResumeAudioContext } from './audio'
import { classifyMicLabel, cleanMicLabel } from './mic-names'
import type { Call, OpenedMic } from './types'

/** A lost microphone is taken again this many times in this long: a system that refuses it is not fought for ever. */
const RECOVER_AT_MOST = 2
const RECOVER_WINDOW_MS = 15_000
/** An opening with no answer in this long gives way to another one: some Bluetooth headsets take close to ten seconds. */
const OPEN_MS = 20_000
/** Longer when the browser may be asking the person. */
const ASK_MS = 60_000

export interface MicLostFacts {
  /** The error of the last opening, or `ended` when it opened and was lost once more. */
  why: string
  tries: number; afterMs: number
  /** Microphones still listed. */
  mics: number
  allowed: string; hidden: boolean
}

/**
 * A microphone lost in a call and not taken again, said without its name. Null when nothing is wrong: the last one was
 * unplugged, or the person took the permission back or was asked and has not answered.
 */
export const micLostWords = (f: MicLostFacts): string | null =>
  !f.mics || f.allowed === 'denied' || (f.allowed === 'prompt' && f.why === 'TimeoutError') || /^(?:NotAllowed|PermissionDenied|Security)Error$/.test(f.why)
    ? null
    : `mic_track_ended: not taken again more: why=${f.why.replace(/Error$/, '')} tries=${f.tries} after=${f.afterMs}ms mics=${f.mics} allowed=${f.allowed} hidden=${f.hidden ? 'yes' : 'no'}`

/** The microphone under the call: opened again, swapped for another, followed when the system's changes. */
export const openMics = (call: Call) => {
  const { devices, phone, changed, emitTelemetry, emitError, reportDeviceOpenError } = call

  /** The microphone in use still gives sound. Under the AI suppression the track we send never ends: the capture behind it is asked. */
  const micAlive = (): boolean => !!call.mic && hasLiveAudioTrack(call.mic.getAudioTracks()) && !call.micWasTaken?.()

  /** Without a microphone, and shown muted, until one is plugged in or a press on the mic opens one again. */
  const loseMic = (): void => {
    call.sending.unpublish(call.mic)
    call.stopMic?.()
    call.stopMic = null
    call.mic = null
    call.micWasTaken = null
    call.micLostForeground = true
    call.seat.announce()
    changed()
  }

  /** A dead microphone that does not open again. */
  const dropDeadMic = (): void => {
    // Hidden, the others already see us muted, and coming back opens it again.
    if (!call.mic || micAlive() || document.hidden) return
    loseMic()
  }

  /** Not every browser answers for the microphone. */
  const micAllowed = async (): Promise<string> =>
    await navigator.permissions?.query({ name: 'microphone' as PermissionName }).then((one) => one.state, () => 'unknown') ?? 'unknown'

  let lostAt = 0
  /** The call whose lost microphone was reported: once, however many times it is tried again. */
  let reportedIn = -1
  const reportLost = async (why: string): Promise<void> => {
    if (reportedIn === call.callGen) return
    reportedIn = call.callGen
    const tries = call.fgMicRecoverAttempts
    const afterMs = Date.now() - lostAt
    const hidden = document.hidden
    const mics = (await navigator.mediaDevices.enumerateDevices().catch(() => [])).filter((d) => d.kind === 'audioinput').length
    const words = micLostWords({ why, tries, afterMs, mics, allowed: await micAllowed(), hidden })
    if (words) emitError('voice_web', new Error(words))
  }

  /** The call taking its microphone again, once at a time, and which try: an older one no longer counts. */
  let recoveringCall = -1
  let recoverRun = 0

  const awaited = (): boolean => document.hidden && phone

  const takeAgain = (delayMs: number): void => {
    const gen = recoveringCall = call.callGen
    const run = ++recoverRun
    const mine = (): boolean => gen === call.callGen && run === recoverRun
    let openedAt = 0
    // Looked at again whatever came of it: the new one may be lost already.
    const done = (why?: string): void => {
      if (!mine()) return
      recoverRun += 1
      recoveringCall = -1
      // Waiting for a refusal does not use up the window: slow ones would start the tries afresh, for ever.
      if (why) call.fgMicRecoverWindowAt += Date.now() - openedAt
      recoverMic(why)
    }
    setTimeout(() => {
      if (!mine()) return
      if (!call.mic || micAlive() || call.mute.isDeaf() || awaited()) { done(); return }
      openedAt = Date.now()
      const opening = swapMic()
      const swap = call.micSwapGen
      const settled = (why?: string): void => {
        clearTimeout(limit)
        // It gave way to another opening (a choice, a setting): not a failed try.
        if (mine() && swap !== call.micSwapGen) call.fgMicRecoverAttempts -= 1
        done(why)
      }
      const tooLong = async (waitedMs: number): Promise<void> => {
        const allowed = await micAllowed()
        if (!mine()) return
        if (allowed !== 'granted' && waitedMs < ASK_MS) { limit = setTimeout(() => void tooLong(waitedMs + OPEN_MS), OPEN_MS); return }
        if (swap !== call.micSwapGen) { settled(); return }
        // Answered after all, swapMic closes it.
        call.micSwapGen += 1
        done('TimeoutError')
      }
      let limit = setTimeout(() => void tooLong(OPEN_MS), OPEN_MS)
      opening.then(() => settled(), (error: unknown) => settled((error as { name?: string })?.name))
    }, delayMs)
  }

  /** The microphone in use was lost: taken again by itself, or given up, said and shown. Nothing to do while it is alive. */
  const recoverMic = (why = 'ended', atOnce = false): void => {
    if (!call.on || !call.mic || micAlive()) return
    if (document.hidden) micWatch()
    // A phone gives the microphone back only to the page in front: coming back opens it again (micWatch). On a
    // computer the page is often behind a game: it is taken again at once.
    if (awaited() || recoveringCall === call.callGen) return
    if (call.mute.isDeaf()) { dropDeadMic(); return }
    const now = Date.now()
    if (now - call.fgMicRecoverWindowAt > RECOVER_WINDOW_MS) {
      call.fgMicRecoverWindowAt = lostAt = now
      call.fgMicRecoverAttempts = 0
    }
    if (call.fgMicRecoverAttempts >= RECOVER_AT_MOST) { void reportLost(why); dropDeadMic(); return }
    call.fgMicRecoverAttempts += 1
    takeAgain(atOnce ? 0 : call.fgMicRecoverAttempts === 1 ? 250 : 1000)
  }

  const recordOpenedMic = (opened: OpenedMic, reportOpen: boolean): void => {
    call.micLostForeground = false
    // The others saw us muted while it was lost.
    if (call.micTaken) { call.micTaken = false; call.seat.announce() }
    call.micLabel = opened.label
    call.activeMicDeviceId = opened.deviceId
    call.activeMicGroupId = opened.groupId
    call.activeMicLabel = cleanMicLabel(opened.label)
    call.probe.resetMicProbeState(false)
    if (reportOpen) {
      const cat = classifyMicLabel(opened.label)
      const ev = opened.how === 'saved'
        ? 'mic_open_saved'
        : opened.how === 'rebound'
          ? 'mic_rebound_label'
          : opened.how === 'comms'
            ? 'mic_open_comms'
            : 'mic_open_default'
      emitTelemetry(ev, cat)
    }
    // Lost while it was being opened: the call did not have it yet, and nobody heard it end.
    if (opened.taken()) setTimeout(() => recoverMic())
    else reportedIn = -1
  }

  /** The voice given in a moderated room: the microphone sent again (the media server took it back), or opened and sent
   * for whoever came in listening; nobody leaves the room. `asked`: it was pressed for, so it also unmutes. */
  const micBack = async (asked = true): Promise<boolean> => {
    if (!call.on) return false
    const snapJoinGen = call.joinGen
    const snapMuteGen = call.muteDeafenGen
    if (call.micOpening && call.micOpenPromise) {
      await call.micOpenPromise.catch(() => undefined)
      if (!call.on || snapJoinGen !== call.joinGen) return false
    }
    if (call.micBackPromise) return call.micBackPromise
    const run = (async (): Promise<boolean> => {
      if (call.mic && micAlive()) {
        // Live mic already open (e.g. moderator lifted room mute): republish without overriding
        // the user's own mute/deafen state.
        await call.sending.publish(call.mic.getAudioTracks()[0], 'mic')
        changed()
        return true
      }
      if (call.mic) {
        // Drop a dead foreground-interrupted track and mark recovery needed before awaiting openMic()
        // so a failed openMic() never loses the recovery hooks.
        call.sending.unpublish(call.mic)
        call.stopMic?.()
        call.stopMic = null
        call.mic = null
        call.micWasTaken = null
        call.micLostForeground = true
      }
      const backChoiceGen = call.micChoiceGen
      let next: OpenedMic
      try {
        next = await call.capture.openMic()
        call.micError = ''
      } catch (error) {
        if (!call.on || snapJoinGen !== call.joinGen) return false
        const name = (error as { name?: string })?.name ?? ''
        const msg = error instanceof Error ? error.message : String(error)
        call.micError = /NotAllowed|Permission|Security/i.test(`${name} ${msg}`) ? 'denied' : 'missing'
        emitTelemetry('mic_open_failed', call.micError)
        reportDeviceOpenError('mic', error)
        changed()
        throw error
      }
      const track = next.stream.getAudioTracks()[0]
      if (!track || !call.on || call.mic || snapJoinGen !== call.joinGen) { next.stop(); return false }
      call.check.stopTest()
      call.mic = next.stream
      call.stopMic = next.stop
      call.micWasTaken = next.taken
      recordOpenedMic(next, true)
      void defaultInput().then((d) => { if (snapJoinGen === call.joinGen) call.lastDefault = d }).catch(() => undefined)
      // Respect any mute, deafen, or CallKit hold that arrived while awaiting openMic().
      const unchanged = call.muteDeafenGen === snapMuteGen && !call.mute.isDeaf()
      if (unchanged && asked) {
        call.muted = false
        call.hearing.unblock()
      }
      call.sending.applyTransmit()
      call.meters.meterMic()
      await call.sending.publish(track, 'mic')
      call.seat.announce()
      if (backChoiceGen !== call.micChoiceGen || (call.noiseTrouble && next.usedAi)) void swapMic()
      changed()
      return unchanged
    })()
    call.micBackPromise = run
    try { return await run } finally { if (call.micBackPromise === run) call.micBackPromise = null }
  }

  /** Put a new mic under the call: the room forgets the old one and is told the new. */
  const swapMic = async (): Promise<void> => {
    if (!call.mic) {
      // The settings' test hears what a call would send: opened again with what just changed.
      if (call.test) { call.check.stopTest(); await call.check.checkMic(true) }
      return
    }
    const gen = ++call.micSwapGen
    call.probe.cancelMicProbe()
    const next = await call.capture.openMic()
    const track = next.stream.getAudioTracks()[0]
    if (gen !== call.micSwapGen || !track || !call.on || !call.mic) { next.stop(); return }
    call.sending.unpublish(call.mic)
    call.stopMic?.()
    call.mic = next.stream
    call.stopMic = next.stop
    call.micWasTaken = next.taken
    recordOpenedMic(next, false)
    call.sending.applyTransmit()
    call.meters.meterMic()
    await call.sending.publish(track, 'mic')
    changed()
  }

  // A page behind another app loses its microphone on iOS, for good. The call goes on, heard, and the others see it muted
  // meanwhile; on coming back it is opened again, with nothing to press. Also pauses/resumes remote video streams when
  // minimized (unless recording video) so background gaming wastes zero SFU bandwidth or GPU decode.
  const micWatch = (): void => {
    call.watching.syncAllRemoteVideo()
    if (!call.on || !call.mic || !call.micWasTaken?.()) return
    if (document.hidden) {
      if (!call.micTaken) { call.micTaken = true; call.seat.announce() }
      return
    }
    void safeResumeAudioContext(call.context)
    void swapMic().catch((error) => { console.warn('[voice] the microphone again', error); dropDeadMic() })
  }

  document.addEventListener('visibilitychange', micWatch)

  /** What the default input is right now, to notice it change. */
  const defaultInput = async (): Promise<string> => {
    const all = await navigator.mediaDevices.enumerateDevices()
    const input = all.find((d) => d.kind === 'audioinput' && d.deviceId === 'default') ?? all.find((d) => d.kind === 'audioinput')
    return `${input?.groupId ?? ''}|${input?.label ?? ''}`
  }

  // A headset plugged in or taken off: a capture keeps the device it opened, so the call follows
  // the system's default by opening it again, unless a mic was chosen and is still there.
  const onDeviceChange = async (): Promise<void> => {
    // On a computer, the last one unplugged may leave a capture that seems alive and gives silence (Linux): the list
    // says it. Plugged in again it comes back by itself, muted if one was. A phone has its own ways (micWatch, its calls).
    if (!phone && call.on && (call.mic || call.micLostForeground)) {
      const gen = call.callGen
      const some = (await navigator.mediaDevices.enumerateDevices()).some((d) => d.kind === 'audioinput')
      if (!call.on || gen !== call.callGen) return
      if (!some) { if (call.mic) loseMic(); return }
      if (!call.mic && !call.mute.isDeaf()) { await micBack(false).catch((error) => console.warn('[voice] plugged in again', error)); return }
    }
    if (!call.mic) return
    const now = await defaultInput()
    if (!micAlive()) {
      if (now === call.lastDefault) { recoverMic(); return }
      // Another microphone to try: at once and afresh, instead of what is being opened, which may be the old one.
      call.lastDefault = now
      call.fgMicRecoverWindowAt = 0
      call.micSwapGen += 1
      recoveringCall = -1
      recoverMic('ended', true)
      return
    }
    const chosenGone = !!devices.input && !(await navigator.mediaDevices.enumerateDevices()).some((d) => d.deviceId === devices.input)
    if ((devices.input && !chosenGone) || now === call.lastDefault) return
    call.lastDefault = now
    await swapMic().catch((error) => console.warn('[voice] device', error))
  }

  navigator.mediaDevices?.addEventListener?.('devicechange', () => void onDeviceChange().catch((error) => console.warn('[voice] devices', error)))

  return { micAlive, recoverMic, recordOpenedMic, micBack, swapMic, micWatch, defaultInput }
}
