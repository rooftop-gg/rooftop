import { tagsIn, tagsMember } from '../../shared/mentions'
import { isImageType, type Message } from '../../shared/protocol'
import { placeStaff, SYSTEM_ROLE_IDS } from '../../shared/roles'
import { fromMachine, webhookEmbedSummary } from '../../shared/webhooks'
import type { Place, Tagged } from './types'

export type BroadcastKind = 'everyone' | 'here'

const BROADCAST_BATCH_SIZE = 25
const BROADCAST_BATCH_DELAY_MS = 25

/** Who is told of a message when they are not looking: tagged, answered, or following the room. */
export const openNotify = (place: Place) => {
  const { given, store, sockets } = place
  const batchTimers = new Set<ReturnType<typeof setTimeout>>()

  /** Cancel any in-flight broadcast dispatch batches when the place shuts down. */
  const stop = (): void => {
    for (const timer of batchTimers) clearTimeout(timer)
    batchTimers.clear()
  }

  /**
   * Decide and freeze at send time whether a message is an authorized staff broadcast (`@everyone`/`@tous` or `@here`/`@ici`).
   * Only place-level staff (owner, admin, mod, or custom role with staff permissions; never webhooks or bots) can broadcast
   * across all readable members of an open hub without being gated by recent channel participation.
   */
  const broadcastOf = (authorId: string, text: string, e2ee = false): BroadcastKind | null => {
    if (e2ee || !text.includes('@')) return null
    if (authorId.startsWith('hook:') || authorId.startsWith('bot:')) return null
    const found = tagsIn(text, [])
    const hasEveryone = found.some((tag) => tag.kind === 'everyone')
    const hasHere = !hasEveryone && found.some((tag) => tag.kind === 'here')
    if (!hasEveryone && !hasHere) return null
    const rich = place.members.roleOf(authorId)
    if (!placeStaff(rich, store.roles())) return null
    return hasEveryone ? 'everyone' : 'here'
  }

  const dispatchTagged = (items: ReadonlyArray<{ account: string; payload: Tagged }>): void => {
    if (!given.tagged || !items.length) return
    const send = given.tagged
    if (items.length <= BROADCAST_BATCH_SIZE) {
      for (const item of items) send(item.account, item.payload)
      return
    }
    for (let i = 0; i < BROADCAST_BATCH_SIZE; i += 1) {
      const item = items[i]!
      send(item.account, item.payload)
    }
    let offset = BROADCAST_BATCH_SIZE
    const runNext = (): void => {
      if (place.shutDown) return
      const end = Math.min(offset + BROADCAST_BATCH_SIZE, items.length)
      for (; offset < end; offset += 1) {
        const item = items[offset]!
        send(item.account, item.payload)
      }
      if (offset < items.length) {
        const timer = setTimeout(() => {
          batchTimers.delete(timer)
          runNext()
        }, BROADCAST_BATCH_DELAY_MS)
        batchTimers.add(timer)
      }
    }
    const timer = setTimeout(() => {
      batchTimers.delete(timer)
      runNext()
    }, BROADCAST_BATCH_DELAY_MS)
    batchTimers.add(timer)
  }

  /**
   * Tagged in a room, or answered with « @ prévenir » on: told through the front desk (including phones even when desktop
   * is connected).
   */
  const tellTagged = (said: Message, broadcast: BroadcastKind | null = null): Set<string> => {
    const taggedAccounts = new Set<string>()
    if (said.e2ee) return taggedAccounts
    const answered = said.reply && !said.quiet && !said.reply.gone ? said.reply.author : ''
    if (!given.tagged || !given.address || (!said.text.includes('@') && !answered)) return taggedAccounts
    const author = store.member(said.author)
    const fromAccount = store.accountOfMember(said.author) ?? ''
    const ch = store.channel(said.channel)
    const everyone = store.members().filter((row) => !row.banned && !row.left)
    const foldName = (s: string): string => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    const canonicalOwner = new Map<string, string>()
    for (const row of everyone) {
      const k = foldName(row.name.trim())
      if (k && !canonicalOwner.has(k)) canonicalOwner.set(k, row.id)
    }
    // Map recent persona/alt display names spoken in this channel so @AltName pings its owner cleanly,
    // without allowing any persona name to spoof another member's canonical handle.
    const recentMsgs = store.history(said.channel).messages
    const recentAliases = new Map<string, Set<string>>()
    const addAlias = (memberId: string, alias: string | null | undefined): void => {
      const clean = alias?.trim()
      if (!clean) return
      const key = foldName(clean)
      const owner = canonicalOwner.get(key)
      if (!owner || owner === memberId) {
        let set = recentAliases.get(memberId)
        if (!set) { set = new Set(); recentAliases.set(memberId, set) }
        set.add(clean)
      }
    }
    for (const row of everyone) addAlias(row.id, row.handle)
    const recentWriters = new Set<string>()
    for (const h of recentMsgs) {
      recentWriters.add(h.author)
      addAlias(h.author, h.persona?.name)
    }
    const senderName = said.persona?.name?.trim() || author?.name || said.name
    const names = [...everyone.map((row) => row.name), ...[...recentAliases.values()].flatMap((s) => [...s])]
    const staffBroadcast: BroadcastKind | null = !said.webhook && (broadcast === 'everyone' || broadcast === 'here') ? broadcast : null
    const maxTagged = given.open ? 25 : 40
    // On the shared public Hub, non-broadcast @mentions only target members who have already joined/visited the room.
    const joinedSet = given.open && !staffBroadcast ? new Set<string>() : null
    if (joinedSet) {
      for (const wId of recentWriters) joinedSet.add(wId)
      for (const vId of store.roomVisitorIds(said.channel)) joinedSet.add(vId)
      if (ch) {
        if (ch.owner) joinedSet.add(ch.owner)
        for (const mId of ch.mods ?? []) joinedSet.add(mId)
        if (!ch.owner) {
          const roleMap = store.allMemberRoles()
          for (const row of everyone) {
            if (row.left) continue
            const rids = roleMap.get(row.id)
            if (
              row.admin
              || row.mod
              || rids?.includes(SYSTEM_ROLE_IDS.OWNER)
              || rids?.includes(SYSTEM_ROLE_IDS.ADMIN)
              || rids?.includes(SYSTEM_ROLE_IDS.MOD)
            ) {
              joinedSet.add(row.id)
            }
          }
        }
      }
    }
    const serverName = place.page.info().name
    const queued: Array<{ account: string; payload: Tagged }> = []
    let told = 0
    // The one answered first: a reply always reaches them, however many it tags.
    if (answered) everyone.sort((a, b) => Number(b.id === answered) - Number(a.id === answered))
    const isViewing = (memberId: string): boolean => {
      const set = sockets.get(memberId)
      if (!set || set.size === 0) return false
      for (const ws of set) if (ws.data.viewing !== false) return true
      return false
    }
    // Read once: every alias is among the names, so the text holds the same tags whoever they are looked up for.
    const found = tagsIn(said.text, names)
    const mayRead = place.rights.readersOf(said.channel, store.allMemberRoles())
    for (const row of everyone) {
      if (!staffBroadcast && told >= maxTagged) break
      if (row.id === said.author || !mayRead(row)) continue
      if (joinedSet && !joinedSet.has(row.id) && row.id !== answered) continue
      const isOnline = sockets.has(row.id)
      const isRoomActive = recentWriters.has(row.id)
      // On the shared public Hub, non-staff @here/@everyone stay scoped to active channel writers;
      // authorized staff broadcasts reach every active (or online for @here) member who can view the channel.
      // A webhook never tags everyone, whatever sits before its « @tous »: only a tag by name reaches someone.
      const allowHere = !said.webhook && (staffBroadcast === 'here' ? isOnline : (given.open ? (isOnline && isRoomActive) : isOnline))
      const allowEveryone = !said.webhook && (staffBroadcast === 'everyone' ? true : (given.open ? isRoomActive : true))
      const aliases = recentAliases.has(row.id) ? [...recentAliases.get(row.id)!] : undefined
      const tagged = tagsMember(found, row.name, { aliases, allowHere, allowEveryone })
      if (!tagged && (said.quiet || said.reply?.author !== row.id)) continue
      const account = row.account
      if (!account) continue
      if (fromAccount && given.hiddenFrom?.(fromAccount, account)) continue
      told += 1
      taggedAccounts.add(account)
      queued.push({
        account,
        payload: {
          base: given.address,
          server: serverName,
          room: ch?.name ?? '',
          roomId: said.channel,
          channel: said.channel,
          message: said.id,
          from: senderName,
          fromAccount,
          text: said.text.slice(0, 180),
          ...(row.id === answered && !tagged ? { reply: true as const } : {}),
          ...(isViewing(row.id) ? { present: true as const } : {}),
        },
      })
    }
    dispatchTagged(queued)
    return taggedAccounts
  }
  /** Permanent room message push fan-out to non-mentioned members (including standalone text channels). */
  const tellRoomMessage = (said: Message, alreadyTagged: Set<string>): void => {
    if (!given.roomMessage || !given.address) return
    const room = store.channel(said.channel) ?? null
    if (!room || room.ephemeral) return
    const author = store.member(said.author)
    const fromAccount = store.accountOfMember(said.author) ?? ''
    const accounts: string[] = []
    const presentAccounts = new Set<string>()
    const isViewing = (memberId: string): boolean => {
      const set = sockets.get(memberId)
      if (!set || set.size === 0) return false
      for (const ws of set) if (ws.data.viewing !== false) return true
      return false
    }
    const mayRead = place.rights.readersOf(said.channel, store.allMemberRoles())
    for (const row of store.members()) {
      if (row.banned || row.left || row.id === said.author || !mayRead(row)) continue
      const account = row.account
      if (!account || alreadyTagged.has(account)) continue
      if (fromAccount && given.hiddenFrom?.(fromAccount, account)) continue
      accounts.push(account)
      if (isViewing(row.id)) presentAccounts.add(account)
    }
    if (!accounts.length) return
    const attach = said.e2ee ? undefined : (said.files?.length ? (said.files.every((f) => !isImageType(f.type)) ? 'file' : 'picture') : undefined)
    const summaryText = said.e2ee ? '🔒' : (said.text || webhookEmbedSummary(said.embeds)).slice(0, 180)
    const senderName = said.persona?.name?.trim() || author?.name || said.name
    // A webhook's card or a bot's line counts as unread but rings only a tag, unless one opts its room into « Tous ».
    const machine = fromMachine(said)
    given.roomMessage(accounts, {
      base: given.address,
      room: room.name,
      roomId: room.id,
      from: senderName,
      ...(fromAccount ? { fromAccount } : {}),
      text: summaryText,
      ...(attach ? { attach } : {}),
      ...(presentAccounts.size ? { presentAccounts } : {}),
      // On the shared public hub and for webhooks and bots (deploys/CI), default to @mentions-only so phones are never spammed unless a member explicitly opts the channel into 'all'.
      defaultNotify: (given.open || machine) ? 'mentions' : 'all',
      ...(machine ? { webhook: true } : {}),
    })
  }

  return { broadcastOf, tellTagged, tellRoomMessage, stop }
}
