// One's profile across devices: avatars, names and @handles, favorites, followed rooms, the team badge.
import { afterAll, expect, setDefaultTimeout, test } from 'bun:test'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { start } from '../../host/start'
import { type HomeClient, type HomeServer, SUPPORT_BOT_NAME } from '../../../shared/home'
import {
  accountKey, accountNamed, device, folder, folders, friends, FRONT, hosting, keys, nap, type Of, pass, placeSocket,
} from './kit'

// These start real servers: on a busy machine five seconds is not a failure, and this gate holds a deploy.
setDefaultTimeout(60_000)

afterAll(() => { for (const dir of folders) rmSync(dir, { recursive: true, force: true }) })

/** Minimal valid 1x1 PNGs with distinct bytes so content-addressed SHA-256 IDs differ. */
const PNG_A = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53,
  0xde, 0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41, 0x54, 0x08, 0xd7, 0x63, 0xf8, 0xcf, 0xc0, 0x00,
  0x00, 0x03, 0x01, 0x01, 0x00, 0x18, 0xdd, 0x8d, 0xb0, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e,
  0x44, 0xae, 0x42, 0x60, 0x82,
])
const PNG_B = Uint8Array.from([...PNG_A, 0x00])
const PNG_C = Uint8Array.from([...PNG_A, 0x01])

test('single source of truth for avatars: home propagates live to all devices, friends, groups, and hosted rooms while blocking stale pushes and DM leaks', async () => {
  const HUB = 'hub.places.test'
  const server = start({ port: 0, data: folder(), quiet: true, places: 'places.test', main: 'hub', accountKey, accountNamed })
  const ada1 = await device(server.port, 'ada-id', 'Ada')
  const w1 = await ada1.next('welcome')
  expect(w1.avatar).toBeNull()
  const ada2 = await device(server.port, 'ada-id', 'Ada')
  expect((await ada2.next('welcome')).avatar).toBeNull()
  const mat = await device(server.port, 'mat-id', 'Mat')
  await mat.next('welcome')
  const bob = await device(server.port, 'bob-id', 'Bob')
  await bob.next('welcome')
  // Friends + group
  ada1.send({ t: 'add', name: 'Mat' })
  await mat.next('person', (m) => m.as === 'ask')
  mat.send({ t: 'accept', id: 'ada-id' })
  await ada1.next('person', (m) => m.as === 'friend')
  await mat.next('person', (m) => m.as === 'friend')
  ada1.send({ t: 'add', name: 'Bob' })
  await bob.next('person', (m) => m.as === 'ask')
  bob.send({ t: 'accept', id: 'ada-id' })
  await ada1.next('person', (m) => m.as === 'friend')
  ada1.send({ t: 'group', with: 'mat-id', add: ['bob-id'] })
  await ada1.next('group')
  await mat.next('group')

  // Ada and Mat join the hosted hub place
  const adaHub = await placeSocket(server.port, HUB, 'ada-id', 'Ada')
  const matHub = await placeSocket(server.port, HUB, 'mat-id', 'Mat')
  const adaMemberId = String(adaHub.welcome.me)

  // A hosted room reads the account cover from Home. It need not expose the file as a room avatar.
  const cover = await fetch(`http://localhost:${server.port}/api/home/files?w=1&h=1`, {
    method: 'POST', headers: { host: FRONT, authorization: `Bearer ${w1.upload}` }, body: PNG_C,
  })
  const { id: profileBanner } = await cover.json() as { id: string }
  ada1.send({ t: 'profile_save', profile: { profileBanner } })
  expect((await ada2.next('profiles', m => m.profiles[0]?.profileBanner === profileBanner)).profiles[0]?.profileBanner).toBe(profileBanner)
  const updated = await matHub.next('member', m => (m.member as { profileBanner?: string }).profileBanner === profileBanner)
  expect((updated.member as { id: string }).id).toBe(adaMemberId)
  ada1.send({ t: 'profile_save', profile: { profileBanner: null } })
  await matHub.next('member', m => {
    const member = m.member as { id: string; profileBanner?: string }
    return member.id === adaMemberId && member.profileBanner === undefined
  })

  // Upload canonical avatar to home
  const up = await fetch(`http://localhost:${server.port}/api/home/files?w=512&h=512`, {
    method: 'POST',
    headers: { host: FRONT, authorization: `Bearer ${w1.upload}` },
    body: PNG_A,
  })
  expect(up.status).toBe(200)
  const { id: avatarId } = (await up.json()) as { id: string }
  ada1.send({ t: 'avatar', file: avatarId })

  // Both own devices, friend Mat, group, and hosted hub room receive the canonical avatar live
  expect((await ada1.next('self', (m) => m.avatar === avatarId)).avatar).toBe(avatarId)
  expect((await ada2.next('self', (m) => m.avatar === avatarId)).avatar).toBe(avatarId)
  expect((await mat.next('person', (m) => m.as === 'friend' && m.person.avatar === avatarId)).person.avatar).toBe(avatarId)
  const grpUpdate = await mat.next('group', (m) => m.group.people.some((p) => p.id === 'ada-id' && p.avatar === avatarId))
  expect(grpUpdate.group.people.find((p) => p.id === 'ada-id')?.avatar).toBe(avatarId)
  const hubUpdate = await matHub.next('member', (m) => (m.member as { id: string; avatar?: string }).id === adaMemberId && (m.member as { avatar?: string }).avatar === avatarId)
  expect((hubUpdate.member as { avatar?: string }).avatar).toBe(avatarId)

  // Hosted hub serves the canonical home avatar bytes cleanly via /files/:id
  const served = await fetch(`http://localhost:${server.port}/files/${avatarId}`, { headers: { host: HUB } })
  expect(served.status).toBe(200)
  expect(new Uint8Array(await served.arrayBuffer())).toEqual(PNG_A)

  // Security: a private DM picture uploaded to home is NEVER served via hub /files/:id
  const dmUp = await fetch(`http://localhost:${server.port}/api/home/files?w=1&h=1`, {
    method: 'POST',
    headers: { host: FRONT, authorization: `Bearer ${w1.upload}` },
    body: PNG_B,
  })
  const { id: dmPicId } = (await dmUp.json()) as { id: string }
  const leaked = await fetch(`http://localhost:${server.port}/files/${dmPicId}`, { headers: { host: HUB } })
  expect(leaked.status).toBe(404)

  // Old-client stale cache push on hub cannot overwrite home's canonical avatar
  const staleUp = await fetch(`http://localhost:${server.port}/api/files?w=512&h=512`, {
    method: 'POST',
    headers: { host: HUB, authorization: `Bearer ${String(adaHub.welcome.upload)}` },
    body: PNG_C,
  })
  const { id: staleId } = (await staleUp.json()) as { id: string }
  adaHub.send({ t: 'avatar', file: staleId })
  const stillCanonical = await matHub.next('member', (m) => (m.member as { id: string }).id === adaMemberId)
  expect((stillCanonical.member as { avatar?: string }).avatar).toBe(avatarId)

  // Removing avatar on home clears it everywhere (devices, friends, groups, hosted rooms)
  ada1.send({ t: 'avatar', file: null })
  expect((await ada2.next('self', (m) => m.avatar === null)).avatar).toBeNull()
  expect((await mat.next('person', (m) => m.as === 'friend' && !m.person.avatar)).person.avatar).toBeUndefined()
  const clearedHub = await matHub.next('member', (m) => (m.member as { id: string; avatar?: string }).id === adaMemberId && !(m.member as { avatar?: string }).avatar)
  expect((clearedHub.member as { avatar?: string }).avatar).toBeUndefined()

  ada1.close(); ada2.close(); mat.close(); bob.close(); adaHub.close(); matHub.close()
  await server.stop()
}, 20_000)

