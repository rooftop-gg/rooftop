import { GUEST_TARGET, PERM, seesRoom } from '../../../shared/roles'
import type { Store } from '../store'

/** Run after separating legacy text/voice pairs, before accepting sockets.
 * Opening existing history requires an explicit rollout for the place. Once converted,
 * a restart (even without the rollout variable) must not enable old key clients again.
 */
export function useRoleRooms(store: Store, slug: string, rollout?: string): boolean {
  const { db } = store
  const migrated = store.setting('role_rooms_v1') === '1'
  if (!migrated && rollout === undefined) return false
  const selected = rollout?.split(',').some(s => s.trim() === '*' || s.trim() === slug)
  const keyed = db.query("SELECT id, encrypted FROM channels WHERE access = 'key'").all() as { id: string; encrypted: number }[]
  if (!migrated && keyed.length && !selected) return false
  if (migrated && !keyed.length) return true
  db.transaction(() => {
    // setAccess is a manual reset of the See column. A migration must preserve its explicit denials.
    const convert = db.query("UPDATE channels SET access = ?, closed = 0, invite_code = '', no_guests = ? WHERE id = ?")
    for (const room of keyed) {
      // Encrypted channels require restricted membership. Never open them to the whole place.
      if (room.encrypted) {
        const overrides = store.channelOverrides(room.id)
        const before = store.channel(room.id)!
        const roles = store.roles()
        for (const member of store.roomKeys(room.id)) {
          const person = store.member(member)
          if (!person || person.banned || person.left) continue
          const actor = { ...person, roleIds: store.memberRoles(member) }
          if (!seesRoom(actor, before, roles, overrides)) continue
          if (seesRoom(actor, { ...before, access: 'roles', keys: [] }, roles, overrides)) continue
          const prior = overrides.find(o => o.targetKind === 'member' && o.targetId === member)
          if (prior && (prior.deny & PERM.VIEW_CHANNEL)) continue
          store.setChannelOverride(room.id, 'member', member, (prior?.allow ?? 0) | PERM.VIEW_CHANNEL, prior?.deny ?? 0)
        }
      }
      const guestDenied = store.channelOverrides(room.id).some(o => o.targetKind === 'role' && o.targetId === GUEST_TARGET && (o.deny & PERM.VIEW_CHANNEL))
      convert.run(room.encrypted ? 'roles' : 'all', room.encrypted || guestDenied ? 1 : 0, room.id)
    }
    db.exec("DELETE FROM room_keys; UPDATE channels SET invite_code = '' WHERE invite_code != ''")
    store.setSetting('role_rooms_v1', '1')
  })()
  return true
}
