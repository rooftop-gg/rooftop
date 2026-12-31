/** Opening a conversation with a friend, or a room's chat. */
import type { Message } from '../../../../shared/protocol'
import { type Person, personStatus, type Where, type Note } from '../../../../shared/home'
import { baseKey } from '../../spaces'
import { t } from '../../words'
import { win } from '../../scene'
import { $, kept, net, norm, spacePool, viewer } from '../core'
import { shell } from '../shell'
import {
  accountState, applyAgentDraft, decryptDmMessageForUi, discoverPanel, dmDockForget, elsewhere, enter, formatMoodText, home, inVoiceHere, inboxState, joiningState, lootPanel,
  navigationState, notesOpen, online, openElsewhere, paint, personOf, mainView, recordRecentRoom, requestJoinRoom,
  roomPeopleState, rooms, screensState, searchState, setNotes, setPrefs, setTab, settingsControlsState, shared,
  statusLabel, streamPopouts, textOf, thumb, touchView, tr, wantRoutePush,
} from '../index'

/** What other parts of the app change here: one object, since a module's own variables can't be assigned from outside. */
export const conversationsState = {} as {
  dmWith: string | null
}

// ---- a conversation with a friend: on screen where a room's text goes

conversationsState.dmWith = null
/** A conversation is the friends' view: it stays where it was when the community is looked at, and comes back with the friends. */
/** The Communities half at rest: the rooms of the place everyone shares, connected nowhere. */
export const atHome = (): boolean => navigationState.door === 'none' || (online() && net.base === shared)
export const conversation = (): string | null => (inboxState.tab === 'friends' && accountState.inside ? conversationsState.dmWith : null)
export function openDm(id: string): void {
  touchView(mainView)
  wantRoutePush()
  accountState.pendingNotifyKey = null
  accountState.pendingNotifyAt = 0
  if (viewer.shown) viewer.close()
  discoverPanel.close()
  lootPanel.close()
  shell.closeHome()
  if (settingsControlsState.prefs) setPrefs(false)
  screensState.watching = screensState.watching.filter((one) => streamPopouts.has(one))
  if (inboxState.tab !== 'friends') setTab('friends')
  // Another conversation opened: a note asked for in the one before is no longer followed.
  if (searchState.dmJump && searchState.dmJump.with !== id) searchState.dmJump = null
  conversationsState.dmWith = id
  dmDockForget(id)
  searchState.manualUnreadChannel = null
  searchState.newSince = undefined
  home.open(id)
  if (!home.dmRequests.some(r => r.from === id && r.mode)) home.dmPins(id)
  paint()
  applyAgentDraft(id, false)
  if (!thumb) $<HTMLTextAreaElement>('#sayinput').focus({ preventScroll: true })
}
export function closeDm(): void {
  wantRoutePush()
  conversationsState.dmWith = null
  home.close()
  screensState.watching = screensState.watching.filter((one) => streamPopouts.has(one))
  paint()
}
export const friendState = (person: Person): string => {
  if (person.official) return tr('Support officiel Rooftop', 'Official Rooftop support')
  if (person.where?.room) {
    const same = !person.where.server || person.where.base === shared || person.where.server === 'Rooftop'
    return t.friendIn(person.where.room, same ? undefined : person.where.server)
  }
  const st = personStatus(person)
  if (st === 'offline') return t.friendOff
  const moodText = formatMoodText(person.mood, person.moodEmoji)
  if (moodText) return st === 'online' ? moodText : `${statusLabel(st)} · ${moodText}`
  return statusLabel(st)
}
export const friendNamed = (name: string, among: Map<string, Person> = home.friends): Person | undefined => [...among.values()].find((one) => norm(one.name) === norm(name))
export function goToFriend(where: Where): void {
  // Joining a friend is going to the community: their server, their room.
  if (inboxState.tab !== 'community') setTab('community')
  goToRoom(where.base, where.roomId)
}
/** A room of a place, walked into in voice: connected first only when not there yet, so a call there goes on uncut. */
export function goToRoom(base: string, roomId?: string, opts?: { fromInvite?: boolean; roomKey?: string; invite?: string }): void {
  if (elsewhere(base)) { openElsewhere(base); return }
  touchView(mainView)
  wantRoutePush()
  accountState.pendingNotifyKey = null
  accountState.pendingNotifyAt = 0
  discoverPanel.close()
  lootPanel.close()
  joiningState.wantReadOnly = !!opts?.fromInvite
  if (online() && baseKey(net.base) === baseKey(base)) {
    navigationState.door = null
    if (roomId && opts?.roomKey && !rooms().some((r) => r.id === roomId)) {
      joiningState.goingTo = roomId; joiningState.goingToMessage = 0
      joiningState.joinedFromInvite = !!opts.fromInvite
      net.send({ t: 'room_unlock', channel: roomId, key: opts.roomKey })
      return
    }
    if (roomId && opts?.fromInvite) {
      joiningState.inviteBannerRoom = roomId
      searchState.readRoom = roomId
      roomPeopleState.browseHall = false
      paint()
      return
    }
    if (roomId) {
      requestJoinRoom(roomId, {
        beforeJoin: () => {
          searchState.readRoom = null
          roomPeopleState.browseHall = false
          paint()
        },
      })
    } else {
      searchState.readRoom = null
      roomPeopleState.browseHall = false
      paint()
    }
    return
  }
  joiningState.goingTo = roomId ?? ''; joiningState.goingToMessage = 0
  joiningState.pendingRoomKey = opts?.roomKey ?? ''
  joiningState.joinedFromInvite = !!opts?.fromInvite
  // Only present the server invite on connection. Reconnecting an online space would end its call.
  const invite = spacePool.find(base)?.status === 'online' ? undefined : opts?.invite
  enter(base, { ...(opts?.fromInvite ? { rejoin: true } : {}), ...(invite ? { invite } : {}) })
}
/** Open a permanent room's persistent chat WITHOUT entering voice (Lire != Parler). */
export function openRoomChat(base: string, roomId: string, messageId?: number): void {
  if (elsewhere(base)) { openElsewhere(base); return }
  touchView(mainView)
  wantRoutePush()
  accountState.pendingNotifyKey = null
  accountState.pendingNotifyAt = 0
  if (viewer.shown) viewer.close()
  discoverPanel.close()
  lootPanel.close()
  shell.closeHome()
  if (settingsControlsState.prefs) setPrefs(false)
  if (notesOpen) setNotes(false)
  conversationsState.dmWith = null
  if (inboxState.tab !== 'community') inboxState.tab = 'community'
  if (online() && baseKey(net.base) === baseKey(base)) {
    const resolved = rooms().find((one) => one.id === roomId || textOf(one).channel?.id === roomId)?.id ?? roomId
    navigationState.door = null
    searchState.readRoom = inVoiceHere(resolved) ? null : resolved
    roomPeopleState.browseHall = false
    recordRecentRoom(resolved)
    if (win.classList.contains('compact')) inboxState.reading = true
    paint()
    return
  }
  joiningState.goingTo = roomId
  joiningState.goingToMessage = messageId && messageId > 0 ? messageId : 0
  joiningState.wantReadOnly = true
  joiningState.joinedFromInvite = false
  enter(base)
}
export const noteAsMessage = (other: string) => (said: Note): Message => {
  const peer = home.friends.get(other)
  const base: Message = {
    id: said.id,
    channel: '',
    author: said.from,
    name: said.persona?.name || (said.from === home.owner ? (home.displayName || kept.get('rooftop.name')) : (peer?.displayName || peer?.name || personOf(said.from).name)),
    text: said.text,
    at: said.at,
    ...(said.files ? { files: said.files } : {}),
    ...(said.reactions ? { reactions: said.reactions } : {}),
    ...(said.reply ? { reply: said.reply } : {}),
    ...(said.edited ? { edited: said.edited } : {}),
    ...(said.persona ? { persona: said.persona } : {}),
    ...(said.e2ee ? { e2ee: said.e2ee } : {}),
  }
  return said.e2ee ? decryptDmMessageForUi(other, base, said) : base
}
