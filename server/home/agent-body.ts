/** The bytes of a request, refused past `maxBytes`: before reading when its size is said, while reading otherwise. */
export async function readBoundedBytes(
  request: Request,
  maxBytes: number,
): Promise<{ ok: true; bytes: Uint8Array } | { ok: false; status: number; error: 'payload_too_large' | 'bad_body' }> {
  const contentLen = request.headers.get('content-length')
  if (contentLen !== null && (!Number.isFinite(Number(contentLen)) || Number(contentLen) < 0 || Number(contentLen) > maxBytes)) {
    return { ok: false, status: 413, error: 'payload_too_large' }
  }
  if (!request.body) return { ok: true, bytes: new Uint8Array(0) }
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => {})
        return { ok: false, status: 413, error: 'payload_too_large' }
      }
      chunks.push(value)
    }
  } catch {
    return { ok: false, status: 400, error: 'bad_body' }
  } finally {
    reader.releaseLock()
  }
  const merged = new Uint8Array(total)
  let at = 0
  for (const chunk of chunks) {
    merged.set(chunk, at)
    at += chunk.byteLength
  }
  return { ok: true, bytes: merged }
}
