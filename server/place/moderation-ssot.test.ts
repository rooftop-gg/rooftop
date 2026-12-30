// Single source of truth for moderation & permissions: server-emitted `PlaceCapabilities` and
// `ChannelCapabilities` must match actual server enforcement 1:1 across every role, channel kind,
// and server type (open hub vs private server), with live updates on every role/permission change.
import { describe, expect, setDefaultTimeout, test } from 'bun:test'
import { folder, pass, passKey, person, roomFor } from '../tests/testkit'
import { start } from '../host/start'
import type { Channel, PlaceCapabilities } from '../../shared/protocol'
import { accessWho, PERM as ROLE_PERM } from '../../shared/roles'

setDefaultTimeout(45_000)

type Connected = Awaited<ReturnType<typeof person>> & {
  id: string
  welcome: Extract<Awaited<ReturnType<Awaited<ReturnType<typeof person>>['next']>>, { t: 'welcome' }>
  caps: PlaceCapabilities
  channels: Channel[]
  sentCount: number
}

async function connectTo(
  server: ReturnType<typeof start>,
  host: string | undefined,
  name: string,
  extra: { account?: string; admin?: string } = {},
): Promise<Connected> {
  const raw = await person(server.port, extra.account ? 'x' : name, {
    ...(host ? { host } : {}),
    ...(extra.account ? { account: await pass(extra.account, name, host ?? 'localhost') } : {}),
    ...(extra.admin ? { admin: extra.admin } : {}),
  })
  const welcome = await raw.next('welcome')
  expect(welcome.caps).toBeDefined()
  for (const ch of welcome.channels) {
    expect(ch.caps).toBeDefined()
  }
  const conn: Connected = Object.assign(raw, {
    id: welcome.me,
    welcome,
    caps: welcome.caps!,
    channels: welcome.channels,
    sentCount: 0,
  })
  const prevOnMessage = raw.socket.onmessage
  raw.socket.onmessage = (event) => {
    const parsed = JSON.parse(String(event.data)) as { t: string; caps?: PlaceCapabilities; channels?: Channel[] }
    if (parsed.t === 'caps' && parsed.caps) conn.caps = parsed.caps
    if (parsed.t === 'channels' && parsed.channels) conn.channels = parsed.channels
    prevOnMessage?.call(raw.socket, event)
  }
  return conn
}

async function pacedSend(c: Connected, msg: Parameters<Connected['send']>[0]): Promise<void> {
  c.sentCount += 1
  if (c.sentCount > 6) await new Promise((r) => setTimeout(r, 110))
  c.send(msg)
}

/** Drain latest queued `caps` and `channels` snapshots for a client. */
function latestState(c: Connected): { caps: PlaceCapabilities; channels: Channel[] } {
  for (const msg of c.inbox) {
    if (msg.t === 'caps') c.caps = msg.caps
    if (msg.t === 'channels') c.channels = msg.channels
  }
  return { caps: c.caps, channels: c.channels }
}

