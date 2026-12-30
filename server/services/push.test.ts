import { afterAll, expect, test } from 'bun:test'
import { createDecipheriv, createPublicKey, generateKeyPairSync, randomBytes, verify } from 'node:crypto'
import { createServer } from 'node:http2'
import { createPush, seal, type PushDevice } from './push'

const open = (key: string, sealed: string): unknown => {
  const all = Buffer.from(sealed, 'base64')
  const box = createDecipheriv('aes-256-gcm', Buffer.from(key, 'base64'), all.subarray(0, 12))
  box.setAuthTag(all.subarray(all.length - 16))
  return JSON.parse(Buffer.concat([box.update(all.subarray(12, all.length - 16)), box.final()]).toString('utf8'))
}
/** Strip sealed AES-GCM base64 boxes (`c` / `x`) so plaintext-leak checks never false-fail on random 3-char base64 collisions like "Mat" or "ch1". */
const withoutCiphertext = (rawJson: string): string => {
  const parsed = JSON.parse(rawJson) as Record<string, unknown>
  delete parsed.c
  delete parsed.x
  const msg = parsed.message as { data?: Record<string, unknown> } | undefined
  if (msg?.data && typeof msg.data === 'object') {
    const data = { ...msg.data }
    delete data.c
    delete data.x
    parsed.message = { ...msg, data }
  }
  return JSON.stringify(parsed)
}
const key = randomBytes(32).toString('base64')
const words = { key: 'dm:mat-id', title: 'Mat', body: 'un mot que personne ne lit' }
const iphone: PushDevice = { token: 'aabbcc', platform: 'ios', key, lang: 'fr', sandbox: false }
const pixel: PushDevice = { token: 'token-of-a-pixel', platform: 'android', key, lang: 'en', sandbox: false }

test('only the key opens the box', () => {
  expect(open(key, seal(key, words))).toEqual(words)
  expect(() => open(randomBytes(32).toString('base64'), seal(key, words))).toThrow()
})

const closing: (() => void)[] = []
afterAll(() => { for (const close of closing) close() })

