import { expect, test } from 'bun:test'
import { CUSTOM_ROLE_SWATCHES, PERM, PERM_ALL, maySayIn, permMaskFromNames, permNamesOf, roomOfText, SYSTEM_ROLES_SEED, WOW_RARITY, canAdminOwnedRoom, canAssignRoleTo, canIn, canManageRole, computeChannelCapabilities, computePlaceCapabilities, isPauseMinutes, isPlaceAdmin, leads, logDetail, mayKickInRoom, mayLift, mayNameRoomMod, memberDisplayRole, outranks, owns, ownsOrAdmin, pauseLeft, roomRoleWord, stepIn, toggledRoleIds, GUEST_TARGET, accessCell, accessWho, mayEditAccess, mayChangeAccess } from './roles'
import type { ChannelOverride } from './protocol'

const heri = { id: 'heri', player: true }
const nora = { id: 'nora', player: true }
const liam = { id: 'liam', player: true }
const lea = { id: 'lea' }
const placeOwner = { id: 'boss', player: true, admin: true }
const placeMod = { id: 'ludus', player: true, mod: true }
const squad = { owner: 'heri', mods: ['nora'] }
const lobby = {}

test('in a room with an owner: the owner, their mods, members, guests', () => {
  expect(stepIn(squad, heri)).toBe('owner')
  expect(stepIn(squad, nora)).toBe('mod')
  expect(stepIn(squad, liam)).toBe('member')
  expect(stepIn(squad, lea)).toBe('guest')
})

test('the place keeps control of a room someone made: its owner owns it, its mods lead it, above its maker', () => {
  const placeAdmin = { id: 'adm', player: true, roleIds: ['admin'] }
  expect(stepIn(squad, placeOwner)).toBe('owner')
  expect(stepIn(squad, placeMod)).toBe('mod')
  expect(stepIn(squad, placeAdmin)).toBe('mod')
  expect(leads(squad, placeMod)).toBe(true)
  for (const staff of [placeOwner, placeMod, placeAdmin]) {
    // Above the room's maker and its mods, and never acted on by them.
    expect(outranks(squad, staff, heri)).toBe(true)
    expect(outranks(squad, staff, nora)).toBe(true)
    expect(outranks(squad, heri, staff)).toBe(false)
    expect(outranks(squad, nora, staff)).toBe(false)
    expect(mayKickInRoom(squad, heri, staff, true)).toBe(false)
  }
  // Among themselves, as in the place: a mod never acts on a mod nor on the owner.
  expect(outranks(squad, placeOwner, placeMod)).toBe(true)
  expect(outranks(squad, placeMod, placeOwner)).toBe(false)
  expect(outranks(squad, placeMod, { id: 'm2', player: true, mod: true })).toBe(false)
  // A role of the place that moderates counts as staff there too, with its rights kept.
  const roles = [{ id: 'guard', name: 'Guard', color: '#2E90FF', position: 50, hoist: false, perms: PERM.TIMEOUT_BAN | PERM.MANAGE_MESSAGES }, { id: 'member', name: 'Member', color: '#FFFFFF', position: 0, hoist: false, perms: PERM.SEND_MESSAGES, isDefault: true as const }]
  const guard = { id: 'g', player: true, roleIds: ['guard'] }
  expect(outranks(squad, guard, heri, roles)).toBe(true)
  expect(outranks(squad, heri, guard, roles)).toBe(false)
  expect(canIn(guard, { id: 'c', ...squad }, PERM.MANAGE_MESSAGES, roles)).toBe(true)
})

test('a Platform Owner has full owner rights in any room and is protected from room mods and room owners', () => {
  const ayk = { id: 'ayk', player: true, platformOwner: true }
  const mat = { id: 'mat', player: true }
  expect(stepIn(squad, ayk)).toBe('owner')
  expect(owns(squad, ayk)).toBe(true)
  expect(leads(squad, ayk)).toBe(true)
  expect(mayNameRoomMod(squad, ayk, liam)).toBe(true)
  expect(outranks(squad, ayk, nora)).toBe(true)
  expect(outranks(squad, ayk, liam)).toBe(true)
  expect(outranks(squad, nora, ayk)).toBe(false)
  expect(outranks(squad, heri, ayk)).toBe(false)
  // Non-owner team member has no moderation step in another user's room.
  expect(stepIn(squad, mat)).toBe('member')
  expect(leads(squad, mat)).toBe(false)
})

test('a room with no owner is led by the place: its owner and its mods', () => {
  expect(stepIn(lobby, placeOwner)).toBe('owner')
  expect(stepIn(lobby, placeMod)).toBe('mod')
  expect(stepIn(null, placeOwner)).toBe('owner')
  expect(stepIn(lobby, heri)).toBe('member')
})

test('a mod acts on members and guests, never on a mod nor on the owner', () => {
  const room = { owner: 'heri', mods: ['nora', 'tom'] }
  expect(outranks(room, nora, liam)).toBe(true)
  expect(outranks(room, nora, lea)).toBe(true)
  expect(outranks(room, nora, { id: 'tom', player: true })).toBe(false)
  expect(outranks(room, nora, heri)).toBe(false)
  expect(outranks(room, heri, nora)).toBe(true)
  expect(outranks(room, heri, heri)).toBe(false)
  expect(outranks(room, liam, lea)).toBe(false)
})

