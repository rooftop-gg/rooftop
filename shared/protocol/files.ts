/** Files sent in a message: what may be sent, how big, how it is named and shown. */

/** Default max file size per attachment on hosted & self-hosted servers (1100 MiB, 1.1 GB). */
export const UPLOAD_MAX = 1100 * 1024 * 1024

/** Bounds (in MiB) for operator-configured per-file upload limits on self-hosted servers (`ROOFTOP_UPLOAD_MAX_MB`). */
export const UPLOAD_LIMIT_MIN_MB = 1
export const UPLOAD_LIMIT_MAX_MB = 10_240
export const UPLOAD_LIMIT_DEFAULT_MB = 1100

/** Max size for one-shot client-side AES-256-GCM encrypted attachments (prevents browser/mobile OOM). */
export const UPLOAD_E2EE_MAX = 100 * 1024 * 1024

/** Backwards-compatible alias for `UPLOAD_E2EE_MAX`. */
export const UPLOAD_STANDARD_MAX = UPLOAD_E2EE_MAX

/** Maximum HTTP body accepted on the single-request POST fallback (kept at 100 MiB for reverse-proxy/RAM safety; files >= 16 MiB stream in 8 MiB multipart chunks). */
export const UPLOAD_POST_MAX = 100 * 1024 * 1024

/** Files above this size negotiate resumable 8 MiB multipart uploads (both direct-to-R2 and local-disk self-hosted). */
export const UPLOAD_MULTIPART_THRESHOLD = 16 * 1024 * 1024

/** Resumable multipart part size (8 MiB >= S3/R2 5 MiB minimum; 1100 MiB = 138 parts). */
export const UPLOAD_PART_SIZE = 8 * 1024 * 1024

/** One file at the limit, with room for a few small ones around it. */
export const UPLOAD_MEMBER_BYTES_10M = 1200 * 1024 * 1024

/** Two files at the limit in a day; the 30-day budget below is what bounds storage. */
export const UPLOAD_MEMBER_BYTES_24H = 3 * 1024 * 1024 * 1024

export const UPLOAD_MEMBER_BYTES_30D = 10 * 1024 * 1024 * 1024

export const UPLOAD_INFLIGHT_MAX = 128 * 1024 * 1024

export const FILES_MAX = 10

export const FILE_NAME_MAX = 120

export const FILE_ALT_MAX = 1000

/** Effective per-file byte limit enforced by server and clients:
 * - Public files (all types, from day one): `serverMaxBytes` (default 1100 MiB; operator-configurable on self-hosted).
 * - Encrypted E2EE files: capped at `min(serverMaxBytes, 100 MiB)` for one-shot AES-256-GCM memory safety.
 * - Single-request non-multipart POST fallback: capped at `min(serverMaxBytes, 100 MiB)` (larger files use 8 MiB multipart).
 */
export function maxUploadBytesFor(opts: {
  serverMaxBytes?: number
  encrypted?: boolean
  direct?: boolean
} = {}): number {
  const base = typeof opts.serverMaxBytes === 'number' && Number.isFinite(opts.serverMaxBytes) && opts.serverMaxBytes > 0
    ? Math.floor(opts.serverMaxBytes)
    : UPLOAD_MAX
  if (opts.encrypted) return Math.min(base, UPLOAD_E2EE_MAX)
  if (opts.direct === false) return Math.min(base, UPLOAD_POST_MAX)
  return base
}

