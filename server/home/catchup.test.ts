// Multi-server Home Catch-up (« Rattrapage ») endpoint tests:
// - Aggregates text channels and paired voice rooms across EVERY joined space in one GET /api/home/catchup
// - Excludes empty channels (e.g. empty #feedback), private/unauthorized channels, and hidden/banned authors
// - Computes accurate unread & @mention counts, muted room suppression, media kinds, and priority sorting
import { afterAll, expect, setDefaultTimeout, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { HomeCatchupResponse } from '../../shared/home-catchup'
import type { HomeClient, HomeServer } from '../../shared/home'
import { PROTOCOL, type ClientMessage, type ServerMessage } from '../../shared/protocol'
import { start } from '../host/start'

setDefaultTimeout(30_000)
process.env.ROOFTOP_MEDIA_URL = 'wss://media.example.com'
process.env.ROOFTOP_MEDIA_KEY = 'testkey'
process.env.ROOFTOP_MEDIA_SECRET = 'a secret shared with the media server'

const folders: string[] = []
const folder = (): string => { const dir = mkdtempSync(join(tmpdir(), 'rooftop-catchup-')); folders.push(dir); return dir }
afterAll(() => { for (const dir of folders) rmSync(dir, { recursive: true, force: true }) })

type Of<T extends ServerMessage['t']> = Extract<ServerMessage, { t: T }>
const ALGORITHM = { name: 'ECDSA', namedCurve: 'P-256' } as const
const passes = await crypto.subtle.generateKey(ALGORITHM, true, ['sign', 'verify'])
const { kty, crv, x: passX, y: passY } = await crypto.subtle.exportKey('jwk', passes.publicKey)
const passKey = { kty: kty!, crv: crv!, x: passX!, y: passY! }
const part = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url')

async function pass(sub: string, name: string, aud: string): Promise<string> {
  const body = `${part({ alg: 'ES256', typ: 'JWT' })}.${part({ sub, name, aud, exp: Date.now() / 1000 + 300 })}`
  const signed = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, passes.privateKey, new TextEncoder().encode(body))
  return `${body}.${Buffer.from(signed).toString('base64url')}`
}

async function person(port: number, host: string, name: string, extra: { account?: string; invite?: string } = {}) {
  const pair = await crypto.subtle.generateKey(ALGORITHM, true, ['sign', 'verify'])
  const { x, y } = await crypto.subtle.exportKey('jwk', pair.publicKey)
  const socket = new WebSocket(`ws://localhost:${port}/ws`, { headers: { host } })
  const inbox: ServerMessage[] = []
  let wake: (() => void) | null = null
  socket.onmessage = (event) => { inbox.push(JSON.parse(String(event.data)) as ServerMessage); wake?.() }
  const next = async <T extends ServerMessage['t']>(kind: T, match: (message: Of<T>) => boolean = () => true): Promise<Of<T>> => {
    const end = Date.now() + 3000
    for (;;) {
      const at = inbox.findIndex((message) => message.t === kind && match(message as Of<T>))
      if (at >= 0) return inbox.splice(at, 1)[0] as Of<T>
      if (Date.now() > end) throw new Error(`${name}: no « ${kind} » came`)
      await new Promise<void>((resolve) => { wake = resolve; setTimeout(resolve, 50) })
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
    ...(extra.account ? { account: extra.account } : {}),
    ...(extra.invite ? { invite: extra.invite } : {}),
  })
  return { socket, next, send }
}

async function homeOf(port: number, account: string, name = account) {
  const socket = new WebSocket(`ws://localhost:${port}/api/home`, { headers: { host: 'new.places.test' } } as unknown as string[])
  const inbox: HomeServer[] = []
  socket.onmessage = (event) => { inbox.push(JSON.parse(String(event.data)) as HomeServer) }
  await new Promise((resolve) => { socket.onopen = resolve })
  const send = (message: HomeClient): void => socket.send(JSON.stringify(message))
  send({ t: 'hello', pass: await pass(account, name, 'new.places.test') })
  const waitWelcome = async () => {
    const end = Date.now() + 3000
    while (Date.now() < end) {
      if (inbox.some((m) => m.t === 'welcome')) return
      await Bun.sleep(25)
    }
    throw new Error(`home welcome timeout for ${account}`)
  }
  await waitWelcome()
  return { socket, send, inbox }
}

