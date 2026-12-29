// The text of a room: nothing lost, read where one stopped, found again.
import { afterAll, expect, setDefaultTimeout, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PROTOCOL, type ClientMessage, type ServerMessage } from '../../shared/protocol'
import { start } from '../host/start'
import { mintLocalPass } from '../tests/local-pass'

setDefaultTimeout(30_000)
process.env.ROOFTOP_MEDIA_URL = 'wss://media.example.com'
process.env.ROOFTOP_MEDIA_KEY = 'testkey'
process.env.ROOFTOP_MEDIA_SECRET = 'a secret shared with the media server'

const folders: string[] = []
const folder = (): string => { const dir = mkdtempSync(join(tmpdir(), 'rooftop-chat-test-')); folders.push(dir); return dir }
afterAll(() => { for (const dir of folders) rmSync(dir, { recursive: true, force: true }) })

type Of<T extends ServerMessage['t']> = Extract<ServerMessage, { t: T }>
const ALGORITHM = { name: 'ECDSA', namedCurve: 'P-256' } as const

/** Someone at a server's door, with their own key; the same pair again is the same member on another device. */
export async function person(port: number, name: string, pair?: CryptoKeyPair) {
  const keys = pair ?? await crypto.subtle.generateKey(ALGORITHM, true, ['sign', 'verify'])
  const { x, y } = await crypto.subtle.exportKey('jwk', keys.publicKey)
  const account = await mintLocalPass(port, name, { pair: keys })
  const socket = new WebSocket(`ws://localhost:${port}/ws`)
  const inbox: ServerMessage[] = []
  let wake: (() => void) | null = null
  socket.onmessage = (event) => { inbox.push(JSON.parse(String(event.data)) as ServerMessage); wake?.() }
  const next = async <T extends ServerMessage['t']>(kind: T, match: (message: Of<T>) => boolean = () => true, ms = 3000): Promise<Of<T>> => {
    const end = Date.now() + ms
    for (;;) {
      const at = inbox.findIndex((message) => message.t === kind && match(message as Of<T>))
      if (at >= 0) return inbox.splice(at, 1)[0] as Of<T>
      if (Date.now() > end) throw new Error(`${name}: no « ${kind} » came`)
      await new Promise<void>((resolve) => { wake = resolve; setTimeout(resolve, 50) })
    }
  }
  /** Nothing of this kind came in that time. */
  const none = async <T extends ServerMessage['t']>(kind: T, match: (message: Of<T>) => boolean = () => true, ms = 400): Promise<boolean> => {
    await new Promise((resolve) => setTimeout(resolve, ms))
    return !inbox.some((message) => message.t === kind && match(message as Of<T>))
  }
  const send = (message: ClientMessage): void => socket.send(JSON.stringify(message))
  const challenge = await next('challenge')
  const signed = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.privateKey, new TextEncoder().encode(challenge.nonce))
  send({ t: 'hello', protocol: PROTOCOL, key: { kty: 'EC', crv: 'P-256', x: x!, y: y! }, signature: Buffer.from(signed).toString('base64url'), name, ...(account ? { account } : {}) })
  const welcome = await next('welcome')
  return { socket, next, none, send, pair: keys, inbox, welcome, me: welcome.me }
}
const textOf = (welcome: Of<'welcome'>): string => welcome.channels.find((channel) => channel.kind === 'text')!.id

