// What Cloudflare answers with each file of dist/web (its `_headers` file), for rooftop.gg/app/ and its back office.
import { createHash } from 'node:crypto'

/**
 * The kinds of files the build names after what is in them (`index-Bah_yJfa.js`): another content is another name, so a
 * browser keeps them and never asks again. Everything else in assets/ (avatars, fonts, emojis…) keeps its name when it
 * changes, and the page itself names the files of its version: those are asked about each time, as Cloudflare does alone.
 */
export const NAMED_BY_CONTENT = ['js', 'css', 'wasm', 'gz']

const THEME = 'src="theme-init.js"'

/**
 * The colours are chosen by a small script the page waits for before anything else, so asking about it again costs one
 * whole trip to the server at each opening: it gets a name after its content too.
 */
export const themeFile = (script) => `assets/theme-init-${createHash('sha256').update(script).digest('hex').slice(0, 8)}.js`

/** The page, loading that file. */
export function nameTheme(html, script) {
  if (!html.includes(THEME)) throw new Error('index.html no longer loads theme-init.js the way tools/web-headers.mjs knows')
  return html.replace(THEME, `src="${themeFile(script)}"`)
}

const KEPT = 'public, max-age=31536000, immutable'

export const webHeaders = () => [
  '/app/*',
  '  Strict-Transport-Security: max-age=31536000; includeSubDomains',
  '  X-Content-Type-Options: nosniff',
  '  X-Frame-Options: DENY',
  '  Referrer-Policy: strict-origin-when-cross-origin',
  '  Permissions-Policy: geolocation=(), payment=(), usb=()',
  "  Content-Security-Policy: frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'",
  '',
  ...NAMED_BY_CONTENT.flatMap((kind) => [`/app/assets/*.${kind}`, `  Cache-Control: ${KEPT}`, '']),
  '/admin/*',
  '  Strict-Transport-Security: max-age=31536000; includeSubDomains',
  '  X-Content-Type-Options: nosniff',
  '  X-Frame-Options: DENY',
  '  Referrer-Policy: no-referrer',
  '  Permissions-Policy: geolocation=(), payment=(), usb=()',
  "  Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
  '',
].join('\n')
