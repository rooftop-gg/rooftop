/** Who we are and where we go: the home feed, recent rooms, room preferences, entering a space. */
import type { Net } from '../../runtime/net'
import { baseKey } from '../../spaces'
import { spaceBase, ofThisHub, spaceSlug } from '../../../../shared/spaces'
import { play as sound } from '../../runtime/sounds'
import { type AuthMethodsInfo, type FrontInfo, type ServerInfo, type Member, type Channel, type ChannelCapabilities, type PlaceCapabilities, isAfkChannel, mayTalk } from '../../../../shared/protocol'
import {
  stepIn, maySayIn, leads as leadsIn, isPlaceAdmin, outranks as outranksIn,
  computePlaceCapabilities, computeChannelCapabilities,
} from '../../../../shared/roles'
import { type Person, type RoomNotifyMode, notifyNow, spaceNotifyKey } from '../../../../shared/home'
import { sortCatchupItems, type CatchupChannelItem, type CatchupServerSummary, type HomeCatchupResponse } from '../../../../shared/home-catchup'
import type { HomeFeedServer } from '../shell/types'
import { lang, t, tr } from '../../words'
import { roomTextIn } from '../../../../shared/room-text'
import { addresses, kept, net, norm, rooftop, spacePool, voice, voiceNet } from '../core'
import { shell } from '../shell'
import { blockedAs, blockId, verifiedHandle } from '../friends/blocked'
import {
  accountState, cancelDeferredHubBoot, clearPeople, conversationsState, dmWizzBlockedReason, goOn, home, inboxState, isDeferredHubBootExpired, joiningState, leaveGifs, paint,
  paintDoor, paintLines, paintRolePreviewBanner, readTags, renderRoomModal, roomPeopleState, searchState,
  serverSettings, setTab, showNoticeToast, spacesInOrder, isTrustedRooftopServer, toHome, welcomed, paintBars,
} from '../index'

/** What other parts of the app change here: one object, since a module's own variables can't be assigned from outside. */
export const navigationState = {} as {
  note: string
  door: Door
  befriend: string
  firstLaunchFromLink: boolean
  asked: Invited | null
  micOn: boolean
  headOff: boolean
  entering: number
  joined: boolean
  voiceJoining: number
  micOnBeforeHush: boolean
  hushedRoom: string | null
  serverDeafenedRoom: string | null
  firstLaunchCheckedFor: string
  firstLaunchChecked: boolean
  firstLaunchJustSignedUp: boolean
  answered: boolean
  pauseTick: number
  pendingHubRejoinUntil: number
  closeFirstLaunchChoiceModal: (() => void) | null
}

// ---- who we are, where we go

interface Known { base: string; name: string }
/**
 * The place everyone shares: its rooms are the Communities half, in place of a list of servers (2026-11-25:
 * « un serveur pr tlm et les chans remplacent les serveurs »). The front desk says where it is; the last answer holds
 * while it is asked again.
 */
