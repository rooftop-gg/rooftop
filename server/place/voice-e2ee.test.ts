import { afterAll, expect, setDefaultTimeout, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { PublicKeyJwk } from '../../shared/account'
import type { HomeClient, HomeServer } from '../../shared/home'
import { voiceMlsScope, type MlsClientOp, type MlsServerOp, type VoiceE2eeState } from '../../shared/mls'
import { PROTOCOL, tokenRoom, type ClientMessage, type PublicKey, type ServerMessage } from '../../shared/protocol'
import { VoiceMlsController } from '../../clients/web/runtime/crypto/voice-mls'
import type { Media } from '../calls/media'
import { start } from '../host/start'
import { mintLocalPass } from '../tests/local-pass'

setDefaultTimeout(30_000)

const folders: string[] = []
const folder = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'rooftop-voice-e2ee-'))
  folders.push(dir)
  return dir
}
afterAll(() => {
  for (const dir of folders) rmSync(dir, { recursive: true, force: true })
})

const ALGORITHM = { name: 'ECDSA', namedCurve: 'P-256' } as const
const b64 = (data: string | ArrayBuffer): string => Buffer.from(data as string).toString('base64url')

function fakeMedia(): Media {
  return {
    on: true,
    external: false,
    words: 'fake media',
    pass(member, room, speak = true) {
      const head = b64(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
      const body = b64(
        JSON.stringify({
          sub: member.id,
          name: member.name,
          exp: Math.floor(Date.now() / 1000) + 900,
          video: { room, roomJoin: true, canPublish: speak, canSubscribe: true },
        }),
      )
      return { url: '/media', token: `${head}.${body}.sig` }
    },
    remove() {},
    speak() {},
    muteAudio() {},
    close() {},
    async listRooms() {
      return []
    },
    async listParticipants() {
      return []
    },
    async alive() {
      return true
    },
    target: () => null,
    stop() {},
  }
}

async function waitUntil(cond: () => boolean, label: string, timeoutMs = 5000): Promise<void> {
  const end = Date.now() + timeoutMs
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out waiting for: ${label}`)
    await new Promise((r) => setTimeout(r, 15))
  }
}

async function connectPlace(port: number, name: string, known?: CryptoKeyPair) {
  const pair = known ?? await crypto.subtle.generateKey(ALGORITHM, true, ['sign', 'verify'])
  const { x = '', y = '' } = await crypto.subtle.exportKey('jwk', pair.publicKey)
  const key: PublicKey = { kty: 'EC', crv: 'P-256', x, y }
  const socket = new WebSocket(`ws://localhost:${port}/ws`)
  const inbox: ServerMessage[] = []
  let wake: (() => void) | null = null
  const onMlsHandlers: Array<(msg: Extract<ServerMessage, { t: 'mls' }>) => void> = []

  socket.onmessage = (event) => {
    const msg = JSON.parse(String(event.data)) as ServerMessage
    if (msg.t === 'mls') {
      for (const h of onMlsHandlers) h(msg)
    }
    inbox.push(msg)
    wake?.()
    wake = null
  }
  const next = async <T extends ServerMessage['t']>(
    kind: T,
    match: (message: Extract<ServerMessage, { t: T }>) => boolean = () => true,
    timeoutMs = 4000,
  ): Promise<Extract<ServerMessage, { t: T }>> => {
    const end = Date.now() + timeoutMs
    for (;;) {
      const at = inbox.findIndex((m) => m.t === kind && match(m as Extract<ServerMessage, { t: T }>))
      if (at >= 0) return inbox.splice(at, 1)[0] as Extract<ServerMessage, { t: T }>
      if (Date.now() > end) throw new Error(`${name}: timed out waiting for ${kind}`)
      await new Promise<void>((resolve) => {
        wake = resolve
        setTimeout(resolve, 20)
      })
    }
  }
  const send = (message: ClientMessage): void => socket.send(JSON.stringify(message))
  const challenge = await next('challenge')
  const account = await mintLocalPass(port, name, { pair })
  const signature = b64(
    await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, new TextEncoder().encode(challenge.nonce)),
  )
  send({ t: 'hello', protocol: PROTOCOL, key, signature, name, ...(account ? { account } : {}) })
  const welcome = await next('welcome')
  return {
    id: welcome.me,
    pair,
    socket,
    send,
    next,
    onMls(fn: (msg: Extract<ServerMessage, { t: 'mls' }>) => void) {
      onMlsHandlers.push(fn)
    },
    close() {
      socket.close()
    },
  }
}

