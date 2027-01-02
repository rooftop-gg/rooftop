/**
 * Our messages with files, from the moment they are sent until the server has written them (docs/sending.md). They are
 * drawn in the conversation at once, their files go up here, then the message goes through the text outbox with the name
 * it was given at the start: said twice, it is written once.
 */
import {
  cleanFileName, type FileAttachmentMeta, type FileRef, UPLOAD_MAX,
} from '../../../../shared/protocol'
import type { MessagePersona } from '../../../../shared/profiles'
import { icon } from '../../icons'
import { baseKey } from '../../spaces'
import { newNonce, type Net, type Pending } from '../../runtime/net'
import { prepare, replaceFileExtensionForMime } from '../../runtime/pictures'
import {
  changesIn, type Course, leavesAlone, type Look, lookOf, tapped, type Trouble, troubled, verdictOf, waitBefore,
} from '../../runtime/send-state'
import { dropSending, halfKept, heldSending, keepSending, readSending } from '../../runtime/send-store'
import { isUnchecked } from '../../runtime/upload'
import { t } from '../../words'
import { make, net, probeVideoMeta, spacePool, type StagedFile } from '../core'
import { home, iconButton, paint, paintDmDock, reportError, type SealedFile, sendStagedWithE2ee, tr } from '../index'
import { uploadInLanes } from './upload-lanes'
import { uploadErrorReason } from './upload-reason'

type OutFile = Omit<StagedFile, 'poster'> & {
  /** Its place when the message was written: its name here, whatever goes before it. */
  slot: number
  /** How much of it is on the server, in percent. */
  pct: number
  /** Its name there, once it is up. */
  id?: string
  /** The same, encrypted for its conversation. */
  sealed?: SealedFile
  /** Why it will never go, in the words people read. */
  refused?: string
  poster?: string
}
interface Outgoing extends Course {
  nonce: string
  /** The server's address, or '' for a friend or a group. */
  base: string
  /** The room, or the friend or group. */
  to: string
  /** Who wrote it there: another account never sends it. */
  me: string
  at: number
  text: string
  reply?: number
  quiet?: boolean
  persona?: MessagePersona
  files: OutFile[]
  busy?: true
  /** The text outbox has it. */
  handed?: true
  /** Its files were asked for again once. */
  resent?: true
  /** People were told it waits: they are told when it is sent. */
  worried?: true
  /** What was last said aloud, or drawn. */
  told: Look | 'refused'
  timer?: ReturnType<typeof setTimeout>
  /** Writes to the disk, one after the other. */
  keeping: Promise<void>
  /** Lets another tab send it. */
  release?: () => void
}
/** What is kept of a file beside its bytes. */
type KeptFile = Omit<OutFile, 'file' | 'url' | 'pct'> & { name: string; type: string }
type Kept = Pick<Outgoing, 'nonce' | 'base' | 'to' | 'me' | 'at' | 'text' | 'reply' | 'quiet' | 'persona' | 'from'> & { files: KeptFile[] }

const all: Outgoing[] = []
/** Sent or removed: never taken back from the disk by a reading already on its way. */
const over = new Set<string>()
const LOCAL = 'local:'
const localId = (one: Outgoing, file: OutFile): string => `${LOCAL}${one.nonce}:${file.slot}`
const whoOf = (base: string, me: string): string => `${base ? baseKey(base) : ''}|${me}`

// ---- the way there

interface Way {
  up: boolean
  me: string | undefined
  say: Net['say']
  pending(to: string): Pending[]
  retry(nonce: string): void
  drop(nonce: string): void
  taken(nonce: string): boolean
  uploadFile: Net['uploadFile']
}
const homeWay = (): Way => ({
  up: home.connected,
  // Kept through a cut: what is written meanwhile is still theirs.
  me: home.owner || undefined,
  say: (to, text, files, reply, _quiet, persona, extras) => home.say(to, text, files, reply, persona, extras),
  pending: (to) => home.pending(to),
  retry: (nonce) => home.retry(nonce),
  drop: (nonce) => home.drop(nonce),
  taken: (nonce) => home.taken(nonce),
  uploadFile: (file, name, width, height, onProgress) => home.uploadFile(file, name, width, height, onProgress),
})
const netOf = (base: string): Net | undefined => (baseKey(net.base) === baseKey(base) ? net.current : spacePool.find(base))
/** The connection a message goes through: its own server's, on screen or not. */
function wayOf(one: Outgoing): Way | null {
  if (!one.base) return homeWay()
  const line = netOf(one.base)
  if (!line) return null
  // Encrypted there: only the server on screen has its keys in hand.
  const up = line.status === 'online' && (line === net.current || !line.channels.some((ch) => ch.id === one.to && ch.encrypted))
  return { up, me: line.me, say: line.say, pending: line.pending, retry: line.retry, drop: line.drop, taken: line.taken, uploadFile: line.uploadFile }
}

