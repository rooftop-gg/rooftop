// Writing: what is kept, pictures and files, emojis, edits, deletions, replies, mentions.
import { afterAll, expect, setDefaultTimeout, test } from 'bun:test'
import { rmSync } from 'node:fs'
import { start } from '../../host/start'
import { adminKey, DOT, folder, folders, pass, passKey, person, post } from './kit'

// These start real servers: on a busy machine five seconds is not a failure, and this gate holds a deploy.
setDefaultTimeout(60_000)

afterAll(() => { for (const dir of folders) rmSync(dir, { recursive: true, force: true }) })

test('what is written is kept, and read back in pages', async () => {
  const data = folder()
  let server = start({ port: 0, data, quiet: true })
  const ada = await person(server.port, 'Ada')
  const welcome = await ada.next('welcome')
  const general = welcome.channels.find((channel) => channel.kind === 'text')!.id
  ada.send({ t: 'say', channel: general, text: '  line 1  ' })
  expect((await ada.next('message')).message).toMatchObject({ text: 'line 1', name: 'Ada', author: welcome.me })
  for (let index = 2; index <= 60; index += 1) server.store.write(general, welcome.me, `line ${index}`)
  await server.stop()
  server = start({ port: 0, data, quiet: true })
  const again = await person(server.port, 'Ada', { pair: ada.pair })
  await again.next('welcome')
  again.send({ t: 'history', channel: general })
  const latest = await again.next('history')
  expect(latest.messages).toHaveLength(50)
  expect(latest.messages.at(-1)!.text).toBe('line 60')
  expect(latest.more).toBe(true)
  again.send({ t: 'history', channel: general, before: latest.messages[0]!.id })
  const older = await again.next('history')
  expect(older.messages.map((message) => message.text)).toEqual(Array.from({ length: 10 }, (_, index) => `line ${index + 1}`))
  expect(older.more).toBe(false)
  await server.stop()
})

test('a picture is kept for a connected member only, and only if it is one', async () => {
  const server = start({ port: 0, data: folder(), quiet: true })
  const ada = await person(server.port, 'Ada')
  const token = (await ada.next('welcome')).upload!
  expect((await post(server.port, null, DOT)).status).toBe(401)
  expect((await post(server.port, 'made-up', DOT)).status).toBe(401)
  expect((await post(server.port, token, '<script>alert(1)</script>')).status).toBe(415)
  const kept = await post(server.port, token, DOT, '?w=640&h=360')
  expect(kept.status).toBe(200)
  const ref = (await kept.json()) as { id: string; type: string; width: number; height: number }
  expect(ref).toMatchObject({ type: 'image/png', width: 640, height: 360 })
  // The same bytes again are the same picture.
  expect(((await (await post(server.port, token, DOT)).json()) as { id: string }).id).toBe(ref.id)
  const served = await fetch(`http://localhost:${server.port}/files/${ref.id}`)
  expect(served.headers.get('content-type')).toBe('image/png')
  expect(served.headers.get('x-content-type-options')).toBe('nosniff')
  expect(served.headers.get('access-control-allow-origin')).toBe('*')
  expect(new Uint8Array(await served.arrayBuffer())).toEqual(new Uint8Array(DOT))
  expect((await fetch(`http://localhost:${server.port}/files/../rooftop.db`)).status).toBe(404)
  // Once the connection is gone, so is its right to post.
  ada.socket.close()
  await new Promise((resolve) => setTimeout(resolve, 100))
  expect((await post(server.port, token, DOT)).status).toBe(401)
  await server.stop()
})

