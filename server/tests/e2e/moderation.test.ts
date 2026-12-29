// Who may do what: ranks, moves, bans, room roles, admin edits and inspection, names and moods.
import { afterAll, expect, setDefaultTimeout, test } from 'bun:test'
import { rmSync } from 'node:fs'
import { start } from '../../host/start'
import { adminKey, ALGORITHM, folder, folders, giveRoom, pass, passKey, person, welcomeOf } from './kit'

// These start real servers: on a busy machine five seconds is not a failure, and this gate holds a deploy.
setDefaultTimeout(60_000)

afterAll(() => { for (const dir of folders) rmSync(dir, { recursive: true, force: true }) })

test('admins name moderators; rank decides who may remove, ban and delete', async () => {
  const data = folder()
  const server = start({ port: 0, data, quiet: true })
  const key = adminKey(server)
  const ada = await person(server.port, 'Ada', { admin: key })
  const ben = await person(server.port, 'Ben')
  const cy = await person(server.port, 'Cy')
  const [a, b, c] = await Promise.all([ada.next('welcome'), ben.next('welcome'), cy.next('welcome')])
  const general = a.channels.find((channel) => channel.kind === 'text')!.id
  // A plain member moderates nobody, and nobody names themselves.
  ben.send({ t: 'moderate', op: 'remove', member: c.me })
  expect((await ben.next('error')).code).toBe('forbidden')
  ben.send({ t: 'moderate', op: 'mod', member: b.me })
  expect((await ben.next('error')).code).toBe('forbidden')
  ada.send({ t: 'moderate', op: 'mod', member: b.me })
  expect((await cy.next('member', (message) => message.member.id === b.me && !!message.member.mod)).member.mod).toBe(true)
  // A moderator cannot touch an admin, but deletes anyone's message; an author deletes their own.
  ben.send({ t: 'moderate', op: 'ban', member: a.me })
  expect((await ben.next('error')).code).toBe('forbidden')
  ada.send({ t: 'say', channel: general, text: 'first' })
  const first = (await cy.next('message')).message
  cy.send({ t: 'unsay', message: first.id })
  expect((await cy.next('error')).code).toBe('forbidden')
  ben.send({ t: 'unsay', message: first.id })
  expect((await ada.next('unsaid')).message).toBe(first.id)
  cy.send({ t: 'say', channel: general, text: 'mine' })
  const mine = (await cy.next('message')).message
  cy.send({ t: 'unsay', message: mine.id })
  expect((await ada.next('unsaid', (message) => message.message === mine.id)).channel).toBe(general)
  expect(server.store.history(general).messages).toHaveLength(0)
  // Removed: out now, free to come back. Banned: turned away until it is lifted.
  ben.send({ t: 'moderate', op: 'remove', member: c.me })
  expect((await cy.next('refused')).reason).toBe('removed')
  const back = await person(server.port, 'Cy', { pair: cy.pair })
  await back.next('welcome')
  ben.send({ t: 'moderate', op: 'ban', member: c.me })
  expect((await back.next('refused')).reason).toBe('banned')
  expect((await ada.next('member', (message) => message.member.id === c.me && !!message.member.banned)).member.online).toBe(false)
  expect((await (await person(server.port, 'Cy', { pair: cy.pair })).next('refused')).reason).toBe('banned')
  ada.send({ t: 'moderate', op: 'unban', member: c.me })
  await ada.next('member', (message) => message.member.id === c.me && !message.member.banned)
  expect((await (await person(server.port, 'Cy', { pair: cy.pair })).next('welcome')).me).toBe(c.me)
  await server.stop()
})

test('whoever leads renames a member who passes for someone, and the member keeps that name', async () => {
  const data = folder()
  const server = start({ port: 0, data, quiet: true })
  const ada = await person(server.port, 'Ada', { admin: adminKey(server) })
  const cy = await person(server.port, 'CyReal')
  const [a, c] = await Promise.all([ada.next('welcome'), cy.next('welcome')])
  cy.send({ t: 'rename', name: 'AdaTheRealOne' })
  await cy.next('member', (message) => message.member.id === c.me && message.member.name === 'AdaTheRealOne')
  // A member renames nobody else.
  cy.send({ t: 'rename', name: 'Nobody', member: a.me })
  expect((await cy.next('error')).code).toBe('forbidden')
  ada.send({ t: 'rename', name: 'Cy', member: c.me })
  expect((await cy.next('member', (message) => message.member.id === c.me && message.member.name === 'Cy')).member.name).toBe('Cy')
  // Theirs to keep: they cannot take the impersonated nickname back.
  cy.send({ t: 'rename', name: 'AdaTheRealOne' })
  expect((await cy.next('error')).code).toBe('forbidden')
  expect(server.store.member(c.me)?.name).toBe('Cy')
  await server.stop()
})