test('only the owner owns', () => {
  expect(owns(squad, heri)).toBe(true)
  expect(owns(squad, nora)).toBe(false)
  expect(owns(lobby, placeOwner)).toBe(true)
})

test('a pause lasts 10 min, 1 h, 1 day or 1 week, nothing else', () => {
  expect([10, 60, 1440, 10080].every(isPauseMinutes)).toBe(true)
  expect(isPauseMinutes(5)).toBe(false)
  expect(isPauseMinutes('10')).toBe(false)
})

test('a ban is lifted by the owner or any moderator who leads there', () => {
  expect(mayLift(squad, heri, 'nora')).toBe(true)
  expect(mayLift(squad, nora, 'nora')).toBe(true)
  expect(mayLift(squad, nora, 'heri')).toBe(true)
  expect(mayLift(squad, nora, undefined)).toBe(true)
  expect(mayLift(squad, liam, 'liam')).toBe(false)
  expect(mayLift(squad, lea, 'lea')).toBe(false)
})

test('a room names mods of its own only when it has an owner, and never twice the same lead', () => {
  const owner = { id: 'ada', player: true }
  const placeLead = { id: 'lead', admin: true, player: true }
  const placeMod = { id: 'mod', mod: true, player: true }
  const someone = { id: 'zoe', player: true }
  const owned = { owner: 'ada', mods: [] as string[] }
  expect(mayNameRoomMod(owned, owner, someone)).toBe(true)
  expect(mayNameRoomMod(owned, owner, owner)).toBe(false)
  expect(mayNameRoomMod(owned, placeLead, someone)).toBe(true)
  expect(mayNameRoomMod(owned, placeMod, someone)).toBe(false)
  expect(mayNameRoomMod(owned, owner, { id: 'bot-1', bot: true })).toBe(false)
  // No owner (the Lobby, a room of a server of one's own): its leads are the place's, named from the place.
  const unowned = { mods: [] as string[] }
  expect(mayNameRoomMod(unowned, placeLead, someone)).toBe(false)
  expect(mayNameRoomMod(unowned, placeLead, placeMod)).toBe(false)
})

test('the moderation log says its details in words, never a bare « (10) »', () => {
  expect(logDetail('pause', '10', 'fr')).toBe(' · 10 min')
  expect(logDetail('pause', '60', 'fr')).toBe(' · 1 h')
  expect(logDetail('pause', '10080', 'en')).toBe(' · 7 d')
  expect(logDetail('ban', '3', 'fr')).toBe(' · 3 messages effacés')
  expect(logDetail('ban', '1', 'en')).toBe(' · 1 message wiped')
  expect(logDetail('slow', '30', 'fr')).toBe(' · 30 s')
  expect(logDetail('slow', '0', 'en')).toBe(' · Off')
  expect(logDetail('delete', 'salut', 'fr')).toBe(' · « salut »')
  expect(logDetail('kick', undefined, 'fr')).toBe('')
})

test('a pause says its time left as the desktop app does, rounded up', () => {
  expect(pauseLeft(59 * 60_000 - 1000, 'fr')).toBe('59 min')
  expect(pauseLeft(1000, 'fr')).toBe('1 min')
  expect(pauseLeft(3 * 3600_000, 'en')).toBe('3 h')
  expect(pauseLeft(6 * 86400_000, 'fr')).toBe('6 j')
})

test('free voice kick allows signed-in peers in the same call unless modKickOnly is enabled', () => {
  const openRoom = { owner: 'heri', mods: ['nora', 'tom'] }
  const lockedRoom = { owner: 'heri', mods: ['nora', 'tom'], modKickOnly: true as const }
  const tom = { id: 'tom', player: true }
  const boss2 = { id: 'boss2', player: true, admin: true }
  // Open room in same voice: member -> member allowed; never one's equal or better who leads (owner, mods, place staff)
  expect(mayKickInRoom(openRoom, liam, { id: 'kim', player: true }, true)).toBe(true)
  expect(mayKickInRoom(openRoom, liam, heri, true)).toBe(false)
  expect(mayKickInRoom(openRoom, nora, tom, true)).toBe(false)
  expect(mayKickInRoom(openRoom, liam, nora, true)).toBe(false)
  expect(mayKickInRoom(lobby, placeOwner, boss2, true)).toBe(false)
  expect(mayKickInRoom(lobby, liam, placeMod, true)).toBe(false)
  expect(mayKickInRoom(openRoom, liam, placeMod, true)).toBe(false)
  expect(mayKickInRoom(openRoom, liam, placeOwner, true)).toBe(false)
  // Outside voice: only outranking moderation kicks work
  expect(mayKickInRoom(openRoom, liam, heri, false)).toBe(false)
  expect(mayKickInRoom(openRoom, heri, liam, false)).toBe(true)
  // Guests, self, and bots are never allowed
  expect(mayKickInRoom(openRoom, lea, liam, true)).toBe(false)
  expect(mayKickInRoom(openRoom, liam, liam, true)).toBe(false)
  expect(mayKickInRoom(openRoom, heri, { id: 'bot-1', bot: true }, true)).toBe(false)
  // Locked room (modKickOnly): only outranking kicks work even in same voice
  expect(mayKickInRoom(lockedRoom, liam, heri, true)).toBe(false)
  expect(mayKickInRoom(lockedRoom, nora, tom, true)).toBe(false)
  expect(mayKickInRoom(lockedRoom, nora, liam, true)).toBe(true)
  expect(mayKickInRoom(lockedRoom, heri, nora, true)).toBe(true)
})

