// Unit tests for S3/R2 object storage adapter and local-disk fallback.
import { describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildPresignedPutUrl, mediaExtension, openBlobStore } from './blob'
import { handleDirectEncryptedUpload } from './direct-upload'
import { StorageCapGuard, UploadQuotaTracker } from './upload-quota'

describe('blob storage adapter', () => {
  test('maps verified MIME types to canonical CDN-cacheable extensions', () => {
    expect(mediaExtension('video/mp4')).toBe('.mp4')
    expect(mediaExtension('video/webm')).toBe('.webm')
    expect(mediaExtension('image/webp')).toBe('.webp')
    expect(mediaExtension('audio/wav')).toBe('.wav')
    expect(mediaExtension('application/pdf')).toBe('.pdf')
    expect(mediaExtension('model/gltf-binary')).toBe('.glb')
    expect(mediaExtension('model/gltf+json')).toBe('.gltf')
    expect(mediaExtension('model/obj')).toBe('.obj')
    expect(mediaExtension('application/vnd.autodesk.fbx')).toBe('.fbx')
    expect(mediaExtension('model/stl')).toBe('.stl')
    expect(mediaExtension('model/vnd.usdz+zip')).toBe('.usdz')
    expect(mediaExtension('model/ply')).toBe('.ply')
    expect(mediaExtension('model/3mf')).toBe('.3mf')
    expect(mediaExtension('model/vnd.collada+xml')).toBe('.dae')
    expect(mediaExtension('application/x-blender')).toBe('.blend')
    expect(mediaExtension('application/octet-stream')).toBe('.bin')
  })

  test('falls back cleanly to local disk with Range/206 support when R2 is not configured', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rooftop-blob-local-'))
    try {
      const store = openBlobStore(null)
      expect(store.enabled).toBe(false)
      const file = { id: 'a'.repeat(32), type: 'video/mp4', name: 'clip.mp4' }
      const localPath = join(dir, file.id)
      const bytes = new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9])

      await store.put('places/demo', file, bytes, localPath)
      const res = await store.serve(new Request('https://demo.rooftop.gg/files/' + file.id, { headers: { Range: 'bytes=0-3' } }), 'places/demo', file, localPath)
      expect(res.status).toBe(206)
      expect(res.headers.get('content-range')).toBe('bytes 0-3/10')
      expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array([0, 1, 2, 3]))

      expect(await store.readBytes('places/demo', file, localPath)).toEqual(bytes)
      await store.remove('places/demo', file, localPath)
      expect(await store.readBytes('places/demo', file, localPath)).toBeNull()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('uploads directly to R2 with immutable Cache-Control, redirects inline playback to public CDN, and streams forced downloads server-side', async () => {
    const seen: { method: string; path: string; headers: Record<string, string>; body: Uint8Array }[] = []
    const srv = Bun.serve({
      port: 0,
      async fetch(req) {
        const url = new URL(req.url)
        const headers: Record<string, string> = {}
        req.headers.forEach((v, k) => { headers[k.toLowerCase()] = v })
        const body = req.method === 'PUT' ? new Uint8Array(await req.arrayBuffer()) : new Uint8Array()
        seen.push({ method: req.method, path: url.pathname, headers, body })
        if (req.method === 'GET' || req.method === 'HEAD') {
          const lastPut = [...seen].reverse().find((x) => x.method === 'PUT' && x.path === url.pathname)
          if (!lastPut) return new Response('Not found', { status: 404 })
          const data = lastPut.body
          if (headers.range === 'bytes=1-2') {
            const slice = data.subarray(1, 3)
            return new Response(req.method === 'HEAD' ? null : Buffer.from(slice), {
              status: 206,
              headers: { 'content-length': String(slice.length), 'content-range': `bytes 1-2/${data.length}`, 'accept-ranges': 'bytes' },
            })
          }
          return new Response(req.method === 'HEAD' ? null : Buffer.from(data), {
            status: 200,
            headers: { 'content-length': String(data.length), 'accept-ranges': 'bytes', etag: '"abc"' },
          })
        }
        return new Response('', { status: 200 })
      },
    })
    const dir = mkdtempSync(join(tmpdir(), 'rooftop-blob-r2-'))
    try {
      const store = openBlobStore({
        endpoint: srv.url.origin,
        bucket: 'rooftop-media',
        accessKeyId: 'test-ak',
        secretAccessKey: 'test-sk',
        publicUrl: 'https://media.rooftop.gg',
      })
      expect(store.enabled).toBe(true)
      const file = { id: 'b'.repeat(32), type: 'video/mp4', name: 'launch.mp4' }
      const localPath = join(dir, file.id)
      const bytes = new Uint8Array([10, 20, 30, 40])

      await store.put('places/ayk-s-server', file, bytes, localPath)
      expect(seen).toHaveLength(1)
      expect(seen[0]!.method).toBe('PUT')
      expect(seen[0]!.path).toBe(`/rooftop-media/places/ayk-s-server/${file.id}.mp4`)
      expect(seen[0]!.headers['content-type']).toBe('video/mp4')
      expect(seen[0]!.headers['cache-control']).toBe('public, max-age=31536000, immutable')
      expect(seen[0]!.headers['content-disposition']).toContain('inline')
      expect(seen[0]!.headers.authorization).toContain('AWS4-HMAC-SHA256 Credential=test-ak/')

      // Inline serve redirects straight to custom R2 CDN domain with extension.
      const inlineRes = await store.serve(new Request(`https://ayk-s-server.rooftop.gg/files/${file.id}`), 'places/ayk-s-server', file, localPath)
      expect(inlineRes.status).toBe(302)
      expect(inlineRes.headers.get('location')).toBe(`https://media.rooftop.gg/places/ayk-s-server/${file.id}.mp4`)
      expect(inlineRes.headers.get('access-control-allow-origin')).toBe('*')

      // Forced download streams directly via the server with attachment disposition (works with IP-scoped R2 keys).
      const dlRes = await store.serve(new Request(`https://ayk-s-server.rooftop.gg/files/${file.id}?download=1`), 'places/ayk-s-server', file, localPath)
      expect(dlRes.status).toBe(200)
      expect(dlRes.headers.get('location')).toBeNull()
      expect(dlRes.headers.get('content-disposition')).toContain('attachment; filename="launch.mp4"')
      expect(dlRes.headers.get('content-type')).toBe('video/mp4')
      expect(dlRes.headers.get('cache-control')).toBe('no-store')
      expect(dlRes.headers.get('x-content-type-options')).toBe('nosniff')
      expect(dlRes.headers.get('access-control-allow-origin')).toBe('*')
      expect(new Uint8Array(await dlRes.arrayBuffer())).toEqual(bytes)

      // Forced download supports Range (206) and HEAD cleanly.
      const rangeRes = await store.serve(new Request(`https://ayk-s-server.rooftop.gg/files/${file.id}?download=1`, { headers: { Range: 'bytes=1-2' } }), 'places/ayk-s-server', file, localPath)
      expect(rangeRes.status).toBe(206)
      expect(rangeRes.headers.get('content-range')).toBe('bytes 1-2/4')
      expect(new Uint8Array(await rangeRes.arrayBuffer())).toEqual(new Uint8Array([20, 30]))

      const headRes = await store.serve(new Request(`https://ayk-s-server.rooftop.gg/files/${file.id}?download=1`, { method: 'HEAD' }), 'places/ayk-s-server', file, localPath)
      expect(headRes.status).toBe(200)
      expect(headRes.headers.get('content-length')).toBe('4')
      expect((await headRes.arrayBuffer()).byteLength).toBe(0)

      // Missing object in R2 falls back to local disk when present.
      const localOnly = { id: 'c'.repeat(32), type: 'audio/wav', name: 'legacy.wav' }
      const localOnlyPath = join(dir, localOnly.id)
      await Bun.write(localOnlyPath, new Uint8Array([1, 2, 3]))
      const fallbackRes = await store.serve(new Request(`https://ayk-s-server.rooftop.gg/files/${localOnly.id}?download=1`), 'places/ayk-s-server', localOnly, localOnlyPath)
      expect(fallbackRes.status).toBe(200)
      expect(fallbackRes.headers.get('content-disposition')).toContain('attachment; filename="legacy.wav"')
      expect(new Uint8Array(await fallbackRes.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]))

      // Server-side readBytes (used for invite card icons) fetches from R2 when absent locally.
      expect(await store.readBytes('places/ayk-s-server', file, localPath)).toEqual(bytes)

      // Deletion issues signed DELETE to R2.
      await store.remove('places/ayk-s-server', file, localPath)
      expect(seen.some((x) => x.method === 'DELETE' && x.path === `/rooftop-media/places/ayk-s-server/${file.id}.mp4`)).toBe(true)
    } finally {
      srv.stop()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('mints HMAC-SHA256 expiring edge URLs verified end-to-end by the media.rooftop.gg Edge Worker', async () => {
    const { handleMediaRequest } = await import('../../worker/media')
    const signingKey = 'edge-signing-key-256bit-test-value-abcdef'
    const store = openBlobStore({
      endpoint: 'https://r2.invalid',
      bucket: 'rooftop-media',
      accessKeyId: 'ak',
      secretAccessKey: 'sk',
      publicUrl: 'https://media.rooftop.gg',
      signingKey,
    })
    const homeFile = { id: 'd'.repeat(32), type: 'audio/wav', name: 'clip-heri.wav' }
    const placeFile = { id: 'e'.repeat(32), type: 'image/png', name: undefined }
    const wavBytes = new Uint8Array([82, 73, 70, 70, 9, 8, 7, 6])
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2])
    const r2Objects: Record<string, { bytes: Uint8Array; contentType: string; contentDisposition: string }> = {
      [`home/${homeFile.id}.wav`]: { bytes: wavBytes, contentType: 'audio/wav', contentDisposition: 'inline; filename="clip-heri.wav"' },
      [`places/ayk-s-server/${placeFile.id}.png`]: { bytes: pngBytes, contentType: 'image/png', contentDisposition: 'inline' },
    }
    const env = {
      SIGNING_KEY: signingKey,
      MEDIA: {
        async head(key: string) {
          const item = r2Objects[key]
          return item ? { key, size: item.bytes.length, etag: 'e1', httpMetadata: { contentType: item.contentType, contentDisposition: item.contentDisposition } } : null
        },
        async get(key: string) {
          const item = r2Objects[key]
          if (!item) return null
          return {
            key,
            size: item.bytes.length,
            etag: 'e1',
            httpMetadata: { contentType: item.contentType, contentDisposition: item.contentDisposition },
            body: new ReadableStream({ start(c) { c.enqueue(item.bytes); c.close() } }),
          }
        },
      },
    }

    // 1. DM forced download redirects to signed edge URL and streams attachment directly from Worker.
    const dlRedirect = await store.serve(new Request(`https://new.rooftop.gg/home/files/${homeFile.id}?download=1`), 'home', homeFile, '/nonexistent')
    expect(dlRedirect.status).toBe(302)
    expect(dlRedirect.headers.get('cache-control')).toBe('no-store')
    const dlLoc = dlRedirect.headers.get('location')!
    expect(dlLoc).toContain('https://media.rooftop.gg/home/')
    expect(dlLoc).toContain('dl=1')
    expect(dlLoc).toContain('hm=')
    const edgeDl = await handleMediaRequest(new Request(dlLoc), env)
    expect(edgeDl.status).toBe(200)
    expect(edgeDl.headers.get('content-disposition')).toContain('attachment; filename="clip-heri.wav"')
    expect(edgeDl.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox")
    expect(new Uint8Array(await edgeDl.arrayBuffer())).toEqual(wavBytes)

    // 2. Room inline image redirects with public 1h cache + signed edge URL verified by Worker.
    const placeRedirect = await store.serve(new Request(`https://hub.rooftop.gg/files/${placeFile.id}`), 'places/ayk-s-server', placeFile, '/nonexistent')
    expect(placeRedirect.status).toBe(302)
    expect(placeRedirect.headers.get('cache-control')).toBe('public, max-age=3600')
    const placeLoc = placeRedirect.headers.get('location')!
    const edgePlace = await handleMediaRequest(new Request(placeLoc), env)
    expect(edgePlace.status).toBe(200)
    expect(edgePlace.headers.get('cache-control')).toContain('public, max-age=')
    expect(new Uint8Array(await edgePlace.arrayBuffer())).toEqual(pngBytes)

    // 3. Home inline DM uses private 10-min redirect cache and private edge cache.
    const homeInline = await store.serve(new Request(`https://new.rooftop.gg/home/files/${homeFile.id}`), 'home', homeFile, '/nonexistent')
    expect(homeInline.status).toBe(302)
    expect(homeInline.headers.get('cache-control')).toBe('private, max-age=600')
    const edgeHome = await handleMediaRequest(new Request(homeInline.headers.get('location')!), env)
    expect(edgeHome.status).toBe(200)
    expect(edgeHome.headers.get('cache-control')).toBe('private, max-age=600')
  })

  test('direct-to-R2 presigned PUT binds content-length, verifies HEAD on confirm, and falls back cleanly on self-host', async () => {
    // 1. Self-host without R2 returns { direct: false } cleanly.
    const localStore = openBlobStore(null)
    const quota = new UploadQuotaTracker()
    const storageCap = new StorageCapGuard({ limitBytes: 0, readTotalBytes: () => 0 })
    const selfHostRes = await handleDirectEncryptedUpload(
      new Request('https://selfhost.example/api/files?encrypted=1&presign=1', {
        method: 'POST',
        body: JSON.stringify({ size: 2048 }),
      }),
      new URL('https://selfhost.example/api/files?encrypted=1&presign=1'),
      {
        blob: localStore,
        namespace: 'places/self',
        localPathOf: (id) => `/tmp/${id}`,
        secret: 'secret-salt',
        member: 'alice',
        quota,
        storageCap,
        commitFile: () => {},
        answer: (status, body) => Response.json(body, { status }),
      },
    )
    expect(selfHostRes?.status).toBe(200)
    expect(await selfHostRes!.json()).toEqual({ direct: false })

    // 2. With R2 configured: presign -> client PUT straight to R2 -> confirm verifies HEAD size and commits.
    const objects = new Map<string, Uint8Array>()
    const r2Srv = Bun.serve({
      port: 0,
      async fetch(req) {
        const url = new URL(req.url)
        if (req.method === 'PUT') {
          const copySrc = req.headers.get('x-amz-copy-source')
          if (copySrc) {
            if (!req.headers.get('authorization')?.startsWith('AWS4-HMAC-SHA256')) {
              return new Response('missing auth', { status: 403 })
            }
            const srcPath = decodeURIComponent(copySrc.startsWith('/') ? copySrc : `/${copySrc}`)
            const srcObj = objects.get(srcPath)
            if (!srcObj) return new Response('NoSuchKey', { status: 404 })
            objects.set(url.pathname, new Uint8Array(srcObj))
            return new Response('<CopyObjectResult/>', { status: 200 })
          }
          if (!url.searchParams.get('X-Amz-Signature') || !url.searchParams.get('X-Amz-SignedHeaders')?.includes('content-length')) {
            return new Response('missing sig', { status: 403 })
          }
          const body = new Uint8Array(await req.arrayBuffer())
          objects.set(url.pathname, body)
          return new Response('', { status: 200 })
        }
        if (req.method === 'DELETE') {
          objects.delete(url.pathname)
          return new Response('', { status: 204 })
        }
        if (req.method === 'HEAD') {
          const obj = objects.get(url.pathname)
          if (!obj) return new Response('Not found', { status: 404 })
          return new Response(null, { status: 200, headers: { 'content-length': String(obj.length) } })
        }
        return new Response('Method not allowed', { status: 405 })
      },
    })
    try {
      const cfg = {
        endpoint: r2Srv.url.origin,
        bucket: 'rooftop-media',
        accessKeyId: 'ak-test',
        secretAccessKey: 'sk-test',
        publicUrl: 'https://media.rooftop.gg',
      }
      const r2Store = openBlobStore(cfg)
      const presigned = buildPresignedPutUrl(cfg, 'home/abc.bin', { contentLength: 1024, contentType: 'application/octet-stream' })
      expect(presigned.url).toContain('X-Amz-Algorithm=AWS4-HMAC-SHA256')
      expect(presigned.url).toContain('X-Amz-SignedHeaders=content-length%3Bcontent-type%3Bhost')
      expect(presigned.headers['content-length']).toBe('1024')

      const committed: { id: string; size: number; member: string }[] = []
      let usedBytes = 0
      const warned: [number, number][] = []
      const cap = new StorageCapGuard({
        limitBytes: 10_000,
        readTotalBytes: () => usedBytes,
        onWarn: (u, l) => warned.push([u, l]),
      })
      const ctx = {
        blob: r2Store,
        namespace: 'home',
        localPathOf: (id: string) => `/tmp/${id}`,
        secret: 'home-salt-123',
        member: 'alice',
        quota: new UploadQuotaTracker(),
        storageCap: cap,
        commitFile: (ref: { id: string }, size: number, member: string) => {
          usedBytes += size
          committed.push({ id: ref.id, size, member })
        },
        answer: (status: number, body: unknown) => Response.json(body, { status }),
      }

      const ciphertext = new Uint8Array(8_500).fill(0x5a)
      const presignRes = await handleDirectEncryptedUpload(
        new Request('https://new.rooftop.gg/api/home/files?encrypted=1&presign=1', {
          method: 'POST',
          body: JSON.stringify({ size: ciphertext.length }),
        }),
        new URL('https://new.rooftop.gg/api/home/files?encrypted=1&presign=1'),
        ctx,
      )
      expect(presignRes?.status).toBe(200)
      const grant = await presignRes!.json() as { direct: boolean; id: string; putUrl: string; headers: Record<string, string>; expiresAt: number; confirmToken: string }
      expect(grant.direct).toBe(true)
      // 8500 / 10000 = 85% >= 80% -> fired warning alert!
      expect(warned.length).toBe(1)

      // Confirm BEFORE uploading to R2 must fail cleanly (400 missing object).
      const earlyConfirm = await handleDirectEncryptedUpload(
        new Request('https://new.rooftop.gg/api/home/files?encrypted=1&confirm=1', {
          method: 'POST',
          body: JSON.stringify({ id: grant.id, size: ciphertext.length, expiresAt: grant.expiresAt, confirmToken: grant.confirmToken }),
        }),
        new URL('https://new.rooftop.gg/api/home/files?encrypted=1&confirm=1'),
        ctx,
      )
      expect(earlyConfirm?.status).toBe(400)

      // Client PUTs straight to R2 presigned URL (zero bytes to VPS).
      const putRes = await fetch(grant.putUrl, { method: 'PUT', headers: grant.headers, body: ciphertext })
      expect(putRes.status).toBe(200)

      // Tampered confirmToken must be rejected (403).
      const badToken = await handleDirectEncryptedUpload(
        new Request('https://new.rooftop.gg/api/home/files?encrypted=1&confirm=1', {
          method: 'POST',
          body: JSON.stringify({ id: grant.id, size: ciphertext.length, expiresAt: grant.expiresAt, confirmToken: '0'.repeat(64) }),
        }),
        new URL('https://new.rooftop.gg/api/home/files?encrypted=1&confirm=1'),
        ctx,
      )
      expect(badToken?.status).toBe(403)

      // Valid confirm succeeds and commits DB row.
      const okConfirm = await handleDirectEncryptedUpload(
        new Request('https://new.rooftop.gg/api/home/files?encrypted=1&confirm=1', {
          method: 'POST',
          body: JSON.stringify({ id: grant.id, size: ciphertext.length, expiresAt: grant.expiresAt, confirmToken: grant.confirmToken }),
        }),
        new URL('https://new.rooftop.gg/api/home/files?encrypted=1&confirm=1'),
        ctx,
      )
      expect(okConfirm?.status).toBe(200)
      expect(await okConfirm!.json()).toEqual({ id: grant.id, type: 'application/octet-stream', width: 0, height: 0, size: ciphertext.length, encrypted: true })
      expect(committed).toEqual([{ id: grant.id, size: ciphertext.length, member: 'alice' }])
      expect(objects.get(`/rooftop-media/home/${grant.id}.bin`)).toEqual(ciphertext)
      expect(objects.has(`/rooftop-media/_staging/home/${grant.id}.bin`)).toBe(false)

      // Next upload exceeding storage cap (8500 + 2000 > 10000) is rejected with 507.
      const overCap = await handleDirectEncryptedUpload(
        new Request('https://new.rooftop.gg/api/home/files?encrypted=1&presign=1', {
          method: 'POST',
          body: JSON.stringify({ size: 2000 }),
        }),
        new URL('https://new.rooftop.gg/api/home/files?encrypted=1&presign=1'),
        ctx,
      )
      expect(overCap?.status).toBe(507)
    } finally {
      r2Srv.stop()
    }
  })
})
