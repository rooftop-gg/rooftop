import { isValidSpaceSlug } from './spaces'

/** A part of the settings an address can open. */
export type SettingsSection = 'profile' | 'voice' | 'notifications' | 'overlay' | 'prefs' | 'agent' | 'account'

export type AppRoute =
  | { kind: 'rooms'; roomId?: string }
  | { kind: 'messages'; dmId?: string; handle?: string; groupId?: string }
  | { kind: 'settings'; section: SettingsSection }
  | { kind: 'server'; slug: string; base: string; roomId?: string }

const APP_BASE = '/app'
const ADMIN_BASE = '/admin'
const ADMIN_STATIC_RE = /^\/admin\/(?:index\.html|admin\.(?:css|js)|door\.(?:css|js)|ext\.(?:css|js)|favicon\.svg|(?:door-)?lang\/[^/]+)$/
const ROOT_ADMIN_RESERVED_HEADS = new Set(['api', 'admin', 'account', 'assets', 'app', 'media', '.well-known'])

/** True when a pathname under /admin/ is a client SPA route (not a static asset file). */
export function isAdminSpaPath(pathname: string): boolean {
  if (pathname === ADMIN_BASE || pathname === `${ADMIN_BASE}/`) return true
  if (!pathname.startsWith(`${ADMIN_BASE}/`)) return false
  if (ADMIN_STATIC_RE.test(pathname)) return false
  const parts = pathname.slice(ADMIN_BASE.length + 1).split('/').filter(Boolean)
  if (!parts.length) return true
  const head = parts[0]!.toLowerCase()
  if (head === 'lang' || head === 'door-lang') return false
  const last = parts.at(-1) ?? ''
  // Missing static files (e.g. /admin/missing.js) stay 404, while /admin/users/<id> allows dots in handles/IDs.
  if (head !== 'users' && /\.[a-z0-9]{1,8}$/i.test(last)) return false
  return true
}

/** True when a pathname on a dedicated admin-extension host (root-mounted at `/`) is a client SPA route. */
export function isRootAdminSpaPath(pathname: string): boolean {
  if (pathname === '/' || pathname === '/index.html') return true
  if (!pathname.startsWith('/')) return false
  const parts = pathname.slice(1).split('/').filter(Boolean)
  if (!parts.length || parts.length > 2) return false
  const head = parts[0]!.toLowerCase()
  if (ROOT_ADMIN_RESERVED_HEADS.has(head)) return false
  const last = parts.at(-1) ?? ''
  if (head !== 'users' && /\.[a-z0-9]{1,8}$/i.test(last)) return false
  return true
}

const SECTION_TO_SLUG: Record<SettingsSection, string> = {
  profile: 'profile',
  voice: 'voice',
  notifications: 'notifications',
  overlay: 'overlay',
  prefs: 'appearance',
  agent: 'agent',
  account: 'account',
}

const SLUG_TO_SECTION: Record<string, SettingsSection> = {
  profile: 'profile',
  voice: 'voice',
  notifications: 'notifications',
  sounds: 'notifications',
  notifs: 'notifications',
  overlay: 'overlay',
  appearance: 'prefs',
  prefs: 'prefs',
  agent: 'agent',
  account: 'account',
}

function decodePart(raw: string): string {
  try { return decodeURIComponent(raw) } catch { return raw }
}

export function serverBaseFromSlug(slug: string): string | null {
  const clean = slug.trim().toLowerCase()
  if (!isValidSpaceSlug(clean)) return null
  return `https://${clean}.rooftop.gg`
}

/** True when a pathname under /app/ is a client SPA route (not a static asset file). */
export function isAppSpaPath(pathname: string): boolean {
  if (pathname === APP_BASE || pathname === `${APP_BASE}/`) return false
  if (!pathname.startsWith(`${APP_BASE}/`)) return false
  const rest = pathname.slice(APP_BASE.length + 1)
  if (!rest) return false
  if (rest.startsWith('assets/')) return false
  const parts = rest.split('/').filter(Boolean)
  if (parts[0]?.toLowerCase() === 's' && parts[1] && isValidSpaceSlug(parts[1])) return true
  const last = parts.at(-1) ?? ''
  // Real asset files carry a file extension (except @handles containing dots).
  if (!last.startsWith('@') && /\.[a-z0-9]{1,8}$/i.test(last)) return false
  return true
}

/** Parse a browser pathname under /app/ into an AppRoute. Returns null for non-/app paths (like /i/). */
export function parseRoute(pathname: string): AppRoute | null {
  if (pathname === APP_BASE || pathname === `${APP_BASE}/`) return { kind: 'rooms' }
  if (!pathname.startsWith(`${APP_BASE}/`)) return null
  const parts = pathname.slice(APP_BASE.length + 1).split('/').filter(Boolean).map(decodePart)
  const head = (parts[0] ?? '').toLowerCase()

  if (!head || head === 'rooms') {
    const roomId = parts[1]?.trim()
    return roomId ? { kind: 'rooms', roomId } : { kind: 'rooms' }
  }

  if (head === 'messages' || head === 'friends' || head === 'dm') {
    const target = parts[1]?.trim()
    if (!target) return { kind: 'messages' }
    if (target.toLowerCase() === 'group' && parts[2]?.trim()) {
      return { kind: 'messages', groupId: parts[2].trim() }
    }
    if (target.startsWith('@') && target.length > 1) {
      return { kind: 'messages', handle: target.slice(1) }
    }
    if (target.startsWith('g:') && target.length > 2) {
      return { kind: 'messages', groupId: target.slice(2) }
    }
    return { kind: 'messages', dmId: target }
  }

  if (head === 'settings') {
    const rawSec = (parts[1] ?? '').toLowerCase()
    const section = SLUG_TO_SECTION[rawSec] ?? 'profile'
    return { kind: 'settings', section }
  }

  if (head === 's' && parts[1]) {
    const slug = parts[1].trim().toLowerCase()
    const base = serverBaseFromSlug(slug)
    if (base) {
      const roomId = parts[2]?.trim()
      return roomId ? { kind: 'server', slug, base, roomId } : { kind: 'server', slug, base }
    }
  }

  return { kind: 'rooms' }
}

/** Canonical URL pathname under /app/ for a given AppRoute. */
export function formatRoute(route: AppRoute): string {
  switch (route.kind) {
    case 'rooms':
      return route.roomId ? `${APP_BASE}/rooms/${encodeURIComponent(route.roomId)}` : `${APP_BASE}/`
    case 'messages':
      if (route.groupId) return `${APP_BASE}/messages/group/${encodeURIComponent(route.groupId)}`
      if (route.handle) return `${APP_BASE}/messages/@${encodeURIComponent(route.handle)}`
      if (route.dmId) return `${APP_BASE}/messages/${encodeURIComponent(route.dmId)}`
      return `${APP_BASE}/messages`
    case 'settings':
      return `${APP_BASE}/settings/${SECTION_TO_SLUG[route.section]}`
    case 'server':
      return route.roomId
        ? `${APP_BASE}/s/${encodeURIComponent(route.slug)}/${encodeURIComponent(route.roomId)}`
        : `${APP_BASE}/s/${encodeURIComponent(route.slug)}`
  }
}
