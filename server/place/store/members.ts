/** Members: their names, looks, rights, accounts, passkeys and devices. */

import type { Database } from 'bun:sqlite'
import type { MemberRow } from '../store'
import { ownerAccount, setOwner } from '../owner'
import type { PasskeyRef } from '../../../shared/protocol'
import type { DatabasePart } from './database'

/** What it uses of the parts before it. */
type Uses = Pick<DatabasePart, 'LEGACY_MODBOT_ID' | 'setting' | 'setSetting'>

/** Canonical SQL predicate for an identified member (account-backed, place-email-backed, or legacy owner — never an unlinked anonymous guest). */
export const IDENTIFIED_MEMBER_SQL = '(account IS NOT NULL OR email IS NOT NULL OR admin = 1)'

export function membersPart(db: Database, { LEGACY_MODBOT_ID, setting, setSetting }: Uses) {
  type RawMember = { id: string; name: string; admin: number; mod: number; banned: number; ban_note: string | null; avatar: string | null; mood: string | null; persona_avatar: string | null; color: string | null; handle: string | null; account: string | null; left: number; joined: number }
  const COLUMNS = 'id, name, admin, mod, banned, ban_note, avatar, mood, persona_avatar, color, handle, account, "left", joined'
  const toMember = (row: RawMember | null): MemberRow | null =>
    row ? { id: row.id, name: row.name, admin: row.admin === 1, mod: row.mod === 1, banned: row.banned === 1, banNote: row.ban_note ?? null, avatar: row.avatar, mood: row.mood, personaAvatar: row.persona_avatar, color: row.color, handle: row.handle, account: row.account, player: row.account !== null, left: row.left === 1, joined: row.joined || 0 } : null
  const member = (id: string): MemberRow | null =>
    toMember(db.query(`SELECT ${COLUMNS} FROM members WHERE id = ?`).get(id) as RawMember | null)
  /** Who belongs here: identified members who have not left (includes banned for internal/moderation checks). */
  const members = (): MemberRow[] =>
    (db.query(`SELECT ${COLUMNS} FROM members WHERE "left" = 0 AND ${IDENTIFIED_MEMBER_SQL} AND id != ? ORDER BY joined`).all(LEGACY_MODBOT_ID) as RawMember[]).map((row) => toMember(row)!)
  /** Active non-banned identified members — shares the exact canonical predicate with `memberCount()`. */
  const activeMembers = (): MemberRow[] =>
    (db.query(`SELECT ${COLUMNS} FROM members WHERE "left" = 0 AND banned = 0 AND ${IDENTIFIED_MEMBER_SQL} AND id != ? ORDER BY joined`).all(LEGACY_MODBOT_ID) as RawMember[]).map((row) => toMember(row)!)
  /** The same people, with only what says who leads here: what listing the rooms needs of them. */
  const activeMarks = (): { id: string; admin: boolean; mod: boolean }[] =>
    (db.query(`SELECT id, admin, mod FROM members WHERE "left" = 0 AND banned = 0 AND ${IDENTIFIED_MEMBER_SQL} AND id != ? ORDER BY joined`).all(LEGACY_MODBOT_ID) as { id: string; admin: number; mod: number }[]).map((row) => ({ id: row.id, admin: row.admin === 1, mod: row.mod === 1 }))
  /** Banned identified members (sent only to staff and place moderators so the Bans panel keeps working). */
  const bannedMembers = (): MemberRow[] =>
    (db.query(`SELECT ${COLUMNS} FROM members WHERE "left" = 0 AND banned = 1 AND ${IDENTIFIED_MEMBER_SQL} AND id != ? ORDER BY joined`).all(LEGACY_MODBOT_ID) as RawMember[]).map((row) => toMember(row)!)
  /** How many belong here (identified, not gone, not banned), counted by the database without reading them. */
  const memberCount = (): number =>
    (db.query(`SELECT COUNT(*) AS n FROM members WHERE "left" = 0 AND banned = 0 AND ${IDENTIFIED_MEMBER_SQL} AND id != ?`).get(LEGACY_MODBOT_ID) as { n: number }).n
  /** How many voice rooms, counted the same way. */
  const voiceRoomCount = (): number => (db.query("SELECT COUNT(*) AS n FROM channels WHERE kind = 'voice'").get() as { n: number }).n
  /** Someone at the door: known, they keep their name unless they come with another. */
  const admit = (id: string, name: string, account: string | null = null): MemberRow => {
    db.query('INSERT INTO members (id, name, joined, account) VALUES (?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET name = excluded.name, account = COALESCE(members.account, excluded.account)').run(id, name, Date.now(), account)
    return member(id)!
  }
  const rename = (id: string, name: string): void => { db.query('UPDATE members SET name = ? WHERE id = ?').run(name, id) }
  const setNamed = (id: string, on: boolean): void => { db.query('UPDATE members SET named = ? WHERE id = ?').run(on ? 1 : 0, id) }
  const named = (id: string): boolean => !!(db.query('SELECT named FROM members WHERE id = ?').get(id) as { named: number } | null)?.named
  const setLocalNamed = (id: string, on: boolean): void => { db.query('UPDATE members SET local_name = ? WHERE id = ?').run(on ? 1 : 0, id) }
  const localNamed = (id: string): boolean => !!(db.query('SELECT local_name FROM members WHERE id = ?').get(id) as { local_name: number } | null)?.local_name
  const handleExp = (id: string): number => (db.query('SELECT handle_exp FROM members WHERE id = ?').get(id) as { handle_exp: number | null } | null)?.handle_exp ?? 0
  const setHandleExp = (id: string, exp: number): void => {
    if (!Number.isFinite(exp) || exp <= 0) return
    db.query('UPDATE members SET handle_exp = MAX(COALESCE(handle_exp, 0), ?) WHERE id = ?').run(exp, id)
  }
  const setAvatar = (id: string, file: string | null): void => { db.query('UPDATE members SET avatar = ? WHERE id = ?').run(file, id) }
  const setPersonaAvatar = (id: string, file: string | null): void => { db.query('UPDATE members SET persona_avatar = ? WHERE id = ?').run(file, id) }
  const setProfileMeta = (id: string, patch: { color?: string | null; handle?: string | null }): void => {
    if (patch.color !== undefined) db.query('UPDATE members SET color = ? WHERE id = ?').run(patch.color, id)
    if (patch.handle !== undefined) db.query('UPDATE members SET handle = ? WHERE id = ?').run(patch.handle, id)
  }
  const setMood = (id: string, mood: string | null): void => { db.query('UPDATE members SET mood = ? WHERE id = ?').run(mood, id) }
  const setMod = (id: string, on: boolean): void => {
    db.transaction(() => {
      if (on) db.query("INSERT OR IGNORE INTO member_roles (member_id, role_id) VALUES (?, 'mod')").run(id)
      else db.query("DELETE FROM member_roles WHERE member_id = ? AND role_id = 'mod'").run(id)
      const hasAdminRole = !!db.query("SELECT 1 FROM member_roles WHERE member_id = ? AND role_id = 'admin'").get(id)
      db.query('UPDATE members SET mod = ? WHERE id = ?').run(on || hasAdminRole ? 1 : 0, id)
    })()
  }
  const setBanned = (id: string, on: boolean, by: string | null = null): void => {
    db.query('UPDATE members SET banned = ?, banned_by = ?, ban_note = CASE WHEN ? THEN ban_note ELSE NULL END, mod = CASE WHEN ? THEN 0 ELSE mod END WHERE id = ?').run(on ? 1 : 0, on ? by : null, on ? 1 : 0, on ? 1 : 0, id)
    if (on) db.query("DELETE FROM member_roles WHERE member_id = ? AND role_id != 'owner'").run(id)
  }
  const setBanNote = (id: string, note: string | null): boolean => {
    const clean = typeof note === 'string'
      ? note.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 240)
      : ''
    return db.query('UPDATE members SET ban_note = ? WHERE id = ? AND banned = 1').run(clean || null, id).changes > 0
  }
  const bannedBy = (id: string): string | null => (db.query('SELECT banned_by FROM members WHERE id = ?').get(id) as { banned_by: string | null } | null)?.banned_by ?? null
  const setLeft = (id: string, on: boolean): void => {
    db.query('UPDATE members SET "left" = ?, mod = CASE WHEN ? THEN 0 ELSE mod END WHERE id = ?').run(on ? 1 : 0, on ? 1 : 0, id)
    if (on) db.query("DELETE FROM member_roles WHERE member_id = ? AND role_id != 'owner'").run(id)
  }
  const demoteOtherOwners = (keepId: string): string[] => {
    const others = db.query(
      `SELECT id, "left", banned FROM members WHERE id != ?1 AND (
        admin = 1 OR EXISTS (SELECT 1 FROM member_roles WHERE member_id = members.id AND role_id = 'owner')
      )`,
    ).all(keepId) as Array<{ id: string; left: number; banned: number }>
    if (others.length === 0) return []
    const hasAdminRole = !!db.query("SELECT 1 FROM roles WHERE id = 'admin'").get()
    for (const other of others) {
      const keepAsAdmin = hasAdminRole && other.left === 0 && other.banned === 0
      db.query('UPDATE members SET admin = 0, mod = CASE WHEN ? THEN 1 ELSE 0 END WHERE id = ?').run(keepAsAdmin ? 1 : 0, other.id)
      db.query("DELETE FROM member_roles WHERE member_id = ? AND role_id = 'owner'").run(other.id)
      if (keepAsAdmin) db.query("INSERT OR IGNORE INTO member_roles (member_id, role_id) VALUES (?, 'admin')").run(other.id)
    }
    return others.map((r) => r.id)
  }
  const makeAdmin = (id: string): string[] =>
    db.transaction(() => {
      const demoted = demoteOtherOwners(id)
      db.query('UPDATE members SET admin = 1, mod = 0 WHERE id = ?').run(id)
      db.query("DELETE FROM member_roles WHERE member_id = ? AND role_id IN ('admin', 'mod')").run(id)
      db.query("INSERT OR IGNORE INTO member_roles (member_id, role_id) VALUES (?, 'owner')").run(id)
      const acc = (db.query('SELECT account FROM members WHERE id = ?').get(id) as { account: string | null } | null)?.account
      if (acc) setOwner({ setSetting }, acc)
      return demoted
    })()
  const setAdmin = (id: string, on: boolean): string[] => {
    if (on) return makeAdmin(id)
    return db.transaction(() => {
      db.query('UPDATE members SET admin = 0 WHERE id = ?').run(id)
      db.query("DELETE FROM member_roles WHERE member_id = ? AND role_id = 'owner'").run(id)
      const acc = (db.query('SELECT account FROM members WHERE id = ?').get(id) as { account: string | null } | null)?.account
      if (acc && ownerAccount({ setting }) === acc) setSetting('owner_account', '')
      return []
    })()
  }
  /**
   * Enforce the single-owner invariant on any server (idempotent startup repair + live hub reconciliation):
   * strictly at most one member holds `admin = 1` and the `owner` role; any duplicate owners are demoted to `admin`.
   */
  const reconcileSingleOwner = (opts?: { isPreferredAccount?: (account: string) => boolean }): { ownerId: string | null; demoted: string[] } => {
    const ownerRows = db.query(
      `SELECT m.id, m.account, m.admin, m.mod, m.banned, m."left"
       FROM members m
       WHERE m.id != ?1 AND (m.admin = 1 OR EXISTS (SELECT 1 FROM member_roles mr WHERE mr.member_id = m.id AND mr.role_id = 'owner'))
       ORDER BY m."left" ASC, m.banned ASC, m.admin DESC, m.joined ASC, m.rowid ASC`,
    ).all(LEGACY_MODBOT_ID) as Array<{ id: string; account: string | null; admin: number; mod: number; banned: number; left: number }>
    const ownerAcc = ownerAccount({ setting })
    let preferredId: string | null = null
    if (opts?.isPreferredAccount) {
      const candidates = db.query(
        `SELECT id, account, admin FROM members
         WHERE id != ?1 AND "left" = 0 AND banned = 0 AND account IS NOT NULL
         ORDER BY admin DESC, joined ASC, rowid ASC`,
      ).all(LEGACY_MODBOT_ID) as Array<{ id: string; account: string; admin: number }>
      const matching = candidates.filter((c) => opts.isPreferredAccount!(c.account))
      if (matching.length > 0) {
        preferredId = (ownerAcc ? matching.find((c) => c.account === ownerAcc)?.id : null) ?? matching[0]!.id
      }
    }
    const ownerBySetting = ownerAcc
      ? (db.query('SELECT id, banned, "left" FROM members WHERE account = ? AND "left" = 0 AND banned = 0 LIMIT 1').get(ownerAcc) as { id: string } | null)
      : null
    const winnerId = preferredId ?? ownerBySetting?.id ?? ownerRows[0]?.id ?? null
    if (!winnerId) return { ownerId: null, demoted: [] }
    const winnerRow = db.query('SELECT id, account, admin, mod FROM members WHERE id = ?').get(winnerId) as { id: string; account: string | null; admin: number; mod: number } | null
    if (!winnerRow) return { ownerId: null, demoted: [] }
    const winnerRoles = (db.query('SELECT role_id FROM member_roles WHERE member_id = ?').all(winnerId) as { role_id: string }[]).map((r) => r.role_id)
    const alreadyClean =
      ownerRows.length === 1
      && ownerRows[0]!.id === winnerId
      && winnerRow.admin === 1
      && winnerRow.mod === 0
      && winnerRoles.includes('owner')
      && !winnerRoles.includes('admin')
      && !winnerRoles.includes('mod')
      && (!winnerRow.account || ownerAcc === winnerRow.account)
    if (alreadyClean) return { ownerId: winnerId, demoted: [] }
    const demoted = makeAdmin(winnerId)
    return { ownerId: winnerId, demoted }
  }
  /** Atomically transfer server ownership from `fromId` to `toId`, demoting `fromId` to `admin` when available and clearing any leftover claim key. */
  const transferOwnership = (fromId: string, toId: string, nextOwnerAccount: string | null): boolean =>
    db.transaction(() => {
      if (fromId === toId) return false
      const from = db.query('SELECT id, admin FROM members WHERE id = ?').get(fromId) as { id: string; admin: number } | null
      const to = db.query('SELECT id, banned, "left" FROM members WHERE id = ?').get(toId) as { id: string; banned: number; left: number } | null
      if (!from || from.admin !== 1 || !to || to.banned === 1 || to.left === 1) return false
      demoteOtherOwners(toId)
      db.query('UPDATE members SET admin = 1, mod = 0 WHERE id = ?').run(toId)
      db.query("DELETE FROM member_roles WHERE member_id = ? AND role_id IN ('mod', 'admin')").run(toId)
      db.query("INSERT OR IGNORE INTO member_roles (member_id, role_id) VALUES (?, 'owner')").run(toId)
      if (nextOwnerAccount) setOwner({ setSetting }, nextOwnerAccount)
      setSetting('admin_key', '')
      return true
    })()
  /** The address an account is known by: its owner's alone to see, never sent to the others. */
  const emailOf = (id: string): string | null => (db.query('SELECT email FROM members WHERE id = ?').get(id) as { email: string | null } | null)?.email ?? null
  const emailSidOf = (id: string): string | null => (db.query('SELECT email_sid FROM members WHERE id = ?').get(id) as { email_sid: string | null } | null)?.email_sid ?? null
  const memberByEmail = (email: string): MemberRow | null => {
    const found = db.query('SELECT id FROM members WHERE email = ?').get(email) as { id: string } | null
    return found ? member(found.id) : null
  }
  const setEmail = (id: string, email: string, createdSid?: string | null): void => {
    db.query('UPDATE members SET email = ?, email_sid = ? WHERE id = ?').run(email, createdSid ?? null, id)
  }
  const clearEmailForSid = (memberId: string, sid: string): void => {
    db.query('UPDATE members SET email = NULL, email_sid = NULL WHERE id = ? AND email_sid = ?').run(memberId, sid)
  }
  const clearOtherEmail = (memberId: string, keepSid: string | null): void => {
    if (keepSid) {
      db.query('UPDATE members SET email = NULL, email_sid = NULL WHERE id = ? AND account IS NOT NULL AND (email_sid IS NULL OR email_sid != ?)').run(memberId, keepSid)
    } else {
      db.query('UPDATE members SET email = NULL, email_sid = NULL WHERE id = ? AND account IS NOT NULL').run(memberId)
    }
  }
  /** The Rooftop account a member is: the same person from any computer they sign in on. */
  const memberOfAccount = (account: string): MemberRow | null => {
    const found = db.query('SELECT id FROM members WHERE account = ?').get(account) as { id: string } | null
    return found ? member(found.id) : null
  }
  const accountOfMember = (id: string): string | null =>
    (db.query('SELECT account FROM members WHERE id = ?').get(id) as { account: string | null } | null)?.account ?? null
  const tieAccount = (id: string, account: string): void => {
    db.query('UPDATE members SET account = ? WHERE id = ? AND (account IS NULL OR account = ?)').run(account, id, account)
  }
  /** Whether someone with an account is called this here (display name or verified @handle), whoever they are, connected or not. */
  const accountNamed = (name: string, except: string): boolean =>
    db.query('SELECT 1 FROM members WHERE account IS NOT NULL AND "left" = 0 AND (lower(name) = lower(?) OR lower(handle) = lower(?)) AND id <> ?').get(name, name, except) !== null
  const hasAdmin = (): boolean => !!db.query('SELECT 1 FROM members WHERE admin = 1 LIMIT 1').get()
  /** The accounts of whoever is marked admin here (one person, as a rule). */
  const adminAccounts = (): string[] =>
    (db.query('SELECT account FROM members WHERE admin = 1 AND account IS NOT NULL').all() as { account: string }[]).map((row) => row.account)

  /**
   * An account: the passkeys that prove a member, and the devices let into it. A device is known
   * by its own key; one that was let into an account is that member from then on.
   */
  const passkey = (id: string): { id: string; member: string; key: string; counter: number; createdSid: string | null } | null => {
    const row = db.query('SELECT id, member, key, counter, created_sid FROM passkeys WHERE id = ?').get(id) as { id: string; member: string; key: string; counter: number; created_sid: string | null } | null
    return row ? { id: row.id, member: row.member, key: row.key, counter: row.counter, createdSid: row.created_sid ?? null } : null
  }
  const passkeysOf = (memberId: string): PasskeyRef[] =>
    db.query('SELECT id, label, added, used FROM passkeys WHERE member = ? ORDER BY added').all(memberId) as PasskeyRef[]
  const addPasskey = (made: { id: string; key: string; counter: number }, memberId: string, label: string, createdSid?: string | null): boolean =>
    db.query('INSERT OR IGNORE INTO passkeys (id, member, key, counter, label, added, created_sid) VALUES (?, ?, ?, ?, ?, ?, ?)').run(made.id, memberId, made.key, made.counter, label, Date.now(), createdSid ?? null).changes > 0
  const usedPasskey = (id: string, counter: number): void => { db.query('UPDATE passkeys SET counter = ?, used = ? WHERE id = ?').run(counter, Date.now(), id) }
  const removePasskey = (id: string, memberId: string): void => { db.query('DELETE FROM passkeys WHERE id = ? AND member = ?').run(id, memberId) }
  const removePasskeysForSid = (memberId: string, sid: string): void => {
    db.query('DELETE FROM passkeys WHERE member = ? AND created_sid = ?').run(memberId, sid)
  }
  const removeOtherPasskeys = (memberId: string, keepSid: string | null): void => {
    if (keepSid) db.query('DELETE FROM passkeys WHERE member = ? AND (created_sid IS NULL OR created_sid != ?)').run(memberId, keepSid)
    else db.query('DELETE FROM passkeys WHERE member = ?').run(memberId)
  }
  const deviceMember = (key: string): string | null =>
    (db.query('SELECT member FROM devices WHERE key = ?').get(key) as { member: string } | null)?.member ?? null
  const localDeviceLink = (key: string, memberId: string): { createdSid: string | null } | null => {
    const row = db.query('SELECT created_sid FROM devices WHERE key = ? AND member = ? AND local = 1').get(key, memberId) as { created_sid: string | null } | null
    return row ? { createdSid: row.created_sid ?? null } : null
  }
  const isLocalLinkedDevice = (key: string, memberId: string): boolean => localDeviceLink(key, memberId) !== null
  const linkDevice = (key: string, memberId: string, createdSid?: string | null): void => {
    db.query('INSERT INTO devices (key, member, added, local, created_sid) VALUES (?, ?, ?, 1, ?) ON CONFLICT (key) DO UPDATE SET member = excluded.member, added = excluded.added, local = 1, created_sid = excluded.created_sid').run(key, memberId, Date.now(), createdSid ?? null)
  }
  const removeDevice = (key: string, memberId: string): void => {
    db.query('DELETE FROM devices WHERE key = ? AND member = ?').run(key, memberId)
  }
  const removeDevicesForSid = (memberId: string, sid: string): void => {
    db.query('DELETE FROM devices WHERE member = ? AND created_sid = ?').run(memberId, sid)
  }
  const removeOtherDevices = (memberId: string, keepSid: string | null): void => {
    if (keepSid) db.query('DELETE FROM devices WHERE member = ? AND (created_sid IS NULL OR created_sid != ?)').run(memberId, keepSid)
    else db.query('DELETE FROM devices WHERE member = ?').run(memberId)
  }
  return {
    member, members, activeMembers, activeMarks, bannedMembers, memberCount, voiceRoomCount, admit, rename, setNamed, named, setLocalNamed, localNamed,
    handleExp, setHandleExp, setAvatar, setPersonaAvatar, setProfileMeta, setMood, setMod, setBanned, setBanNote, bannedBy,
    setLeft, makeAdmin, setAdmin, reconcileSingleOwner, transferOwnership, emailOf, emailSidOf, memberByEmail, setEmail, clearEmailForSid, clearOtherEmail, memberOfAccount,
    accountOfMember, tieAccount, accountNamed, hasAdmin, adminAccounts, passkey, passkeysOf, addPasskey, usedPasskey,
    removePasskey, removePasskeysForSid, removeOtherPasskeys, deviceMember, localDeviceLink, isLocalLinkedDevice, linkDevice, removeDevice, removeDevicesForSid, removeOtherDevices,
  }
}
