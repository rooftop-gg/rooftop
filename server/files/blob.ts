// Object storage (S3/R2) adapter with local-disk fallback for Rooftop media and attachments.
import { createHash, createHmac } from 'node:crypto'
import { existsSync, rmSync } from 'node:fs'
import {
  MEDIA_DOWNLOAD_BUCKET_SEC,
  MEDIA_DOWNLOAD_TTL_SEC,
  MEDIA_HOME_BUCKET_SEC,
  MEDIA_HOME_TTL_SEC,
  MEDIA_PLACE_BUCKET_SEC,
  MEDIA_PLACE_TTL_SEC,
  mediaCanonicalPayload,
  quantizeExpiry,
  sanitizeDownloadFilename,
} from '../../shared/media-sign'
import { downloadDisposition, isAudioType, isImageType, isVideoType, type FileRef } from '../../shared/protocol'
import { serveStoredFile } from './range'

export interface BlobConfig {
  endpoint: string
  bucket: string
  accessKeyId: string
  secretAccessKey: string
  publicUrl: string
  /** Optional HMAC-SHA256 secret shared with the media.rooftop.gg Edge Worker for expiring signed CDN URLs. */
  signingKey?: string
}

export interface PresignedPut {
  url: string
  key: string
  headers: Record<string, string>
  expiresAt: number
}

export interface BlobHead {
  exists: boolean
  size: number
  etag?: string
}

export interface MultipartStart {
  uploadId: string
  key: string
}

export interface CompletedPart {
  partNumber: number
  etag: string
}

export interface BlobStore {
  readonly enabled: boolean
  /** True when media URLs are signed via a private Edge Worker (`ROOFTOP_MEDIA_SIGNING_KEY`); false means public unsigned bucket. */
  readonly signedUrlsEnabled?: boolean
  keyOf(namespace: string, file: Pick<FileRef, 'id' | 'type'>): string
  put(namespace: string, file: Pick<FileRef, 'id' | 'type' | 'name'>, bytes: Uint8Array, localPath: string, options?: { allowInlineWav?: boolean }): Promise<void>
  presignPut(namespace: string, file: Pick<FileRef, 'id' | 'type'>, opts: { contentLength: number; contentType: string; expiresSec?: number; now?: Date }): PresignedPut | null
  /** S3/R2 resumable multipart upload primitives for large (> 16 MiB) direct-to-object-storage uploads. */
  createMultipartUpload?(namespace: string, file: Pick<FileRef, 'id' | 'type'>, contentType: string): Promise<MultipartStart | null>
  presignUploadPart?(namespace: string, file: Pick<FileRef, 'id' | 'type'>, opts: { uploadId: string; partNumber: number; contentLength: number; expiresSec?: number; now?: Date }): PresignedPut | null
  completeMultipartUpload?(namespace: string, file: Pick<FileRef, 'id' | 'type'>, uploadId: string, parts: readonly CompletedPart[]): Promise<{ etag?: string }>
  abortMultipartUpload?(namespace: string, file: Pick<FileRef, 'id' | 'type'>, uploadId: string): Promise<void>
  /** Copy a verified staged object to its immutable serving key server-side without re-uploading through origin. */
  promoteStaged?(stagingNamespace: string, targetNamespace: string, file: Pick<FileRef, 'id' | 'type' | 'name'>, localPath: string, options?: { allowInlineWav?: boolean; ifMatchEtag?: string }): Promise<void>
  head(namespace: string, file: Pick<FileRef, 'id' | 'type'>, localPath: string): Promise<BlobHead>
  serve(request: Request, namespace: string, file: Pick<FileRef, 'id' | 'type' | 'name'>, localPath: string, options?: { allowInlineWav?: boolean }): Promise<Response> | Response
  readBytes(namespace: string, file: Pick<FileRef, 'id' | 'type'>, localPath: string, ifMatchEtag?: string): Promise<Uint8Array | null>
  /** Stream an object from R2 or local disk without buffering the full payload in RAM. */
  readStream?(namespace: string, file: Pick<FileRef, 'id' | 'type'>, localPath: string, ifMatchEtag?: string): Promise<ReadableStream<Uint8Array> | null>
  /** Read a bounded inclusive byte range `[start, end]` from object storage or local disk (used for magic-byte inspection). */
  readRange?(namespace: string, file: Pick<FileRef, 'id' | 'type'>, localPath: string, start: number, end: number, ifMatchEtag?: string): Promise<Uint8Array | null>
  remove(namespace: string, file: Pick<FileRef, 'id' | 'type'>, localPath: string): Promise<void>
}

