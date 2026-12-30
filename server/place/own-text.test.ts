// Voice and text channels are strictly separated: zero paired text_id, safe DB migration without leaking private chats,
// voice-only wizz, and clean owner server deletion.
import { Database } from 'bun:sqlite'
import { expect, test } from 'bun:test'
import { join } from 'node:path'
import { PERM } from '../../shared/roles'
import { start } from '../host/start'
import { folder, pass, passKey, person } from '../tests/testkit'
import { openStore } from './store'

/** A server as it is made (« general » and « Lounge »), with Lea who runs it and Ben. */
async function place() {
  const server = start({ port: 0, data: folder(), quiet: true, media: false, accountKey: passKey })
  server.store.setSetting('admin_key', 'k')
  const lea = await person(server.port, 'x', { account: await pass('a-1', 'Lea'), admin: 'k' })
  const leaWelcome = await lea.next('welcome')
  const ben = await person(server.port, 'x', { account: await pass('a-2', 'Ben') })
  const benWelcome = await ben.next('welcome')
  const general = leaWelcome.channels.find((one) => one.kind === 'text')!
  const lounge = leaWelcome.channels.find((one) => one.kind === 'voice')!
  return { server, lea, ben, benId: benWelcome.me, general, lounge }
}

test('a ban with wipe in a voice room wipes nothing in any text channel', async () => {
  const { server, lea, ben, benId, general, lounge } = await place()
  ben.send({ t: 'say', channel: general.id, text: 'still here' })
  await lea.next('message', (m) => m.message.text === 'still here')
  lea.send({ t: 'room', op: 'ban', channel: lounge.id, member: benId, purge: true })
  await lea.next('modlog', (m) => m.entries[0]?.action === 'ban')
  lea.send({ t: 'history', channel: general.id })
  expect((await lea.next('history')).messages.filter((one) => !one.event).map((one) => one.text)).toEqual(['still here'])
  await server.stop()
})

test('a text message is never pinned through a voice room, nor read from a voice room\'s pins', async () => {
  const { server, lea, ben, general, lounge } = await place()
  server.store.setAccess(general.id, 'key')
  lea.send({ t: 'say', channel: general.id, text: 'secret' })
  const said = await lea.next('message', (m) => m.message.text === 'secret')
  lea.send({ t: 'roomcfg', channel: lounge.id, pin: said.message.id })
  expect((await lea.next('error')).code).toBe('bad')
  // Even one pinned in legacy DB: whoever may not read its text does not read it from the room's pins.
  server.store.addPin(lounge.id, said.message.id)
  ben.send({ t: 'pins', channel: lounge.id })
  expect((await ben.next('pins')).messages.map((one) => one.text)).toEqual([])
  await server.stop()
})

test('what is written in a text channel never lights a voice room in /api/who', async () => {
  const { server, lea, ben, general, lounge } = await place()
  ben.send({ t: 'say', channel: general.id, text: 'hello' })
  await lea.next('message', (m) => m.message.text === 'hello')
  const who = await (await fetch(`http://localhost:${server.port}/api/who`, { method: 'POST', body: await pass('a-1', 'Lea') })).json() as { rooms: { id: string; written?: number }[] }
  expect(who.rooms.find((one) => one.id === lounge.id)?.written).toBeUndefined()
  await server.stop()
})

test('9. a message reported in a text alone goes to that text\'s leads, not up to the whole place', async () => {
  const { server, lea, ben, general } = await place()
  ben.send({ t: 'say', channel: general.id, text: 'pub pub pub' })
  const said = await lea.next('message', (m) => m.message.text === 'pub pub pub')
  lea.send({ t: 'report', why: 'spam', message: said.message.id })
  await lea.next('reported')
  expect(server.store.roomReports(general.id).map((one) => one.why)).toEqual(['spam'])
  expect(server.store.roomReports('')).toEqual([])
  await server.stop()
})

/** A legacy server populated with pre-separation voice<->text pairs, ghosts, private rooms, and categorized channels. */
function legacyPairedServer(prepare: (store: ReturnType<typeof openStore>, ids: { general: string; lounge: string }) => void = () => {}): string {
  const dir = folder()
  const store = openStore(dir, { hub: true })
  const general = store.channels().find((one) => one.kind === 'text')!.id
  const lounge = store.channels().find((one) => one.kind === 'voice')!.id
  store.setSetting('admin_key', 'k')
  prepare(store, { general, lounge })
  store.close()
  return dir
}

