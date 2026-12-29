// Every OS icon for Rooftop (#39 R-Blade in Board 03 Obsidian + Warm Coral):
//   resources/icon.png            macOS 1024px squircle plate on Apple's grid (100px margin)
//   resources/icon.ico            Windows multi-size taskbar icon (16..256)
//   resources/icons/NxN.png       Linux hicolor dock & menu icons
//   resources/tray/               System tray glyph (R-Blade silhouette; bright + emerald dot when live)
// Needs rsvg-convert and ImageMagick (`magick`).
import { execFileSync } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const root = new URL('..', import.meta.url).pathname
const INK = '#0A0A0C', WHITE = '#F7F7FA', EMERALD = '#34E58C'

const squircle = (margin, canvas = 1024) => {
  const r = canvas / 2 - margin, n = 5
  let d = ''
  for (let i = 0; i <= 180; i++) {
    const a = (i / 180) * 2 * Math.PI, c = Math.cos(a), s = Math.sin(a)
    d += `${i ? 'L' : 'M'}${(canvas / 2 + r * Math.sign(c) * Math.abs(c) ** (2 / n)).toFixed(2)} ${(canvas / 2 + r * Math.sign(s) * Math.abs(s) ** (2 / n)).toFixed(2)}`
  }
  return `${d}Z`
}

const work = join(tmpdir(), `rooftop-icons-${process.pid}`)
mkdirSync(work, { recursive: true })

function png(source, size, out) {
  const file = join(work, 'one.svg')
  writeFileSync(file, source)
  execFileSync('rsvg-convert', ['-w', String(size), '-h', String(size), file, '-o', out])
}

/** #39 R-Blade on the warm coral gradient squircle plate. */
function plateSvg(margin, zoom = 1) {
  const inner = 1024 - 2 * margin
  const scale = (inner / 512) * zoom
  const tx = 512 - 256 * scale
  const ty = 512 - 256 * scale
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024">
  <defs>
    <clipPath id="sq"><path d="${squircle(margin)}"/></clipPath>
    <linearGradient id="c1bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#7665FF"/>
      <stop offset="52%" stop-color="#6C5BFF"/>
      <stop offset="100%" stop-color="#4435CC"/>
    </linearGradient>
    <mask id="rSlash">
      <rect x="0" y="0" width="512" height="512" fill="#fff"/>
      <polygon points="124,234 314,158 314,174 124,250" fill="#000"/>
    </mask>
  </defs>
  <g clip-path="url(#sq)">
    <rect width="1024" height="1024" fill="url(#c1bg)"/>
    <g transform="translate(${tx.toFixed(2)} ${ty.toFixed(2)}) scale(${scale.toFixed(5)})">
      <g fill="#FFFFFF" mask="url(#rSlash)">
        <polygon points="104,196 378,86 352,136 376,154 376,248 212,324 212,398 140,398 140,224 212,196 212,258 304,216 304,168 140,234 140,196"/>
      </g>
      <polygon fill="#FFFFFF" points="258,316 326,282 406,398 314,398"/>
    </g>
  </g>
</svg>`
}

function plate(size, margin, out) {
  const zoom = size <= 24 ? 1.12 : size <= 32 ? 1.06 : 1.02
  png(plateSvg(margin, zoom), size, out)
}
const marginOf = (size) => (size <= 16 ? 0 : size <= 24 ? 16 : size <= 32 ? 28 : 44)

plate(1024, 100, join(root, 'resources/icon.png'))

const icons = join(root, 'resources/icons')
rmSync(icons, { recursive: true, force: true })
mkdirSync(icons)
// The sizes the app uses: the Linux package and the Linux window take 32 to 512 (clients/desktop/crates/rooftop-platform/src/os_shell/registration.rs, clients/desktop/tools/dist-linux.sh).
for (const size of [32, 48, 64, 128, 256, 512]) plate(size, marginOf(size), join(icons, `${size}x${size}.png`))

const pieces = [16, 20, 24, 32, 40, 48, 64, 256].map((size) => {
  const one = join(work, `${size}.png`)
  plate(size, marginOf(size), one)
  return one
})
execFileSync('magick', [...pieces, join(root, 'resources/icon.ico')])

// Tray glyph: pure #39 R-Blade silhouette without plate; bright + optional emerald live dot when connected.
const tray = join(root, 'resources/tray')
rmSync(tray, { recursive: true, force: true })
mkdirSync(tray)

function traySvg(color, opacity = 1, liveDot = '') {
  const dot = liveDot ? `<circle cx="432" cy="422" r="56" fill="${liveDot}"/>` : ''
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
  <defs>
    <mask id="rSlashTray">
      <rect width="512" height="512" fill="#fff"/>
      <polygon points="104,232 324,144 324,166 104,254" fill="#000"/>
    </mask>
  </defs>
  <g transform="translate(-32 -26) scale(1.12)" fill="${color}" fill-opacity="${opacity}">
    <g mask="url(#rSlashTray)">
      <polygon points="104,196 378,86 352,136 376,154 376,248 212,324 212,398 140,398 140,224 212,196 212,258 304,216 304,168 140,234 140,196"/>
    </g>
    <polygon points="258,316 326,282 406,398 314,398"/>
  </g>
  ${dot}
</svg>`
}

// The native app takes the @2x pictures only (clients/desktop/crates/rooftop-platform/src/os_shell/tray).
for (const [name, source] of Object.entries({
  onDark: traySvg(WHITE, 1, EMERALD),
  offDark: traySvg(WHITE, 0.42),
  onLight: traySvg(INK, 1, EMERALD),
  offLight: traySvg(INK, 0.42),
})) png(source, 48, join(tray, `${name}@2x.png`))
png(traySvg('#000000', 1), 36, join(tray, 'onTemplate@2x.png'))
png(traySvg('#000000', 0.38), 36, join(tray, 'offTemplate@2x.png'))

rmSync(work, { recursive: true, force: true })
console.log('Rooftop #39 R-Blade icons written in resources/')
