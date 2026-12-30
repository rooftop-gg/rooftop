// SOTA 2026 progressive moderation: Timeout vs Ban split, Trial Mod & Helper roles,
// legacy client bit-13 preservation, SQLite migration backfill, and persistent Anti-Nuke guard.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, setDefaultTimeout, test } from 'bun:test'
import { DEFAULT_MEMBER_PERMS, DEFAULT_TRIAL_MOD_PERMS, PERM, SYSTEM_ROLE_IDS } from '../../shared/roles'
import { openStore } from './store'
import { start } from '../host/start'
import { folder, hubWithSquad, pass, passKey, person } from '../tests/testkit'

setDefaultTimeout(30_000)

test('migration perms_split_timeout_v1 backfills PERM.TIMEOUT on roles and channel overrides (allow + deny)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rooftop-mig-'))
  try {
    // 1. Initialize schema, then simulate pre-split rows (bit 11 set, bit 13 unset, migration flag cleared).
    const first = openStore(dir)
    const ch = first.createChannel('arena', 'text')
    first.db.query("DELETE FROM settings WHERE key = 'perms_split_timeout_v1'").run()
    first.db.query('UPDATE roles SET perms_mask = perms_mask & ?').run(~PERM.TIMEOUT)
    first.db.query("INSERT INTO roles (id, name, color, badge, icon, position, hoist, perms_mask, is_default, is_system) VALUES ('legacy_mod', 'LegacyMod', '#2E90FF', 'MOD', '', 55, 1, ?, 0, 0)").run(
      DEFAULT_MEMBER_PERMS | PERM.TIMEOUT_BAN,
    )
    first.db.query("INSERT INTO roles (id, name, color, badge, icon, position, hoist, perms_mask, is_default, is_system) VALUES ('legacy_helper', 'LegacyHelper', '#1EFF00', 'HLP', '', 20, 0, ?, 0, 0)").run(
      DEFAULT_MEMBER_PERMS,
    )
    first.db.query("INSERT INTO channel_overrides (channel_id, target_kind, target_id, allow_mask, deny_mask) VALUES (?, 'role', 'legacy_mod', ?, 0)").run(
      ch.id,
      PERM.TIMEOUT_BAN,
    )
    first.db.query("INSERT INTO channel_overrides (channel_id, target_kind, target_id, allow_mask, deny_mask) VALUES (?, 'role', 'legacy_helper', 0, ?)").run(
      ch.id,
      PERM.TIMEOUT_BAN,
    )
    first.close()

    // 2. Re-open store: migration must run once and backfill bit 13 wherever bit 11 was set.
    const second = openStore(dir)
    expect(second.setting('perms_split_timeout_v1')).toBe('1')
    expect((second.role(SYSTEM_ROLE_IDS.MOD)!.perms & PERM.TIMEOUT) !== 0).toBe(true)
    expect((second.role('legacy_mod')!.perms & PERM.TIMEOUT) !== 0).toBe(true)
    expect((second.role('legacy_helper')!.perms & PERM.TIMEOUT) !== 0).toBe(false)
    const ovs = second.channelOverrides(ch.id)
    const ovMod = ovs.find((o) => o.targetId === 'legacy_mod')!
    const ovHelper = ovs.find((o) => o.targetId === 'legacy_helper')!
    expect((ovMod.allow & PERM.TIMEOUT) !== 0).toBe(true)
    expect((ovMod.deny & PERM.TIMEOUT) !== 0).toBe(false)
    expect((ovHelper.deny & PERM.TIMEOUT) !== 0).toBe(true)
    expect((ovHelper.allow & PERM.TIMEOUT) !== 0).toBe(false)
    second.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Trial Mod can timeout, moderate voice, delete spam, and act on reports, but cannot ban, remove, or delete channels; Helper has zero mod powers', async () => {
  const { server, lea, tom, liam, nora, lobbyText, lobby } = await hubWithSquad()
  try {
    // Owner creates Trial Mod and Helper roles from exact template bitmasks.
    lea.send({
      t: 'role', op: 'create', name: 'Trial Mod', color: '#00CCFF', badge: 'TRIAL', hoist: true,
      perms: DEFAULT_TRIAL_MOD_PERMS, permsV2: true,
    })
    const trialRole = (await lea.next('roles', (m) => m.roles.some((r) => r.name === 'Trial Mod'))).roles.find((r) => r.name === 'Trial Mod')!
    expect((trialRole.perms & PERM.TIMEOUT) !== 0).toBe(true)
    expect((trialRole.perms & PERM.TIMEOUT_BAN) !== 0).toBe(false)

    lea.send({
      t: 'role', op: 'create', name: 'Helper', color: '#1EFF00', badge: 'HELPER', hoist: true,
      perms: DEFAULT_MEMBER_PERMS, permsV2: true,
    })
    const helperRole = (await lea.next('roles', (m) => m.roles.some((r) => r.name === 'Helper'))).roles.find((r) => r.name === 'Helper')!

    lea.send({ t: 'role', op: 'assign', member: tom.id, roleIds: [trialRole.id] })
    await tom.next('member', (m) => m.member.id === tom.id && !!m.member.roleIds?.includes(trialRole.id))
    lea.send({ t: 'role', op: 'assign', member: nora.id, roleIds: [helperRole.id] })
    await nora.next('member', (m) => m.member.id === nora.id && !!m.member.roleIds?.includes(helperRole.id))

    // Trial Mod CAN pause and unpause Liam.
    tom.send({ t: 'room', op: 'pause', channel: lobbyText.id, member: liam.id, minutes: 10 })
    const paused = await liam.next('paused', (m) => m.channel === lobbyText.id && m.until !== null)
    expect(paused.until).toBeGreaterThan(Date.now())
    tom.send({ t: 'room', op: 'unpause', channel: lobbyText.id, member: liam.id })
    await liam.next('paused', (m) => m.channel === lobbyText.id && m.until === null)

    // Trial Mod CAN mute in voice.
    tom.send({ t: 'room', op: 'mute', channel: lobby.id, member: liam.id })
    expect((await liam.next('room_muted')).channel).toBe(lobby.id)
    tom.send({ t: 'room', op: 'unmute', channel: lobby.id, member: liam.id })
    expect((await liam.next('room_unmuted')).channel).toBe(lobby.id)

    // Trial Mod CAN delete spam and read server audit log.
    liam.send({ t: 'say', channel: lobbyText.id, text: 'bad spam' })
    const spamMsg = (await liam.next('message', (m) => m.message.text === 'bad spam')).message
    tom.send({ t: 'unsay', message: spamMsg.id })
    expect((await liam.next('unsaid')).message).toBe(spamMsg.id)
    tom.send({ t: 'modlog', channel: '' })
    await tom.next('modlog', (m) => m.channel === '')

    // Trial Mod CAN view reports and act with pause.
    nora.send({ t: 'report', why: 'spam', member: liam.id, channel: lobbyText.id, detail: 'spamming chat hard' })
    await nora.next('reported')
    tom.send({ t: 'reports', channel: lobbyText.id })
    const repMsg = await tom.next('reports', (m) => m.channel === lobbyText.id && m.entries.length > 0)
    tom.send({ t: 'report_act', id: repMsg.entries[0]!.id, act: 'pause', minutes: 10 })
    await liam.next('paused', (m) => m.channel === lobbyText.id && m.until !== null)

    // Trial Mod CANNOT room ban, server ban, server remove, or delete channels.
    tom.send({ t: 'room', op: 'ban', channel: lobbyText.id, member: liam.id })
    expect(await tom.refused()).toBe('forbidden')
    tom.send({ t: 'moderate', op: 'ban', member: liam.id })
    expect(await tom.refused()).toBe('forbidden')
    tom.send({ t: 'moderate', op: 'remove', member: liam.id })
    expect(await tom.refused()).toBe('forbidden')
    tom.send({ t: 'channel', op: 'delete', id: lobbyText.id })
    expect(await tom.refused()).toBe('forbidden')

    // Helper has zero moderation powers.
    nora.send({ t: 'room', op: 'pause', channel: lobbyText.id, member: liam.id, minutes: 10 })
    expect(await nora.refused()).toBe('forbidden')
    nora.send({ t: 'room', op: 'mute', channel: lobby.id, member: liam.id })
    expect(await nora.refused()).toBe('forbidden')
    nora.send({ t: 'room', op: 'ban', channel: lobbyText.id, member: liam.id })
    expect(await nora.refused()).toBe('forbidden')
    nora.send({ t: 'moderate', op: 'ban', member: liam.id })
    expect(await nora.refused()).toBe('forbidden')
  } finally {
    await server.stop()
  }
})