test('voice_text_separated_v1 clears text_id, removes empty uncategorized ghosts, preserves categorized TEXT channels, and copies private access so zero private messages leak', async () => {
  let textCatId = ''
  let catEmptyTextId = ''
  let ghostEmptyTextId = ''
  let privateVoiceId = ''
  let privateDetachedTextId = ''
  let privatePinMsgId = 0
  let hookId = ''

  const dir = legacyPairedServer((store, { general, lounge }) => {
    store.admit('owner-1', 'Owner')
    store.admit('keyholder-1', 'KeyHolder')
    store.admit('outsider-1', 'Outsider')
    store.admit('banned-1', 'BannedUser')

    // 1. Categorized empty text channel (e.g. TEXT category on Rooftop) paired to a voice room -> MUST be kept!
    textCatId = store.createCategory('TEXT').id
    const catVoice = store.createChannel('GeneralVoice', 'voice')
    const catText = store.createChannel('annonces', 'text', undefined, { categoryId: textCatId })
    catEmptyTextId = catText.id
    store.setTextId(catVoice.id, catText.id)

    // 2. Empty uncategorized webhook-less ghost text paired to Lounge -> MUST be deleted!
    const ghostText = store.createChannel('Lounge', 'text')
    ghostEmptyTextId = ghostText.id
    store.setTextId(lounge, ghostText.id)

    // 3. Private key-gated voice room (`Gamers`) paired to a non-empty uncategorized text channel (`access='all'` in legacy DB)
    //    -> MUST keep the text channel AND copy `access='key'`, invite_code, room_keys, room_bans, room_mods, overrides, and pins!
    const privVoice = store.createChannel('Gamers', 'voice', 'owner-1', { access: 'key', readonly: true, noInvite: true })
    privateVoiceId = privVoice.id
    const privText = store.createChannel('Gamers', 'text')
    privateDetachedTextId = privText.id
    store.setTextId(privVoice.id, privText.id)
    store.grantRoomKey(privVoice.id, 'keyholder-1')
    store.setRoomBanned(privVoice.id, 'banned-1', true, 'owner-1')
    store.setRoomMod(privVoice.id, 'keyholder-1', true)
    store.setChannelOverride(privVoice.id, 'role', 'member', 0, PERM.ATTACH_FILES)
    const msg = store.write(privText.id, 'owner-1', 'secret guild strat')
    privatePinMsgId = msg.id
    store.addPin(privVoice.id, msg.id)

    // 4. Legacy webhook referencing voice room -> kept on its text channel with room detached.
    hookId = store.createWebhook({ id: 'w1', channel: general, room: lounge, name: 'CI', color: '#00ff00', tokenHash: 'x', tokenHint: 'abcd', createdBy: 'owner-1' }).id
  })

  // Run startup twice to verify idempotency.
  for (let run = 0; run < 2; run += 1) {
    const server = start({ legacyRoomKeys: true, port: 0, data: dir, quiet: true, media: false, accountKey: passKey })
    const all = server.store.channels()

    // Every voice channel has textId cleared.
    for (const v of all.filter((c) => c.kind === 'voice')) {
      expect(v.textId).toBeUndefined()
      expect(server.store.textIdOf(v.id)).toBeNull()
      expect(v.pins ?? []).toEqual([])
    }

    // Empty uncategorized ghost was deleted; categorized empty channel was preserved!
    expect(server.store.channel(ghostEmptyTextId)).toBeNull()
    expect(server.store.channel(catEmptyTextId)?.categoryId).toBe(textCatId)

    // Private detached text channel inherited private access, keys, bans, mods, readonly, owner, overrides, and pins!
    const keptPriv = server.store.channel(privateDetachedTextId)!
    expect(keptPriv).toBeTruthy()
    expect(keptPriv.access).toBe('key')
    expect(keptPriv.closed).toBe(true)
    expect(keptPriv.readonly).toBe(true)
    expect(keptPriv.noInvite).toBe(true)
    expect(keptPriv.owner).toBe('owner-1')
    expect(keptPriv.keys).toContain('keyholder-1')
    expect(keptPriv.bans).toContain('banned-1')
    expect(keptPriv.mods).toContain('keyholder-1')
    expect(keptPriv.pins).toContain(privatePinMsgId)
    expect(server.store.channelOverrides(privateDetachedTextId).some((o) => o.targetId === 'member' && (o.deny & PERM.ATTACH_FILES) !== 0)).toBe(true)
    expect(server.store.channel(privateVoiceId)?.pins ?? []).toEqual([])

    // Webhook stays attached to its text channel with room detached in SQLite.
    const hook = server.store.webhook(hookId)!
    expect(hook.channel).toBeTruthy()
    const checkDb = new Database(join(dir, 'rooftop.db'), { readonly: true })
    const hookRow = checkDb.query('SELECT room FROM webhooks WHERE id = ?').get(hookId) as { room: string | null }
    checkDb.close()
    expect(hookRow.room).toBeNull()

    // Verify end-to-end over WebSocket that an outsider CANNOT see or read the detached private text channel!
    const outsider = await person(server.port, 'x', { account: await pass('a-out', 'Outsider') })
    const outWelcome = await outsider.next('welcome')
    expect(outWelcome.channels.some((c) => c.id === privateDetachedTextId)).toBe(false)
    outsider.send({ t: 'history', channel: privateDetachedTextId })
    expect(await outsider.refused()).toBe('private_room')
    outsider.socket.close()

    await server.stop()
  }
})