test('Place voice room real WebSocket E2EE: 3 WASM X-Wing peers converge, reject unseated MLS injection, handle committer disconnect + PCS rotation, and flag legacy peer', async () => {
  const server = start({ port: 0, data: folder(), quiet: true, media: fakeMedia(), voiceGraceMs: 80, reconcileEvery: 0 })
  const origin = `http://localhost:${server.port}`
  const lounge = server.store.channels().find((c) => c.kind === 'voice')!.id

  const aliceWs = await connectPlace(server.port, 'Alice')
  const bobWs = await connectPlace(server.port, 'Bob')
  const carolWs = await connectPlace(server.port, 'Carol')
  const intruderWs = await connectPlace(server.port, 'Intruder')
  const legacyWs = await connectPlace(server.port, 'LegacyClient')

  const controllers: VoiceMlsController[] = []
  const states = new Map<string, VoiceE2eeState>()
  const errors: string[] = []

  const joinE2eeVoice = async (client: Awaited<ReturnType<typeof connectPlace>>) => {
    client.send({ t: 'voice', state: { channel: lounge, muted: false, deafened: false } })
    const pass = await client.next('media', (m) => m.channel === lounge)
    const room = tokenRoom(pass.token) ?? lounge
    const scope = voiceMlsScope(origin, room)
    const ctrl = new VoiceMlsController(client.id, scope, {
      send(op: MlsClientOp) {
        client.send({ t: 'mls', channel: lounge, ...op } as ClientMessage)
      },
      onEpochKeys() {},
      onStateChange(st) {
        states.set(client.id, st)
      },
      onError(reason) {
        errors.push(`${client.id}:${reason}`)
      },
    })
    controllers.push(ctrl)
    client.onMls((msg) => {
      if (msg.channel !== lounge) return
      const { t: _t, channel: _ch, ...op } = msg
      ctrl.handleServerOp(op as MlsServerOp)
    })
    await ctrl.start()
    return ctrl
  }

  try {
    // 1. Intruder NOT seated in voice tries to inject an MLS join/commit -> server rejects & emits zero MLS events to intruder
    const intruderMls: ServerMessage[] = []
    intruderWs.onMls((m) => intruderMls.push(m))
    intruderWs.send({ t: 'mls', channel: lounge, op: 'commit', epoch: 0, commit: 'ZmFrZQ==' })

    // 2. Alice, Bob, and Carol join voice over real /ws and converge to identical X-Wing epoch + privacy code
    const aliceCtrl = await joinE2eeVoice(aliceWs)
    await waitUntil(() => aliceCtrl.currentSnapshot?.epoch === 0, 'alice epoch 0')
    // Intruder injection while Alice is active at epoch 0 MUST be ignored and never advance epoch or leak state
    intruderWs.send({ t: 'mls', channel: lounge, op: 'commit', epoch: 0, commit: 'ZmFrZQ==' })
    await new Promise((r) => setTimeout(r, 80))
    expect(aliceCtrl.currentSnapshot?.epoch).toBe(0)
    expect(aliceCtrl.currentSnapshot?.members).toEqual([aliceWs.id])
    expect(intruderMls).toEqual([])

    const bobCtrl = await joinE2eeVoice(bobWs)
    const carolCtrl = await joinE2eeVoice(carolWs)

    await waitUntil(
      () =>
        aliceCtrl.currentSnapshot?.members.length === 3 &&
        bobCtrl.currentSnapshot?.members.length === 3 &&
        carolCtrl.currentSnapshot?.members.length === 3,
      '3-party MLS convergence',
    )

    expect(aliceCtrl.currentSnapshot).toEqual(bobCtrl.currentSnapshot)
    expect(bobCtrl.currentSnapshot).toEqual(carolCtrl.currentSnapshot)
    expect(aliceCtrl.currentSnapshot!.members).toEqual([aliceWs.id, bobWs.id, carolWs.id].sort())
    expect(aliceCtrl.currentSnapshot!.privacy_code).toMatch(/^\d{5} \d{5} \d{5} \d{5} \d{5} \d{5}$/)
    expect(states.get(aliceWs.id)?.status).toBe('active')
    expect(states.get(bobWs.id)?.status).toBe('active')
    expect(states.get(carolWs.id)?.status).toBe('active')

    // 3. A legacy non-E2EE client enters the same voice channel -> active peers surface explicit legacy warning
    legacyWs.send({ t: 'voice', state: { channel: lounge, muted: false, deafened: false } })
    await legacyWs.next('media', (m) => m.channel === lounge)
    await waitUntil(() => states.get(bobWs.id)?.legacyPeers.includes(legacyWs.id) === true, 'legacy peer surfaced')
    expect(states.get(bobWs.id)?.status).toBe('warning')
    expect(states.get(bobWs.id)?.warningReason).toBe('legacy_mixed')

    // Legacy client leaves -> warning clears immediately back to verified active
    legacyWs.send({ t: 'voice', state: null })
    await waitUntil(() => states.get(bobWs.id)?.status === 'active', 'legacy warning cleared')

    // 4. Current committer (lexicographically smallest ID among Alice/Bob/Carol) disconnects abruptly ->
    //    remaining 2 peers elect new committer, cryptographically evict departed leaf, and rotate SFrame keys!
    const allPeers = [
      { ws: aliceWs, ctrl: aliceCtrl },
      { ws: bobWs, ctrl: bobCtrl },
      { ws: carolWs, ctrl: carolCtrl },
    ].sort((a, b) => a.ws.id.localeCompare(b.ws.id))
    const departing = allPeers[0]!
    const stayer1 = allPeers[1]!
    const stayer2 = allPeers[2]!

    const epochBefore = stayer1.ctrl.currentSnapshot!.epoch
    const keyBefore = stayer1.ctrl.currentSnapshot!.sender_keys.find((k) => k.identity === stayer1.ws.id)!.key_b64

    departing.ctrl.dispose()
    departing.ws.send({ t: 'voice', state: null })

    await waitUntil(
      () =>
        (stayer1.ctrl.currentSnapshot?.epoch ?? 0) > epochBefore &&
        (stayer2.ctrl.currentSnapshot?.epoch ?? 0) === stayer1.ctrl.currentSnapshot?.epoch &&
        stayer1.ctrl.currentSnapshot?.members.length === 2,
      'committer handoff + eviction convergence',
    )

    expect(stayer1.ctrl.currentSnapshot).toEqual(stayer2.ctrl.currentSnapshot)
    expect(stayer1.ctrl.currentSnapshot!.members).toEqual([stayer1.ws.id, stayer2.ws.id].sort())
    const keyAfter = stayer1.ctrl.currentSnapshot!.sender_keys.find((k) => k.identity === stayer1.ws.id)!.key_b64
    expect(keyAfter).not.toBe(keyBefore)
    expect(errors).toEqual([])
  } finally {
    for (const c of controllers) c.dispose()
    aliceWs.close()
    bobWs.close()
    carolWs.close()
    intruderWs.close()
    legacyWs.close()
    server.stop()
  }
})