const SHARED = 'rooftop.main'
export let shared = kept.get(SHARED)
export const servers = (): Known[] => {
  const out: Known[] = []
  const seenBase = new Set<string>()
  const push = (base: string, name: string): void => {
    const norm = base.trim().replace(/\/+$/, '')
    if (!norm) return
    const key = norm.toLowerCase()
    if (seenBase.has(key)) return
    seenBase.add(key)
    out.push({ base: norm, name: name.trim() || norm })
  }
  if (shared && !home.hubLeft && kept.get('rooftop.hubLeft') !== '1') push(shared, 'Rooftop')
  if (online() && net.base) push(net.base, net.info?.name || 'Rooftop')
  return out
}
export { tr }
/** An address that is not the one place: the app never goes there, its own page opens outside it. */
export const elsewhere = (base: string): boolean => !!shared && !ofThisHub(addresses.front, shared, base) && !(rooftop.platform === 'web' && base === location.origin)
export function openElsewhere(base: string, invite?: string): void {
  void rooftop.open(`${base}/join?lang=${lang}${invite ? `#i=${encodeURIComponent(invite)}` : ''}`)
}
export let frontTranslateAvailable = false
/** Whether a GIF search can find anything: as the front said, else as the server one is on does (they share the service). */
export let frontGifsAvailable = false
let frontGifsSaid: boolean | null = null
export let frontFeedbackAvailable = true
let frontInfoResolved = false
let standaloneFront = false
let selfHostedFront = false
let standaloneName = ''
let standaloneIcon = ''
let standaloneHasRules = false
let frontAuthMethods: AuthMethodsInfo = { emailCode: true, emailPassword: false, passkey: true, emailCodeReady: true }
export const isFrontInfoResolved = (): boolean => frontInfoResolved
export const isStandaloneServer = (): boolean => standaloneFront
/** The team's page (`/admin`): only for the team, and closed on a self-hosted server, whose owner has Server settings instead. */
export const mayOpenTeamPage = (): boolean => home.staff && !selfHostedFront
export const standaloneServerMeta = (): { name: string; icon: string; hasRules: boolean } => ({ name: standaloneName, icon: standaloneIcon, hasRules: standaloneHasRules })
export const frontAuthMethodsInfo = (): AuthMethodsInfo => frontAuthMethods

export function syncFeatureControls(): void {
  const gifsBefore = frontGifsAvailable
  frontGifsAvailable = frontGifsSaid ?? (net.info ? net.info.gifs !== false : false)
  if (gifsBefore && !frontGifsAvailable) leaveGifs()
  paintBars()
  const gifTab = document.querySelector<HTMLElement>('#board [data-board="gif"]')
  if (gifTab) { gifTab.hidden = !frontGifsAvailable; gifTab.style.display = frontGifsAvailable ? '' : 'none' }
  const fbBtn = document.querySelector<HTMLElement>('#sbfeedback')
  if (fbBtn) { fbBtn.hidden = !frontFeedbackAvailable; fbBtn.style.display = frontFeedbackAvailable ? '' : 'none' }
}

let frontInfoInFlight: Promise<void> | null = null
let frontInfoLastAttempt = 0
let frontInfoRetryAttempt = 0
let frontInfoRetryTimer: ReturnType<typeof setTimeout> | null = null
const FRONT_INFO_BACKOFF_MS = [5_000, 15_000, 45_000]

function scheduleFrontInfoRetry(): void {
  if (frontInfoResolved || frontInfoRetryTimer !== null) return
  if (frontInfoRetryAttempt >= FRONT_INFO_BACKOFF_MS.length) return
  const delay = FRONT_INFO_BACKOFF_MS[frontInfoRetryAttempt++]
  frontInfoRetryTimer = setTimeout(() => {
    frontInfoRetryTimer = null
    if (!frontInfoResolved) void findShared()
  }, delay)
}

/** Retries front `/api/info` after a transient startup failure so translation/GIF capabilities never stay stuck off. */
export function ensureFrontInfo(): void {
  if (frontInfoResolved || frontInfoInFlight) return
  const now = Date.now()
  if (now - frontInfoLastAttempt < 5_000) return
  frontInfoRetryAttempt = 0
  if (frontInfoRetryTimer !== null) {
    clearTimeout(frontInfoRetryTimer)
    frontInfoRetryTimer = null
  }
  void findShared()
}

export async function findShared(): Promise<void> {
  if (frontInfoInFlight) return frontInfoInFlight
  frontInfoLastAttempt = Date.now()
  const task = (async () => {
  const said = await fetch(`${addresses.front}/api/info`, { signal: AbortSignal.timeout(6000) })
    .then((r) => (r.ok ? (r.json() as Promise<Partial<FrontInfo & ServerInfo> & { app?: string }>) : null))
    .catch(() => null)
  if (!said) {
    scheduleFrontInfoRetry()
    return
  }
  frontInfoResolved = true
  selfHostedFront = said.standalone === true
  frontInfoRetryAttempt = 0
  if (frontInfoRetryTimer !== null) {
    clearTimeout(frontInfoRetryTimer)
    frontInfoRetryTimer = null
  }
  const trOn = said.translate === true
  const feedbackOn = said.feedback !== false
  const nextAuth: AuthMethodsInfo | null = said.auth && typeof said.auth === 'object'
    ? {
        emailCode: Boolean(said.auth.emailCode),
        emailPassword: Boolean(said.auth.emailPassword),
        passkey: Boolean(said.auth.passkey),
        emailCodeReady: said.auth.emailCodeReady !== false,
      }
    : null
  const authChanged = Boolean(nextAuth && JSON.stringify(nextAuth) !== JSON.stringify(frontAuthMethods))
  if (nextAuth) frontAuthMethods = nextAuth
  const changed = trOn !== frontTranslateAvailable || feedbackOn !== frontFeedbackAvailable
  frontTranslateAvailable = trOn
  frontGifsSaid = said.gifs !== false
  frontFeedbackAvailable = feedbackOn
  syncFeatureControls()
  if (changed) {
    paint()
    paintLines()
  }
  // Standalone single-place server (no ROOFTOP_PLACES front desk): enter this server directly instead of waiting on a hub.
  if (said.app === 'rooftop' && !said.places && !said.main) {
    standaloneFront = true
    if (typeof said.name === 'string' && said.name.trim()) standaloneName = said.name.trim()
    standaloneIcon = typeof said.icon === 'string' ? said.icon.trim() : ''
    standaloneHasRules = Array.isArray(said.rules) && said.rules.length > 0
    if (shared !== addresses.front) {
      shared = addresses.front
      kept.set(SHARED, shared)
    }
    navigationState.closeFirstLaunchChoiceModal?.()
    if (accountState.inside && !conversationsState.dmWith && inboxState.tab === 'friends') {
      shell.closeHome()
      setTab('community')
    }
    if (navigationState.door === 'none') toHome()
    else if (navigationState.door === 'account' || navigationState.door === 'linked' || navigationState.door === 'code' || navigationState.door === 'name') paintDoor()
    else if (accountState.inside && !online() && navigationState.door === null && !net.base) toHome()
    return
  }
  if (authChanged && navigationState.door === 'account') paintDoor()
  if (!said.main || said.main === shared) return
  shared = said.main
  kept.set(SHARED, shared)
  if (navigationState.door === 'none') toHome()
  else if (navigationState.door === 'account') paintDoor()
  else if (accountState.inside && !online() && navigationState.door === null && !net.base && (!accountState.account.signedIn || home.connected || isDeferredHubBootExpired()) && !home.hubLeft && kept.get('rooftop.hubLeft') !== '1') toHome()
  })().finally(() => {
    if (frontInfoInFlight === task) frontInfoInFlight = null
  })
  frontInfoInFlight = task
  return task
}

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => ensureFrontInfo())
}
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') ensureFrontInfo()
  })
}

type Door = 'account' | 'code' | 'name' | 'none' | 'password' | 'connecting' | 'befriend' | 'linked' | null
/** A server someone was sent to by a link, while they answer. */
export interface Invited { base: string; invite?: string; admin?: string; name: string; online?: number; voice?: number; members?: number; about?: string; icon?: string }
navigationState.asked = null
/** A pseudo a friend's link asks to add, while they answer. */
navigationState.befriend = ''
/** A browser's tab opened by a link: « continue here » already said yes, nothing asks twice. */
navigationState.answered = false
navigationState.door = null
navigationState.note = ''
try {
  if (sessionStorage.getItem('rooftop.revoked') === '1') {
    sessionStorage.removeItem('rooftop.revoked')
    navigationState.note = t.devicesRevokedNotice
  }
} catch { /* ignore */ }
navigationState.joined = false
/** What let us in last, kept while the door is asked again (a password after an invitation). */
export let carried: { invite?: string; admin?: string } = {}
navigationState.micOn = kept.get('rooftop.mic') !== '0'
navigationState.headOff = false