const MIME_EXT: Record<string, string> = {
  'video/mp4': '.mp4',
  'video/webm': '.webm',
  'video/ogg': '.ogv',
  'image/webp': '.webp',
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/gif': '.gif',
  'image/avif': '.avif',
  'audio/webm': '.weba',
  'audio/mp4': '.m4a',
  'audio/ogg': '.ogg',
  'audio/opus': '.opus',
  'audio/mpeg': '.mp3',
  'audio/wav': '.wav',
  'audio/flac': '.flac',
  'audio/aac': '.aac',
  'audio/aiff': '.aiff',
  'application/pdf': '.pdf',
  'application/zip': '.zip',
  'application/gzip': '.gz',
  'application/x-7z-compressed': '.7z',
  'application/json': '.json',
  'text/plain': '.txt',
  'text/markdown': '.md',
  'text/csv': '.csv',
  'model/gltf-binary': '.glb',
  'model/gltf+json': '.gltf',
  'model/obj': '.obj',
  'application/vnd.autodesk.fbx': '.fbx',
  'model/stl': '.stl',
  'model/vnd.usdz+zip': '.usdz',
  'model/ply': '.ply',
  'model/3mf': '.3mf',
  'model/vnd.collada+xml': '.dae',
  'application/x-blender': '.blend',
}

/** Deterministic file extension from verified MIME type so edge CDNs cache media by extension. */
export function mediaExtension(type: string): string {
  const clean = (type || '').split(';')[0]!.trim().toLowerCase()
  return MIME_EXT[clean] ?? '.bin'
}

function cleanNamespace(namespace: string): string {
  return namespace.replace(/^\/+|\/+$/g, '').replace(/[^a-zA-Z0-9/_-]/g, '_') || 'root'
}

export function blobConfigFromEnv(env: Record<string, string | undefined> = process.env): BlobConfig | null {
  const endpoint = (env.ROOFTOP_R2_ENDPOINT ?? '').trim().replace(/\/+$/, '')
  const bucket = (env.ROOFTOP_R2_BUCKET ?? '').trim()
  const accessKeyId = (env.ROOFTOP_R2_ACCESS_KEY_ID ?? '').trim()
  const secretAccessKey = (env.ROOFTOP_R2_SECRET_ACCESS_KEY ?? '').trim()
  const publicUrl = (env.ROOFTOP_R2_PUBLIC_URL ?? '').trim().replace(/\/+$/, '')
  const signingKey = (env.ROOFTOP_MEDIA_SIGNING_KEY ?? '').trim()
  if (!endpoint || !bucket || !accessKeyId || !secretAccessKey || !publicUrl) return null
  return { endpoint, bucket, accessKeyId, secretAccessKey, publicUrl, ...(signingKey ? { signingKey } : {}) }
}

const sha256Hex = (data: string | Uint8Array): string => createHash('sha256').update(data).digest('hex')
const hmac = (key: string | Buffer, data: string): Buffer => createHmac('sha256', key).update(data).digest()

function encodePath(path: string): string {
  return path.split('/').map((seg) => encodeURIComponent(seg)).join('/')
}

/** Strict RFC 3986 percent-encoding required by AWS SigV4 canonical query strings. */
function awsEncode(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
}

