/**
 * The person's friends and what they write, from the front desk: one connection as long as the app
 * is open and signed in, whatever server they are on. Rooms and voices stay on the places (net.ts).
 */
import { whenBack } from './comeback'
import type { InventorySnapshot, LootCrate } from '../../../shared/badges'
import type { DeskState } from '../../../shared/desk'
import type { MlsClientOp, MlsServerOp } from '../../../shared/mls'
import type { E2eeClientOp, E2eeServerOp, EncryptedMessageEnvelope } from '../../../shared/e2ee'
import { cleanMood, cleanMoodEmoji, DEFAULT_DM_PRIVACY, isDmMuted, isGroupId, type AgentDraft, type DeviceHint, type DmPref, type DmPrivacy, type DmRequest, type FriendPrivacy, type GlobalSearchHit, type GlobalSearchScope, type Group, type HomeClient, type HomeError, type HomeServer, type InCall, type LiveDevice, type MutualFriend, type MutualServer, type Note, type Person, type PresenceStatus, type PushPhonesCount, type RoomNotifyMode, type RoomPref, type SpaceLayout } from '../../../shared/home'
import type { SearchHas, SearchSort } from '../../../shared/search'
import type { SpaceFolder } from '../../../shared/space-folders'
import { DEFAULT_PROFILE_ID, presetAvatarIndex, type MessagePersona, type Profile, type ProfileInput } from '../../../shared/profiles'
import type { OwnSound, Played } from '../../../shared/soundbox'
import type { SpaceEntry } from '../../../shared/spaces'
import type { FileRef, RateClient, ReportWhy } from '../../../shared/protocol'
import { goesAgain, newNonce, SEND_WAIT, type Pending, type SayExtras } from './net'
import { createSealing, seals } from './seal'
import { askedAgain, fileUrl, refusalOf, sendEncryptedFile, sendFile } from './upload'

/** What a block's own errors come back with. */
const BLOCK_NONCE = 'block-'
const fileRefused = (status: number): string => `the file was refused: ${status}`

export interface Talk { notes: Note[]; more: boolean; newer?: boolean; asking: boolean; around?: { id: number; found: boolean }; askingAround?: number; kept?: true }