test('WoW rarity palette matches exact calibrated hexes and display priority', () => {
  expect(WOW_RARITY.legendary.hex).toBe('#FF8000')
  expect(WOW_RARITY.epic.hex).toBe('#B557FF')
  expect(WOW_RARITY.rare.hex).toBe('#2E90FF')
  expect(WOW_RARITY.uncommon.hex).toBe('#1EFF00')
  expect(WOW_RARITY.common.hex).toBe('#FFFFFF')
  expect(WOW_RARITY.poor.hex).toBe('#9D9D9D')
  expect(CUSTOM_ROLE_SWATCHES.map((s) => s.label)).toEqual(['Uncommon', 'Artifact', 'Heirloom', 'Mythic', 'Rose', 'Ambre', 'Jade', 'Acier'])

  const roles = [
    ...SYSTEM_ROLES_SEED,
    { id: 'guild', name: 'Guilde', color: '#1EFF00', badge: 'GUILDE', position: 30, hoist: true, perms: PERM.SEND_MESSAGES },
  ]
  expect(memberDisplayRole({ id: 'o', admin: true, player: true }, roles)).toMatchObject({ color: '#FF8000', icon: 'crown' })
  expect(memberDisplayRole({ id: 'po', admin: false, mod: true, platformOwner: true, roleIds: ['mod'], player: true }, roles)).toMatchObject({ id: 'owner', color: '#FF8000', icon: 'crown', position: 100 })
  expect(memberDisplayRole({ id: 'a', player: true, roleIds: ['admin', 'guild'] }, roles)).toMatchObject({ color: '#B557FF', icon: 'shield' })
  expect(memberDisplayRole({ id: 'm', player: true, roleIds: ['mod', 'guild'] }, roles)).toMatchObject({ color: '#2E90FF', badge: 'MOD' })
  expect(memberDisplayRole({ id: 'g', player: true, roleIds: ['guild'] }, roles)).toMatchObject({ color: '#1EFF00', badge: 'GUILDE', hoist: true })
  expect(memberDisplayRole({ id: 'u', player: true }, roles)).toMatchObject({ color: '#FFFFFF', badge: '', hoist: false })
  expect(memberDisplayRole({ id: 'x', player: false }, roles)).toMatchObject({ color: '#9D9D9D', badge: 'INVITÉ' })
})

