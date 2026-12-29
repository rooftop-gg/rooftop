/** What the watch stage is given, and what it holds between two renders. */

import type { Channel, RadioClientOp, RadioState, WatchClientOp, WatchProvider, WatchState } from '../../../shared/protocol'
import type { RadioSnapshot } from '../radio-engine'
import type { TwitchEmbedPlayer } from './twitch-sdk'

export interface WatchStageDeps {
  lang: () => 'fr' | 'en'
  tr: (fr: string, en: string) => string
  icon: (name: string) => string
  sendWatch: (channelId: string, op: WatchClientOp) => void
  sendRadio: (channelId: string, op: RadioClientOp) => void
  radioSnapshot: () => RadioSnapshot
  onRadioListen: (room: Channel, optimistic?: RadioState) => void
  onRadioSetVolume: (vol: number) => void
  onRadioToggleMute: () => void
  onRadioRetry: () => void
  onRadioDisconnectLocal: () => void
  onRadioStopRoom: (channelId: string) => void
  toggleMuteOnJoin: (channelId: string, on: boolean) => void
  toggleMicLocked?: (channelId: string, on: boolean) => void
  canLeadRoom: (room: Channel) => boolean
  roomOwnerName?: (room: Channel) => string | null
  onCreateRoom?: () => void
  isOpenHub: () => boolean
  isDeafened?: () => boolean
  isReconnecting?: () => boolean
  voiceChannelId?: () => string | null
  activeServerKey?: () => string
  notify: (msg: string, tone?: 'info' | 'warn') => void
}

/** What the watch stage holds between two renders. */
export interface WatchStageState {
  hiddenKeepAlive: boolean
  layoutTimer: ReturnType<typeof setTimeout> | null
  iframe: HTMLIFrameElement | null
  chatIframe: HTMLIFrameElement | null
  twitchPlayer: TwitchEmbedPlayer | null
  twitchSlot: HTMLDivElement | null
  twitchMode: '' | 'live' | 'vod' | 'clip'
  twitchVodReady: boolean
  twitchMountToken: number
  twitchFallbackPlaying: boolean
  mountedKey: string
  mountedProvider: WatchProvider
  twitchChatOpen: boolean
  localVolPct: number
  localMuted: boolean
  lastAppliedVolPct: number | null
  lastAppliedMuted: boolean | null
  audioSuppressUntil: number
  twitchFallbackMuted: boolean
  clipSuppressed: boolean
  activeChannelId: string
  activeRoomRef: Channel | null
  activeWatch: WatchState | null
  activeRadioRoom: Channel | null
  activeCanControl: boolean
  drawerOpen: boolean
  pendingStarterAnchorChannel: string
  lastVoiceChannelId: string | null
  launcherTab: 'radio' | 'youtube' | null
  localTimeSec: number
  lastTimeAt: number
  lastPlayerState: number
  lastSyncedSig: string
  suppressUntil: number
  lastMetaSig: string
  lastRadioSig: string
  lastDrawerSig: string
  lastLauncherSig: string
  ytRetryKey: string
  ytRetryAt: number
  ytErrOverlay: HTMLDivElement | null
  clockTimer: ReturnType<typeof setInterval> | null
  ytMainHostKey: string
}
