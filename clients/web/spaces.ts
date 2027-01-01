/**
 * Spaces in the browser (plan espaces E11-E13, E16): one connection per space, kept open while it is useful, and two
 * « switches » over them: the one the screen reads (the space one looks at) and the one the voice holds (the space one
 * talks in). Looking at another space moves the first, never the second: the call goes on.
 */
import { el } from './element'
import type { Net } from './runtime/net'

/** A connection that can be pointed at another one: who listens to it keeps listening, through the change. */
export interface SwitchNet extends Net {
  /** The connection it is pointed at now. */
  readonly current: Net
  /** Point it at another connection: its listeners hear the new one's status and a change at once. */
  use(next: Net): void
}

export function switchNet(first: Net): SwitchNet {
  let current = first
  const messageHandlers = new Set<Parameters<Net['on']>[0]>()
  const e2eeHandlers = new Set<Parameters<Net['onE2ee']>[0]>()
  const statusHandlers = new Set<Parameters<Net['onStatus']>[0]>()
  const changeHandlers = new Set<() => void>()
  let unhook: Array<() => void> = []
  const hook = (): void => {
    for (const off of unhook) off()
    const target = current
    unhook = [
      target.on((message) => { if (current === target) for (const handler of [...messageHandlers]) handler(message) }),
      target.onE2ee((op) => { if (current === target) for (const handler of [...e2eeHandlers]) handler(op) }),
      target.onStatus((status) => { if (current === target) for (const handler of [...statusHandlers]) handler(status) }),
      target.onChange(() => { if (current === target) for (const handler of [...changeHandlers]) handler() }),
    ]
  }
  hook()
  return {
    get current() { return current },
    use(next) {
      if (next === current) return
      current = next
      hook()
      for (const handler of [...statusHandlers]) handler(next.status)
      for (const handler of [...changeHandlers]) handler()
    },
    get status() { return current.status },
    get lost() { return current.lost },
    get refusal() { return current.refusal },
    get base() { return current.base },
    get info() { return current.info },
    get me() { return current.me },
    get staff() { return current.staff },
    get caps() { return current.caps },
    get invite() { return current.invite },
    get channels() { return current.channels },
    get categories() { return current.categories },
    get roles() { return current.roles },
    get emojis() { return current.emojis },
    get events() { return current.events },
    get members() { return current.members },
    get rp() { return current.rp },
    get passkeys() { return current.passkeys },
    get email() { return current.email },
    get qr() { return current.qr },
    get code() { return current.code },
    knock: (base) => current.knock(base),
    mail: (email, code) => current.mail(email, code),
    offerPasskey: () => current.offerPasskey(),
    askQr: (password) => current.askQr(password),
    approve: (pass) => current.approve(pass),
    addPasskey: () => current.addPasskey(),
    removePasskey: (id) => current.removePasskey(id),
    askCode: () => current.askCode(),
    connect: (base, credentials) => current.connect(base, credentials),
    disconnect: () => current.disconnect(),
    log: (channel) => current.log(channel),
    watch: (channel) => current.watch(channel),
    older: (channel) => current.older(channel),
    search: (q, before, sort) => current.search(q, before, sort),
    around: (channel, id) => current.around(channel, id),
    newer: (channel) => current.newer(channel),
    present: (channel) => current.present(channel),
    say: (channel, text, files, reply, quiet, persona, extras) => current.say(channel, text, files, reply, quiet, persona, extras),
    setProfile: (profile) => current.setProfile(profile),
    readOf: (channel) => current.readOf(channel),
    markRead: (channel, upTo, rewind) => current.markRead(channel, upTo, rewind),
    markAllRead: () => current.markAllRead(),
    pending: (channel) => current.pending(channel),
    retry: (nonce) => current.retry(nonce),
    drop: (nonce) => current.drop(nonce),
    taken: (nonce) => current.taken(nonce),
    react: (message, emoji) => current.react(message, emoji),
    writing: (channel) => current.writing(channel),
    typing: (channel) => current.typing(channel),
    upload: (picture, width, height) => current.upload(picture, width, height),
    uploadFile: (file, name, width, height, onProgress) => current.uploadFile(file, name, width, height, onProgress),
    uploadEncrypted: (ciphertext, onProgress) => current.uploadEncrypted(ciphertext, onProgress),
    e2ee: (op) => current.e2ee(op),
    onE2ee(handler) { e2eeHandlers.add(handler); return () => e2eeHandlers.delete(handler) },
    file: (id) => current.file(id),
    postStreamPreview: (channelId, jpeg) => current.postStreamPreview(channelId, jpeg),
    fetchStreamPreview: (channelId, memberId) => current.fetchStreamPreview(channelId, memberId),
    voice: (state, resume) => current.voice(state, resume),
    send: (message) => current.send(message),
    trySend: (message) => current.trySend(message),
    check: () => current.check(),
    get heardAt() { return current.heardAt },
    on(handler) { messageHandlers.add(handler); return () => messageHandlers.delete(handler) },
    onStatus(handler) { statusHandlers.add(handler); return () => statusHandlers.delete(handler) },
    onChange(handler) { changeHandlers.add(handler); return () => changeHandlers.delete(handler) },
  }
}