/** Whose trouble it is, when nothing answers: ours if the rest of the internet does. */
async function whose(): Promise<Trouble> {
  if (navigator.onLine === false) return 'offline'
  try {
    await fetch(`${location.origin}/?reach=${Date.now()}`, { method: 'HEAD', cache: 'no-store', signal: AbortSignal.timeout(5000) })
    return 'ours'
  } catch { return 'offline' }
}

// ---- kept on the device

const keep = (one: Outgoing, withFiles = false): void => {
  const { nonce, base, to, me, at, text, reply, quiet, persona, from } = one
  const kept: Kept = {
    nonce, base, to, me, at, text, reply, quiet, persona, from,
    files: one.files.map(({ file, url: _url, pct: _pct, ...rest }) => ({ ...rest, name: file.name, type: file.type })),
  }
  const files = withFiles ? one.files.map((file) => file.file) : undefined
  one.keeping = one.keeping
    .then(() => over.has(nonce) ? undefined : keepSending(nonce, whoOf(base, me), kept, files, () => !over.has(nonce)))
    .then(() => { if (withFiles) tabs?.postMessage('kept') })
    // Full, or a private window: it is still in memory, and goes from there.
    .catch((error: unknown) => { console.warn('[send] not kept on this device', error) })
}
/** One tab sends it. A browser without locks lets each try, and the server writes it once. */
const mine = (one: Outgoing): Promise<boolean> => new Promise((resolve) => {
  if (!navigator.locks) { resolve(true); return }
  void navigator.locks.request(`rooftop.sending:${one.nonce}`, { ifAvailable: true }, (lock) => {
    resolve(!!lock)
    return lock ? new Promise<void>((release) => { one.release = release }) : undefined
  }).catch(() => resolve(true))
})
/** The other tabs: told when one keeps a message, they stand behind it. */
const tabs = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('rooftop-sending')
const behind = new Set<string>()
/** Another tab sends it: its lock comes to us when it is done, or closed before it was. */
function standBehind(nonce: string): void {
  if (behind.has(nonce)) return
  behind.add(nonce)
  void navigator.locks.request(`rooftop.sending:${nonce}`, () => undefined).catch(() => undefined).then(() => { behind.delete(nonce); wake() })
}
/** What a page closed too early left half written. One being written is its tab's: it holds the lock. */
async function sweep(): Promise<void> {
  if (!navigator.locks) return
  for (const nonce of await halfKept()) {
    await navigator.locks.request(`rooftop.sending:${nonce}`, { ifAvailable: true }, async (lock) => {
      // Asked again with the lock in hand: its tab may have finished meanwhile.
      if (lock && (await halfKept()).includes(nonce)) await dropSending(nonce)
    })
  }
}
const reading = new Set<string>()
/** Asked again while it was reading: what changed since may not have been read. */
const rereads = new Set<string>()
/** What this account had not sent when the page closed, or that a closed tab leaves. */
async function takeUp(base: string, me: string): Promise<void> {
  const who = whoOf(base, me)
  if (reading.has(who)) { rereads.add(who); return }
  reading.add(who)
  try {
    for (const nonce of await heldSending(who)) {
      if (over.has(nonce) || all.some((one) => one.nonce === nonce)) continue
      const one = { nonce } as Outgoing
      if (!await mine(one)) { standBehind(nonce); continue }
      const kept = await readSending<Kept>(nonce).catch(() => null)
      if (!kept || kept.message.files.some((file) => !kept.files.has(file.slot))) { one.release?.(); if (kept) void dropSending(nonce); continue }
      Object.assign(one, kept.message, {
        base, tries: 0, told: 'sending', keeping: Promise.resolve(),
        files: kept.message.files.map(({ name, type, ...file }): OutFile => {
          const bytes = new File([kept.files.get(file.slot)!], name, { type })
          return { ...file, file: bytes, url: URL.createObjectURL(bytes), pct: 0 }
        }),
      })
      all.push(one)
      follow(one)
      void go(one)
    }
    all.sort((a, b) => a.at - b.at)
    draw()
    void sweep().catch(() => undefined)
  } catch { /* nothing kept here */ } finally {
    reading.delete(who)
    if (rereads.delete(who)) void takeUp(base, me)
  }
}