test('the same send come twice is written once, and its sender hears it back', async () => {
  const server = start({ port: 0, data: folder(), quiet: true })
  const ada = await person(server.port, 'Ada')
  const ben = await person(server.port, 'Ben')
  const general = textOf(ada.welcome)
  ada.send({ t: 'say', channel: general, text: 'on y va ?', nonce: 'n-1' })
  const first = await ada.next('message')
  expect(first.message.nonce).toBe('n-1')
  expect((await ben.next('message')).message.text).toBe('on y va ?')
  // The connection dropped before the answer: the app sends it again, from another socket of the same member.
  const again = await person(server.port, 'Ada', ada.pair)
  again.send({ t: 'say', channel: general, text: 'on y va ?', nonce: 'n-1' })
  const echoed = await again.next('message')
  expect(echoed.message.id).toBe(first.message.id)
  expect(echoed.message.nonce).toBe('n-1')
  expect(await ben.none('message')).toBe(true)
  expect(server.store.history(general).messages.filter((one) => one.text === 'on y va ?')).toHaveLength(1)
  // Another member may use the same nonce: it is theirs.
  ben.send({ t: 'say', channel: general, text: 'oui', nonce: 'n-1' })
  expect((await ada.next('message', (one) => one.message.text === 'oui')).message.author).toBe(ben.me)
  // A refused send names its nonce; one too long is no nonce at all.
  ada.send({ t: 'say', channel: general, text: '', nonce: 'n-2' })
  expect((await ada.next('error')).nonce).toBe('n-2')
  ada.send({ t: 'say', channel: general, text: 'long', nonce: 'x'.repeat(65) })
  expect((await ada.next('message', (one) => one.message.text === 'long')).message.nonce).toBeUndefined()
  // History does not carry it.
  expect(server.store.history(general).messages.every((one) => one.nonce === undefined)).toBe(true)
  await server.stop()
})

test('where one stopped reading is kept by the server, the same on every device', async () => {
  const data = folder()
  const server = start({ port: 0, data, quiet: true })
  const ada = await person(server.port, 'Ada')
  const general = textOf(ada.welcome)
  const first = await ada.next('reads')
  expect(first.reads.find((one) => one.channel === general)).toMatchObject({ unread: 0, tagged: 0 })
  const ben = await person(server.port, 'Ben')
  ben.send({ t: 'say', channel: general, text: 'salut' })
  ben.send({ t: 'say', channel: general, text: '@Ada tu viens ?' })
  ben.send({ t: 'say', channel: general, text: 'on part à 21 h' })
  const last = await ada.next('message', (one) => one.message.text === 'on part à 21 h')
  // Her phone comes in: three new, one tags her.
  const phone = await person(server.port, 'Ada', ada.pair)
  expect((await phone.next('reads')).reads.find((one) => one.channel === general)).toMatchObject({ unread: 3, tagged: 1 })
  // Read up to the tag on the computer: the phone hears it, one left.
  ada.send({ t: 'read', channel: general, upTo: last.message.id - 1 })
  expect(await phone.next('read')).toMatchObject({ channel: general, upTo: last.message.id - 1, unread: 1, tagged: 0 })
  expect((await ada.next('read')).unread).toBe(1)
  // The mark never goes back, and never past the last message.
  phone.send({ t: 'read', channel: general, upTo: 1 })
  expect((await phone.next('read')).upTo).toBe(last.message.id - 1)
  phone.send({ t: 'read', channel: general, upTo: last.message.id + 50 })
  expect(await phone.next('read')).toMatchObject({ upTo: last.message.id, unread: 0 })
  // Writing is reading: Ben's own mark follows his words.
  expect((await ben.next('read', (one) => one.upTo === last.message.id)).unread).toBe(0)
  // A channel one may not read is refused.
  phone.send({ t: 'read', channel: 'nope', upTo: 1 })
  expect((await phone.next('error')).code).toBe('bad')
  // Kept after a restart.
  await server.stop()
  const again = start({ port: 0, data, quiet: true })
  const back = await person(again.port, 'Ada', ada.pair)
  expect((await back.next('reads')).reads.find((one) => one.channel === general)).toMatchObject({ upTo: last.message.id, unread: 0 })
  await again.stop()
})

