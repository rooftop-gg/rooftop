/** Moderation: the log, reports, pauses, and each room's own mods and bans. */

import type { Database } from 'bun:sqlite'
import { cleanTags, isReportWhy, type ModLogEntry, type RoomReport } from '../../../shared/protocol'
import { MOD_LOG_DAYS, ROOM_MOD_OVERRIDE_ALLOW } from '../../../shared/roles'

export function moderationPart(db: Database) {
  const addModLog = (room: string, entry: Omit<ModLogEntry, 'id' | 'at'>, at = Date.now()): void => {
    db.query('DELETE FROM mod_log WHERE at < ?').run(at - MOD_LOG_DAYS * 86_400_000)
    db.query('INSERT INTO mod_log (room, at, actor, actor_name, target, target_name, action, detail, reason) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
      room, at, entry.actor, entry.actorName, entry.target ?? null, entry.targetName ?? null, entry.action, entry.detail?.slice(0, 200) || null, entry.reason?.slice(0, 240) || null,
    )
  }
  type ModLogRow = { id: number; at: number; actor: string; actor_name: string; target: string | null; target_name: string | null; action: string; detail: string | null; reason: string | null; room?: string; room_name?: string | null }
  const mapModLogRow = (row: ModLogRow): ModLogEntry => ({
    id: row.id,
    at: row.at,
    actor: row.actor,
    actorName: row.actor_name,
    ...(row.target ? { target: row.target } : {}),
    ...(row.target_name ? { targetName: row.target_name } : {}),
    action: row.action,
    ...(row.detail ? { detail: row.detail } : {}),
    ...(row.reason ? { reason: row.reason } : {}),
    ...(row.room ? { room: row.room } : {}),
    ...(row.room_name ? { roomName: row.room_name } : {}),
  })
  const modLog = (room: string, limit = 200, now = Date.now()): ModLogEntry[] =>
    (db.query('SELECT id, at, actor, actor_name, target, target_name, action, detail, reason FROM mod_log WHERE room = ? AND at >= ? ORDER BY id DESC LIMIT ?').all(room, now - MOD_LOG_DAYS * 86_400_000, Math.min(500, Math.max(1, limit))) as ModLogRow[])
      .map(mapModLogRow)
  const modLogAll = (limit = 200, now = Date.now()): ModLogEntry[] =>
    (db.query(
      `SELECT m.id, m.room, c.name AS room_name, m.at, m.actor, m.actor_name, m.target, m.target_name, m.action, m.detail, m.reason
       FROM mod_log m
       LEFT JOIN channels c ON c.id = m.room
       WHERE m.at >= ?
       ORDER BY m.id DESC
       LIMIT ?`,
    ).all(now - MOD_LOG_DAYS * 86_400_000, Math.min(500, Math.max(1, limit))) as ModLogRow[])
      .map(mapModLogRow)
  type PauseRow = { room: string; member: string; until: number; reason: string; by: string | null }
  type RoomReportRow = { id: number; room: string; at: number; why: string; by: string; target: string; target_name: string; message: number | null; text: string; state: string }
  const reportOf = (row: RoomReportRow): RoomReport & { room: string; by: string; state: string } => ({
    id: row.id, room: row.room, at: row.at, why: isReportWhy(row.why) ? row.why : 'other', by: row.by, target: row.target, targetName: row.target_name,
    ...(row.message ? { message: row.message } : {}), text: row.text, state: row.state,
  })
  const roomReportsToday = (by: string, now = Date.now(), why?: string): number => (
    why
      ? (db.query('SELECT COUNT(*) AS n FROM room_reports WHERE by = ? AND why = ? AND at > ?').get(by, why, now - 86_400_000) as { n: number }).n
      : (db.query('SELECT COUNT(*) AS n FROM room_reports WHERE by = ? AND at > ?').get(by, now - 86_400_000) as { n: number }).n
  )
  const lastRoomReportAt = (by: string): number | null =>
    (db.query('SELECT MAX(at) AS at FROM room_reports WHERE by = ?').get(by) as { at: number | null } | null)?.at ?? null
  const hasOpenRoomReport = (room: string, by: string, target: string, message: number | null): boolean =>
    !!db.query("SELECT 1 FROM room_reports WHERE room = ? AND by = ? AND target = ? AND message IS ? AND state = 'open'").get(room, by, target, message)
  /** A report kept for the room; false when its author already made too many today (20 total, or 2 for accounts <24h, with `child` counted independently of non-child reports). */
  const addRoomReport = (room: string, entry: Omit<RoomReport, 'id' | 'at'> & { by: string }, now = Date.now(), maxPerDay = 20): boolean => {
    const total = roomReportsToday(entry.by, now)
    if (total >= 20) return false
    const used = entry.why === 'child' && maxPerDay < 20 ? roomReportsToday(entry.by, now, 'child') : total
    if (used >= maxPerDay) return false
    if (hasOpenRoomReport(room, entry.by, entry.target, entry.message ?? null)) return true
    db.query('INSERT INTO room_reports (room, at, why, by, target, target_name, message, text) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
      room, now, entry.why, entry.by, entry.target, entry.targetName, entry.message ?? null, entry.text.slice(0, 2000))
    return true
  }
  const roomReports = (room: string): RoomReport[] =>
    (db.query("SELECT * FROM room_reports WHERE room = ? AND state = 'open' ORDER BY id DESC LIMIT 200").all(room) as RoomReportRow[]).map((row) => {
      const { room: _room, by: _by, state: _state, ...shown } = reportOf(row)
      return shown
    })
  const roomReport = (id: number): (RoomReport & { room: string; by: string; state: string }) | null => {
    const row = db.query('SELECT * FROM room_reports WHERE id = ?').get(id) as RoomReportRow | null
    return row ? reportOf(row) : null
  }
  /** Open reports, room by room. */
  const openReportCounts = (): Map<string, number> =>
    new Map((db.query("SELECT room, COUNT(*) AS n FROM room_reports WHERE state = 'open' GROUP BY room").all() as { room: string; n: number }[]).map((one) => [one.room, one.n]))
  /** Every open report about the same message, or about the same person when it is no message, closes with one act. */
  const closeRoomReports = (id: number, state: 'deleted' | 'paused' | 'dismissed', by: string): void => {
    const one = roomReport(id)
    if (!one) return
    if (one.message) db.query("UPDATE room_reports SET state = ?, done_by = ? WHERE room = ? AND message = ? AND state = 'open'").run(state, by, one.room, one.message)
    else db.query("UPDATE room_reports SET state = ?, done_by = ? WHERE room = ? AND target = ? AND message IS NULL AND state = 'open'").run(state, by, one.room, one.target)
    if (state === 'paused') db.query("UPDATE room_reports SET state = 'paused', done_by = ? WHERE room = ? AND target = ? AND state = 'open'").run(by, one.room, one.target)
  }
  const setPause = (room: string, member: string, until: number, reason: string, by: string | null): void => {
    db.query('INSERT INTO pauses (room, member, until, reason, by) VALUES (?, ?, ?, ?, ?) ON CONFLICT (room, member) DO UPDATE SET until = excluded.until, reason = excluded.reason, by = excluded.by').run(room, member, until, reason.slice(0, 200), by)
  }
  const clearPause = (room: string, member: string): boolean => db.query('DELETE FROM pauses WHERE room = ? AND member = ?').run(room, member).changes > 0
  /** Someone's pause in a room, while it lasts; one that ended is gone. */
  const pauseOf = (room: string, member: string, now = Date.now()): PauseRow | null => {
    const row = db.query('SELECT room, member, until, reason, by FROM pauses WHERE room = ? AND member = ?').get(room, member) as PauseRow | null
    if (row && row.until <= now) { clearPause(room, member); return null }
    return row
  }
  /** Every pause still running, for the timers that lift them. */
  const pauses = (now = Date.now()): PauseRow[] => {
    db.query('DELETE FROM pauses WHERE until <= ?').run(now)
    return db.query('SELECT room, member, until, reason, by FROM pauses').all() as PauseRow[]
  }
  const setRoomOwner = (id: string, owner: string | null): void => { db.query('UPDATE channels SET owner = ? WHERE id = ?').run(owner, id) }
  const setRoomMod = (id: string, member: string, on: boolean): void => {
    if (on) {
      db.query('INSERT OR IGNORE INTO room_mods (channel, member) VALUES (?, ?)').run(id, member)
      const existing = db.query("SELECT allow_mask, deny_mask FROM channel_overrides WHERE channel_id = ? AND target_kind = 'member' AND target_id = ?").get(id, member) as { allow_mask: number; deny_mask: number } | null
      const deny = existing?.deny_mask ?? 0
      const allow = ((existing?.allow_mask ?? 0) | ROOM_MOD_OVERRIDE_ALLOW) & ~deny
      db.query("INSERT INTO channel_overrides (channel_id, target_kind, target_id, allow_mask, deny_mask) VALUES (?, 'member', ?, ?, ?) ON CONFLICT (channel_id, target_kind, target_id) DO UPDATE SET allow_mask = excluded.allow_mask, deny_mask = excluded.deny_mask").run(id, member, allow, deny)
    } else {
      db.query('DELETE FROM room_mods WHERE channel = ? AND member = ?').run(id, member)
      const existing = db.query("SELECT allow_mask, deny_mask FROM channel_overrides WHERE channel_id = ? AND target_kind = 'member' AND target_id = ?").get(id, member) as { allow_mask: number; deny_mask: number } | null
      if (existing) {
        const allow = existing.allow_mask & ~ROOM_MOD_OVERRIDE_ALLOW
        if (allow === 0 && existing.deny_mask === 0) {
          db.query("DELETE FROM channel_overrides WHERE channel_id = ? AND target_kind = 'member' AND target_id = ?").run(id, member)
        } else {
          db.query("UPDATE channel_overrides SET allow_mask = ? WHERE channel_id = ? AND target_kind = 'member' AND target_id = ?").run(allow, id, member)
        }
      }
    }
  }
  const isRoomMod = (id: string, member: string): boolean => !!db.query('SELECT 1 FROM room_mods WHERE channel = ? AND member = ?').get(id, member)
  const setRoomBanned = (id: string, member: string, on: boolean, by: string | null = null): void => {
    if (on) {
      db.query('INSERT OR IGNORE INTO room_bans (channel, member, at, by) VALUES (?, ?, ?, ?)').run(id, member, Date.now(), by)
      db.query('DELETE FROM room_mods WHERE channel = ? AND member = ?').run(id, member)
      db.query('DELETE FROM room_keys WHERE room = ? AND member = ?').run(id, member)
      db.query("UPDATE channel_overrides SET allow_mask = 0 WHERE channel_id = ? AND target_kind = 'member' AND target_id = ?").run(id, member)
      db.query("DELETE FROM channel_overrides WHERE channel_id = ? AND target_kind = 'member' AND target_id = ? AND allow_mask = 0 AND deny_mask = 0").run(id, member)
    } else {
      db.query('DELETE FROM room_bans WHERE channel = ? AND member = ?').run(id, member)
    }
  }
  const roomBanBy = (id: string, member: string): string | null => (db.query('SELECT by FROM room_bans WHERE channel = ? AND member = ?').get(id, member) as { by: string | null } | null)?.by ?? null
  /** Who put each room ban, room by room: those whose author is known. */
  const roomBanners = (): Map<string, Record<string, string>> => {
    const map = new Map<string, Record<string, string>>()
    for (const one of db.query('SELECT channel, member, by FROM room_bans WHERE by IS NOT NULL').all() as { channel: string; member: string; by: string }[]) {
      map.set(one.channel, { ...map.get(one.channel), [one.member]: one.by })
    }
    return map
  }
  const isRoomBanned = (id: string, member: string): boolean => !!db.query('SELECT 1 FROM room_bans WHERE channel = ? AND member = ?').get(id, member)
  const setRoomTags = (id: string, tags: string[]): void => {
    const cleaned = cleanTags(tags)
    db.query('UPDATE channels SET tags = ? WHERE id = ?').run(cleaned.length ? JSON.stringify(cleaned) : '', id)
  }
  type AntiNukeFreezeRow = { member: string; until: number; reason: string; at: number }
  const clearAntiNukeFreeze = (member: string): boolean =>
    db.query('DELETE FROM anti_nuke_freezes WHERE member = ?').run(member).changes > 0
  const antiNukeFreezeOf = (member: string, now = Date.now()): AntiNukeFreezeRow | null => {
    const row = db.query('SELECT member, until, reason, at FROM anti_nuke_freezes WHERE member = ?').get(member) as AntiNukeFreezeRow | null
    if (row && row.until <= now) { clearAntiNukeFreeze(member); return null }
    return row
  }
  const setAntiNukeFreeze = (member: string, until: number, reason: string, at = Date.now()): void => {
    db.query(
      'INSERT INTO anti_nuke_freezes (member, until, reason, at) VALUES (?, ?, ?, ?) ON CONFLICT (member) DO UPDATE SET until = excluded.until, reason = excluded.reason, at = excluded.at',
    ).run(member, until, reason.slice(0, 200), at)
  }
  return {
    addModLog, modLog, modLogAll, roomReportsToday, lastRoomReportAt, hasOpenRoomReport, addRoomReport, roomReports, roomReport, openReportCounts, closeRoomReports,
    setPause, clearPause, pauseOf, pauses, setRoomOwner, setRoomMod, isRoomMod, setRoomBanned, roomBanBy,
    roomBanners, isRoomBanned, setRoomTags,
    antiNukeFreezeOf, setAntiNukeFreeze, clearAntiNukeFreeze,
  }
}

export type ModerationPart = ReturnType<typeof moderationPart>
