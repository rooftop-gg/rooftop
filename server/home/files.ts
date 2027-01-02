import { createHmac } from 'node:crypto'
import { join } from 'node:path'
import { stripImageMetadata } from '../../shared/image-meta'
import {
  cleanFileName, fileExt, isImageType, isSpoilerFileName, isVideoType,
  maxUploadBytesFor, UPLOAD_INFLIGHT_MAX, UPLOAD_MAX, type FileRef,
} from '../../shared/protocol'
import { SOUND_BYTES, SOUND_SECONDS, SOUNDS_MAX, wavSeconds } from '../../shared/soundbox'
import { acquireUploadSlot, mediaExtension } from '../files/blob'
import { handleDirectUpload, handleLocalUploadPart } from '../files/direct-upload'
import { extractVideoPoster } from '../files/poster'
import { probeVideoDimensions } from '../files/range'
import { scanUpload } from '../files/scan'
import { StorageCapGuard, UploadQuotaTracker, storageCapBytesFromEnv } from '../files/upload-quota'
import { originOf, trustedRecordedClientIp } from '../place/request'
import { serverError } from '../services/zenhook'
import type { Home } from './types'

/** The files posted in private: taken in, checked, kept, and served. */
export const openFiles = (home: Home) => {
  const { blob, filesDir, db, homeFileSalt, uploads } = home
  const { pictureType, fileType } = home.given
  const serverUploadMax = (): number => home.given.getUploadMaxBytes?.() ?? UPLOAD_MAX
  const quota = new UploadQuotaTracker({
    getMaxFileBytes: serverUploadMax,
    readUsed30d: (author, sinceMs) => {
      const row = db.query('SELECT COALESCE(SUM(size), 0) AS total FROM files WHERE author = ? AND at >= ?').get(author, sinceMs) as { total: number } | null
      return row?.total ?? 0
    },
  })
  const storageCap = new StorageCapGuard({
    limitBytes: storageCapBytesFromEnv('ROOFTOP_HOME_STORAGE_CAP_BYTES') || storageCapBytesFromEnv('ROOFTOP_STORAGE_CAP_BYTES'),
    readTotalBytes: () => {
      const row = db.query('SELECT COALESCE(SUM(size), 0) AS total FROM files').get() as { total: number } | null
      return row?.total ?? 0
    },
    onWarn: (used, limit) => serverError('storage_cap', `home storage reached ${Math.round((used / limit) * 100)}% (${used}/${limit} bytes)`),
  })

  type RawFile = { id: string; type: string; width: number; height: number; name: string | null; size: number; poster: string | null; encrypted: number }
  const fileRow = (id: string): FileRef | null => {
    const found = db.query('SELECT id, type, width, height, name, size, poster, encrypted FROM files WHERE id = ?').get(id) as RawFile | null
    if (!found) return null
    if (found.encrypted) {
      return { id: found.id, type: 'application/octet-stream', width: 0, height: 0, ...(found.size ? { size: found.size } : {}), encrypted: true }
    }
    const spoiler = isSpoilerFileName(found.name ?? undefined)
    if (isImageType(found.type) || (found.type === 'audio/wav' && !found.name)) return { id: found.id, type: found.type, width: found.width, height: found.height, ...(found.size && isImageType(found.type) ? { size: found.size } : {}), ...(spoiler ? { spoiler: true } : {}) }
    return { id: found.id, type: found.type, width: isVideoType(found.type) ? found.width : 0, height: isVideoType(found.type) ? found.height : 0, ...(found.name ? { name: found.name } : {}), ...(found.size ? { size: found.size } : {}), ...(isVideoType(found.type) && found.poster ? { poster: found.poster } : {}), ...(spoiler ? { spoiler: true } : {}) }
  }
  // Identical uploads share a file row. Remember recent duplicate uploads for a later
  // profile save without changing ownership or trusting an arbitrary attachment ID.
  const duplicates = new Set<string>()
  const duplicateKey = (account: string, id: string) => `${account}\0${id}`
  const canWearBanner = (account: string, id: string): boolean =>
    isPicture(id) && (duplicates.has(duplicateKey(account, id)) || !!db.query('SELECT 1 FROM files WHERE id = ? AND author = ?').get(id, account))
  const isPicture = (id: string): boolean => /^[a-f0-9]{32}$/.test(id) && !!fileRow(id)?.type.startsWith('image/')
  const isAttachment = (id: string): boolean => {
    if (!/^[a-f0-9]{32}$/.test(id)) return false
    const found = fileRow(id)
    return !!found && !found.encrypted && !(found.type === 'audio/wav' && !found.name)
  }
  const isEncryptedAttachment = (id: string): boolean => {
    if (!/^[a-f0-9]{32}$/.test(id)) return false
    const found = fileRow(id)
    return !!found && found.encrypted === true
  }

  /** A file for a conversation: posted over HTTP by a connection (or authenticated agent), served to whoever has its address. */
  async function upload(request: Request, url: URL, opts?: { member?: string; allowDirect?: boolean }): Promise<Response> {
    const headers = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'authorization, content-type',
      'Access-Control-Allow-Methods': 'POST, PUT, OPTIONS',
      'Access-Control-Expose-Headers': 'ETag',
      'Access-Control-Max-Age': '86400',
    }
    const answer = (status: number, body: unknown): Response => Response.json(body, { status, headers })
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers })
    if (request.method === 'PUT' && url.searchParams.get('upload_part') === '1') {
      const partRes = await handleLocalUploadPart(request, url, {
        namespace: 'home',
        secret: homeFileSalt,
        corsHeaders: headers,
      })
      if (partRes) return partRes
    }
    if (request.method !== 'POST') return answer(405, { error: 'POST a file' })
    const member = opts?.member ?? uploads.get((request.headers.get('authorization') ?? '').replace(/^Bearer /, ''))
    if (!member) {
      console.warn('[rooftop] refused upload (home, 401: not connected)')
      return answer(401, { error: 'not connected' })
    }
    const agentMode = Boolean(opts?.member)
    const clientIp = trustedRecordedClientIp(request)
    const serverMaxBytes = serverUploadMax()
    const isDirectOp = opts?.allowDirect !== false && !agentMode && (url.searchParams.get('presign') === '1'
      || url.searchParams.get('presign_part') === '1'
      || url.searchParams.get('abort') === '1'
      || url.searchParams.get('confirm') === '1')
    if (!url.searchParams.has('sound') && isDirectOp) {
      const directRes = await handleDirectUpload(request, url, {
        blob,
        namespace: 'home',
        localPathOf: (id) => join(filesDir, id),
        secret: homeFileSalt,
        member,
        quota,
        storageCap,
        serverMaxBytes,
        publicEndpointUrl: `${originOf(request)}${url.pathname}`,
        ...(clientIp ? { clientIp } : {}),
        commitFile: (ref, bytesLen, author) => {
          if (ref.encrypted) {
            db.query('INSERT OR IGNORE INTO files (id, type, width, height, name, size, poster, author, at, encrypted) VALUES (?, ?, 0, 0, NULL, ?, NULL, ?, ?, 1)').run(ref.id, ref.type, bytesLen, author, Date.now())
          } else {
            db.query('INSERT OR IGNORE INTO files (id, type, width, height, name, size, poster, author, at, encrypted) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0)').run(ref.id, ref.type, ref.width ?? 0, ref.height ?? 0, ref.name ?? null, bytesLen, ref.poster ?? null, author, Date.now())
          }
        },
        answer,
      })
      if (directRes) return directRes
    }
    // Atomic reservation BEFORE reading body prevents concurrent-upload quota races.
    const now = Date.now()
    const encryptedPost = !agentMode && !url.searchParams.has('sound') && url.searchParams.get('encrypted') === '1'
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
      // A sound of the soundbox: a WAV the app made, five seconds at most.
      const sound = !agentMode && url.searchParams.has('sound')
      const encryptedBlob = !agentMode && !sound && url.searchParams.get('encrypted') === '1'
      if (encryptedBlob) {
        // Opaque AES-256-GCM ciphertext uploaded for E2EE DMs/groups (min 16-byte tag + 1 byte).
        if (bytes.length < 17) return answer(400, { error: 'invalid encrypted payload' })
        const id = createHmac('sha256', homeFileSalt).update('e2ee-v1:').update(bytes).digest('hex').slice(0, 32)
        const ref: FileRef = { id, type: 'application/octet-stream', width: 0, height: 0, size: bytes.length, encrypted: true }
        if (!fileRow(id)) {
          try {
            await blob.put('home', ref, bytes, join(filesDir, ref.id))
          } catch (error) {
            const detail = error instanceof Error ? error.message : String(error)
            console.error(`[rooftop] encrypted object upload failed (home): ${detail}`)
            serverError('storage', detail)
            return answer(502, { error: 'upload failed' })
          }
          db.query('INSERT OR IGNORE INTO files (id, type, width, height, name, size, poster, author, at, encrypted) VALUES (?, ?, 0, 0, NULL, ?, NULL, ?, ?, 1)').run(ref.id, ref.type, bytes.length, member, now)
        }
        lease.commit(bytes.length)
        return answer(200, fileRow(ref.id) ?? ref)
      }
      if (sound && home.say.soundsOf(member).length >= SOUNDS_MAX) {
        return answer(409, { error: 'sound limit reached', code: 'sound_limit', max: SOUNDS_MAX })
      }
      const seconds = sound ? wavSeconds(bytes) : null
      if (sound && (seconds === null || seconds > SOUND_SECONDS + 0.25 || bytes.length > SOUND_BYTES)) return answer(415, { error: 'not a sound' })
      const rawName = sound ? '' : cleanFileName(url.searchParams.get('name'))
      const type = sound ? 'audio/wav' : (fileType ?? pictureType)(bytes, rawName)
      if (!type) {
        const headHex = Buffer.from(bytes.subarray(0, 12)).toString('hex')
        console.warn(`[rooftop] refused upload (home, 415, ext=${fileExt(rawName) || 'none'}, size=${bytes.length}, head=${headHex})`)
        return answer(415, { error: 'unsupported file type', code: 'file_type_unsupported' })
      }
      const scan = await scanUpload(bytes, type)
      if (!scan.ok) {
        if (scan.code === 'unavailable') {
          console.error(`[rooftop] antivirus unavailable (home): ${scan.detail}`)
          return answer(503, { error: 'antivirus unavailable', code: 'scan_unavailable' })
        }
        console.warn(`[rooftop] blocked upload (home, ${scan.code}): ${scan.detail}`)
        return answer(422, { error: 'file blocked by security scan', code: scan.code })
      }
      const picture = isImageType(type)
      const video = isVideoType(type)
      const storedBytes = picture ? stripImageMetadata(bytes, type) : bytes
      const size = (name: string): number => Math.max(0, Math.min(20_000, Math.round(Number(url.searchParams.get(name)) || 0)))
      const fallbackExt = mediaExtension(type).slice(1)
      const name = sound ? undefined : picture ? (isSpoilerFileName(rawName) ? rawName : undefined) : (rawName || `file.${fallbackExt}`)
      const id = createHmac('sha256', homeFileSalt).update(storedBytes).digest('hex').slice(0, 32)
      const existing = fileRow(id)
      const probedVid = video ? probeVideoDimensions(storedBytes, type) : null
      let posterId = video ? existing?.poster : undefined
      if (video && !posterId) {
        const poster = await extractVideoPoster(storedBytes, type)
        if (poster) {
          const candidateId = createHmac('sha256', homeFileSalt).update(poster.bytes).digest('hex').slice(0, 32)
          const posterRef: FileRef = { id: candidateId, type: poster.type, width: poster.width, height: poster.height }
          if (!fileRow(candidateId)) {
            try {
              await blob.put('home', posterRef, poster.bytes, join(filesDir, candidateId))
              db.query('INSERT OR IGNORE INTO files (id, type, width, height, name, size, poster, author, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(candidateId, posterRef.type, posterRef.width, posterRef.height, null, poster.bytes.length, null, member, Date.now())
              posterId = candidateId
            } catch (error) {
              const detail = error instanceof Error ? error.message : String(error)
              console.warn(`[rooftop] video poster upload skipped (home): ${detail}`)
            }
          } else {
            posterId = candidateId
          }
        }
      }
      const ref: FileRef = (sound || picture)
        ? { id, type, width: size('w'), height: size('h') }
        : { id, type, width: video ? (probedVid?.width ?? size('w')) : 0, height: video ? (probedVid?.height ?? size('h')) : 0, ...(name ? { name } : {}), size: storedBytes.length, ...(posterId ? { poster: posterId } : {}) }
      if (!existing) {
        try {
          await blob.put('home', ref, storedBytes, join(filesDir, ref.id), { allowInlineWav: true })
        } catch (error) {
          const detail = error instanceof Error ? error.message : String(error)
          console.error(`[rooftop] object upload failed (home): ${detail}`)
          serverError('storage', detail)
          return answer(502, { error: 'upload failed' })
        }
        // The same bytes may have come in meanwhile: one file, whoever was first.
        db.query('INSERT OR IGNORE INTO files (id, type, width, height, name, size, poster, author, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(ref.id, ref.type, ref.width, ref.height, name ?? null, storedBytes.length, posterId ?? null, member, Date.now())
      }
      if (name && type !== 'audio/wav') {
        db.query('UPDATE files SET name = ? WHERE id = ? AND name IS NULL').run(name, ref.id)
      }
      if (video && posterId) {
        db.query('UPDATE files SET poster = ? WHERE id = ? AND poster IS NULL').run(posterId, ref.id)
      }
      if (video && ref.width > 0 && ref.height > 0) {
        db.query('UPDATE files SET width = ?, height = ? WHERE id = ? AND (width = 0 OR height = 0)').run(ref.width, ref.height, ref.id)
      }
      if (picture && !db.query('SELECT 1 FROM files WHERE id = ? AND author = ?').get(ref.id, member)) {
        const key = duplicateKey(member, ref.id)
        duplicates.delete(key)
        if (duplicates.size >= 4096) duplicates.delete(duplicates.keys().next().value!)
        duplicates.add(key)
      }
      lease.commit(storedBytes.length)
      return answer(200, fileRow(ref.id) ?? ref)
    } finally {
      lease.release()
      releaseSlot()
    }
  }

  return { fileRow, canWearBanner, isPicture, isAttachment, isEncryptedAttachment, upload }
}

