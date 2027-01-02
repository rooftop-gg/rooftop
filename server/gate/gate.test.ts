import { afterEach, expect, test } from 'bun:test'
import type { ServerWebSocket } from 'bun'
import { LINE_HEADER, openGate, tellGate } from './gate'
import { readHeldPass } from './held-pass'

/** A server as the doorkeeper meets it: it asks to sign, says welcome, and repeats what it hears. */
function serverOn(port: number, answer: (said: { t: string; n?: number }) => string | null = () => null, info = 200) {
  const heard: string[] = []
  const sockets = new Set<ServerWebSocket<{ path: string; ip: string | null }>>()
  const server = Bun.serve<{ path: string; ip: string | null }>({
    port, hostname: '127.0.0.1',
    fetch(request, bun) {
      const path = new URL(request.url).pathname
      if (path === '/api/info') return new Response('{}', { status: info })
      return bun.upgrade(request, { data: { path, ip: request.headers.get('x-forwarded-for') } }) ? undefined : new Response('no', { status: 400 })
    },
    websocket: {
      open(ws) { sockets.add(ws); heard.push(`open ${ws.data.ip}`); if (ws.data.path === '/ws') ws.send('{"t":"challenge"}') },
      message(ws, raw) {
        heard.push(String(raw))
        const said = JSON.parse(String(raw)) as { t: string; n?: number }
        const own = answer(said)
        if (own) ws.send(own)
        else if (said.t === 'hello') ws.send('{"t":"welcome"}')
        else ws.send(JSON.stringify({ t: 'heard', n: said.n }))
      },
      close(ws) { sockets.delete(ws) },
    },
  })
  return { port: server.port!, heard, sockets, stop: (code = 1001) => { for (const ws of sockets) ws.close(code); return server.stop(true) } }
}

/** A device: it signs whenever asked, as every app of ours does. */
function device(port: number, path = '/ws') {
  const got: string[] = []
  const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`, { headers: { 'x-forwarded-for': '203.0.113.9' } } as unknown as string[])
  const closed = new Promise<number>((done) => { ws.onclose = ({ code }) => done(code) })
  ws.onopen = () => { if (path !== '/ws') ws.send('{"t":"hello","pass":"first"}') }
  ws.onmessage = ({ data }) => { got.push(String(data)); if (String(data).includes('challenge')) ws.send('{"t":"hello"}') }
  const say = (said: object): void => ws.send(JSON.stringify(said))
  const gets = async (what: string, times = 1): Promise<void> => {
    for (let i = 0; i < 300; i++) { if (got.filter((one) => one.includes(what)).length >= times) return; await Bun.sleep(10) }
    throw new Error(`never got ${what}: ${got.join(' ')}`)
  }
  return { ws, got, say, gets, closed }
}

const ends: (() => unknown)[] = []
afterEach(async () => { for (const end of ends.splice(0).reverse()) await end() })
const setUp = (holdMs = 5000) => {
  const first = serverOn(0)
  const gate = openGate({ server: `http://127.0.0.1:${first.port}`, port: 0, holdMs })
  ends.push(() => gate.stop())
  return { first, gate, port: gate.server.port! }
}
const next = (port: number, ...rest: [Parameters<typeof serverOn>[1]?, number?]) => { const server = serverOn(port, ...rest); ends.push(() => server.stop()); return server }

test('the server replaced, the line holds: signed again, and what was said meanwhile goes after the welcome, in order', async () => {
  const { first, port } = setUp()
  const one = device(port)
  await one.gets('welcome')
  await tellGate(`http://127.0.0.1:${port}`)
  one.say({ t: 'say', n: 0 })
  await first.stop()
  one.say({ t: 'say', n: 1 }); one.say({ t: 'ping' }); one.say({ t: 'say', n: 2 })
  await one.gets('pong')
  const second = next(first.port)
  await one.gets('"n":2')
  expect(second.heard).toEqual(['open 203.0.113.9', '{"t":"hello"}', '{"t":"say","n":0}', '{"t":"say","n":1}', '{"t":"say","n":2}'])
  expect(one.ws.readyState).toBe(WebSocket.OPEN)
})

test('a server that said it was going and stays is listened to again, nothing lost', async () => {
  const first = next(0)
  const gate = openGate({ server: `http://127.0.0.1:${first.port}`, port: 0, stayedMs: 200 })
  ends.push(() => gate.stop())
  const one = device(gate.server.port!)
  await one.gets('welcome')
  await tellGate(`http://127.0.0.1:${gate.server.port}`)
  one.say({ t: 'say', n: 1 })
  await Bun.sleep(50)
  expect(first.heard).not.toContain('{"t":"say","n":1}')
  await one.gets('"n":1')
})

test("friends' socket gives again the last pass it was given", async () => {
  const { first, port } = setUp()
  const one = device(port, '/api/home')
  await one.gets('welcome')
  one.say({ t: 'hello', pass: 'newer' })
  await one.gets('welcome', 2)
  await first.stop()
  const second = next(first.port)
  await one.gets('welcome', 3)
  expect(second.heard).toEqual(['open 203.0.113.9', '{"t":"hello","pass":"newer"}'])
})

test('refused once back: the line closes, and the app never reads that it was refused', async () => {
  const { first, port } = setUp()
  const one = device(port)
  await one.gets('welcome')
  await first.stop()
  next(first.port, (said) => said.t === 'hello' ? '{"t":"refused","reason":"identity"}' : null)
  expect(await one.closed).toBe(1012)
  expect(one.got.join()).not.toContain('refused')
})

