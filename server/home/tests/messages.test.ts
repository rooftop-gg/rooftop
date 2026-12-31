// Private messages: what is written and kept, emojis, edits, deletions, GIFs, pages, pictures, files, typing, replies.
import { afterAll, expect, setDefaultTimeout, test } from 'bun:test'
import { rmSync } from 'node:fs'
import { start } from '../../host/start'
import { openBlobStore } from '../../files/blob'
import { accountKey, device, folder, folders, friends, FRONT, hosting, nap, three } from './kit'

// These start real servers: on a busy machine five seconds is not a failure, and this gate holds a deploy.
setDefaultTimeout(60_000)

afterAll(() => { for (const dir of folders) rmSync(dir, { recursive: true, force: true }) })

test('what friends write reaches both of them, every device, and waits as unread', async () => {
  const server = hosting()
  const [ada, mat] = await friends(server.port)
  const adaPhone = await device(server.port, 'ada-id', 'Ada')
  await adaPhone.next('welcome')
  ada.send({ t: 'say', to: 'mat-id', text: 'on y va ?' })
  const heard = await mat.next('note')
  expect(heard).toMatchObject({ with: 'ada-id', note: { from: 'ada-id', text: 'on y va ?' } })
  expect((await adaPhone.next('note')).with).toBe('mat-id')
  ada.send({ t: 'say', to: 'mat-id', text: '   ' })

  // What was not read is counted, for them only, until they open it.
  mat.close()
  await nap()
  ada.send({ t: 'say', to: 'mat-id', text: 'tu es là ?' })
  await ada.next('note', (message) => message.note.text === 'tu es là ?')
  const back = await device(server.port, 'mat-id', 'Mat')
  const welcome = await back.next('welcome')
  expect(welcome.friends[0]).toMatchObject({ id: 'ada-id', unread: 2 })
  back.send({ t: 'open', with: 'ada-id' })
  expect((await back.next('notes')).notes.map((note) => note.text)).toEqual(['on y va ?', 'tu es là ?'])
  await back.next('read')
  back.close()
  await nap()
  const again = await device(server.port, 'mat-id', 'Mat')
  expect((await again.next('welcome')).friends[0]).toMatchObject({ unread: 0 })

  // Someone else's conversation is read by nobody.
  const eve = await device(server.port, 'eve-id', 'Eve')
  await eve.next('welcome')
  eve.send({ t: 'open', with: 'ada-id' })
  await nap()
  expect(eve.inbox.filter((message) => message.t === 'notes')).toEqual([])
  await server.stop()
})

test('an emoji under a message is seen by both, taken back by a second press, and only between friends', async () => {
  const server = hosting()
  const [ada, mat] = await friends(server.port)
  ada.send({ t: 'say', to: 'mat-id', text: 'gg' })
  const said = (await mat.next('note')).note
  mat.send({ t: 'react', with: 'ada-id', note: said.id, emoji: '🔥' })
  expect(await ada.next('reactions')).toEqual({ t: 'reactions', with: 'mat-id', note: said.id, reactions: [{ emoji: '🔥', by: ['mat-id'] }] })
  expect((await mat.next('reactions')).with).toBe('ada-id')
  ada.send({ t: 'react', with: 'mat-id', note: said.id, emoji: '🔥' })
  expect((await mat.next('reactions', (message) => message.reactions[0]?.by.length === 2)).reactions).toEqual([{ emoji: '🔥', by: ['mat-id', 'ada-id'] }])
  // Kept: the conversation opened again shows it.
  mat.send({ t: 'open', with: 'ada-id' })
  expect((await mat.next('notes')).notes.at(-1)?.reactions).toEqual([{ emoji: '🔥', by: ['mat-id', 'ada-id'] }])
  mat.send({ t: 'react', with: 'ada-id', note: said.id, emoji: '🔥' })
  expect((await ada.next('reactions', (message) => message.reactions[0]?.by.length === 1)).reactions).toEqual([{ emoji: '🔥', by: ['ada-id'] }])
  mat.send({ t: 'react', with: 'ada-id', note: said.id, emoji: 'not an emoji' })
  expect((await mat.next('error')).code).toBe('bad')
  const eve = await device(server.port, 'eve-id', 'Eve')
  await eve.next('welcome')
  eve.send({ t: 'react', with: 'ada-id', note: said.id, emoji: '😂' })
  expect((await eve.next('error')).code).toBe('friends')
  await server.stop()
})

