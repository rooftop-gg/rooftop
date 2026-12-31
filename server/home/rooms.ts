import type { RoomNotifyMode } from '../../shared/home'
import type { Tagged } from '../place/types'
import { wordsFor } from '../services/push'
import type { Home } from './types'

/** What the servers tell home of their rooms: a tag, a message. */
export const roomsOf = (home: Home) => {
  const { sockets, tellAll } = home

  return {
    /** Tagged on a server: told on each device, and on the phone when nobody looks at Rooftop; never from a muted room. */
    tagged(account: string, what: Tagged): void {
      if (!home.people.row(account) || (what.fromAccount && home.friends.blocked(account, what.fromAccount))) return
      // A muted room says nothing at all, @mentions and replies included, on the phone as on the computer.
      if (what.roomId && home.spaces.roomNotifyOf(account, what.roomId) === 'muted') return
      const { fromAccount: _, present, ...told } = what
      // Told right now on an open app: the server is on the list first, its count goes there.
      if (sockets.has(account) && !home.spaces.isSpaceMuted(account, what.base)) home.spaces.spaceNotifies(account, what.base, 0, 0)
      const bumped = present ? null : home.spaces.bumpSpaceUnread(account, what.base, true)
      if (home.spaces.isSpaceMuted(account, what.base)) {
        // Keep persisted unread/mention counts accurate so timed snooze expiry or unmute restores them,
        // while suppressing live alert popups and mobile push notifications.
        if (bumped && sockets.has(account)) tellAll(account, { t: 'space_activity', base: what.base, slug: bumped.slug, roomId: what.roomId, room: what.room, from: what.from, unread: bumped.unread, mentions: bumped.mentions })
        return
      }
      tellAll(account, { t: 'tagged', ...told })
      if (bumped && sockets.has(account)) tellAll(account, { t: 'space_activity', base: what.base, slug: bumped.slug, roomId: what.roomId, room: what.room, from: what.from, unread: bumped.unread, mentions: bumped.mentions })
      home.push.reach(account, `tag:${what.channel}:${what.message}:${what.base}`, `${what.from} · # ${what.room}`, (device) => device.text ? what.text : `${what.from} ${wordsFor(device.lang)[what.reply ? 'replied' : 'tagged']}`, false, 0, undefined, { before: () => home.spaces.spaceNotifies(account, what.base, 1, 1) })
    },
    /** Permanent room message fan-out to phones ('all' only; webhook bursts throttled per channel) and multi-space unread badges (every non-muted channel). */
    roomMessage(accounts: string[], what: { base: string; room: string; roomId: string; from: string; fromAccount?: string; text: string; attach?: 'picture' | 'file'; defaultNotify?: RoomNotifyMode; webhook?: boolean; presentAccounts?: ReadonlySet<string> }): void {
      const fallback = what.defaultNotify ?? 'all'
      let pushed = 0
      let counted = false
      const awayAll: string[] = []
      const awayMentions: string[] = []
      for (const account of accounts) {
        if (!account || account === what.fromAccount || !home.people.row(account)) continue
        if (what.fromAccount && home.friends.blocked(account, what.fromAccount)) continue
        const mode = home.spaces.roomNotifyOf(account, what.roomId, fallback)
        if (mode === 'muted') continue
        if (!what.presentAccounts?.has(account)) {
          if (mode === 'all') awayAll.push(account)
          else awayMentions.push(account)
        }
        // Keep DB unread counts in sync while muted so timed snooze expiry or unmute restores badges,
        // but never wake phones with push notifications while the server is muted.
        if (mode !== 'all' || home.spaces.isSpaceMuted(account, what.base)) continue
        if (pushed >= 50) continue
        pushed += 1
        home.push.reach(
          account,
          `room:${what.roomId}:${what.base}`,
          `${what.from} · ${what.room}`,
          (device) => {
            const w = wordsFor(device.lang)
            if (!device.text) return `${what.from} ${w.wrote}`
            return what.text || (what.attach === 'file' ? w.file : w.picture)
          },
          false,
          0,
          what.webhook ? `${account}\n${what.roomId}` : undefined,
          // Sent now, the count comes just below; sent later, after a wait, it is this message.
          { before: () => home.spaces.spaceNotifies(account, what.base, counted ? 1 : 0, 0) },
        )
      }
      const emitActivity = (bumped: { slug: string; rows: { account: string; unread: number; mentions: number }[] }): void => {
        for (const item of bumped.rows) {
          if (sockets.has(item.account)) {
            tellAll(item.account, { t: 'space_activity', base: what.base, slug: bumped.slug, roomId: what.roomId, room: what.room, from: what.from, unread: item.unread, mentions: item.mentions })
          }
        }
      }
      emitActivity(home.spaces.bumpSpacesUnreadBatch(awayAll, what.base, false))
      emitActivity(home.spaces.bumpSpacesUnreadBatch(awayMentions, what.base, true))
      counted = true
    },
  }
}
