/**
 * Single canonical, reusable Rooftop Avatar component (Web & Mobile).
 *
 * Guarantees:
 * - Cross-server URL deduplication for content-addressed 32-hex Rooftop file IDs across
 *   `new.rooftop.gg` and hosted `*.rooftop.gg` spaces (while strictly isolating third-party hosts).
 * - Zero Flash-of-Wrong-Avatar (FOWA): custom user photos and custom webhook logos NEVER flash a
 *   wrong default anime portrait or generic rocket/zap icon while loading.
 * - Instant 0 ms paint on DOM re-mounts (e.g. live `#deploys` workflow PATCH updates) once loaded.
 * - Automatic one-shot error recovery (direct URL retry if alias fails, then clean fallback).
 * - Strictly bounded in-memory tracking tables (`MAX_TRACKED = 1024`).
 */
import { AVATAR_PRESET_COUNT, avatarPresetSlotOf } from '../../../shared/profiles'
import { icon } from '../icons'
import { WEBHOOK_COLORS } from '../../../shared/webhooks'

const HEX32_RE = /^[0-9a-f]{32}$/i
const MAX_TRACKED = 1024
/** Backoff window before retrying a failed avatar URL (mirrors Rust `REMOTE_RETRY_BACKOFF`). */
export const AVATAR_FAILED_RETRY_MS = 60_000

const loadedUrls = new Set<string>()
const failedUrls = new Map<string, number>()
const loadedByKey = new Map<string, string>()

function addBoundedSet(set: Set<string>, value: string): void {
  if (set.has(value)) return
  if (set.size >= MAX_TRACKED) {
    const oldest = set.values().next().value
    if (oldest !== undefined) set.delete(oldest)
  }
  set.add(value)
}

function setBoundedMap<V>(map: Map<string, V>, key: string, value: V): void {
  if (map.has(key)) map.delete(key)
  else if (map.size >= MAX_TRACKED) {
    const oldest = map.keys().next().value
    if (oldest !== undefined) map.delete(oldest)
  }
  map.set(key, value)
}

/**
 * Trust-scoped canonical key for a content-addressed 32-hex avatar URL.
 * Mirrors Rust `canonical_avatar_cache_key` in `native/crates/rooftop-platform/src/assets/avatar_cache.rs`.
 */
export function canonicalAvatarFileKey(rawUrl: string): string | null {
  const trimmed = rawUrl.trim()
  if (!trimmed || (!trimmed.startsWith('https://') && !trimmed.startsWith('http://'))) return null
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return null
  }
  if (parsed.search || parsed.hash) return null
  const path = parsed.pathname
  const id = path.startsWith('/home/files/')
    ? path.slice('/home/files/'.length)
    : path.startsWith('/files/')
      ? path.slice('/files/'.length)
      : ''
  if (!HEX32_RE.test(id)) return null
  const idLower = id.toLowerCase()
  const host = parsed.hostname.toLowerCase()
  const port = parsed.port || (parsed.protocol === 'https:' ? '443' : '80')
  if (parsed.protocol === 'https:' && (host === 'rooftop.gg' || host.endsWith('.rooftop.gg'))) {
    return `rooftop:file:${idLower}`
  }
  if (host === '127.0.0.1' || host === 'localhost' || host.endsWith('.places.test')) {
    return `local:${port}:file:${idLower}`
  }
  return `host:${host}:${port}:file:${idLower}`
}

/**
 * Return an already browser-cached URL for the same 32-hex file ID when available so switching
 * between Home, DMs, Hub, and hosted spaces paints synchronously with zero extra HTTP fetches.
 */
export function preferredAvatarSrc(url: string): string {
  const key = canonicalAvatarFileKey(url)
  if (!key) return url
  return loadedByKey.get(key) ?? url
}

export function isAvatarLoaded(url: string): boolean {
  if (loadedUrls.has(url)) return true
  const key = canonicalAvatarFileKey(url)
  return Boolean(key && loadedByKey.has(key))
}

export function isAvatarFailed(url: string, now = Date.now()): boolean {
  const failedAt = failedUrls.get(url)
  if (failedAt === undefined) return false
  if (now - failedAt >= AVATAR_FAILED_RETRY_MS) {
    failedUrls.delete(url)
    return false
  }
  return true
}

