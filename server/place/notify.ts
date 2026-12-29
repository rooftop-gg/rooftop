import { pings, tags } from '../../shared/mentions'
import { isImageType, type Message } from '../../shared/protocol'
import { SYSTEM_ROLE_IDS } from '../../shared/roles'
import { fromMachine, webhookEmbedSummary } from '../../shared/webhooks'
import type { Place } from './types'

/** Who is told of a message when they are not looking: tagged, answered, or following the room. */
export const openNotify = (place: Place) => {
  const { given, store, sockets } = place

  /**
   * Tagged in a room, or answered with « @ prévenir » on: told through the front desk (including phones even when desktop
   * is connected).
   */
  const tellTagged = (said: Message): Set<string> => {
    const taggedAccounts = new Set<string>()
    if (said.e2ee) return taggedAccounts
    const answered = said.reply && !said.quiet && !said.reply.gone ? said.reply.author : ''
    if (!given.tagged || !given.address || (!said.text.includes('@') && !answered)) return taggedAccounts
    const author = store.member(said.author)
    const fromAccount = store.accountOfMember(said.author) ?? ''
    const ch = store.channel(said.channel)
    const everyone = store.members().filter((row) => !row.banned)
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
    const maxTagged = given.open ? 25 : 40
    // On the shared public Hub, a member can only be @mentioned inside rooms they have already joined/visited.
    const joinedSet = given.open ? new Set<string>() : null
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
    let told = 0
    // The one answered first: a reply always reaches them, however many it tags.
    if (answered) everyone.sort((a, b) => Number(b.id === answered) - Number(a.id === answered))
    for (const row of everyone) {
      if (told >= maxTagged) break
      if (row.id === said.author || !place.rights.mayIn(row.id, said.channel)) continue
      if (joinedSet && !joinedSet.has(row.id) && row.id !== answered) continue
      const isOnline = sockets.has(row.id)
      const isRoomActive = recentWriters.has(row.id)
      // On the shared public Hub, scope @here/@everyone to active channel participants so strangers outside are never spammed.
      // A webhook never tags everyone, whatever sits before its « @tous »: only a tag by name reaches someone.
      const allowHere = !said.webhook && (given.open ? (isOnline && isRoomActive) : isOnline)
      const allowEveryone = !said.webhook && (given.open ? isRoomActive : true)
      const aliases = recentAliases.has(row.id) ? [...recentAliases.get(row.id)!] : undefined
      if (!pings(said, row.id, row.name, names, { aliases, allowHere, allowEveryone })) continue
      const account = store.accountOfMember(row.id)
      if (!account) continue
      if (fromAccount && given.hiddenFrom?.(fromAccount, account)) continue
      told += 1
      taggedAccounts.add(account)
      const isViewing = (memberId: string): boolean => {
        const set = sockets.get(memberId)
        if (!set || set.size === 0) return false
        for (const ws of set) if (ws.data.viewing !== false) return true
        return false
      }
      given.tagged(account, { base: given.address, server: place.page.info().name, room: ch?.name ?? '', roomId: said.channel, channel: said.channel, message: said.id, from: senderName, fromAccount, text: said.text.slice(0, 180), ...(row.id === answered && !tags(said.text, row.name, names, { aliases, allowHere, allowEveryone }) ? { reply: true as const } : {}), ...(isViewing(row.id) ? { present: true as const } : {}) })
    }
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
    for (const row of store.members()) {
      if (row.banned || row.id === said.author || !place.rights.mayIn(row.id, said.channel)) continue
      const account = store.accountOfMember(row.id)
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

  return { tellTagged, tellRoomMessage }
}
