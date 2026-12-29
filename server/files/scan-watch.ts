/**
 * Watches the antivirus every upload goes through. While it cannot be reached every upload is refused, so whoever runs
 * the server is told what is wrong, on which machine, and what to do; then told once when it is back.
 */
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { join } from 'node:path'
import { uploadsBack, uploadsBlocked } from '../services/zenhook'
import { pingClamd, type ScanFailure } from './scan'

type Failed = { failure: ScanFailure; detail: string }

/** Where Debian, Fedora and the official image put clamd's own socket. */
const LOCAL_SOCKETS = ['/run/clamav/clamd.ctl', '/var/run/clamav/clamd.ctl', '/run/clamav/clamd.sock', '/run/clamd.scan/clamd.sock']
const PROBE_MS = 30_000
/** An outage still there is said again after this long, with what it cost meanwhile. */
const AGAIN_MS = 3_600_000
/** clamd answers but could not check a file: a PING proves nothing then, only a while without a refusal does. */
const QUIET_MS = 600_000

type Outage = { endpoint: string; failure: ScanFailure; since: number; refused: number; lastRefusal: number; saidAt: number }
let outage: Outage | null = null
let probe: ReturnType<typeof setInterval> | null = null
/** Kept on disk too: what mends it is often a restart, which must still say that it is over. */
let keptIn = ''

function keep(): void {
  if (!keptIn) return
  try {
    if (outage) writeFileSync(keptIn, JSON.stringify(outage))
    else rmSync(keptIn, { force: true })
  } catch (error) { console.error('[rooftop] antivirus outage not kept:', error instanceof Error ? error.message : error) }
}
const kept = (): Outage | null => {
  try { return JSON.parse(readFileSync(keptIn, 'utf8')) as Outage } catch { return null }
}

/** What happened, in words. */
const inWords = (endpoint: string, { failure, detail }: Failed): string => {
  switch (failure) {
    case 'refused': return endpoint.startsWith('/') ? 'socket file is there but nothing answers on it' : 'nothing listening on that port'
    case 'socket_missing': return 'socket file missing'
    case 'timeout': return 'timeout, no answer in time'
    case 'unreachable': return `cannot connect (${detail})`
    case 'bad_reply': return `bad reply (${detail})`
  }
}

/** What to do about it. Only looks: another way in that works is said, never used, or the drift would stay hidden. */
export async function diagnose(endpoint: string, failed: Failed, sockets: readonly string[] = LOCAL_SOCKETS): Promise<string> {
  const here = /^(?:127\.|localhost:|\[?::1\]?:)/.test(endpoint)
  if ((failed.failure === 'refused' && here) || failed.failure === 'socket_missing') {
    for (const socket of sockets) {
      if (socket === endpoint || !(await pingClamd(socket, 1000)).ok) continue
      return endpoint.startsWith('/')
        ? `clamd is running on ${socket} but not on ${endpoint}: config mismatch, point ROOFTOP_CLAMD at ${socket}.`
        : `clamd is running on ${socket} but not on ${endpoint}: config mismatch, add TCPSocket/TCPAddr to clamd.conf or point ROOFTOP_CLAMD at the socket.`
    }
    return `Nothing answers on ${endpoint} and no local clamd socket does either: check that clamd is started on this machine.`
  }
  if (failed.failure === 'bad_reply') return `clamd answers on ${endpoint} but could not check a file: read its log.`
  return `clamd does not answer on ${endpoint}: check that it is started and reachable from this machine.`
}

async function say(failed: Failed, sockets?: readonly string[]): Promise<void> {
  const now = outage
  if (!now || Date.now() - now.saidAt < AGAIN_MS) return
  now.saidAt = Date.now()
  keep()
  const todo = await diagnose(now.endpoint, failed, sockets)
  if (outage !== now) return
  await uploadsBlocked({ node: hostname(), endpoint: now.endpoint, failure: inWords(now.endpoint, failed), since: now.since, refused: now.refused, todo })
}

function down(endpoint: string, failed: Failed): void {
  outage ??= { endpoint, failure: failed.failure, since: Date.now(), refused: 0, lastRefusal: 0, saidAt: 0 }
  outage.failure = failed.failure
  if (!probe) {
    probe = setInterval(() => { void probeScan() }, PROBE_MS)
    probe.unref?.()
  }
}

/** An upload was refused because the antivirus could not check it. */
export function scanRefused(endpoint: string, failed: Failed): void {
  down(endpoint, failed)
  outage!.refused += 1
  outage!.lastRefusal = Date.now()
  keep()
  void say(failed)
}

/** At start, before anyone sends a file: a server moved or deployed without its antivirus says so right away. */
export async function checkScanAtStart(dataDir: string, endpoint = process.env.ROOFTOP_CLAMD?.trim() || '', sockets?: readonly string[]): Promise<void> {
  stopScanWatch()
  keptIn = join(dataDir, 'scan-outage.json')
  const before = kept()
  // Uploads are no longer checked by clamd here: nothing to watch, and nothing came back either.
  if (!endpoint) { if (before) keep(); return }
  const answer = await pingClamd(endpoint)
  if (answer.ok) {
    if (before) await over({ ...before, endpoint })
    return
  }
  console.error(`[rooftop] antivirus unavailable at start (${endpoint}): ${answer.detail}`)
  if (before) outage ??= { ...before, endpoint }
  down(endpoint, answer)
  await say(answer, sockets)
}

async function over(was: Outage): Promise<void> {
  stopScanWatch()
  keep()
  await uploadsBack({ node: hostname(), endpoint: was.endpoint, since: was.since, refused: was.refused })
}

/** Whether it is back, asked while it is away. */
export async function probeScan(): Promise<void> {
  const now = outage
  if (!now) return
  const answer = await pingClamd(now.endpoint)
  if (outage !== now) return
  if (!answer.ok) { now.failure = answer.failure; await say(answer); return }
  // It answers, yet could not check a file a moment ago: a PING is not enough to call it over.
  if ((now.failure === 'bad_reply' || now.failure === 'timeout') && Date.now() - now.lastRefusal < QUIET_MS) return
  await over(now)
}

/** Stops asking. What was going on stays on disk, for the next start. */
export function stopScanWatch(): void {
  outage = null
  if (probe) clearInterval(probe)
  probe = null
}