test('those who lead move people between rooms: told only to who is moved, never upward', async () => {
  const server = start({ port: 0, data: folder(), quiet: true })
  const key = adminKey(server)
  const ada = await person(server.port, 'Ada', { admin: key })
  const ben = await person(server.port, 'Ben')
  const cy = await person(server.port, 'Cy')
  const [a, b, c] = await Promise.all([ada.next('welcome'), ben.next('welcome'), cy.next('welcome')])
  ada.send({ t: 'channel', op: 'create', name: 'Raid', kind: 'voice' })
  const room = (await ada.next('channels', (message) => message.channels.some((channel) => channel.name === 'Raid'))).channels.find((channel) => channel.name === 'Raid')!.id
  const text = a.channels.find((channel) => channel.kind === 'text')!.id
  const lobby = a.channels.find((channel) => channel.kind === 'voice')!.id
  for (const one of [ada, ben, cy]) { one.send({ t: 'voice', state: { channel: lobby, muted: false, deafened: false } }); await one.next('media') }
  // A member moves nobody, not even themselves through this door.
  ben.send({ t: 'move', member: c.me, channel: room })
  expect((await ben.next('error')).code).toBe('forbidden')
  ada.send({ t: 'move', member: a.me, channel: room })
  expect((await ada.next('error')).code).toBe('forbidden')
  // A room that is not one is no destination, and nobody moves who is not on the server.
  ada.send({ t: 'move', member: c.me, channel: text })
  expect((await ada.next('error')).code).toBe('bad')
  ada.send({ t: 'move', member: 'nobody', channel: room })
  expect((await ada.next('error')).code).toBe('bad')
  // The admin moves Ben: Ben alone hears it.
  ada.send({ t: 'move', member: b.me, channel: room })
  expect((await ben.next('move')).channel).toBe(room)
  expect(cy.inbox.some((message) => message.t === 'move')).toBe(false)
  expect(ada.inbox.some((message) => message.t === 'move')).toBe(false)
  // A moderator moves a member, not the admin.
  ada.send({ t: 'moderate', op: 'mod', member: b.me })
  await ben.next('member', (message) => message.member.id === b.me && message.member.mod === true)
  ben.send({ t: 'move', member: c.me, channel: room })
  expect((await cy.next('move')).channel).toBe(room)
  ben.send({ t: 'move', member: a.me, channel: room })
  expect((await ben.next('error')).code).toBe('forbidden')
  await server.stop()
})

test('per-room roles, room-scoped kick/ban, readonly chat, pinned message, and ownership transfer', async () => {
  const server = start({ port: 0, data: folder(), quiet: true, places: 'places.test', main: 'hub', accountKey: passKey })
  const host = 'hub.places.test'
  const ada = await person(server.port, 'Ada', { account: await pass('a-1', 'Ada', { aud: host }), host })
  const a = await ada.next('welcome')
  const ben = await person(server.port, 'Ben', { account: await pass('a-2', 'Ben', { aud: host }), host })
  const b = await ben.next('welcome')
  const zoe = await person(server.port, 'Zoe', { account: await pass('a-3', 'Zoe', { aud: host }), host })
  const z = await zoe.next('welcome')
  const eve = await person(server.port, 'Eve', { account: await pass('a-4', 'Eve', { aud: host }), host })
  const e = await eve.next('welcome')

  // Ben gets a permanent voice room with tag 'gaming'; Ada (hub admin) creates a standalone text channel and transfers it to Ben.
  await giveRoom(ada, ben, b.me, 'Squad', { tag: 'gaming' })
  ada.send({ t: 'channel', op: 'create', name: 'Squad', kind: 'text' })
  const createdMsg = await ben.next('channels', (m) => m.channels.some((c) => c.name === 'Squad' && c.kind === 'voice') && m.channels.some((c) => c.name === 'Squad' && c.kind === 'text'))
  const squad = createdMsg.channels.find((c) => c.name === 'Squad' && c.kind === 'voice')!
  const squadText = createdMsg.channels.find((c) => c.name === 'Squad' && c.kind === 'text')!
  ada.send({ t: 'room', op: 'transfer', channel: squadText.id, member: b.me })
  await ben.next('channels', (m) => m.channels.find((c) => c.id === squadText.id)?.owner === b.me)
  expect(squad.owner).toBe(b.me)
  expect(squad.ephemeral).toBeUndefined()
  expect(squad.tag).toBe('gaming')

  // Outsider Eve does NOT see bans
  const eveChs = await eve.next('channels', (m) => m.channels.some((c) => c.id === squad.id))
  expect(eveChs.channels.find((c) => c.id === squad.id)!.bans).toBeUndefined()

  // Ben appoints Zoe as mod of both Squad voice and Squad text independently.
  ben.send({ t: 'room', op: 'mod', channel: squad.id, member: z.me })
  ben.send({ t: 'room', op: 'mod', channel: squadText.id, member: z.me })
  await zoe.next('channels', (m) => !!m.channels.find((c) => c.id === squad.id)?.mods?.includes(z.me) && !!m.channels.find((c) => c.id === squadText.id)?.mods?.includes(z.me))

  ben.send({ t: 'say', channel: squadText.id, text: 'Bienvenue dans Squad' })
  const benMsg = (await zoe.next('message', (m) => m.message.text === 'Bienvenue dans Squad')).message
  eve.send({ t: 'say', channel: squadText.id, text: 'spam ici' })
  const eveMsg = (await zoe.next('message', (m) => m.message.text === 'spam ici')).message

  zoe.send({ t: 'unsay', message: eveMsg.id })
  expect((await ben.next('unsaid')).message).toBe(eveMsg.id)
  // Pinning is its mods'; « only the mods write » is its owner's choice, like who comes in.
  zoe.send({ t: 'roomcfg', channel: squadText.id, readonly: true })
  expect((await zoe.next('error')).code).toBe('forbidden')
  zoe.send({ t: 'roomcfg', channel: squadText.id, pin: benMsg.id })
  ben.send({ t: 'roomcfg', channel: squadText.id, readonly: true })
  const pinnedChs = await ben.next('channels', (m) => {
    const ch = m.channels.find((c) => c.id === squadText.id)
    return ch?.pinnedMsg === benMsg.id && ch.readonly === true
  })
  expect(pinnedChs.channels.find((c) => c.id === squadText.id)?.readonly).toBe(true)

  // Readonly blocks regular member Eve, allows channel mod Zoe
  eve.send({ t: 'say', channel: squadText.id, text: 'can I write?' })
  expect((await eve.next('error')).code).toBe('readonly')
  zoe.send({ t: 'say', channel: squadText.id, text: 'mod annonce' })
  expect((await ben.next('message', (m) => m.message.text === 'mod annonce')).message.author).toBe(z.me)

  // A room mod renames the voice room independently (without renaming the text channel), but does not delete it; a member does neither.
  zoe.send({ t: 'channel', op: 'rename', id: squad.id, name: 'Squad Night' })
  const renamed = await ben.next('channels', (m) => m.channels.find((c) => c.id === squad.id)?.name === 'Squad Night')
  expect(renamed.channels.find((c) => c.id === squadText.id)?.name).toBe('Squad')
  zoe.send({ t: 'channel', op: 'delete', id: squad.id })
  expect((await zoe.next('error')).code).toBe('forbidden')
  eve.send({ t: 'channel', op: 'rename', id: squad.id, name: 'Eve was here' })
  expect((await eve.next('error')).code).toBe('forbidden')

  // Eve joins Squad voice, Zoe bans Eve from Squad alone (Eve stays connected to Rooftop and can still enter Lobby!)
  eve.send({ t: 'voice', state: { channel: squad.id, muted: false, deafened: false } })
  await eve.next('media')
  zoe.send({ t: 'room', op: 'ban', channel: squad.id, member: e.me })
  expect(await eve.next('room_kicked')).toEqual({ t: 'room_kicked', channel: squad.id, banned: true })
  eve.send({ t: 'voice', state: { channel: squad.id, muted: false, deafened: false } })
  expect((await eve.next('error')).code).toBe('banned_room')
  const lobby = a.channels.find((c) => c.kind === 'voice' && c.name === 'Lobby')!
  eve.send({ t: 'voice', state: { channel: lobby.id, muted: false, deafened: false } })
  expect((await eve.next('media')).channel).toBe(lobby.id)

  // Ben transfers ownership to Zoe (Ben becomes room mod)
  ben.send({ t: 'room', op: 'transfer', channel: squad.id, member: z.me })
  const xfer = await zoe.next('channels', (m) => m.channels.find((c) => c.id === squad.id)?.owner === z.me)
  expect(xfer.channels.find((c) => c.id === squad.id)?.mods).toContain(b.me)

  await server.stop()
})