test('Apple: signed for the team, in the app\'s name, and it reads nothing of who or what', async () => {
  const apple = generateKeyPairSync('ec', { namedCurve: 'P-256', privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } })
  let answer = { status: 200, body: '' }
  const seen: { headers: Record<string, unknown>; body: string }[] = []
  const server = createServer((request, response) => {
    let body = ''
    request.setEncoding('utf8')
    request.on('data', (chunk: string) => { body += chunk })
    request.on('end', () => { seen.push({ headers: { ...request.headers }, body }); response.writeHead(answer.status); response.end(answer.body) })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  closing.push(() => server.close())
  const address = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  const push = createPush({ apns: { keyId: 'KEYID', teamId: 'TEAM', key: apple.privateKey, topic: 'gg.rooftop.Rooftop', production: address, sandbox: address } })

  expect(await push.send(iphone, words)).toEqual({ result: 'sent', endpoint: 'production' })
  const { headers, body } = seen[0]!
  expect(headers[':path']).toBe('/3/device/aabbcc')
  expect(headers['apns-topic']).toBe('gg.rooftop.Rooftop')
  expect(headers['apns-push-type']).toBe('alert')
  const [head, claims, signature] = String(headers.authorization).replace('bearer ', '').split('.') as [string, string, string]
  expect(JSON.parse(Buffer.from(head, 'base64url').toString())).toEqual({ alg: 'ES256', kid: 'KEYID' })
  expect(JSON.parse(Buffer.from(claims, 'base64url').toString()).iss).toBe('TEAM')
  expect(verify('sha256', Buffer.from(`${head}.${claims}`), { key: createPublicKey(apple.publicKey), dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url'))).toBe(true)
  const outer = withoutCiphertext(body)
  expect(outer).not.toContain('Mat')
  expect(outer).not.toContain('personne ne lit')
  expect(outer).not.toContain('mat-id')
  const payload = JSON.parse(body) as { aps: { alert: { title: string; body: string }; 'mutable-content': number; badge?: number }; c: string }
  expect(payload.aps.alert).toEqual({ title: 'Rooftop', body: 'Nouveau message' })
  expect(payload.aps['mutable-content']).toBe(1)
  expect(payload.aps.badge).toBeUndefined()
  expect(open(key, payload.c)).toEqual(words)
  expect(String(headers['apns-collapse-id'])).not.toContain('mat-id')

  // Optional badge count is forwarded in aps when provided.
  expect(await push.send(iphone, { ...words, badge: 4 })).toEqual({ result: 'sent', endpoint: 'production' })
  const badgedPayload = JSON.parse(seen[1]!.body) as { aps: { badge?: number; sound?: string } }
  expect(badgedPayload.aps.badge).toBe(4)
  expect(badgedPayload.aps.sound).toBe('default')

  // A quiet update replaces the same notification without a sound.
  expect(await push.send(iphone, { ...words, quiet: true })).toEqual({ result: 'sent', endpoint: 'production' })
  const quietPayload = JSON.parse(seen[2]!.body) as { aps: { sound?: string; 'interruption-level'?: string }; c: string }
  expect(quietPayload.aps.sound).toBeUndefined()
  expect(quietPayload.aps['interruption-level']).toBe('passive')
  expect(open(key, quietPayload.c)).toEqual({ ...words, quiet: true })
  expect(seen[2]!.headers['apns-collapse-id']).toBe(seen[0]!.headers['apns-collapse-id'])

  answer = { status: 410, body: JSON.stringify({ reason: 'Unregistered' }) }
  expect((await push.send(iphone, words)).result).toBe('gone')
  answer = { status: 400, body: JSON.stringify({ reason: 'BadDeviceToken' }) }
  expect((await push.send(iphone, words)).result).toBe('gone')
  answer = { status: 400, body: JSON.stringify({ reason: 'DeviceTokenNotForTopic' }) }
  expect((await push.send(iphone, words)).result).toBe('gone')
  answer = { status: 403, body: JSON.stringify({ reason: 'InvalidProviderToken' }) }
  expect(await push.send(iphone, words)).toEqual({ result: 'failed', why: 'InvalidProviderToken', endpoint: 'production' })
})

test('Apple: prod/sandbox automatic fallback caches the working endpoint and only prunes when both reject', async () => {
  const apple = generateKeyPairSync('ec', { namedCurve: 'P-256', privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } })
  let prodHits = 0
  let sandHits = 0
  let sandStatus = 200
  const prodSrv = createServer((_req, res) => { prodHits += 1; res.writeHead(400); res.end(JSON.stringify({ reason: 'BadDeviceToken' })) })
  const sandSrv = createServer((_req, res) => { sandHits += 1; res.writeHead(sandStatus); res.end(sandStatus === 200 ? '' : JSON.stringify({ reason: 'BadDeviceToken' })) })
  await Promise.all([
    new Promise<void>((resolve) => prodSrv.listen(0, '127.0.0.1', resolve)),
    new Promise<void>((resolve) => sandSrv.listen(0, '127.0.0.1', resolve)),
  ])
  closing.push(() => prodSrv.close(), () => sandSrv.close())
  const prodUrl = `http://127.0.0.1:${(prodSrv.address() as { port: number }).port}`
  const sandUrl = `http://127.0.0.1:${(sandSrv.address() as { port: number }).port}`
  const push = createPush({ apns: { keyId: 'KEYID', teamId: 'TEAM', key: apple.privateKey, topic: 'gg.rooftop.Rooftop', production: prodUrl, sandbox: sandUrl } })

  // 1. First push tries production -> BadDeviceToken -> falls back to sandbox -> sent!
  const first = await push.send(iphone, words)
  expect(first).toEqual({ result: 'sent', endpoint: 'sandbox' })
  expect(prodHits).toBe(1)
  expect(sandHits).toBe(1)

  // 2. Second push uses cached fallbackFirst straight to sandbox without hitting prod again.
  const second = await push.send(iphone, words)
  expect(second).toEqual({ result: 'sent', endpoint: 'sandbox' })
  expect(prodHits).toBe(1)
  expect(sandHits).toBe(2)

  // 3. Only when BOTH prod and sandbox reject with BadDeviceToken is the token marked gone.
  sandStatus = 400
  const dead = await push.send(iphone, words)
  expect(dead.result).toBe('gone')
})

test('Google: its own key, only data, nothing it can draw or read', async () => {
  const google = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } })
  let status = 200
  const sent: string[] = []
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname
      if (path === '/token') return Response.json({ access_token: 'granted' })
      expect(request.headers.get('authorization')).toBe('Bearer granted')
      sent.push(await request.text())
      return status === 404 ? Response.json({ error: { status: 'NOT_FOUND', details: [{ errorCode: 'UNREGISTERED' }] } }, { status }) : new Response('{}', { status })
    },
  })
  closing.push(() => void server.stop(true))
  const address = `http://127.0.0.1:${server.port}`
  const push = createPush({ fcm: { projectId: 'rooftop', clientEmail: 'push@rooftop', privateKey: google.privateKey, tokenUrl: `${address}/token`, sendUrl: `${address}/send` } })

  expect(await push.send(pixel, words)).toEqual({ result: 'sent' })
  const fcmOuter = withoutCiphertext(sent[0]!)
  expect(fcmOuter).not.toContain('Mat')
  expect(fcmOuter).not.toContain('personne ne lit')
  const { message } = JSON.parse(sent[0]!) as { message: { token: string; notification?: unknown; data: { c: string }; android: { priority: string; ttl: string } } }
  expect(message.token).toBe('token-of-a-pixel')
  expect(message.notification).toBeUndefined()
  expect(message.android.priority).toBe('HIGH')
  expect(message.android.ttl).toBe('86400s')
  expect(open(key, message.data.c)).toEqual(words)
  expect(Object.keys(message.data)).toEqual(['c'])
  // Incoming calls use a short 45s TTL so a phone waking hours later never rings for an expired call.
  const callWords = { key: 'call:mat-id', title: 'Mat', body: 'Appel vocal entrant' }
  expect(await push.send(pixel, callWords)).toEqual({ result: 'sent' })
  const callMsg = (JSON.parse(sent[1]!) as { message: { android: { priority: string; ttl: string } } }).message
  expect(callMsg.android.priority).toBe('HIGH')
  expect(callMsg.android.ttl).toBe('45s')
  // A quiet update says so outside the box too, with nothing personal: a phone that cannot open the box stays quiet.
  expect(await push.send(pixel, { ...words, quiet: true })).toEqual({ result: 'sent' })
  const quiet = (JSON.parse(sent[2]!) as { message: { data: { c: string; q?: string } } }).message.data
  expect(quiet.q).toBe('1')
  expect(open(key, quiet.c)).toEqual({ ...words, quiet: true })
  status = 404
  expect((await push.send(pixel, words)).result).toBe('gone')
  status = 500
  expect((await push.send(pixel, words)).result).toBe('failed')
})

