// Direct-to-object-storage presigned upload security & routing tests (encrypted + public videos/files).
import { expect, test } from 'bun:test'
import { join } from 'node:path'
import type { FileRef } from '../../shared/protocol'
import { mediaExtension, type BlobStore } from './blob'
import { handleDirectUpload, resolvePublicDirectType, sweepExpiredPresigns } from './direct-upload'
import { StorageCapGuard, UploadQuotaTracker } from './upload-quota'

function memoryBlobStore(enabled = true) {
  const objects = new Map<string, Uint8Array>()
  const keyOf = (ns: string, file: Pick<FileRef, 'id' | 'type'>) => `${ns}/${file.id}${mediaExtension(file.type)}`
  const store: BlobStore = {
    enabled,
    keyOf,
    async put(ns, file, bytes) {
      objects.set(keyOf(ns, file), new Uint8Array(bytes))
    },
    presignPut(ns, file, opts) {
      if (!enabled) return null
      const key = keyOf(ns, file)
      return {
        url: `https://r2.test/bucket/${key}?sig=ok`,
        key,
        headers: { 'content-type': opts.contentType, 'content-length': String(opts.contentLength) },
        expiresAt: Date.now() + 60_000,
      }
    },
    async promoteStaged(stagingNs, targetNs, file) {
      const src = objects.get(keyOf(stagingNs, file))
      if (!src) throw new Error('missing staged object')
      objects.set(keyOf(targetNs, file), new Uint8Array(src))
    },
    async head(ns, file) {
      const found = objects.get(keyOf(ns, file))
      return found ? { exists: true, size: found.length } : { exists: false, size: 0 }
    },
    serve() { return new Response('ok') },
    async readBytes(ns, file) {
      return objects.get(keyOf(ns, file)) ?? null
    },
    async readRange(ns, file, _local, start, end) {
      const found = objects.get(keyOf(ns, file))
      return found ? found.subarray(start, end + 1) : null
    },
    async remove(ns, file) {
      objects.delete(keyOf(ns, file))
    },
  }
  return { store, objects }
}

function makeCtx(blob: BlobStore, committed: FileRef[]) {
  return {
    blob,
    namespace: 'places/jp-guild',
    localPathOf: (id: string) => join('/tmp', id),
    secret: 'test-file-salt-0123456789abcdef',
    member: 'm1',
    quota: new UploadQuotaTracker(),
    storageCap: new StorageCapGuard({ limitBytes: 0, readTotalBytes: () => 0 }),
    commitFile: (ref: FileRef) => { committed.push(ref) },
    answer: (status: number, body: unknown) => Response.json(body, { status }),
  }
}

test('resolvePublicDirectType allows videos/audio/docs/archives and keeps images on server EXIF-strip path', () => {
  expect(resolvePublicDirectType('video/mp4', 'clip.mp4')).toBe('video/mp4')
  expect(resolvePublicDirectType('video/quicktime', 'iphone.mov')).toBe('video/mp4')
  expect(resolvePublicDirectType('application/pdf', 'guide.pdf')).toBe('application/pdf')
  expect(resolvePublicDirectType('image/jpeg', 'photo.jpg')).toBeNull()
  expect(resolvePublicDirectType('image/svg+xml', 'icon.svg')).toBeNull()
  expect(resolvePublicDirectType('application/x-msdownload', 'evil.exe')).toBeNull()
})

