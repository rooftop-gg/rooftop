import { afterAll, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ATTACHMENT_EXTENSIONS, UPLOAD_LIMIT_DEFAULT_MB, UPLOAD_MAX, UPLOAD_PART_SIZE, type HostingSnapshot, type ServerInfo } from '../../shared/protocol'
import { resolvePublicDirectType } from '../files/direct-upload'
import { attachmentType } from '../files/kinds'
import { start } from '../host/start'
import { mintLocalPass } from '../tests/local-pass'
import { person } from '../tests/testkit'
import { openStore } from '../place/store'
import { openUploadLimitService, parseUploadLimitMb } from './upload-limit'

const tempDirs: string[] = []
afterAll(() => {
  for (const d of tempDirs) rmSync(d, { recursive: true, force: true })
})

test('uploadLimitService parses bounds, honors admin > env > 1100 MiB default, and persists in SQLite', () => {
  expect(parseUploadLimitMb('500')).toBe(500)
  expect(parseUploadLimitMb(1)).toBe(1)
  expect(parseUploadLimitMb(10_240)).toBe(10_240)
  expect(parseUploadLimitMb(0)).toBeNull()
  expect(parseUploadLimitMb(-5)).toBeNull()
  expect(parseUploadLimitMb(10_241)).toBeNull()
  expect(parseUploadLimitMb('500.5')).toBeNull()
  expect(parseUploadLimitMb('abc')).toBeNull()

  const dir = mkdtempSync(join(tmpdir(), 'rooftop-upload-limit-'))
  tempDirs.push(dir)
  const store = openStore(dir)

  // Default 1100 MiB
  const svcDef = openUploadLimitService(store, '')
  expect(svcDef.status()).toEqual({ maxMb: UPLOAD_LIMIT_DEFAULT_MB, maxBytes: UPLOAD_MAX, source: 'default' })

  // Env override
  const svcEnv = openUploadLimitService(store, '2048')
  expect(svcEnv.status()).toEqual({ maxMb: 2048, maxBytes: 2048 * 1024 * 1024, source: 'env' })

  // Admin save overrides env and survives reopen
  expect(svcEnv.save({ maxMb: 0 })).toEqual({ ok: false, error: 'invalid_upload_limit' })
  expect(svcEnv.save({ maxMb: 2048 })).toEqual({
    ok: true,
    status: { maxMb: 2048, maxBytes: 2048 * 1024 * 1024, source: 'admin' },
  })
  const svcReopened = openUploadLimitService(store, '2048')
  expect(svcReopened.status()).toEqual({ maxMb: 2048, maxBytes: 2048 * 1024 * 1024, source: 'admin' })

  // Clear falls back to env
  expect(svcReopened.clear()).toEqual({ maxMb: 2048, maxBytes: 2048 * 1024 * 1024, source: 'env' })
})

