import { describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { REQUIRED_SHOTS, verifyReadmeShots, writeShotsManifest } from './check-readme-shots.mjs'

/** Minimal valid lossless WebP (VP8L) header carrying exact width and height. */
function fakeWebp(width: number, height: number, salt = 0): Buffer {
  const buf = Buffer.alloc(36, salt & 0xff)
  buf.write('RIFF', 0, 'ascii')
  buf.writeUInt32LE(28, 4)
  buf.write('WEBP', 8, 'ascii')
  buf.write('VP8L', 12, 'ascii')
  buf.writeUInt32LE(16, 16)
  buf[20] = 0x2f
  const bits = ((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14)
  buf.writeUInt32LE(bits >>> 0, 21)
  return buf
}

function makeFixtureRepo() {
  const root = mkdtempSync(join(tmpdir(), 'rooftop-readme-shots-'))
  const write = (rel: string, content: string | Buffer) => {
    const abs = join(root, rel)
    mkdirSync(dirname(abs), { recursive: true })
    writeFileSync(abs, content)
  }

  write('package.json', JSON.stringify({ name: 'rooftop', version: '3907.0.0' }))
  write('clients/desktop/src/ui/app.rs', 'pub fn render() {}\n')
  write('clients/desktop/crates/rooftop-core/src/theme.rs', 'pub const BG: u32 = 0x111216;\n')
  write('clients/desktop/assets/icon.png', Buffer.from([1, 2, 3, 4]))
  write('clients/web/app/main.ts', 'export const app = 1\n')
  write('shared/design/tokens.json', '{"bg":"#111216"}\n')
  write('clients/ios/App/RooftopApp/Sources/RooftopApp/Views/RoomView.swift', 'struct RoomView {}\n')
  write('clients/ios/App/RooftopApp/Sources/RooftopApp/Theme/Theme.swift', 'enum Theme {}\n')
  write('clients/ios/App/RooftopApp/Sources/RooftopApp/Resources/info.txt', 'ok\n')
  write('clients/android/app/src/main/java/gg/rooftop/Rooftop/ui/RoomScreen.kt', 'fun RoomScreen() {}\n')
  write('clients/android/app/src/main/res/values/colors.xml', '<resources/>\n')

  for (const spec of REQUIRED_SHOTS) {
    const [w, h] = spec.kind === 'desktop' ? [1920, 1080] : [1170, 2532]
    write(spec.file, fakeWebp(w, h, spec.id.charCodeAt(0)))
  }

  write('README.md', REQUIRED_SHOTS.map((s) => `![${s.label}](${s.file})`).join('\n'))
  writeShotsManifest(root)
  return { root, write }
}

describe('check-readme-shots guardrail', () => {
  test('passes when all 6 real platform screenshots exist, match manifest hashes, and match current UI trees', () => {
    const { root } = makeFixtureRepo()
    try {
      const res = verifyReadmeShots(root, { strict: true, requireCurrentVersion: true })
      expect(res.ok).toBe(true)
      expect(res.errors).toEqual([])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test('fails immediately when desktop UI changes without recapturing Windows, macOS, and Ubuntu shots', () => {
    const { root, write } = makeFixtureRepo()
    try {
      write('clients/desktop/src/ui/app.rs', 'pub fn render() { /* updated toolbar */ }\n')
      const res = verifyReadmeShots(root, { strict: true })
      expect(res.ok).toBe(false)
      expect(res.staleIds).toEqual(['windows', 'macos', 'ubuntu'])
      expect(res.errors.length).toBe(3)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test('fails only affected mobile platform when iOS view changes', () => {
    const { root, write } = makeFixtureRepo()
    try {
      write('clients/ios/App/RooftopApp/Sources/RooftopApp/Views/RoomView.swift', 'struct RoomView { let v = 2 }\n')
      const res = verifyReadmeShots(root, { strict: true })
      expect(res.ok).toBe(false)
      expect(res.staleIds).toEqual(['ios'])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test('fails all 6 platforms when shared design tokens change', () => {
    const { root, write } = makeFixtureRepo()
    try {
      write('shared/design/tokens.json', '{"bg":"#0d0e12"}\n')
      const res = verifyReadmeShots(root, { strict: true })
      expect(res.ok).toBe(false)
      expect(res.staleIds).toEqual(['windows', 'macos', 'ubuntu', 'web', 'ios', 'android'])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test('rejects wrong orientation, tampered image bytes, missing README link, and legacy docs shots', () => {
    const { root, write } = makeFixtureRepo()
    try {
      // Portrait desktop image + tampered bytes
      write('docs/shots/desktop-ubuntu.webp', fakeWebp(800, 1400, 9))
      // Legacy file leftover
      write('docs/desktop-stream.webp', fakeWebp(1920, 1080, 1))
      // Missing iOS link from README
      write('README.md', REQUIRED_SHOTS.filter((s) => s.id !== 'ios').map((s) => `![${s.label}](${s.file})`).join('\n'))

      const res = verifyReadmeShots(root, { strict: true })
      expect(res.ok).toBe(false)
      expect(res.errors.some((e) => e.includes('desktop-ubuntu.webp') && e.includes('landscape'))).toBe(true)
      expect(res.errors.some((e) => e.includes('docs/desktop-stream.webp'))).toBe(true)
      expect(res.errors.some((e) => e.includes('docs/shots/mobile-ios.webp'))).toBe(true)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test('rejects unstripped EXIF/XMP/ICCP metadata chunks inside WebP screenshots', () => {
    const { root, write } = makeFixtureRepo()
    try {
      const base = fakeWebp(1920, 1080, 3)
      const exifPayload = Buffer.from('Exif\0\0leak')
      const chunk = Buffer.alloc(8 + exifPayload.length + (exifPayload.length & 1))
      chunk.write('EXIF', 0, 'ascii')
      chunk.writeUInt32LE(exifPayload.length, 4)
      exifPayload.copy(chunk, 8)
      const withExif = Buffer.concat([base, chunk])
      withExif.writeUInt32LE(withExif.length - 8, 4)
      write('docs/shots/desktop-macos.webp', withExif)

      const res = verifyReadmeShots(root, { strict: true })
      expect(res.ok).toBe(false)
      expect(res.errors.some((e) => e.includes('desktop-macos.webp') && e.includes('EXIF'))).toBe(true)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
  test('rejects theme-fragile prefers-color-scheme white-on-transparent README logo', () => {
    const { root, write } = makeFixtureRepo()
    try {
      const shots = REQUIRED_SHOTS.map((s) => `![${s.label}](${s.file})`).join('\n')
      write(
        'README.md',
        `<picture><source media="(prefers-color-scheme: dark)" srcset="clients/desktop/assets/brand/rooftop-logo-light.svg"><img src="clients/desktop/assets/brand/rooftop-logo-dark.svg"></picture>\n${shots}`,
      )
      const res = verifyReadmeShots(root, { strict: true })
      expect(res.ok).toBe(false)
      expect(res.errors.some((e) => e.includes('theme-agnostic docs/rooftop-logo.svg'))).toBe(true)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

})