test('one\'s own message deleted for good, between friends and in a group: gone live and from what is replayed; nobody else\'s', async () => {
  const data = folder()
  const server = hosting(data)
  const { ada, mat, zoe } = await three(server.port)
  ada.send({ t: 'say', to: 'mat-id', text: 'oops' })
  const note = (await mat.next('note')).note
  await ada.next('note')
  mat.send({ t: 'react', with: 'ada-id', note: note.id, emoji: '😂' })
  await ada.next('reactions')
  mat.send({ t: 'say', to: 'ada-id', text: 'lol', reply: note.id })
  const reply = (await ada.next('note', (m) => m.note.text === 'lol')).note
  await mat.next('note', (m) => m.note.text === 'lol')
  // Not the author, no such note, a conversation one is not in: refused, nothing changes.
  mat.send({ t: 'unsay', with: 'ada-id', note: note.id })
  expect((await mat.next('error')).code).toBe('forbidden')
  ada.send({ t: 'unsay', with: 'mat-id', note: 999_999 })
  expect((await ada.next('error')).code).toBe('bad')
  zoe.send({ t: 'unsay', with: 'mat-id', note: note.id })
  expect((await zoe.next('error')).code).toBe('friends')
  ada.send({ t: 'unsay', with: 'zoe-id', note: note.id })
  expect((await ada.next('error')).code).toBe('bad')
  // The author: both told under the id each knows the conversation by, every device.
  const second = await device(server.port, 'mat-id', 'Mat')
  await second.next('welcome')
  ada.send({ t: 'unsay', with: 'mat-id', note: note.id })
  expect(await ada.next('unnoted')).toMatchObject({ t: 'unnoted', with: 'mat-id', id: note.id })
  expect(await mat.next('unnoted')).toMatchObject({ t: 'unnoted', with: 'ada-id', id: note.id })
  expect(await second.next('unnoted')).toMatchObject({ t: 'unnoted', with: 'ada-id', id: note.id })
  // Replayed, here and after a restart: gone, and the reply says its original is.
  mat.send({ t: 'open', with: 'ada-id' })
  const opened = (await mat.next('notes')).notes
  expect(opened.map((one) => one.id)).toEqual([reply.id])
  expect(opened[0]!.reply).toMatchObject({ id: note.id, gone: true })
  // In a group: its author alone, and every member is told.
  ada.send({ t: 'group', with: 'mat-id', add: ['zoe-id'] })
  const group = (await ada.next('group')).group.id
  await zoe.next('group')
  zoe.send({ t: 'say', to: group, text: 'mine' })
  const theirs = (await ada.next('note', (m) => m.with === group)).note
  ada.send({ t: 'unsay', with: group, note: theirs.id })
  expect((await ada.next('error')).code).toBe('forbidden')
  zoe.send({ t: 'unsay', with: group, note: theirs.id })
  for (const one of [ada, mat, zoe]) expect(await one.next('unnoted', (m) => m.with === group)).toMatchObject({ t: 'unnoted', with: group, id: theirs.id })
  await server.stop()
  const again = hosting(data)
  const back = await device(again.port, 'ada-id', 'Ada')
  await back.next('welcome')
  back.send({ t: 'open', with: 'mat-id' })
  expect((await back.next('notes')).notes.map((one) => one.id)).toEqual([reply.id])
  back.send({ t: 'open', with: group })
  expect((await back.next('notes', (m) => m.with === group)).notes.map((one) => one.text)).not.toContain('mine')
  await again.stop()
})