test('a line refused for going too fast says which one', async () => {
  const server = start({ port: 0, data: folder(), quiet: true })
  const ada = await person(server.port, 'Ada')
  const general = textOf(ada.welcome)
  for (let i = 0; i < 30; i++) ada.send({ t: 'say', channel: general, text: `vite ${i}`, nonce: `fast-${i}` })
  const refused = await ada.next('error', (one) => one.code === 'slow_down')
  expect(refused.nonce).toMatch(/^fast-\d+$/)
  await server.stop()
})

test('« Marquer comme lu » without opening, and « Tout marquer comme lu »: on every device', async () => {
  const server = start({ port: 0, data: folder(), quiet: true })
  const ada = await person(server.port, 'Ada')
  const general = textOf(ada.welcome)
  await ada.next('reads')
  server.store.createChannel('Raid', 'voice')
  const raid = server.store.createChannel('Raid', 'text').id
  const ben = await person(server.port, 'Ben')
  for (const channel of [general, general, raid]) ben.send({ t: 'say', channel, text: 'coucou @Ada' })
  await ada.next('message', (one) => one.message.channel === raid)
  const phone = await person(server.port, 'Ada', ada.pair)
  const before = (await phone.next('reads')).reads
  expect(before.find((one) => one.channel === general)).toMatchObject({ unread: 2, tagged: 2 })
  // One room, read from its menu: up to its last message, whatever number is sent.
  phone.send({ t: 'read', channel: general, upTo: Number.MAX_SAFE_INTEGER })
  expect(await ada.next('read', (one) => one.channel === general)).toMatchObject({ unread: 0, tagged: 0 })
  // All of them.
  ada.send({ t: 'readall' })
  const after = (await phone.next('reads')).reads
  expect(after.every((one) => one.unread === 0 && one.tagged === 0)).toBe(true)
  expect(after.find((one) => one.channel === raid)?.unread).toBe(0)
  await server.stop()
})

test('a page around a message: it in the middle, what came before and after, and back to the present', async () => {
  const server = start({ port: 0, data: folder(), quiet: true })
  const ada = await person(server.port, 'Ada')
  const general = textOf(ada.welcome)
  const ids: number[] = []
  for (let i = 1; i <= 120; i++) ids.push(server.store.write(general, ada.me, `ligne ${i}`).id)
  const target = ids[59]!
  ada.send({ t: 'history', channel: general, around: target })
  const page = await ada.next('history', (one) => one.around === target)
  const at = page.messages.findIndex((one) => one.id === target)
  expect(at).toBe(24)
  expect(page.messages).toHaveLength(50)
  expect(page.messages.map((one) => one.id)).toEqual(ids.slice(35, 85))
  expect(page).toMatchObject({ more: true, newer: true })
  // Toward the present, page after page.
  ada.send({ t: 'history', channel: general, after: page.messages.at(-1)!.id })
  const next = await ada.next('history', (one) => one.after === ids[84])
  expect(next.messages.map((one) => one.id)).toEqual(ids.slice(85, 120))
  expect(next.newer).toBe(false)
  // Near the start: nothing older.
  ada.send({ t: 'history', channel: general, around: ids[2]! })
  expect(await ada.next('history', (one) => one.around === ids[2])).toMatchObject({ more: false, newer: true })
  // A deleted message: an empty page.
  ada.send({ t: 'unsay', message: target } as ClientMessage)
  await ada.next('unsaid')
  ada.send({ t: 'history', channel: general, around: target })
  expect((await ada.next('history', (one) => one.around === target)).messages).toEqual([])
  await server.stop()
})