test('a message carries pictures, and a made-up one is refused', async () => {
  const server = start({ port: 0, data: folder(), quiet: true })
  const ada = await person(server.port, 'Ada')
  const welcome = await ada.next('welcome')
  const general = welcome.channels.find((channel) => channel.kind === 'text')!.id
  const ref = (await (await post(server.port, welcome.upload!, DOT, '?w=1&h=1')).json()) as { id: string }
  ada.send({ t: 'say', channel: general, text: '', files: [ref.id] })
  expect((await ada.next('message')).message.files).toEqual([{ id: ref.id, type: 'image/png', width: 1, height: 1, size: DOT.length }])
  // Its name is its sender's word, in this message only: the same bytes sent again say nothing of it.
  ada.send({ t: 'say', channel: general, text: '', files: [ref.id], fileMeta: { [ref.id]: { name: 'toit.heic' } } })
  expect((await ada.next('message')).message.files?.[0]?.name).toBe('toit.png')
  ada.send({ t: 'say', channel: general, text: '', files: [ref.id] })
  expect((await ada.next('message')).message.files?.[0]?.name).toBeUndefined()
  ada.send({ t: 'say', channel: general, text: 'look', files: ['0'.repeat(32)] })
  expect((await ada.next('error')).code).toBe('bad')
  ada.send({ t: 'say', channel: general, text: '' })
  expect((await ada.next('error')).code).toBe('bad')
  expect(server.store.history(general).messages[0]!.files).toHaveLength(1)
  await server.stop()
})

test('a room message carries PDFs and safe documents, rejects unsafe formats, and keeps avatars picture-only', async () => {
  const server = start({ port: 0, data: folder(), quiet: true })
  const ada = await person(server.port, 'Ada', { admin: adminKey(server) })
  const welcome = await ada.next('welcome')
  const general = welcome.channels.find((channel) => channel.kind === 'text')!.id
  const token = welcome.upload!
  // Unsafe HTML/SVG/EXE rejected even with a filename.
  expect((await post(server.port, token, '<script>alert(1)</script>', '?name=evil.html')).status).toBe(415)
  expect((await post(server.port, token, '<svg></svg>', '?name=icon.svg')).status).toBe(415)
  expect((await post(server.port, token, new Uint8Array([0x4d, 0x5a, 0x90, 0x00]), '?name=run.exe')).status).toBe(415)
  // PDF accepted with filename and size, served as attachment.
  const pdf = new TextEncoder().encode('%PDF-1.7\n1 0 obj <<>> endobj\n%%EOF\n')
  const kept = await post(server.port, token, pdf, '?name=guide.pdf')
  expect(kept.status).toBe(200)
  const ref = await kept.json() as { id: string; type: string; name: string; size: number }
  expect(ref).toMatchObject({ type: 'application/pdf', name: 'guide.pdf', size: pdf.length })
  ada.send({ t: 'say', channel: general, text: '', files: [ref.id] })
  expect((await ada.next('message')).message.files).toEqual([{ id: ref.id, type: 'application/pdf', width: 0, height: 0, name: 'guide.pdf', size: pdf.length }])
  expect(server.store.history(general).messages[0]!.files).toEqual([{ id: ref.id, type: 'application/pdf', width: 0, height: 0, name: 'guide.pdf', size: pdf.length }])
  const served = await fetch(`http://localhost:${server.port}/files/${ref.id}`)
  expect(served.headers.get('content-type')).toBe('application/pdf')
  expect(served.headers.get('content-disposition')).toContain('attachment;')
  expect(served.headers.get('content-disposition')).toContain('guide.pdf')
  expect(served.headers.get('x-content-type-options')).toBe('nosniff')
  expect(served.headers.get('content-security-policy')).toContain('sandbox')
  // A PDF cannot be used as an avatar or server icon.
  ada.send({ t: 'avatar', file: ref.id })
  expect((await ada.next('error')).code).toBe('bad')
  ada.send({ t: 'server', icon: ref.id })
  expect((await ada.next('error')).code).toBe('bad')
  // Antivirus / static threat scanner blocks EICAR and PDF JavaScript payloads.
  const eicar = 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$' + 'EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*'
  expect((await post(server.port, token, eicar, '?name=test.txt')).status).toBe(422)
  expect((await post(server.port, token, '%PDF-1.7\n1 0 obj << /S /JavaScript >> endobj\n%%EOF\n', '?name=bad.pdf')).status).toBe(422)
  // Each refusal has its code: the apps say their own words from it.
  const why = async (bytes: Uint8Array | string, query: string): Promise<unknown> => { const said = await post(server.port, token, bytes, query); return [said.status, ((await said.json()) as { code?: string }).code] }
  expect(await why(eicar, '?name=test.txt')).toEqual([422, 'malware'])
  expect(await why(new Uint8Array([0x4d, 0x5a, 0x90, 0x00, 0xff]), '?name=run.exe')).toEqual([415, 'file_type_unsupported'])
  expect(await why('', '?name=empty.txt')).toEqual([400, 'file_empty'])
  const clamd = process.env.ROOFTOP_CLAMD
  process.env.ROOFTOP_CLAMD = '/nowhere/clamd.ctl'
  try { expect(await why('hello', '?name=ok.txt')).toEqual([503, 'scan_unavailable']) } finally {
    if (clamd === undefined) delete process.env.ROOFTOP_CLAMD
    else process.env.ROOFTOP_CLAMD = clamd
  }
  await server.stop()
})