test('canIn enforces deterministic 4-step rule and hierarchy guardrails', () => {
  const roles = [
    ...SYSTEM_ROLES_SEED,
    { id: 'guild', name: 'Guilde', color: '#1EFF00', position: 30, hoist: true, perms: PERM.SEND_MESSAGES | PERM.CONNECT_SPEAK },
    { id: 'empty', name: 'MutedRole', color: '#94A3B8', position: 10, hoist: false, perms: 0 },
  ]
  const owner = { id: 'o', admin: true, player: true }
  const adm = { id: 'a', player: true, roleIds: ['admin'] }
  const mod = { id: 'm', player: true, roleIds: ['mod'] }
  const guilder = { id: 'g', player: true, roleIds: ['guild'] }
  const user = { id: 'u', player: true }

  // Deny beats allow; owner always bypasses deny on unowned channels.
  const ch = {
    id: 'c1',
    overrides: [
      { targetKind: 'role' as const, targetId: 'guild', allow: PERM.SEND_MESSAGES, deny: 0 },
      { targetKind: 'member' as const, targetId: 'g', allow: 0, deny: PERM.SEND_MESSAGES },
      { targetKind: 'role' as const, targetId: 'member', allow: 0, deny: PERM.SEND_MESSAGES },
    ],
  }
  expect(canIn(owner, ch, PERM.SEND_MESSAGES, roles)).toBe(true)
  expect(canIn(guilder, ch, PERM.SEND_MESSAGES, roles)).toBe(false)
  expect(canIn(user, ch, PERM.SEND_MESSAGES, roles)).toBe(false)

  // On a key, as before « Accès »: the key, or a role or a person ticked « Voir »; unticked stays out, key or not.
  const view = PERM.VIEW_CHANNEL
  const priv = {
    id: 'p1',
    access: 'key' as const,
    keys: ['k', 'shut', 'gst'],
    overrides: [
      { targetKind: 'role' as const, targetId: 'guild', allow: view, deny: 0 },
      { targetKind: 'member' as const, targetId: 'friend', allow: view, deny: 0 },
      { targetKind: 'member' as const, targetId: 'shut', allow: 0, deny: view },
      { targetKind: 'role' as const, targetId: GUEST_TARGET, allow: 0, deny: view },
    ],
  }
  expect(canIn(guilder, priv, view, roles)).toBe(true)
  expect(canIn({ id: 'friend', player: true }, priv, view, roles)).toBe(true)
  expect(canIn(user, priv, view, roles)).toBe(false)
  expect(canIn({ id: 'k', player: true }, priv, view, roles)).toBe(true)
  expect(canIn({ id: 'shut', player: true }, priv, view, roles)).toBe(false)
  expect(canIn({ id: 'gst', player: false }, priv, view, roles)).toBe(false)
  expect(canIn({ id: 'gst', player: false }, { ...priv, overrides: [] }, view, roles)).toBe(true)
  expect(accessCell(priv, roles, 'guild', view)).toBe(true)
  expect(accessCell(priv, roles, 'member', view)).toBe(false)
  expect(accessCell(priv, roles, GUEST_TARGET, view)).toBe(false)
  expect(accessCell({ ...priv, overrides: [] }, roles, GUEST_TARGET, view)).toBe(true)
  const boss = { id: 'b', player: true, admin: true }
  expect(mayChangeAccess(boss, priv, roles, { kind: 'bits', target: { role: GUEST_TARGET }, bits: view })).toBe(true)
  expect(mayChangeAccess(boss, priv, roles, { kind: 'bits', target: { role: 'guild' }, bits: view })).toBe(true)
  expect(mayChangeAccess(boss, { ...priv, access: 'roles' }, roles, { kind: 'bits', target: { role: GUEST_TARGET }, bits: view })).toBe(false)

  // Empty 0-bit default role does not silently fall back to DEFAULT_MEMBER_PERMS.
  const strippedRoles = roles.map((r) => (r.id === 'member' ? { ...r, perms: 0 } : r))
  expect(canIn(user, { id: 'c2' }, PERM.SEND_MESSAGES, strippedRoles)).toBe(false)

  // In a user-owned hub room the server's mods keep their moderation rights (20 Dec. 2026).
  const owned = { id: 'h1', owner: 'u' }
  expect(canIn(mod, owned, PERM.MODERATE_VOICE, roles)).toBe(true)
  expect(canIn(mod, owned, PERM.MANAGE_MESSAGES, roles)).toBe(true)
  expect(canIn({ id: 'x', player: true }, owned, PERM.MANAGE_MESSAGES, roles)).toBe(false)
  expect(canIn(user, owned, PERM.MODERATE_VOICE, roles)).toBe(true)

  // Hierarchy: Admin (80) outranks Mod (60), cannot manage Owner (100) or Admin (80).
  expect(outranks(null, adm, mod, roles)).toBe(true)
  expect(outranks(null, mod, adm, roles)).toBe(false)
  expect(canManageRole(adm, roles.find((r) => r.id === 'mod')!, roles)).toBe(true)
  expect(canManageRole(adm, roles.find((r) => r.id === 'admin')!, roles)).toBe(false)
  expect(canManageRole(adm, roles.find((r) => r.id === 'owner')!, roles)).toBe(false)
  expect(canManageRole(owner, roles.find((r) => r.id === 'admin')!, roles)).toBe(true)
  expect(canManageRole(owner, roles.find((r) => r.id === 'owner')!, roles)).toBe(false)

  // Cosmetic role at high position (e.g. after reorder) never gains moderation power without mod perms.
  const highCosmetic = [...roles, { id: 'vip', name: 'VIP', color: '#E6CC80', position: 75, hoist: false, perms: PERM.SEND_MESSAGES }]
  expect(outranks(null, { id: 'v', player: true, roleIds: ['vip'] }, user, highCosmetic)).toBe(false)

  // Bots keep mod-level protection against mods when role hierarchy is evaluated.
  expect(outranks(null, mod, { id: 'bot-1', bot: true }, roles)).toBe(false)

  // Place Admin & ownsOrAdmin match server placeAdmin: full admin on unowned rooms, never hijacking user-owned rooms.
  const peerAdm = { id: 'a2', player: true, roleIds: ['admin'] }
  expect(isPlaceAdmin(owner)).toBe(true)
  expect(isPlaceAdmin(adm)).toBe(true)
  expect(isPlaceAdmin(mod)).toBe(false)
  expect(isPlaceAdmin(user)).toBe(false)
  expect(ownsOrAdmin(lobby, adm)).toBe(true)
  expect(ownsOrAdmin(lobby, mod)).toBe(false)
  expect(ownsOrAdmin(owned, adm)).toBe(false)
  expect(ownsOrAdmin(owned, user)).toBe(true)
  expect(outranks(null, adm, peerAdm, roles)).toBe(false)
  expect(outranks(null, adm, owner, roles)).toBe(false)
  expect(outranks(null, owner, adm, roles)).toBe(true)

  // System Admin bypasses @member channel deny overrides (e.g. ATTACH_FILES / PIN_MESSAGES / MANAGE_MESSAGES)
  // just like Server Owner, while still respecting VIEW_CHANNEL privacy on key-locked member rooms.
  const restricted = {
    id: 'c-rest',
    overrides: [
      { targetKind: 'role' as const, targetId: 'member', allow: 0, deny: PERM.ATTACH_FILES | PERM.PIN_MESSAGES | PERM.MANAGE_MESSAGES | PERM.MODERATE_VOICE | PERM.TIMEOUT_BAN },
    ],
  }
  expect(canIn(adm, restricted, PERM.ATTACH_FILES, roles)).toBe(true)
  expect(canIn(adm, restricted, PERM.PIN_MESSAGES, roles)).toBe(true)
  expect(canIn(adm, restricted, PERM.MANAGE_MESSAGES, roles)).toBe(true)
  expect(canIn(adm, restricted, PERM.MODERATE_VOICE, roles)).toBe(true)
  expect(canIn(adm, restricted, PERM.TIMEOUT_BAN, roles)).toBe(true)
  expect(canIn(user, restricted, PERM.ATTACH_FILES, roles)).toBe(false)
  const lockedMemberRoom = { id: 'lm1', owner: 'u', access: 'key' as const, keys: ['u'] }
  expect(canIn(adm, lockedMemberRoom, PERM.VIEW_CHANNEL, roles)).toBe(false)

  // System Admin can administer (delete / manage room mods) member-owned and mod-owned rooms,
  // never rooms personally owned by Server Owner or a peer Admin.
  const modOwned = { id: 'mo1', name: 'ModRoom', kind: 'voice' as const, owner: 'm' }
  const ownerOwned = { id: 'oo1', name: 'OwnerRoom', kind: 'voice' as const, owner: 'o' }
  const peerOwned = { id: 'po1', name: 'PeerRoom', kind: 'voice' as const, owner: 'a2' }
  const memberOwned = { id: 'uo1', name: 'UserRoom', kind: 'voice' as const, owner: 'u' }
  expect(canAdminOwnedRoom(memberOwned, adm, user, roles)).toBe(true)
  expect(canAdminOwnedRoom(modOwned, adm, mod, roles)).toBe(true)
  expect(canAdminOwnedRoom(ownerOwned, adm, owner, roles)).toBe(false)
  expect(canAdminOwnedRoom(peerOwned, adm, peerAdm, roles)).toBe(false)
  expect(mayNameRoomMod(memberOwned, adm, guilder, user, roles)).toBe(true)
  expect(mayNameRoomMod(ownerOwned, adm, guilder, owner, roles)).toBe(false)
  const adminPlaceCaps = computePlaceCapabilities(adm, { openHub: false, hubStaff: false, isRealOwner: false, roles })
  expect(adminPlaceCaps.deleteServer).toBe(false)
  expect(adminPlaceCaps.transferServer).toBe(false)
  expect(adminPlaceCaps.manageServer).toBe(true)
  const uoCaps = computeChannelCapabilities(adm, memberOwned, { openHub: false, hubStaff: false, isRealOwner: false, isAfk: false, textChannelCount: 2, roles, placeCaps: adminPlaceCaps, roomOwner: user })
  expect(uoCaps.delete).toBe(true)
  expect(uoCaps.manageRoomMods).toBe(true)
  const ooCaps = computeChannelCapabilities(adm, ownerOwned, { openHub: false, hubStaff: false, isRealOwner: false, isAfk: false, textChannelCount: 2, roles, placeCaps: adminPlaceCaps, roomOwner: owner })
  expect(ooCaps.delete).toBe(false)
  expect(ooCaps.manageRoomMods).toBe(false)
  const poCaps = computeChannelCapabilities(adm, peerOwned, { openHub: false, hubStaff: false, isRealOwner: false, isAfk: false, textChannelCount: 2, roles, placeCaps: adminPlaceCaps, roomOwner: peerAdm })
  expect(poCaps.delete).toBe(false)
  expect(poCaps.manageRoomMods).toBe(false)
})

