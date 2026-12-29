/** Sending a file to a server, followed as it goes when someone looks at its progress. */
import type { FileRef } from '../../../shared/protocol'

const UPLOAD_TIMEOUT_MS = 180_000

/** The address that takes a file: its name, and its size on screen when it has one. */
export function fileUrl(address: string, name: string | undefined, width?: number, height?: number): string {
  const params = new URLSearchParams()
  if (name) params.set('name', name)
  if (width && height) { params.set('w', String(Math.round(width))); params.set('h', String(Math.round(height))) }
  return params.size ? `${address}?${params.toString()}` : address
}

/** A refusal, as the server gave it: its status, and its code when it has one. */
export type Refusal = Error & { status?: number; code?: string }
export async function refusalOf(response: Response, words: string): Promise<Refusal> {
  const said = await response.json().catch(() => ({})) as { error?: string; code?: string }
  return refusal(response.status, said, words)
}
const refusal = (status: number, said: { error?: unknown; code?: unknown }, words: string): Refusal =>
  Object.assign(new Error(typeof said.error === 'string' ? said.error : words), { status, ...(typeof said.code === 'string' ? { code: said.code } : {}) })

/** The server could not check the file, which says nothing against the file. A server from before the code says it in words. */
export const isUnchecked = (error: unknown): boolean => {
  const said = error as Refusal | null
  return said?.code === 'scan_unavailable' || (said?.status === 503 && said.message === 'antivirus unavailable')
}

/** Waits before asking again a server that could not check a file: often back at once, and nobody has to know. */
export const UNCHECKED_WAITS = [1500, 4000]
export async function askedAgain<T>(send: () => Promise<T>, waits: readonly number[] = UNCHECKED_WAITS): Promise<T> {
  for (let tries = 0; ; tries += 1) {
    try { return await send() } catch (error) {
      const wait = waits[tries]
      if (wait === undefined || !isUnchecked(error)) throw error
      await new Promise((done) => setTimeout(done, wait))
    }
  }
}

const DIRECT_PUBLIC_THRESHOLD_BYTES = 256 * 1024

/**
 * Posts the file, again when the server could not check it. For large non-image public files
 * (>= 256 KB: videos, audio, archives, docs), negotiates a direct-to-object-storage presigned PUT
 * so heavy media uploads hit the nearest edge PoP instead of crossing to the origin VPS,
 * falling back seamlessly to standard POST on self-hosted servers without object storage.
 */
export const sendFile = (
  url: string,
  ticket: string,
  file: Blob,
  contentType: string,
  refused: (status: number) => string,
  onProgress?: (percent: number) => void,
): Promise<FileRef> => askedAgain(async () => {
  const cleanType = (contentType || file.type || '').split(';')[0]!.trim().toLowerCase()
  const isImage = cleanType.startsWith('image/')
  if (file.size >= DIRECT_PUBLIC_THRESHOLD_BYTES && !isImage) {
    try {
      const parsed = new URL(url, 'http://local')
      if (!parsed.searchParams.has('sound') && parsed.searchParams.get('encrypted') !== '1') {
        const endpointBase = url.split('?')[0]!
        const name = parsed.searchParams.get('name') ?? (file instanceof File ? file.name : '')
        const width = Number(parsed.searchParams.get('w') ?? 0) || 0
        const height = Number(parsed.searchParams.get('h') ?? 0) || 0
        const preRes = await fetch(`${endpointBase}?presign=1`, {
          method: 'POST',
          headers: { authorization: `Bearer ${ticket}`, 'content-type': 'application/json' },
          body: JSON.stringify({ size: file.size, name, contentType: cleanType || 'application/octet-stream', width, height }),
        })
        if (preRes.ok) {
          const grant = await preRes.json() as {
            direct?: boolean
            id?: string
            contentType?: string
            putUrl?: string
            headers?: Record<string, string>
            expiresAt?: number
            confirmToken?: string
          }
          if (grant.direct && grant.putUrl && grant.id && grant.confirmToken) {
            await putDirectBlob(grant.putUrl, grant.headers ?? { 'content-type': grant.contentType || cleanType || 'application/octet-stream' }, file, onProgress)
            const confRes = await fetch(`${endpointBase}?confirm=1`, {
              method: 'POST',
              headers: { authorization: `Bearer ${ticket}`, 'content-type': 'application/json' },
              body: JSON.stringify({
                id: grant.id,
                size: file.size,
                contentType: grant.contentType ?? cleanType,
                name,
                width,
                height,
                expiresAt: grant.expiresAt,
                confirmToken: grant.confirmToken,
              }),
            })
            if (!confRes.ok) throw await refusalOf(confRes, refused(confRes.status))
            onProgress?.(100)
            return (await confRes.json()) as FileRef
          }
        } else if ([401, 403, 413, 429, 507].includes(preRes.status)) {
          throw await refusalOf(preRes, refused(preRes.status))
        }
      }
    } catch (error) {
      if ((error as Refusal | null)?.status) throw error
      // Fall back to standard POST on older servers or CORS-restricted custom S3 buckets.
    }
  }
  return await sendOnce(url, ticket, file, contentType, refused, onProgress)
})

const DIRECT_ENCRYPTED_THRESHOLD_BYTES = 64 * 1024

