import { afterAll, afterEach, beforeEach, expect, setSystemTime, test } from 'bun:test'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:net'
import { hostname, tmpdir } from 'node:os'
import { join } from 'node:path'
import { start } from '../host/start'
import { scanUpload } from './scan'
import { checkScanAtStart, diagnose, probeScan, stopScanWatch } from './scan-watch'

type Heard = { title: string; level: string; message: string; fields: { label: string; value: string }[]; linkUrl?: string }
const heard: Heard[] = []
const channel = Bun.serve({ port: 0, async fetch(request) { heard.push(await request.json() as Heard); return new Response('{}') } })
const before = process.env.ZENHOOK_ERRORS_URL
process.env.ZENHOOK_ERRORS_URL = `http://127.0.0.1:${channel.port}/`

const work = mkdtempSync(join(tmpdir(), 'scan-watch-'))
let data = ''
const open: Server[] = []
/** A clamd that answers PING, and the scans as told. */
const clamd = async (at: { port: number } | { path: string }, scan = 'stream: OK'): Promise<string> => {
  const server = createServer((socket) => {
    socket.on('error', () => {})
    socket.on('data', (chunk) => {
      const said = chunk.toString('latin1')
      if (said.startsWith('zPING')) socket.end('PONG\0')
      else if (said.endsWith('\0\0\0\0')) socket.end(`${scan}\0`)
    })
  })
  open.push(server)
  if ('path' in at) { await new Promise<void>((done) => server.listen(at.path, done)); return at.path }
  await new Promise<void>((done) => server.listen(at.port, '127.0.0.1', done))
  return `127.0.0.1:${(server.address() as { port: number }).port}`
}
const closed = async (): Promise<void> => { await Promise.all(open.splice(0).map((one) => new Promise((done) => one.close(done)))) }
/** A port nobody listens on. */
const deaf = async (): Promise<string> => { const at = await clamd({ port: 0 }); await closed(); return at }
const until = async (done: () => boolean): Promise<void> => { for (let i = 0; i < 300 && !done(); i += 1) await Bun.sleep(10); expect(done()).toBe(true) }
const field = (alert: Heard, label: string): string | undefined => alert.fields.find((one) => one.label === label)?.value
const file = new TextEncoder().encode('hello')

beforeEach(() => { heard.length = 0; data = mkdtempSync(join(work, 'data-')) })
afterEach(async () => { setSystemTime(); stopScanWatch(); await closed() })
afterAll(() => {
  if (before === undefined) delete process.env.ZENHOOK_ERRORS_URL
  else process.env.ZENHOOK_ERRORS_URL = before
  rmSync(work, { recursive: true, force: true })
  void channel.stop(true)
})

test('nothing on the port while clamd runs on its socket: the alert says it is a config mismatch, and the file stays refused', async () => {
  const endpoint = await deaf()
  const socket = await clamd({ path: join(work, 'clamd.ctl') })
  await checkScanAtStart(data, endpoint, [join(work, 'missing.ctl'), socket])
  expect(heard).toHaveLength(1)
  const [alert] = heard
  expect(alert!.title).toBe('Rooftop · File uploads outage')
  expect(alert!.level).toBe('error')
  expect(alert!.message).toBe(`Uploads blocked: antivirus unreachable. clamd is running on ${socket} but not on ${endpoint}: config mismatch, add TCPSocket/TCPAddr to clamd.conf or point ROOFTOP_CLAMD at the socket.`)
  expect(field(alert!, 'Node')).toBe(hostname())
  expect(field(alert!, 'Endpoint')).toBe(`ROOFTOP_CLAMD=${endpoint}`)
  expect(field(alert!, 'Failure')).toBe('nothing listening on that port')
  expect(field(alert!, 'Uploads refused')).toBe('0, found before any upload')
  expect(field(alert!, 'Since')).toContain('UTC (under a minute)')
  // A look, never a way around: the live socket is not used.
  expect(await scanUpload(file, 'text/plain', endpoint)).toMatchObject({ ok: false, code: 'unavailable', failure: 'refused' })
})