test('Apple VoIP PushKit: sends apns-push-type=voip on .voip topic for calls and falls back to time-sensitive alert when rejected', async () => {
  const apple = generateKeyPairSync('ec', { namedCurve: 'P-256', privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } })
  let voipStatus = 200
  const seen: { headers: Record<string, unknown>; body: string }[] = []
  const server = createServer((request, response) => {
    let body = ''
    request.setEncoding('utf8')
    request.on('data', (chunk: string) => { body += chunk })
    request.on('end', () => {
      seen.push({ headers: { ...request.headers }, body })
      const isVoip = request.headers['apns-push-type'] === 'voip'
      response.writeHead(isVoip ? voipStatus : 200)
      response.end(isVoip && voipStatus !== 200 ? JSON.stringify({ reason: 'BadDeviceToken' }) : '')
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  closing.push(() => server.close())
  const address = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  const push = createPush({ apns: { keyId: 'KEYID', teamId: 'TEAM', key: apple.privateKey, topic: 'gg.rooftop.Rooftop', production: address, sandbox: address } })

  const voipPhone: PushDevice = { ...iphone, lang: 'es', voipToken: 'ff00ee11' }
  const callWords = { key: 'call:mat-id', kind: 'call' as const, title: 'Mat', body: 'te está llamando', senderId: 'mat-id', senderName: 'Mat' }

  // 1. VoIP push succeeds on .voip topic with sealed box only.
  expect(await push.send(voipPhone, callWords)).toEqual({ result: 'sent', endpoint: 'production' })
  expect(seen[0]!.headers['apns-push-type']).toBe('voip')
  expect(seen[0]!.headers['apns-topic']).toBe('gg.rooftop.Rooftop.voip')
  expect(seen[0]!.headers[':path']).toBe('/3/device/ff00ee11')
  expect(withoutCiphertext(seen[0]!.body)).not.toContain('Mat')
  const opened = open(key, (JSON.parse(seen[0]!.body) as { c: string }).c) as { key: string; kind: string; senderName: string }
  expect(opened.key).toBe('call:mat-id')
  expect(opened.kind).toBe('call')
  expect(opened.senderName).toBe('Mat')

  // 2. If VoIP token is rejected, automatically falls back to time-sensitive alert push on regular APNs token.
  voipStatus = 400
  expect(await push.send(voipPhone, callWords)).toEqual({ result: 'sent', endpoint: 'production' })
  expect(seen[2]!.headers['apns-push-type']).toBe('alert')
  expect(seen[2]!.headers['apns-topic']).toBe('gg.rooftop.Rooftop')
  const fallbackPayload = JSON.parse(seen[2]!.body) as { aps: { 'interruption-level': string; alert: { body: string } } }
  expect(fallbackPayload.aps['interruption-level']).toBe('time-sensitive')
  expect(fallbackPayload.aps.alert.body).toBe('Nuevo mensaje')
})

test('silent cross-device clear push: APNs background badge=0 + sealed x, FCM data.x only (no data.c for legacy APKs)', async () => {
  const apple = generateKeyPairSync('ec', { namedCurve: 'P-256', privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } })
  const google = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } })
  const appleSeen: { headers: Record<string, unknown>; body: string }[] = []
  const appleSrv = createServer((req, res) => {
    let body = ''
    req.setEncoding('utf8')
    req.on('data', (chunk: string) => { body += chunk })
    req.on('end', () => { appleSeen.push({ headers: { ...req.headers }, body }); res.writeHead(200); res.end('') })
  })
  await new Promise<void>((resolve) => appleSrv.listen(0, '127.0.0.1', resolve))
  closing.push(() => appleSrv.close())
  const appleUrl = `http://127.0.0.1:${(appleSrv.address() as { port: number }).port}`

  const fcmSent: string[] = []
  const fcmSrv = Bun.serve({
    port: 0,
    async fetch(req) {
      if (new URL(req.url).pathname === '/token') return Response.json({ access_token: 'tok' })
      fcmSent.push(await req.text())
      return new Response('{}', { status: 200 })
    },
  })
  closing.push(() => void fcmSrv.stop(true))
  const fcmUrl = `http://127.0.0.1:${fcmSrv.port}`

  const push = createPush({
    apns: { keyId: 'KEYID', teamId: 'TEAM', key: apple.privateKey, topic: 'gg.rooftop.Rooftop', production: appleUrl, sandbox: appleUrl },
    fcm: { projectId: 'rooftop', clientEmail: 'push@rooftop', privateKey: google.privateKey, tokenUrl: `${fcmUrl}/token`, sendUrl: `${fcmUrl}/send` },
  })

  const keys = ['dm:ada-id', 'room:ch1:https://hub.rooftop.gg']
  expect(await push.clear!(iphone, { keys, badge: 0 })).toEqual({ result: 'sent', endpoint: 'production' })
  expect(appleSeen[0]!.headers['apns-push-type']).toBe('background')
  expect(appleSeen[0]!.headers['apns-priority']).toBe('5')
  const clearApnsOuter = withoutCiphertext(appleSeen[0]!.body)
  expect(clearApnsOuter).not.toContain('ada-id')
  expect(clearApnsOuter).not.toContain('ch1')
  const apnsBody = JSON.parse(appleSeen[0]!.body) as { aps: { 'content-available': number; badge: number; alert?: unknown }; x: string; c?: string }
  expect(apnsBody.aps).toEqual({ 'content-available': 1, badge: 0 })
  expect(apnsBody.c).toBeUndefined()
  expect(open(key, apnsBody.x)).toEqual({ clear: keys })

  expect(await push.clear!(pixel, { keys, badge: 0 })).toEqual({ result: 'sent' })
  expect(withoutCiphertext(fcmSent[0]!)).not.toContain('ada-id')
  const fcmMsg = (JSON.parse(fcmSent[0]!) as { message: { data: Record<string, string>; android: { priority: string; ttl: string } } }).message
  expect(Object.keys(fcmMsg.data)).toEqual(['x'])
  expect(fcmMsg.data.c).toBeUndefined()
  expect(fcmMsg.android.priority).toBe('HIGH')
  expect(open(key, fcmMsg.data.x!)).toEqual({ clear: keys })
})