test('same-name voice and text channels coexist independently: create, rename, and delete never affect each other', async () => {
  const { server, lea } = await place()
  lea.send({ t: 'channel', op: 'create', name: 'Raid', kind: 'voice', ephemeral: false })
  const withVoice = await lea.next('channels', (m) => m.channels.some((c) => c.kind === 'voice' && c.name === 'Raid'))
  const raidVoice = withVoice.channels.find((c) => c.kind === 'voice' && c.name === 'Raid')!
  expect(raidVoice.textId).toBeUndefined()
  // Creating a voice channel never auto-creates a text channel.
  expect(withVoice.channels.some((c) => c.kind === 'text' && c.name === 'Raid')).toBe(false)

  // Creating a text channel with the same name as an existing voice channel succeeds cleanly.
  lea.send({ t: 'channel', op: 'create', name: 'Raid', kind: 'text' })
  const withBoth = await lea.next('channels', (m) => m.channels.some((c) => c.kind === 'text' && c.name === 'Raid'))
  const raidText = withBoth.channels.find((c) => c.kind === 'text' && c.name === 'Raid')!
  expect(raidText.id).not.toBe(raidVoice.id)

  // Renaming the voice room leaves the text channel's name untouched.
  lea.send({ t: 'channel', op: 'rename', id: raidVoice.id, name: 'Raid Vocal' })
  const afterRename = await lea.next('channels', (m) => m.channels.find((c) => c.id === raidVoice.id)?.name === 'Raid Vocal')
  expect(afterRename.channels.find((c) => c.id === raidText.id)?.name).toBe('Raid')

  // Deleting the voice room leaves the text channel intact.
  lea.send({ t: 'channel', op: 'delete', id: raidVoice.id })
  const afterDelete = await lea.next('channels', (m) => !m.channels.some((c) => c.id === raidVoice.id))
  expect(afterDelete.channels.some((c) => c.id === raidText.id)).toBe(true)
  await server.stop()
})