test('multi-device live tracking and instant remote kick disconnects both home and hosted voice sockets', async () => {
  const HUB = 'hub.places.test'
  const SID1 = '1111111111111111'
  const SID2 = '2222222222222222'
  const SID3 = '3333333333333333'
  const server = start({ port: 0, data: folder(), quiet: true, places: 'places.test', main: 'hub', accountKey, accountNamed })

  const openHomeDev = async (sid: string, hint: { kind: 'desktop' | 'web' | 'ios'; os: string; version: string }) => {
    const ws = new WebSocket(`ws://localhost:${server.port}/api/home`, { headers: { host: FRONT } } as unknown as string[])
    const inbox: HomeServer[] = []
    let wake: (() => void) | null = null
    let closeCode = 0
    ws.onmessage = (event) => { inbox.push(JSON.parse(String(event.data)) as HomeServer); wake?.() }
    ws.onclose = (event) => { closeCode = event.code; wake?.() }
    await new Promise((r) => { ws.onopen = r })
    ws.send(JSON.stringify({ t: 'hello', pass: await pass('ada-id', 'Ada', FRONT, keys.privateKey, sid), device: hint } satisfies HomeClient))
    const next = async <T extends HomeServer['t']>(kind: T, match: (m: Of<T>) => boolean = () => true): Promise<Of<T>> => {
      const end = Date.now() + 4000
      for (;;) {
        const at = inbox.findIndex((m) => m.t === kind && match(m as Of<T>))
        if (at >= 0) return inbox.splice(at, 1)[0] as Of<T>
        if (Date.now() > end) throw new Error(`${sid}: no « ${kind} », got ${JSON.stringify(inbox)}`)
        await new Promise<void>((r) => { wake = r; setTimeout(r, 20) })
      }
    }
    const closed = async () => {
      const end = Date.now() + 4000
      while (!closeCode && Date.now() < end) await new Promise<void>((r) => { wake = r; setTimeout(r, 20) })
      return closeCode
    }
    return { next, send: (m: HomeClient) => ws.send(JSON.stringify(m)), closed, close: () => ws.close() }
  }

  const d1 = await openHomeDev(SID1, { kind: 'desktop', os: 'Linux', version: '275' })
  const w1 = await d1.next('welcome')
  expect(w1.deviceId).toBe(SID1)
  expect(w1.devices?.length).toBe(1)

  const d2 = await openHomeDev(SID2, { kind: 'ios', os: 'iOS', version: '275' })
  await d2.next('welcome')
  const d3 = await openHomeDev(SID3, { kind: 'web', os: 'macOS', version: '275' })
  await d3.next('welcome')

  // Device 1 sees all 3 live devices with current marked on SID1
  const all3 = await d1.next('devices', (m) => m.devices.length === 3)
  expect(all3.devices.find((d) => d.id === SID1)?.current).toBe(true)
  expect(all3.devices.find((d) => d.id === SID2)?.kind).toBe('ios')

  // Device 2 also opens a socket on hub.places.test with SID2
  const d2Hub = await placeSocket(server.port, HUB, 'ada-id', 'Ada', SID2)

  // Device 1 kicks Device 2: both home AND hub sockets of SID2 close immediately with code 4002
  d1.send({ t: 'kick_device', id: SID2 })
  await d2.next('revoked')
  expect(await d2.closed()).toBe(4002)
  expect(await d2Hub.closed()).toBe(4002)
  const afterKick = await d1.next('devices', (m) => m.devices.length === 2 && !m.devices.some((d) => d.id === SID2))
  expect(afterKick.devices.map((d) => d.id).sort()).toEqual([SID1, SID3])

  // Device 1 kicks all other devices: SID3 closes immediately, SID1 remains online
  d1.send({ t: 'kick_other_devices' })
  await d3.next('revoked')
  expect(await d3.closed()).toBe(4002)
  const alone = await d1.next('devices', (m) => m.devices.length === 1)
  expect(alone.devices[0]?.id).toBe(SID1)

  d1.close()
  await server.stop()
}, 20_000)