test('a room one is banned from leaves one\'s list, its text with it, on every device and from outside, and comes back once lifted', async () => {
  const server = start({ port: 0, data: folder(), quiet: true, accountKey: passKey })
  const lea = await person(server.port, 'x', { account: await pass('a-1', 'Lea'), admin: adminKey(server) })
  await welcomeOf(lea)
  const ben = await person(server.port, 'x', { account: await pass('a-2', 'Ben') })
  const b = await ben.next('welcome')
  const who = async () => (await (await fetch(`http://localhost:${server.port}/api/who`, { method: 'POST', body: await pass('a-2', 'Ben') })).json() as { rooms: { id: string }[] }).rooms.map((one) => one.id)
  lea.send({ t: 'channel', op: 'create', name: 'Squad', kind: 'voice', ephemeral: false })
  lea.send({ t: 'channel', op: 'create', name: 'Squad', kind: 'text' })
  const made = await ben.next('channels', (m) => m.channels.some((c) => c.name === 'Squad' && c.kind === 'text'))
  const squad = made.channels.find((c) => c.name === 'Squad' && c.kind === 'voice')!.id
  const squadText = made.channels.find((c) => c.name === 'Squad' && c.kind === 'text')!.id
  const general = made.channels.find((c) => c.kind === 'text' && c.name !== 'Squad')!.id
  expect(await who()).toContain(squad)
  ben.send({ t: 'voice', state: { channel: squad, muted: true, deafened: false } })
  await ben.next('media')
  ben.inbox.splice(0)
  // Banned from voice room while in it: out of the call, voice room leaves his list; independent text channel stays untouched.
  lea.send({ t: 'room', op: 'ban', channel: squad, member: b.me })
  expect(await ben.next('room_kicked')).toEqual({ t: 'room_kicked', channel: squad, banned: true })
  const after = (await ben.next('channels')).channels.map((c) => c.id)
  expect(after).not.toContain(squad)
  expect(after).toContain(squadText)
  expect(after).toContain(general)
  // Banned from the text channel independently: text channel leaves his list too.
  lea.send({ t: 'room', op: 'ban', channel: squadText, member: b.me })
  const afterTextBan = (await ben.next('channels', (m) => !m.channels.some((c) => c.id === squadText))).channels.map((c) => c.id)
  expect(afterTextBan).not.toContain(squadText)
  // Whoever banned him still sees it, and who is banned there.
  expect((await lea.next('channels', (m) => !!m.channels.find((c) => c.id === squad)?.bans)).channels.find((c) => c.id === squad)!.bans).toEqual([b.me])
  // Nor on another device, nor from outside.
  const again = await person(server.port, 'x', { account: await pass('a-2', 'Ben') })
  expect((await again.next('welcome')).channels.map((c) => c.id)).not.toContain(squad)
  expect(await who()).not.toContain(squad)
  // Lifted: both come back independently.
  lea.send({ t: 'room', op: 'unban', channel: squad, member: b.me })
  lea.send({ t: 'room', op: 'unban', channel: squadText, member: b.me })
  const back = (await ben.next('channels', (m) => m.channels.some((c) => c.id === squad) && m.channels.some((c) => c.id === squadText))).channels.map((c) => c.id)
  expect(back).toContain(squadText)
  expect(await who()).toContain(squad)
  await server.stop()
})

