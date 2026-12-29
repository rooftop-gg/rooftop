/** Quietly ignored people: stored on this device only, never sent anywhere. */

export const IGNORED_KEY = 'rooftop.ignored'
const ID_PREFIX = 'id:'

function readAll(): string[] {
  try {
    const raw = globalThis.localStorage?.getItem(IGNORED_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : []
  } catch {
    return []
  }
}

function writeAll(list: string[]): void {
  try {
    globalThis.localStorage?.setItem(IGNORED_KEY, JSON.stringify(list))
  } catch { /* storage unavailable: the list stays in memory only */ }
}

function normalize(name: string): string {
  return name.trim().toLowerCase()
}

function idToken(memberId: string): string {
  const clean = memberId.trim()
  return clean ? `${ID_PREFIX}${clean}` : ''
}

/** Whether this person is ignored on this device. An empty name is never ignored. */
export function isIgnored(name: string): boolean {
  const clean = normalize(name)
  return !!clean && readAll().includes(clean)
}

/** Ignore or stop ignoring a person, by name. An empty name does nothing. */
export function setIgnored(name: string, on: boolean): void {
  const clean = normalize(name)
  if (!clean) return
  const list = readAll()
  const has = list.includes(clean)
  if (on && !has) list.push(clean)
  else if (!on && has) list.splice(list.indexOf(clean), 1)
  writeAll(list)
}

/**
 * Whether a server member is quietly ignored on this device: matches their stable member ID first
 * (surviving display-name changes and departures), with fallback to legacy plain-name entries.
 */
export function isMemberIgnored(memberId: string, name?: string): boolean {
  const list = readAll()
  if (!list.length) return false
  const tok = idToken(memberId)
  if (tok && list.includes(tok)) return true
  const cleanName = name ? normalize(name) : ''
  return !!cleanName && list.includes(cleanName)
}

/** Ignore or stop ignoring a server member by stable member ID (migrating/clearing any legacy name entry). */
export function setMemberIgnored(memberId: string, name: string | undefined, on: boolean): void {
  const tok = idToken(memberId)
  const cleanName = name ? normalize(name) : ''
  if (!tok) {
    if (cleanName) setIgnored(cleanName, on)
    return
  }
  const list = readAll().filter((entry) => entry !== tok && (!cleanName || entry !== cleanName))
  if (on) list.push(tok)
  writeAll(list)
}