test('one\'s own message edited, between friends and in a group: new words and the mark, live and replayed; nobody else\'s', async () => {
  const data = folder()
  const server = hosting(data)
  const { ada, mat, zoe } = await three(server.port)
  ada.send({ t: 'say', to: 'mat-id', text: 'helo' })
  const note = (await mat.next('note')).note
  await ada.next('note')
  mat.send({ t: 'react', with: 'ada-id', note: note.id, emoji: '👍' })
  await ada.next('reactions')
  mat.send({ t: 'say', to: 'ada-id', text: 'typo', reply: note.id })
  const reply = (await ada.next('note', (m) => m.note.text === 'typo')).note
  await mat.next('note', (m) => m.note.text === 'typo')
  // Refused: not the author, no such note, empty or too many words, a conversation one is not in.
  mat.send({ t: 'edit', with: 'ada-id', note: note.id, text: 'hacked' })
  expect((await mat.next('error')).code).toBe('forbidden')
  ada.send({ t: 'edit', with: 'mat-id', note: 999_999, text: 'x' })
  expect((await ada.next('error')).code).toBe('bad')
  ada.send({ t: 'edit', with: 'mat-id', note: note.id, text: ' \n ' })
  expect((await ada.next('error')).code).toBe('bad')
  ada.send({ t: 'edit', with: 'mat-id', note: note.id, text: 'x'.repeat(4001) })
  expect((await ada.next('error')).code).toBe('bad')
  zoe.send({ t: 'edit', with: 'mat-id', note: note.id, text: 'x' })
  expect((await zoe.next('error')).code).toBe('friends')
  // A wizz line is not words to edit.
  ada.send({ t: 'wizz', to: 'mat-id' })
  const wizz = (await ada.next('note', (m) => !!m.note.wizz)).note
  ada.send({ t: 'edit', with: 'mat-id', note: wizz.id, text: 'words' })
  expect((await ada.next('error')).code).toBe('bad')
  // The author: both told the whole note, its reactions kept, with when it was edited.
  ada.send({ t: 'edit', with: 'mat-id', note: note.id, text: '  hello ' })
  const seen = await mat.next('edited')
  expect(seen.with).toBe('ada-id')
  expect(seen.note).toMatchObject({ id: note.id, from: 'ada-id', text: 'hello', at: note.at, reactions: [{ emoji: '👍', by: ['mat-id'] }] })
  expect(typeof seen.note.edited).toBe('number')
  expect((await ada.next('edited')).with).toBe('mat-id')
  // In a group: its author alone, every member told.
  ada.send({ t: 'group', with: 'mat-id', add: ['zoe-id'] })
  const group = (await ada.next('group')).group.id
  await zoe.next('group')
  zoe.send({ t: 'say', to: group, text: 'gg' })
  const theirs = (await ada.next('note', (m) => m.with === group)).note
  ada.send({ t: 'edit', with: group, note: theirs.id, text: 'nope' })
  expect((await ada.next('error')).code).toBe('forbidden')
  zoe.send({ t: 'edit', with: group, note: theirs.id, text: 'gg wp' })
  for (const one of [ada, mat, zoe]) expect((await one.next('edited', (m) => m.with === group)).note.text).toBe('gg wp')
  // Replayed after a restart: the new words, the mark, and a reply quoting the new words.
  await server.stop()
  const again = hosting(data)
  const back = await device(again.port, 'mat-id', 'Mat')
  await back.next('welcome')
  back.send({ t: 'open', with: 'ada-id' })
  const notes = (await back.next('notes')).notes
  expect(notes.find((one) => one.id === note.id)).toMatchObject({ text: 'hello', edited: seen.note.edited })
  expect(notes.find((one) => one.id === reply.id)?.reply?.text).toBe('hello')
  expect(notes.find((one) => one.id === reply.id)?.edited).toBeUndefined()
  back.send({ t: 'open', with: group })
  expect((await back.next('notes', (m) => m.with === group)).notes.find((one) => one.id === theirs.id)?.text).toBe('gg wp')
  await again.stop()
})

test('a GIF sent is said as a GIF, not as its address', async () => {
  const { gifIn, gifText } = await import('../../../shared/protocol')
  const sent = gifText({ url: 'https://static.klipy.com/ii/4e7b/9c/fa/CbOv6U66.webp', width: 498, height: 373 })
  expect(gifIn(sent)).toEqual({ url: 'https://static.klipy.com/ii/4e7b/9c/fa/CbOv6U66.webp', width: 498, height: 373 })
  expect(gifIn('https://static2.klipy.com/ii/x/y')).toEqual({ url: 'https://static2.klipy.com/ii/x/y', width: 0, height: 0 })
  for (const not of ['look https://static.klipy.com/ii/x', 'https://evil.com/static.klipy.com/x', 'https://static.klipy.com.evil.com/x', 'http://static.klipy.com/x']) expect(gifIn(not)).toBeNull()
})

