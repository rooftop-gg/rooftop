/**
 * On-device decrypted message search index (IndexedDB on Web, in-memory fallback in tests).
 *
 * Scoped strictly per `(origin, ownerId)`, bounded to `MAX_INDEXED_MESSAGES`, and wiped completely
 * on explicit logout so zero plaintext from E2EE conversations ever touches the server or leaks
 * across accounts on a shared browser.
 */

import { foldWord, parseSearch, type SearchSort } from '../../../../shared/search'

export const MAX_INDEXED_MESSAGES = 25_000
const DB_PREFIX = 'rooftop-e2ee-search-v1:'
const STORE_NAME = 'messages'

export interface IndexedE2eeMessage {
  key: string
  scope: string
  target: string
  msgId: number
  author: string
  name: string
  text: string
  textFolded: string
  attachmentNames: string[]
  at: number
}

export interface LocalSearchQuery {
  target?: string
  rawQuery: string
  sort?: SearchSort
  limit?: number
}

function hasIdb(): boolean {
  return typeof indexedDB !== 'undefined' && typeof indexedDB.open === 'function'
}

function dbNameFor(origin: string, ownerId: string): string {
  return `${DB_PREFIX}${origin.trim().toLowerCase()}:${ownerId}`
}

function openIdb(name: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let settled = false
    const req = indexedDB.open(name, 1)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: 'key' })
        store.createIndex('by_target_at', ['target', 'at'])
        store.createIndex('by_at', 'at')
      }
    }
    req.onsuccess = () => {
      if (settled) {
        try { req.result.close() } catch { /* ignore */ }
        return
      }
      settled = true
      resolve(req.result)
    }
    req.onerror = () => {
      if (settled) return
      settled = true
      reject(req.error ?? new Error('failed to open local search idb'))
    }
    req.onblocked = () => {
      if (settled) return
      settled = true
      reject(new Error('local search idb open blocked by another tab'))
    }
  })
}

export class LocalDecryptedSearchIndex {
  private readonly dbName: string
  private readonly items = new Map<string, IndexedE2eeMessage>()
  private readonly pendingPuts = new Map<string, IndexedE2eeMessage>()
  private readonly pendingDeletes = new Set<string>()
  private db: IDBDatabase | null = null
  private readyPromise: Promise<void> | null = null
  private disposed = false

  constructor(origin: string, ownerId: string) {
    this.dbName = dbNameFor(origin, ownerId)
  }

  async open(): Promise<void> {
    if (this.disposed) return
    if (this.readyPromise) return this.readyPromise
    const opening = (async () => {
      if (!hasIdb()) return
      try {
        const db = await openIdb(this.dbName)
        if (this.disposed) {
          try { db.close() } catch { /* ignore */ }
          return
        }
        db.onversionchange = () => {
          // Another tab deleted/upgraded the DB (e.g. logout wipe): dispose immediately so no decrypted
          // plaintext remains in RAM and no later write can recreate the deleted IndexedDB store.
          this.dispose()
        }
        await new Promise<void>((resolve) => {
          const tx = db.transaction(STORE_NAME, 'readonly')
          const req = tx.objectStore(STORE_NAME).getAll()
          req.onsuccess = () => {
            if (this.disposed) { resolve(); return }
            const rows = (req.result as IndexedE2eeMessage[] | undefined) ?? []
            for (const row of rows) {
              if (!row || typeof row.key !== 'string') continue
              // Never resurrect keys deleted or overwrite newer edits made while IDB was opening.
              if (this.pendingDeletes.has(row.key) || this.pendingPuts.has(row.key)) continue
              this.items.set(row.key, row)
            }
            const evicted = this.enforceBound()
            for (const k of evicted) {
              this.pendingPuts.delete(k)
              this.pendingDeletes.add(k)
            }
            resolve()
          }
          req.onerror = () => resolve()
        })
        if (this.disposed) {
          try { db.close() } catch { /* ignore */ }
          return
        }
        this.db = db
        if (this.pendingPuts.size > 0 || this.pendingDeletes.size > 0) {
          const puts = [...this.pendingPuts.values()]
          const dels = [...this.pendingDeletes]
          this.pendingPuts.clear()
          this.pendingDeletes.clear()
          this.persistBatch(puts, dels)
        }
      } catch {
        // Private browsing or blocked IDB: stay purely in-memory.
      }
    })()
    this.readyPromise = opening
    return opening
  }

  indexMessage(input: {
    scope: string
    target: string
    msgId: number
    author: string
    name: string
    text: string
    at: number
    attachmentNames?: string[]
  }): void {
    if (this.disposed) return
    const key = `${input.scope}:${input.msgId}`
    const attachmentNames = (input.attachmentNames ?? []).filter(Boolean)
    const searchable = [input.text, ...attachmentNames].join(' ')
    const record: IndexedE2eeMessage = {
      key,
      scope: input.scope,
      target: input.target,
      msgId: input.msgId,
      author: input.author,
      name: input.name,
      text: input.text,
      textFolded: foldWord(searchable),
      attachmentNames,
      at: input.at,
    }
    const existing = this.items.get(key)
    if (existing && existing.text === record.text && existing.attachmentNames.join('|') === record.attachmentNames.join('|')) {
      return
    }
    this.items.set(key, record)
    const evictedKeys = this.enforceBound()
    if (!this.db) {
      this.pendingDeletes.delete(key)
      this.pendingPuts.set(key, record)
      for (const k of evictedKeys) {
        this.pendingPuts.delete(k)
        this.pendingDeletes.add(k)
      }
      return
    }
    this.persistBatch([record], evictedKeys)
  }

