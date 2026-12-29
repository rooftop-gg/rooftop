import { accountsOf } from './accounts'
import { agentOf } from './agent'
import { callsOf, openCalls } from './call'
import { openDevices } from './devices'
import { openDoor } from './door'
import { openHomeE2ee } from './e2ee'
import { filesOf, openFiles } from './files'
import { friendshipsOf, openFriends } from './friends'
import { openGroups } from './groups'
import { messagesOf } from './messages'
import { notesOf, openNotes } from './notes'
import { numbersOf } from './numbers'
import { openPeople, peopleOf } from './people'
import { openPrefs } from './prefs'
import { openPresence, presenceOf } from './presence'
import { openProfiles } from './profiles'
import { openPushes } from './push'
import { openRights } from './rights'
import { roomsOf } from './rooms'
import { openSay, wordsOf } from './say'
import { openSearch } from './search'
import { socketsOf } from './sockets'
import { openSpaces } from './spaces'
import { openState } from './state'
import { openSupport, supportOf } from './support'
import type { Home, Options, Parts } from './types'

/**
 * Friends and what they write to each other, kept beside the places, in one SQLite file. A friend
 * is someone who said yes: nobody writes to someone who did not, which is what closes the door on
 * the unwanted messages other apps live with. Voices and rooms stay on the places.
 */
export function openHome(options: Options) {
  const home = openState(options) as Home
  const parts: Parts = {
    people: openPeople(home),
    profiles: openProfiles(home),
    friends: openFriends(home),
    rights: openRights(home),
    groups: openGroups(home),
    presence: openPresence(home),
    devices: openDevices(home),
    push: openPushes(home),
    spaces: openSpaces(home),
    prefs: openPrefs(home),
    notes: openNotes(home),
    say: openSay(home),
    search: openSearch(home),
    support: openSupport(home),
    call: openCalls(home),
    e2ee: openHomeE2ee(home),
    files: openFiles(home),
    door: openDoor(home),
  }
  Object.assign(home, parts)
  home.presence.restore()
  home.call.restore()
  const {
    spaceAdded, spaceEnsure, spaceTalked, spaceDropped, spaceRead, roomReadOnPhone, roomsCleared, spaceSyncUnread, spaceGone, spaceChanged, spacesOf, hasLeftMain, roomNotifyOf,
  } = home.spaces
  const { clientOf } = home.devices
  const { friendsOf } = home.friends
  const { isSidRevoked } = home.door
  const revokeSession = (account: string, opts: { sid?: string; keepSid?: string; all?: boolean }): void => {
    const now = Date.now()
    home.door.pruneRevoked(now)
    const mine = home.sockets.get(account)
    if (opts.sid) {
      const target = opts.sid.trim().toLowerCase()
      if (!/^[a-f0-9]{16}$/.test(target)) return
      home.revokedSids.set(`${account}:${target}`, now + 360_000)
      for (const ws of [...(mine ?? [])]) {
        if (ws.data.sid !== target) continue
        mine?.delete(ws)
        home.uploads.delete(ws.data.upload)
        const key = home.call.seatOf(account)
        const seat = key ? home.calls.get(key)?.get(account) : undefined
        if (key && seat?.ws === ws) home.call.unseat(key, account)
        home.tell(ws, { t: 'revoked' })
        ws.close(4002)
      }
      home.given.onKickDevice?.(account, target)
      home.devices.tellDevices(account)
      return
    }
    const keepSid = opts.all ? null : (opts.keepSid?.trim().toLowerCase() || null)
    const keep = new Set<string>()
    if (keepSid) keep.add(keepSid)
    home.revokedAll.set(account, { until: now + 360_000, keep })
    for (const ws of [...(mine ?? [])]) {
      if (keepSid && ws.data.sid?.toLowerCase() === keepSid) continue
      mine?.delete(ws)
      home.uploads.delete(ws.data.upload)
      const key = home.call.seatOf(account)
      const seat = key ? home.calls.get(key)?.get(account) : undefined
      if (key && seat?.ws === ws) home.call.unseat(key, account)
      home.tell(ws, { t: 'revoked' })
      ws.close(4002)
    }
    home.given.onKickOtherDevices?.(account, keepSid)
    home.devices.tellDevices(account)
  }
  /** Whitelists a newly created session ID so signing in right after a password change or `kick_other_devices` succeeds immediately. */
  const allowSession = (account: string, sid: string): void => {
    const cleanSid = sid.trim().toLowerCase()
    if (!cleanSid) return
    const entry = home.revokedAll.get(account)
    if (!entry) return
    if (entry.until <= Date.now()) {
      home.revokedAll.delete(account)
      return
    }
    entry.keep.add(cleanSid)
  }
  return {
    spaceAdded,
    spaceEnsure,
    spaceTalked,
    spaceDropped,
    spaceRead,
    roomReadOnPhone,
    roomsCleared,
    spaceSyncUnread,
    spaceGone,
    spaceChanged,
    /** One's spaces, ordered (for a test, and for whoever reads them on the server). */
    spacesOf,
    /** True when this account explicitly left the shared main hub space. */
    hasLeftMain,
    /** Staff-only active or last-known desktop app version/platform label (e.g. `v1460 · Linux`, `Web`). */
    clientOf,
    friendsOf,
    /** True when this account's session ID was recently revoked (remotely signed out). */
    isSidRevoked,
    /** Revokes one or all sessions for an account, evicting live Home & Place sockets with terminal `revoked` (4002). */
    revokeSession,
    /** Whitelists a freshly created session ID after an earlier password change or `kick_other_devices`. */
    allowSession,
    /** Effective notification mode (`all` | `mentions` | `muted`) for an account on a room/channel. */
    roomNotifyOf,
    /** Public Ed25519-signed RFC 6962 Key Transparency Signed Tree Head for external auditors. */
    ktSth: home.e2ee.ktSth,
    /** Public RFC 6962 Key Transparency append-only consistency proof between two tree sizes. */
    ktConsistency: home.e2ee.ktConsistency,
    ...peopleOf(home), ...friendshipsOf(home), ...presenceOf(home), ...notesOf(home), ...wordsOf(home), ...supportOf(home), ...callsOf(home),
    ...filesOf(home), ...socketsOf(home), ...messagesOf(home), ...agentOf(home), ...numbersOf(home), ...roomsOf(home), ...accountsOf(home),
  }
}
