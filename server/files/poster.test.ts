import { afterAll, describe, expect, setDefaultTimeout, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { PublicKeyJwk } from '../../shared/account'
import type { HomeClient, HomeServer } from '../../shared/home'
import { PROTOCOL, type ClientMessage, type FileRef, type ServerMessage } from '../../shared/protocol'
import { start } from '../host/start'
import { mintLocalPass } from '../tests/local-pass'
import { pictureType } from './kinds'
import { extractVideoPoster, readJpegDimensions } from './poster'

setDefaultTimeout(30_000)

process.env.ROOFTOP_MEDIA_URL = 'wss://media.example.com'
process.env.ROOFTOP_MEDIA_KEY = 'testkey'
process.env.ROOFTOP_MEDIA_SECRET = 'a secret shared with the media server'

const HAS_FFMPEG = !!Bun.which('ffmpeg')

const dirs: string[] = []
const makeTemp = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
})

function makeSampleVideo(ext: 'mp4' | 'webm', size: string, durationSec: number): Uint8Array {
  const dir = makeTemp('rooftop-sample-vid-')
  const outPath = join(dir, `clip.${ext}`)
  const codecArgs = ext === 'mp4'
    ? ['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart']
    : ['-c:v', 'libvpx', '-b:v', '200k']
  const proc = Bun.spawnSync(
    ['ffmpeg', '-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `testsrc2=s=${size}:r=24:d=${durationSec}`, ...codecArgs, outPath],
    { stdin: 'ignore', stdout: 'ignore', stderr: 'pipe' },
  )
  if (proc.exitCode !== 0) {
    throw new Error(`ffmpeg failed to synthesize ${ext}: ${proc.stderr.toString()}`)
  }
  return new Uint8Array(readFileSync(outPath))
}

describe('readJpegDimensions', () => {
  test('rejects invalid or truncated inputs', () => {
    expect(readJpegDimensions(new Uint8Array())).toEqual({ width: 0, height: 0 })
    expect(readJpegDimensions(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toEqual({ width: 0, height: 0 })
    expect(readJpegDimensions(new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0x00]))).toEqual({ width: 0, height: 0 })
  })
})

describe('extractVideoPoster', () => {
  test('returns null on unsupported MIME, empty bytes, corrupt containers, and disabled mode', async () => {
    expect(await extractVideoPoster(new Uint8Array(), 'video/mp4')).toBeNull()
    expect(await extractVideoPoster(new Uint8Array([1, 2, 3, 4]), 'image/png')).toBeNull()
    expect(await extractVideoPoster(new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70]), 'video/mp4')).toBeNull()
    const fakeHls = new TextEncoder().encode('#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:0\nfile:///etc/passwd\n')
    expect(await extractVideoPoster(fakeHls, 'video/mp4')).toBeNull()

    const prev = process.env.ROOFTOP_VIDEO_POSTER
    process.env.ROOFTOP_VIDEO_POSTER = '0'
    try {
      expect(await extractVideoPoster(new Uint8Array([1, 2, 3, 4]), 'video/mp4')).toBeNull()
    } finally {
      if (prev === undefined) delete process.env.ROOFTOP_VIDEO_POSTER
      else process.env.ROOFTOP_VIDEO_POSTER = prev
    }
  })

  if (HAS_FFMPEG) {
    test('extracts a <=720px metadata-stripped JPEG poster from MP4, short clips, and WebM', async () => {
      const mp4 = makeSampleVideo('mp4', '1280x720', 1)
      const poster = await extractVideoPoster(mp4, 'video/mp4')
      expect(poster).not.toBeNull()
      expect(poster!.type).toBe('image/jpeg')
      expect(pictureType(poster!.bytes)).toBe('image/jpeg')
      expect(poster!.width).toBe(720)
      expect(poster!.height).toBe(405)
      expect(readJpegDimensions(poster!.bytes)).toEqual({ width: 720, height: 405 })
      // stripImageMetadata strips FFmpeg's Lavc COM marker so no encoder banner leaks.
      expect(new TextDecoder('latin1').decode(poster!.bytes)).not.toContain('Lavc')

      // Clips shorter than 0.5s cleanly fall back to -ss 0.
      const shortMp4 = makeSampleVideo('mp4', '320x180', 0.15)
      const shortPoster = await extractVideoPoster(shortMp4, 'video/mp4')
      expect(shortPoster).not.toBeNull()
      expect(shortPoster!.width).toBe(320)
      expect(shortPoster!.height).toBe(180)

      // WebM uses explicit -f matroska without mov-only flags.
      const webm = makeSampleVideo('webm', '640x360', 1)
      const webmPoster = await extractVideoPoster(webm, 'video/webm')
      expect(webmPoster).not.toBeNull()
      expect(pictureType(webmPoster!.bytes)).toBe('image/jpeg')
      expect(webmPoster!.width).toBe(640)
      expect(webmPoster!.height).toBe(360)
    })
  }
})

