/** Pure helpers for normalizing and deduplicating Rooftop invite links across web, iOS, and Android. */

const URL_IN_TEXT_RE = /(?:https?|rooftop):\/\/[^\s<>()]+/i
const BARE_ROOFTOP_INVITE_RE = /(?:^|[\s(])((?:[a-z0-9-]+\.){0,2}rooftop\.gg\/(?:(?:i|u)\/[^\s<>()]+|join(?:[/?#][^\s<>()]*)?))/i

/** Normalize `rooftop://i/...` and `rooftop://u/...` shorthands to `https://rooftop.gg/...` for URL parsing. */
export function parseableInviteUrl(href: string): URL | null {
  try {
    const rewritten = href
      .replace(/^rooftop:\/\/(i|u)\//i, 'https://rooftop.gg/$1/')
      .replace(/^rooftop:/i, 'https:')
    return new URL(rewritten)
  } catch {
    return null
  }
}

/**
 * Extracts and normalizes a Rooftop invite link from raw user input or OS deep-link payloads
 * (handles pasted share messages like "Viens sur Guild : https://rooftop.gg/i/guild#key",
 * bare domains like "rooftop.gg/i/guild#key", and `rooftop://` custom-scheme links).
 */
export function normalizeInviteHref(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return ''
  const schemeMatch = URL_IN_TEXT_RE.exec(trimmed)
  if (schemeMatch) return schemeMatch[0]!.replace(/[.,;:!?)]+$/, '')
  const bareMatch = BARE_ROOFTOP_INVITE_RE.exec(trimmed)
  if (bareMatch?.[1]) return `https://${bareMatch[1].replace(/[.,;:!?)]+$/, '')}`
  return /^[a-z]+:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
}

/**
 * True when `raw` points to a Rooftop invite route (`/i/<slug>`, `/i/@<pseudo>`, `/u/<pseudo>`, or `/join`),
 * regardless of whether it arrived via `https://` Universal Link or `rooftop://` custom scheme.
 */
export function isInviteHref(raw: string): boolean {
  const href = normalizeInviteHref(raw)
  if (!href) return false
  const url = parseableInviteUrl(href)
  if (!url) return false
  const path = url.pathname.replace(/\/$/, '').toLowerCase()
  return path === '/join' || path.startsWith('/i/') || path.startsWith('/u/')
}

/**
 * Extract the decoded friend handle from a Rooftop personal profile link (`/i/@<pseudo>`, `/i/%40<pseudo>`,
 * `/u/<pseudo>`, `/u/@<pseudo>`, or `rooftop://u/<pseudo>` / `rooftop://i/@<pseudo>`), strictly scoped
 * to Rooftop-owned hosts when `siteOrigin`/`frontOrigin` are provided.
 */
export function extractFriendHandleFromHref(raw: string, siteOrigin = 'https://rooftop.gg', frontOrigin = 'https://new.rooftop.gg'): string {
  const href = normalizeInviteHref(raw)
  if (!href || !isRooftopOwnedInviteHref(href, siteOrigin, frontOrigin)) return ''
  const url = parseableInviteUrl(href)
  if (!url) return ''
  const path = url.pathname.replace(/\/$/, '')
  const match = /^(?:\/i\/(?:@|%40)|\/u\/(?:@|%40)?)([^/]+)$/i.exec(path)?.[1]
  if (!match) return ''
  try {
    const decoded = decodeURIComponent(match).replace(/^@/, '').trim()
    if (!decoded || decoded.includes('/') || decoded.includes('\\')) return ''
    return decoded
  } catch {
    return ''
  }
}

/**
 * True only when an invite-shaped URL belongs to Rooftop itself (`rooftop://` or the Rooftop
 * site/front domain), so unrelated third-party `/join` or `/i/...` URLs (e.g. `github.com/join`,
 * `zoom.us/join`) still fall back to the external browser instead of showing an invite error.
 */
export function isRooftopOwnedInviteHref(raw: string, siteOrigin: string, frontOrigin: string): boolean {
  const href = normalizeInviteHref(raw)
  if (!href || !isInviteHref(href)) return false
  if (/^rooftop:\/\//i.test(href)) return true
  try {
    const host = new URL(href).hostname.toLowerCase()
    const siteHost = new URL(siteOrigin).hostname.toLowerCase().replace(/^www\./, '')
    const frontDomain = new URL(frontOrigin).hostname.toLowerCase().replace(/^new\./, '')
    return host === siteHost || host.endsWith(`.${siteHost}`) || host === frontDomain || host.endsWith(`.${frontDomain}`)
  } catch {
    return false
  }
}

/**
 * Prevents duplicate handling when iOS Capacitor's `SceneDelegateProxy` delivers the same
 * Universal Link through both `App.getLaunchUrl()` and `appUrlOpen` on cold launch.
 */
export function createLinkDeduper(windowMs = 3_000): (href: string, now?: number) => boolean {
  let lastHref = ''
  let lastAt = 0
  return (href: string, now = Date.now()): boolean => {
    const key = normalizeInviteHref(href)
    if (!key) return false
    if (key === lastHref && now - lastAt < windowMs) return false
    lastHref = key
    lastAt = now
    return true
  }
}