test('the server restarts during a call, twice: each one back is told where the group stands, and nobody asks for keys again', async () => {
  const data = folder()
  const open = () => start({ port: 0, data, quiet: true, media: fakeMedia(), reconcileEvery: 0 })
  let server = open()
  const lounge = server.store.channels().find((c) => c.kind === 'voice')!.id
  const scope = voiceMlsScope('http://localhost', lounge)
  const notes: string[] = []
  const seat = async (name: string) => {
    let line = await connectPlace(server.port, name)
    const one = {
      states: 0,
      ctrl: new VoiceMlsController(line.id, scope, {
        send(op: MlsClientOp) { line.send({ t: 'mls', channel: lounge, ...op } as ClientMessage) },
        onEpochKeys() {},
        onStateChange() {},
        onError(reason) { notes.push(`${name}: ${reason}`) },
      }),
      listen() {
        line.onMls(({ t: _t, channel: _ch, ...op }) => {
          if (op.op === 'state') one.states += 1
          one.ctrl.handleServerOp(op as MlsServerOp)
        })
      },
      /** What the desktop does at the welcome: its seat said again, then the call told that the connection is back. */
      async back() {
        line = await connectPlace(server.port, name, line.pair)
        one.states = 0
        one.listen()
        line.send({ t: 'voice', state: { channel: lounge, muted: false, deafened: false }, resume: true })
        one.ctrl.signallingBack()
      },
      close() { one.ctrl.dispose(); line.close() },
    }
    one.listen()
    line.send({ t: 'voice', state: { channel: lounge, muted: false, deafened: false } })
    await line.next('media')
    await one.ctrl.start()
    return one
  }
  const people = [await seat('Alice'), await seat('Bob'), await seat('Carol')]
  try {
    await waitUntil(() => people.every((one) => one.ctrl.currentSnapshot?.members.length === 3), 'three in the group')
    const before = people[0]!.ctrl.currentSnapshot!
    for (let restart = 0; restart < 2; restart += 1) {
      await server.stop()
      server = open()
      await Promise.all(people.map((one) => one.back()))
      await waitUntil(() => people.every((one) => one.states > 0), 'each one told where the group stands')
    }
    // Past the 3 s after which a call left without an answer asks for new keys.
    await new Promise((r) => setTimeout(r, 3_300))
    expect(notes).toEqual([])
    for (const one of people) expect(one.ctrl.currentSnapshot).toEqual(before)
  } finally {
    for (const one of people) one.close()
    await server.stop()
  }
})

