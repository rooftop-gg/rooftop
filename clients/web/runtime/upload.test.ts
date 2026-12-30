import { afterEach, expect, test } from 'bun:test'

const real = { fetch: globalThis.fetch, XMLHttpRequest: globalThis.XMLHttpRequest }
const { createNet } = await import('./net')
const { createHome } = await import('./home')
const { askedAgain, isUnchecked, UNCHECKED_WAITS } = await import('./upload')

afterEach(() => { globalThis.fetch = real.fetch; globalThis.XMLHttpRequest = real.XMLHttpRequest })

const place = createNet({} as Parameters<typeof createNet>[0])
const front = createHome('https://front.test', async () => null)
const file = new Blob(['hello'], { type: 'text/plain' })

/** The last request, as its address after the server's own part. */
const asked: { url: string; method?: string; type?: string | null; body?: unknown }[] = []
const answer = (status: number, body: string): void => {
  asked.length = 0
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    asked.push({ url: url.slice(url.indexOf('/api/')), method: init.method, type: new Headers(init.headers).get('content-type'), body: init.body })
    return new Response(body, { status })
  }) as unknown as typeof fetch
}

/** A request the browser follows: it says half, then ends as told. */
const follow = (end: 'load' | 'error' | 'timeout' | 'abort', status = 200, body = ''): void => {
  asked.length = 0
  globalThis.XMLHttpRequest = class {
    upload: { onprogress?: (ev: object) => void } = {}
    status = status
    responseText = body
    timeout = 0
    onload?: () => void
    onerror?: () => void
    ontimeout?: () => void
    onabort?: () => void
    #one: (typeof asked)[number] = { url: '' }
    open(method: string, url: string) { this.#one = { url: url.slice(url.indexOf('/api/')), method } }
    setRequestHeader(name: string, value: string) { if (name === 'content-type') this.#one.type = value }
    send(sent: unknown) {
      asked.push({ ...this.#one, body: sent })
      expect(this.timeout).toBe(180_000)
      this.upload.onprogress?.({ lengthComputable: true, loaded: 1, total: 2 })
      this.upload.onprogress?.({ lengthComputable: true, loaded: 2, total: 2 })
      this[`on${end}`]?.()
    }
  } as unknown as typeof XMLHttpRequest
}

for (const [where, at, one, words] of [
  ['a server', '/api/files', place, (_: number) => 'the file was refused'],
  ['the front desk', '/api/home/files', front, (status: number) => `the file was refused: ${status}`],
] as const) {
  test(`${where}: a file goes with its name, its size and its type`, async () => {
    answer(200, '{"id":"f1"}')
    expect(await one.uploadFile(file, 'a b.txt', 10.4, 20.6)).toEqual({ id: 'f1' } as never)
    expect(asked).toEqual([{ url: `${at}?name=a+b.txt&w=10&h=21`, method: 'POST', type: file.type, body: file }])
    await one.uploadFile(new Blob(['x']), '', 10)
    expect(asked[1]).toMatchObject({ url: at, type: 'application/octet-stream' })
    await one.uploadEncrypted(file)
    expect(asked[2]).toMatchObject({ url: `${at}?encrypted=1`, type: 'application/octet-stream' })
  })

  test(`${where}: progress stops at 99 until the server has the file`, async () => {
    follow('load', 200, '{"id":"f2"}')
    const seen: number[] = []
    expect(await one.uploadFile(file, 'a.txt', undefined, undefined, (percent) => seen.push(percent))).toEqual({ id: 'f2' } as never)
    expect(await one.uploadEncrypted(file, (percent) => seen.push(percent))).toEqual({ id: 'f2' } as never)
    expect(seen).toEqual([50, 99, 100, 50, 99, 100])
    expect(asked.map((x) => [x.url, x.type])).toEqual([[`${at}?name=a.txt`, file.type], [`${at}?encrypted=1`, 'application/octet-stream']])
  })

  test(`${where}: a refusal says its reason and its status`, async () => {
    const send = [(p?: () => void) => one.uploadFile(file, 'a', undefined, undefined, p), (p?: () => void) => one.uploadEncrypted(file, p)]
    for (const go of send) {
      answer(413, '{"error":"too_large"}')
      await expect(go()).rejects.toMatchObject({ message: 'too_large', status: 413 })
      answer(502, 'down')
      await expect(go()).rejects.toMatchObject({ message: words(502), status: 502 })
      follow('load', 413, '{"error":"too_large"}')
      await expect(go(() => {})).rejects.toMatchObject({ message: 'too_large', status: 413 })
      follow('load', 502, 'down')
      await expect(go(() => {})).rejects.toMatchObject({ message: words(502), status: 502 })
      for (const [end, message] of [['error', 'network error'], ['timeout', 'upload timed out'], ['abort', 'upload aborted']] as const) {
        follow(end)
        await expect(go(() => {})).rejects.toMatchObject({ message })
      }
    }
  })
}

test('a file the server could not check is asked again by itself, twice at most; a refused one never', async () => {
  const refusal = (status: number, message: string, code?: string) => Object.assign(new Error(message), { status, code })
  const asks = async (error: Error, good = Infinity): Promise<[number, unknown]> => {
    let n = 0
    const end = await askedAgain(async () => { n += 1; if (n < good) throw error; return 'kept' }, [1, 1]).catch((e: unknown) => e)
    return [n, end]
  }
  const away = refusal(503, 'later words', 'scan_unavailable')
  expect(UNCHECKED_WAITS).toHaveLength(2)
  expect(await asks(away, 2)).toEqual([2, 'kept'])
  expect(await asks(away)).toEqual([3, away])
  for (const other of [refusal(422, 'x', 'malware'), refusal(415, 'x', 'file_type_unsupported'), refusal(503, 'server busy, retry shortly'), new Error('network error')]) {
    expect(isUnchecked(other)).toBe(false)
    expect((await asks(other))[0]).toBe(1)
  }
  // A server from before the code.
  expect(isUnchecked(refusal(503, 'antivirus unavailable'))).toBe(true)
})

test('the code of a refusal reaches the screen, followed or not', async () => {
  const body = '{"error":"file blocked by security scan","code":"malware"}'
  answer(422, body)
  await expect(place.uploadFile(file, 'a')).rejects.toMatchObject({ status: 422, code: 'malware' })
  await expect(place.upload(file, 1, 1)).rejects.toMatchObject({ status: 422, code: 'malware' })
  await expect(front.upload(file, 1, 1)).rejects.toMatchObject({ status: 422, code: 'malware' })
  follow('load', 422, body)
  await expect(front.uploadFile(file, 'a', undefined, undefined, () => {})).rejects.toMatchObject({ status: 422, code: 'malware' })
})

test('large encrypted blobs (>= 64 KB) use direct-to-R2 presigned PUT when supported and fall back on self-host', async () => {
  const large = new Blob([new Uint8Array(70_000).fill(0x42)])
  const calls: { url: string; method: string }[] = []
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url: String(url), method: init.method ?? 'GET' })
    if (String(url).includes('presign=1')) {
      return Response.json({
        direct: true,
        id: 'a'.repeat(32),
        putUrl: 'https://r2.example/bucket/home/aaa.bin?X-Amz-Signature=sig',
        headers: { 'content-type': 'application/octet-stream', 'content-length': '70000' },
        expiresAt: Date.now() + 60_000,
        confirmToken: 'b'.repeat(64),
      })
    }
    if (String(url).startsWith('https://r2.example/')) {
      return new Response('', { status: 200 })
    }
    if (String(url).includes('confirm=1')) {
      return Response.json({ id: 'a'.repeat(32), type: 'application/octet-stream', width: 0, height: 0, size: 70_000, encrypted: true })
    }
    return new Response('unexpected', { status: 500 })
  }) as unknown as typeof fetch

  const res = await front.uploadEncrypted(large)
  expect(res.id).toBe('a'.repeat(32))
  expect(calls.map((c) => `${c.method} ${c.url.includes('r2.example') ? 'R2' : c.url.slice(c.url.indexOf('/api/'))}`)).toEqual([
    'POST /api/home/files?encrypted=1&presign=1',
    'PUT R2',
    'POST /api/home/files?encrypted=1&confirm=1',
  ])
})

