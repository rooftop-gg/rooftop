/** Making, copying, ordering and deleting rooms, and their categories. */

import type { Database, Statement } from 'bun:sqlite'
import { type Category, type Channel, cleanTags, cleanVoiceRegion, isRoomTag, type RoomTag } from '../../../shared/protocol'
import { accessWho, type AccessWho } from '../../../shared/roles'
import { type ChatStyleView, isChatStyleView } from '../../../shared/profiles'
import type { RoomsPart } from './rooms'
import type { RolesPart } from './roles'

/** What it uses of the parts before it. */
type Uses = Pick<RoomsPart, 'channel' | 'mirrorAccess' | 'newRoomInviteCode'>
  & Pick<RolesPart, 'channelOverrides' | 'setChannelOverride'>

export function layoutPart(db: Database, {
  channel, mirrorAccess, newRoomInviteCode, channelOverrides, setChannelOverride,
}: Uses) {
  const createChannel = (
    name: string,
    kind: Channel['kind'],
    owner?: string,
    opts?: {
      ephemeral?: boolean
      tag?: RoomTag | ''
      tags?: string[]
      readonly?: boolean
      noInvite?: boolean
      access?: AccessWho
      muteOnJoin?: boolean
      micLocked?: boolean
      modKickOnly?: boolean
      bitrate?: number
      region?: string
      categoryId?: string | null
      stylePolicy?: ChatStyleView
      encrypted?: boolean
    },
  ): Channel => {
    const id = crypto.randomUUID().slice(0, 8)
    const last = (db.query('SELECT MAX(position) AS top FROM channels').get() as { top: number | null }).top ?? 0
    const cleanedTags = opts?.tags ? cleanTags(opts.tags) : []
    const access = opts?.access ?? 'all'
    const inviteCode = access === 'key' ? newRoomInviteCode() : ''
    const bitrateVal = typeof opts?.bitrate === 'number' && Number.isFinite(opts.bitrate) ? Math.max(8_000, Math.min(384_000, Math.round(opts.bitrate))) : 64_000
    const regionVal = kind === 'voice' ? cleanVoiceRegion(opts?.region) : ''
    const styleVal = opts?.stylePolicy && isChatStyleView(opts.stylePolicy) ? opts.stylePolicy : 'full'
    const encryptedVal = opts?.encrypted && kind === 'text' && (access === 'key' || access === 'roles') ? 1 : 0
    db.query('INSERT INTO channels (id, name, kind, position, category_id, owner, ephemeral, tag, tags, readonly, no_invite, access, invite_code, mute_on_join, mic_locked, mod_kick_only, bitrate, region, style_policy, encrypted) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
      id,
      name,
      kind,
      last + 1,
      opts?.categoryId ?? null,
      owner ?? null,
      opts?.ephemeral ? 1 : 0,
      opts?.tag && isRoomTag(opts.tag) ? opts.tag : '',
      cleanedTags.length ? JSON.stringify(cleanedTags) : '',
      opts?.readonly ? 1 : 0,
      opts?.noInvite ? 1 : 0,
      access,
      inviteCode,
      opts?.muteOnJoin || opts?.micLocked ? 1 : 0,
      opts?.micLocked ? 1 : 0,
      opts?.modKickOnly ? 1 : 0,
      bitrateVal,
      regionVal,
      styleVal,
      encryptedVal,
    )
    mirrorAccess(id)
    return channel(id)!
  }
  const categories = (): Category[] =>
    db.query('SELECT id, name, position FROM categories ORDER BY position, name').all() as Category[]
  const category = (id: string): Category | null =>
    (db.query('SELECT id, name, position FROM categories WHERE id = ?').get(id) as Category | null) ?? null
  const createCategory = (name: string): Category => {
    const id = crypto.randomUUID().slice(0, 8)
    const last = (db.query('SELECT MAX(position) AS top FROM categories').get() as { top: number | null }).top ?? 0
    db.query('INSERT INTO categories (id, name, position) VALUES (?, ?, ?)').run(id, name, last + 1)
    return category(id)!
  }
  const renameCategory = (id: string, name: string): void => {
    db.query('UPDATE categories SET name = ? WHERE id = ?').run(name, id)
  }
  const deleteCategory = (id: string): void => {
    db.transaction(() => {
      db.query('UPDATE channels SET category_id = NULL WHERE category_id = ?').run(id)
      db.query('DELETE FROM categories WHERE id = ?').run(id)
    })()
  }
  /** The rows named, in the order named, then the others as they were; null when an id is unknown or said twice, or when none is named. */
  const namedFirst = <T extends { id: string }>(ids: string[], all: T[]): T[] | null => {
    const byId = new Map(all.map((row) => [row.id, row]))
    const seen = new Set<string>()
    const ordered: T[] = []
    for (const id of ids) {
      if (typeof id !== 'string' || seen.has(id) || !byId.has(id)) return null
      seen.add(id)
      ordered.push(byId.get(id)!)
    }
    if (ordered.length === 0) return null
    for (const row of all) if (!seen.has(row.id)) ordered.push(row)
    return ordered
  }
  const savePositions = (update: Statement, ordered: { id: string }[]): void => {
    db.transaction(() => {
      for (let i = 0; i < ordered.length; i += 1) update.run(i + 1, ordered[i]!.id)
    })()
  }
  const reorderCategories = (ids: string[]): boolean => {
    const all = categories()
    const ordered = namedFirst(ids, all)
    if (!ordered) return false
    savePositions(db.query('UPDATE categories SET position = ? WHERE id = ?'), ordered)
    return true
  }
  const setChannelCategory = (id: string, categoryId: string | null): boolean => {
    if (!db.query('SELECT 1 FROM channels WHERE id = ?').get(id)) return false
    if (categoryId !== null && !db.query('SELECT 1 FROM categories WHERE id = ?').get(categoryId)) return false
    db.query('UPDATE channels SET category_id = ? WHERE id = ?').run(categoryId, id)
    return true
  }
  const cloneChannel = (id: string, newName: string, owner?: string): Channel | null => {
    const src = channel(id)
    if (!src) return null
    const made = createChannel(newName, src.kind, owner ?? src.owner, {
      ephemeral: Boolean(src.ephemeral),
      tag: src.tag ?? '',
      tags: src.tags ?? [],
      readonly: Boolean(src.readonly),
      noInvite: Boolean(src.noInvite),
      access: accessWho(src),
      muteOnJoin: Boolean(src.muteOnJoin),
      micLocked: Boolean(src.micLocked),
      modKickOnly: Boolean(src.modKickOnly),
      bitrate: src.bitrate ?? 64_000,
      categoryId: src.categoryId ?? null,
      stylePolicy: src.stylePolicy,
      encrypted: Boolean(src.encrypted),
    })
    // Its « Accès » comes along: who comes in (above) and every line of the grid.
    for (const o of channelOverrides(src.id)) setChannelOverride(made.id, o.targetKind, o.targetId, o.allow, o.deny)
    return channel(made.id)
  }
  const renameChannel = (id: string, name: string): void => { db.query('UPDATE channels SET name = ? WHERE id = ?').run(name, id) }
  const reorderChannels = (kind: Channel['kind'] | 'all', ids: string[]): boolean => {
    const all = db.query('SELECT id, kind, position, name FROM channels ORDER BY position, name').all() as { id: string; kind: Channel['kind']; position: number; name: string }[]
    const update = db.query('UPDATE channels SET position = ? WHERE id = ?')
    if (kind === 'all') {
      const ordered = namedFirst(ids, all)
      if (!ordered) return false
      savePositions(update, ordered)
      return true
    }
    const ordered = namedFirst(ids, all.filter((r) => r.kind === kind))
    if (!ordered) return false
    // Preserve relative cross-kind ordering: replace only the slots held by `kind` in `all`
    // so reordering text channels never pushes previously promoted voice channels back below text.
    let cursor = 0
    savePositions(update, all.map((r) => (r.kind === kind ? ordered[cursor++]! : r)))
    return true
  }
  const deleteChannel = (id: string): void => {
    const childThreads = (db.query('SELECT id FROM threads WHERE parent_channel = ?').all(id) as { id: string }[]).map((r) => r.id)
    for (const tid of childThreads) {
      db.query('DELETE FROM reactions WHERE message IN (SELECT id FROM messages WHERE channel = ?)').run(tid)
      db.query('DELETE FROM messages WHERE channel = ?').run(tid)
      db.query('DELETE FROM deleted_messages WHERE channel = ?').run(tid)
      db.query('DELETE FROM channel_reads WHERE channel = ?').run(tid)
    }
    db.query('DELETE FROM threads WHERE parent_channel = ?').run(id)
    db.query('DELETE FROM reactions WHERE message IN (SELECT id FROM messages WHERE channel = ?)').run(id)
    db.query('DELETE FROM messages WHERE channel = ?').run(id)
    db.query('DELETE FROM deleted_messages WHERE channel = ?').run(id)
    db.query('DELETE FROM channel_reads WHERE channel = ?').run(id)
    db.query('DELETE FROM room_mods WHERE channel = ?').run(id)
    db.query('DELETE FROM channel_overrides WHERE channel_id = ?').run(id)
    db.query('DELETE FROM room_bans WHERE channel = ?').run(id)
    db.query('DELETE FROM room_keys WHERE room = ?').run(id)
    db.query('DELETE FROM pauses WHERE room = ?').run(id)
    db.query('DELETE FROM room_reports WHERE room = ?').run(id)
    db.query('DELETE FROM room_pins WHERE channel = ?').run(id)
    db.query('DELETE FROM room_visitors WHERE room = ?').run(id)
    db.query('DELETE FROM webhooks WHERE channel = ? OR room = ?').run(id, id)
    db.query('DELETE FROM channels WHERE id = ?').run(id)
  }
  return {
    createChannel, categories, category, createCategory, renameCategory, deleteCategory, reorderCategories,
    setChannelCategory, cloneChannel, renameChannel, reorderChannels, deleteChannel,
  }
}

export type LayoutPart = ReturnType<typeof layoutPart>