test('account-synced room favorites and per-room notification modes persist and live-sync across devices', async () => {
  const server = hosting()
  const ada1 = await device(server.port, 'ada-id', 'Ada')
  const w1 = await ada1.next('welcome')
  expect(w1.roomPrefs).toEqual([])
  const ada2 = await device(server.port, 'ada-id', 'Ada')
  await ada2.next('welcome')

  ada1.send({ t: 'roompref', room: 'room-1', pinned: true, notify: 'mentions' })
  expect(await ada2.next('roompref')).toEqual({ t: 'roompref', pref: { room: 'room-1', pinned: true, notify: 'mentions', followed: true } })

  // Reconnecting device gets persisted roomPrefs on welcome
  ada2.close()
  const ada3 = await device(server.port, 'ada-id', 'Ada')
  const w3 = await ada3.next('welcome')
  expect(w3.roomPrefs).toEqual([{ room: 'room-1', pinned: true, notify: 'mentions', followed: true }])

  // Resetting back to the room's default drops the row cleanly (no unbounded growth)
  ada1.send({ t: 'roompref', room: 'room-1', pinned: false, followed: false, notify: 'all' })
  expect(await ada3.next('roompref')).toEqual({ t: 'roompref', pref: { room: 'room-1', pinned: false, notify: 'all' } })
  ada3.close()
  const ada4 = await device(server.port, 'ada-id', 'Ada')
  expect((await ada4.next('welcome')).roomPrefs).toEqual([])

  ada1.close(); ada4.close()
  await server.stop()
})