test('an ephemeral voice room expiring never deletes any text channel of the same name', async () => {
  const server = start({ port: 0, data: folder(), quiet: true, media: false, accountKey: passKey, ephemeralMs: 60 })
  server.store.setSetting('admin_key', 'k')
  const lea = await person(server.port, 'x', { account: await pass('a-1', 'Lea'), admin: 'k' })
  await lea.next('welcome')
  lea.send({ t: 'channel', op: 'create', name: 'Soirée', kind: 'text' })
  const withText = await lea.next('channels', (m) => m.channels.some((c) => c.kind === 'text' && c.name === 'Soirée'))
  const textId = withText.channels.find((c) => c.kind === 'text' && c.name === 'Soirée')!.id
  lea.send({ t: 'channel', op: 'create', name: 'Soirée', kind: 'voice', ephemeral: true })
  const withVoice = await lea.next('channels', (m) => m.channels.some((c) => c.kind === 'voice' && c.name === 'Soirée'))
  const voiceId = withVoice.channels.find((c) => c.kind === 'voice' && c.name === 'Soirée')!.id
  await lea.next('channels', (m) => !m.channels.some((c) => c.id === voiceId))
  expect(server.store.channel(textId)?.kind).toBe('text')
  await server.stop()
})

test('a thousand voice rooms migrate quickly and stay cleanly separated', async () => {
  const dir = legacyPairedServer((store) => {
    for (let i = 0; i < 1000; i += 1) {
      const v = store.createChannel(`Salle ${i}`, 'voice')
      if (i % 2 === 0) {
        const t = store.createChannel(`Salle ${i}`, 'text')
        store.setTextId(v.id, t.id)
      }
    }
  })
  const t0 = performance.now()
  const server = start({ port: 0, data: dir, quiet: true, media: false, open: true })
  const migrated = performance.now() - t0
  const rooms = server.store.channels().filter((one) => one.kind === 'voice')
  expect(rooms.length).toBeGreaterThanOrEqual(1000)
  expect(rooms.every((one) => one.textId === undefined)).toBe(true)
  // All 500 empty uncategorized ghost texts were cleaned up, leaving the default text channel.
  expect(server.store.channels().filter((one) => one.kind === 'text').length).toBe(1)
  await server.stop()
  const t1 = performance.now()
  const again = start({ port: 0, data: dir, quiet: true, media: false, accountKey: passKey })
  const base = performance.now() - t1
  const lea = await person(again.port, 'x', { account: await pass('a-1', 'Lea'), admin: 'k' })
  const welcome = await lea.next('welcome')
  const t2 = performance.now()
  const catchup = await fetch(`http://localhost:${again.port}/api/home/catchup`, { headers: { authorization: `Bearer ${welcome.upload}` } })
  expect(catchup.ok).toBe(true)
  expect(catchup.headers.get('content-type')).toContain('application/json')
  const fed = performance.now() - t2
  await again.stop()
  expect(fed).toBeLessThan(2_000)
  expect(migrated).toBeLessThan(base + 5_000)
})

test('voice wizz shakes peers in call without writing to any text channel, even when SEND_MESSAGES is denied', async () => {
  const server = start({ port: 0, data: folder(), quiet: true, accountKey: passKey })
  server.store.setSetting('admin_key', 'k')
  const lea = await person(server.port, 'x', { account: await pass('a-1', 'Lea'), admin: 'k' })
  const leaWelcome = await lea.next('welcome')
  const ben = await person(server.port, 'x', { account: await pass('a-2', 'Ben') })
  const benWelcome = await ben.next('welcome')
  const general = leaWelcome.channels.find((one) => one.kind === 'text')!
  const lounge = leaWelcome.channels.find((one) => one.kind === 'voice')!
  // Deny SEND_MESSAGES on general text; wizz is a voice action and must still work.
  lea.send({ t: 'roomcfg', channel: general.id, readonly: true })
  await ben.next('channels', (m) => !!m.channels.find((c) => c.id === general.id)?.readonly)
  for (const who of [lea, ben]) {
    who.send({ t: 'voice', state: { channel: lounge.id, muted: true, deafened: false } })
    await who.next('media')
  }
  ben.send({ t: 'wizz', channel: lounge.id })
  const wizz = await lea.next('wizz')
  expect(wizz).toEqual({ t: 'wizz', channel: lounge.id, from: benWelcome.me })
  expect(await lea.none('message', (m) => m.message.wizz === true, 150)).toBe(true)
  lea.send({ t: 'history', channel: general.id })
  expect((await lea.next('history')).messages).toEqual([])
  await server.stop()
})

