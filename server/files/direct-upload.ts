import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { createReadStream, existsSync, mkdirSync, renameSync, rmSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { dirname } from 'node:path'
import { stripImageMetadata } from '../../shared/image-meta'
import {
  cleanFileName, fileExt, isAudioType, isImageType, isVideoType,
  maxUploadBytesFor, UPLOAD_MAX, UPLOAD_PART_SIZE, UPLOAD_POST_MAX,
  type FileRef,
} from '../../shared/protocol'
import { mediaExtension, type BlobStore, type CompletedPart } from './blob'
import { attachmentType, pictureType } from './kinds'
import { extractVideoPoster, extractVideoPosterFromStream } from './poster'
import { probeVideoDimensions } from './range'
import {
  hasZipEocdPolyglot, scanLargePdfHeadTail, scanLargeZipFromRanges,
  scanUpload, scanUploadStream, verifyLargeVideoContainer,
} from './scan'
import type { StorageCapGuard, UploadQuotaReservation, UploadQuotaTracker } from './upload-quota'

const PRESIGN_TTL_SEC = 900
/** Resumable multipart sessions stay alive for 4 hours while individual signed part URLs renew in 15-min windows. */
const MULTIPART_SESSION_TTL_SEC = 4 * 3600
const HARD_MAX_MULTIPART_PARTS = 2048
const MAX_CLIENT_POSTER_BYTES = 64 * 1024
const STAGING_PREFIX = '_staging'
const CONSUMED_CONFIRM_MAX = 4096
const consumedConfirms = new Map<string, number>()

const maxPartsFor = (serverMaxBytes: number): number =>
  Math.min(HARD_MAX_MULTIPART_PARTS, Math.ceil(Math.max(UPLOAD_MAX, serverMaxBytes) / UPLOAD_PART_SIZE) + 2)

const localPartPath = (stagingLocalPath: string, partNumber: number): string =>
  `${stagingLocalPath}.part.${partNumber}`

function removeLocalParts(stagingLocalPath: string, partCount: number): void {
  for (let i = 1; i <= partCount; i += 1) {
    rmSync(localPartPath(stagingLocalPath, i), { force: true })
    rmSync(`${localPartPath(stagingLocalPath, i)}.tmp`, { force: true })
  }
}

async function assembleLocalParts(stagingLocalPath: string, partCount: number): Promise<void> {
  mkdirSync(dirname(stagingLocalPath), { recursive: true })
  const tmpOut = `${stagingLocalPath}.assembling`
  rmSync(tmpOut, { force: true })
  const fh = await open(tmpOut, 'w')
  try {
    for (let idx = 1; idx <= partCount; idx += 1) {
      const partFile = localPartPath(stagingLocalPath, idx)
      for await (const chunk of createReadStream(partFile, { highWaterMark: 256 * 1024 })) {
        await fh.write(chunk as Uint8Array)
      }
    }
  } catch (err) {
    await fh.close().catch(() => undefined)
    rmSync(tmpOut, { force: true })
    throw err
  }
  await fh.close()
  renameSync(tmpOut, stagingLocalPath)
  removeLocalParts(stagingLocalPath, partCount)
}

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
/** Tail inspection covers maximum ZIP EOCD + 65,535-byte comment (65,557 bytes) with headroom. */
const TAIL_INSPECT_BYTES = 70 * 1024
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
  uploadId?: string
  localMultipart?: boolean
  partCount?: number
  localParts?: Map<number, { etag: string; size: number }>
  state: 'pending' | 'confirming' | 'aborted'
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
    if (entry.state === 'confirming' || entry.expiresAt + 15_000 > now) continue
    pendingPresigns.delete(key)
    entry.state = 'aborted'
    entry.lease.release()
    if (entry.localMultipart && entry.partCount) {
      removeLocalParts(entry.localPath, entry.partCount)
    } else if (entry.uploadId && entry.blob.abortMultipartUpload) {
      void entry.blob.abortMultipartUpload(entry.stagingNamespace, entry.fileStub, entry.uploadId).catch(() => undefined)
    }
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
  tsv: 'text/tab-separated-values; charset=utf-8',
  json: 'application/json; charset=utf-8',
  log: 'text/plain; charset=utf-8',
  yaml: 'text/plain; charset=utf-8',
  yml: 'text/plain; charset=utf-8',
  toml: 'text/plain; charset=utf-8',
  ini: 'text/plain; charset=utf-8',
  cfg: 'text/plain; charset=utf-8',
  conf: 'text/plain; charset=utf-8',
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

function signLocalPartToken(secret: string, parts: readonly (string | number)[]): string {
  return createHmac('sha256', secret)
    .update(`local-part-v1:${parts.join(':')}`)
    .digest('hex')
}

function verifyLocalPartToken(secret: string, parts: readonly (string | number)[], token: string): boolean {
  if (!/^[a-f0-9]{64}$/.test(token)) return false
  const expected = signLocalPartToken(secret, parts)
  return timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(token, 'hex'))
}

