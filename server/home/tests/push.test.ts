// Phones: when they are told, in which words, rooms cut or muted, webhooks, bursts, and when they stay quiet.
import type { Media } from '../../calls/media'
import { afterAll, expect, setDefaultTimeout, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { start } from '../../host/start'
import type { Push, PushWords } from '../../services/push'
import type { HomeServer } from '../../../shared/home'
import type { Message } from '../../../shared/protocol'
import {
  accountKey, accountNamed, device, folder, folders, friends, FRONT, hosting, nap, pass, placeSocket, three,
} from './kit'

// These start real servers: on a busy machine five seconds is not a failure, and this gate holds a deploy.
setDefaultTimeout(60_000)

afterAll(() => { for (const dir of folders) rmSync(dir, { recursive: true, force: true }) })

test('a phone is told only when nobody is looking, sealed by the server, in its language', async () => {
  const told: ({ token: string } & PushWords)[] = []
  let answer: 'sent' | 'gone' = 'sent'
  const push = { send: async (device: { token: string }, words: PushWords) => { told.push({ token: device.token, ...words }); return { result: answer } } }
  const server = start({ port: 0, data: folder(), quiet: true, places: 'places.test', accountKey, push, presenceGraceMs: 0 })
  const [ada, mat] = await friends(server.port)
  const key = Buffer.alloc(32, 7).toString('base64')
  mat.send({ t: 'device', token: 'mat-phone', platform: 'android', key, lang: 'fr', text: true, sandbox: false })
  mat.send({ t: 'device', token: 'bad', platform: 'android', key: 'too short', lang: 'fr', text: true, sandbox: false })
  await nap()

  ada.send({ t: 'say', to: 'mat-id', text: 'tu lis ?' })
  await mat.next('note')
  await nap()
  expect(told.length).toBe(0)

  mat.send({ t: 'looking', on: false })
  await nap()
  ada.send({ t: 'say', to: 'mat-id', text: 'et là ?' })
  await mat.next('note', (message) => message.note.text === 'et là ?')
  await nap()
  expect(told).toEqual([{ token: 'mat-phone', key: 'dm:ada-id', title: 'Ada', body: 'et là ?', kind: 'dm', badge: 2, senderId: 'ada-id', senderName: 'Ada' }])

  // Words kept to the phone's owner: who, and never what.
  mat.send({ t: 'device', token: 'mat-phone', platform: 'android', key, lang: 'en', text: false, sandbox: false })
  await nap()
  ada.send({ t: 'say', to: 'mat-id', text: 'un secret' })
  await nap()
  expect(told.at(-1)).toEqual({ token: 'mat-phone', key: 'dm:ada-id', title: 'Ada', body: 'sent you a message', kind: 'dm', badge: 3, senderId: 'ada-id', senderName: 'Ada' })

  // Connected nowhere: a request reaches the phone too.
  mat.close()
  await nap()
  const cleo = await device(server.port, 'cleo-id', 'Cleo')
  await cleo.next('welcome')
  cleo.send({ t: 'add', name: 'mat' })
  await nap()
  expect(told.at(-1)).toEqual({ token: 'mat-phone', key: 'ask:cleo-id', title: 'Cleo', body: 'wants to be your friend', kind: 'ask', badge: 4 })

  // The app left that phone: forgotten.
  answer = 'gone'
  ada.send({ t: 'say', to: 'mat-id', text: 'encore' })
  await nap()
  const count = told.length
  answer = 'sent'
  ada.send({ t: 'say', to: 'mat-id', text: 'et encore' })
  await nap()
  expect(told.length).toBe(count)
  await server.stop()
})

test('someone who left a phone behind is no longer told on it', async () => {
  const told: string[] = []
  const push = { send: async (device: { token: string }) => { told.push(device.token); return { result: 'sent' as const } } }
  const server = start({ port: 0, data: folder(), quiet: true, places: 'places.test', accountKey, push, presenceGraceMs: 0 })
  const [ada, mat] = await friends(server.port)
  mat.send({ t: 'device', token: 'old-phone', platform: 'ios', key: Buffer.alloc(32, 1).toString('base64'), lang: 'fr', text: true, sandbox: true })
  mat.send({ t: 'looking', on: false })
  await nap()
  mat.send({ t: 'undevice', token: 'old-phone' })
  await nap()
  ada.send({ t: 'say', to: 'mat-id', text: 'personne' })
  await nap()
  expect(told).toEqual([])
  await server.stop()
})

test('desktop looking never silences mobile push, push_test reports live verdict, and room messages push unless muted/mentions', async () => {
  const told: ({ token: string } & PushWords)[] = []
  const push = { send: async (d: { token: string }, w: PushWords) => { told.push({ token: d.token, ...w }); return { result: 'sent' as const } } }
  const server = start({ port: 0, data: folder(), quiet: true, places: 'places.test', accountKey, push, presenceGraceMs: 0 })
  const [ada, mat] = await friends(server.port)

  // Mat connects a desktop socket (looking: true by default!) and registers an iPhone push token.
  const matDesk = new WebSocket(`ws://localhost:${server.port}/api/home`, { headers: { host: FRONT } } as unknown as string[])
  const deskInbox: HomeServer[] = []
  matDesk.onmessage = (ev) => deskInbox.push(JSON.parse(String(ev.data)) as HomeServer)
  await new Promise((r) => { matDesk.onopen = r })
  matDesk.send(JSON.stringify({ t: 'hello', pass: await pass('mat-id', 'Mat'), device: { kind: 'desktop', os: 'Linux' } }))
  await nap(80)
  mat.send({ t: 'device', token: 'mat-iphone', platform: 'ios', key: Buffer.alloc(32, 3).toString('base64'), lang: 'fr', text: true, sandbox: false })
  mat.send({ t: 'looking', on: false })
  matDesk.send(JSON.stringify({ t: 'looking', on: true }))
  await nap(80)

  // DM arrives while Mat's desktop is actively looking -> iPhone STILL gets the push!
  ada.send({ t: 'say', to: 'mat-id', text: 'sur ton tel ?' })
  await nap(80)
  expect(told.at(-1)).toEqual({ token: 'mat-iphone', key: 'dm:ada-id', title: 'Ada', body: 'sur ton tel ?', kind: 'dm', badge: 1, senderId: 'ada-id', senderName: 'Ada' })

  // Manual push_test reports sent: 1 and count: 1.
  matDesk.send(JSON.stringify({ t: 'push_test' }))
  await nap(80)
  const tested = deskInbox.find((m) => m.t === 'push_tested')
  expect(tested).toMatchObject({ t: 'push_tested', sent: 1, failed: 0, gone: 0, count: 1 })

  matDesk.close()
  await server.stop()
})

test('a room cut for a while comes back by itself to what it was (C31)', async () => {
  const data = folder()
  const server = hosting(data)
  const ada1 = await device(server.port, 'ada-id', 'Ada')
  await ada1.next('welcome')
  const ada2 = await device(server.port, 'ada-id', 'Ada')
  await ada2.next('welcome')
  ada1.send({ t: 'roompref', room: 'room-1', notify: 'mentions' })
  await ada2.next('roompref')
  // Cut for 400 ms: muted now, back to « @mentions » after.
  const until = Date.now() + 400
  ada1.send({ t: 'roompref', room: 'room-1', notify: 'muted', until })
  expect(await ada2.next('roompref')).toEqual({ t: 'roompref', pref: { room: 'room-1', pinned: false, notify: 'muted', until, back: 'mentions' } })
  // A second cut keeps what it goes back to.
  ada1.send({ t: 'roompref', room: 'room-1', notify: 'muted', until: until + 100 })
  expect((await ada2.next('roompref')).pref).toEqual({ room: 'room-1', pinned: false, notify: 'muted', until: until + 100, back: 'mentions' })
  ada1.send({ t: 'roompref', room: 'room-1', notify: 'muted', until })
  await ada2.next('roompref')
  // Toggling favorite (`pinned` only, without `notify`/`until`) preserves an active snooze and syncs live across devices.
  ada1.send({ t: 'roompref', room: 'room-1', pinned: true })
  expect((await ada2.next('roompref')).pref).toEqual({ room: 'room-1', pinned: true, notify: 'muted', until, back: 'mentions', followed: true })
  // A time past, or too far, is no time: muted for good.
  ada1.send({ t: 'roompref', room: 'room-2', notify: 'muted', until: Date.now() + 8 * 24 * 3600_000 })
  expect((await ada2.next('roompref')).pref).toEqual({ room: 'room-2', pinned: false, notify: 'muted' })
  const ada3 = await device(server.port, 'ada-id', 'Ada')
  expect((await ada3.next('welcome')).roomPrefs).toContainEqual({ room: 'room-1', pinned: true, notify: 'muted', until, back: 'mentions', followed: true })
  await nap(500)
  ada3.close()
  const ada4 = await device(server.port, 'ada-id', 'Ada')
  expect((await ada4.next('welcome')).roomPrefs).toContainEqual({ room: 'room-1', pinned: true, notify: 'mentions', followed: true })
  // Chosen for good, the time goes (while keeping pinned=true).
  ada1.send({ t: 'roompref', room: 'room-1', notify: 'muted', until: Date.now() + 60_000 })
  await ada2.next('roompref')
  ada1.send({ t: 'roompref', room: 'room-1', notify: 'all' })
  expect((await ada2.next('roompref')).pref).toEqual({ room: 'room-1', pinned: true, notify: 'all', followed: true })
  ada1.close(); ada2.close(); ada4.close()
  await server.stop()
})

test('« Muet » cuts @mentions and replies on the phone too; a cut for a while, until it ends (C32)', async () => {
  const HUB = 'hub.places.test'
  const told: { token: string; title: string; body: string }[] = []
  const push = { send: async (device: { token: string }, words: { title: string; body: string }) => { told.push({ token: device.token, title: words.title, body: words.body }); return { result: 'sent' as const } } }
  const data = folder()
  const server = start({ port: 0, data, quiet: true, places: 'places.test', main: 'hub', accountKey, accountNamed, push })
  const mat = await device(server.port, 'mat-id', 'Mat')
  await mat.next('welcome')
  mat.send({ t: 'device', token: 'mat-phone', platform: 'android', key: Buffer.alloc(32, 7).toString('base64'), lang: 'fr', text: true, sandbox: false })
  mat.send({ t: 'looking', on: false })
  const adaHub = await placeSocket(server.port, HUB, 'ada-id', 'Ada')
  const matHub = await placeSocket(server.port, HUB, 'mat-id', 'Mat')
  adaHub.send({ t: 'channel', op: 'create', name: 'Squad', kind: 'voice', ephemeral: false })
  adaHub.send({ t: 'channel', op: 'create', name: 'Squad', kind: 'text' })
  type Listed = { id: string; name: string; kind: string }[]
  const made = (await matHub.next('channels', (m) => (m.channels as Listed).some((c) => c.name === 'Squad' && c.kind === 'text'))).channels as Listed
  const squadText = made.find((c) => c.name === 'Squad' && c.kind === 'text')!.id
  // Mat joins/opens Squad first (on shared hubs, @mentions only target members who have already joined the room).
  matHub.send({ t: 'history', channel: squadText })
  await matHub.next('history')
  const tags = () => told.filter((one) => one.token === 'mat-phone' && one.title.includes('#'))
  adaHub.send({ t: 'say', channel: squadText, text: '@Mat tu viens ?' })
  await mat.next('tagged')
  await nap(100)
  expect(tags().length).toBe(1)
  // Muted: nothing, neither the tag nor a reply.
  mat.send({ t: 'roompref', room: squadText, notify: 'muted' })
  await mat.next('roompref')
  adaHub.send({ t: 'say', channel: squadText, text: '@Mat allô ?' })
  const asked = await matHub.next('message', (m) => (m.message as Message).text === '@Mat allô ?')
  adaHub.send({ t: 'say', channel: squadText, text: 'réponds', reply: (asked.message as Message).id })
  await matHub.next('message', (m) => (m.message as Message).text === 'réponds')
  matHub.send({ t: 'say', channel: squadText, text: 'à moi' })
  const mine = await adaHub.next('message', (m) => (m.message as Message).text === 'à moi')
  adaHub.send({ t: 'say', channel: squadText, text: 'ok', reply: (mine.message as Message).id })
  await matHub.next('message', (m) => (m.message as Message).text === 'ok')
  await nap(150)
  expect(tags().length).toBe(1)
  expect(mat.inbox.filter((m) => m.t === 'tagged').length).toBe(0)
  // « @mentions only »: the tag rings again.
  mat.send({ t: 'roompref', room: squadText, notify: 'mentions' })
  await mat.next('roompref')
  adaHub.send({ t: 'say', channel: squadText, text: '@Mat et là ?' })
  await mat.next('tagged')
  await nap(100)
  expect(tags().length).toBe(2)
  // Cut for a while: quiet until it ends, then it rings.
  mat.send({ t: 'roompref', room: squadText, notify: 'muted', until: Date.now() + 400 })
  await mat.next('roompref')
  adaHub.send({ t: 'say', channel: squadText, text: '@Mat chut' })
  await matHub.next('message', (m) => (m.message as Message).text === '@Mat chut')
  await nap(100)
  expect(tags().length).toBe(2)
  await nap(400)
  adaHub.send({ t: 'say', channel: squadText, text: '@Mat réveil' })
  await mat.next('tagged')
  await nap(100)
  expect(tags().length).toBe(3)
  await server.stop()
}, 20_000)

/** Mat follows a « Deploys » room of the hub on « Tous », his phone away; Ada owns it. */
async function deploysRoom(refused: () => boolean = () => false) {
  const HUB = 'hub.places.test'
  const told: { token: string; key: string; body: string; quiet?: true }[] = []
  const push = { send: async (device: { token: string }, words: { key: string; body: string; quiet?: true }) => {
    if (refused()) return { result: 'failed' as const, why: 'apns 503' }
    told.push({ token: device.token, key: words.key, body: words.body, ...(words.quiet ? { quiet: words.quiet } : {}) })
    return { result: 'sent' as const }
  } }
  const server = start({ port: 0, data: folder(), quiet: true, places: 'places.test', main: 'hub', accountKey, accountNamed, push })
  const mat = await device(server.port, 'mat-id', 'Mat')
  await mat.next('welcome')
  mat.send({ t: 'device', token: 'mat-phone', platform: 'android', key: Buffer.alloc(32, 7).toString('base64'), lang: 'fr', text: true, sandbox: false })
  mat.send({ t: 'looking', on: false })
  const adaHub = await placeSocket(server.port, HUB, 'ada-id', 'Ada')
  const matHub = await placeSocket(server.port, HUB, 'mat-id', 'Mat')
  adaHub.send({ t: 'channel', op: 'create', name: 'Deploys', kind: 'voice', ephemeral: false })
  adaHub.send({ t: 'channel', op: 'create', name: 'Deploys', kind: 'text' })
  type Listed = { id: string; name: string; kind: string }[]
  const made = (await matHub.next('channels', (m) => (m.channels as Listed).some((c) => c.name === 'Deploys' && c.kind === 'text'))).channels as Listed
  const text = made.find((c) => c.name === 'Deploys' && c.kind === 'text')!.id
  matHub.send({ t: 'history', channel: text })
  await matHub.next('history')
  mat.send({ t: 'roompref', room: text, notify: 'all' })
  await mat.next('roompref')
  const phone = () => told.filter((one) => one.token === 'mat-phone')
  const say = async (words: string): Promise<Message> => {
    adaHub.send({ t: 'say', channel: text, text: words })
    return (await matHub.next('message', (m) => (m.message as Message).text === words)).message as Message
  }
  const hook = async (): Promise<string> => {
    adaHub.send({ t: 'webhook_create', channel: text, name: 'Deploys' })
    return `http://127.0.0.1:${server.port}${new URL(String((await adaHub.next('webhook_secret')).url)).pathname}`
  }
  const sent = (url: string, method: 'POST' | 'PATCH', body: unknown) => fetch(url, { method, headers: { host: HUB, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  return { server, mat, adaHub, matHub, phone, say, hook, sent, text }
}
const card = (state: 'running' | 'passed' | 'failed') => ({ embeds: [{ title: 'rooftop linux', workflow: { state, steps: [{ name: 'Build', state: state === 'running' ? 'running' : state === 'passed' ? 'done' : 'failed' }] } }] })

test('a webhook card reaches a room set to « Tous » once, quietly in a burst; its edits (passed, failed) never do', async () => {
  const { server, adaHub, matHub, phone, say, hook, sent } = await deploysRoom()
  await say('je lance le build')
  await nap(100)
  expect(phone().length).toBe(1)
  const url = await hook()
  const posted = await sent(`${url}?wait=true`, 'POST', card('running'))
  expect(posted.status).toBe(200)
  const { id } = await posted.json() as { id: number }
  await nap(100)
  // Mat chose « Tous » for this room himself: the card updates his notification, without a sound.
  expect(phone().map((one) => one.quiet ?? false)).toEqual([false, true])
  for (const state of ['passed', 'failed'] as const) expect((await sent(`${url}/messages/${id}`, 'PATCH', card(state))).status).toBe(200)
  await nap(150)
  expect(phone().length).toBe(2)
  // An edit by a person never rings either.
  const mine = await say('il tourne')
  await nap(100)
  const before = phone().length
  adaHub.send({ t: 'edit', message: mine.id, text: 'il tourne encore' })
  // This edit, not one of the webhook's still queued.
  const edited = (await matHub.next('edited', (m) => (m.message as Message).id === mine.id)).message as Message
  expect(edited.text).toBe('il tourne encore')
  await nap(100)
  expect(phone().length).toBe(before)
  await server.stop()
}, 20_000)

test('a webhook that tags you by name still reaches your phone', async () => {
  const { server, mat, phone, hook, sent } = await deploysRoom()
  expect((await sent(await hook(), 'POST', { content: '@Mat ton build a cassé' })).status).toBe(204)
  await mat.next('tagged')
  await nap(100)
  expect(phone().length).toBe(1)
  expect(phone()[0]!.key.startsWith('tag:')).toBe(true)
  await server.stop()
}, 20_000)

test('a webhook never tags everyone, whatever sits before « @tous » (« Info :@tous », « x/@everyone »)', async () => {
  const { server, matHub, phone, hook, sent, text } = await deploysRoom()
  // Mat wrote in the room: on the open hub, a person's « @tous » would reach him now.
  matHub.send({ t: 'say', channel: text, text: 'je suis là' })
  await matHub.next('message', (m) => (m.message as Message).text === 'je suis là')
  const url = await hook()
  for (const content of ['Info :@tous', 'x/@everyone', '"@here"', '@ici']) expect((await sent(url, 'POST', { content })).status).toBe(204)
  await nap(200)
  // No tag: only the room he set to « Tous » buzzes, once for the whole burst.
  expect(phone().filter((one) => one.key.startsWith('tag:')).length).toBe(0)
  expect(phone().length).toBe(1)
  await server.stop()
}, 20_000)

test('a burst in the same room rings once, then updates the same notification quietly', async () => {
  const { server, phone, say } = await deploysRoom()
  await say('un')
  await say('deux')
  await say('trois')
  await nap(100)
  expect(phone().length).toBe(3)
  expect(new Set(phone().map((one) => one.key)).size).toBe(1)
  expect(phone().map((one) => one.quiet ?? false)).toEqual([false, true, true])
  await server.stop()
}, 20_000)

test('a room push refused by the phone service does not hush the next one: it rings', async () => {
  let refuse = true
  const { server, phone, say } = await deploysRoom(() => refuse)
  await say('un')
  await nap(100)
  expect(phone().length).toBe(0)
  refuse = false
  await say('deux')
  await nap(100)
  expect(phone().map((one) => one.quiet ?? false)).toEqual([false])
  await server.stop()
}, 20_000)

test('the phone stays quiet while one is at the computer; locked 1 min, idle 10 min, calls always, « unknown » rings', async () => {
  const told: { token: string; key: string; body: string }[] = []
  const push = { send: async (d: { token: string }, w: { key: string; body: string }) => { told.push({ token: d.token, key: w.key, body: w.body }); return { result: 'sent' as const } } }
  // The real windows are 1 min and 10 min: here 300 ms and 600 ms.
  const server = start({ port: 0, data: folder(), quiet: true, places: 'places.test', accountKey, push, deskHold: { locked: 300, idle: 600 } })
  const [ada, mat] = await friends(server.port)
  mat.send({ t: 'device', token: 'mat-phone', platform: 'android', key: Buffer.alloc(32, 7).toString('base64'), lang: 'fr', text: true, sandbox: false })
  mat.send({ t: 'looking', on: false })
  const desk = new WebSocket(`ws://localhost:${server.port}/api/home`, { headers: { host: FRONT } } as unknown as string[])
  await new Promise((r) => { desk.onopen = r })
  desk.send(JSON.stringify({ t: 'hello', pass: await pass('mat-id', 'Mat'), device: { kind: 'desktop', os: 'Linux' } }))
  await nap(80)
  const say = (text: string): void => desk.send(JSON.stringify({ t: 'desk', ...JSON.parse(text) }))
  const pushed = (body: string): boolean => told.some((one) => one.body === body)

  // 1. At the computer, and still at it after: the phone never rings, it was seen there.
  say('{"state":"active","ago":0}')
  await nap(40)
  ada.send({ t: 'say', to: 'mat-id', text: 'tu es là ?' })
  await nap(200)
  expect(pushed('tu es là ?')).toBe(false)
  say('{"state":"active","ago":0}')
  await nap(700)
  expect(pushed('tu es là ?')).toBe(false)

  // 2. Nothing on the computer since: it rings once the 10 min (here 600 ms) after the last hand are up.
  say('{"state":"active","ago":0}')
  await nap(40)
  ada.send({ t: 'say', to: 'mat-id', text: 'parti ?' })
  await nap(200)
  expect(pushed('parti ?')).toBe(false)
  await nap(600)
  expect(pushed('parti ?')).toBe(true)

  // 3. Locked: it rings 1 min (here 300 ms) after.
  say('{"state":"locked","ago":0}')
  await nap(40)
  ada.send({ t: 'say', to: 'mat-id', text: 'verrouillé' })
  await nap(100)
  expect(pushed('verrouillé')).toBe(false)
  await nap(400)
  expect(pushed('verrouillé')).toBe(true)

  // 3b. At it, then locked: from the lock, 1 min (here 300 ms), not what was left of the 10 min (600 ms).
  say('{"state":"active","ago":0}')
  await nap(40)
  ada.send({ t: 'say', to: 'mat-id', text: 'puis verrouillé' })
  await nap(100)
  say('{"state":"locked","ago":0}')
  await nap(380)
  expect(pushed('puis verrouillé')).toBe(true)

  // 4. A call rings everywhere at once, even at the computer.
  say('{"state":"active","ago":0}')
  await nap(40)
  ada.send({ t: 'voice', with: 'mat-id', muted: false, deafened: false })
  await nap(150)
  expect(told.some((one) => one.key.startsWith('call:'))).toBe(true)

  // 5. The computer cannot tell (Wayland, a page out of sight): it rings at once.
  say('{"state":"unknown","ago":0}')
  await nap(40)
  ada.send({ t: 'say', to: 'mat-id', text: 'je ne sais pas' })
  await nap(150)
  expect(pushed('je ne sais pas')).toBe(true)

  // A phone does not say it: its word is not taken.
  mat.send({ t: 'desk', state: 'active', ago: 0 })
  await nap(40)
  ada.send({ t: 'say', to: 'mat-id', text: 'du téléphone' })
  await nap(150)
  expect(pushed('du téléphone')).toBe(true)
  desk.close()
  await server.stop()
}, 20_000)

test('what waited for the computer to go quiet stays quiet once read on the phone, and rings when a computer left alone read it', async () => {
  const told: string[] = []
  const push = { send: async (_: { token: string }, w: { body: string }) => { told.push(w.body); return { result: 'sent' as const } } }
  const server = start({ port: 0, data: folder(), quiet: true, places: 'places.test', main: 'hub', accountKey, accountNamed, push, deskHold: { locked: 300, idle: 900 } })
  const [ada, mat] = await friends(server.port)
  mat.send({ t: 'device', token: 'mat-phone', platform: 'android', key: Buffer.alloc(32, 7).toString('base64'), lang: 'fr', text: true, sandbox: false })
  mat.send({ t: 'looking', on: false })
  const desk = new WebSocket(`ws://localhost:${server.port}/api/home`, { headers: { host: FRONT } } as unknown as string[])
  await new Promise((r) => { desk.onopen = r })
  desk.send(JSON.stringify({ t: 'hello', pass: await pass('mat-id', 'Mat'), device: { kind: 'desktop', os: 'Linux' } }))
  await nap(80)
  const lastHand = async (): Promise<void> => { desk.send(JSON.stringify({ t: 'desk', state: 'active', ago: 0 })); await nap(40) }
  const note = async (text: string): Promise<void> => {
    ada.send({ t: 'say', to: 'mat-id', text })
    await mat.next('note', (m) => m.note.text === text)
  }

  await lastHand()
  await note('lu sur le téléphone')
  mat.send({ t: 'looking', on: true })
  mat.send({ t: 'read', with: 'ada-id' })
  await nap(80)
  mat.send({ t: 'looking', on: false })
  await nap(1000)
  expect(told).toEqual([])

  // He left without locking, her conversation on screen: the computer marks it read by itself, and the phone rings.
  await lastHand()
  await note('ordinateur seul')
  desk.send(JSON.stringify({ t: 'read', with: 'ada-id' }))
  await nap(1100)
  expect(told).toEqual(['ordinateur seul'])

  // So does a phone out of sight with her conversation open.
  await lastHand()
  await note('téléphone rangé')
  mat.send({ t: 'read', with: 'ada-id' })
  await nap(1100)
  expect(told).toEqual(['ordinateur seul', 'téléphone rangé'])

  // The same in the rooms of a server.
  const HUB = 'hub.places.test'
  const adaHub = await placeSocket(server.port, HUB, 'ada-id', 'Ada')
  const deskHub = await placeSocket(server.port, HUB, 'mat-id', 'Mat')
  const phoneHub = await placeSocket(server.port, HUB, 'mat-id', 'Mat', undefined, undefined, 'RooftopAndroid/1')
  const rooms: string[] = []
  for (const name of ['téléphone', 'ordinateur']) {
    adaHub.send({ t: 'channel', op: 'create', name, kind: 'text' })
    const { channels } = await deskHub.next('channels', (m) => (m.channels as { name: string }[]).some((c) => c.name === name))
    const id = (channels as { id: string; name: string }[]).find((c) => c.name === name)!.id
    mat.send({ t: 'roompref', room: id, notify: 'all' })
    await mat.next('roompref')
    rooms.push(id)
  }
  told.length = 0
  await lastHand()
  const say = async (channel: string, text: string): Promise<number> => {
    adaHub.send({ t: 'say', channel, text })
    return ((await deskHub.next('message', (m) => (m.message as Message).text === text)).message as Message).id
  }
  await say(rooms[0]!, 'salon lu')
  const seen = await say(rooms[0]!, '@Mat salon lu')
  const alone = await say(rooms[1]!, 'salon pas vu')
  deskHub.send({ t: 'read', channel: rooms[1]!, upTo: alone })
  await nap(300)
  mat.send({ t: 'looking', on: true })
  await nap(40)
  phoneHub.send({ t: 'read', channel: rooms[0]!, upTo: seen })
  await nap(300)
  mat.send({ t: 'looking', on: false })
  await nap(900)
  expect(told).toEqual(['salon pas vu'])
  desk.close()
  await server.stop()
}, 20_000)

test('shared public hub rooms default to mentions-only push notifications unless a member explicitly opts in to all', async () => {
  const pushed: { to: string; title: string; body: string }[] = []
  const push = {
    send: async (d: { token: string }, w: { key: string; title: string; body: string }) => {
      pushed.push({ to: d.token, title: w.title, body: w.body })
      return { result: 'sent' as const }
    },
  }
  const data = folder()
  const server = start({ port: 0, data, quiet: true, places: 'places.test', main: 'hub', accountKey, accountNamed, push })
  const [ada, mat] = await friends(server.port)
  const key32 = Buffer.alloc(32, 7).toString('base64')
  ada.send({ t: 'device', token: 'tok-ada', platform: 'ios', key: key32, lang: 'fr', text: true, sandbox: false })
  mat.send({ t: 'device', token: 'tok-mat', platform: 'ios', key: key32, lang: 'fr', text: true, sandbox: false })
  await nap(40)
  // Disconnect active desktop sessions so push is eligible (phone-only offline users)
  ada.close()
  mat.close()
  // Enter the shared hub as Ada, Mat, and a Stranger and send a message in Lobby (permanent hub room)
  const enterHub = async (sub: string, name: string) => {
    const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
    const { x, y } = await crypto.subtle.exportKey('jwk', pair.publicKey)
    const ws = new WebSocket(`ws://localhost:${server.port}/ws`, { headers: { host: 'hub.places.test' } } as unknown as string[])
    const inbox: Record<string, unknown>[] = []
    let wake: (() => void) | null = null
    ws.onmessage = (e) => { inbox.push(JSON.parse(String(e.data))); wake?.() }
    const next = async (t: string) => {
      const end = Date.now() + 3000
      for (;;) {
        const i = inbox.findIndex((m) => m.t === t)
        if (i >= 0) return inbox.splice(i, 1)[0]!
        if (Date.now() > end) throw new Error(`no ${t}`)
        await new Promise<void>((r) => { wake = r; setTimeout(r, 20) })
      }
    }
    const ch = await next('challenge')
    const sig = Buffer.from(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, new TextEncoder().encode(String(ch.nonce)))).toString('base64url')
    ws.send(JSON.stringify({ t: 'hello', protocol: 2, key: { kty: 'EC', crv: 'P-256', x, y }, signature: sig, name, account: await pass(sub, name, 'hub.places.test') }))
    const welcome = await next('welcome')
    return { ws, welcome }
  }
  const hAda = await enterHub('ada-id', 'Ada')
  const hMat = await enterHub('mat-id', 'Mat')
  const hStranger = await enterHub('stranger-id', 'Stranger')
  const channels = hStranger.welcome.channels as { id: string; name: string; kind: string }[]
  const lobbyText = channels.find((c) => c.kind === 'text' && c.name === 'Lobby')!
  const lobbyVoice = channels.find((c) => c.kind === 'voice' && c.name === 'Lobby')!
  // Default on shared hub: neither Ada nor Mat receives a push from a stranger's room message
  hStranger.ws.send(JSON.stringify({ t: 'say', channel: lobbyText.id, text: 'hello strangers' }))
  await nap(80)
  expect(pushed.length).toBe(0)
  // Pin-only roompref on an untouched Hub channel must keep 'mentions' (never silently opt into 'all')
  const matHome = await device(server.port, 'mat-id', 'Mat')
  await matHome.next('welcome')
  matHome.send({ t: 'roompref', room: lobbyText.id, pinned: true })
  expect((await matHome.next('roompref')).pref).toEqual({ room: lobbyText.id, pinned: true, notify: 'mentions', followed: true })
  // Timed mute on a Hub channel must store back='mentions' and revert to 'mentions' (not 'all') after expiry
  const muteUntil = Date.now() + 250
  matHome.send({ t: 'roompref', room: lobbyText.id, notify: 'muted', until: muteUntil })
  expect((await matHome.next('roompref')).pref).toEqual({ room: lobbyText.id, pinned: true, notify: 'muted', until: muteUntil, back: 'mentions', followed: true })
  matHome.close()
  await nap(300)
  // After Mat's timed mute expires, Mat still receives ZERO push from a regular stranger message
  hStranger.ws.send(JSON.stringify({ t: 'say', channel: lobbyText.id, text: 'still quiet for mat' }))
  await nap(80)
  expect(pushed.length).toBe(0)
  // Legacy pre-1167 rows with implicit notify='all' (pin-only) or expired back='all' (timed mute) must NOT spam hub pushes
  const { Database } = await import('bun:sqlite')
  const { join } = await import('node:path')
  const homeDb = new Database(join(data, 'home', 'home.db'))
  homeDb.query(`INSERT OR REPLACE INTO room_prefs (account, room, pinned, notify, at, until, back, notify_explicit) VALUES (?, ?, 1, 'all', ?, NULL, NULL, 0)`).run('ada-id', lobbyText.id, Date.now())
  homeDb.query(`INSERT OR REPLACE INTO room_prefs (account, room, pinned, notify, at, until, back, notify_explicit) VALUES (?, ?, 0, 'muted', ?, ?, 'all', 0)`).run('mat-id', lobbyText.id, Date.now(), Date.now() - 1000)
  homeDb.close()
  const adaLegacy = await device(server.port, 'ada-id', 'Ada')
  expect((await adaLegacy.next('welcome')).roomPrefs).toContainEqual({ room: lobbyText.id, pinned: true, notify: 'mentions' })
  adaLegacy.close()
  const matLegacy = await device(server.port, 'mat-id', 'Mat')
  expect((await matLegacy.next('welcome')).roomPrefs).toContainEqual({ room: lobbyText.id, pinned: false, notify: 'mentions' })
  matLegacy.close()
  await nap(40)
  hStranger.ws.send(JSON.stringify({ t: 'say', channel: lobbyText.id, text: 'legacy rows stay quiet' }))
  await nap(80)
  expect(pushed.length).toBe(0)
  // Once Ada explicitly sets Lobby text to 'all' (and closes her home socket), ONLY Ada receives the push
  const adaHome = await device(server.port, 'ada-id', 'Ada')
  await adaHome.next('welcome')
  adaHome.send({ t: 'roompref', room: lobbyText.id, notify: 'all' })
  await adaHome.next('roompref')
  adaHome.close()
  await nap(40)
  hStranger.ws.send(JSON.stringify({ t: 'say', channel: lobbyText.id, text: 'opted in message' }))
  await nap(80)
  expect(pushed.map((p) => p.to)).toEqual(['tok-ada'])
  // Resetting Ada back to 'mentions' and unpinning drops the hub row cleanly
  const adaReset = await device(server.port, 'ada-id', 'Ada')
  await adaReset.next('welcome')
  adaReset.send({ t: 'roompref', room: lobbyText.id, pinned: false, notify: 'mentions' })
  await adaReset.next('roompref')
  adaReset.close()
  const adaAfter = await device(server.port, 'ada-id', 'Ada')
  expect((await adaAfter.next('welcome')).roomPrefs).toEqual([])
  adaAfter.close()
  expect(lobbyVoice.kind).toBe('voice')
  hAda.ws.close(); hMat.ws.close(); hStranger.ws.close()
  await server.stop()
})

test('DM and group push notifications prefer active persona display name and log privacy-safe push verdicts', async () => {
  const told: { token: string; title: string; body: string }[] = []
  const logs: string[] = []
  const origLog = console.log
  console.log = (...args: unknown[]) => {
    logs.push(args.map(String).join(' '))
  }
  const push = {
    send: async (d: { token: string }, w: { title: string; body: string }) => {
      told.push({ token: d.token, title: w.title, body: w.body })
      return { result: 'sent' as const, endpoint: 'production' as const }
    },
  }
  const server = start({ port: 0, data: folder(), quiet: true, places: 'places.test', accountKey, push, presenceGraceMs: 0 })
  try {
    const { ada, mat, zoe } = await three(server.port)
    mat.send({ t: 'device', token: 'abcdef1234567890', platform: 'ios', key: Buffer.alloc(32, 9).toString('base64'), lang: 'fr', text: true, sandbox: false })
    mat.send({ t: 'looking', on: false })
    await nap(40)

    // 1. DM sent with an active persona must push under the persona name ("Castella"), not account handle ("Ada").
    ada.send({ t: 'say', to: 'mat-id', text: 'secret dm body', persona: { id: 'p-1', name: 'Castella' } })
    await mat.next('note')
    await nap(60)
    expect(told.length).toBe(1)
    expect(told[0]).toMatchObject({ token: 'abcdef1234567890', title: 'Castella', body: 'secret dm body' })

    // 2. Group DM with persona must prefix body with persona name ("Castella: ...").
    ada.send({ t: 'group', with: 'mat-id', add: ['zoe-id'] })
    const gid = (await ada.next('group')).group.id
    await mat.next('group')
    await zoe.next('group')
    ada.send({ t: 'say', to: gid, text: 'ready check', persona: { id: 'p-1', name: 'Castella' } })
    await mat.next('note', (m) => m.with === gid)
    await nap(60)
    expect(told.length).toBe(2)
    expect(told[1]).toMatchObject({ title: 'Ada, Zoe', body: 'Castella: ready check' })

    // 3. Phone actively looking -> skipped with reason=phone_looking, never leaks message body.
    mat.send({ t: 'looking', on: true })
    await nap(30)
    ada.send({ t: 'say', to: 'mat-id', text: 'private looking text' })
    await mat.next('note', (m) => m.note.text === 'private looking text')
    await nap(60)
    expect(told.length).toBe(2)

    const pushLogs = logs.filter((l) => l.startsWith('[push]'))
    expect(pushLogs.some((l) => l.includes('[push] sent ios (abcdef12..., production) kind=dm'))).toBe(true)
    expect(pushLogs.some((l) => l.includes('reason=phone_looking'))).toBe(true)
    expect(pushLogs.every((l) => !l.includes('secret dm body') && !l.includes('ready check') && !l.includes('private looking text'))).toBe(true)

    ada.close()
    mat.close()
    zoe.close()
  } finally {
    console.log = origLog
    await server.stop()
  }
})

test('webhook messages stay quiet by default on private servers (even after visiting the channel), honor explicit all opt-in, and burst-throttle non-mention room pushes', async () => {
  const told: { token: string; key: string; title: string; body: string }[] = []
  const push = { send: async (d: { token: string }, w: { key: string; title: string; body: string }) => { told.push({ token: d.token, key: w.key, title: w.title, body: w.body }); return { result: 'sent' as const } } }
  const server = start({ port: 0, data: folder(), quiet: true, places: 'places.test', main: 'hub', accountKey, push })
  const nap = (ms = 120) => new Promise((resolve) => setTimeout(resolve, ms))
  try {
    const ada = await device(server.port, 'ada-id', 'Ada')
    const mat = await device(server.port, 'mat-id', 'Mat')
    await ada.next('welcome')
    await mat.next('welcome')
    const devKey = Buffer.alloc(32, 7).toString('base64')
    mat.send({ t: 'device', token: 'mat-phone', platform: 'ios', key: devKey, lang: 'fr', text: true, sandbox: false })
    mat.send({ t: 'looking', on: false })
    await nap(60)

    // Create custom server « Squad » as Ada (non-hub server where human messages default to 'all').
    const created = await fetch(`http://localhost:${server.port}/api/places`, {
      method: 'POST',
      headers: { host: FRONT, authorization: `Bearer ${await pass('ada-id', 'Ada', FRONT)}`, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Squad', access: 'public' }),
    })
    const { address } = (await created.json()) as { address: string }
    const placeHost = new URL(address).host
    const adaPlace = await placeSocket(server.port, placeHost, 'ada-id', 'Ada')
    const matPlace = await placeSocket(server.port, placeHost, 'mat-id', 'Mat')
    // Create #deploys text channel and a webhook inside it.
    adaPlace.send({ t: 'channel', op: 'create', name: 'deploys', kind: 'text' })
    const chDeploys = ((await adaPlace.next('channels', (m) => (m.channels as { name: string }[]).some((c) => c.name === 'deploys'))).channels as { id: string; name: string }[]).find((c) => c.name === 'deploys')!
    // Mat visits #deploys (creates a non-explicit visited room_prefs row) then leaves the server socket.
    mat.send({ t: 'roompref', room: chDeploys.id, visited: true })
    await mat.next('roompref')
    matPlace.close()
    await nap(60)

    adaPlace.send({ t: 'webhook_create', channel: chDeploys.id, name: 'DeployBot' })
    const secret = await adaPlace.next('webhook_secret') as { id: string; url: string }
    const parsedHook = new URL(secret.url)
    const hookUrl = `http://127.0.0.1:${server.port}${parsedHook.pathname}${parsedHook.search}`

    // 1. Automated webhook deploy post MUST NOT buzz Mat's phone by default (even after Mat visited #deploys).
    const r1 = await fetch(hookUrl, { method: 'POST', headers: { host: placeHost, 'content-type': 'application/json' }, body: JSON.stringify({ content: 'Build en cours' }) })
    expect(r1.status).toBe(204)
    await nap(120)
    expect(told.filter((p) => p.key.startsWith(`room:${chDeploys.id}`)).length).toBe(0)

    // 2. Explicit @mention in a webhook post STILL notifies Mat immediately.
    const r2 = await fetch(hookUrl, { method: 'POST', headers: { host: placeHost, 'content-type': 'application/json' }, body: JSON.stringify({ content: 'Build failed @Mat' }) })
    expect(r2.status).toBe(204)
    await nap(120)
    expect(told.filter((p) => p.key.startsWith(`tag:${chDeploys.id}`)).length).toBe(1)

    // 3. If Mat explicitly opts #deploys into 'all', webhook pushes DO fire, and a rapid burst throttles to 1 push per cooldown window.
    mat.send({ t: 'roompref', room: chDeploys.id, notify: 'all' })
    await mat.next('roompref')
    await fetch(hookUrl, { method: 'POST', headers: { host: placeHost, 'content-type': 'application/json' }, body: JSON.stringify({ content: 'Deploy 1' }) })
    await fetch(hookUrl, { method: 'POST', headers: { host: placeHost, 'content-type': 'application/json' }, body: JSON.stringify({ content: 'Deploy 2' }) })
    await fetch(hookUrl, { method: 'POST', headers: { host: placeHost, 'content-type': 'application/json' }, body: JSON.stringify({ content: 'Deploy 3' }) })
    await nap(150)
    expect(told.filter((p) => p.key.startsWith(`room:${chDeploys.id}`)).length).toBe(1)

    // 4. Human messages on a private server are NEVER dropped by the webhook burst cooldown.
    adaPlace.send({ t: 'say', channel: chDeploys.id, text: 'Hey Mat' })
    adaPlace.send({ t: 'say', channel: chDeploys.id, text: 'You around?' })
    await nap(150)
    expect(told.filter((p) => p.key.startsWith(`room:${chDeploys.id}`)).length).toBe(3)

    adaPlace.close()
    ada.close()
    mat.close()
  } finally {
    await server.stop()
  }
})

test('1:1 incoming call push uses caller account id (not composite pair key) so mobile/web taps open the caller DM', async () => {
  const told: { token: string; key: string; title: string; body: string }[] = []
  const push = { send: async (d: { token: string }, w: { key: string; title: string; body: string }) => { told.push({ token: d.token, ...w }); return { result: 'sent' as const } } }
  const media = { on: true, pass: () => ({ url: 'wss://media.example.com', token: 'tok' }), end: async () => {}, stop: () => {} } as unknown as Media
  const server = start({ port: 0, data: folder(), quiet: true, places: 'places.test', accountKey, push, media, presenceGraceMs: 0 })
  try {
    const [ada, mat] = await friends(server.port)
    mat.send({ t: 'device', token: 'mat-phone', platform: 'android', key: Buffer.alloc(32, 9).toString('base64'), lang: 'fr', text: true, sandbox: false })
    mat.send({ t: 'looking', on: false })
    await nap(60)

    ada.send({ t: 'voice', with: 'mat-id', muted: false, deafened: false })
    await ada.next('media')
    await nap(80)

    const callPush = told.find((p) => p.key.startsWith('call:'))
    expect(callPush).toBeDefined()
    expect(callPush?.key).toBe('call:ada-id')
    expect(callPush?.key.includes('|')).toBe(false)
    ada.close()
    mat.close()
  } finally {
    await server.stop()
  }
})

test('reading or replying on PC sends silent clear pushes with exact badge=0 to parked phones (DMs, rooms, and spaces)', async () => {
  const cleared: { token: string; keys: string[]; badge: number }[] = []
  const push = {
    send: async () => ({ result: 'sent' as const }),
    clear: async (d: { token: string }, p: { keys: string[]; badge: number }) => {
      cleared.push({ token: d.token, keys: p.keys, badge: p.badge })
      return { result: 'sent' as const }
    },
  }
  const server = start({ port: 0, data: folder(), quiet: true, places: 'places.test', main: 'hub', accountKey, accountNamed, push, presenceGraceMs: 0 })
  try {
    const [ada, mat] = await friends(server.port)
    const key32 = Buffer.alloc(32, 11).toString('base64')
    mat.send({ t: 'device', token: 'mat-android', platform: 'android', key: key32, lang: 'fr', text: true, sandbox: false })
    mat.send({ t: 'looking', on: false })
    await nap(50)

    // 1. Ada writes a DM -> Mat reads it on PC -> silent clear push fires with dm:ada-id and badge=0.
    ada.send({ t: 'say', to: 'mat-id', text: 'salut sur pc' })
    await mat.next('note', (m) => m.note.text === 'salut sur pc')
    cleared.length = 0
    mat.send({ t: 'read', with: 'ada-id' })
    await mat.next('read', (m) => m.with === 'ada-id' && m.unread === 0)
    await nap(40)
    expect(cleared).toEqual([{ token: 'mat-android', keys: ['dm:ada-id'], badge: 0 }])

    // Reading the same already-read DM again must NOT spam another silent push.
    mat.send({ t: 'read', with: 'ada-id' })
    await mat.next('read', (m) => m.with === 'ada-id' && m.unread === 0)
    await nap(40)
    expect(cleared.length).toBe(1)

    // 2. Ada writes another DM -> Mat replies directly on PC (second device) without sending explicit `read` ->
    //    server emits `read` (unread: 0) to Mat's other connected device AND sends silent clear push with badge=0.
    const matPc = await device(server.port, 'mat-id', 'Mat')
    await matPc.next('welcome')
    ada.send({ t: 'say', to: 'mat-id', text: 'tu réponds ?' })
    await mat.next('note', (m) => m.note.text === 'tu réponds ?')
    cleared.length = 0
    matPc.send({ t: 'say', to: 'ada-id', text: 'oui me voilà' })
    const readAfterReply = await mat.next('read', (m) => m.with === 'ada-id' && m.unread === 0)
    expect(readAfterReply.unread).toBe(0)
    await nap(40)
    expect(cleared).toEqual([{ token: 'mat-android', keys: ['dm:ada-id'], badge: 0 }])
    matPc.close()

    // 3. Server room message -> Mat reads channel on PC -> spaces.unread syncs synchronously and
    //    silent clear push fires with room + tag keys and exact badge=0 (not stale badge=1!).
    const HUB = 'hub.places.test'
    const adaHub = await placeSocket(server.port, HUB, 'ada-id', 'Ada')
    const matHub = await placeSocket(server.port, HUB, 'mat-id', 'Mat')
    adaHub.send({ t: 'channel', op: 'create', name: 'sync-room', kind: 'text' })
    const chEv = await matHub.next('channels', (m) => (m.channels as { name: string }[]).some((c) => c.name === 'sync-room'))
    const chId = (chEv.channels as { id: string; name: string }[]).find((c) => c.name === 'sync-room')!.id
    mat.send({ t: 'roompref', room: chId, notify: 'all' })
    await mat.next('roompref')

    adaHub.send({ t: 'say', channel: chId, text: 'hello room' })
    const msg1 = (await matHub.next('message', (m) => (m.message as Message).text === 'hello room')).message as Message
    cleared.length = 0
    matHub.send({ t: 'read', channel: chId, upTo: msg1.id })
    await matHub.next('read', (m) => m.channel === chId && m.unread === 0)
    await nap(50)
    expect(cleared).toEqual([{
      token: 'mat-android',
      keys: [`room:${chId}:https://${HUB}`, `tag:${chId}:https://${HUB}`],
      badge: 0,
    }])

    // 4. Ada writes in room -> Mat replies directly in room -> clears phone notification with badge=0.
    adaHub.send({ t: 'say', channel: chId, text: 'encore un mot' })
    await matHub.next('message', (m) => (m.message as Message).text === 'encore un mot')
    cleared.length = 0
    matHub.send({ t: 'say', channel: chId, text: 'vu et répondu' })
    await matHub.next('read', (m) => m.channel === chId && m.unread === 0)
    await nap(50)
    expect(cleared).toEqual([{
      token: 'mat-android',
      keys: [`room:${chId}:https://${HUB}`, `tag:${chId}:https://${HUB}`],
      badge: 0,
    }])

    // 5. Ada writes in room -> Mat marks whole space read (`readall`) -> clears space:<base> with badge=0.
    adaHub.send({ t: 'say', channel: chId, text: 'tout lire' })
    await matHub.next('message', (m) => (m.message as Message).text === 'tout lire')
    cleared.length = 0
    matHub.send({ t: 'readall' })
    await matHub.next('reads')
    await nap(50)
    expect(cleared).toEqual([{
      token: 'mat-android',
      keys: [`space:https://${HUB}`],
      badge: 0,
    }])

    adaHub.close()
    matHub.close()
    ada.close()
    mat.close()
  } finally {
    await server.stop()
  }
})

test('push badge excludes muted spaces, muted DMs, and hidden DMs', async () => {
  const told: ({ token: string } & PushWords)[] = []
  const cleared: { token: string; keys: string[]; badge: number }[] = []
  const push = {
    send: async (d: { token: string }, w: PushWords) => { told.push({ token: d.token, ...w }); return { result: 'sent' as const } },
    clear: async (d: { token: string }, c: { keys: string[]; badge: number }) => { cleared.push({ token: d.token, ...c }); return { result: 'sent' as const } },
  }
  const server = start({ port: 0, data: folder(), quiet: true, places: 'places.test', main: 'hub', accountKey, accountNamed, push, presenceGraceMs: 0 })
  try {
    const { ada, mat, zoe } = await three(server.port)
    mat.send({ t: 'add', name: 'zoe' })
    await zoe.next('person', (m) => m.as === 'ask' && m.person.id === 'mat-id')
    zoe.send({ t: 'accept', id: 'mat-id' })
    await mat.next('person', (m) => m.as === 'friend' && m.person.id === 'zoe-id')
    const key = Buffer.alloc(32, 8).toString('base64')
    mat.send({ t: 'device', token: 'mat-ios', platform: 'ios', key, lang: 'fr', text: true, sandbox: false })
    mat.send({ t: 'looking', on: false })
    await nap(40)

    // 1. Mute Ada's DM and let Ada send 3 unread messages; mute hub space and let Ada send 2 unread room messages.
    mat.send({ t: 'dm_pref', with: 'ada-id', muted: true })
    await mat.next('dm_pref', (m) => m.pref.with === 'ada-id' && m.pref.muted === true)

    const HUB = 'hub.places.test'
    const adaHub = await placeSocket(server.port, HUB, 'ada-id', 'Ada')
    const matHub = await placeSocket(server.port, HUB, 'mat-id', 'Mat')
    adaHub.send({ t: 'channel', op: 'create', name: 'noisy-room', kind: 'text' })
    const chEv = await matHub.next('channels', (m) => (m.channels as { name: string }[]).some((c) => c.name === 'noisy-room'))
    const chId = (chEv.channels as { id: string; name: string }[]).find((c) => c.name === 'noisy-room')!.id
    mat.send({ t: 'roompref', room: chId, notify: 'all' })
    await mat.next('roompref')
    mat.send({ t: 'roompref', room: 'space:hub', notify: 'muted' })
    await mat.next('roompref', (m) => m.pref.room === 'space:hub' && m.pref.notify === 'muted')

    ada.send({ t: 'say', to: 'mat-id', text: 'muted dm 1' })
    ada.send({ t: 'say', to: 'mat-id', text: 'muted dm 2' })
    ada.send({ t: 'say', to: 'mat-id', text: 'muted dm 3' })
    await mat.next('note', (m) => m.note.text === 'muted dm 3')

    // Disconnect matHub so room messages increment spaces.unread for muted hub.
    matHub.close()
    await nap(40)
    adaHub.send({ t: 'say', channel: chId, text: 'muted room 1' })
    adaHub.send({ t: 'say', channel: chId, text: 'muted room 2' })
    await nap(60)

    // 2. Now Zoe (unmuted friend) sends 1 message: badge MUST be 1 (not 6!), because Ada's DM and hub are muted.
    told.length = 0
    zoe.send({ t: 'say', to: 'mat-id', text: 'ping zoe' })
    await mat.next('note', (m) => m.note.text === 'ping zoe')
    await nap(50)
    expect(told.length).toBe(1)
    expect(told[0]?.badge).toBe(1)

    // 3. Mat reads Zoe's DM: silent clear push MUST report badge=0 (not inflated by muted Ada DM or muted hub).
    cleared.length = 0
    mat.send({ t: 'read', with: 'zoe-id' })
    await nap(50)
    expect(cleared).toEqual([{ token: 'mat-ios', keys: ['dm:zoe-id'], badge: 0 }])

    adaHub.close()
    ada.close()
    mat.close()
    zoe.close()
  } finally {
    await server.stop()
  }
})

test('staff @everyone on a read-only open hub channel pushes and counts unread mentions for non-writers, respects mutes, skips edits and legacy rows, and fans out past 25 members', async () => {
  const told: { token: string; key: string; title: string; body: string; kind?: string }[] = []
  const push: Push = {
    send: async (dev, words) => {
      told.push({ token: dev.token, key: words.key, title: words.title, body: words.body, kind: words.kind })
      return { result: 'sent' }
    },
  }
  const data = folder()
  const server = start({ port: 0, data, quiet: true, places: 'places.test', main: 'hub', accountKey, accountNamed, push, presenceGraceMs: 0 })
  const HUB = 'hub.places.test'
  const key = Buffer.alloc(32, 9).toString('base64')
  const sockets: { close(): void }[] = []
  const openHome = async (account: string, name: string) => {
    const d = await device(server.port, account, name)
    await d.next('welcome')
    sockets.push(d)
    return d
  }
  try {
    // Ada is the first member on the shared hub -> admin (staff).
    await openHome('ada-id', 'Ada')
    const adaHub = await placeSocket(server.port, HUB, 'ada-id', 'Ada')
    sockets.push(adaHub)

    // Create a read-only announcements channel (member role denied SEND_MESSAGES).
    adaHub.send({ t: 'channel', op: 'create', name: 'announcements', kind: 'text' })
    const chEv = await adaHub.next('channels', (m) => (m.channels as { name: string }[]).some((c) => c.name === 'announcements'))
    const annId = (chEv.channels as { id: string; name: string }[]).find((c) => c.name === 'announcements')!.id
    adaHub.send({ t: 'channel_override', channel: annId, targetKind: 'role', targetId: 'member', allow: 0, deny: 16 })
    await nap(30)

    // Join 30 regular members (exceeds the legacy 25 cap): Mat (normal), MutedRoom, MutedHub, Stranger, plus 26 fan-out members.
    const matHome = await openHome('mat-id', 'Mat')
    const mutedRoomHome = await openHome('muted-room-id', 'MutedRoom')
    const mutedHubHome = await openHome('muted-hub-id', 'MutedHub')
    const strangerHome = await openHome('stranger-id', 'Stranger')

    for (const [sock, tok] of [[matHome, 'mat-ios'], [mutedRoomHome, 'muted-room-ios'], [mutedHubHome, 'muted-hub-ios'], [strangerHome, 'stranger-ios']] as const) {
      sock.send({ t: 'device', token: tok, platform: 'ios', key, lang: 'en', text: true, sandbox: false })
      sock.send({ t: 'looking', on: false })
    }
    mutedRoomHome.send({ t: 'roompref', room: annId, notify: 'muted' })
    await mutedRoomHome.next('roompref', (m) => m.pref.room === annId && m.pref.notify === 'muted')
    mutedHubHome.send({ t: 'roompref', room: 'space:hub', notify: 'muted' })
    await mutedHubHome.next('roompref', (m) => m.pref.room === 'space:hub' && m.pref.notify === 'muted')

    const matHub = await placeSocket(server.port, HUB, 'mat-id', 'Mat')
    const mutedRoomHub = await placeSocket(server.port, HUB, 'muted-room-id', 'MutedRoom')
    const mutedHubHub = await placeSocket(server.port, HUB, 'muted-hub-id', 'MutedHub')
    const strangerHub = await placeSocket(server.port, HUB, 'stranger-id', 'Stranger')
    // Extra 26 members to verify >25 batch fan-out (total 30 non-author members).
    for (let i = 0; i < 26; i += 1) {
      const id = `fan-${i}`
      const h = await openHome(id, `Fan${i}`)
      h.send({ t: 'device', token: `fan-ios-${i}`, platform: 'ios', key, lang: 'en', text: true, sandbox: false })
      h.send({ t: 'looking', on: false })
      const p = await placeSocket(server.port, HUB, id, `Fan${i}`)
      p.close()
    }
    // Disconnect recipients from hub WS so they are offline non-writers who never opened #announcements.
    matHub.close()
    mutedRoomHub.close()
    mutedHubHub.close()
    await nap(60)

    // 1. Non-staff @everyone in general must NOT ping non-writer Mat (anti-spam preserved).
    const generalId = (chEv.channels as { id: string; kind: string }[]).find((c) => c.kind === 'text' && c.id !== annId)!.id
    told.length = 0
    strangerHub.send({ t: 'say', channel: generalId, text: 'spam @everyone' })
    await nap(80)
    expect(told.filter((p) => p.token === 'mat-ios').length).toBe(0)
    strangerHub.close()

    // 2. Staff posts a regular message then EDITS it to add @everyone: must NOT push or set broadcast flag.
    told.length = 0
    adaHub.send({ t: 'say', channel: annId, text: 'draft note' })
    const draftMsg = await adaHub.next('message', (m) => (m.message as { text?: string })?.text === 'draft note')
    const draftId = (draftMsg.message as { id: number }).id
    adaHub.send({ t: 'edit', message: draftId, text: 'draft note @everyone' })
    await nap(80)
    expect(told.filter((p) => p.token === 'mat-ios').length).toBe(0)

    // 3. Simulate a legacy pre-fix @everyone message already in DB (broadcast = NULL): must NOT create retroactive mention badge.
    const hubPlaceDb = new Database(join(data, 'places', 'hub', 'rooftop.db'))
    hubPlaceDb.query('INSERT INTO messages (channel, author, text, at, broadcast) VALUES (?, ?, ?, ?, NULL)').run(annId, 'legacy-admin', 'old @everyone', Date.now())
    hubPlaceDb.close()
    const matCheckBefore = await placeSocket(server.port, HUB, 'mat-id', 'Mat')
    const readsBefore = await matCheckBefore.next('reads')
    const annReadBefore = (readsBefore.reads as { channel: string; tagged: number }[] | undefined)?.find((r) => r.channel === annId)
    expect(annReadBefore?.tagged ?? 0).toBe(0)
    matCheckBefore.close()
    await nap(40)

    // 4. Staff posts a real @everyone in read-only #announcements: reaches Mat + all 26 fan members (>25 batching!), never muted accounts.
    told.length = 0
    adaHub.send({ t: 'say', channel: annId, text: '@everyone Rooftop is open source' })
    await nap(250)
    const matPushes = told.filter((p) => p.token === 'mat-ios')
    expect(matPushes.length).toBe(1)
    expect(matPushes[0]?.kind).toBe('tag')
    expect(told.filter((p) => p.token === 'muted-room-ios').length).toBe(0)
    expect(told.filter((p) => p.token === 'muted-hub-ios').length).toBe(0)
    const fanTokens = new Set(told.filter((p) => p.token.startsWith('fan-ios-')).map((p) => p.token))
    expect(fanTokens.size).toBe(26)

    // 5. Reconnecting Mat sees tagged === 1 on #announcements (only the frozen broadcast, NOT the edited or legacy row).
    const matAfter = await placeSocket(server.port, HUB, 'mat-id', 'Mat')
    sockets.push(matAfter)
    const readsAfter = await matAfter.next('reads')
    const annReadAfter = (readsAfter.reads as { channel: string; tagged: number }[] | undefined)?.find((r) => r.channel === annId)
    expect(annReadAfter?.tagged).toBe(1)
  } finally {
    for (const s of sockets) s.close()
    await server.stop()
  }
})
