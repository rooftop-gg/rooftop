#!/usr/bin/env bun
// Real WebKit E2EE SFrame Worker Seam Test:
// Executes inside an actual Playwright WebKit browser engine (same WebKit SerializedScriptValue
// engine as Safari & iOS WKWebView) over a real Secure Context (`http://127.0.0.1`) with real
// Dedicated Web Workers and real WebCrypto (`crypto.subtle` HKDF + AES-GCM).
//
// Proves:
//   1. Passing a raw `CryptoKey('HKDF')` across `Worker.postMessage` reproduces Safari/iOS's
//      exact `DataCloneError` in real WebKit (or logs if a future WebKit adds HKDF cloning).
//   2. `wrapRawHkdfKey` + `wrapSFrameWorkerOnMessage` transfers raw 32-byte material cleanly into
//      a real WebKit Worker, imports a real `CryptoKey('HKDF')` inside the worker, derives the
//      exact same 128-bit AES-GCM SFrame key as the main thread (bit-for-bit), and preserves
//      strict FIFO ordering (`setKey` finishes before a back-to-back `encode` runs).
//   3. `safeWorkerPostMessage` degrades gracefully when the worker emits a `ratchetKey` message
//      carrying a non-cloneable HKDF `CryptoKey`, preserving `chainKey` without crashing WebKit.
//   4. Key import errors inside `wrapSFrameWorkerOnMessage` surface via `onError` (`kind: 'error'`)
//      without poisoning subsequent FIFO messages.

import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createRequire } from 'node:module'

const root = resolve(import.meta.dir, '..')
const require = createRequire(import.meta.url)
let playwright
try {
  playwright = require('playwright')
} catch {
  playwright = require(resolve(process.env.HOME || '', 'node_modules/playwright'))
}

const work = mkdtempSync(join(tmpdir(), 'rooftop-webkit-sframe-'))
let server = null
let browser = null

const failures = []
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`)
  if (!ok) failures.push(name)
}

try {
  // Bundle our REAL `clients/web/runtime/crypto/sframe-key-wire.ts` as browser ESM so the WebKit page
  // and real WebKit Dedicated Worker execute the exact shipped production code.
  const built = await Bun.build({
    entrypoints: [join(root, 'clients/web/runtime/crypto/sframe-key-wire.ts')],
    outdir: work,
    format: 'esm',
    target: 'browser',
  })
  if (!built.success) {
    throw new Error(`Bun.build failed: ${built.logs.map((l) => l.message).join('; ')}`)
  }
  const wireJs = readFileSync(join(work, 'sframe-key-wire.js'), 'utf8')

  const workerJs = `
import { wrapSFrameWorkerOnMessage, safeWorkerPostMessage } from '/sframe-key-wire.js'

const post = safeWorkerPostMessage(self.postMessage.bind(self))
const order = []
let activeKey = null

async function deriveAesRaw(hkdfKey) {
  const salt = new TextEncoder().encode('rooftop-sframe-webkit-salt')
  const info = new TextEncoder().encode('SFrame 1.0 Secret key AES-GCM-128')
  const aesKey = await crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt, info },
    hkdfKey,
    { name: 'AES-GCM', length: 128 },
    true,
    ['encrypt', 'decrypt'],
  )
  return Array.from(new Uint8Array(await crypto.subtle.exportKey('raw', aesKey)))
}

self.onmessage = wrapSFrameWorkerOnMessage(
  (ev) => {
    const msg = ev.data
    if (msg.kind === 'setKey') {
      activeKey = msg.data.key
      order.push('setKey:' + (activeKey && activeKey.algorithm ? activeKey.algorithm.name : 'missing'))
      return
    }
    if (msg.kind === 'encode') {
      order.push('encode:' + msg.data.seq)
      Promise.resolve()
        .then(() => deriveAesRaw(activeKey))
        .then((derived) => post({ kind: 'result', data: { order: [...order], derived } }))
        .catch((err) => post({ kind: 'error', data: { message: String(err && err.message || err) } }))
      return
    }
    if (msg.kind === 'triggerRatchet') {
      const chainKey = new Uint8Array([10, 20, 30, 40, 50, 60, 70, 80]).buffer
      post({
        kind: 'ratchetKey',
        data: {
          participantIdentity: 'peer-ios',
          ratchetResult: { chainKey, cryptoKey: activeKey },
        },
      })
      return
    }
    if (msg.kind === 'ping') {
      post({ kind: 'pong', data: { seq: msg.data.seq } })
    }
  },
  (bytes) => {
    if (bytes.byteLength === 1 && bytes[0] === 0xff) {
      return Promise.reject(new Error('synthetic_import_failure'))
    }
    return crypto.subtle.importKey('raw', bytes.slice().buffer, 'HKDF', false, ['deriveBits', 'deriveKey'])
  },
  (err) => {
    post({ kind: 'error', data: { message: err instanceof Error ? err.message : String(err) } })
  },
)
`

  const html = `<!doctype html><html><body><script type="module">
import { wrapRawHkdfKey } from '/sframe-key-wire.js'

