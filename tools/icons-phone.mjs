// Rooftop mobile icons (#39 R-Blade C1) for Android & iOS native shells.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const root = new URL('..', import.meta.url).pathname
const LOGO = join(root, 'clients/web/public/assets/rooftop-logomark.svg')
const res = join(root, 'clients/android/app/src/main/res')
const PAGE = '#0A0A0C'

const fullBleedSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024">
  <defs>
    <linearGradient id="c1bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#7665FF"/>
      <stop offset="52%" stop-color="#6C5BFF"/>
      <stop offset="100%" stop-color="#4435CC"/>
    </linearGradient>
    <mask id="rSlash">
      <rect width="512" height="512" fill="#fff"/>
      <polygon points="124,234 314,158 314,174 124,250" fill="#000"/>
    </mask>
  </defs>
  <rect width="1024" height="1024" fill="url(#c1bg)"/>
  <g transform="scale(2)">
    <g fill="#FFFFFF" mask="url(#rSlash)">
      <polygon points="104,196 378,86 352,136 376,154 376,248 212,324 212,398 140,398 140,224 212,196 212,258 304,216 304,168 140,234 140,196"/>
    </g>
    <polygon fill="#FFFFFF" points="258,316 326,282 406,398 314,398"/>
  </g>
</svg>`

const tmpSvg = join(tmpdir(), `rooftop-mobile-${process.pid}.svg`)
const tmpPng = join(tmpdir(), `rooftop-mobile-${process.pid}.png`)
writeFileSync(tmpSvg, fullBleedSvg)
execFileSync('rsvg-convert', ['-w', '1024', '-h', '1024', tmpSvg, '-o', tmpPng])

if (existsSync(res)) {
  for (const [dpi, shown, whole] of [['mdpi', 48, 108], ['hdpi', 72, 162], ['xhdpi', 96, 216], ['xxhdpi', 144, 324], ['xxxhdpi', 192, 432]]) {
    const folder = join(res, `mipmap-${dpi}`)
    if (!existsSync(folder)) continue
    execFileSync('magick', [tmpPng, '-filter', 'Lanczos', '-resize', `${Math.round(whole * 0.72)}x${Math.round(whole * 0.72)}`, '-background', '#6C5BFF', '-gravity', 'center', '-extent', `${whole}x${whole}`, '-alpha', 'off', join(folder, 'ic_launcher_foreground.png')])
    const r = Math.round(shown * 0.22)
    for (const [name, shape] of [['ic_launcher', `roundrectangle 0,0 ${shown - 1},${shown - 1} ${r},${r}`], ['ic_launcher_round', `circle ${shown / 2},${shown / 2} ${shown / 2},0`]]) {
      execFileSync('magick', [tmpPng, '-filter', 'Lanczos', '-resize', `${shown}x${shown}`, '-alpha', 'set', '(', '-size', `${shown}x${shown}`, 'xc:none', '-fill', 'white', '-draw', shape, ')', '-compose', 'DstIn', '-composite', join(folder, `${name}.png`)])
    }
  }
  mkdirSync(join(res, 'drawable'), { recursive: true })
  writeFileSync(join(res, 'drawable/ic_call.xml'), `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="24dp"
    android:height="24dp"
    android:viewportWidth="512"
    android:viewportHeight="512"
    android:tint="#FFFFFF">
  <path
      android:fillColor="#FFFFFF"
      android:fillType="evenOdd"
      android:pathData="M104,196 L378,86 L352,136 L376,154 L376,248 L212,324 L212,398 L140,398 L140,244 L314,174 L314,158 L140,228 L140,196 Z M212,216 L212,258 L304,216 L304,180 Z" />
  <path
      android:fillColor="#FFFFFF"
      android:pathData="M258,316 L326,282 L406,398 L314,398 Z" />
</vector>
`)
}

const assets = join(root, 'clients/ios/App/App/Assets.xcassets')
if (existsSync(assets)) {
  execFileSync('magick', [tmpPng, '-filter', 'Lanczos', '-resize', '1024x1024', '-alpha', 'off', join(assets, 'AppIcon.appiconset/AppIcon-512@2x.png')])
  for (const name of ['splash-light', 'splash-dark']) {
    execFileSync('sh', ['-c', `rsvg-convert -w 420 "${LOGO}" | magick -size 2732x2732 xc:"${PAGE}" - -gravity center -composite -alpha off "${join(assets, 'Splash.imageset', `${name}.png`)}"`])
  }
}
console.log('Rooftop phone icons updated in clients/android/ and clients/ios/')
