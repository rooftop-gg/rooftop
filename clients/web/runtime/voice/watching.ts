import type { RemoteTrackPublication } from 'livekit-client'
import type { Call, ScreenView, Voice } from './types'

/** The whole picture is asked as a size larger than any screen sends, past what the tile would take; the lighter two as a ceiling. */
const SOURCE_VIEW = { width: 3840, height: 2160 }

/** The screens and faces on view: who is watched, at what size each is asked, and said to the call. */
export const openWatching = (call: Call) => {
  const { peers, viewers, changed } = call

  /** Who one watches, said to the call as the desktop app says it (topic `watch`, `{ watching: [ids] }`), one's own screen left out. */
  const tellWatching = (): void => {
    if (!call.room || call.room.state !== 'connected') return
    const watching = [...call.watched].filter((id) => id !== call.line.me)
    void call.room.localParticipant.publishData(new TextEncoder().encode(JSON.stringify({ watching })), { reliable: true, topic: 'watch' }).catch(() => undefined)
  }

  const watchesOthers = (): boolean => [...call.watched].some((id) => id !== call.line.me)

  /** The views asked of others' screens, by member: kept for the call, asked again each time their screen arrives or resizes. */
  const views = new Map<string, ScreenView>()
  /** Where the held layer sits among those sent: the media server knows them as LOW, MEDIUM, HIGH from the smallest up. */
  const ranks = new Map<string, { rank: number; top: boolean }>()

  const askView = (publication: RemoteTrackPublication | undefined, view: ScreenView, video?: HTMLVideoElement | null, held?: { rank: number; top: boolean }, peerId?: string): void => {
    if (!publication || !call.kit) return
    const keptOut = Boolean(peerId && call.keptScreens.has(peerId))
    if (document.hidden && !call.recording.isRecordingVideo() && !keptOut) {
      publication.setEnabled(false)
      return
    }
    publication.setEnabled(true)
    if (view !== 'auto' && (!held || held.top)) {
      publication.setVideoDimensions(SOURCE_VIEW)
      publication.setVideoQuality(call.kit.VideoQuality.HIGH)
    } else if (view !== 'auto' && held) {
      publication.setVideoQuality(held.rank === 0 ? call.kit.VideoQuality.LOW : call.kit.VideoQuality.MEDIUM)
    } else if (keptOut) {
      publication.setVideoQuality(call.kit.VideoQuality.HIGH)
    } else if (video && video.isConnected && video.clientWidth > 0) {
      const dpr = Math.min(2, typeof devicePixelRatio === 'number' ? devicePixelRatio : 1)
      const physW = video.clientWidth * dpr
      if (physW <= 420 && video.clientWidth < 400) publication.setVideoQuality(call.kit.VideoQuality.LOW)
      else if (physW <= 800 && video.clientWidth < 640) publication.setVideoQuality(call.kit.VideoQuality.MEDIUM)
      else publication.setVideoQuality(call.kit.VideoQuality.HIGH)
    } else {
      publication.setVideoQuality(call.kit.VideoQuality.HIGH)
    }
  }

  const askCam = (publication: RemoteTrackPublication | undefined, video?: HTMLVideoElement | null): void => {
    if (!publication || !call.kit) return
    if (document.hidden && !call.recording.isRecordingVideo()) {
      publication.setEnabled(false)
      return
    }
    publication.setEnabled(true)
    // Always request crisp HIGH (720p/1080p) by default on mount and on every normal/large tile;
    // only step down to MEDIUM (480p) on tiny compact thumbnails so cameras never look pixelated.
    if (video && video.isConnected && video.clientWidth > 0) {
      const dpr = Math.min(2, typeof devicePixelRatio === 'number' ? devicePixelRatio : 1)
      const physW = video.clientWidth * dpr
      if (physW < 240) publication.setVideoQuality(call.kit.VideoQuality.MEDIUM)
      else publication.setVideoQuality(call.kit.VideoQuality.HIGH)
    } else {
      publication.setVideoQuality(call.kit.VideoQuality.HIGH)
    }
  }

  const screenOf = (id: string): RemoteTrackPublication | undefined => [...call.room?.remoteParticipants.get(id)?.trackPublications.values() ?? []].find((one) => one.source === call.kit?.Track.Source.ScreenShare)

  const camOf = (id: string): RemoteTrackPublication | undefined => [...call.room?.remoteParticipants.get(id)?.trackPublications.values() ?? []].find((one) => one.source === call.kit?.Track.Source.Camera)

  const screenSoundOf = (id: string): RemoteTrackPublication | undefined => call.kit ? call.room?.remoteParticipants.get(id)?.getTrackPublication(call.kit.Track.Source.ScreenShareAudio) : undefined

  const syncAllRemoteVideo = (): void => {
    if (!call.room || !call.kit) return
    for (const [id, peer] of peers) {
      if (peer.screen && call.watched.has(id)) askView(screenOf(id), views.get(id) ?? 'auto', peer.screen, ranks.get(id), id)
      if (peer.cam) askCam(camOf(id), peer.cam)
    }
  }

  let tileResizeTimer: ReturnType<typeof setTimeout> | null = null
  const tileObserver = typeof ResizeObserver !== 'undefined'
    ? new ResizeObserver(() => {
      if (tileResizeTimer) clearTimeout(tileResizeTimer)
      tileResizeTimer = setTimeout(() => { tileResizeTimer = null; syncAllRemoteVideo() }, 120)
    })
    : null

  const watch: Voice['watch'] = (ids) => {
    if (ids.length === call.watched.size && ids.every((id) => call.watched.has(id))) return
    call.watched = new Set(ids)
    if (call.localVideo && call.line.me) {
      if (call.watched.has(call.line.me)) void call.localVideo.play().catch(() => undefined)
      else call.localVideo.pause()
    }
    for (const peer of peers.values()) call.hearing.applyListen(peer)
    for (const who of call.room?.remoteParticipants.values() ?? []) call.hearing.subscribeAs(who)
    tellWatching()
  }

  const setKeepScreenVisible: Voice['setKeepScreenVisible'] = (ids) => {
    if (ids.length === call.keptScreens.size && ids.every((id) => call.keptScreens.has(id))) return
    call.keptScreens = new Set(ids)
    syncAllRemoteVideo()
  }

  const screenStream: Voice['screenStream'] = (id) => {
    if (id === call.line.me) {
      const tracks = call.display?.getVideoTracks().filter((t) => t.readyState === 'live') ?? []
      return tracks.length ? new MediaStream(tracks) : null
    }
    const video = peers.get(id)?.screen
    if (!video) return null
    const src = video.srcObject
    if (src instanceof MediaStream) {
      const tracks = src.getVideoTracks().filter((t) => t.readyState === 'live')
      return tracks.length ? new MediaStream(tracks) : null
    }
    return null
  }

  const viewersOf: Voice['viewersOf'] = (id) => {
    const out = [...viewers].filter(([, ids]) => ids.includes(id)).map(([who]) => who)
    if (call.line.me && id !== call.line.me && call.watched.has(id)) out.unshift(call.line.me)
    return out
  }

  const setScreenView: Voice['setScreenView'] = (id, view, layers = []) => {
    views.set(id, view)
    const rank = layers.findIndex((layer) => layer.height === view)
    if (rank >= 0) ranks.set(id, { rank, top: rank === layers.length - 1 })
    else ranks.delete(id)
    askView(screenOf(id), view, peers.get(id)?.screen, ranks.get(id), id)
    changed()
  }

  return {
    tellWatching, watchesOthers, views, ranks, askView, askCam, screenOf, screenSoundOf, syncAllRemoteVideo, tileObserver, watch, setKeepScreenVisible,
    screenStream, viewersOf, setScreenView,
  }
}