// ---- going

const draw = (): void => { paint(); paintDmDock() }
/** Nothing of it is left here: written there, or taken back. */
function end(one: Outgoing): void {
  over.add(one.nonce)
  clearTimeout(one.timer)
  const at = all.indexOf(one)
  if (at >= 0) all.splice(at, 1)
  one.keeping = one.keeping.then(() => dropSending(one.nonce)).catch(() => undefined).finally(() => one.release?.())
  // The line that replaces it draws first: its picture would go blank under our eyes.
  setTimeout(() => { for (const file of one.files) if (file.url) URL.revokeObjectURL(file.url) }, 30_000)
  next(one)
  draw()
}
/** Those written after it, in the same conversation. */
const next = (one: Outgoing): void => { for (const other of all) if (other.to === one.to && other.base === one.base && other.at >= one.at && other !== one) void go(other) }

const lookNow = (one: Outgoing): Look | 'refused' => (one.files.some((file) => file.refused) ? 'refused' : lookOf(one, Date.now()))
/** Draws what changed, says it aloud once, and comes back when time alone changes it. */
function follow(one: Outgoing): void {
  const look = lookNow(one)
  if (look !== one.told) {
    const before = one.told
    one.told = look
    if (look !== 'sending') one.worried = true
    if (look !== 'sending') aloud(look === 'refused' ? one.files.flatMap((file) => file.refused ? [`${file.file.name}. ${file.refused}`] : []).join(' ') : `${nameOf(one)}. ${wordsFor(look)}`)
    if (look === 'failed') {
      const stage = one.handed ? 'hand' : wayOf(one)?.up === false ? 'offline' : 'upload'
      reportError('chat.send_files', new Error(one.held ? 'refused' : `not sent after 60 s (${stage})`))
    }
    draw()
    // It no longer holds the ones after it.
    if (before === 'sending') next(one)
  }
  const wait = changesIn(one, Date.now())
  if (wait !== null) setTimeout(() => { if (all.includes(one)) follow(one) }, wait + 20)
}
const again = (one: Outgoing): void => {
  clearTimeout(one.timer)
  if (leavesAlone(one, Date.now())) one.timer = setTimeout(() => { void go(one) }, waitBefore(one.tries))
  else { one.held = true }
}
async function stuck(one: Outgoing, error?: unknown): Promise<void> {
  const answered = (error as { status?: number } | undefined)?.status !== undefined
  const trouble = answered ? 'ours' : await whose()
  if (over.has(one.nonce)) return
  for (const file of one.files) if (!file.id && !file.sealed) file.pct = 0
  // `sendFile` already asked again by itself for 5 s before it said so.
  troubled(one, trouble, Date.now(), isUnchecked(error) ? 5500 : 0)
  again(one)
  follow(one)
}

/** The last step: the words and the names of the files, through the text outbox. */
function hand(one: Outgoing, way: Way): void {
  const ids = one.files.map((file) => file.id!)
  const fileMeta: Record<string, FileAttachmentMeta> = {}
  for (const file of one.files) { const name = file.image ? cleanFileName(file.file.name) : ''; if (file.spoiler || file.alt || name) fileMeta[file.id!] = { ...(file.spoiler ? { spoiler: true } : {}), ...(file.alt ? { alt: file.alt } : {}), ...(name ? { name } : {}) } }
  one.handed = true
  delete one.trouble
  delete one.since
  follow(one)
  // One from before a reload may still be there, with files the server knows.
  way.drop(one.nonce)
  way.say(one.to, one.text, ids, one.reply, one.quiet, one.persona, { nonce: one.nonce, ...(Object.keys(fileMeta).length ? { fileMeta } : {}) })
}
/** What the server said of the ones handed over. */
function heard(): void {
  for (const one of [...all]) {
    if (!one.handed) continue
    const way = wayOf(one)
    if (!way || way.me !== one.me) continue
    if (way.taken(one.nonce)) {
      if (one.worried) aloud(`${nameOf(one)}. ${t.sent}`)
      end(one)
      continue
    }
    if (!way.up) continue
    const said = way.pending(one.to).find((item) => item.nonce === one.nonce)
    if (said?.state === 'sending') continue
    if (one.busy) continue
    delete one.handed
    way.drop(one.nonce)
    if (!said) { end(one); continue }
    if (!said.refused) { void stuck(one, { status: 503 }); continue }
    // « bad » most often is a file it no longer has: sent once more, then it is up to people.
    const known = one.files.some((file) => file.id || file.sealed)
    for (const file of one.files) { delete file.id; delete file.sealed; file.pct = 0 }
    if (said.refused === 'bad' && known && !one.resent) { one.resent = true; void go(one); continue }
    one.held = true
    follow(one)
  }
}

