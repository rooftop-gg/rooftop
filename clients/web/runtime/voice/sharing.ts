import type { Call, Voice } from './types'

/** What getDisplayMedia is asked for the sound: the sound of what is shown (see shareChosen). */
export const SHARE_AUDIO = {
  audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: { ideal: 2 }, sampleRate: { ideal: 48_000 }, restrictOwnAudio: true, suppressLocalAudioPlayback: false },
  systemAudio: 'include',
  windowAudio: 'window',
} as const

/** What was shown, for the count of shares ended by the browser. */
export const endedSurface = (surface: string | undefined): 'window' | 'monitor' | 'browser' | 'unknown' =>
  surface === 'window' || surface === 'monitor' || surface === 'browser' ? surface : 'unknown'

/** Our screen: chosen, swapped for another, stopped. */
export const openSharing = (call: Call) => {
  const { changed, emitError, emitTelemetry } = call

  /** A screen being chosen: a second press does not ask again. */
  let choosing = false

  const cleanShareLabel = (raw: string | undefined): string => {
    const label = (raw ?? '').trim()
    if (!label || /^(?:screen|window):\d+:\d+$/i.test(label) || /^screen$/i.test(label)) return ''
    return label.replace(/^(?:window|screen):[^:]*:/i, '').trim()
  }

  async function share(): Promise<void> {
    if (!call.on || call.display || choosing) return
    choosing = true
    try { await shareChosen(false) } finally { choosing = false }
  }

  /** Pick a different window or screen while already sharing. On Windows, macOS, Linux X11 and browsers, the active
   *  stream keeps running while picking and swaps live via replaceTrack (canceling leaves it untouched). On Linux Wayland,
   *  the singleton PipeWire session must close before xdg-desktop-portal opens a new chooser, so we hold `switching`
   *  steady (no presence drop, viewers stay attached) until the new window arrives or the portal is canceled. */
  async function switchShare(): Promise<boolean> {
    if (!call.on || choosing) return false
    if (!call.display) {
      await share()
      return !!call.display
    }
    choosing = true
    call.switching = true
    changed()
    try {
      if (call.quality.isWayland()) {
        const old = call.display
        call.display = null
        const oldTracks = old.getTracks()
        const local = call.room?.state === 'connected' ? call.room.localParticipant : null
        if (local) await Promise.allSettled(oldTracks.map((t) => local.unpublishTrack(t, false)))
        for (const t of oldTracks) t.stop()
        await new Promise((done) => setTimeout(done, 200))
        let swapped = false
        try {
          if (call.on) swapped = await shareChosen(false)
        } catch {
          swapped = false
        }
        call.switching = false
        if (!swapped) {
          if (call.localVideo) call.localVideo.srcObject = null
          call.localVideo = null
          call.shareLabel = ''
          if (call.on) call.seat.announce()
        }
        changed()
        return swapped
      }
      const swapped = await shareChosen(true)
      call.switching = false
      changed()
      return swapped
    } catch {
      call.switching = false
      changed()
      return false
    } finally {
      choosing = false
    }
  }

  /** Positive video height once the screen gives a real picture; 0 if it ends first, or the call does. On Wayland the system's
   *  chooser opens after getDisplayMedia has answered, so its track is there before anything is chosen. */
  async function pictured(track: MediaStreamTrack): Promise<number> {
    const probe = document.createElement('video')
    probe.muted = true
    probe.srcObject = new MediaStream([track])
    void probe.play().catch(() => undefined)
    try {
      while (call.on && track.readyState === 'live') {
        if (probe.videoWidth > 16 && probe.videoHeight > 16) return probe.videoHeight
        await new Promise((done) => setTimeout(done, 50))
      }
      return 0
    } finally { probe.srcObject = null }
  }

  async function shareChosen(replacing: boolean): Promise<boolean> {
    // The sound follows what is shown, where the browser can give it: a window's own (windowAudio), a whole screen's whole
    // computer (systemAudio), a tab's own; the browser's « share audio » box decides. What the app itself plays (the
    // others' voices) is kept out of it, or they would hear themselves back (restrictOwnAudio).
    const choice = call.quality.screenChoice()
    // Its own size first: asked any size, even as a ceiling, a 1080p screen came out stretched to 1440p. fit() makes it smaller.
    // A window is offered first (a game, not the whole desk), the source can change from the browser's bar, Rooftop's own tab is left out.
    let shown: MediaStream
    try {
      shown = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: { ideal: choice.fps }, displaySurface: 'window' },
        ...SHARE_AUDIO,
        surfaceSwitching: 'include',
        selfBrowserSurface: 'exclude',
      } as DisplayMediaStreamOptions)
    } catch (error) {
      const name = (error as { name?: string })?.name ?? ''
      const msg = error instanceof Error ? error.message : String(error)
      if (!/^(?:NotAllowedError|AbortError)$/.test(name) && !/Permission denied|canceled|cancelled/i.test(msg)) {
        emitError('stream_web', new Error(`getDisplayMedia(${name}): ${msg}`))
      }
      throw error
    }
    const track = shown.getVideoTracks()[0]
    // Nothing goes out before a real picture: a chooser closed with nothing chosen ends the track here, leaving any active share untouched.
    const probedHeight = track && call.on ? await pictured(track) : 0
    if (!track || !call.on || probedHeight <= 0) { for (const item of shown.getTracks()) item.stop(); return false }
    // When the OS loopback did not exclude Rooftop's own output (restrictOwnAudio !== true),
    // enable echoCancellation on the screen audio track so Chromium's APM subtracts our own rendered
    // remote voices and prevents viewers from hearing everyone in double.
    for (const audioTrack of shown.getAudioTracks()) {
      const trackSettings = (audioTrack.getSettings?.() ?? {}) as MediaTrackSettings & { restrictOwnAudio?: boolean }
      if (trackSettings.restrictOwnAudio !== true) {
        await audioTrack.applyConstraints({ echoCancellation: true }).catch(() => undefined)
      }
    }
    call.screenSource = call.quality.sourceHeight(track) || probedHeight
    call.screenSurface = (track.getSettings?.() as { displaySurface?: string }).displaySurface
    track.contentHint = call.quality.screenHint()
    await call.quality.fit(track)
    const previous = replacing ? call.display : null
    call.display = shown
    for (const audioTrack of call.display.getAudioTracks()) audioTrack.enabled = !call.shareAudioMuted
    call.shareLabel = cleanShareLabel(track.label)
    const surface = endedSurface(call.screenSurface)
    // The browser's own « stop sharing », or what was shown was closed: it says neither which, nor whether it went wrong.
    // Counted, never an error. Our own stop does not come through here.
    track.addEventListener('ended', () => {
      if (call.display !== shown) return
      emitTelemetry('stream_track_ended', surface)
      unshare()
    })
    if (!call.localVideo) {
      call.localVideo = document.createElement('video')
      call.localVideo.muted = true
      call.localVideo.defaultMuted = true
      call.localVideo.volume = 0
      call.localVideo.playsInline = true
      call.localVideo.disablePictureInPicture = true
    }
    // Video-only MediaStream for the local preview so captured stream audio can NEVER play back through localVideo.
    call.localVideo.srcObject = new MediaStream([track])
    void call.localVideo.play().catch(() => undefined)
    if (previous) {
      const local = call.room?.state === 'connected' ? call.room.localParticipant : null
      const screenPub = local && call.kit ? [...local.trackPublications.values()].find((p) => p.source === call.kit!.Track.Source.ScreenShare) : undefined
      let replaced = false
      if (screenPub?.track) {
        try { await screenPub.track.replaceTrack(track, true); replaced = true } catch { replaced = false }
      }
      const nextAudio = call.display.getAudioTracks()[0]
      const audioPub = local && call.kit ? [...local.trackPublications.values()].find((p) => p.source === call.kit!.Track.Source.ScreenShareAudio) : undefined
      if (audioPub?.track && nextAudio) {
        try { await audioPub.track.replaceTrack(nextAudio, true) } catch {
          try { await local?.unpublishTrack(audioPub.track, false) } catch { /* already gone */ }
          await call.sending.publish(nextAudio, 'screenSound')
        }
      } else {
        if (audioPub?.track) try { await local?.unpublishTrack(audioPub.track, false) } catch { /* already gone */ }
        if (nextAudio) await call.sending.publish(nextAudio, 'screenSound')
      }
      if (!replaced) {
        if (screenPub?.track) try { await local?.unpublishTrack(screenPub.track, false) } catch { /* already gone */ }
        await call.sending.publish(track, 'screen')
      } else {
        await call.quality.restyle()
      }
      for (const oldTrack of previous.getTracks()) oldTrack.stop()
    } else {
      await call.sending.publish(track, 'screen')
      await call.sending.publish(call.display.getAudioTracks()[0], 'screenSound')
    }
    call.seat.announce()
    changed()
    return true
  }

  function unshare(tell = true): void {
    if (!call.display && !call.switching) return
    call.switching = false
    call.sentLayers = []
    call.sentWith = null
    call.screenSource = 0
    call.shareLabel = ''
    call.health.resetTxFreezeHealth()
    if (call.display) {
      call.sending.unpublish(call.display)
      for (const track of call.display.getTracks()) track.stop()
      call.display = null
    }
    if (call.localVideo) call.localVideo.srcObject = null
    call.localVideo = null
    call.shareAudioMuted = false
    if (tell && call.on) call.seat.announce()
    changed()
  }

  const setShareAudioMuted: Voice['setShareAudioMuted'] = (next) => {
    call.shareAudioMuted = next
    for (const audioTrack of call.display?.getAudioTracks() ?? []) audioTrack.enabled = !next
    changed()
  }

  return { share, switchShare, unshare, setShareAudioMuted }
}
