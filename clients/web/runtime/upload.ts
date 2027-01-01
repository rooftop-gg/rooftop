/** Sending a file to a server, followed as it goes when someone looks at its progress. */
import { UPLOAD_MULTIPART_THRESHOLD, type FileRef } from '../../../shared/protocol'

const UPLOAD_TIMEOUT_MS = 180_000
const UPLOAD_LARGE_TIMEOUT_MAX_MS = 900_000
const PART_TIMEOUT_MS = 180_000
const MULTIPART_CONCURRENCY = 3
const MULTIPART_RETRIES = 3

const uploadTimeoutMs = (bytes: number): number =>
  bytes <= 25 * 1024 * 1024
    ? UPLOAD_TIMEOUT_MS
    : Math.min(UPLOAD_LARGE_TIMEOUT_MAX_MS, Math.max(UPLOAD_TIMEOUT_MS, Math.ceil(bytes / (1024 * 1024)) * 10_000))

/** The address that takes a file: its name, and its size on screen when it has one. */
export function fileUrl(address: string, name: string | undefined, width?: number, height?: number): string {
  const params = new URLSearchParams()
  if (name) params.set('name', name)
  if (width && height) { params.set('w', String(Math.round(width))); params.set('h', String(Math.round(height))) }
  return params.size ? `${address}?${params.toString()}` : address
}

/** A refusal, as the server gave it: its status, its code, and optional max byte limit. */
export type Refusal = Error & { status?: number; code?: string; max?: number; trusted?: boolean }
export async function refusalOf(response: Response, words: string): Promise<Refusal> {
  const said = await response.json().catch(() => ({})) as { error?: string; code?: string; max?: number; trusted?: boolean }
  return refusal(response.status, said, words)
}
const refusal = (
  status: number,
  said: { error?: unknown; code?: unknown; max?: unknown; trusted?: unknown },
  words: string,
): Refusal => Object.assign(
  new Error(typeof said.error === 'string' ? said.error : words),
  {
    status,
    ...(typeof said.code === 'string' ? { code: said.code } : {}),
    ...(typeof said.max === 'number' && Number.isFinite(said.max) ? { max: said.max } : {}),
    ...(typeof said.trusted === 'boolean' ? { trusted: said.trusted } : {}),
  },
)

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

interface PresignPartSpec {
  partNumber: number
  size: number
  putUrl: string
  headers?: Record<string, string>
}

interface PresignGrant {
  direct?: boolean
  multipart?: boolean
  id?: string
  uploadId?: string
  contentType?: string
  putUrl?: string
  headers?: Record<string, string>
  partSize?: number
  partCount?: number
  parts?: PresignPartSpec[]
  expiresAt?: number
  confirmToken?: string
}

/**
 * Posts the file, again when the server could not check it. For large non-image public files
 * (>= 256 KB: videos, audio, archives, docs), negotiates a direct-to-object-storage presigned PUT
 * (or resumable multipart upload >= 16 MiB, up to 1100 MiB) so heavy media uploads hit the nearest
 * edge PoP instead of crossing to the origin VPS, falling back cleanly to POST on self-hosted servers.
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
    let enteredMultipart = false
    try {
      const parsed = new URL(url, 'http://local')
      if (!parsed.searchParams.has('sound') && parsed.searchParams.get('encrypted') !== '1') {
        const endpointBase = url.split('?')[0]!
        const name = parsed.searchParams.get('name') ?? (file instanceof File ? file.name : '')
        const width = Number(parsed.searchParams.get('w') ?? 0) || 0
        const height = Number(parsed.searchParams.get('h') ?? 0) || 0
        const wantsMultipart = file.size >= UPLOAD_MULTIPART_THRESHOLD
        const preRes = await fetch(`${endpointBase}?presign=1`, {
          method: 'POST',
          headers: { authorization: `Bearer ${ticket}`, 'content-type': 'application/json' },
          body: JSON.stringify({
            size: file.size,
            name,
            contentType: cleanType || 'application/octet-stream',
            width,
            height,
            ...(wantsMultipart ? { multipart: true } : {}),
          }),
        })
        if (preRes.ok) {
          const grant = await preRes.json() as PresignGrant
          if (grant.direct && grant.multipart && grant.uploadId && grant.id && grant.confirmToken && grant.parts?.length && grant.partSize) {
            enteredMultipart = true
            const completed = await putMultipartBlob({
              endpointBase,
              encrypted: false,
              ticket,
              file,
              grant,
              name,
              width,
              height,
              onProgress,
            })
            const confRes = await fetch(`${endpointBase}?confirm=1`, {
              method: 'POST',
              headers: { authorization: `Bearer ${ticket}`, 'content-type': 'application/json' },
              body: JSON.stringify({
                id: grant.id,
                uploadId: grant.uploadId,
                size: file.size,
                contentType: grant.contentType ?? cleanType,
                name,
                width,
                height,
                expiresAt: grant.expiresAt,
                confirmToken: grant.confirmToken,
                parts: completed,
              }),
            })
            if (!confRes.ok) {
              void abortMultipart({ endpointBase, encrypted: false, ticket, fileSize: file.size, grant, name, width, height })
              throw await refusalOf(confRes, refused(confRes.status))
            }
            onProgress?.(100)
            return (await confRes.json()) as FileRef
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
      if (enteredMultipart || (error as Refusal | null)?.status) throw error
      // Fall back to standard POST on older servers or CORS-restricted custom S3 buckets.
    }
  }
  return await sendOnce(url, ticket, file, contentType, refused, onProgress)
})

const DIRECT_ENCRYPTED_THRESHOLD_BYTES = 64 * 1024

/**
 * Uploads an encrypted ciphertext blob. For payloads >= 64 KB (clips, videos, large files),
 * negotiates a direct-to-R2 presigned PUT (or resumable multipart >= 16 MiB) so bytes never
 * traverse the VPS, falling back cleanly to standard POST on self-hosted servers without R2.
 */