async function go(one: Outgoing): Promise<void> {
  if (one.busy || one.handed || one.held || over.has(one.nonce)) return
  // Written after another that is on its way: it waits for it, not for one that is stuck.
  if (all.some((other) => other !== one && other.to === one.to && other.base === one.base && other.at < one.at && lookNow(other) === 'sending')) return
  clearTimeout(one.timer)
  const way = wayOf(one)
  if (way?.me && way.me !== one.me) return
  one.busy = true
  try {
    if (!way?.up) { await stuck(one); return }
    // Handed over before the page closed: the text outbox has it, or it is already written.
    if (way.taken(one.nonce) || way.pending(one.to).some((item) => item.nonce === one.nonce && !item.refused)) { one.handed = true; heard(); return }
    if (one.trouble === 'offline') { delete one.trouble; follow(one) }
    const files = one.files.filter((file) => !file.refused)
    const encrypted = await sealedSend(one, files)
    if (encrypted) { heard(); return }
    const maxBytes = one.base ? (netOf(one.base)?.info?.uploadMaxBytes ?? UPLOAD_MAX) : UPLOAD_MAX
    const up = await uploadInLanes(files, async (file) => {
      if (file.id) return file.id
      await ready(file, maxBytes)
      const { id } = await way.uploadFile(file.file, file.file.name, file.width, file.height, (pct) => progress(one, file, pct))
      file.id = id
      progress(one, file, 100)
      return id
    })
    const trouble = up.flatMap((said, at) => ('error' in said ? [{ file: files[at]!, error: said.error }] : []))
    keep(one)
    if (settleErrors(one, trouble)) return
    if (over.has(one.nonce)) return
    // A file is refused: the rest waits for people to take it off.
    if (one.files.some((file) => file.refused)) { follow(one); return }
    // Signed out, or on another server, while its files went up: it waits for the account that wrote it.
    const now = wayOf(one)
    if (now?.me !== one.me) { await stuck(one); return }
    hand(one, now)
  } catch (error) {
    console.warn('[send] files', error)
    const file = one.files.filter((each) => !each.refused)[(error as { index?: number }).index ?? -1]
    if (!settleErrors(one, [{ file, error }])) follow(one)
  } finally { delete one.busy }
}
/** Reads what went wrong. True when the message does not leave now. */
function settleErrors(one: Outgoing, errors: Array<{ file: OutFile | undefined; error: unknown }>): boolean {
  let wait: unknown
  let tap = false
  for (const { file, error } of errors) {
    // Not tried, because another failed.
    if ((error as Error | null)?.message === 'not sent') continue
    const verdict = verdictOf(error)
    if (verdict === 'file' && file) { file.refused = uploadErrorReason(error); file.pct = 0 }
    else if (verdict === 'again') wait ??= error
    else tap = true
  }
  if (tap) { one.held = true; follow(one); return true }
  if (wait) { void stuck(one, wait); return true }
  return false
}
/** A picture made lighter, and anything measured. Once: what is kept is what leaves. */
async function ready(file: OutFile, maxBytes: number): Promise<void> {
  if (file.image && !file.width) {
    const picture = await prepare(file.file, { hd: file.hd }).catch(() => { throw Object.assign(new Error('not a picture'), { code: 'bad_picture' }) })
    const outType = picture.blob.type || file.file.type
    const outName = replaceFileExtensionForMime(file.file.name, outType)
    file.file = new File([picture.blob], outName, { type: outType })
    file.width = picture.width
    file.height = picture.height
    if (file.url) URL.revokeObjectURL(file.url)
    file.url = picture.url
  }
  if (file.video && !file.width) {
    const meta = await probeVideoMeta(file.file)
    if (meta.width && meta.height) { file.width = meta.width; file.height = meta.height }
  }
  if (!file.file.size) throw Object.assign(new Error('empty'), { code: 'file_empty' })
  if (file.file.size > maxBytes) throw Object.assign(new Error('too large'), { status: 413, max: maxBytes })
}
/** To an encrypted conversation: false when it is not one. A handshake or a file that stops moving is a try that did not pass. */
async function sealedSend(one: Outgoing, files: OutFile[]): Promise<boolean> {
  // One refused: the envelope holds every file, so nothing goes before it is taken off.
  const friend = one.base ? null : one.to
  const secret = friend ? home.isDmE2eeEnabled(friend) : !!netOf(one.base)?.channels.find((ch) => ch.id === one.to)?.encrypted
  if (secret && files.length < one.files.length) { follow(one); return true }
  const stop = new AbortController()
  let stall: ReturnType<typeof setTimeout> | undefined
  let stalled = (_: Error): void => undefined
  const stopped = new Promise<never>((_, reject) => { stalled = reject })
  const arm = (ms: number): void => {
    clearTimeout(stall)
    stall = setTimeout(() => { stop.abort(); stalled(new Error('encrypted send timed out')) }, ms)
  }
  arm(30_000)
  const up = new Map(files.flatMap((file, at) => (file.sealed ? [[at, file.sealed] as const] : [])))
  try {
    const said = await Promise.race([stopped, sendStagedWithE2ee({
      friend, channel: friend ? null : one.to, items: files, text: one.text, reply: one.reply, quiet: one.quiet, persona: one.persona,
      signal: stop.signal, nonce: one.nonce, up,
      onFileProgress: (at, pct) => { arm(60_000); progress(one, files[at]!, pct) },
    })])
    if (said === 'handled') { one.handed = true; return true }
    if (secret) throw new Error('encrypted attachment send blocked')
    return false
  } finally {
    clearTimeout(stall)
    if (up.size) { for (const [at, sealed] of up) files[at]!.sealed = sealed; keep(one) }
  }
}