export const online = (): boolean => net.status === 'online'
export const me = (): Member | undefined => (net.me ? net.members.get(net.me) : undefined)
/** The room a channel is ruled by: a voice room itself, a text's own room (`roomOfText`), else the text alone. */
export const policyRoomOf = (channel: Channel): Channel => channel
/** Whether we may say something there (files or not): the composer and « Envoyer à… » both ask here. */
export const maySay = (channel: Channel, files = false): boolean => {
  const room = policyRoomOf(channel)
  return maySayIn(me(), room, net.roles, { paused: (pausedIn.get(room.id) ?? 0) > Date.now(), files, open: !!net.info?.open })
}
const isStandaloneText = (c: Channel): boolean => c.kind === 'text'
export const rooms = (): Channel[] =>
  net.channels.filter((c) => c.kind === 'voice' || isStandaloneText(c)).sort((a, b) => a.position - b.position)
export const isAfk = (room: Channel | undefined): boolean => isAfkChannel(room, net.info)
/** One's voice goes out in the room one is in: not in AFK, nor while a mod holds one's mic (mute or pause). */
export const talksHere = (): boolean => mayTalk(voiceRoom(), voiceMe(), voiceNet.info) && !heldHere()
/** The room of the call, whichever space is on screen; and who we are in that space. */
export const voiceRoom = (): Channel | undefined => (voice.channel ? voiceNet.channels.find((r) => r.id === voice.channel && r.kind === 'voice') : undefined)
const voiceMe = (): Member | undefined => (voiceNet.me ? voiceNet.members.get(voiceNet.me) : undefined)
/** Room IDs are local to a server. A parked call or a DM cannot put us in a room here. */
export const inVoiceHere = (id: string | null): boolean =>
  !!id && !voice.call && voiceNet.current === net.current && voice.channel === id
export const myRoom = (): Channel | undefined => rooms().find((r) => r.id === voice.channel)
/** The room whose moderator silenced us while we are in it: no wizz from us there, as the server says. */
navigationState.hushedRoom = null
navigationState.micOnBeforeHush = false
navigationState.serverDeafenedRoom = null
/**
 * Whom one blocked: the account keeps the list, the same on every device. The names kept here are older blocks of people
 * without an account; nothing is added to them any more, and unblocking takes them off.
 */
const BLOCKED_KEY = 'rooftop.blocked'
const blockedNames = new Set<string>((() => { try { return JSON.parse(kept.get(BLOCKED_KEY) || '[]') as string[] } catch { return [] } })())
const forgetName = (name: string): boolean => {
  if (!blockedNames.delete(norm(name))) return false
  kept.set(BLOCKED_KEY, JSON.stringify([...blockedNames]))
  return true
}
export const isBlocked = (member: Member | undefined): boolean =>
  !!member && member.id !== net.me && (blockedNames.has(norm(member.name)) || !!blockedAs(member, home.blocked.values()))
/** Whether someone can be blocked: a friend, or anyone whose account Rooftop vouches for. */
export const blockIdOf = (member: Member | undefined, known?: Pick<Person, 'id'>): string => blockId(known, verifiedHandle(member, isTrustedRooftopServer(net.base)))
/** The block is the server's to keep: what shows changes once its list comes back. */
export function blockPerson(id: string): void {
  if (!id || !home.block(id, true)) blockFailed()
}
export const blockFailed = (): void => { showNoticeToast(tr('Blocage impossible pour le moment. Réessaie.', 'Could not block right now. Try again.'), 'warn') }
export function unblockMember(member: Member): void {
  // An older block had also cut their voice, on this device.
  if (forgetName(member.name)) voice.setListen(member.id, { ...voice.listenTo(member.id), muted: false })
  const person = blockedAs(member, home.blocked.values())
  if (person) return unblockHomePerson(person)
  showNoticeToast(t.unblockedToast(member.name), 'info')
  voice.silenceAgain()
  paint()
}
export function unblockHomePerson(person: Person): void {
  forgetName(person.name)
  if (!home.block(person.id, false)) return blockFailed()
  showNoticeToast(t.unblockedToast(person.name), 'info')
  paint()
}
/** Paused, room by room, until then (ms): one reads, neither writes nor talks there. */
export const pausedIn = new Map<string, number>()
/** While paused where one reads, the line under the text counts down: a paint every half minute. */
navigationState.pauseTick = 0
/** A mod holds one's mic in the room one is in: muted until given the floor back, or paused until its end. */
export const heldHere = (): boolean => !!voice.channel && (navigationState.hushedRoom === voice.channel || navigationState.serverDeafenedRoom === voice.channel || (pausedIn.get(voice.channel) ?? 0) > Date.now())
/** When the call's wizz may leave again, by room or conversation: it rests there alone, as the server does. */
export const wizzRests = new Map<string, number>()
export const dmWizzKey = (conv: string): string => `dm:${conv}`
export const wizzKey = (): string => (voice.call ? dmWizzKey(voice.call) : voice.channel ? `${voiceNet.base}|${voice.channel}` : '')
/** Whether the current user is acting as a guest (no account, or guest step in the room). */
export const isSelfGuest = (room?: Channel | undefined): boolean =>
  me() ? stepIn(room ?? myRoom(), me()) === 'guest' : !accountState.account.signedIn
/** A phone's « + Salon » at the top, hidden after the shell paints it from someone who may not open a room. */
export const syncTopNewRoom = (): void => {
  const btn = document.getElementById('topnewroom')
  if (btn && isSelfGuest()) btn.hidden = true
}
/** Whether the current user is acting as a guest on the voice call's own server (`voiceNet`, never the viewed `net`). */
const isVoiceCallGuest = (): boolean => {
  const vm = voiceNet.me ? voiceNet.members.get(voiceNet.me) : undefined
  return vm ? stepIn(voiceRoom(), vm) === 'guest' : !accountState.account.signedIn
}
/** In a call of a conversation, its wizz (when at least one recipient is reachable); in a room's call, one who may talk there and was not silenced, nor a guest (usable from any channel or server). */
export const mayWizzCall = (): boolean => (!!voice.call && !dmWizzBlockedReason(voice.call)) || (!!voice.channel && voiceNet.status === 'online' && talksHere() && navigationState.hushedRoom !== voice.channel && !isVoiceCallGuest())
/**
 * Who is in a voice room right now: server presence merged with active LiveKit peers for our current room.
 * Guarantees nobody audible in LiveKit can ever be invisible in the stage, overlay, or room counts.
 */