test('GET /api/home/catchup aggregates standalone text & voice rooms across multiple servers with exact permissions, unread, mentions, muted, and live voice', async () => {
  const srv = start({
    legacyRoomKeys: true,
    port: 0,
    data: folder(),
    password: '',
    places: 'places.test',
    main: 'hub',
    accountKey: passKey,
    quiet: true,
  })
  const port = srv.port
  try {
    const aykHome = await homeOf(port, 'acc-ayk', 'Ayk')
    const castHome = await homeOf(port, 'acc-cast', 'Castella')

    // 1. Create a private space « Squad » as Ayk and invite Castella.
    const createRes = await fetch(`http://127.0.0.1:${port}/api/places`, {
      method: 'POST',
      headers: {
        host: 'new.places.test',
        authorization: `Bearer ${await pass('acc-ayk', 'Ayk', 'new.places.test')}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ name: 'Squad', access: 'private' }),
    })
    expect(createRes.status).toBe(200)
    const { address: squadUrl } = (await createRes.json()) as { address: string }
    const squadHost = new URL(squadUrl).host

    // Ayk enters Squad, creates standalone text channels (#rooftop, #feedback empty, #secret private)
    const aykSquad = await person(port, squadHost, 'Ayk', { account: await pass('acc-ayk', 'Ayk', squadHost) })
    const wAykSquad = await aykSquad.next('welcome')
    const squadInvite = wAykSquad.invite!

    aykSquad.send({ t: 'channel', op: 'create', name: 'rooftop', kind: 'text' })
    const chRooftop = (await aykSquad.next('channels', (m) => m.channels.some((c) => c.name === 'rooftop' && c.kind === 'text'))).channels.find((c) => c.name === 'rooftop' && c.kind === 'text')!
    aykSquad.send({ t: 'channel', op: 'create', name: 'feedback', kind: 'text' })
    await aykSquad.next('channels', (m) => m.channels.some((c) => c.name === 'feedback' && c.kind === 'text'))
    aykSquad.send({ t: 'channel', op: 'create', name: 'muted-chan', kind: 'text' })
    const chMuted = (await aykSquad.next('channels', (m) => m.channels.some((c) => c.name === 'muted-chan' && c.kind === 'text'))).channels.find((c) => c.name === 'muted-chan' && c.kind === 'text')!
    aykSquad.send({ t: 'channel', op: 'create', name: 'secret-room', kind: 'voice', closed: true })
    const chSecretVoice = (await aykSquad.next('channels', (m) => m.channels.some((c) => c.name === 'secret-room' && c.kind === 'voice'))).channels.find((c) => c.name === 'secret-room' && c.kind === 'voice')!
    aykSquad.send({ t: 'channel', op: 'create', name: 'secret-room', kind: 'text', closed: true })
    const chSecretText = (await aykSquad.next('channels', (m) => m.channels.some((c) => c.name === 'secret-room' && c.kind === 'text'))).channels.find((c) => c.name === 'secret-room' && c.kind === 'text')!

    // Castella joins Squad and Hub so both servers are in Castella's spaces.
    const castSquad = await person(port, squadHost, 'Castella', { account: await pass('acc-cast', 'Castella', squadHost), invite: squadInvite })
    await castSquad.next('welcome')
    await castSquad.next('reads')

    const castHub = await person(port, 'hub.places.test', 'Castella', { account: await pass('acc-cast', 'Castella', 'hub.places.test') })
    const wCastHub = await castHub.next('welcome')
    await castHub.next('reads')
    const hubLobbyVoice = wCastHub.channels.find((c) => c.kind === 'voice')!
    const hubLobbyText = wCastHub.channels.find((c) => c.kind === 'text')!

    // Castella mutes #muted-chan in Home prefs
    castHome.send({ t: 'roompref', room: chMuted.id, notify: 'muted' })
    await Bun.sleep(60)

    // Castella disconnects from Squad & Hub (simulating being on Home without opening either server!)
    castSquad.socket.close()
    castHub.socket.close()
    await Bun.sleep(60)

    // Meanwhile:
    // 1. Ayk posts in Squad #rooftop (unread for Castella) and mentions @Castella in #general
    const squadGeneral = wAykSquad.channels.find((c) => c.kind === 'text')!
    aykSquad.send({ t: 'say', channel: chRooftop.id, text: 'On a refait la home avec le rattrapage multi-serveurs' })
    await aykSquad.next('message', (m) => m.message.channel === chRooftop.id)

    aykSquad.send({ t: 'say', channel: squadGeneral.id, text: 'Hey @Castella regarde le nouveau design' })
    await aykSquad.next('message', (m) => m.message.channel === squadGeneral.id)

    // 2. Ayk posts in #muted-chan (should be suppressed/muted for Castella)
    aykSquad.send({ t: 'say', channel: chMuted.id, text: 'Bruit dans un salon mute @Castella' })
    await aykSquad.next('message', (m) => m.message.channel === chMuted.id)

    // 3. Ayk posts in private #secret-room (Castella has NO key -> must NEVER leak!)
    aykSquad.send({ t: 'say', channel: chSecretText.id, text: 'Secret admin message' })
    await aykSquad.next('message', (m) => m.message.channel === chSecretText.id)

    // 4. Ayk enters Hub voice room and posts in Hub Lobby text
    const aykHub = await person(port, 'hub.places.test', 'Ayk', { account: await pass('acc-ayk', 'Ayk', 'hub.places.test') })
    await aykHub.next('welcome')
    aykHub.send({ t: 'say', channel: hubLobbyText.id, text: 'Salut sur le hub public' })
    await aykHub.next('message', (m) => m.message.channel === hubLobbyText.id)
    aykHub.send({ t: 'voice', state: { channel: hubLobbyVoice.id, muted: false, deafened: false } })
    await aykHub.next('media')

    // Now Castella fetches ONE single GET /api/home/catchup from front!
    const res = await fetch(`http://127.0.0.1:${port}/api/home/catchup`, {
      headers: {
        host: 'new.places.test',
        authorization: `Bearer ${await pass('acc-cast', 'Castella', 'new.places.test')}`,
      },
    })
    expect(res.status).toBe(200)
    const data = (await res.json()) as HomeCatchupResponse

    // Unauthenticated call must be rejected with 403
    const unauth = await fetch(`http://127.0.0.1:${port}/api/home/catchup`, { headers: { host: 'new.places.test' } })
    expect(unauth.status).toBe(403)

    // Both servers are aggregated in ONE response!
    expect(data.servers.map((s) => s.slug).sort()).toEqual(['hub', 'squad'])

    // Verify zero leaks: private #secret-room and empty #feedback are absent!
    const names = data.items.map((i) => `${i.serverSlug}:${i.channelName}`)
    expect(names).not.toContain('squad:secret-room')
    expect(names).not.toContain('squad:feedback')
    expect(chSecretVoice.closed).toBe(true)

    // Priority ordering: #general (@mention) first, then unread (#rooftop + hub Lobby), then muted last!
    expect(data.items[0]?.serverSlug).toBe('squad')
    expect(data.items[0]?.channelId).toBe(squadGeneral.id)
    expect(data.items[0]?.mentions).toBe(1)
    expect(data.items[0]?.unread).toBe(1)
    expect(data.items[0]?.channelKind).toBe('text')

    const rooftopItem = data.items.find((i) => i.channelId === chRooftop.id)!
    expect(rooftopItem).toBeDefined()
    expect(rooftopItem.channelKind).toBe('text')
    expect(rooftopItem.unread).toBe(1)
    expect(rooftopItem.lastAuthor).toBe('Ayk')
    expect(rooftopItem.lastSnippet).toContain('rattrapage multi-serveurs')

    const hubVoiceItem = data.items.find((i) => i.serverSlug === 'hub' && i.channelId === hubLobbyVoice.id)!
    expect(hubVoiceItem).toBeDefined()
    expect(hubVoiceItem.channelKind).toBe('voice')
    expect(hubVoiceItem.liveCount).toBe(1)
    expect(hubVoiceItem.liveMembers?.[0]?.name).toBe('Ayk')
    expect(hubVoiceItem.unread).toBe(0)
    // Hub Lobby text is reported independently from Hub Lobby voice.
    const hubTextItem = data.items.find((i) => i.serverSlug === 'hub' && i.channelId === hubLobbyText.id)!
    expect(hubTextItem).toBeDefined()
    expect(hubTextItem.channelKind).toBe('text')
    expect(hubTextItem.unread).toBe(1)
    expect(hubTextItem.lastSnippet).toContain('hub public')

    // Muted channel has muted=true, unread=0, mentions=0, and sits at the bottom
    const mutedItem = data.items.find((i) => i.channelId === chMuted.id)!
    expect(mutedItem).toBeDefined()
    expect(mutedItem.muted).toBe(true)
    expect(mutedItem.unread).toBe(0)
    expect(mutedItem.mentions).toBe(0)
    expect(data.items[data.items.length - 1]?.channelId).toBe(chMuted.id)

    expect(data.totalMentions).toBe(1)
    expect(data.totalUnread).toBe(3)

    // Regression 1: channel created while Castella is offline (no read marker yet) must count ALL unread messages and @mentions
    aykSquad.send({ t: 'channel', op: 'create', name: 'offline-ch', kind: 'text' })
    const afterOfflineCh = await aykSquad.next('channels', (m) => m.channels.some((c) => c.name === 'offline-ch'))
    const chOffline = afterOfflineCh.channels.find((c) => c.name === 'offline-ch')!
    aykSquad.send({ t: 'say', channel: chOffline.id, text: 'premier message' })
    await aykSquad.next('message', (m) => m.message.channel === chOffline.id && m.message.text === 'premier message')
    aykSquad.send({ t: 'say', channel: chOffline.id, text: 'hey @Castella regarde ca' })
    await aykSquad.next('message', (m) => m.message.channel === chOffline.id && m.message.text.includes('@Castella'))
    aykSquad.send({ t: 'say', channel: chOffline.id, text: 'troisieme message' })
    await aykSquad.next('message', (m) => m.message.channel === chOffline.id && m.message.text === 'troisieme message')

    // Regression 2: 6 messages from a blocked/hidden author after a visible @mention must NOT hide the channel or lose unread/mentions
    const ghostHome = await homeOf(port, 'acc-ghost', 'Ghost')
    const ghostSquad = await person(port, squadHost, 'Ghost', { account: await pass('acc-ghost', 'Ghost', squadHost), invite: squadInvite })
    await ghostSquad.next('welcome')
    castHome.send({ t: 'block', id: 'acc-ghost', on: true })
    await Bun.sleep(80)
    for (let i = 1; i <= 6; i++) {
      ghostSquad.send({ t: 'say', channel: chOffline.id, text: `spam cache ${i}` })
      await ghostSquad.next('message', (m) => m.message.channel === chOffline.id && m.message.text === `spam cache ${i}`)
    }

    // Regression 3: a banned raider posting @Castella in an otherwise empty channel creates NO ghost row and 0 mentions
    aykSquad.send({ t: 'channel', op: 'create', name: 'raid-chan', kind: 'text' })
    const afterRaidCh = await aykSquad.next('channels', (m) => m.channels.some((c) => c.name === 'raid-chan'))
    const chRaid = afterRaidCh.channels.find((c) => c.name === 'raid-chan')!
    const raiderHome = await homeOf(port, 'acc-raider', 'Raider')
    const raiderSquad = await person(port, squadHost, 'Raider', { account: await pass('acc-raider', 'Raider', squadHost), invite: squadInvite })
    const wRaider = await raiderSquad.next('welcome')
    raiderSquad.send({ t: 'say', channel: chRaid.id, text: '@Castella spam raid' })
    await aykSquad.next('message', (m) => m.message.channel === chRaid.id)
    aykSquad.send({ t: 'moderate', op: 'ban', member: wRaider.me })
    await Bun.sleep(80)

    const res2 = await fetch(`http://127.0.0.1:${port}/api/home/catchup`, {
      headers: {
        host: 'new.places.test',
        authorization: `Bearer ${await pass('acc-cast', 'Castella', 'new.places.test')}`,
      },
    })
    expect(res2.status).toBe(200)
    const data2 = (await res2.json()) as HomeCatchupResponse
    const offlineItem = data2.items.find((i) => i.channelId === chOffline.id)!
    expect(offlineItem).toBeDefined()
    expect(offlineItem.unread).toBe(3)
    expect(offlineItem.mentions).toBe(1)
    expect(offlineItem.lastAuthor).toBe('Ayk')
    expect(offlineItem.lastSnippet).toBe('troisieme message')
    expect(data2.items.some((i) => i.channelId === chRaid.id)).toBe(false)
    expect(data2.totalMentions).toBe(2)

    // Regression 4 (Fix 8): reconnecting to Squad must NOT wipe unread/mentions on chOffline (created after Castella joined)
    const castSquadBack = await person(port, squadHost, 'Castella', { account: await pass('acc-cast', 'Castella', squadHost) })
    await castSquadBack.next('welcome')
    const backReads = await castSquadBack.next('reads')
    const offlineRead = backReads.reads.find((r) => r.channel === chOffline.id)
    expect(offlineRead).toBeDefined()
    // The 6 lines of the blocked Ghost never reach her history, so they are not unread either.
    expect(offlineRead!.unread).toBe(3)
    expect(offlineRead!.tagged).toBe(1)
    castSquadBack.socket.close()

    // Regression 5 (Fix 10): Catch-up exposes inline photo preview URL (`lastMediaUrl`) for image posts
    aykSquad.send({ t: 'channel', op: 'create', name: 'photos', kind: 'text' })
    const afterPhotoCh = await aykSquad.next('channels', (m) => m.channels.some((c) => c.name === 'photos'))
    const chPhotos = afterPhotoCh.channels.find((c) => c.name === 'photos')!
    aykSquad.send({ t: 'say', channel: chPhotos.id, text: 'https://cdn.example.com/sunset.webp' })
    await aykSquad.next('message', (m) => m.message.channel === chPhotos.id)

    const res3 = await fetch(`http://127.0.0.1:${port}/api/home/catchup`, {
      headers: {
        host: 'new.places.test',
        authorization: `Bearer ${await pass('acc-cast', 'Castella', 'new.places.test')}`,
      },
    })
    expect(res3.status).toBe(200)
    const data3 = (await res3.json()) as HomeCatchupResponse
    const photoItem = data3.items.find((i) => i.channelId === chPhotos.id)!
    expect(photoItem).toBeDefined()
    expect(photoItem.lastMediaKind).toBe('image')
    expect(photoItem.lastMediaUrl).toBe('https://cdn.example.com/sunset.webp')

    // Regression 6: unlocking a closed private room with prior history must NOT flood pre-access messages as unread
    const castSecret = await person(port, squadHost, 'Castella', { account: await pass('acc-cast', 'Castella', squadHost) })
    await castSecret.next('welcome')
    await castSecret.next('reads')
    // Unlock #secret-room text (which already had 'Secret admin message' before this grant)
    castSecret.send({ t: 'room_unlock', channel: chSecretText.id, key: chSecretText.inviteCode! })
    await castSecret.next('channels', (m) => m.channels.some((c) => c.id === chSecretText.id))
    castSecret.socket.close()
    await Bun.sleep(40)
    const castAfterGrant = await person(port, squadHost, 'Castella', { account: await pass('acc-cast', 'Castella', squadHost) })
    await castAfterGrant.next('welcome')
    const grantReads = await castAfterGrant.next('reads')
    const secretRead = grantReads.reads.find((r) => r.channel === chSecretText.id)
    expect(secretRead).toBeDefined()
    expect(secretRead!.unread).toBe(0)
    castAfterGrant.socket.close()

    // Regression 7: role-restricted channel (VIEW_CHANNEL denied to @everyone) does NOT flood a newly promoted member
    // with old history, AND preserves unread/mentions written while an already-authorized member is offline
    const { PERM, SYSTEM_ROLE_IDS } = await import('../../shared/roles')
    aykSquad.send({ t: 'channel', op: 'create', name: 'staff-notes', kind: 'text' })
    const chStaff = (await aykSquad.next('channels', (m) => m.channels.some((c) => c.name === 'staff-notes'))).channels.find((c) => c.name === 'staff-notes')!
    aykSquad.send({ t: 'role', op: 'override', channel: chStaff.id, targetKind: 'role', targetId: SYSTEM_ROLE_IDS.MEMBER, allow: 0, deny: PERM.VIEW_CHANNEL })
    aykSquad.send({ t: 'role', op: 'override', channel: chStaff.id, targetKind: 'role', targetId: SYSTEM_ROLE_IDS.MOD, allow: PERM.VIEW_CHANNEL, deny: 0 })
    await Bun.sleep(40)
    aykSquad.send({ t: 'say', channel: chStaff.id, text: 'Old staff backlog before promotion' })
    await aykSquad.next('message', (m) => m.message.channel === chStaff.id)
    // Promote Castella to Mod (newly gains access to #staff-notes)
    const castMemberId = (await aykSquad.next('member', (m) => m.member.name === 'Castella').catch(() => null))?.member.id
      ?? wAykSquad.members.find((m) => m.name === 'Castella')?.id
    const castRejoin = await person(port, squadHost, 'Castella', { account: await pass('acc-cast', 'Castella', squadHost) })
    const wCastRejoin = await castRejoin.next('welcome')
    await castRejoin.next('reads')
    const castMid = castMemberId ?? wCastRejoin.me
    castRejoin.socket.close()
    await Bun.sleep(40)
    aykSquad.send({ t: 'role', op: 'assign', member: castMid, roleIds: [SYSTEM_ROLE_IDS.MOD] })
    await Bun.sleep(60)
    // Now Ayk posts ONE post-promotion message with @Castella while Castella is offline
    aykSquad.send({ t: 'say', channel: chStaff.id, text: 'New staff update @Castella' })
    await aykSquad.next('message', (m) => m.message.channel === chStaff.id && m.message.text.includes('New staff update'))
    const castModConn = await person(port, squadHost, 'Castella', { account: await pass('acc-cast', 'Castella', squadHost) })
    await castModConn.next('welcome')
    const modReads = await castModConn.next('reads')
    const staffRead = modReads.reads.find((r) => r.channel === chStaff.id)
    expect(staffRead).toBeDefined()
    expect(staffRead!.unread).toBe(1)
    expect(staffRead!.tagged).toBe(1)
    castModConn.socket.close()

    // Regression 8: one's own seat is not counted in the voice of a server (the rail showed us « en vocal » there)
    const castHubVoice = await person(port, 'hub.places.test', 'Castella', { account: await pass('acc-cast', 'Castella', 'hub.places.test') })
    await castHubVoice.next('welcome')
    castHubVoice.send({ t: 'voice', state: { channel: hubLobbyVoice.id, muted: false, deafened: false } })
    await castHubVoice.next('media')
    const res4 = await fetch(`http://127.0.0.1:${port}/api/home/catchup`, {
      headers: {
        host: 'new.places.test',
        authorization: `Bearer ${await pass('acc-cast', 'Castella', 'new.places.test')}`,
      },
    })
    const data4 = (await res4.json()) as HomeCatchupResponse
    const hubSeen = data4.items.find((i) => i.serverSlug === 'hub' && i.channelId === hubLobbyVoice.id)!
    expect(hubSeen.liveCount).toBe(1)
    expect(hubSeen.liveMembers?.map((m) => m.name)).toEqual(['Ayk'])
    expect(data4.servers.find((s) => s.slug === 'hub')?.liveCount).toBe(1)
    castHubVoice.socket.close()

    raiderSquad.socket.close()
    raiderHome.socket.close()
    ghostSquad.socket.close()
    ghostHome.socket.close()
    aykSquad.socket.close()
    aykHub.socket.close()
    aykHome.socket.close()
    castHome.socket.close()
  } finally {
    srv.stop()
  }
})

test('reopening a closed room via roomcfg and deleting a denying role never flood pre-access backlog as unread', async () => {
  const srv = start({
    legacyRoomKeys: true,
    port: 0,
    data: folder(),
    password: '',
    places: 'places.test',
    main: 'hub',
    accountKey: passKey,
    quiet: true,
  })
  const port = srv.port
  try {
    const { PERM } = await import('../../shared/roles')
    const aykHome = await homeOf(port, 'acc-ayk2', 'Ayk')
    const bobHome = await homeOf(port, 'acc-bob2', 'Bob')
    const createRes = await fetch(`http://127.0.0.1:${port}/api/places`, {
      method: 'POST',
      headers: {
        host: 'new.places.test',
        authorization: `Bearer ${await pass('acc-ayk2', 'Ayk', 'new.places.test')}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ name: 'Vault', access: 'private' }),
    })
    expect(createRes.status).toBe(200)
    const { address: vaultUrl } = (await createRes.json()) as { address: string }
    const vaultHost = new URL(vaultUrl).host

    const ayk = await person(port, vaultHost, 'Ayk', { account: await pass('acc-ayk2', 'Ayk', vaultHost) })
    const wAyk = await ayk.next('welcome')
    const invite = wAyk.invite!

    // Bob joins the server, then goes offline.
    const bobJoin = await person(port, vaultHost, 'Bob', { account: await pass('acc-bob2', 'Bob', vaultHost), invite })
    const wBob = await bobJoin.next('welcome')
    await bobJoin.next('reads')
    bobJoin.socket.close()
    await Bun.sleep(40)

    // 1. Reopening a closed private text channel via roomcfg (closed: false)
    ayk.send({ t: 'channel', op: 'create', name: 'reopened-vault', kind: 'text', closed: true })
    const afterVault = await ayk.next('channels', (m) => m.channels.some((c) => c.name === 'reopened-vault' && c.kind === 'text'))
    const vaultText = afterVault.channels.find((c) => c.name === 'reopened-vault' && c.kind === 'text')!
    ayk.send({ t: 'say', channel: vaultText.id, text: 'Private backlog before opening' })
    await ayk.next('message', (m) => m.message.channel === vaultText.id)
    ayk.send({ t: 'roomcfg', channel: vaultText.id, closed: false })
    await ayk.next('channels', (m) => m.channels.some((c) => c.id === vaultText.id && !c.closed))
    ayk.send({ t: 'say', channel: vaultText.id, text: 'Public message after opening' })
    await ayk.next('message', (m) => m.message.channel === vaultText.id && m.message.text.includes('after opening'))

    // 2. Deleting a custom role that had a VIEW_CHANNEL deny override on a channel
    ayk.send({ t: 'role', op: 'create', name: 'Restricted', color: '#4f8cff', perms: 0 })
    const rolesAfterCreate = await ayk.next('roles', (m) => m.roles.some((r) => r.name === 'Restricted'))
    const restricted = rolesAfterCreate.roles.find((r) => r.name === 'Restricted')!
    ayk.send({ t: 'role', op: 'assign', member: wBob.me, roleIds: [restricted.id] })
    await Bun.sleep(40)
    ayk.send({ t: 'channel', op: 'create', name: 'scout-intel', kind: 'text' })
    const chIntel = (await ayk.next('channels', (m) => m.channels.some((c) => c.name === 'scout-intel'))).channels.find((c) => c.name === 'scout-intel')!
    ayk.send({ t: 'role', op: 'override', channel: chIntel.id, targetKind: 'role', targetId: restricted.id, allow: 0, deny: PERM.VIEW_CHANNEL })
    await Bun.sleep(40)
    ayk.send({ t: 'say', channel: chIntel.id, text: 'Secret backlog while Restricted denied view' })
    await ayk.next('message', (m) => m.message.channel === chIntel.id)
    // Delete Restricted role -> removes the deny override so Bob gains access to chIntel
    ayk.send({ t: 'role', op: 'delete', id: restricted.id })
    await Bun.sleep(60)
    ayk.send({ t: 'say', channel: chIntel.id, text: 'Fresh intel after role delete' })
    await ayk.next('message', (m) => m.message.channel === chIntel.id && m.message.text.includes('Fresh intel'))

    // Bob reconnects: sees ONLY the 1 post-access message in each channel, never the pre-access backlog
    const bobBack = await person(port, vaultHost, 'Bob', { account: await pass('acc-bob2', 'Bob', vaultHost) })
    await bobBack.next('welcome')
    const backReads = await bobBack.next('reads')
    expect(backReads.reads.find((r) => r.channel === vaultText.id)?.unread).toBe(1)
    expect(backReads.reads.find((r) => r.channel === chIntel.id)?.unread).toBe(1)

    bobBack.socket.close()
    ayk.socket.close()
    aykHome.socket.close()
    bobHome.socket.close()
  } finally {
    srv.stop()
  }
})

test('GET /api/home/catchup exposes live webhook custom avatar, webhook flag/color, and embed snippet on #deploys', async () => {
  const srv = start({
    port: 0,
    data: folder(),
    password: '',
    places: 'places.test',
    main: 'hub',
    accountKey: passKey,
    quiet: true,
  })
  const port = srv.port
  try {
    const aykHome = await homeOf(port, 'acc-ayk-wh', 'Ayk')
    const createRes = await fetch(`http://127.0.0.1:${port}/api/places`, {
      method: 'POST',
      headers: {
        host: 'new.places.test',
        authorization: `Bearer ${await pass('acc-ayk-wh', 'Ayk', 'new.places.test')}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ name: 'DeployLab', access: 'private' }),
    })
    expect(createRes.status).toBe(200)
    const { address: labUrl } = (await createRes.json()) as { address: string }
    const labHost = new URL(labUrl).host

    const ayk = await person(port, labHost, 'Ayk', { account: await pass('acc-ayk-wh', 'Ayk', labHost) })
    const wAyk = await ayk.next('welcome')
    const uploadToken = wAyk.upload!

    ayk.send({ t: 'channel', op: 'create', name: 'deploys', kind: 'text' })
    const chDeploys = (await ayk.next('channels', (m) => m.channels.some((c) => c.name === 'deploys'))).channels.find((c) => c.name === 'deploys')!

    // Upload a tiny valid 1x1 PNG as the webhook custom avatar
    const png1x1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=', 'base64')
    const upRes = await fetch(`http://127.0.0.1:${port}/api/files`, {
      method: 'POST',
      headers: {
        host: labHost,
        authorization: `Bearer ${uploadToken}`,
        'content-type': 'image/png',
        'x-filename': 'logo.png',
      },
      body: png1x1,
    })
    expect(upRes.status).toBe(200)
    const uploaded = (await upRes.json()) as { id: string }

    // Create webhook with custom color, attach custom logo, and post an embed-only deploy card
    ayk.send({ t: 'webhook_create', channel: chDeploys.id, name: 'Build Bot', color: '#22C55E' })
    const secret = await ayk.next('webhook_secret')
    const hookPath = new URL(secret.url).pathname
    ayk.send({ t: 'webhook_update', channel: chDeploys.id, id: secret.id, avatar: uploaded.id })
    await ayk.next('webhook_avatar')

    const postRes = await fetch(`http://127.0.0.1:${port}${hookPath}`, {
      method: 'POST',
      headers: { host: labHost, 'content-type': 'application/json' },
      body: JSON.stringify({
        username: 'Build · Rooftop Desktop',
        embeds: [{ title: 'Rooftop Desktop v2730', description: 'Build green', icon: 'rocket', color: '#22C55E' }],
      }),
    })
    expect(postRes.status).toBe(204)
    await ayk.next('message', (m) => m.message.channel === chDeploys.id)

    const catchupRes = await fetch(`http://127.0.0.1:${port}/api/home/catchup`, {
      headers: {
        host: 'new.places.test',
        authorization: `Bearer ${await pass('acc-ayk-wh', 'Ayk', 'new.places.test')}`,
      },
    })
    expect(catchupRes.status).toBe(200)
    const body = (await catchupRes.json()) as HomeCatchupResponse
    const deploysItem = body.items.find((it) => it.channelId === chDeploys.id)
    expect(deploysItem).toBeDefined()
    expect(deploysItem?.lastAuthor).toBe('Build · Rooftop Desktop')
    expect(deploysItem?.lastAuthorAvatar).toBe(uploaded.id)
    expect(deploysItem?.lastAuthorIsWebhook).toBe(true)
    expect(deploysItem?.lastAuthorColor).toBe('#22C55E')
    expect(deploysItem?.lastSnippet).toBe('Rooftop Desktop v2730')

    // RP alt persona with no explicit avatar must NOT leak the user's real account avatar in catch-up,
    // while a default-profile persona carrying only color/style DOES inherit the live account avatar.
    ayk.send({ t: 'profile', name: 'Ayk', avatar: uploaded.id })
    await ayk.next('member', (m) => m.member.avatar === uploaded.id)
    ayk.send({ t: 'channel', op: 'create', name: 'rp-tavern', kind: 'text' })
    const chRp = (await ayk.next('channels', (m) => m.channels.some((c) => c.name === 'rp-tavern'))).channels.find((c) => c.name === 'rp-tavern')!
    ayk.send({ t: 'say', channel: chRp.id, text: 'Greetings traveler', persona: { id: 'alt-kael', name: 'Kael' } })
    await ayk.next('message', (m) => m.message.channel === chRp.id)

    ayk.send({ t: 'channel', op: 'create', name: 'styled-chat', kind: 'text' })
    const chStyled = (await ayk.next('channels', (m) => m.channels.some((c) => c.name === 'styled-chat'))).channels.find((c) => c.name === 'styled-chat')!
    ayk.send({ t: 'say', channel: chStyled.id, text: 'Hello styled', persona: { id: 'default', name: 'Ayk', color: '#E8C15A' } })
    await ayk.next('message', (m) => m.message.channel === chStyled.id)

    // Own messages must NOT appear in Ayk's own Catch-up (webhook #deploys stays visible, own #rp-tavern/#styled-chat omitted).
    const ownCatchupRes = await fetch(`http://127.0.0.1:${port}/api/home/catchup`, {
      headers: {
        host: 'new.places.test',
        authorization: `Bearer ${await pass('acc-ayk-wh', 'Ayk', 'new.places.test')}`,
      },
    })
    expect(ownCatchupRes.status).toBe(200)
    const ownBody = (await ownCatchupRes.json()) as HomeCatchupResponse
    expect(ownBody.items.some((it) => it.channelId === chDeploys.id)).toBe(true)
    expect(ownBody.items.some((it) => it.channelId === chRp.id)).toBe(false)
    expect(ownBody.items.some((it) => it.channelId === chStyled.id)).toBe(false)

    // Another member (Castella) sees Ayk's persona/styled messages with exact avatar rules,
    // and after Castella replies in #styled-chat, Castella still sees Ayk's message rather than her own.
    const castHome = await homeOf(port, 'acc-cast-wh', 'Castella')
    const cast = await person(port, labHost, 'Castella', { account: await pass('acc-cast-wh', 'Castella', labHost), invite: wAyk.invite })
    await cast.next('welcome')
    const catchupAltRes = await fetch(`http://127.0.0.1:${port}/api/home/catchup`, {
      headers: {
        host: 'new.places.test',
        authorization: `Bearer ${await pass('acc-cast-wh', 'Castella', 'new.places.test')}`,
      },
    })
    expect(catchupAltRes.status).toBe(200)
    const altBody = (await catchupAltRes.json()) as HomeCatchupResponse
    const rpItem = altBody.items.find((it) => it.channelId === chRp.id)
    expect(rpItem?.lastAuthor).toBe('Kael')
    expect(rpItem?.lastAuthorAvatar).toBeUndefined()
    const styledItem = altBody.items.find((it) => it.channelId === chStyled.id)
    expect(styledItem?.lastAuthor).toBe('Ayk')
    expect(styledItem?.lastAuthorAvatar).toBe(uploaded.id)

    cast.send({ t: 'say', channel: chStyled.id, text: 'My own reply should not show in my catchup' })
    await cast.next('message', (m) => m.message.channel === chStyled.id)
    const afterReplyRes = await fetch(`http://127.0.0.1:${port}/api/home/catchup`, {
      headers: {
        host: 'new.places.test',
        authorization: `Bearer ${await pass('acc-cast-wh', 'Castella', 'new.places.test')}`,
      },
    })
    const afterReplyBody = (await afterReplyRes.json()) as HomeCatchupResponse
    const styledAfter = afterReplyBody.items.find((it) => it.channelId === chStyled.id)
    expect(styledAfter?.lastAuthor).toBe('Ayk')
    expect(styledAfter?.lastSnippet).toBe('Hello styled')

    cast.socket.close()
    castHome.socket.close()
    ayk.socket.close()
    aykHome.socket.close()
  } finally {
    srv.stop()
  }
})
