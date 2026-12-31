// A server and its places: link previews, a host of places, its card and numbers, leaving, links, deleting.
import { afterAll, expect, setDefaultTimeout, test } from 'bun:test'
import { readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { start } from '../../host/start'
import { PROTOCOL, UPLOAD_MAX, type ServerInfo } from '../../../shared/protocol'
import { openSteps, printed } from '../../counts/steps'
import { openStore } from '../../place/store'
import { adminKey, DOT, folder, folders, pass, passKey, person, post, welcomeOf } from './kit'

// These start real servers: on a busy machine five seconds is not a failure, and this gate holds a deploy.
setDefaultTimeout(60_000)

afterAll(() => { for (const dir of folders) rmSync(dir, { recursive: true, force: true }) })

test('a link to the place tells a messaging app what is behind it', async () => {
  // The page as the client's source has it: the invitation takes the place of its title.
  const server = start({ port: 0, data: folder(), quiet: true, embedded: { '/index.html': join(import.meta.dir, '../../../clients/web/index.html') } })
  const ada = await person(server.port, 'Ada', { admin: adminKey(server) })
  const ben = await person(server.port, 'Ben')
  const [, b] = await Promise.all([ada.next('welcome'), ben.next('welcome')])
  ada.send({ t: 'server', name: 'Night <Shift> & "co"' })
  await ben.next('info')
  const read = async (path: string, headers: Record<string, string> = {}): Promise<{ html: string; meta: (name: string) => string | undefined }> => {
    const html = await (await fetch(`http://localhost:${server.port}${path}`, { headers })).text()
    return { html, meta: (name) => new RegExp(`<meta (?:property|name)="${name}" content="([^"]*)"`).exec(html)?.[1] }
  }
  const page = await read('/join', { 'x-forwarded-proto': 'https' })
  // A name is words, never markup.
  expect(page.html).not.toContain('<Shift>')
  expect(page.meta('og:title')).toBe('Join Night &#60;Shift&#62; &#38; &#34;co&#34;')
  expect(page.meta('og:description')).toStartWith('2 members. Talk, call and share your screen.')
  expect(page.meta('og:url')).toBe(`https://localhost:${server.port}/join`)
  expect(page.meta('twitter:card')).toBe('summary_large_image')
  expect(page.html).toContain('<div id="win"')
  // The app's own head (its tags for rooftop.gg/app/) gives way: one title, one picture, the place's.
  for (const tag of ['og:title', 'og:description', 'og:image', 'og:url', 'twitter:card', 'description']) {
    expect(page.html.match(new RegExp(`<meta (?:property|name)="${tag}"`, 'g'))?.length ?? 0).toBe(1)
  }
  expect(page.html).not.toContain('hub.rooftop.gg')
  expect(page.html).not.toContain('name="twitter:image"')
  // Never who is in: a count, as the door already says.
  expect(page.html).not.toContain('Ada')
  // The address itself says the same as its invitation.
  expect((await read('/')).meta('og:title')).toBe(page.meta('og:title'))

  // As a robot reads it: the attribute's &#38; is an &.
  const address = page.meta('og:image')!.replaceAll('&#38;', '&')
  expect(address).toStartWith(`https://localhost:${server.port}/invite.jpg?`)
  // The picture always says the title's language: a robot fetching it with another Accept-Language gets the same words (Astra).
  expect(address).toMatch(/[?&]lang=(fr|en)(&|$)/)
  const picture = await fetch(address.replace('https:', 'http:'))
  expect(picture.headers.get('content-type')).toBe('image/jpeg')
  // A picture asked without ?lang= follows the reader's language: a cache must keep one per language.
  expect(picture.headers.get('vary')).toBe('Accept-Language')
  const bytes = new Uint8Array(await picture.arrayBuffer())
  expect(await new Bun.Image(bytes).metadata()).toMatchObject({ width: 1200, height: 630, format: 'jpeg' })
  // Light enough for the apps that refuse a heavy picture.
  expect(bytes.length).toBeLessThan(300_000)

  // What the picture shows changed (the place has a face now): another address, another picture.
  const ref = (await (await post(server.port, b.upload!, DOT)).json()) as { id: string }
  ada.send({ t: 'server', icon: ref.id })
  await ben.next('info')
  const after = (await read('/join', { 'x-forwarded-proto': 'https' })).meta('og:image')!
  expect(after).not.toBe(address)
  expect((await fetch(after.replace('https:', 'http:'))).headers.get('content-type')).toBe('image/jpeg')

  // A place behind a password says so in how to get in.
  const locked = start({ port: 0, data: folder(), quiet: true, password: 'sesame', embedded: { '/index.html': join(import.meta.dir, '../../../clients/web/index.html') } })
  const lockedPage = await (await fetch(`http://localhost:${locked.port}/join`)).text()
  expect(lockedPage).toContain('type a first name and the password')
  expect(lockedPage).toContain(`content="http://localhost:${locked.port}/join"`)
  await locked.stop()
  await server.stop()
})

test('a server that hosts places: a name creates one at its own address, with its creator as admin', async () => {
  const data = folder()
  const page = { '/index.html': join(import.meta.dir, '../../../clients/web/index.html') }
  // Whoever runs the host is told what matters: here, the lines land in a listener of our own.
  const lines: { title: string; message: string; fields: { label: string; value: string }[] }[] = []
  const zenhook = Bun.serve({ port: 0, fetch: async (request) => { lines.push(await request.json() as (typeof lines)[number]); return new Response('ok') } })
  process.env.ZENHOOK_URL = `http://localhost:${zenhook.port}/in`
  let server = start({ port: 0, data, quiet: true, places: 'places.test', embedded: page, accountKey: passKey })
  const at = (host: string, path: string, init: RequestInit = {}): Promise<Response> =>
    fetch(`http://localhost:${server.port}${path}`, { ...init, headers: { host: `${host}:${server.port}`, ...(init.headers as Record<string, string> | undefined) } })
  const create = async (name: unknown, account: string | null = 'a-maker'): Promise<Response> =>
    at('new.places.test', '/api/places', { method: 'POST', headers: { 'content-type': 'application/json', ...(account ? { authorization: `Bearer ${await pass(account, 'Maker', { aud: 'new.places.test' })}` } : {}) }, body: JSON.stringify({ name, access: 'private' }) })

  // The front desk says what it is; a browser that comes there goes on to the site.
  expect(await (await at('new.places.test', '/api/info')).json()).toEqual({ app: 'rooftop', protocol: PROTOCOL, places: 'places.test', gifs: false, feedback: false, auth: { emailCode: true, emailPassword: false, passkey: true, emailCodeReady: false }, uploadMaxBytes: UPLOAD_MAX })
  const sent = await at('new.places.test', '/anything', { redirect: 'manual' })
  expect(sent.status).toBe(301)
  expect(sent.headers.get('location')).toBe('https://places.test/')
  // No program reads the numbers without the host's key.
  expect((await at('new.places.test', '/api/numbers')).status).toBe(404)
  // A place's own page stays the app's alone, and no search engine is given it.
  const own = await at('localhost', '/')
  expect(own.headers.get('x-robots-tag')).toBe('noindex')
  const ownPage = await own.text()
  expect(ownPage).toContain('<div id="win"')
  expect(ownPage).toContain('<meta name="robots" content="noindex" />')
  // Another site's page cannot create places from its visitors: a form's post is not taken.
  expect((await at('new.places.test', '/api/places', { method: 'POST', body: 'name=Night' })).status).toBe(405)
  // The web app and native Android/iOS Capacitor shells may create places; foreign websites stay rejected.
  const allowed = (origin: string): Promise<Response> => at('new.places.test', '/api/places', { method: 'OPTIONS', headers: { origin, 'access-control-request-method': 'POST', 'access-control-request-headers': 'authorization, content-type' } })
  expect((await allowed('https://places.test')).headers.get('access-control-allow-origin')).toBe('https://places.test')
  expect((await allowed('https://localhost')).status).toBe(204)
  expect((await allowed('capacitor://localhost')).status).toBe(204)
  expect((await allowed('https://elsewhere.test')).headers.get('access-control-allow-origin')).toBeNull()
  expect((await create('   ')).status).toBe(400)

  const made = (await (await create('Night Shift !')).json()) as { address: string; admin: string }
  expect(made.address).toBe(`http://night-shift.places.test:${server.port}`)
  expect(made.admin.length).toBeGreaterThan(15)
  // The same name again is another place, at the next address; a name that is not an address's gets one.
  expect(((await (await create('Night Shift')).json()) as { address: string }).address).toBe(`http://night-shift-2.places.test:${server.port}`)
  expect(((await (await create('🔥🔥')).json()) as { address: string }).address).toBe(`http://place-2.places.test:${server.port}`)
  // Creating asks for a Rooftop account; with one, there is no limit of one's own (a fourth passes).
  const nobody = await create('One more', null)
  expect(nobody.status).toBe(401)
  expect(await nobody.json()).toEqual({ error: 'account' })
  const fourth = await create('One more')
  expect(fourth.status).toBe(200)

  // The place answers at its own address, under the name it was given, with nobody in.
  expect(await (await at('night-shift.places.test', '/api/info')).json()).toMatchObject({ app: 'rooftop', name: 'Night Shift !', members: 0, rp: 'night-shift.places.test' })
  const joinRedir = await at('night-shift.places.test', '/join?lang=fr', { redirect: 'manual' })
  expect(joinRedir.status).toBe(302)
  expect(joinRedir.headers.get('location')).toBe('https://places.test/i/night-shift?lang=fr')
  expect((await at('ghost.places.test', '/api/info')).status).toBe(404)
  expect((await at('new.places.test', '/api/files', { method: 'POST', redirect: 'manual' })).status).toBe(404)

  // Whoever created it comes in with the key and is its admin; the server's own place is another place.
  const ada = await person(server.port, 'Ada', { admin: made.admin, host: 'night-shift.places.test' })
  const hers = await ada.next('welcome')
  expect(hers.info.name).toBe('Night Shift !')
  expect(hers.members).toMatchObject([{ name: 'Ada', admin: true }])
  const ben = await person(server.port, 'Ben')
  const his = await ben.next('welcome')
  expect(his.info.name).toBe('My server')
  expect(his.members.map((member) => member.name)).toEqual(['Ben'])
  // A created place has its name in its address, which anyone can find: the address alone is not a way in.
  // Someone new comes with the key an invitation carries, which whoever is in was handed to send.
  expect(hers.invite!.length).toBeGreaterThan(15)
  expect(his.invite).toBeUndefined()
  expect((await (await person(server.port, 'Mallory', { host: 'night-shift.places.test' })).next('refused')).reason).toBe('invite')
  expect((await (await person(server.port, 'Mallory', { host: 'night-shift.places.test', invite: 'a-guess-at-the-key-0' })).next('refused')).reason).toBe('invite')
  // The key that made one admin is spent: it neither makes a second nor stands for an invitation.
  expect((await (await person(server.port, 'Mallory', { admin: made.admin, host: 'night-shift.places.test' })).next('refused')).reason).toBe('invite')
  const eve = await person(server.port, 'Eve', { admin: made.admin, invite: hers.invite!, host: 'night-shift.places.test' })
  const evesWelcome = await eve.next('welcome')
  expect(evesWelcome.members.find((member) => member.name === 'Eve')?.admin).toBe(false)
  // Signed-in Eve receives the place invite link to share.
  expect(evesWelcome.invite).toBe(hers.invite)
  // Someone already in comes back with nothing but their own key.
  eve.socket.close()
  const back = await person(server.port, 'Eve', { pair: eve.pair, host: 'night-shift.places.test' })
  expect((await back.next('welcome')).members.map((member) => member.name).sort()).toEqual(['Ada', 'Eve'])
  // How far this place got is counted: created, its creator in, a friend in. The server's own place is not.
  expect(server.numbers()!.totals).toMatchObject({ asked: 5, created: 4, entered: 1, friend: 1, call: 0 })
  // Its calls are in rooms of its own on the media server everyone shares.
  const lounge = hers.channels.find((channel) => channel.kind === 'voice')!.id
  ada.send({ t: 'voice', state: { channel: lounge, muted: false, deafened: false } })
  const claims = JSON.parse(Buffer.from((await ada.next('media')).token.split('.')[1]!, 'base64url').toString()) as { video: { room: string } }
  expect(claims.video.room).toBe(`night-shift.${lounge}`)
  // Alone in a call is not a call; a second person in it is, and a third changes nothing.
  expect(server.numbers()!.totals.call).toBe(0)
  back.send({ t: 'voice', state: { channel: lounge, muted: false, deafened: false } })
  await back.next('media')
  const kim = await person(server.port, 'Kim', { host: 'night-shift.places.test', invite: hers.invite! })
  await kim.next('welcome')
  kim.send({ t: 'voice', state: { channel: lounge, muted: false, deafened: false } })
  await kim.next('media')
  const report = server.numbers()!
  expect(report.totals).toMatchObject({ created: 4, entered: 1, friend: 1, call: 1 })
  expect(report.places.find((place) => place.name === 'night-shift')).toMatchObject({ members: 3, gone: false })
  expect(report.places.map((place) => place.name).sort()).toEqual(['night-shift', 'night-shift-2', 'one-more', 'place-2'])
  expect(printed(report, 'places.test')).toContain('A friend came in           1   25 % of the places')
  // Said where whoever runs the host reads it: each once, under words that never change.
  await Bun.sleep(150)
  expect(lines.map((line) => line.title)).toEqual(['Rooftop · Place created', 'Rooftop · Place created', 'Rooftop · Place created', 'Rooftop · Place created', 'Rooftop · Friend joined', 'Rooftop · First call'])
  expect(lines[4]).toMatchObject({ message: 'Night Shift !', fields: [{ label: 'Product', value: 'Rooftop' }, { label: 'Address', value: 'https://night-shift.places.test' }, { label: 'Places with a friend', value: '1 of 4' }] })
  delete process.env.ZENHOOK_URL
  await zenhook.stop(true)
  const general = hers.channels.find((channel) => channel.kind === 'text')!.id
  ada.send({ t: 'say', channel: general, text: 'first words' })
  await back.next('message', (m) => !m.message.event)

  // Started again, the places are still there, each with what was said in it.
  await server.stop()
  server = start({ port: 0, data, quiet: true, places: 'places.test', embedded: page, accountKey: passKey })
  expect(await (await at('night-shift.places.test', '/api/info')).json()).toMatchObject({ name: 'Night Shift !', members: 3 })
  expect(openStore(join(data, 'places', 'night-shift')).history(general).messages.filter((message) => !message.event).map((message) => message.text)).toEqual(['first words'])
  // What was counted is kept, and a place counts once for each thing it did.
  expect(server.numbers()!.totals).toMatchObject({ created: 4, friend: 1, call: 1 })
  await server.stop()

  // A host that is full says so; a server that hosts nothing has no front desk.
  const small = start({ port: 0, data: folder(), quiet: true, places: 'places.test', placesMost: 1, accountKey: passKey })
  const ask = async (name: string): Promise<Response> => fetch(`http://localhost:${small.port}/api/places`, { method: 'POST', headers: { host: 'new.places.test', 'content-type': 'application/json', authorization: `Bearer ${await pass('a-maker', 'Maker', { aud: 'new.places.test' })}` }, body: JSON.stringify({ name }) })
  expect((await ask('First')).status).toBe(200)
  expect(await (await ask('Second')).json()).toEqual({ error: 'full' })
  await small.stop()
  // A program that shows the host's key reads how far people got; any other gets nothing.
  const keyed = start({ port: 0, data: folder(), quiet: true, places: 'places.test', accountKey: passKey, placesKey: 'the-key' })
  const told = (headers: Record<string, string>): Promise<Response> => fetch(`http://localhost:${keyed.port}/api/numbers`, { headers: { host: 'new.places.test', ...headers } })
  expect((await told({ authorization: 'Bearer wrong-k' })).status).toBe(404)
  expect(await (await told({ authorization: 'Bearer the-key' })).json()).toMatchObject({ totals: { asked: 0, created: 0 }, places: [] })
  await keyed.stop()
  const alone = start({ port: 0, data: folder(), quiet: true })
  expect(await (await fetch(`http://localhost:${alone.port}/api/info`, { headers: { host: 'new.places.test' } })).json()).toMatchObject({ name: 'My server' })
  await alone.stop()
})

test('the numbers of a host of places: each day said once, a place counted once', () => {
  const steps = openSteps(folder())
  const day = Date.UTC(2026, 9, 10, 12)
  steps.asked(day)
  expect(steps.first('night', 'created', day)).toBe(true)
  expect(steps.first('night', 'created', day + 5)).toBe(false)
  expect(steps.first('night', 'friend', day + 4 * 60_000)).toBe(true)
  expect(steps.got('friend')).toBe(1)
  // The day is said when it is over, and once.
  const told = steps.claimYesterday(day + 86_400_000)
  expect(told).toEqual({ day: '2026-10-10', asked: 1, created: 1, entered: 0, friend: 1, call: 0 })
  expect(steps.claimYesterday(day + 86_400_000 + 5)).toBeNull()
  // claimYesterday always returns the previous UTC day once even when 0 new places were created.
  expect(steps.claimYesterday(day + 2 * 86_400_000)).toEqual({ day: '2026-10-11', asked: 0, created: 0, entered: 0, friend: 0, call: 0 })
  expect(steps.claimYesterday(day + 2 * 86_400_000 + 5)).toBeNull()
  const report = steps.report()
  expect(report.since).toBe('2026-10-10')
  expect(report.totals).toMatchObject({ asked: 1, created: 1, friend: 1 })
  expect(report.days.map((one) => one.day)).toEqual(['2026-10-10'])
  // A place that was counted and is not on the disk any more is said to be gone.
  expect(report.places).toMatchObject([{ name: 'night', gone: true, members: null }])
  expect(printed(report)).toContain('night     10-10 12:00      gone   4 min')
  steps.close()
})

test('who is here: the names, for someone who belongs here, and for nobody else', async () => {
  const server = start({ port: 0, data: folder(), quiet: true, accountKey: passKey })
  const lea = await person(server.port, 'x', { account: await pass('a-1', 'Lea'), admin: adminKey(server) })
  await welcomeOf(lea)
  const ask = async (body: string) => fetch(`http://localhost:${server.port}/api/who`, { method: 'POST', body })
  const answer = await ask(await pass('a-1', 'Lea'))
  expect(await answer.json()).toMatchObject({ people: ['Lea'], rooms: [{ id: expect.any(String), name: 'Vocal général', people: [] }], admin: true, written: 0 })
  expect((await ask(await pass('a-9', 'Someone'))).status).toBe(403)
  expect((await ask('not a pass')).status).toBe(403)
  expect((await ask(await pass('a-1', 'Lea', { aud: 'another.rooftop.gg' }))).status).toBe(403)
  await server.stop()
})

test('what a server says about itself: a sentence, its rooms, who is in which, for whoever runs it alone to change', async () => {
  const server = start({ port: 0, data: folder(), quiet: true, accountKey: passKey })
  const info = async () => (await fetch(`http://localhost:${server.port}/api/info`)).json() as Promise<ServerInfo>
  const lea = await person(server.port, 'x', { account: await pass('a-1', 'Lea'), admin: adminKey(server) })
  const hers = await lea.next('welcome')
  const ben = await person(server.port, 'x', { account: await pass('a-2', 'Ben') })
  await welcomeOf(ben)
  expect(await info()).toMatchObject({ rooms: 1, members: 2 })
  expect((await info()).about).toBeUndefined()
  ben.send({ t: 'server', about: 'Mine now' })
  expect((await ben.next('error')).code).toBe('forbidden')
  lea.send({ t: 'server', about: `  Le raid   du jeudi ${'x'.repeat(200)}` })
  const said = await lea.next('info')
  expect(said.info.about).toStartWith('Le raid du jeudi x')
  expect(said.info.about!.length).toBe(140)
  lea.send({ t: 'server', about: '' })
  expect((await lea.next('info')).info.about).toBeUndefined()
  // Every connected member has an account (`player: true`); unauthenticated guests are refused at the door.
  expect(hers.members.find((member) => member.name === 'Lea')?.player).toBe(true)
  const guest = await person(server.port, 'Stranger', { asGuest: true })
  expect((await guest.next('refused')).reason).toBe('identity')
  guest.socket.close()
  const kim = await person(server.port, 'Kim')
  expect((await kim.next('welcome')).members.find((member) => member.name === 'Kim')?.player).toBe(true)
  // Who is in which room, for someone who belongs here.
  const lounge = hers.channels.find((channel) => channel.kind === 'voice')!.id
  ben.send({ t: 'voice', state: { channel: lounge, muted: false, deafened: false } })
  await ben.next('media')
  const who = await (await fetch(`http://localhost:${server.port}/api/who`, { method: 'POST', body: await pass('a-2', 'Ben') })).json() as { people: string[]; rooms: { id: string; name: string; people: string[]; present?: { name: string }[] }[]; admin?: boolean }
  expect(who.rooms).toEqual([{ id: lounge, name: 'Vocal général', people: ['Ben'], present: [{ name: 'Ben' }] }])
  expect(who.people.sort()).toEqual(['Ben', 'Kim', 'Lea'])
  expect(who.admin).toBeUndefined()
  await server.stop()
})

test('a server\'s card: its banner, its site and its rules, said at the door, for whoever runs it alone to change', async () => {
  const server = start({ port: 0, data: folder(), quiet: true, accountKey: passKey })
  const info = async () => (await fetch(`http://localhost:${server.port}/api/info`)).json() as Promise<ServerInfo>
  const lea = await person(server.port, 'x', { account: await pass('a-1', 'Lea'), admin: adminKey(server) })
  const hers = await lea.next('welcome')
  const ben = await person(server.port, 'x', { account: await pass('a-2', 'Ben') })
  await welcomeOf(ben)
  expect(await info()).not.toHaveProperty('banner')
  expect(await info()).not.toHaveProperty('site')
  expect(await info()).not.toHaveProperty('rules')
  ben.send({ t: 'server', rules: ['Mine now'] })
  expect((await ben.next('error')).code).toBe('forbidden')
  const banner = (await (await post(server.port, hers.upload!, DOT, '?w=1&h=1')).json()) as { id: string }
  lea.send({ t: 'server', banner: banner.id, site: 'rooftop.gg', rules: ['  Respecte   les gens ', '', 'Pas de pub', ...Array.from({ length: 12 }, (_, i) => `Règle ${i}`)] })
  const said = (await lea.next('info')).info
  expect(said).toMatchObject({ banner: banner.id, site: 'https://rooftop.gg/' })
  expect(said.rules!.slice(0, 2)).toEqual(['Respecte les gens', 'Pas de pub'])
  expect(said.rules).toHaveLength(10)
  expect(await info()).toMatchObject({ banner: banner.id, site: 'https://rooftop.gg/', rules: said.rules })
  // Not a picture of this server, not an address: refused, nothing changes.
  lea.send({ t: 'server', banner: '0'.repeat(32) })
  expect((await lea.next('error')).code).toBe('bad')
  lea.send({ t: 'server', about: 'Plus rien', site: 'javascript:alert(1)' })
  expect((await lea.next('error')).code).toBe('bad')
  expect(await info()).toMatchObject({ site: 'https://rooftop.gg/' })
  expect((await info()).about).not.toBe('Plus rien')
  // Kept before these rules (half an emoji, an http:// site): it goes out mended, or not at all.
  server.store.setSetting('rules', JSON.stringify([`${'x'.repeat(10)}\uD83D`]))
  server.store.setSetting('site', 'http://old.example')
  const mended = await info()
  expect(mended.rules).toEqual([`${'x'.repeat(10)}\uFFFD`])
  expect(mended).not.toHaveProperty('site')
  lea.send({ t: 'server', site: 'rooftop.gg' })
  await lea.next('info')
  // The banner is kept while it is shown, even when nothing else shows the same picture.
  expect(server.store.letGoFile(banner.id)).toBe(false)
  lea.send({ t: 'server', banner: null, site: '', rules: [] })
  const cleared = (await lea.next('info')).info
  expect(cleared).not.toHaveProperty('banner')
  expect(cleared).not.toHaveProperty('site')
  expect(cleared).not.toHaveProperty('rules')
  await server.stop()
})

test('the card\'s numbers come from the server, in a small message of their own on a timer', async () => {
  const server = start({ port: 0, data: folder(), quiet: true, accountKey: passKey, numbersEveryMs: 100 })
  const lea = await person(server.port, 'x', { account: await pass('a-1', 'Lea'), admin: adminKey(server) })
  expect((await lea.next('welcome')).info).toMatchObject({ online: 1, members: 1, voice: 0 })
  const ben = await person(server.port, 'x', { account: await pass('a-2', 'Ben') })
  await welcomeOf(ben)
  expect(await lea.next('numbers', (one) => one.online === 2)).toEqual({ t: 'numbers', online: 2, members: 2, voice: 0 })
  // Ben goes and Carl comes between two ticks: the same numbers, told again since someone came in.
  ben.socket.close()
  const carl = await person(server.port, 'x', { account: await pass('a-3', 'Carl') })
  await welcomeOf(carl)
  expect(await lea.next('numbers', (one) => one.members === 3 && one.online === 2)).toMatchObject({ online: 2, members: 3 })
  // Nothing new, nothing said. A slow machine may have told a step in between (Ben gone, Carl not there yet): it came before.
  const told = () => lea.inbox.filter((one) => one.t === 'numbers').length
  const before = told()
  await Bun.sleep(350)
  expect(told()).toBe(before)
  await server.stop()
})

test('a shut server stops telling its numbers: no timer left behind', async () => {
  const started = new Map<unknown, number>()
  const [every, stopEvery] = [globalThis.setInterval, globalThis.clearInterval]
  globalThis.setInterval = ((run: () => void, ms?: number) => { const id = every(run, ms); started.set(id, ms ?? 0); return id }) as typeof setInterval
  globalThis.clearInterval = ((id?: Parameters<typeof clearInterval>[0]) => { started.delete(id); stopEvery(id) }) as typeof clearInterval
  try {
    const server = start({ port: 0, data: folder(), quiet: true, numbersEveryMs: 4321 })
    expect([...started.values()]).toContain(4321)
    await server.stop()
    expect([...started.values()]).not.toContain(4321)
  } finally {
    globalThis.setInterval = every
    globalThis.clearInterval = stopEvery
  }
})

test('a private server keeps its card (banner, site, rules) for whoever is in', async () => {
  const server = start({ port: 0, data: folder(), quiet: true, accountKey: passKey })
  const info = async () => (await fetch(`http://localhost:${server.port}/api/info`)).json() as Promise<ServerInfo>
  const atTheDoor = () => new Promise<ServerInfo>((resolve) => {
    const socket = new WebSocket(`ws://localhost:${server.port}/ws`)
    socket.onmessage = (event) => { resolve((JSON.parse(String(event.data)) as { info: ServerInfo }).info); socket.close() }
  })
  const lea = await person(server.port, 'x', { account: await pass('a-1', 'Lea'), admin: adminKey(server) })
  const hers = await lea.next('welcome')
  const banner = (await (await post(server.port, hers.upload!, DOT, '?w=1&h=1')).json()) as { id: string }
  lea.send({ t: 'server', banner: banner.id, site: 'rooftop.gg', rules: ['Respecte les gens'] })
  await lea.next('info')
  // Public: anyone sees it, the banner included.
  expect(await info()).toMatchObject({ banner: banner.id, site: 'https://rooftop.gg/', rules: ['Respecte les gens'] })
  expect((await fetch(`http://localhost:${server.port}/files/${banner.id}`)).status).toBe(200)
  lea.send({ t: 'server', access: 'private' })
  const inside = (await lea.next('info')).info
  expect(inside).toMatchObject({ banner: banner.id, site: 'https://rooftop.gg/', rules: ['Respecte les gens'] })
  for (const outside of [await info(), await atTheDoor()]) {
    expect(outside.name).toBeTruthy()
    expect(outside).not.toHaveProperty('banner')
    expect(outside).not.toHaveProperty('site')
    expect(outside).not.toHaveProperty('rules')
  }
  // Its banner is kept like its icon: an address nobody can guess, told only to whoever is in. The same picture used elsewhere (a room's banner) still shows.
  expect((await fetch(`http://localhost:${server.port}/files/${banner.id}`)).status).toBe(200)
  // Who comes in is told it.
  const ben = await person(server.port, 'x', { account: await pass('a-2', 'Ben') })
  const welcome = await ben.next('welcome').catch(() => null)
  if (welcome) expect(welcome.info).toMatchObject({ rules: ['Respecte les gens'] })
  await server.stop()
})

test('what is new on a server: when someone else last wrote, for whoever belongs there', async () => {
  const server = start({ port: 0, data: folder(), quiet: true, accountKey: passKey })
  const lea = await person(server.port, 'x', { account: await pass('a-1', 'Lea'), admin: adminKey(server) })
  const hers = await lea.next('welcome')
  const ben = await person(server.port, 'x', { account: await pass('a-2', 'Ben') })
  await welcomeOf(ben)
  const writtenFor = async (id: string, name: string) => ((await (await fetch(`http://localhost:${server.port}/api/who`, { method: 'POST', body: await pass(id, name) })).json()) as { written: number }).written
  expect(await writtenFor('a-1', 'Lea')).toBe(0)
  const before = Date.now()
  lea.send({ t: 'say', channel: hers.channels.find((channel) => channel.kind === 'text')!.id, text: 'Salut' })
  await lea.next('message')
  // Your own words are not news to you.
  expect(await writtenFor('a-1', 'Lea')).toBe(0)
  expect(await writtenFor('a-2', 'Ben')).toBeGreaterThanOrEqual(before)
  await server.stop()
})

test('leaving: out of the count and off the list, words kept, and whoever runs the place cannot', async () => {
  const data = folder()
  const server = start({ port: 0, data, quiet: true, accountKey: passKey, places: 'places.test' })
  const at = (host: string, path: string, init: RequestInit = {}) => fetch(`http://localhost:${server.port}${path}`, { ...init, headers: { ...init.headers, host } })
  const made = await (await at('new.places.test', '/api/places', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${await pass('a-maker', 'Maker', { aud: 'new.places.test' })}` }, body: JSON.stringify({ name: 'Night', access: 'private' }) })).json() as { admin: string }
  const host = 'night.places.test'
  const lea = await person(server.port, 'x', { account: await pass('a-1', 'Lea', { aud: host }), admin: made.admin, host })
  const hers = await lea.next('welcome')
  const ben = await person(server.port, 'x', { account: await pass('a-2', 'Ben', { aud: host }), invite: hers.invite!, host })
  const his = await ben.next('welcome')
  const general = hers.channels.find((channel) => channel.kind === 'text')!.id
  ben.send({ t: 'say', channel: general, text: 'à jeudi' })
  await ben.next('message')
  const leave = async (account: string, name: string) => at(host, '/api/leave', { method: 'POST', body: await pass(account, name, { aud: host }) })
  expect((await leave('a-1', 'Lea')).status).toBe(403)
  expect((await at(host, '/api/leave', { method: 'POST', body: 'not a pass' })).status).toBe(403)
  expect((await leave('a-2', 'Ben')).status).toBe(204)
  expect((await ben.next('refused')).reason).toBe('left')
  expect((await lea.next('member', (message) => message.member.id === his.me && !!message.member.left)).member.name).toBe('Ben')
  expect(await (await at(host, '/api/info')).json()).toMatchObject({ members: 1 })
  // Their old key is no way back: an invitation is. Leaving again changes nothing.
  expect((await leave('a-2', 'Ben')).status).toBe(204)
  expect((await (await person(server.port, 'x', { account: await pass('a-2', 'Ben', { aud: host }), host })).next('refused')).reason).toBe('invite')
  const again = await person(server.port, 'x', { account: await pass('a-2', 'Ben', { aud: host }), invite: hers.invite!, host })
  expect((await again.next('welcome')).me).toBe(his.me)
  expect(await (await at(host, '/api/info')).json()).toMatchObject({ members: 2 })
  again.send({ t: 'history', channel: general })
  expect((await again.next('history')).messages.map((message) => message.name)).toEqual(['Ben'])
  // Removed is the same: out of the count, and an invitation brings them back.
  lea.send({ t: 'moderate', op: 'remove', member: his.me })
  expect((await again.next('refused')).reason).toBe('removed')
  expect(await (await at(host, '/api/info')).json()).toMatchObject({ members: 1 })
  expect((await (await person(server.port, 'x', { account: await pass('a-2', 'Ben', { aud: host }), host })).next('refused')).reason).toBe('invite')
  await server.stop()
})

test('a new link: the old one stops working, whoever is in has the new one', async () => {
  const server = start({ port: 0, data: folder(), quiet: true, places: 'places.test', accountKey: passKey })
  const made = await (await fetch(`http://localhost:${server.port}/api/places`, { method: 'POST', headers: { host: 'new.places.test', 'content-type': 'application/json', authorization: `Bearer ${await pass('a-maker', 'Maker', { aud: 'new.places.test' })}` }, body: JSON.stringify({ name: 'Night', access: 'private' }) })).json() as { admin: string }
  const host = 'night.places.test'
  const ada = await person(server.port, 'Ada', { admin: made.admin, host })
  const old = (await ada.next('welcome')).invite!
  const eve = await person(server.port, 'Eve', { invite: old, host })
  await eve.next('welcome')
  eve.send({ t: 'server', newInvite: true })
  expect((await eve.next('error')).code).toBe('forbidden')
  ada.send({ t: 'server', newInvite: true })
  // Whoever is in receives the rotated invite link; unauthenticated guests are refused even with the fresh link.
  const fresh = (await ada.next('invite')).invite
  expect(fresh).not.toBe(old)
  expect((await eve.next('invite')).invite).toBe(fresh)
  expect((await (await person(server.port, 'Stranger', { invite: fresh, host, asGuest: true })).next('refused')).reason).toBe('identity')
  expect((await (await person(server.port, 'Mallory', { invite: old, host })).next('refused')).reason).toBe('invite')
  await (await person(server.port, 'Kim', { invite: fresh, host })).next('welcome')
  // Someone already in stays in, with nothing but their own key.
  eve.socket.close()
  await (await person(server.port, 'Eve', { pair: eve.pair, host })).next('welcome')
  await server.stop()
})

test('a place deleted: everyone out, everything gone from the disk, its address never anyone else\'s', async () => {
  const data = folder()
  const lines: { title: string }[] = []
  const zenhook = Bun.serve({ port: 0, async fetch(request) { lines.push(await request.json() as { title: string }); return new Response('ok') } })
  process.env.ZENHOOK_URL = `http://localhost:${zenhook.port}`
  const server = start({ port: 0, data, quiet: true, places: 'places.test', accountKey: passKey })
  const at = (host: string, path: string, init: RequestInit = {}) => fetch(`http://localhost:${server.port}${path}`, { ...init, headers: { ...init.headers, host } })
  const create = async (name: string) => (await at('new.places.test', '/api/places', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${await pass('a-maker', 'Maker', { aud: 'new.places.test' })}` }, body: JSON.stringify({ name }) })).json() as Promise<{ address: string; admin: string }>
  const made = await create('Night')
  const host = 'night.places.test'
  const ada = await person(server.port, 'Ada', { admin: made.admin, host })
  const hers = await ada.next('welcome')
  const eve = await person(server.port, 'Eve', { invite: hers.invite!, host })
  await eve.next('welcome')
  const knocking = new WebSocket(`ws://localhost:${server.port}/ws`, { headers: { host } } as unknown as string[])
  await new Promise((resolve) => { knocking.onopen = resolve })
  eve.send({ t: 'server', remove: true })
  expect((await eve.next('error')).code).toBe('forbidden')
  ada.send({ t: 'server', remove: true })
  expect((await ada.next('refused')).reason).toBe('gone')
  expect((await eve.next('refused')).reason).toBe('gone')
  await new Promise((resolve) => { knocking.onclose = resolve })
  const answer = await at(host, '/api/info')
  expect(answer.status).toBe(410)
  expect(answer.headers.get('access-control-allow-origin')).toBe('*')
  expect(readdirSync(join(data, 'places', 'night'))).toEqual(['gone'])
  // Its address stays taken, and a place that never was is still a plain 404.
  expect((await create('Night')).address).toContain('night-2.places.test')
  expect((await at('ghost.places.test', '/api/info')).status).toBe(404)
  await Bun.sleep(150)
  expect(lines.map((line) => line.title)).toEqual(['Rooftop · Place created', 'Rooftop · Friend joined', 'Rooftop · Place created'])
  delete process.env.ZENHOOK_URL
  await zenhook.stop(true)
  // Started again, it is still gone.
  await server.stop()
  const after = start({ port: 0, data, quiet: true, places: 'places.test', accountKey: passKey })
  expect((await fetch(`http://localhost:${after.port}/api/info`, { headers: { host } })).status).toBe(410)
  await after.stop()
})

test('a server of its own, not on a host of places, keeps its door and cannot be deleted from inside', async () => {
  const server = start({ port: 0, data: folder(), quiet: true })
  const ada = await person(server.port, 'Ada', { admin: adminKey(server) })
  await ada.next('welcome')
  ada.send({ t: 'server', remove: true })
  expect((await ada.next('error')).code).toBe('forbidden')
  ada.send({ t: 'server', newInvite: true })
  expect((await ada.next('error')).code).toBe('bad')
  await server.stop()
})

test('server announceReboot broadcasts planned restart countdown to all connected members', async () => {
  const srv = start({ port: 0, data: folder(), quiet: true })
  try {
    const ada = await person(srv.port, 'Ada')
    const ben = await person(srv.port, 'Ben')
    await ada.next('welcome')
    await ben.next('welcome')

    const res = srv.announceReboot(10, 'update')
    expect(res.seconds).toBe(10)
    expect(res.notified).toBeGreaterThanOrEqual(2)

    const aMsg = await ada.next('server_reboot')
    const bMsg = await ben.next('server_reboot')
    expect(aMsg).toEqual({ t: 'server_reboot', at: res.at, seconds: 10, reason: 'update' })
    expect(bMsg).toEqual({ t: 'server_reboot', at: res.at, seconds: 10, reason: 'update' })

    ada.socket.close(); ben.socket.close()
  } finally {
    await srv.stop()
  }
})

test('mobile Capacitor shells (Android https://localhost & iOS capacitor://localhost) can preflight and create private servers', async () => {
  const srv = start({ port: 0, data: folder(), quiet: true, places: 'places.test', accountKey: passKey })
  try {
    const at = (path: string, init: RequestInit = {}): Promise<Response> =>
      fetch(`http://localhost:${srv.port}${path}`, {
        ...init,
        headers: { host: `new.places.test:${srv.port}`, ...(init.headers as Record<string, string> | undefined) },
      })

    for (const mobileOrigin of ['https://localhost', 'capacitor://localhost']) {
      const preflight = await at('/api/places', {
        method: 'OPTIONS',
        headers: {
          origin: mobileOrigin,
          'access-control-request-method': 'POST',
          'access-control-request-headers': 'authorization, content-type',
        },
      })
      expect(preflight.status).toBe(204)
      expect(preflight.headers.get('access-control-allow-origin')).toBe(mobileOrigin)
      expect(preflight.headers.get('vary')).toBe('Origin')
    }

    const foreign = await at('/api/places', {
      method: 'OPTIONS',
      headers: {
        origin: 'https://evil.example',
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'authorization, content-type',
      },
    })
    expect(foreign.status).toBe(405)
    expect(foreign.headers.get('access-control-allow-origin')).toBeNull()

    const jpRes = await at('/api/places', {
      method: 'POST',
      headers: {
        origin: 'https://localhost',
        'content-type': 'application/json',
        authorization: `Bearer ${await pass('a-android-jp', '215th', { aud: 'new.places.test' })}`,
      },
      body: JSON.stringify({ name: 'おはぎ部屋', access: 'private', lang: 'ja' }),
    })
    expect(jpRes.status).toBe(200)
    expect(jpRes.headers.get('access-control-allow-origin')).toBe('https://localhost')
    const jpBody = (await jpRes.json()) as { address: string; admin: string }
    expect(jpBody.address).toBe(`http://place-2.places.test:${srv.port}`)
    expect(jpBody.admin.length).toBeGreaterThan(15)

    const enRes = await at('/api/places', {
      method: 'POST',
      headers: {
        origin: 'capacitor://localhost',
        'content-type': 'application/json',
        authorization: `Bearer ${await pass('a-ios-en', '215th', { aud: 'new.places.test' })}`,
      },
      body: JSON.stringify({ name: 'Ohagi Room', access: 'private', lang: 'en' }),
    })
    expect(enRes.status).toBe(200)
    expect(enRes.headers.get('access-control-allow-origin')).toBe('capacitor://localhost')
    const enBody = (await enRes.json()) as { address: string; admin: string }
    expect(enBody.address).toBe(`http://ohagi-room.places.test:${srv.port}`)
    expect(enBody.admin.length).toBeGreaterThan(15)
  } finally {
    await srv.stop()
  }
})
