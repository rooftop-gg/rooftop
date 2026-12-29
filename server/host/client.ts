import { join } from 'node:path'

const TYPES: Record<string, string> = {
  html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8',
  txt: 'text/plain; charset=utf-8',
  wasm: 'application/wasm', svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', mp3: 'audio/mpeg', woff2: 'font/woff2', ico: 'image/x-icon', json: 'application/json', webmanifest: 'application/manifest+json',
}
const CSP = "default-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; connect-src * blob:; img-src * data: blob:; media-src 'self' blob: mediastream: https:; frame-src blob: https:; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; worker-src 'self' blob:; frame-ancestors 'none'"

/** The web client's files: inside the server file when it carries them, else where the build leaves them. */
export const clientFiles = (embedded?: Record<string, string>) => {
  const disk = join(import.meta.dir, '../../dist/server-web')
  return async (path: string): Promise<Response | null> => {
    if (path.includes('..')) return null
    const source = embedded ? embedded[path] : join(disk, path)
    if (!source) return null
    const body = Bun.file(source)
    if (!embedded && !(await body.exists())) return null
    const extension = path.slice(path.lastIndexOf('.') + 1)
    const headers: Record<string, string> = { 'Content-Type': TYPES[extension] ?? 'application/octet-stream', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' }
    if (extension === 'html') { headers['Cache-Control'] = 'no-cache'; headers['Content-Security-Policy'] = CSP }
    else if (path.startsWith('/assets/')) headers['Cache-Control'] = 'public, max-age=31536000, immutable'
    return new Response(body, { headers })
  }
}