test('hosted spaces advertise removable:true and let only the owner delete the server cleanly (and stay gone across restart)', async () => {
  const dataDir = folder()
  const server = start({ port: 0, data: dataDir, quiet: true, media: false, places: 'places.test', main: 'hub', accountKey: passKey })
  let host = ''
  try {
    // Shared open hub is NEVER removable.
    const hubInfo = await (await fetch(`http://127.0.0.1:${server.port}/api/info`, { headers: { host: 'hub.places.test' } })).json() as { removable?: boolean }
    expect(hubInfo.removable).toBeUndefined()

    // Create a hosted private server as Lea.
    const createdRes = await fetch(`http://127.0.0.1:${server.port}/api/places`, {
      method: 'POST',
      headers: {
        host: 'new.places.test',
        'content-type': 'application/json',
        authorization: `Bearer ${await pass('a-lea', 'Lea', 'new.places.test')}`,
      },
      body: JSON.stringify({ name: 'CapponutsLab', access: 'private' }),
    })
    expect(createdRes.status).toBe(200)
    const { address } = (await createdRes.json()) as { address: string }
    host = new URL(address).host

    const lea = await person(server.port, 'x', { host, account: await pass('a-lea', 'Lea', host) })
    const leaW = await lea.next('welcome')
    expect(leaW.info.removable).toBe(true)

    const ben = await person(server.port, 'x', { host, account: await pass('a-ben', 'Ben', host), invite: leaW.invite })
    const benW = await ben.next('welcome')
    expect(benW.info.removable).toBe(true)

    // Non-owner cannot delete the server.
    ben.send({ t: 'server', remove: true })
    expect(await ben.refused()).toBe('forbidden')

    // Owner deletes the server -> connected peers receive refused: gone and HTTP info returns 410.
    lea.send({ t: 'server', remove: true })
    expect((await ben.next('refused')).reason).toBe('gone')
    expect((await lea.next('refused')).reason).toBe('gone')
    const goneInfo = await fetch(`http://127.0.0.1:${server.port}/api/info`, { headers: { host } })
    expect(goneInfo.status).toBe(410)
  } finally {
    await server.stop()
  }

  // Restart on the same data folder: deleted server stays gone (410).
  const restarted = start({ port: 0, data: dataDir, quiet: true, media: false, places: 'places.test', main: 'hub', accountKey: passKey })
  try {
    const afterRestart = await fetch(`http://127.0.0.1:${restarted.port}/api/info`, { headers: { host } })
    expect(afterRestart.status).toBe(410)
  } finally {
    await restarted.stop()
  }
})

