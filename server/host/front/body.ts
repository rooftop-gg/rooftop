/** The text of a request, or null when it is too big or too slow to come. */
export const readBoundedText = async (request: Request, maxBytes: number, timeoutMs = 2000): Promise<string | null> => {
  const cl = Number(request.headers.get('content-length') ?? '')
  if (Number.isFinite(cl) && cl > maxBytes) return null
  const body = request.body
  if (!body) return ''
  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  let timer: ReturnType<typeof setTimeout> | null = null
  const timeout = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => {
      void reader.cancel().catch(() => undefined)
      resolve('timeout')
    }, timeoutMs)
  })
  try {
    while (true) {
      const res = await Promise.race([reader.read(), timeout])
      if (res === 'timeout') return null
      if (res.done) break
      if (!res.value) continue
      total += res.value.byteLength
      if (total > maxBytes) {
        void reader.cancel().catch(() => undefined)
        return null
      }
      chunks.push(res.value)
    }
  } finally {
    if (timer) clearTimeout(timer)
    try { reader.releaseLock() } catch { /* already released/cancelled */ }
  }
  const merged = new Uint8Array(total)
  let offset = 0
  for (const c of chunks) { merged.set(c, offset); offset += c.byteLength }
  return new TextDecoder().decode(merged)
}

/** Parse a bounded JSON request body without risking multi-megabyte JSON.parse DoS. */
export const readBoundedJson = async (
  request: Request,
  maxBytes: number,
  timeoutMs = 2000,
): Promise<{ ok: true; value: unknown } | { ok: false; reason: 'too_large' | 'bad_json' }> => {
  const raw = await readBoundedText(request, maxBytes, timeoutMs)
  if (raw === null) return { ok: false, reason: 'too_large' }
  if (!raw.trim()) return { ok: true, value: {} }
  try {
    return { ok: true, value: JSON.parse(raw) }
  } catch {
    return { ok: false, reason: 'bad_json' }
  }
}
