import { afterEach, describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openStore } from './store'
import { start } from '../host/start'
import type { PublicKeyJwk } from '../../shared/account'
import { DEFAULT_PROFILE_ID } from '../../shared/profiles'
import type { HomeServer } from '../../shared/home'
import type { ServerMessage } from '../../shared/protocol'

const tempDirs: string[] = []
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}
afterEach(() => {
  while (tempDirs.length) {
    const dir = tempDirs.pop()!
    try { rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
  }
})

const FRONT = 'new.places.test'
const b64 = (data: string | ArrayBuffer): string => Buffer.from(data as string).toString('base64url')
async function makePass(sub: string, name: string, aud: string, priv: CryptoKey, sid?: string): Promise<string> {
  const body = `${b64(JSON.stringify({ alg: 'ES256' }))}.${b64(JSON.stringify({ sub, name, aud, ...(sid ? { sid } : {}), exp: Date.now() / 1000 + 300 }))}`
  return `${body}.${b64(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, priv, new TextEncoder().encode(body)))}`
}

function connectWs(url: string, host?: string): Promise<{ ws: WebSocket; next: <T = Record<string, unknown>>(pred: (msg: T) => boolean, ms?: number) => Promise<T>; send: (msg: unknown) => void }> {
  return new Promise((resolve, reject) => {
    const ws = host
      ? new WebSocket(url, { headers: { host } } as unknown as string[])
      : new WebSocket(url)
    const queue: unknown[] = []
    const waiters: { pred: (msg: unknown) => boolean; ok: (msg: unknown) => void; err: (e: Error) => void; timer: ReturnType<typeof setTimeout> }[] = []
    ws.onmessage = (ev) => {
      const msg = JSON.parse(String(ev.data))
      const idx = waiters.findIndex((w) => w.pred(msg))
      if (idx >= 0) {
        const w = waiters.splice(idx, 1)[0]!
        clearTimeout(w.timer)
        w.ok(msg)
      } else {
        queue.push(msg)
      }
    }
    ws.onerror = () => reject(new Error('ws error'))
    ws.onopen = () => resolve({
      ws,
      send: (msg) => ws.send(JSON.stringify(msg)),
      next: <T = Record<string, unknown>>(pred: (msg: T) => boolean, ms = 4000) => new Promise<T>((ok, err) => {
        const idx = queue.findIndex((m) => pred(m as T))
        if (idx >= 0) return ok(queue.splice(idx, 1)[0] as T)
        const timer = setTimeout(() => err(new Error(`ws timeout; queue=${JSON.stringify(queue.slice(-3))}`)), ms)
        waiters.push({ pred: pred as (m: unknown) => boolean, ok: ok as (m: unknown) => void, err, timer })
      }),
    })
  })
}

async function signRoomHello(nonce: string) {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
  const pub = await crypto.subtle.exportKey('jwk', pair.publicKey)
  const sigBuf = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, new TextEncoder().encode(nonce))
  const signature = Buffer.from(sigBuf).toString('base64url')
  return { key: pub, signature }
}

