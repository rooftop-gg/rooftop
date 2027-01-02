import { tags } from '../../shared/mentions'
import type { Channel, ChannelRead, ServerMessage } from '../../shared/protocol'
import type { Place } from './types'

/** How far each member has read, and telling their other devices. */
export const openReads = (place: Place) => {
  const { given, store, sockets } = place

  /**
   * Where a member stopped reading one text channel, with what came after. A channel never on their screen starts read
   * at its last message: what was written before they came is not news.
   */
  const countMentionsIn = (
    memberId: string,
    channelId: string,
    after: ReadonlyArray<{ text: string; replyTo: string | null; quiet: number | null; broadcast?: 'everyone' | 'here' | null }>,
  ): number => {
    if (!after.length) return 0
    const name = store.member(memberId)?.name
    const hasAt = after.some((one) => one.text.includes('@'))
    let aliases: string[] | undefined
    let names: string[] = []
    let isRecentWriter = false
    if (hasAt) {
      const foldName = (s: string): string => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
      const allMembers = store.members()
      const canonicalOwner = new Map<string, string>()
      for (const row of allMembers) {
        const k = foldName(row.name.trim())
        if (k && !canonicalOwner.has(k)) canonicalOwner.set(k, row.id)
      }
      const myAliasSet = new Set<string>()
      const allAliases = new Set<string>()
      const addReadAlias = (ownerId: string, alias: string | null | undefined): void => {
        const clean = alias?.trim()
        if (!clean) return
        const owner = canonicalOwner.get(foldName(clean))
        if (!owner || owner === ownerId) {
          allAliases.add(clean)
          if (ownerId === memberId) myAliasSet.add(clean)
        }
      }
      for (const row of allMembers) addReadAlias(row.id, row.handle)
      for (const h of store.history(channelId).messages) {
        if (h.author === memberId) isRecentWriter = true
        addReadAlias(h.author, h.persona?.name)
      }
      if (myAliasSet.size) aliases = [...myAliasSet]
      names = [...allMembers.map((row) => row.name), ...allAliases]
    }
    const localBroadOk = !given.open || isRecentWriter
    return after.filter((one) => {
      if (one.replyTo === memberId && !one.quiet) return true
      const allowEveryone = localBroadOk || one.broadcast === 'everyone'
      const allowHere = localBroadOk
      return tags(one.text, name, names, { aliases, allowHere, allowEveryone })
    }).length
  }
  /**
   * First-read baseline for a channel with no `channel_reads` row yet:
   * - Normal channels: anchor at `member.joined` so pre-join history is read while post-join messages & mentions stay unread.
   * - Closed private rooms: anchor at `max(member.joined, room_keys.at)` so messages before the key grant stay read.
   * (Role/override grants explicitly baseline newly-accessible channels at grant time via `baselineNewlyReadable`.)
   */
  const initialReadUpTo = (memberId: string, channelId: string): number => {
    const joined = store.member(memberId)?.joined ?? 0
    if (joined <= 0) return store.latestIn(channelId)
    let accessAt = Math.max(joined, store.readsPostJoinAt())
    const room = store.channel(channelId)
    if (room) {
      const grantedAt = store.roomKeyAt(room.id, memberId)
      if (grantedAt !== null && grantedAt > accessAt) accessAt = grantedAt
    }
    return store.latestAtOrBefore(channelId, accessAt)
  }
  const captureReadableText = (memberIds?: readonly string[]): Map<string, Set<string>> => {
    const ids = memberIds ?? store.members().filter((m) => !m.banned && !m.left).map((m) => m.id)
    const out = new Map<string, Set<string>>()
    for (const memberId of ids) {
      const readable = new Set<string>()
      for (const ch of place.rooms.channelsFor(memberId)) {
        if (ch.kind === 'text' && place.rights.mayIn(memberId, ch.id)) readable.add(ch.id)
      }
      out.set(memberId, readable)
    }
    return out
  }
  /** Baseline any text channel a member just gained (or regained) access to at `latestIn` so pre-access backlog never floods unread. */
  const baselineNewlyReadable = (before: Map<string, Set<string>>): void => {
    for (const [memberId, prev] of before) {
      for (const ch of place.rooms.channelsFor(memberId)) {
        if (ch.kind !== 'text' || prev.has(ch.id) || !place.rights.mayIn(memberId, ch.id)) continue
        store.setReadUpTo(memberId, ch.id, store.latestIn(ch.id))
      }
    }
  }
  /**
   * An author whose lines this member never gets (banned, shadowbanned, blocked either way), as the catch-up and the
   * home rail count them. Their lines never reach the member's history, so the member can never read past them: counted,
   * they would leave a phantom unread dot that returns on every launch.
   */
  const hiddenAuthorTest = (memberId: string): ((author: string) => boolean) => {
    const seen = new Map<string, boolean>()
    return (author: string): boolean => {
      let hidden = seen.get(author)
      if (hidden === undefined) {
        hidden = author !== memberId && (!!store.member(author)?.banned || place.members.isHiddenMember(author, memberId))
        seen.set(author, hidden)
      }
      return hidden
    }
  }
  const readOf = (memberId: string, channelId: string, isHidden = hiddenAuthorTest(memberId)): ChannelRead => {
    const kept = store.readUpTo(memberId, channelId)
    const upTo = kept ?? store.setReadUpTo(memberId, channelId, initialReadUpTo(memberId, channelId))
    const after = store.writtenAfter(channelId, memberId, upTo).filter((one) => !isHidden(one.author))
    const tagged = countMentionsIn(memberId, channelId, after)
    return { channel: channelId, upTo, unread: after.length, tagged }
  }
  /** `channels`: what `channelsFor` just gave for them, when it was. */
  const readsOf = (memberId: string, channels: Channel[] = place.rooms.channelsFor(memberId)): ChannelRead[] => {
    const isHidden = hiddenAuthorTest(memberId)
    return channels.filter((one) => one.kind === 'text' && place.rights.mayIn(memberId, one.id)).map((one) => readOf(memberId, one.id, isHidden))
  }
  const readSyncTimers = new Map<string, ReturnType<typeof setTimeout>>()
  const syncAccountReads = (memberId: string, reads?: ChannelRead[]): void => {
    const pending = readSyncTimers.get(memberId)
    if (pending) { clearTimeout(pending); readSyncTimers.delete(memberId) }
    if (!given.onReadsChanged || place.shutDown) return
    const account = store.accountOfMember(memberId)
    if (!account) return
    const list = reads ?? readsOf(memberId)
    const hasUnread = list.some((r) => r.unread > 0 || r.tagged > 0)
    if (!hasUnread) {
      given.onReadsChanged(account, [])
      return
    }
    given.onReadsChanged(account, list.map((r) => ({ channel: r.channel, roomId: r.channel, unread: r.unread, tagged: r.tagged })))
  }
  const scheduleSyncAccountReads = (memberId: string): void => {
    if (!given.onReadsChanged || place.shutDown || readSyncTimers.has(memberId)) return
    readSyncTimers.set(memberId, setTimeout(() => {
      readSyncTimers.delete(memberId)
      if (!place.shutDown) syncAccountReads(memberId)
    }, 250))
  }
  /** A member's mark moved: every device of theirs hears it. */
  const tellRead = (memberId: string, channelId: string, rewind = false): ChannelRead => {
    const mark = readOf(memberId, channelId)
    const text = JSON.stringify({ t: 'read', ...mark, ...(rewind ? { rewind: true } : {}) } satisfies ServerMessage)
    for (const socket of sockets.get(memberId) ?? []) socket.send(text)
    return mark
  }

  return { countMentionsIn, initialReadUpTo, captureReadableText, baselineNewlyReadable, readOf, readsOf, readSyncTimers, syncAccountReads, scheduleSyncAccountReads, tellRead }
}