/** Sends a message with files: it is in the conversation before this returns. */
export function sendFiles(message: { friend: string | null; channel: string | null; text: string; reply?: number; quiet?: boolean; persona?: MessagePersona; files: StagedFile[] }): void {
  const base = message.friend ? '' : net.base
  const now = Date.now()
  const one: Outgoing = {
    nonce: newNonce(), base, to: message.friend ?? message.channel!, me: (message.friend ? home.owner : net.me) || '', at: now, from: now, tries: 0,
    text: message.text, reply: message.reply, quiet: message.quiet, persona: message.persona, told: 'sending', keeping: Promise.resolve(),
    files: message.files.map((file, slot) => ({ ...file, slot, pct: 0, url: file.url || URL.createObjectURL(file.file) })),
  }
  all.push(one)
  draw()
  void (async () => {
    await mine(one)
    // Measured first, so that the line keeps its height, and lighter to keep.
    const maxBytes = one.base ? (netOf(one.base)?.info?.uploadMaxBytes ?? UPLOAD_MAX) : UPLOAD_MAX
    for (const file of one.files) await ready(file, maxBytes).catch((error: unknown) => { file.refused = uploadErrorReason(error, file.image) })
    if (over.has(one.nonce)) return
    keep(one, true)
    draw()
    follow(one)
    await go(one)
  })()
}

/** A tap on it: now, whatever it was waiting for. */
export function retryFiles(nonce: string): boolean {
  const one = all.find((item) => item.nonce === nonce)
  if (!one) return false
  tapped(one, Date.now())
  keep(one)
  follow(one)
  void go(one)
  return true
}
/** Takes back one file, or the whole message. What is left goes. */
export function dropFiles(nonce: string, slot?: number): boolean {
  const one = all.find((item) => item.nonce === nonce)
  if (!one) return false
  // Its envelope names every file: the others are sealed again without this one, not sent again.
  if (slot !== undefined) one.files = one.files.filter((file) => file.slot !== slot)
  if (slot === undefined || (!one.files.length && !one.text)) { if (one.handed) wayOf(one)?.drop(nonce); end(one); return true }
  if (!one.files.length) {
    const way = wayOf(one)
    if (way?.me === one.me) way.say(one.to, one.text, undefined, one.reply, one.quiet, one.persona, { nonce })
    end(one)
    return true
  }
  keep(one)
  follow(one)
  draw()
  void go(one)
  return true
}