export function roomMembers(roomId: string): Member[] {
  const byId = new Map<string, Member>()
  for (const m of net.members.values()) {
    if (m.voice?.channel === roomId && (m.online || !!m.voice.reconnecting)) byId.set(m.id, m)
  }
  if (voice.channel === roomId) {
    for (const peer of voice.livePeers.values()) {
      if (byId.has(peer.id)) continue
      const known = net.members.get(peer.id)
      byId.set(peer.id, known
        ? { ...known, online: true, voice: known.voice ?? { channel: roomId, muted: false, deafened: false, reconnecting: true } }
        : { id: peer.id, name: peer.name || peer.id, admin: false, online: true, voice: { channel: roomId, muted: false, deafened: false, reconnecting: true } })
    }
  }
  return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name))
}
/** The steps, as the server reads them (shared/roles): whoever leads the place, a room, owns it, is above someone. */
export const leads = (): boolean => leadsIn(null, me())
export const isPlaceAdminMe = (): boolean => isPlaceAdmin(me())
export const leadsRoom = (room: Channel | undefined): boolean => !!room && leadsIn(room, me())

/**
 * Single Source of Truth for place-wide capabilities on Web: prefers the server-computed `net.caps`,
 * falling back to `computePlaceCapabilities` only when connected to an older server.
 */
export function placeCaps(): PlaceCapabilities {
  if (net.caps) return net.caps
  const self = me()
  const openHub = Boolean(net.info?.open)
  return computePlaceCapabilities(self, {
    openHub,
    hubStaff: openHub && net.staff,
    isRealOwner: Boolean(!openHub && self?.admin),
    roles: net.roles,
  })
}

/**
 * Single Source of Truth for per-channel capabilities on Web: prefers the server-computed `room.caps`,
 * falling back to `computeChannelCapabilities` only when connected to an older server.
 */
export function channelCaps(room: Channel): ChannelCapabilities {
  if (room.caps) return room.caps
  const self = me()
  const openHub = Boolean(net.info?.open)
  const pCaps = placeCaps()
  return computeChannelCapabilities(self, room, {
    openHub,
    hubStaff: openHub && net.staff,
    isRealOwner: Boolean(!openHub && self?.admin),
    isAfk: room.kind === 'voice' && isAfkChannel(room, net.info),
    textChannelCount: net.channels.filter((c) => c.kind === 'text').length,
    roles: net.roles,
    placeCaps: pCaps,
    roomOwner: room.owner ? net.members.get(room.owner) ?? null : null,
  })
}
const ROOM_PREFS_KEY = 'rooftop.roomprefs'
const FEED_LAST_SEEN_KEY = 'rooftop.feed.lastSeen'
/** Named after the guided tour it once closed: the key stays, so that nobody sees the first launch again. */
export const WEB_ONBOARDED_KEY = 'rooftop.web.tour.done'
export const WEB_ONBOARD_CHOICE_DONE_KEY = 'rooftop.onboard.choice.done'
navigationState.firstLaunchChecked = false
navigationState.firstLaunchCheckedFor = ''
navigationState.firstLaunchFromLink = false
navigationState.firstLaunchJustSignedUp = false
navigationState.closeFirstLaunchChoiceModal = null
/** Read once, at the start: the address loses its query as soon as the app writes its own route in it. */
const openedForTests = typeof location !== 'undefined' && new URLSearchParams(location.search).get('e2e') === '1'
export const isE2eMode = (): boolean => openedForTests
export const feedTokensByBase = new Map<string, string>()
export let feedSelectedServer: string | null = null
export let catchupItemsCache: CatchupChannelItem[] = []
export let catchupServersCache: CatchupServerSummary[] = []
export let catchupStatus: 'idle' | 'loading' | 'ready' | 'error' = 'idle'
export let catchupUnreadOnly = false
let feedGen = 0
let feedInFlight = false
let feedDirty = false

export function getHomeFeedServers(): HomeFeedServer[] {
  const bySlug = new Map<string, { slug: string; name: string; icon?: string; unread?: number; mentions?: number; liveCount?: number }>()
  const visibleSlugs: string[] = []
  for (const sv of catchupServersCache) {
    if (bySlug.has(sv.slug)) continue
    bySlug.set(sv.slug, { slug: sv.slug, name: sv.name, ...(sv.icon ? { icon: sv.icon } : {}), unread: sv.unread, mentions: sv.mentions, liveCount: sv.liveCount })
    visibleSlugs.push(sv.slug)
  }
  for (const sp of home.spaces) {
    if (!spaceBase(addresses.front, sp.slug) || bySlug.has(sp.slug)) continue
    bySlug.set(sp.slug, { slug: sp.slug, name: sp.name, ...(sp.icon ? { icon: sp.icon } : {}), unread: sp.unread ?? 0, mentions: sp.mentions ?? 0, liveCount: 0 })
    visibleSlugs.push(sp.slug)
  }
  const orderedSlugs = spacesInOrder(visibleSlugs)
  const connectedSlug = online() ? spaceSlug(addresses.front, net.base) : null
  const out: HomeFeedServer[] = []
  for (const slug of orderedSlugs) {
    const sp = bySlug.get(slug)
    if (!sp) continue
    const url = spaceBase(addresses.front, sp.slug)
    const isConnected = connectedSlug === sp.slug
    const name = (isConnected && net.info?.name) ? net.info.name : sp.name
    const iconId = (isConnected && net.info ? (net.info.icon ?? '') : (sp.icon ?? '')).trim()
    const iconSrc = iconId && /^[a-zA-Z0-9_-]+$/.test(iconId)
      ? (isConnected ? net.file(iconId) : url ? `${url.replace(/\/$/, '')}/files/${iconId}` : undefined)
      : undefined
    out.push({
      slug: sp.slug,
      name,
      ...(iconSrc ? { iconSrc } : {}),
      unread: sp.unread ?? 0,
      mentions: sp.mentions ?? 0,
      liveCount: sp.liveCount ?? 0,
    })
  }
  return out
}

