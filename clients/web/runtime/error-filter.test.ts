import { describe, expect, test } from 'bun:test'
import { prepareClientErrorReport, reportKey, scrubClientErrorText } from './error-filter'

const OWN = 'https://rooftop.gg'

describe('client error filter & scrubber', () => {
  test('extracts own-origin file:line:col from stack on unhandledrejection when meta.filename is absent', () => {
    const err = new TypeError("Cannot read properties of undefined (reading 'foo')")
    err.stack = [
      "TypeError: Cannot read properties of undefined (reading 'foo')",
      '    at openRoom (https://rooftop.gg/app/assets/index-DE4Yi1Be.js?v=1:412:19)',
      '    at async https://rooftop.gg/app/assets/index-DE4Yi1Be.js:900:5',
    ].join('\n')
    expect(prepareClientErrorReport('page', err, undefined, OWN)).toBe(
      "Cannot read properties of undefined (reading 'foo') (index-DE4Yi1Be.js:412:19)",
    )
  })

  test('supports Safari/Firefox stack format (@url:line:col) on Capacitor and Web', () => {
    const err = new Error('boom')
    err.stack = 'openCall@capacitor://localhost/assets/index-abc123.js:88:12\n'
    expect(prepareClientErrorReport('page', err, undefined, 'capacitor://localhost')).toBe('boom (index-abc123.js:88:12)')
  })

  test('includes colno from window error metadata when provided', () => {
    const err = new Error('boom')
    err.stack = 'Error: boom\n    at foo (https://rooftop.gg/app/assets/index-abc.js:73:14204)'
    expect(prepareClientErrorReport('page', err, { filename: 'https://rooftop.gg/app/assets/index-abc.js', lineno: 73, colno: 14204 }, OWN))
      .toBe('boom (index-abc.js:73:14204)')
    expect(prepareClientErrorReport('page', 'boom', { filename: 'https://rooftop.gg/app/assets/index-abc.js', lineno: 73, colno: 14204 }, OWN))
      .toBe('boom (index-abc.js:73:14204)')
  })

  test('drops browser extension, webkit-masked-url, foreign script, and anonymous injected page errors', () => {
    const ext = new Error('extension boom')
    ext.stack = 'Error: extension boom\n    at chrome-extension://abcdef/content.js:12:4'
    expect(prepareClientErrorReport('page', ext, undefined, OWN)).toBeNull()

    const safariMasked = new Error('masked')
    safariMasked.stack = 'inject@webkit-masked-url://hidden/:1:42'
    expect(prepareClientErrorReport('page', safariMasked, undefined, OWN)).toBeNull()

    const foreign = new Error('third-party boom')
    foreign.stack = 'Error: third-party boom\n    at https://cdn.example.org/widget.js:9:1'
    expect(prepareClientErrorReport('page', foreign, { filename: 'https://cdn.example.org/widget.js', lineno: 9 }, OWN)).toBeNull()

    const injectedAnon = new TypeError("Cannot read properties of null (reading 't')")
    injectedAnon.stack = "TypeError: Cannot read properties of null (reading 't')\n    at <anonymous>:1:142"
    expect(prepareClientErrorReport('page', injectedAnon, undefined, OWN)).toBeNull()

    // Injected MAIN-world script or foreign hook throwing above an own-origin caller frame: still dropped.
    const injectedOverOwn = new TypeError("Cannot read properties of null (reading 't')")
    injectedOverOwn.stack = [
      "TypeError: Cannot read properties of null (reading 't')",
      '    at n (<anonymous>:1:4201)',
      '    at HTMLButtonElement.foo (https://rooftop.gg/app/assets/index-Cx7iUsm2.js:73:62953)',
    ].join('\n')
    expect(prepareClientErrorReport('page', injectedOverOwn, undefined, OWN)).toBeNull()

    const foreignOverOwn = new TypeError("Cannot read properties of null (reading 't')")
    foreignOverOwn.stack = [
      "TypeError: Cannot read properties of null (reading 't')",
      '    at hook (https://cdn.example.org/injected.js:1:99)',
      '    at click (https://rooftop.gg/app/assets/index-Cx7iUsm2.js:73:62953)',
    ].join('\n')
    expect(prepareClientErrorReport('page', foreignOverOwn, undefined, OWN)).toBeNull()

    // Native builtin frame above an injected/foreign frame is still classified as foreign/injected.
    const nativeOverInjected = new SyntaxError('Unexpected token x')
    nativeOverInjected.stack = [
      'SyntaxError: Unexpected token x',
      '    at JSON.parse (<anonymous>)',
      '    at hook (<anonymous>:1:88)',
      '    at click (https://rooftop.gg/app/assets/index-Cx7iUsm2.js:73:62953)',
    ].join('\n')
    expect(prepareClientErrorReport('page', nativeOverInjected, undefined, OWN)).toBeNull()

    // Firefox async*/closure frame names (`async*foo/<@url`) are matched as top frame too.
    const firefoxForeign = new TypeError('foreign boom')
    firefoxForeign.stack = [
      'async*hook/<@https://cdn.example.org/injected.js:1:42',
      'click@https://rooftop.gg/app/assets/index-Cx7iUsm2.js:73:62953',
    ].join('\n')
    expect(prepareClientErrorReport('page', firefoxForeign, undefined, OWN)).toBeNull()
  })

  test('preserves real own-origin errors thrown through a native builtin frame (no line:col on <anonymous>)', () => {
    const err = new SyntaxError('Unexpected token x in JSON for alice@example.com')
    err.stack = [
      'SyntaxError: Unexpected token x in JSON for alice@example.com',
      '    at JSON.parse (<anonymous>)',
      '    at loadState (https://rooftop.gg/app/assets/index-Cx7iUsm2.js:73:12345)',
    ].join('\n')
    expect(prepareClientErrorReport('page', err, undefined, OWN)).toBe(
      'Unexpected token x in JSON for [email] (index-Cx7iUsm2.js:73:12345)',
    )
  })

  test('still reports explicit internal errors without own-origin stack frames (non-page channels)', () => {
    expect(prepareClientErrorReport('voice_web', new Error('mic_track_ended: not taken again'), undefined, OWN)).toBe(
      'mic_track_ended: not taken again',
    )
    // Dynamic chunk import & WebAssembly load faults must NOT be suppressed as generic "Failed to fetch" noise.
    const chunkErr = new TypeError('Failed to fetch dynamically imported module: https://rooftop.gg/app/assets/room-abc.js')
    chunkErr.stack = 'TypeError: Failed to fetch dynamically imported module\n    at load (https://rooftop.gg/app/assets/index-abc.js:12:4)'
    expect(prepareClientErrorReport('page', chunkErr, undefined, OWN)).toContain('dynamically imported module')
    expect(prepareClientErrorReport('page', new Error('Failed to fetch'), undefined, OWN)).toBeNull()
  })

  test('scrubs URL secrets (http/https/ws/wss), Bearer tokens, JWTs, and emails before sending over /api/report', () => {
    const jwt = 'eyJhbGciOiJFUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdef1234567890'
    const raw = `Auth failed for alice@example.com with Bearer secret_token_12345 and ${jwt} at https://hub.rooftop.gg/i/x?key=topsecret#frag and wss://hub.rooftop.gg/ws?token=wssecret`
    const clean = scrubClientErrorText(raw)
    expect(clean).not.toContain('alice@example.com')
    expect(clean).not.toContain('secret_token_12345')
    expect(clean).not.toContain('eyJhbGci')
    expect(clean).not.toContain('topsecret')
    expect(clean).not.toContain('wssecret')
    expect(clean).not.toContain('#frag')
    expect(clean).toContain('[email]')
    expect(clean).toContain('Bearer [redacted]')
    expect(clean).toContain('https://hub.rooftop.gg/i/x')
    expect(clean).toContain('wss://hub.rooftop.gg/ws')
  })

  test('the same trouble with the keys is one report, whatever its numbers', () => {
    expect(reportKey('voice_web', 'voice_keys: mls_unreadable more: seen=yes rekeys=0 back=never said=3')).toBe(reportKey('voice_web', 'voice_keys: mls_unreadable more: seen=yes rekeys=2 back=81ms said=9'))
    expect(reportKey('voice_web', 'voice_keys: mls_unreadable more: seen=yes')).not.toBe(reportKey('voice_web', 'voice_keys: mls_back_unanswered more: seen=yes'))
  })
})