test('search: exact words, filters, only the texts one may read, nothing left of a message taken back', async () => {
  const server = start({ port: 0, data: folder(), quiet: true })
  const ada = await person(server.port, 'Ada')
  const ben = await person(server.port, 'Ben')
  const general = textOf(ada.welcome)
  const secretText = server.store.createChannel('Secret', 'text').id
  server.store.setRoomBanned(secretText, ben.me, true)
  const said = (who: string, channel: string, text: string) => server.store.write(channel, who, text)
  said(ben.me, general, 'Ma pierre de foyer est prête')
  said(ada.me, general, 'Le gutter est bouché')
  const gut = said(ada.me, general, 'Un GUT, pas plus')
  said(ada.me, general, 'Élève modèle')
  said(ada.me, secretText, 'pierre de foyer secrète')
  said(ben.me, general, 'regarde https://exemple.fr')
  const find = async (who: typeof ada, q: string) => {
    who.send({ t: 'search', q } as ClientMessage)
    return await who.next('found', (one) => one.q === q)
  }
  const texts = (found: { messages: { text: string }[] }) => found.messages.map((one) => one.text)
  // Quoted exact word: « "gut" » never brings « gutter »; unquoted « gut » prefix-matches both.
  expect(texts(await find(ada, '"gut"'))).toEqual(['Un GUT, pas plus'])
  expect(texts(await find(ada, 'gut'))).toEqual(['Un GUT, pas plus', 'Le gutter est bouché'])
  expect(texts(await find(ada, 'eleve'))).toEqual(['Élève modèle'])
  // A phrase, from someone, in French or English; the latest first.
  expect(texts(await find(ada, '"pierre de foyer"'))).toEqual(['pierre de foyer secrète', 'Ma pierre de foyer est prête'])
  expect(texts(await find(ada, '"pierre de foyer" de:Ben'))).toEqual(['Ma pierre de foyer est prête'])
  expect(texts(await find(ada, '"pierre de foyer" from:ben'))).toEqual(['Ma pierre de foyer est prête'])
  expect(texts(await find(ada, 'foyer dans:Secret'))).toEqual(['pierre de foyer secrète'])
  expect(texts(await find(ada, 'avec:lien'))).toEqual(['regarde https://exemple.fr'])
  expect((await find(ada, '"pierre de foyer"')).words).toEqual(['pierre de foyer'])
  const today = new Date()
  const day = `${today.getFullYear()}-${today.getMonth() + 1}-${today.getDate()}`
  expect(texts(await find(ada, `"gut" pendant:${day}`))).toEqual(['Un GUT, pas plus'])
  expect(texts(await find(ada, `"gut" avant:${day}`))).toEqual([])
  // A room's text is not searched by who may not enter it (banned from it).
  expect(texts(await find(ben, '"pierre de foyer"'))).toEqual(['Ma pierre de foyer est prête'])
  // Taken back: gone from search too.
  ada.send({ t: 'unsay', message: gut.id } as ClientMessage)
  await ada.next('unsaid')
  expect(texts(await find(ada, '"gut"'))).toEqual([])
  // Edited: the new words are found, the old ones not.
  ada.send({ t: 'edit', message: (await find(ada, 'gutter')).messages[0]!.id, text: 'Le tuyau est bouché' } as ClientMessage)
  await ada.next('edited')
  expect(texts(await find(ada, 'gutter'))).toEqual([])
  expect(texts(await find(ada, 'tuyau'))).toEqual(['Le tuyau est bouché'])
  await server.stop()
})

