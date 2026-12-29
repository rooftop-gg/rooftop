/**
 * What the "Rooftop · New account" Zenhook alert says about where a signup comes from.
 * Behind the rooftop.gg edge proxy the server only sees the proxy, so the visitor's country comes from the
 * trusted `x-rooftop-geo` header (never from an unauthenticated request), and the language from the browser.
 */

/** Variants Rooftop ships or may ship (pt-BR / pt-PT, zh-CN / zh-TW / zh-Hant): their region or script is kept. */
const KEEP_SUBTAG = new Set(['pt', 'zh'])

/** A short BCP-47 code (`ja`, `es`, `pt-BR`, `zh-Hant`) from one language tag, or '' when it is not one. */
export function shortLangTag(raw: string | null | undefined): string {
  const tag = (raw ?? '').split(';')[0]!.trim().replace(/_/g, '-')
  const match = /^([a-z]{2,3})(?:-([a-z]{4}|[a-z]{2}|\d{3}))?(?:-[a-z0-9]{1,8})*$/i.exec(tag)
  if (!match) return ''
  const lang = match[1]!.toLowerCase()
  const sub = match[2] ?? ''
  if (!sub || !KEEP_SUBTAG.has(lang)) return lang
  if (sub.length === 4) return `${lang}-${sub[0]!.toUpperCase()}${sub.slice(1).toLowerCase()}`
  return `${lang}-${sub.toUpperCase()}`
}

/**
 * The visitor's own language: the first usable tag of Accept-Language (what the browser or system asks for),
 * then the client's `x-lang`, then the account setting. It is their own language, so no proxy trust is needed.
 */
export function signupLang(request: Request, fallback: string | null | undefined): string {
  const accept = (request.headers.get('accept-language') ?? '').slice(0, 256)
  for (const part of accept.split(',')) {
    if (part.trim().startsWith('*')) continue
    const tag = shortLangTag(part)
    if (tag) return tag
  }
  return shortLangTag(request.headers.get('x-lang')) || shortLangTag(fallback)
}

/** The ISO country code ending a trusted `x-rooftop-geo` value (`Paris, FR` → `FR`), or ''. */
export function countryOf(trustedLocation: string): string {
  const last = trustedLocation.split(',').pop()?.trim() ?? ''
  return /^[A-Za-z]{2}$/.test(last) ? last.toUpperCase() : ''
}