/**
 * Generates an AWS SigV4 query-string presigned PUT URL bound strictly to `contentLength` and
 * `contentType` so clients stream encrypted media straight to R2 without touching VPS bandwidth.
 */
export function buildPresignedPutUrl(
  cfg: BlobConfig,
  key: string,
  opts: { contentLength: number; contentType: string; expiresSec?: number; now?: Date },
): PresignedPut {
  const now = opts.now ?? new Date()
  const expiresSec = Math.max(30, Math.min(900, Math.round(opts.expiresSec ?? 120)))
  const url = new URL(`${cfg.endpoint}/${encodeURIComponent(cfg.bucket)}/${encodePath(key)}`)
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '')
  const dateStamp = amzDate.slice(0, 8)
  const scope = `${dateStamp}/auto/s3/aws4_request`

  const contentLength = String(Math.max(1, Math.floor(opts.contentLength)))
  const contentType = (opts.contentType || 'application/octet-stream').trim()
  const headers: Record<string, string> = {
    'content-length': contentLength,
    'content-type': contentType,
    host: url.host,
  }
  const sortedHeaderKeys = Object.keys(headers).sort()
  const canonicalHeaders = sortedHeaderKeys.map((k) => `${k}:${headers[k]}\n`).join('')
  const signedHeaders = sortedHeaderKeys.join(';')

  const queryParams: [string, string][] = [
    ['X-Amz-Algorithm', 'AWS4-HMAC-SHA256'],
    ['X-Amz-Credential', `${cfg.accessKeyId}/${scope}`],
    ['X-Amz-Date', amzDate],
    ['X-Amz-Expires', String(expiresSec)],
    ['X-Amz-SignedHeaders', signedHeaders],
  ]
  queryParams.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  const canonicalQuery = queryParams.map(([k, v]) => `${awsEncode(k)}=${awsEncode(v)}`).join('&')
  const canonicalRequest = ['PUT', url.pathname, canonicalQuery, canonicalHeaders, signedHeaders, 'UNSIGNED-PAYLOAD'].join('\n')
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256Hex(canonicalRequest)].join('\n')

  const kDate = hmac(`AWS4${cfg.secretAccessKey}`, dateStamp)
  const kRegion = hmac(kDate, 'auto')
  const kService = hmac(kRegion, 's3')
  const kSigning = hmac(kService, 'aws4_request')
  const signature = createHmac('sha256', kSigning).update(stringToSign).digest('hex')

  return {
    url: `${url.origin}${url.pathname}?${canonicalQuery}&X-Amz-Signature=${signature}`,
    key,
    headers: {
      'content-type': contentType,
      'content-length': contentLength,
    },
    expiresAt: now.getTime() + expiresSec * 1000,
  }
}

