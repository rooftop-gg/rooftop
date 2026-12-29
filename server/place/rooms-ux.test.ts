import { describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PROTOCOL, type ClientMessage, type ServerMessage } from '../../shared/protocol'
import type { PublicKeyJwk } from '../../shared/account'
import { openSteps } from '../counts/steps'
import { start } from '../host/start'
import { mintLocalPass } from '../tests/local-pass'
import { auditSeoHtml } from '../../tools/seo-audit'

type Of<T extends ServerMessage['t']> = Extract<ServerMessage, { t: T }>
const ALGORITHM = { name: 'ECDSA', namedCurve: 'P-256' } as const

async function person(port: number, name: string, extra: { admin?: string; host?: string; account?: string; invite?: string; expectRefused?: boolean } = {}) {
  const pair = await crypto.subtle.generateKey(ALGORITHM, true, ['sign', 'verify'])
  const { x, y } = await crypto.subtle.exportKey('jwk', pair.publicKey)
  const resolvedAccount = extra.account ?? await mintLocalPass(port, name, { host: extra.host, pair })
  const socket = extra.host ? new WebSocket(`ws://localhost:${port}/ws`, { headers: { host: extra.host } }) : new WebSocket(`ws://localhost:${port}/ws`)
  const inbox: ServerMessage[] = []
  let wake: (() => void) | null = null
  socket.onmessage = (event) => { inbox.push(JSON.parse(String(event.data)) as ServerMessage); wake?.() }
  const next = async <T extends ServerMessage['t']>(kind: T, match: (message: Of<T>) => boolean = () => true): Promise<Of<T>> => {
    const end = Date.now() + 3000
    for (;;) {
      const at = inbox.findIndex((message) => message.t === kind && match(message as Of<T>))
      if (at >= 0) return inbox.splice(at, 1)[0] as Of<T>
      if (Date.now() > end) throw new Error(`${name}: no « ${kind} » came`)
      await new Promise<void>((resolve) => { wake = resolve; setTimeout(resolve, 40) })
    }
  }
  const send = (message: ClientMessage): void => socket.send(JSON.stringify(message))
  const challenge = await next('challenge')
  const signed = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, new TextEncoder().encode(challenge.nonce))
  send({
    t: 'hello',
    protocol: PROTOCOL,
    key: { kty: 'EC', crv: 'P-256', x: x!, y: y! },
    signature: Buffer.from(signed).toString('base64url'),
    name,
    ...(extra.admin ? { admin: extra.admin } : {}),
    ...(resolvedAccount ? { account: resolvedAccount } : {}),
    ...(extra.invite ? { invite: extra.invite } : {}),
  })
  const welcome = extra.expectRefused ? undefined : await next('welcome')
  return { socket, next, send, welcome, inbox }
}

const passes = await crypto.subtle.generateKey(ALGORITHM, true, ['sign', 'verify'])
const { kty: passKty, crv: passCrv, x: passX, y: passY } = await crypto.subtle.exportKey('jwk', passes.publicKey)
const passKey: PublicKeyJwk = { kty: passKty!, crv: passCrv!, x: passX!, y: passY! }
const b64Part = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url')
async function issuePass(sub: string, name: string, aud: string): Promise<string> {
  const body = `${b64Part({ alg: 'ES256', typ: 'JWT' })}.${b64Part({ sub, name, aud, exp: Date.now() / 1000 + 300 })}`
  const signed = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, passes.privateKey, new TextEncoder().encode(body))
  return `${body}.${Buffer.from(signed).toString('base64url')}`
}