test('a long conversation comes by pages', async () => {
  const server = hosting()
  const [ada, mat] = await friends(server.port)
  for (let n = 0; n < 15; n += 1) ada.send({ t: 'say', to: 'mat-id', text: `${n}` })
  await mat.next('note', (message) => message.note.text === '14')
  await nap(100)
  mat.send({ t: 'open', with: 'ada-id' })
  const last = await mat.next('notes')
  expect(last.notes.at(-1)?.text).toBe('14')
  expect(last.notes.length).toBeLessThanOrEqual(50)
  await server.stop()
})

test('a picture goes up for someone connected, and comes with the message', async () => {
  const server = hosting()
  const [ada, mat] = await friends(server.port)
  // A gif's first bytes are enough to be one.
  const gif = new Uint8Array([71, 73, 70, 56, 57, 97, 1, 0, 1, 0, 128, 0, 0, 0, 0, 0, 255, 255, 255, 33, 249, 4, 1, 0, 0, 0, 0, 44, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 68, 1, 0, 59])
  const post = (token: string, body: string | Uint8Array = gif): Promise<Response> => fetch(`http://localhost:${server.port}/api/home/files?w=1&h=1`, { method: 'POST', headers: { host: FRONT, authorization: `Bearer ${token}` }, body })
  expect((await post('someone')).status).toBe(401)
  ada.close()
  await nap()
  const back = await device(server.port, 'ada-id', 'Ada')
  const { upload } = await back.next('welcome')
  expect((await post(upload, 'not a picture')).status).toBe(415)
  const made = await post(upload)
  expect(made.status).toBe(200)
  const file = await made.json() as { id: string; type: string }
  back.send({ t: 'say', to: 'mat-id', text: '', files: [file.id, 'nope'] })
  const note = (await mat.next('note')).note
  expect(note.files?.map((one) => one.id)).toEqual([file.id])
  const served = await fetch(`http://localhost:${server.port}/home/files/${file.id}`, { headers: { host: FRONT } })
  expect(served.headers.get('content-type')).toBe(file.type)
  expect(new Uint8Array(await served.arrayBuffer())).toEqual(gif)
  await server.stop()
})

test('a PDF or document goes up for friends, serves as download, and never becomes an avatar', async () => {
  const server = hosting()
  const [ada, mat] = await friends(server.port)
  ada.close()
  await nap()
  const back = await device(server.port, 'ada-id', 'Ada')
  const { upload } = await back.next('welcome')
  const post = (body: string | Uint8Array, name: string): Promise<Response> =>
    fetch(`http://localhost:${server.port}/api/home/files?name=${encodeURIComponent(name)}`, { method: 'POST', headers: { host: FRONT, authorization: `Bearer ${upload}` }, body })
  // Unsafe formats are always refused.
  expect((await post('<script>alert(1)</script>', 'evil.html')).status).toBe(415)
  expect((await post('<svg onload=alert(1)></svg>', 'bad.svg')).status).toBe(415)
  expect((await post(new Uint8Array([0x4d, 0x5a, 0x90, 0x00]), 'app.exe')).status).toBe(415)
  // A real PDF header is accepted and keeps its filename and byte size.
  const pdf = new TextEncoder().encode('%PDF-1.7\n1 0 obj <<>> endobj\n%%EOF\n')
  const made = await post(pdf, 'gemini-4-neon-guide-fr.pdf')
  expect(made.status).toBe(200)
  const file = await made.json() as { id: string; type: string; name: string; size: number }
  expect(file).toMatchObject({ type: 'application/pdf', name: 'gemini-4-neon-guide-fr.pdf', size: pdf.length })
  // A PDF cannot become an avatar, but it rides along in a private message.
  back.send({ t: 'avatar', file: file.id })
  back.send({ t: 'say', to: 'mat-id', text: '', files: [file.id] })
  const note = (await mat.next('note')).note
  expect(note.files).toEqual([{ id: file.id, type: 'application/pdf', width: 0, height: 0, name: 'gemini-4-neon-guide-fr.pdf', size: pdf.length }])
  const served = await fetch(`http://localhost:${server.port}/home/files/${file.id}`, { headers: { host: FRONT } })
  expect(served.headers.get('content-type')).toBe('application/pdf')
  expect(served.headers.get('content-disposition')).toContain('attachment;')
  expect(served.headers.get('content-disposition')).toContain('gemini-4-neon-guide-fr.pdf')
  expect(new Uint8Array(await served.arrayBuffer())).toEqual(pdf)
  // Markdown/text attachments are also accepted when valid UTF-8.
  const md = await post('# Notes\nhello', 'notes.md')
  expect(md.status).toBe(200)
  expect(((await md.json()) as { type: string; name: string })).toMatchObject({ type: 'text/markdown; charset=utf-8', name: 'notes.md' })
  // Security scan blocks EICAR and active PDF JavaScript payloads before writing anything.
  const eicar = 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$' + 'EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*'
  expect((await post(eicar, 'readme.txt')).status).toBe(422)
  expect((await post('%PDF-1.7\n1 0 obj << /S /JavaScript /JS (alert(1)) >> endobj\n%%EOF\n', 'evil.pdf')).status).toBe(422)
  const clamd = process.env.ROOFTOP_CLAMD
  process.env.ROOFTOP_CLAMD = '/nowhere/clamd.ctl'
  try {
    const unchecked = await post('hello', 'ok.txt')
    expect([unchecked.status, ((await unchecked.json()) as { code?: string }).code]).toEqual([503, 'scan_unavailable'])
  } finally {
    if (clamd === undefined) delete process.env.ROOFTOP_CLAMD
    else process.env.ROOFTOP_CLAMD = clamd
  }
  await server.stop()
})

