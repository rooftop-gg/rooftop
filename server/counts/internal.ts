import { Database } from 'bun:sqlite'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Our own accounts: a monitor that sends a picture after each deploy, a load test. They use the product as anyone does,
 * and count nowhere: not in who came, not in what was made, not in what Zenhook is told.
 *
 * Kept beside the numbers (`internal.db`), written by `rooftop internal add ACCOUNT WHY` while the server runs: it reads the
 * list again within seconds, no restart. ROOFTOP_METRICS_EXCLUDE_ACCOUNTS (commas between) still adds to it.
 */
const FRESH = 5000

export interface InternalAccount { account: string; why: string; at: number }

export function openInternal(folder: string, fromEnv = process.env.ROOFTOP_METRICS_EXCLUDE_ACCOUNTS ?? '') {
  mkdirSync(folder, { recursive: true })
  const db = new Database(join(folder, 'internal.db'), { create: true })
  db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;')
  db.exec("CREATE TABLE IF NOT EXISTS internal_accounts (account TEXT PRIMARY KEY, why TEXT NOT NULL DEFAULT '', at INTEGER NOT NULL)")
  const named = fromEnv.split(',').map((one) => one.trim()).filter(Boolean)
  const list = (): InternalAccount[] => db.query('SELECT account, why, at FROM internal_accounts ORDER BY at').all() as InternalAccount[]
  let known = new Set<string>()
  let readAt = -Infinity
  const ids = (now = Date.now()): ReadonlySet<string> => {
    if (now - readAt >= FRESH || now < readAt) { known = new Set([...named, ...list().map((one) => one.account)]); readAt = now }
    return known
  }
  return {
    has: (account: string | null | undefined, now?: number): boolean => !!account && ids(now).has(account),
    ids,
    list,
    add(account: string, why = '', now = Date.now()): void {
      db.query('INSERT INTO internal_accounts (account, why, at) VALUES (?, ?, ?) ON CONFLICT (account) DO UPDATE SET why = excluded.why').run(account, why, now)
      readAt = -Infinity
    },
    remove(account: string): boolean {
      readAt = -Infinity
      return db.query('DELETE FROM internal_accounts WHERE account = ?').run(account).changes > 0
    },
    close: (): void => db.close(),
  }
}
export type Internal = ReturnType<typeof openInternal>

/** `rooftop internal`: the list, or one account more or less. What it says goes to the terminal. */
export function internalCommand(folder: string, [what, account, ...why]: string[]): { said: string; code: number } {
  if (!existsSync(folder)) return { said: 'This server counts nothing yet: it hosts no places (ROOFTOP_PLACES), or was never started.', code: 1 }
  const internal = openInternal(folder, '')
  try {
    if (!what) {
      const all = internal.list()
      return { said: all.length ? all.map((one) => `${one.account}  since ${new Date(one.at).toISOString().slice(0, 10)}${one.why ? `  ${one.why}` : ''}`).join('\n') : 'No account is internal.', code: 0 }
    }
    if ((what !== 'add' && what !== 'remove') || !account || /[\s,]/.test(account)) return { said: 'rooftop internal [add ACCOUNT WHY | remove ACCOUNT]: ACCOUNT is the account ID, not its name.', code: 2 }
    if (what === 'add') { internal.add(account, why.join(' ')); return { said: `${account} counts nowhere from now on.`, code: 0 } }
    return internal.remove(account) ? { said: `${account} counts again.`, code: 0 } : { said: `${account} was not internal.`, code: 1 }
  } finally { internal.close() }
}
