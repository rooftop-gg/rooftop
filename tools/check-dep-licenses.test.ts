import { describe, expect, test } from 'bun:test'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { auditCargoMetadata, auditNpmLock, auditProprietaryHeaders, isAllowedLicenseExpression, runDepLicenseAudit } from './check-dep-licenses.mjs'
import { generateThirdPartyNotices } from './generate-third-party-notices.mjs'

describe('tools/check-dep-licenses.mjs', () => {
  test('accepts standard permissive, weak-copyleft MPL-2.0, and permissive OR expressions', () => {
    for (const expr of [
      'MIT',
      'Apache-2.0',
      'MIT OR Apache-2.0',
      'Apache-2.0/MIT',
      'MIT OR Apache-2.0 OR LGPL-2.1-or-later',
      'Apache-2.0 OR BSL-1.0',
      '(Apache-2.0 AND BSD-3-Clause)',
      'MPL-2.0',
      'Unicode-3.0',
      '(MIT OR Apache-2.0) AND NCSA',
      'Apache-2.0 WITH LLVM-exception OR Apache-2.0 OR MIT',
    ]) {
      expect(isAllowedLicenseExpression(expr), expr).toBe(true)
    }
  })

  test('rejects GPL, AGPL, SSPL, unallowlisted LGPL, proprietary, and missing licenses', () => {
    for (const expr of [
      '',
      null,
      undefined,
      'GPL-3.0-only',
      'GPL-2.0-or-later',
      'AGPL-3.0-only',
      'SSPL-1.0',
      'LGPL-3.0-or-later',
      'Apache-2.0 AND GPL-3.0-only',
      'UNLICENSED',
      'PROPRIETARY',
      'SEE LICENSE IN LICENSE.txt',
    ]) {
      expect(isAllowedLicenseExpression(expr as string), String(expr)).toBe(false)
    }
  })

  test('auditNpmLock allows dev-only @img/sharp LGPL packages while rejecting runtime LGPL/GPL', () => {
    const ok = auditNpmLock({
      packages: {
        '': { license: 'Apache-2.0 AND AGPL-3.0-only' },
        'node_modules/vite': { license: 'MIT' },
        'node_modules/@img/sharp-libvips-linux-x64': { license: 'LGPL-3.0-or-later' },
      },
    })
    expect(ok.checked).toBe(2)
    expect(ok.violations).toEqual([])

    const bad = auditNpmLock({
      packages: {
        'node_modules/bad-gpl-dep': { license: 'GPL-3.0-only' },
        'node_modules/unallowlisted-lgpl': { license: 'LGPL-3.0-or-later' },
      },
    })
    expect(bad.violations.length).toBe(2)
  })

  test('auditCargoMetadata rejects copyleft, missing crate licenses, and undisclosed MPL-2.0 crates', () => {
    const res = auditCargoMetadata({
      packages: [
        { name: 'serde', version: '1.0.0', license: 'MIT OR Apache-2.0' },
        { name: 'bad-gpl-crate', version: '0.1.0', license: 'GPL-3.0-only' },
        { name: 'missing-lic-crate', version: '0.2.0', license: null },
        { name: 'undisclosed-mpl', version: '0.3.0', license: 'MPL-2.0' },
      ],
    }, 'Third-party notices:\n- hpke-rs* (MPL-2.0)\n')
    expect(res.checked).toBe(4)
    expect(res.violations.length).toBe(3)
  })

  test('auditProprietaryHeaders rejects proprietary EULA headers in vendored patches', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rooftop-lic-'))
    try {
      const badDir = join(dir, 'clients/desktop/patches/webrtc-sys/src/nvidia')
      mkdirSync(badDir, { recursive: true })
      const marker = 'NVIDIA end user ' + 'license agreement'
      writeFileSync(
        join(badDir, 'Sample.cpp'),
        `/* This software contains source code provided by vendor.\n * Subject to the ${marker}.\n */\n`,
      )
      const res = auditProprietaryHeaders(dir)
      expect(res.checked).toBe(1)
      expect(res.violations.length).toBe(1)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('runDepLicenseAudit passes on the live repository lockfiles and vendored patches', () => {
    const res = runDepLicenseAudit()
    expect(res.npm.checked).toBeGreaterThan(100)
    expect(res.headers.checked).toBeGreaterThan(10)
    expect(res.violations).toEqual([])
  }, 20_000)

  test('generateThirdPartyNotices emits full third-party attribution for web, server, and desktop', () => {
    const web = generateThirdPartyNotices({ target: 'web' })
    expect(web).toContain('@workadventure/noise-suppression')
    expect(web).toContain('WorkAdvetu.re')
    expect(web).toContain('webrtc-adapter')
    expect(web).toContain('BSD-3-Clause')
    expect(web).toContain('livekit-client')
    expect(web).toContain('rooftop_crypto_bg.wasm')
    expect(web).toContain('subtle@')
    expect(web).toContain('curve25519-dalek@')
    expect(web).toContain('Isis Agora Lovecruft')
    expect(web).toContain('Redistribution and use in source and binary forms')

    const server = generateThirdPartyNotices({ target: 'server' })
    expect(server).toContain('nodemailer')
    expect(server).toContain('@resvg/resvg-wasm')
    expect(server).toContain('rooftop_crypto_bg.wasm')
    expect(server).toContain('Isis Agora Lovecruft')

    const desktop = generateThirdPartyNotices({ target: 'desktop' })
    expect(desktop).toContain('WorkAdvetu.re')
    expect(desktop).toContain('webrtc-sys (NOTICE.md)')
    expect(desktop).toContain('RUST CRATE DEPENDENCIES')
    expect(desktop).toContain('subtle@')
    expect(desktop).toContain('curve25519-dalek@')
    expect(desktop).toContain('Redistribution and use in source and binary forms')
    if (desktop.includes('source=cargo-metadata')) {
      expect(desktop).toContain('FULL RUST CRATE LICENSE & NOTICE TEXTS')
      expect(desktop).toContain('Isis Agora Lovecruft')
    } else {
      // In Node/Bun-only containers without cargo, Cargo.lock fallback is allowed for non-release preview,
      // while `--require-cargo` (used by all desktop release scripts) must fail closed.
      expect(desktop).toContain('source=cargo-lock')
      expect(() => generateThirdPartyNotices({ target: 'desktop', requireCargo: true })).toThrow()
    }
  }, 20_000)

  test('generateThirdPartyNotices fails closed under requireCargo when Cargo manifest is unavailable', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rooftop-notices-nocargo-'))
    try {
      expect(() => generateThirdPartyNotices({ root: dir, target: 'desktop', requireCargo: true })).toThrow()
      expect(() => generateThirdPartyNotices({ root: dir, target: 'wasm-crypto', requireCargo: true })).toThrow()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