test('an emoji under a message is put, counted for everyone, and taken back', async () => {
  const server = start({ port: 0, data: folder(), quiet: true })
  const [ada, ben] = await Promise.all([person(server.port, 'Ada'), person(server.port, 'Ben')])
  const [a, b] = await Promise.all([ada.next('welcome'), ben.next('welcome')])
  const general = a.channels.find((channel) => channel.kind === 'text')!.id
  ada.send({ t: 'say', channel: general, text: 'pizza tonight?' })
  const said = (await ben.next('message')).message
  ben.send({ t: 'react', message: said.id, emoji: '🍕' })
  expect((await ada.next('reactions')).reactions).toEqual([{ emoji: '🍕', by: [b.me] }])
  ada.send({ t: 'react', message: said.id, emoji: '🍕' })
  expect((await ben.next('reactions', (message) => message.reactions[0]?.by.length === 2)).reactions).toEqual([{ emoji: '🍕', by: [b.me, a.me] }])
  expect(server.store.history(general).messages[0]!.reactions).toEqual([{ emoji: '🍕', by: [b.me, a.me] }])
  ben.send({ t: 'react', message: said.id, emoji: '🍕' })
  expect((await ada.next('reactions', (message) => message.reactions[0]?.by.length === 1)).reactions).toEqual([{ emoji: '🍕', by: [a.me] }])
  ben.send({ t: 'react', message: said.id, emoji: 'lol' })
  expect((await ben.next('error')).code).toBe('bad')
  ben.send({ t: 'react', message: 999, emoji: '👍' })
  expect((await ben.next('error')).code).toBe('bad')
  await server.stop()
})

test('writing is told to the others, a photo and a server icon to everyone', async () => {
  const server = start({ port: 0, data: folder(), quiet: true })
  const key = adminKey(server)
  const ada = await person(server.port, 'Ada', { admin: key })
  const ben = await person(server.port, 'Ben')
  const [a, b] = await Promise.all([ada.next('welcome'), ben.next('welcome')])
  const general = a.channels.find((channel) => channel.kind === 'text')!.id
  ada.send({ t: 'typing', channel: general })
  expect(await ben.next('typing')).toMatchObject({ channel: general, member: a.me })
  await new Promise((resolve) => setTimeout(resolve, 80))
  expect(ada.inbox.some((message) => message.t === 'typing')).toBe(false)
  const ref = (await (await post(server.port, b.upload!, DOT)).json()) as { id: string }
  ben.send({ t: 'avatar', file: ref.id })
  expect((await ada.next('member', (message) => message.member.id === b.me && !!message.member.avatar)).member.avatar).toBe(ref.id)
  ben.send({ t: 'avatar', file: 'nothing' })
  expect((await ben.next('error')).code).toBe('bad')
  ben.send({ t: 'server', icon: ref.id })
  expect((await ben.next('error')).code).toBe('forbidden')
  ada.send({ t: 'server', icon: ref.id })
  expect((await ben.next('info')).info).toMatchObject({ name: 'My server', icon: ref.id })
  ada.send({ t: 'server', name: 'Night Shift' })
  expect((await ben.next('info')).info).toMatchObject({ name: 'Night Shift', icon: ref.id })
  ben.send({ t: 'avatar', file: null })
  expect((await ada.next('member', (message) => message.member.id === b.me && !message.member.avatar)).member.avatar).toBeUndefined()
  await server.stop()
})

