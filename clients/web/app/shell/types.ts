/** What the shell asks of the app, and the shapes it shows. */
import type { Person } from '../../../../shared/home'
import type { CatchupChannelItem } from '../../../../shared/home-catchup'
import type { HomeSectionRoom } from '../../../../shared/home-sections'

/** A room as the home shows it. */
export interface HomeRoom extends HomeSectionRoom {
  image?: string
  closed?: boolean
  mentions?: number
  canManage?: boolean
  isLobby?: boolean
}

export interface VoiceBannerState {
  label: string
  serverName?: string
  isCall: boolean
  count: number
  muted: boolean
  deafened: boolean
  pingMs: number | null
  startedAt: number | null
  quality: 'ok' | 'warn' | 'bad'
  mediaState: 'connecting' | 'connected' | 'reconnecting'
  showControls: boolean
}

export interface HomeFeedServer {
  slug: string
  name: string
  iconSrc?: string
  unread?: number
  mentions?: number
  liveCount?: number
}

/** Where one is: the tab that is lit. A phone lights Serveurs in a room too; null lights none. */
export type Place = 'home' | 'servers' | 'messages' | 'profile' | 'room' | null

export interface ShellDeps {
  inside: () => boolean
  place: () => Exclude<Place, 'home'>
  inRoom: () => boolean
  inActiveVoiceStage: () => boolean
  inDm: () => boolean
  inActiveDmCall: () => boolean
  standing: () => string
  waiting: () => number
  serversUnread: () => number
  clearForHome: () => void
  onOpenHome: () => void
  onResetHome: () => void
  repaint: () => void
  openServers: () => void
  openMessages: () => void
  openProfile: () => void
  openSearch: () => void
  openFeedback: () => void
  isStaff: () => boolean
  downloadApp: () => { url: string; label: string; track: () => void } | null
  toggleAddFriend: () => void
  /** Whoever manages the place's rooms. */
  canCreateRoom: () => boolean
  isSelfGuest: () => boolean
  launchQuickVoice: () => Promise<void>
  openAddServer: () => void
  createRoom: (name: string, topic?: string, closed?: boolean) => void
  friendLink: () => string
  copy: (text: string) => void
  friends: () => Person[]
  discoverRooms: () => HomeRoom[]
  faceOf: (person: Person) => HTMLElement
  memberFaceOf: (name: string, avatar?: string) => HTMLElement
  statusOf: (person: Person) => { word: string; tone: 'online' | 'away' | 'busy' | 'invisible' | 'offline' }
  openDm: (id: string) => void
  callDm: (id: string) => void
  /** Goes where a friend talks. */
  joinFriend: (where: NonNullable<Person['where']>) => void
  joinRoomById: (id: string) => void
  peekRoomById: (id: string) => void
  toggleRoomPin: (id: string) => void
  openRoomSettings: (id: string) => void
  myFace: () => HTMLElement
  myName: () => string
  myPhotoKey: () => string
  myStatusTone: () => 'online' | 'away' | 'busy' | 'invisible' | 'offline'
  /** Own presence for the top pill: the dot class and the tooltip (name · state · personal message). */
  myPresence: () => { dot: string; tip: string }
  inRoomVoice: () => boolean
  activeVoiceSpot: () => { slug: string; channelId: string } | null
  voiceBanner: () => VoiceBannerState | null
  toggleMic: () => void
  toggleHead: () => void
  leaveVoice: () => void
  backToVoice: () => void
  openConnectionInfo: (anchor: Element) => void
  catchupItems: () => CatchupChannelItem[]
  catchupStatus: () => 'idle' | 'loading' | 'ready' | 'error'
  retryCatchup: () => void
  feedServers: () => HomeFeedServer[]
  feedSelectedServer: () => string | null
  onSelectFeedServer: (slug: string | null) => void
  catchupUnreadOnly: () => boolean
  onToggleCatchupUnread: () => void
  catchupHiddenServers: () => ReadonlySet<string>
  onToggleCatchupHiddenServer: (slug: string) => void
  onClearCatchupHiddenServers: () => void
  openCatchupFilterMenu: (anchor: HTMLElement) => void
  peekFeedPostRoom: (serverSlug: string | undefined, channelId: string) => void
  joinCatchupVoice: (serverSlug: string, channelId: string) => void
  catchupAuthorFace: (serverSlug: string, name: string, avatar?: string, opts?: { isWebhook?: boolean; color?: string }) => HTMLElement
  catchupServerIconUrl: (serverSlug: string, icon?: string) => string | undefined
  catchupMediaUrl: (serverSlug: string, raw?: string) => string | undefined
  openImage: (url: string) => void
  onFeedTelemetry: (event: 'ux_feed_loaded' | 'ux_feed_action', detail: string) => void
}

/** The home as its parts see it. */
export interface Home {
  deps: ShellDeps
  view: HTMLElement
  state: {
    open: boolean
    /** The form that names a new room is shown. */
    launchOpen: boolean
    /** Until when the friend link reads as copied. */
    copiedUntil: number
    /** True while creating or opening the zero-friend quick voice room. */
    quickVoiceBusy: boolean
  }
  close: () => void
  /** Draws it again whatever it last showed: a filter, the form or the copied link changed. */
  redraw: () => void
}