test('search indexes attachment filenames, alt text, embeds, emoji channel names, and backfills existing DBs', async () => {
  const dir = folder()
  const server = start({ port: 0, data: dir, quiet: true })
  const ada = await person(server.port, 'Ada')
  const emojiCh = server.store.createChannel('🌴général', 'text').id
  const docMsg = server.store.write(emojiCh, ada.me, '', [
    { id: 'f-doc1', name: 'mon_doc_v2.pdf', type: 'application/pdf', size: 2048, width: 0, height: 0, alt: 'Accord contributeur' },
  ])
  const camelMsg = server.store.write(emojiCh, ada.me, 'voilà', [
    { id: 'f-doc2', name: 'myRoadmap.md', type: 'text/markdown', size: 512, width: 0, height: 0 },
  ])
  const hookMsg = server.store.writeWebhookMessage(emojiCh, 'wh-doc', 'DocsBot', '#5B6CFA', '', [
    { title: 'Architecture_Spec', description: 'Guide de déploiement' },
  ])

  const find = async (q: string) => {
    ada.send({ t: 'search', q } as ClientMessage)
    return await ada.next('found', (one) => one.q === q)
  }
  const ids = (found: { messages: { id: number }[] }) => found.messages.map((one) => one.id)

  // Attachment filenames with empty text, compound underscores, camelCase, alt text, and embed titles are all searchable.
  expect(ids(await find('doc'))).toEqual([docMsg.id])
  expect(ids(await find('mon_doc_v2.pdf'))).toEqual([docMsg.id])
  expect(ids(await find('accord'))).toEqual([docMsg.id])
  expect(ids(await find('roadmap'))).toEqual([camelMsg.id])
  expect(ids(await find('deploiement'))).toEqual([hookMsg.id])
  // Emoji-prefixed channel name matches `dans:general` without typing the emoji.
  expect(ids(await find('roadmap dans:general'))).toEqual([camelMsg.id])
  // Punctuation-only query never throws and returns empty cleanly.
  expect(ids(await find('---'))).toEqual([])

  // Simulate upgrading an older DB (clearing `messages_fts_v2` and `search_meta`) and confirm startup backfills FTS cleanly.
  server.store.db.exec("UPDATE messages SET search_meta = ''")
  server.store.db.exec("DELETE FROM settings WHERE key = 'messages_fts_v2'")
  await server.stop()

  const restarted = start({ port: 0, data: dir, quiet: true })
  const ada2 = await person(restarted.port, 'Ada')
  ada2.send({ t: 'search', q: 'roadmap' } as ClientMessage)
  const afterRestart = await ada2.next('found', (one) => one.q === 'roadmap')
  expect(afterRestart.messages.map((m) => m.id)).toEqual([camelMsg.id])
  await restarted.stop()
})

test('search filters: mentions, pinned, video, audio, embed, and sort newest/oldest', async () => {
  const server = start({ port: 0, data: folder(), quiet: true })
  const ada = await person(server.port, 'Ada')
  const ben = await person(server.port, 'Ben')
  const room = server.store.channels().find((c) => c.kind === 'voice')!.id
  const general = textOf(ada.welcome)

  const m1 = server.store.write(general, ada.me, 'Salut @Ben, premier message')
  const m2 = server.store.write(general, ben.me, 'Pas une mention: Ben et @Benoit')
  const m3 = server.store.write(general, ada.me, 'Vidéo de raid', [{ id: 'f-vid', name: 'raid.mp4', type: 'video/mp4', size: 1234, width: 0, height: 0 }])
  const m4 = server.store.write(general, ada.me, 'Note vocale', [{ id: 'f-aud', name: 'note.ogg', type: 'audio/ogg', size: 456, width: 0, height: 0 }])
  const m5 = server.store.writeWebhookMessage(general, 'wh-1', 'DeployBot', '#5B6CFA', 'Release v2', [{ title: 'Release', description: 'Deployed' }])
  const m6 = server.store.write(general, ben.me, 'Encore @Ben, dernier message')
  server.store.addPin(room, m1.id)
  server.store.addPin(room, m5.id)

  const find = async (q: string, opts?: { sort?: 'newest' | 'oldest'; before?: number }) => {
    ada.send({ t: 'search', q, ...opts } as ClientMessage)
    return await ada.next('found', (one) => one.q === q && (opts?.sort ? one.sort === opts.sort : true))
  }
  const ids = (found: { messages: { id: number }[] }) => found.messages.map((one) => one.id)

  // mentions / mentionne: exact @Ben boundary (never plain "Ben" or "@Benoit").
  expect(ids(await find('mentions:Ben'))).toEqual([m6.id, m1.id])
  expect(ids(await find('mentionne:@ben'))).toEqual([m6.id, m1.id])
  expect(ids(await find('mentions:Ben', { sort: 'oldest' }))).toEqual([m1.id, m6.id])

  // pinned / épinglé / epingle (true and false).
  expect(ids(await find('pinned:true'))).toEqual([m5.id, m1.id])
  expect(ids(await find('épinglé:oui'))).toEqual([m5.id, m1.id])
  expect(ids(await find('epingle:oui', { sort: 'oldest' }))).toEqual([m1.id, m5.id])
  const unpinned = ids(await find('épinglé:non'))
  expect(unpinned).not.toContain(m1.id)
  expect(unpinned).not.toContain(m5.id)
  expect(unpinned).toContain(m2.id)
  expect(unpinned).toContain(m3.id)

  // has:video, has:audio, has:embed (FR & EN).
  expect(ids(await find('has:video'))).toEqual([m3.id])
  expect(ids(await find('avec:vidéo'))).toEqual([m3.id])
  expect(ids(await find('avec:video'))).toEqual([m3.id])
  expect(ids(await find('has:audio'))).toEqual([m4.id])
  expect(ids(await find('avec:audio'))).toEqual([m4.id])
  expect(ids(await find('has:embed'))).toEqual([m5.id])
  expect(ids(await find('avec:embed'))).toEqual([m5.id])

  // Sort order newest vs oldest + pagination cursor in both orders.
  expect(ids(await find('de:Ada', { sort: 'newest' }))).toEqual([m4.id, m3.id, m1.id])
  expect(ids(await find('de:Ada', { sort: 'oldest' }))).toEqual([m1.id, m3.id, m4.id])
  expect(ids(await find('de:Ada', { sort: 'newest', before: m4.id }))).toEqual([m3.id, m1.id])
  expect(ids(await find('de:Ada', { sort: 'oldest', before: m1.id }))).toEqual([m3.id, m4.id])

  await server.stop()
})