test('refused at the door, with no replacement: told as it is', async () => {
  const server = next(0, (said) => said.t === 'hello' ? '{"t":"refused","reason":"password"}' : null)
  const gate = openGate({ server: `http://127.0.0.1:${server.port}`, port: 0 })
  ends.push(() => gate.stop())
  await device(gate.server.port!).gets('refused')
})

test('whoever arrives while no server is there waits for the next one', async () => {
  const { first, port } = setUp()
  await first.stop()
  const [one, friend] = [device(port), device(port, '/api/home')]
  await Bun.sleep(400)
  next(first.port)
  await one.gets('welcome')
  await friend.gets('welcome')
  expect(one.got).toEqual(['{"t":"challenge"}', '{"t":"welcome"}'])
})

test('a server that stays away: the line closes and the app knows', async () => {
  const { first, port, gate } = setUp(400)
  const one = device(port)
  await one.gets('welcome')
  await first.stop()
  expect(await one.closed).toBe(1012)
  expect(gate.lines.size).toBe(0)
})

test('the place deleted meanwhile, or the person put out: closed, never held', async () => {
  const { first, port } = setUp()
  const one = device(port)
  await one.gets('welcome')
  await first.stop()
  next(first.port, undefined, 410)
  expect(await one.closed).toBe(1001)
  const other = setUp()
  const out = device(other.port)
  await out.gets('welcome')
  await other.first.stop(4003)
  expect(await out.closed).toBe(4003)
})

test('what is kept for a server that is away has a limit, and someone leaving leaves the server too', async () => {
  const { first, port, gate } = setUp()
  const [much, gone] = [device(port), device(port)]
  await much.gets('welcome'); await gone.gets('welcome')
  gone.ws.close()
  for (let i = 0; i < 100 && first.sockets.size > 1; i++) await Bun.sleep(10)
  expect(first.sockets.size).toBe(1)
  await first.stop()
  for (let i = 0; i < 300; i++) much.say({ t: 'say', n: i })
  expect(await much.closed).toBe(1012)
  expect(gate.lines.size).toBe(0)
})

const part = (value: object): string => Buffer.from(JSON.stringify(value)).toString('base64url')
const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
const { kty, crv, x, y } = await crypto.subtle.exportKey('jwk', keys.publicKey)
const key = { kty: kty!, crv: crv!, x: x!, y: y! }
async function passFor(seconds: number, sub = 'a-1'): Promise<string> {
  const body = `${part({ alg: 'ES256' })}.${part({ sub, name: 'Ana', aud: 'localhost', exp: Date.now() / 1000 + seconds })}`
  return `${body}.${Buffer.from(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.privateKey, new TextEncoder().encode(body))).toString('base64url')}`
}

test('a pass that ran out on a line held all along is read as of when it was given, and nowhere else', async () => {
  const lineOf: string[] = []
  const server = Bun.serve({
    port: 0, hostname: '127.0.0.1',
    fetch(request, bun) { lineOf.push(request.headers.get(LINE_HEADER) ?? ''); return bun.upgrade(request, { data: undefined }) ? undefined : new Response('no') },
    websocket: { message(ws, raw) { if (String(raw).includes('hello')) ws.send('{"t":"welcome"}') } },
  })
  ends.push(() => server.stop(true))
  const gate = openGate({ server: `http://127.0.0.1:${server.port}`, port: 0 })
  ends.push(() => gate.stop())
  const at = `http://127.0.0.1:${gate.server.port}`
  const enter = async (hello: object): Promise<{ ws: WebSocket; line: string }> => {
    const ws = new WebSocket(`${at.replace('http', 'ws')}/ws`, { headers: { [LINE_HEADER]: 'mine' } } as unknown as string[])
    await new Promise((done) => { ws.onopen = done })
    ws.send(JSON.stringify(hello))
    await new Promise((done) => { ws.onmessage = done })
    return { ws, line: lineOf.at(-1)! }
  }
  const [short, other, stale] = [await passFor(0.4), await passFor(0.4, 'a-2'), await passFor(-1)]
  const ana = await enter({ t: 'hello', account: short })
  const late = await enter({ t: 'hello', account: stale })
  expect(ana.line).not.toBe('mine')
  await Bun.sleep(500)
  const read = (pass: string, line: string | undefined, gateAt: string | undefined = at) => readHeldPass(pass, key, 'localhost', line, gateAt)
  expect((await read(short, ana.line))?.account).toBe('a-1')
  // Another's pass, one already run out when given, another line, no line, a made-up one, another place, a forged one.
  expect(await read(other, ana.line)).toBeNull()
  expect(await read(stale, late.line)).toBeNull()
  expect(await read(short, late.line)).toBeNull()
  expect(await read(short, undefined)).toBeNull()
  expect(await read(short, 'mine')).toBeNull()
  expect(await readHeldPass(short, key, 'elsewhere', ana.line, at)).toBeNull()
  expect(await read(`${short.slice(0, -4)}AAAA`, ana.line)).toBeNull()
  // The line gone, so is what it was worth.
  ana.ws.close()
  for (let i = 0; i < 100 && gate.lines.size > 1; i++) await Bun.sleep(10)
  expect(await read(short, ana.line)).toBeNull()
  // The doorkeeper away: refused, never let in.
  await gate.stop()
  expect(await read(short, late.line)).toBeNull()
})
