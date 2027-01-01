import { expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { NAMED_BY_CONTENT, nameTheme, themeFile, webHeaders } from './web-headers.mjs'

const root = resolve(import.meta.dir, '..')

/** The Cache-Control an address gets from `_headers`, read the way Cloudflare does: `*` is anything, slashes included. */
function kept(address: string): string | null {
  const said: string[] = []
  let applies = false
  for (const line of webHeaders().split('\n')) {
    if (line.startsWith('/')) applies = new RegExp(`^${line.split('*').map((part) => part.replace(/[.\\]/g, '\\$&')).join('.*')}$`).test(address)
    else if (applies && line.startsWith('  Cache-Control: ')) said.push(line.slice('  Cache-Control: '.length))
  }
  // Two rules for one address are joined by a comma: what comes out then is nobody's intention.
  expect(said.length).toBeLessThanOrEqual(1)
  return said[0] ?? null
}

test('files named after their content are kept, and nothing that keeps its name is', () => {
  for (const file of ['index-Bah_yJfa.js', 'index-BTQA8-6k.css', 'rooftop_crypto_bg-CrTjWG6K.wasm', 'DeepFilterNet3_onnx.tar-VJRs-66n.gz', 'theme-init-0123abcd.js']) {
    expect(kept(`/app/assets/${file}`)).toBe('public, max-age=31536000, immutable')
  }
  // The page names the files of its version: kept, nobody would ever get the next one.
  for (const path of ['', 'index.html', 'theme-init.js', 'version.json', 'room/general', 'assets/avatars/1.webp', 'assets/emojis/cat-0.webp', 'assets/fonts/barlow-latin-500-normal.woff2']) {
    expect(kept(`/app/${path}`)).toBeNull()
  }
  expect(kept('/admin/assets/admin.js')).toBeNull()
})

test('no file put in assets/ by hand is of a kind that is kept: its next content would never be seen', () => {
  const byHand = readdirSync(join(root, 'clients/web/public/assets'), { recursive: true }).map(String)
  expect(byHand.length).toBeGreaterThan(20)
  expect(byHand.filter((file) => NAMED_BY_CONTENT.some((kind) => file.endsWith(`.${kind}`)))).toEqual([])
})

test('the script of the colours has another name as soon as it changes, and the page loads that one', () => {
  const page = readFileSync(join(root, 'clients/web/index.html'), 'utf8')
  const script = readFileSync(join(root, 'clients/web/public/theme-init.js'))
  const named = nameTheme(page, script)
  expect(named).toContain(`src="${themeFile(script)}"`)
  expect(named).not.toContain('"theme-init.js"')
  expect(themeFile(script)).toMatch(/^assets\/theme-init-[0-9a-f]{8}\.js$/)
  expect(themeFile(Buffer.concat([script, Buffer.from(' ')]))).not.toBe(themeFile(script))
  expect(() => nameTheme('<html></html>', script)).toThrow()
})