/**
 * Uploads an encrypted ciphertext blob. For payloads >= 64 KB (clips, videos, large files),
 * negotiates a direct-to-R2 presigned PUT so bytes never traverse the VPS, falling back cleanly
 * to standard POST on self-hosted servers without R2.
 */
export async function sendEncryptedFile(
  endpointBase: string,
  ticket: string,
  ciphertext: Blob,
  refused: (status: number) => string,
  onProgress?: (percent: number) => void,
): Promise<FileRef> {
  if (ciphertext.size >= DIRECT_ENCRYPTED_THRESHOLD_BYTES) {
    try {
      const preRes = await fetch(`${endpointBase}?encrypted=1&presign=1`, {
        method: 'POST',
        headers: { authorization: `Bearer ${ticket}`, 'content-type': 'application/json' },
        body: JSON.stringify({ size: ciphertext.size }),
      })
      if (preRes.ok) {
        const grant = await preRes.json() as {
          direct?: boolean
          id?: string
          putUrl?: string
          headers?: Record<string, string>
          expiresAt?: number
          confirmToken?: string
        }
        if (grant.direct && grant.putUrl && grant.id && grant.confirmToken) {
          await putDirectBlob(grant.putUrl, grant.headers ?? { 'content-type': 'application/octet-stream' }, ciphertext, onProgress)
          const confRes = await fetch(`${endpointBase}?encrypted=1&confirm=1`, {
            method: 'POST',
            headers: { authorization: `Bearer ${ticket}`, 'content-type': 'application/json' },
            body: JSON.stringify({
              id: grant.id,
              size: ciphertext.size,
              expiresAt: grant.expiresAt,
              confirmToken: grant.confirmToken,
            }),
          })
          if (!confRes.ok) throw await refusalOf(confRes, refused(confRes.status))
          onProgress?.(100)
          return (await confRes.json()) as FileRef
        }
      } else if ([401, 403, 413, 429, 507].includes(preRes.status)) {
        throw await refusalOf(preRes, refused(preRes.status))
      }
    } catch (error) {
      if ((error as Refusal | null)?.status) throw error
      // Fallback to direct POST if presign probe fails on an older server or CORS-restricted custom S3.
    }
  }
  return await sendFile(`${endpointBase}?encrypted=1`, ticket, ciphertext, 'application/octet-stream', refused, onProgress)
}

async function putDirectBlob(
  putUrl: string,
  headers: Record<string, string>,
  blob: Blob,
  onProgress?: (percent: number) => void,
): Promise<void> {
  const contentType = headers['content-type'] || 'application/octet-stream'
  if (onProgress && typeof XMLHttpRequest === 'function') {
    await new Promise<void>((resolve, reject) => {
      const xhr = new XMLHttpRequest()
      xhr.open('PUT', putUrl, true)
      xhr.timeout = UPLOAD_TIMEOUT_MS
      xhr.setRequestHeader('content-type', contentType)
      xhr.upload.onprogress = (ev) => {
        if (ev.lengthComputable && ev.total > 0) onProgress(Math.min(98, Math.round((ev.loaded / ev.total) * 98)))
      }
      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) resolve()
        else reject(Object.assign(new Error(`direct upload failed (${xhr.status})`), { status: xhr.status }))
      }
      xhr.onerror = () => reject(new Error('network error'))
      xhr.ontimeout = () => reject(new Error('upload timed out'))
      xhr.onabort = () => reject(new Error('upload aborted'))
      xhr.send(blob)
    })
    return
  }
  const res = await fetch(putUrl, { method: 'PUT', headers: { 'content-type': contentType }, body: blob })
  if (!res.ok) throw Object.assign(new Error(`direct upload failed (${res.status})`), { status: res.status })
}

async function sendOnce(url: string, ticket: string, file: Blob, contentType: string, refused: (status: number) => string, onProgress?: (percent: number) => void): Promise<FileRef> {
  if (onProgress && typeof XMLHttpRequest === 'function') {
    return await new Promise<FileRef>((resolve, reject) => {
      const xhr = new XMLHttpRequest()
      xhr.open('POST', url, true)
      xhr.timeout = UPLOAD_TIMEOUT_MS
      xhr.setRequestHeader('authorization', `Bearer ${ticket}`)
      xhr.setRequestHeader('content-type', contentType)
      xhr.upload.onprogress = (ev) => {
        if (ev.lengthComputable && ev.total > 0) onProgress(Math.min(99, Math.round((ev.loaded / ev.total) * 100)))
      }
      xhr.onload = () => {
        let data: Record<string, unknown> = {}
        try { data = JSON.parse(xhr.responseText || '{}') as Record<string, unknown> } catch { /* ignore */ }
        if (xhr.status >= 200 && xhr.status < 300) { onProgress(100); resolve(data as unknown as FileRef) }
        else reject(refusal(xhr.status, data, refused(xhr.status)))
      }
      xhr.onerror = () => reject(new Error('network error'))
      xhr.ontimeout = () => reject(new Error('upload timed out'))
      xhr.onabort = () => reject(new Error('upload aborted'))
      xhr.send(file)
    })
  }
  const response = await fetch(url, { method: 'POST', body: file, headers: { authorization: `Bearer ${ticket}`, 'content-type': contentType } })
  if (!response.ok) throw await refusalOf(response, refused(response.status))
  return (await response.json()) as FileRef
}
