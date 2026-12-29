/** One's friends as the home lists them, and names as a sentence says them. */
import type { Person } from './home'

/** True when two addresses name the same server (case and trailing slash ignored). */
export const sameBase = (a: string, b: string): boolean => a.trim().replace(/\/+$/, '').toLowerCase() === b.trim().replace(/\/+$/, '').toLowerCase()

const byName = (a: Person, b: Person): number => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })

/** The friends online and not in voice, by name; the offline ones, by name. */
export function onlineAndOffline(friends: Iterable<Person>): { online: Person[]; offline: Person[] } {
  const all = [...friends]
  return {
    online: all.filter((one) => one.online && !one.where?.room).sort(byName),
    offline: all.filter((one) => !one.online).sort(byName),
  }
}

/** « Nora, Liam et Nox »: names as a sentence says them. */
export function namesList(names: readonly string[], and: string): string {
  if (names.length <= 1) return names.join('')
  return `${names.slice(0, -1).join(', ')} ${and} ${names[names.length - 1]}`
}