test('an author edits their own message: everyone sees the new words and the mark, live and in history; nobody else may', async () => {
  const data = folder()
  const server = start({ port: 0, data, quiet: true })
  const key = adminKey(server)
  const ada = await person(server.port, 'Ada', { admin: key })
  const ben = await person(server.port, 'Ben')
  const [a] = await Promise.all([ada.next('welcome'), ben.next('welcome')])
  const general = a.channels.find((channel) => channel.kind === 'text')!.id
  ben.send({ t: 'say', channel: general, text: 'helo' })
  const said = (await ada.next('message')).message
  ada.send({ t: 'say', channel: general, text: 'typo above', reply: said.id })
  const reply = (await ben.next('message', (m) => m.message.text === 'typo above')).message
  // Not the author, even an admin: refused, nothing changes.
  ada.send({ t: 'edit', message: said.id, text: 'hacked' })
  expect((await ada.next('error')).code).toBe('forbidden')
  // No such message, empty words, too many words: refused.
  ben.send({ t: 'edit', message: 999_999, text: 'x' })
  expect((await ben.next('error')).code).toBe('bad')
  ben.send({ t: 'edit', message: said.id, text: '   ' })
  expect((await ben.next('error')).code).toBe('bad')
  ben.send({ t: 'edit', message: said.id, text: 'x'.repeat(4001) })
  expect((await ben.next('error')).code).toBe('bad')
  // A wizz line is not words to edit.
  const wizz = server.store.write(general, said.author, '!', [], undefined, 'wizz')
  ben.send({ t: 'edit', message: wizz.id, text: 'words' })
  expect((await ben.next('error')).code).toBe('bad')
  // The author: everyone who reads the room gets the whole message, with when it was edited.
  ben.send({ t: 'edit', message: said.id, text: '  hello  ' })
  const seen = await ada.next('edited')
  expect(seen.channel).toBe(general)
  expect(seen.message).toMatchObject({ id: said.id, author: said.author, text: 'hello', at: said.at })
  expect(typeof seen.message.edited).toBe('number')
  expect((await ben.next('edited')).message.text).toBe('hello')
  // History, here and after a restart, replays the new words with the mark; a reply quotes the new words.
  const check = (messages: { id: number; text: string; edited?: number; reply?: { text: string } }[]): void => {
    expect(messages.find((m) => m.id === said.id)).toMatchObject({ text: 'hello', edited: seen.message.edited })
    expect(messages.find((m) => m.id === reply.id)?.reply?.text).toBe('hello')
    expect(messages.find((m) => m.id === reply.id)?.edited).toBeUndefined()
  }
  ada.send({ t: 'history', channel: general })
  check((await ada.next('history')).messages)
  await server.stop()
  const again = start({ port: 0, data, quiet: true })
  check(again.store.history(general).messages)
  await again.stop()
})