test('a friend in a room one is banned from is said to be on the place, not in that room, from the ban until it is lifted', async () => {
  const HUB = 'hub.places.test'
  const server = start({ port: 0, data: folder(), quiet: true, places: 'places.test', main: 'hub', accountKey, accountNamed })
  const [ada, mat] = await friends(server.port)
  const adaHub = await placeSocket(server.port, HUB, 'ada-id', 'Ada')
  const matHub = await placeSocket(server.port, HUB, 'mat-id', 'Mat')
  adaHub.send({ t: 'channel', op: 'create', name: 'Squad', kind: 'voice', ephemeral: false })
  type Listed = { id: string; name: string; kind: string }[]
  const squad = ((await matHub.next('channels', (m) => (m.channels as Listed).some((c) => c.name === 'Squad'))).channels as Listed).find((c) => c.name === 'Squad')!.id
  ada.send({ t: 'where', base: `http://${HUB}`, room: squad })
  expect((await mat.next('person', (m) => m.person.id === 'ada-id' && !!m.person.where?.roomId)).person.where?.roomId).toBe(squad)
  adaHub.send({ t: 'room', op: 'ban', channel: squad, member: matHub.welcome.me })
  const banned = await mat.next('person', (m) => m.person.id === 'ada-id' && !m.person.where?.roomId)
  expect(banned.person.where?.room).toBeUndefined()
  expect(banned.person.where?.server).toBeTruthy()
  adaHub.send({ t: 'room', op: 'unban', channel: squad, member: matHub.welcome.me })
  expect((await mat.next('person', (m) => m.person.id === 'ada-id' && !!m.person.where?.roomId)).person.where?.roomId).toBe(squad)
  await server.stop()
})

test('default profile can set a custom displayName without changing @handle, and resetting clears displayName', async () => {
  const server = hosting()
  const [ada, mat] = await friends(server.port)

  // Support Rooftop remains reserved even on the default profile.
  ada.send({ t: 'profile_save', profile: { id: 'default', name: SUPPORT_BOT_NAME } })
  expect((await ada.next('error')).code).toBe('bad')

  // Setting a custom display name on the default profile broadcasts displayName to friends while keeping name (@handle) unchanged.
  ada.send({ t: 'profile_save', profile: { id: 'default', name: 'NewPseudo' } })
  const savedProfiles = await ada.next('profiles')
  expect(savedProfiles.profiles.find((p) => p.id === 'default')?.name).toBe('NewPseudo')
  const updated = await mat.next('person', (m) => m.as === 'friend' && m.person.id === 'ada-id')
  expect(updated.person.name).toBe('Ada')
  expect(updated.person.displayName).toBe('NewPseudo')

  // A friend reconnecting sees the custom displayName in welcome while @handle stays unchanged.
  const matBack = await device(server.port, 'mat-id', 'Mat')
  const welcomeWithDisplay = await matBack.next('welcome')
  const adaInWelcome = welcomeWithDisplay.friends.find((f) => f.id === 'ada-id')
  expect(adaInWelcome?.name).toBe('Ada')
  expect(adaInWelcome?.displayName).toBe('NewPseudo')
  matBack.close()

  // Resetting the default profile name back to the original handle clears displayName to undefined.
  ada.send({ t: 'profile_save', profile: { id: 'default', name: 'Ada' } })
  const resetProfiles = await ada.next('profiles')
  expect(resetProfiles.profiles.find((p) => p.id === 'default')?.name).toBe('Ada')
  const cleared = await mat.next('person', (m) => m.as === 'friend' && m.person.id === 'ada-id')
  expect(cleared.person.name).toBe('Ada')
  expect(cleared.person.displayName).toBeUndefined()

  const matBackAfterReset = await device(server.port, 'mat-id', 'Mat')
  const welcomeAfterReset = await matBackAfterReset.next('welcome')
  const adaAfterReset = welcomeAfterReset.friends.find((f) => f.id === 'ada-id')
  expect(adaAfterReset?.name).toBe('Ada')
  expect(adaAfterReset?.displayName).toBeUndefined()
  matBackAfterReset.close()

  ada.close()
  mat.close()
  await server.stop()
})

