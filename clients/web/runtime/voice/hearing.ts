import type { RemoteParticipant, RemoteTrackPublication } from 'livekit-client'
import { needsGainNodeRouting } from './audio'
import { keep, LISTEN_KEY } from './kept'
import type { AudioBoost, Call, Peer, Voice } from './types'

/** What we hear: each voice and each screen at the volume chosen for it, and the browser holding the sound back. */
export const openHearing = (call: Call) => {
  const { peers, devices, ios, settings, listen, canChooseOutput, changed } = call

  /** Where the others' voices play: the chosen output, else the system's. */
  const sinkTo = (element: HTMLMediaElement): void => {
    if (!canChooseOutput) return
    void (element as HTMLMediaElement & { setSinkId(id: string): Promise<void> }).setSinkId(devices.output).catch(() => undefined)
  }

  /** What comes here: voices and faces; a screen and its sound only while it is watched, where a stream is
   *  joined, never pushed. Not watched, a screen is not even sent here (nor decoded, nor heard). */
  const wanted = (publication: RemoteTrackPublication, id: string): boolean => {
    if (!call.kit || id === call.line.me || call.e2eeGatePending || call.e2ee.warningReason === 'e2ee_unavailable') return false
    if (publication.source === call.kit.Track.Source.ScreenShare) return call.watched.has(id)
    if (publication.source === call.kit.Track.Source.ScreenShareAudio) return call.watched.has(id) && !listen[id]?.screenMuted && !call.mute.isDeaf()
    return true
  }

  const subscribeAs = (who: RemoteParticipant): void => {
    for (const publication of who.trackPublications.values()) {
      const want = wanted(publication, who.identity)
      if (publication.isDesired !== want) publication.setSubscribed(want)
    }
  }

  const dropBoost = (boost: AudioBoost | null): void => {
    if (!boost) return
    try { boost.source.disconnect() } catch { /* already disconnected */ }
    try { boost.gain.disconnect() } catch { /* already disconnected */ }
    try { boost.limiter.disconnect() } catch { /* already disconnected */ }
    call.people.drop(boost.out)
  }

  const createBoost = (track: MediaStreamTrack, gainValue: number): AudioBoost | null => {
    try {
      call.meters.prepare()
      if (!call.context) return null
      if (call.context.state === 'suspended') void call.context.resume().catch(() => undefined)
      const source = call.context.createMediaStreamSource(new MediaStream([track]))
      const gain = call.context.createGain()
      gain.gain.value = gainValue
      // Transparent brickwall soft-limiter prevents harsh digital clipping on sudden peaks when boosted up to 200%.
      const limiter = call.context.createDynamicsCompressor()
      limiter.threshold.value = -1.5
      limiter.knee.value = 6
      limiter.ratio.value = 20
      limiter.attack.value = 0.002
      limiter.release.value = 0.08
      const dest = call.context.createMediaStreamDestination()
      source.connect(gain).connect(limiter).connect(dest)
      const out = document.createElement('audio')
      out.autoplay = true
      out.srcObject = dest.stream
      sinkTo(out)
      play(out)
      return { source, gain, limiter, dest, out }
    } catch {
      return null
    }
  }

  // The interpreter may only use a voice the listener can actually hear, never a screen.
  const heardVoice: Voice['heardVoice'] = id => {
    const peer = peers.get(id)
    const track = peer?.voice?.mediaStreamTrack
    if (!call.on || !peer?.audio || !track || track.readyState !== 'live' || !track.enabled ||
      call.mute.isDeaf() || listen[id]?.muted || call.silenced(id) || peer.voice?.isMuted) return null
    const volume = Math.min(1, (listen[id]?.volume ?? 1) * settings.volume)
    return volume > 0 ? { track, volume } : null
  }

  const applyListen = (peer: Peer): void => {
    const mine = listen[peer.id]
    peer.silenced = call.silenced(peer.id)
    if (peer.audio) {
      const want = Math.max(0, Math.min(2, (mine?.volume ?? 1) * settings.volume))
      const muteVoice = !!mine?.muted || peer.silenced || call.mute.isDeaf() || want === 0
      if (needsGainNodeRouting(want, ios) && !muteVoice && peer.voice?.mediaStreamTrack) {
        if (!peer.audioBoost) peer.audioBoost = createBoost(peer.voice.mediaStreamTrack, want)
        if (peer.audioBoost) {
          // Mute the direct element so the Web Audio GainNode path is the sole output (zero double audio).
          peer.audio.muted = true
          peer.audioBoost.gain.gain.value = want
          peer.audioBoost.out.muted = false
          if (call.context?.state === 'suspended') void call.context.resume().catch(() => undefined)
          if (peer.audioBoost.out.paused && peer.audioBoost.out.srcObject) play(peer.audioBoost.out)
        } else {
          peer.audio.volume = Math.max(0, Math.min(1, want))
          peer.audio.muted = false
          if (peer.audio.paused && peer.audio.srcObject) play(peer.audio)
        }
      } else {
        if (peer.audioBoost) {
          peer.audioBoost.out.muted = true
          peer.audioBoost.gain.gain.value = 0
        }
        peer.audio.volume = Math.max(0, Math.min(1, want))
        peer.audio.muted = muteVoice
        if (!muteVoice && peer.audio.paused && peer.audio.srcObject) play(peer.audio)
      }
    }
    // A screen's sound is the watcher's: not watched, or cut, it is neither played nor sent. Only leaving it stops
    // it on its way (the media server sends a disabled sound all the same).
    const heard = call.watched.has(peer.id) && !mine?.screenMuted && !call.mute.isDeaf()
    if (peer.screenAudio) {
      const wantScreen = Math.max(0, Math.min(2, (mine?.screenVolume ?? 1) * settings.volume))
      const muteScreen = !heard || wantScreen === 0
      if (needsGainNodeRouting(wantScreen, ios) && !muteScreen && peer.screenAudioTrack?.mediaStreamTrack) {
        if (!peer.screenBoost) peer.screenBoost = createBoost(peer.screenAudioTrack.mediaStreamTrack, wantScreen)
        if (peer.screenBoost) {
          peer.screenAudio.muted = true
          peer.screenBoost.gain.gain.value = wantScreen
          peer.screenBoost.out.muted = false
          if (call.context?.state === 'suspended') void call.context.resume().catch(() => undefined)
          if (peer.screenBoost.out.paused && peer.screenBoost.out.srcObject) play(peer.screenBoost.out)
        } else {
          peer.screenAudio.muted = false
          peer.screenAudio.volume = Math.max(0, Math.min(1, wantScreen))
          if (peer.screenAudio.paused && peer.screenAudio.srcObject) play(peer.screenAudio)
        }
      } else {
        if (peer.screenBoost) {
          peer.screenBoost.out.muted = true
          peer.screenBoost.gain.gain.value = 0
        }
        peer.screenAudio.muted = muteScreen
        peer.screenAudio.volume = Math.max(0, Math.min(1, wantScreen))
        if (!muteScreen && peer.screenAudio.paused && peer.screenAudio.srcObject) play(peer.screenAudio)
      }
    }
    const who = call.room?.remoteParticipants.get(peer.id)
    if (who) subscribeAs(who)
  }

  /** Start a sound, and notice when the browser refuses: nothing was pressed on this page yet. */
  const play = (element: HTMLMediaElement): void => {
    void element.play().catch((error: { name?: string }) => {
      if (error?.name !== 'NotAllowedError' || call.blocked) return
      call.blocked = true
      changed()
    })
  }

  function unblock(): void {
    void call.context?.resume().catch(() => undefined)
    // Always check paused unmuted remote audio elements (including Web Audio boost outputs),
    // not only when `blocked` was flagged: iOS CallKit / AVAudioSession transitions pause
    // `<audio>` elements silently without emitting an initial `NotAllowedError`.
    const held = [...peers.values()]
      .flatMap((peer) => [peer.audio, peer.screenAudio, peer.audioBoost?.out ?? null, peer.screenBoost?.out ?? null])
      .filter((element): element is HTMLAudioElement => !!element?.srcObject && !element.muted && element.paused)
    if (!held.length) {
      if (call.blocked) {
        call.blocked = false
        changed()
      }
      return
    }
    // Every play() inside the press itself: Safari counts the gesture per call, not per page.
    void Promise.all(held.map((element) => element.play().then(() => true, () => false))).then((played) => {
      const still = played.includes(false)
      if (still === call.blocked) return
      call.blocked = still
      changed()
    })
  }

  function recoverAudio(): void {
    if (!call.on) return
    for (const peer of peers.values()) applyListen(peer)
    if (!call.mute.isDeaf()) unblock()
    call.sending.applyTransmit()
    if (!call.mute.isDeaf() && !call.muted && call.sending.needsMicRecovery()) {
      void call.mics.micBack().catch((error) => console.warn('[voice] recoverAudio micBack', error))
    }
  }

  /** Someone blocked or unblocked, here or on another device, or whose handle just became known: heard or not from now on. */
  function silenceAgain(): void {
    for (const peer of peers.values()) if (!!peer.silenced !== call.silenced(peer.id)) applyListen(peer)
  }

  const setListen: Voice['setListen'] = (id, next) => {
    listen[id] = next
    keep(LISTEN_KEY, listen)
    const peer = peers.get(id)
    if (peer) applyListen(peer)
    changed()
  }

  return { heardVoice, sinkTo, subscribeAs, dropBoost, applyListen, play, unblock, recoverAudio, setListen, silenceAgain }
}