test('on a server, whoever made a room reads creator and the server owner stays the one owner', () => {
  const made = { owner: 'castella', mods: [] }
  expect(roomRoleWord(made, { id: 'castella', player: true })).toBe('creator')
  expect(roomRoleWord(made, { id: 'ayk', player: true, platformOwner: true })).toBe('owner')
  expect(roomRoleWord(made, { id: 'lea', player: true })).toBe('member')
  // A server of one's own: no room has an owner, its owner is « Propriétaire » as before.
  expect(roomRoleWord({ mods: [] }, { id: 'boss', player: true, admin: true })).toBe('owner')
  // The server's owner who makes a room there is still « Propriétaire » first.
  expect(roomRoleWord({ owner: 'ayk', mods: [] }, { id: 'ayk', player: true, platformOwner: true })).toBe('owner')
  expect(roomRoleWord({ owner: 'boss', mods: [] }, { id: 'boss', player: true, admin: true })).toBe('owner')
  expect(roomRoleWord({ owner: 'boss', mods: [] }, { id: 'boss', player: true, roleIds: ['owner'] })).toBe('owner')
})

test('text channels are never owned by a voice room, even if a legacy textId or same name exists', () => {
  const lounge = { id: 'v1', kind: 'voice' as const, name: 'Lounge', textId: 't1' }
  const text = { id: 't1', kind: 'text' as const, name: 'lounge' }
  const sameName = { id: 't2', kind: 'text' as const, name: 'Lounge' }
  const hall = { id: 'v2', kind: 'voice' as const, name: 'Hall' }
  const channels = [lounge, text, sameName, hall]
  expect(roomOfText(channels, text)).toBeNull()
  expect(roomOfText(channels, sameName)).toBeNull()
  expect(roomOfText(channels, hall)).toBe(hall)
})