const wake = (): void => {
  for (const one of all) if (leavesAlone(one, Date.now())) void go(one)
  if (home.me) void takeUp('', home.me)
  if (net.base && net.me && net.status === 'online') void takeUp(net.base, net.me)
}
let lines = ''
/** After every change of a connection: what it said of ours, and whether it just came back. */
const changed = (): void => {
  heard()
  const now = `${home.me}|${net.base}|${net.status === 'online' ? net.me : ''}|${all.map((one) => (one.base && netOf(one.base)?.status === 'online' ? 1 : 0)).join('')}`
  if (now === lines) return
  lines = now
  wake()
}
export function startFileOutbox(): void {
  home.onChange(changed)
  net.onChange(changed)
  window.addEventListener('online', wake)
  if (tabs) tabs.onmessage = wake
  window.addEventListener('offline', () => { for (const one of all) if (!one.handed) { one.trouble = 'offline'; delete one.since; follow(one) } })
  document.addEventListener('visibilitychange', () => { if (!document.hidden) wake() })
  changed()
}

// ---- drawing

export type PendingLine = Pending & { out?: FileRef[]; look?: string }
/** What waits in the conversation on screen, words and files, in the order it was written. */
export function filesWaiting(to: string, base: string, words: Pending[]): PendingLine[] {
  const here = all.filter((one) => one.to === to && (base ? !!one.base && baseKey(one.base) === baseKey(base) : !one.base))
  if (!here.length) return words
  return [
    ...words.filter((one) => !here.some((other) => other.nonce === one.nonce)),
    ...here.map((one): PendingLine => ({
      nonce: one.nonce, channel: one.to, text: one.text, at: one.at, state: lookNow(one) === 'failed' ? 'failed' : 'sending',
      ...(one.persona ? { persona: one.persona } : {}),
      out: one.files.map((file): FileRef => ({
        id: localId(one, file), type: file.file.type, width: file.width ?? 0, height: file.height ?? 0, name: file.file.name, size: file.file.size,
        ...(file.spoiler ? { spoiler: true } : {}), ...(file.alt ? { alt: file.alt } : {}),
      })),
      look: `${lookNow(one)}${one.files.map((file) => `${file.slot}${file.refused ? 'x' : ''}${file.width ?? ''}`).join(',')}`,
    })),
  ].sort((a, b) => a.at - b.at)
}
const found = (id: string): { one: Outgoing; file: OutFile } | null => {
  const [, nonce, slot] = id.split(':')
  const one = id.startsWith(LOCAL) ? all.find((item) => item.nonce === nonce) : undefined
  const file = one?.files.find((item) => item.slot === Number(slot))
  return one && file ? { one, file } : null
}
/** A file on its way, read from this device. */
export const localFileUrl = (id: string): string | null => (id.startsWith(LOCAL) ? found(id)?.file.url ?? '' : null)

const nameOf = (one: Outgoing): string => (one.files.length === 1 ? one.files[0]!.file.name : tr(`${one.files.length} fichiers`, `${one.files.length} files`))
export const wordsFor = (look: Look): string => (look === 'offline' ? t.sendOffline : look === 'ours' ? t.sendOurs : look === 'failed' ? t.sendFailed : t.sending)

/** How far the message is, all its files together. */
const whole = (one: Outgoing): number => {
  const weight = one.files.reduce((sum, file) => sum + Math.max(1, file.file.size), 0)
  return Math.round(one.files.reduce((sum, file) => sum + file.pct * Math.max(1, file.file.size), 0) / (weight || 1))
}
const sendingWords = (one: Outgoing): string => { const pct = whole(one); return pct > 0 && pct < 100 ? `${t.sending} ${pct} %` : t.sending }
/** Written in place: a line drawn again at each percent would never stay still. */
function progress(one: Outgoing, file: OutFile, pct: number): void {
  file.pct = pct
  const id = localId(one, file)
  for (const ring of document.querySelectorAll<HTMLElement>('[data-sending]')) if (ring.dataset.sending === id) ring.style.setProperty('--p', String(pct))
  for (const words of document.querySelectorAll<HTMLElement>(`[data-sending-words="${one.nonce}"]`)) words.textContent = sendingWords(one)
}