/** Generates an AWS SigV4 presigned PUT URL for a single S3/R2 multipart UploadPart request. */
export function buildPresignedPartUrl(
  cfg: BlobConfig,
  key: string,
  opts: { uploadId: string; partNumber: number; contentLength: number; expiresSec?: number; now?: Date },
): PresignedPut {
  const now = opts.now ?? new Date()
  const expiresSec = Math.max(30, Math.min(900, Math.round(opts.expiresSec ?? 900)))
  const url = new URL(`${cfg.endpoint}/${encodeURIComponent(cfg.bucket)}/${encodePath(key)}`)
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '')
  const dateStamp = amzDate.slice(0, 8)
  const scope = `${dateStamp}/auto/s3/aws4_request`

  const contentLength = String(Math.max(1, Math.floor(opts.contentLength)))
  const headers: Record<string, string> = {
    'content-length': contentLength,
    host: url.host,
  }
  const sortedHeaderKeys = Object.keys(headers).sort()
  const canonicalHeaders = sortedHeaderKeys.map((k) => `${k}:${headers[k]}\n`).join('')
  const signedHeaders = sortedHeaderKeys.join(';')

  const queryParams: [string, string][] = [
    ['X-Amz-Algorithm', 'AWS4-HMAC-SHA256'],
    ['X-Amz-Credential', `${cfg.accessKeyId}/${scope}`],
    ['X-Amz-Date', amzDate],
    ['X-Amz-Expires', String(expiresSec)],
    ['X-Amz-SignedHeaders', signedHeaders],
    ['partNumber', String(Math.max(1, Math.floor(opts.partNumber)))],
    ['uploadId', opts.uploadId],
  ]
  queryParams.sort(([a, av], [b, bv]) => (a < b ? -1 : a > b ? 1 : av < bv ? -1 : av > bv ? 1 : 0))
  const canonicalQuery = queryParams.map(([k, v]) => `${awsEncode(k)}=${awsEncode(v)}`).join('&')
  const canonicalRequest = ['PUT', url.pathname, canonicalQuery, canonicalHeaders, signedHeaders, 'UNSIGNED-PAYLOAD'].join('\n')
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256Hex(canonicalRequest)].join('\n')

  const kDate = hmac(`AWS4${cfg.secretAccessKey}`, dateStamp)
  const kRegion = hmac(kDate, 'auto')
  const kService = hmac(kRegion, 's3')
  const kSigning = hmac(kService, 'aws4_request')
  const signature = createHmac('sha256', kSigning).update(stringToSign).digest('hex')

  return {
    url: `${url.origin}${url.pathname}?${canonicalQuery}&X-Amz-Signature=${signature}`,
    key,
    headers: { 'content-length': contentLength },
    expiresAt: now.getTime() + expiresSec * 1000,
  }
}

/** Minimal AWS SigV4 request signer for S3/R2 PUT/POST/GET/HEAD/DELETE with optional canonical query params. */
async function signedRequest(
  cfg: BlobConfig,
  method: 'PUT' | 'POST' | 'GET' | 'HEAD' | 'DELETE',
  key: string,
  extraHeaders: Record<string, string> = {},
  body?: Uint8Array,
  signal?: AbortSignal,
  queryParams: readonly [string, string][] = [],
): Promise<Response> {
  const url = new URL(`${cfg.endpoint}/${encodeURIComponent(cfg.bucket)}/${encodePath(key)}`)
  const now = new Date()
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '')
  const dateStamp = amzDate.slice(0, 8)
  const payloadHash = body ? sha256Hex(body) : 'UNSIGNED-PAYLOAD'

  const headers: Record<string, string> = {
    host: url.host,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
  }
  for (const [k, v] of Object.entries(extraHeaders)) {
    if (v) headers[k.toLowerCase()] = v.trim()
  }

  const sortedQuery = [...queryParams].sort(([a, av], [b, bv]) => (a < b ? -1 : a > b ? 1 : av < bv ? -1 : av > bv ? 1 : 0))
  const canonicalQuery = sortedQuery.map(([k, v]) => `${awsEncode(k)}=${awsEncode(v)}`).join('&')
  const sortedKeys = Object.keys(headers).sort()
  const canonicalHeaders = sortedKeys.map((k) => `${k}:${headers[k]}\n`).join('')
  const signedHeaders = sortedKeys.join(';')
  const canonicalRequest = [method, url.pathname, canonicalQuery, canonicalHeaders, signedHeaders, payloadHash].join('\n')
  const scope = `${dateStamp}/auto/s3/aws4_request`
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256Hex(canonicalRequest)].join('\n')

  const kDate = hmac(`AWS4${cfg.secretAccessKey}`, dateStamp)
  const kRegion = hmac(kDate, 'auto')
  const kService = hmac(kRegion, 's3')
  const kSigning = hmac(kService, 'aws4_request')
  const signature = createHmac('sha256', kSigning).update(stringToSign).digest('hex')

  const fetchHeaders: Record<string, string> = {}
  for (const k of sortedKeys) if (k !== 'host') fetchHeaders[k] = headers[k]!
  fetchHeaders.authorization = `AWS4-HMAC-SHA256 Credential=${cfg.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`

  const fullUrl = canonicalQuery ? `${url.origin}${url.pathname}?${canonicalQuery}` : url.toString()
  return fetch(fullUrl, {
    method,
    headers: fetchHeaders,
    ...(body ? { body: Buffer.from(body) } : {}),
    signal: signal ?? AbortSignal.timeout(60_000),
  })
}