/** And what the rest of the server asks of it. */
export const filesOf = (home: Home) => {
  const { blob, filesDir, db } = home

  return {
    upload: home.files.upload,
    file(id: string, request?: Request): Promise<Response> | Response {
      const found = /^[a-f0-9]{32}$/.test(id) ? home.files.fileRow(id) : null
      if (!found) return new Response('Not found', { status: 404 })
      const req = request ?? new Request(`http://localhost/home/files/${found.id}`)
      return blob.serve(req, 'home', found, join(filesDir, found.id), { allowInlineWav: true })
    },
    /** Serve a file stored in home only when it is an active or saved profile avatar (never leaks private DM files). */
    avatarFile(id: string, request?: Request): Promise<Response> | Response | null {
      const found = /^[a-f0-9]{32}$/.test(id) ? home.files.fileRow(id) : null
      if (!found || !isImageType(found.type)) return null
      if (!db.query('SELECT 1 FROM people WHERE avatar = ? UNION ALL SELECT 1 FROM profiles WHERE avatar = ? LIMIT 1').get(id, id)) return null
      const req = request ?? new Request(`http://localhost/home/files/${found.id}`)
      return blob.serve(req, 'home', found, join(filesDir, found.id))
    },
    /** Whether a file id is a known profile avatar in home (safe to stamp onto room messages). */
    hasAvatar(id: string): boolean {
      return /^[a-f0-9]{32}$/.test(id) && !!db.query('SELECT 1 FROM people WHERE avatar = ? UNION ALL SELECT 1 FROM profiles WHERE avatar = ? LIMIT 1').get(id, id)
    },
    /** Read active avatar or banner bytes directly (local disk or R2) so /api/admin/avatar/:id serves 200 OK same-origin without CSP-blocked 302 redirects. */
    async avatarBytes(id: string): Promise<{ bytes: Uint8Array; type: string } | null> {
      const found = /^[a-f0-9]{32}$/.test(id) ? home.files.fileRow(id) : null
      if (!found || !isImageType(found.type)) return null
      if (!db.query('SELECT 1 FROM people WHERE avatar = ? OR profile_banner = ? UNION ALL SELECT 1 FROM profiles WHERE avatar = ? LIMIT 1').get(id, id, id)) return null
      const bytes = await blob.readBytes('home', found, join(filesDir, found.id))
      return bytes ? { bytes, type: found.type } : null
    },
  }
}
