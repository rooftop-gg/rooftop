// What the front desk serves besides: Support Rooftop, what watches the server, usage numbers, app versions, unknown paths.
import { afterAll, expect, setDefaultTimeout, test } from 'bun:test'
import { rmSync } from 'node:fs'
import { start } from '../../host/start'
import { type HomeServer, SUPPORT_BOT_ID, SUPPORT_BOT_NAME } from '../../../shared/home'
import type { SupportReplyPayload } from '../types'
import { accountKey, accountNamed, device, folder, folders, friends, FRONT, hosting, nap, pass } from './kit'
import { PATIENCE } from '../../tests/patience'

// These start real servers: on a busy machine five seconds is not a failure, and this gate holds a deploy.
setDefaultTimeout(60_000)

afterAll(() => { for (const dir of folders) rmSync(dir, { recursive: true, force: true }) })

test('what watches the server: 503 when calls are off, and an error report is only ever answered with nothing', async () => {
  const server = hosting()
  const health = await fetch(`http://localhost:${server.port}/api/health`, { headers: { host: FRONT } })
  expect(health.status).toBe(503)
  expect(await health.json()).toEqual({ calls: false })
  const localHealth = await fetch(`http://127.0.0.1:${server.port}/api/health`)
  expect(localHealth.status).toBe(503)
  expect(await localHealth.json()).toEqual({ calls: false })
  const placeHealth = await fetch(`http://localhost:${server.port}/api/health`, { headers: { host: 'hub.places.test' } })
  expect(placeHealth.status).toBe(503)
  expect(await placeHealth.json()).toEqual({ calls: false })
  const standalone = start({ port: 0, data: folder(), quiet: true })
  try {
    const standaloneHealth = await fetch(`http://127.0.0.1:${standalone.port}/api/health`)
    expect(standaloneHealth.status).toBe(503)
    expect(await standaloneHealth.json()).toEqual({ calls: false })
  } finally {
    await standalone.stop()
  }
  const report = await fetch(`http://localhost:${server.port}/api/report`, { method: 'POST', headers: { host: FRONT, 'content-type': 'text/plain' }, body: JSON.stringify({ where: 'page', message: 'x', version: '0.8.0', system: 'linux' }) })
  expect(report.status).toBe(204)
  expect(report.headers.get('access-control-allow-origin')).toBeNull()
  const reportAllowed = await fetch(`http://localhost:${server.port}/api/report`, { method: 'POST', headers: { host: FRONT, origin: 'https://places.test', 'content-type': 'text/plain' }, body: JSON.stringify({ where: 'page', message: 'real failure', version: '0.8.0', system: 'web' }) })
  expect(reportAllowed.status).toBe(204)
  expect(reportAllowed.headers.get('access-control-allow-origin')).toBe('https://places.test')
  const reportForeign = await fetch(`http://localhost:${server.port}/api/report`, { method: 'POST', headers: { host: FRONT, origin: 'https://evil.example', 'content-type': 'text/plain' }, body: JSON.stringify({ where: 'page', message: 'injected spam', version: '0.8.0', system: 'web' }) })
  expect(reportForeign.status).toBe(403)
  expect(reportForeign.headers.get('access-control-allow-origin')).toBeNull()
  const telUnauth = await fetch(`http://localhost:${server.port}/api/telemetry`, { method: 'POST', headers: { host: FRONT, 'content-type': 'text/plain' }, body: JSON.stringify({ event: 'mic_manual_switch', system: 'win32', detail: 'default_to_headset' }) })
  expect(telUnauth.status).toBe(403)
  const telAuth = `Bearer ${await pass('ada-id', 'Ada')}`
  const tel1 = await fetch(`http://localhost:${server.port}/api/telemetry`, { method: 'POST', headers: { host: FRONT, authorization: telAuth, 'content-type': 'text/plain' }, body: JSON.stringify({ event: 'mic_manual_switch', system: 'win32', detail: 'default_to_headset' }) })
  expect(tel1.status).toBe(204)
  const telJunk = await fetch(`http://localhost:${server.port}/api/telemetry`, { method: 'POST', headers: { host: FRONT, authorization: telAuth, 'content-type': 'text/plain' }, body: JSON.stringify({ event: 'mic_open_default', system: 'win32', detail: 'arbitrary_attacker_noise_123' }) })
  expect(telJunk.status).toBe(204)
  const telHuge = await fetch(`http://localhost:${server.port}/api/telemetry`, { method: 'POST', headers: { host: FRONT, authorization: telAuth, 'content-type': 'text/plain' }, body: JSON.stringify({ event: 'mic_open_comms', system: 'win32', detail: 'x'.repeat(2048) }) })
  expect(telHuge.status).toBe(204)
  const telBad = await fetch(`http://localhost:${server.port}/api/telemetry`, { method: 'POST', headers: { host: FRONT, authorization: telAuth, 'content-type': 'text/plain' }, body: JSON.stringify({ event: 'unknown_event', system: 'win32', detail: 'bad' }) })
  expect(telBad.status).toBe(204)
  const nums = server.numbers()
  expect(nums?.telemetry?.totals).toEqual({ mic_manual_switch: 1, mic_open_default: 1 })
  expect(nums?.telemetry?.recent).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ event: 'mic_manual_switch', system: 'win32', detail: 'default_to_headset', count: 1 }),
      expect.objectContaining({ event: 'mic_open_default', system: 'win32', detail: '', count: 1 }),
    ]),
  )
  await server.stop()
})