  removeMessage(scope: string, msgId: number): void {
    const key = `${scope}:${msgId}`
    this.items.delete(key)
    if (!this.db) {
      this.pendingPuts.delete(key)
      this.pendingDeletes.add(key)
      return
    }
    this.persistBatch([], [key])
  }

  search(params: LocalSearchQuery): { hits: IndexedE2eeMessage[]; words: string[] } {
    const parsed = parseSearch(params.rawQuery)
    const foldedWords = parsed.words.map((w) => foldWord(w)).filter(Boolean)
    const fromNeedle = parsed.from ? foldWord(parsed.from) : ''
    const limit = Math.max(1, Math.min(200, params.limit ?? 50))
    const matches: IndexedE2eeMessage[] = []

    for (const item of this.items.values()) {
      if (params.target && item.target !== params.target) continue
      if (fromNeedle && !foldWord(item.name).includes(fromNeedle)) continue
      if (parsed.since !== undefined && item.at < parsed.since) continue
      if (parsed.until !== undefined && item.at >= parsed.until) continue
      if (parsed.has === 'file' && item.attachmentNames.length === 0) continue
      if (parsed.has === 'image' && !item.attachmentNames.some((n) => /\.(png|jpe?g|webp|gif|avif)$/i.test(n))) continue
      if (parsed.has === 'video' && !item.attachmentNames.some((n) => /\.(mp4|webm|mov|mkv)$/i.test(n))) continue
      if (parsed.has === 'audio' && !item.attachmentNames.some((n) => /\.(mp3|wav|ogg|opus|m4a|flac)$/i.test(n))) continue
      if (parsed.has === 'link' && !/https?:\/\/|www\./i.test(item.text)) continue
      if (foldedWords.length && !foldedWords.every((w) => item.textFolded.includes(w))) continue
      if (!foldedWords.length && !fromNeedle && !parsed.has && parsed.since === undefined && parsed.until === undefined) {
        continue
      }
      matches.push(item)
    }

    const asc = params.sort === 'oldest'
    matches.sort((a, b) => (asc ? a.at - b.at || a.msgId - b.msgId : b.at - a.at || b.msgId - a.msgId))
    return { hits: matches.slice(0, limit), words: parsed.words }
  }

  get size(): number {
    return this.items.size
  }

  /** Clear all indexed plaintext on explicit sign-out and delete the backing IndexedDB database. Returns true only when deletion succeeded. */
  async clearAll(): Promise<boolean> {
    this.disposed = true
    this.items.clear()
    this.pendingPuts.clear()
    this.pendingDeletes.clear()
    if (this.db) {
      try { this.db.close() } catch { /* ignore */ }
      this.db = null
    }
    if (!hasIdb()) return true
    return new Promise<boolean>((resolve) => {
      let done = false
      const finish = (ok: boolean) => { if (!done) { done = true; clearTimeout(timer); resolve(ok) } }
      const timer = setTimeout(() => finish(false), 2000)
      try {
        const req = indexedDB.deleteDatabase(this.dbName)
        req.onsuccess = () => finish(true)
        req.onerror = () => finish(false)
        // Wait briefly for other tabs' `onversionchange` handlers to close before timing out.
        req.onblocked = () => { /* let timer settle if another tab refuses to close */ }
      } catch {
        finish(false)
      }
    })
  }

  dispose(): void {
    this.disposed = true
    this.items.clear()
    this.pendingPuts.clear()
    this.pendingDeletes.clear()
    if (this.db) {
      try { this.db.close() } catch { /* ignore */ }
      this.db = null
    }
  }

  private enforceBound(): string[] {
    // Batch eviction (256-entry hysteresis) keeps large history backfills amortized O(1) instead of O(n² log n).
    if (this.items.size <= MAX_INDEXED_MESSAGES + 256) return []
    const targetEvict = this.items.size - MAX_INDEXED_MESSAGES
    const sorted = [...this.items.values()].sort((a, b) => a.at - b.at || a.msgId - b.msgId)
    const evicted: string[] = []
    for (let i = 0; i < targetEvict && i < sorted.length; i += 1) {
      const k = sorted[i]!.key
      this.items.delete(k)
      evicted.push(k)
    }
    return evicted
  }

  private persistBatch(puts: IndexedE2eeMessage[], deletes: string[]): void {
    const db = this.db
    if (!db || this.disposed || (!puts.length && !deletes.length)) return
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite')
      tx.onerror = () => { /* ignore quota/closing errors; in-memory search remains accurate */ }
      tx.onabort = () => { /* ignore */ }
      const store = tx.objectStore(STORE_NAME)
      for (const rec of puts) store.put(rec)
      for (const k of deletes) store.delete(k)
    } catch {
      // Ignore quota / closing errors; in-memory search remains accurate.
    }
  }
}