test('pins: up to 50 a room, the latest first, one taken off, a message taken back unpinned', async () => {
  const server = start({ port: 0, data: folder(), quiet: true })
  const ada = await person(server.port, 'Ada')
  const voiceRoom = server.store.createChannel('Raid', 'voice').id
  const text = server.store.createChannel('Raid', 'text').id
  server.store.setRoomOwner(voiceRoom, ada.me)
  server.store.setRoomOwner(text, ada.me)
  const ids = Array.from({ length: 52 }, (_, i) => server.store.write(text, ada.me, `ligne ${i}`).id)
  // Voice rooms have no text chat and cannot hold message pins.
  ada.send({ t: 'roomcfg', channel: voiceRoom, pin: ids[0]! })
  expect((await ada.next('error')).code).toBe('bad')
  const pinsNow = () => server.store.channel(text)!.pins ?? []
  // 49 pinned already (pinned one after the other), the 50th by asking.
  for (const id of ids.slice(0, 49)) { server.store.addPin(text, id); await Bun.sleep(2) }
  ada.send({ t: 'roomcfg', channel: text, pin: ids[49]! })
  await ada.next('channels', () => pinsNow()[0] === ids[49])
  expect(pinsNow()).toHaveLength(50)
  expect(pinsNow()[0]).toBe(ids[49]!)
  expect(server.store.channel(text)!.pinnedMsg).toBe(ids[49]!)
  // Written in the text: « Ada pinned a message », its reply the line pinned.
  const pinLine = (await ada.next('message', (m) => m.message.event?.kind === 'pin')).message
  expect(pinLine.event).toEqual({ kind: 'pin', target: 'Ada' })
  expect(pinLine.reply?.id).toBe(ids[49]!)
  expect(pinLine.text).toBe('Ada a épinglé un message.')
  // A pin line itself cannot be pinned; pinned again, no second line.
  ada.send({ t: 'roomcfg', channel: text, pin: pinLine.id })
  expect((await ada.next('error')).code).toBe('bad')
  ada.send({ t: 'roomcfg', channel: text, pin: ids[49]! })
  await ada.next('channels')
  // The 51st is refused.
  ada.send({ t: 'roomcfg', channel: text, pin: ids[50]! })
  expect((await ada.next('error')).code).toBe('pins_max')
  // One taken off; then there is room again.
  ada.send({ t: 'roomcfg', channel: text, unpin: ids[10]! })
  await ada.next('channels', () => pinsNow().length === 49)
  expect(pinsNow()).not.toContain(ids[10]!)
  ada.send({ t: 'roomcfg', channel: text, pin: ids[50]! })
  await ada.next('channels', () => pinsNow()[0] === ids[50])
  // `pin: null` takes off the latest, as before there were more.
  ada.send({ t: 'roomcfg', channel: text, pin: null })
  await ada.next('channels', () => pinsNow()[0] === ids[49])
  // A message taken back is unpinned with it.
  ada.send({ t: 'unsay', message: ids[49]! } as ClientMessage)
  await ada.next('channels', () => pinsNow()[0] === ids[48])
  expect(pinsNow()).toHaveLength(48)
  // The list, to show them: the latest pinned first.
  ada.send({ t: 'pins', channel: text } as ClientMessage)
  const listed = await ada.next('pins')
  expect(listed.messages.map((one) => one.id)).toEqual(pinsNow())
  expect(listed.messages[0]!.text).toBe('ligne 48')
  await server.stop()
})

