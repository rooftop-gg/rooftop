import type { ServerWebSocket } from 'bun'
import { GROUP_MAX, isGroupId, SUPPORT_BOT_ID, type Group } from '../../shared/home'
import { isPresetAvatar } from '../../shared/profiles'
import { isEmoji } from '../../shared/protocol'
import { hasForbiddenIdentityText } from '../services/safety'
import type { Home, HomeSession } from './types'

/** Groups: who is in, who owns it, and what changes there. */
export const openGroups = (home: Home) => {
  const { db, sockets, tell, tellAll } = home

  // ---- conversations: a friend's (two accounts), or a group's (its id)
  const membersOf = (group: string): string[] => (db.query('SELECT account FROM group_members WHERE grp = ? ORDER BY at, rowid').all(group) as { account: string }[]).map((one) => one.account)
  const inGroup = (group: string, account: string): boolean => !!db.query('SELECT 1 FROM group_members WHERE grp = ? AND account = ?').get(group, account)
  const groupsOf = (account: string): string[] => (db.query('SELECT grp FROM group_members WHERE account = ?').all(account) as { grp: string }[]).map((one) => one.grp)
  /** Current owner of a group: stored owner if still present, else oldest member. */
  const ownerOf = (id: string): string | undefined => {
    const found = db.query('SELECT owner FROM groups WHERE id = ?').get(id) as { owner: string | null } | null
    const members = membersOf(id)
    if (found?.owner && members.includes(found.owner)) return found.owner
    return members[0]
  }
  /** A group as one of its people sees it. */
  const groupOf = (id: string, viewer: string): Group | null => {
    const found = db.query('SELECT name, icon FROM groups WHERE id = ?').get(id) as { name: string; icon: string | null } | null
    if (!found) return null
    const people = membersOf(id).flatMap((account) => {
      const person = home.people.row(account)
      if (!person) return []
      const rooftopTeam = account !== SUPPORT_BOT_ID && Boolean(home.given.isStaff?.(account))
      return [{ id: account, name: person.display_name || person.name, ...(person.avatar ? { avatar: person.avatar } : {}), ...(rooftopTeam ? { rooftopTeam: true as const } : {}) }]
    })
    const owner = ownerOf(id)
    const { lastAt, lastPreview } = home.notes.lastSummary(viewer, id)
    return {
      id,
      name: found.name,
      ...(found.icon ? { icon: found.icon } : {}),
      ...(owner ? { owner } : {}),
      people,
      unread: home.notes.unread(viewer, id),
      ...(lastAt > 0 ? { lastAt } : {}),
      ...(lastPreview ? { lastPreview } : {}),
    }
  }
  /** Each of a group's people told what it is now. */
  const groupChanged = (id: string, opener?: ServerWebSocket<HomeSession>): void => {
    for (const account of membersOf(id)) {
      const group = groupOf(id, account)
      if (group) for (const ws of sockets.get(account) ?? []) tell(ws, { t: 'group', group, ...(ws === opener ? { open: true as const } : {}) })
    }
  }
  // ---- groups: several friends in one conversation, any of them adding their own friends, up to GROUP_MAX
  const canAdd = (me: string, account: string): boolean => home.friends.friends(me, account) && !home.friends.blocked(account, me) && !home.friends.blocked(me, account) && !home.rights.isHidden(me, account) && !home.rights.isHidden(account, me)
  const cleanGroupIcon = (raw: unknown): string | null | undefined => {
    if (raw === undefined) return undefined
    if (raw === null || raw === '') return null
    if (typeof raw === 'string' && (home.files.isPicture(raw) || isPresetAvatar(raw) || isEmoji(raw))) return raw
    return undefined
  }
  const postGroupSystem = (groupId: string, actor: string, text: string): void => {
    home.say.post(actor, groupId, { text, kind: 'system' })
  }
  function makeGroup(ws: ServerWebSocket<HomeSession>, me: string, from: string, asked: string[], rawName?: unknown, rawIcon?: unknown): void {
    const adding = [...new Set(asked.map(String))].filter((one) => one !== me)
    if (from === SUPPORT_BOT_ID || adding.includes(SUPPORT_BOT_ID)) return tell(ws, { t: 'error', code: 'bad' })
    const now = Date.now()
    if (isGroupId(from)) {
      if (!inGroup(from, me)) return tell(ws, { t: 'error', code: 'friends' })
      const already = membersOf(from)
      const fresh = adding.filter((one) => !already.includes(one))
      if (!fresh.length) return
      if (!fresh.every((one) => canAdd(me, one))) return tell(ws, { t: 'error', code: 'friends' })
      if (already.length + fresh.length > GROUP_MAX) return tell(ws, { t: 'error', code: 'full' })
      const maxAt = (db.query('SELECT MAX(at) AS m FROM group_members WHERE grp = ?').get(from) as { m: number | null } | null)?.m ?? 0
      const baseAt = Math.max(now, maxAt + 1)
      fresh.forEach((one, i) => db.query('INSERT INTO group_members (grp, account, at) VALUES (?, ?, ?)').run(from, one, baseAt + i))
      groupChanged(from)
      const actorName = home.people.shownName(me) || me
      for (const one of fresh) postGroupSystem(from, me, `${actorName} a ajouté ${home.people.shownName(one) || one}`)
      return
    }
    // A conversation with a friend becomes a group with others: theirs stays as it was.
    const people = [...new Set([from, ...adding])].filter((one) => one && one !== me)
    if (people.length < 2) return tell(ws, { t: 'error', code: 'bad' })
    if (!people.every((one) => canAdd(me, one))) return tell(ws, { t: 'error', code: 'friends' })
    if (people.length + 1 > GROUP_MAX) return tell(ws, { t: 'error', code: 'full' })
    const name = typeof rawName === 'string' ? rawName.replace(/\s+/g, ' ').trim().slice(0, 40) : ''
    if (name && hasForbiddenIdentityText(name)) return tell(ws, { t: 'error', code: 'bad' })
    const icon = cleanGroupIcon(rawIcon) ?? null
    const id = `g:${crypto.randomUUID().replaceAll('-', '').slice(0, 20)}`
    db.transaction(() => {
      db.query('INSERT INTO groups (id, name, icon, owner, ephemeral, at) VALUES (?, ?, ?, ?, 0, ?)').run(id, name, icon, me, now)
      db.query('INSERT INTO group_members (grp, account, at) VALUES (?, ?, ?)').run(id, me, now)
      people.forEach((one, i) => db.query('INSERT INTO group_members (grp, account, at) VALUES (?, ?, ?)').run(id, one, now + i + 1))
    })()
    groupChanged(id, ws)
  }
  function leaveGroup(me: string, id: string): void {
    if (!inGroup(id, me)) return
    home.call.leaveCallOf(me, id)
    if (!inGroup(id, me)) return
    db.query('DELETE FROM group_members WHERE grp = ? AND account = ?').run(id, me)
    db.query('DELETE FROM reads WHERE who = ? AND other = ?').run(me, id)
    tellAll(me, { t: 'ungroup', id })
    const left = membersOf(id)
    if (left.length) {
      db.query('UPDATE groups SET owner = ? WHERE id = ? AND (owner IS NULL OR owner = ?)').run(left[0]!, id, me)
      home.e2ee.onGroupMemberRemoved(id, me, left)
      groupChanged(id)
      postGroupSystem(id, me, `${home.people.shownName(me) || me} a quitté le groupe`)
      return
    }
    // The last one out: the group and all it held go atomically inside one transaction.
    db.transaction(() => {
      db.query('DELETE FROM reactions WHERE note IN (SELECT id FROM notes WHERE one = ?1 AND other = ?1)').run(id)
      db.query('DELETE FROM notes WHERE one = ?1 AND other = ?1').run(id)
      db.query('DELETE FROM reads WHERE other = ?').run(id)
      db.query('DELETE FROM groups WHERE id = ?').run(id)
      home.e2ee.clearGroupInTx(id)
    })()
  }
  function kickGroup(ws: ServerWebSocket<HomeSession>, me: string, id: string, target: string): void {
    if (!inGroup(id, me) || !target || target === me || !inGroup(id, target)) return
    if (ownerOf(id) !== me) return tell(ws, { t: 'error', code: 'friends' })
    home.call.leaveCallOf(target, id)
    if (!inGroup(id, target)) return
    db.query('DELETE FROM group_members WHERE grp = ? AND account = ?').run(id, target)
    db.query('DELETE FROM reads WHERE who = ? AND other = ?').run(target, id)
    tellAll(target, { t: 'ungroup', id, kicked: true })
    home.e2ee.onGroupMemberRemoved(id, target, membersOf(id))
    groupChanged(id)
    postGroupSystem(id, me, `${home.people.shownName(me) || me} a retiré ${home.people.shownName(target) || target}`)
  }
  function transferGroup(ws: ServerWebSocket<HomeSession>, me: string, id: string, target: string): void {
    if (!inGroup(id, me) || !target || target === me || !inGroup(id, target)) return tell(ws, { t: 'error', code: 'bad' })
    if (ownerOf(id) !== me) return tell(ws, { t: 'error', code: 'forbidden' })
    db.query('UPDATE groups SET owner = ? WHERE id = ?').run(target, id)
    groupChanged(id)
    postGroupSystem(id, me, `${home.people.shownName(me) || me} a transféré la gestion à ${home.people.shownName(target) || target}`)
  }
  function dissolveGroup(id: string): void {
    const members = membersOf(id)
    for (const one of members) tellAll(one, { t: 'ungroup', id })
    db.transaction(() => {
      db.query('DELETE FROM group_members WHERE grp = ?').run(id)
      db.query('DELETE FROM reactions WHERE note IN (SELECT id FROM notes WHERE one = ?1 AND other = ?1)').run(id)
      db.query('DELETE FROM notes WHERE one = ?1 AND other = ?1').run(id)
      db.query('DELETE FROM reads WHERE other = ?').run(id)
      db.query('DELETE FROM groups WHERE id = ?').run(id)
      home.e2ee.clearGroupInTx(id)
    })()
  }

  return {
    membersOf, inGroup, groupsOf, groupOf, groupChanged, cleanGroupIcon, postGroupSystem, makeGroup, leaveGroup, kickGroup, transferGroup,
    dissolveGroup,
  }
}