describe('server video upload poster lifecycle', () => {
  if (HAS_FFMPEG) {
    test('place video upload generates, serves, broadcasts, and garbage-collects its poster', async () => {
      const dir = makeTemp('rooftop-place-vposter-')
      const server = start({ port: 0, data: dir, media: false, quiet: true })
      try {
        const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
        const { x, y } = await crypto.subtle.exportKey('jwk', pair.publicKey)
        const ws = new WebSocket(`ws://localhost:${server.port}/ws`)
        const inbox: ServerMessage[] = []
        let wake: (() => void) | null = null
        ws.onmessage = (ev) => { inbox.push(JSON.parse(String(ev.data)) as ServerMessage); wake?.() }
        const next = async <T extends ServerMessage['t']>(tag: T): Promise<Extract<ServerMessage, { t: T }>> => {
          const end = Date.now() + 3000
          for (;;) {
            const idx = inbox.findIndex((m) => m.t === tag)
            if (idx >= 0) return inbox.splice(idx, 1)[0] as Extract<ServerMessage, { t: T }>
            if (Date.now() > end) throw new Error(`no ${tag} received`)
            await new Promise<void>((r) => { wake = r; setTimeout(r, 20) })
          }
        }
        const challenge = await next('challenge')
        const account = await mintLocalPass(server.port, 'Ada', { pair })
        const signed = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, new TextEncoder().encode(challenge.nonce))
        ws.send(JSON.stringify({ t: 'hello', protocol: PROTOCOL, key: { kty: 'EC', crv: 'P-256', x: x!, y: y! }, signature: Buffer.from(signed).toString('base64url'), name: 'Ada', ...(account ? { account } : {}) } satisfies ClientMessage))
        const welcome = await next('welcome')

        const mp4 = makeSampleVideo('mp4', '640x360', 0.8)
        const up = await fetch(`http://localhost:${server.port}/api/files?name=clip.mp4`, {
          method: 'POST',
          headers: { authorization: `Bearer ${welcome.upload}` },
          body: mp4,
        })
        expect(up.status).toBe(200)
        const ref = await up.json() as FileRef
        expect(ref.type).toBe('video/mp4')
        expect(ref.poster).toMatch(/^[a-f0-9]{32}$/)

        const posterRes = await fetch(`http://localhost:${server.port}/files/${ref.poster}`)
        expect(posterRes.status).toBe(200)
        expect(posterRes.headers.get('content-type')).toBe('image/jpeg')
        const posterBytes = new Uint8Array(await posterRes.arrayBuffer())
        expect(pictureType(posterBytes)).toBe('image/jpeg')

        // Sending the video in chat includes the server-generated poster on the message FileRef.
        const channel = welcome.channels.find((c) => c.kind === 'text')!.id
        ws.send(JSON.stringify({ t: 'say', channel, text: '', files: [ref.id] } satisfies ClientMessage))
        const said = await next('message')
        expect(said.message.files?.[0]?.poster).toBe(ref.poster)

        // While the video row exists, the poster cannot be garbage-collected prematurely.
        expect(server.store.letGoFile(ref.poster!)).toBe(false)

        // Forgetting the author deletes both the video and its poster cleanly.
        const forgotten = server.store.forgetMember(welcome.me)
        expect(forgotten.files).toContain(ref.id)
        expect(forgotten.files).toContain(ref.poster!)
        expect(server.store.file(ref.id)).toBeNull()
        expect(server.store.file(ref.poster!)).toBeNull()
        ws.close()
      } finally {
        await server.stop()
      }
    })

    test('home DM video upload generates a private poster, never leaks it as hub avatar, and cleans it up on forget', async () => {
      const dir = makeTemp('rooftop-home-vposter-')
      const FRONT = 'new.places.test'
      const HUB = 'hub.places.test'
      const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
      const accountKey = await crypto.subtle.exportKey('jwk', keys.publicKey) as PublicKeyJwk
      const b64 = (data: string | ArrayBuffer): string => Buffer.from(data as string).toString('base64url')
      const forgetProof = async (sub: string): Promise<string> => {
        const body = `${b64(JSON.stringify({ alg: 'ES256' }))}.${b64(JSON.stringify({ sub, act: 'account-deleted', aud: FRONT, exp: Date.now() / 1000 + 60 }))}`
        return `${body}.${b64(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.privateKey, new TextEncoder().encode(body)))}`
      }
      const pass = async (sub: string, name: string, act?: 'forget'): Promise<string> => {
        const body = `${b64(JSON.stringify({ alg: 'ES256' }))}.${b64(JSON.stringify({ sub, name, aud: FRONT, ...(act ? { act } : {}), exp: Date.now() / 1000 + 300 }))}`
        return `${body}.${b64(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.privateKey, new TextEncoder().encode(body)))}`
      }

      const server = start({ port: 0, data: dir, places: 'places.test', media: false, accountKey, quiet: true })
      try {
        const ws = new WebSocket(`ws://localhost:${server.port}/api/home`, { headers: { host: FRONT } } as unknown as string[])
        const inbox: HomeServer[] = []
        let wake: (() => void) | null = null
        ws.onmessage = (ev) => { inbox.push(JSON.parse(String(ev.data)) as HomeServer); wake?.() }
        await new Promise((r) => { ws.onopen = r })
        const next = async <T extends HomeServer['t']>(tag: T): Promise<Extract<HomeServer, { t: T }>> => {
          const end = Date.now() + 3000
          for (;;) {
            const idx = inbox.findIndex((m) => m.t === tag)
            if (idx >= 0) return inbox.splice(idx, 1)[0] as Extract<HomeServer, { t: T }>
            if (Date.now() > end) throw new Error(`no ${tag} received`)
            await new Promise<void>((r) => { wake = r; setTimeout(r, 20) })
          }
        }
        ws.send(JSON.stringify({ t: 'hello', pass: await pass('ada-poster', 'Ada') } satisfies HomeClient))
        const welcome = await next('welcome')

        const mp4 = makeSampleVideo('mp4', '480x270', 0.8)
        const up = await fetch(`http://localhost:${server.port}/api/home/files?name=dm-clip.mp4`, {
          method: 'POST',
          headers: { host: FRONT, authorization: `Bearer ${welcome.upload}` },
          body: mp4,
        })
        expect(up.status).toBe(200)
        const ref = await up.json() as FileRef
        expect(ref.type).toBe('video/mp4')
        expect(ref.poster).toMatch(/^[a-f0-9]{32}$/)

        // Served cleanly on home `/home/files/:poster`.
        const homePoster = await fetch(`http://localhost:${server.port}/home/files/${ref.poster}`, { headers: { host: FRONT } })
        expect(homePoster.status).toBe(200)
        expect(homePoster.headers.get('content-type')).toBe('image/jpeg')

        // Privacy boundary: private DM video poster NEVER leaks on hub `/files/:poster`.
        const hubLeak = await fetch(`http://localhost:${server.port}/files/${ref.poster}`, { headers: { host: HUB } })
        expect(hubLeak.status).toBe(404)

        // Deleting the account cleans up both the DM video and its server-generated poster.
        const forgetRes = await fetch(`http://localhost:${server.port}/api/forget`, {
          method: 'POST',
          headers: { host: FRONT },
          body: await forgetProof('ada-poster'),
        })
        expect(forgetRes.status).toBe(204)
        expect((await fetch(`http://localhost:${server.port}/home/files/${ref.id}`, { headers: { host: FRONT } })).status).toBe(404)
        expect((await fetch(`http://localhost:${server.port}/home/files/${ref.poster}`, { headers: { host: FRONT } })).status).toBe(404)
        ws.close()
      } finally {
        await server.stop()
      }
    })
  }
})

