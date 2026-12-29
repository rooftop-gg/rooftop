// Standalone self-hosted Home regression test:
// Verifies a bare single-server deployment (zero ROOFTOP_PLACES, zero cloud deps)
// supports local friends, DMs, DM file uploads/downloads, 1:1 DM calls, and Key Transparency.
import { expect, test } from 'bun:test'
import type { HomeClient, HomeServer } from '../../shared/home'
import type { Media } from '../calls/media'
import { folder } from '../tests/testkit'
import { start } from './start'

function fakeMedia(): Media {
  return {
    on: true,
    external: false,
    words: 'fake media',
    regions: [],
    pass: (member, room) => ({ url: 'wss://local-lk.test', token: `tok:${member.id}:${room}` }),
    remove: () => undefined,
    speak: () => undefined,
    muteAudio: () => undefined,
    close: () => undefined,
    listRooms: async () => [],
    listParticipants: async () => [],
    alive: async () => true,
    target: () => null,
    stop: () => undefined,
  }
}

async function signUpAndPass(origin: string, email: string, password: string, name: string): Promise<{ pass: string; cookie: string; account: string }> {
  const host = new URL(origin).hostname
  const res = await fetch(`${origin}/account/auth/password/sign-up`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin },
    body: JSON.stringify({ email, password }),
  })
  expect(res.status).toBe(200)
  const setCookie = res.headers.get('set-cookie') ?? ''
  const cookie = setCookie.split(';')[0] ?? ''
  expect(cookie).toContain('=')
  const nameRes = await fetch(`${origin}/account`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin, cookie },
    body: JSON.stringify({ name }),
  })
  expect(nameRes.status).toBe(200)
  const meBody = await nameRes.json() as { id?: string }
  const passRes = await fetch(`${origin}/account/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin, cookie },
    body: JSON.stringify({ aud: host }),
  })
  expect(passRes.status).toBe(200)
  const passJson = await passRes.json() as { token: string }
  return { pass: passJson.token, cookie, account: meBody.id ?? '' }
}

async function connectHome(origin: string, pass: string) {
  const ws = new WebSocket(`${origin.replace(/^http/, 'ws')}/api/home`)
  const queue: HomeServer[] = []
  const waiters: { match: (m: HomeServer) => boolean; resolve: (m: HomeServer) => void }[] = []
  ws.onmessage = (ev) => {
    const msg = JSON.parse(String(ev.data)) as HomeServer
    const idx = waiters.findIndex((w) => w.match(msg))
    if (idx >= 0) { waiters.splice(idx, 1)[0]!.resolve(msg); return }
    queue.push(msg)
  }
  const next = <T extends HomeServer>(match: (m: HomeServer) => boolean, ms = 4000): Promise<T> => {
    const idx = queue.findIndex(match)
    if (idx >= 0) return Promise.resolve(queue.splice(idx, 1)[0] as T)
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('home ws timeout')), ms)
      waiters.push({ match, resolve: (m) => { clearTimeout(timer); resolve(m as T) } })
    })
  }
  await new Promise<void>((resolve, reject) => {
    ws.onopen = () => resolve()
    ws.onerror = () => reject(new Error('home ws failed'))
  })
  const send = (m: HomeClient) => ws.send(JSON.stringify(m))
  send({ t: 'hello', pass })
  const welcome = await next<Extract<HomeServer, { t: 'welcome' }>>((m) => m.t === 'welcome')
  return { ws, welcome, send, next, close: () => ws.close() }
}

test('standalone self-hosted server exposes /api/home for local friends, DMs, attachments, and 1:1 calls with zero ROOFTOP_PLACES', async () => {
  const srv = start({
    port: 0,
    data: folder(),
    media: fakeMedia(),
    quiet: true,
    reconcileEvery: 0,
    accountService: { checkMx: async () => true },
  })
  const origin = `http://127.0.0.1:${srv.port}`
  try {
    const info = await (await fetch(`${origin}/api/info`)).json() as { home?: boolean; auth?: { emailPassword?: boolean } }
    expect(info.home).toBe(true)
    expect(info.auth?.emailPassword).toBe(true)

    // Key Transparency STH answers cleanly on standalone server
    const sth = await fetch(`${origin}/api/kt/sth`)
    expect(sth.status).toBe(200)

    const aliceAcc = await signUpAndPass(origin, 'alice@guild.test', 'StrongPass123!', 'Alice')
    const kenjiAcc = await signUpAndPass(origin, 'kenji@guild.test', 'StrongPass123!', 'Kenji')

    const alice = await connectHome(origin, aliceAcc.pass)
    const kenji = await connectHome(origin, kenjiAcc.pass)

    // Friend request + accept
    alice.send({ t: 'add', name: 'Kenji' })
    const ask = await kenji.next<Extract<HomeServer, { t: 'person' }>>((m) => m.t === 'person' && m.as === 'ask')
    expect(ask.person.id).toBe(alice.welcome.me)
    kenji.send({ t: 'accept', id: alice.welcome.me })
    await alice.next((m) => m.t === 'person' && m.as === 'friend' && m.person.id === kenji.welcome.me)

    // Upload a DM attachment locally on /api/home/files and serve it from /home/files/<id>
    const txtBytes = new TextEncoder().encode('hello standalone dm file')
    const upRes = await fetch(`${origin}/api/home/files?name=note.txt`, {
      method: 'POST',
      headers: { authorization: `Bearer ${alice.welcome.upload}`, 'content-type': 'text/plain' },
      body: txtBytes,
    })
    expect(upRes.status).toBe(200)
    const uploaded = await upRes.json() as { id: string }
    expect(uploaded.id).toMatch(/^[a-f0-9]{32}$/)
    const dlRes = await fetch(`${origin}/home/files/${uploaded.id}`)
    expect(dlRes.status).toBe(200)
    expect(await dlRes.text()).toBe('hello standalone dm file')

    // Send DM with attachment
    alice.send({ t: 'say', to: kenji.welcome.me, text: 'Salut Kenji!', files: [uploaded.id] })
    const gotDm = await kenji.next<Extract<HomeServer, { t: 'note' }>>((m) => m.t === 'note' && m.note.text === 'Salut Kenji!')
    expect(gotDm.note.files?.[0]?.id).toBe(uploaded.id)

    // 1:1 DM voice call issues a LiveKit media pass on the standalone server
    alice.send({ t: 'voice', with: kenji.welcome.me, muted: false, deafened: false })
    const mediaPass = await alice.next<Extract<HomeServer, { t: 'media' }>>((m) => m.t === 'media')
    expect(mediaPass.url).toBe('wss://local-lk.test')
    expect(mediaPass.token).toContain(alice.welcome.me)

    alice.close()
    kenji.close()
  } finally {
    await srv.stop()
  }
})