test('a message taken back is gone for good: history no longer has it, its reactions go, and a reply to it says so', async () => {
  const data = folder()
  const server = start({ port: 0, data, quiet: true })
  const ada = await person(server.port, 'Ada')
  const ben = await person(server.port, 'Ben')
  const [a] = await Promise.all([ada.next('welcome'), ben.next('welcome')])
  const general = a.channels.find((channel) => channel.kind === 'text')!.id
  ada.send({ t: 'say', channel: general, text: 'oops' })
  const said = (await ben.next('message')).message
  ben.send({ t: 'react', message: said.id, emoji: '😂' })
  await ada.next('reactions')
  ben.send({ t: 'say', channel: general, text: 'lol', reply: said.id })
  const reply = (await ada.next('message', (m) => m.message.text === 'lol')).message
  ada.send({ t: 'unsay', message: 999_999 })
  expect((await ada.next('error')).code).toBe('bad')
  ada.send({ t: 'unsay', message: said.id })
  expect(await ben.next('unsaid')).toEqual({ t: 'unsaid', channel: general, message: said.id })
  expect(server.store.reactionsOf([said.id]).size).toBe(0)
  await server.stop()
  const again = start({ port: 0, data, quiet: true })
  const { messages } = again.store.history(general)
  expect(messages.map((m) => m.id)).toEqual([reply.id])
  expect(messages[0]!.reply).toMatchObject({ id: said.id, gone: true })
  await again.stop()
})

test('replies in a room: hydrate quoted message, ignore cross-channel ids, and mark deleted parents gone', async () => {
  const server = start({ port: 0, data: folder(), quiet: true })
  const ada = await person(server.port, 'Ada', { admin: adminKey(server) })
  const ben = await person(server.port, 'Ben')
  const [a] = await Promise.all([ada.next('welcome'), ben.next('welcome')])
  const general = a.channels.find((c) => c.kind === 'text')!.id
  ada.send({ t: 'channel', op: 'create', name: 'Other', kind: 'text' })
  const chs = await ada.next('channels', (m) => m.channels.some((c) => c.name === 'Other'))
  const other = chs.channels.find((c) => c.name === 'Other')!.id
  ada.send({ t: 'say', channel: other, text: 'other room secret' })
  const foreign = (await ada.next('message', (m) => m.message.channel === other)).message
  ada.send({ t: 'say', channel: general, text: 'first line here' })
  const orig = (await ben.next('message', (m) => m.message.channel === general)).message
  ben.send({ t: 'say', channel: general, text: 'answering you', reply: orig.id })
  const ans = (await ada.next('message', (m) => m.message.text === 'answering you')).message
  expect(ans.reply).toEqual({ id: orig.id, author: a.me, name: 'Ada', text: 'first line here' })
  // Cross-channel reply id is ignored.
  ben.send({ t: 'say', channel: general, text: 'cross?', reply: foreign.id })
  const cross = (await ada.next('message', (m) => m.message.text === 'cross?')).message
  expect(cross.reply).toBeUndefined()
  // Deleting the original marks the reply's parent as gone on reload.
  ada.send({ t: 'unsay', message: orig.id })
  await ben.next('unsaid')
  ben.send({ t: 'history', channel: general })
  const hist = await ben.next('history')
  expect(hist.messages.find((m) => m.id === ans.id)?.reply).toEqual({ id: orig.id, author: '', name: '', text: '', gone: true })
  // Multiline messages preserve newlines and leading bullet indentation verbatim.
  const bullets = '  • 1. Decision : Liquid D1\n  • 2. Fast : Gemma 4'
  ada.send({ t: 'say', channel: general, text: `\r\n${bullets}\r\n` })
  const multi = (await ben.next('message', (m) => m.message.text.includes('Liquid D1'))).message
  expect(multi.text).toBe(bullets)
  await server.stop()
})