test('a reply tells the one it answers, as a tag does, unless « @ prévenir » was turned off', async () => {
  const server = start({ port: 0, data: folder(), quiet: true })
  const ada = await person(server.port, 'Ada')
  const general = textOf(ada.welcome)
  await ada.next('reads')
  ada.send({ t: 'say', channel: general, text: 'on joue ce soir ?' })
  const asked = await ada.next('message')
  const ben = await person(server.port, 'Ben')
  ben.send({ t: 'say', channel: general, text: 'ça me va', reply: asked.message.id })
  const loud = await ada.next('message', (one) => one.message.text === 'ça me va')
  expect(loud.message.reply?.author).toBe(ada.me)
  expect(loud.message.quiet).toBeUndefined()
  ben.send({ t: 'say', channel: general, text: 'moi aussi', reply: asked.message.id, quiet: true })
  expect((await ada.next('message', (one) => one.message.text === 'moi aussi')).message.quiet).toBe(true)
  // « quiet » without a reply means nothing.
  ben.send({ t: 'say', channel: general, text: 'rien', quiet: true })
  expect((await ada.next('message', (one) => one.message.text === 'rien')).message.quiet).toBeUndefined()
  // Her phone: three new, the loud reply counts as a tag, the quiet one does not.
  const phone = await person(server.port, 'Ada', ada.pair)
  expect((await phone.next('reads')).reads.find((one) => one.channel === general)).toMatchObject({ unread: 3, tagged: 1 })
  // Kept in the history.
  expect(server.store.history(general).messages.find((one) => one.text === 'moi aussi')?.quiet).toBe(true)
  await server.stop()
})