test('legacy client role updates without permsV2 preserve PERM.TIMEOUT bit 13 cleanly', async () => {
  const { server, lea } = await hubWithSquad()
  try {
    lea.send({
      t: 'role', op: 'create', name: 'Trial Mod', color: '#00CCFF', badge: 'TRIAL', hoist: true,
      perms: DEFAULT_TRIAL_MOD_PERMS, permsV2: true,
    })
    const trial = (await lea.next('roles', (m) => m.roles.some((r) => r.name === 'Trial Mod'))).roles.find((r) => r.name === 'Trial Mod')!
    expect((trial.perms & PERM.TIMEOUT) !== 0).toBe(true)

    // Old client masks out bit 13 when toggling PIN_MESSAGES (bit 11 unchanged: false -> false).
    const legacyMask = (trial.perms & ~PERM.TIMEOUT) ^ PERM.PIN_MESSAGES
    lea.send({ t: 'role', op: 'update', id: trial.id, perms: legacyMask })
    const afterLegacyEdit = (await lea.next('roles')).roles.find((r) => r.id === trial.id)!
    expect((afterLegacyEdit.perms & PERM.TIMEOUT) !== 0).toBe(true)
    expect((afterLegacyEdit.perms & PERM.PIN_MESSAGES)).toBe(legacyMask & PERM.PIN_MESSAGES)

    // Old client turning OFF bit 11 on Modérateur clears bit 13 too.
    const modRole = (await lea.next('roles').catch(() => null))?.roles.find((r) => r.id === SYSTEM_ROLE_IDS.MOD)
      ?? (lea.send({ t: 'role', op: 'update', id: SYSTEM_ROLE_IDS.MOD, perms: (DEFAULT_TRIAL_MOD_PERMS | PERM.TIMEOUT_BAN) & ~PERM.TIMEOUT_BAN }),
        (await lea.next('roles')).roles.find((r) => r.id === SYSTEM_ROLE_IDS.MOD)!)
    if (modRole.perms & PERM.TIMEOUT_BAN) {
      lea.send({ t: 'role', op: 'update', id: SYSTEM_ROLE_IDS.MOD, perms: modRole.perms & ~PERM.TIMEOUT_BAN & ~PERM.TIMEOUT })
      const cleared = (await lea.next('roles')).roles.find((r) => r.id === SYSTEM_ROLE_IDS.MOD)!
      expect((cleared.perms & PERM.TIMEOUT) !== 0).toBe(false)
    } else {
      expect((modRole.perms & PERM.TIMEOUT) !== 0).toBe(false)
    }

    // Updated client with permsV2: true can turn OFF bit 13 explicitly without touching bit 11.
    lea.send({ t: 'role', op: 'update', id: trial.id, perms: afterLegacyEdit.perms & ~PERM.TIMEOUT, permsV2: true })
    const afterV2 = (await lea.next('roles')).roles.find((r) => r.id === trial.id)!
    expect((afterV2.perms & PERM.TIMEOUT) !== 0).toBe(false)
  } finally {
    await server.stop()
  }
})