test('tellTagged supports @here/@everyone with open-hub anti-spam scoping and RP persona aliases', async () => {
  const FRONT = 'new.tags.test'
  const HUB = 'hub.tags.test'
  const srv = start({
    port: 0,
    data: folder(),
    quiet: true,
    open: true,
    places: 'tags.test',
    main: 'hub',
    accountKey: passKey,
  })
  try {
    const connectHome = async (sub: string, name: string) => {
      const ws = new WebSocket(`ws://127.0.0.1:${srv.port}/api/home`, { headers: { host: FRONT } } as unknown as string[])
      const inbox: Record<string, unknown>[] = []
      const waiters: ((msg: Record<string, unknown>) => void)[] = []
      ws.onmessage = (ev) => {
        const msg = JSON.parse(String(ev.data)) as Record<string, unknown>
        const idx = waiters.findIndex(() => true)
        if (idx >= 0) waiters.shift()!(msg)
        else inbox.push(msg)
      }
      await new Promise<void>((resolve, reject) => { ws.onopen = () => resolve(); ws.onerror = reject })
      const next = (pred: (m: Record<string, unknown>) => boolean, ms = 2500): Promise<Record<string, unknown>> => new Promise((resolve, reject) => {
        const idx = inbox.findIndex(pred)
        if (idx >= 0) return resolve(inbox.splice(idx, 1)[0]!)
        const timer = setTimeout(() => reject(new Error(`${name}: timeout waiting home message`)), ms)
        const poll = (m: Record<string, unknown>) => {
          if (pred(m)) { clearTimeout(timer); resolve(m) }
          else waiters.push(poll)
        }
        waiters.push(poll)
      })
      ws.send(JSON.stringify({ t: 'hello', pass: await pass(sub, name, { aud: FRONT }) }))
      await next((m) => m.t === 'welcome')
      return { ws, next, inbox }
    }

    const adaHome = await connectHome('acc-ada', 'Ada')
    const benHome = await connectHome('acc-ben', 'Ben')
    const eveHome = await connectHome('acc-eve', 'Eve')

    // Whoever is in first owns the place and may make rooms: Ada is let in before the others knock.
    const ada = await person(srv.port, 'Ada', { host: HUB, account: await pass('acc-ada', 'Ada', { aud: HUB }) })
    const aW = await ada.next('welcome')
    const ben = await person(srv.port, 'Ben', { host: HUB, account: await pass('acc-ben', 'Ben', { aud: HUB }) })
    const eve = await person(srv.port, 'Eve', { host: HUB, account: await pass('acc-eve', 'Eve', { aud: HUB }) })
    const [bW, eW] = await Promise.all([ben.next('welcome'), eve.next('welcome')])

    // Ada creates room Raid + its paired text; Ada & Ben join Raid voice, while Eve stays outside.
    ada.send({ t: 'channel', op: 'create', name: 'Raid', kind: 'voice', ephemeral: false })
    const chMsg = await ada.next('channels', (m) => m.channels.some((c) => c.kind === 'voice' && c.name === 'Raid'))
    const raid = chMsg.channels.find((c) => c.kind === 'voice' && c.name === 'Raid')!
    let raidText = chMsg.channels.find((c) => c.kind === 'text' && c.name === 'Raid')
    if (!raidText) {
      ada.send({ t: 'channel', op: 'create', name: 'Raid', kind: 'text' })
      const chMsg2 = await ada.next('channels', (m) => m.channels.some((c) => c.kind === 'text' && c.name === 'Raid'))
      raidText = chMsg2.channels.find((c) => c.kind === 'text' && c.name === 'Raid')!
    }
    ada.send({ t: 'voice', state: { channel: raid.id, muted: false, deafened: false } })
    ben.send({ t: 'voice', state: { channel: raid.id, muted: false, deafened: false } })
    await eve.next('member', (m) => m.member.id === bW.me && m.member.voice?.channel === raid.id)
    expect(aW.me).toBeTruthy()

    // Ben speaks under RP alt persona "Castella" -> tagging @Castella must deliver home `tagged` to Ben!
    ben.send({ t: 'say', channel: raidText.id, text: 'je tank le boss', persona: { id: 'alt-1', name: 'Castella' } })
    await ada.next('message', (m) => m.message.text === 'je tank le boss')
    adaHome.inbox.length = 0; benHome.inbox.length = 0; eveHome.inbox.length = 0

    ada.send({ t: 'say', channel: raidText.id, text: 'gg @Castella !' })
    const benTag = await benHome.next((m) => m.t === 'tagged' && m.text === 'gg @Castella !')
    expect(benTag.from).toBe('Ada')

    // Non-host Ben sends @here on open Hub: pings Ada (in voice), NOT Eve (uninvolved outsider)!
    adaHome.inbox.length = 0; eveHome.inbox.length = 0
    ben.send({ t: 'say', channel: raidText.id, text: 'go pull @here !' })
    const adaTag = await adaHome.next((m) => m.t === 'tagged' && m.text === 'go pull @here !')
    expect(adaTag.from).toBe('Ben')
    await Bun.sleep(100)
    expect(eveHome.inbox.some((m) => m.t === 'tagged')).toBe(false)

    // Non-staff Ben sending @everyone on open Hub stays strictly scoped (never spams outsider Eve)!
    adaHome.inbox.length = 0; eveHome.inbox.length = 0
    ben.send({ t: 'say', channel: raidText.id, text: 'pret @everyone ?' })
    const adaEveryoneTag = await adaHome.next((m) => m.t === 'tagged' && m.text === 'pret @everyone ?')
    expect(adaEveryoneTag.from).toBe('Ben')
    await Bun.sleep(100)
    expect(eveHome.inbox.some((m) => m.t === 'tagged')).toBe(false)

    // Hub Owner Ada sending @everyone on open Hub broadcasts to active Hub members (including Eve)!
    benHome.inbox.length = 0; eveHome.inbox.length = 0
    ada.send({ t: 'say', channel: raidText.id, text: 'pret @everyone !' })
    const benBroadTag = await benHome.next((m) => m.t === 'tagged' && m.text === 'pret @everyone !')
    expect(benBroadTag.from).toBe('Ada')
    const eveBroadTag = await eveHome.next((m) => m.t === 'tagged' && m.text === 'pret @everyone !')
    expect(eveBroadTag.from).toBe('Ada')

    // Outsider Eve who has NEVER joined Raid is NEVER spammed by direct @Eve from Raid on an open Hub!
    eveHome.inbox.length = 0
    ada.send({ t: 'say', channel: raidText.id, text: 'spam inconnu @Eve !' })
    await ben.next('message', (m) => m.message.text === 'spam inconnu @Eve !')
    await Bun.sleep(100)
    expect(eveHome.inbox.some((m) => m.t === 'tagged' && m.text === 'spam inconnu @Eve !')).toBe(false)

    // Once Eve opens/joins Raid text, the server adds Eve to text channel visitors and direct @Eve reaches Eve!
    eve.send({ t: 'history', channel: raidText.id })
    await eve.next('history')
    const afterVisit = await ada.next('channels', (m) => m.channels.some((c) => c.id === raidText.id && c.visitors?.includes(eW.me)))
    expect(afterVisit.channels.find((c) => c.id === raidText.id)?.visitors).toContain(eW.me)
    const eveAfterVisit = await eve.next('channels', (m) => m.channels.some((c) => c.id === raidText.id && c.visitors?.includes(eW.me)))
    expect(eveAfterVisit.channels.find((c) => c.id === raidText.id)?.visitors).toContain(aW.me)

    // Spoofing another member's canonical name as a persona NEVER steals their @Name notifications!
    ben.send({ t: 'say', channel: raidText.id, text: 'je me deguise', persona: { id: 'alt-2', name: 'Eve' } })
    await ada.next('message', (m) => m.message.text === 'je me deguise')
    benHome.inbox.length = 0; eveHome.inbox.length = 0
    ada.send({ t: 'say', channel: raidText.id, text: 'salut @Eve !' })
    const eveRealTag = await eveHome.next((m) => m.t === 'tagged' && m.text === 'salut @Eve !')
    expect(eveRealTag.from).toBe('Ada')
    await Bun.sleep(100)
    expect(benHome.inbox.some((m) => m.t === 'tagged' && m.text === 'salut @Eve !')).toBe(false)

    // Direct @Eve tag STILL reaches Eve even outside voice once Eve has joined the room!
    ben.send({ t: 'say', channel: raidText.id, text: 'viens @Eve !' })
    const eveTag = await eveHome.next((m) => m.t === 'tagged' && m.text === 'viens @Eve !')
    expect(eveTag.from).toBe('Ben')

    // Sender using an active persona: `tagged.from` must show the persona name, NOT stale server nickname!
    eveHome.inbox.length = 0
    ben.send({ t: 'say', channel: raidText.id, text: 'coucou @Eve depuis persona', persona: { id: 'alt-1', name: 'Castella' } })
    const evePersonaTag = await eveHome.next((m) => m.t === 'tagged' && m.text === 'coucou @Eve depuis persona')
    expect(evePersonaTag.from).toBe('Castella')

    // Member renamed locally on server ("OldNick") can STILL be @mentioned by their canonical handle ("Ben")
    // once they have joined/opened the room, even if they have never written there!
    ben.send({ t: 'rename', name: 'OldNick' })
    await ben.next('member', (m) => m.member.id === bW.me && m.member.name === 'OldNick')
    ada.send({ t: 'channel', op: 'create', name: 'FreshRoom', kind: 'text' })
    const freshList = await ada.next('channels', (m) => m.channels.some((c) => c.kind === 'text' && c.name === 'FreshRoom'))
    const freshText = freshList.channels.find((c) => c.kind === 'text' && c.name === 'FreshRoom')!
    expect(freshText.visitors).toEqual([aW.me])
    // Privacy: outsider Eve who never opened FreshRoom sees an empty visitor list, never leaking readers.
    const eveFreshList = await eve.next('channels', (m) => m.channels.some((c) => c.id === freshText.id))
    expect(eveFreshList.channels.find((c) => c.id === freshText.id)?.visitors).toEqual([])
    ben.send({ t: 'history', channel: freshText.id })
    await ben.next('history')
    const freshAfterBen = await ada.next('channels', (m) => m.channels.some((c) => c.id === freshText.id && c.visitors?.includes(bW.me)))
    expect(freshAfterBen.channels.find((c) => c.id === freshText.id)?.visitors).toContain(bW.me)
    benHome.inbox.length = 0
    ada.send({ t: 'say', channel: freshText.id, text: 'ping @Ben par handle' })
    const benHandleTag = await benHome.next((m) => m.t === 'tagged' && m.text === 'ping @Ben par handle')
    expect(benHandleTag.from).toBe('Ada')

    // Official unowned Hub channels always include server moderators in `visitors` and allow @mentioning them
    // even before they visit that specific channel (while non-staff outsiders remain strictly visitor-scoped).
    ada.send({ t: 'role', op: 'assign', member: eW.me, roleIds: ['mod'] })
    await ada.next('member', (m) => m.member.id === eW.me && Boolean(m.member.roleIds?.includes('mod')))
    ada.send({ t: 'channel', op: 'create', name: 'OfficialModTest', kind: 'text' })
    const modChList = await ada.next('channels', (m) => m.channels.some((c) => c.kind === 'text' && c.name === 'OfficialModTest'))
    const modText = modChList.channels.find((c) => c.kind === 'text' && c.name === 'OfficialModTest')!
    expect(modText.visitors).toContain(eW.me)
    eveHome.inbox.length = 0
    ada.send({ t: 'say', channel: modText.id, text: 'besoin aide @Eve' })
    const eveModTag = await eveHome.next((m) => m.t === 'tagged' && m.text === 'besoin aide @Eve')
    expect(eveModTag.from).toBe('Ada')

    ada.socket.close(); ben.socket.close(); eve.socket.close()
    adaHome.ws.close(); benHome.ws.close(); eveHome.ws.close()
  } finally {
    await srv.stop()
  }
})