test('renaming @handle on reconnect updates uncustomized default profile without sticking displayName, and preserves custom displayName', async () => {
  const server = hosting()
  const [ada, mat] = await friends(server.port)

  // Ada never customized her default profile: reconnecting with a new @handle updates default profile name and leaves displayName undefined.
  ada.close()
  await nap()
  const adaRenamed = await device(server.port, 'ada-id', 'AdaNew')
  const welcomeRenamed = await adaRenamed.next('welcome')
  expect(welcomeRenamed.profiles?.find((p) => p.id === 'default')?.name).toBe('AdaNew')
  const seenRenamed = await mat.next('person', (m) => m.as === 'friend' && m.person.id === 'ada-id' && m.person.name === 'AdaNew')
  expect(seenRenamed.person.name).toBe('AdaNew')
  expect(seenRenamed.person.displayName).toBeUndefined()

  const matCheck1 = await device(server.port, 'mat-id', 'Mat')
  const adaInCheck1 = (await matCheck1.next('welcome')).friends.find((f) => f.id === 'ada-id')
  expect(adaInCheck1?.name).toBe('AdaNew')
  expect(adaInCheck1?.displayName).toBeUndefined()
  matCheck1.close()

  // Now Ada sets a custom displayName: reconnecting with another @handle preserves her custom displayName.
  adaRenamed.send({ t: 'profile_save', profile: { id: 'default', name: 'StarAda' } })
  await adaRenamed.next('profiles')
  const seenCustom = await mat.next('person', (m) => m.as === 'friend' && m.person.id === 'ada-id' && m.person.displayName === 'StarAda')
  expect(seenCustom.person.name).toBe('AdaNew')
  expect(seenCustom.person.displayName).toBe('StarAda')

  adaRenamed.close()
  await nap()
  const adaRenamedAgain = await device(server.port, 'ada-id', 'AdaTwo')
  const welcomeCustom = await adaRenamedAgain.next('welcome')
  expect(welcomeCustom.profiles?.find((p) => p.id === 'default')?.name).toBe('StarAda')
  const seenCustomAfterHandle = await mat.next('person', (m) => m.as === 'friend' && m.person.id === 'ada-id' && m.person.name === 'AdaTwo')
  expect(seenCustomAfterHandle.person.name).toBe('AdaTwo')
  expect(seenCustomAfterHandle.person.displayName).toBe('StarAda')

  const matCheck2 = await device(server.port, 'mat-id', 'Mat')
  const adaInCheck2 = (await matCheck2.next('welcome')).friends.find((f) => f.id === 'ada-id')
  expect(adaInCheck2?.name).toBe('AdaTwo')
  expect(adaInCheck2?.displayName).toBe('StarAda')
  matCheck2.close()

  adaRenamedAgain.close()
  mat.close()
  await server.stop()
})

test('one-shot migration reconciles pre-1228 stale default profile names without clobbering post-1228 custom displayNames', async () => {
  const data = folder()
  const server1 = hosting(data)
  const ada1 = await device(server1.port, 'ada-id', 'NewHandle')
  await ada1.next('welcome')
  const mat1 = await device(server1.port, 'mat-id', 'Mat')
  await mat1.next('welcome')
  ada1.send({ t: 'add', name: 'mat' })
  await mat1.next('person', (m) => m.as === 'ask')
  mat1.send({ t: 'accept', id: 'ada-id' })
  await ada1.next('person', (m) => m.as === 'friend')
  await mat1.next('person', (m) => m.as === 'friend')
  ada1.close()
  mat1.close()
  await server1.stop()

  // Simulate a pre-1228 database: people.name updated to 'NewHandle', people.display_name is NULL,
  // profiles(id='default').name stuck at 'OldStaleHandle', and schema user_version unset (0).
  const { Database } = await import('bun:sqlite')
  const homeDb = new Database(join(data, 'home', 'home.db'))
  homeDb.query("UPDATE people SET name = 'NewHandle', name_key = 'newhandle', display_name = NULL WHERE account = 'ada-id'").run()
  homeDb.query("UPDATE profiles SET name = 'OldStaleHandle' WHERE account = 'ada-id' AND id = 'default'").run()
  homeDb.exec('PRAGMA user_version = 0')
  homeDb.close()

  // First boot after upgrade: one-shot migration reconciles default profile name to 'NewHandle'.
  const server2 = hosting(data)
  const ada2 = await device(server2.port, 'ada-id', 'NewHandle')
  const welcomeAda2 = await ada2.next('welcome')
  expect(welcomeAda2.profiles?.find((p) => p.id === 'default')?.name).toBe('NewHandle')

  const mat2 = await device(server2.port, 'mat-id', 'Mat')
  const welcomeMat2 = await mat2.next('welcome')
  const adaInMat2 = welcomeMat2.friends.find((f) => f.id === 'ada-id')
  expect(adaInMat2?.name).toBe('NewHandle')
  expect(adaInMat2?.displayName).toBeUndefined()

  // Editing mood/color on default profile must NOT resurrect 'OldStaleHandle' as displayName.
  ada2.send({ t: 'profile_save', profile: { id: 'default', mood: 'Updated mood', color: '#3b82f6' } })
  const savedAfterEdit = await ada2.next('profiles')
  expect(savedAfterEdit.profiles.find((p) => p.id === 'default')).toMatchObject({
    name: 'NewHandle',
    mood: 'Updated mood',
    color: '#3B82F6',
  })
  const spreadAfterEdit = await mat2.next('person', (m) => m.as === 'friend' && m.person.id === 'ada-id' && m.person.mood === 'Updated mood')
  expect(spreadAfterEdit.person.name).toBe('NewHandle')
  expect(spreadAfterEdit.person.displayName).toBeUndefined()

  // Now set a post-1228 custom displayName on default profile.
  ada2.send({ t: 'profile_save', profile: { id: 'default', name: 'MyCustomPseudo' } })
  const savedCustom = await ada2.next('profiles')
  expect(savedCustom.profiles.find((p) => p.id === 'default')?.name).toBe('MyCustomPseudo')
  const spreadCustom = await mat2.next('person', (m) => m.as === 'friend' && m.person.id === 'ada-id' && m.person.displayName === 'MyCustomPseudo')
  expect(spreadCustom.person.name).toBe('NewHandle')
  expect(spreadCustom.person.displayName).toBe('MyCustomPseudo')

  ada2.close()
  mat2.close()
  await server2.stop()

  // Second restart: migration must NOT re-run, preserving 'MyCustomPseudo'.
  const server3 = hosting(data)
  const ada3 = await device(server3.port, 'ada-id', 'NewHandle')
  const welcomeAda3 = await ada3.next('welcome')
  expect(welcomeAda3.profiles?.find((p) => p.id === 'default')?.name).toBe('MyCustomPseudo')

  const mat3 = await device(server3.port, 'mat-id', 'Mat')
  const welcomeMat3 = await mat3.next('welcome')
  const adaInMat3 = welcomeMat3.friends.find((f) => f.id === 'ada-id')
  expect(adaInMat3?.name).toBe('NewHandle')
  expect(adaInMat3?.displayName).toBe('MyCustomPseudo')

  ada3.close()
  mat3.close()
  await server3.stop()
})

