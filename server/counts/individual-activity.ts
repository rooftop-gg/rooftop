import { openCommunications } from './communications'
import type { Database } from 'bun:sqlite'
import { createHash } from 'node:crypto'
import type { MetricPlatform, Platform } from './usage-metrics'

export type CountKind = 'message' | 'reaction'
const DAY = 86_400_000
const KEEP = 400 * DAY
type Span = { started: number; ended: number }
export function unionMs(spans: Span[], from: number, to: number): number {
  const clipped = spans.map(r => [Math.max(r.started, from), Math.min(r.ended, to)] as const)
    .filter(([a,b]) => a < b).sort(([a],[b]) => a-b)
  let ms = 0, end = from
  for (const [a,b] of clipped) { ms += Math.max(0, b-Math.max(a,end)); end = Math.max(end,b) }
  return ms
}

/** Separate, additive private usage counters. No contents, room names, recipient, or media URLs. */
export function openIndividualActivity(db: Database, boot: number, opts: {
  disabled: boolean; eligible: (id: string) => boolean; excluded: (at: number) => boolean;
  cleanParts: (from: number, to: number) => [number,number][]; platformOf: (p: string) => Platform
}) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS individual_meta (key TEXT PRIMARY KEY, value INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS individual_actions (
      event TEXT PRIMARY KEY, person TEXT NOT NULL, platform TEXT NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('message','reaction')), at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS individual_actions_time ON individual_actions(at);
    CREATE INDEX IF NOT EXISTS individual_actions_person ON individual_actions(person);
  `)
  const communications = openCommunications(db,boot,opts)
  const previous = db.query("SELECT value FROM individual_meta WHERE key='enabled'").get() as {value:number} | null
  if (previous?.value === 0 && !opts.disabled) db.query("DELETE FROM individual_meta WHERE key='since'").run()
  db.query("INSERT OR IGNORE INTO individual_meta VALUES ('since', ?)").run(boot)
  db.query("INSERT OR REPLACE INTO individual_meta VALUES ('enabled', ?)").run(opts.disabled ? 0 : 1)
  const since = (db.query("SELECT value FROM individual_meta WHERE key='since'").get() as {value:number}).value
  const eligible = (id: string) => opts.eligible(id) && !id.startsWith('guest:')
  const digest = (...parts: string[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex')
  const action = (person: string, platform: string, kind: CountKind, key: string, at: number) => {
    if (opts.disabled || !eligible(person) || opts.excluded(at) || !key || at < since) return
    // Key is generated only by the server AFTER accepting a distinct message or reaction.
    // A replay, edit, or removal/re-add of the same emoji on the same message cannot inflate the count.
    const event=digest(person,kind,kind==='message'?key.replace(/^home:(dm|group):/,'home:'):key)
    const result=db.query('INSERT OR IGNORE INTO individual_actions VALUES (?,?,?,?,?)')
      .run(event,person,opts.platformOf(platform),kind,at)
    if(kind==='message' && result.changes)communications.message(event,key)
  }
  let purged=0
  const tick = (at: number) => {
    if (at-purged<DAY) return
    purged=at
    db.query('DELETE FROM individual_actions WHERE at<?').run(at-KEEP)
    communications.prune(at-KEEP)
  }
  const forget = (person: string) => {
    communications.forget(person)
    db.query('DELETE FROM individual_actions WHERE person=?').run(person)
  }
  const report = (platform: MetricPlatform, from: number, to: number) => {
    const coverage = Math.max(since,to-KEEP), start = Math.max(from,coverage)
    const matches = (p:string) => platform==='all'||p===platform
    const actions = opts.cleanParts(start,to).flatMap(([a,b]) =>
      (db.query('SELECT person,platform,kind,COUNT(*) AS count FROM individual_actions WHERE at>=? AND at<? GROUP BY person,platform,kind').all(a,b) as {person:string; platform:string; kind:CountKind; count:number}[])
        .filter(r=>eligible(r.person)&&matches(r.platform)))
    return {coverage, disabled:opts.disabled, actions:opts.disabled?[]:actions}
  }
  return { action, tick, forget, report, since, communications }
}
