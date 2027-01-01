// Multi-region autonomous place hosts end-to-end test:
// Boots two independent rooftop-server instances (Europe primary front desk + Tokyo regional host)
// and proves Auto geo placement, explicit region placement, merged public directory, S2S secret guard,
// and full autonomy of a Tokyo-hosted place (text + files + voice) even after Europe shuts down.
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'bun:test'
import { spaceBase, spaceSlug } from '../../shared/spaces'
import type { Media } from '../calls/media'
import { folder, pass, passKey, person } from '../tests/testkit'
import { isDirectoryEligible, PUBLIC_SOLO_GRACE_MS } from './front/places'
import { parsePlaceHosts } from './place-hosts'
import { start } from './start'

function taggedMedia(url: string): Media {
  return {
    on: true,
    external: false,
    words: url,
    regions: [],
    pass: (member, room) => ({ url, token: `tok:${member.id}:${room}` }),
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

test('parsePlaceHosts ignores malformed entries, duplicates, and incomplete secrets fail-safely', () => {
  expect(parsePlaceHosts('not-json', 'eu-west', 'rooftop.test', true)).toEqual([])
  const parsed = parsePlaceHosts(JSON.stringify([
    { id: 'eu-west', label: 'Dup Primary', domain: 'eu.rooftop.test', apiUrl: 'https://new.eu.rooftop.test', secret: 's' },
    { id: 'ap-tokyo', label: 'Tokyo', domain: 'ap.rooftop.test', apiUrl: 'https://new.ap.rooftop.test/', secret: 's-tyo' },
    { id: 'ap-dup-dom', label: 'Dup Domain', domain: 'ap.rooftop.test', apiUrl: 'https://x.test', secret: 's2' },
    { id: 'us-east', label: 'No Secret', domain: 'us.rooftop.test', apiUrl: 'https://new.us.rooftop.test', secret: '' },
  ]), 'eu-west', 'rooftop.test', true)
  expect(parsed).toEqual([
    { id: 'ap-tokyo', label: 'Tokyo', domain: 'ap.rooftop.test', apiUrl: 'https://new.ap.rooftop.test', secret: 's-tyo' },
  ])
})

test('primary front desk routes JP place creation to autonomous Tokyo host, merges directory, and Tokyo place stays live after Europe stops', async () => {
  const s2sSecret = 'super-secret-regional-s2s-token-123456'
  const tokyoData = folder()
  const euData = folder()

  // 1. Boot autonomous Tokyo regional host (same rooftop-server binary, its own SQLite/files/LiveKit, trusts shared accountKey)
  const tokyoSrv = start({
    port: 0,
    data: tokyoData,
    media: taggedMedia('wss://tokyo-local-lk.test'),
    quiet: true,
    reconcileEvery: 0,
    places: 'ap.example.test',
    accountKey: passKey,
    accountService: false,
    placeHostSecret: s2sSecret,
    appOrigin: 'https://example.test',
  })

  // 2. Boot Europe primary front desk wired to Tokyo regional host
  const euSrv = start({
    port: 0,
    data: euData,
    media: taggedMedia('wss://eu-local-lk.test'),
    quiet: true,
    reconcileEvery: 0,
    places: 'example.test',
    accountKey: passKey,
    accountService: false,
    placePrimaryRegion: { id: 'eu-west', label: 'Europe' },
    placeHosts: [
      {
        id: 'ap-tokyo',
        label: 'Tokyo',
        domain: 'ap.example.test',
        apiUrl: `http://127.0.0.1:${tokyoSrv.port}`,
        secret: s2sSecret,
      },
    ],
    appOrigin: 'https://example.test',
  })

  let euStopped = false
  try {
    const euFrontHeaders = { host: 'new.example.test', origin: 'https://example.test' }
    const tokyoFrontHeaders = { host: 'new.ap.example.test' }

    // Front desk /api/info advertises both regional place hosts
    const info = await (await fetch(`http://127.0.0.1:${euSrv.port}/api/info`, { headers: euFrontHeaders })).json() as {
      hostRegions?: { id: string; label: string }[]
    }
    expect(info.hostRegions).toEqual([
      { id: 'eu-west', label: 'Europe' },
      { id: 'ap-tokyo', label: 'Tokyo' },
    ])

    // Internal provisioning endpoint on Tokyo rejects missing/wrong secret fail-closed
    const badInternal = await fetch(`http://127.0.0.1:${tokyoSrv.port}/api/internal/places`, {
      method: 'POST',
      headers: { ...tokyoFrontHeaders, 'content-type': 'application/json', authorization: 'Bearer wrong' },
      body: JSON.stringify({ name: 'Intruder', access: 'public', tags: [], owner: 'acc-x', lang: 'en' }),
    })
    expect(badInternal.status).toBe(401)

    const creatorPass = await pass('acc-kenji', 'Kenji', 'new.example.test')

    // Invalid region rejected cleanly with 400
    const badReg = await fetch(`http://127.0.0.1:${euSrv.port}/api/places`, {
      method: 'POST',
      headers: { ...euFrontHeaders, 'content-type': 'application/json', authorization: `Bearer ${creatorPass}` },
      body: JSON.stringify({ name: 'Bad Region', access: 'public', region: 'mars-1' }),
    })
    expect(badReg.status).toBe(400)

    // Auto geo-routing from Japan (`CF-IPCountry: JP`) creates the full server on the Tokyo host!
    const jpCreate = await fetch(`http://127.0.0.1:${euSrv.port}/api/places`, {
      method: 'POST',
      headers: {
        ...euFrontHeaders,
        'content-type': 'application/json',
        authorization: `Bearer ${creatorPass}`,
        'cf-ipcountry': 'JP',
      },
      body: JSON.stringify({ name: 'Tokyo Raid', access: 'public', tags: ['gaming'] }),
    })
    expect(jpCreate.status).toBe(200)
    const jpPlace = await jpCreate.json() as { address: string; admin: string; region?: string }
    expect(jpPlace.region).toBe('ap-tokyo')
    const jpUrl = new URL(jpPlace.address)
    expect(jpUrl.hostname).toBe('tokyo-raid.ap.example.test')
    // Composite slug round-trips cleanly with existing client spaceSlug/spaceBase helpers!
    const composite = spaceSlug('https://new.example.test', `https://${jpUrl.hostname}`)
    expect(composite).toBe('tokyo-raid.ap')
    expect(spaceBase('https://new.example.test', composite)).toBe('https://tokyo-raid.ap.example.test')

    // Explicit `region: 'eu-west'` from Japan creates the server on the Europe primary host
    const euCreate = await fetch(`http://127.0.0.1:${euSrv.port}/api/places`, {
      method: 'POST',
      headers: {
        ...euFrontHeaders,
        'content-type': 'application/json',
        authorization: `Bearer ${creatorPass}`,
        'cf-ipcountry': 'JP',
      },
      body: JSON.stringify({ name: 'Paris Squad', access: 'public', region: 'eu-west' }),
    })
    expect(euCreate.status).toBe(200)
    const euPlace = await euCreate.json() as { address: string; region?: string }
    expect(euPlace.region).toBe('eu-west')
    expect(new URL(euPlace.address).hostname).toBe('paris-squad.example.test')

    // Merged public directory on Europe Front Desk lists BOTH Europe and Tokyo public servers!
    const dir = await (await fetch(`http://127.0.0.1:${euSrv.port}/api/places`, { headers: euFrontHeaders })).json() as {
      places: { slug: string; name: string; region?: string }[]
    }
    expect(dir.places.some((p) => p.slug === 'tokyo-raid.ap' && p.region === 'ap-tokyo')).toBe(true)
    expect(dir.places.some((p) => p.slug === 'paris-squad' && p.region === 'eu-west')).toBe(true)

    // SHUT DOWN EUROPE COMPLETELY: the Tokyo-hosted server MUST stay 100% autonomous (text + files + voice)!
    await euSrv.stop()
    euStopped = true

    const jpRoomPass = await pass('acc-kenji', 'Kenji', 'tokyo-raid.ap.example.test')
    const kenji = await person(tokyoSrv.port, 'Kenji', { host: 'tokyo-raid.ap.example.test', account: jpRoomPass })
    const welcome = await kenji.next('welcome')
    const textCh = welcome.channels.find((c) => c.kind === 'text')!
    const voiceCh = welcome.channels.find((c) => c.kind === 'voice')!

    // Local text works on Tokyo with Europe completely offline
    kenji.send({ t: 'say', channel: textCh.id, text: 'Local Tokyo chat with EU offline!' })
    const msg = await kenji.next('message', (m) => m.message.text === 'Local Tokyo chat with EU offline!')
    expect(msg.message.text).toBe('Local Tokyo chat with EU offline!')

    // Local file upload & download works on Tokyo with Europe completely offline
    const upRes = await fetch(`http://127.0.0.1:${tokyoSrv.port}/api/files?name=strat.txt`, {
      method: 'POST',
      headers: { host: 'tokyo-raid.ap.example.test', authorization: `Bearer ${welcome.upload}`, 'content-type': 'text/plain' },
      body: new TextEncoder().encode('tokyo local file'),
    })
    expect(upRes.status).toBe(200)
    const upJson = await upRes.json() as { id: string }
    const dlRes = await fetch(`http://127.0.0.1:${tokyoSrv.port}/files/${upJson.id}`, {
      headers: { host: 'tokyo-raid.ap.example.test' },
    })
    expect(dlRes.status).toBe(200)
    expect(await dlRes.text()).toBe('tokyo local file')

    // Local voice/video LiveKit works on Tokyo with Europe completely offline
    kenji.send({ t: 'voice', state: { channel: voiceCh.id, muted: false, deafened: false } })
    const mediaPass = await kenji.next('media')
    expect(mediaPass.url).toBe('wss://tokyo-local-lk.test')
    expect(mediaPass.token).toContain(':h:ap.example.test:')

    kenji.socket.close()
  } finally {
    if (!euStopped) await euSrv.stop()
    await tokyoSrv.stop()
  }
})

test('primary and regional hosts sharing the exact same LiveKit SFU isolate room namespaces and never evict each other', async () => {
  const s2sSecret = 'shared-sfu-secret-2026'
  // Simulate ONE shared LiveKit SFU pool used simultaneously by Europe primary and Tokyo regional hosts
  const lkRooms = new Map<string, { identity: string; name: string; joinedAt: number; publish: { speak: boolean; stream: boolean }; region: string }[]>()
  const removed: { room: string; id: string }[] = []
  const sharedMedia: Media = {
    on: true,
    external: true,
    words: 'shared-sfu',
    regions: [{ id: 'eu-west', label: 'Europe' }, { id: 'ap-tokyo', label: 'Tokyo' }],
    pass: (member, room) => {
      const list = lkRooms.get(room) ?? []
      if (!list.some((p) => p.identity === member.id)) {
        list.push({ identity: member.id, name: member.name, joinedAt: Math.floor(Date.now() / 1000) - 30, publish: { speak: true, stream: true }, region: 'eu-west' })
        lkRooms.set(room, list)
      }
      return { url: 'wss://shared-sfu.test', token: `tok:${member.id}:${room}` }
    },
    remove: (room, id) => {
      removed.push({ room, id })
      const list = lkRooms.get(room)
      if (list) lkRooms.set(room, list.filter((p) => p.identity !== id))
    },
    speak: () => undefined,
    muteAudio: () => undefined,
    close: (room) => { lkRooms.delete(room) },
    listRooms: async () => [...lkRooms.keys()],
    listParticipants: async (room) => lkRooms.get(room) ?? [],
    alive: async () => true,
    target: () => null,
    stop: () => undefined,
  }

  const tokyoSrv = start({
    port: 0,
    data: folder(),
    media: sharedMedia,
    quiet: true,
    reconcileEvery: 0,
    places: 'ap.shared.test',
    accountKey: passKey,
    accountService: false,
    placeHostSecret: s2sSecret,
    appOrigin: 'https://shared.test',
  })
  const euSrv = start({
    port: 0,
    data: folder(),
    media: sharedMedia,
    quiet: true,
    reconcileEvery: 0,
    places: 'shared.test',
    accountKey: passKey,
    accountService: false,
    placePrimaryRegion: { id: 'eu-west', label: 'Europe' },
    placeHosts: [{ id: 'ap-tokyo', label: 'Tokyo', domain: 'ap.shared.test', apiUrl: `http://127.0.0.1:${tokyoSrv.port}`, secret: s2sSecret }],
    appOrigin: 'https://shared.test',
  })

  try {
    const frontHeaders = { host: 'new.shared.test', origin: 'https://shared.test', 'content-type': 'application/json' }
    const creator = await pass('acc-admin', 'Admin', 'new.shared.test')
    const euPlace = await (await fetch(`http://127.0.0.1:${euSrv.port}/api/places`, {
      method: 'POST',
      headers: { ...frontHeaders, authorization: `Bearer ${creator}` },
      body: JSON.stringify({ name: 'EuClan', access: 'public', region: 'eu-west' }),
    })).json() as { address: string }
    const apPlace = await (await fetch(`http://127.0.0.1:${euSrv.port}/api/places`, {
      method: 'POST',
      headers: { ...frontHeaders, authorization: `Bearer ${creator}` },
      body: JSON.stringify({ name: 'ApClan', access: 'public', region: 'ap-tokyo' }),
    })).json() as { address: string }

    const euHost = new URL(euPlace.address).hostname
    const apHost = new URL(apPlace.address).hostname
    const alice = await person(euSrv.port, 'Alice', { host: euHost, account: await pass('acc-alice', 'Alice', euHost) })
    const aliceW = await alice.next('welcome')
    const euVoice = aliceW.channels.find((c) => c.kind === 'voice')!
    alice.send({ t: 'voice', state: { channel: euVoice.id, muted: false, deafened: false } })
    const aliceMedia = await alice.next('media')
    const euRoomName = aliceMedia.token.split(':').slice(2).join(':')
    expect(euRoomName.startsWith('h:')).toBe(false)

    const kenji = await person(tokyoSrv.port, 'Kenji', { host: apHost, account: await pass('acc-kenji', 'Kenji', apHost) })
    const kenjiW = await kenji.next('welcome')
    const apVoice = kenjiW.channels.find((c) => c.kind === 'voice')!
    kenji.send({ t: 'voice', state: { channel: apVoice.id, muted: false, deafened: false } })
    const kenjiMedia = await kenji.next('media')
    const apRoomName = kenjiMedia.token.split(':').slice(2).join(':')
    expect(apRoomName.startsWith('h:ap.shared.test:')).toBe(true)

    // Inject one real ghost in Europe's room and one real ghost in Tokyo's room
    lkRooms.get(euRoomName)!.push({ identity: 'ghost-eu', name: 'GhostEU', joinedAt: Math.floor(Date.now() / 1000) - 60, publish: { speak: true, stream: true }, region: 'eu-west' })
    lkRooms.get(apRoomName)!.push({ identity: 'ghost-ap', name: 'GhostAP', joinedAt: Math.floor(Date.now() / 1000) - 60, publish: { speak: true, stream: true }, region: 'eu-west' })

    // Europe reconciles: MUST evict ONLY ghost-eu, NEVER Kenji or ghost-ap!
    await euSrv.reconcileMedia()
    expect(removed).toEqual([{ room: euRoomName, id: 'ghost-eu' }])

    // Tokyo reconciles: MUST evict ONLY ghost-ap, NEVER Alice!
    await tokyoSrv.reconcileMedia()
    expect(removed).toEqual([
      { room: euRoomName, id: 'ghost-eu' },
      { room: apRoomName, id: 'ghost-ap' },
    ])

    // Both Alice (Europe) and Kenji (Tokyo) remain untouched in LiveKit!
    expect(lkRooms.get(euRoomName)?.map((p) => p.name)).toEqual(['Alice'])
    expect(lkRooms.get(apRoomName)?.map((p) => p.name)).toEqual(['Kenji'])

    alice.socket.close()
    kenji.socket.close()
  } finally {
    await euSrv.stop()
    await tokyoSrv.stop()
  }
})

test('first-party regional host (*.rooftop.gg) with placeHostSecret does not auto-generate a conflicting local signing key or local account service', async () => {
  const dir = folder()
  const srv = start({
    port: 0,
    data: dir,
    media: false,
    quiet: true,
    reconcileEvery: 0,
    places: 'ap.rooftop.gg',
    placeHostSecret: 'regional-s2s-secret-key',
    appOrigin: 'https://rooftop.gg',
  })
  try {
    expect(existsSync(join(dir, '.account-signing.jwk'))).toBe(false)
    // Local /account service must NOT be started on a regional place host without explicit ROOFTOP_ACCOUNTS=1
    const acctRes = await fetch(`http://127.0.0.1:${srv.port}/account`, { headers: { host: 'new.ap.rooftop.gg' }, redirect: 'manual' })
    expect(acctRes.status).toBe(301)
    // Provisioning a place via S2S works and refuses passes signed by an untrusted random key
    const make = await fetch(`http://127.0.0.1:${srv.port}/api/internal/places`, {
      method: 'POST',
      headers: { host: 'new.ap.rooftop.gg', authorization: 'Bearer regional-s2s-secret-key', 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Tokyo Guard', access: 'private', tags: [], owner: 'acc-1', lang: 'en' }),
    })
    expect(make.status).toBe(200)
    const { slug } = await make.json() as { slug: string }
    const intruder = await person(srv.port, 'Intruder', { host: `${slug}.ap.rooftop.gg`, account: await pass('acc-1', 'Owner', `${slug}.ap.rooftop.gg`) })
    const refused = await intruder.next('refused')
    expect(refused.reason).toBe('identity')
    intruder.socket.close()
  } finally {
    await srv.stop()
  }
})

test('public directory hides 0-member ghosts and abandoned solo offline servers while keeping active, multi-member, and fresh places visible', () => {
  const now = 1_800_000_000_000
  // Hub is always visible
  expect(isDirectoryEligible({ shared: true, access: 'public', members: 0, online: 0, voice: 0, created: now - 10 * PUBLIC_SOLO_GRACE_MS }, now)).toBe(true)
  // Private and locked servers are always hidden
  expect(isDirectoryEligible({ access: 'private', members: 50, online: 10, voice: 5, created: now }, now)).toBe(false)
  expect(isDirectoryEligible({ access: 'public', locked: true, members: 50, online: 10, voice: 5, created: now }, now)).toBe(false)
  // 0-member offline ghost past grace window is hidden
  expect(isDirectoryEligible({ access: 'public', members: 0, online: 0, voice: 0, created: now - PUBLIC_SOLO_GRACE_MS - 1000 }, now)).toBe(false)
  // Freshly created public server (before creator joins WS) stays visible during grace window
  expect(isDirectoryEligible({ access: 'public', members: 0, online: 0, voice: 0, created: now }, now)).toBe(true)
  // Abandoned solo offline server past grace window is hidden
  expect(isDirectoryEligible({ access: 'public', members: 1, online: 0, voice: 0, created: now - PUBLIC_SOLO_GRACE_MS - 1000 }, now)).toBe(false)
  // Fresh solo public server within grace window stays visible
  expect(isDirectoryEligible({ access: 'public', members: 1, online: 0, voice: 0, created: now - 5 * 60_000 }, now)).toBe(true)
  // Solo public server whose creator is currently online reappears immediately
  expect(isDirectoryEligible({ access: 'public', members: 1, online: 1, voice: 0, created: now - 24 * PUBLIC_SOLO_GRACE_MS }, now)).toBe(true)
  // Multi-member public server stays visible even when nobody is online right now
  expect(isDirectoryEligible({ access: 'public', members: 2, online: 0, voice: 0, created: now - 24 * PUBLIC_SOLO_GRACE_MS }, now)).toBe(true)
})

test('remoteDirectory uses stale-while-revalidate so /api/places never blocks on slow regional nodes', async () => {
  const { openPlaceHostRouter } = await import('./place-hosts')
  let calls = 0
  let delayMs = 0
  const remoteStub = Bun.serve({
    port: 0,
    async fetch() {
      calls += 1
      if (delayMs > 0) await Bun.sleep(delayMs)
      return Response.json({
        places: [{
          slug: 'tokyo-club',
          name: `Tokyo Club #${calls}`,
          address: 'https://tokyo-club.ap.example.test',
          online: calls,
          voice: 0,
          members: 5,
          rooms: 2,
          open: false,
          invitation: false,
          access: 'public',
          tags: [],
        }],
      })
    },
  })
  try {
    const router = openPlaceHostRouter({
      primary: { id: 'eu-west', label: 'Europe', domain: 'example.test' },
      remotes: [
        { id: 'ap-tokyo', label: 'Tokyo', domain: 'ap.example.test', apiUrl: `http://127.0.0.1:${remoteStub.port}`, secret: 's' },
      ],
      quiet: true,
      dirCacheMs: 25,
    })
    // Initial fetch warms the cache
    const first = await router.remoteDirectory()
    expect(first.length).toBe(1)
    expect(first[0]?.slug).toBe('tokyo-club.ap')
    const initialCalls = calls

    // Let the fresh cache expire so the next call hits the stale-while-revalidate branch
    await Bun.sleep(40)
    delayMs = 250
    const t0 = performance.now()
    const staleServed = await router.remoteDirectory()
    const elapsed = performance.now() - t0
    expect(staleServed[0]?.slug).toBe('tokyo-club.ap')
    expect(elapsed).toBeLessThan(80)

    // Background refresh completes asynchronously and updates the cache
    await Bun.sleep(320)
    const refreshed = await router.remoteDirectory()
    expect(calls).toBeGreaterThan(initialCalls)
    expect(refreshed[0]?.name).toBe(`Tokyo Club #${calls}`)
  } finally {
    remoteStub.stop(true)
  }
})