export function markAvatarLoaded(url: string): void {
  if (!url) return
  failedUrls.delete(url)
  addBoundedSet(loadedUrls, url)
  const key = canonicalAvatarFileKey(url)
  if (key) setBoundedMap(loadedByKey, key, url)
}

export function markAvatarFailed(url: string, now = Date.now()): void {
  if (!url) return
  loadedUrls.delete(url)
  setBoundedMap(failedUrls, url, now)
  const key = canonicalAvatarFileKey(url)
  if (key && loadedByKey.get(key) === url) loadedByKey.delete(key)
}

export function clearAvatarCache(): void {
  loadedUrls.clear()
  failedUrls.clear()
  loadedByKey.clear()
}

export { AVATAR_PRESET_COUNT, avatarPresetSlotOf }

/** Deterministic slot (0..7) for a member's ambient glow hue and letter plate tint. */
export function avatarTintOf(name: string): number {
  let hash = 0
  for (const char of name.trim().toLowerCase()) hash = (Math.imul(hash, 73) + char.codePointAt(0)!) >>> 0
  return (((hash >>> 5) ^ hash) >>> 0) % 8
}

/** Deterministic default gaming portrait path (`assets/avatars/N.webp`) for users with no custom avatar. */
export function defaultAvatarAsset(name: string): string {
  return `assets/avatars/${avatarPresetSlotOf(name)}.webp`
}

function isInstantLocalSrc(src: string): boolean {
  return src.startsWith('assets/') || src.startsWith('data:') || src.startsWith('blob:')
}

function makeLetterPlate(name: string, className: string): HTMLSpanElement {
  const el = document.createElement('span')
  el.className = ['face', 'letter', 'rt-av', 'rt-av-letter', 'rt-av-ready', className].filter(Boolean).join(' ')
  el.textContent = [...name.trim()][0]?.toUpperCase() ?? '?'
  el.style.setProperty('--tint', String(avatarTintOf(name)))
  return el
}

export interface AvatarOptions {
  kind?: 'user' | 'webhook' | 'official' | 'space'
  name: string
  src?: string
  /** Extra classes appended to the root element (e.g. `'round'`, `'wh-item-av'`). */
  className?: string
  /** Accent hex color for webhook badge fallback (`#RRGGBB`). */
  color?: string
  /** Fallback icon name for webhooks (`'rocket'`, `'zap'`, etc.). */
  iconName?: string
  /** Accessible alt text (defaults to `''` for decorative avatars). */
  alt?: string
  /** Render a deterministic letter plate instead of default portrait when `src` is absent/failed. */
  fallbackLetter?: boolean
  /** Load eagerly (default `false` -> browser default; set `true` for above-the-fold avatars). */
  eager?: boolean
}

/**
 * Create a single canonical Rooftop avatar DOM node (`<img>` for user/official/space images so all
 * existing `.face` / `img.face` selectors stay 100% compatible; `<span>` for webhooks & letter plates).
 */