function buildLocalPartUrl(
  endpointUrl: string,
  secret: string,
  opts: { namespace: string; id: string; uploadId: string; partNumber: number; len: number; expiresAt: number },
): string {
  const sig = signLocalPartToken(secret, [
    opts.namespace,
    opts.id,
    opts.uploadId,
    opts.partNumber,
    opts.len,
    opts.expiresAt,
  ])
  const qs = new URLSearchParams({
    upload_part: '1',
    id: opts.id,
    uploadId: opts.uploadId,
    partNumber: String(opts.partNumber),
    len: String(opts.len),
    expiresAt: String(opts.expiresAt),
    sig,
  })
  return `${endpointUrl}?${qs.toString()}`
}

export interface LocalUploadPartCtx {
  namespace: string
  secret: string
  corsHeaders: Record<string, string>
}

/**
 * Handles a signed 8 MiB chunk `PUT` (`?upload_part=1&...`) for self-hosted local-disk multipart
 * uploads. Authorized strictly by timing-safe HMAC-SHA256 query signature bound to an active
 * `pendingPresigns` session (matching S3/R2 presigned PUT semantics so all existing clients work).
 */
export async function handleLocalUploadPart(
  request: Request,
  url: URL,
  ctx: LocalUploadPartCtx,
): Promise<Response | null> {
  if (url.searchParams.get('upload_part') !== '1') return null
  const jsonRes = (status: number, body: unknown, extra: Record<string, string> = {}): Response =>
    Response.json(body, { status, headers: { ...ctx.corsHeaders, ...extra } })
  if (request.method !== 'PUT') return jsonRes(405, { error: 'PUT a part' })

  const id = (url.searchParams.get('id') ?? '').trim()
  const uploadId = (url.searchParams.get('uploadId') ?? '').trim()
  const partNumber = Math.floor(Number(url.searchParams.get('partNumber') ?? 0))
  const expectedLen = Math.floor(Number(url.searchParams.get('len') ?? 0))
  const expiresAt = Math.floor(Number(url.searchParams.get('expiresAt') ?? 0))
  const sig = (url.searchParams.get('sig') ?? '').trim()

  if (
    !/^[a-f0-9]{32}$/.test(id)
    || !/^local-[a-f0-9]{24}$/.test(uploadId)
    || !Number.isFinite(partNumber) || partNumber < 1
    || !Number.isFinite(expectedLen) || expectedLen < 1 || expectedLen > UPLOAD_PART_SIZE
    || !Number.isFinite(expiresAt)
  ) {
    return jsonRes(400, { error: 'invalid part parameters' })
  }
  if (expiresAt < Date.now()) return jsonRes(403, { error: 'part grant expired' })
  if (!verifyLocalPartToken(ctx.secret, [ctx.namespace, id, uploadId, partNumber, expectedLen, expiresAt], sig)) {
    return jsonRes(403, { error: 'invalid part signature' })
  }

  const pending = pendingPresigns.get(`${ctx.namespace}:${id}`)
  if (!pending || !pending.localMultipart || pending.state !== 'pending' || pending.uploadId !== uploadId || !pending.partCount || partNumber > pending.partCount) {
    return jsonRes(404, { error: 'upload session not found' })
  }
  const partExpected = partNumber === pending.partCount
    ? pending.size - (pending.partCount - 1) * UPLOAD_PART_SIZE
    : UPLOAD_PART_SIZE
  if (expectedLen !== partExpected) return jsonRes(400, { error: 'part length mismatch' })

  const declaredLen = Number(request.headers.get('content-length') ?? 0)
  if (declaredLen > UPLOAD_PART_SIZE || (declaredLen > 0 && declaredLen !== expectedLen)) {
    return jsonRes(400, { error: 'content-length mismatch' })
  }

  const bytes = new Uint8Array(await request.arrayBuffer())
  if (bytes.length !== expectedLen) return jsonRes(400, { error: 'part size mismatch' })

  const targetPath = localPartPath(pending.localPath, partNumber)
  const tmpPath = `${targetPath}.tmp`
  mkdirSync(dirname(targetPath), { recursive: true })
  await Bun.write(tmpPath, bytes)
  renameSync(tmpPath, targetPath)

  const etag = `"${createHash('sha256').update(bytes).digest('hex').slice(0, 32)}"`
  if (!pending.localParts) pending.localParts = new Map()
  pending.localParts.set(partNumber, { etag, size: bytes.length })

  return jsonRes(200, { ok: true, partNumber, size: bytes.length }, {
    ETag: etag,
    'Access-Control-Expose-Headers': 'ETag',
  })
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
  /** Server-configured max bytes per public upload (defaults to `UPLOAD_MAX` = 1100 MiB). */
  serverMaxBytes?: number
  /** Public base endpoint URL (`https://host/api/files` or `/api/home/files`) enabling local-disk 8 MiB multipart on self-hosted servers without R2. */
  publicEndpointUrl?: string
  /** Optional client IP key for per-network daily quota enforcement. */
  clientIp?: string
}

