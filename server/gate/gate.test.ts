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
        let said: { t: string; n?: number }
        try { said = JSON.parse(String(raw)) as typeof said } catch { return }
        if (!said?.t) return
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
function device(port: number, path = '/ws', hello = '{"t":"hello","pass":"first"}') {
  const got: string[] = []
  const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`, { headers: { 'x-forwarded-for': '203.0.113.9' } } as unknown as string[])
  const closed = new Promise<number>((done) => { ws.onclose = ({ code }) => done(code) })
  ws.onopen = () => { if (path !== '/ws') ws.send(hello) }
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

test("friends' socket gives again what it came in by, in whatever order it is written, never a pass shown later", async () => {
  const { first, port } = setUp()
  // As an iPhone writes it: the kind is not always first.
  const hello = '{"pass":"first","device":{"kind":"ios"},"t":"hello"}'
  const one = device(port, '/api/home', hello)
  await one.gets('welcome')
  one.say({ t: 'hello', pass: 'newer' })
  await one.gets('welcome', 2)
  await first.stop()
  const second = next(first.port)
  await one.gets('welcome', 3)
  expect(second.heard).toEqual(['open 203.0.113.9', hello])
})

test('back in, where it sits goes before what was held, and a crowd of messages goes at the pace the server takes', async () => {
  const { first, port } = setUp()
  const one = device(port)
  await one.gets('welcome')
  await first.stop()
  one.say({ t: 'voice', n: -1 })
  for (let i = 1; i <= 24; i++) one.say({ t: 'say', n: i })
  const at: number[] = []
  const second = next(first.port, (said) => { if (said.t === 'say') at.push(performance.now()); return null })
  await one.gets('welcome', 2)
  one.say({ t: 'voice', n: 0 })
  one.say({ t: 'say', n: 25 })
  await one.gets('"n":25')
  const said = second.heard.slice(2).map((raw) => (JSON.parse(raw) as { n: number }).n)
  expect(said).toEqual([0, ...Array.from({ length: 25 }, (_, i) => i + 1)])
  // The server takes twenty at once, then ten a second: one more would be refused.
  let tokens = 18
  for (let i = 1; i < at.length; i++) { tokens = Math.min(20, tokens - 1 + (at[i]! - at[i - 1]!) / 100); expect(tokens).toBeGreaterThan(1) }
})

test('two updates one after the other: what was said between them waits for the last, and goes once', async () => {
  const first = serverOn(0)
  const gate = openGate({ server: `http://127.0.0.1:${first.port}`, port: 0, stayedMs: 900 })
  ends.push(() => gate.stop())
  const at = `http://127.0.0.1:${gate.server.port}`
  const one = device(gate.server.port!)
  await one.gets('welcome')
  await tellGate(at)
  await first.stop()
  const second = serverOn(first.port)
  await one.gets('welcome', 2)
  await tellGate(at)
  // The first update's own wait ends about now: it has no say in the second.
  one.say({ t: 'say', n: 7, nonce: 'x' }); one.say({ t: 'say', n: 7, nonce: 'x' })
  await Bun.sleep(700)
  expect(second.heard.filter((raw) => raw.includes('"n":7'))).toEqual([])
  await second.stop()
  const third = next(first.port)
  await one.gets('"n":7')
  expect(third.heard.filter((raw) => raw.includes('"n":7'))).toHaveLength(1)
})

test('a call turned down while the server was away does not ring again', async () => {
  const { first, port } = setUp()
  const [one, other] = [device(port, '/api/home'), device(port, '/api/home')]
  await one.gets('welcome'); await other.gets('welcome')
  await first.stop()
  one.say({ t: 'decline', with: 'bob' })
  // Anyone may write anything: it goes on to the server, which is used to it, and breaks nothing here.
  for (const broken of ['{"t":"voice"', '{"t":"decline","with":', 'null', '[]', '']) other.ws.send(broken)
  const second = next(first.port)
  await one.gets('welcome', 2); await other.gets('welcome', 2)
  for (const ws of second.sockets) ws.send('{"t":"ring","with":"bob","from":"bob"}')
  await other.gets('ring')
  await one.gets('heard')
  expect(one.got.join()).not.toContain('ring"')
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

test('a pass that ran out on a line held all along is read as of when it was given: for that line, that pass and that moment only', async () => {
  let gateAt = ''
  let gone = false
  const lines: string[] = []
  const answers: (string | null)[] = []
  const read = (pass: unknown, line: string | undefined, address = 'localhost') => readHeldPass(pass, key, address, line, () => !gone, gateAt)
  const serve = (port: number) => {
    const open = new Set<ServerWebSocket<string>>()
    const welcomed = new Set<ServerWebSocket<string>>()
    const server = Bun.serve<string>({
      port, hostname: '127.0.0.1',
      fetch(request, bun) {
        if (new URL(request.url).pathname === '/api/info') return new Response('{}')
        const line = request.headers.get(LINE_HEADER) ?? ''
        lines.push(line)
        return bun.upgrade(request, { data: line }) ? undefined : new Response('no')
      },
      websocket: {
        open(ws) { open.add(ws) },
        async message(ws, raw) {
          const said = JSON.parse(String(raw)) as { t: string; pass?: string }
          // As ours does: a hello on a connection already in is not answered.
          if (said.t !== 'hello' || welcomed.has(ws)) return
          welcomed.add(ws)
          const claim = await read(said.pass, ws.data)
          answers.push(claim?.account ?? null)
          // While it is being taken up, and only then: nothing else opens by this line.
          if (!claim) return void ws.send('{"t":"refused"}')
          ws.send('{"t":"welcome"}')
        },
      },
    })
    return { port: server.port!, stop: () => { for (const ws of open) ws.close(1001); return server.stop(true) } }
  }
  let server = serve(0)
  const gate = openGate({ server: `http://127.0.0.1:${server.port}`, port: 0 })
  ends.push(() => gate.stop())
  gateAt = `http://127.0.0.1:${gate.server.port}`
  const replace = async (): Promise<void> => { await server.stop(); server = serve(server.port) }
  ends.push(() => server.stop())
  const [short, other] = [await passFor(0.5), await passFor(0.5, 'a-2')]
  const ana = device(gate.server.port!, '/api/home', JSON.stringify({ t: 'hello', pass: short }))
  await ana.gets('welcome')
  // Someone else's pass, good when shown on a line already in: worth nothing later.
  ana.say({ t: 'hello', pass: other })
  await Bun.sleep(700)
  const line = lines.at(-1)!
  expect(await read(short, line)).toBeNull()
  await replace()
  await ana.gets('welcome', 2)
  expect(answers.at(-1)).toBe('a-1')
  await replace()
  await ana.gets('welcome', 3)
  // Asked while the line is away: that pass only, on that line, for that place, untouched.
  await server.stop()
  await Bun.sleep(50)
  expect((await read(short, line))?.account).toBe('a-1')
  for (const no of [read(other, line), read(short, undefined), read(short, 'made-up'), read(short, line, 'elsewhere'), read(`${short.slice(0, -4)}AAAA`, line)]) expect(await no).toBeNull()
  // The account deleted, or the session ended, while it was held.
  gone = true
  server = serve(server.port)
  expect(await ana.closed).toBe(1012)
  expect(await read(short, line)).toBeNull()
})