test('Home 1:1 DM call real WebSocket E2EE: distinct per-peer `with` IDs converge on identical tokenRoom scope & privacy code', async () => {
  const FRONT = 'new.e2ee.test'
  const keys = await crypto.subtle.generateKey(ALGORITHM, true, ['sign', 'verify'])
  const accountKey = (await crypto.subtle.exportKey('jwk', keys.publicKey)) as PublicKeyJwk
  const makePass = async (sub: string, name: string): Promise<string> => {
    const body = `${b64(JSON.stringify({ alg: 'ES256' }))}.${b64(
      JSON.stringify({ sub, name, aud: FRONT, exp: Date.now() / 1000 + 300 }),
    )}`
    const sig = b64(
      await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.privateKey, new TextEncoder().encode(body)),
    )
    return `${body}.${sig}`
  }

  const server = start({
    port: 0,
    data: folder(),
    quiet: true,
    media: fakeMedia(),
    places: 'e2ee.test',
    accountKey,
    accountNamed: async () => null,
    presenceGraceMs: 0,
    reconcileEvery: 0,
  })

  const connectHome = async (account: string, name: string) => {
    const socket = new WebSocket(`ws://localhost:${server.port}/api/home`, {
      headers: { host: FRONT },
    } as unknown as string[])
    const inbox: HomeServer[] = []
    let wake: (() => void) | null = null
    const mlsHandlers: Array<(msg: Extract<HomeServer, { t: 'mls' }>) => void> = []
    socket.onmessage = (ev) => {
      const msg = JSON.parse(String(ev.data)) as HomeServer
      if (msg.t === 'mls') {
        for (const h of mlsHandlers) h(msg)
      }
      inbox.push(msg)
      wake?.()
      wake = null
    }
    await new Promise((r) => {
      socket.onopen = r
    })
    const send = (m: HomeClient) => socket.send(JSON.stringify(m))
    const next = async <T extends HomeServer['t']>(
      kind: T,
      match: (m: Extract<HomeServer, { t: T }>) => boolean = () => true,
      timeoutMs = 4000,
    ): Promise<Extract<HomeServer, { t: T }>> => {
      const end = Date.now() + timeoutMs
      for (;;) {
        const at = inbox.findIndex((m) => m.t === kind && match(m as Extract<HomeServer, { t: T }>))
        if (at >= 0) return inbox.splice(at, 1)[0] as Extract<HomeServer, { t: T }>
        if (Date.now() > end) throw new Error(`${name}: timed out waiting for ${kind}`)
        await new Promise<void>((resolve) => {
          wake = resolve
          setTimeout(resolve, 20)
        })
      }
    }
    send({ t: 'hello', pass: await makePass(account, name) })
    await next('welcome')
    return {
      account,
      send,
      next,
      onMls(fn: (msg: Extract<HomeServer, { t: 'mls' }>) => void) {
        mlsHandlers.push(fn)
      },
      close() {
        socket.close()
      },
    }
  }

  const ada = await connectHome('acc-ada', 'Ada')
  const mat = await connectHome('acc-mat', 'Mat')
  const controllers: VoiceMlsController[] = []
  const errors: string[] = []

  try {
    // Befriend Ada and Mat
    ada.send({ t: 'add', name: 'Mat' })
    await mat.next('person', (m) => m.as === 'ask')
    mat.send({ t: 'accept', id: 'acc-ada' })
    await ada.next('person', (m) => m.as === 'friend')
    await mat.next('person', (m) => m.as === 'friend')

    // Ada calls Mat, Mat answers -> both receive `media` with the SAME LiveKit `video.room` (`call:<hash>`)
    ada.send({ t: 'voice', with: 'acc-mat', muted: false, deafened: false })
    const adaPass = await ada.next('media')
    mat.send({ t: 'voice', with: 'acc-ada', muted: false, deafened: false })
    const matPass = await mat.next('media')

    const adaRoom = tokenRoom(adaPass.token)
    const matRoom = tokenRoom(matPass.token)
    expect(adaRoom).toBeTruthy()
    expect(adaRoom).toBe(matRoom)

    const origin = `https://${FRONT}`
    const attach = async (client: Awaited<ReturnType<typeof connectHome>>, other: string, room: string) => {
      const ctrl = new VoiceMlsController(client.account, voiceMlsScope(origin, room), {
        send(op: MlsClientOp) {
          client.send({ t: 'mls', with: other, ...op } as HomeClient)
        },
        onEpochKeys() {},
        onStateChange() {},
        onError(reason) {
          errors.push(`${client.account}:${reason}`)
        },
      })
      controllers.push(ctrl)
      client.onMls((msg) => {
        if (msg.with !== other) return
        const { t: _t, with: _w, ...op } = msg
        ctrl.handleServerOp(op as MlsServerOp)
      })
      await ctrl.start()
      return ctrl
    }

    const adaCtrl = await attach(ada, 'acc-mat', adaRoom!)
    const matCtrl = await attach(mat, 'acc-ada', matRoom!)

    await waitUntil(
      () =>
        adaCtrl.currentSnapshot?.members.length === 2 &&
        matCtrl.currentSnapshot?.members.length === 2,
      'DM call 2-party X-Wing convergence',
    )

    expect(adaCtrl.currentSnapshot).toEqual(matCtrl.currentSnapshot)
    expect(adaCtrl.currentSnapshot!.members).toEqual(['acc-ada', 'acc-mat'])
    expect(adaCtrl.currentSnapshot!.privacy_code).toMatch(/^\d{5} \d{5} \d{5} \d{5} \d{5} \d{5}$/)
    expect(errors).toEqual([])
  } finally {
    for (const c of controllers) c.dispose()
    ada.close()
    mat.close()
    server.stop()
  }
})