export function selectHomeFeedServer(slug: string | null): void {
  feedSelectedServer = slug
  paint()
  void refreshHomeFeed()
}

const CATCHUP_HIDDEN_KEY = 'rooftop.catchup_hidden_servers'
function loadCatchupHiddenServers(): Set<string> {
  try {
    const raw = kept.get(CATCHUP_HIDDEN_KEY)
    const arr = raw ? JSON.parse(raw) : []
    if (Array.isArray(arr)) return new Set(arr.filter((s): s is string => typeof s === 'string' && s.length > 0))
  } catch { /* ignore corrupt pref */ }
  return new Set()
}
export let catchupHiddenServers: Set<string> = loadCatchupHiddenServers()
export function toggleCatchupHiddenServer(slug: string): void {
  if (!slug) return
  const next = new Set(catchupHiddenServers)
  if (next.has(slug)) next.delete(slug)
  else next.add(slug)
  catchupHiddenServers = next
  kept.set(CATCHUP_HIDDEN_KEY, JSON.stringify([...next].sort()))
  paint()
}
export function clearCatchupHiddenServers(): void {
  if (catchupHiddenServers.size === 0) return
  catchupHiddenServers = new Set()
  kept.set(CATCHUP_HIDDEN_KEY, '')
  paint()
}

export function toggleCatchupUnreadOnly(): void {
  catchupUnreadOnly = !catchupUnreadOnly
  paint()
}

let feedRefreshTimer: number | null = null

export function clearHomeFeedCache(): void {
  feedGen += 1
  feedInFlight = false
  feedDirty = false
  if (feedRefreshTimer !== null) {
    window.clearTimeout(feedRefreshTimer)
    feedRefreshTimer = null
  }
  catchupItemsCache = []
  catchupServersCache = []
  catchupStatus = 'idle'
  feedSelectedServer = null
  catchupUnreadOnly = false
  lastFeedFetchedAt = 0
  lastFeedFetchedKey = ''
}

let lastFeedFetchedAt = 0
let lastFeedFetchedKey = ''

export function scheduleRefreshHomeFeed(delayMs = 200): void {
  if (feedInFlight) {
    feedDirty = true
    return
  }
  if (feedRefreshTimer !== null) return
  feedRefreshTimer = window.setTimeout(() => {
    feedRefreshTimer = null
    void refreshHomeFeed()
  }, delayMs)
}

/** Something changed while the home was closed: it asks again when it opens, however recent its last answer. */
export function staleHomeFeed(): void {
  if (feedInFlight) feedDirty = true
  else lastFeedFetchedAt = 0
}

