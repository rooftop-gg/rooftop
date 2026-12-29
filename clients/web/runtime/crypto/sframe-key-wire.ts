/**
 * WebKit/Safari-safe SFrame HKDF key wire transport between the main thread and `sframe-worker.ts`.
 *
 * Kept strictly free of WASM/application imports so Vite bundles `sframe-worker.ts` cleanly without
 * pulling OpenMLS into the worker chunk.
 *
 * Safari / iOS WKWebView throws `DataCloneError: The object can not be cloned.` when passing a
 * `CryptoKey` with algorithm `HKDF` across `Worker.postMessage` (WebKit `SerializedScriptValue`
 * does not serialize raw derivation keys). Sending raw 32-byte key material inside a tagged plain
 * object and importing the HKDF `CryptoKey` inside the worker fixes iOS/Safari E2EE completely.
 */

export interface RawHkdfKeyEnvelope {
  readonly __rooftopRawHkdfKey: Uint8Array
}

export function wrapRawHkdfKey(bytes: Uint8Array): RawHkdfKeyEnvelope {
  // Always pass a tight, non-shared copy so structured clone transfers cleanly across workers.
  return { __rooftopRawHkdfKey: new Uint8Array(bytes) }
}

export function isRawHkdfKeyEnvelope(value: unknown): value is RawHkdfKeyEnvelope {
  if (!value || typeof value !== 'object') return false
  const candidate = (value as { __rooftopRawHkdfKey?: unknown }).__rooftopRawHkdfKey
  return candidate instanceof Uint8Array && candidate.byteLength > 0
}

/**
 * Wraps `livekit-client/e2ee-worker`'s `self.onmessage` with a strict FIFO Promise queue that
 * materializes any `RawHkdfKeyEnvelope` into an in-worker `HKDF` `CryptoKey` before forwarding
 * `setKey` (guaranteeing subsequent `enable` / `encode` / `decode` messages never overtake it).
 */
export function wrapSFrameWorkerOnMessage(
  upstream: (ev: MessageEvent) => unknown,
  importHkdfKey: (bytes: Uint8Array) => Promise<CryptoKey> = (bytes) =>
    crypto.subtle.importKey('raw', bytes.slice().buffer, 'HKDF', false, ['deriveBits', 'deriveKey']),
  onError?: (err: unknown) => void,
): (ev: MessageEvent) => void {
  let queue: Promise<void> = Promise.resolve()
  return (ev: MessageEvent) => {
    const raw = ev.data as { kind?: string; data?: { key?: unknown } & Record<string, unknown> } | undefined
    queue = queue
      .then(async () => {
        if (raw && raw.kind === 'setKey' && raw.data && isRawHkdfKeyEnvelope(raw.data.key)) {
          const material = await importHkdfKey(raw.data.key.__rooftopRawHkdfKey)
          upstream({ data: { ...raw, data: { ...raw.data, key: material } } } as MessageEvent)
          return
        }
        upstream(ev)
      })
      .catch((err) => {
        console.error('[sframe-worker] message dispatch failed', err)
        onError?.(err)
      })
  }
}

/**
 * Wraps worker `postMessage` so an auto-ratchet notification carrying a non-cloneable HKDF
 * `CryptoKey` on WebKit degrades gracefully (dropping only the unused `cryptoKey` debug field)
 * instead of crashing the worker with `DataCloneError`.
 */
export function safeWorkerPostMessage<T extends (message: unknown, transfer?: unknown[]) => void>(
  post: T,
): T {
  return ((message: unknown, transfer?: unknown[]) => {
    try {
      if (transfer !== undefined) post(message, transfer)
      else post(message)
    } catch (err) {
      const msg = message as { kind?: string; data?: { ratchetResult?: { chainKey?: ArrayBuffer; cryptoKey?: unknown } } } | undefined
      if (msg && msg.kind === 'ratchetKey' && msg.data?.ratchetResult) {
        const sanitized = {
          ...msg,
          data: {
            ...msg.data,
            ratchetResult: { chainKey: msg.data.ratchetResult.chainKey },
          },
        }
        if (transfer !== undefined) post(sanitized, transfer)
        else post(sanitized)
        return
      }
      throw err
    }
  }) as T
}
