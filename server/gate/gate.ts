import type { ServerWebSocket } from 'bun'

/**
 * The doorkeeper: a small program between the web front and the server, that holds people's connections while the server
 * is replaced behind it. It decides who comes in for nobody and keeps nothing on disk: the new server asks each device to sign again, as it
 * does for any connection, and the device answers on the line it already has. Nobody sees a cut; what they do meanwhile waits.
 *
 * Only the two sockets go through it (`/ws` of a place, `/api/home` of friends). It changes rarely, so it is rarely restarted.
 */

export interface GateOptions {
  /** Where the server listens, as `http://127.0.0.1:4310`. */
  server: string
  port: number
  hostname?: string
  /** How long a server may be away before people are told: past it, their line is closed and the app comes back by itself. */
  holdMs?: number
  stayedMs?: number
  log?: (line: string) => void
}

const HELD_MOST = 256
const HELD_BYTES = 1024 * 1024
const AGAIN_MS = 100
/** Everyone signing again in the same instant would be a wave for the server: spread over this long, and longer for a crowd. */
const SPREAD_MS = 400
const SPREAD_EACH_MS = 2
const SPREAD_MOST_MS = 4000
/** Back in, a device first says where it sits: what was held goes after it, or this long later when it sits nowhere. */
const SETTLE_MS = 500
/** What the server takes from one connection: so many at once (`/ws`, friends), then ten a second. A little under it. */
const BURST = 14
const BURST_FRIENDS = 40
const EACH_MS = 115
/** A server that said it was going and is still there: it listens again. */
const STAYED_MS = 6000
/** What a server says when it goes away, or what is left when it fell. Any other code is meant for the person. */
const AWAY = new Set([1001, 1006, 1011, 1012])
/** Carries a line's own number to the server, which asks back with it (`/gate/given`). Never taken from outside. */
export const LINE_HEADER = 'x-rooftop-line'
/** The front's own, and what each connection makes anew. */
const NOT_PASSED = /^(connection|upgrade|keep-alive|transfer-encoding|content-length|sec-websocket-.*)$/i

type Raw = string | Uint8Array<ArrayBuffer>
interface Hello { raw: string; pass: string | null; at: number }
interface Line {
  /** Known to the doorkeeper and the server behind it only. */
  id: string
  url: string
  friends: boolean
  headers: Record<string, string>
  up: WebSocket | null
  /** Came in at least once: only then is there something to hold. */
  welcomed: boolean
  /** Once reached a server: before that, whoever arrives while none is there waits for the next one. */
  reached: boolean
  /** The server behind has not said welcome yet, since the line was taken up again. */
  resuming: boolean
  awaySince: number
  /** The server said it is about to go: nothing more is given to it, or it would be lost with it. */
  paused: boolean
  /** The hello the server is answering: the first on a connection, the only one it reads. */
  asked: Hello | null
  /** The one it said welcome to. Friends' socket is asked nothing, so it is given again there. A later one proves nothing: the server says nothing of it. */
  entered: Hello | null
  /** Welcomed again, and what was held has not all gone yet: what is said now goes behind it. */
  settling: boolean
  /** It said where it sits since it is back: only the first time goes ahead. */
  seated: boolean
  budget: number
  /** What this line waits for next: the server looked for, or what was held sent on. */
  timer: ReturnType<typeof setTimeout> | undefined
  /** The server said it was going: how long that is believed. */
  staying: ReturnType<typeof setTimeout> | undefined
  held: Raw[]
  bytes: number
  over: boolean
}