export async function refreshHomeFeed(opts?: { minAgeMs?: number }): Promise<void> {
  if (feedInFlight) {
    feedDirty = true
    return
  }
  const fetchKey = `${accountState.account.sessionId || accountState.account.email || accountState.account.name || ''}|${online() ? net.base : ''}|${feedSelectedServer ?? ''}`
  if (
    opts?.minAgeMs
    && catchupStatus === 'ready'
    && lastFeedFetchedKey === fetchKey
    && Date.now() - lastFeedFetchedAt < opts.minAgeMs
  ) {
    return
  }
  const hasFront = Boolean(addresses.front && accountState.account.signedIn)
  const hasActiveToken = Boolean(online() && net.base && feedTokensByBase.get(baseKey(net.base)))
  if (!hasFront && !hasActiveToken) return

  const gen = feedGen
  const requestedServer = feedSelectedServer
  const fallbackBase = online() && net.base ? net.base : ''
  const fallbackSlug = fallbackBase ? spaceSlug(addresses.front, fallbackBase) : null
  const allowFallback = requestedServer === null || fallbackSlug === requestedServer
  feedInFlight = true
  feedDirty = false
  if (catchupItemsCache.length === 0 && catchupStatus !== 'ready') {
    catchupStatus = 'loading'
    paint()
  }
  try {
    let data: HomeCatchupResponse | null = null
    let fromFallback = false
    let serverScoped = false
    if (hasFront) {
      try {
        const pass = await rooftop.account.pass(new URL(addresses.front).hostname).catch(() => null)
        if (pass && gen === feedGen) {
          const qs = requestedServer ? `?limit=40&server=${encodeURIComponent(requestedServer)}` : '?limit=40'
          const res = await fetch(`${addresses.front.replace(/\/$/, '')}/api/home/catchup${qs}`, {
            headers: { authorization: `Bearer ${pass}` },
            signal: typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(8000) : undefined,
          })
          if (res.ok) {
            data = (await res.json()) as HomeCatchupResponse
            serverScoped = Boolean(requestedServer)
          }
        }
      } catch { /* fall through to active server */ }
    }
    if (!data && allowFallback && fallbackBase) {
      const token = feedTokensByBase.get(baseKey(fallbackBase))
      if (token && gen === feedGen) {
        const res = await fetch(`${fallbackBase.replace(/\/$/, '')}/api/home/catchup?limit=40`, {
          headers: { authorization: `Bearer ${token}` },
          signal: typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(8000) : undefined,
        })
        if (res.ok) {
          data = (await res.json()) as HomeCatchupResponse
          fromFallback = true
        }
      }
    }
    if (gen !== feedGen) return
    if (!data) {
      catchupStatus = 'error'
      paint()
      return
    }
    const nextItems = Array.isArray(data.items) ? data.items : []
    const nextServers = Array.isArray(data.servers) ? data.servers : []
    if (serverScoped && requestedServer) {
      catchupItemsCache = sortCatchupItems([
        ...catchupItemsCache.filter((it) => it.serverSlug !== requestedServer),
        ...nextItems,
      ])
      catchupServersCache = nextServers
    } else if (fromFallback && (catchupServersCache.length > 1 || catchupItemsCache.length > 0)) {
      const fallbackSlugs = new Set([
        ...nextServers.map((s) => s.slug),
        ...nextItems.map((it) => it.serverSlug),
      ])
      if (fallbackSlug) fallbackSlugs.add(fallbackSlug)
      catchupItemsCache = sortCatchupItems([
        ...catchupItemsCache.filter((it) => !fallbackSlugs.has(it.serverSlug)),
        ...nextItems,
      ]).slice(0, 40)
      const mergedServers = new Map<string, CatchupServerSummary>()
      for (const s of catchupServersCache) mergedServers.set(s.slug, s)
      for (const s of nextServers) mergedServers.set(s.slug, s)
      catchupServersCache = [...mergedServers.values()]
    } else {
      catchupItemsCache = nextItems
      catchupServersCache = nextServers
    }
    // Reconcile non-connected space unread & mention counts from freshly fetched server summaries only.
    const activeSlug = online() ? spaceSlug(addresses.front, net.base) : null
    for (const sv of nextServers) {
      if (activeSlug && sv.slug === activeSlug) continue
      const entry = home.spaces.find((s) => s.slug === sv.slug)
      if (entry) {
        entry.unread = sv.unread
        entry.mentions = sv.mentions
      }
    }
    catchupStatus = 'ready'
    lastFeedFetchedAt = Date.now()
    lastFeedFetchedKey = fetchKey
    if (shell.isHomeOpen()) kept.set(FEED_LAST_SEEN_KEY, String(Date.now()))
    paint()
  } catch {
    if (gen === feedGen) {
      catchupStatus = 'error'
      paint()
    }
  } finally {
    if (gen === feedGen) {
      feedInFlight = false
      if (feedDirty) {
        feedDirty = false
        if (shell.isHomeOpen()) scheduleRefreshHomeFeed(250)
        else lastFeedFetchedAt = 0
      }
    }
  }
}
type LocalRoomPref = { pinned?: boolean; notify: RoomNotifyMode; until?: number; back?: RoomNotifyMode; followed?: boolean; hidden?: boolean; visits?: number; lastVisited?: number }
export let localRoomPrefs: Record<string, LocalRoomPref> = (() => {
  try { return JSON.parse(kept.get(ROOM_PREFS_KEY) || '{}') as Record<string, LocalRoomPref> } catch { return {} }
})()
export function recordRecentRoom(roomId: string): void {
  const clean = roomId.trim()
  if (!clean) return
  const ch = net.channels.find((c) => c.id === clean)
  if (ch && isAfk(ch)) return
  const cur = roomPrefOf(clean)
  localRoomPrefs[clean] = { ...cur, visits: (cur.visits ?? 0) + 1, lastVisited: Date.now() }
  saveLocalRoomPrefs()
  if (accountState.inside) home.setRoomPref(clean, { visited: true })
  void refreshHomeFeed()
}
function saveLocalRoomPrefs(): void {
  kept.set(ROOM_PREFS_KEY, JSON.stringify(localRoomPrefs))
}
function hasExtraRoomPref(p: LocalRoomPref): boolean {
  return Boolean(p.pinned || p.followed || p.hidden || p.visits || p.lastVisited || p.until || p.notify !== defaultRoomNotify())
}
export function syncRoomPrefsFromHome(): void {
  let changed = false
  if (home.me) {
    for (const [rid, cur] of Object.entries(localRoomPrefs)) {
      const remote = home.roomPrefs.get(rid)
      const remotePinned = !!remote?.pinned
      const remoteFollowed = !!remote?.followed
      const remoteHidden = !!remote?.hidden
      if (!!cur.pinned !== remotePinned || !!cur.followed !== remoteFollowed || !!cur.hidden !== remoteHidden) {
        const next: LocalRoomPref = {
          ...cur,
          pinned: remotePinned,
          ...(remoteFollowed ? { followed: true } : { followed: false }),
          ...(remoteHidden ? { hidden: true } : { hidden: false }),
        }
        if (!hasExtraRoomPref(next)) delete localRoomPrefs[rid]
        else localRoomPrefs[rid] = next
        changed = true
      }
    }
  }
  for (const pref of home.roomPrefs.values()) {
    const cur = localRoomPrefs[pref.room]
    if (
      !cur
      || !!cur.pinned !== !!pref.pinned
      || !!cur.followed !== !!pref.followed
      || !!cur.hidden !== !!pref.hidden
      || cur.visits !== pref.visits
      || cur.lastVisited !== pref.lastVisited
      || cur.notify !== pref.notify
      || cur.until !== pref.until
    ) {
      localRoomPrefs[pref.room] = {
        pinned: !!pref.pinned,
        notify: pref.notify,
        ...(pref.until ? { until: pref.until, back: pref.back ?? 'all' } : {}),
        ...(pref.followed ? { followed: true } : {}),
        ...(pref.hidden ? { hidden: true } : {}),
        ...(pref.visits ? { visits: pref.visits } : {}),
        ...(pref.lastVisited ? { lastVisited: pref.lastVisited } : {}),
      }
      changed = true
    }
  }
  if (changed) {
    saveLocalRoomPrefs()
  }
}
/** Default notification mode when a room has no explicit per-room pref: `@mentions` on the shared public Hub so strangers never spam! */
export const defaultRoomNotify = (): RoomNotifyMode => (net.info?.open ? 'mentions' : 'all')
export function roomPrefOf(roomId: string): LocalRoomPref {
  if (home.me) {
    const remote = home.roomPrefs.get(roomId)
    if (remote) {
      return {
        pinned: !!remote.pinned,
        notify: remote.notify,
        ...(remote.until ? { until: remote.until, back: remote.back ?? defaultRoomNotify() } : {}),
        ...(remote.followed ? { followed: true } : {}),
        ...(remote.hidden ? { hidden: true } : {}),
        ...(remote.visits ? { visits: remote.visits } : {}),
        ...(remote.lastVisited ? { lastVisited: remote.lastVisited } : {}),
      }
    }
  }
  return localRoomPrefs[roomId] ?? { pinned: false, notify: defaultRoomNotify() }
}
export function isRoomPinned(roomId: string): boolean {
  if (home.me) return !!home.roomPrefs.get(roomId)?.pinned
  return !!localRoomPrefs[roomId]?.pinned
}
export function toggleRoomPin(roomId: string): void {
  const cur = roomPrefOf(roomId)
  const next = !isRoomPinned(roomId)
  const updated: LocalRoomPref = { ...cur, pinned: next }
  if (!hasExtraRoomPref(updated)) delete localRoomPrefs[roomId]
  else localRoomPrefs[roomId] = updated
  saveLocalRoomPrefs()
  if (accountState.inside) home.setRoomPref(roomId, { pinned: next })
  sound('tick')
  showNoticeToast(next ? tr('Salon ajouté aux favoris', 'Room added to favorites') : tr('Salon retiré des favoris', 'Room removed from favorites'), 'info')
  paint()
  void refreshHomeFeed()
}
export function markOnboarded(): void {
  kept.set(WEB_ONBOARDED_KEY, '1')
  if (accountState.inside) home.markOnboarded()
}
/** What a room says now: cut for a while, it is back to what it was once the time is up. */
export const roomNotifyOf = (roomId: string): RoomNotifyMode => notifyNow(roomPrefOf(roomId))
/** Until when a room is cut, while it is. */
export const roomCutUntil = (roomId: string): number | undefined => {
  const until = roomPrefOf(roomId).until
  return until && Date.now() < until ? until : undefined
}
/** The end of the soonest cut, so the room list says it is over when it is. */
let cutEnds = 0
let cutTimer: ReturnType<typeof setTimeout> | undefined
export function planCutEnd(): void {
  const now = Date.now()
  const all = (home.me ? [...home.roomPrefs.values()] : Object.values(localRoomPrefs)).map((one) => one.until ?? 0).filter((until) => until > now)
  const soonest = all.length ? Math.min(...all) : 0
  if (soonest === cutEnds) return
  clearTimeout(cutTimer)
  cutEnds = soonest
  if (soonest) cutTimer = setTimeout(() => { cutEnds = 0; paint(); if (joiningState.roomModalId) renderRoomModal() }, Math.min(soonest - now + 50, 2 ** 31 - 1))
}
/** A room's notifications: for good, or (`until`) for a while, then back to what they are now. */
export function setRoomNotify(roomId: string, notify: RoomNotifyMode, until?: number): void {
  const cur = roomPrefOf(roomId)
  const curNow = notifyNow(cur)
  if (!until && curNow === notify && !roomCutUntil(roomId)) return
  const pinned = isRoomPinned(roomId)
  if (!pinned && notify === defaultRoomNotify() && !until) delete localRoomPrefs[roomId]
  else localRoomPrefs[roomId] = { pinned, notify, ...(until ? { until, back: roomCutUntil(roomId) ? cur.back ?? defaultRoomNotify() : curNow } : {}) }
  saveLocalRoomPrefs()
  if (accountState.inside) home.setRoomPref(roomId, { notify, ...(until ? { until } : {}) })
  // Muted, it says nothing at all: the tags it already counted go quiet with it.
  const room = notify === 'muted' ? rooms().find((one) => one.id === roomId) : undefined
  const text = room ? textOf(room) : undefined
  if (text?.own && text.channel) readTags(text.channel.id)
  paint()
}
/** Immediately clear any active snooze and restore notifications for a room. */
export function unmuteRoom(roomId: string): void {
  const back = roomPrefOf(roomId).back
  const target: RoomNotifyMode = back && back !== 'muted' ? back : defaultRoomNotify()
  setRoomNotify(roomId, target)
}
/** True when the entire server (`slug`) is currently muted (indefinitely or snoozed). */
export function isSpaceMuted(slug: string): boolean {
  const key = spaceNotifyKey(slug)
  return Boolean(key) && roomNotifyOf(key) === 'muted'
}
/** Timestamp (ms) when a server's timed snooze expires, if any. */
export function spaceCutUntil(slug: string): number | undefined {
  const key = spaceNotifyKey(slug)
  return key ? roomCutUntil(key) : undefined
}
/** Mutes an entire server permanently or until `until` (ms) across all devices. */
export function muteSpace(slug: string, until?: number): void {
  const key = spaceNotifyKey(slug)
  if (!key) return
  setRoomNotify(key, 'muted', until)
  showNoticeToast(tr('Notifications du serveur coupées', 'Server notifications muted'), 'info')
  paint()
}
/** Immediately unmutes an entire server and restores its notifications. */
export function unmuteSpace(slug: string): void {
  const key = spaceNotifyKey(slug)
  if (!key) return
  setRoomNotify(key, 'all')
  showNoticeToast(tr('Notifications du serveur réactivées', 'Server notifications unmuted'), 'info')
  paint()
}
export const outranks = (member: Member | undefined): boolean => !!member && outranksIn(null, me(), member, net.roles)
/** A room's own text: the text channel itself, else the text of the same name; never the server's first. */
export const textOf = (room: Channel | undefined): { channel: Channel | undefined; own: boolean } => {
  const channel = roomTextIn(net.channels, room)
  return { channel, own: !!channel }
}