test('one may say in a room as the composer and the server see it: readonly, paused, write and files rights', () => {
  const member = { id: 'm', roleIds: ['member'], player: true }
  const room = { id: 'r', owner: 'ayk' }
  expect(maySayIn(member, room, SYSTEM_ROLES_SEED, { paused: false, files: false })).toBe(true)
  expect(maySayIn(member, { ...room, readonly: true as const }, SYSTEM_ROLES_SEED, { paused: false, files: false })).toBe(false)
  expect(maySayIn(member, room, SYSTEM_ROLES_SEED, { paused: true, files: false })).toBe(false)
  const noSay = { ...room, overrides: [{ targetKind: 'role' as const, targetId: 'member', allow: 0, deny: PERM.SEND_MESSAGES }] }
  expect(maySayIn(member, noSay, SYSTEM_ROLES_SEED, { paused: false, files: false })).toBe(false)
  const noFiles = { ...room, overrides: [{ targetKind: 'role' as const, targetId: 'member', allow: 0, deny: PERM.ATTACH_FILES }] }
  expect(maySayIn(member, noFiles, SYSTEM_ROLES_SEED, { paused: false, files: false })).toBe(true)
  expect(maySayIn(member, noFiles, SYSTEM_ROLES_SEED, { paused: false, files: true })).toBe(false)
  expect(maySayIn(undefined, room, SYSTEM_ROLES_SEED, { paused: false, files: false })).toBe(false)
})

test('the « Accès » grid reads what each role, and the guests, may do in a room, as canIn decides it', () => {
  const roles = [
    ...SYSTEM_ROLES_SEED,
    { id: 'guild', name: 'Guilde', color: '#1EFF00', position: 30, hoist: true, perms: PERM.SEND_MESSAGES },
  ]
  const open = { id: 'h', name: 'Hangout', kind: 'voice' as const, overrides: [] as ChannelOverride[] }
  const cells = (room: Parameters<typeof accessCell>[0], target: string) => [PERM.VIEW_CHANNEL, PERM.SEND_MESSAGES, PERM.CONNECT_SPEAK, PERM.STREAM_VIDEO].map((bit) => accessCell(room, roles, target, bit))
  expect(accessWho(open)).toBe('all')
  for (const target of ['member', 'mod', 'admin', 'guild', GUEST_TARGET]) expect(cells(open, target)).toEqual([true, true, true, true])
  // Castella's Hangout: guests talk but neither write nor share; a Staff room only the mods see.
  const hangout = { ...open, overrides: [{ targetKind: 'role' as const, targetId: GUEST_TARGET, allow: 0, deny: PERM.SEND_MESSAGES | PERM.STREAM_VIDEO }] }
  expect(cells(hangout, GUEST_TARGET)).toEqual([true, false, true, false])
  expect(cells(hangout, 'member')).toEqual([true, true, true, true])
  const guest = { id: 'x', player: false }
  expect(canIn(guest, hangout, PERM.SEND_MESSAGES, roles)).toBe(false)
  expect(canIn(guest, hangout, PERM.CONNECT_SPEAK, roles)).toBe(true)
  expect(canIn({ id: 'u', player: true }, hangout, PERM.SEND_MESSAGES, roles)).toBe(true)
  // « Rôles choisis » is a mode of the room (M1): nobody ticked sees it but the staff (M2), never a guest.
  const staff = { ...open, access: 'roles' as const, overrides: [] as ChannelOverride[] }
  expect(accessWho(staff)).toBe('roles')
  expect(cells(staff, 'member')[0]).toBe(false)
  expect(cells(staff, 'guild')[0]).toBe(false)
  expect(cells(staff, 'mod')).toEqual([true, true, true, true])
  expect(cells(staff, GUEST_TARGET)[0]).toBe(false)
  const guildRoom = { ...staff, overrides: [{ targetKind: 'role' as const, targetId: 'guild', allow: PERM.VIEW_CHANNEL, deny: 0 }] }
  expect(cells(guildRoom, 'guild')[0]).toBe(true)
  expect(canIn({ id: 'g', player: true, roleIds: ['guild'] }, guildRoom, PERM.VIEW_CHANNEL, roles)).toBe(true)
  expect(canIn({ id: 'u', player: true }, guildRoom, PERM.VIEW_CHANNEL, roles)).toBe(false)
  // A key room: the staff come in, the others with the key; an old announcement room: only the staff write.
  expect(accessWho({ ...open, access: 'key' })).toBe('key')
  expect(cells({ ...open, access: 'key' }, 'member')[0]).toBe(false)
  expect(cells({ ...open, access: 'key' }, 'mod')[0]).toBe(true)
  expect(cells({ ...open, readonly: true }, 'member')[1]).toBe(false)
  expect(cells({ ...open, readonly: true }, 'mod')[1]).toBe(true)
})