/** A file of ours over its state: a ring while it goes, one tap to try again, or why it cannot go. */
export function sendingFile(shown: HTMLElement, id: string): HTMLElement {
  const it = found(id)
  if (!it) return shown
  const { one, file } = it
  const look = lookNow(one)
  const box = make('span', `sending-file is-${file.refused ? 'refused' : look}`)
  const view = make('span', 'sending-view')
  view.append(shown)
  box.append(view)
  if (file.refused) {
    const why = make('span', 'sending-why')
    const words = make('em', '', file.refused)
    const off = make('button', 'b b-quiet', t.unstage)
    off.type = 'button'
    off.dataset.dropFile = `${one.nonce}:${file.slot}`
    off.setAttribute('aria-label', `${t.unstage} ${file.file.name}`)
    why.append(words, ' ', off)
    box.append(why)
    return box
  }
  if (look === 'failed') {
    const tap = make('button', 'sending-tap')
    tap.type = 'button'
    tap.dataset.retry = one.nonce
    tap.innerHTML = `<i>${icon('refresh-cw')}</i>`
    tap.title = t.sendRetry
    tap.setAttribute('aria-label', `${file.file.name}. ${t.sendFailed}. ${t.sendRetry}`)
    view.append(tap)
    return box
  }
  const ring = make('span', look === 'sending' ? 'sending-ring' : 'sending-wait')
  if (look === 'sending') ring.dataset.sending = id
  else ring.innerHTML = icon('clock')
  ring.setAttribute('aria-hidden', 'true')
  ring.style.setProperty('--p', String(file.pct))
  const off = make('button', 'b b-soft b-icon b-sm sending-off')
  off.type = 'button'
  off.dataset.dropFile = `${one.nonce}:${file.slot}`
  iconButton(off, 'x', t.unstage)
  view.append(ring, off)
  return box
}
/** The message's own state, under it. Null when each refused file already says why. */
export function filesState(nonce: string): HTMLElement | null {
  const one = all.find((item) => item.nonce === nonce)
  if (!one) return null
  const look = lookNow(one)
  const state = make('span', `sendstate is-${look}`)
  if (look === 'refused') return state
  const words = make('em', '', look === 'sending' ? sendingWords(one) : wordsFor(look))
  if (look === 'sending') words.dataset.sendingWords = nonce
  state.append(words)
  if (look === 'failed') {
    const retry = make('button', 'b b-quiet sendretry', t.sendRetry)
    retry.type = 'button'
    retry.dataset.retry = nonce
    const drop = make('button', 'b b-quiet senddrop', t.sendDrop)
    drop.type = 'button'
    drop.dataset.dropSend = nonce
    state.append(' · ', retry, ' ', drop)
  }
  return state
}

let voice: HTMLElement | null = null
/** Said once by a screen reader, when it has a moment. The line itself stays silent: it would say every percent. */
function aloud(words: string): void {
  if (!voice) {
    voice = make('div', 'sr')
    voice.id = 'sendsaid'
    voice.setAttribute('role', 'status')
    voice.setAttribute('aria-live', 'polite')
    document.body.append(voice)
  }
  const said = make('span', '', words)
  voice.append(said)
  setTimeout(() => said.remove(), 10_000)
}

/** Words waiting too long for a connection: said like the files. Whose trouble it is, asked once per wait. */
let wordsTrouble: { trouble: Trouble; at: number } | null = null
export function wordsWaiting(one: Pending): string {
  const connected = home.pending(one.channel).includes(one) ? home.connected : net.status === 'online'
  const waited = Date.now() - one.at
  if (connected) { wordsTrouble = null; return t.sending }
  if (navigator.onLine === false) return t.sendOffline
  if (waited < 10_000) { setTimeout(draw, 10_050 - waited); return t.sending }
  if (!wordsTrouble || Date.now() - wordsTrouble.at > 30_000) {
    wordsTrouble = { trouble: wordsTrouble?.trouble ?? 'offline', at: Date.now() }
    void whose().then((trouble) => { wordsTrouble = { trouble, at: Date.now() }; draw() })
  }
  return wordsTrouble.trouble === 'ours' ? t.sendOurs : t.sendOffline
}