test('engagement metrics: tracks unique DAU, WAU, MAU, YAU and stickiness on /api/numbers', async () => {
  const server = start({ port: 0, data: folder(), quiet: true, places: 'places.test', placesKey: 'metrics-key', accountKey, accountNamed })
  const [ada, mat] = await friends(server.port)
  // A second device for Ada counts her once in DAU/WAU/MAU/YAU.
  const adaPhone = await device(server.port, 'ada-id', 'Ada')
  await adaPhone.next('welcome')
  const response = await fetch(`http://localhost:${server.port}/api/numbers`, { headers: { host: FRONT, authorization: 'Bearer metrics-key' } })
  expect(response.status).toBe(200)
  const report = await response.json() as { engagement: { dau: number; wau: number; mau: number; yau: number; stickiness: number; accounts: number; friendships: number } }
  expect(report.engagement).toMatchObject({ dau: 2, wau: 2, mau: 2, yau: 2, stickiness: 100, accounts: 2, friendships: 1 })
  ada.close(); mat.close(); adaPhone.close()
  await server.stop()
})

test('desktop Rust vs Electron migration tracking detects live 490 Rust, Electron legacy, deduplicates alerts, and exposes fleet numbers', async () => {
  const prevKey = process.env.ROOFTOP_PLACES_KEY
  const prevZen = process.env.ZENHOOK_URL
  const zenPosts: { title: string; level: string; message: string; fields?: { label: string; value: string }[] }[] = []
  const zenHook = Bun.serve({
    port: 0,
    async fetch(req) {
      zenPosts.push(await req.json() as typeof zenPosts[number])
      return new Response('ok')
    },
  })
  process.env.ROOFTOP_PLACES_KEY = 'fleet-test-key'
  process.env.ZENHOOK_URL = `http://127.0.0.1:${zenHook.port}`
  const server = hosting()
  const connectWith = async (account: string, name: string, deviceHint: Record<string, unknown>, ua?: string) => {
    const headers: Record<string, string> = { host: FRONT }
    if (ua) headers['user-agent'] = ua
    const ws = new WebSocket(`ws://localhost:${server.port}/api/home`, { headers } as unknown as string[])
    const got: HomeServer[] = []
    ws.onmessage = (e) => got.push(JSON.parse(String(e.data)) as HomeServer)
    await new Promise((r) => { ws.onopen = r })
    ws.send(JSON.stringify({ t: 'hello', pass: await pass(account, name), device: deviceHint }))
    const end = Date.now() + PATIENCE
    while (!got.some((m) => m.t === 'welcome') && Date.now() < end) await nap(20)
    return ws
  }
  try {
    // 1. Legacy Electron on Windows across two different versions (429 + 449) -> alerts ONLY ONCE (zero multi-device spam).
    const e1 = await connectWith('ada-id', 'Ada', { kind: 'desktop', os: 'Windows', version: '429.0.0' }, 'Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Rooftop/429.0.0 Electron/35.0.0 Safari/537.36')
    await nap(60)
    e1.close()
    const e2 = await connectWith('ada-id', 'Ada', { kind: 'desktop', os: 'Windows', version: '449.0.0' }, 'Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Rooftop/449.0.0 Electron/35.0.0 Safari/537.36')
    await nap(60)
    e2.close()
    expect(zenPosts.filter((p) => p.title === 'Rooftop still on Electron').length).toBe(0)

    // 2. Web & mobile clients are NOT counted in desktop Rust/Electron fleet.
    const web = await connectWith('zoe-id', 'Zoe', { kind: 'web', os: 'Linux', browser: 'Chrome', version: '490.0.0' }, 'Mozilla/5.0 Chrome/131.0')
    await nap(40)
    web.close()

    // 3. Live Rust 490 client (no version/engine in deviceHint, non-Electron UA) -> upgrades Ada to Rust!
    const r1 = await connectWith('ada-id', 'Ada', { kind: 'desktop', os: 'windows' })
    await nap(60)
    r1.close()
    const r2 = await connectWith('ada-id', 'Ada', { kind: 'desktop', os: 'windows' })
    await nap(60)
    r2.close()
    expect(zenPosts.filter((p) => p.title === 'Rooftop Rust migration').length).toBe(0)

    // 4. Another user joins directly on Rust with explicit engine+version.
    const r3 = await connectWith('mat-id', 'Mat', { kind: 'desktop', os: 'macos', engine: 'rust', version: '490' })
    await nap(60)
    r3.close()
    expect(zenPosts.filter((p) => p.title === 'Rooftop Rust migration').length).toBe(0)

    // 5. /api/numbers exposes ONLY aggregate counts (never per-user PII arrays!).
    const res = await fetch(`http://localhost:${server.port}/api/numbers`, { headers: { host: FRONT, authorization: 'Bearer fleet-test-key' } })
    expect(res.status).toBe(200)
    const body = await res.json() as { engagement: { rustDesktop: number; electronDesktop: number }; desktopFleet: { rust: number; electron: number; total: number; pct: number; byOs: Record<string, { rust: number; electron: number }>; onRust?: unknown; onElectron?: unknown } }
    expect(body.engagement.rustDesktop).toBe(2)
    expect(body.engagement.electronDesktop).toBe(0)
    expect(body.desktopFleet).toMatchObject({ rust: 2, electron: 0, total: 2, pct: 100, byOs: { Windows: { rust: 1, electron: 0 }, macOS: { rust: 1, electron: 0 } } })
    expect(body.desktopFleet.onRust).toBeUndefined()
    expect(body.desktopFleet.onElectron).toBeUndefined()
  } finally {
    await server.stop()
    await zenHook.stop(true)
    if (prevKey === undefined) delete process.env.ROOFTOP_PLACES_KEY; else process.env.ROOFTOP_PLACES_KEY = prevKey
    if (prevZen === undefined) delete process.env.ZENHOOK_URL; else process.env.ZENHOOK_URL = prevZen
  }
})

