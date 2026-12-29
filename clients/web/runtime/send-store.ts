/**
 * Messages with files not sent yet, kept on this device until the server has written them. Everything is encrypted with a
 * key this browser never gives out, whatever the conversation: nothing said in private is on the disk in clear.
 */
export const SENDING_DB = 'rooftop-sending-v1'

const text = new TextEncoder()
interface Row { nonce: string; who: string; iv: Uint8Array<ArrayBuffer>; data: ArrayBuffer }
const said = <T>(request: IDBRequest<T>): Promise<T> => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result)
  request.onerror = () => reject(request.error ?? new Error('the browser kept nothing'))
})
const done = (tx: IDBTransaction): Promise<void> => new Promise((resolve, reject) => {
  tx.oncomplete = () => resolve()
  tx.onerror = tx.onabort = () => reject(tx.error ?? new Error('the browser kept nothing'))
})

let opened: Promise<{ db: IDBDatabase; key: CryptoKey }> | null = null
function open(): Promise<{ db: IDBDatabase; key: CryptoKey }> {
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

const seal = async (key: CryptoKey, bytes: BufferSource): Promise<{ iv: Uint8Array<ArrayBuffer>; data: ArrayBuffer }> => {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  return { iv, data: await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, bytes) }
}
const unseal = (key: CryptoKey, row: { iv: Uint8Array<ArrayBuffer>; data: ArrayBuffer }): Promise<ArrayBuffer> =>
  crypto.subtle.decrypt({ name: 'AES-GCM', iv: row.iv }, key, row.data)

/** Keeps a message. `files`, given the first time only: the message changes while it goes, its files do not. */
export async function keepSending(nonce: string, who: string, message: unknown, files?: readonly Blob[]): Promise<void> {
  const { db, key } = await open()
  // Encrypted before the transaction opens: it would close by itself meanwhile.
  const row: Row = { nonce, who, ...await seal(key, text.encode(JSON.stringify(message))) }
  const sealed = files ? await Promise.all(files.map(async (file) => seal(key, await file.arrayBuffer()))) : []
  const tx = db.transaction(['messages', 'files'], 'readwrite')
  // Gone meanwhile (sent, or removed): not written back.
  if (files || await said(tx.objectStore('messages').getKey(nonce)) !== undefined) tx.objectStore('messages').put(row)
  sealed.forEach((one, index) => tx.objectStore('files').put(one, [nonce, index]))
  await done(tx)
}

export async function dropSending(nonce: string): Promise<void> {
  const { db } = await open()
  const tx = db.transaction(['messages', 'files'], 'readwrite')
  tx.objectStore('messages').delete(nonce)
  tx.objectStore('files').delete(IDBKeyRange.bound([nonce, 0], [nonce, Infinity]))
  await done(tx)
}

/** The names of what someone has not sent yet. */
export async function heldSending(who: string): Promise<string[]> {
  const { db } = await open()
  const rows = await said(db.transaction('messages').objectStore('messages').getAll()) as Row[]
  return rows.filter((row) => row.who === who).map((row) => row.nonce)
}

/** One message, and its files by the place they had when it was written. */
export async function readSending<T>(nonce: string): Promise<{ message: T; files: Map<number, ArrayBuffer> } | null> {
  const { db, key } = await open()
  const tx = db.transaction(['messages', 'files'])
  const range = IDBKeyRange.bound([nonce, 0], [nonce, Infinity])
  const [row, slots, files] = await Promise.all([
    said(tx.objectStore('messages').get(nonce)) as Promise<Row | undefined>,
    said(tx.objectStore('files').getAllKeys(range)) as Promise<Array<[string, number]>>,
    said(tx.objectStore('files').getAll(range)) as Promise<Array<{ iv: Uint8Array<ArrayBuffer>; data: ArrayBuffer }>>,
  ])
  if (!row) return null
  return {
    message: JSON.parse(new TextDecoder().decode(await unseal(key, row))) as T,
    files: new Map(await Promise.all(files.map(async (one, at) => [slots[at]![1], await unseal(key, one)] as const))),
  }
}

/** Signing out: the messages, their files and the key. */
export async function forgetSending(): Promise<void> {
  if (typeof indexedDB === 'undefined') return
  const was = opened
  opened = null
  await was?.then(({ db }) => db.close(), () => undefined)
  await said(indexedDB.deleteDatabase(SENDING_DB) as IDBRequest<unknown>).catch(() => undefined)
}