export function createHome(front: string, getPass: () => Promise<string | null>, getDevice?: () => DeviceHint | undefined) {
  const friends = new Map<string, Person>()
  const asks = new Map<string, Person>()
  const asked = new Map<string, Person>()
  const blocked = new Map<string, Person>()
  const talks = new Map<string, Talk>()
  const syncedTalks = new Set<string>()
  const NO_NOTES: readonly Note[] = []
  const dmPinsCache = new Map<string, Note[]>()
  const mutualsCache = new Map<string, { friends: MutualFriend[]; servers: MutualServer[]; profileBanner?: string }>()
  const dmReadUpTo = new Map<string, number>()
  const groups = new Map<string, Group>()
  const drafts = new Map<string, AgentDraft>()
  const roomPrefs = new Map<string, RoomPref>()
  const dmPrefs = new Map<string, DmPref>()
  const dmE2ee = new Set<string>()
  const localDisabledDmE2ee = new Set<string>()
  const dmE2eePinKey = (account: string): string =>
    `rooftop.dmE2eePins:${front.trim().toLowerCase().replace(/\/+$/, '')}:${account}`
  const loadDmE2eePins = (account: string): string[] => {
    if (!account || typeof localStorage === 'undefined') return []
    try {
      const raw = localStorage.getItem(dmE2eePinKey(account))
      if (!raw) return []
      const arr = JSON.parse(raw) as unknown
      return Array.isArray(arr) ? arr.filter((x): x is string => typeof x === 'string' && x.length > 0) : []
    } catch { return [] }
  }
  const saveDmE2eePins = (account: string): void => {
    if (!account || typeof localStorage === 'undefined') return
    try {
      if (dmE2ee.size === 0) localStorage.removeItem(dmE2eePinKey(account))
      else localStorage.setItem(dmE2eePinKey(account), JSON.stringify([...dmE2ee].sort()))
    } catch { /* ignore */ }
  }
  // Persisted monotonic toggle timestamps per conversation (M1 anti-replay across reloads).
  const dmToggleTs = new Map<string, number>()
  const dmToggleTsKey = (account: string): string =>
    `rooftop.dmE2eeTs:${front.trim().toLowerCase().replace(/\/+$/, '')}:${account}`
  const loadDmToggleTs = (account: string): void => {
    dmToggleTs.clear()
    if (!account || typeof localStorage === 'undefined') return
    try {
      const raw = localStorage.getItem(dmToggleTsKey(account))
      if (!raw) return
      const parsed = JSON.parse(raw) as unknown
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
          if (typeof v === 'number' && Number.isFinite(v) && v > 0) dmToggleTs.set(k, v)
        }
      }
    } catch { /* ignore */ }
  }
  const saveDmToggleTs = (account: string): void => {
    if (!account || typeof localStorage === 'undefined') return
    try {
      if (dmToggleTs.size === 0) localStorage.removeItem(dmToggleTsKey(account))
      else localStorage.setItem(dmToggleTsKey(account), JSON.stringify(Object.fromEntries(dmToggleTs)))
    } catch { /* ignore */ }
  }
  const recordDmToggleTs = (account: string, target: string, ts?: number): void => {
    if (!account || !target || typeof ts !== 'number' || !Number.isFinite(ts) || ts <= 0) return
    const prev = dmToggleTs.get(target) ?? 0
    if (ts > prev) {
      dmToggleTs.set(target, ts)
      saveDmToggleTs(account)
    }
  }
  let dmToggleVerifier: ((
    with_: string,
    by: string,
    enabled: boolean,
    proof?: { deviceId?: string; ts?: number; sig?: string },
  ) => boolean | Promise<boolean>) | null = null
  /** What this page last said of being at the computer, with when (local time). */
  let deskTold: { state: DeskState; since: number } | null = null
  /** The calls going on in one's conversations, by conversation: who is in each. */
  const calls = new Map<string, InCall[]>()
  /** Epoch ms when each active DM/group call started (server-synced). */
  const callStartedAt = new Map<string, number>()
  /** The conversations whose call rings here, and who called. */
  const rings = new Map<string, string>()
  /** Who is currently writing in each DM or group conversation, with a 6s auto-expiry timer. */
  const writers = new Map<string, Map<string, ReturnType<typeof setTimeout>>>()
  const wroteAt = new Map<string, number>()
  let sounds: OwnSound[] = []
  /** One's spaces and Récents, as the hub keeps them (shared/spaces.ts orders them). */
  let spaces: SpaceEntry[] = []
  /** Account-synced custom drag-and-drop server rail order. */
  let spaceOrder: string[] = []
  /** The server keeps folders too: it says the order with them (`space_layout`), and hears it so. */
  let keepsFolders = false
  /** True after this account explicitly left the shared official Rooftop hub (synced from Home). */
  let hubLeft = false
  let profiles: Profile[] = []
  let dmPrivacy: DmPrivacy = DEFAULT_DM_PRIVACY
  let friendPrivacy: FriendPrivacy = 'everyone'
  let dmRequests: DmRequest[] = []
  let onDmStart: ((id: string) => void) | undefined
  let inventory: InventorySnapshot = { crates: [], badges: [], early26VoiceMs: 0 }
  const tagged = new Set<(what: Extract<HomeServer, { t: 'tagged' }>) => void>()
  const spaceActivity = new Set<(what: Extract<HomeServer, { t: 'space_activity' }>) => void>()
  const lines = { media: new Set<(with_: string, url: string, token: string, e2ee?: string) => void>(), mls: new Set<(with_: string, op: MlsServerOp) => void>(), e2ee: new Set<(op: E2eeServerOp) => void>(), moved: new Set<(with_: string) => void>(), ring: new Set<(with_: string, from: string) => void>(), opened: new Set<(id: string) => void>(), unring: new Set<(with_: string) => void>() }
  const handlers = { blockRefused: new Set<() => void>(), accepted: new Set<(person: Person) => void>(), change: new Set<(fromServer: boolean) => void>(), note: new Set<(other: string, note: Note) => void>(), edited: new Set<(other: string, note: Note) => void>(), ask: new Set<(person: Person) => void>(), gone: new Set<(id: string, kicked?: boolean) => void>(), error: new Set<(code: HomeError, wait?: number) => void>(), welcome: new Set<() => void>(), spaces: new Set<(hubLeft: boolean) => void>(), spaceLayout: new Set<(layout: SpaceLayout, welcome: boolean) => void>(), reported: new Set<() => void>(), wizz: new Set<(other: string, from: string) => void>(), sound: new Set<(other: string, from: string, sound: Played) => void>(), soundUi: new Set<(other: string, from: string, sound: Played) => void>(), avatar: new Set<(id: string | null) => void>(), revoked: new Set<() => void>(), serverReboot: new Set<(info: { at: number; seconds: number; reason?: string }) => void>(), draft: new Set<(draft: AgentDraft) => void>(), pushTested: new Set<(result: Extract<HomeServer, { t: 'push_tested' }>) => void>(), dmSearchResults: new Set<(res: { with: string; q: string; results: Note[] }) => void>(), searchAllResults: new Set<(res: { q: string; scope: GlobalSearchScope; sort: SearchSort; words: string[]; results: GlobalSearchHit[] }) => void>(), dmPins: new Set<(res: { with: string; notes: Note[] }) => void>(), mutuals: new Set<(res: { person: string; friends: MutualFriend[]; servers: MutualServer[] }) => void>(), lootOpened: new Set<(crate: LootCrate) => void>(), dmE2ee: new Set<(with_: string, enabled: boolean, by: string) => void>(), dmE2eeDowngradeBlocked: new Set<(with_: string, by: string) => void>() }
  let socket: WebSocket | null = null
  let me = ''
  /** Who we were at the last welcome: kept through a cut, as what we write meanwhile is theirs. Signing out forgets it. */
  let owner = ''
  let upload = ''
  let wanted = false
  let welcomed = false
  /** Tries since the server last knew us. */
  const tries = { count: 0 }
  let stopWaiting = (): void => {}
  const PING_EVERY = 10_000
  const PONG_TIMEOUT = 6_000
  let pingTimer: ReturnType<typeof setInterval> | undefined
  let probeTimer: ReturnType<typeof setTimeout> | undefined
  let pongTimer: ReturnType<typeof setTimeout> | undefined
  let pongSupported = false
  let heardAt = 0
  let passRefreshTimer: ReturnType<typeof setTimeout> | undefined
  let passRefreshResolve: ((ok: boolean) => void) | null = null
  let passRefreshSeq = 0
  let pendingPassRefresh = false
  const clearPassRefresh = (): void => {
    passRefreshSeq++
    clearTimeout(passRefreshTimer)
    passRefreshTimer = undefined
    const pending = passRefreshResolve
    passRefreshResolve = null
    pending?.(false)
  }
  const clearHeartbeat = (): void => {
    clearInterval(pingTimer)
    clearTimeout(probeTimer)
    clearTimeout(pongTimer)
    pingTimer = undefined
    probeTimer = undefined
    pongTimer = undefined
    pongSupported = false
  }
  const clearPong = (): void => { clearTimeout(pongTimer); pongTimer = undefined }
  /** A connection that stopped answering is let go at once, not after the browser's close waits a minute on a dead network. */
  const abandon = (ws: WebSocket): void => {
    // Already closed: its own close, with its code, is on its way.
    if (ws.readyState === WebSocket.CLOSED) return
    const lost = ws.onclose
    ws.close()
    lost?.call(ws, new Event('close') as CloseEvent)
  }
  const sendPing = (ws: WebSocket): void => {
    if (socket !== ws || ws.readyState !== WebSocket.OPEN) return
    try {
      ws.send(JSON.stringify({ t: 'ping' } satisfies HomeClient))
    } catch {
      abandon(ws)
      return
    }
    if (pongSupported && !pongTimer) {
      pongTimer = setTimeout(() => {
        pongTimer = undefined
        if (socket === ws) abandon(ws)
      }, PONG_TIMEOUT)
    }
  }
  /** One question at a time, the usual ping's included: a slow line keeps the whole wait it was given. */
  const check = (): void => { if (socket && pongSupported && !pongTimer) sendPing(socket) }
  const startHeartbeat = (ws: WebSocket): void => {
    clearHeartbeat()
    pongSupported = true
    probeTimer = setTimeout(() => { probeTimer = undefined; sendPing(ws) }, 2000)
    pingTimer = setInterval(() => sendPing(ws), PING_EVERY)
  }
  let opened: string | null = null
  let standing: Extract<HomeClient, { t: 'where' }> | null = null
  let lastAddAt = 0
  let lookingNow = true
  let selfStatus: PresenceStatus = 'online'
  let selfManual: PresenceStatus = 'online'
  let selfMood = ''
  let selfMoodEmoji = ''
  let selfMoodUntil: number | undefined = undefined
  let selfAvatar: string | null | undefined = undefined
  let selfDeviceId = ''
  let liveDevices: LiveDevice[] = []
  let pushPhones: PushPhonesCount = { ios: 0, android: 0 }
  let onboardedAt: number | undefined = undefined
  let isStaff = false
  let revokedSignalled = false
  let desiredManual: PresenceStatus = 'online'
  let desiredAutoAway = false
  let pendingMood: { mood: string; moodEmoji?: string | null; moodUntil?: number | null } | null = null
  /** An asked friend waits for the connection: a link can bring one in before it is up. */
  let waiting: HomeClient[] = []
  let version = 0
  /** The note after voice: asked by the server once a call ends, or in answer to a check as one leaves. */
  const rateAsked = new Set<(ask: string, ctx: 'voice' | 'leave') => void>()
  let rateWaiting: ((ask: string | null) => void) | null = null

  const changed = (fromServer = false): void => { version += 1; for (const handler of handlers.change) handler(fromServer) }
  /** Our notes not written yet (`channel` is the conversation), kept on this device as a room's are (net.ts). */
  const OUTBOX = 'rooftop.dmoutbox'
  let outbox: Pending[] = []
  try {
    const kept = typeof localStorage === 'undefined' ? [] : JSON.parse(localStorage.getItem(OUTBOX) ?? '[]') as Pending[]
    if (Array.isArray(kept)) outbox = kept.filter((one) => one && typeof one.nonce === 'string' && typeof one.channel === 'string' && typeof one.text === 'string')
  } catch { /* not ours */ }
  const waits = new Map<string, ReturnType<typeof setTimeout>>()
  const keepOutbox = (): void => {
    if (typeof localStorage === 'undefined') return
    // Never persist unsealed E2EE conversation drafts to localStorage; for already-sealed E2EE
    // entries strip plaintext preview and sensitive metadata so zero E2EE plaintext touches disk.
    const serialized = outbox
      .filter((one) => one.e2ee || !dmE2ee.has(one.channel))
      .map((one) => (one.e2ee ? { ...one, text: '🔒', fileMeta: undefined, persona: undefined } : one))
    try { if (serialized.length) localStorage.setItem(OUTBOX, JSON.stringify(serialized)); else localStorage.removeItem(OUTBOX) } catch { /* memory still has it */ }
  }
  const sealFirst = createSealing({
    seal: () => seals.dm,
    held: (one) => outbox.includes(one) && one.me === owner,
    sealed: (one) => { keepOutbox(); if (one.state === 'sending') post(one); changed() },
    failed: (one) => { one.state = 'failed'; keepOutbox(); changed() },
  })
  const post = (one: Pending): void => {
    clearTimeout(waits.get(one.nonce))
    waits.delete(one.nonce)
    // Not connected: it waits, as whether the conversation is encrypted is only sure once the server said so.
    if (!me) return
    if (!one.e2ee && dmE2ee.has(one.channel)) { sealFirst(one); return }
    const sent = one.e2ee
      ? send({ t: 'say', to: one.channel, text: '', nonce: one.nonce, ...(one.files?.length ? { files: one.files } : {}), ...(one.reply ? { reply: one.reply } : {}), e2ee: one.e2ee })
      : send({ t: 'say', to: one.channel, text: one.text, nonce: one.nonce, ...(one.files?.length ? { files: one.files } : {}), ...(one.fileMeta && Object.keys(one.fileMeta).length ? { fileMeta: one.fileMeta } : {}), ...(one.reply ? { reply: one.reply } : {}), ...(one.persona ? { persona: one.persona } : {}) })
    if (!sent) return
    waits.set(one.nonce, setTimeout(() => {
      waits.delete(one.nonce)
      if (one.state !== 'sending' || !outbox.includes(one)) return
      one.state = 'failed'
      keepOutbox()
      changed()
    }, SEND_WAIT))
  }
  const settle = (nonce: string): void => {
    clearTimeout(waits.get(nonce))
    waits.delete(nonce)
    const before = outbox.length
    outbox = outbox.filter((one) => one.nonce !== nonce)
    if (outbox.length !== before) keepOutbox()
  }
  /** The nonces the server said it took, the last ones (« Envoyer à… » waits on its word). */
  const takenNonces = new Set<string>()
  const took = (nonce: string): void => {
    takenNonces.add(nonce)
    if (takenNonces.size > 200) takenNonces.delete(takenNonces.values().next().value as string)
    settle(nonce)
  }
  const send = (message: HomeClient): boolean => {
    if (!me || socket?.readyState !== WebSocket.OPEN) return false
    socket.send(JSON.stringify(message))
    return true
  }
  /** A call's sound line reads as a sound line, heard again at a click: `heard` still says it is never played on arrival. */
  const shown = (note: Note): Note => (note.heard && !note.sound ? { ...note, sound: note.heard } : note)
  const talk = (id: string): Talk => {
    let found = talks.get(id)
    if (!found) { found = { notes: [], more: false, asking: false }; talks.set(id, found) }
    return found
  }
  const notesQueue = new Map<string, Array<number | null>>()
  const pushNotesReq = (id: string, before: number | null): void => {
    const q = notesQueue.get(id) ?? []
    if (q.length >= 16) q.shift()
    q.push(before)
    notesQueue.set(id, q)
  }
  const sendOpen = (id: string): void => {
    if (send({ t: 'open', with: id })) pushNotesReq(id, null)
  }
  const resolveOlderCursor = (id: string, echoedBefore: number | undefined, notes: readonly Note[]): number | null => {
    const q = notesQueue.get(id)
    if (typeof echoedBefore === 'number') {
      if (q?.length) {
        const idx = q.indexOf(echoedBefore)
        if (idx >= 0) q.splice(0, idx + 1)
        else if (q[0] !== null) q.shift()
        if (!q.length) notesQueue.delete(id)
      }
      return echoedBefore
    }
    if (!q?.length) return null
    while (q.length) {
      const head = q.shift()!
      if (head === null) {
        if (!q.length) notesQueue.delete(id)
        return null
      }
      if (notes.every((n) => n.id < head)) {
        if (!q.length) notesQueue.delete(id)
        return head
      }
    }
    notesQueue.delete(id)
    return null
  }
  const fill = (to: Map<string, Person>, people: Person[]): void => { to.clear(); for (const person of people) to.set(person.id, person) }
  const stopWriting = (conv: string, who?: string): void => {
    const here = writers.get(conv)
    if (!here) return
    if (who !== undefined) {
      clearTimeout(here.get(who))
      here.delete(who)
      if (!here.size) writers.delete(conv)
    } else {
      for (const t of here.values()) clearTimeout(t)
      writers.delete(conv)
    }
  }
  const clearWriters = (who?: string): void => {
    for (const conv of [...writers.keys()]) stopWriting(conv, who)
  }

  function heard(message: HomeServer): void {
    if (!message || typeof message !== 'object' || typeof (message as { t?: unknown }).t !== 'string') return
    clearPong()
    heardAt = performance.now()
    if (message.t === 'pong') { pongSupported = true; return }
    switch (message.t) {
      case 'welcome': {
        // Welcomed again on a line that never closed: the server was replaced, and nothing was missed.
        const same = welcomed && me === message.me
        welcomed = true
        lastAddAt = 0
        me = message.me
        owner = message.me
        upload = message.upload
        // Whether one is at this computer, said again to a server that forgot it with the connection.
        if (deskTold) send({ t: 'desk', state: deskTold.state, ago: deskTold.state === 'unknown' ? 0 : Math.max(0, Date.now() - deskTold.since) })
        tries.count = 0
        if (socket) startHeartbeat(socket)
        fill(friends, message.friends)
        fill(asks, message.asks)
        fill(asked, message.asked)
        fill(blocked, message.blocked ?? [])
        groups.clear()
        for (const group of message.groups ?? []) groups.set(group.id, group)
        drafts.clear()
        for (const d of message.drafts ?? []) if (d.text) drafts.set(d.with, d)
        roomPrefs.clear()
        for (const pref of message.roomPrefs ?? []) {
          if (pref.pinned || pref.notify !== 'all' || pref.until || pref.followed || pref.hidden || pref.visits || pref.lastVisited) {
            roomPrefs.set(pref.room, pref)
          }
        }
        dmPrefs.clear()
        for (const pref of message.dmPrefs ?? []) {
          if (pref.pinned || pref.hidden || pref.muted || pref.mutedUntil) dmPrefs.set(pref.with, pref)
        }
        // Client-pinned E2EE anti-downgrade: UNION server dmE2ee into locally pinned targets so a
        // compromised server omitting `dmE2ee` on `welcome` can NEVER silently downgrade encrypted DMs.
        dmE2ee.clear()
        loadDmToggleTs(message.me)
        for (const pinned of loadDmE2eePins(message.me)) dmE2ee.add(pinned)
        for (const target of message.dmE2ee ?? []) dmE2ee.add(target)
        saveDmE2eePins(message.me)
        onboardedAt = message.onboardedAt
        sounds = message.sounds ?? []
        spaces = message.spaces ?? []
        spaceOrder = Array.isArray(message.spaceOrder) ? message.spaceOrder.filter((s): s is string => typeof s === 'string' && s.length > 0) : []
        hubLeft = message.hubLeft === true
        profiles = message.profiles ?? []
        dmPrivacy = message.dmPrivacy ?? DEFAULT_DM_PRIVACY
        friendPrivacy = message.friendPrivacy ?? 'everyone'
        dmRequests = [...message.dmRequests ?? [], ...message.dmHistory ?? []]
        calls.clear()
        callStartedAt.clear()
        rings.clear()
        clearWriters()
        wroteAt.clear()
        // Back after a cut: what was missed comes with the page asked again.
        const reading = same && opened ? talks.get(opened) : undefined
        talks.clear()
        syncedTalks.clear()
        notesQueue.clear()
        if (reading && opened) talks.set(opened, { notes: reading.notes, more: reading.more, ...(reading.newer ? { newer: true } : {}), asking: false, kept: true })
        selfStatus = message.status ?? 'online'
        selfManual = message.manual ?? 'online'
        selfMood = message.mood ?? ''
        selfMoodEmoji = message.moodEmoji ?? ''
        selfMoodUntil = message.moodUntil
        selfAvatar = message.avatar !== undefined ? message.avatar : undefined
        selfDeviceId = message.deviceId ?? ''
        liveDevices = message.devices ?? []
        pushPhones = message.pushPhones ?? { ios: 0, android: 0 }
        isStaff = message.staff === true
        if (message.inventory) inventory = message.inventory
        revokedSignalled = false
        if (opened) sendOpen(opened)
        if (standing) send(standing)
        send({ t: 'looking', on: lookingNow })
        // Re-apply an explicit status or auto-away chosen on this device if the server lost our only socket during a blip.
        if (selfManual === 'online' && desiredManual !== 'online') {
          selfManual = desiredManual
          selfStatus = desiredManual
          send({ t: 'presence', status: desiredManual })
        } else {
          desiredManual = selfManual
          if (desiredAutoAway && selfManual === 'online') send({ t: 'presence', status: 'away', auto: true })
        }
        if (pendingMood !== null) {
          selfMood = pendingMood.mood
          if (pendingMood.moodEmoji !== undefined) selfMoodEmoji = pendingMood.moodEmoji ?? ''
          if (pendingMood.moodUntil !== undefined) selfMoodUntil = pendingMood.moodUntil ?? undefined
          send({ t: 'presence', mood: pendingMood.mood, ...(pendingMood.moodEmoji !== undefined ? { moodEmoji: pendingMood.moodEmoji } : {}), ...(pendingMood.moodUntil !== undefined ? { moodUntil: pendingMood.moodUntil } : {}) })
          pendingMood = null
        }
        for (const held of waiting) {
          if (held.t === 'add') lastAddAt = Date.now()
          send(held)
        }
        waiting = []
        // What we wrote while the connection was down goes now; another account's words never do.
        outbox = outbox.filter((one) => one.me === me)
        keepOutbox()
        for (const one of outbox) if (goesAgain(one)) { one.state = 'sending'; post(one) }
        if (pendingPassRefresh) {
          pendingPassRefresh = false
          void runPassRefresh()
        }
        keepsFolders = !!message.spaceLayout
        for (const handler of handlers.spaces) handler(hubLeft)
        if (message.spaceLayout) for (const handler of handlers.spaceLayout) handler(message.spaceLayout, true)
        for (const handler of handlers.welcome) handler()
        break
      }
      case 'self':
        selfStatus = message.status
        selfManual = message.manual
        desiredManual = message.manual
        selfMood = message.mood ?? ''
        selfMoodEmoji = message.moodEmoji ?? ''
        selfMoodUntil = message.moodUntil
        if (message.avatar !== undefined) {
          selfAvatar = message.avatar
          for (const handler of handlers.avatar) handler(selfAvatar)
        }
        break
      case 'blocked':
        fill(blocked, message.blocked)
        break
      case 'dm_pref': {
        const p = message.pref
        if (!p.pinned && !p.hidden && !p.muted && !p.mutedUntil) dmPrefs.delete(p.with)
        else dmPrefs.set(p.with, p)
        break
      }
      case 'dm_e2ee': {
        if (message.enabled) {
          localDisabledDmE2ee.delete(message.with)
          dmE2ee.add(message.with)
          saveDmE2eePins(me)
          // Advance monotonic watermark on verified signed enables so replaying an older disable is blocked.
          if (typeof message.ts === 'number' && message.deviceId && message.sig && dmToggleVerifier) {
            const enableProof = { deviceId: message.deviceId, ts: message.ts, sig: message.sig }
            const checkEnable = dmToggleVerifier(message.with, message.by, true, enableProof)
            const targetId = message.with
            const enableTs = message.ts
            const accountId = me
            if (checkEnable instanceof Promise) {
              void checkEnable.then((ok) => { if (ok) recordDmToggleTs(accountId, targetId, enableTs) }, () => undefined)
            } else if (checkEnable) {
              recordDmToggleTs(accountId, targetId, enableTs)
            }
          }
          for (const handler of handlers.dmE2ee) handler(message.with, true, message.by)
          break
        }
        // Fail-closed disable anti-downgrade and anti-replay: accept disabling a pinned encrypted DM
        // ONLY when initiated locally on this device OR authenticated by a participant's Ed25519 toggle
        // signature with a timestamp strictly newer than the last accepted toggle for this conversation.
        if (message.by === me && localDisabledDmE2ee.delete(message.with)) {
          dmE2ee.delete(message.with)
          saveDmE2eePins(me)
          if (typeof message.ts === 'number' && Math.abs(Date.now() - message.ts) <= 24 * 60 * 60 * 1000) {
            recordDmToggleTs(me, message.with, message.ts)
          }
          for (const handler of handlers.dmE2ee) handler(message.with, false, message.by)
          break
        }
        if (!dmE2ee.has(message.with)) {
          for (const handler of handlers.dmE2ee) handler(message.with, false, message.by)
          break
        }
        const proof = { deviceId: message.deviceId, ts: message.ts, sig: message.sig }
        const prevTs = dmToggleTs.get(message.with) ?? 0
        const applyDisableResult = (verified: boolean): void => {
          if (verified) {
            dmE2ee.delete(message.with)
            saveDmE2eePins(me)
            recordDmToggleTs(me, message.with, message.ts)
            for (const handler of handlers.dmE2ee) handler(message.with, false, message.by)
            changed()
          } else {
            // Keep locally pinned and warn loudly against unsigned/replayed server downgrade.
            for (const handler of handlers.dmE2eeDowngradeBlocked) handler(message.with, message.by)
            changed()
          }
        }
        if (typeof message.ts !== 'number' || message.ts <= prevTs) {
          applyDisableResult(false)
          break
        }
        if (dmToggleVerifier) {
          const check = dmToggleVerifier(message.with, message.by, false, proof)
          if (check instanceof Promise) {
            void check.then(applyDisableResult, () => applyDisableResult(false))
          } else {
            applyDisableResult(check)
          }
        } else {
          // Without an active cryptographic verifier, never let an unsigned remote server frame unpin E2EE.
          applyDisableResult(false)
        }
        break
      }
      case 'space_layout':
        for (const handler of handlers.spaceLayout) handler(message, false)
        break
      case 'spaces':
        spaces = message.list
        if (Array.isArray(message.spaceOrder)) {
          spaceOrder = message.spaceOrder.filter((s): s is string => typeof s === 'string' && s.length > 0)
        }
        hubLeft = message.hubLeft === true
        for (const handler of handlers.spaces) handler(hubLeft)
        break
      case 'profiles':
        profiles = message.profiles
        break
      case 'privacy':
        dmPrivacy = message.dmPrivacy
        friendPrivacy = message.friendPrivacy
        break
      case 'dm_requests':
        dmRequests = [...message.requests, ...message.dmHistory ?? []]
        if (message.start) {
          const start = message.start
          dmRequests = [...dmRequests.filter(r => r.from !== start.from), start]
          onDmStart?.(start.from)
        }
        break
      case 'inventory':
        inventory = message.inventory
        break
      case 'loot_opened':
        inventory = message.inventory
        for (const handler of handlers.lootOpened) handler(message.crate)
        break
      case 'devices':
        liveDevices = message.devices
        break
      case 'push_phones':
        pushPhones = { ios: message.ios, android: message.android }
        break
      case 'push_tested':
        for (const handler of handlers.pushTested) handler(message)
        break
      case 'draft': {
        const d: AgentDraft = { with: message.with, text: message.text, ...(message.reply ? { reply: message.reply } : {}), at: message.at }
        if (d.text) drafts.set(d.with, d)
        else drafts.delete(d.with)
        for (const handler of handlers.draft) handler(d)
        break
      }
      case 'roompref': {
        const p = message.pref
        if (!p.pinned && p.notify === 'all' && !p.until && !p.followed && !p.hidden && !p.visits && !p.lastVisited) roomPrefs.delete(p.room)
        else roomPrefs.set(p.room, p)
        break
      }
      case 'revoked':
        wanted = false
        clearHeartbeat()
        stopWaiting()
        if (!revokedSignalled) {
          revokedSignalled = true
          for (const handler of handlers.revoked) handler()
        }
        return
      case 'server_reboot':
        for (const handler of handlers.serverReboot) handler({ at: message.at, seconds: message.seconds, reason: message.reason })
        return
      case 'person':
        if (message.as === 'friend') {
          lastAddAt = 0
          const accepted = asked.delete(message.person.id)
          asks.delete(message.person.id)
          dmRequests = dmRequests.filter(r => r.from !== message.person.id)
          friends.set(message.person.id, message.person)
          if (!message.person.online) clearWriters(message.person.id)
          if (accepted) for (const handler of handlers.accepted) handler(message.person)
        }
        else if (message.as === 'ask') { asks.set(message.person.id, message.person); for (const handler of handlers.ask) handler(message.person) }
        else { lastAddAt = 0; asked.set(message.person.id, message.person) }
        break
      case 'gone':
        // Keep client-side dmE2ee pin & toggle watermark: an unsigned server `gone`
        // frame MUST NOT clear anti-downgrade E2EE pins.
        dmRequests = dmRequests.filter(r => r.from !== message.id || r.mode === 'history')
        friends.delete(message.id); asks.delete(message.id); asked.delete(message.id); talks.delete(message.id); notesQueue.delete(message.id); localDisabledDmE2ee.delete(message.id)
        stopWriting(message.id); clearWriters(message.id)
        for (const handler of handlers.gone) handler(message.id)
        break
      case 'note': {
        if (message.note.nonce && message.note.from === me) took(message.note.nonce)
        stopWriting(message.with, message.note.from)
        const note = shown(message.note)
        const found = talk(message.with)
        // Away from the present (an `around` slice): newer live notes wait under Jump to present.
        if (!found.newer && !found.notes.some((one) => one.id === note.id)) found.notes.push(note)
        const friend = friends.get(message.with) ?? groups.get(message.with)
        // A sound played to a call or a discreet group system line never waits to be read, as the server counts it.
        if (friend && note.from !== me && !note.heard && !note.system) friend.unread += 1
        for (const handler of handlers.note) handler(message.with, note)
        break
      }
      case 'notes': {
        const found = talk(message.with)
        if (typeof message.around === 'number') {
          const hasTarget = message.notes.some((n) => n.id === message.around)
          if (found.askingAround === message.around) found.askingAround = undefined
          if (hasTarget || message.notes.length > 0) {
            found.notes = message.notes.map(shown).sort((one, other) => one.id - other.id)
            found.more = message.more
            found.newer = Boolean(message.newer)
            syncedTalks.add(message.with)
          } else if (found.notes.length === 0) {
            // Deleted target on an uncached DM: never leave the thread blank; fetch latest page.
            sendOpen(message.with)
          }
          found.around = { id: message.around, found: hasTarget }
          found.asking = false
          break
        }
        if (typeof message.after === 'number' && found.newer) {
          if (found.notes.at(-1)?.id === message.after) {
            const known = new Set(found.notes.map((note) => note.id))
            found.notes = [...found.notes, ...message.notes.filter((note) => !known.has(note.id)).map(shown)].sort((one, other) => one.id - other.id)
            found.newer = Boolean(message.newer)
          }
          found.asking = false
          break
        }
        const hadPlainOpen = notesQueue.get(message.with)?.[0] === null
        const olderCursor = resolveOlderCursor(message.with, message.before, message.notes)
        if (olderCursor !== null) {
          // Only merge an older page when its `before` cursor still matches the current oldest note;
          // otherwise a fresh `open` replaced the window and merging would leave a permanent gap.
          if (found.notes[0]?.id === olderCursor) {
            const known = new Set(found.notes.map((note) => note.id))
            found.notes = [...message.notes.filter((note) => !known.has(note.id)).map(shown), ...found.notes].sort((one, other) => one.id - other.id)
            found.more = message.more
          }
        } else {
          // Distinguish a stale earlier plain `open` from an older Home server that ignored `around`:
          // if `hadPlainOpen` is true, an `around` reply is still behind it on the FIFO socket;
          // if `hadPlainOpen` is false, this plain reply IS the older server's response -> accept & fall back to `older()`.
          if (found.askingAround && !message.notes.some((n) => n.id === found.askingAround)) {
            if (hadPlainOpen) {
              if (found.notes.length === 0 && message.notes.length > 0) {
                found.notes = message.notes.map(shown).sort((one, other) => one.id - other.id)
                found.more = message.more
              }
              found.asking = true
              break
            }
            found.askingAround = undefined
          } else if (found.askingAround && message.notes.some((n) => n.id === found.askingAround)) {
            found.askingAround = undefined
          }
          const page = message.notes.map(shown).sort((one, other) => one.id - other.id)
          const kept = found.kept
          // Reading further up when the server was replaced: the page joins what is on screen, which stays where it is.
          if (kept && found.newer) { syncedTalks.add(message.with); break }
          const from = page[0]?.id
          if (kept && from !== undefined && found.notes.some((note) => note.id === from)) found.notes = [...found.notes.filter((note) => note.id < from), ...page]
          else { found.notes = page; found.more = message.more }
          found.newer = false
          found.around = undefined
          syncedTalks.add(message.with)
        }
        found.asking = Boolean(found.askingAround) || Boolean(notesQueue.get(message.with)?.some((x) => x !== null))
        break
      }
      case 'edited': {
        const editedNote = shown(message.note)
        const found = talks.get(message.with)
        if (found) found.notes = found.notes.map((note) => (note.id === message.note.id ? editedNote : note))
        const pins = dmPinsCache.get(message.with)
        if (pins?.some((note) => note.id === message.note.id)) dmPinsCache.set(message.with, pins.map((note) => (note.id === message.note.id ? editedNote : note)))
        for (const handler of handlers.edited) handler(message.with, editedNote)
        break
      }
      case 'unnoted': {
        const found = talks.get(message.with)
        if (found) found.notes = found.notes.filter((note) => note.id !== message.id)
        const pins = dmPinsCache.get(message.with)
        if (pins?.some((note) => note.id === message.id)) dmPinsCache.set(message.with, pins.filter((note) => note.id !== message.id))
        break
      }
      case 'reported':
        for (const handler of handlers.reported) handler()
        return
      case 'read': {
        const friend = friends.get(message.with) ?? groups.get(message.with)
        if (friend) friend.unread = typeof message.unread === 'number' ? message.unread : 0
        if (typeof message.upTo === 'number') dmReadUpTo.set(message.with, message.upTo)
        break
      }
      case 'dm_search_results':
        for (const handler of handlers.dmSearchResults) handler({ with: message.with, q: message.q, results: message.results.map(shown) })
        return
      case 'search_all_results':
        for (const handler of handlers.searchAllResults) {
          handler({
            q: message.q,
            scope: message.scope,
            sort: message.sort,
            words: message.words,
            results: message.results.map((hit) => ({
              ...hit,
              ...(hit.files?.length ? { files: hit.files.map((file) => ({ ...file, url: fileUrl(front, file.id) })) } : {}),
            })),
          })
        }
        return
      case 'dm_pinned': {
        const found = talks.get(message.with)
        if (found) {
          found.notes = found.notes.map((n) => (n.id === message.id ? { ...n, ...(message.on ? { pinned: true } : { pinned: undefined }) } : n))
        }
        const cached = dmPinsCache.get(message.with)
        if (cached) {
          if (message.on) {
            const note = found?.notes.find((n) => n.id === message.id)
            // One said before the pages held here: only the server has it.
            if (!note) send({ t: 'dm_pins', with: message.with })
            else if (!cached.some((n) => n.id === note.id)) dmPinsCache.set(message.with, [note, ...cached])
          } else {
            dmPinsCache.set(message.with, cached.filter((n) => n.id !== message.id))
          }
        }
        break
      }
      case 'dm_pins':
        dmPinsCache.set(message.with, message.notes.map(shown))
        for (const handler of handlers.dmPins) handler({ with: message.with, notes: dmPinsCache.get(message.with)! })
        break
      case 'mutuals':
        mutualsCache.set(message.person, { profileBanner: message.profileBanner, friends: message.friends, servers: message.servers })
        for (const handler of handlers.mutuals) handler({ person: message.person, friends: message.friends, servers: message.servers })
        break
      case 'group':
        groups.set(message.group.id, message.group)
        if (message.open) for (const handler of lines.opened) handler(message.group.id)
        break
      case 'ungroup':
        // Keep client-side dmE2ee pin & toggle watermark on unsigned server `ungroup`.
        groups.delete(message.id); talks.delete(message.id); notesQueue.delete(message.id); calls.delete(message.id); callStartedAt.delete(message.id); rings.delete(message.id); stopWriting(message.id)
        for (const handler of handlers.gone) handler(message.id, !!message.kicked)
        break
      case 'sounds':
        sounds = message.sounds
        break
      case 'call':
        if (message.people.length) {
          const hadCall = calls.has(message.with)
          calls.set(message.with, message.people)
          if (typeof message.startedAt === 'number' && Number.isFinite(message.startedAt) && message.startedAt > 0) {
            callStartedAt.set(message.with, message.startedAt)
          } else if (!hadCall) {
            callStartedAt.delete(message.with)
          }
        } else {
          calls.delete(message.with)
          callStartedAt.delete(message.with)
          rings.delete(message.with)
        }
        break
      case 'ring':
        rings.set(message.with, message.from)
        for (const handler of lines.ring) handler(message.with, message.from)
        break
      case 'tagged':
        for (const handler of tagged) handler(message)
        break
      case 'space_activity':
        for (const handler of spaceActivity) handler(message)
        break
      case 'unring':
        rings.delete(message.with)
        for (const handler of lines.unring) handler(message.with)
        break
      case 'media':
        for (const handler of lines.media) handler(message.with, message.url, message.token, message.e2eeSuite)
        return
      case 'mls': {
        const { t: _t, with: conv, ...op } = message
        for (const handler of lines.mls) handler(conv, op)
        return
      }
      case 'e2ee': {
        const { t: _t, ...op } = message
        for (const handler of lines.e2ee) handler(op)
        return
      }
      case 'moved':
        for (const handler of lines.moved) handler(message.with)
        break
      case 'wizz':
        // In a group the server says who shook it; between friends it is the friend.
        for (const handler of handlers.wizz) handler(message.with, message.from ?? message.with)
        break
      case 'sound':
        for (const handler of handlers.sound) handler(message.with, message.from, message.sound)
        break
      case 'sound_ui':
        for (const handler of handlers.soundUi) handler(message.with, message.from, message.sound)
        break
      case 'typing': {
        if (message.from === me) return
        const here = writers.get(message.with) ?? new Map<string, ReturnType<typeof setTimeout>>()
        writers.set(message.with, here)
        clearTimeout(here.get(message.from))
        here.set(message.from, setTimeout(() => { stopWriting(message.with, message.from); changed() }, 6000))
        break
      }
      case 'reactions': {
        const said = talks.get(message.with)?.notes.find((note) => note.id === message.note)
        if (said) said.reactions = message.reactions
        break
      }
      case 'staff':
        isStaff = message.staff === true
        break
      case 'error': {
        const refused = message.nonce ? outbox.find((one) => one.nonce === message.nonce) : undefined
        if (refused) {
          clearTimeout(waits.get(refused.nonce))
          waits.delete(refused.nonce)
          refused.state = 'failed'
          refused.refused = message.code
          keepOutbox()
          break
        }
        if (message.nonce?.startsWith(BLOCK_NONCE)) { for (const handler of handlers.blockRefused) handler(); break }
        for (const handler of handlers.error) handler(message.code, message.wait)
        break
      }
      case 'refused':
        return
      case 'rate_ask':
        if (message.ctx === 'leave' && rateWaiting) { rateWaiting(message.ask); return }
        for (const handler of rateAsked) handler(message.ask, message.ctx)
        return
      case 'rate_none':
        rateWaiting?.(null)
        return
    }
    changed(true)
  }

  async function connect(): Promise<void> {
    if (!wanted || socket) return
    const pass = await getPass().catch(() => null)
    if (!wanted || socket) return
    if (!pass) return again()
    const made = new WebSocket(`${front.replace(/^http/, 'ws')}/api/home`)
    socket = made
    welcomed = false
    made.onopen = () => {
      const device = getDevice?.()
      made.send(JSON.stringify({ t: 'hello', pass, ...(device ? { device } : {}) } satisfies HomeClient))
    }
    made.onmessage = (event) => { try { heard(JSON.parse(String(event.data)) as HomeServer) } catch (error) { console.warn('[home]', error) } }
    made.onclose = (event) => {
      if (socket !== made) return
      clearHeartbeat()
      clearPassRefresh()
      socket = null
      welcomed = false
      me = ''
      // What was on its way goes again with the next connection.
      for (const one of waits.values()) clearTimeout(one)
      waits.clear()
      notesQueue.clear()
      for (const one of talks.values()) one.asking = false
      clearWriters()
      wroteAt.clear()
      changed()
      if (event.code === 4002) {
        wanted = false
        if (!revokedSignalled) {
          revokedSignalled = true
          for (const handler of handlers.revoked) handler()
        }
        return
      }
      again()
    }
  }
  if (typeof addEventListener === 'function') {
    addEventListener('online', () => {
      if (wanted && !socket) { stopWaiting(); tries.count = 0; void connect() }
      else if (me && socket?.readyState === WebSocket.OPEN) sendPing(socket)
    })
    addEventListener('offline', () => {
      if (me && socket?.readyState === WebSocket.OPEN) sendPing(socket)
    })
  }
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) return
      if (wanted && !socket) { stopWaiting(); tries.count = 0; void connect() }
      else if (me && socket?.readyState === WebSocket.OPEN) sendPing(socket)
    })
  }
  function again(): void {
    if (!wanted) return
    stopWaiting()
    stopWaiting = whenBack(front, tries, () => void connect())
  }

  const runPassRefresh = (): Promise<boolean> => {
    clearPassRefresh()
    const ws = socket
    const sessionMe = me
    if (!wanted) return Promise.resolve(false)
    if (!ws || ws.readyState !== WebSocket.OPEN || !sessionMe) {
      // Connection is mid-handshake or reconnecting with an earlier pass: refresh as soon as `welcome` arrives.
      pendingPassRefresh = true
      return Promise.resolve(false)
    }
    pendingPassRefresh = false
    const seq = passRefreshSeq
    const delays = [1500, 4000, 8000]
    const attempt = async (idx: number): Promise<boolean> => {
      if (seq !== passRefreshSeq || !wanted || socket !== ws || ws.readyState !== WebSocket.OPEN || me !== sessionMe) return false
      const pass = await getPass().catch(() => null)
      if (seq !== passRefreshSeq || !wanted || socket !== ws || ws.readyState !== WebSocket.OPEN || me !== sessionMe) return false
      if (pass) {
        ws.send(JSON.stringify({ t: 'hello', pass } satisfies HomeClient))
        return true
      }
      const wait = delays[idx]
      if (wait === undefined) {
        // Last resort after bounded retries on an open socket: reconnect cleanly with a fresh pass.
        ws.close()
        return false
      }
      return new Promise<boolean>((resolve) => {
        passRefreshResolve = resolve
        passRefreshTimer = setTimeout(() => {
          passRefreshTimer = undefined
          if (passRefreshResolve === resolve) passRefreshResolve = null
          void attempt(idx + 1).then(resolve)
        }, wait)
      })
    }
    return attempt(0)
  }

  return {
    friends, asks, asked, blocked, groups, calls, callStartedAt, rings,
    get sounds() { return sounds },
    /** One's spaces then Récents, as the hub orders them. */
    get spaces(): readonly SpaceEntry[] { return spaces },
    /** True after this account explicitly left the shared official Rooftop hub. */
    get hubLeft(): boolean { return hubLeft },
    /** Optimistically reflect leaving the shared official hub before the server `spaces` broadcast arrives. */
    markHubLeft(): void {
      hubLeft = true
      spaces = spaces.filter((s) => s.slug !== 'hub')
      changed()
    },
    /** Optimistically clear the left-hub flag when the user explicitly chooses to rejoin the official hub. */
    clearHubLeft(): void {
      if (!hubLeft) return
      hubLeft = false
      changed()
    },
    /** Explicitly join a public server from Discover so it is persisted to the synced space list immediately (including regional hosts). */
    joinSpace(slug: string): void {
      const clean = slug.trim().toLowerCase().slice(0, 96)
      if (!clean || clean === 'hub') return
      const msg: HomeClient = { t: 'space_join', slug: clean }
      if (!send(msg)) waiting.push(msg)
    },
    /** Take a server one is no longer in off the user's synced space list (shared/home.ts `space_drop`). */
    dropSpace(slug: string): void {
      const clean = slug.trim().slice(0, 64)
      if (!clean) return
      spaces = spaces.filter((s) => s.slug !== clean)
      const msg: HomeClient = { t: 'space_drop', slug: clean }
      if (!send(msg)) waiting.push(msg)
      changed()
    },
    /** Mark every readable text channel of a space as read without switching to it (shared/home.ts `space_read`). */
    markSpaceRead(slug: string): boolean {
      const clean = slug.trim().toLowerCase().slice(0, 64)
      if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(clean)) return false
      spaces = spaces.map((s) => (s.slug.toLowerCase() === clean ? { ...s, unread: undefined, mentions: undefined } : s))
      const msg: HomeClient = { t: 'space_read', slug: clean }
      if (!send(msg)) waiting.push(msg)
      changed()
      return true
    },
    get keepsFolders(): boolean { return keepsFolders },
    /** The order and the folders together, instead of `setSpaceOrder`, for a server that keeps folders. */
    saveSpaceLayout(order: string[], folders: SpaceFolder[]): void { send({ t: 'space_layout', order, folders }) },
    get spaceOrder(): readonly string[] { return spaceOrder },
    /** Persist and sync the user's custom server rail order across all devices (shared/home.ts `space_order`). */
    setSpaceOrder(order: string[]): void {
      const clean = [...new Set(order.map((s) => s.trim().toLowerCase()).filter((s) => /^[a-z0-9][a-z0-9-]{0,63}$/.test(s)))].slice(0, 100)
      spaceOrder = clean
      const msg: HomeClient = { t: 'space_order', order: clean }
      if (!send(msg)) waiting.push(msg)
    },
    get profiles(): readonly Profile[] { return profiles },
    saveProfile(profile: ProfileInput): boolean { return send({ t: 'profile_save', profile }) },
    get front() { return front },
    get me() { return me },
    /** Whose words and lines are ours: `me`, kept through a cut, and empty once signed out. */
    get owner() { return owner },
    get connected() { return !!me },
    /** Make sure the front desk still answers, without waiting for the next ping. */
    check,
    /** When the front desk last said anything, by `performance.now()`; 0 before it did. */
    get heardAt() { return heardAt },
    /** Signed in here, be its line up or cut for a moment: `me` is empty while it is cut. */
    get signedIn() { return wanted },
    /** True only when the current front-desk WebSocket is open and has completed `welcome` authentication. */
    get live() { return welcomed && socket?.readyState === WebSocket.OPEN },
    /** True when this account currently belongs to Rooftop Team (`users.view`). */
    get staff(): boolean { return isStaff },
    get status(): PresenceStatus { return selfStatus },
    get manualStatus(): PresenceStatus { return selfManual },
    get mood(): string { return selfMood },
    get moodEmoji(): string { return selfMoodEmoji },
    get moodUntil(): number | undefined { return selfMoodUntil },
    /** Canonical account avatar hash from the front desk (null when none, undefined on older servers). */
    get avatarId(): string | null | undefined { return selfAvatar },
    /** Current live session identifier on the front desk. */
    get deviceId(): string { return selfDeviceId },
    /** Live connected devices for this account right now. */
    get devices(): LiveDevice[] { return liveDevices },
    /** Active default profile display name (empty when not loaded yet). */
    get displayName(): string { return profiles.find((p) => p.id === DEFAULT_PROFILE_ID)?.name || '' },
    /** Goes up with each change: a screen knows when to draw again. */
    get version() { return version },
    start(): void { clearPassRefresh(); wanted = true; revokedSignalled = false; void connect() },
    /** Re-send a freshly minted ES256 pass on the open socket (e.g. after changing @handle) without dropping calls. */
    refreshPass: runPassRefresh,
    stop(): void { wanted = false; welcomed = false; lastAddAt = 0; pendingPassRefresh = false; clearHeartbeat(); clearPassRefresh(); stopWaiting(); const closing = socket; socket = null; me = ''; owner = ''; isStaff = false; onboardedAt = undefined; spaces = []; hubLeft = false; calls.clear(); callStartedAt.clear(); rings.clear(); blocked.clear(); mutualsCache.clear(); roomPrefs.clear(); dmPrefs.clear(); dmE2ee.clear(); profiles = []; dmPrivacy = DEFAULT_DM_PRIVACY; friendPrivacy = 'everyone'; dmRequests = []; inventory = { crates: [], badges: [], early26VoiceMs: 0 }; selfStatus = 'online'; selfManual = 'online'; desiredManual = 'online'; desiredAutoAway = false; selfMood = ''; selfMoodEmoji = ''; selfMoodUntil = undefined; selfAvatar = undefined; selfDeviceId = ''; liveDevices = []; pendingMood = null; closing?.close() },
    add(name: string): void { const message: HomeClient = { t: 'add', name }; if (send(message)) lastAddAt = Date.now(); else waiting.push(message) },
    /** True shortly after `add(...)` was sent, so unrelated Home `slow` errors never surface as friend-request limits. */
    get hasPendingAdd(): boolean { return lastAddAt > 0 && Date.now() - lastAddAt < 15_000 },
    clearPendingAdd(): void { lastAddAt = 0 },
    /** The server asks for the note after voice (a call of one's own, here; a room's comes on the place's connection). */
    onRateAsk(handler: (ask: string, ctx: 'voice' | 'leave') => void): () => void { rateAsked.add(handler); return () => rateAsked.delete(handler) },
    /** Leaving: whether the server asks for the note now. Never waits more than `within`; null when it does not ask, or is not there. */
    rateCheck(within = 1500): Promise<string | null> {
      return new Promise((resolve) => {
        if (rateWaiting || !send({ t: 'rate_check' })) return resolve(null)
        const timer = setTimeout(() => { rateWaiting = null; resolve(null) }, within)
        rateWaiting = (ask) => { clearTimeout(timer); rateWaiting = null; resolve(ask) }
      })
    },
    /** A note, or the card let go: false when the connection is down. */
    rate(message: RateClient): boolean { return send(message) },
    accept(id: string): void { send({ t: 'accept', id }) },
    remove(id: string): void { send({ t: 'remove', id }) },
    /** An account's id, or `name:<verified handle>` for someone who is no friend. False when the connection is down. */
    block(id: string, on: boolean): boolean { return send({ t: 'block', id, on, nonce: `${BLOCK_NONCE}${newNonce()}` }) },
    /** Tell whoever runs Rooftop about someone, or one of their messages to me: false when the connection is down. */
    report(id: string, why: ReportWhy, note?: number, detail?: string): boolean {
      return send({ t: 'report', why, with: id, ...(note !== undefined ? { note } : {}), ...(detail ? { detail } : {}) })
    },
    say(to: string, text: string, files?: string[], reply?: number, persona?: MessagePersona, extras?: SayExtras): void {
      wroteAt.delete(to)
      const one: Pending = { nonce: extras?.nonce ?? newNonce(), channel: to, text: extras?.e2ee ? (text || '🔒') : text, ...(files?.length ? { files } : {}), ...(extras?.fileMeta && Object.keys(extras.fileMeta).length ? { fileMeta: extras.fileMeta } : {}), ...(reply ? { reply } : {}), ...(persona ? { persona } : {}), ...(extras?.e2ee ? { e2ee: extras.e2ee } : {}), at: Date.now(), state: 'sending', me: owner }
      outbox.push(one)
      keepOutbox()
      post(one)
      changed()
    },
    /** Our notes of a conversation not written yet, oldest first. */
    pending(to: string): Pending[] { return outbox.filter((one) => one.channel === to) },
    retry(nonce: string): void {
      const one = outbox.find((item) => item.nonce === nonce)
      if (!one) return
      delete one.refused
      one.state = 'sending'
      keepOutbox()
      post(one)
      changed()
    },
    drop(nonce: string): void { settle(nonce); changed() },
    taken(nonce: string): boolean { return takenNonces.has(nonce) },
    /** Signal that we are writing in this DM or group (throttled to once every 3s). */
    writing(to: string): void {
      const now = Date.now()
      if (now - (wroteAt.get(to) ?? 0) < 3000) return
      if (send({ t: 'typing', to })) wroteAt.set(to, now)
    },
    /** Account ids currently typing in this DM or group conversation. */
    typing(with_: string): string[] { return [...(writers.get(with_)?.keys() ?? [])] },
    /** A sound of the soundbox sent in a conversation; `call`, played to its call already; `streamed`, audio already cast live over WebRTC. */
    sound(to: string, played: Played, call = false, streamed = false): boolean { return send({ t: 'say', to, text: '', sound: played, ...(call ? { call: true as const } : {}), ...(streamed ? { streamed: true } : {}) }) },
    /** A group with this friend and these, or these added to the group. */
    group(from: string, add: string[], name?: string, icon?: string): boolean {
      return send({ t: 'group', with: from, add, ...(name ? { name } : {}), ...(icon ? { icon } : {}) })
    },
    leaveGroup(id: string): void { send({ t: 'leavegroup', group: id }) },
    kickGroup(id: string, who: string): void { send({ t: 'kickgroup', group: id, who }) },
    transferGroup(id: string, to: string): void { send({ t: 'transfergroup', group: id, to }) },
    nameGroup(id: string, name?: string, icon?: string | null): void {
      send({ t: 'namegroup', group: id, ...(name !== undefined ? { name } : {}), ...(icon !== undefined ? { icon } : {}) })
    },
    iconGroup(id: string, icon: string | null): void { send({ t: 'icongroup', group: id, icon }) },
    keepSound(file: string, name: string, emoji?: string): void { send({ t: 'sound', file, name, ...(emoji ? { emoji } : {}) }) },
    dropSound(file: string): void { send({ t: 'unsound', file }) },
    /** In the call of a conversation (null: out of it), as the voice says it (voice/types.ts, a line). */
    voice(with_: string | null, state?: { muted: boolean; deafened: boolean; listen?: boolean; cam?: boolean; screen?: boolean; layers?: string; noClips?: true; recording?: true; resume?: boolean }): boolean {
      return send(with_ && state ? { t: 'voice', with: with_, ...state } : { t: 'voice', with: null })
    },
    media(with_: string): boolean { return send({ t: 'media', with: with_ }) },
    mls(with_: string, op: MlsClientOp): boolean { return send({ t: 'mls', with: with_, ...op }) },
    e2ee(op: E2eeClientOp): boolean { return send({ t: 'e2ee', ...op }) },
    /** Whether opt-in post-quantum E2EE is currently enabled for new messages in this DM or group. */
    isDmE2eeEnabled(with_: string): boolean { return dmE2ee.has(with_) },
    /** Toggle opt-in post-quantum E2EE for new messages in this DM or group (client-pinned + signed proof). */
    setDmE2ee(with_: string, enabled: boolean, proof?: { deviceId: string; ts: number; sig: string }): void {
      if (enabled) {
        localDisabledDmE2ee.delete(with_)
        dmE2ee.add(with_)
      } else {
        localDisabledDmE2ee.add(with_)
        dmE2ee.delete(with_)
      }
      saveDmE2eePins(me)
      recordDmToggleTs(me, with_, proof?.ts ?? Date.now())
      const msg: HomeClient = { t: 'dm_e2ee', with: with_, enabled, ...(proof ? proof : {}) }
      if (!send(msg)) waiting.push(msg)
      changed()
    },
    /** Register cryptographic verifier for remote `dm_e2ee` disable frames (prevents unsigned server downgrades). */
    setDmToggleVerifier(
      fn: ((
        with_: string,
        by: string,
        enabled: boolean,
        proof?: { deviceId?: string; ts?: number; sig?: string },
      ) => boolean | Promise<boolean>) | null,
    ): void {
      dmToggleVerifier = fn
    },
    decline(with_: string): void { rings.delete(with_); send({ t: 'decline', with: with_ }); changed() },
    ring(with_: string, target?: string): boolean { return send({ t: 'ring', with: with_, ...(target ? { target } : {}) }) },
    get dmPrivacy(): DmPrivacy { return dmPrivacy },
    get friendPrivacy(): FriendPrivacy { return friendPrivacy },
    startDm(name: string): void { send({ t: 'dm_start', name }) },
    onDmStart(handler: (id: string) => void): void { onDmStart = handler },
    get dmRequests(): readonly DmRequest[] { return dmRequests },
    setPrivacy(patch: { dmPrivacy?: DmPrivacy; friendPrivacy?: FriendPrivacy }): void {
      if (patch.dmPrivacy) dmPrivacy = patch.dmPrivacy
      if (patch.friendPrivacy) friendPrivacy = patch.friendPrivacy
      const msg: HomeClient = { t: 'set_privacy', ...(patch.dmPrivacy ? { dmPrivacy: patch.dmPrivacy } : {}), ...(patch.friendPrivacy ? { friendPrivacy: patch.friendPrivacy } : {}) }
      if (!send(msg)) waiting.push(msg)
      changed()
    },
    dmRequestAction(from: string, action: 'accept' | 'ignore' | 'block'): void {
      dmRequests = dmRequests.filter((r) => r.from !== from)
      send({ t: 'dm_request_action', from, action })
      changed()
    },
    isGroup: isGroupId,
    wizz(to: string): boolean { return send({ t: 'wizz', to }) },
    react(other: string, note: number, emoji: string): void { send({ t: 'react', with: other, note, emoji }) },
    /** New words for one's own note, or the note deleted for good: the server says `edited` / `unnoted` to everyone of it. */
    edit(other: string, note: number, text: string, e2ee?: EncryptedMessageEnvelope): boolean {
      // Never in clear once the conversation is encrypted, not even a message from before.
      if (!e2ee && dmE2ee.has(other)) return false
      return e2ee
        ? send({ t: 'edit', with: other, note, text: '', e2ee })
        : send({ t: 'edit', with: other, note, text })
    },
    unsay(other: string, note: number): boolean { return send({ t: 'unsay', with: other, note }) },
    open(id: string): void { opened = id; const found = talk(id); found.askingAround = undefined; found.kept = undefined; sendOpen(id) },
    /** The page around a note; `shown` false from a small window, which is not the conversation open in Messages. */
    around(id: string, noteId: number, shown = true): void {
      if (shown) opened = id
      const found = talk(id)
      if (found.notes.some((n) => n.id === noteId)) {
        found.around = { id: noteId, found: true }
        changed()
        return
      }
      found.asking = true
      found.askingAround = noteId
      found.around = undefined
      if (!send({ t: 'open', with: id, around: noteId })) {
        found.asking = false
        found.askingAround = undefined
      }
      changed()
    },
    newer(id: string): void {
      const found = talk(id)
      const last = found.notes.at(-1)?.id
      if (!found.newer || found.asking || !last) return
      found.asking = true
      if (!send({ t: 'open', with: id, after: last })) found.asking = false
    },
    present(id: string): void {
      const found = talk(id)
      found.askingAround = undefined
      found.around = undefined
      found.newer = false
      found.asking = true
      sendOpen(id)
      changed()
    },
    close(): void { opened = null },
    /** A conversation's last lines asked for, read, without making it the one open (a small window of the Messages dock). */
    peek(id: string): void { sendOpen(id) },
    /** Whether a fresh `notes` page arrived for `id` on the current Home connection. */
    talkSynced(id: string): boolean { return syncedTalks.has(id) },
    read(id: string, upTo?: number, force?: boolean): void {
      send({ t: 'read', with: id, ...(typeof upTo === 'number' ? { upTo, ...(force !== undefined ? { force } : {}) } : {}) })
    },
    readUpTo(id: string): number | undefined { return dmReadUpTo.get(id) },
    searchDm(with_: string, q: string, opts?: { from?: string; has?: SearchHas; pinned?: boolean; sort?: SearchSort; limit?: number }): boolean {
      return send({
        t: 'search_dm',
        with: with_,
        q,
        ...(opts?.from ? { from: opts.from } : {}),
        ...(opts?.has ? { has: opts.has } : {}),
        ...(opts?.pinned !== undefined ? { pinned: opts.pinned } : {}),
        ...(opts?.sort ? { sort: opts.sort } : {}),
        ...(opts?.limit !== undefined ? { limit: opts.limit } : {}),
      })
    },
    searchAll(q: string, opts?: { scope?: GlobalSearchScope; sort?: SearchSort; limit?: number }): boolean {
      return send({
        t: 'search_all',
        q,
        ...(opts?.scope ? { scope: opts.scope } : {}),
        ...(opts?.sort ? { sort: opts.sort } : {}),
        ...(opts?.limit !== undefined ? { limit: opts.limit } : {}),
      })
    },
    pinDm(with_: string, id: number, on: boolean): boolean { return send({ t: 'pin_dm', with: with_, id, on }) },
    dmPins(with_: string, shown = false): boolean { return send({ t: 'dm_pins', with: with_, ...(shown ? { shown: true } : {}) }) },
    pinnedNotes(with_: string): readonly Note[] { return dmPinsCache.get(with_) ?? NO_NOTES },
    mutuals(person: string): boolean { mutualsCache.delete(person); return send({ t: 'mutuals', person }) },
    mutualsOf(person: string): { friends: MutualFriend[]; servers: MutualServer[]; profileBanner?: string } | undefined { return mutualsCache.get(person) },
    draft(id: string): AgentDraft | undefined { return drafts.get(id) },
    clearDraft(id: string): void { drafts.delete(id); send({ t: 'cleardraft', with: id }) },
    get dmPrefs(): ReadonlyMap<string, DmPref> { return dmPrefs },
    dmPref(with_: string): DmPref { return dmPrefs.get(with_) ?? { with: with_ } },
    isDmMuted(with_: string, now = Date.now()): boolean { return isDmMuted(dmPrefs.get(with_), now) },
    setDmPref(with_: string, patch: { pinned?: boolean; hidden?: boolean; muted?: boolean; mutedUntil?: number | null }): void {
      const cur = dmPrefs.get(with_) ?? { with: with_ }
      let pinned = patch.pinned !== undefined ? patch.pinned : cur.pinned
      let hidden = patch.hidden !== undefined ? patch.hidden : cur.hidden
      if (patch.pinned === true) hidden = false
      if (patch.hidden === true) pinned = false
      let muted = cur.muted
      let mutedUntil = cur.mutedUntil
      if (patch.muted === false) { muted = false; mutedUntil = undefined }
      else if (patch.mutedUntil === null) { mutedUntil = undefined; if (patch.muted === true) muted = true }
      else if (typeof patch.mutedUntil === 'number') { mutedUntil = patch.mutedUntil > Date.now() ? patch.mutedUntil : undefined; muted = false }
      else if (patch.muted === true) { muted = true; mutedUntil = undefined }
      const next: DmPref = {
        with: with_,
        ...(pinned ? { pinned: true } : {}),
        ...(hidden ? { hidden: true } : {}),
        ...(muted ? { muted: true } : {}),
        ...(mutedUntil ? { mutedUntil } : {}),
      }
      if (!next.pinned && !next.hidden && !next.muted && !next.mutedUntil) dmPrefs.delete(with_)
      else dmPrefs.set(with_, next)
      const msg: HomeClient = {
        t: 'dm_pref',
        with: with_,
        ...(patch.pinned !== undefined ? { pinned: patch.pinned } : {}),
        ...(patch.hidden !== undefined ? { hidden: patch.hidden } : {}),
        ...(patch.muted !== undefined ? { muted: patch.muted } : {}),
        ...(patch.mutedUntil !== undefined ? { mutedUntil: patch.mutedUntil } : {}),
      }
      if (!send(msg)) waiting.push(msg)
      changed()
    },
    get roomPrefs(): ReadonlyMap<string, RoomPref> { return roomPrefs },
    roomPref(room: string): RoomPref { return roomPrefs.get(room) ?? { room, pinned: false, notify: 'all' } },
    setRoomPref(room: string, patch: { pinned?: boolean; notify?: RoomNotifyMode; until?: number; followed?: boolean; hidden?: boolean; visited?: true }): void {
      const cur = roomPrefs.get(room) ?? { room, pinned: false, notify: 'all' as RoomNotifyMode }
      // Until the server says it: a cut for a while goes back to what the room says now.
      const timing = patch.notify && patch.until ? { until: patch.until, back: cur.until ? cur.back ?? 'all' : cur.notify } : patch.notify ? {} : { ...(cur.until ? { until: cur.until, back: cur.back } : {}) }
      const followed = patch.followed !== undefined ? patch.followed : cur.followed
      const hidden = patch.hidden !== undefined ? patch.hidden : cur.hidden
      const visits = patch.visited ? (cur.visits ?? 0) + 1 : cur.visits
      const lastVisited = patch.visited ? Date.now() : cur.lastVisited
      const next: RoomPref = {
        room,
        pinned: patch.pinned !== undefined ? patch.pinned : cur.pinned,
        notify: patch.notify ?? cur.notify,
        ...timing,
        ...(followed ? { followed: true } : {}),
        ...(hidden ? { hidden: true } : {}),
        ...(visits ? { visits } : {}),
        ...(lastVisited ? { lastVisited } : {}),
      }
      if (!next.pinned && next.notify === 'all' && !next.until && !next.followed && !next.hidden && !next.visits && !next.lastVisited) roomPrefs.delete(room)
      else roomPrefs.set(room, next)
      const msg: HomeClient = {
        t: 'roompref',
        room,
        ...(patch.pinned !== undefined ? { pinned: patch.pinned } : {}),
        ...(patch.notify !== undefined ? { notify: patch.notify, ...(patch.until ? { until: patch.until } : {}) } : {}),
        ...(patch.followed !== undefined ? { followed: patch.followed } : {}),
        ...(patch.hidden !== undefined ? { hidden: patch.hidden } : {}),
        ...(patch.visited ? { visited: true as const } : {}),
      }
      if (!send(msg)) waiting.push(msg)
      changed()
    },
    get onboardedAt(): number | undefined { return onboardedAt },
    markOnboarded(): void {
      if (!onboardedAt) onboardedAt = Date.now()
      const msg: HomeClient = { t: 'onboarded' }
      if (!send(msg)) waiting.push(msg)
      changed()
    },
    older(id: string): void {
      const found = talk(id)
      const first = found.notes[0]?.id
      if (!found.more || found.asking || !first) return
      if (send({ t: 'older', with: id, before: first })) {
        pushNotesReq(id, first)
        found.asking = true
      }
    },
    talk,
    /** When the last line of a conversation already loaded was said (0: none loaded); loads nothing. */
    lastSaid: (id: string): number => talks.get(id)?.notes.at(-1)?.at ?? 0,
    get pushPhones(): PushPhonesCount { return pushPhones },
    get inventory(): InventorySnapshot { return inventory },
    get unopenedLootCount(): number { return inventory.crates.filter((c) => !c.openedAt).length },
    refreshInventory(): boolean { return send({ t: 'inventory_refresh' }) },
    openLoot(id: string): boolean { return send({ t: 'loot_open', id }) },
    setBadgeEquipped(badge: string, equipped: boolean): boolean { return send({ t: 'badge_equip', badge, equipped }) },
    testPush(): boolean { return send({ t: 'push_test' }) },
    looking(on: boolean): void { lookingNow = on; send({ t: 'looking', on }) },
    where(base: string, room: string | null, afk: boolean): void {
      standing = { t: 'where', ...(base ? { base } : {}), ...(room ? { room } : {}), ...(afk ? { afk: true } : {}) }
      send(standing)
    },
    setStatus(status: PresenceStatus, auto = false): void {
      if (auto) {
        desiredAutoAway = status === 'away'
        if (selfManual === 'online') selfStatus = status
      } else {
        desiredManual = status
        desiredAutoAway = false
        selfManual = status
        selfStatus = status
      }
      send({ t: 'presence', status, ...(auto ? { auto: true } : {}) })
      changed()
    },
    /** Whether one is at this computer (a desktop's page): the server keeps the phone quiet while one is. */
    desk(state: DeskState, ago: number): void {
      deskTold = { state, since: Date.now() - ago }
      send({ t: 'desk', state, ago })
    },
    get deskTold(): { state: DeskState; since: number } | null { return deskTold },
    setMood(mood: string, moodEmoji?: string | null, moodUntil?: number | null): void {
      const cleaned = cleanMood(mood)
      selfMood = cleaned
      if (moodEmoji !== undefined) selfMoodEmoji = moodEmoji === null ? '' : cleanMoodEmoji(moodEmoji)
      else if (!cleaned) selfMoodEmoji = ''
      if (moodUntil !== undefined) selfMoodUntil = moodUntil === null ? undefined : moodUntil
      else if (!cleaned && !selfMoodEmoji) selfMoodUntil = undefined
      const payload: HomeClient = {
        t: 'presence',
        mood: cleaned,
        ...(moodEmoji !== undefined ? { moodEmoji: moodEmoji === null ? null : cleanMoodEmoji(moodEmoji) } : {}),
        ...(moodUntil !== undefined ? { moodUntil } : {}),
      }
      if (!send(payload)) pendingMood = { mood: cleaned, ...(moodEmoji !== undefined ? { moodEmoji } : {}), ...(moodUntil !== undefined ? { moodUntil } : {}) }
      else pendingMood = null
      changed()
    },
    avatar(file: string | null): boolean { return send({ t: 'avatar', file }) },
    kickDevice(id: string): boolean { return send({ t: 'kick_device', id }) },
    kickOtherDevices(): boolean { return send({ t: 'kick_other_devices' }) },
    /** A sound of one's own, as the app made it (a WAV): its file. */
    async uploadSound(wav: Blob): Promise<FileRef> {
      if (!upload) throw Object.assign(new Error('not connected'), { status: 401 })
      return askedAgain(async () => {
        const response = await fetch(`${front}/api/home/files?sound`, {
          method: 'POST',
          body: wav,
          headers: { authorization: `Bearer ${upload}`, 'content-type': 'audio/wav' },
        })
        if (!response.ok) throw await refusalOf(response, `the sound was refused: ${response.status}`)
        return await response.json() as FileRef
      })
    },
    upload: (picture: Blob, width: number, height: number, signal?: AbortSignal): Promise<FileRef> => askedAgain(async () => {
      const response = await fetch(`${front}/api/home/files?w=${Math.round(width)}&h=${Math.round(height)}`, { method: 'POST', body: picture, signal, headers: { authorization: `Bearer ${upload}` } })
      if (!response.ok) throw await refusalOf(response, `the picture was refused: ${response.status}`)
      return await response.json() as FileRef
    }),
    uploadFile: (file: Blob, name: string, width?: number, height?: number, onProgress?: (percent: number) => void): Promise<FileRef> =>
      sendFile(fileUrl(`${front}/api/home/files`, name, width, height), upload, file, file.type || 'application/octet-stream', fileRefused, onProgress),
    uploadEncrypted: (ciphertext: Blob, onProgress?: (percent: number) => void): Promise<FileRef> =>
      sendEncryptedFile(`${front}/api/home/files`, upload, ciphertext, fileRefused, onProgress),
    file(id: string): string {
      const preset = presetAvatarIndex(id)
      return preset !== null ? `assets/avatars/${preset}.webp` : `${front}/home/files/${id}`
    },
    /** `fromServer`: the home said it, rather than something done here. */
    onChange(handler: (fromServer: boolean) => void): () => void { handlers.change.add(handler); return () => { handlers.change.delete(handler) } },
    /** The server did not take a block: nobody was blocked. */
    onBlockRefused(handler: () => void): void { handlers.blockRefused.add(handler) },
    onNote(handler: (other: string, note: Note) => void): void { handlers.note.add(handler) },
    onEdited(handler: (other: string, note: Note) => void): void { handlers.edited.add(handler) },
    onAsk(handler: (person: Person) => void): void { handlers.ask.add(handler) },
    onAccepted(handler: (person: Person) => void): void { handlers.accepted.add(handler) },
    onGone(handler: (id: string, kicked?: boolean) => void): void { handlers.gone.add(handler) },
    onError(handler: (code: HomeError, wait?: number) => void): void { handlers.error.add(handler) },
    onWelcome(handler: () => void): void { handlers.welcome.add(handler) },
    /** Fired only on authoritative server `welcome` / `spaces` frames (never optimistic local mutations). */
    /** The order and the folders the account keeps: with each connection (`welcome`), then at each change. */
    onSpaceLayout(handler: (layout: SpaceLayout, welcome: boolean) => void): void { handlers.spaceLayout.add(handler) },
    onSpaces(handler: (hubLeft: boolean) => void): void { handlers.spaces.add(handler) },
    onAvatar(handler: (id: string | null) => void): void { handlers.avatar.add(handler) },
    onRevoked(handler: () => void): void { handlers.revoked.add(handler) },
    onServerReboot(handler: (info: { at: number; seconds: number; reason?: string }) => void): void { handlers.serverReboot.add(handler) },
    onDraft(handler: (draft: AgentDraft) => void): void { handlers.draft.add(handler) },
    onPushTested(handler: (result: Extract<HomeServer, { t: 'push_tested' }>) => void): void { handlers.pushTested.add(handler) },
    onLootOpened(handler: (crate: LootCrate) => void): void { handlers.lootOpened.add(handler) },
    onDmSearchResults(handler: (res: { with: string; q: string; results: Note[] }) => void): void { handlers.dmSearchResults.add(handler) },
    onSearchAllResults(handler: (res: { q: string; scope: GlobalSearchScope; sort: SearchSort; words: string[]; results: GlobalSearchHit[] }) => void): void { handlers.searchAllResults.add(handler) },
    onDmPins(handler: (res: { with: string; notes: Note[] }) => void): void { handlers.dmPins.add(handler) },
    onMutuals(handler: (res: { person: string; friends: MutualFriend[]; servers: MutualServer[] }) => void): () => void {
      handlers.mutuals.add(handler)
      return () => { handlers.mutuals.delete(handler) }
    },
    onReported(handler: () => void): void { handlers.reported.add(handler) },
    onWizz(handler: (other: string, from: string) => void): void { handlers.wizz.add(handler) },
    onSound(handler: (other: string, from: string, sound: Played) => void): void { handlers.sound.add(handler) },
    onSoundUi(handler: (other: string, from: string, sound: Played) => void): void { handlers.soundUi.add(handler) },
    onMedia(handler: (with_: string, url: string, token: string, e2ee?: string) => void): void { lines.media.add(handler) },
    onMls(handler: (with_: string, op: MlsServerOp) => void): void { lines.mls.add(handler) },
    onE2ee(handler: (op: E2eeServerOp) => void): () => void { lines.e2ee.add(handler); return () => { lines.e2ee.delete(handler) } },
    onDmE2ee(handler: (with_: string, enabled: boolean, by: string) => void): () => void { handlers.dmE2ee.add(handler); return () => { handlers.dmE2ee.delete(handler) } },
    onDmE2eeDowngradeBlocked(handler: (with_: string, by: string) => void): () => void { handlers.dmE2eeDowngradeBlocked.add(handler); return () => { handlers.dmE2eeDowngradeBlocked.delete(handler) } },
    onMoved(handler: (with_: string) => void): void { lines.moved.add(handler) },
    onRing(handler: (with_: string, from: string) => void): void { lines.ring.add(handler) },
    /** Nobody rung any more for this call: answered, declined, or long enough. */
    onUnring(handler: (with_: string) => void): void { lines.unring.add(handler) },
    /** Tagged in a room's text on a server one is not on. */
    onTagged(handler: (what: Extract<HomeServer, { t: 'tagged' }>) => void): void { tagged.add(handler) },
    /** Live unread/mention activity ping from another space. */
    onSpaceActivity(handler: (what: Extract<HomeServer, { t: 'space_activity' }>) => void): void { spaceActivity.add(handler) },
    /** A group this device made: open it. */
    onOpened(handler: (id: string) => void): void { lines.opened.add(handler) },
  }
}