test('standalone text channels (#texte) support roomcfg, pins, topic, and slowmode', async () => {
  const server = start({ port: 0, data: folder(), quiet: true })
  const ada = await person(server.port, 'Ada')
  await ada.next('reads')
  const ben = await person(server.port, 'Ben')
  await ben.next('reads')

  // Create a standalone text-only channel (no paired voice room) owned by Ada.
  const textCh = server.store.createChannel('annonces', 'text').id
  server.store.setRoomOwner(textCh, ada.me)

  // Topic works on standalone text channels.
  ada.send({ t: 'topic', channel: textCh, topic: 'Infos importantes' })
  await ada.next('channels', (m) => m.channels.find((c) => c.id === textCh)?.topic === 'Infos importantes')
  expect(server.store.channel(textCh)?.topic).toBe('Infos importantes')

  // roomcfg: readonly on standalone text channel.
  ada.send({ t: 'roomcfg', channel: textCh, readonly: true })
  await ada.next('channels', (m) => m.channels.find((c) => c.id === textCh)?.readonly === true)

  // Ben cannot write while readonly is enabled.
  ben.send({ t: 'say', channel: textCh, text: 'coucou' })
  expect((await ben.next('error')).code).toBe('readonly')

  // Turn off readonly.
  ada.send({ t: 'roomcfg', channel: textCh, readonly: false })
  await ada.next('channels', (m) => !m.channels.find((c) => c.id === textCh)?.readonly)

  // Ben writes again.
  ben.send({ t: 'say', channel: textCh, text: 'premier message' })
  const first = await ben.next('message', (m) => m.message.channel === textCh && m.message.text === 'premier message')

  // Pinning, listing pins, and unpinning work on standalone text channels.
  ada.send({ t: 'roomcfg', channel: textCh, pin: first.message.id })
  await ada.next('channels', (m) => m.channels.find((c) => c.id === textCh)?.pins?.includes(first.message.id) === true)

  ada.send({ t: 'pins', channel: textCh })
  const listed = await ada.next('pins')
  expect(listed.channel).toBe(textCh)
  expect(listed.messages.map((m) => m.id)).toEqual([first.message.id])

  ada.send({ t: 'roomcfg', channel: textCh, unpin: first.message.id })
  await ada.next('channels', (m) => (m.channels.find((c) => c.id === textCh)?.pins ?? []).length === 0)

  await server.stop()
})

test('mark as unread rewinds the read cursor and syncs across devices', async () => {
  const server = start({ port: 0, data: folder(), quiet: true })
  const ada = await person(server.port, 'Ada')
  const general = textOf(ada.welcome)
  await ada.next('reads')
  const phone = await person(server.port, 'Ada', ada.pair)
  await phone.next('reads')
  const ben = await person(server.port, 'Ben')
  await ben.next('reads')

  ben.send({ t: 'say', channel: general, text: 'un' })
  const m1 = await ada.next('message', (m) => m.message.text === 'un')
  ben.send({ t: 'say', channel: general, text: 'deux' })
  const m2 = await ada.next('message', (m) => m.message.text === 'deux')
  ben.send({ t: 'say', channel: general, text: 'trois' })
  const m3 = await ada.next('message', (m) => m.message.text === 'trois')

  // Read everything up to m3.
  ada.send({ t: 'read', channel: general, upTo: m3.message.id })
  expect(await ada.next('read')).toMatchObject({ channel: general, upTo: m3.message.id, unread: 0 })
  expect(await phone.next('read')).toMatchObject({ channel: general, upTo: m3.message.id, unread: 0 })

  // Without rewind: true, a lower upTo does NOT rewind.
  ada.send({ t: 'read', channel: general, upTo: m1.message.id - 1 })
  expect(await ada.next('read')).toMatchObject({ channel: general, upTo: m3.message.id, unread: 0 })
  expect(await phone.next('read')).toMatchObject({ channel: general, upTo: m3.message.id, unread: 0 })

  // With rewind: true, cursor rewinds to m2.id - 1 (leaving m2 & m3 unread = 2) on both devices.
  ada.send({ t: 'read', channel: general, upTo: m2.message.id - 1, rewind: true })
  expect(await ada.next('read')).toMatchObject({ channel: general, upTo: m2.message.id - 1, unread: 2, rewind: true })
  expect(await phone.next('read')).toMatchObject({ channel: general, upTo: m2.message.id - 1, unread: 2, rewind: true })

  // Persisted across reconnects.
  const tablet = await person(server.port, 'Ada', ada.pair)
  expect((await tablet.next('reads')).reads.find((one) => one.channel === general)).toMatchObject({
    upTo: m2.message.id - 1,
    unread: 2,
  })

  await server.stop()
})
