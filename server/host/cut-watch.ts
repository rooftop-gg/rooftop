/**
 * Watches what people live as a cut: connections lost in number, calls lost by people still there, connections that stay
 * frozen, messages turned away, a server that stopped without being asked. Whoever runs the server is told once how many it
 * touched and the likely cause, then once when it is over. One person's own network is never an incident.
 *
 * The numbers are counted, not modelled: at this size a fixed threshold says more than a baseline. Accounts and addresses
 * are only compared in memory, to tell many people from one; none of them is kept nor sent.
 */
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { version } from '../../package.json'
import { incidentOver, incidentSaid, type Incident } from '../services/zenhook'

const LOOK_MS = 15_000
/** What happens this close together is one cut. */
const TOGETHER_MS = 60_000
/** Right after a start, what is lost is the restart's doing. */
const RESTART_MS = 90_000
/** Nothing more for this long: it is over. */
const OVER_MS = 120_000
/** Still going on: said again, with what it has cost so far. */
const AGAIN_MS = 30 * 60_000
const DAYS_KEPT = 30

/** Lines the doorkeeper had to let go. Two is one person whose own line died meanwhile. */
const LINES_CUT = 3
/** People gone and back within the minute, on computers: a phone does that each time it is put away. */
const PEOPLE_BACK = 8
/** Of them, at least so many in the app: a web page opened again by everyone is a new version of it. */
const APPS_BACK = 2
/** People whose call ended while their app was still connected. */
const CALLS_LOST = 3
/** People told they write too fast, and how many times in all, in two minutes. */
const PEOPLE_REFUSED = 3
const TIMES_REFUSED = 5
/** Looks in a row a line waits before it is not merely coming back: everyone awake is within 25 s. */
const LOOKS_STUCK = 4
/** After an update a few phones and pages are asleep: they answer once awake, and nobody is looking at them. More than this is an app that cannot come back. */
const LINES_STUCK = 6
const SHARE_STUCK = 0.1
const LOOKS_SILENT = 3

interface Open { since: number; last: number; said: number; count: number; cause: string }
interface Day { restarts: number; crashes: number; held: number; cut: number }
interface Kept {
  /** Written as it starts and taken back as it stops: still there at the next start, it did not stop by itself. */
  running: boolean
  version: string
  held: number
  dropped: number
  /** Lines asleep since the last update: the next one lets go of them, and cuts nobody. */
  asleep: number
  open: Partial<Record<Incident, Open>>
  days: Record<string, Day>
}
interface Seen { at: number; account: string; net: string; app: boolean }

const nothing = (): Kept => ({ running: false, version: '', held: 0, dropped: 0, asleep: 0, open: {}, days: {} })
let kept: Kept = nothing()
let keptIn = ''
let gate = ''
let startedAt = 0
let why = ''
let timer: ReturnType<typeof setInterval> | null = null
let stuck = 0
/** How many waited, at the last looks. */
let waits: number[] = []
let silent = 0
let drops: { at: number; count: number }[] = []
let back: Seen[] = []
let lost: Seen[] = []
let refused: Seen[] = []
/** The computers connected now, and the ones that left a moment ago. */
const here = new Map<string, { account: string; net: string; lines: number }>()
const gone = new Map<string, number>()

const today = (now: number): Day => (kept.days[new Date(now).toISOString().slice(0, 10)] ??= { restarts: 0, crashes: 0, held: 0, cut: 0 })
const networkOf = (ip: string | undefined): string => !ip ? '' : ip.includes(':') ? ip.split(':').slice(0, 4).join(':') : ip.split('.').slice(0, 3).join('.')
const recent = <T extends { at: number }>(list: T[], now: number, within = TOGETHER_MS): T[] => list.filter((one) => now - one.at < within)
const people = (list: Seen[]): number => new Set(list.map((one) => one.account)).size
const networks = (list: Seen[]): number => new Set(list.map((one) => one.net)).size

function keep(): void {
  if (!keptIn) return
  try {
    writeFileSync(`${keptIn}.new`, JSON.stringify(kept))
    renameSync(`${keptIn}.new`, keptIn)
  } catch (error) { console.error('[rooftop] cuts not kept:', error instanceof Error ? error.message : error) }
}

const causeNow = (now: number): string =>
  now - startedAt < RESTART_MS ? why : 'No update was going on: look at the network, the front web server and the doorkeeper.'

/** `count` more people, lines or messages, as the kind says. */
function cut(kind: Incident, count: number, cause: string, now: number): void {
  const open = (kept.open[kind] ??= { since: now, last: now, said: 0, count: 0, cause })
  open.last = now
  open.count += count
  if (now - open.said >= AGAIN_MS) { open.said = now; incidentSaid(kind, open) }
  keep()
}

/** A computer's app came in. Away a moment ago, it did not leave by choice. */
export function deviceIn(device: { account: string; sid: string | null; ip?: string; kind?: string }, now = Date.now()): void {
  if (!timer || !device.sid || device.kind === 'ios' || device.kind === 'android') return
  const key = `${device.account}:${device.sid}`
  const net = networkOf(device.ip)
  // A new line often comes in before the one it replaces is seen closed.
  here.set(key, { account: device.account, net, lines: (here.get(key)?.lines ?? 0) + 1 })
  const left = gone.get(key)
  gone.delete(key)
  if (left === undefined || now - left >= TOGETHER_MS) return
  back = [...recent(back, now), { at: now, account: device.account, net, app: device.kind === 'desktop' }]
  if (people(back) < PEOPLE_BACK || networks(back) < 2 || people(back.filter((one) => one.app)) < APPS_BACK) return
  cut('connections', people(back), causeNow(now), now)
  back = []
}
export function deviceOut(left: { account: string; sid: string | null }, now = Date.now()): void {
  if (!timer || !left.sid) return
  const key = `${left.account}:${left.sid}`
  const device = here.get(key)
  if (!device || --device.lines > 0) return
  here.delete(key)
  if (gone.size > 5000) for (const [one, at] of gone) if (now - at >= TOGETHER_MS) gone.delete(one)
  gone.set(key, now)
}

