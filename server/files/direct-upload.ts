import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { stripImageMetadata } from '../../shared/image-meta'
import { cleanFileName, fileExt, isAudioType, isImageType, isVideoType, UPLOAD_MAX, type FileRef } from '../../shared/protocol'
import { mediaExtension, type BlobStore } from './blob'
import { attachmentType, pictureType } from './kinds'
import { extractVideoPoster } from './poster'
import { probeVideoDimensions } from './range'
import { scanUpload } from './scan'
import type { StorageCapGuard, UploadQuotaReservation, UploadQuotaTracker } from './upload-quota'

const PRESIGN_TTL_SEC = 120
const MAX_CLIENT_POSTER_BYTES = 64 * 1024
const STAGING_PREFIX = '_staging'
const CONSUMED_CONFIRM_MAX = 4096
const consumedConfirms = new Map<string, number>()

function stagingNamespaceOf(namespace: string): string {
  const clean = namespace.replace(/^\/+|\/+$/g, '') || 'root'
  return `${STAGING_PREFIX}/${clean}`
}

function claimConfirmOnce(confirmKey: string, expiresAt: number): boolean {
  const now = Date.now()
  if (consumedConfirms.size >= CONSUMED_CONFIRM_MAX) {
    for (const [k, exp] of consumedConfirms) {
      if (exp < now) consumedConfirms.delete(k)
    }
    if (consumedConfirms.size >= CONSUMED_CONFIRM_MAX) {
      const oldest = consumedConfirms.keys().next().value
      if (oldest) consumedConfirms.delete(oldest)
    }
  }
  if (consumedConfirms.has(confirmKey)) return false
  consumedConfirms.set(confirmKey, Math.max(now + 60_000, expiresAt))
  return true
}
const MAGIC_INSPECT_BYTES = 65_536
const MAX_PENDING_PRESIGNS = 2048

interface PendingPresign {
  id: string
  namespace: string
  stagingNamespace: string
  member: string
  fileStub: { id: string; type: string }
  localPath: string
  size: number
  expiresAt: number
  lease: UploadQuotaReservation
  blob: BlobStore
  confirming?: boolean
}

/** Tracks in-flight presigned PUT grants so quota, storage cap, and orphan cleanup stay enforced across presign -> confirm. */
const pendingPresigns = new Map<string, PendingPresign>()

interface PostConfirmCleanup {
  stagingNamespace: string
  fileStub: { id: string; type: string }
  localPath: string
  expiresAt: number
  blob: BlobStore
}

/** Tracks already-confirmed staging keys until presigned PUT expiry so late re-PUTs to a valid URL are swept. */
const postConfirmCleanups = new Map<string, PostConfirmCleanup>()

function pendingBytesFor(namespace: string): number {
  let total = 0
  for (const p of pendingPresigns.values()) {
    if (p.namespace === namespace) total += p.size
  }
  return total
}

export function sweepExpiredPresigns(now = Date.now()): void {
  for (const [key, entry] of pendingPresigns) {
    if (entry.confirming || entry.expiresAt + 15_000 > now) continue
    pendingPresigns.delete(key)
    entry.lease.release()
    void entry.blob.remove(entry.stagingNamespace, entry.fileStub, entry.localPath).catch(() => undefined)
  }
  for (const [key, entry] of postConfirmCleanups) {
    if (entry.expiresAt + 15_000 > now) continue
    postConfirmCleanups.delete(key)
    void entry.blob.remove(entry.stagingNamespace, entry.fileStub, entry.localPath).catch(() => undefined)
  }
}

const sweepTimer = setInterval(() => sweepExpiredPresigns(), 30_000)
if (typeof sweepTimer.unref === 'function') sweepTimer.unref()