test('an admin always opens a room\'s « Accès », « Gérer les salons » or not', () => {
  const roles = SYSTEM_ROLES_SEED.map((r) => (r.id === 'admin' ? { ...r, perms: r.perms & ~PERM.MANAGE_CHANNELS } : r))
  const admin = { id: 'a', player: true, roleIds: ['admin'] }
  expect(mayEditAccess(admin, { mods: [] }, roles)).toBe(true)
  expect(mayEditAccess({ id: 'u', player: true }, { mods: [] }, roles)).toBe(false)
})

test('permNamesOf and permMaskFromNames round-trip all 13 server role permissions and reject unknown names', () => {
  const allNames = permNamesOf(PERM_ALL)
  expect(allNames.length).toBe(13)
  expect(allNames).toContain('timeout')
  expect(permMaskFromNames(allNames)).toBe(PERM_ALL)
  expect(permMaskFromNames(['MANAGE_CHANNELS', '  moderate_voice ', 'timeout'])).toBe(PERM.MANAGE_CHANNELS | PERM.MODERATE_VOICE | PERM.TIMEOUT)
  expect(permMaskFromNames(['manage_channels', 'nonexistent_perm'])).toBeNull()
  expect(permMaskFromNames([123])).toBeNull()
})

test('a room someone made: its maker says who comes in, its maker and their mods hold its keys, never the hub’s staff', () => {
  const roles = SYSTEM_ROLES_SEED
  const made = { id: 'r1', owner: 'liam', mods: ['tom'] }
  const liam = { id: 'liam', player: true }
  const tom = { id: 'tom', player: true }
  const hubOwner = { id: 'lea', player: true, admin: true }
  const hubMod = { id: 'nora', player: true, roleIds: ['mod'] }
  expect(mayChangeAccess(liam, made, roles, { kind: 'who' })).toBe(true)
  expect(mayChangeAccess(liam, made, roles, { kind: 'key', rank: 0 })).toBe(true)
  expect(mayChangeAccess(tom, made, roles, { kind: 'key', rank: -Infinity })).toBe(true)
  expect(mayChangeAccess(tom, made, roles, { kind: 'who' })).toBe(false)
  expect(mayChangeAccess(hubOwner, made, roles, { kind: 'who' })).toBe(false)
  expect(mayChangeAccess(hubOwner, made, roles, { kind: 'key', rank: 0 })).toBe(false)
  expect(mayChangeAccess(hubMod, made, roles, { kind: 'key', rank: 0 })).toBe(false)
})