/** Clean optional attachment alt-text description, clamped to FILE_ALT_MAX. */
export const cleanFileAlt = (raw: unknown): string | undefined => {
  if (typeof raw !== 'string') return undefined
  const cleaned = raw.replace(/[\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, FILE_ALT_MAX)
  return cleaned || undefined
}

/** Discord-compatible spoiler filename prefix detection (`SPOILER_...`). */
export const isSpoilerFileName = (name: string | undefined): boolean =>
  typeof name === 'string' && name.startsWith('SPOILER_')

/** Whether a MIME type is a picture shown inline in a message. */
export const isImageType = (type: string): boolean => type.startsWith('image/')

/** Whether a MIME type is a video playable inline in a message. */
export const isVideoType = (type: string): boolean => type === 'video/mp4' || type === 'video/webm' || type === 'video/ogg' || type === 'video/quicktime'

/** Whether a MIME type is an audio clip/recording playable inline in a message. */
export const isAudioType = (type: string): boolean =>
  type === 'audio/webm'
  || type === 'audio/ogg'
  || type === 'audio/opus'
  || type === 'audio/mpeg'
  || type === 'audio/mp4'
  || type === 'audio/x-m4a'
  || type === 'audio/flac'
  || type === 'audio/aac'
  || type === 'audio/wav'
  || type === 'audio/x-wav'
  || type === 'audio/aiff'
  || type === 'audio/x-aiff'

/** Whether a MIME type is a 3D model attachment. */
export const isModel3dType = (type: string): boolean => type.startsWith('model/') || type === 'application/x-blender' || type === 'application/vnd.autodesk.fbx'

/** Safe non-image attachment extensions accepted alongside magic-byte or UTF-8 validation on the server. */
export const ATTACHMENT_EXTENSIONS = new Set([
  'pdf', 'zip', 'gz', 'tgz', '7z',
  'docx', 'xlsx', 'pptx',
  'txt', 'md', 'csv', 'tsv', 'json', 'log', 'yaml', 'yml', 'toml', 'ini', 'cfg', 'conf',
  'mp4', 'mov', 'm4v', 'webm', 'mkv', 'ogv', 'weba', 'm4a', 'mp3', 'ogg', 'oga', 'opus', 'aac', 'flac', 'wav', 'aif', 'aiff',
  'glb', 'gltf', 'obj', 'fbx', 'stl', 'usdz', 'ply', '3mf', 'dae', 'blend',
])

/** File picker `accept` list for chat attachments (images plus safe documents, archives, media clips, and 3D models). */
export const ATTACHMENT_ACCEPT = 'image/*,video/*,audio/*,.pdf,.zip,.gz,.tgz,.7z,.docx,.xlsx,.pptx,.txt,.md,.csv,.tsv,.json,.log,.yaml,.yml,.toml,.mp4,.mov,.m4v,.webm,.mkv,.ogv,.weba,.m4a,.mp3,.ogg,.oga,.opus,.aac,.flac,.wav,.aif,.aiff,.glb,.gltf,.obj,.fbx,.stl,.usdz,.ply,.3mf,.dae,.blend'

/** Clean attachment filename: basename only, no control chars, clamped to FILE_NAME_MAX while keeping the extension. */
export function cleanFileName(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  const base = raw.split(/[\\/]/).pop() ?? ''
  const cleaned = base.replace(/[\x00-\x1f\x7f]/g, '').replace(/\s+/g, ' ').trim()
  if (!cleaned || cleaned === '.' || cleaned === '..') return ''
  if (cleaned.length <= FILE_NAME_MAX) return cleaned
  const dot = cleaned.lastIndexOf('.')
  if (dot > 0 && cleaned.length - dot <= 12) {
    const ext = cleaned.slice(dot)
    return `${cleaned.slice(0, FILE_NAME_MAX - ext.length)}${ext}`
  }
  return cleaned.slice(0, FILE_NAME_MAX)
}

/** A picture's name with the ending of what it is now: a photo made smaller before it leaves may change kind on the way. */
export function pictureName(name: string, type: string): string {
  const now = ({ 'image/png': ['png'], 'image/jpeg': ['jpg', 'jpeg'], 'image/gif': ['gif'], 'image/webp': ['webp'], 'image/avif': ['avif'] } as Record<string, string[]>)[type]
  return !now || now.includes(fileExt(name)) ? name : `${name.replace(/\.[a-z0-9]{1,5}$/i, '')}.${now[0]}`
}

/** Lowercase file extension without the leading dot. */
export function fileExt(name: string): string {
  const clean = cleanFileName(name)
  const dot = clean.lastIndexOf('.')
  return dot > 0 && dot < clean.length - 1 ? clean.slice(dot + 1).toLowerCase() : ''
}

/** Whether a File (by MIME type or extension) may be attached in chat. */
const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp'])

const ALLOWED_MEDIA_MIMES = new Set([
  'video/mp4', 'video/webm', 'video/quicktime', 'video/ogg', 'video/x-m4v', 'video/x-matroska',
  'audio/mpeg', 'audio/mp4', 'audio/x-m4a', 'audio/webm', 'audio/ogg', 'audio/opus', 'audio/aac', 'audio/flac', 'audio/wav', 'audio/x-wav', 'audio/aiff', 'audio/x-aiff',
])

export function canAttachFile(file: { type?: string; name?: string }): boolean {
  const type = (file.type ?? '').toLowerCase().split(';')[0]!.trim()
  if (type === 'image/png' || type === 'image/jpeg' || type === 'image/gif' || type === 'image/webp') return true
  if (type.startsWith('image/') && type !== 'image/svg+xml') return true
  if (type === 'application/pdf') return true
  if (isModel3dType(type)) return true
  if (ALLOWED_MEDIA_MIMES.has(type)) return true
  const ext = fileExt(file.name ?? '')
  return !!ext && (IMAGE_EXTENSIONS.has(ext) || ATTACHMENT_EXTENSIONS.has(ext))
}

/** Short uppercase badge for a non-image attachment (PDF, ZIP, DOCX, BLEND, TXT…). */
export function fileBadge(file: Pick<FileRef, 'type' | 'name'>): string {
  const ext = fileExt(file.name ?? '')
  if (ext) return ext.slice(0, 5).toUpperCase()
  if (file.type === 'application/pdf') return 'PDF'
  if (file.type === 'application/zip') return 'ZIP'
  if (file.type === 'application/json') return 'JSON'
  if (isModel3dType(file.type)) return '3D'
  if (file.type.startsWith('text/')) return 'TXT'
  if (file.type.startsWith('video/')) return 'VID'
  if (file.type.startsWith('audio/')) return 'AUD'
  return 'DOC'
}

/** Human-readable file size in French (o, Ko, Mo) or English (B, KB, MB). */
export function formatFileSize(bytes: number, lang: 'fr' | 'en'): string {
  if (!bytes || bytes < 0) return ''
  const units = lang === 'fr' ? ['o', 'Ko', 'Mo', 'Go'] : ['B', 'KB', 'MB', 'GB']
  if (bytes < 1024) return `${bytes} ${units[0]}`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} ${units[1]}`
  return `${(bytes / (1024 * 1024)).toFixed(1)} ${units[2]}`
}

/** Safe Content-Disposition header for non-image downloads: ASCII fallback + RFC 5987 UTF-8 filename. */
export function downloadDisposition(name: string, type: string, mode: 'attachment' | 'inline' = 'attachment'): string {
  const ext = type === 'application/pdf' ? 'pdf'
    : type === 'application/zip' ? 'zip'
      : type === 'video/webm' ? 'webm'
        : type === 'video/mp4' ? 'mp4'
          : type === 'video/quicktime' ? 'mov'
            : type === 'video/ogg' ? 'ogv'
              : type === 'audio/webm' ? 'weba'
                : type === 'audio/mp4' ? 'm4a'
                  : type === 'audio/ogg' ? 'ogg'
                    : type === 'audio/opus' ? 'opus'
                      : type === 'audio/mpeg' ? 'mp3'
                        : type === 'audio/flac' ? 'flac'
                          : type === 'audio/aac' ? 'aac'
                            : (type === 'audio/wav' || type === 'audio/x-wav') ? 'wav'
                              : (type === 'audio/aiff' || type === 'audio/x-aiff') ? 'aiff'
                          : type === 'model/gltf-binary' ? 'glb'
                            : type === 'model/gltf+json' ? 'gltf'
                              : type === 'model/obj' ? 'obj'
                                : type === 'application/vnd.autodesk.fbx' ? 'fbx'
                                  : type === 'model/stl' ? 'stl'
                                    : type === 'model/vnd.usdz+zip' ? 'usdz'
                                      : type === 'model/ply' ? 'ply'
                                        : type === 'model/3mf' ? '3mf'
                                          : type === 'model/vnd.collada+xml' ? 'dae'
                                            : type === 'application/x-blender' ? 'blend'
                                              : type.startsWith('application/json') ? 'json'
                                                : type.startsWith('text/') ? 'txt' : 'bin'
  const clean = cleanFileName(name) || `rooftop-file.${ext}`
  const ascii = clean.replace(/[^\x20-\x7e]/g, '_').replace(/["\\;]/g, '_')
  return `${mode}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(clean)}`
}

/** A file kept by the server, served at `/files/<id>`: a picture (with dimensions) or a document (with name and size). */
export interface FileRef {
  id: string
  type: string
  width: number
  height: number
  name?: string
  size?: number
  /** Hide behind a spoiler blur until clicked (auto-detected from `SPOILER_` filename or user toggle). */
  spoiler?: boolean
  /** Accessible description shown via an ALT badge & tooltip. */
  alt?: string
  /** Optional server-generated JPEG poster image file id for video attachments (served at `/files/<poster>` or `/home/files/<poster>`). */
  poster?: string
  /** True when stored bytes are client-side AES-256-GCM ciphertext (`application/octet-stream`); key travels inside E2EE message. */
  encrypted?: true
}

/** Optional per-file metadata attached on `say` (keyed by uploaded file id). */
export interface FileAttachmentMeta {
  spoiler?: boolean
  alt?: string
  /** The name of a picture, said by who sends it: the same bytes are kept once for everyone, under nobody's name. */
  name?: string
}

/** Sanitize untrusted per-file spoiler/alt/name metadata map from `say`. */
export function cleanFileMeta(raw: unknown): Record<string, FileAttachmentMeta> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out: Record<string, FileAttachmentMeta> = {}
  for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!id || id.length > 128 || !value || typeof value !== 'object') continue
    const v = value as Record<string, unknown>
    const spoiler = v.spoiler === true ? true : undefined
    const alt = cleanFileAlt(v.alt)
    const name = cleanFileName(v.name)
    if (spoiler || alt || name) out[id] = { ...(spoiler ? { spoiler } : {}), ...(alt ? { alt } : {}), ...(name ? { name } : {}) }
  }
  return out
}