const PUBLIC_DIRECT_EXT_MIME: Record<string, string> = {
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  mov: 'video/mp4',
  webm: 'video/webm',
  mkv: 'video/webm',
  ogv: 'video/ogg',
  m4a: 'audio/mp4',
  weba: 'audio/webm',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  opus: 'audio/ogg',
  mp3: 'audio/mpeg',
  flac: 'audio/flac',
  wav: 'audio/wav',
  aac: 'audio/aac',
  aif: 'audio/aiff',
  aiff: 'audio/aiff',
  pdf: 'application/pdf',
  zip: 'application/zip',
  gz: 'application/gzip',
  tgz: 'application/gzip',
  '7z': 'application/x-7z-compressed',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  glb: 'model/gltf-binary',
  gltf: 'model/gltf+json',
  obj: 'model/obj',
  fbx: 'application/vnd.autodesk.fbx',
  stl: 'model/stl',
  usdz: 'model/vnd.usdz+zip',
  ply: 'model/ply',
  '3mf': 'model/3mf',
  dae: 'model/vnd.collada+xml',
  blend: 'application/x-blender',
  txt: 'text/plain; charset=utf-8',
  md: 'text/markdown; charset=utf-8',
  csv: 'text/csv; charset=utf-8',
  json: 'application/json; charset=utf-8',
}

const PUBLIC_DIRECT_MIMES = new Set<string>(Object.values(PUBLIC_DIRECT_EXT_MIME))

/**
 * Resolve canonical safe MIME type for direct public presigned uploads.
 * Images stay on server-side POST so EXIF GPS metadata is always stripped before storage.
 */
export function resolvePublicDirectType(rawContentType: unknown, rawName: unknown): string | null {
  const cleanType = typeof rawContentType === 'string' ? rawContentType.split(';')[0]!.trim().toLowerCase() : ''
  const name = cleanFileName(typeof rawName === 'string' ? rawName : '')
  const ext = fileExt(name)
  if (cleanType.startsWith('image/') || ['png', 'jpg', 'jpeg', 'gif', 'webp', 'heic', 'heif', 'avif', 'svg', 'svgz'].includes(ext)) {
    return null
  }
  if (ext && PUBLIC_DIRECT_EXT_MIME[ext]) return PUBLIC_DIRECT_EXT_MIME[ext]!
  if (cleanType && PUBLIC_DIRECT_MIMES.has(cleanType)) return cleanType
  if (cleanType === 'video/quicktime') return 'video/mp4'
  if (cleanType === 'video/x-matroska') return 'video/webm'
  return null
}

function signConfirmToken(secret: string, parts: readonly (string | number)[]): string {
  return createHmac('sha256', secret)
    .update(`presign-v2:${parts.join(':')}`)
    .digest('hex')
}

function verifyConfirmToken(secret: string, parts: readonly (string | number)[], token: string): boolean {
  if (!/^[a-f0-9]{64}$/.test(token)) return false
  const expected = signConfirmToken(secret, parts)
  return timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(token, 'hex'))
}

export interface DirectUploadCtx {
  blob: BlobStore
  namespace: string
  localPathOf: (id: string) => string
  secret: string
  member: string
  quota: UploadQuotaTracker
  storageCap: StorageCapGuard
  commitFile: (ref: FileRef, bytes: number, member: string) => void
  answer: (status: number, body: unknown) => Response
  /** Optional guard invoked before allowing `?encrypted=1` uploads (e.g. room E2EE access check). */
  canEncrypt?: () => boolean
}

/**
 * Handles direct-to-object-storage presigned uploads (`?presign=1` -> `PUT` -> `?confirm=1`)
 * for BOTH encrypted blobs (`?encrypted=1`) and large public files/video clips.
 *
 * Security invariants (fail-closed):
 * - Self-hosted servers without S3/R2 return `{ direct: false }` and fall back to local POST.
 * - Images always return `{ direct: false }` so server-side EXIF stripping is never bypassed.
 * - On `confirm=1`, public objects are verified by HEAD size, real magic bytes (`attachmentType`),
 *   and security scan (`scanUpload`); any mismatch or threat deletes the object immediately.
 */