test('large public video files (>= 256 KB) use direct-to-R2 presigned PUT and fall back cleanly on self-host', async () => {
  const bigMp4 = new Blob([new Uint8Array(270_000)], { type: 'video/mp4' })
  const calls: { url: string; method: string }[] = []
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url: String(url), method: init.method ?? 'GET' })
    if (String(url).includes('presign=1')) {
      return Response.json({
        direct: true,
        id: 'c'.repeat(32),
        contentType: 'video/mp4',
        putUrl: 'https://r2.example/bucket/places/demo/ccc.mp4?X-Amz-Signature=sig',
        headers: { 'content-type': 'video/mp4', 'content-length': '270000' },
        expiresAt: Date.now() + 60_000,
        confirmToken: 'd'.repeat(64),
      })
    }
    if (String(url).startsWith('https://r2.example/')) return new Response('', { status: 200 })
    if (String(url).includes('confirm=1')) {
      return Response.json({ id: 'c'.repeat(32), type: 'video/mp4', width: 1280, height: 720, name: 'clip.mp4', size: 270_000 })
    }
    return new Response('unexpected', { status: 500 })
  }) as unknown as typeof fetch

  const res = await place.uploadFile(bigMp4, 'clip.mp4', 1280, 720)
  expect(res.id).toBe('c'.repeat(32))
  expect(calls.map((c) => `${c.method} ${c.url.includes('r2.example') ? 'R2' : c.url.slice(c.url.indexOf('/api/'))}`)).toEqual([
    'POST /api/files?presign=1',
    'PUT R2',
    'POST /api/files?confirm=1',
  ])
})

