import { afterEach, beforeEach, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import type { MlsClientOp } from '../../../../shared/mls'

// As in a browser: the WASM comes from the network. Each test takes its own copy of the module, nothing loaded yet.
const g = globalThis as { window?: unknown }
const realFetch = globalThis.fetch
const bytes = readFileSync(new URL('./wasm/rooftop_crypto_bg.wasm', import.meta.url))
const wasm = () => new Response(bytes, { headers: { 'content-type': 'application/wasm' } })
const hadWindow = 'window' in g
const before = g.window
beforeEach(() => { g.window = {} })
afterEach(() => { globalThis.fetch = realFetch; if (hadWindow) g.window = before; else delete g.window })

let copy = 0
async function join(answers: Array<() => Response>) {
  let asked = 0
  // The WASM alone is counted: what another test left running may ask for something else meanwhile.
  globalThis.fetch = (async (url: unknown) => {
    if (!String(url).endsWith('.wasm')) throw new TypeError('Failed to fetch')
    return answers[Math.min(asked++, answers.length - 1)]!()
  }) as unknown as typeof fetch
  const mod = await import(`./voice-mls?load=${++copy}`) as typeof import('./voice-mls')
  const sent: MlsClientOp[] = []
  const errors: Array<{ reason: string; missing: boolean }> = []
  const ctrl = new mod.VoiceMlsController('m-a', 'scope', {
    send(op) { sent.push(op) },
    onEpochKeys() {},
    onStateChange() {},
    onError(reason, err) { errors.push({ reason, missing: err instanceof mod.VoiceCryptoMissingError }) },
  })
  await ctrl.start()
  ctrl.dispose()
  return { asked, sent: sent.map((op) => op.op), errors }
}
const offline = (): Response => { throw new TypeError('Failed to fetch') }

test('a WASM file gone after a release fails the call at once, without asking again', async () => {
  const gone = { asked: 1, sent: [], errors: [{ reason: 'wasm_init_failed', missing: true }] }
  expect(await join([() => new Response('', { status: 404 })])).toEqual(gone)
  expect(await join([() => new Response('<!doctype html>', { headers: { 'content-type': 'text/html; charset=utf-8' } })])).toEqual(gone)
})

test('a passing network failure is tried once more, then the call goes on', async () => {
  expect(await join([offline, wasm])).toEqual({ asked: 2, sent: ['join'], errors: [] })
  expect(await join([() => new Response('', { status: 503 }), wasm])).toEqual({ asked: 2, sent: ['join'], errors: [] })
})

test('a network that stays down gives up after the second try', async () => {
  expect(await join([offline])).toEqual({ asked: 2, sent: [], errors: [{ reason: 'wasm_init_failed', missing: false }] })
})

test('a request of someone else meanwhile is not taken for the WASM', async () => {
  const stray = setTimeout(() => void fetch('https://elsewhere.test/api/report').catch(() => {}), 200)
  expect(await join([offline])).toEqual({ asked: 2, sent: [], errors: [{ reason: 'wasm_init_failed', missing: false }] })
  clearTimeout(stray)
})