// One draft per room and per conversation (swapDraft): held from the start, the screen is painted before the field's code runs.
export const DRAFTS = 'rooftop.drafts'
export const drafts = new Map<string, string>((() => { try { return Object.entries(JSON.parse(localStorage.getItem(DRAFTS) ?? '{}') as Record<string, string>).filter(([, v]) => typeof v === 'string') } catch { return [] } })())

const appAt = (base: string): Promise<string | undefined> =>
  fetch(`${base}/api/info`, { signal: AbortSignal.timeout(6000) }).then((r) => r.json() as Promise<{ app?: string }>).then((answer) => answer.app).catch(() => undefined)

/**
 * The space on screen becomes `target`. Out of voice, the voice follows it (its next call is there); in voice, the
 * call's connection is kept. What is neither, beyond the last ones looked at, is closed.
 */
function lookingAt(target: Net): void {
  if (net.current !== target) net.current.watch(null)
  net.use(target)
  serverSettings.onServerChanged()
  if (!voice.channel && !voice.call && !navigationState.voiceJoining) voiceNet.use(target)
  spacePool.trim([net.current, voiceNet.current])
}
/** A call being joined: its space is the voice's already. */
navigationState.voiceJoining = 0
/** The voice is in another space than the one on screen. */
export const voiceAway = (): boolean => !!voice.channel && voiceNet.current !== net.current
/** Leave every space: signing out, or the door says so. */
export function closeSpaces(): void {
  // Forgotten as well as closed: a connection still asking for its pass (a hover) is then no longer wanted.
  spacePool.drop(net.current)
  if (voiceNet.current !== net.current) voiceNet.current.disconnect()
  voiceNet.use(net.current)
}