describe('RP profiles, server sync, and immutable message persona snapshots', () => {
  test('store persists message persona snapshots and room stylePolicy cleanly', () => {
    const store = openStore(makeTempDir('rt-prof-store-'))
    const m = store.admit('m1', 'Ayk')
    store.setProfileMeta(m.id, { color: '#E8C15A', handle: 'Ayk' })
    store.setPersonaAvatar(m.id, 'preset:17')
    const fresh = store.member(m.id)!
    expect(fresh.color).toBe('#E8C15A')
    expect(fresh.personaAvatar).toBe('preset:17')

    const textCh = store.channels().find((c) => c.kind === 'text')!
    const voiceCh = store.channels().find((c) => c.kind === 'voice')!
    store.setStylePolicy(voiceCh.id, 'subtle')
    expect(store.channel(voiceCh.id)?.stylePolicy).toBe('subtle')

    const msg = store.write(textCh.id, m.id, 'Le pacte tient.', [], undefined, undefined, undefined, undefined, {
      id: 'alt1',
      name: 'Kael',
      handle: 'Ayk',
      avatar: 'preset:17',
      color: '#E8C15A',
      style: { font: 'chronicle', mode: 'solid', underline: true, frame: 'stars' },
    })
    expect(msg.persona?.name).toBe('Kael')
    expect(msg.persona?.style?.font).toBe('chronicle')

    // Switching member back to main profile must NOT alter historical message persona snapshot
    store.rename(m.id, 'Ayk')
    store.setPersonaAvatar(m.id, null)
    const replayed = store.history(textCh.id).messages[0]!
    expect(replayed.persona?.name).toBe('Kael')
    expect(replayed.persona?.avatar).toBe('preset:17')
    expect(replayed.persona?.handle).toBe('Ayk')
    store.close()
  })

  test('home WS syncs single default profile, rejects alt profile creation, and freezes persona on DMs and rooms', async () => {
    const dir = makeTempDir('rt-prof-srv-')
    const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
    const accountKey = await crypto.subtle.exportKey('jwk', pair.publicKey) as PublicKeyJwk
    const HUB = 'hub.places.test'
    const running = start({
      port: 0,
      data: dir,
      quiet: true,
      places: 'places.test',
      main: 'hub',
      accountKey,
      accountNamed: async (name) => ['Ayk', 'Ludo'].find((n) => n.toLowerCase() === name.toLowerCase()) ?? null,
    })
    try {
      const wsBase = `ws://localhost:${running.port}`
      const passA = await makePass('accA', 'Ayk', FRONT, pair.privateKey, '0000000000000001')
      const passB = await makePass('accB', 'Ludo', FRONT, pair.privateKey, '0000000000000002')
      const a = await connectWs(`${wsBase}/api/home`, FRONT)
      const b = await connectWs(`${wsBase}/api/home`, FRONT)

      a.send({ t: 'hello', pass: passA })
      const wA = await a.next<Extract<HomeServer, { t: 'welcome' }>>((m) => m.t === 'welcome')
      expect(wA.profiles).toHaveLength(1)
      expect(wA.profiles![0]!.id).toBe(DEFAULT_PROFILE_ID)

      b.send({ t: 'hello', pass: passB })
      await b.next<Extract<HomeServer, { t: 'welcome' }>>((m) => m.t === 'welcome')

      // Become friends
      a.send({ t: 'add', name: 'Ludo' })
      await b.next((m: HomeServer) => m.t === 'person' && m.as === 'ask')
      b.send({ t: 'accept', id: 'accA' })
      await a.next((m: HomeServer) => m.t === 'person' && m.as === 'friend')

      // Non-default profile creation is rejected
      a.send({ t: 'profile_save', profile: { id: 'alt1', name: 'Alt1', color: '#38BDF8' } })
      const err = await a.next<Extract<HomeServer, { t: 'error' }>>((m) => m.t === 'error')
      expect(err.code).toBe('bad')

      // Update default profile display name, color, and style (legacy bg & bio ignored)
      a.send({
        t: 'profile_save',
        profile: {
          id: DEFAULT_PROFILE_ID,
          name: 'Ayk Prime',
          color: '#E8C15A',
          bg: '#1B160D',
          bio: 'Bio perso',
          style: { font: 'chronicle', mode: 'alt_char', color2: '#F472B6', underline: true, frame: 'stars' },
        },
      })
      const afterDefault = await a.next<Extract<HomeServer, { t: 'profiles' }>>((m) => m.t === 'profiles')
      expect(afterDefault.profiles).toHaveLength(1)
      expect(afterDefault.profiles[0]!.name).toBe('Ayk Prime')
      expect(afterDefault.profiles[0]!.color).toBe('#E8C15A')
      // Older apps still sending removed message background or bio: dropped, never stored nor sent back.
      expect('bg' in afterDefault.profiles[0]!).toBe(false)
      expect('bio' in afterDefault.profiles[0]!).toBe(false)
      const homeDb = new Database(join(dir, 'home', 'home.db'), { readonly: true })
      try {
        expect(homeDb.query("SELECT bg, bio FROM profiles WHERE account = 'accA'").all()).toEqual([{ bg: null, bio: null }])
        expect(homeDb.query("SELECT bg, bio FROM people WHERE account = 'accA'").all()).toEqual([{ bg: null, bio: null }])
      } finally {
        homeDb.close()
      }

      // Friend B sees updated displayName + color
      const bSees = await b.next<Extract<HomeServer, { t: 'person' }>>((m) => m.t === 'person' && m.person.displayName === 'Ayk Prime')
      expect(bSees.person.color).toBe('#E8C15A')

      // Send DM with spoofed handle -> server MUST overwrite handle with real account pseudo 'Ayk'
      a.send({
        t: 'say',
        to: 'accB',
        text: 'Bonjour de la tour',
        persona: {
          id: DEFAULT_PROFILE_ID,
          name: 'Ayk Prime',
          handle: 'AdminSpoof',
          avatar: 'preset:1',
          color: '#E8C15A',
          bg: '#1B160D',
          style: { font: 'chronicle', mode: 'alt_char', color2: '#F472B6', underline: true, frame: 'stars' },
        },
      })
      const noteMsg = await b.next<Extract<HomeServer, { t: 'note' }>>((m) => m.t === 'note')
      expect(noteMsg.note.persona?.name).toBe('Ayk Prime')
      expect(noteMsg.note.persona?.handle).toBe('Ayk')
      expect(noteMsg.note.persona?.style?.mode).toBe('alt_char')
      expect('bg' in noteMsg.note.persona!).toBe(false)

      // Room WS: atomic profile update + frozen persona on room message
      const roomPass = await makePass('accA', 'Ayk', HUB, pair.privateKey, '0000000000000001')
      const roomWs = await connectWs(`${wsBase}/ws`, HUB)
      const ch = await roomWs.next<Extract<ServerMessage, { t: 'challenge' }>>((m) => m.t === 'challenge')
      const proof = await signRoomHello(ch.nonce)
      roomWs.send({ t: 'hello', protocol: 2, ...proof, name: 'Ayk', account: roomPass })
      const rw = await roomWs.next<Extract<ServerMessage, { t: 'welcome' }>>((m) => m.t === 'welcome')
      expect(rw.members.find((m) => m.id === rw.me)?.name).toBe('Ayk Prime')
      const textChan = rw.channels.find((c) => c.kind === 'text')!

      roomWs.send({ t: 'profile', name: 'Ayk Prime', avatar: 'preset:17', mood: 'En garde', bio: 'Bio perso', color: '#E8C15A', bg: '#1B160D' })
      const memUpd = await roomWs.next<Extract<ServerMessage, { t: 'member' }>>((m) => m.t === 'member' && m.member.name === 'Ayk Prime' && m.member.color === '#E8C15A')
      expect(memUpd.member.handle).toBe('Ayk')
      expect(memUpd.member.color).toBe('#E8C15A')
      expect(memUpd.member.avatar).toBe('preset:17')
      expect(memUpd.member.mood).toBe('En garde')
      expect('bg' in memUpd.member).toBe(false)
      expect('bio' in memUpd.member).toBe(false)

      // Updating account avatar updates the default profile cleanly
      a.send({ t: 'avatar', file: 'preset:4' })
      const afterDefAv = await a.next<Extract<HomeServer, { t: 'profiles' }>>((m) => m.t === 'profiles')
      const defAfterAv = afterDefAv.profiles.find((p) => p.id === DEFAULT_PROFILE_ID)!
      expect(defAfterAv.avatar).toBe('preset:4')

      roomWs.send({
        t: 'say',
        channel: textChan.id,
        text: 'Le feu répond.',
        persona: { id: DEFAULT_PROFILE_ID, name: 'Ayk Prime', handle: 'Spoofed', avatar: 'preset:17', color: '#E8C15A', style: { font: 'chronicle', underline: true } },
      })
      const roomMsg = await roomWs.next<Extract<ServerMessage, { t: 'message' }>>((m) => m.t === 'message')
      expect(roomMsg.message.persona?.name).toBe('Ayk Prime')
      expect(roomMsg.message.persona?.handle).toBe('Ayk')
      expect(roomMsg.message.persona?.style?.underline).toBe(true)

      a.ws.close()
      b.ws.close()
      roomWs.ws.close()
    } finally {
      running.stop()
    }
  })

  test('live rename propagation (user1 -> Dana): display name and in-band @handle refresh sync home, friends, groups, and places', async () => {
    const dir = makeTempDir('rooftop-rename-sync-')
    const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
    const accountKey = await crypto.subtle.exportKey('jwk', pair.publicKey) as PublicKeyJwk
    const HUB = 'hub.places.test'
    const running = start({
      port: 0,
      data: dir,
      places: 'places.test',
      main: 'hub',
      accountKey,
      accountNamed: async (n: string) => n,
      spaceIdleMs: 150,
      quiet: true,
    })
    try {
      const wsBase = `ws://localhost:${running.port}`
      const passReyOld = await makePass('accRey', 'user1', FRONT, pair.privateKey, '0000000000000010')
      const passAyk = await makePass('accAyk', 'Ayk', FRONT, pair.privateKey, '0000000000000011')
      const reyHome = await connectWs(`${wsBase}/api/home`, FRONT)
      const aykHome = await connectWs(`${wsBase}/api/home`, FRONT)

      reyHome.send({ t: 'hello', pass: passReyOld })
      await reyHome.next<Extract<HomeServer, { t: 'welcome' }>>((m) => m.t === 'welcome')
      aykHome.send({ t: 'hello', pass: passAyk })
      await aykHome.next<Extract<HomeServer, { t: 'welcome' }>>((m) => m.t === 'welcome')

      // Become friends + create a group so we verify group member name propagation too.
      reyHome.send({ t: 'add', name: 'Ayk' })
      await aykHome.next((m: HomeServer) => m.t === 'person' && m.as === 'ask')
      aykHome.send({ t: 'accept', id: 'accRey' })
      await reyHome.next((m: HomeServer) => m.t === 'person' && m.as === 'friend')

      // Both join Hub under initial handle `9f.`.
      const hubPassRey = await makePass('accRey', 'user1', HUB, pair.privateKey, '0000000000000010')
      const hubPassAyk = await makePass('accAyk', 'Ayk', HUB, pair.privateKey, '0000000000000011')
      const reyHub = await connectWs(`${wsBase}/ws`, HUB)
      const aykHub = await connectWs(`${wsBase}/ws`, HUB)
      const chRey = await reyHub.next<Extract<ServerMessage, { t: 'challenge' }>>((m) => m.t === 'challenge')
      reyHub.send({ t: 'hello', protocol: 2, ...(await signRoomHello(chRey.nonce)), name: 'user1', account: hubPassRey })
      await reyHub.next<Extract<ServerMessage, { t: 'welcome' }>>((m) => m.t === 'welcome')
      const chAyk = await aykHub.next<Extract<ServerMessage, { t: 'challenge' }>>((m) => m.t === 'challenge')
      aykHub.send({ t: 'hello', protocol: 2, ...(await signRoomHello(chAyk.nonce)), name: 'Ayk', account: hubPassAyk })
      await aykHub.next<Extract<ServerMessage, { t: 'welcome' }>>((m) => m.t === 'welcome')

      // 1. User changes profile Display Name from `9f.` to `Rey` on Home -> Hub broadcasts live member rename immediately.
      reyHome.send({ t: 'profile_save', profile: { id: DEFAULT_PROFILE_ID, name: 'Dana' } })
      const aykFriendDisplay = await aykHome.next<Extract<HomeServer, { t: 'person' }>>(
        (m) => m.t === 'person' && m.person.id === 'accRey' && m.person.displayName === 'Dana',
      )
      expect(aykFriendDisplay.person.name).toBe('user1')
      const hubLiveDisplay = await aykHub.next<Extract<ServerMessage, { t: 'member' }>>(
        (m) => m.t === 'member' && m.member.name === 'Dana',
      )
      expect(hubLiveDisplay.member.handle).toBe('user1')

      // 2. User changes their verified @handle from `9f.` to `Rey` and sends in-band `hello` pass refresh on Home ->
      //    people.name updates, friends receive `name: 'Dana'` without stale `displayName`, AND Hub clears stale `@9f.` handle live!
      const passReyNew = await makePass('accRey', 'Dana', FRONT, pair.privateKey, '0000000000000010')
      reyHome.send({ t: 'hello', pass: passReyNew })
      const aykFriendHandle = await aykHome.next<Extract<HomeServer, { t: 'person' }>>(
        (m) => m.t === 'person' && m.person.id === 'accRey' && m.person.name === 'Dana',
      )
      expect(aykFriendHandle.person.displayName).toBeUndefined()
      const hubLiveHandle = await aykHub.next<Extract<ServerMessage, { t: 'member' }>>(
        (m) => m.t === 'member' && m.member.id === hubLiveDisplay.member.id && m.member.handle === undefined,
      )
      expect(hubLiveHandle.member.name).toBe('Dana')

      // 3. Changing display name again (Rey -> ReyTwo) and joining a fresh place admits with `ReyTwo` immediately.
      reyHome.send({ t: 'profile_save', profile: { id: DEFAULT_PROFILE_ID, name: 'ReyTwo' } })
      await aykHub.next<Extract<ServerMessage, { t: 'member' }>>(
        (m) => m.t === 'member' && m.member.id === hubLiveDisplay.member.id && m.member.name === 'ReyTwo',
      )
      const secondWs = await connectWs(`${wsBase}/ws`, HUB)
      const ch2 = await secondWs.next<Extract<ServerMessage, { t: 'challenge' }>>((m) => m.t === 'challenge')
      const hubPassReyNew = await makePass('accRey', 'Dana', HUB, pair.privateKey, '0000000000000012')
      secondWs.send({ t: 'hello', protocol: 2, ...(await signRoomHello(ch2.nonce)), name: 'Dana', account: hubPassReyNew })
      const w2 = await secondWs.next<Extract<ServerMessage, { t: 'welcome' }>>((m) => m.t === 'welcome')
      const selfMember = w2.members.find((m) => m.id === w2.me)!
      expect(selfMember.name).toBe('ReyTwo')
      expect(selfMember.handle).toBe('Dana')

      // 4. Close all Hub sockets so the place unloads (idleMs=150), then reset custom display name `ReyTwo` -> `@Rey`
      //    while Hub is closed -> rejoining Hub must distinguish home `display_name = null` from `undefined` and restore `Rey`!
      reyHub.ws.close()
      aykHub.ws.close()
      secondWs.ws.close()
      await Bun.sleep(280)
      reyHome.send({ t: 'profile_save', profile: { id: DEFAULT_PROFILE_ID, name: 'Dana' } })
      await aykHome.next<Extract<HomeServer, { t: 'person' }>>(
        (m) => m.t === 'person' && m.person.id === 'accRey' && m.person.displayName === undefined,
      )
      const thirdWs = await connectWs(`${wsBase}/ws`, HUB)
      const ch3 = await thirdWs.next<Extract<ServerMessage, { t: 'challenge' }>>((m) => m.t === 'challenge')
      const hubPassRey3 = await makePass('accRey', 'Dana', HUB, pair.privateKey, '0000000000000013')
      thirdWs.send({ t: 'hello', protocol: 2, ...(await signRoomHello(ch3.nonce)), name: 'Dana', account: hubPassRey3 })
      const w3 = await thirdWs.next<Extract<ServerMessage, { t: 'welcome' }>>((m) => m.t === 'welcome')
      const selfAfterReset = w3.members.find((m) => m.id === w3.me)!
      expect(selfAfterReset.name).toBe('Dana')
      expect(selfAfterReset.handle).toBeUndefined()

      // 5. Handle rename collision during live syncHandle (another signed-in member currently holds `ReyFinal` as a
      //    display nickname) must NOT detach handle forever: once they disconnect, rejoining Hub completes rename to `ReyFinal`.
      const squatterWs = await connectWs(`${wsBase}/ws`, HUB)
      const chSq = await squatterWs.next<Extract<ServerMessage, { t: 'challenge' }>>((m) => m.t === 'challenge')
      const squatterPass = await makePass('accSquatter', 'OtherUser', HUB, pair.privateKey, '0000000000000099')
      squatterWs.send({ t: 'hello', protocol: 2, ...(await signRoomHello(chSq.nonce)), name: 'OtherUser', account: squatterPass })
      await squatterWs.next<Extract<ServerMessage, { t: 'welcome' }>>((m) => m.t === 'welcome')
      squatterWs.send({ t: 'rename', name: 'ReyFinal' })
      await squatterWs.next<Extract<ServerMessage, { t: 'member' }>>((m) => m.t === 'member' && m.member.name === 'ReyFinal')
      const passReyFinal = await makePass('accRey', 'ReyFinal', FRONT, pair.privateKey, '0000000000000010')
      reyHome.send({ t: 'hello', pass: passReyFinal })
      await aykHome.next<Extract<HomeServer, { t: 'person' }>>(
        (m) => m.t === 'person' && m.person.id === 'accRey' && m.person.name === 'ReyFinal',
      )
      squatterWs.send({ t: 'rename', name: 'OtherUser' })
      await squatterWs.next<Extract<ServerMessage, { t: 'member' }>>((m) => m.t === 'member' && m.member.name === 'OtherUser')
      squatterWs.ws.close()
      await Bun.sleep(40)
      const fourthWs = await connectWs(`${wsBase}/ws`, HUB)
      const ch4 = await fourthWs.next<Extract<ServerMessage, { t: 'challenge' }>>((m) => m.t === 'challenge')
      const hubPassReyFinal = await makePass('accRey', 'ReyFinal', HUB, pair.privateKey, '0000000000000014')
      fourthWs.send({ t: 'hello', protocol: 2, ...(await signRoomHello(ch4.nonce)), name: 'ReyFinal', account: hubPassReyFinal })
      const w4 = await fourthWs.next<Extract<ServerMessage, { t: 'welcome' }>>((m) => m.t === 'welcome')
      expect(w4.members.find((m) => m.id === w4.me)!.name).toBe('ReyFinal')

      reyHome.ws.close()
      aykHome.ws.close()
      squatterWs.ws.close()
      thirdWs.ws.close()
      fourthWs.ws.close()
    } finally {
      running.stop()
    }
  })

  test('home mood and emoji updates propagate live to every server even after a prior room profile sync', async () => {
    const dir = makeTempDir('rooftop-mood-sync-')
    const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
    const accountKey = await crypto.subtle.exportKey('jwk', pair.publicKey) as PublicKeyJwk
    const HUB = 'hub.places.test'
    const running = start({
      port: 0,
      data: dir,
      places: 'places.test',
      main: 'hub',
      accountKey,
      accountNamed: async (n: string) => n,
      quiet: true,
    })
    try {
      const wsBase = `ws://localhost:${running.port}`
      const passAykHome = await makePass('accAyk', 'Ayk', FRONT, pair.privateKey, '0000000000000021')
      const created = await fetch(`http://localhost:${running.port}/api/places`, {
        method: 'POST',
        headers: { host: FRONT, 'content-type': 'application/json', authorization: `Bearer ${passAykHome}` },
        body: JSON.stringify({ name: 'Club', access: 'public' }),
      })
      expect(created.status).toBe(200)
      const { address } = await created.json() as { address: string }
      const CLUB = new URL(address).hostname
      expect(CLUB).toBe('club.places.test')
      const aykHome = await connectWs(`${wsBase}/api/home`, FRONT)
      aykHome.send({ t: 'hello', pass: passAykHome })
      await aykHome.next<Extract<HomeServer, { t: 'welcome' }>>((m) => m.t === 'welcome')

      // Join two places (Hub + Club) as Ayk, plus an observer (Heri) in both.
      const joinPlace = async (host: string, sub: string, name: string, sid: string) => {
        const ws = await connectWs(`${wsBase}/ws`, host)
        const ch = await ws.next<Extract<ServerMessage, { t: 'challenge' }>>((m) => m.t === 'challenge')
        const proof = await signRoomHello(ch.nonce)
        const pass = await makePass(sub, name, host, pair.privateKey, sid)
        ws.send({ t: 'hello', protocol: 2, ...proof, name, account: pass })
        const w = await ws.next<Extract<ServerMessage, { t: 'welcome' }>>((m) => m.t === 'welcome')
        return { ws, welcome: w }
      }

      const aykHub = await joinPlace(HUB, 'accAyk', 'Ayk', '0000000000000022')
      const heriHub = await joinPlace(HUB, 'accHeri', 'Heri', '0000000000000023')
      const aykClub = await joinPlace(CLUB, 'accAyk', 'Ayk', '0000000000000024')
      const heriClub = await joinPlace(CLUB, 'accHeri', 'Heri', '0000000000000025')

      // Desktop previously synced a profile message with mood directly to Hub (creating a local mood in older versions).
      aykHub.ws.send({ t: 'profile', name: 'Ayk', mood: 'Ancienne bio' })
      const firstHub = await heriHub.ws.next<Extract<ServerMessage, { t: 'member' }>>(
        (m) => m.t === 'member' && m.member.id === aykHub.welcome.me && m.member.mood === 'Ancienne bio',
      )
      expect(firstHub.member.mood).toBe('Ancienne bio')

      // Now Ayk updates his mood/bio on Home -> BOTH Hub and Club must receive the new mood live!
      aykHome.send({ t: 'presence', mood: 'Nouvelle bio', moodEmoji: '🔥' })
      const [hubUpd, clubUpd] = await Promise.all([
        heriHub.ws.next<Extract<ServerMessage, { t: 'member' }>>(
          (m) => m.t === 'member' && m.member.id === aykHub.welcome.me && m.member.mood === 'Nouvelle bio',
        ),
        heriClub.ws.next<Extract<ServerMessage, { t: 'member' }>>(
          (m) => m.t === 'member' && m.member.id === aykClub.welcome.me && m.member.mood === 'Nouvelle bio',
        ),
      ])
      expect(hubUpd.member.mood).toBe('Nouvelle bio')
      expect(clubUpd.member.mood).toBe('Nouvelle bio')

      // Clearing mood on Home must also clear it live across BOTH servers!
      aykHome.send({ t: 'presence', mood: '' })
      const [hubCleared, clubCleared] = await Promise.all([
        heriHub.ws.next<Extract<ServerMessage, { t: 'member' }>>(
          (m) => m.t === 'member' && m.member.id === aykHub.welcome.me && !m.member.mood,
        ),
        heriClub.ws.next<Extract<ServerMessage, { t: 'member' }>>(
          (m) => m.t === 'member' && m.member.id === aykClub.welcome.me && !m.member.mood,
        ),
      ])
      expect(hubCleared.member.mood).toBeUndefined()
      expect(clubCleared.member.mood).toBeUndefined()

      aykHome.ws.close()
      aykHub.ws.ws.close()
      heriHub.ws.ws.close()
      aykClub.ws.ws.close()
      heriClub.ws.ws.close()
    } finally {
      running.stop()
    }
  })
})