test('typing in DMs and groups: reaches other participants, never echoes back, and ignores non-friends', async () => {
  const server = hosting()
  const [ada, mat] = await friends(server.port)
  const bob = await device(server.port, 'bob-id', 'Bob')
  await bob.next('welcome')
  // Non-friends cannot send typing signals.
  bob.send({ t: 'typing', to: 'ada-id' })
  // Friend typing reaches Mat with Ada's id, never echoed back to Ada.
  ada.send({ t: 'typing', to: 'mat-id' })
  expect(await mat.next('typing')).toEqual({ t: 'typing', with: 'ada-id', from: 'ada-id' })
  expect(ada.inbox.some((m) => m.t === 'typing')).toBe(false)
  // Group typing reaches all other members with the group id.
  ada.send({ t: 'add', name: 'Bob' })
  await bob.next('person', (m) => m.as === 'ask' && m.person.id === 'ada-id')
  bob.send({ t: 'accept', id: 'ada-id' })
  await ada.next('person', (m) => m.as === 'friend' && m.person.id === 'bob-id')
  ada.send({ t: 'group', with: 'mat-id', add: ['bob-id'] })
  const made = await ada.next('group')
  await mat.next('group')
  await bob.next('group')
  ada.send({ t: 'typing', to: made.group.id })
  expect(await mat.next('typing')).toEqual({ t: 'typing', with: made.group.id, from: 'ada-id' })
  expect(await bob.next('typing')).toEqual({ t: 'typing', with: made.group.id, from: 'ada-id' })
  ada.close(); mat.close(); bob.close()
  await server.stop()
})