test('synced room following, hiding, visit tracking, and onboarding completion persist across devices', async () => {
  const server = hosting()
  const ada1 = await device(server.port, 'ada-id', 'Ada')
  const w1 = await ada1.next('welcome')
  expect(w1.roomPrefs).toEqual([])
  expect(w1.onboardedAt).toBeUndefined()
  const ada2 = await device(server.port, 'ada-id', 'Ada')
  await ada2.next('welcome')

  // Hiding a room sets hidden=true and clears followed/pinned
  ada1.send({ t: 'roompref', room: 'r-follow', pinned: true })
  expect((await ada2.next('roompref')).pref).toEqual({ room: 'r-follow', pinned: true, notify: 'all', followed: true })
  ada1.send({ t: 'roompref', room: 'r-follow', hidden: true })
  expect((await ada2.next('roompref')).pref).toEqual({ room: 'r-follow', pinned: false, notify: 'all', hidden: true })

  // Following a hidden room clears hidden=false
  ada1.send({ t: 'roompref', room: 'r-follow', followed: true })
  expect((await ada2.next('roompref')).pref).toEqual({ room: 'r-follow', pinned: false, notify: 'all', followed: true })

  // Visiting a room increments visits and records lastVisited while preserving followed/pinned/notify
  const beforeVisit = Date.now()
  ada1.send({ t: 'roompref', room: 'r-follow', visited: true })
  const v1 = (await ada2.next('roompref')).pref
  expect(v1.followed).toBe(true)
  expect(v1.pinned).toBe(false)
  expect(v1.visits).toBe(1)
  expect(v1.lastVisited).toBeGreaterThanOrEqual(beforeVisit)

  ada1.send({ t: 'roompref', room: 'r-follow', visited: true })
  const v2 = (await ada2.next('roompref')).pref
  expect(v2.visits).toBe(2)
  expect(v2.lastVisited).toBeGreaterThanOrEqual(v1.lastVisited!)

  // Pinning a hidden room sets pinned=true, followed=true, hidden=false
  ada1.send({ t: 'roompref', room: 'r-pin', hidden: true })
  expect((await ada2.next('roompref')).pref).toEqual({ room: 'r-pin', pinned: false, notify: 'all', hidden: true })
  ada1.send({ t: 'roompref', room: 'r-pin', pinned: true })
  expect((await ada2.next('roompref')).pref).toEqual({ room: 'r-pin', pinned: true, notify: 'all', followed: true })

  // Completing onboarding persists onboardedAt and returns it in welcome
  const beforeOnboard = Date.now()
  ada1.send({ t: 'onboarded' })
  await nap(40)
  ada2.close()
  const ada3 = await device(server.port, 'ada-id', 'Ada')
  const w3 = await ada3.next('welcome')
  expect(w3.onboardedAt).toBeGreaterThanOrEqual(beforeOnboard)
  expect(w3.roomPrefs).toContainEqual(v2)
  expect(w3.roomPrefs).toContainEqual({ room: 'r-pin', pinned: true, notify: 'all', followed: true })

  ada1.close(); ada3.close()
  await server.stop()
})