export async function sendEncryptedFile(
  endpointBase: string,
  ticket: string,
  ciphertext: Blob,
  refused: (status: number) => string,
  onProgress?: (percent: number) => void,
): Promise<FileRef> {
  if (ciphertext.size >= DIRECT_ENCRYPTED_THRESHOLD_BYTES) {
    let enteredMultipart = false
    try {
      const wantsMultipart = ciphertext.size >= UPLOAD_MULTIPART_THRESHOLD
      const preRes = await fetch(`${endpointBase}?encrypted=1&presign=1`, {
        method: 'POST',
        headers: { authorization: `Bearer ${ticket}`, 'content-type': 'application/json' },
        body: JSON.stringify({ size: ciphertext.size, ...(wantsMultipart ? { multipart: true } : {}) }),
      })
      if (preRes.ok) {
        const grant = await preRes.json() as PresignGrant
        if (grant.direct && grant.multipart && grant.uploadId && grant.id && grant.confirmToken && grant.parts?.length && grant.partSize) {
          enteredMultipart = true
          const completed = await putMultipartBlob({
            endpointBase,
            encrypted: true,
            ticket,
            file: ciphertext,
            grant,
            name: '',
            width: 0,
            height: 0,
            onProgress,
          })
          const confRes = await fetch(`${endpointBase}?encrypted=1&confirm=1`, {
            method: 'POST',
            headers: { authorization: `Bearer ${ticket}`, 'content-type': 'application/json' },
            body: JSON.stringify({
              id: grant.id,
              uploadId: grant.uploadId,
              size: ciphertext.size,
              expiresAt: grant.expiresAt,
              confirmToken: grant.confirmToken,
              parts: completed,
            }),
          })
          if (!confRes.ok) {
            void abortMultipart({ endpointBase, encrypted: true, ticket, fileSize: ciphertext.size, grant, name: '', width: 0, height: 0 })
            throw await refusalOf(confRes, refused(confRes.status))
          }
          onProgress?.(100)
          return (await confRes.json()) as FileRef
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
      if (enteredMultipart || (error as Refusal | null)?.status) throw error
      // Fallback to direct POST if presign probe fails on an older server or CORS-restricted custom S3.
    }
  }
  return await sendFile(`${endpointBase}?encrypted=1`, ticket, ciphertext, 'application/octet-stream', refused, onProgress)
}

async function abortMultipart(opts: {
  endpointBase: string
  encrypted: boolean
  ticket: string
  fileSize: number
  grant: PresignGrant
  name: string
  width: number
  height: number
}): Promise<void> {
  const { endpointBase, encrypted, ticket, fileSize, grant, name, width, height } = opts
  const q = encrypted ? '?encrypted=1&abort=1' : '?abort=1'
  await fetch(`${endpointBase}${q}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${ticket}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      id: grant.id,
      uploadId: grant.uploadId,
      size: fileSize,
      ...(encrypted ? {} : { contentType: grant.contentType, name, width, height }),
      expiresAt: grant.expiresAt,
      confirmToken: grant.confirmToken,
    }),
  }).catch(() => undefined)
}

async function putMultipartBlob(opts: {
  endpointBase: string
  encrypted: boolean
  ticket: string
  file: Blob
  grant: PresignGrant
  name: string
  width: number
  height: number
  onProgress?: (percent: number) => void
}): Promise<Array<{ partNumber: number; etag: string }>> {
  const { endpointBase, encrypted, ticket, file, grant, name, width, height, onProgress } = opts
  const partSize = grant.partSize!
  const parts = [...(grant.parts ?? [])]
  const loadedByPart = new Map<number, number>()
  const totalBytes = Math.max(1, file.size)
  const activeXhrs = new Set<XMLHttpRequest>()
  const abortActiveXhrs = (): void => {
    for (const xhr of activeXhrs) {
      try { xhr.abort() } catch { /* ignore */ }
    }
    activeXhrs.clear()
  }
  const report = (): void => {
    if (!onProgress) return
    let sum = 0
    for (const v of loadedByPart.values()) sum += v
    onProgress(Math.min(98, Math.round((sum / totalBytes) * 98)))
  }

  const completed: Array<{ partNumber: number; etag: string }> = []
  let cursor = 0
  let failed: unknown = null

  const renewPartUrl = async (partNumber: number): Promise<string> => {
    const q = encrypted ? '?encrypted=1&presign_part=1' : '?presign_part=1'
    const res = await fetch(`${endpointBase}${q}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${ticket}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        id: grant.id,
        uploadId: grant.uploadId,
        size: file.size,
        ...(encrypted ? {} : { contentType: grant.contentType, name, width, height }),
        expiresAt: grant.expiresAt,
        confirmToken: grant.confirmToken,
        partNumber,
      }),
    })
    if (!res.ok) throw Object.assign(new Error(`part presign failed (${res.status})`), { status: res.status })
    const data = await res.json() as { putUrl?: string }
    if (!data.putUrl) throw new Error('missing renewed part url')
    return data.putUrl
  }

  const uploadOne = async (spec: PresignPartSpec): Promise<void> => {
    const start = (spec.partNumber - 1) * partSize
    const end = Math.min(file.size, start + spec.size)
    const slice = file.slice(start, end)
    let putUrl = spec.putUrl
    for (let attempt = 0; attempt < MULTIPART_RETRIES; attempt += 1) {
      if (failed) return
      try {
        const etag = await putPartSlice(putUrl, slice, (loaded) => {
          loadedByPart.set(spec.partNumber, loaded)
          report()
        }, activeXhrs)
        loadedByPart.set(spec.partNumber, slice.size)
        report()
        completed.push({ partNumber: spec.partNumber, etag })
        return
      } catch (err) {
        loadedByPart.set(spec.partNumber, 0)
        if (failed) return
        if (attempt + 1 >= MULTIPART_RETRIES) throw err
        const status = (err as { status?: number } | null)?.status
        if (status === 403 || status === 400) {
          putUrl = await renewPartUrl(spec.partNumber)
        } else {
          await new Promise((r) => setTimeout(r, 600 * (attempt + 1)))
        }
      }
    }
  }

  const worker = async (): Promise<void> => {
    while (!failed) {
      const idx = cursor
      cursor += 1
      if (idx >= parts.length) return
      try {
        await uploadOne(parts[idx]!)
      } catch (err) {
        if (!failed) {
          failed = err
          abortActiveXhrs()
        }
        return
      }
    }
  }

  try {
    await Promise.all(Array.from({ length: Math.min(MULTIPART_CONCURRENCY, parts.length) }, () => worker()))
    if (failed) throw failed
    completed.sort((a, b) => a.partNumber - b.partNumber)
    return completed
  } catch (err) {
    abortActiveXhrs()
    // Best-effort abort so server immediately releases quota & deletes R2 staging parts.
    void abortMultipart({ endpointBase, encrypted, ticket, fileSize: file.size, grant, name, width, height })
    throw err
  }
}