test('without a live socket, and for the other failures, it says what to look at', async () => {
  const none = [join(work, 'none.ctl')]
  expect(await diagnose('127.0.0.1:3310', { failure: 'refused', detail: '' }, none)).toContain('check that clamd is started')
  expect(await diagnose('10.0.0.9:3310', { failure: 'refused', detail: '' }, [await clamd({ path: join(work, 'other.ctl') })])).toContain('reachable from this machine')
  expect(await diagnose('/gone.ctl', { failure: 'socket_missing', detail: '' }, [join(work, 'other.ctl')])).toContain('point ROOFTOP_CLAMD at')
  expect(await diagnose('127.0.0.1:3310', { failure: 'bad_reply', detail: 'x' }, none)).toContain('read its log')
})

test('one outage is one alert however many uploads it refuses, again after an hour, then one return', async () => {
  const endpoint = await deaf()
  await checkScanAtStart(data, endpoint, [])
  for (let i = 0; i < 5; i += 1) await scanUpload(file, 'text/plain', endpoint)
  await probeScan()
  expect(heard).toHaveLength(1)

  setSystemTime(new Date(Date.now() + 61 * 60_000))
  await probeScan()
  expect(heard).toHaveLength(2)
  expect(heard[1]!.title).toBe(heard[0]!.title)
  expect(field(heard[1]!, 'Uploads refused')).toBe('5')
  expect(field(heard[1]!, 'Since')).toContain('(61 min)')

  await clamd({ port: Number(endpoint.split(':')[1]) })
  await probeScan()
  await probeScan()
  expect(heard).toHaveLength(3)
  expect(heard[2]).toMatchObject({ title: 'Rooftop · File uploads back online', level: 'success', message: 'Uploads back: antivirus reachable.' })
  expect(field(heard[2]!, 'Uploads refused')).toBe('5')
  expect(await scanUpload(file, 'text/plain', endpoint)).toEqual({ ok: true })
})

test('an upload finds it first: said then, with the count', async () => {
  const endpoint = await deaf()
  expect(await scanUpload(file, 'text/plain', endpoint)).toMatchObject({ code: 'unavailable' })
  await until(() => heard.length === 1)
  expect(field(heard[0]!, 'Uploads refused')).toBe('1')
})

test('mended by a restart: the return is still said, and a restart in the middle says nothing twice', async () => {
  const endpoint = await deaf()
  await checkScanAtStart(data, endpoint, [])
  stopScanWatch()
  await checkScanAtStart(data, endpoint, [])
  expect(heard).toHaveLength(1)
  stopScanWatch()
  const socket = await clamd({ path: join(work, 'mended.ctl') })
  await checkScanAtStart(data, socket, [])
  expect(heard.map((one) => one.title)).toEqual(['Rooftop · File uploads outage', 'Rooftop · File uploads back online'])
  await checkScanAtStart(data, socket, [])
  expect(heard).toHaveLength(2)
  expect(existsSync(join(data, 'scan-outage.json'))).toBe(false)
})

test('it answers but checks nothing: a PING does not call it over, a quiet while does', async () => {
  const endpoint = await clamd({ port: 0 }, 'INSTREAM size limit exceeded. ERROR')
  expect(await scanUpload(file, 'text/plain', endpoint)).toMatchObject({ code: 'unavailable', failure: 'bad_reply' })
  await until(() => heard.length === 1)
  expect(field(heard[0]!, 'Failure')).toBe('bad reply (INSTREAM size limit exceeded. ERROR)')
  await probeScan()
  expect(heard).toHaveLength(1)
  setSystemTime(new Date(Date.now() + 11 * 60_000))
  await probeScan()
  expect(heard).toHaveLength(2)
})

test('a server that starts without its antivirus says so before any upload; one with none asked for says nothing', async () => {
  const was = process.env.ROOFTOP_CLAMD
  try {
    delete process.env.ROOFTOP_CLAMD
    const plain = start({ port: 0, data, media: false, quiet: true })
    await plain.stop()
    expect(heard).toHaveLength(0)
    process.env.ROOFTOP_CLAMD = await deaf()
    const server = start({ port: 0, data, media: false, quiet: true })
    await until(() => heard.length === 1)
    expect(heard[0]!.title).toBe('Rooftop · File uploads outage')
    await server.stop()
  } finally {
    if (was === undefined) delete process.env.ROOFTOP_CLAMD
    else process.env.ROOFTOP_CLAMD = was
  }
})