test('direct public video upload verifies magic bytes on confirm, commits metadata, and never pulls full video when clamd is off', async () => {
  const prevClamd = process.env.ROOFTOP_CLAMD
  delete process.env.ROOFTOP_CLAMD
  const { store, objects } = memoryBlobStore(true)
  const committed: FileRef[] = []
  let readBytesCalled = false
  const origReadBytes = store.readBytes
  store.readBytes = async (...args) => { readBytesCalled = true; return origReadBytes(...args) }

  try {
    const ctx = makeCtx(store, committed)
    // Valid minimal ISO BMFF MP4 header padded to 300 KB
    const mp4 = new Uint8Array(300_000)
    mp4.set([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d], 0) // ftypisom

    const preUrl = new URL('http://local/api/files?presign=1')
    const preRes = await handleDirectUpload(new Request(preUrl.toString(), {
      method: 'POST',
      body: JSON.stringify({ size: mp4.length, name: 'highlight.mp4', contentType: 'video/mp4', width: 1920, height: 1080 }),
    }), preUrl, ctx)
    expect(preRes?.status).toBe(200)
    const grant = await preRes!.json() as { direct: boolean; id: string; contentType: string; putUrl: string; expiresAt: number; confirmToken: string }
    expect(grant.direct).toBe(true)
    expect(grant.putUrl).toContain('/_staging/places/jp-guild/')
    expect(grant.putUrl).toContain('.mp4')

    // Simulate client direct PUT to staged object key (never the final serving key)
    const stagedKey = `_staging/places/jp-guild/${grant.id}.mp4`
    const finalKey = `places/jp-guild/${grant.id}.mp4`
    objects.set(stagedKey, mp4)

    const confUrl = new URL('http://local/api/files?confirm=1')
    const confRes = await handleDirectUpload(new Request(confUrl.toString(), {
      method: 'POST',
      body: JSON.stringify({
        id: grant.id,
        size: mp4.length,
        contentType: grant.contentType,
        name: 'highlight.mp4',
        width: 1920,
        height: 1080,
        expiresAt: grant.expiresAt,
        confirmToken: grant.confirmToken,
      }),
    }), confUrl, ctx)
    expect(confRes?.status).toBe(200)
    const ref = await confRes!.json() as FileRef
    expect(ref).toMatchObject({ id: grant.id, type: 'video/mp4', width: 1920, height: 1080, name: 'highlight.mp4', size: mp4.length })
    expect(committed.length).toBe(1)
    expect(readBytesCalled).toBe(false) // Only 64 KB Range header read, zero full-file pull through origin!
    expect(objects.has(stagedKey)).toBe(false)
    expect(objects.has(finalKey)).toBe(true)

    // TOCTOU defense: reusing the presigned PUT URL to overwrite staging after confirm NEVER mutates the committed object,
    // and replaying ?confirm=1 is rejected with 409.
    const malware = new Uint8Array(mp4.length)
    malware.fill(0x41)
    objects.set(stagedKey, malware)
    expect(objects.get(finalKey)![0]).toBe(0x00)
    expect(objects.get(finalKey)![4]).toBe(0x66)
    const replay = await handleDirectUpload(new Request(confUrl.toString(), {
      method: 'POST',
      body: JSON.stringify({
        id: grant.id,
        size: mp4.length,
        contentType: grant.contentType,
        name: 'highlight.mp4',
        width: 1920,
        height: 1080,
        expiresAt: grant.expiresAt,
        confirmToken: grant.confirmToken,
      }),
    }), confUrl, ctx)
    expect(replay?.status).toBe(409)
  } finally {
    if (prevClamd === undefined) delete process.env.ROOFTOP_CLAMD; else process.env.ROOFTOP_CLAMD = prevClamd
  }
})