export async function handleDirectUpload(
  request: Request,
  url: URL,
  ctx: DirectUploadCtx,
): Promise<Response | null> {
  const isPresign = url.searchParams.get('presign') === '1'
  const isConfirm = url.searchParams.get('confirm') === '1'
  if (!isPresign && !isConfirm) return null

  const encrypted = url.searchParams.get('encrypted') === '1'
  if (encrypted && ctx.canEncrypt && !ctx.canEncrypt()) {
    return ctx.answer(403, { error: 'no encrypted channel access' })
  }

  let payload: Record<string, unknown>
  try {
    const raw = await request.text()
    // Confirm may include a small base64 JPEG video poster (<= 64 KB raw => ~90 KB base64).
    const maxPayload = isConfirm && !encrypted ? 110_000 : 4096
    if (raw.length > maxPayload) return ctx.answer(400, { error: 'payload too large' })
    payload = JSON.parse(raw) as Record<string, unknown>
  } catch {
    return ctx.answer(400, { error: 'invalid json' })
  }

  if (isPresign) {
    sweepExpiredPresigns()
    const size = Math.floor(Number(payload.size ?? 0))
    const minSize = encrypted ? 17 : 1
    if (!Number.isFinite(size) || size < minSize) {
      return ctx.answer(400, { error: encrypted ? 'encrypted payload too short' : 'empty file', ...(encrypted ? {} : { code: 'file_empty' }) })
    }
    if (size > UPLOAD_MAX) return ctx.answer(413, { error: 'too large', code: 'file_too_large', max: UPLOAD_MAX })
    if (pendingPresigns.size >= MAX_PENDING_PRESIGNS) {
      return ctx.answer(429, { error: 'Too many uploads in progress' })
    }

    const capCheck = ctx.storageCap.check(size + pendingBytesFor(ctx.namespace))
    if (!capCheck.ok) return ctx.answer(507, { error: capCheck.error, code: 'storage_cap_reached' })

    // Refuse unencrypted presigned direct uploads into an unsigned public bucket (`signedUrlsEnabled === false`),
    // where `_staging/` objects would be directly downloadable before server inspection and promotion.
    if (!ctx.blob.enabled || (!encrypted && ctx.blob.signedUrlsEnabled === false)) {
      const quotaCheck = ctx.quota.canReserve(ctx.member, size)
      if (!quotaCheck.ok) return ctx.answer(429, { error: quotaCheck.error })
      return ctx.answer(200, { direct: false })
    }

    const expectedType = encrypted
      ? 'application/octet-stream'
      : resolvePublicDirectType(payload.contentType, payload.name)
    if (!expectedType) {
      const quotaCheck = ctx.quota.canReserve(ctx.member, size)
      if (!quotaCheck.ok) return ctx.answer(429, { error: quotaCheck.error })
      return ctx.answer(200, { direct: false })
    }

    const reserved = ctx.quota.reserve(ctx.member, size)
    if (!reserved.ok) return ctx.answer(429, { error: reserved.error })

    const cleanName = encrypted ? '' : cleanFileName(typeof payload.name === 'string' ? payload.name : '')
    const width = encrypted ? 0 : Math.max(0, Math.min(20_000, Math.round(Number(payload.width) || 0)))
    const height = encrypted ? 0 : Math.max(0, Math.min(20_000, Math.round(Number(payload.height) || 0)))
    const id = randomBytes(16).toString('hex')
    const baseContentType = expectedType.split(';')[0]!.trim()
    // Presign strictly into an unexposed `_staging/` prefix so clients can never overwrite
    // the immutable serving object after `?confirm=1` inspects and promotes it.
    const stagingNs = stagingNamespaceOf(ctx.namespace)
    let presigned: ReturnType<BlobStore['presignPut']>
    try {
      presigned = ctx.blob.presignPut(
        stagingNs,
        { id, type: expectedType },
        { contentLength: size, contentType: baseContentType, expiresSec: PRESIGN_TTL_SEC },
      )
    } catch (err) {
      reserved.lease.release()
      throw err
    }
    if (!presigned) {
      reserved.lease.release()
      return ctx.answer(200, { direct: false })
    }

    pendingPresigns.set(`${ctx.namespace}:${id}`, {
      id,
      namespace: ctx.namespace,
      stagingNamespace: stagingNs,
      member: ctx.member,
      fileStub: { id, type: expectedType },
      localPath: `${ctx.localPathOf(id)}.staging`,
      size,
      expiresAt: presigned.expiresAt,
      lease: reserved.lease,
      blob: ctx.blob,
    })

    const confirmToken = signConfirmToken(ctx.secret, [
      ctx.namespace,
      ctx.member,
      encrypted ? 'enc' : 'pub',
      id,
      size,
      expectedType,
      cleanName,
      width,
      height,
      presigned.expiresAt,
    ])
    return ctx.answer(200, {
      direct: true,
      id,
      contentType: expectedType,
      putUrl: presigned.url,
      headers: presigned.headers,
      expiresAt: presigned.expiresAt,
      confirmToken,
    })
  }

  // Confirm phase: verify HMAC grant, verify object exists with exact size, inspect/scan public bytes, then commit.
  sweepExpiredPresigns()
  const id = typeof payload.id === 'string' ? payload.id.trim() : ''
  const size = Math.floor(Number(payload.size ?? 0))
  const expiresAt = Math.floor(Number(payload.expiresAt ?? 0))
  const confirmToken = typeof payload.confirmToken === 'string' ? payload.confirmToken.trim() : ''
  const expectedType = encrypted
    ? 'application/octet-stream'
    : (typeof payload.contentType === 'string' ? payload.contentType.trim() : '')
  const cleanName = encrypted ? '' : cleanFileName(typeof payload.name === 'string' ? payload.name : '')
  const width = encrypted ? 0 : Math.max(0, Math.min(20_000, Math.round(Number(payload.width) || 0)))
  const height = encrypted ? 0 : Math.max(0, Math.min(20_000, Math.round(Number(payload.height) || 0)))
  const minSize = encrypted ? 17 : 1

  if (!/^[a-f0-9]{32}$/.test(id) || !Number.isFinite(size) || size < minSize || size > UPLOAD_MAX || !expectedType) {
    return ctx.answer(400, { error: 'invalid confirm request' })
  }
  const stagingNs = stagingNamespaceOf(ctx.namespace)
  const stagingLocalPath = `${ctx.localPathOf(id)}.staging`
  const fileStub = { id, type: expectedType }
  const cleanupStaging = async (): Promise<void> => {
    await ctx.blob.remove(stagingNs, fileStub, stagingLocalPath).catch(() => undefined)
  }
  const pendingKey = `${ctx.namespace}:${id}`
  const pending = pendingPresigns.get(pendingKey)
  if (!Number.isFinite(expiresAt) || expiresAt < Date.now()) {
    if (pending && pending.member === ctx.member) {
      pendingPresigns.delete(pendingKey)
      pending.lease.release()
      await cleanupStaging()
    }
    return ctx.answer(410, { error: 'upload grant expired' })
  }
  if (!verifyConfirmToken(ctx.secret, [
    ctx.namespace,
    ctx.member,
    encrypted ? 'enc' : 'pub',
    id,
    size,
    expectedType,
    cleanName,
    width,
    height,
    expiresAt,
  ], confirmToken)) {
    return ctx.answer(403, { error: 'invalid confirm token' })
  }

  const confirmKey = `${ctx.namespace}:${id}`
  if (!claimConfirmOnce(confirmKey, expiresAt)) {
    return ctx.answer(409, { error: 'upload already confirmed' })
  }

  // Inspect staged object BEFORE popping `pendingPresigns` so calling `?confirm=1` early
  // (before the client PUT finishes) can NEVER release the quota/storageCap reservation while
  // the presigned PUT URL remains valid for the rest of its 120s window.
  const head = await ctx.blob.head(stagingNs, fileStub, stagingLocalPath)
  if (!head.exists || head.size !== size) {
    consumedConfirms.delete(confirmKey)
    if (head.exists) await cleanupStaging()
    return ctx.answer(400, { error: 'uploaded object missing or size mismatch' })
  }
  const pinnedEtag = head.etag

  let lease: UploadQuotaReservation
  let heldPending: PendingPresign | null = null
  if (pending && pending.member === ctx.member) {
    // Keep `pending` in `pendingPresigns` until confirmation SUCCEEDS; on a rejected confirm (415/422/etc.),
    // the presigned PUT URL stays valid until `expiresAt`, so its quota/cap lease and expiry sweep must stay active.
    heldPending = pending
    heldPending.confirming = true
    lease = pending.lease
  } else {
    const reserved = ctx.quota.reserve(ctx.member, size)
    if (!reserved.ok) {
      consumedConfirms.delete(confirmKey)
      await cleanupStaging()
      return ctx.answer(429, { error: reserved.error })
    }
    lease = reserved.lease
  }

  // Only add `size` if it is not already accounted for in `pendingPresigns` via `heldPending`.
  const capCheck = ctx.storageCap.check((heldPending ? 0 : size) + pendingBytesFor(ctx.namespace))
  if (!capCheck.ok) {
    consumedConfirms.delete(confirmKey)
    if (heldPending) heldPending.confirming = false
    else lease.release()
    await cleanupStaging()
    return ctx.answer(507, { error: capCheck.error, code: 'storage_cap_reached' })
  }

  const finalizeCommitted = (): void => {
    if (heldPending) pendingPresigns.delete(pendingKey)
    postConfirmCleanups.set(pendingKey, {
      stagingNamespace: stagingNs,
      fileStub,
      localPath: stagingLocalPath,
      expiresAt,
      blob: ctx.blob,
    })
    lease.commit(size)
    committed = true
  }

  let committed = false
  let releaseConfirmOnFail = false
  let posterLease: { commit: (bytes: number) => void; release: () => void } | null = null
  try {

    if (encrypted) {
      const ref: FileRef = { id, type: 'application/octet-stream', width: 0, height: 0, size, encrypted: true }
      if (ctx.blob.promoteStaged) {
        await ctx.blob.promoteStaged(stagingNs, ctx.namespace, ref, ctx.localPathOf(id), pinnedEtag ? { ifMatchEtag: pinnedEtag } : undefined)
      } else {
        const stagedBytes = await ctx.blob.readBytes(stagingNs, fileStub, stagingLocalPath, pinnedEtag)
        if (!stagedBytes || stagedBytes.length !== size) {
          return ctx.answer(400, { error: 'uploaded object unreadable' })
        }
        await ctx.blob.put(ctx.namespace, ref, stagedBytes, ctx.localPathOf(id))
      }
      await cleanupStaging()
      ctx.commitFile(ref, size, ctx.member)
      finalizeCommitted()
      return ctx.answer(200, ref)
    }

    // Fail-closed inspection of the staged public object before promoting to the immutable serving key.
    const readHead = async (): Promise<Uint8Array | null> => {
      if (ctx.blob.readRange) {
        return ctx.blob.readRange(stagingNs, fileStub, stagingLocalPath, 0, Math.min(size - 1, MAGIC_INSPECT_BYTES - 1), pinnedEtag)
      }
      return ctx.blob.readBytes(stagingNs, fileStub, stagingLocalPath, pinnedEtag)
    }

    const headBytes = await readHead()
    if (!headBytes || !headBytes.length) {
      await cleanupStaging()
      return ctx.answer(400, { error: 'uploaded object unreadable' })
    }

    const detectedType = attachmentType(headBytes, cleanName)
    if (!detectedType || isImageType(detectedType) || mediaExtension(detectedType) !== mediaExtension(expectedType)) {
      await cleanupStaging()
      return ctx.answer(415, { error: 'unsupported file type', code: 'file_type_unsupported' })
    }

    // Always pull and scan full bytes when ClamAV is enabled OR for any non-audio/non-video file
    // (documents, archives, text, 3D models) so embedded threats past 64 KiB can never bypass scanUpload.
    const isMediaStream = isVideoType(detectedType) || isAudioType(detectedType)
    const needsDeepScan = Boolean(process.env.ROOFTOP_CLAMD?.trim()) || !isMediaStream

    let fullBytes: Uint8Array | null = null
    if (needsDeepScan) {
      fullBytes = await ctx.blob.readBytes(stagingNs, fileStub, stagingLocalPath, pinnedEtag)
      if (!fullBytes || fullBytes.length !== size) {
        await cleanupStaging()
        return ctx.answer(400, { error: 'uploaded object unreadable' })
      }
      const scan = await scanUpload(fullBytes, detectedType)
      if (!scan.ok) {
        await cleanupStaging()
        if (scan.code === 'unavailable') {
          releaseConfirmOnFail = true
          return ctx.answer(503, { error: 'antivirus unavailable', code: 'scan_unavailable' })
        }
        return ctx.answer(422, { error: 'file blocked by security scan', code: scan.code })
      }
    } else {
      const quickScan = await scanUpload(headBytes, detectedType)
      if (!quickScan.ok) {
        await cleanupStaging()
        if (quickScan.code === 'unavailable') {
          releaseConfirmOnFail = true
          return ctx.answer(503, { error: 'antivirus unavailable', code: 'scan_unavailable' })
        }
        return ctx.answer(422, { error: 'file blocked by security scan', code: quickScan.code })
      }
      if (size > MAGIC_INSPECT_BYTES && ctx.blob.readRange) {
        const tailStart = Math.max(MAGIC_INSPECT_BYTES, size - MAGIC_INSPECT_BYTES)
        const tailBytes = await ctx.blob.readRange(stagingNs, fileStub, stagingLocalPath, tailStart, size - 1, pinnedEtag)
        if (!tailBytes || !tailBytes.length) {
          await cleanupStaging()
          return ctx.answer(400, { error: 'uploaded object unreadable' })
        }
        const tailScan = await scanUpload(tailBytes, detectedType)
        if (!tailScan.ok) {
          await cleanupStaging()
          if (tailScan.code === 'unavailable') {
            releaseConfirmOnFail = true
            return ctx.answer(503, { error: 'antivirus unavailable', code: 'scan_unavailable' })
          }
          return ctx.answer(422, { error: 'file blocked by security scan', code: tailScan.code })
        }
      }
    }

    const isVid = isVideoType(detectedType)
    let finalWidth = isVid ? width : 0
    let finalHeight = isVid ? height : 0
    if (isVid && (!finalWidth || !finalHeight)) {
      const probed = probeVideoDimensions(fullBytes ?? headBytes, detectedType)
      if (probed) {
        finalWidth = probed.width
        finalHeight = probed.height
      }
    }

    // Prepare & quota-check any video poster in memory BEFORE promoting the main file,
    // and only write/commit the poster AFTER the main file has been promoted cleanly.
    let pendingPoster: { ref: FileRef; bytes: Uint8Array } | null = null
    if (isVid && typeof payload.poster === 'string' && payload.poster.startsWith('data:image/jpeg;base64,')) {
      const b64 = payload.poster.slice('data:image/jpeg;base64,'.length)
      if (b64.length <= Math.ceil(MAX_CLIENT_POSTER_BYTES * 4 / 3) + 16) {
        try {
          const rawPoster = new Uint8Array(Buffer.from(b64, 'base64'))
          if (rawPoster.length >= 32 && rawPoster.length <= MAX_CLIENT_POSTER_BYTES && pictureType(rawPoster) === 'image/jpeg') {
            const cleanPoster = stripImageMetadata(rawPoster, 'image/jpeg')
            const pScan = await scanUpload(cleanPoster, 'image/jpeg')
            if (pScan.ok && ctx.storageCap.check(size + cleanPoster.length).ok) {
              const pReserved = ctx.quota.reserve(ctx.member, cleanPoster.length)
              if (pReserved.ok) {
                posterLease = pReserved.lease
                const pId = createHmac('sha256', ctx.secret).update(cleanPoster).digest('hex').slice(0, 32)
                pendingPoster = {
                  ref: { id: pId, type: 'image/jpeg', width: finalWidth, height: finalHeight },
                  bytes: cleanPoster,
                }
              }
            }
          }
        } catch { /* best-effort client poster */ }
      }
    } else if (isVid && fullBytes) {
      const poster = await extractVideoPoster(fullBytes, detectedType)
      if (poster && ctx.storageCap.check(size + poster.bytes.length).ok) {
        const pReserved = ctx.quota.reserve(ctx.member, poster.bytes.length)
        if (pReserved.ok) {
          posterLease = pReserved.lease
          const pId = createHmac('sha256', ctx.secret).update(poster.bytes).digest('hex').slice(0, 32)
          pendingPoster = {
            ref: { id: pId, type: poster.type, width: poster.width, height: poster.height },
            bytes: poster.bytes,
          }
        }
      }
    }

    const fallbackExt = mediaExtension(detectedType).slice(1)
    const displayName = cleanName || `file.${fallbackExt}`
    const ref: FileRef = {
      id,
      type: detectedType,
      width: finalWidth,
      height: finalHeight,
      name: displayName,
      size,
      ...(pendingPoster ? { poster: pendingPoster.ref.id } : {}),
    }

    // Promote verified content to the immutable serving key (for which no presigned PUT was ever issued).
    // Pass `ifMatchEtag` so a concurrent PUT race against `_staging/` fails closed with 412.
    if (fullBytes) {
      await ctx.blob.put(ctx.namespace, ref, fullBytes, ctx.localPathOf(id))
    } else if (ctx.blob.promoteStaged) {
      try {
        await ctx.blob.promoteStaged(stagingNs, ctx.namespace, ref, ctx.localPathOf(id), pinnedEtag ? { ifMatchEtag: pinnedEtag } : undefined)
      } catch (err) {
        await cleanupStaging()
        const msg = err instanceof Error ? err.message : ''
        if (msg.includes('(412)') || msg.includes('Precondition')) {
          return ctx.answer(409, { error: 'staged object modified during confirmation' })
        }
        throw err
      }
    } else {
      const stagedBytes = await ctx.blob.readBytes(stagingNs, fileStub, stagingLocalPath, pinnedEtag)
      if (!stagedBytes || stagedBytes.length !== size) {
        await cleanupStaging()
        return ctx.answer(400, { error: 'uploaded object unreadable' })
      }
      await ctx.blob.put(ctx.namespace, ref, stagedBytes, ctx.localPathOf(id))
    }

    if (pendingPoster) {
      try {
        await ctx.blob.put(ctx.namespace, pendingPoster.ref, pendingPoster.bytes, ctx.localPathOf(pendingPoster.ref.id))
        ctx.commitFile(pendingPoster.ref, pendingPoster.bytes.length, ctx.member)
        posterLease?.commit(pendingPoster.bytes.length)
      } catch {
        delete ref.poster
      }
    }

    await cleanupStaging()

    ctx.commitFile(ref, size, ctx.member)
    finalizeCommitted()
    return ctx.answer(200, ref)
  } finally {
    if (heldPending) heldPending.confirming = false
    if (!committed) {
      await cleanupStaging()
      if (releaseConfirmOnFail) consumedConfirms.delete(confirmKey)
      // If this confirm came without an existing pending entry (e.g. post-restart) and failed,
      // retain its lease and staging cleanup until `expiresAt` so the still-valid presigned URL cannot bypass quota.
      if (!heldPending) {
        pendingPresigns.set(pendingKey, {
          id,
          namespace: ctx.namespace,
          stagingNamespace: stagingNs,
          member: ctx.member,
          fileStub,
          localPath: stagingLocalPath,
          size,
          expiresAt,
          lease,
          blob: ctx.blob,
        })
      }
    } else {
      lease.release()
    }
    posterLease?.release()
  }
}

/** Backwards-compatible alias kept for encrypted-only callers. */
export const handleDirectEncryptedUpload = handleDirectUpload