const kindOf = (raw: string): string => {
  // Read in full only when the start does not say: every message of ours begins with its kind.
  const quick = /^\{"t":"([a-z_]+)"/.exec(raw)
  if (quick) return quick[1]!
  try { return String((JSON.parse(raw) as { t?: unknown } | null)?.t ?? '') } catch { return '' }
}

/** Which conversation it is about. What people send may be anything at all: nothing here may throw on it. */
const withIn = (raw: string): string | null => {
  try { const about = (JSON.parse(raw) as { with?: unknown } | null)?.with; return typeof about === 'string' ? about : null } catch { return null }
}
const passIn = (raw: string): string | null => {
  try { const said = JSON.parse(raw) as { account?: unknown; pass?: unknown } | null; const pass = said?.account ?? said?.pass; return typeof pass === 'string' && pass.length <= 2000 ? pass : null } catch { return null }
}

export function openGate(options: GateOptions) {
  const base = options.server.replace(/\/$/, '')
  const holdMs = options.holdMs ?? 25_000
  const lines = new Set<ServerWebSocket<Line>>()
  const byId = new Map<string, Line>()
  let looking: Promise<void> | null = null
  let resumed = 0
  let dropped = 0

  const end = (ws: ServerWebSocket<Line>, code: number, reason = ''): void => {
    const line = ws.data
    if (line.over) return
    line.over = true
    clearTimeout(line.timer)
    clearTimeout(line.staying)
    lines.delete(ws)
    byId.delete(line.id)
    const up = line.up
    line.up = null
    try { up?.close() } catch { /* already closed */ }
    try { ws.close(code, reason) } catch { /* already closed */ }
  }
  const giveUp = (ws: ServerWebSocket<Line>, why: string): void => { dropped += 1; options.log?.(`a line was dropped: ${why}`); end(ws, 1012) }

  const hold = (ws: ServerWebSocket<Line>, raw: Raw): void => {
    const line = ws.data
    // An app back in says again what it has no answer for: the same words, still waiting here.
    if (typeof raw === 'string' && kindOf(raw) === 'say' && raw.includes('"nonce":"') && line.held.includes(raw)) return
    line.held.push(raw)
    line.bytes += raw.length
    if (line.held.length > HELD_MOST || line.bytes > HELD_BYTES) giveUp(ws, 'too much was said meanwhile')
  }
  const letGo = (ws: ServerWebSocket<Line>): void => {
    const line = ws.data
    const held = line.held
    line.held = []
    line.bytes = 0
    for (const raw of held) line.up?.send(raw)
  }

  /** What was held goes at the pace the server takes, in order. */
  const flow = (ws: ServerWebSocket<Line>): void => {
    const line = ws.data
    clearTimeout(line.timer)
    if (line.over || line.resuming) return
    if (!line.paused && line.up?.readyState === WebSocket.OPEN) {
      for (; line.budget > 0 && line.held.length; line.budget -= 1) { const raw = line.held.shift()!; line.bytes -= raw.length; line.up.send(raw) }
      if (!line.held.length) { line.settling = false; return }
      line.budget += 1
    }
    line.timer = setTimeout(() => flow(ws), EACH_MS)
  }
  /** A call still ringing, as the server knows it, that was answered or turned down meanwhile: it is about to hear so. */
  const answered = (line: Line, data: string): boolean => {
    if (kindOf(data) !== 'ring') return false
    const conv = withIn(data)
    return conv !== null && line.held.some((raw) => typeof raw === 'string' && /^(decline|voice)$/.test(kindOf(raw)) && withIn(raw) === conv)
  }
  const settle = (ws: ServerWebSocket<Line>): void => {
    const line = ws.data
    line.settling = true
    line.seated = false
    clearTimeout(line.timer)
    line.budget = line.friends ? BURST_FRIENDS : BURST
    line.timer = setTimeout(() => flow(ws), SETTLE_MS)
  }

  const away = (ws: ServerWebSocket<Line>): void => {
    const line = ws.data
    line.up = null
    if (line.over) return
    if (!line.welcomed && line.reached) return end(ws, 1012)
    line.resuming = line.welcomed
    line.paused = false
    line.settling = false
    clearTimeout(line.timer)
    clearTimeout(line.staying)
    line.awaySince ||= Date.now()
    line.timer = setTimeout(() => void comeBack(ws), AGAIN_MS)
  }
  /** One looks out for the server, for everyone. */
  const look = (): Promise<void> => looking ??= (async () => {
    const until = Date.now() + holdMs
    while (Date.now() < until && lines.size) {
      const there = await fetch(`${base}/api/info`, { redirect: 'manual', signal: AbortSignal.timeout(3000) }).then((answer) => { void answer.body?.cancel(); return answer.status }, () => 0)
      if (there > 0 && there < 500) return
      await Bun.sleep(AGAIN_MS)
    }
  })().finally(() => { looking = null })
  const comeBack = async (ws: ServerWebSocket<Line>): Promise<void> => {
    const line = ws.data
    while (!line.over) {
      await look()
      await Bun.sleep(Math.random() * Math.min(SPREAD_MOST_MS, Math.max(SPREAD_MS, lines.size * SPREAD_EACH_MS)))
      if (line.over) return
      if (Date.now() - line.awaySince > holdMs) return giveUp(ws, 'no server came back')
      const there = await fetch(`${base}/api/info`, { headers: { host: line.headers.host ?? '' }, redirect: 'manual', signal: AbortSignal.timeout(3000) }).then((answer) => { void answer.body?.cancel(); return answer.status }, () => 0)
      // Deleted meanwhile: theirs to know, and the app asks by itself.
      if (there === 404 || there === 410) return end(ws, 1001)
      if (there > 0 && there < 500) break
      await Bun.sleep(AGAIN_MS)
    }
    if (!line.over) connect(ws)
  }

  /** The server asks for it just before it stops. */
  const pause = (): number => {
    const told = [...lines].filter((ws) => ws.data.welcomed && !ws.data.resuming)
    for (const ws of told) {
      const line = ws.data
      line.paused = true
      clearTimeout(line.staying)
      line.staying = setTimeout(() => { line.paused = false; if (!line.settling) { line.settling = line.seated = true; line.budget = line.friends ? BURST_FRIENDS : BURST; flow(ws) } }, options.stayedMs ?? STAYED_MS)
    }
    return told.length
  }

  const connect = (ws: ServerWebSocket<Line>): void => {
    const line = ws.data
    const up = new WebSocket(line.url, { headers: line.headers } as unknown as string[])
    up.binaryType = 'arraybuffer'
    line.up = up
    if (line.resuming) line.asked = null
    up.onopen = () => {
      if (line.over || line.up !== up) { up.close(); return }
      line.reached = true
      if (line.resuming) { if (line.friends && line.entered) up.send(line.entered.raw) } else { line.awaySince = 0; letGo(ws) }
    }
    up.onmessage = ({ data }) => {
      if (line.over || line.up !== up) return
      if (typeof data !== 'string') { ws.send(new Uint8Array(data as ArrayBuffer)); return }
      if (!line.welcomed || line.resuming) {
        const kind = kindOf(data)
        // Refused only because the server was replaced: on a line of its own the app asks again, here it would read « refused ».
        if (line.resuming && kind === 'refused') return giveUp(ws, `refused, ${/"reason":"([a-z]+)"/.exec(data)?.[1] ?? 'no reason'}`)
        ws.send(data)
        if (kind !== 'welcome') return
        line.welcomed = true
        // The same pass again is worth what it was when first given.
        if (line.asked && line.asked.pass !== line.entered?.pass) line.entered = line.asked
        line.entered ??= line.asked
        line.asked = null
        if (line.resuming) { line.resuming = false; line.awaySince = 0; resumed += 1; settle(ws) }
        return
      }
      if (line.friends && line.settling && answered(line, data)) return
      ws.send(data)
    }
    up.onclose = ({ code, reason }) => {
      if (line.over || line.up !== up) return
      if (AWAY.has(code)) away(ws)
      else end(ws, code === 1000 || code === 1008 || (code >= 3000 && code < 5000) ? code : 1011, reason)
    }
  }

  /** When a line that is being taken up again was given the pass it had come in by, or null: for that pass only. */
  const givenAt = async (request: Request): Promise<Response> => {
    const asked = await request.json().catch(() => null) as { line?: unknown; pass?: unknown } | null
    const line = byId.get(String(asked?.line ?? ''))
    const entered = line?.resuming ? line.entered : null
    return Response.json({ at: entered?.pass && entered.pass === asked?.pass ? entered.at : null })
  }

  const server = Bun.serve<Line>({
    port: options.port,
    hostname: options.hostname ?? '127.0.0.1',
    fetch(request, bun) {
      const url = new URL(request.url)
      if (url.pathname === '/gate/health') return Response.json({ lines: lines.size, waiting: [...lines].filter((ws) => ws.data.resuming).length, resumed, dropped })
      if (url.pathname === '/gate/pause' && request.method === 'POST') return Response.json({ paused: pause() })
      if (url.pathname === '/gate/given' && request.method === 'POST') return givenAt(request)
      if (url.pathname !== '/ws' && url.pathname !== '/api/home') return new Response('Not here', { status: 404 })
      const headers: Record<string, string> = {}
      request.headers.forEach((value, name) => { if (!NOT_PASSED.test(name)) headers[name] = value })
      const id = crypto.randomUUID()
      headers[LINE_HEADER] = id
      const line: Line = { id, friends: url.pathname === '/api/home', url: `${base.replace(/^http/, 'ws')}${url.pathname}${url.search}`, headers, up: null, welcomed: false, reached: false, resuming: false, awaySince: 0, paused: false, asked: null, entered: null, settling: false, seated: false, budget: 0, timer: undefined, staying: undefined, held: [], bytes: 0, over: false }
      return bun.upgrade(request, { data: line }) ? undefined : new Response('WebSocket expected', { status: 426 })
    },
    websocket: {
      maxPayloadLength: 1024 * 1024,
      idleTimeout: 120,
      perMessageDeflate: false,
      open(ws) { lines.add(ws); byId.set(ws.data.id, ws.data); connect(ws) },
      message(ws, raw) {
        const line = ws.data
        const said: Raw = typeof raw === 'string' ? raw : new Uint8Array(raw)
        if (line.over) return
        const kind = typeof said === 'string' ? kindOf(said) : ''
        const hello = typeof said === 'string' && kind === 'hello' ? { raw: said, pass: passIn(said), at: Date.now() } : null
        if (!line.welcomed && hello) line.asked ??= hello
        if (line.resuming || line.paused || line.settling) {
          // The app listens for an answer to know the line lives: it does.
          if (kind === 'ping') { ws.send('{"t":"pong"}'); return }
          if (hello && line.resuming && !line.friends) {
            // The one the server reads is the first that reaches it, not the first said.
            if (line.up?.readyState === WebSocket.OPEN) { line.asked ??= hello; line.up.send(said) }
            return
          }
          // Where it sits, all of it: it goes first, and says more than any held before it.
          if (kind === 'voice' && line.settling && !line.seated && !line.paused && line.up?.readyState === WebSocket.OPEN) {
            line.held = line.held.filter((raw) => typeof raw !== 'string' || kindOf(raw) !== 'voice')
            line.bytes = line.held.reduce((sum, raw) => sum + raw.length, 0)
            line.seated = true
            line.up.send(said)
            line.budget -= 1
            flow(ws)
            return
          }
        }
        if (line.resuming || line.paused || line.settling || line.up?.readyState !== WebSocket.OPEN) { hold(ws, said); return }
        line.up.send(said)
      },
      close(ws) { end(ws, 1000) },
    },
  })
  options.log?.(`gate on ${server.hostname}:${server.port}, in front of ${base}`)
  return { server, lines, stop: () => { for (const ws of [...lines]) end(ws, 1001); return server.stop(true) } }
}

/** `rooftop gate`: PORT is its own, ROOFTOP_GATE_SERVER the server's. */
export function runGate(): void {
  const gate = openGate({ server: process.env.ROOFTOP_GATE_SERVER ?? 'http://127.0.0.1:4310', port: Number(process.env.PORT ?? 4311), hostname: process.env.HOST ?? '127.0.0.1', log: console.log })
  // Everyone's connection is in this one program: one line's trouble is written down, and never ends the others.
  for (const trouble of ['uncaughtException', 'unhandledRejection'] as const) process.on(trouble, (error: unknown) => { console.error('[gate]', error) })
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => { void gate.stop().finally(() => process.exit(0)) })
}

/** Said by the server as it stops: from there on people's words wait at the doorkeeper. What it already sent is read meanwhile. */
export async function tellGate(gate = process.env.ROOFTOP_GATE): Promise<void> {
  if (!gate) return
  const told = await fetch(`${gate.replace(/\/$/, '')}/gate/pause`, { method: 'POST', signal: AbortSignal.timeout(500) }).then((answer) => answer.ok, () => false)
  if (told) await Bun.sleep(50)
}