// Single byte range only: multi-range requests can trigger multipart/byteranges bodies that would clash with Content-Type: file.type.
const VALID_RANGE = /^bytes=(?:\d+-\d*|\d*-\d+)$/i

/** Mint an HMAC-SHA256 expiring Edge Worker URL (`media.rooftop.gg`) bound to key, expiry, download flag, and filename. */
export function signMediaEdgeUrl(
  cfg: Pick<BlobConfig, 'publicUrl' | 'signingKey'>,
  namespace: string,
  key: string,
  opts: { forceDownload: boolean; filename?: string; nowSec?: number },
): { url: string; cacheControl: string } {
  const signingKey = cfg.signingKey?.trim()
  if (!signingKey) throw new Error('missing media signing key')
  const nowSec = opts.nowSec ?? Math.floor(Date.now() / 1000)
  const isHome = cleanNamespace(namespace) === 'home'
  const dl = opts.forceDownload
  const ex = dl
    ? quantizeExpiry(nowSec, MEDIA_DOWNLOAD_TTL_SEC, MEDIA_DOWNLOAD_BUCKET_SEC)
    : isHome
      ? quantizeExpiry(nowSec, MEDIA_HOME_TTL_SEC, MEDIA_HOME_BUCKET_SEC)
      : quantizeExpiry(nowSec, MEDIA_PLACE_TTL_SEC, MEDIA_PLACE_BUCKET_SEC)
  const ext = key.includes('.') ? key.slice(key.lastIndexOf('.')) : '.bin'
  const fn = dl ? (sanitizeDownloadFilename(opts.filename ?? '') || `file${ext}`) : ''
  const hm = createHmac('sha256', signingKey).update(mediaCanonicalPayload(key, ex, dl, fn)).digest('base64url')
  const params = new URLSearchParams({ ex: String(ex) })
  if (dl) {
    params.set('dl', '1')
    params.set('fn', fn)
  }
  params.set('hm', hm)
  const cacheControl = dl ? 'no-store' : isHome ? 'private, max-age=600' : 'public, max-age=3600'
  return { url: `${cfg.publicUrl}/${key}?${params.toString()}`, cacheControl }
}