/** Someone's seat in a call was let go because nobody came back to it. With their app connected, they did not leave: they lost it. */
export function seatLost(account: string | null, now = Date.now()): void {
  if (!timer || !account) return
  const device = [...here.values()].find((one) => one.account === account)
  if (!device) return
  lost = [...recent(lost, now), { at: now, account, net: device.net, app: true }]
  if (people(lost) < CALLS_LOST || networks(lost) < 2) return
  cut('calls', people(lost), causeNow(now), now)
  lost = []
}

/** A message was turned away for coming too fast. One person does that; several at once is ours. */
export function messageRefused(account: string | null, now = Date.now()): void {
  if (!timer || !account) return
  refused = [...recent(refused, now, 2 * TOGETHER_MS), { at: now, account, net: '', app: true }].slice(-500)
  if (people(refused) < PEOPLE_REFUSED || refused.length < TIMES_REFUSED) return
  cut('messages', people(refused), causeNow(now), now)
  refused = []
}

/** One look at the doorkeeper, and at what may be over. */
export async function lookAtCuts(now = Date.now()): Promise<void> {
  if (gate) {
    const health = await fetch(`${gate}/gate/health`, { signal: AbortSignal.timeout(3000) })
      .then(async (answer) => answer.ok ? await answer.json() as { lines: number; waiting: number; resumed: number; dropped: number } : null)
      .catch(() => null)
    if (!timer) return
    silent = health ? 0 : silent + 1
    if (silent >= LOOKS_SILENT) cut('doorkeeper', silent === LOOKS_SILENT ? 1 : 0, 'rooftop gate does not answer: people go straight to the server, and the next update will cut them.', now)
    if (health) {
      // Counted since it started: less than before means it is a new one.
      const again = health.resumed < kept.held || health.dropped < kept.dropped
      const held = health.resumed - (again ? 0 : kept.held)
      const gone = health.dropped - (again ? 0 : kept.dropped)
      const dropped = Math.max(0, gone - kept.asleep)
      waits = [...waits, health.waiting].slice(-LOOKS_STUCK)
      const asleep = waits.length === LOOKS_STUCK ? Math.min(...waits) : Math.max(0, kept.asleep - gone)
      if (held || gone || asleep !== kept.asleep) {
        kept.asleep = asleep
        kept.held = health.resumed
        kept.dropped = health.dropped
        today(now).held += held
        today(now).cut += dropped
        keep()
      }
      if (dropped) drops = [...recent(drops, now), { at: now, count: dropped }]
      const together = recent(drops, now).reduce((sum, one) => sum + one.count, 0)
      if (together >= LINES_CUT) { drops = []; cut('connections', together, causeNow(now), now) }
      stuck = health.waiting >= Math.max(LINES_STUCK, health.lines * SHARE_STUCK) ? stuck + 1 : 0
      if (stuck >= LOOKS_STUCK) cut('frozen', stuck === LOOKS_STUCK ? health.waiting : 0, 'The doorkeeper still waits for the server to welcome them: an app it does not understand, or a place that does not open.', now)
    }
  }
  for (const [kind, open] of Object.entries(kept.open) as [Incident, Open][]) {
    if (now - open.last < OVER_MS) continue
    delete kept.open[kind]
    keep()
    incidentOver(kind, open)
  }
}

/** What the day before cost, for the daily line. */
export const cutsOf = (day: string): Day | null => kept.days[day] ?? null

/** At start. A server that never stopped by itself says so, whatever started it again. */
export function startCutWatch(dataDir: string, now = Date.now(), address = process.env.ROOFTOP_GATE ?? ''): void {
  if (timer) clearInterval(timer)
  keptIn = join(dataDir, 'cuts.json')
  const before = (() => { try { return { ...nothing(), ...JSON.parse(readFileSync(keptIn, 'utf8')) as Kept } } catch { return null } })()
  kept = before ?? nothing()
  gate = address.replace(/\/$/, '')
  startedAt = now
  stuck = silent = 0
  waits = []
  drops = []; back = []; lost = []; refused = []
  here.clear(); gone.clear()
  const crashed = before?.running === true
  why = crashed ? 'The server had stopped without being asked.'
    : before?.version === version ? `The server was restarted on the same version (${version}): its settings or its administration changed.`
    : `The server was updated to ${version}.`
  const day = today(now)
  if (before) day.restarts += 1
  if (crashed) day.crashes += 1
  for (const old of Object.keys(kept.days).sort().slice(0, -DAYS_KEPT)) delete kept.days[old]
  kept.running = true
  kept.version = version
  timer = setInterval(() => { void lookAtCuts() }, LOOK_MS)
  timer.unref?.()
  keep()
  if (crashed) cut('server', 1, 'It did not stop by itself: a crash, no memory left, or the machine went down. Read its journal from just before the start.', now)
}

/** As it stops, asked to. What was going on stays on disk, for the next start to say it is over. */
export function stopCutWatch(): void {
  if (!timer) return
  clearInterval(timer)
  timer = null
  kept.running = false
  keep()
}
