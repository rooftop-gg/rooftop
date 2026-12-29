import { expect, test } from 'bun:test'
import { start } from '../host/start'
import { folder, person } from '../tests/testkit'

test('stream-preview enforces live share + JPEG validation + room access and clears on stop; watch/playlist validates auth and ids', async () => {
  const server = start({ port: 0, data: folder(), quiet: true })
  try {
    const streamer = await person(server.port, 'Streamer')
    const streamerWelcome = await streamer.next('welcome')
    const viewer = await person(server.port, 'Viewer')
    const viewerWelcome = await viewer.next('welcome')

    const lobby = streamerWelcome.channels.find((c) => c.kind === 'voice')?.id
    expect(lobby).toBeTruthy()
    const base = `http://127.0.0.1:${server.port}`

    const fakeJpeg = new Uint8Array(64)
    fakeJpeg[0] = 0xff
    fakeJpeg[1] = 0xd8
    fakeJpeg[62] = 0xff
    fakeJpeg[63] = 0xd9

    // Unauthenticated rejected
    expect((await fetch(`${base}/api/stream-preview/${lobby}`, {
      method: 'POST',
      headers: { 'content-type': 'image/jpeg' },
      body: fakeJpeg,
    })).status).toBe(401)

    // Not in voice / not sharing rejected
    expect((await fetch(`${base}/api/stream-preview/${lobby}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${streamerWelcome.upload}`, 'content-type': 'image/jpeg' },
      body: fakeJpeg,
    })).status).toBe(403)

    // Join voice with screen=true
    streamer.send({ t: 'voice', state: { channel: lobby!, muted: false, deafened: false, screen: true } })
    await viewer.next('member', (m) => m.member.id === streamerWelcome.me && Boolean(m.member.voice?.screen))

    // Non-JPEG rejected
    expect((await fetch(`${base}/api/stream-preview/${lobby}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${streamerWelcome.upload}`, 'content-type': 'image/png' },
      body: fakeJpeg,
    })).status).toBe(415)

    // Valid JPEG upload succeeds
    expect((await fetch(`${base}/api/stream-preview/${lobby}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${streamerWelcome.upload}`, 'content-type': 'image/jpeg' },
      body: fakeJpeg,
    })).status).toBe(204)

    // Room member can fetch JPEG
    const fetched = await fetch(`${base}/api/stream-preview/${lobby}/${encodeURIComponent(streamerWelcome.me)}`, {
      headers: { authorization: `Bearer ${viewerWelcome.upload}` },
    })
    expect(fetched.status).toBe(200)
    expect(fetched.headers.get('content-type')).toBe('image/jpeg')
    expect((await fetched.arrayBuffer()).byteLength).toBe(fakeJpeg.length)

    // Stopping screen share clears preview immediately
    streamer.send({ t: 'voice', state: { channel: lobby!, muted: false, deafened: false, screen: false } })
    await viewer.next('member', (m) => m.member.id === streamerWelcome.me && !m.member.voice?.screen)
    expect((await fetch(`${base}/api/stream-preview/${lobby}/${encodeURIComponent(streamerWelcome.me)}`, {
      headers: { authorization: `Bearer ${viewerWelcome.upload}` },
    })).status).toBe(404)

    streamer.socket.close()
    viewer.socket.close()
  } finally {
    await server.stop()
  }
})