navigationState.entering = 0
const HUB_REJOIN_GUARD_MS = 15_000
export function enter(base: string, how: { password?: string; invite?: string; admin?: string; rejoin?: boolean } = {}): void {
  cancelDeferredHubBoot()
  const isSharedTarget = Boolean(shared) && baseKey(base) === baseKey(shared)
  const target = spacePool.take(base)
  const alreadyOnline = target.status === 'online' && baseKey(target.base) === baseKey(base)
  const needsRejoinConnect = !!how.rejoin && !alreadyOnline
  if (isSharedTarget && how.rejoin && (!alreadyOnline || home.hubLeft || kept.get('rooftop.hubLeft') === '1')) {
    navigationState.pendingHubRejoinUntil = Date.now() + HUB_REJOIN_GUARD_MS
    if (home.hubLeft || kept.get('rooftop.hubLeft') === '1') {
      home.clearHubLeft()
      kept.set('rooftop.hubLeft', '')
    }
  } else if (!isSharedTarget) {
    navigationState.pendingHubRejoinUntil = 0
  }
  const asking = !!(how.password || how.invite || how.admin || needsRejoinConnect)
  // Another space on screen: the call stays where it is (E11). Only coming again to the call's own door, with
  // something new to show, starts its connection over, and the call with it.
  if (asking && target === voiceNet.current && voice.channel) voice.leave()
  const ready = !asking && alreadyOnline
  navigationState.joined = false
  carried = { ...(how.invite ? { invite: how.invite } : {}), ...(how.admin ? { admin: how.admin } : {}) }
  navigationState.note = ''
  clearPeople()
  if (target !== net.current) { searchState.readRoom = null; roomPeopleState.browseHall = false; joiningState.previewRoleId = null; paintRolePreviewBanner() }
  lookingAt(target)
  if (ready) {
    // Already connected (the call's space, or one of the last looked at): on screen at once, no « Connexion… ».
    navigationState.entering += 1
    navigationState.door = null
    void welcomed()
    paint()
    return
  }
  navigationState.door = 'connecting'
  paint()
  const turn = ++navigationState.entering
  // Already on its way (a hover over the list of spaces asked for it, E12): it comes in by itself.
  if (!asking && target.status === 'connecting' && baseKey(target.base) === baseKey(base)) return
  connectTo(target, base, how, () => turn === navigationState.entering)
}
/** Who this is, signed for this server. No answer, and someone known still comes in on this computer's key. */
function connectTo(target: Net, base: string, how: { password?: string; invite?: string; admin?: string; rejoin?: boolean }, still: () => boolean): void {
  const host = new URL(base).hostname
  void Promise.all([rooftop.account.pass(host), appAt(base)]).then(([pass, app]) => {
    if (!still()) return
    // Another application at this address, an old link: no server of ours, it leaves the list.
    if (app && app !== 'rooftop') { if (target === net.current) goOn(); return }
    target.connect(base, {
      name: kept.get('rooftop.name'),
      ...how,
      ...(pass ? { account: pass } : {}),
      refreshAccount: async () => {
        const fresh = await rooftop.account.passOrDown(host)
        if (fresh.down && accountState.account.signedIn && accountState.account.name) throw new Error('no pass')
        return fresh.pass || undefined
      },
      accountOnly: !!spaceSlug(addresses.front, base),
    })
    paint()
  })
}
/**
 * A space about to be looked at (the pointer over it in the list): its connection starts now, so the click shows it at
 * once (E12). Nothing changes on screen.
 */
export function prepareSpace(base: string): void {
  if (!accountState.inside || elsewhere(base)) return
  const found = spacePool.find(base)
  if (found && found.status !== 'idle' && found.status !== 'refused' && found.status !== 'offline') return
  const target = found ?? spacePool.take(base)
  spacePool.trim([net.current, voiceNet.current, target])
  // Still wanted when the pass comes: signed in, still kept (more hovers may have let it go), and not connected meanwhile.
  connectTo(target, base, {}, () => accountState.inside && spacePool.find(base) === target && (target.status === 'idle' || target.status === 'offline' || target.status === 'refused'))
}

let prewarmTimer = 0
/**
 * Gently pre-warms recent hosted spaces after Home `welcome` so the first click on any rail server
 * promotes an already-connected socket without flashing « Connexion… ».
 */
export function prewarmRecentSpaces(): void {
  if (!accountState.inside || isStandaloneServer()) return
  if (prewarmTimer) { clearTimeout(prewarmTimer); prewarmTimer = 0 }
  const hubHidden = home.hubLeft || kept.get('rooftop.hubLeft') === '1'
  const candidates: string[] = []
  const seen = new Set<string>()
  const add = (base: string): void => {
    if (!base || elsewhere(base)) return
    const key = baseKey(base)
    if (!key || seen.has(key)) return
    if (baseKey(net.base) === key || baseKey(voiceNet.base) === key) return
    const existing = spacePool.find(base)
    if (existing && (existing.status === 'online' || existing.status === 'connecting')) return
    seen.add(key)
    candidates.push(base)
  }
  for (const sp of home.spaces) {
    if (hubHidden && sp.slug === 'hub') continue
    const b = spaceBase(addresses.front, sp.slug)
    if (b) add(b)
    if (candidates.length >= 6) break
  }
  if (!hubHidden && shared && candidates.length < 6) add(shared)
  let i = 0
  const next = (): void => {
    if (!accountState.inside || i >= candidates.length) { prewarmTimer = 0; return }
    prepareSpace(candidates[i++]!)
    if (i < candidates.length) prewarmTimer = window.setTimeout(next, 250)
    else prewarmTimer = 0
  }
  if (candidates.length > 0) prewarmTimer = window.setTimeout(next, 400)
}