/** An address as a key: its origin, without a slash at the end. */
export const baseKey = (base: string): string => {
  try { return new URL(base).origin.toLowerCase() } catch { return base.trim().replace(/\/+$/, '').toLowerCase() }
}

/** The connections to spaces, one per address, the last looked at first. */
export interface Pool {
  /** The connection to this address: the one kept, else a new one, not connected yet. It becomes the last looked at. */
  take(base: string): Net
  /** The connection kept for this address, if any. */
  find(base: string): Net | undefined
  /** Close what is no longer useful: beyond the `keep` last looked at (held ones count), unless held (the voice's, the one on screen). */
  trim(held: ReadonlyArray<Net>): void
  /** Close and forget every connection but `kept` (leaving everything: signing out, the door's « Retour »). */
  drop(kept: Net): void
  /** Close and forget the single connection for `base`, leaving every other pooled connection untouched. */
  remove(base: string): void
}

export function createPool(make: () => Net, keep: number, first?: Net): Pool {
  /** Insertion order is the order of looking: the last looked at is the last in. */
  const held = new Map<string, Net>()
  let spare = first ?? null
  return {
    take(base) {
      const key = baseKey(base)
      let found = held.get(key)
      if (found) held.delete(key)
      else if (spare) { found = spare; spare = null } else found = make()
      held.set(key, found)
      return found
    },
    find: (base) => held.get(baseKey(base)),
    drop(kept) {
      for (const [key, one] of [...held.entries()]) {
        if (one === kept) continue
        held.delete(key)
        one.disconnect()
      }
    },
    remove(base) {
      const key = baseKey(base)
      const one = held.get(key)
      if (!one) return
      held.delete(key)
      one.disconnect()
    },
    trim(kept) {
      const order = [...held.entries()].reverse()
      let room = keep
      for (const [key, one] of order) {
        if (kept.includes(one)) { room -= 1; continue }
        if (room > 0) { room -= 1; continue }
        held.delete(key)
        one.disconnect()
      }
    },
  }
}

// ---- the selector (E13): a click on the space's name atop the column; your spaces, then Récents

/** One line of the selector. */
export interface SwitchRow {
  base: string
  name: string
  /** The space on screen. */
  on: boolean
}

/** A space's tile: its initial on a colour of its own, the same on every device. */
export function spaceTile(name: string): HTMLElement {
  const tile = el('span', 'sw-tile', (name.trim()[0] ?? '?').toUpperCase())
  let hash = 0
  for (const char of name) hash = (hash * 31 + char.charCodeAt(0)) >>> 0
  tile.style.setProperty('--tile-hue', String(hash % 360))
  return tile
}

