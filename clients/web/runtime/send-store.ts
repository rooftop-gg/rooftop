/**
 * Messages with files not sent yet, kept on this device until the server has written them. Everything is encrypted with a
 * key this browser never gives out, whatever the conversation: nothing said in private is on the disk in clear.
 */
export const SENDING_DB = 'rooftop-sending-v1'
/** A file goes to the disk and comes back this much at a time: one of a gigabyte never stands whole in memory. */
export const PART_BYTES = 8 * 1024 * 1024

const text = new TextEncoder()
interface Sealed { iv: Uint8Array<ArrayBuffer>; data: ArrayBuffer }
interface Row extends Sealed { nonce: string; who: string }
/** A piece of a file, under [nonce, slot, part]. Without `parts`, under [nonce, slot]: a whole file, as kept before. */
interface Part extends Sealed { parts?: number }
type PartKey = [nonce: string, slot: number, ...part: number[]]
const said = <T>(request: IDBRequest<T>): Promise<T> => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result)
  request.onerror = () => reject(request.error ?? new Error('the browser kept nothing'))
})
const done = (tx: IDBTransaction): Promise<void> => new Promise((resolve, reject) => {
  tx.oncomplete = () => resolve()
  tx.onerror = tx.onabort = () => reject(tx.error ?? new Error('the browser kept nothing'))
})

let opened: Promise<{ db: IDBDatabase; key: CryptoKey }> | null = null
/** Signed out here: this page opens again by itself, and until then whatever was still going would make it all anew. */
let forgotten = false
function open(): Promise<{ db: IDBDatabase; key: CryptoKey }> {
  if (forgotten) return Promise.reject(new Error('signed out'))
  opened ??= (async () => {
    if (typeof indexedDB === 'undefined' || !globalThis.crypto?.subtle) throw new Error('nothing to keep it in')
    const asked = indexedDB.open(SENDING_DB, 1)
    asked.onupgradeneeded = () => {
      asked.result.createObjectStore('keys')
      asked.result.createObjectStore('messages', { keyPath: 'nonce' })
      asked.result.createObjectStore('files')
    }
    const db = await said(asked)
    // Erased by another tab (signed out there): let go, or it would wait for us.
    db.onversionchange = () => { db.close(); opened = null }
    let key = await said(db.transaction('keys').objectStore('keys').get('key')) as CryptoKey | undefined
    if (!key) {
      const made = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
      const tx = db.transaction('keys', 'readwrite')
      const keys = tx.objectStore('keys')
      // Two tabs at once: the first key written is everyone's.
      const first = await said(keys.get('key')) as CryptoKey | undefined
      if (!first) keys.put(made, 'key')
      await done(tx)
      key = first ?? made
    }
    return { db, key }
  })()
  opened.catch(() => { opened = null })
  return opened
}

/** Where a piece goes: sealed with it, so that one moved, or of another file, does not open. */
const place = (nonce: string, slot: number, part: number, parts: number): Uint8Array<ArrayBuffer> => text.encode(JSON.stringify([nonce, slot, part, parts]))
const seal = async (key: CryptoKey, bytes: BufferSource, additionalData?: BufferSource): Promise<Sealed> => {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  return { iv, data: await crypto.subtle.encrypt({ name: 'AES-GCM', iv, ...(additionalData ? { additionalData } : {}) }, key, bytes) }
}
const unseal = (key: CryptoKey, row: Sealed, additionalData?: BufferSource): Promise<ArrayBuffer> =>
  crypto.subtle.decrypt({ name: 'AES-GCM', iv: row.iv, ...(additionalData ? { additionalData } : {}) }, key, row.data)
const filesOf = (nonce: string): IDBKeyRange => IDBKeyRange.bound([nonce, 0], [nonce, Infinity])

/** Writes the files piece by piece, the next one sealed while the last is written. False when nobody wants them any more. */
async function keepFiles({ db, key }: { db: IDBDatabase; key: CryptoKey }, nonce: string, files: readonly Blob[], wanted: () => boolean): Promise<boolean> {
  const write = async (row: Part, at: PartKey): Promise<void> => {
    const tx = db.transaction('files', 'readwrite')
    tx.objectStore('files').put(row, at)
    await done(tx)
  }
  const sealed = async (file: Blob, slot: number, part: number, parts: number): Promise<Part> => {
    const bytes = await file.slice(part * PART_BYTES, (part + 1) * PART_BYTES).arrayBuffer()
    return { ...await seal(key, bytes, place(nonce, slot, part, parts)), parts }
  }
  let writing: Promise<void> = Promise.resolve()
  for (const [slot, file] of files.entries()) {
    const parts = Math.max(1, Math.ceil(file.size / PART_BYTES))
    for (let part = 0; part < parts; part += 1) {
      // Both are waited for, even when one fails: nothing is still being written once this is over.
      const [next, last] = await Promise.allSettled([wanted() ? sealed(file, slot, part, parts) : null, writing])
      if (last.status === 'rejected') throw last.reason
      if (next.status === 'rejected') throw next.reason
      if (!next.value) return false
      writing = write(next.value, [nonce, slot, part])
      // Looked at on the next turn.
      writing.catch(() => undefined)
    }
  }
  await writing
  return wanted()
}

