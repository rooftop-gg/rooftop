/** Going home or to a place, asking for a room, and confirmations. */
import { type RoomDraft, roomMade, roomRequest } from './room-draft'
import { baseKey } from '../../spaces'
import { spaceBase } from '../../../../shared/spaces'
import { shouldAutoJoinCreatedVoiceRoom, shouldLeaveVoiceOnChannels } from '../../runtime/voice/room-lifecycle'
import { t } from '../../words'
import { $, act, addresses, kept, net, norm, voice, voiceNet } from '../core'
import '../shell'
import {
  accountState, conversation, enter, home, inboxState, isSelfGuest, isStandaloneServer, joinRoom, leadsRoom, navigationState, online, paint,
  placeCaps, roomPeopleState, rooms, searchState, servers, settingsControlsState, shared, showNoticeToast, voiceAway,
} from '../index'

/** What other parts of the app change here: one object, since a module's own variables can't be assigned from outside. */
export const roomActionsState = {} as {
  wantRoom: RoomDraft | null
  knownRoomTopicsBase: string
  roomAsked: number
  roomSaving: { room: string; name: string; topic: string; at: number } | null
}

// ---- who is in a room, and tags from elsewhere

/** Tagged on a server one was not on, by its address: its room and line, until they are read. */
export const tagsAway = new Map<string, { roomId: string; channel: string; message: number }>()
/** The address one knows a server by, from the one the front desk names it by (the same host). */
export const knownBase = (base: string): string => {
  try { const host = new URL(base).hostname; return servers().find((one) => new URL(one.base).hostname === host)?.base ?? base } catch { return base }
}


const HUB_BOOT_HOME_WAIT_MS = 2500
let deferredHubBootTimer: ReturnType<typeof setTimeout> | null = null
let deferredHubBootExpired = false

export const isDeferredHubBootExpired = (): boolean => deferredHubBootExpired

export function cancelDeferredHubBoot(): void {
  deferredHubBootExpired = false
  if (deferredHubBootTimer !== null) {
    clearTimeout(deferredHubBootTimer)
    deferredHubBootTimer = null
  }
}

