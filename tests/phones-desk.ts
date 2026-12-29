// The one door of the phones' test (tests/phones.mjs), for the phone and for its friends in a browser: the front desk and
// Rooftop's place behind a single port. Every hour said by the server becomes yesterday, 10:24:
// a photo taken today is the one taken last week. The sound of a call (/media/) goes the same way, or straight to the media server when its port is
// given, as the front door of rooftop.gg does. Usage: bun tests/phones-desk.ts PORT SERVER_PORT [MEDIA_PORT]
const [port, behind, media] = process.argv.slice(2).map(Number) as [number, number, number?]
const started = Date.now()
const noon = new Date(started)
noon.setDate(noon.getDate() - 1)
noon.setHours(10, 24, 0, 0)
const RECENT = 3_600_000
/** What the server signs carries its hour: changed, the signature is refused. */
const SIGNED = /"(sth|signature|sig_?[a-z0-9]*)":/i
/** Moments of this run, in milliseconds, moved to yesterday in the same order; anything else is left as said. */
const still = (text: string): string => SIGNED.test(text) ? text : text.replace(/(?<=:)\d{13}(?=[,}\]])/g, (n) => (Math.abs(Number(n) - started) < RECENT ? String(noon.getTime() + Math.floor(Math.max(0, Number(n) - started) / 1000)) : n))
const PLACE = /^\/(ws|api\/files|files)(\/|$)/
const hostOf = (path: string, asked: string | null): string => `${PLACE.test(path) || asked?.startsWith('hub.') ? 'hub' : 'new'}.localhost:${port}`

type Line = { path: string, head: Record<string, string>, up?: WebSocket, held: (string | Uint8Array)[] }
Bun.serve<Line>({
  port,
  hostname: '127.0.0.1',
  async fetch(request, server) {
    const { pathname, search } = new URL(request.url)
    const headers = new Headers(request.headers)
    headers.set('host', hostOf(pathname, request.headers.get('host')))
    if (request.headers.get('upgrade')) {
      const head = Object.fromEntries([...headers].filter(([k]) => /^(host|authorization|cookie|origin|user-agent)$/.test(k)))
      // A way into the sound that the server does not open to this phone is refused before the line opens, as the server
      // does: the phone then takes the other way. Refused after, it would wait for ever on « Connexion… ».
      if (pathname.startsWith('/media/')) {
        const asked = await fetch(`http://127.0.0.1:${behind}${pathname}${search}`, { headers: head })
        // The media server says 404 too, to anything that is not a socket: only our own server's words are a refusal.
        const refusal = 'No calls here'
        if (asked.status === 404 && await asked.text() === refusal) return new Response(refusal, { status: 404 })
      }
      return server.upgrade(request, { data: { path: pathname + search, head, held: [] } }) ? undefined : new Response(null, { status: 426 })
    }
    const said = await fetch(`http://127.0.0.1:${behind}${pathname}${search}`, { method: request.method, headers, body: request.body, redirect: 'manual' })
    if (!said.headers.get('content-type')?.includes('json')) return said
    // The rest of what the server says is kept: without it a browser may not read the answer.
    const kept = new Headers(said.headers)
    for (const name of ['content-length', 'content-encoding', 'etag']) kept.delete(name)
    return new Response(still(await said.text()), { status: said.status, headers: kept })
  },
  websocket: {
    open(phone) {
      const straight = media && phone.data.path.startsWith('/media/')
      const up = new WebSocket(`ws://127.0.0.1:${straight ? `${media}${phone.data.path.slice(6)}` : `${behind}${phone.data.path}`}`, { headers: phone.data.head } as never)
      up.binaryType = 'arraybuffer'
      phone.data.up = up
      up.onopen = () => { for (const early of phone.data.held.splice(0)) up.send(early) }
      up.onmessage = ({ data }) => { phone.send(typeof data === 'string' ? still(data) : new Uint8Array(data as ArrayBuffer)) }
      up.onclose = ({ code, reason }) => phone.close(code === 1000 || code >= 3000 ? code : 1011, reason)
    },
    message(phone, raw) {
      const { up, held } = phone.data
      if (up?.readyState === WebSocket.OPEN) up.send(raw)
      else held.push(raw)
    },
    close(phone) { phone.data.up?.close() },
  },
})
console.log('desk ready')
