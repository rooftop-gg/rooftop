import { findRadioPreset, type Channel, type RadioState } from '../../shared/protocol'
import { isIosDevice } from './runtime/voice/audio'

export type RadioPlayStatus = 'idle' | 'connecting' | 'playing' | 'paused' | 'autoplay_blocked' | 'error'

export interface RadioSnapshot {
  roomId: string | null
  roomName: string
  radio: RadioState | null
  volume: number
  muted: boolean
  deafened: boolean
  status: RadioPlayStatus
  /** Room IDs the user explicitly muted/disconnected locally so auto-tune stays off even across station switches until they opt back in. */
}

const VOL_STORAGE_KEY = 'rooftop.radio.vol'
const DEFAULT_VOL = 0.35

function loadSavedVolume(): number {
  try {
    const raw = localStorage.getItem(VOL_STORAGE_KEY)
    if (raw !== null) {
      const n = Number(raw)
      if (Number.isFinite(n) && n >= 0 && n <= 1) return n
    }
  } catch { /* ignore storage restrictions */ }
  return DEFAULT_VOL
}

function saveVolume(v: number): void {
  try {
    localStorage.setItem(VOL_STORAGE_KEY, String(Math.round(v * 100) / 100))
  } catch { /* ignore */ }
}

/**
 * Persistent Web background Radio engine using a single app-scoped `HTMLAudioElement`.
 * Keeps direct HTTPS Icecast/MP3/AAC/Ogg streams playing cleanly across Home, Messages,
 * Settings, and minimized windows while respecting Deafen, voice-room switches, and host stops.
 */