describe('moderation & permissions single source of truth', () => {
  test('open hub: text #Lobby is editable/lockable/deletable while voice Lobby stays permanent', async () => {
    const server = start({ legacyRoomKeys: true, port: 0, data: folder(), quiet: true, accountKey: passKey, places: 'places.test', main: 'hub', reportCooldownMs: 0 })
    const host = 'hub.places.test'
    try {
      const owner = await connectTo(server, host, 'Owner', { account: 'a-owner' })
      const admin = await connectTo(server, host, 'Admin', { account: 'a-admin' })
      const mod = await connectTo(server, host, 'Mod', { account: 'a-mod' })
      const member = await connectTo(server, host, 'Member', { account: 'a-member' })

      // Promote Admin to system `admin` role and Mod to system `mod` role.
      owner.send({ t: 'role', op: 'assign', member: admin.id, roleIds: ['admin'] })
      const adminCaps = (await admin.next('caps', (m) => m.caps.manageServer === true)).caps
      expect(adminCaps.manageChannels).toBe(true)
      expect(adminCaps.manageRoles).toBe(true)
      expect(adminCaps.renameOthers).toBe(true)
      expect(adminCaps.setOthersMood).toBe(false)

      owner.send({ t: 'role', op: 'assign', member: mod.id, roleIds: ['mod'] })
      const modCaps = (await mod.next('caps', (m) => m.caps.manageChannels === true)).caps
      expect(modCaps.manageServer).toBe(false)
      expect(modCaps.renameOthers).toBe(false)
      expect(modCaps.banMembers).toBe(true)

      // Initially only 1 text channel (#Lobby) exists: `delete` MUST be false even for Owner & Admin.
      const initVoiceLobby = owner.welcome.channels.find((c) => c.kind === 'voice' && c.name === 'Lobby')!
      const initTextLobby = owner.welcome.channels.find((c) => c.kind === 'text' && c.name === 'Lobby')!
      expect(initVoiceLobby.caps!.permanentLobby).toBe(true)
      expect(initVoiceLobby.caps!.rename).toBe(false)
      expect(initVoiceLobby.caps!.delete).toBe(false)
      expect(initVoiceLobby.caps!.lockWithKey).toBe(false)

      expect(initTextLobby.caps!.permanentLobby).toBe(false)
      expect(initTextLobby.caps!.rename).toBe(true)
      expect(initTextLobby.caps!.lockWithKey).toBe(true)
      expect(initTextLobby.caps!.delete).toBe(false)

      // Server enforces last-text-channel protection for Owner and Admin.
      owner.send({ t: 'channel', op: 'delete', id: initTextLobby.id })
      expect(await owner.refused()).toBe('forbidden')
      admin.send({ t: 'channel', op: 'delete', id: initTextLobby.id })
      expect(await admin.refused()).toBe('forbidden')

      // Create a 2nd text channel -> text #Lobby immediately becomes deletable in `channels[].caps`.
      admin.send({ t: 'channel', op: 'create', name: 'General', kind: 'text' })
      const afterCreate = await admin.next('channels', (m) => m.channels.some((c) => c.kind === 'text' && c.name === 'General'))
      const textLobby = afterCreate.channels.find((c) => c.id === initTextLobby.id)!
      const voiceLobby = afterCreate.channels.find((c) => c.id === initVoiceLobby.id)!
      expect(textLobby.caps!.permanentLobby).toBe(false)
      expect(textLobby.caps!.rename).toBe(true)
      expect(textLobby.caps!.delete).toBe(true)
      expect(textLobby.caps!.lockWithKey).toBe(true)
      expect(voiceLobby.caps!.permanentLobby).toBe(true)
      expect(voiceLobby.caps!.rename).toBe(false)
      expect(voiceLobby.caps!.delete).toBe(false)
      expect(voiceLobby.caps!.lockWithKey).toBe(false)

      // Permanent voice Lobby refuses rename, key-lock, and delete even for Owner and Admin.
      for (const actor of [owner, admin, mod, member]) {
        actor.send({ t: 'channel', op: 'rename', id: voiceLobby.id, name: 'RenamedVoice' })
        expect(await actor.refused()).toBe('forbidden')
        actor.send({ t: 'channel', op: 'delete', id: voiceLobby.id })
        expect(await actor.refused()).toBe('forbidden')
        actor.send({ t: 'role', op: 'access', channel: voiceLobby.id, who: 'key' })
        expect(await actor.refused()).toBe('forbidden')
      }

      // Admin CAN lock text #Lobby with key, switch it back, rename it, and delete it!
      admin.send({ t: 'role', op: 'access', channel: textLobby.id, who: 'key' })
      await admin.next('channels', (m) => m.channels.find((c) => c.id === textLobby.id)?.access === 'key')
      admin.send({ t: 'role', op: 'access', channel: textLobby.id, who: 'all' })
      await admin.next('channels', (m) => {
        const found = m.channels.find((c) => c.id === textLobby.id)
        return Boolean(found && accessWho(found) === 'all')
      })
      admin.send({ t: 'channel', op: 'rename', id: textLobby.id, name: 'Accueil' })
      await admin.next('channels', (m) => m.channels.find((c) => c.id === textLobby.id)?.name === 'Accueil')
      admin.send({ t: 'channel', op: 'delete', id: textLobby.id })
      const afterDelete = await admin.next('channels', (m) => !m.channels.some((c) => c.id === textLobby.id))
      // Remaining single text channel (#General) flips back to `delete: false`.
      const lastText = afterDelete.channels.find((c) => c.kind === 'text')!
      expect(lastText.caps!.delete).toBe(false)
      admin.send({ t: 'channel', op: 'delete', id: lastText.id })
      expect(await admin.refused()).toBe('forbidden')
    } finally {
      await server.stop()
    }
  })

  test('open hub: Hub Admin can rename members & create categories while Hub Mod cannot rename members', async () => {
    const server = start({ port: 0, data: folder(), quiet: true, accountKey: passKey, places: 'places.test', main: 'hub', reportCooldownMs: 0 })
    const host = 'hub.places.test'
    try {
      const owner = await connectTo(server, host, 'Owner', { account: 'a-owner' })
      const admin = await connectTo(server, host, 'Admin', { account: 'a-admin' })
      const mod = await connectTo(server, host, 'Mod', { account: 'a-mod' })
      const member = await connectTo(server, host, 'Member', { account: 'a-member' })

      owner.send({ t: 'role', op: 'assign', member: admin.id, roleIds: ['admin'] })
      await admin.next('caps', (m) => m.caps.renameOthers === true)
      owner.send({ t: 'role', op: 'assign', member: mod.id, roleIds: ['mod'] })
      await mod.next('caps', (m) => m.caps.manageChannels === true)

      // Hub Mod CANNOT rename another member (caps.renameOthers === false).
      mod.send({ t: 'rename', member: member.id, name: 'ModRenamed' })
      expect(await mod.refused()).toBe('forbidden')

      // Hub Admin CAN rename another member (caps.renameOthers === true).
      admin.send({ t: 'rename', member: member.id, name: 'AdminRenamed' })
      const renamed = await member.next('member', (m) => m.member.id === member.id && m.member.name === 'AdminRenamed')
      expect(renamed.member.name).toBe('AdminRenamed')

      // On open Hub, non-empty mood overwrite is refused for both Admin and Mod, while clearing (`""`) works.
      member.send({ t: 'set_mood', member: member.id, mood: 'hello world' })
      await admin.next('member', (m) => m.member.id === member.id && m.member.mood === 'hello world')
      admin.send({ t: 'set_mood', member: member.id, mood: 'overwritten' })
      expect(await admin.refused()).toBe('forbidden')
      mod.send({ t: 'set_mood', member: member.id, mood: 'overwritten' })
      expect(await mod.refused()).toBe('forbidden')
      mod.send({ t: 'set_mood', member: member.id, mood: '' })
      await admin.next('member', (m) => m.member.id === member.id && !m.member.mood)

      // Hub Admin CAN create, rename, and delete categories (fixed `placeOwner` -> `placeAdmin` bug).
      admin.send({ t: 'category', op: 'create', name: 'Community' })
      const cats = await admin.next('categories', (m) => m.categories.some((c) => c.name === 'Community'))
      const cat = cats.categories.find((c) => c.name === 'Community')!
      admin.send({ t: 'category', op: 'rename', id: cat.id, name: 'Events' })
      await admin.next('categories', (m) => m.categories.some((c) => c.id === cat.id && c.name === 'Events'))
      admin.send({ t: 'category', op: 'delete', id: cat.id })
      await admin.next('categories', (m) => !m.categories.some((c) => c.id === cat.id))
    } finally {
      await server.stop()
    }
  })

  test('live caps push & granular role bits (VIEW_MOD_LOG, PIN_MESSAGES, CREATE_INVITE, MANAGE_CHANNELS)', async () => {
    const server = start({ port: 0, data: folder(), quiet: true, media: false, accountKey: passKey })
    server.store.setSetting('admin_key', 'secret')
    try {
      const owner = await connectTo(server, undefined, 'Owner', { admin: 'secret', account: 'a-owner' })
      const user = await connectTo(server, undefined, 'User', { account: 'a-user' })
      const general = owner.welcome.channels.find((c) => c.kind === 'text')!

      // Baseline plain member capabilities.
      expect(user.caps.manageChannels).toBe(false)
      expect(user.caps.manageRoles).toBe(false)
      expect(user.caps.viewAuditLog).toBe(false)
      expect(user.caps.createInvite).toBe(true)
      expect(user.channels.find((c) => c.id === general.id)!.caps!.pinMessages).toBe(false)

      // Create 3 granular custom roles: Auditor (VIEW_MOD_LOG), Pinner (PIN_MESSAGES), Restricted (no CREATE_INVITE).
      owner.send({ t: 'role', op: 'create', name: 'Auditor', color: '#00CCFF', perms: ROLE_PERM.VIEW_CHANNEL | ROLE_PERM.SEND_MESSAGES | ROLE_PERM.VIEW_MOD_LOG })
      const r1 = (await owner.next('roles', (m) => m.roles.some((r) => r.name === 'Auditor'))).roles.find((r) => r.name === 'Auditor')!
      owner.send({ t: 'role', op: 'create', name: 'Pinner', color: '#1EFF00', perms: ROLE_PERM.VIEW_CHANNEL | ROLE_PERM.SEND_MESSAGES | ROLE_PERM.PIN_MESSAGES })
      const r2 = (await owner.next('roles', (m) => m.roles.some((r) => r.name === 'Pinner'))).roles.find((r) => r.name === 'Pinner')!

      // Post a message to test pinning.
      owner.send({ t: 'say', channel: general.id, text: 'Pin me' })
      const said = (await owner.next('message', (m) => m.message.text === 'Pin me')).message

      // Plain member is refused both modlog and pin.
      user.send({ t: 'modlog', channel: '' })
      expect(await user.refused()).toBe('forbidden')
      user.send({ t: 'roomcfg', channel: general.id, pin: said.id })
      expect(await user.refused()).toBe('forbidden')

      // Grant Auditor -> live `{ t: 'caps' }` unlocks `viewAuditLog` and server accepts `modlog`.
      owner.send({ t: 'role', op: 'assign', member: user.id, roleIds: [r1.id] })
      const auditorCaps = (await user.next('caps', (m) => m.caps.viewAuditLog === true)).caps
      expect(auditorCaps.manageServer).toBe(false)
      user.send({ t: 'modlog', channel: '' })
      expect((await user.next('modlog', (m) => m.channel === '')).channel).toBe('')

      // Switch to Pinner -> live `caps` revokes `viewAuditLog`, live `channels` grants `pinMessages` only!
      owner.send({ t: 'role', op: 'assign', member: user.id, roleIds: [r2.id] })
      await user.next('caps', (m) => m.caps.viewAuditLog === false)
      const pinnerChannels = await user.next('channels', (m) => m.channels.find((c) => c.id === general.id)?.caps?.pinMessages === true)
      const pinnerGeneral = pinnerChannels.channels.find((c) => c.id === general.id)!
      expect(pinnerGeneral.caps!.edit).toBe(false)
      expect(pinnerGeneral.caps!.pinMessages).toBe(true)

      // Pinner CAN pin, CANNOT set readonly, CANNOT read server modlog.
      user.send({ t: 'modlog', channel: '' })
      expect(await user.refused()).toBe('forbidden')
      user.send({ t: 'roomcfg', channel: general.id, readonly: true })
      expect(await user.refused()).toBe('forbidden')
      user.send({ t: 'roomcfg', channel: general.id, pin: said.id })
      await user.next('channels', (m) => m.channels.find((c) => c.id === general.id)?.pins?.includes(said.id) === true)

      // Revoke CREATE_INVITE from default member role -> live `{ t: 'caps' }` flips `createInvite` to false.
      const defaultMember = owner.welcome.roles!.find((r) => r.id === 'member')!
      owner.send({ t: 'role', op: 'update', id: 'member', perms: defaultMember.perms & ~ROLE_PERM.CREATE_INVITE })
      owner.send({ t: 'role', op: 'assign', member: user.id, roleIds: [] })
      const noInviteCaps = (await user.next('caps', (m) => m.caps.createInvite === false)).caps
      expect(noInviteCaps.createInvite).toBe(false)
    } finally {
      await server.stop()
    }
  })

  for (const mode of ['openHub', 'private'] as const) {
    test(`1:1 capability-vs-enforcement matrix (${mode})`, async () => {
      const server = mode === 'openHub'
        ? start({ port: 0, data: folder(), quiet: true, accountKey: passKey, places: 'places.test', main: 'hub', reportCooldownMs: 0 })
        : start({ port: 0, data: folder(), quiet: true, media: false })
      const host = mode === 'openHub' ? 'hub.places.test' : undefined
      if (mode === 'private') server.store.setSetting('admin_key', 'secret')
      try {
        const owner = mode === 'openHub'
          ? await connectTo(server, host, 'Owner', { account: 'a-owner' })
          : await connectTo(server, host, 'Owner', { admin: 'secret' })
        const admin = await connectTo(server, host, 'Admin', mode === 'openHub' ? { account: 'a-admin' } : {})
        const mod = await connectTo(server, host, 'Mod', mode === 'openHub' ? { account: 'a-mod' } : {})
        const chMgr = await connectTo(server, host, 'ChanMgr', mode === 'openHub' ? { account: 'a-chmgr' } : {})
        const member = await connectTo(server, host, 'Member', mode === 'openHub' ? { account: 'a-member' } : {})
        const guest = mode === 'openHub' ? await connectTo(server, host, 'Guest') : null

        // Create custom role with MANAGE_CHANNELS only.
        owner.send({ t: 'role', op: 'create', name: 'Builder', color: '#E6CC80', perms: ROLE_PERM.VIEW_CHANNEL | ROLE_PERM.SEND_MESSAGES | ROLE_PERM.MANAGE_CHANNELS })
        const builderRole = (await owner.next('roles', (m) => m.roles.some((r) => r.name === 'Builder'))).roles.find((r) => r.name === 'Builder')!

        owner.send({ t: 'role', op: 'assign', member: admin.id, roleIds: ['admin'] })
        await admin.next('caps', (m) => m.caps.manageServer === true)
        owner.send({ t: 'role', op: 'assign', member: mod.id, roleIds: ['mod'] })
        await mod.next('caps', (m) => m.caps.banMembers === true)
        owner.send({ t: 'role', op: 'assign', member: chMgr.id, roleIds: [builderRole.id] })
        await chMgr.next('caps', (m) => m.caps.manageChannels === true)

        // Provision channel matrix: extra text, extra voice, AFK voice, and a user-owned voice room on openHub.
        owner.send({ t: 'channel', op: 'create', name: 'News', kind: 'text' })
        await owner.next('channels', (m) => m.channels.some((c) => c.kind === 'text' && c.name === 'News'))
        owner.send({ t: 'channel', op: 'create', name: 'Lounge', kind: 'voice' })
        const afterVoice = await owner.next('channels', (m) => m.channels.some((c) => c.kind === 'voice' && c.name === 'Lounge'))
        owner.send({ t: 'channel', op: 'create', name: 'Sleep', kind: 'voice' })
        const afterAfk = await owner.next('channels', (m) => m.channels.some((c) => c.kind === 'voice' && c.name === 'Sleep'))
        const sleepRoom = afterAfk.channels.find((c) => c.kind === 'voice' && c.name === 'Sleep')!
        owner.send({ t: 'settings', afkChannelId: sleepRoom.id, afkTimeoutSecs: 300 })
        await owner.next('info', (m) => m.info.afkChannelId === sleepRoom.id)
        if (mode === 'openHub') {
          await roomFor(owner, member, 'MemberRoom')
        }
        // Let everyone sync latest `channels` + `caps`, and account for owner's setup sends in token budget.
        owner.sentCount = 15
        await new Promise((r) => setTimeout(r, 200))

        const actors: Array<{ label: string; client: Connected }> = [
          { label: 'owner', client: owner },
          { label: 'admin', client: admin },
          { label: 'mod', client: mod },
          { label: 'chMgr', client: chMgr },
          { label: 'member', client: member },
          ...(guest ? [{ label: 'guest', client: guest }] : []),
        ]

        // 1. Verify place-level capabilities 1:1 against real WS calls.
        let idx = 0
        for (const { label, client } of actors) {
          const { caps } = latestState(client)
          client.inbox.length = 0

          // `viewAuditLog` <-> `modlog { channel: '' }`
          await pacedSend(client, { t: 'modlog', channel: '' })
          if (caps.viewAuditLog) {
            await client.next('modlog', (m) => m.channel === '')
          } else {
            expect(await client.refused(), `${mode}/${label} viewAuditLog`).toBe('forbidden')
          }

          // `manageServer` <-> `server { about }`
          const nextAbout = `About ${mode} ${label} ${++idx}`
          await pacedSend(client, { t: 'server', about: nextAbout })
          if (caps.manageServer) {
            await client.next('info', (m) => m.info.about === nextAbout)
          } else {
            expect(await client.refused(), `${mode}/${label} manageServer`).toBe('forbidden')
          }

          // `manageAfk` <-> `settings { afkTimeoutSecs }`
          const afkChoices = [60, 300, 900, 1800, 3600] as const
          const nextTimeout = afkChoices[idx % afkChoices.length]!
          await pacedSend(client, { t: 'settings', afkTimeoutSecs: nextTimeout })
          if (caps.manageAfk) {
            await client.next('info', (m) => m.info.afkTimeoutSecs === nextTimeout)
          } else {
            expect(await client.refused(), `${mode}/${label} manageAfk`).toBe('forbidden')
          }

          // `manageChannels` <-> `category { op: 'create' }` (and clean up right away)
          const catName = `Cat-${label}-${idx}`
          await pacedSend(client, { t: 'category', op: 'create', name: catName })
          if (caps.manageChannels) {
            const cats = await client.next('categories', (m) => m.categories.some((c) => c.name === catName))
            const created = cats.categories.find((c) => c.name === catName)!
            await pacedSend(client, { t: 'category', op: 'delete', id: created.id })
            await client.next('categories', (m) => !m.categories.some((c) => c.id === created.id))
          } else {
            expect(await client.refused(), `${mode}/${label} manageChannels`).toBe('forbidden')
          }
        }

        // 2. Verify channel-level capabilities (`rename`, `edit` topic, `lockWithKey`, `manageWebhooks`) 1:1.
        for (const { label, client } of actors) {
          const { channels } = latestState(client)
          for (const ch of channels) {
            const c = ch.caps!
            expect(c, `${mode}/${label}/${ch.name} caps present`).toBeDefined()
            client.inbox.length = 0

            // `edit` <-> `topic`
            const isAfkVoice = ch.id === sleepRoom.id
            const topicText = `Topic ${label} ${++idx}`
            await pacedSend(client, { t: 'topic', channel: ch.id, topic: topicText })
            if (c.edit) {
              await client.next('channels', (m) => m.channels.find((x) => x.id === ch.id)?.topic === topicText)
            } else {
              const code = await client.refused()
              expect(code, `${mode}/${label}/${ch.name} (${ch.kind}) edit/topic`).toBe(isAfkVoice ? 'bad' : 'forbidden')
            }

            // `rename` <-> `channel { op: 'rename' }` (restore original name immediately)
            const origName = ch.name
            const tmpName = `Tmp-${idx}`
            await pacedSend(client, { t: 'channel', op: 'rename', id: ch.id, name: tmpName })
            if (c.rename) {
              await client.next('channels', (m) => m.channels.find((x) => x.id === ch.id)?.name === tmpName)
              await pacedSend(client, { t: 'channel', op: 'rename', id: ch.id, name: origName })
              await client.next('channels', (m) => m.channels.find((x) => x.id === ch.id)?.name === origName)
            } else {
              expect(await client.refused(), `${mode}/${label}/${ch.name} (${ch.kind}) rename`).toBe('forbidden')
            }

            // `lockWithKey` <-> `role { op: 'access', who: 'key' }` (restore to `'all'` immediately)
            await pacedSend(client, { t: 'role', op: 'access', channel: ch.id, who: 'key' })
            if (c.lockWithKey) {
              await client.next('channels', (m) => m.channels.find((x) => x.id === ch.id)?.access === 'key')
              await pacedSend(client, { t: 'role', op: 'access', channel: ch.id, who: 'all' })
              await client.next('channels', (m) => {
                const found = m.channels.find((x) => x.id === ch.id)
                return Boolean(found && accessWho(found) === 'all')
              })
            } else {
              const code = await client.refused()
              expect(code, `${mode}/${label}/${ch.name} (${ch.kind}) lockWithKey`).toBe(isAfkVoice ? 'bad' : 'forbidden')
            }

            // `manageWebhooks` <-> `webhooks`
            await pacedSend(client, { t: 'webhooks', channel: ch.id })
            if (c.manageWebhooks) {
              await client.next('webhooks', (m) => m.channel === ch.id)
            } else {
              const expectedErr = ch.kind === 'text' && !ch.encrypted ? 'forbidden' : 'bad'
              expect(await client.refused(), `${mode}/${label}/${ch.name} (${ch.kind}) manageWebhooks`).toBe(expectedErr)
            }
          }
        }
        // Keep compiler happy if `afterVoice` unused.
        expect(afterVoice.channels.length).toBeGreaterThan(0)
      } finally {
        await server.stop()
      }
    })
  }
})
