import { createHmac, randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { stripImageMetadata } from '../../shared/image-meta'
import {
  cleanFileName, fileExt, isImageType, isSpoilerFileName, isVideoType,
  maxUploadBytesFor, UPLOAD_INFLIGHT_MAX, UPLOAD_MAX, type FileRef,
} from '../../shared/protocol'
import { acquireUploadSlot, mediaExtension } from '../files/blob'
import { handleDirectUpload, handleLocalUploadPart } from '../files/direct-upload'
import { attachmentType } from '../files/kinds'
import { extractVideoPoster } from '../files/poster'
import { probeVideoDimensions } from '../files/range'
import { scanUpload } from '../files/scan'
import { StorageCapGuard, UploadQuotaTracker, storageCapBytesFromEnv } from '../files/upload-quota'
import { serverError } from '../services/zenhook'
import { originOf, trustedRecordedClientIp } from './request'
import type { Place } from './types'

/** The files posted here: taken in, checked, kept, and served. */
export const openFiles = (place: Place) => {
  const { given, store, filesDir, uploads } = place
  const serverUploadMax = (): number => given.getUploadMaxBytes?.() ?? UPLOAD_MAX

  const quota = new UploadQuotaTracker({
    getMaxFileBytes: serverUploadMax,
    readUsed30d: (author, sinceMs) => store.memberFileBytesSince(author, sinceMs),
  })
  const storageCap = new StorageCapGuard({
    limitBytes: storageCapBytesFromEnv('ROOFTOP_PLACE_STORAGE_CAP_BYTES') || storageCapBytesFromEnv('ROOFTOP_STORAGE_CAP_BYTES'),
    readTotalBytes: () => store.totalFileBytes(),
    onWarn: (used, limit) => serverError('storage_cap', `place ${given.blobNamespace} reached ${Math.round((used / limit) * 100)}% (${used}/${limit} bytes)`),
  })
  const ensureFileSalt = (): string => {
    let salt = store.setting('file_id_salt')
    if (!salt) {
      salt = randomBytes(32).toString('hex')
      store.setSetting('file_id_salt', salt)
    }
    return salt
  }
  /** A file posted by a connected member: kept under the digest of its bytes, so the same one is kept once. */
  const CORS = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'authorization, content-type',
    'Access-Control-Allow-Methods': 'POST, PUT, OPTIONS',
    'Access-Control-Expose-Headers': 'ETag',
    'Access-Control-Max-Age': '86400',
  }
  async function upload(request: Request, url: URL, opts?: { member?: string; allowDirect?: boolean }): Promise<Response> {
    const answer = (status: number, body: unknown): Response => Response.json(body, { status, headers: CORS })
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS })
    if (request.method === 'PUT' && url.searchParams.get('upload_part') === '1') {
      const partRes = await handleLocalUploadPart(request, url, {
        namespace: given.blobNamespace,
        secret: ensureFileSalt(),
        corsHeaders: CORS,
      })
      if (partRes) return partRes
    }
    if (request.method !== 'POST') return answer(405, { error: 'POST a file' })
    const member = opts?.member ?? uploads.get((request.headers.get('authorization') ?? '').replace(/^Bearer /, ''))
    if (!member) return answer(401, { error: 'not connected' })
    const agentMode = Boolean(opts?.member)
    const clientIp = trustedRecordedClientIp(request)
    const serverMaxBytes = serverUploadMax()
    const isDirectOp = opts?.allowDirect !== false && !agentMode && (url.searchParams.get('presign') === '1'
      || url.searchParams.get('presign_part') === '1'
      || url.searchParams.get('abort') === '1'
      || url.searchParams.get('confirm') === '1')
    if (isDirectOp) {
      const publicOrigin = (given.url?.replace(/\/$/, '') || originOf(request))
      const directRes = await handleDirectUpload(request, url, {
        blob: given.blob,
        namespace: given.blobNamespace,
        localPathOf: (id) => join(filesDir, id),
        secret: ensureFileSalt(),
        member,
        quota,
        storageCap,
        serverMaxBytes,
        publicEndpointUrl: `${publicOrigin}${url.pathname}`,
        ...(clientIp ? { clientIp } : {}),
        canEncrypt: () => store.channels().some((ch) => ch.kind === 'text' && ch.encrypted && place.rights.mayIn(member, ch.id)),
        commitFile: (ref, size, author) => store.addFile(ref, size, author),
        answer,
      })
      if (directRes) return directRes
    }
    // Atomic reservation BEFORE reading body prevents concurrent-upload quota races.
    const encryptedPost = !agentMode && url.searchParams.get('encrypted') === '1'
    const postMax = maxUploadBytesFor({ serverMaxBytes, encrypted: encryptedPost, direct: false })
    const declaredLen = Number(request.headers.get('content-length') ?? 0)
    if (declaredLen > postMax) return answer(413, { error: 'too large', code: 'file_too_large', max: postMax })
    const capCheck = storageCap.check(declaredLen > 0 ? declaredLen : 0)
    if (!capCheck.ok) return answer(507, { error: capCheck.error, code: 'storage_cap_reached' })
    const reserved = quota.reserve(member, declaredLen > 0 ? declaredLen : postMax, clientIp)
    if (!reserved.ok) return answer(429, { error: reserved.error })
    const lease = reserved.lease
    const releaseSlot = acquireUploadSlot(declaredLen > 0 ? declaredLen : postMax, UPLOAD_INFLIGHT_MAX)
    if (!releaseSlot) {
      lease.release()
      return answer(503, { error: 'server busy, retry shortly' })
    }
    try {
      const bytes = new Uint8Array(await request.arrayBuffer())
      if (!bytes.length) return answer(400, { error: 'empty file', code: 'file_empty' })
      if (bytes.length > postMax) return answer(413, { error: 'too large', code: 'file_too_large', max: postMax })
      const actualCheck = lease.checkActual(bytes.length)
      if (!actualCheck.ok) return answer(429, { error: actualCheck.error })
      if (!agentMode && url.searchParams.get('encrypted') === '1') {
        // Only allow opaque encrypted blob uploads when the member can access at least one encrypted channel here.
        const hasEncryptedAccess = store
          .channels()
          .some((ch) => ch.kind === 'text' && ch.encrypted && place.rights.mayIn(member, ch.id))
        if (!hasEncryptedAccess) return answer(403, { error: 'no encrypted channel access' })
        // Opaque client-side AES-256-GCM ciphertext blob: must carry at least 16-byte GCM tag + 1 byte.
        if (bytes.length < 17) return answer(400, { error: 'encrypted payload too short' })
        let fileSalt = store.setting('file_id_salt')
        if (!fileSalt) {
          fileSalt = randomBytes(32).toString('hex')
          store.setSetting('file_id_salt', fileSalt)
        }
        const id = createHmac('sha256', fileSalt).update('e2ee-v1:').update(bytes).digest('hex').slice(0, 32)
        const ref: FileRef = { id, type: 'application/octet-stream', width: 0, height: 0, size: bytes.length, encrypted: true }
        if (!store.file(id)) {
          try {
            await given.blob.put(given.blobNamespace, ref, bytes, join(filesDir, ref.id))
          } catch (error) {
            const detail = error instanceof Error ? error.message : String(error)
            console.error(`[rooftop] encrypted object upload failed (${given.blobNamespace}): ${detail}`)
            serverError('storage', detail)
            return answer(502, { error: 'upload failed' })
          }
          store.addFile(ref, bytes.length, member)
        }
        lease.commit(bytes.length)
        return answer(200, { id: ref.id, type: 'application/octet-stream', width: 0, height: 0, size: bytes.length, encrypted: true })
      }
      const rawName = cleanFileName(url.searchParams.get('name'))
      const type = attachmentType(bytes, rawName)
      if (!type) {
        const headHex = Buffer.from(bytes.subarray(0, 12)).toString('hex')
        console.warn(`[rooftop] refused upload (415, ext=${fileExt(rawName) || 'none'}, size=${bytes.length}, head=${headHex})`)
        return answer(415, { error: 'unsupported file type', code: 'file_type_unsupported' })
      }
      const scan = await scanUpload(bytes, type)
      if (!scan.ok) {
        if (scan.code === 'unavailable') {
          console.error(`[rooftop] antivirus unavailable: ${scan.detail}`)
          return answer(503, { error: 'antivirus unavailable', code: 'scan_unavailable' })
        }
        console.warn(`[rooftop] blocked upload (${scan.code}): ${scan.detail}`)
        return answer(422, { error: 'file blocked by security scan', code: scan.code })
      }
      const isPic = isImageType(type)
      const isVid = isVideoType(type)
      const storedBytes = isPic ? stripImageMetadata(bytes, type) : bytes
      const size = (name: string): number => Math.max(0, Math.min(20_000, Math.round(Number(url.searchParams.get(name)) || 0)))
      const fallbackExt = mediaExtension(type).slice(1)
      const name = isPic ? (isSpoilerFileName(rawName) ? rawName : undefined) : (rawName || `file.${fallbackExt}`)
      let fileSalt = store.setting('file_id_salt')
      if (!fileSalt) {
        fileSalt = randomBytes(32).toString('hex')
        store.setSetting('file_id_salt', fileSalt)
      }
      const id = createHmac('sha256', fileSalt).update(storedBytes).digest('hex').slice(0, 32)
      const existing = store.file(id)
      const probedVid = isVid ? probeVideoDimensions(storedBytes, type) : null
      let posterId = isVid ? existing?.poster : undefined
      if (isVid && !posterId) {
        const poster = await extractVideoPoster(storedBytes, type)
        if (poster) {
          const candidateId = createHmac('sha256', fileSalt).update(poster.bytes).digest('hex').slice(0, 32)
          const posterRef: FileRef = { id: candidateId, type: poster.type, width: poster.width, height: poster.height }
          if (!store.file(candidateId)) {
            try {
              await given.blob.put(given.blobNamespace, posterRef, poster.bytes, join(filesDir, candidateId))
              store.addFile(posterRef, poster.bytes.length, member)
              posterId = candidateId
            } catch (error) {
              const detail = error instanceof Error ? error.message : String(error)
              console.warn(`[rooftop] video poster upload skipped (${given.blobNamespace}): ${detail}`)
            }
          } else {
            posterId = candidateId
          }
        }
      }
      const ref: FileRef = isPic
        ? { id, type, width: size('w'), height: size('h'), ...(name ? { name } : {}) }
        : { id, type, width: isVid ? (probedVid?.width ?? size('w')) : 0, height: isVid ? (probedVid?.height ?? size('h')) : 0, ...(name ? { name } : {}), size: storedBytes.length, ...(posterId ? { poster: posterId } : {}) }
      if (!existing) {
        try {
          await given.blob.put(given.blobNamespace, ref, storedBytes, join(filesDir, ref.id))
        } catch (error) {
          const detail = error instanceof Error ? error.message : String(error)
          console.error(`[rooftop] object upload failed (${given.blobNamespace}): ${detail}`)
          serverError('storage', detail)
          return answer(502, { error: 'upload failed' })
        }
        store.addFile(ref, storedBytes.length, member)
      } else if (name || (isVid && ((ref.width > 0 && ref.height > 0) || !!posterId))) {
        store.addFile(ref, storedBytes.length, member)
      }
      lease.commit(storedBytes.length)
      const kept = store.file(ref.id)!
      return answer(200, isImageType(kept.type)
        ? { id: kept.id, type: kept.type, width: kept.width, height: kept.height }
        : { id: kept.id, type: kept.type, width: isVideoType(kept.type) ? kept.width : 0, height: isVideoType(kept.type) ? kept.height : 0, ...(kept.name ? { name: kept.name } : {}), size: kept.size, ...(isVideoType(kept.type) && kept.poster ? { poster: kept.poster } : {}) })
    } finally {
      lease.release()
      releaseSlot()
    }
  }
  /** Store a validated small server-fetched image (e.g. cached GitHub webhook avatar) deduplicated by content digest. */
  async function keepImage(bytes: Uint8Array, author: string, maxBytes = 256 * 1024): Promise<string | null> {
    if (!bytes.length || bytes.length > maxBytes) return null
    const type = attachmentType(bytes, '')
    if (!type || !isImageType(type)) return null
    const storedBytes = stripImageMetadata(bytes, type)
    const id = createHmac('sha256', ensureFileSalt()).update(storedBytes).digest('hex').slice(0, 32)
    if (!store.file(id)) {
      const ref: FileRef = { id, type, width: 0, height: 0 }
      try {
        await given.blob.put(given.blobNamespace, ref, storedBytes, join(filesDir, id))
      } catch {
        return null
      }
      store.addFile(ref, storedBytes.length, author)
    }
    return id
  }

  /** A kept file, to whoever has its address: served from object storage (CDN edge) or local disk with HTTP Range support. */
  function picture(id: string, request: Request): Promise<Response> | Response {
    const found = /^[a-f0-9]{32}$/.test(id) ? store.file(id) : null
    if (found) return given.blob.serve(request, given.blobNamespace, found, join(filesDir, found.id))
    const shared = given.accountAvatar?.serve(id, request)
    if (shared) return shared
    return new Response('Not found', { status: 404 })
  }

  return { upload, keepImage, picture }
}