test('direct public upload rejects spoofed EXE/HTML and active-JS PDFs fail-closed and deletes rejected objects', async () => {
  const prevClamd = process.env.ROOFTOP_CLAMD
  delete process.env.ROOFTOP_CLAMD
  const { store, objects } = memoryBlobStore(true)
  const committed: FileRef[] = []
  try {
    const ctx = makeCtx(store, committed)

    // 1. Spoofed EXE pretending to be MP4 -> 415 + object deleted
    const exe = new Uint8Array([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00, 0x04, 0x00, 0x00, 0x00])
    const preUrl = new URL('http://local/api/files?presign=1')
    const g1 = await (await handleDirectUpload(new Request(preUrl.toString(), {
      method: 'POST',
      body: JSON.stringify({ size: exe.length, name: 'fake.mp4', contentType: 'video/mp4' }),
    }), preUrl, ctx))!.json() as { id: string; contentType: string; expiresAt: number; confirmToken: string }
    const k1 = `_staging/places/jp-guild/${g1.id}.mp4`
    objects.set(k1, exe)
    const confUrl = new URL('http://local/api/files?confirm=1')
    const r1 = await handleDirectUpload(new Request(confUrl.toString(), {
      method: 'POST',
      body: JSON.stringify({ id: g1.id, size: exe.length, contentType: g1.contentType, name: 'fake.mp4', expiresAt: g1.expiresAt, confirmToken: g1.confirmToken }),
    }), confUrl, ctx)
    expect(r1?.status).toBe(415)
    expect(objects.has(k1)).toBe(false)
    expect(objects.has(`places/jp-guild/${g1.id}.mp4`)).toBe(false)

    // 2. Active-JS PDF -> 422 + object deleted
    const badPdf = new TextEncoder().encode('%PDF-1.7\n1 0 obj << /JavaScript (app.alert(1)) >> endobj\n%%EOF')
    const g2 = await (await handleDirectUpload(new Request(preUrl.toString(), {
      method: 'POST',
      body: JSON.stringify({ size: badPdf.length, name: 'trap.pdf', contentType: 'application/pdf' }),
    }), preUrl, ctx))!.json() as { id: string; contentType: string; expiresAt: number; confirmToken: string }
    const k2 = `_staging/places/jp-guild/${g2.id}.pdf`
    objects.set(k2, badPdf)
    const r2 = await handleDirectUpload(new Request(confUrl.toString(), {
      method: 'POST',
      body: JSON.stringify({ id: g2.id, size: badPdf.length, contentType: g2.contentType, name: 'trap.pdf', expiresAt: g2.expiresAt, confirmToken: g2.confirmToken }),
    }), confUrl, ctx)
    expect(r2?.status).toBe(422)
    expect(objects.has(k2)).toBe(false)
    expect(objects.has(`places/jp-guild/${g2.id}.pdf`)).toBe(false)
    expect(committed.length).toBe(0)

    // 3. Self-hosted local disk (blob.enabled = false) returns { direct: false }
    const localBlob = memoryBlobStore(false).store
    const r3 = await handleDirectUpload(new Request(preUrl.toString(), {
      method: 'POST',
      body: JSON.stringify({ size: 500_000, name: 'clip.mp4', contentType: 'video/mp4' }),
    }), preUrl, makeCtx(localBlob, committed))
    expect(await r3!.json()).toEqual({ direct: false })

    // 4. Unsigned public bucket (signedUrlsEnabled = false) refuses direct presigned upload so _staging/ is never exposed.
    const unsignedBlob: BlobStore = { ...memoryBlobStore(true).store, signedUrlsEnabled: false }
    const r4 = await handleDirectUpload(new Request(preUrl.toString(), {
      method: 'POST',
      body: JSON.stringify({ size: 500_000, name: 'clip.mp4', contentType: 'video/mp4' }),
    }), preUrl, makeCtx(unsignedBlob, committed))
    expect(await r4!.json()).toEqual({ direct: false })

    // 5. Non-media file with EICAR past 64 KiB is scanned in full (422) and its confirmToken cannot be replayed (409).
    const eicar = 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$' + 'EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*'
    const bigTxt = new Uint8Array(90_000).fill(0x41)
    bigTxt.set(new TextEncoder().encode(eicar), 80_000)
    const g5 = await (await handleDirectUpload(new Request(preUrl.toString(), {
      method: 'POST',
      body: JSON.stringify({ size: bigTxt.length, name: 'notes.txt', contentType: 'text/plain' }),
    }), preUrl, ctx))!.json() as { id: string; contentType: string; expiresAt: number; confirmToken: string }
    const k5 = `_staging/places/jp-guild/${g5.id}.txt`
    objects.set(k5, bigTxt)
    const r5 = await handleDirectUpload(new Request(confUrl.toString(), {
      method: 'POST',
      body: JSON.stringify({ id: g5.id, size: bigTxt.length, contentType: g5.contentType, name: 'notes.txt', expiresAt: g5.expiresAt, confirmToken: g5.confirmToken }),
    }), confUrl, ctx)
    expect(r5?.status).toBe(422)
    expect(objects.has(k5)).toBe(false)
    const r5Replay = await handleDirectUpload(new Request(confUrl.toString(), {
      method: 'POST',
      body: JSON.stringify({ id: g5.id, size: bigTxt.length, contentType: g5.contentType, name: 'notes.txt', expiresAt: g5.expiresAt, confirmToken: g5.confirmToken }),
    }), confUrl, ctx)
    expect(r5Replay?.status).toBe(409)

    // 6. ETag TOCTOU mismatch during promoteStaged fails closed (409) and never commits the client poster.
    const mp4 = new Uint8Array(80_000)
    mp4.set([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d], 0)
    const etagStore = memoryBlobStore(true)
    const origHead = etagStore.store.head
    etagStore.store.head = async (...args) => ({ ...(await origHead(...args)), etag: '"etag-v1"' })
    etagStore.store.promoteStaged = async (_s, _t, _f, _l, opts) => {
      expect(opts?.ifMatchEtag).toBe('"etag-v1"')
      throw new Error('object storage copy failed (412): PreconditionFailed')
    }
    const etagCommitted: FileRef[] = []
    const etagCtx = makeCtx(etagStore.store, etagCommitted)
    const g6 = await (await handleDirectUpload(new Request(preUrl.toString(), {
      method: 'POST',
      body: JSON.stringify({ size: mp4.length, name: 'clip.mp4', contentType: 'video/mp4', width: 1280, height: 720 }),
    }), preUrl, etagCtx))!.json() as { id: string; contentType: string; expiresAt: number; confirmToken: string }
    etagStore.objects.set(`_staging/places/jp-guild/${g6.id}.mp4`, mp4)
    const jpegStub = new Uint8Array(64)
    jpegStub.set([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01], 0)
    jpegStub[62] = 0xff; jpegStub[63] = 0xd9
    const r6 = await handleDirectUpload(new Request(confUrl.toString(), {
      method: 'POST',
      body: JSON.stringify({
        id: g6.id,
        size: mp4.length,
        contentType: g6.contentType,
        name: 'clip.mp4',
        width: 1280,
        height: 720,
        poster: `data:image/jpeg;base64,${Buffer.from(jpegStub).toString('base64')}`,
        expiresAt: g6.expiresAt,
        confirmToken: g6.confirmToken,
      }),
    }), confUrl, etagCtx)
    expect(r6?.status).toBe(409)
    expect(etagCommitted.length).toBe(0)

    // 7. StorageCapGuard counts in-flight presigned bytes so concurrent presigns cannot bypass storage cap.
    const capStore = memoryBlobStore(true)
    const capCtx = {
      ...makeCtx(capStore.store, []),
      namespace: 'places/cap-guild',
      storageCap: new StorageCapGuard({ limitBytes: 1_000_000, readTotalBytes: () => 200_000 }),
    }
    const p1 = await handleDirectUpload(new Request(preUrl.toString(), {
      method: 'POST',
      body: JSON.stringify({ size: 600_000, name: 'a.mp4', contentType: 'video/mp4' }),
    }), preUrl, capCtx)
    expect(p1?.status).toBe(200)
    // Second 600 KB presign would reach 200 KB + 600 KB + 600 KB = 1.4 MB > 1.0 MB cap -> rejected 507!
    const p2 = await handleDirectUpload(new Request(preUrl.toString(), {
      method: 'POST',
      body: JSON.stringify({ size: 600_000, name: 'b.mp4', contentType: 'video/mp4' }),
    }), preUrl, capCtx)
    expect(p2?.status).toBe(507)

    // 8. Early ?confirm=1 before PUT MUST NOT release the pending quota/cap reservation; late objects are swept on expiry.
    const g8 = await p1!.json() as { id: string; contentType: string; expiresAt: number; confirmToken: string }
    const earlyConfirm = await handleDirectUpload(new Request(confUrl.toString(), {
      method: 'POST',
      body: JSON.stringify({
        id: g8.id,
        size: 600_000,
        contentType: g8.contentType,
        name: 'a.mp4',
        expiresAt: g8.expiresAt,
        confirmToken: g8.confirmToken,
      }),
    }), confUrl, capCtx)
    expect(earlyConfirm?.status).toBe(400)
    // StorageCapGuard MUST still count the 600 KB in-flight reservation after the failed early confirm!
    const p3 = await handleDirectUpload(new Request(preUrl.toString(), {
      method: 'POST',
      body: JSON.stringify({ size: 600_000, name: 'c.mp4', contentType: 'video/mp4' }),
    }), preUrl, capCtx)
    expect(p3?.status).toBe(507)
    // Simulate a late upload arriving after the early confirm, then sweep after expiry -> deleted cleanly.
    const lateKey = `_staging/places/cap-guild/${g8.id}.mp4`
    capStore.objects.set(lateKey, new Uint8Array(600_000))
    sweepExpiredPresigns(g8.expiresAt + 20_000)
    await new Promise((r) => setTimeout(r, 10))
    expect(capStore.objects.has(lateKey)).toBe(false)

    // 9. M1-R: A rejected confirm (415 invalid magic bytes) MUST keep the quota/cap lease until expiresAt,
    //    and sweep any subsequent re-PUT made to the still-valid presigned URL.
    const pBad = await handleDirectUpload(new Request(preUrl.toString(), {
      method: 'POST',
      body: JSON.stringify({ size: 600_000, name: 'fake.mp4', contentType: 'video/mp4' }),
    }), preUrl, capCtx)
    expect(pBad?.status).toBe(200)
    const gBad = await pBad!.json() as { id: string; contentType: string; expiresAt: number; confirmToken: string }
    const badStagingKey = `_staging/places/cap-guild/${gBad.id}.mp4`
    capStore.objects.set(badStagingKey, new Uint8Array(600_000)) // all zeros -> invalid MP4 -> 415
    const badConfirm = await handleDirectUpload(new Request(confUrl.toString(), {
      method: 'POST',
      body: JSON.stringify({
        id: gBad.id,
        size: 600_000,
        contentType: gBad.contentType,
        name: 'fake.mp4',
        expiresAt: gBad.expiresAt,
        confirmToken: gBad.confirmToken,
      }),
    }), confUrl, capCtx)
    expect(badConfirm?.status).toBe(415)
    // StorageCapGuard MUST still count the 600 KB reservation after the rejected 415 confirm!
    const pBlocked = await handleDirectUpload(new Request(preUrl.toString(), {
      method: 'POST',
      body: JSON.stringify({ size: 600_000, name: 'second.mp4', contentType: 'video/mp4' }),
    }), preUrl, capCtx)
    expect(pBlocked?.status).toBe(507)
    // Simulate attacker re-uploading to the still-valid presigned URL -> swept at expiry!
    capStore.objects.set(badStagingKey, new Uint8Array(600_000))
    sweepExpiredPresigns(gBad.expiresAt + 20_000)
    await new Promise((r) => setTimeout(r, 10))
    expect(capStore.objects.has(badStagingKey)).toBe(false)

    // 10. M1-R: Even after a successful 200 confirm, a late re-PUT to the staging URL is swept at expiry.
    const pOk = await handleDirectUpload(new Request(preUrl.toString(), {
      method: 'POST',
      body: JSON.stringify({ size: 32, name: 'ok.mp4', contentType: 'video/mp4' }),
    }), preUrl, capCtx)
    expect(pOk?.status).toBe(200)
    const gOk = await pOk!.json() as { id: string; contentType: string; expiresAt: number; confirmToken: string }
    const okStagingKey = `_staging/places/cap-guild/${gOk.id}.mp4`
    const validMp4 = new Uint8Array(32)
    validMp4.set([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d], 0)
    capStore.objects.set(okStagingKey, validMp4)
    const okConfirm = await handleDirectUpload(new Request(confUrl.toString(), {
      method: 'POST',
      body: JSON.stringify({
        id: gOk.id,
        size: 32,
        contentType: gOk.contentType,
        name: 'ok.mp4',
        expiresAt: gOk.expiresAt,
        confirmToken: gOk.confirmToken,
      }),
    }), confUrl, capCtx)
    expect(okConfirm?.status).toBe(200)
    capStore.objects.set(okStagingKey, validMp4)
    sweepExpiredPresigns(gOk.expiresAt + 20_000)
    await new Promise((r) => setTimeout(r, 10))
    expect(capStore.objects.has(okStagingKey)).toBe(false)
  } finally {
    if (prevClamd === undefined) delete process.env.ROOFTOP_CLAMD; else process.env.ROOFTOP_CLAMD = prevClamd
  }
})