/**
 * Handles direct-to-object-storage AND local-disk self-hosted chunked multipart uploads
 * (`?presign=1` -> `PUT` or 8 MiB multipart -> `?confirm=1`, plus `?presign_part=1` and `?abort=1`)
 * for BOTH encrypted blobs (`?encrypted=1`) and all public file types up to `serverMaxBytes` (default 1100 MiB).
 *
 * Security invariants (fail-closed):
 * - Images always return `{ direct: false }` so server-side EXIF stripping is never bypassed.
 * - Self-hosted servers without S3/R2 accept local-disk 8 MiB multipart (`multipart: true` and `size > 8 MiB`)
 *   so 1100 MiB+ files upload cleanly in constant low RAM even behind reverse proxies; smaller files fall back to POST.
 * - All public files undergo magic-byte verification, structural checks, and ClamAV screening before promotion.
 */
export async function handleDirectUpload(
  request: Request,
  url: URL,
  ctx: DirectUploadCtx,
): Promise<Response | null> {
  const isPresign = url.searchParams.get('presign') === '1'
  const isPresignPart = url.searchParams.get('presign_part') === '1'
  const isAbort = url.searchParams.get('abort') === '1'
  const isConfirm = url.searchParams.get('confirm') === '1'
  if (!isPresign && !isPresignPart && !isAbort && !isConfirm) return null

  const encrypted = url.searchParams.get('encrypted') === '1'
  if (encrypted && ctx.canEncrypt && !ctx.canEncrypt()) {
    return ctx.answer(403, { error: 'no encrypted channel access' })
  }

  let payload: Record<string, unknown>
  try {
    const raw = await request.text()
    // Confirm may include a small base64 JPEG video poster (<= 64 KB raw => ~90 KB base64) + multipart ETag list.
    const maxPayload = isConfirm ? 130_000 : 4096
    if (raw.length > maxPayload) return ctx.answer(400, { error: 'payload too large' })
    payload = JSON.parse(raw) as Record<string, unknown>
  } catch {
    return ctx.answer(400, { error: 'invalid json' })
  }

  const serverMaxBytes = typeof ctx.serverMaxBytes === 'number' && Number.isFinite(ctx.serverMaxBytes) && ctx.serverMaxBytes > 0
    ? Math.floor(ctx.serverMaxBytes)
    : UPLOAD_MAX
  const maxMultipartParts = maxPartsFor(serverMaxBytes)

  if (isPresign) {
    sweepExpiredPresigns()
    const size = Math.floor(Number(payload.size ?? 0))
    const minSize = encrypted ? 17 : 1
    if (!Number.isFinite(size) || size < minSize) {
      return ctx.answer(400, { error: encrypted ? 'encrypted payload too short' : 'empty file', ...(encrypted ? {} : { code: 'file_empty' }) })
    }
    if (pendingPresigns.size >= MAX_PENDING_PRESIGNS) {
      return ctx.answer(429, { error: 'Too many uploads in progress' })
    }

    const expectedType = encrypted
      ? 'application/octet-stream'
      : resolvePublicDirectType(payload.contentType, payload.name)
    const remoteDirectEnabled = ctx.blob.enabled && (encrypted || ctx.blob.signedUrlsEnabled !== false)
    const localMultipartAvailable = !ctx.blob.enabled && Boolean(ctx.publicEndpointUrl) && payload.multipart === true && size > UPLOAD_PART_SIZE
    const canChunkOrDirect = (remoteDirectEnabled || localMultipartAvailable) && !!expectedType
    const effectiveMax = maxUploadBytesFor({
      serverMaxBytes,
      encrypted,
      direct: canChunkOrDirect,
    })
    if (size > effectiveMax) {
      return ctx.answer(413, { error: 'too large', code: 'file_too_large', max: effectiveMax })
    }

    const capCheck = ctx.storageCap.check(size + pendingBytesFor(ctx.namespace))
    if (!capCheck.ok) return ctx.answer(507, { error: capCheck.error, code: 'storage_cap_reached' })

    // Refuse unencrypted presigned direct uploads into an unsigned public bucket (`signedUrlsEnabled === false`),
    // where `_staging/` objects would be directly downloadable before server inspection and promotion.
    if (!canChunkOrDirect || !expectedType) {
      const quotaCheck = ctx.quota.canReserve(ctx.member, size, ctx.clientIp)
      if (!quotaCheck.ok) return ctx.answer(429, { error: quotaCheck.error })
      return ctx.answer(200, { direct: false })
    }

    const reserved = ctx.quota.reserve(ctx.member, size, ctx.clientIp)
    if (!reserved.ok) return ctx.answer(429, { error: reserved.error })

    const cleanName = encrypted ? '' : cleanFileName(typeof payload.name === 'string' ? payload.name : '')
    const width = encrypted ? 0 : Math.max(0, Math.min(20_000, Math.round(Number(payload.width) || 0)))
    const height = encrypted ? 0 : Math.max(0, Math.min(20_000, Math.round(Number(payload.height) || 0)))
    const id = randomBytes(16).toString('hex')
    const baseContentType = expectedType.split(';')[0]!.trim()
    // Presign strictly into an unexposed `_staging/` prefix so clients can never overwrite
    // the immutable serving object after `?confirm=1` inspects and promotes it.
    const stagingNs = stagingNamespaceOf(ctx.namespace)

    if (localMultipartAvailable && ctx.publicEndpointUrl) {
      const partSize = UPLOAD_PART_SIZE
      const partCount = Math.ceil(size / partSize)
      if (partCount < 2 || partCount > maxMultipartParts) {
        reserved.lease.release()
        return ctx.answer(400, { error: 'invalid multipart size' })
      }
      const now = Date.now()
      const uploadId = `local-${randomBytes(12).toString('hex')}`
      const sessionExpiresAt = now + MULTIPART_SESSION_TTL_SEC * 1000
      const partExpiresAt = now + PRESIGN_TTL_SEC * 1000
      const parts: Array<{ partNumber: number; size: number; putUrl: string; headers: Record<string, string> }> = []
      for (let partNumber = 1; partNumber <= partCount; partNumber += 1) {
        const len = partNumber === partCount ? size - (partCount - 1) * partSize : partSize
        const putUrl = buildLocalPartUrl(ctx.publicEndpointUrl, ctx.secret, {
          namespace: ctx.namespace,
          id,
          uploadId,
          partNumber,
          len,
          expiresAt: partExpiresAt,
        })
        parts.push({ partNumber, size: len, putUrl, headers: { 'content-type': 'application/octet-stream' } })
      }

      pendingPresigns.set(`${ctx.namespace}:${id}`, {
        id,
        namespace: ctx.namespace,
        stagingNamespace: stagingNs,
        member: ctx.member,
        fileStub: { id, type: expectedType },
        localPath: `${ctx.localPathOf(id)}.staging`,
        size,
        expiresAt: sessionExpiresAt,
        lease: reserved.lease,
        blob: ctx.blob,
        uploadId,
        localMultipart: true,
        partCount,
        localParts: new Map(),
        state: 'pending',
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
        sessionExpiresAt,
        uploadId,
      ])
      return ctx.answer(200, {
        direct: true,
        multipart: true,
        id,
        uploadId,
        contentType: expectedType,
        partSize,
        partCount,
        parts,
        expiresAt: sessionExpiresAt,
        partExpiresAt,
        confirmToken,
      })
    }

    const wantsMultipart = payload.multipart === true
      && size > UPLOAD_PART_SIZE
      && Boolean(ctx.blob.createMultipartUpload && ctx.blob.presignUploadPart && ctx.blob.completeMultipartUpload)

    if (wantsMultipart) {
      const partSize = UPLOAD_PART_SIZE
      const partCount = Math.ceil(size / partSize)
      if (partCount < 2 || partCount > maxMultipartParts) {
        reserved.lease.release()
        return ctx.answer(400, { error: 'invalid multipart size' })
      }
      let started: Awaited<ReturnType<NonNullable<BlobStore['createMultipartUpload']>>>
      try {
        started = await ctx.blob.createMultipartUpload!(stagingNs, { id, type: expectedType }, baseContentType)
      } catch (err) {
        reserved.lease.release()
        throw err
      }
      if (!started) {
        reserved.lease.release()
        return ctx.answer(200, { direct: false })
      }
      const now = new Date()
      const parts: Array<{ partNumber: number; size: number; putUrl: string; headers: Record<string, string> }> = []
      const sessionExpiresAt = now.getTime() + MULTIPART_SESSION_TTL_SEC * 1000
      for (let partNumber = 1; partNumber <= partCount; partNumber += 1) {
        const len = partNumber === partCount ? size - (partCount - 1) * partSize : partSize
        const signed = ctx.blob.presignUploadPart!(
          stagingNs,
          { id, type: expectedType },
          { uploadId: started.uploadId, partNumber, contentLength: len, expiresSec: PRESIGN_TTL_SEC, now },
        )
        if (!signed) {
          reserved.lease.release()
          if (ctx.blob.abortMultipartUpload) {
            await ctx.blob.abortMultipartUpload(stagingNs, { id, type: expectedType }, started.uploadId).catch(() => undefined)
          }
          return ctx.answer(200, { direct: false })
        }
        parts.push({ partNumber, size: len, putUrl: signed.url, headers: signed.headers })
      }

      pendingPresigns.set(`${ctx.namespace}:${id}`, {
        id,
        namespace: ctx.namespace,
        stagingNamespace: stagingNs,
        member: ctx.member,
        fileStub: { id, type: expectedType },
        localPath: `${ctx.localPathOf(id)}.staging`,
        size,
        expiresAt: sessionExpiresAt,
        lease: reserved.lease,
        blob: ctx.blob,
        uploadId: started.uploadId,
        state: 'pending',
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
        sessionExpiresAt,
        started.uploadId,
      ])
      return ctx.answer(200, {
        direct: true,
        multipart: true,
        id,
        uploadId: started.uploadId,
        contentType: expectedType,
        partSize,
        partCount,
        parts,
        expiresAt: sessionExpiresAt,
        partExpiresAt: now.getTime() + PRESIGN_TTL_SEC * 1000,
        confirmToken,
      })
    }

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
      state: 'pending',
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

  // Shared token verification for `?presign_part=1`, `?abort=1`, and `?confirm=1`.
  sweepExpiredPresigns()
  const id = typeof payload.id === 'string' ? payload.id.trim() : ''
  const size = Math.floor(Number(payload.size ?? 0))
  const expiresAt = Math.floor(Number(payload.expiresAt ?? 0))
  const confirmToken = typeof payload.confirmToken === 'string' ? payload.confirmToken.trim() : ''
  const uploadId = typeof payload.uploadId === 'string' ? payload.uploadId.trim() : ''
  const expectedType = encrypted
    ? 'application/octet-stream'
    : (typeof payload.contentType === 'string' ? payload.contentType.trim() : '')
  const cleanName = encrypted ? '' : cleanFileName(typeof payload.name === 'string' ? payload.name : '')
  const width = encrypted ? 0 : Math.max(0, Math.min(20_000, Math.round(Number(payload.width) || 0)))
  const height = encrypted ? 0 : Math.max(0, Math.min(20_000, Math.round(Number(payload.height) || 0)))
  const minSize = encrypted ? 17 : 1

  if (!/^[a-f0-9]{32}$/.test(id) || !Number.isFinite(size) || size < minSize || size > serverMaxBytes || !expectedType) {
    return ctx.answer(400, { error: 'invalid upload request' })
  }
  const tokenParts: (string | number)[] = [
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
    ...(uploadId ? [uploadId] : []),
  ]
  const stagingNs = stagingNamespaceOf(ctx.namespace)
  const stagingLocalPath = `${ctx.localPathOf(id)}.staging`
  const fileStub = { id, type: expectedType }
  const cleanupStaging = async (): Promise<void> => {
    const partCount = pending?.partCount ?? (uploadId.startsWith('local-') ? Math.ceil(size / UPLOAD_PART_SIZE) : 0)
    if (partCount > 0 && uploadId.startsWith('local-')) {
      removeLocalParts(stagingLocalPath, partCount)
    }
    await ctx.blob.remove(stagingNs, fileStub, stagingLocalPath).catch(() => undefined)
  }
  const pendingKey = `${ctx.namespace}:${id}`
  const pending = pendingPresigns.get(pendingKey)

  if (isAbort) {
    if (!verifyConfirmToken(ctx.secret, tokenParts, confirmToken)) {
      return ctx.answer(403, { error: 'invalid confirm token' })
    }
    if (pending && pending.member === ctx.member) {
      if (pending.state === 'confirming') {
        return ctx.answer(409, { error: 'upload is already confirming' })
      }
      pending.state = 'aborted'
      pendingPresigns.delete(pendingKey)
      pending.lease.release()
    }
    if (uploadId && !uploadId.startsWith('local-') && ctx.blob.abortMultipartUpload) {
      await ctx.blob.abortMultipartUpload(stagingNs, fileStub, uploadId).catch(() => undefined)
    }
    await cleanupStaging()
    return ctx.answer(200, { aborted: true })
  }

  if (isPresignPart) {
    const isLocalMp = uploadId.startsWith('local-')
    if (!uploadId || (!isLocalMp && !ctx.blob.presignUploadPart) || (isLocalMp && !ctx.publicEndpointUrl)) {
      return ctx.answer(400, { error: 'multipart unavailable' })
    }
    if (!Number.isFinite(expiresAt) || expiresAt < Date.now()) return ctx.answer(410, { error: 'upload grant expired' })
    if (!verifyConfirmToken(ctx.secret, tokenParts, confirmToken)) {
      return ctx.answer(403, { error: 'invalid confirm token' })
    }
    if (pending && pending.member === ctx.member && pending.state !== 'pending') {
      return ctx.answer(409, { error: 'upload no longer accepting parts' })
    }
    const partNumber = Math.floor(Number(payload.partNumber ?? 0))
    const partCount = Math.ceil(size / UPLOAD_PART_SIZE)
    if (!Number.isFinite(partNumber) || partNumber < 1 || partNumber > partCount) {
      return ctx.answer(400, { error: 'invalid part number' })
    }
    const partLen = partNumber === partCount ? size - (partCount - 1) * UPLOAD_PART_SIZE : UPLOAD_PART_SIZE
    const remainSec = Math.max(30, Math.min(PRESIGN_TTL_SEC, Math.ceil((expiresAt - Date.now()) / 1000)))
    if (isLocalMp && ctx.publicEndpointUrl) {
      const partExp = Date.now() + remainSec * 1000
      const putUrl = buildLocalPartUrl(ctx.publicEndpointUrl, ctx.secret, {
        namespace: ctx.namespace,
        id,
        uploadId,
        partNumber,
        len: partLen,
        expiresAt: partExp,
      })
      return ctx.answer(200, {
        partNumber,
        size: partLen,
        putUrl,
        headers: { 'content-type': 'application/octet-stream' },
        expiresAt: partExp,
      })
    }
    const signed = ctx.blob.presignUploadPart!(stagingNs, fileStub, {
      uploadId,
      partNumber,
      contentLength: partLen,
      expiresSec: remainSec,
    })
    if (!signed) return ctx.answer(400, { error: 'multipart unavailable' })
    return ctx.answer(200, { partNumber, size: partLen, putUrl: signed.url, headers: signed.headers, expiresAt: signed.expiresAt })
  }

  // Confirm phase: verify HMAC grant, lock state before any R2 call, assemble multipart (if any), verify HEAD + scan, commit.
  if (!Number.isFinite(expiresAt) || expiresAt < Date.now()) {
    if (pending && pending.member === ctx.member && pending.state === 'pending') {
      pending.state = 'aborted'
      pendingPresigns.delete(pendingKey)
      pending.lease.release()
      if (pending.uploadId && ctx.blob.abortMultipartUpload) {
        await ctx.blob.abortMultipartUpload(stagingNs, fileStub, pending.uploadId).catch(() => undefined)
      }
      await cleanupStaging()
    }
    return ctx.answer(410, { error: 'upload grant expired' })
  }
  if (!verifyConfirmToken(ctx.secret, tokenParts, confirmToken)) {
    return ctx.answer(403, { error: 'invalid confirm token' })
  }

  const confirmKey = `${ctx.namespace}:${id}`
  if (pending && pending.member === ctx.member && pending.state !== 'pending') {
    return ctx.answer(409, { error: 'upload already confirming or aborted' })
  }
  if (!claimConfirmOnce(confirmKey, expiresAt)) {
    return ctx.answer(409, { error: 'upload already confirmed' })
  }

  // Transition `pending -> confirming` BEFORE any R2 call so concurrent abort/sweep/confirm cannot race.
  let heldPending: PendingPresign | null = null
  if (pending && pending.member === ctx.member) {
    heldPending = pending
    heldPending.state = 'confirming'
  }

  // If this was a multipart upload, assemble parts in `_staging/` before HEAD inspection.
  const isLocalMultipartConfirm = uploadId.startsWith('local-')
  if (uploadId) {
    if (!isLocalMultipartConfirm && !ctx.blob.completeMultipartUpload) {
      consumedConfirms.delete(confirmKey)
      if (heldPending) heldPending.state = 'pending'
      return ctx.answer(400, { error: 'multipart unavailable' })
    }
    const rawParts = Array.isArray(payload.parts) ? payload.parts : []
    const expectedCount = Math.ceil(size / UPLOAD_PART_SIZE)
    if (rawParts.length !== expectedCount || expectedCount > maxMultipartParts) {
      consumedConfirms.delete(confirmKey)
      if (heldPending) heldPending.state = 'pending'
      return ctx.answer(400, { error: 'incomplete multipart upload' })
    }
    const parts: CompletedPart[] = []
    const seenNums = new Set<number>()
    for (const item of rawParts) {
      const pn = Math.floor(Number((item as { partNumber?: unknown })?.partNumber ?? 0))
      const etag = typeof (item as { etag?: unknown })?.etag === 'string' ? (item as { etag: string }).etag.trim() : ''
      if (!Number.isFinite(pn) || pn < 1 || pn > expectedCount || seenNums.has(pn) || !etag || etag.length > 128) {
        consumedConfirms.delete(confirmKey)
        if (heldPending) heldPending.state = 'pending'
        return ctx.answer(400, { error: 'invalid multipart part list' })
      }
      seenNums.add(pn)
      parts.push({ partNumber: pn, etag })
    }
    if (isLocalMultipartConfirm) {
      if (!heldPending?.localMultipart || !heldPending.localParts || heldPending.uploadId !== uploadId) {
        consumedConfirms.delete(confirmKey)
        if (heldPending) heldPending.state = 'pending'
        return ctx.answer(400, { error: 'local upload session expired' })
      }
      let sum = 0
      for (const p of parts) {
        const rec = heldPending.localParts.get(p.partNumber)
        if (!rec || rec.etag !== p.etag || !existsSync(localPartPath(stagingLocalPath, p.partNumber))) {
          consumedConfirms.delete(confirmKey)
          heldPending.state = 'pending'
          return ctx.answer(400, { error: 'missing or mismatched multipart part' })
        }
        sum += rec.size
      }
      if (sum !== size) {
        consumedConfirms.delete(confirmKey)
        heldPending.state = 'pending'
        return ctx.answer(400, { error: 'multipart size mismatch' })
      }
      try {
        await assembleLocalParts(stagingLocalPath, expectedCount)
      } catch {
        consumedConfirms.delete(confirmKey)
        heldPending.state = 'pending'
        return ctx.answer(500, { error: 'failed to assemble multipart upload' })
      }
    } else {
      try {
        await ctx.blob.completeMultipartUpload!(stagingNs, fileStub, uploadId, parts)
      } catch {
        consumedConfirms.delete(confirmKey)
        if (heldPending) heldPending.state = 'pending'
        return ctx.answer(400, { error: 'failed to assemble multipart upload' })
      }
    }
  }

  // Inspect staged object BEFORE popping `pendingPresigns` so calling `?confirm=1` early
  // (before the client PUT finishes) can NEVER release the quota/storageCap reservation while
  // the presigned PUT URL remains valid for the rest of its window.
  const head = await ctx.blob.head(stagingNs, fileStub, stagingLocalPath)
  if (!head.exists || head.size !== size) {
    consumedConfirms.delete(confirmKey)
    if (heldPending) heldPending.state = 'pending'
    if (head.exists) await cleanupStaging()
    return ctx.answer(400, { error: 'uploaded object missing or size mismatch' })
  }
  const pinnedEtag = head.etag

  let lease: UploadQuotaReservation
  if (heldPending) {
    lease = heldPending.lease
  } else {
    const reserved = ctx.quota.reserve(ctx.member, size, ctx.clientIp)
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
    if (heldPending) heldPending.state = 'pending'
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
      const encMax = maxUploadBytesFor({ serverMaxBytes, encrypted: true, direct: true })
      if (size > encMax) {
        await cleanupStaging()
        return ctx.answer(413, { error: 'too large', code: 'file_too_large', max: encMax })
      }
      const ref: FileRef = { id, type: 'application/octet-stream', width: 0, height: 0, size, encrypted: true }
      if (!ctx.blob.enabled && existsSync(stagingLocalPath)) {
        mkdirSync(dirname(ctx.localPathOf(id)), { recursive: true })
        renameSync(stagingLocalPath, ctx.localPathOf(id))
      } else if (ctx.blob.promoteStaged) {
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
    const readRangeAt = async (start: number, end: number): Promise<Uint8Array | null> => {
      if (ctx.blob.readRange) {
        return ctx.blob.readRange(stagingNs, fileStub, stagingLocalPath, start, end, pinnedEtag)
      }
      const all = await ctx.blob.readBytes(stagingNs, fileStub, stagingLocalPath, pinnedEtag)
      return all ? all.subarray(start, end + 1) : null
    }

    const headBytes = await readRangeAt(0, Math.min(size - 1, MAGIC_INSPECT_BYTES - 1))
    if (!headBytes || !headBytes.length) {
      await cleanupStaging()
      return ctx.answer(400, { error: 'uploaded object unreadable' })
    }

    const detectedType = attachmentType(headBytes, cleanName, size)
    if (!detectedType || isImageType(detectedType) || mediaExtension(detectedType) !== mediaExtension(expectedType)) {
      await cleanupStaging()
      return ctx.answer(415, { error: 'unsupported file type', code: 'file_type_unsupported' })
    }

    const realMax = maxUploadBytesFor({ serverMaxBytes, encrypted: false, direct: true })
    if (size > realMax) {
      await cleanupStaging()
      return ctx.answer(413, { error: 'too large', code: 'file_too_large', max: realMax })
    }

    const isMediaStream = isVideoType(detectedType) || isAudioType(detectedType)
    const isLargeFile = size > UPLOAD_POST_MAX
    const clamdEnabled = Boolean(process.env.ROOFTOP_CLAMD?.trim())
    const isZipMagic = headBytes.length >= 4 && headBytes[0] === 0x50 && headBytes[1] === 0x4b && (headBytes[2] === 0x03 || headBytes[2] === 0x05)
    const isPdf = detectedType === 'application/pdf'
    const needsStructuralBuffer = !isLargeFile && (isPdf || isZipMagic)

    let fullBytes: Uint8Array | null = null
    if (isLargeFile) {
      // Large (> 100 MiB) files: bounded-memory inspection so 1100 MiB+ uploads never OOM or exceed ClamAV's 100 MiB INSTREAM cap.
      const tailLen = isPdf ? 256 * 1024 : TAIL_INSPECT_BYTES
      const tailStart = Math.max(MAGIC_INSPECT_BYTES, size - tailLen)
      const tailBytes = await readRangeAt(tailStart, size - 1)
      if (!tailBytes || !tailBytes.length) {
        await cleanupStaging()
        return ctx.answer(400, { error: 'uploaded object unreadable' })
      }
      if (isVideoType(detectedType)) {
        const containerCheck = verifyLargeVideoContainer(headBytes, detectedType, tailBytes)
        if (!containerCheck.ok) {
          await cleanupStaging()
          return ctx.answer(422, { error: 'file blocked by security scan', code: containerCheck.code })
        }
      } else if (isZipMagic) {
        const zipCheck = await scanLargeZipFromRanges(readRangeAt, size, Math.max(100 * 1024 * 1024, serverMaxBytes * 2))
        if (!zipCheck.ok) {
          await cleanupStaging()
          return ctx.answer(422, { error: 'file blocked by security scan', code: zipCheck.code })
        }
      } else if (isPdf) {
        const pdfHead = size > MAGIC_INSPECT_BYTES
          ? (await readRangeAt(0, Math.min(size - 1, 256 * 1024 - 1))) ?? headBytes
          : headBytes
        const pdfCheck = scanLargePdfHeadTail(pdfHead, tailBytes)
        if (!pdfCheck.ok) {
          await cleanupStaging()
          return ctx.answer(422, { error: 'file blocked by security scan', code: pdfCheck.code })
        }
      } else if (hasZipEocdPolyglot(tailBytes)) {
        await cleanupStaging()
        return ctx.answer(422, { error: 'file blocked by security scan', code: 'archive_threat' })
      }
      const headScan = await scanUpload(headBytes, isZipMagic || isPdf ? 'application/octet-stream' : detectedType)
      if (!headScan.ok) {
        await cleanupStaging()
        if (headScan.code === 'unavailable') {
          releaseConfirmOnFail = true
          return ctx.answer(503, { error: 'antivirus unavailable', code: 'scan_unavailable' })
        }
        return ctx.answer(422, { error: 'file blocked by security scan', code: headScan.code })
      }
      const tailScan = await scanUpload(tailBytes, isZipMagic || isPdf ? 'application/octet-stream' : detectedType)
      if (!tailScan.ok) {
        await cleanupStaging()
        if (tailScan.code === 'unavailable') {
          releaseConfirmOnFail = true
          return ctx.answer(503, { error: 'antivirus unavailable', code: 'scan_unavailable' })
        }
        return ctx.answer(422, { error: 'file blocked by security scan', code: tailScan.code })
      }
    } else if (needsStructuralBuffer || (!ctx.blob.readStream && (clamdEnabled || !isMediaStream))) {
      // PDFs & ZIP/Office archives (<= 100 MiB) require full-buffer structural parsing before ClamAV.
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
    } else if (clamdEnabled || !isMediaStream) {
      // Open R2 stream lazily inside the concurrency-1 ClamAV FIFO so queued scans never idle-timeout R2!
      const scan = await scanUploadStream(
        () => ctx.blob.readStream!(stagingNs, fileStub, stagingLocalPath, pinnedEtag),
        detectedType,
      )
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
        const tailStart = Math.max(MAGIC_INSPECT_BYTES, size - TAIL_INSPECT_BYTES)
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
    } else if (isVid) {
      const POSTER_STREAM_MAX = 64 * 1024 * 1024
      const POSTER_RANGE_BYTES = 4 * 1024 * 1024
      let poster = fullBytes ? await extractVideoPoster(fullBytes, detectedType) : null
      if (!poster && !fullBytes) {
        if (size <= POSTER_STREAM_MAX && ctx.blob.readStream) {
          const stream = await ctx.blob.readStream(stagingNs, fileStub, stagingLocalPath, pinnedEtag).catch(() => null)
          if (stream) poster = await extractVideoPosterFromStream(stream, detectedType, size)
        } else if (ctx.blob.readRange) {
          const prefix = await ctx.blob.readRange(stagingNs, fileStub, stagingLocalPath, 0, Math.min(size - 1, POSTER_RANGE_BYTES - 1), pinnedEtag).catch(() => null)
          if (prefix?.length) poster = await extractVideoPoster(prefix, detectedType)
        }
      }
      if (poster && ctx.storageCap.check(size + poster.bytes.length).ok) {
        if (!finalWidth && poster.width > 0) finalWidth = poster.width
        if (!finalHeight && poster.height > 0) finalHeight = poster.height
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
    if (!ctx.blob.enabled && existsSync(stagingLocalPath)) {
      mkdirSync(dirname(ctx.localPathOf(id)), { recursive: true })
      renameSync(stagingLocalPath, ctx.localPathOf(id))
    } else if (fullBytes) {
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
    if (heldPending && heldPending.state === 'confirming') heldPending.state = 'pending'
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
          ...(uploadId ? { uploadId } : {}),
          state: 'pending',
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