test('admin edits member name and personal phrase, non-admin is refused, empty clears phrase', async () => {
  const data = folder()
  const server = start({ port: 0, data, quiet: true })
  const ada = await person(server.port, 'Ada', { admin: adminKey(server) })
  const ben = await person(server.port, 'Ben')
  const [a, b] = await Promise.all([ada.next('welcome'), ben.next('welcome')])

  // Regular member cannot edit another member's phrase.
  ben.send({ t: 'set_mood', member: a.me, mood: 'Hacked' })
  expect((await ben.next('error')).code).toBe('forbidden')

  // Admin edits Ben's name and personal phrase; both broadcast live.
  ada.send({ t: 'rename', member: b.me, name: 'Benito' })
  const renamed = await ben.next('member', (m) => m.member.id === b.me && m.member.name === 'Benito')
  expect(renamed.member.name).toBe('Benito')

  ada.send({ t: 'set_mood', member: b.me, mood: '  En raid   ce soir  ' })
  const updated = await ben.next('member', (m) => m.member.id === b.me && m.member.mood === 'En raid ce soir')
  expect(updated.member.mood).toBe('En raid ce soir')
  expect(server.store.member(b.me)?.mood).toBe('En raid ce soir')

  // Empty phrase clears it cleanly.
  ben.inbox.splice(0)
  ada.send({ t: 'set_mood', member: b.me, mood: '   ' })
  const cleared = await ben.next('member', (m) => m.member.id === b.me && m.member.name === 'Benito' && m.member.mood === undefined)
  expect(cleared.member.mood).toBeUndefined()
  expect(server.store.member(b.me)?.mood).toBe('')

  await server.stop()
})

