/**
 * A server's card at the top of its column: its banner, its sentence, its numbers, its site and
 * its rules. Each part shows only when the server has it; the rules are read once on arrival and
 * again when they change (the desktop app does the same in clients/desktop/src/ui/server_card.rs).
 */
import { cleanSite } from './protocol'

/**
 * A site as its link reads, in two parts: its host whole (in punycode when it is not plain letters,
 * so a look-alike shows as what it is, without `www.`), then what follows it, which may be cut.
 * Nothing when it is not a site the server would keep.
 */
export const siteParts = (site: string | undefined): { href: string; host: string; rest: string } | null => {
  const kept = site ? cleanSite(site) : null
  if (!kept) return null
  const url = new URL(kept)
  return { href: kept, host: url.host.replace(/^www\./i, ''), rest: `${url.pathname}${url.search}${url.hash}`.replace(/\/+$/, '') }
}

/** Where the rules read on a server are kept: that server and whoever is signed in there (the desktop app keeps the same). */
export const rulesReadKey = (server: string, me: string | undefined): string =>
  `${server.trim().replace(/\/+$/, '').toLowerCase()}|${me ?? ''}`

/** What a set of rules is told apart by: when one word changes, so does this (FNV-1a, 32 bits). */
export const rulesStamp = (rules: readonly string[]): string => {
  let hash = 0x811c9dc5
  for (const byte of new TextEncoder().encode(rules.join('\n'))) {
    hash ^= byte
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}

/**
 * Whether someone arriving is shown the rules: only when the server wrote some, they did not
 * read these ones yet, and they are not the one who wrote them.
 */
export const rulesDue = (rules: readonly string[] | undefined, read: string, runsIt: boolean): boolean =>
  !runsIt && !!rules?.length && read !== rulesStamp(rules)

/**
 * What the rules' window does when the server says its rules (on arrival, on return, or while it is
 * open): `shown` is the stamp of the rules on screen, null when the window is closed.
 */
export const rulesAction = (shown: string | null, rules: readonly string[] | undefined, read: string, runsIt: boolean): 'open' | 'update' | 'close' | 'none' => {
  if (shown === null) return rulesDue(rules, read, runsIt) ? 'open' : 'none'
  if (!rules?.length) return 'close'
  return rulesStamp(rules) === shown ? 'none' : 'update'
}