export function openBlobStore(config: BlobConfig | null = blobConfigFromEnv()): BlobStore {
  const keyOf = (namespace: string, file: Pick<FileRef, 'id' | 'type'>): string =>
    `${cleanNamespace(namespace)}/${file.id}${mediaExtension(file.type)}`

  return {
    enabled: !!config,
    signedUrlsEnabled: Boolean(config?.signingKey),
    keyOf,

    presignPut(namespace, file, opts) {
      if (!config) return null
      return buildPresignedPutUrl(config, keyOf(namespace, file), opts)
    },

    async createMultipartUpload(namespace, file, contentType) {
      if (!config) return null
      const key = keyOf(namespace, file)
      const res = await signedRequest(
        config,
        'POST',
        key,
        { 'content-type': (contentType || 'application/octet-stream').trim() },
        new Uint8Array(0),
        undefined,
        [['uploads', '']],
      )
      const xml = await res.text().catch(() => '')
      if (!res.ok) throw new Error(`multipart create failed (${res.status}): ${xml.slice(0, 160)}`)
      const match = /<UploadId>([^<]+)<\/UploadId>/i.exec(xml)
      if (!match?.[1]) throw new Error('multipart create missing UploadId')
      return { uploadId: match[1].trim(), key }
    },

    presignUploadPart(namespace, file, opts) {
      if (!config) return null
      return buildPresignedPartUrl(config, keyOf(namespace, file), opts)
    },

    async completeMultipartUpload(namespace, file, uploadId, parts) {
      if (!config) throw new Error('object storage disabled')
      const key = keyOf(namespace, file)
      const ordered = [...parts].sort((a, b) => a.partNumber - b.partNumber)
      const escapeXml = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
      const bodyXml = `<CompleteMultipartUpload>${ordered.map((p) => `<Part><PartNumber>${Math.floor(p.partNumber)}</PartNumber><ETag>${escapeXml(p.etag)}</ETag></Part>`).join('')}</CompleteMultipartUpload>`
      const body = new TextEncoder().encode(bodyXml)
      const res = await signedRequest(
        config,
        'POST',
        key,
        { 'content-type': 'application/xml' },
        body,
        undefined,
        [['uploadId', uploadId]],
      )
      const xml = await res.text().catch(() => '')
      if (!res.ok) throw new Error(`multipart complete failed (${res.status}): ${xml.slice(0, 160)}`)
      const etagMatch = /<ETag>([^<]+)<\/ETag>/i.exec(xml)
      const etag = etagMatch?.[1]?.replace(/&quot;/g, '"').trim()
      return etag ? { etag } : {}
    },

    async abortMultipartUpload(namespace, file, uploadId) {
      if (!config) return
      try {
        await signedRequest(config, 'DELETE', keyOf(namespace, file), {}, undefined, undefined, [['uploadId', uploadId]])
      } catch {
        // Best-effort abort so orphan multipart cleanup never throws.
      }
    },

    async promoteStaged(stagingNamespace, targetNamespace, file, localPath, options) {
      if (!config) return
      const srcKey = keyOf(stagingNamespace, file)
      const dstKey = keyOf(targetNamespace, file)
      const inlineMedia = isImageType(file.type) || isVideoType(file.type) || isAudioType(file.type) || (!!options?.allowInlineWav && file.type === 'audio/wav')
      const disposition = downloadDisposition(file.name ?? '', file.type, inlineMedia ? 'inline' : 'attachment')
      const res = await signedRequest(
        config,
        'PUT',
        dstKey,
        {
          'x-amz-copy-source': `/${encodeURIComponent(config.bucket)}/${encodePath(srcKey)}`,
          ...(options?.ifMatchEtag ? { 'x-amz-copy-source-if-match': options.ifMatchEtag } : {}),
          'x-amz-metadata-directive': 'REPLACE',
          'content-type': file.type,
          'cache-control': 'public, max-age=31536000, immutable',
          'content-disposition': disposition,
        },
      )
      if (!res.ok) {
        const detail = await res.text().catch(() => '')
        throw new Error(`object storage copy failed (${res.status}): ${detail.slice(0, 160)}`)
      }
      // Best-effort local path cleanup is handled by caller's staging remove; unused param kept for interface parity.
      void localPath
    },

    async head(namespace, file, localPath) {
      if (!config) {
        if (!existsSync(localPath)) return { exists: false, size: 0 }
        return { exists: true, size: Bun.file(localPath).size }
      }
      try {
        const res = await signedRequest(config, 'HEAD', keyOf(namespace, file))
        void res.body?.cancel().catch(() => {})
        if (!res.ok) return { exists: false, size: 0 }
        const size = Number(res.headers.get('content-length') ?? 0)
        const etag = res.headers.get('etag')?.trim() || undefined
        return { exists: true, size: Number.isFinite(size) && size >= 0 ? size : 0, ...(etag ? { etag } : {}) }
      } catch {
        return { exists: false, size: 0 }
      }
    },

    async put(namespace, file, bytes, localPath, options) {
      if (!config) {
        await Bun.write(localPath, bytes)
        return
      }
      const key = keyOf(namespace, file)
      const inlineMedia = isImageType(file.type) || isVideoType(file.type) || isAudioType(file.type) || (!!options?.allowInlineWav && file.type === 'audio/wav')
      const disposition = downloadDisposition(file.name ?? '', file.type, inlineMedia ? 'inline' : 'attachment')
      const res = await signedRequest(
        config,
        'PUT',
        key,
        {
          'content-type': file.type,
          'cache-control': 'public, max-age=31536000, immutable',
          'content-disposition': disposition,
        },
        bytes,
      )
      if (!res.ok) {
        const detail = await res.text().catch(() => '')
        throw new Error(`object storage upload failed (${res.status}): ${detail.slice(0, 160)}`)
      }
    },

    async serve(request, namespace, file, localPath, options) {
      if (!config) {
        return serveStoredFile(request, localPath, file, options)
      }
      const key = keyOf(namespace, file)
      const forceDownload = new URL(request.url).searchParams.get('download') === '1'
      // SOTA Edge Worker path: mint an expiring HMAC-SHA256 URL on media.rooftop.gg for both inline and ?download=1
      // so the R2 bucket stays private and forced downloads stream straight from Cloudflare Edge with zero origin bandwidth.
      if (config.signingKey) {
        const signed = signMediaEdgeUrl(config, namespace, key, { forceDownload, filename: file.name })
        return new Response(null, {
          status: 302,
          headers: {
            Location: signed.url,
            'Cache-Control': signed.cacheControl,
            'Access-Control-Allow-Origin': '*',
            'Cross-Origin-Resource-Policy': 'cross-origin',
          },
        })
      }
      if (forceDownload) {
        // Fallback when no Edge Worker signing key is configured (e.g. self-hosted S3 with IP-locked credentials):
        // stream forced downloads through the server with connect + per-chunk idle timeouts (never cutting active slow streams).
        const upstreamMethod = request.method === 'HEAD' ? 'HEAD' : 'GET'
        const extraHeaders: Record<string, string> = {}
        const rawRange = request.headers.get('range')?.trim()
        if (rawRange && VALID_RANGE.test(rawRange)) extraHeaders.range = rawRange

        const controller = new AbortController()
        const onClientAbort = (): void => controller.abort()
        let idleTimer: ReturnType<typeof setTimeout> | null = setTimeout(() => controller.abort(), 30_000)
        const cleanup = (): void => {
          if (idleTimer) { clearTimeout(idleTimer); idleTimer = null }
          request.signal.removeEventListener('abort', onClientAbort)
        }
        const bumpIdle = (): void => {
          if (idleTimer) clearTimeout(idleTimer)
          idleTimer = setTimeout(() => controller.abort(), 60_000)
        }
        controller.signal.addEventListener('abort', cleanup, { once: true })
        if (request.signal.aborted) {
          controller.abort()
        } else {
          request.signal.addEventListener('abort', onClientAbort, { once: true })
        }
        let upstream: Response
        try {
          upstream = await signedRequest(config, upstreamMethod, key, extraHeaders, undefined, controller.signal)
        } catch {
          cleanup()
          if (existsSync(localPath)) return serveStoredFile(request, localPath, file, options)
          return new Response('Storage unavailable', { status: 502 })
        }

        if (upstream.status === 404) {
          cleanup()
          void upstream.body?.cancel().catch(() => {})
          if (existsSync(localPath)) return serveStoredFile(request, localPath, file, options)
          return new Response('Not found', { status: 404 })
        }
        if (upstream.status === 416) {
          cleanup()
          void upstream.body?.cancel().catch(() => {})
          const errHeaders: Record<string, string> = {
            'Cache-Control': 'no-store',
            'Access-Control-Allow-Origin': '*',
            'Cross-Origin-Resource-Policy': 'cross-origin',
          }
          const cr = upstream.headers.get('content-range')
          if (cr) errHeaders['Content-Range'] = cr
          return new Response(null, { status: 416, headers: errHeaders })
        }
        if (!upstream.ok) {
          cleanup()
          void upstream.body?.cancel().catch(() => {})
          return new Response('Storage unavailable', { status: 502 })
        }

        const disposition = downloadDisposition(file.name ?? '', file.type, 'attachment')
        const headers: Record<string, string> = {
          'Content-Type': file.type,
          'Content-Disposition': disposition,
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges, Content-Disposition, ETag',
          'Cross-Origin-Resource-Policy': 'cross-origin',
        }
        for (const h of ['content-length', 'content-range', 'accept-ranges', 'etag', 'last-modified']) {
          const val = upstream.headers.get(h)
          if (val) headers[h] = val
        }
        if (upstreamMethod === 'HEAD' || !upstream.body) {
          cleanup()
          void upstream.body?.cancel().catch(() => {})
          return new Response(null, { status: upstream.status, headers })
        }
        bumpIdle()
        const trackedBody = upstream.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
          transform(chunk, ctrl) {
            bumpIdle()
            ctrl.enqueue(chunk)
          },
          flush() { cleanup() },
        }))
        return new Response(trackedBody, { status: upstream.status, headers })
      }
      return new Response(null, {
        status: 302,
        headers: {
          Location: `${config.publicUrl}/${key}`,
          'Cache-Control': 'public, max-age=3600',
          'Access-Control-Allow-Origin': '*',
          'Cross-Origin-Resource-Policy': 'cross-origin',
        },
      })
    },

    async readBytes(namespace, file, localPath, ifMatchEtag) {
      if (existsSync(localPath)) {
        return Bun.file(localPath).bytes().catch(() => null)
      }
      if (!config) return null
      try {
        const res = await signedRequest(config, 'GET', keyOf(namespace, file), ifMatchEtag ? { 'if-match': ifMatchEtag } : {})
        if (!res.ok) return null
        return new Uint8Array(await res.arrayBuffer())
      } catch {
        return null
      }
    },

    async readStream(namespace, file, localPath, ifMatchEtag) {
      if (existsSync(localPath)) {
        return Bun.file(localPath).stream()
      }
      if (!config) return null
      try {
        const res = await signedRequest(
          config,
          'GET',
          keyOf(namespace, file),
          ifMatchEtag ? { 'if-match': ifMatchEtag } : {},
          undefined,
          AbortSignal.timeout(180_000),
        )
        if (!res.ok || !res.body) {
          void res.body?.cancel().catch(() => {})
          return null
        }
        return res.body
      } catch {
        return null
      }
    },

    async readRange(namespace, file, localPath, start, end, ifMatchEtag) {
      const from = Math.max(0, Math.floor(start))
      const to = Math.max(from, Math.floor(end))
      if (existsSync(localPath)) {
        return Bun.file(localPath).slice(from, to + 1).bytes().catch(() => null)
      }
      if (!config) return null
      try {
        const res = await signedRequest(config, 'GET', keyOf(namespace, file), {
          range: `bytes=${from}-${to}`,
          ...(ifMatchEtag ? { 'if-match': ifMatchEtag } : {}),
        })
        if (!res.ok && res.status !== 206) return null
        return new Uint8Array(await res.arrayBuffer())
      } catch {
        return null
      }
    },

    async remove(namespace, file, localPath) {
      rmSync(localPath, { force: true })
      if (!config) return
      try {
        await signedRequest(config, 'DELETE', keyOf(namespace, file))
      } catch {
        // Best-effort remote cleanup so deletion never fails the caller.
      }
    },
  }
}

let inflightUploadBytes = 0

/**
 * Global RAM guard across concurrent HTTP uploads (rooms + DMs) so burst uploads cannot OOM the server.
 * Reserves `estimatedBytes` (clamped to >= 1) against `limitBytes`; returns a release callback or null if full.
 */
export function acquireUploadSlot(estimatedBytes: number, limitBytes: number): (() => void) | null {
  const reserve = Math.max(1, Math.min(limitBytes, Math.ceil(estimatedBytes || 1)))
  if (inflightUploadBytes + reserve > limitBytes) return null
  inflightUploadBytes += reserve
  let released = false
  return () => {
    if (released) return
    released = true
    inflightUploadBytes = Math.max(0, inflightUploadBytes - reserve)
  }
}