test('admin inspect strictly rejects non-admins and immediately revokes live WS access upon demotion', async () => {
  const acctKeys = await crypto.subtle.generateKey(ALGORITHM, true, ['sign', 'verify'])
  const accountKey = await crypto.subtle.exportKey('jwk', acctKeys.publicKey) as { kty: string; crv: string; x: string; y: string }
  const b64 = (data: string | ArrayBuffer): string => Buffer.from(data as string).toString('base64url')
  const FRONT = 'new.places.test'
  const HUB = 'hub.places.test'
  const signPass = async (sub: string, name: string, email: string, aud: string): Promise<string> => {
    const body = `${b64(JSON.stringify({ alg: 'ES256' }))}.${b64(JSON.stringify({ sub, name, email, cat: Date.now() - 600_000, aud, exp: Date.now() / 1000 + 300 }))}`
    return `${body}.${b64(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, acctKeys.privateKey, new TextEncoder().encode(body)))}`
  }
  const server = start({ port: 0, data: folder(), media: false, quiet: true, accountKey, open: true, places: 'places.test', main: 'hub', decideEvery: 50 })
  server.admin.setRole('system', 'acc-boss', 'owner')
  try {
    const connectHome = async (sub: string, name: string, email: string, ip: string) => {
      const ws = new WebSocket(`ws://127.0.0.1:${server.port}/api/home`, { headers: { host: FRONT, 'cf-connecting-ip': ip } } as unknown as string[])
      const inbox: Record<string, unknown>[] = []
      const waiters: ((msg: Record<string, unknown>) => void)[] = []
      ws.onmessage = (ev) => {
        const msg = JSON.parse(String(ev.data)) as Record<string, unknown>
        const w = waiters.shift()
        if (w) w(msg)
        else inbox.push(msg)
      }
      await new Promise<void>((resolve, reject) => { ws.onopen = () => resolve(); ws.onerror = reject })
      const next = (pred: (m: Record<string, unknown>) => boolean): Promise<Record<string, unknown>> => new Promise((resolve) => {
        const idx = inbox.findIndex(pred)
        if (idx >= 0) return resolve(inbox.splice(idx, 1)[0]!)
        const poll = (m: Record<string, unknown>) => {
          if (pred(m)) resolve(m)
          else waiters.push(poll)
        }
        waiters.push(poll)
      })
      ws.send(JSON.stringify({ t: 'hello', pass: await signPass(sub, name, email, FRONT) }))
      const welcome = await next((m) => m.t === 'welcome')
      return { ws, welcome, next, inbox }
    }

    const bossTok = await signPass('acc-boss', 'Boss', 'boss@rooftop.gg', FRONT)
    const modHome = await connectHome('acc-mod', 'ModUser', 'mod@rooftop.gg', '198.51.100.10')
    const regularHome = await connectHome('acc-reg', 'Regular', 'reg@rooftop.gg', '198.51.100.20')
    const targetHome = await connectHome('acc-target', 'Target', 'target@gmail.com', '203.0.113.77')

    const modPlace = await person(server.port, 'ModUser', { host: HUB, account: await signPass('acc-mod', 'ModUser', 'mod@rooftop.gg', HUB) })
    const regularPlace = await person(server.port, 'Regular', { host: HUB, account: await signPass('acc-reg', 'Regular', 'reg@rooftop.gg', HUB) })
    const targetPlace = await person(server.port, 'Target', { host: HUB, account: await signPass('acc-target', 'Target', 'target@gmail.com', HUB) })
    const [modW, regW, targetW] = await Promise.all([modPlace.next('welcome'), regularPlace.next('welcome'), targetPlace.next('welcome')])

    // 1. Regular (non-admin) user is strictly rejected on both place WS and home WS, with zero IP/account leakage.
    expect(regW.staff).toBeUndefined()
    expect(regularHome.welcome.staff).toBeUndefined()
    regularPlace.send({ t: 'inspect', member: targetW.me })
    const regPlaceErr = await regularPlace.next('error')
    expect(regPlaceErr.code).toBe('forbidden')
    expect(regularPlace.inbox.some((m) => m.t === 'inspected')).toBe(false)

    regularHome.ws.send(JSON.stringify({ t: 'inspect', account: 'acc-target' }))
    const regHomeErr = await regularHome.next((m) => m.t === 'error')
    expect(regHomeErr.code).toBe('bad')
    expect(regularHome.inbox.some((m) => m.t === 'inspected')).toBe(false)

    // 2. Promote acc-mod to platform team -> live WS receives `staff: true`, inspect succeeds with PII redacted,
    //    while platform Owner receives full email & IP on place WS inspect.
    expect(modW.staff).toBeUndefined()
    const promoRes = await fetch(`http://127.0.0.1:${server.port}/api/admin/users/acc-mod/role`, {
      method: 'POST',
      headers: { host: FRONT, authorization: `Bearer ${bossTok}`, 'content-type': 'application/json' },
      body: JSON.stringify({ role: 'admin', reason: 'Temporary admin' }),
    })
    expect(promoRes.status).toBe(200)
    expect((await modPlace.next('staff')).staff).toBe(true)
    expect((await modHome.next((m) => m.t === 'staff')).staff).toBe(true)

    modPlace.send({ t: 'inspect', member: targetW.me })
    const placeDossier = await modPlace.next('inspected')
    expect(placeDossier.info.account).toBe('acc-target')
    expect(placeDossier.info.email).toBeNull()
    expect(placeDossier.info.location).toBeNull()
    expect(placeDossier.info.ips).toEqual([])

    const bossPlace = await person(server.port, 'Boss', { host: HUB, account: await signPass('acc-boss', 'Boss', 'boss@rooftop.gg', HUB) })
    const bossPlaceW = await bossPlace.next('welcome')
    expect(bossPlaceW.staff).toBe(true)
    bossPlace.send({ t: 'inspect', member: targetW.me })
    const ownerDossier = await bossPlace.next('inspected')
    expect(ownerDossier.info.email).toBe('target@gmail.com')
    expect(ownerDossier.info.ips.some((entry) => /^ip#[a-f0-9]{16}$/.test(entry.ip))).toBe(true)
    expect(ownerDossier.info.ips.some((entry) => entry.ip.includes('203.0.113.77'))).toBe(false)

    // 3. Demote acc-mod back to 'user' -> live WS immediately receives `staff: false` on BOTH place & home,
    //    and subsequent `inspect` calls on the SAME open sockets are strictly rejected with zero leakage.
    const demoteRes = await fetch(`http://127.0.0.1:${server.port}/api/admin/users/acc-mod/role`, {
      method: 'POST',
      headers: { host: FRONT, authorization: `Bearer ${bossTok}`, 'content-type': 'application/json' },
      body: JSON.stringify({ role: 'user', reason: 'Role revoked' }),
    })
    expect(demoteRes.status).toBe(200)
    expect((await modPlace.next('staff')).staff).toBe(false)
    expect((await modHome.next((m) => m.t === 'staff')).staff).toBe(false)

    modPlace.inbox.splice(0)
    modHome.inbox.splice(0)

    modPlace.send({ t: 'inspect', member: targetW.me })
    const demotedPlaceErr = await modPlace.next('error')
    expect(demotedPlaceErr.code).toBe('forbidden')
    expect(modPlace.inbox.some((m) => m.t === 'inspected')).toBe(false)

    modHome.ws.send(JSON.stringify({ t: 'inspect', account: 'acc-target' }))
    const demotedHomeErr = await modHome.next((m) => m.t === 'error')
    expect(demotedHomeErr.code).toBe('bad')
    expect(modHome.inbox.some((m) => m.t === 'inspected')).toBe(false)

    modHome.ws.close()
    regularHome.ws.close()
    targetHome.ws.close()
  } finally {
    await server.stop()
  }
})

test('recurring ban fixes: the hub bans from the hub, all of Rooftop through /admin alone, a lifted ban lets back in, and a clean signed-in account is never contaminated by a banned unlinked device row', async () => {
  const acctKeys = await crypto.subtle.generateKey(ALGORITHM, true, ['sign', 'verify'])
  const accountKey = await crypto.subtle.exportKey('jwk', acctKeys.publicKey) as { kty: string; crv: string; x: string; y: string }
  const b64 = (data: string | ArrayBuffer): string => Buffer.from(data as string).toString('base64url')
  const FRONT = 'new.places.test'
  const HUB = 'hub.places.test'
  const signPass = async (sub: string, name: string, aud: string): Promise<string> => {
    const body = `${b64(JSON.stringify({ alg: 'ES256' }))}.${b64(JSON.stringify({ sub, name, email: `${sub}@rooftop.gg`, cat: Date.now() - 600_000, aud, exp: Date.now() / 1000 + 300 }))}`
    return `${body}.${b64(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, acctKeys.privateKey, new TextEncoder().encode(body)))}`
  }
  const server = start({ port: 0, data: folder(), media: false, quiet: true, accountKey, open: true, places: 'places.test', main: 'hub', decideEvery: 50 })
  server.admin.setRole('system', 'acc-boss', 'owner')
  try {
    const bossTok = await signPass('acc-boss', 'Boss', FRONT)
    // (a) Cause #1: account banned both globally (/admin) and at the place level (members.banned = 1).
    const bossPlace = await person(server.port, 'Boss', { host: HUB, account: await signPass('acc-boss', 'Boss', HUB) })
    await bossPlace.next('welcome')
    const victimFirst = await person(server.port, 'Victim', { host: HUB, account: await signPass('acc-victim', 'Victim', HUB) })
    const victimW = await victimFirst.next('welcome')

    // Whoever may ban on the hub bans from the hub alone (20 Dec. 2026), and lifts it; banning from Rooftop is the team's, in /admin.
    bossPlace.send({ t: 'moderate', member: victimW.me, op: 'ban' })
    expect((await victimFirst.next('refused')).reason).toBe('banned')
    bossPlace.send({ t: 'moderate', member: victimW.me, op: 'unban' })
    await bossPlace.next('member', (m) => m.member.id === victimW.me && !m.member.banned)
    const victimPlace = await person(server.port, 'Victim', { host: HUB, account: await signPass('acc-victim', 'Victim', HUB) })
    expect((await victimPlace.next('welcome')).me).toBe(victimW.me)

    const banRes = await fetch(`http://127.0.0.1:${server.port}/api/admin/users/acc-victim/ban`, {
      method: 'POST',
      headers: { host: FRONT, authorization: `Bearer ${bossTok}`, 'content-type': 'application/json' },
      body: JSON.stringify({ on: true, reason: 'test ban' }),
    })
    expect(banRes.status).toBe(200)
    expect((await victimPlace.next('refused')).reason).toBe('banned')

    // Still refused while banned.
    expect((await (await person(server.port, 'Victim', { host: HUB, account: await signPass('acc-victim', 'Victim', HUB) })).next('refused')).reason).toBe('banned')

    // Lift via /admin -> must clear BOTH global bar AND place-level members.banned and announce live.
    const unbanRes = await fetch(`http://127.0.0.1:${server.port}/api/admin/users/acc-victim/ban`, {
      method: 'POST',
      headers: { host: FRONT, authorization: `Bearer ${bossTok}`, 'content-type': 'application/json' },
      body: JSON.stringify({ on: false, reason: 'lifted' }),
    })
    expect(unbanRes.status).toBe(200)

    // Victim can now reconnect cleanly to the place.
    const victimBack = await person(server.port, 'Victim', { host: HUB, account: await signPass('acc-victim', 'Victim', HUB) })
    const victimBackW = await victimBack.next('welcome')
    expect(victimBackW.me).toBe(victimW.me)
    victimBack.socket.close()

    // (b) Cause #3: unauthenticated guests are refused at the door, and if a device holds a legacy banned
    // unlinked device row in SQLite, a clean signed-in account connecting from that same device key must NOT
    // be refused as 'banned'.
    const sharedPair = await crypto.subtle.generateKey(ALGORITHM, true, ['sign', 'verify'])
    const anonRefused = await person(server.port, 'AnonGuest', { host: HUB, pair: sharedPair, asGuest: true })
    expect((await anonRefused.next('refused')).reason).toBe('identity')
    anonRefused.socket.close()

    const isolated = start({ port: 0, data: folder(), quiet: true, accountKey: passKey })
    try {
      const { x, y } = await crypto.subtle.exportKey('jwk', sharedPair.publicKey)
      const legacyDeviceId = Buffer.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${x}.${y}`))).slice(0, 16)).toString('base64url')
      isolated.store.admit(legacyDeviceId, 'LegacyBanned')
      isolated.store.setBanned(legacyDeviceId, true)

      // Clean signed-in account on the SAME device key gets a fresh member id and connects cleanly.
      const clean = await person(isolated.port, 'CleanUser', { pair: sharedPair, account: await pass('acc-clean', 'CleanUser', { aud: 'localhost' }) })
      const cleanW = await clean.next('welcome')
      expect(cleanW.me).not.toBe(legacyDeviceId)
      clean.socket.close()
    } finally {
      await isolated.stop()
    }
    bossPlace.socket.close()
  } finally {
    await server.stop()
  }
})

test('room permissions: guest refusal, member limits, mod-wide unban, ownerless room_mods guard, and ownership transfer', async () => {
  const data = folder()
  const server = start({ port: 0, data, quiet: true, places: 'places.test', main: 'hub', accountKey: passKey })
  const host = 'hub.places.test'
  try {
    // Unauthenticated guests are refused at the door.
    const stranger = await person(server.port, 'GuestUser', { host, asGuest: true })
    expect((await stranger.next('refused')).reason).toBe('identity')
    stranger.socket.close()

    const admin = await person(server.port, 'Admin', { account: await pass('p-admin', 'Admin', { aud: host }), host })
    const adminW = await admin.next('welcome')
    const owner = await person(server.port, 'Owner', { account: await pass('p-owner', 'Owner', { aud: host }), host })
    const ownerW = await owner.next('welcome')
    const modA = await person(server.port, 'ModA', { account: await pass('p-moda', 'ModA', { aud: host }), host })
    const modAW = await modA.next('welcome')
    const modB = await person(server.port, 'ModB', { account: await pass('p-modb', 'ModB', { aud: host }), host })
    const modBW = await modB.next('welcome')
    const victim = await person(server.port, 'Victim', { account: await pass('p-victim', 'Victim', { aud: host }), host })
    const victimW = await victim.next('welcome')
    const regular = await person(server.port, 'Regular', { account: await pass('p-regular', 'Regular', { aud: host }), host })
    const regularW = await regular.next('welcome')

    const lobby = adminW.channels.find((c) => c.kind === 'voice' && c.name === 'Lobby')!
    const lobbyText = adminW.channels.find((c) => c.kind === 'text' && c.name === 'Lobby')!

    // 1. Owner gets a voice room of their own; regular member cannot create a room, set /topic, or kick the owner,
    //    but CAN join voice, chat in text channels, and react.
    const room = await giveRoom(admin, owner, ownerW.me, 'PermRoom')

    regular.send({ t: 'channel', op: 'create', name: 'RegularRoom', kind: 'voice' })
    expect((await regular.next('error')).code).toBe('forbidden')

    for (const one of [owner, regular]) {
      one.send({ t: 'voice', state: { channel: room.id, muted: false, deafened: false } })
      await one.next('media')
    }

    victim.send({ t: 'topic', channel: room.id, topic: 'Outside topic' })
    expect((await victim.next('error')).code).toBe('forbidden')

    regular.send({ t: 'room', op: 'kick', channel: room.id, member: ownerW.me })
    expect((await regular.next('error')).code).toBe('forbidden')

    // Regular member can chat and react in text channels.
    regular.send({ t: 'say', channel: lobbyText.id, text: 'hello from regular' })
    const regularMsg = (await owner.next('message', (m) => m.message.text === 'hello from regular')).message
    expect(regularMsg.author).toBe(regularW.me)

    regular.send({ t: 'react', message: regularMsg.id, emoji: '👍' })
    const reacted = await owner.next('reactions', (m) => m.message === regularMsg.id)
    expect(reacted.reactions).toEqual([{ emoji: '👍', by: [regularW.me] }])

    // 2. Mod B can unban a user banned by Mod A in the same room.
    owner.send({ t: 'room', op: 'mod', channel: room.id, member: modAW.me })
    owner.send({ t: 'room', op: 'mod', channel: room.id, member: modBW.me })
    await modB.next('channels', (m) => {
      const ch = m.channels.find((c) => c.id === room.id)
      return !!ch?.mods?.includes(modAW.me) && !!ch?.mods?.includes(modBW.me)
    })

    modA.send({ t: 'room', op: 'ban', channel: room.id, member: victimW.me })
    await modB.next('channels', (m) => !!m.channels.find((c) => c.id === room.id)?.bans?.includes(victimW.me))

    modB.send({ t: 'room', op: 'unban', channel: room.id, member: victimW.me })
    const afterUnban = await owner.next('channels', (m) => !m.channels.find((c) => c.id === room.id)?.bans?.includes(victimW.me))
    expect(afterUnban.channels.find((c) => c.id === room.id)?.bans ?? []).not.toContain(victimW.me)

    // 3. Adding or removing a room mod on an ownerless room (Lobby) is rejected and does NOT write to room_mods.
    admin.send({ t: 'room', op: 'mod', channel: lobby.id, member: ownerW.me })
    expect((await admin.next('error')).code).toBe('forbidden')
    admin.send({ t: 'room', op: 'unmod', channel: lobby.id, member: ownerW.me })
    expect((await admin.next('error')).code).toBe('forbidden')
    expect(server.store.channel(lobby.id)?.mods ?? []).not.toContain(ownerW.me)

    // 4. Room owner can transfer to another signed-in member and stays mod.
    owner.send({ t: 'room', op: 'transfer', channel: room.id, member: modAW.me })
    const transferred = await modA.next('channels', (m) => m.channels.find((c) => c.id === room.id)?.owner === modAW.me)
    const transferredRoom = transferred.channels.find((c) => c.id === room.id)!
    expect(transferredRoom.owner).toBe(modAW.me)
    expect(transferredRoom.mods).toContain(ownerW.me)
    expect(transferredRoom.mods).not.toContain(modAW.me)

    for (const one of [admin, owner, modA, modB, victim, regular]) one.socket.close()
  } finally {
    await server.stop()
  }
})

test('open hub rename/mood safeguards: mods cannot hijack names, signed-in members can reclaim @handle, global mood only cleared', async () => {
  const data = folder()
  const server = start({ port: 0, data, quiet: true, places: 'places.test', main: 'hub', accountKey: passKey })
  const host = 'hub.places.test'
  try {
    const admin = await person(server.port, 'Admin', { account: await pass('hub-admin', 'Admin', { aud: host }), host })
    const adminW = await admin.next('welcome')
    const mod = await person(server.port, 'Mod', { account: await pass('hub-mod', 'Mod', { aud: host }), host })
    const modW = await mod.next('welcome')
    const user = await person(server.port, 'Nora', { account: await pass('hub-user', 'Nora', { aud: host }), host })
    const userW = await user.next('welcome')

    // Promote Mod to place moderator on the open hub.
    admin.send({ t: 'moderate', op: 'mod', member: modW.me })
    await mod.next('member', (m) => m.member.id === modW.me && Boolean(m.member.mod))

    // 1. Place mod CANNOT rename another member on the shared open hub.
    mod.send({ t: 'rename', member: userW.me, name: 'Hijacked' })
    expect((await mod.next('error')).code).toBe('forbidden')

    // 2. Hub admin CAN rename a member, and the signed-in member CAN reclaim their verified @handle via profile sync.
    admin.send({ t: 'rename', member: userW.me, name: 'TempNick' })
    await user.next('member', (m) => m.member.id === userW.me && m.member.name === 'TempNick')
    // Non-handle self-rename while locked is still blocked.
    user.send({ t: 'rename', name: 'RandomOther' })
    expect((await user.next('error')).code).toBe('forbidden')
    // Reclaiming own verified @handle via profile sync succeeds and clears the `named` lock!
    user.send({ t: 'profile', name: 'Nora' })
    const reclaimed = await user.next('member', (m) => m.member.id === userW.me && m.member.name === 'Nora')
    expect(reclaimed.member.name).toBe('Nora')
    // Once unlocked, user can pick an RP alt again.
    user.send({ t: 'profile', name: 'NoraAlt' })
    await user.next('member', (m) => m.member.id === userW.me && m.member.name === 'NoraAlt')

    // 3. Admin renaming back to user's own handle leaves the member unlocked.
    admin.send({ t: 'rename', member: userW.me, name: 'Nora' })
    await user.next('member', (m) => m.member.id === userW.me && m.member.name === 'Nora')
    user.send({ t: 'rename', name: 'NoraRP' })
    await user.next('member', (m) => m.member.id === userW.me && m.member.name === 'NoraRP')

    // 4. Unsigned guests are refused at the door, and a locked signed-in member still cannot bypass lock with a non-handle name.
    const guest = await person(server.port, 'BadGuest', { host, asGuest: true })
    expect((await guest.next('refused')).reason).toBe('identity')
    guest.socket.close()
    admin.send({ t: 'rename', member: userW.me, name: 'CleanUser' })
    await user.next('member', (m) => m.member.id === userW.me && m.member.name === 'CleanUser')
    user.send({ t: 'rename', name: 'NotMyHandle' })
    expect((await user.next('error')).code).toBe('forbidden')
    user.inbox.length = 0
    user.send({ t: 'profile', name: 'NotMyHandle' })
    const afterProfile = await user.next('member', (m) => m.member.id === userW.me)
    expect(afterProfile.member.name).toBe('CleanUser')
    // Unlock by reclaiming own verified handle before continuing to step 5.
    user.send({ t: 'profile', name: 'Nora' })
    await user.next('member', (m) => m.member.id === userW.me && m.member.name === 'Nora')

    // 5. On the shared hub, admin/mod cannot overwrite another user's global personal status with arbitrary text,
    //    only clear it cleanly.
    user.send({ t: 'set_mood', member: userW.me, mood: 'En jeu' })
    await admin.next('member', (m) => m.member.id === userW.me && m.member.mood === 'En jeu')
    admin.send({ t: 'set_mood', member: userW.me, mood: 'Trolled' })
    expect((await admin.next('error')).code).toBe('forbidden')
    admin.send({ t: 'set_mood', member: userW.me, mood: '' })
    const cleared = await user.next('member', (m) => m.member.id === userW.me && !m.member.mood)
    expect(cleared.member.mood).toBeUndefined()

    expect(adminW.me).toBeTruthy()
    for (const one of [admin, mod, user]) one.socket.close()
  } finally {
    await server.stop()
  }
})