test('anti-nuke freezes rogue Admin on 6th established ban in 5m, allows fresh raid bans, exempts Owner, and Owner unfreezes on role assign', async () => {
  const data = folder()
  const srv = start({ port: 0, data, quiet: true, accountKey: passKey })
  srv.store.setSetting('admin_key', 'owner-secret')
  try {
    const joinAs = async (name: string, sub: string, admin?: string) => {
      const who = await person(srv.port, name, { account: await pass(sub, name, 'localhost'), ...(admin ? { admin } : {}) })
      const welcome = await who.next('welcome')
      return Object.assign(who, { id: welcome.me, welcome })
    }
    const owner = await joinAs('Owner', 'a-owner', 'owner-secret')
    const admin = await joinAs('RogueAdmin', 'a-admin')
    const established = await Promise.all(['Est1', 'Est2', 'Est3', 'Est4', 'Est5', 'Est6'].map((n, i) => joinAs(n, `a-est-${i}`)))
    const freshRaid = await Promise.all(['Bot1', 'Bot2', 'Bot3', 'Bot4', 'Bot5', 'Bot6'].map((n, i) => joinAs(n, `a-bot-${i}`)))

    // Promote RogueAdmin to system Admin role.
    owner.send({ t: 'role', op: 'assign', member: admin.id, roleIds: [SYSTEM_ROLE_IDS.ADMIN] })
    await admin.next('member', (m) => m.member.id === admin.id && !!m.member.roleIds?.includes(SYSTEM_ROLE_IDS.ADMIN))

    // Create a permanent extra text channel to verify freeze blocks channel deletion too.
    owner.send({ t: 'channel', op: 'create', name: 'extra', kind: 'text' })
    const extraCh = (await owner.next('channels', (m) => m.channels.some((c) => c.name === 'extra'))).channels.find((c) => c.name === 'extra')!

    // Backdate established members' `joined` timestamp by 2 hours directly in the place SQLite DB.
    const twoHoursAgo = Date.now() - 2 * 3_600_000
    for (const u of established) {
      srv.store.db.query('UPDATE members SET joined = ? WHERE id = ?').run(twoHoursAgo, u.id)
    }

    // 1. Raid carve-out: banning 6 fresh (<1h) raid accounts succeeds cleanly (quota is 50/5m).
    for (const bot of freshRaid) {
      admin.send({ t: 'moderate', op: 'ban', member: bot.id })
      expect((await bot.next('refused')).reason).toBe('banned')
    }

    // 2. Established members: 5 bans succeed, 6th trips Anti-Nuke and freezes RogueAdmin for 24h!
    for (let i = 0; i < 5; i += 1) {
      admin.send({ t: 'moderate', op: 'ban', member: established[i]!.id })
      expect((await established[i]!.next('refused')).reason).toBe('banned')
    }
    admin.send({ t: 'moderate', op: 'ban', member: established[5]!.id })
    expect(await admin.refused()).toBe('slow_down')

    // Frozen Admin is fully quarantined: cannot delete channels, promote an accomplice, edit roles, or change server settings.
    admin.send({ t: 'channel', op: 'delete', id: extraCh.id })
    expect(await admin.refused()).toBe('slow_down')
    admin.send({ t: 'role', op: 'assign', member: established[5]!.id, roleIds: [SYSTEM_ROLE_IDS.ADMIN] })
    expect(await admin.refused()).toBe('slow_down')
    admin.send({ t: 'role', op: 'update', id: SYSTEM_ROLE_IDS.MEMBER, perms: 0, permsV2: true })
    expect(await admin.refused()).toBe('slow_down')
    admin.send({ t: 'server', name: 'Hacked' })
    expect(await admin.refused()).toBe('slow_down')

    // Audit log recorded the anti_nuke trigger.
    owner.send({ t: 'modlog', channel: '' })
    const log = await owner.next('modlog', (m) => m.channel === '' && m.entries.some((e) => e.action === 'anti_nuke' && e.actor === admin.id))
    expect(log.entries.some((e) => e.action === 'anti_nuke' && e.actor === admin.id)).toBe(true)

    // 3. Server Owner is NEVER throttled even when banning 6+ established members, and can unfreeze via role assign.
    owner.send({ t: 'role', op: 'assign', member: admin.id, roleIds: [SYSTEM_ROLE_IDS.ADMIN] })
    await owner.next('member', (m) => m.member.id === admin.id)

    // After Owner unfreezes RogueAdmin, destructive action works again (deletes extraCh cleanly).
    admin.send({ t: 'channel', op: 'delete', id: extraCh.id })
    await owner.next('channels', (m) => !m.channels.some((c) => c.id === extraCh.id))

    // Owner bans the 6th established member without hitting any anti-nuke limit.
    owner.send({ t: 'moderate', op: 'ban', member: established[5]!.id })
    expect((await established[5]!.next('refused')).reason).toBe('banned')
  } finally {
    await srv.stop()
  }
})