window.__runWebKitSFrameTest = async () => {
  const rawBytes = new Uint8Array(32)
  for (let i = 0; i < 32; i++) rawBytes[i] = (i * 11 + 7) & 0xff

  const mainHkdf = await crypto.subtle.importKey('raw', rawBytes, 'HKDF', false, ['deriveBits', 'deriveKey'])
  const salt = new TextEncoder().encode('rooftop-sframe-webkit-salt')
  const info = new TextEncoder().encode('SFrame 1.0 Secret key AES-GCM-128')
  const mainAes = await crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt, info },
    mainHkdf,
    { name: 'AES-GCM', length: 128 },
    true,
    ['encrypt', 'decrypt'],
  )
  const expectedAesBytes = Array.from(new Uint8Array(await crypto.subtle.exportKey('raw', mainAes)))

  const worker = new Worker('/worker.js', { type: 'module' })
  const inbox = []
  let wake = null
  worker.onmessage = (ev) => {
    inbox.push(ev.data)
    if (wake) { const fn = wake; wake = null; fn() }
  }
  const waitFor = async (kind, ms = 5000) => {
    const deadline = Date.now() + ms
    while (true) {
      const idx = inbox.findIndex((m) => m && m.kind === kind)
      if (idx >= 0) return inbox.splice(idx, 1)[0]
      if (Date.now() > deadline) throw new Error('timeout waiting for ' + kind + '; got=' + JSON.stringify(inbox))
      await new Promise((r) => { wake = r; setTimeout(r, 25) })
    }
  }

  // 1. Direct CryptoKey('HKDF') postMessage reproduction in real WebKit
  let rawCloneError = null
  try {
    worker.postMessage({ kind: 'noop', data: { key: mainHkdf } })
  } catch (err) {
    rawCloneError = { name: err && err.name, message: err && err.message }
  }

  // 2. Wrapped raw bytes -> worker importKey('HKDF') + immediate back-to-back encode (FIFO check)
  worker.postMessage({ kind: 'setKey', data: { key: wrapRawHkdfKey(rawBytes), keyIndex: 0 } })
  worker.postMessage({ kind: 'encode', data: { seq: 42 } })
  const res = await waitFor('result')

  // 3. Worker -> Main safeWorkerPostMessage auto-ratchet containing HKDF CryptoKey
  worker.postMessage({ kind: 'triggerRatchet', data: {} })
  const ratchet = await waitFor('ratchetKey')
  const ratchetChain = Array.from(new Uint8Array(ratchet.data.ratchetResult.chainKey))

  // 4. Error propagation without poisoning the FIFO queue
  worker.postMessage({ kind: 'setKey', data: { key: wrapRawHkdfKey(new Uint8Array([0xff])), keyIndex: 1 } })
  worker.postMessage({ kind: 'ping', data: { seq: 99 } })
  const errMsg = await waitFor('error')
  const pongMsg = await waitFor('pong')

  worker.terminate()
  return {
    ua: navigator.userAgent,
    rawCloneError,
    order: res.data.order,
    derivedMatch: JSON.stringify(res.data.derived) === JSON.stringify(expectedAesBytes),
    ratchetParticipant: ratchet.data.participantIdentity,
    ratchetChain,
    errMessage: errMsg.data.message,
    pongSeq: pongMsg.data.seq,
  }
}
</script></body></html>`

  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(req) {
      const { pathname } = new URL(req.url)
      if (pathname === '/') return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8' } })
      if (pathname === '/sframe-key-wire.js') return new Response(wireJs, { headers: { 'content-type': 'application/javascript; charset=utf-8' } })
      if (pathname === '/worker.js') return new Response(workerJs, { headers: { 'content-type': 'application/javascript; charset=utf-8' } })
      return new Response('not found', { status: 404 })
    },
  })

  browser = await playwright.webkit.launch({ headless: true })
  const context = await browser.newContext()
  const page = await context.newPage()
  const pageErrors = []
  page.on('pageerror', (e) => pageErrors.push(e.message))

  await page.goto(`http://127.0.0.1:${server.port}/`, { waitUntil: 'load' })
  const result = await page.evaluate(() => window.__runWebKitSFrameTest())

  check('executed on real WebKit engine', /AppleWebKit/i.test(result.ua), result.ua)
  check(
    'direct CryptoKey(HKDF) Worker.postMessage throws DataCloneError in real WebKit (reproduces Safari/iOS root cause)',
    result.rawCloneError?.name === 'DataCloneError',
    JSON.stringify(result.rawCloneError),
  )
  check(
    'wrapRawHkdfKey + wrapSFrameWorkerOnMessage imports HKDF CryptoKey in strict FIFO order',
    JSON.stringify(result.order) === JSON.stringify(['setKey:HKDF', 'encode:42']),
    JSON.stringify(result.order),
  )
  check(
    'worker-derived 128-bit AES-GCM SFrame key matches main thread bit-for-bit',
    result.derivedMatch === true,
  )
  check(
    'safeWorkerPostMessage survives worker->main ratchetKey carrying HKDF CryptoKey with intact chainKey',
    result.ratchetParticipant === 'peer-ios' && JSON.stringify(result.ratchetChain) === JSON.stringify([10, 20, 30, 40, 50, 60, 70, 80]),
    JSON.stringify({ participant: result.ratchetParticipant, chain: result.ratchetChain }),
  )
  check(
    'importHkdfKey error surfaces via onError without poisoning subsequent FIFO worker messages',
    result.errMessage === 'synthetic_import_failure' && result.pongSeq === 99,
    JSON.stringify({ errMessage: result.errMessage, pongSeq: result.pongSeq }),
  )
  check('zero uncaught WebKit page errors', pageErrors.length === 0, JSON.stringify(pageErrors))
} finally {
  await browser?.close().catch(() => {})
  server?.stop?.(true)
  rmSync(work, { recursive: true, force: true })
}

if (failures.length) {
  console.error(`WebKit SFrame E2EE test failed: ${failures.join(', ')}`)
  process.exit(1)
}
console.log('ALL WEBKIT SFRAME E2EE CHECKS PASSED')