test('verified Rooftop team badge propagates to friends and groups live, and official impersonation names are blocked', async () => {
  const server = hosting()
  server.admin!.setRole('system', 'ada-id', 'owner')
  const [ada, mat] = await friends(server.port)
  const leo = await device(server.port, 'leo-id', 'Leo')
  await leo.next('welcome')
  ada.send({ t: 'add', name: 'Leo' })
  await ada.next('person', (m) => m.as === 'asked' && m.person.id === 'leo-id')
  const askForLeo = await leo.next('person', (m) => m.as === 'ask' && m.person.id === 'ada-id')
  expect(askForLeo.person.rooftopTeam).toBe(true)
  leo.send({ t: 'accept', id: 'ada-id' })
  await leo.next('person', (m) => m.as === 'friend' && m.person.id === 'ada-id' && m.person.rooftopTeam === true)
  await ada.next('person', (m) => m.as === 'friend' && m.person.id === 'leo-id')

  // Friend list shows rooftopTeam: true for Ada (owner) and undefined for regular users.
  const matBack = await device(server.port, 'mat-id', 'Mat')
  const matWelcome = await matBack.next('welcome')
  expect(matWelcome.friends.find((f) => f.id === 'ada-id')?.rooftopTeam).toBe(true)
  matBack.close()

  // Group member list also carries rooftopTeam: true for team members.
  ada.send({ t: 'group', with: 'mat-id', add: ['leo-id'] })
  const grpMsg = await mat.next('group')
  expect(grpMsg.group.people.find((p) => p.id === 'ada-id')?.rooftopTeam).toBe(true)
  expect(grpMsg.group.people.find((p) => p.id === 'mat-id')?.rooftopTeam).toBeUndefined()

  // Promoting Mat to team updates Mat's badge live for friends, pending friend requests, and groups; demoting clears it live.
  const nora = await device(server.port, 'nora-id', 'Nora')
  await nora.next('welcome')
  expect(server.admin!.setRole('ada-id', 'mat-id', 'team')).toBe('ok')
  const matPromoted = await ada.next('person', (m) => m.as === 'friend' && m.person.id === 'mat-id' && m.person.rooftopTeam === true)
  expect(matPromoted.person.rooftopTeam).toBe(true)
  const grpPromoted = await ada.next('group', (m) => m.group.id === grpMsg.group.id && m.group.people.some((p) => p.id === 'mat-id' && p.rooftopTeam === true))
  expect(grpPromoted.group.people.find((p) => p.id === 'mat-id')?.rooftopTeam).toBe(true)

  // Mat sends a pending friend request to Nora while staff -> Nora sees rooftopTeam: true; demoting Mat clears it live on the pending request!
  mat.send({ t: 'add', name: 'Nora' })
  const pendingAsk = await nora.next('person', (m) => m.as === 'ask' && m.person.id === 'mat-id')
  expect(pendingAsk.person.rooftopTeam).toBe(true)

  expect(server.admin!.setRole('ada-id', 'mat-id', 'user')).toBe('ok')
  const matDemoted = await ada.next('person', (m) => m.as === 'friend' && m.person.id === 'mat-id' && m.person.rooftopTeam === undefined)
  expect(matDemoted.person.rooftopTeam).toBeUndefined()
  const askDemoted = await nora.next('person', (m) => m.as === 'ask' && m.person.id === 'mat-id' && m.person.rooftopTeam === undefined)
  expect(askDemoted.person.rooftopTeam).toBeUndefined()

  // Existing accounts holding a newly-reserved name (other than exact Support Rooftop) are NOT locked out on reconnect
  // and can update mood without changing name, while changing display name to a reserved official name is rejected.
  const legacy = await device(server.port, 'legacy-id', 'RooftopDev')
  await legacy.next('welcome')
  legacy.send({ t: 'profile_save', profile: { id: 'default', name: 'RooftopDev', mood: 'kept legacy handle' } })
  const legacySaved = await legacy.next('profiles')
  expect(legacySaved.profiles[0]?.mood).toBe('kept legacy handle')
  legacy.close()

  for (const fake of ['Rooftop Support', 'Supp0rt R0oftop', 'Équipe Rooftop', 'Rooftop Official', 'Rooftop_Team']) {
    mat.send({ t: 'profile_save', profile: { id: 'default', name: fake } })
    expect((await mat.next('error')).code).toBe('bad')
  }

  ada.close()
  mat.close()
  leo.close()
  nora.close()
  await server.stop()
})