/**
 * Keeps a message. `files`, given the first time only: the message changes while it goes, its files do not. They are
 * written first: a message that is here has all of its files. `wanted` is asked between two pieces.
 */
export async function keepSending(nonce: string, who: string, message: unknown, files?: readonly Blob[], wanted: () => boolean = () => true): Promise<void> {
  const here = await open()
  const { db, key } = here
  // Encrypted before the transaction opens: it would close by itself meanwhile.
  const row: Row = { nonce, who, ...await seal(key, text.encode(JSON.stringify(message))) }
  try {
    if (files && !await keepFiles(here, nonce, files, wanted)) { await eraseSending(db, nonce); return }
    const tx = db.transaction('messages', 'readwrite')
    // Gone meanwhile (sent, or removed): not written back.
    if (files || await said(tx.objectStore('messages').getKey(nonce)) !== undefined) tx.objectStore('messages').put(row)
    await done(tx)
  } catch (error) {
    // Full halfway: the pieces already written would only take room.
    if (files) await eraseSending(db, nonce).catch(() => undefined)
    throw error
  }
}

async function eraseSending(db: IDBDatabase, nonce: string): Promise<void> {
  const tx = db.transaction(['messages', 'files'], 'readwrite')
  tx.objectStore('messages').delete(nonce)
  tx.objectStore('files').delete(filesOf(nonce))
  await done(tx)
}
export async function dropSending(nonce: string): Promise<void> {
  await eraseSending((await open()).db, nonce)
}

/** Files whose message never came: the page closed while they were being written. Or another tab is writing them now. */
export async function halfKept(): Promise<string[]> {
  const { db } = await open()
  const tx = db.transaction(['messages', 'files'])
  const [files, messages] = await Promise.all([
    said(tx.objectStore('files').getAllKeys()) as Promise<unknown[]>,
    said(tx.objectStore('messages').getAllKeys()) as Promise<unknown[]>,
  ])
  const whole = new Set(messages)
  return [...new Set((files as PartKey[]).map(([nonce]) => nonce))].filter((nonce) => !whole.has(nonce))
}

/** The names of what someone has not sent yet. */
export async function heldSending(who: string): Promise<string[]> {
  const { db } = await open()
  const rows = await said(db.transaction('messages').objectStore('messages').getAll()) as Row[]
  return rows.filter((row) => row.who === who).map((row) => row.nonce)
}

/** One file, a piece at a time. Null when one is missing. */
async function readFile({ db, key }: { db: IDBDatabase; key: CryptoKey }, nonce: string, slot: number, keys: PartKey[]): Promise<Blob | null> {
  const pieces: Blob[] = []
  let parts = 1
  for (const [at, name] of keys.entries()) {
    if ((name[2] ?? 0) !== at) return null
    const row = await said(db.transaction('files').objectStore('files').get(name)) as Part | undefined
    if (!row) return null
    parts = row.parts ?? 1
    // Into a blob at once: the browser keeps those out of the page's memory.
    pieces.push(new Blob([await unseal(key, row, row.parts ? place(nonce, slot, at, parts) : undefined)]))
  }
  return pieces.length === parts ? new Blob(pieces) : null
}

/** One message, and its files by the place they had when it was written. One that is not whole is not given. */
export async function readSending<T>(nonce: string): Promise<{ message: T; files: Map<number, Blob> } | null> {
  const here = await open()
  const tx = here.db.transaction(['messages', 'files'])
  const [row, keys] = await Promise.all([
    said(tx.objectStore('messages').get(nonce)) as Promise<Row | undefined>,
    said(tx.objectStore('files').getAllKeys(filesOf(nonce))) as Promise<unknown[]>,
  ])
  if (!row) return null
  const slots = new Map<number, PartKey[]>()
  for (const name of keys as PartKey[]) slots.set(name[1], [...(slots.get(name[1]) ?? []), name])
  const files = new Map<number, Blob>()
  for (const [slot, names] of slots) {
    const file = await readFile(here, nonce, slot, names)
    if (file) files.set(slot, file)
  }
  return { message: JSON.parse(new TextDecoder().decode(await unseal(here.key, row))) as T, files }
}

/** Signing out: the messages, their files and the key. */
export async function forgetSending(): Promise<void> {
  if (typeof indexedDB === 'undefined') return
  forgotten = true
  const was = opened
  opened = null
  await was?.then(({ db }) => db.close(), () => undefined)
  await said(indexedDB.deleteDatabase(SENDING_DB) as IDBRequest<unknown>).catch(() => undefined)
}