describe('rooms UX: ephemeral vs persistent', () => {
  test('Hall allows explicit persistent rooms (never expire) at creation, plus live ephemeral toggle', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rooftop-rooms-ux-'))
    const srv = start({ data: dir, port: 0, open: true, ephemeralMs: 80, quiet: true })
    srv.store.setSetting('admin_key', 'the-key')
    try {
      const a = await person(srv.port, 'Alice', { admin: 'the-key' })

      // 1. Create an explicit persistent room in the Hall
      a.send({ t: 'channel', op: 'create', name: 'Team HQ', kind: 'voice', ephemeral: false })
      const m1 = await a.next('channels', (m) => m.channels.some((c) => c.name === 'Team HQ' && c.kind === 'voice'))
      const hq = m1.channels.find((c) => c.name === 'Team HQ' && c.kind === 'voice')!
      expect(hq.ephemeral).toBeUndefined()

      // 2. Create a default (ephemeral) room in the Hall -> expires automatically after ephemeralMs
      a.send({ t: 'channel', op: 'create', name: 'Quick Call', kind: 'voice' })
      const m2 = await a.next('channels', (m) => m.channels.some((c) => c.name === 'Quick Call' && c.kind === 'voice'))
      const qc = m2.channels.find((c) => c.name === 'Quick Call' && c.kind === 'voice')!
      expect(qc.ephemeral).toBe(true)

      // Wait for Quick Call to expire, while Team HQ stays persistent
      await a.next('channels', (m) => !m.channels.some((c) => c.id === qc.id))
      await new Promise((r) => setTimeout(r, 120))
      expect(srv.store.channel(qc.id)).toBeNull()
      expect(srv.store.channel(hq.id)).not.toBeNull()

      a.socket.close()
    } finally {
      await srv.stop()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('Private server supports explicit ephemeral breakout rooms that auto-close when empty', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rooftop-rooms-priv-'))
    const srv = start({ data: dir, port: 0, open: false, ephemeralMs: 80, quiet: true })
    srv.store.setSetting('admin_key', 'the-key')
    try {
      const admin = await person(srv.port, 'Ayk', { admin: 'the-key' })
      admin.send({ t: 'channel', op: 'create', name: 'Breakout', kind: 'voice', ephemeral: true })
      const m = await admin.next('channels', (c) => c.channels.some((x) => x.name === 'Breakout' && x.kind === 'voice'))
      const br = m.channels.find((c) => c.name === 'Breakout' && c.kind === 'voice')!
      expect(br.ephemeral).toBe(true)

      await admin.next('channels', (c) => !c.channels.some((x) => x.id === br.id))
      expect(srv.store.channel(br.id)).toBeNull()
      admin.socket.close()
    } finally {
      await srv.stop()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('openSteps records anonymous Modèle B UX telemetry counters and rejects unknown events', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rooftop-steps-ux-'))
    const steps = openSteps(dir)
    try {
      expect(steps.telemetry('ux_directory_query', 'server', 'filtered')).toBe(true)
      expect(steps.telemetry('unknown_pii_event', 'web', 'nicolas')).toBe(false)

      const rep = steps.report()
      expect(rep.telemetry?.totals.ux_directory_query).toBe(1)
      expect(rep.telemetry?.totals.unknown_pii_event).toBeUndefined()
    } finally {
      steps.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('openSteps records cross-platform streaming perf telemetry, rejects PII details, and prints perf breakdown', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rooftop-steps-perf-'))
    const steps = openSteps(dir)
    try {
      expect(steps.telemetry('perf_hw_probe', 'native-win32', 'h264hw_av1no')).toBe(true)
      expect(steps.telemetry('perf_stream_enc_init', 'native-win32', 'h264_hw_3l_1080p60')).toBe(true)
      expect(steps.telemetry('perf_stream_hw_fallback', 'native-win32', 'h264_to_h264')).toBe(true)
      expect(steps.telemetry('perf_stream_hw_fallback', 'native-win32', 'av1_to_vp8')).toBe(true)
      expect(steps.telemetry('perf_stream_hw_fallback', 'native-win32', 'h264_to_h264hw')).toBe(true)
      expect(steps.telemetry('perf_stream_hw_reason', 'native-win32', 'nvidia_output_c00d36b4')).toBe(true)
      expect(steps.telemetry('perf_stream_hw_reason', 'native-linux', 'refused')).toBe(true)
      expect(steps.telemetry('perf_stream_hw_reason', 'native-win32', 'silent')).toBe(true)
      // Anything else than the maker, the step and the system's code is dropped.
      expect(steps.telemetry('perf_stream_hw_reason', 'native-win32', 'nvidia_some_name')).toBe(true)
      expect(steps.telemetry('perf_stream_enc_health', 'native-win32', 'hw_fps50plus_limnone_caplt4')).toBe(true)
      expect(steps.telemetry('perf_stream_dec_health', 'native-linux', 'h264_hw_fps50plus_dropok')).toBe(true)
      expect(steps.telemetry('perf_stream_enc_health', 'web', 'sw_fps15_29_limcpu_capna')).toBe(true)
      expect(steps.telemetry('perf_capture_idle_pause', 'native-darwin', 'paused')).toBe(true)
      expect(steps.telemetry('perf_ui_idle_mode', 'native-win32', 'tray_paused')).toBe(true)
      // Arbitrary PII / GPU names must be stripped to empty detail, never stored verbatim.
      expect(steps.telemetry('perf_hw_probe', 'native-win32', 'NVIDIA RTX 4090 User-PC')).toBe(true)

      const rep = steps.report()
      expect(rep.perf?.bySystem['native-win32']?.['perf_stream_enc_init:h264_hw_3l_1080p60']).toBe(1)
      expect(rep.perf?.bySystem['native-win32']?.['perf_stream_hw_fallback:h264_to_h264']).toBe(1)
      expect(rep.perf?.bySystem['native-win32']?.['perf_stream_hw_fallback:av1_to_vp8']).toBe(1)
      expect(rep.perf?.bySystem['native-win32']?.['perf_stream_hw_reason:nvidia_output_c00d36b4']).toBe(1)
      expect(rep.perf?.bySystem['native-win32']?.['perf_stream_hw_reason:nvidia_some_name']).toBeUndefined()
      expect(rep.perf?.bySystem['native-win32']?.['perf_stream_enc_health:hw_fps50plus_limnone_caplt4']).toBe(1)
      expect(rep.perf?.bySystem['native-linux']?.['perf_stream_dec_health:h264_hw_fps50plus_dropok']).toBe(1)
      expect(rep.perf?.bySystem['web']?.['perf_stream_enc_health:sw_fps15_29_limcpu_capna']).toBe(1)
      expect(rep.perf?.bySystem['native-win32']?.['perf_hw_probe']).toBe(1)
      expect(JSON.stringify(rep.perf)).not.toContain('RTX 4090')
    } finally {
      steps.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('GET /api/places lists public hosted places with custom tags, hides link/private places, and allows 1-click public join', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rooftop-places-dir-'))
    const srv = start({ port: 0, data: dir, quiet: true, places: 'places.test', accountKey: passKey })
    try {
      const pubRes = await fetch(`http://127.0.0.1:${srv.port}/api/places`, {
        method: 'POST',
        headers: { host: 'new.places.test', 'content-type': 'application/json', authorization: `Bearer ${await issuePass('acc-creator', 'Ayk', 'new.places.test')}` },
        body: JSON.stringify({ name: 'Guilde Squad', access: 'public', tags: ['#WoW', 'FR', 'wow', '   '] }),
      })
      expect(pubRes.status).toBe(200)
      const pubMade = await pubRes.json() as { address: string; admin: string }

      const privRes = await fetch(`http://127.0.0.1:${srv.port}/api/places`, {
        method: 'POST',
        headers: { host: 'new.places.test', 'content-type': 'application/json', authorization: `Bearer ${await issuePass('acc-creator', 'Ayk', 'new.places.test')}` },
        body: JSON.stringify({ name: 'Secret Base', access: 'private', tags: ['Secret'] }),
      })
      expect(privRes.status).toBe(200)

      const linkRes = await fetch(`http://127.0.0.1:${srv.port}/api/places`, {
        method: 'POST',
        headers: { host: 'new.places.test', 'content-type': 'application/json', authorization: `Bearer ${await issuePass('acc-creator', 'Ayk', 'new.places.test')}` },
        body: JSON.stringify({ name: 'Friends Link', access: 'link', tags: ['WoW'] }),
      })
      expect(linkRes.status).toBe(200)

      // GET /api/places lists ONLY public places (never private or link)
      const listRes = await fetch(`http://127.0.0.1:${srv.port}/api/places`, {
        headers: { host: 'new.places.test' },
      })
      expect(listRes.status).toBe(200)
      const data = await listRes.json() as { places: { slug: string; name: string; address: string; access: string; tags: string[] }[] }
      expect(data.places.map((p) => p.name)).toEqual(['Guilde Squad'])
      expect(data.places[0]!.address).toContain('guilde-squad.places.test')
      expect(data.places[0]!.access).toBe('public')
      expect(data.places[0]!.tags).toEqual(['WoW', 'FR'])

      // Filter by ?tag=wow (case-insensitive)
      const tagRes = await fetch(`http://127.0.0.1:${srv.port}/api/places?tag=wow`, {
        headers: { host: 'new.places.test' },
      })
      const byTag = await tagRes.json() as { places: { name: string; tags: string[] }[] }
      expect(byTag.places.map((p) => p.name)).toEqual(['Guilde Squad'])
      expect(byTag.places[0]!.tags).toEqual(['WoW', 'FR'])

      // Filter by ?q= matches name or tag
      const qTagRes = await fetch(`http://127.0.0.1:${srv.port}/api/places?q=wow`, {
        headers: { host: 'new.places.test' },
      })
      const byQTag = await qTagRes.json() as { places: { name: string }[] }
      expect(byQTag.places.map((p) => p.name)).toEqual(['Guilde Squad'])

      // Creator joins public server with admin_key
      const creatorPass = await issuePass('acc-creator', 'Ayk', 'guilde-squad.places.test')
      const creator = await person(srv.port, 'Ayk', { admin: pubMade.admin, account: creatorPass, host: 'guilde-squad.places.test' })

      // Second signed-in Rooftop account connects to the public server in 1 click WITHOUT an invite key!
      const visitorPass = await issuePass('acc-visitor', 'Castella', 'guilde-squad.places.test')
      const visitor = await person(srv.port, 'Castella', { account: visitorPass, host: 'guilde-squad.places.test' })

      // Same signed-in account CANNOT join a private or link server without an invite key
      const privPass = await issuePass('acc-visitor', 'Castella', 'secret-base.places.test')
      const privAttempt = await person(srv.port, 'Castella', { account: privPass, host: 'secret-base.places.test', expectRefused: true })
      expect((await privAttempt.next('refused')).reason).toBe('invite')

      const linkPass = await issuePass('acc-visitor', 'Castella', 'friends-link.places.test')
      const linkAttempt = await person(srv.port, 'Castella', { account: linkPass, host: 'friends-link.places.test', expectRefused: true })
      expect((await linkAttempt.next('refused')).reason).toBe('invite')

      creator.socket.close()
      visitor.socket.close()
      privAttempt.socket.close()
      linkAttempt.socket.close()
    } finally {
      await srv.stop()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('Admin can live-update server access (public -> private -> public) and tags via WS, immediately reflected in GET /api/places and returning public rejoin', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rooftop-places-live-'))
    const srv = start({ port: 0, data: dir, quiet: true, places: 'places.test', accountKey: passKey })
    try {
      const madeRes = await fetch(`http://127.0.0.1:${srv.port}/api/places`, {
        method: 'POST',
        headers: { host: 'new.places.test', 'content-type': 'application/json', authorization: `Bearer ${await issuePass('acc-creator', 'Ayk', 'new.places.test')}` },
        body: JSON.stringify({ name: 'Arena Club', access: 'public', tags: ['Valorant', 'FR'] }),
      })
      expect(madeRes.status).toBe(200)
      const made = await madeRes.json() as { address: string; admin: string }

      const fetchPlaces = async () => {
        const res = await fetch(`http://127.0.0.1:${srv.port}/api/places`, { headers: { host: 'new.places.test' } })
        expect(res.status).toBe(200)
        return (await res.json() as { places: { name: string; access: string; tags: string[] }[] }).places
      }

      // Initially listed as public with initial tags
      const initial = await fetchPlaces()
      expect(initial.map((p) => p.name)).toEqual(['Arena Club'])
      expect(initial[0]!.tags).toEqual(['Valorant', 'FR'])

      const adminPass = await issuePass('acc-admin', 'Ayk', 'arena-club.places.test')
      const admin = await person(srv.port, 'Ayk', { admin: made.admin, account: adminPass, host: 'arena-club.places.test' })
      const visitorPass = await issuePass('acc-guest', 'Castella', 'arena-club.places.test')
      const visitor = await person(srv.port, 'Castella', { account: visitorPass, host: 'arena-club.places.test' })

      // 1. Switch public -> private + update tags: broadcast to everyone & immediately removed from GET /api/places
      admin.send({ t: 'server', access: 'private', tags: ['#CS2', 'Chill', 'cs2'] })
      const adminPrivInfo = await admin.next('info', (m) => m.info.access === 'private')
      const visitorPrivInfo = await visitor.next('info', (m) => m.info.access === 'private')
      expect(adminPrivInfo.info.tags).toEqual(['CS2', 'Chill'])
      expect(visitorPrivInfo.info.tags).toEqual(['CS2', 'Chill'])
      expect(await fetchPlaces()).toEqual([])

      // 2. Switch private -> public + update tags: broadcast to everyone & immediately reappears in GET /api/places
      admin.send({ t: 'server', access: 'public', tags: ['#WoW', 'Raid', 'FR'] })
      const adminPubInfo = await admin.next('info', (m) => m.info.access === 'public')
      const visitorPubInfo = await visitor.next('info', (m) => m.info.access === 'public')
      expect(adminPubInfo.info.tags).toEqual(['WoW', 'Raid', 'FR'])
      expect(visitorPubInfo.info.tags).toEqual(['WoW', 'Raid', 'FR'])

      const relisted = await fetchPlaces()
      expect(relisted.map((p) => p.name)).toEqual(['Arena Club'])
      expect(relisted[0]!.access).toBe('public')
      expect(relisted[0]!.tags).toEqual(['WoW', 'Raid', 'FR'])

      // 3. Returning non-banned member who was removed (left=true) can rejoin a public server in 1 click without an invite key
      const visitorRow = (await admin.next('member', (m) => m.member.name === 'Castella')).member
      admin.send({ t: 'moderate', op: 'remove', member: visitorRow.id })
      await admin.next('member', (m) => m.member.id === visitorRow.id && m.member.left === true)
      visitor.socket.close()

      const rejoined = await person(srv.port, 'Castella', { account: visitorPass, host: 'arena-club.places.test' })
      rejoined.socket.close()
      admin.socket.close()
    } finally {
      await srv.stop()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('HTML SEO hygiene audit', () => {
  test('scores complete metadata at 100 and penalizes missing tags and back-button traps', () => {
    const seoBad = auditSeoHtml('<html><head><meta name="description" content="ok"></head></html>', true, false)
    const seoGood = auditSeoHtml(
      '<html><head><meta name="description" content="ok"><link rel="canonical" href="https://rooftop.gg/"><meta property="og:image" content="https://rooftop.gg/og.png"><meta name="twitter:card" content="summary_large_image"><script type="application/ld+json">{}</script><link rel="alternate" hreflang="en" href="https://rooftop.gg/en"></head><body><img src="/hero.webp" fetchpriority="high" alt="Rooftop"></body></html>',
      true,
      true,
    )
    const seoTrap = auditSeoHtml(
      '<html><head><meta http-equiv="refresh" content="0;url=/"></head></html>',
      false,
      false,
    )
    expect(seoBad.score).toBe(25)
    expect(seoGood.score).toBe(100)
    expect(seoGood.missing).toEqual([])
    expect(seoTrap.backButtonGuard).toBe(false)
    expect(seoTrap.score).toBe(0)
  })
})

// Minimal valid 1x1 PNG for room image upload tests.
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
)

describe('rooms UX: room image save & explicit read-only toggle', () => {
  test('owner and mod can upload and save room image on both voice and text channels without refusal', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rooftop-room-img-'))
    const srv = start({ data: dir, port: 0, open: false, quiet: true })
    srv.store.setSetting('admin_key', 'the-key')
    try {
      const owner = await person(srv.port, 'Owner', { admin: 'the-key' })
      const mod = await person(srv.port, 'Mod')
      const member = await person(srv.port, 'Member')

      // Promote Mod to server mod
      owner.send({ t: 'moderate', op: 'mod', member: mod.welcome!.me })
      await owner.next('member', (m) => m.member.id === mod.welcome!.me && m.member.mod === true)

      const channels = owner.welcome!.channels
      const voice = channels.find((c) => c.kind === 'voice' && c.name.toLowerCase() !== 'afk')!
      const text = channels.find((c) => c.kind === 'text')!
      expect(voice).toBeTruthy()
      expect(text).toBeTruthy()

      const uploadImg = async (token: string): Promise<string> => {
        const res = await fetch(`http://127.0.0.1:${srv.port}/api/files?name=room.png&w=1&h=1`, {
          method: 'POST',
          headers: { authorization: `Bearer ${token}`, 'content-type': 'image/png' },
          body: TINY_PNG,
        })
        expect(res.status).toBe(200)
        return ((await res.json()) as { id: string }).id
      }

      // 1. Owner sets room image on voice channel and text channel
      const imgId = await uploadImg(owner.welcome!.upload!)
      owner.send({ t: 'roomcfg', channel: voice.id, image: imgId })
      const voiceUpdated = await owner.next('channels', (m) => m.channels.some((c) => c.id === voice.id && c.image === imgId))
      expect(voiceUpdated.channels.find((c) => c.id === voice.id)?.image).toBe(imgId)

      owner.send({ t: 'roomcfg', channel: text.id, image: imgId })
      const textUpdated = await owner.next('channels', (m) => m.channels.some((c) => c.id === text.id && c.image === imgId))
      expect(textUpdated.channels.find((c) => c.id === text.id)?.image).toBe(imgId)

      // 2. Mod can clear & re-set room image on both voice and text channels
      const modImgId = await uploadImg(mod.welcome!.upload!)
      mod.send({ t: 'roomcfg', channel: text.id, image: null })
      await mod.next('channels', (m) => m.channels.some((c) => c.id === text.id && !c.image))

      mod.send({ t: 'roomcfg', channel: text.id, image: modImgId })
      await mod.next('channels', (m) => m.channels.some((c) => c.id === text.id && c.image === modImgId))

      mod.send({ t: 'roomcfg', channel: voice.id, image: null })
      await mod.next('channels', (m) => m.channels.some((c) => c.id === voice.id && !c.image))

      // 3. Regular member is still refused with 'forbidden'
      member.send({ t: 'roomcfg', channel: text.id, image: modImgId })
      const err = await member.next('error')
      expect(err.code).toBe('forbidden')

      owner.socket.close()
      mod.socket.close()
      member.socket.close()
    } finally {
      await srv.stop()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('owner and mods can set and clear a room image on the AFK room while other AFK roomcfg options stay blocked', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rooftop-afk-img-'))
    const srv = start({ data: dir, port: 0, open: false, quiet: true })
    srv.store.setSetting('admin_key', 'the-key')
    try {
      const owner = await person(srv.port, 'Owner', { admin: 'the-key' })
      const mod = await person(srv.port, 'Mod')
      const member = await person(srv.port, 'Member')

      owner.send({ t: 'moderate', op: 'mod', member: mod.welcome!.me })
      await owner.next('member', (m) => m.member.id === mod.welcome!.me && m.member.mod === true)

      // Create a custom voice room and configure it as the server's AFK channel.
      owner.send({ t: 'channel', op: 'create', name: 'Pause AFK', kind: 'voice' })
      const created = await owner.next('channels', (m) => m.channels.some((c) => c.kind === 'voice' && c.name === 'Pause AFK'))
      const afk = created.channels.find((c) => c.kind === 'voice' && c.name === 'Pause AFK')!
      owner.send({ t: 'settings', afkChannelId: afk.id })
      await owner.next('info', (m) => m.info.afkChannelId === afk.id)

      const uploadImg = async (token: string): Promise<string> => {
        const res = await fetch(`http://127.0.0.1:${srv.port}/api/files?name=afk.png&w=1&h=1`, {
          method: 'POST',
          headers: { authorization: `Bearer ${token}`, 'content-type': 'image/png' },
          body: TINY_PNG,
        })
        expect(res.status).toBe(200)
        return ((await res.json()) as { id: string }).id
      }

      // 1. Owner sets an image on the AFK room.
      const img1 = await uploadImg(owner.welcome!.upload!)
      owner.send({ t: 'roomcfg', channel: afk.id, image: img1 })
      const afterSet = await owner.next('channels', (m) => m.channels.some((c) => c.id === afk.id && c.image === img1))
      expect(afterSet.channels.find((c) => c.id === afk.id)?.image).toBe(img1)

      // 2. Mod can replace and clear the AFK room image.
      const img2 = await uploadImg(mod.welcome!.upload!)
      mod.send({ t: 'roomcfg', channel: afk.id, image: img2 })
      await mod.next('channels', (m) => m.channels.some((c) => c.id === afk.id && c.image === img2))
      mod.send({ t: 'roomcfg', channel: afk.id, image: null })
      await mod.next('channels', (m) => m.channels.some((c) => c.id === afk.id && !c.image))

      // 3. Regular member is refused with 'forbidden'.
      member.send({ t: 'roomcfg', channel: afk.id, image: img2 })
      expect((await member.next('error')).code).toBe('forbidden')

      // 4. Non-image roomcfg payloads (and mixed image + non-image) remain blocked on AFK with 'bad'.
      owner.send({ t: 'roomcfg', channel: afk.id, readonly: true })
      expect((await owner.next('error')).code).toBe('bad')
      owner.send({ t: 'roomcfg', channel: afk.id, image: img2, muteOnJoin: true })
      expect((await owner.next('error')).code).toBe('bad')
      owner.send({ t: 'roomcfg', channel: afk.id, banner: img2 })
      expect((await owner.next('error')).code).toBe('bad')

      owner.socket.close()
      mod.socket.close()
      member.socket.close()
    } finally {
      await srv.stop()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('explicit readonly toggle restricts posting to owner/mods while everyone reads, and cleanly turns off', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rooftop-room-ro-'))
    const srv = start({ data: dir, port: 0, open: false, quiet: true })
    srv.store.setSetting('admin_key', 'the-key')
    try {
      const owner = await person(srv.port, 'Owner', { admin: 'the-key' })
      const mod = await person(srv.port, 'Mod')
      const member = await person(srv.port, 'Member')

      owner.send({ t: 'moderate', op: 'mod', member: mod.welcome!.me })
      await owner.next('member', (m) => m.member.id === mod.welcome!.me && m.member.mod === true)

      const text = owner.welcome!.channels.find((c) => c.kind === 'text')!

      // Enable readonly via roomcfg
      owner.send({ t: 'roomcfg', channel: text.id, readonly: true })
      await owner.next('channels', (m) => m.channels.some((c) => c.id === text.id && c.readonly === true))

      // Owner and mod can post, and regular member receives the messages (can read)
      owner.send({ t: 'say', channel: text.id, text: 'Owner announcement' })
      const seenOwner = await member.next('message', (m) => m.message.text === 'Owner announcement')
      expect(seenOwner.message.text).toBe('Owner announcement')

      mod.send({ t: 'say', channel: text.id, text: 'Mod announcement' })
      const seenMod = await member.next('message', (m) => m.message.text === 'Mod announcement')
      expect(seenMod.message.text).toBe('Mod announcement')

      // Regular member cannot post -> readonly error
      member.send({ t: 'say', channel: text.id, text: 'Blocked post' })
      const roErr = await member.next('error')
      expect(roErr.code).toBe('readonly')

      // Turn readonly OFF via roomcfg -> member can post again
      const beforeUnlock = new Set(owner.inbox)
      owner.send({ t: 'roomcfg', channel: text.id, readonly: false })
      await owner.next('channels', (m) => !beforeUnlock.has(m) && m.channels.some((c) => c.id === text.id && !c.readonly))

      member.send({ t: 'say', channel: text.id, text: 'Member can post again' })
      const seenMember = await owner.next('message', (m) => m.message.text === 'Member can post again')
      expect(seenMember.message.text).toBe('Member can post again')

      owner.socket.close()
      mod.socket.close()
      member.socket.close()
    } finally {
      await srv.stop()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

test('admin can reorder voice channels above text channels via kind: all and keep voice-first across text reorders', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rooftop-reorder-all-'))
  const srv = start({ data: dir, port: 0, open: false, quiet: true, accountKey: passKey })
  srv.store.setSetting('admin_key', 'the-key')
  try {
    const owner = await person(srv.port, 'Owner', { admin: 'the-key', host: 'priv.test', account: await issuePass('owner', 'Owner', 'priv.test') })
    owner.send({ t: 'channel', op: 'create', name: 'general-2', kind: 'text' })
    const afterCreate = await owner.next('channels', (m) => m.channels.some((c) => c.kind === 'text' && c.name === 'general-2'))
    const texts = afterCreate.channels.filter((c) => c.kind === 'text')
    const voice = afterCreate.channels.find((c) => c.kind === 'voice')!
    expect(texts.length).toBeGreaterThanOrEqual(2)

    // Move voice channel strictly above all text channels.
    owner.send({ t: 'channel', op: 'reorder', kind: 'all', ids: [voice.id, ...texts.map((c) => c.id)] })
    const afterAll = await owner.next('channels', (m) => {
      const v = m.channels.find((c) => c.id === voice.id)!
      const t0 = m.channels.find((c) => c.id === texts[0]!.id)!
      return v.position < t0.position
    })
    const vPos = afterAll.channels.find((c) => c.id === voice.id)!.position
    const tPos0 = afterAll.channels.find((c) => c.id === texts[0]!.id)!.position
    expect(vPos).toBeLessThan(tPos0)

    // Subsequent text-only reorder must preserve voice channel above text channels.
    owner.send({ t: 'channel', op: 'reorder', kind: 'text', ids: [texts[1]!.id, texts[0]!.id] })
    const afterText = await owner.next('channels', (m) => {
      const t0 = m.channels.find((c) => c.id === texts[0]!.id)!
      const t1 = m.channels.find((c) => c.id === texts[1]!.id)!
      return t1.position < t0.position
    })
    const vPos2 = afterText.channels.find((c) => c.id === voice.id)!.position
    const tPos1 = afterText.channels.find((c) => c.id === texts[1]!.id)!.position
    expect(vPos2).toBeLessThan(tPos1)

    owner.socket.close()
  } finally {
    await srv.stop()
    rmSync(dir, { recursive: true, force: true })
  }
})