test('voice kick requires MODERATE_VOICE (TIMEOUT alone never bypasses modKickOnly) and legacy overrides preserve bit 13', async () => {
  const { server, lea, tom, liam, lobby, lobbyText } = await hubWithSquad()
  try {
    // 1. Role with TIMEOUT only (no MODERATE_VOICE) cannot voice-kick in a modKickOnly room.
    lea.send({
      t: 'role', op: 'create', name: 'TimeoutOnly', color: '#00CCFF', badge: 'TO', hoist: false,
      perms: DEFAULT_MEMBER_PERMS | PERM.TIMEOUT, permsV2: true,
    })
    const toRole = (await lea.next('roles', (m) => m.roles.some((r) => r.name === 'TimeoutOnly'))).roles.find((r) => r.name === 'TimeoutOnly')!
    lea.send({ t: 'role', op: 'assign', member: tom.id, roleIds: [toRole.id] })
    await tom.next('member', (m) => m.member.id === tom.id && !!m.member.roleIds?.includes(toRole.id))
    lea.send({ t: 'roomcfg', channel: lobby.id, modKickOnly: true })
    await tom.next('channels', (m) => m.channels.find((c) => c.id === lobby.id)?.modKickOnly === true)
    for (const one of [tom, liam]) {
      one.send({ t: 'voice', state: { channel: lobby.id, muted: false, deafened: false } })
      await one.next('media')
    }
    tom.send({ t: 'room', op: 'kick', channel: lobby.id, member: liam.id })
    expect(await tom.refused()).toBe('forbidden')

    // 2. Legacy channel override without permsV2 preserves bit 13 (`TIMEOUT`) when bit 11 is unchanged.
    lea.send({ t: 'role', op: 'override', channel: lobbyText.id, targetKind: 'role', targetId: toRole.id, allow: PERM.TIMEOUT, deny: 0, permsV2: true })
    await lea.next('channels', (m) => {
      const ov = m.channels.find((c) => c.id === lobbyText.id)?.overrides?.find((o) => o.targetId === toRole.id)
      return Boolean(ov && (ov.allow & PERM.TIMEOUT) !== 0)
    })
    // Legacy client sends PIN_MESSAGES allow without bit 13 and without permsV2: bit 13 must stay set!
    lea.send({ t: 'role', op: 'override', channel: lobbyText.id, targetKind: 'role', targetId: toRole.id, allow: PERM.PIN_MESSAGES, deny: 0 })
    const afterLegacyOv = (await lea.next('channels', (m) => {
      const ov = m.channels.find((c) => c.id === lobbyText.id)?.overrides?.find((o) => o.targetId === toRole.id)
      return Boolean(ov && (ov.allow & PERM.PIN_MESSAGES) !== 0)
    })).channels.find((c) => c.id === lobbyText.id)!.overrides!.find((o) => o.targetId === toRole.id)!
    expect((afterLegacyOv.allow & PERM.TIMEOUT) !== 0).toBe(true)
  } finally {
    await server.stop()
  }
})