test('replies in DMs and groups: hydrate quoted parent live and on reload, and ignore foreign note ids', async () => {
  const server = hosting()
  const [ada, mat] = await friends(server.port)
  const bob = await device(server.port, 'bob-id', 'Bob')
  await bob.next('welcome')
  ada.send({ t: 'add', name: 'Bob' })
  await bob.next('person', (m) => m.as === 'ask' && m.person.id === 'ada-id')
  bob.send({ t: 'accept', id: 'ada-id' })
  await ada.next('person', (m) => m.as === 'friend' && m.person.id === 'bob-id')
  // Ada writes to Bob (foreign conversation) and to Mat.
  ada.send({ t: 'say', to: 'bob-id', text: 'secret pour bob' })
  const secret = (await bob.next('note')).note
  ada.send({ t: 'say', to: 'mat-id', text: 'nan mais frere 15cts apr repas allo' })
  const orig = (await mat.next('note')).note
  // Mat replies to Ada's message: hydrated live for both.
  mat.send({ t: 'say', to: 'ada-id', text: 'tellement vrai mdr', reply: orig.id })
  const replied = (await ada.next('note', (m) => m.note.text === 'tellement vrai mdr')).note
  expect(replied.reply).toEqual({ id: orig.id, author: 'ada-id', name: 'Ada', text: 'nan mais frere 15cts apr repas allo' })
  // Attempting to reply to a note from another conversation (secret) is silently dropped.
  mat.send({ t: 'say', to: 'ada-id', text: 'leak?', reply: secret.id })
  const leaked = (await ada.next('note', (m) => m.note.text === 'leak?')).note
  expect(leaked.reply).toBeUndefined()
  // Reloading history preserves the hydrated reply.
  ada.send({ t: 'open', with: 'mat-id' })
  const hist = await ada.next('notes')
  expect(hist.notes.find((n) => n.id === replied.id)?.reply).toEqual(replied.reply)
  ada.close(); mat.close(); bob.close()
  await server.stop()
})

test('multiline bullet lists keep indentation and room invite pushes strip raw URLs', async () => {
  const sent: { words: { title: string; body: string } }[] = []
  const push = { send: async (_d: unknown, words: { title: string; body: string }) => { sent.push({ words }); return { result: 'sent' as const } } }
  const server = start({ port: 0, data: folder(), quiet: true, places: 'places.test', accountKey, push, presenceGraceMs: 0 })
  const [ada, mat] = await friends(server.port)
  mat.send({ t: 'device', token: 'tok-1', platform: 'ios', key: Buffer.alloc(32, 7).toString('base64'), lang: 'fr', text: true, sandbox: false })
  mat.send({ t: 'looking', on: false })
  const multi = '  • 1. Decision : https://huggingface.co/LiquidAI/d1-2B\n  • 2. TTS : https://huggingface.co/kyutai/pocket-tts'
  ada.send({ t: 'say', to: 'mat-id', text: multi })
  const gotMulti = (await mat.next('note')).note
  expect(gotMulti.text).toBe(multi)
  ada.send({ t: 'say', to: 'mat-id', text: 'Viens dans gamingeuh, sur Rooftop : https://rooftop.gg/i/hub#i=secretKey&r=e6e586e2' })
  await mat.next('note')
  await new Promise((r) => setTimeout(r, 60))
  const invitePush = sent.at(-1)?.words.body ?? ''
  expect(invitePush).toBe("t'invite dans gamingeuh")
  expect(invitePush).not.toContain('secretKey')
  ada.close(); mat.close()
  await server.stop()
})

test('the same picture sent up several times at once is taken each time', async () => {
  // Kept elsewhere, as on the real server: it takes a moment, and the others come in meanwhile.
  const kept = openBlobStore(null)
  const server = hosting(folder(), { blob: { ...kept, put: async (...file) => { await nap(); await kept.put(...file) } } })
  const [ada, mat] = await friends(server.port)
  ada.close()
  mat.close()
  await nap()
  const tokens = await Promise.all([['ada-id', 'Ada'], ['mat-id', 'Mat']].map(async ([id, name]) => (await (await device(server.port, id!, name!)).next('welcome')).upload))
  const gif = new Uint8Array([71, 73, 70, 56, 57, 97, 1, 0, 1, 0, 128, 0, 0, 0, 0, 0, 255, 255, 255, 33, 249, 4, 1, 0, 0, 0, 0, 44, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 68, 1, 0, 59])
  const answers = await Promise.all([...tokens, ...tokens].map((token) => fetch(`http://localhost:${server.port}/api/home/files?w=1&h=1`, { method: 'POST', headers: { host: FRONT, authorization: `Bearer ${token}` }, body: gif })))
  expect(answers.map((one) => one.status)).toEqual([200, 200, 200, 200])
  await server.stop()
})

