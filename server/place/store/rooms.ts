/** Rooms as they are read, and their access, keys, pins and looks. */

import type { Database } from 'bun:sqlite'
import { type Channel, cleanTags, isRoomTag, PINS_MAX, type RoomTag } from '../../../shared/protocol'
import { type ChatStyleView, isChatStyleView } from '../../../shared/profiles'
import { type AccessWho, GUEST_TARGET, PERM, SYSTEM_ROLE_IDS } from '../../../shared/roles'

export function roomsPart(db: Database) {
  type ChannelRow = Omit<Channel, 'categoryId' | 'ephemeral' | 'owner' | 'mods' | 'bans' | 'keys' | 'access' | 'closed' | 'inviteCode' | 'readonly' | 'noInvite' | 'muteOnJoin' | 'micLocked' | 'modKickOnly' | 'bitrate' | 'region' | 'serverDeafened' | 'watch' | 'radio' | 'tag' | 'tags' | 'pinnedMsg' | 'topic' | 'image' | 'stylePolicy' | 'textId' | 'encrypted'> & {
    text_id: string | null
    category_id: string | null
    ephemeral: number
    owner: string | null
    topic: string
    readonly: number
    no_invite: number
    access: string
    invite_code: string
    mute_on_join: number
    mic_locked: number
    mod_kick_only: number
    bitrate: number
    region: string
    tag: string
    tags: string
    pinned_msg: number | null
    image: string | null
    bg: string | null
    banner: string | null
    style_policy: string
    encrypted: number
  }
  const CHAN_COLS = 'id, name, kind, position, text_id, category_id, ephemeral, owner, topic, readonly, no_invite, access, invite_code, mute_on_join, mic_locked, mod_kick_only, bitrate, region, tag, tags, pinned_msg, image, bg, banner, style_policy, encrypted'
  const roomMods = (id: string): string[] => (db.query('SELECT member FROM room_mods WHERE channel = ? ORDER BY rowid').all(id) as { member: string }[]).map((one) => one.member)
  const pinsOf = (id: string): number[] => (db.query('SELECT message FROM room_pins WHERE channel = ? ORDER BY at DESC, rowid DESC').all(id) as { message: number }[]).map((one) => one.message)
  const roomBans = (id: string): string[] => (db.query('SELECT member FROM room_bans WHERE channel = ? ORDER BY at, rowid').all(id) as { member: string }[]).map((one) => one.member)
  const roomKeys = (id: string): string[] => (db.query('SELECT member FROM room_keys WHERE room = ? ORDER BY at, rowid').all(id) as { member: string }[]).map((one) => one.member)
  const roomKeyAt = (roomId: string, memberId: string): number | null =>
    (db.query('SELECT at FROM room_keys WHERE room = ? AND member = ?').get(roomId, memberId) as { at: number } | null)?.at ?? null
  const newRoomInviteCode = (): string => Buffer.from(crypto.getRandomValues(new Uint8Array(12))).toString('base64url')
  const parseStoredTags = (raw: string): string[] => {
    if (!raw) return []
    try { return cleanTags(JSON.parse(raw)) } catch { return [] }
  }
  const channelOf = (
    { text_id, category_id, ephemeral, owner, topic, readonly, no_invite, access, invite_code, mute_on_join, mic_locked, mod_kick_only, bitrate, region, tag, tags, pinned_msg, image, bg, banner, style_policy, encrypted, ...row }: ChannelRow,
    lists?: { mods: Map<string, string[]>; bans: Map<string, string[]>; keys: Map<string, string[]>; pins: Map<string, number[]> },
  ): Channel => {
    const hasRoomMeta = row.kind === 'voice' || row.kind === 'text'
    const pins = hasRoomMeta ? (lists ? lists.pins.get(row.id) ?? [] : pinsOf(row.id)) : []
    const mods = hasRoomMeta ? (lists ? lists.mods.get(row.id) ?? [] : roomMods(row.id)) : []
    const bans = hasRoomMeta ? (lists ? lists.bans.get(row.id) ?? [] : roomBans(row.id)) : []
    const keyed = access === 'key'
    const keys = hasRoomMeta && keyed ? (lists ? lists.keys.get(row.id) ?? [] : roomKeys(row.id)) : []
    const parsedTags = parseStoredTags(tags)
    return {
      ...row,
      ...(category_id ? { categoryId: category_id } : {}),
      ...(ephemeral ? { ephemeral: true as const } : {}),
      ...(owner ? { owner } : {}),
      ...(mods.length ? { mods } : {}),
      ...(bans.length ? { bans } : {}),
      ...(access === 'roles' || keyed ? { access } : {}),
      ...(keyed ? { closed: true as const } : {}),
      ...(keyed && keys.length ? { keys } : {}),
      ...(keyed && invite_code ? { inviteCode: invite_code } : {}),
      ...(readonly ? { readonly: true as const } : {}),
      ...(no_invite ? { noInvite: true as const } : {}),
      ...(mute_on_join ? { muteOnJoin: true as const } : {}),
      ...(mic_locked ? { micLocked: true as const } : {}),
      ...(mod_kick_only ? { modKickOnly: true as const } : {}),
      ...(bitrate && bitrate !== 64_000 ? { bitrate } : {}),
      ...(isRoomTag(tag) ? { tag } : {}),
      ...(parsedTags.length ? { tags: parsedTags } : {}),
      ...(pins.length ? { pinnedMsg: pins[0]!, pins } : {}),
      ...(topic ? { topic } : {}),
      ...(image ? { image } : {}),
      ...(bg ? { bg } : {}),
      ...(banner ? { banner } : {}),
      ...(isChatStyleView(style_policy) && style_policy !== 'full' ? { stylePolicy: style_policy } : {}),
      ...(encrypted ? { encrypted: true as const } : {}),
    }
  }
  const groupChannelMembers = (table: 'room_mods' | 'room_bans', order: string): Map<string, string[]> => {
    const map = new Map<string, string[]>()
    for (const one of db.query(`SELECT channel, member FROM ${table} ORDER BY ${order}`).all() as { channel: string; member: string }[]) {
      let arr = map.get(one.channel)
      if (!arr) { arr = []; map.set(one.channel, arr) }
      arr.push(one.member)
    }
    return map
  }
  const groupRoomKeys = (): Map<string, string[]> => {
    const map = new Map<string, string[]>()
    for (const one of db.query('SELECT room, member FROM room_keys ORDER BY at, rowid').all() as { room: string; member: string }[]) {
      let arr = map.get(one.room)
      if (!arr) { arr = []; map.set(one.room, arr) }
      arr.push(one.member)
    }
    return map
  }
  const channels = (): Channel[] => {
    const rows = db.query(`SELECT ${CHAN_COLS} FROM channels ORDER BY position, name`).all() as ChannelRow[]
    if (!rows.length) return []
    const lists = {
      mods: groupChannelMembers('room_mods', 'rowid'),
      bans: groupChannelMembers('room_bans', 'at, rowid'),
      keys: groupRoomKeys(),
      pins: new Map<string, number[]>(),
    }
    for (const one of db.query('SELECT channel, message FROM room_pins ORDER BY at DESC, rowid DESC').all() as { channel: string; message: number }[]) {
      const list = lists.pins.get(one.channel)
      if (list) list.push(one.message)
      else lists.pins.set(one.channel, [one.message])
    }
    return rows.map((r) => channelOf(r, lists))
  }
  const channel = (id: string): Channel | null => {
    const row = db.query(`SELECT ${CHAN_COLS} FROM channels WHERE id = ?`).get(id) as ChannelRow | null
    return row ? channelOf(row) : null
  }
  const setEphemeral = (id: string, on: boolean): void => { db.query('UPDATE channels SET ephemeral = ? WHERE id = ?').run(on ? 1 : 0, id) }
  const setTopic = (id: string, topic: string): void => { db.query('UPDATE channels SET topic = ? WHERE id = ?').run(topic, id) }
  const setReadonly = (id: string, on: boolean): void => { db.query('UPDATE channels SET readonly = ? WHERE id = ?').run(on ? 1 : 0, id) }
  /**
   * The columns the previous version reads, kept true to `access`: `closed` for a key, `no_guests` for the
   * guests' line unticked, and on « Rôles choisis » the members' line « Voir » unticked unless it is ticked.
   */
  const mirrorAccess = (id: string): void => {
    const view = PERM.VIEW_CHANNEL
    const row = db.query('SELECT access FROM channels WHERE id = ?').get(id) as { access: string } | null
    if (!row) return
    if (row.access === 'roles') {
      db.query(`INSERT INTO channel_overrides (channel_id, target_kind, target_id, allow_mask, deny_mask) VALUES (?, 'role', '${SYSTEM_ROLE_IDS.MEMBER}', 0, ${view}) ON CONFLICT (channel_id, target_kind, target_id) DO UPDATE SET deny_mask = CASE WHEN (allow_mask & ${view}) != 0 THEN deny_mask ELSE deny_mask | ${view} END`).run(id)
    }
    db.query(`UPDATE channels SET closed = (access = 'key'), no_guests = (access = 'roles' OR EXISTS (SELECT 1 FROM channel_overrides WHERE channel_id = channels.id AND target_kind = 'role' AND target_id = '${GUEST_TARGET}' AND (deny_mask & ${view}) != 0)) WHERE id = ?`).run(id)
  }
  /**
   * M1, who comes in: the mode, a key's code when it becomes one, and the « Voir » column back to as it comes (the
   * mode says it now: nobody ticked on « Rôles choisis », everyone by their line on « Tout le monde »).
   */
  const setAccess = (id: string, access: AccessWho): void => {
    const view = PERM.VIEW_CHANNEL
    db.transaction(() => {
      const cur = db.query('SELECT invite_code FROM channels WHERE id = ?').get(id) as { invite_code: string } | null
      const code = access === 'key' ? (cur?.invite_code || newRoomInviteCode()) : (cur?.invite_code ?? '')
      db.query('UPDATE channels SET access = ?, invite_code = ? WHERE id = ?').run(access, code, id)
      // A key keeps everyone ticked or unticked and the guests turned away, only the members' line goes;
      // « Rôles choisis » starts from nobody ticked, by line or by name, guests still out; « Tout le monde » unticks nobody.
      const clear = (where: string) => db.query(`UPDATE channel_overrides SET allow_mask = allow_mask & ~${view}, deny_mask = deny_mask & ~${view} WHERE channel_id = ? AND ${where}`).run(id)
      if (access === 'key') clear(`target_kind = 'role' AND target_id = '${SYSTEM_ROLE_IDS.MEMBER}'`)
      else if (access === 'roles') {
        clear(`target_kind = 'role' AND target_id != '${GUEST_TARGET}'`)
        db.query(`UPDATE channel_overrides SET allow_mask = allow_mask & ~${view} WHERE channel_id = ? AND target_kind = 'member'`).run(id)
      } else clear("target_kind = 'role'")
      db.query('DELETE FROM channel_overrides WHERE channel_id = ? AND allow_mask = 0 AND deny_mask = 0').run(id)
      mirrorAccess(id)
    })()
  }
  const rotateRoomKey = (id: string): string => {
    const code = newRoomInviteCode()
    db.query('UPDATE channels SET invite_code = ? WHERE id = ?').run(code, id)
    return code
  }
  const grantRoomKey = (roomId: string, memberId: string, at = Date.now()): boolean => {
    const res = db.query('INSERT OR IGNORE INTO room_keys (room, member, at) VALUES (?, ?, ?)').run(roomId, memberId, at)
    return res.changes > 0
  }
  const revokeRoomKey = (roomId: string, memberId: string): void => {
    db.query('DELETE FROM room_keys WHERE room = ? AND member = ?').run(roomId, memberId)
  }
  const transferRoomKeys = (fromMember: string, toMember: string): void => {
    if (fromMember === toMember) return
    const rows = db.query('SELECT room, at FROM room_keys WHERE member = ?').all(fromMember) as { room: string; at: number }[]
    for (const row of rows) {
      db.query('INSERT OR IGNORE INTO room_keys (room, member, at) VALUES (?, ?, ?)').run(row.room, toMember, row.at)
    }
    db.query('DELETE FROM room_keys WHERE member = ?').run(fromMember)
  }
  const setNoInvite = (id: string, on: boolean): void => { db.query('UPDATE channels SET no_invite = ? WHERE id = ?').run(on ? 1 : 0, id) }
  const setMuteOnJoin = (id: string, on: boolean): void => { db.query('UPDATE channels SET mute_on_join = ? WHERE id = ?').run(on ? 1 : 0, id) }
  const setMicLocked = (id: string, on: boolean): void => { db.query('UPDATE channels SET mic_locked = ? WHERE id = ?').run(on ? 1 : 0, id) }
  const setModKickOnly = (id: string, on: boolean): void => { db.query('UPDATE channels SET mod_kick_only = ? WHERE id = ?').run(on ? 1 : 0, id) }
  const setBitrate = (id: string, bitrate: number): void => {
    const clamped = Math.max(8_000, Math.min(384_000, Math.round(bitrate)))
    db.query('UPDATE channels SET bitrate = ? WHERE id = ?').run(clamped, id)
  }
  const setTag = (id: string, tag: RoomTag | ''): void => { db.query('UPDATE channels SET tag = ? WHERE id = ?').run(tag, id) }
  /** Pinned in a room, now its first pin; false when it already holds PINS_MAX others. Pinned again, it comes first. */
  const addPin = (id: string, msgId: number): boolean => {
    const known = !!db.query('SELECT 1 FROM room_pins WHERE channel = ? AND message = ?').get(id, msgId)
    if (!known && pinsOf(id).length >= PINS_MAX) return false
    db.query('INSERT INTO room_pins (channel, message, at) VALUES (?, ?, ?) ON CONFLICT (channel, message) DO UPDATE SET at = excluded.at').run(id, msgId, Date.now())
    return true
  }
  const removePin = (id: string, msgId: number): void => { db.query('DELETE FROM room_pins WHERE channel = ? AND message = ?').run(id, msgId) }
  const setImage = (id: string, file: string | null): void => { db.query('UPDATE channels SET image = ? WHERE id = ?').run(file, id) }
  const setRoomBg = (id: string, bg: string | null): void => { db.query('UPDATE channels SET bg = ? WHERE id = ?').run(bg, id) }
  const setRoomBanner = (id: string, file: string | null): void => { db.query('UPDATE channels SET banner = ? WHERE id = ?').run(file, id) }
  const setStylePolicy = (id: string, policy: ChatStyleView): void => {
    db.query('UPDATE channels SET style_policy = ? WHERE id = ?').run(isChatStyleView(policy) ? policy : 'full', id)
  }
  return {
    roomMods, roomBans, roomKeys, roomKeyAt, newRoomInviteCode, channels, channel, setEphemeral, setTopic,
    setReadonly, mirrorAccess, setAccess, rotateRoomKey, grantRoomKey, revokeRoomKey, transferRoomKeys, setNoInvite,
    setMuteOnJoin, setMicLocked, setModKickOnly, setBitrate, setTag, addPin, removePin, setImage, setRoomBg, setRoomBanner,
    setStylePolicy,
  }
}

export type RoomsPart = ReturnType<typeof roomsPart>
