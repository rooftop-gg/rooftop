/** Whom one blocked, seen from a server's list: by the handle the server verified, never by a name anyone can take. */
import type { Member } from '../../../../shared/protocol'
import type { Person } from '../../../../shared/home'

const same = (one: string, other: string): boolean => one.trim().toLowerCase() === other.trim().toLowerCase()

/** The handle a block goes by: a member's own, only where Rooftop itself vouches for it. */
export const verifiedHandle = (member: Pick<Member, 'accountHandle' | 'player' | 'bot'> | undefined, trusted: boolean): string =>
  member && trusted && member.player === true && !member.bot ? member.accountHandle?.trim() ?? '' : ''

/** The blocked account behind a member, on any server: one that lies about a handle only hides someone. */
export const blockedAs = (member: Pick<Member, 'accountHandle'> | undefined, blocked: Iterable<Person>): Person | undefined => {
  const handle = member?.accountHandle?.trim()
  if (!handle) return undefined
  for (const person of blocked) if (same(person.name, handle)) return person
  return undefined
}

/** What the server is told: an account's id when it is known, else its verified handle. */
export const blockId = (known: Pick<Person, 'id'> | undefined, handle: string): string => known?.id ?? (handle ? `name:${handle}` : '')

/** The volume under the finger, in %: near the mark it is 100, so the usual volume is found again without aiming. */
export const snapVolume = (percent: number): number => Math.abs(percent - 100) <= 4 ? 100 : Math.max(0, Math.min(200, Math.round(percent)))
