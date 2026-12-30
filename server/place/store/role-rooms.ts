import { effectiveRoleIdsOf, PERM, seesRoom } from '../../../shared/roles'
import type { Store } from '../store'

/** After splitting legacy text/voice pairs, before accepting sockets. A failed
 * conversion must leave both the old keys and the old permissions intact. */
export function useRoleRooms(store: Store, legacyRoomKeys = false): boolean {
  const { db } = store
  const migrated = store.setting('role_rooms_v1') === '1'
  if (legacyRoomKeys && !migrated) return false
  const keyed = db.query("SELECT id FROM channels WHERE access = 'key'").all() as { id: string }[]
  if (migrated && !keyed.length) return true
  db.transaction(() => {
    const roles = store.roles()
    for (const { id } of keyed) {
      const room = store.channel(id)!
      const overrides = store.channelOverrides(id)
      for (const member of room.keys ?? []) {
        const person = store.member(member)
        if (!person || person.banned || person.left) continue
        const actor = { ...person, roleIds: store.memberRoles(member) }
        // Guests cannot enter roles-only rooms. Do not leave a dormant grant
        // that could become active if a guest later registers.
        if (!effectiveRoleIdsOf(actor, roles).size || !seesRoom(actor, room, roles, overrides)) continue
        const prior = overrides.find(o => o.targetKind === 'member' && o.targetId === member)
        if (prior && (prior.deny & PERM.VIEW_CHANNEL)) continue
        // Keep the key's independent grant even when a role also allows access.
        store.setChannelOverride(id, 'member', member, (prior?.allow ?? 0) | PERM.VIEW_CHANNEL, prior?.deny ?? 0)
      }
    }
    // setAccess resets the See column. Preserve all existing overrides instead.
    db.exec("UPDATE channels SET access = 'roles', closed = 0, no_guests = 1 WHERE access = 'key'")
    db.exec("DELETE FROM room_keys; UPDATE channels SET invite_code = '' WHERE invite_code != ''")
    store.setSetting('role_rooms_v1', '1')
  })()
  return true
}