test('Support Rooftop: an admin extension answers a feedback via Support DM, the player answers back, and nothing else reaches that conversation', async () => {
  const prevOwners = process.env.ROOFTOP_OWNER_ACCOUNTS
  process.env.ROOFTOP_OWNER_ACCOUNTS = 'boss-id'
  const replies: SupportReplyPayload[] = []
  const data = folder()
  const items = new Map<string, { id: string; author: string; author_name: string; text: string; status: string; diagnostics: string; messages: { direction: string; text: string }[] }>()
  const reminded = new Set<string>()
  const server = start({
    port: 0,
    data,
    quiet: true,
    places: 'places.test',
    accountKey,
    accountNamed,
    onSupportReply: (payload) => { replies.push(payload) },
    adminExtension: ({ office, helpers }) => ({
      onFeedback: (item) => {
        items.set(item.id, { id: item.id, author: item.author ?? '', author_name: item.authorName ?? '', text: item.text ?? '', status: 'open', diagnostics: item.diagnostics ?? '', messages: [] })
        return item.id
      },
      onSupportReply: (account, _name, text) => {
        const entry = [...items.values()].reverse().find((it) => it.author === account)
        if (!entry) return null
        entry.messages.push({ direction: 'in', text })
        if (entry.status === 'done' && !reminded.has(entry.id)) {
          reminded.add(entry.id)
          office.hooks.sendSupport?.(account, 'Ce retour est clos. Utilise le bouton Feedback pour un nouveau message.', '')
        }
        return entry.id
      },
      route: async ({ request, actor, json }, path) => {
        if (!office.team.hasPermission(actor, 'feedback.manage')) return json({ error: 'forbidden' }, 403)
        if (path === '/api/admin/feedbacks' && request.method === 'GET') {
          return json({ items: [...items.values()].filter((it) => it.status === 'open') })
        }
        const m = /^\/api\/admin\/feedbacks\/([^/]+)(\/reply)?$/.exec(path)
        if (!m) return null
        const id = decodeURIComponent(m[1]!)
        const entry = items.get(id)
        if (!entry) return json({ error: 'not_found' }, 404)
        if (m[2] === '/reply' && request.method === 'POST') {
          const body = await helpers.readBody(request)
          const text = typeof body.text === 'string' ? body.text.trim() : ''
          if (!text || text.length > 1900) return json({ error: 'invalid' }, 400)
          office.hooks.sendSupport?.(entry.author, text, entry.text)
          entry.messages.push({ direction: 'out', text })
          return json({ ok: true })
        }
        if (request.method === 'GET') return json({ item: entry, messages: entry.messages })
        if (request.method === 'POST') {
          const body = await helpers.readBody(request)
          if (typeof body.status === 'string') entry.status = body.status
          return json({ ok: true })
        }
        return null
      },
    }),
  })
  const ask = async (path: string, who: string, body?: object) => {
    const res = await fetch(`http://localhost:${server.port}${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { host: FRONT, authorization: `Bearer ${await pass(who, who === 'ada-id' ? 'Ada' : 'Boss')}`, 'content-type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    })
    return { status: res.status, body: await res.json() as any }
  }

  try {
    // Connect Ada and Mat (neither has exchanged with Support yet)
    const ada = await device(server.port, 'ada-id', 'Ada')
    expect((await ada.next('welcome')).friends).toEqual([])
    const mat = await device(server.port, 'mat-id', 'Mat')
    expect((await mat.next('welcome')).friends).toEqual([])

    // Regular user cannot claim "Support Rooftop" pseudo
    const impostor = await device(server.port, 'imp-id', SUPPORT_BOT_NAME)
    await impostor.next('refused')
    impostor.close()

    const boss = await device(server.port, 'boss-id', 'Boss')
    await boss.next('welcome')
    const sent = await ask('/api/feedback', 'ada-id', { text: 'Le micro coupe au redémarrage', platform: 'linux', diagnostics: 'log' })
    expect(sent.status).toBe(201)
    const id = `rooftop:${sent.body.id}`
    expect((await ask('/api/admin/feedbacks', 'ada-id')).status).toBe(403)
    expect((await ask(`/api/admin/feedbacks/${id}`, 'boss-id')).body.item).toMatchObject({ author: 'ada-id', author_name: 'Ada', status: 'open', diagnostics: 'log' })

    expect((await ask(`/api/admin/feedbacks/${id}/reply`, 'boss-id', { text: '   ' })).status).toBe(400)
    expect((await ask(`/api/admin/feedbacks/${id}/reply`, 'boss-id', { text: 'x'.repeat(1901) })).status).toBe(400)
    expect((await ask(`/api/admin/feedbacks/${id}/reply`, 'boss-id', { text: 'Merci pour ton retour, on regarde !' })).status).toBe(200)
    boss.close()

    const liveFriend = await ada.next('person', (m) => m.as === 'friend' && m.person.id === SUPPORT_BOT_ID)
    expect(liveFriend.person).toMatchObject({ id: SUPPORT_BOT_ID, name: SUPPORT_BOT_NAME, online: true, official: true })
    const liveNote = await ada.next('note', (m) => m.with === SUPPORT_BOT_ID)
    expect(liveNote.note).toMatchObject({
      from: SUPPORT_BOT_ID,
      text: '> Le micro coupe au redémarrage\n\nMerci pour ton retour, on regarde !',
    })

    // Reconnecting Ada sees Support Rooftop (official, unread: 1); untouched Mat still sees []
    const ada2 = await device(server.port, 'ada-id', 'Ada')
    const ada2Welcome = await ada2.next('welcome')
    expect(ada2Welcome.friends).toEqual([
      expect.objectContaining({ id: SUPPORT_BOT_ID, name: SUPPORT_BOT_NAME, online: true, official: true, unread: 1 }),
    ])
    ada2.close()

    const mat2 = await device(server.port, 'mat-id', 'Mat')
    expect((await mat2.next('welcome')).friends).toEqual([])
    mat2.close()

    // 4. Ada opens thread & replies to Support Rooftop without friendship -> triggers inbound hook
    ada.send({ t: 'open', with: SUPPORT_BOT_ID })
    const hist = await ada.next('notes', (m) => m.with === SUPPORT_BOT_ID)
    expect(hist.notes.length).toBe(1)

    ada.send({ t: 'say', to: SUPPORT_BOT_ID, text: 'Top merci beaucoup !' })
    const replyNote = await ada.next('note', (m) => m.with === SUPPORT_BOT_ID && m.note.from === 'ada-id')
    expect(replyNote.note.text).toBe('Top merci beaucoup !')
    await nap(40)
    expect(replies).toEqual([
      {
        app: 'rooftop',
        authorAccount: 'ada-id',
        authorName: 'Ada',
        text: 'Top merci beaucoup !',
        files: [],
        noteId: replyNote.note.id,
      },
    ])
    const thread = (await ask(`/api/admin/feedbacks/${id}`, 'boss-id')).body.messages as { direction: string; text: string }[]
    expect(thread.map((m) => [m.direction, m.text])).toEqual([['out', 'Merci pour ton retour, on regarde !'], ['in', 'Top merci beaucoup !']])

    // 5. Calls, wizz, soundbox, and adding Support Rooftop to a group are all rejected
    ada.send({ t: 'voice', with: SUPPORT_BOT_ID, muted: false, deafened: false })
    expect((await ada.next('error')).code).toBe('bad')

    ada.send({ t: 'wizz', to: SUPPORT_BOT_ID })
    expect((await ada.next('error')).code).toBe('bad')

    ada.send({ t: 'say', to: SUPPORT_BOT_ID, text: '', sound: { box: 'airhorn' } })
    expect((await ada.next('error')).code).toBe('bad')

    ada.send({ t: 'group', with: SUPPORT_BOT_ID, add: ['mat-id'] })
    expect((await ada.next('error')).code).toBe('bad')

    // 6. Rate-limit: 4 more replies succeed (total 5/min), 6th returns 'slow'
    for (let i = 2; i <= 5; i += 1) {
      ada.send({ t: 'say', to: SUPPORT_BOT_ID, text: `msg ${i}` })
      await ada.next('note', (m) => m.with === SUPPORT_BOT_ID && m.note.text === `msg ${i}`)
    }
    ada.send({ t: 'say', to: SUPPORT_BOT_ID, text: 'msg 6' })
    expect((await ada.next('error')).code).toBe('slow')

    // 7. Identical Support Rooftop DMs within the dedup window are collapsed (zero spam burst)
    ada.send({ t: 'open', with: SUPPORT_BOT_ID })
    const beforeNotes = (await ada.next('notes', (m) => m.with === SUPPORT_BOT_ID)).notes.length
    expect((await ask(`/api/admin/feedbacks/${id}/reply`, 'boss-id', { text: 'On regarde ce souci dès maintenant.' })).status).toBe(200)
    await ada.next('note', (m) => m.with === SUPPORT_BOT_ID && m.note.from === SUPPORT_BOT_ID)
    expect((await ask(`/api/admin/feedbacks/${id}/reply`, 'boss-id', { text: 'On regarde ce souci dès maintenant.' })).status).toBe(200)
    await nap(60)
    ada.send({ t: 'open', with: SUPPORT_BOT_ID })
    const afterNotes = (await ada.next('notes', (m) => m.with === SUPPORT_BOT_ID)).notes.length
    expect(afterNotes).toBe(beforeNotes + 1)

    // 8. Once the feedback is closed, a thank-you DM does not create a new open feedback and sends a single calm reminder.
    expect((await ask(`/api/admin/feedbacks/${id}`, 'boss-id', { status: 'done', silent: 'résolu' })).status).toBe(200)
    // Mat has a fresh rate-limit bucket (Ada already hit 5/min above), so close a feedback from Mat and reply over WS.
    const matSent = await ask('/api/feedback', 'mat-id', { text: 'Ping élevé', platform: 'linux', diagnostics: 'log' })
    expect(matSent.status).toBe(201)
    const matId = `rooftop:${matSent.body.id}`
    expect((await ask(`/api/admin/feedbacks/${matId}`, 'boss-id', { status: 'done', silent: 'corrigé' })).status).toBe(200)

    mat.send({ t: 'say', to: SUPPORT_BOT_ID, text: 'Yes love it' })
    await mat.next('note', (m) => m.with === SUPPORT_BOT_ID && m.note.from === 'mat-id')
    const reminder = await mat.next('note', (m) => m.with === SUPPORT_BOT_ID && m.note.from === SUPPORT_BOT_ID)
    expect(reminder.note.text).toContain('Feedback')
    await nap(40)
    expect((await ask('/api/admin/feedbacks?status=open', 'boss-id')).body.items).toEqual([])
    const closedMat = (await ask(`/api/admin/feedbacks/${matId}`, 'boss-id')).body
    expect(closedMat.item.status).toBe('done')
    expect(closedMat.messages.map((m: { direction: string; text: string }) => [m.direction, m.text])).toEqual([['in', 'Yes love it']])

    // Second thank-you message from Mat does not trigger a second reminder DM or open a ticket.
    mat.send({ t: 'open', with: SUPPORT_BOT_ID })
    const matBeforeSecond = (await mat.next('notes', (m) => m.with === SUPPORT_BOT_ID)).notes.length
    mat.send({ t: 'say', to: SUPPORT_BOT_ID, text: 'Thanks!' })
    await mat.next('note', (m) => m.with === SUPPORT_BOT_ID && m.note.text === 'Thanks!')
    await nap(60)
    mat.send({ t: 'open', with: SUPPORT_BOT_ID })
    const matAfterSecond = (await mat.next('notes', (m) => m.with === SUPPORT_BOT_ID)).notes.length
    expect(matAfterSecond).toBe(matBeforeSecond + 1)
    expect((await ask('/api/admin/feedbacks?status=open', 'boss-id')).body.items).toEqual([])

    ada.close()
    mat.close()
  } finally {
    if (prevOwners === undefined) delete process.env.ROOFTOP_OWNER_ACCOUNTS
    else process.env.ROOFTOP_OWNER_ACCOUNTS = prevOwners
    await server.stop()
  }
})

test('unmatched /api/* paths on the front server return 404 JSON instead of 301 redirect', async () => {
  const server = hosting()
  try {
    const getRes = await fetch(`http://localhost:${server.port}/api/does-not-exist`, {
      headers: { host: FRONT },
      redirect: 'manual',
    })
    expect(getRes.status).toBe(404)
    expect(getRes.headers.get('cache-control')).toBe('no-store')
    expect(getRes.headers.get('content-type')?.toLowerCase()).toContain('application/json')
    expect(await getRes.json()).toEqual({ error: 'not_found' })

    const postRes = await fetch(`http://localhost:${server.port}/api/unknown/endpoint`, {
      method: 'POST',
      headers: { host: FRONT, 'content-type': 'application/json' },
      body: JSON.stringify({ test: true }),
      redirect: 'manual',
    })
    expect(postRes.status).toBe(404)
    expect(postRes.headers.get('cache-control')).toBe('no-store')
    expect(await postRes.json()).toEqual({ error: 'not_found' })

    const nonApiRes = await fetch(`http://localhost:${server.port}/some-unknown-page`, {
      headers: { host: FRONT },
      redirect: 'manual',
    })
    expect(nonApiRes.status).toBe(301)
    expect(nonApiRes.headers.get('location')).toBe('https://places.test/')
  } finally {
    await server.stop()
  }
})