export function createRadioEngine(onChange: () => void): {
  snapshot: () => RadioSnapshot
  tune: (roomId: string, roomName: string, radio: RadioState, explicitUserGesture?: boolean) => void
  syncRooms: (rooms: readonly Channel[], activeVoiceChannelId: string | null, deafened: boolean) => void
  setVolume: (vol: number) => void
  toggleMute: () => void
  retryPlay: () => void
  disconnectLocal: () => void
  stopRoom: (roomId: string) => void
  stopAll: () => void
} {
  const audio = new Audio()
  audio.preload = 'none'

  let activeRoomId: string | null = null
  let activeRoomName = ''
  let activeRadio: RadioState | null = null
  let currentSrc = ''
  let volume = loadSavedVolume()
  let muted = false
  let deafened = false
  let status: RadioPlayStatus = 'idle'
  const optedOutRooms = new Set<string>()
  let optimisticUrl: string | null = null
  let optimisticUntil = 0
  let lastVoiceChannelId: string | null = null
  let retryCount = 0
  let retryTimer: ReturnType<typeof setTimeout> | null = null

  // On iOS, HTMLAudioElement.volume is read-only (1.0). Route through a Web Audio GainNode
  // when CORS permits, with graceful fallback to direct playback if a stream lacks CORS headers.
  const isIos = isIosDevice()
  let iosCtx: AudioContext | null = null
  let iosGain: GainNode | null = null
  let iosWebAudioFailed = false

  const ensureIosGain = (): void => {
    if (!isIos || iosWebAudioFailed || iosGain) return
    try {
      const Ctor = (globalThis as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext }).AudioContext
        ?? (globalThis as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
      if (!Ctor) { iosWebAudioFailed = true; return }
      const ctx = new Ctor()
      const src = ctx.createMediaElementSource(audio)
      const gain = ctx.createGain()
      src.connect(gain)
      gain.connect(ctx.destination)
      iosCtx = ctx
      iosGain = gain
    } catch {
      iosWebAudioFailed = true
    }
  }

  const applyGain = (): void => {
    const scaled = Math.max(0, Math.min(1, Math.pow(volume, 1.5)))
    const silent = deafened || muted || scaled === 0
    if (isIos && !iosWebAudioFailed) {
      if (scaled > 0 && scaled < 1 && currentSrc) ensureIosGain()
      if (iosGain) {
        iosGain.gain.value = silent ? 0 : scaled
        if (iosCtx?.state === 'suspended' && !silent) void iosCtx.resume().catch(() => undefined)
      }
    }
    audio.volume = scaled
    audio.muted = silent
  }
  applyGain()

  const clearRetry = (): void => {
    if (retryTimer) {
      clearTimeout(retryTimer)
      retryTimer = null
    }
  }

  const releaseAudio = (): void => {
    clearRetry()
    try {
      audio.pause()
      audio.removeAttribute('src')
      audio.load()
    } catch { /* ignore */ }
    currentSrc = ''
  }

  const startPlayback = (url: string): void => {
    clearRetry()
    if (!activeRadio || muted) {
      status = activeRadio ? 'paused' : 'idle'
      onChange()
      return
    }
    if (currentSrc !== url) {
      currentSrc = url
      if (isIos && !iosWebAudioFailed) {
        audio.crossOrigin = 'anonymous'
      } else if (audio.crossOrigin) {
        audio.crossOrigin = null
        audio.removeAttribute('crossorigin')
      }
      audio.src = url
    }
    applyGain()
    status = 'connecting'
    onChange()
    const playPromise = audio.play()
    if (playPromise && typeof playPromise.catch === 'function') {
      playPromise.catch((err: unknown) => {
        if (currentSrc !== url || !activeRadio || muted) return
        const name = (err as { name?: string } | null)?.name ?? ''
        if (name === 'NotAllowedError') {
          status = 'autoplay_blocked'
          onChange()
        } else if (name !== 'AbortError') {
          status = 'error'
          onChange()
        }
      })
    }
  }

  audio.addEventListener('playing', () => {
    if (!activeRadio || muted) return
    if (isIos && !iosWebAudioFailed) {
      ensureIosGain()
      applyGain()
    }
    retryCount = 0
    if (status !== 'playing') {
      status = 'playing'
      onChange()
    }
  })

  audio.addEventListener('waiting', () => {
    if (!activeRadio || muted || status === 'autoplay_blocked') return
    if (status !== 'connecting') {
      status = 'connecting'
      onChange()
    }
  })

  audio.addEventListener('error', () => {
    if (!activeRadio || muted || !currentSrc) return
    // If an Icecast server rejects anonymous CORS on iOS, immediately fall back to direct playback.
    if (isIos && !iosWebAudioFailed && audio.crossOrigin === 'anonymous' && !iosGain) {
      iosWebAudioFailed = true
      audio.crossOrigin = null
      audio.removeAttribute('crossorigin')
      const url = activeRadio.url
      currentSrc = ''
      startPlayback(url)
      return
    }
    if (retryCount < 3) {
      retryCount += 1
      const url = activeRadio.url
      const delay = 1500 * retryCount
      status = 'connecting'
      onChange()
      clearRetry()
      retryTimer = setTimeout(() => {
        if (activeRadio && activeRadio.url === url && !muted) {
          currentSrc = ''
          startPlayback(url)
        }
      }, delay)
    } else {
      status = 'error'
      onChange()
    }
  })

  const stopInternal = (recordOptOut: boolean): void => {
    if (recordOptOut && activeRoomId) {
      optedOutRooms.add(activeRoomId)
    }
    releaseAudio()
    activeRoomId = null
    activeRoomName = ''
    activeRadio = null
    muted = false
    optimisticUrl = null
    optimisticUntil = 0
    retryCount = 0
    status = 'idle'
    onChange()
  }

  return {
    snapshot: () => ({
      roomId: activeRoomId,
      roomName: activeRoomName,
      radio: activeRadio,
      volume,
      muted,
      deafened,
      status,
    }),

    tune(roomId, roomName, radio, explicitUserGesture = false) {
      if (explicitUserGesture) {
        optedOutRooms.delete(roomId)
        muted = false
        optimisticUrl = radio.url
        optimisticUntil = Date.now() + 3000
      } else if (optedOutRooms.has(roomId)) {
        return
      }
      const urlChanged = !activeRadio || activeRadio.url !== radio.url
      const roomChanged = activeRoomId !== roomId || activeRoomName !== roomName
      activeRoomId = roomId
      activeRoomName = roomName
      activeRadio = radio
      if (urlChanged || explicitUserGesture || status === 'idle' || status === 'error' || status === 'autoplay_blocked') {
        retryCount = 0
        startPlayback(radio.url)
      } else if (roomChanged) {
        onChange()
      }
    },

    syncRooms(rooms, activeVoiceChannelId, isDeafened) {
      if (deafened !== isDeafened) {
        deafened = isDeafened
        applyGain()
      }
      const prevVoice = lastVoiceChannelId
      const voiceChanged = activeVoiceChannelId !== prevVoice
      lastVoiceChannelId = activeVoiceChannelId

      // If currently tuned to a room's radio, reconcile against live room state & voice channel transitions
      if (activeRoomId) {
        const currentRoom = rooms.find((r) => r.id === activeRoomId)
        if (!currentRoom) {
          stopInternal(false)
          return
        }
        const liveRadio = currentRoom.radio ?? null
        // Hold optimistic start/switch briefly until the server echoes the exact target URL
        // (prevents killing playback OR bouncing back to the previous station before server echo arrives).
        if (optimisticUrl && Date.now() < optimisticUntil) {
          if (liveRadio && liveRadio.url === optimisticUrl) {
            optimisticUrl = null
            optimisticUntil = 0
          } else {
            return
          }
        } else {
          optimisticUrl = null
          optimisticUntil = 0
        }
        if (!liveRadio) {
          stopInternal(false)
          return
        }
        // Only react to voice-channel transitions (not steady-state repaints!), so listening to Room B while
        // talking in Room A keeps playing cleanly until you actually switch voice channels. Leaving the radio's own
        // voice room (disconnecting from voice or switching away) stops playback cleanly. Never auto-tune another
        // room's radio without an explicit user click on "Listen".
        if (voiceChanged && activeVoiceChannelId !== activeRoomId) {
          if (prevVoice && activeRoomId === prevVoice) {
            stopInternal(false)
            return
          }
        }
        // Keep metadata & station URL synced if someone else switched station
        const changedUrl = !activeRadio || activeRadio.url !== liveRadio.url
        const changedMeta = activeRoomName !== currentRoom.name
          || activeRadio?.title !== liveRadio.title
          || activeRadio?.genre !== liveRadio.genre
          || activeRadio?.hostOnly !== liveRadio.hostOnly
        if (changedUrl) {
          // Only auto-follow curated presets; switching to a custom third-party URL requires an explicit click on "Listen"
          if (!findRadioPreset(liveRadio.url)) {
            stopInternal(false)
            return
          }
          activeRoomName = currentRoom.name
          activeRadio = liveRadio
          retryCount = 0
          if (!muted) startPlayback(liveRadio.url)
          else onChange()
        } else if (changedMeta) {
          activeRoomName = currentRoom.name
          activeRadio = liveRadio
          onChange()
        }
        return
      }

      // Strictly opt-in: never auto-tune any room's radio when joining voice, switching rooms, or peeking.
      // Playback starts only after an explicit click on "Listen" or starting a station.
    },

    setVolume(vol) {
      volume = Math.max(0, Math.min(1, vol))
      saveVolume(volume)
      if (volume > 0 && muted && activeRadio) {
        muted = false
        startPlayback(activeRadio.url)
      } else {
        applyGain()
        onChange()
      }
    },

    toggleMute() {
      if (!activeRadio) return
      muted = !muted
      if (muted) {
        releaseAudio()
        status = 'paused'
        onChange()
      } else {
        retryCount = 0
        startPlayback(activeRadio.url)
      }
    },

    retryPlay() {
      if (!activeRadio) return
      muted = false
      retryCount = 0
      currentSrc = ''
      startPlayback(activeRadio.url)
    },

    disconnectLocal() {
      stopInternal(true)
    },

    stopRoom(roomId) {
      optedOutRooms.delete(roomId)
      if (activeRoomId === roomId) {
        stopInternal(false)
      }
    },

    stopAll() {
      optedOutRooms.clear()
      stopInternal(false)
    },
  }
}