test('canAssignRoleTo enforces role hierarchy, active non-bot targets, and self-edit safety', () => {
  const roles: typeof SYSTEM_ROLES_SEED = [
    ...SYSTEM_ROLES_SEED,
    { id: 'helper', name: 'Helper', color: '#00CCFF', badge: '', icon: '', position: 40, hoist: false, perms: PERM.MANAGE_ROLES | PERM.SEND_MESSAGES },
    { id: 'vip', name: 'VIP', color: '#E6CC80', badge: 'VIP', icon: '', position: 20, hoist: false, perms: PERM.SEND_MESSAGES | PERM.PIN_MESSAGES },
  ]
  const rOwner = roles.find((r) => r.id === 'owner')!
  const rAdmin = roles.find((r) => r.id === 'admin')!
  const rMod = roles.find((r) => r.id === 'mod')!
  const rHelper = roles.find((r) => r.id === 'helper')!
  const rVip = roles.find((r) => r.id === 'vip')!
  const rMember = roles.find((r) => r.id === 'member')!

  const owner = { id: 'o', player: true, admin: true, roleIds: ['owner'] }
  const adm1 = { id: 'a1', player: true, roleIds: ['admin'] }
  const adm2 = { id: 'a2', player: true, roleIds: ['admin'] }
  const mod = { id: 'm1', player: true, roleIds: ['mod'] }
  const helper = { id: 'h1', player: true, roleIds: ['helper'] }
  const user = { id: 'u1', player: true }
  const bot = { id: 'b1', player: false, bot: true }
  const left = { id: 'l1', player: true, left: true }
  const banned = { id: 'x1', player: true, banned: true }
  const guest = { id: 'g1', player: false }

  // Owner assigns any non-owner, non-default role to active non-bot members.
  expect(canAssignRoleTo(owner, mod, rAdmin, roles)).toBe(true)
  expect(canAssignRoleTo(owner, user, rMod, roles)).toBe(true)
  expect(canAssignRoleTo(owner, owner, rVip, roles)).toBe(true)
  expect(canAssignRoleTo(owner, user, rOwner, roles)).toBe(false)
  expect(canAssignRoleTo(owner, user, rMember, roles)).toBe(false)
  expect(canAssignRoleTo(owner, bot, rMod, roles)).toBe(false)
  expect(canAssignRoleTo(owner, left, rMod, roles)).toBe(false)
  expect(canAssignRoleTo(owner, banned, rMod, roles)).toBe(false)
  expect(canAssignRoleTo(owner, guest, rMod, roles)).toBe(false)
  // Existing roles can still be revoked from departed/banned/guest members, never granted anew.
  expect(canAssignRoleTo(owner, { ...left, roleIds: ['mod'] }, rMod, roles)).toBe(true)
  expect(canAssignRoleTo(owner, { ...banned, roleIds: ['admin'] }, rAdmin, roles)).toBe(true)
  expect(canAssignRoleTo(owner, { ...guest, roleIds: ['vip'] }, rVip, roles)).toBe(true)

  // Admin assigns roles strictly below Admin, only to members strictly below Admin (or safe self-toggle).
  expect(canAssignRoleTo(adm1, user, rMod, roles)).toBe(true)
  expect(canAssignRoleTo(adm1, mod, rVip, roles)).toBe(true)
  expect(canAssignRoleTo(adm1, user, rAdmin, roles)).toBe(false)
  expect(canAssignRoleTo(adm1, owner, rMod, roles)).toBe(false)
  expect(canAssignRoleTo(adm1, adm2, rMod, roles)).toBe(false)
  expect(canAssignRoleTo(adm1, adm1, rVip, roles)).toBe(true)

  // Mod without MANAGE_ROLES and regular users cannot assign anything.
  expect(canAssignRoleTo(mod, user, rVip, roles)).toBe(false)
  expect(canAssignRoleTo(user, mod, rVip, roles)).toBe(false)
  expect(canAssignRoleTo(null, user, rVip, roles)).toBe(false)

  // Role manager below Mod can assign lower roles to lower members, cannot self-escalate via VIP's PIN_MESSAGES.
  expect(canAssignRoleTo(helper, user, rVip, roles)).toBe(true)
  expect(canAssignRoleTo(helper, mod, rVip, roles)).toBe(false)
  expect(canAssignRoleTo(helper, helper, rHelper, roles)).toBe(false)
  expect(canAssignRoleTo(helper, helper, rVip, roles)).toBe(false)

  // toggledRoleIds handles legacy mod flag and toggles cleanly.
  expect(toggledRoleIds({ mod: true }, 'admin')).toEqual(['mod', 'admin'])
  expect(toggledRoleIds({ roleIds: ['mod', 'admin'] }, 'admin')).toEqual(['mod'])
})

test('computeChannelCapabilities exposes speak matching CONNECT_SPEAK, micLocked, and AFK', () => {
  const roles = SYSTEM_ROLES_SEED
  const member = { id: 'm1', player: true, roleIds: ['member'] }
  const ctx = { openHub: false, hubStaff: false, isRealOwner: false, isAfk: false, textChannelCount: 1, roles }
  const voiceRoom = { id: 'v1', name: 'Lobby', kind: 'voice' as const }
  expect(computeChannelCapabilities(member, voiceRoom, ctx).speak).toBe(true)
  expect(computeChannelCapabilities(member, { ...voiceRoom, micLocked: true }, ctx).speak).toBe(false)
  expect(computeChannelCapabilities(member, voiceRoom, { ...ctx, isAfk: true }).speak).toBe(false)
  const noSpeak = { ...voiceRoom, overrides: [{ targetKind: 'role' as const, targetId: 'member', allow: 0, deny: PERM.CONNECT_SPEAK }] }
  expect(computeChannelCapabilities(member, noSpeak, ctx).speak).toBe(false)
  expect(computeChannelCapabilities(member, { id: 't1', name: 'general', kind: 'text' as const }, ctx).speak).toBe(false)
})

test('blind MANAGE_CHANNELS user cannot edit, rename, delete, or grant keys on an unowned hidden locked channel', () => {
  const chMgrRole = { id: 'chmgr', name: 'ChMgr', color: '#1EFF00', position: 40, hoist: false, perms: PERM.MANAGE_CHANNELS | PERM.SEND_MESSAGES }
  const roles = [...SYSTEM_ROLES_SEED, chMgrRole]
  const mgr = { id: 'u1', player: true, roleIds: ['chmgr'] }
  const locked = { id: 't-secret', name: 'secret', kind: 'text' as const, access: 'key' as const, encrypted: true as const, keys: ['u-other'] }
  const ctx = { openHub: false, hubStaff: false, isRealOwner: false, isAfk: false, textChannelCount: 2, roles }
  const caps = computeChannelCapabilities(mgr, locked, ctx)
  expect(caps.edit).toBe(false)
  expect(caps.rename).toBe(false)
  expect(caps.delete).toBe(false)
  expect(caps.manageAccess).toBe(false)
  expect(mayChangeAccess(mgr, locked, roles, { kind: 'key', rank: 0 })).toBe(false)
})