test('open with around returns a centered DM slice in one round-trip and empty slice when missing', async () => {
  const dir = folder()
  const server = hosting(dir)
  const [ada, mat] = await friends(server.port)
  // Seed 75 notes directly into home.db to test multi-page around slicing without triggering flood rate limits.
  const { Database } = await import('bun:sqlite')
  const { join } = await import('node:path')
  const db = new Database(join(dir, 'home', 'home.db'))
  const [one, two] = ['ada-id', 'mat-id'].sort()
  const ids: number[] = []
  const now = Date.now()
  for (let i = 1; i <= 75; i++) {
    const row = db.query('INSERT INTO notes (one, other, author, text, at) VALUES (?, ?, ?, ?, ?) RETURNING id').get(one!, two!, 'ada-id', `msg-${i}`, now + i * 1000) as { id: number }
    ids.push(row.id)
  }
  db.close()
  const target = ids[29]! // 30th message: plenty before and plenty after
  mat.send({ t: 'open', with: 'ada-id', around: target })
  const page = await mat.next('notes', (m) => m.around === target)
  expect(page.around).toBe(target)
  expect(page.more).toBe(true)
  expect(page.newer).toBe(true)
  expect(page.notes.some((n) => n.id === target)).toBe(true)
  expect(page.notes[0]!.id).toBeLessThan(target)
  expect(page.notes.at(-1)!.id).toBeGreaterThan(target)
  // Missing / deleted target returns an explicit empty around response.
  mat.send({ t: 'open', with: 'ada-id', around: 99999999 })
  const gone = await mat.next('notes', (m) => m.around === 99999999)
  expect(gone.notes).toEqual([])
  expect(gone.more).toBe(false)
  expect(gone.newer).toBe(false)
  ada.close(); mat.close()
  await server.stop()
})

test('a refusal says which kind of request it answers, and nothing of what was asked', async () => {
  const server = hosting()
  const [ada] = await friends(server.port)
  ada.send({ t: 'group', with: 'mat-id', add: [], name: 'secret' })
  expect(await ada.next('error')).toEqual({ t: 'error', code: 'bad', about: 'group' })
  ada.send({ t: 'say', to: 'mat-id', text: '', files: ['0'.repeat(32)], nonce: 'n-abcdefgh' })
  expect(await ada.next('error')).toEqual({ t: 'error', code: 'bad', nonce: 'n-abcdefgh', about: 'say' })
  // The other refusals speak for themselves.
  ada.send({ t: 'say', to: 'nobody-id', text: 'x', nonce: 'n-ijklmnop' })
  expect(await ada.next('error')).not.toHaveProperty('about')
  await server.stop()
})

test('a message deleted meanwhile is named by the refusal, still « bad » for the apps already installed', async () => {
  const server = hosting()
  const [ada, mat] = await friends(server.port)
  ada.send({ t: 'say', to: 'mat-id', text: 'oops' })
  const id = (await mat.next('note')).note.id
  // An emoji nobody can put is no reason to take the message away.
  mat.send({ t: 'react', with: 'ada-id', note: id, emoji: 'nope' })
  expect(await mat.next('error')).toEqual({ t: 'error', code: 'bad', about: 'react' })
  ada.send({ t: 'unsay', with: 'mat-id', note: id })
  await mat.next('unnoted')
  mat.send({ t: 'react', with: 'ada-id', note: id, emoji: '👍' })
  expect(await mat.next('error')).toEqual({ t: 'error', code: 'bad', about: 'react', gone: { with: 'ada-id', id } })
  mat.send({ t: 'pin_dm', with: 'ada-id', id, on: true })
  expect(await mat.next('error')).toEqual({ t: 'error', code: 'bad', about: 'pin_dm', gone: { with: 'ada-id', id } })
  ada.send({ t: 'edit', with: 'mat-id', note: id, text: 'x' })
  expect(await ada.next('error')).toEqual({ t: 'error', code: 'bad', about: 'edit', gone: { with: 'mat-id', id } })
  ada.send({ t: 'unsay', with: 'mat-id', note: id })
  expect(await ada.next('error')).toEqual({ t: 'error', code: 'bad', about: 'unsay', gone: { with: 'mat-id', id } })
  // Outside of the conversation, nothing is said of its messages.
  ada.send({ t: 'react', with: 'nobody-id', note: id, emoji: '👍' })
  expect(await ada.next('error')).toEqual({ t: 'error', code: 'friends' })
  await server.stop()
})