export function createAvatar(opts: AvatarOptions): HTMLElement {
  const kind = opts.kind ?? 'user'
  const extra = (opts.className ?? '').trim()

  if (kind === 'official') {
    const img = document.createElement('img')
    img.className = ['face', 'round', 'rt-av', 'rt-av-official', 'rt-av-ready', extra].filter(Boolean).join(' ')
    img.src = 'assets/rooftop-mark.svg'
    img.alt = opts.alt ?? ''
    img.draggable = false
    return img
  }

  if (kind === 'webhook') {
    const col = /^#[0-9a-fA-F]{6}$/.test(opts.color ?? '') ? opts.color! : WEBHOOK_COLORS[0]
    const icoName = opts.iconName || 'zap'
    const directSrc = (opts.src ?? '').trim()
    const hasUsableSrc = Boolean(directSrc && !isAvatarFailed(directSrc))

    const wrap = document.createElement('span')
    wrap.className = ['rt-av', 'rt-av-webhook', 'wh-av', hasUsableSrc ? 'has-img' : '', extra].filter(Boolean).join(' ')
    wrap.style.setProperty('--wh-col', col)

    const renderFallbackIcon = (): void => {
      wrap.classList.remove('has-img', 'rt-av-loading')
      wrap.classList.add('rt-av-ready')
      wrap.innerHTML = icon(icoName)
    }

    if (!hasUsableSrc) {
      renderFallbackIcon()
      return wrap
    }

    const effectiveSrc = preferredAvatarSrc(directSrc)
    const alreadyReady = isInstantLocalSrc(effectiveSrc) || isAvatarLoaded(effectiveSrc)
    wrap.classList.add(alreadyReady ? 'rt-av-ready' : 'rt-av-loading')

    const img = document.createElement('img')
    img.alt = opts.alt ?? opts.name
    img.draggable = false
    img.decoding = 'async'
    if (!opts.eager && !alreadyReady) img.loading = 'lazy'

    let triedDirect = effectiveSrc === directSrc
    const onLoad = (): void => {
      markAvatarLoaded(img.src || effectiveSrc)
      markAvatarLoaded(directSrc)
      wrap.classList.remove('rt-av-loading')
      wrap.classList.add('rt-av-ready')
    }
    const onError = (): void => {
      if (!triedDirect) {
        triedDirect = true
        markAvatarFailed(effectiveSrc)
        img.src = directSrc
        return
      }
      markAvatarFailed(directSrc)
      renderFallbackIcon()
    }
    img.addEventListener('load', onLoad, { once: true })
    img.addEventListener('error', onError)
    img.src = effectiveSrc
    if (img.complete && img.naturalWidth > 0) onLoad()
    wrap.append(img)
    return wrap
  }

  // `user` or `space`
  const wantRound = kind === 'user' && (extra.split(/\s+/).includes('round') || !opts.fallbackLetter)
  const useLetterFallback = kind === 'space' || opts.fallbackLetter || !wantRound
  const rawSrc = (opts.src ?? '').trim()
  const directSrc = rawSrc && !isAvatarFailed(rawSrc)
    ? rawSrc
    : (!useLetterFallback ? defaultAvatarAsset(opts.name) : '')

  if (!directSrc) {
    return makeLetterPlate(opts.name, extra)
  }

  const effectiveSrc = preferredAvatarSrc(directSrc)
  const alreadyReady = isInstantLocalSrc(effectiveSrc) || isAvatarLoaded(effectiveSrc)
  const img = document.createElement('img')
  img.className = [
    'face',
    kind === 'space' ? 'rt-av rt-av-space' : 'rt-av rt-av-user',
    extra,
    alreadyReady ? 'rt-av-ready' : 'rt-av-loading',
  ].filter(Boolean).join(' ')
  img.alt = opts.alt ?? ''
  img.draggable = false
  img.decoding = 'async'

  let triedDirect = effectiveSrc === directSrc
  let fellBack = false
  const onLoad = (): void => {
    if (!fellBack) {
      markAvatarLoaded(img.src || effectiveSrc)
      markAvatarLoaded(directSrc)
    }
    img.classList.remove('rt-av-loading')
    img.classList.add('rt-av-ready')
  }
  const onError = (): void => {
    if (!triedDirect) {
      triedDirect = true
      markAvatarFailed(effectiveSrc)
      img.src = directSrc
      return
    }
    if (fellBack) {
      img.classList.remove('rt-av-loading')
      img.classList.add('rt-av-ready')
      return
    }
    fellBack = true
    markAvatarFailed(directSrc)
    if (useLetterFallback) {
      img.classList.remove('rt-av-loading')
      img.classList.add('rt-av-ready')
      img.replaceWith(makeLetterPlate(opts.name, extra))
    } else {
      const def = defaultAvatarAsset(opts.name)
      if (img.getAttribute('src') !== def) {
        img.src = def
      }
      img.classList.remove('rt-av-loading')
      img.classList.add('rt-av-ready')
    }
  }
  img.addEventListener('load', onLoad, { once: true })
  img.addEventListener('error', onError)
  img.src = effectiveSrc
  if (img.complete && img.naturalWidth > 0) onLoad()
  return img
}
