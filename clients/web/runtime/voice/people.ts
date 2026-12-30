import type { RemoteParticipant, RemoteTrack, RemoteTrackPublication, Room } from 'livekit-client'
import type { Call, Peer } from './types'

const SCREEN_HELD_MS = 5_000

/** The others in the call: what starts to arrive from them, and what stops. */
export const openPeople = (call: Call) => {
  const { peers, livePeers, viewers, changed } = call

  const peerOf = (id: string): Peer => {
    let peer = peers.get(id)
    if (!peer) { peer = { id, audio: null, audioBoost: null, screenAudio: null, screenBoost: null, screenAudioTrack: null, cam: null, screen: null, screenTrack: null, voice: null, level: null, lastVoice: 0, speaking: false }; peers.set(id, peer) }
    return peer
  }

  const drop = (element: HTMLMediaElement | null): void => {
    if (!element) return
    if (element instanceof HTMLVideoElement) call.watching.tileObserver?.unobserve(element)
    element.srcObject = null
    element.remove()
  }

  /** Their screen is about to be asked again: the same video takes it back, so that full screen and picture-in-picture stay. */
  const holdScreen = (id: string): void => { const peer = peers.get(id); if (peer?.screen) peer.screenHeld ??= {} }
  const releaseScreen = (peer: Peer): void => { clearTimeout(peer.screenHeld?.until); delete peer.screenHeld }

  const closePeer = (id: string): void => {
    viewers.delete(id)
    const removedLive = livePeers.delete(id)
    const peer = peers.get(id)
    if (!peer) {
      if (removedLive) changed()
      return
    }
    peers.delete(id)
    releaseScreen(peer)
    call.hearing.dropBoost(peer.audioBoost)
    call.hearing.dropBoost(peer.screenBoost)
    for (const element of [peer.audio, peer.screenAudio, peer.cam, peer.screen]) drop(element)
    changed()
  }

  const syncLivePeers = (current: Room | null): void => {
    livePeers.clear()
    if (!current) { viewers.clear(); return }
    for (const who of current.remoteParticipants.values()) {
      livePeers.set(who.identity, { id: who.identity, name: who.name || who.identity })
    }
    for (const id of [...viewers.keys()]) if (!livePeers.has(id)) viewers.delete(id)
  }

  /** Something of someone's starts to arrive: their voice, their face, their screen or its sound. */
  const arrived = (track: RemoteTrack, publication: RemoteTrackPublication, who: RemoteParticipant): void => {
    if (!call.kit || who.identity === call.line.me) return
    const { Track } = call.kit
    livePeers.set(who.identity, { id: who.identity, name: who.name || who.identity })
    const peer = peerOf(who.identity)
    if (track.kind === Track.Kind.Audio) {
      const element = document.createElement('audio')
      element.muted = true
      element.autoplay = true
      track.attach(element)
      call.hearing.sinkTo(element)
      if (publication.source === Track.Source.ScreenShareAudio) { call.hearing.dropBoost(peer.screenBoost); peer.screenBoost = null; drop(peer.screenAudio); peer.screenAudio = element; peer.screenAudioTrack = track } else { call.hearing.dropBoost(peer.audioBoost); peer.audioBoost = null; drop(peer.audio); peer.audio = element; peer.voice = track; peer.level = null }
      call.hearing.applyListen(peer)
      call.hearing.play(element)
    } else {
      const isScreen = publication.source === Track.Source.ScreenShare
      const held = isScreen && peer.screenHeld ? peer.screen : null
      if (isScreen) releaseScreen(peer)
      const element = held ?? document.createElement('video')
      element.muted = true
      element.defaultMuted = true
      element.volume = 0
      element.playsInline = true
      element.autoplay = true
      track.attach(element)
      call.watching.tileObserver?.observe(element)
      // Its first picture: « connecting » goes away.
      if (isScreen) element.addEventListener('loadeddata', changed, { once: true })
      if (isScreen) { if (!held) drop(peer.screen); peer.screen = element; peer.screenTrack = track; call.watching.askView(publication, call.watching.views.get(who.identity) ?? 'auto', element, call.watching.ranks.get(who.identity), who.identity) } else { drop(peer.cam); peer.cam = element; call.watching.askCam(publication, element) }
      void element.play().catch(() => undefined)
    }
    changed()
  }

  const left = (track: RemoteTrack, publication: RemoteTrackPublication, who: RemoteParticipant): void => {
    if (!call.kit) return
    const { Track } = call.kit
    const peer = peers.get(who.identity)
    if (!peer) return
    // Held, the video stays on the page until the screen comes back into it, or its time is up; come back before the old
    // one leaves, it is the new one's.
    const replaced = publication.source === Track.Source.ScreenShare && peer.screenTrack !== track
    for (const element of track.detach()) if (element !== peer.screen || !(peer.screenHeld || replaced)) drop(element)
    if (publication.source === Track.Source.ScreenShareAudio) { call.hearing.dropBoost(peer.screenBoost); peer.screenBoost = null; peer.screenAudio = null; peer.screenAudioTrack = null }
    else if (publication.source === Track.Source.ScreenShare) {
      const held = peer.screenHeld
      if (!replaced && !held) { peer.screen = null; peer.screenTrack = null }
      // It may never come back: the share ended meanwhile.
      else if (!replaced && held) held.until ??= setTimeout(() => { releaseScreen(peer); drop(peer.screen); peer.screen = null; peer.screenTrack = null; changed() }, SCREEN_HELD_MS)
    }
    else if (publication.source === Track.Source.Camera) peer.cam = null
    // A mic swapped (a setting changed mid-call) can arrive before the old one leaves: only the track still theirs goes.
    else if (peer.voice === track || !peer.voice) { call.hearing.dropBoost(peer.audioBoost); peer.audioBoost = null; peer.audio = null; peer.voice = null; peer.level = null }
    changed()
  }

  /** What is shown under a role: ours, and each of the others' as it arrives. */
  const shown = (role: 'screen' | 'cam', mine: HTMLVideoElement | null): Map<string, HTMLVideoElement> => {
    const out = new Map<string, HTMLVideoElement>()
    if (call.line.me && mine) out.set(call.line.me, mine)
    for (const peer of peers.values()) {
      const video = peer[role]
      if (video) out.set(peer.id, video)
    }
    return out
  }

  return { drop, holdScreen, closePeer, syncLivePeers, arrived, left, shown }
}