test('voice_text_separated_v1 hardens pre-text_ids backups, owner-safe pairing, legacy voice webhooks, shared text_id strictest-wins, deny-wins overrides, and explicit ephemeral paired texts', async () => {
  let preIdsText = ''
  let serverOwnedText = ''
  let sharedText = ''
  let ephemText = ''
  let legacyVoiceHookId = ''
  let hookTargetTextId = ''
  const dir = legacyPairedServer((store) => {
    store.admit('holder', 'Holder')
    store.admit('blocked', 'Blocked')

    // Pre-text_ids accented Unicode case-folding (`Équipe` vs `équipe`) + roles->key upgrade + deny-wins override.
    const legacyPrivVoice = store.createChannel('Équipe', 'voice', 'holder', { access: 'key', noInvite: true })
    const legacyPrivText = store.createChannel('équipe', 'text', 'holder', { access: 'roles' })
    preIdsText = legacyPrivText.id
    store.write(legacyPrivText.id, 'holder', 'classified op')
    store.grantRoomKey(legacyPrivVoice.id, 'holder')
    store.setChannelOverride(legacyPrivText.id, 'role', 'member', PERM.VIEW_CHANNEL, 0)
    store.setChannelOverride(legacyPrivVoice.id, 'role', 'member', 0, PERM.VIEW_CHANNEL)

    // Pre-text_ids member-owned ephemeral voice room sharing the name of an unowned server text channel with history
    // -> on shared open hub, MUST NOT delete or take over the unowned server text channel!
    store.createChannel('Annonces', 'voice', 'holder', { ephemeral: true, access: 'key' })
    const srvText = store.createChannel('Annonces', 'text')
    serverOwnedText = srvText.id
    store.write(srvText.id, 'holder', 'server announcement')

    // Legacy webhook stored directly on a voice room ID -> migrated onto its paired empty text channel (preserving the text channel).
    const hookVoice = store.createChannel('Alerts', 'voice')
    const hookText = store.createChannel('Alerts', 'text')
    hookTargetTextId = hookText.id
    store.setTextId(hookVoice.id, hookText.id)
    legacyVoiceHookId = store.createWebhook({ id: 'hk-legacy-v', channel: hookVoice.id, name: 'CI Bot', color: '#4B82F6', tokenHash: 'hash1', tokenHint: '…1234', createdBy: 'holder' }).id

    // Two voice rooms (one open, one key-gated) referencing the SAME text_id -> key + deny win.
    const openV = store.createChannel('PublicV', 'voice')
    const privV = store.createChannel('PrivateV', 'voice', 'holder', { access: 'key' })
    const shared = store.createChannel('SharedT', 'text', undefined, { access: 'roles' })
    sharedText = shared.id
    store.write(shared.id, 'holder', 'shared private history')
    store.setTextId(openV.id, shared.id)
    store.setTextId(privV.id, shared.id)
    store.grantRoomKey(privV.id, 'holder')

    // Explicitly paired ephemeral voice room holding temporary messages -> deleted on migration.
    const ephV = store.createChannel('TempRoom', 'voice', 'holder', { ephemeral: true })
    const ephT = store.createChannel('TempRoom', 'text')
    ephemText = ephT.id
    store.write(ephT.id, 'holder', 'temporary chatter')
    store.setTextId(ephV.id, ephT.id)
  })
  // Simulate a backup from before `text_ids` ran.
  const raw = new Database(join(dir, 'rooftop.db'))
  raw.query("DELETE FROM settings WHERE key = 'text_ids'").run()
  raw.close()

  const server = start({ legacyRoomKeys: true, port: 0, data: dir, quiet: true, media: false, open: true })
  try {
    // Pre-text_ids private room text upgraded from roles -> key, inherited keys, no_invite, and deny-wins override.
    const tPre = server.store.channel(preIdsText)!
    expect(tPre.access).toBe('key')
    expect(tPre.noInvite).toBe(true)
    expect(server.store.roomKeys(preIdsText)).toContain('holder')
    const memberOv = server.store.channelOverrides(preIdsText).find((o) => o.targetKind === 'role' && o.targetId === 'member')
    expect((memberOv?.deny ?? 0) & PERM.VIEW_CHANNEL).toBe(PERM.VIEW_CHANNEL)
    expect((memberOv?.allow ?? 0) & PERM.VIEW_CHANNEL).toBe(0)

    // Member's ephemeral voice room never deleted or hijacked unowned server text channel of same name!
    const tSrv = server.store.channel(serverOwnedText)!
    expect(tSrv.owner).toBeUndefined()
    expect(tSrv.access).toBeUndefined()

    // Legacy webhook on voice ID was moved onto its paired text channel, and that text channel was kept!
    expect(server.store.channel(hookTargetTextId)?.kind).toBe('text')
    expect(server.store.webhook(legacyVoiceHookId)?.channel).toBe(hookTargetTextId)

    // Shared text_id (open + key voices) -> strictest access (`key`) wins!
    const tShared = server.store.channel(sharedText)!
    expect(tShared.access).toBe('key')
    expect(server.store.roomKeys(sharedText)).toContain('holder')

    // Explicitly paired ephemeral voice room's text was cleaned up instead of becoming permanent!
    expect(server.store.channel(ephemText)).toBeNull()
  } finally {
    await server.stop()
  }
})

test('a text alone has its own Moderation tab: its log and reports open for whoever runs it, never for the others', async () => {
  const { server, lea, ben, general } = await place()
  lea.send({ t: 'modlog', channel: general.id })
  expect((await lea.next('modlog')).channel).toBe(general.id)
  lea.send({ t: 'reports', channel: general.id })
  expect((await lea.next('reports')).channel).toBe(general.id)
  ben.send({ t: 'modlog', channel: general.id })
  expect((await ben.next('error')).code).toBe('forbidden')
  ben.send({ t: 'reports', channel: general.id })
  expect((await ben.next('error')).code).toBe('forbidden')
  await server.stop()
})