test('standalone self-hosted VPS updates upload limit live via /api/server/hosting/upload-limit and streams local-disk 8 MiB multipart uploads end-to-end', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rooftop-local-mp-'))
  tempDirs.push(dir)
  const prevClamd = process.env.ROOFTOP_CLAMD
  delete process.env.ROOFTOP_CLAMD
  const srv = start({ data: dir, port: 0, media: false, quiet: true })
  try {
    const base = `http://localhost:${srv.port}`
    const adminKey = 'claim-upload-limit-owner'
    srv.store.setSetting('admin_key', adminKey)
    const ownerPass = await mintLocalPass(srv.port, 'Owner')
    const ownerWs = await person(srv.port, 'Owner', { account: ownerPass, admin: adminKey })
    const ownerWelcome = await ownerWs.next('welcome')
    const ownerHeaders = { authorization: `Bearer ${ownerWelcome.upload}`, 'content-type': 'application/json' }
    const memberPass = await mintLocalPass(srv.port, 'Member')
    const memberWs = await person(srv.port, 'Member', { account: memberPass })
    const memberWelcome = await memberWs.next('welcome')

    try {
      // 0. Non-owner is refused (403) on /api/server/hosting/upload-limit.
      expect((await fetch(`${base}/api/server/hosting/upload-limit`, {
        method: 'POST',
        headers: { authorization: `Bearer ${memberWelcome.upload}`, 'content-type': 'application/json' },
        body: JSON.stringify({ maxMb: 200 }),
      })).status).toBe(403)

      // 1. Default /api/info & /api/server/hosting both report 1100 MiB.
      const info1 = await (await fetch(`${base}/api/info`)).json() as ServerInfo
      expect(info1.uploadMaxBytes).toBe(UPLOAD_MAX)
      const snap1 = await (await fetch(`${base}/api/server/hosting`, { headers: ownerHeaders })).json() as HostingSnapshot
      expect(snap1.uploadLimit).toEqual({ maxMb: UPLOAD_LIMIT_DEFAULT_MB, maxBytes: UPLOAD_MAX, source: 'default' })

      // 2. Owner raises the self-hosted limit to 2048 MiB live; /api/info updates immediately.
      const badRes = await fetch(`${base}/api/server/hosting/upload-limit`, {
        method: 'POST',
        headers: ownerHeaders,
        body: JSON.stringify({ maxMb: 99_999 }),
      })
      expect(badRes.status).toBe(400)

      const saveRes = await fetch(`${base}/api/server/hosting/upload-limit`, {
        method: 'POST',
        headers: ownerHeaders,
        body: JSON.stringify({ maxMb: 2048 }),
      })
      expect(saveRes.status).toBe(200)
      expect(await saveRes.json()).toEqual({
        ok: true,
        uploadLimit: { maxMb: 2048, maxBytes: 2048 * 1024 * 1024, source: 'admin' },
      })
      const info2 = await (await fetch(`${base}/api/info`)).json() as ServerInfo
      expect(info2.uploadMaxBytes).toBe(2048 * 1024 * 1024)

      const uploadToken = memberWelcome.upload!

      // 3. Brand-new Day-1 member uploads via local-disk 8 MiB multipart (10 MiB = 2 parts) with zero R2!
      const totalSize = UPLOAD_PART_SIZE + 2 * 1024 * 1024
      const preRes = await fetch(`${base}/api/files?presign=1`, {
        method: 'POST',
        headers: { authorization: `Bearer ${uploadToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          size: totalSize,
          name: 'raid-clip.mp4',
          contentType: 'video/mp4',
          width: 1920,
          height: 1080,
          multipart: true,
        }),
      })
      expect(preRes.status).toBe(200)
      const grant = await preRes.json() as {
        direct: boolean; multipart: boolean; id: string; uploadId: string; contentType: string
        partSize: number; partCount: number; parts: Array<{ partNumber: number; size: number; putUrl: string }>
        expiresAt: number; confirmToken: string
      }
      expect(grant.direct).toBe(true)
      expect(grant.multipart).toBe(true)
      expect(grant.uploadId.startsWith('local-')).toBe(true)
      expect(grant.partCount).toBe(2)

      // Tampered part URL signature must be rejected fail-closed (403).
      const tampered = grant.parts[0]!.putUrl.replace(/sig=[a-f0-9]+/, 'sig=' + '0'.repeat(64))
      const badPart = await fetch(tampered, { method: 'PUT', body: new Uint8Array(16) })
      expect(badPart.status).toBe(403)

      // Upload part 1 (8 MiB with valid MP4 ftyp header) & part 2 (2 MiB) with NO Authorization header (signed URL only!).
      const p1 = new Uint8Array(UPLOAD_PART_SIZE)
      p1.set([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d], 0)
      p1[UPLOAD_PART_SIZE - 1] = 0xab
      const p2 = new Uint8Array(2 * 1024 * 1024)
      p2[0] = 0xcd
      p2[p2.length - 1] = 0xef

      const put1 = await fetch(grant.parts[0]!.putUrl, { method: 'PUT', body: p1 })
      expect(put1.status).toBe(200)
      expect(put1.headers.get('access-control-expose-headers')).toContain('ETag')
      const etag1 = put1.headers.get('etag')!
      expect(etag1).toBeTruthy()

      // Test part URL renewal (`?presign_part=1`) for part 2.
      const renewRes = await fetch(`${base}/api/files?presign_part=1`, {
        method: 'POST',
        headers: { authorization: `Bearer ${uploadToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          id: grant.id,
          uploadId: grant.uploadId,
          size: totalSize,
          contentType: grant.contentType,
          name: 'raid-clip.mp4',
          width: 1920,
          height: 1080,
          expiresAt: grant.expiresAt,
          confirmToken: grant.confirmToken,
          partNumber: 2,
        }),
      })
      expect(renewRes.status).toBe(200)
      const renewed = await renewRes.json() as { putUrl: string }
      const put2 = await fetch(renewed.putUrl, { method: 'PUT', body: p2 })
      expect(put2.status).toBe(200)
      const etag2 = put2.headers.get('etag')!

      // Confirm assembles parts on disk, verifies magic bytes, promotes to serving path, and cleans staging parts.
      const confRes = await fetch(`${base}/api/files?confirm=1`, {
        method: 'POST',
        headers: { authorization: `Bearer ${uploadToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          id: grant.id,
          uploadId: grant.uploadId,
          size: totalSize,
          contentType: grant.contentType,
          name: 'raid-clip.mp4',
          width: 1920,
          height: 1080,
          expiresAt: grant.expiresAt,
          confirmToken: grant.confirmToken,
          parts: [
            { partNumber: 1, etag: etag1 },
            { partNumber: 2, etag: etag2 },
          ],
        }),
      })
      expect(confRes.status).toBe(200)
      const ref = await confRes.json() as { id: string; size: number; type: string }
      expect(ref.id).toBe(grant.id)
      expect(ref.size).toBe(totalSize)
      expect(ref.type).toBe('video/mp4')

      // Staging part files must be deleted; final served file must match boundary bytes via Range request!
      expect(existsSync(join(dir, 'files', `${grant.id}.staging.part.1`))).toBe(false)
      expect(existsSync(join(dir, 'files', `${grant.id}.staging.part.2`))).toBe(false)
      expect(existsSync(join(dir, 'files', `${grant.id}.staging`))).toBe(false)

      const tailRes = await fetch(`${base}/files/${grant.id}`, {
        headers: { range: `bytes=${UPLOAD_PART_SIZE - 1}-${UPLOAD_PART_SIZE}` },
      })
      expect(tailRes.status).toBe(206)
      expect([...new Uint8Array(await tailRes.arrayBuffer())]).toEqual([0xab, 0xcd])

      // 5. Lowering limit live to 5 MiB immediately blocks a 6 MiB upload with 413 and exact `max`.
      const lowerRes = await fetch(`${base}/api/server/hosting/upload-limit`, {
        method: 'POST',
        headers: ownerHeaders,
        body: JSON.stringify({ maxMb: 5 }),
      })
      expect(lowerRes.status).toBe(200)
      const blockedRes = await fetch(`${base}/api/files?presign=1`, {
        method: 'POST',
        headers: { authorization: `Bearer ${uploadToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ size: 6 * 1024 * 1024, name: 'doc.pdf', contentType: 'application/pdf' }),
      })
      expect(blockedRes.status).toBe(413)
      expect(await blockedRes.json()).toMatchObject({ code: 'file_too_large', max: 5 * 1024 * 1024 })
    } finally {
      ownerWs.socket.close()
      memberWs.socket.close()
    }
  } finally {
    srv.stop()
    if (prevClamd === undefined) delete process.env.ROOFTOP_CLAMD; else process.env.ROOFTOP_CLAMD = prevClamd
  }
})

test('every ATTACHMENT_EXTENSIONS entry resolves for direct/multipart uploads and large binary STL validates from head range', () => {
  for (const ext of ATTACHMENT_EXTENSIONS) {
    const resolved = resolvePublicDirectType('application/octet-stream', `sample.${ext}`)
    expect(resolved, `expected direct upload MIME for .${ext}`).not.toBeNull()
  }
  // Binary STL > 64 KiB: header (80 bytes) + triangle count (u32 LE = 2000 -> total 100_084 bytes) validated from 64 KiB head only.
  const triangles = 2000
  const totalSize = 84 + triangles * 50
  const head = new Uint8Array(65_536)
  head[0] = 0x42 // non-executable header byte
  new DataView(head.buffer).setUint32(80, triangles, true)
  expect(attachmentType(head, 'mesh.stl')).toBeNull()
  expect(attachmentType(head, 'mesh.stl', totalSize)).toBe('model/stl')
})