test('resumable multipart upload (>= 16 MiB) renews expired part URLs and confirms, or aborts on failure', async () => {
  const bigVideo = new Blob([new Uint8Array(17 * 1024 * 1024)], { type: 'video/mp4' })
  const seen: string[] = []
  let part2Attempts = 0
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    const u = String(url)
    seen.push(`${init.method ?? 'GET'} ${u.includes('r2.example') ? u.slice(u.indexOf('part=')) : u.slice(u.indexOf('/api/'))}`)
    if (u.includes('presign=1')) {
      return Response.json({
        direct: true,
        multipart: true,
        id: 'e'.repeat(32),
        uploadId: 'mp-up-1',
        contentType: 'video/mp4',
        partSize: 8 * 1024 * 1024,
        partCount: 3,
        parts: [
          { partNumber: 1, size: 8 * 1024 * 1024, putUrl: 'https://r2.example/up?part=1' },
          { partNumber: 2, size: 8 * 1024 * 1024, putUrl: 'https://r2.example/up?part=2' },
          { partNumber: 3, size: 1 * 1024 * 1024, putUrl: 'https://r2.example/up?part=3' },
        ],
        expiresAt: Date.now() + 60_000,
        confirmToken: 'f'.repeat(64),
      })
    }
    if (u === 'https://r2.example/up?part=2') {
      part2Attempts += 1
      return new Response('', { status: 403 })
    }
    if (u.includes('presign_part=1')) {
      return Response.json({ partNumber: 2, putUrl: 'https://r2.example/up?part=2&renewed=1' })
    }
    if (u.startsWith('https://r2.example/up?part=')) {
      const n = new URL(u).searchParams.get('part')
      return new Response('', { status: 200, headers: { etag: `"etag-${n}"` } })
    }
    if (u.includes('confirm=1')) {
      const body = JSON.parse(String(init.body)) as { parts: { partNumber: number; etag: string }[] }
      expect(body.parts).toEqual([
        { partNumber: 1, etag: '"etag-1"' },
        { partNumber: 2, etag: '"etag-2"' },
        { partNumber: 3, etag: '"etag-3"' },
      ])
      return Response.json({ id: 'e'.repeat(32), type: 'video/mp4', width: 1920, height: 1080, name: 'big.mp4', size: bigVideo.size })
    }
    return new Response('unexpected', { status: 500 })
  }) as unknown as typeof fetch

  const res = await place.uploadFile(bigVideo, 'big.mp4', 1920, 1080)
  expect(res.id).toBe('e'.repeat(32))
  expect(part2Attempts).toBe(1)
  expect(seen.some((s) => s.includes('presign_part=1'))).toBe(true)
  expect(seen.at(-1)).toBe('POST /api/files?confirm=1')
})

test('multipart failure (e.g. missing ETag CORS) aborts cleanly and never falls back to origin POST', async () => {
  const bigVideo = new Blob([new Uint8Array(17 * 1024 * 1024)], { type: 'video/mp4' })
  const seen: string[] = []
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    const u = String(url)
    seen.push(`${init.method ?? 'GET'} ${u.includes('r2.example') ? 'R2' : u.slice(u.indexOf('/api/'))}`)
    if (u.includes('presign=1')) {
      return Response.json({
        direct: true,
        multipart: true,
        id: 'a'.repeat(32),
        uploadId: 'mp-fail-1',
        contentType: 'video/mp4',
        partSize: 8 * 1024 * 1024,
        partCount: 3,
        parts: [
          { partNumber: 1, size: 8 * 1024 * 1024, putUrl: 'https://r2.example/up?part=1' },
          { partNumber: 2, size: 8 * 1024 * 1024, putUrl: 'https://r2.example/up?part=2' },
          { partNumber: 3, size: 1 * 1024 * 1024, putUrl: 'https://r2.example/up?part=3' },
        ],
        expiresAt: Date.now() + 60_000,
        confirmToken: 'b'.repeat(64),
      })
    }
    if (u.startsWith('https://r2.example/')) {
      // Simulate missing Access-Control-Expose-Headers: ETag
      return new Response('', { status: 200 })
    }
    if (u.includes('abort=1')) {
      return Response.json({ ok: true })
    }
    return new Response('should-not-post', { status: 500 })
  }) as unknown as typeof fetch

  await expect(place.uploadFile(bigVideo, 'big.mp4', 1920, 1080)).rejects.toThrow('missing part etag')
  expect(seen.some((s) => s.includes('abort=1'))).toBe(true)
  expect(seen.some((s) => s.startsWith('POST /api/files?name='))).toBe(false)
})