/** The place everyone shares, entered as the app opens unless the account left it. */
export function toHome(excludeBase?: string): void {
  const hubOptedOut = home.hubLeft || kept.get('rooftop.hubLeft') === '1'
  // On initial signed-in boot (no server opened yet), wait briefly for Home welcome before auto-connecting to Hub
  // so another device's leave is never undone; if Home WS is unreachable, fall back without `rejoin: true` so the
  // Hub itself refuses with `left` whenever the account opted out on another device.
  if (!isStandaloneServer() && accountState.account.signedIn && !home.connected && !hubOptedOut && !deferredHubBootExpired && !online() && !net.base) {
    navigationState.door = null
    if (deferredHubBootTimer === null) {
      deferredHubBootTimer = setTimeout(() => {
        deferredHubBootTimer = null
        deferredHubBootExpired = true
        if (!accountState.inside || home.connected || home.hubLeft || kept.get('rooftop.hubLeft') === '1') return
        if (online() || navigationState.door !== null) return
        if (!shared) { navigationState.door = 'none'; paint(); return }
        enter(shared)
      }, HUB_BOOT_HOME_WAIT_MS)
    }
    paint()
    return
  }
  cancelDeferredHubBoot()
  if (hubOptedOut) {
    const excludedKey = excludeBase ? baseKey(excludeBase) : ''
    const firstOther = home.spaces.find((s) => {
      if (s.slug === 'hub') return false
      if (!excludedKey) return true
      const b = spaceBase(addresses.front, s.slug)
      return !b || baseKey(b) !== excludedKey
    })
    const fallback = firstOther ? spaceBase(addresses.front, firstOther.slug) : ''
    if (fallback) {
      if (online() && baseKey(net.base) === baseKey(fallback)) { navigationState.door = null; paint(); return }
      enter(fallback)
      return
    }
    navigationState.door = null
    paint()
    return
  }
  if (!shared) { navigationState.door = 'none'; paint(); return }
  if (online() && net.base === shared) { navigationState.door = null; paint(); return }
  enter(shared)
}
/** Back where one is: the room one is in, or the rooms of the place everyone shares. */
export function toPlace(): void {
  if (!online()) { toHome(); return }
  navigationState.door = null
  paint()
}
/** A room of one's own in the place everyone shares, named on its screen: made and entered once in (welcomed). */
/** The rooms there when it was asked for: the new one is not among them. */
let roomsBefore: ReadonlySet<string> = new Set()
function forgetAsked(): void {
  roomActionsState.wantRoom = null
  roomActionsState.roomAsked = 0
}
forgetAsked()
/** Standard rooms use the server’s normal permissions. */
export function askRoom(draft: Partial<RoomDraft> & { name: string }): void {
  if (isSelfGuest()) return
  const asked: RoomDraft = { kind: 'voice', topic: '', categoryId: null, encrypted: false, ...draft }
  const { name, topic } = asked
  const countIn = (channelId: string): number => [...net.members.values()].filter((m) => m.online && m.voice?.channel === channelId).length
  if (asked.kind === 'voice' && net.base === shared) {
    const existing = rooms().find((one) => one.kind === 'voice' && norm(one.name) === norm(name))
    // On the shared Hall, empty ephemeral rooms are hidden while waiting to auto-close.
    // Re-enter an empty room directly instead of failing with "name_taken".
    if (existing && countIn(existing.id) === 0) {
      forgetAsked()
      roomNote = ''
      const canManage = leadsRoom(existing)
      if (canManage) {
        if (topic !== (existing.topic ?? '')) net.send({ t: 'topic', channel: existing.id, topic })
      }
      roomPeopleState.browseHall = false
      paint()
      void joinRoom(existing.id).then(() => {
        if (!canManage && topic && voice.channel === existing.id) net.send({ t: 'topic', channel: existing.id, topic })
      })
      return
    }
    // Never hit the 3-room limit because of our own invisible empty ephemeral rooms still inside their grace window.
    const mine = rooms().filter((one) => one.kind === 'voice' && one.owner === net.me)
    const canManageCh = placeCaps().manageChannels
    if (!canManageCh && mine.length >= 3) {
      const stale = mine.find((one) => one.ephemeral && countIn(one.id) === 0)
      if (stale) {
        net.send({ t: 'channel', op: 'delete', id: stale.id })
      }
    }
  }
  roomActionsState.roomAsked = Date.now()
  roomActionsState.wantRoom = asked
  roomsBefore = new Set(net.channels.map((one) => one.id))
  net.send(roomRequest(asked))
}
// If the room we are currently in is deleted on the server holding our voice call, leave voice immediately.
// Never react to `channels` broadcasts from a different server we are merely browsing/editing (`voiceAway()`).
net.on((message) => {
  if (message.t !== 'channels') return
  if (!shouldLeaveVoiceOnChannels({ voiceChannel: voice.channel, voiceCall: voice.call, voiceAway: voiceAway(), fromVoiceNet: false, channels: message.channels })) return
  voice.leave()
  roomPeopleState.browseHall = false
  paint()
})
voiceNet.on((message) => {
  if (message.t !== 'channels') return
  if (!shouldLeaveVoiceOnChannels({ voiceChannel: voice.channel, voiceCall: voice.call, voiceAway: voiceAway(), fromVoiceNet: true, channels: message.channels })) return
  voice.leave()
  roomPeopleState.browseHall = false
  paint()
})
// Toast notification whenever the topic of the active or viewed voice room changes live (never on initial Welcome).
export let knownRoomTopics = new Map<string, string>()
roomActionsState.knownRoomTopicsBase = ''
function truncateTopic(text: string, max = 80): string {
  const chars = [...text]
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : text
}
net.on((message) => {
  if (message.t === 'welcome') {
    roomActionsState.knownRoomTopicsBase = net.base
    knownRoomTopics = new Map(
      message.channels
        .filter((c) => c.kind === 'voice')
        .map((c) => [c.id, (c.topic ?? '').trim()]),
    )
    return
  }
  if (message.t !== 'channels') return
  const sameServer = roomActionsState.knownRoomTopicsBase === net.base
  const prevTopics = sameServer ? knownRoomTopics : new Map<string, string>()
  const nextTopics = new Map<string, string>()
  for (const ch of message.channels) {
    if (ch.kind !== 'voice') continue
    const nextTopic = (ch.topic ?? '').trim()
    nextTopics.set(ch.id, nextTopic)
    if (!sameServer || !prevTopics.has(ch.id)) continue
    const oldTopic = prevTopics.get(ch.id) ?? ''
    if (oldTopic === nextTopic) continue
    const inVoice = !voiceAway() && voice.channel === ch.id
    const viewing = !navigationState.door && !roomPeopleState.browseHall && !settingsControlsState.prefs && inboxState.tab === 'community' && !conversation() && searchState.readRoom === ch.id
    if (!inVoice && !viewing) continue
    if (nextTopic) showNoticeToast(t.roomTopicChangedToast(ch.name, truncateTopic(nextTopic, 80)), 'info')
    else showNoticeToast(t.roomTopicClearedToast(ch.name), 'info')
  }
  roomActionsState.knownRoomTopicsBase = net.base
  knownRoomTopics = nextTopics
})
// The room asked for appears: whoever made it walks in. Refused (a name taken, no right to): said, and nothing moves.
net.on((message) => {
  if (!roomActionsState.roomAsked) return
  const wanted = roomActionsState.wantRoom
  if (message.t === 'channels' && wanted) {
    const made = roomMade(message.channels, { kind: wanted.kind, name: wanted.name, before: roomsBefore }, norm)
    if (!made) return
    forgetAsked()
    // The server makes the room without its topic, said now: a text room's and a category's too.
    if (wanted.topic) net.send({ t: 'topic', channel: made.id, topic: wanted.topic })
    if (made.kind === 'voice' && made.owner === net.me && shouldAutoJoinCreatedVoiceRoom({ voiceChannel: voice.channel, voiceCall: voice.call })) {
      roomPeopleState.browseHall = false
      void joinRoom(made.id)
    } else {
      paint()
    }
  } else if (message.t === 'error' && (message.code === 'name_taken' || message.code === 'forbidden' || message.code === 'bad')) {
    roomNote = message.code === 'name_taken' ? t.roomTaken : message.code === 'bad' ? t.roomNameBad : t.roomForbidden
    forgetAsked()
    paint()
    setTimeout(() => { roomNote = ''; paint() }, 6000)
  }
})
/** What the last room asked for answered, under the rooms. */
export let roomNote = ''
/** A room's name or topic changed from its window, waiting for the server's word. */
roomActionsState.roomSaving = null
net.on((message) => {
  if (!roomActionsState.roomSaving) return
  if (Date.now() - roomActionsState.roomSaving.at > 10_000) { roomActionsState.roomSaving = null; return }
  if (message.t === 'channels') {
    const room = message.channels.find((one) => one.id === roomActionsState.roomSaving!.room)
    if (room && norm(room.name) === norm(roomActionsState.roomSaving.name) && (room.topic ?? '') === roomActionsState.roomSaving.topic) { roomActionsState.roomSaving = null; showNoticeToast(t.saved) }
  } else if (message.t === 'error' && (message.code === 'name_taken' || message.code === 'forbidden' || message.code === 'bad')) {
    roomActionsState.roomSaving = null
    showNoticeToast(message.code === 'name_taken' ? t.roomTaken : message.code === 'forbidden' ? t.roomSaveForbidden : t.roomNameBad, 'warn')
  }
})