async function putPartSlice(
  putUrl: string,
  slice: Blob,
  onLoaded: (loaded: number) => void,
  activeXhrs: Set<XMLHttpRequest>,
): Promise<string> {
  if (typeof XMLHttpRequest === 'function') {
    return await new Promise<string>((resolve, reject) => {
      const xhr = new XMLHttpRequest()
      activeXhrs.add(xhr)
      const done = (): void => { activeXhrs.delete(xhr) }
      xhr.open('PUT', putUrl, true)
      xhr.timeout = PART_TIMEOUT_MS
      xhr.upload.onprogress = (ev) => {
        if (ev.lengthComputable) onLoaded(ev.loaded)
      }
      xhr.onload = () => {
        done()
        if (xhr.status >= 200 && xhr.status < 300) {
          const etag = xhr.getResponseHeader('etag')?.trim() || ''
          if (!etag) reject(new Error('missing part etag'))
          else resolve(etag)
        } else {
          reject(Object.assign(new Error(`part upload failed (${xhr.status})`), { status: xhr.status }))
        }
      }
      xhr.onerror = () => { done(); reject(new Error('network error')) }
      xhr.ontimeout = () => { done(); reject(new Error('part upload timed out')) }
      xhr.onabort = () => { done(); reject(new Error('upload aborted')) }
      xhr.send(slice)
    })
  }
  const res = await fetch(putUrl, { method: 'PUT', body: slice })
  if (!res.ok) throw Object.assign(new Error(`part upload failed (${res.status})`), { status: res.status })
  const etag = res.headers.get('etag')?.trim() || ''
  if (!etag) throw new Error('missing part etag')
  onLoaded(slice.size)
  return etag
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
      xhr.timeout = uploadTimeoutMs(blob.size)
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
      xhr.timeout = uploadTimeoutMs(file.size)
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
