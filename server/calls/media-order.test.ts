// What someone may send out, told to the media server one after the other: a slow « allow » retried never lands
// after the « deny » that followed it (Astra's review, 19 Dec. 2026).
import { afterEach, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openStore } from '../place/store'
import { startMedia } from './media'

const saved = { url: process.env.ROOFTOP_MEDIA_URL, key: process.env.ROOFTOP_MEDIA_KEY, secret: process.env.ROOFTOP_MEDIA_SECRET }
const dirs: string[] = []
afterEach(() => {
  process.env.ROOFTOP_MEDIA_URL = saved.url
  process.env.ROOFTOP_MEDIA_KEY = saved.key
  process.env.ROOFTOP_MEDIA_SECRET = saved.secret
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

test('an « allow » that failed is not retried once a « deny » came after it', async () => {
  const seen: boolean[] = []
  let first = true
  const fake = Bun.serve({
    port: 0,
    async fetch(request) {
      const body = (await request.json()) as { permission?: { canPublish?: boolean } }
      seen.push(Boolean(body.permission?.canPublish))
      if (first) {
        first = false
        return new Response('busy', { status: 503 })
      }
      return new Response('{}', { status: 200 })
    },
  })
  const dir = mkdtempSync(join(tmpdir(), 'rooftop-media-order-'))
  dirs.push(dir)
  process.env.ROOFTOP_MEDIA_URL = `http://127.0.0.1:${fake.port}`
  process.env.ROOFTOP_MEDIA_KEY = 'key'
  process.env.ROOFTOP_MEDIA_SECRET = 'a secret long enough for the media server'
  const store = openStore(dir)
  const media = startMedia({ data: dir, store, quiet: true })
  media.speak('room', 'liam', true)
  await Bun.sleep(50)
  media.speak('room', 'liam', false)
  await Bun.sleep(1500)
  expect(seen.length).toBeGreaterThan(1)
  expect(seen.at(-1)).toBe(false)
  media.stop()
  store.close()
  fake.stop(true)
})

test('a « deny » asked while someone is still on their way in waits for them, until their pass runs out', async () => {
  const seen: { at: number; canPublish: boolean; status: number }[] = []
  let notThereYet = 3
  const fake = Bun.serve({
    port: 0,
    async fetch(request) {
      const body = (await request.json()) as { permission?: { canPublish?: boolean } }
      if (!request.url.endsWith('/UpdateParticipant')) return new Response('not found', { status: 404 })
      // The media server does not know them yet: its 404, three times, then they are in.
      const status = notThereYet > 0 ? 404 : 200
      notThereYet -= 1
      seen.push({ at: Date.now(), canPublish: Boolean(body.permission?.canPublish), status })
      return new Response(status === 200 ? '{}' : 'not found', { status })
    },
  })
  const dir = mkdtempSync(join(tmpdir(), 'rooftop-media-order-'))
  dirs.push(dir)
  process.env.ROOFTOP_MEDIA_URL = `http://127.0.0.1:${fake.port}`
  process.env.ROOFTOP_MEDIA_KEY = 'key'
  process.env.ROOFTOP_MEDIA_SECRET = 'a secret long enough for the media server'
  const store = openStore(dir)
  const media = startMedia({ data: dir, store, quiet: true })
  expect(media.pass({ id: 'liam', name: 'Liam' }, 'room')).not.toBeNull()
  media.speak('room', 'liam', false)
  for (let waited = 0; waited < 4000 && !seen.some((one) => one.status === 200); waited += 100) await Bun.sleep(100)
  expect(seen.at(-1)).toMatchObject({ status: 200, canPublish: false })
  // Someone given no pass is not waited for: one 404, and that is all.
  notThereYet = 1
  const before = seen.length
  media.speak('room', 'nobody', false)
  await Bun.sleep(1500)
  expect(seen.length - before).toBe(1)
  media.stop()
  store.close()
  fake.stop(true)
})

test('someone put out while still on their way in is put out once they are there; a leaver long in is asked once', async () => {
  const seen: { identity: string; status: number }[] = []
  let notThereYet = 3
  const fake = Bun.serve({
    port: 0,
    async fetch(request) {
      const body = (await request.json()) as { identity?: string }
      if (!request.url.endsWith('/RemoveParticipant')) return new Response('{}', { status: 200 })
      const status = body.identity === 'liam' && notThereYet > 0 ? 404 : body.identity === 'liam' ? 200 : 404
      if (body.identity === 'liam') notThereYet -= 1
      seen.push({ identity: String(body.identity), status })
      return new Response(status === 200 ? '{}' : 'not found', { status })
    },
  })
  const dir = mkdtempSync(join(tmpdir(), 'rooftop-media-order-'))
  dirs.push(dir)
  process.env.ROOFTOP_MEDIA_URL = `http://127.0.0.1:${fake.port}`
  process.env.ROOFTOP_MEDIA_KEY = 'key'
  process.env.ROOFTOP_MEDIA_SECRET = 'a secret long enough for the media server'
  const store = openStore(dir)
  const media = startMedia({ data: dir, store, quiet: true })
  expect(media.pass({ id: 'liam', name: 'Liam' }, 'room')).not.toBeNull()
  media.remove('room', 'liam')
  for (let waited = 0; waited < 4000 && !seen.some((one) => one.status === 200); waited += 100) await Bun.sleep(100)
  expect(seen.filter((one) => one.identity === 'liam').map((one) => one.status)).toEqual([404, 404, 404, 200])
  // Given no pass lately: one 404, and that is all.
  media.remove('room', 'tom')
  await Bun.sleep(1500)
  expect(seen.filter((one) => one.identity === 'tom').length).toBe(1)
  media.stop()
  store.close()
  fake.stop(true)
})