/** A button that ends something for good, drawn so. */
export function warn(button: HTMLButtonElement): HTMLButtonElement {
  button.classList.add('warn')
  return button
}
/** The last "Sure?" asked by a button that names what it ends, and when. */
let asking: { what: string; at: number } | null = null
/** How long a "Sure?" is carried over to the button that takes its place: the time to read it and answer. */
const ASKING_MS = 10_000
/** A button asks "Sure?" about `what`, or nothing is asked any more. */
export const asksSure = (what?: string): void => { asking = what ? { what, at: Date.now() } : null }
/** Whether that question was just asked, by a button the page has drawn again since. */
export const stillAsks = (what?: string): boolean => !!what && asking?.what === what && Date.now() - asking.at < ASKING_MS
/**
 * What destroys something: it asks once more, on the spot. `what` names what it ends, where the page may be drawn again
 * between the two clicks (a friend's news is enough): the new button goes on asking, for that same thing alone.
 */
export function sureAct(label: string, run: () => void, what?: string): HTMLButtonElement {
  const ask = (): void => { button.classList.add('sure'); button.textContent = t.sure }
  const button = act(label, false, () => {
    if (!button.classList.contains('sure')) { ask(); asksSure(what); return }
    asksSure()
    run()
  })
  if (stillAsks(what)) ask()
  button.classList.add('danger', 'b-danger'); button.classList.remove('b-soft')
  return button
}

// Dragging someone onto a room, as on TeamSpeak: for those who may move them.
const tree = $('#people')
const dropOn = (event: DragEvent): HTMLElement | null => (event.target as Element).closest<HTMLElement>('.room[data-room]:not([data-room=between])')
tree.addEventListener('dragstart', (event) => {
  const row = (event.target as Element).closest<HTMLElement>('.p[data-id]')
  if (row) event.dataTransfer?.setData('text/plain', row.dataset.id!)
})
tree.addEventListener('dragover', (event) => { const room = dropOn(event); if (room) { event.preventDefault(); room.classList.add('drop') } })
tree.addEventListener('dragleave', (event) => dropOn(event)?.classList.remove('drop'))
tree.addEventListener('drop', (event) => {
  const room = dropOn(event)
  const member = event.dataTransfer?.getData('text/plain')
  room?.classList.remove('drop')
  if (room && member) { event.preventDefault(); net.send({ t: 'move', member, channel: room.dataset.room! }) }
})