test('profile banner belongs to the uploader, follows the account and clears without changing its accent', async () => {
  const server = start({ port: 0, data: folder(), quiet: true, places: 'places.test', main: 'hub', accountKey, accountNamed })
  const ada = await device(server.port, 'ada-id', 'Ada')
  const mat = await device(server.port, 'mat-id', 'Mat')
  const upload = async (token: string, body = PNG_A) => {
    const response = await fetch(`http://localhost:${server.port}/api/home/files?w=1&h=1`, {
      method: 'POST', headers: { host: FRONT, authorization: `Bearer ${token}` }, body,
    })
    expect(response.status).toBe(200)
    return (await response.json() as { id: string }).id
  }
  try {
    const first = await ada.next('welcome')
    const second = await mat.next('welcome')
    ada.send({ t: 'add', name: 'Mat' })
    await mat.next('person', (m) => m.as === 'ask')
    mat.send({ t: 'accept', id: 'ada-id' })
    await ada.next('person', (m) => m.as === 'friend')
    await mat.next('person', (m) => m.as === 'friend')
    const id = await upload(first.upload)
    for (const profileBanner of [id, 'preset:1', 'https://example.org/image', '0'.repeat(32)]) {
      mat.send({ t: 'profile_save', profile: { profileBanner } })
      expect((await mat.next('error')).code).toBe('bad')
    }
    ada.send({ t: 'profile_save', profile: { profileBanner: id } })
    expect((await ada.next('profiles')).profiles[0]?.profileBanner).toBe(id)
    expect((await mat.next('person', m => m.person.profileBanner === id)).person.id).toBe('ada-id')
    ada.send({ t: 'profile_save', profile: { color: '#334455' } })
    expect((await ada.next('profiles')).profiles[0]?.profileBanner).toBe(id)
    const again = await device(server.port, 'ada-id', 'Ada')
    expect((await again.next('welcome')).profiles?.[0]?.profileBanner).toBe(id)
    again.close()
    ada.send({ t: 'profile_save', profile: { profileBanner: null } })
    const cleared = (await ada.next('profiles')).profiles[0]
    expect(cleared?.profileBanner).toBeUndefined()
    expect(cleared?.color).toBe('#334455')
    expect(await upload(second.upload)).toBe(id)
    const other = await upload(first.upload, PNG_B)
    expect(other).not.toBe(id)
    expect(await upload(second.upload, PNG_B)).toBe(other)
    mat.send({ t: 'profile_save', profile: { profileBanner: id } })
    expect((await mat.next('profiles')).profiles[0]?.profileBanner).toBe(id)
  } finally {
    ada.close()
    mat.close()
    await server.stop()
  }
})

test('non-friends on a regional host see a banner through Home only after sharing a server', async () => {
  const secret = 'regional-profile-test-secret-123456'
  const regional = hosting(folder(), { places: 'ap.places.test', placeHostSecret: secret, accountService: false })
  const central = hosting(folder(), {
    accountService: false,
    placePrimaryRegion: { id: 'eu-west', label: 'Europe' },
    placeHosts: [{ id: 'ap-tokyo', label: 'Tokyo', domain: 'ap.places.test', apiUrl: `http://127.0.0.1:${regional.port}`, secret }],
  })
  const ada = await device(central.port, 'ada-id', 'Ada')
  const mat = await device(central.port, 'mat-id', 'Mat')
  try {
    const { upload } = await ada.next('welcome')
    await mat.next('welcome')
    const root = `http://localhost:${central.port}`
    const photo = await fetch(root + '/api/home/files?w=1&h=1', {
      method: 'POST', headers: { host: FRONT, authorization: `Bearer ${upload}` }, body: PNG_A,
    })
    expect(photo.status).toBe(200)
    const { id } = await photo.json() as { id: string }
    ada.send({ t: 'profile_save', profile: { profileBanner: id } })
    expect((await ada.next('profiles')).profiles[0]?.profileBanner).toBe(id)
    const lookup = async () => {
      mat.send({ t: 'mutuals', person: 'name:Ada' })
      return (await mat.next('mutuals')).profileBanner
    }
    expect(await lookup()).toBeUndefined()
    const created = await fetch(root + '/api/places', {
      method: 'POST',
      headers: { host: FRONT, authorization: `Bearer ${await pass('ada-id', 'Ada')}`, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Tokyo Raid', access: 'public', region: 'ap-tokyo' }),
    })
    expect(created.status).toBe(200)
    expect(await created.json()).toMatchObject({ region: 'ap-tokyo' })
    for (const client of [ada, mat]) {
      client.send({ t: 'space_join', slug: 'tokyo-raid.ap' })
      await client.next('spaces', m => m.list.some(s => s.slug === 'tokyo-raid.ap'))
    }
    expect(await lookup()).toBe(id)
    mat.send({ t: 'space_drop', slug: 'tokyo-raid.ap' })
    expect(await lookup()).toBeUndefined()
  } finally {
    ada.close()
    mat.close()
    await central.stop()
    await regional.stop()
  }
})
