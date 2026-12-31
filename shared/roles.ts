import type { Channel, ChannelCapabilities, ChannelOverride, PlaceCapabilities, Role } from './protocol'

/**
 * Who someone is in a room, in five steps (roles-et-moderation, 10 Dec. 2026). The Rooftop team is the fifth, above
 * the others, but it has no step inside a room: it works from /admin, on reports, and bans from all of Rooftop.
 *
 * - owner (Propriétaire): it is theirs. They alone name or remove its mods, give it, close it, delete it.
 * - mod (Modo): keeps it livable: mutes, pauses, kicks, bans, never another mod nor the owner.
 * - member (Membre): has an account; talks, writes, invites.
 * - guest (Invité): came in by a link with a first name, no account.
 *
 * A room with an owner is led by that owner and the mods they named. A room with none (every room of a server of
 * one's own, and the hub's own rooms such as the Lobby) is led by whoever leads the place: its owner (`admin` in the
 * store) and its mods (`mod`). In a room someone made, the place's staff still stand above its maker (20 Dec. 2026).
 */
export type Step = 'owner' | 'mod' | 'member' | 'guest'

export const STEP_RANK: Record<Step, number> = { guest: 0, member: 1, mod: 2, owner: 3 }

/** What a step reads from someone: their id, whether they lead the place, whether they came on an account. */
export interface Someone {
  id: string
  admin?: boolean
  mod?: boolean
  player?: boolean
  bot?: boolean
  platformOwner?: boolean
  roleIds?: string[]
}

/** Someone's step in a room; with no room, in the place itself (its owner and mods). */
export function stepIn(room: Pick<Channel, 'owner' | 'mods'> | null | undefined, who: Someone | null | undefined): Step {
  if (!who) return 'guest'
  if (who.bot) return 'mod'
  // Platform Owner on the shared hub: full owner rights in every room.
  if (who.platformOwner) return 'owner'
  if (room?.owner === who.id) return 'owner'
  // The place's own staff keep their step in every room, the ones people made included (« le propriétaire et les
  // modos gardent le contrôle », 20 Dec. 2026): its owner owns them all, its admins and mods lead them all.
  if (who.admin || who.roleIds?.includes('owner')) return 'owner'
  if (room?.owner && room.mods?.includes(who.id)) return 'mod'
  if (who.mod || who.roleIds?.includes('admin') || who.roleIds?.includes('mod')) return 'mod'
  return who.player ? 'member' : 'guest'
}

/**
 * What a room's member list says of someone. On a server, its owner alone is « Propriétaire », first of all (even in a
 * room they made): whoever else made a room there (the room's own owner, on the hub) reads « Créateur », with the same
 * rights as before. A room handed to someone else reads its new owner « Créateur ».
 */
export const roomRoleWord = (room: Pick<Channel, 'owner' | 'mods'> | null | undefined, who: Someone): Step | 'creator' => {
  const step = stepIn(room, who)
  const ownsServer = who.platformOwner || who.admin || who.roleIds?.includes('owner')
  return step === 'owner' && room?.owner === who.id && !ownsServer ? 'creator' : step
}

/** The owner or one of the mods: who may moderate there. */
export const leads = (room: Pick<Channel, 'owner' | 'mods'> | null | undefined, who: Someone | null | undefined): boolean =>
  STEP_RANK[stepIn(room, who)] >= STEP_RANK.mod

/**
 * R2 « Écrire », the one rule for every way to write (chat, a thread's replies, the feed, the composer): the room's
 * « Écrire » box for them, an announcement room from before the grid included. No room: a conversation, open.
 */
export const mayWriteRoom = (
  room: Pick<Channel, 'id' | 'owner' | 'mods' | 'access' | 'readonly' | 'modKickOnly' | 'keys' | 'overrides'> | null | undefined,
  who: Someone | null | undefined,
  roles: readonly Role[],
  overrides?: readonly ChannelOverride[],
): boolean => !room || canIn(who, room, PERM.SEND_MESSAGES, roles, overrides)

/** The owner alone: names mods, gives, deletes, sets who may come. */
export const owns = (room: Pick<Channel, 'owner' | 'mods'> | null | undefined, who: Someone | null | undefined): boolean =>
  stepIn(room, who) === 'owner'

/**
 * Whether `who` administers the place itself: owner, platform owner, or system `admin` role.
 * Matches `server/place/messages/receive.ts` `placeAdmin` (channels, settings, emojis, webhooks; never delete-server or transfer).
 */
export const isPlaceAdmin = (who: Someone | null | undefined): boolean =>
  owns(null, who) || Boolean(who?.roleIds?.includes(SYSTEM_ROLE_IDS.ADMIN))

/** Whether `who` owns `room`, or administers the place on an unowned room (`server/place/messages/receive.ts` `ownsOrAdmin`). */
export const ownsOrAdmin = (room: Pick<Channel, 'owner' | 'mods'> | null | undefined, who: Someone | null | undefined): boolean =>
  owns(room, who) || (!room?.owner && isPlaceAdmin(who))

/**
 * Whether `actor` has room-owner administrative power on `room` (delete, toggle ephemeral, manage room mods,
 * transfer room, webhooks, legacy readonly/noGuests):
 * - Room owner, Server Owner, Platform Owner, or Place Admin on an unowned server channel (`ownsOrAdmin`).
 * - Place Admin on a member/mod-owned room, strictly below the Admin's rank (never a peer Admin's or Server Owner's room).
 */
export function canAdminOwnedRoom(
  room: Pick<Channel, 'owner' | 'mods'> | null | undefined,
  actor: Someone | null | undefined,
  roomOwner?: Someone | null,
  roles?: readonly Role[],
): boolean {
  if (ownsOrAdmin(room, actor)) return true
  if (!room?.owner || !isPlaceAdmin(actor)) return false
  return !roomOwner || outranks(null, actor, roomOwner, roles)
}

/**
 * Whether `who` made this room or is one of the mods its maker named: the only ones who hold its keys and say who
 * comes in once someone made it, the place's staff included (they may not even see into it, `canIn`).
 */
export const makerOrRoomMod = (room: Pick<Channel, 'owner' | 'mods'> | null | undefined, who: Someone | null | undefined): boolean =>
  !!room?.owner && !!who && (room.owner === who.id || !!room.mods?.includes(who.id))

/**
 * Whether `actor` may name or remove `target` as a mod of this room: its owner, Server Owner, or a Place Admin
 * outranking its maker, in a room that has an owner. A room with no owner is led by the place's own mods.
 */
export const mayNameRoomMod = (
  room: Pick<Channel, 'owner' | 'mods'> | null | undefined,
  actor: Someone | null | undefined,
  target: Someone | null | undefined,
  roomOwner?: Someone | null,
  roles?: readonly Role[],
): boolean =>
  !!room?.owner && !!actor && !!target && canAdminOwnedRoom(room, actor, roomOwner, roles) && actor.id !== target.id && room.owner !== target.id && !target.bot

/**
 * Whether `actor` may act on `target` there (mute, pause, kick, ban, move, rename): a mod at least, above them, never
 * on oneself. A mod never acts on another mod nor on the owner; nobody acts on the owner.
 */
export function outranks(room: Pick<Channel, 'owner' | 'mods'> | null | undefined, actor: Someone | null | undefined, target: Someone | null | undefined, roles?: readonly Role[]): boolean {
  if (!actor || !target || actor.id === target.id) return false
  // In a room someone made, the place's staff stand above its maker and its mods, and rank among themselves as in the
  // place; its maker never acts on them.
  if (room?.owner) {
    const aStaff = placeStaff(actor, roles)
    const tStaff = placeStaff(target, roles)
    if (aStaff && tStaff) return outranks(null, actor, target, roles)
    if (tStaff) return false
    if (aStaff && !target.bot) return true
  }
  if (roles && roles.length > 0 && !room?.owner) {
    const aPos = highestRolePosition(actor, roles)
    const tPos = highestRolePosition(target, roles)
    const hasModPower = Boolean(
      actor.platformOwner
      || actor.admin
      || actor.roleIds?.includes(SYSTEM_ROLE_IDS.OWNER)
      || canIn(actor, null, STAFF_PERMS, roles),
    )
    if (!hasModPower) return false
    return aPos > tPos
  }
  const mine = STEP_RANK[stepIn(room, actor)]
  return mine >= STEP_RANK.mod && mine > STEP_RANK[stepIn(room, target)]
}

/**
 * Whether `actor` may ban `target` from the server itself (private server or shared hub),
 * matching `server/place/messages/moderation.ts` (`moderate` `op: 'ban'`).
 */
export function canBanFromServer(
  actor: Someone | null | undefined,
  target: (Someone & { banned?: boolean }) | null | undefined,
  roles?: readonly Role[],
): boolean {
  if (!actor || !target || actor.id === target.id || target.bot || target.banned) return false
  const canBanPerm = Boolean(actor.platformOwner || actor.admin || canIn(actor, null, PERM.TIMEOUT_BAN, roles ?? []))
  return canBanPerm && outranks(null, actor, target, roles)
}

/**
 * Whether `who` is on the place's staff: its owner, its admins and mods, or a role of the place that moderates. Bots
 * are not. Above any room's maker (`outranks`).
 */
export function placeStaff(who: Someone | null | undefined, roles?: readonly Role[]): boolean {
  if (!who || who.bot) return false
  if (who.platformOwner || who.admin || who.mod) return true
  if (who.roleIds?.some((r) => r === SYSTEM_ROLE_IDS.OWNER || r === SYSTEM_ROLE_IDS.ADMIN || r === SYSTEM_ROLE_IDS.MOD)) return true
  return !!roles?.length && canIn(who, null, STAFF_PERMS, roles)
}

/**
 * Whether `actor` may kick `target` from a voice room:
 * - Moderation kick (`outranks`): always allowed (owner/mod on lower rank, no cooldown).
 * - Fun voice kick: when `!room.modKickOnly`, any signed-in member (never a guest) currently
 *   in the same voice call may kick another participant (never oneself, never a bot).
 */
export function mayKickInRoom(
  room: (Pick<Channel, 'owner' | 'mods'> & { modKickOnly?: true }) | null | undefined,
  actor: Someone | null | undefined,
  target: Someone | null | undefined,
  sameVoice: boolean,
  roles?: readonly Role[],
): boolean {
  if (!room || !actor || !target || actor.id === target.id) return false
  if (target.bot) return false
  if (outranks(room, actor, target, roles)) {
    if (!roles?.length || canIn(actor, room as Parameters<typeof canIn>[1], PERM.MODERATE_VOICE, roles)) return true
  }
  // The fun kick never reaches who leads there, the place's staff, nor anyone above the one kicking.
  if (leads(room, target) || placeStaff(target, roles) || outranks(room, target, actor, roles)) return false
  return sameVoice && !room.modKickOnly && stepIn(room, actor) !== 'guest'
}

/** A ban is lifted by the owner or any moderator who leads there. */
export const mayLift = (room: Pick<Channel, 'owner' | 'mods'> | null | undefined, who: Someone | null | undefined, _by?: string | null | undefined): boolean =>
  leads(room, who)

/** How long a pause lasts, in minutes, and nothing else: 10 min, 1 h, 1 day, 1 week (question 5). */
export const PAUSE_MINUTES = [10, 60, 1440, 10080] as const
export type PauseMinutes = (typeof PAUSE_MINUTES)[number]
export const isPauseMinutes = (raw: unknown): raw is PauseMinutes => (PAUSE_MINUTES as readonly unknown[]).includes(raw)

/** How long a guest stays one without coming back before they need a new link (question 3). */
export const GUEST_AWAY_MS = 7 * 24 * 3600_000

/** How long the moderation log keeps a line, as Reddit does. */
export const MOD_LOG_DAYS = 90

/**
 * The detail of a line of the moderation log, in words after a « · »: a pause's length (« 10 min », « 2 h », « 1 j »),
 * the messages a ban wiped, the slow mode's pace, the start of a deleted message in quotes; '' for none.
 */
export function logDetail(action: string, detail: string | undefined, lang: 'fr' | 'en'): string {
  if (!detail) return ''
  if (action === 'move') return lang === 'fr' ? ` vers ${detail}` : ` to ${detail}`
  const n = Number(detail)
  const whole = /^\d+$/.test(detail)
  let said: string
  if (action === 'pause' && whole) said = n < 60 ? `${n} min` : n < 1440 ? `${Math.ceil(n / 60)} h` : `${Math.ceil(n / 1440)} ${lang === 'fr' ? 'j' : 'd'}`
  else if (action === 'slow' && whole) said = n === 0 ? (lang === 'fr' ? 'Non' : 'Off') : n < 60 ? `${n} s` : `${Math.round(n / 60)} min`
  else if (action === 'ban' && whole) said = lang === 'fr' ? `${n} message${n > 1 ? 's' : ''} effacé${n > 1 ? 's' : ''}` : `${n} message${n > 1 ? 's' : ''} wiped`
  else if (action === 'listen-stop') said = detail
  else if (action === 'region') said = detail === 'auto' ? 'Auto' : detail
  else said = lang === 'fr' ? `« ${detail} »` : `“${detail}”`
  return ` · ${said}`
}

/** A pause's time left, short and rounded up, as the desktop app says it: « 9 min », « 2 h », « 3 j ». */
export function pauseLeft(ms: number, lang: 'fr' | 'en'): string {
  const min = Math.max(1, Math.ceil(ms / 60_000))
  if (min < 60) return `${min} min`
  if (min < 48 * 60) return `${Math.ceil(min / 60)} h`
  return `${Math.ceil(min / 1440)} ${lang === 'fr' ? 'j' : 'd'}`
}

// ============================================================================
// Unified roles, 12-bit (+ view) permission bitmask & WoW rarity palette
// ============================================================================

export const ROLES_MAX = 32
export const ROLE_NAME_MAX = 32
export const ROLE_BADGE_MAX = 10
export const ROLE_COLOR_RE = /^#[0-9A-Fa-f]{6}$/

export const PERM = {
  // General (bits 0..3)
  MANAGE_CHANNELS: 1 << 0,
  MANAGE_ROLES: 1 << 1,
  CREATE_INVITE: 1 << 2,
  VIEW_MOD_LOG: 1 << 3,
  // Text (bits 4..7)
  SEND_MESSAGES: 1 << 4,
  ATTACH_FILES: 1 << 5,
  PIN_MESSAGES: 1 << 6,
  MANAGE_MESSAGES: 1 << 7,
  // Voice & Moderation (bits 8..11 + bit 13)
  CONNECT_SPEAK: 1 << 8,
  STREAM_VIDEO: 1 << 9,
  MODERATE_VOICE: 1 << 10,
  TIMEOUT_BAN: 1 << 11,
  // Channel-level visibility override (bit 12)
  VIEW_CHANNEL: 1 << 12,
  // Separate timeout (pause) permission without permanent ban/remove (bit 13)
  TIMEOUT: 1 << 13,
} as const

/** Canonical server-level permission bits (excludes channel-only `VIEW_CHANNEL` at bit 12). */
export const SERVER_PERM_BITS: readonly number[] = [
  PERM.MANAGE_CHANNELS,
  PERM.MANAGE_ROLES,
  PERM.CREATE_INVITE,
  PERM.VIEW_MOD_LOG,
  PERM.SEND_MESSAGES,
  PERM.ATTACH_FILES,
  PERM.PIN_MESSAGES,
  PERM.MANAGE_MESSAGES,
  PERM.CONNECT_SPEAK,
  PERM.STREAM_VIDEO,
  PERM.MODERATE_VOICE,
  PERM.TIMEOUT,
  PERM.TIMEOUT_BAN,
]
export const PERM_ALL = SERVER_PERM_BITS.reduce((acc, bit) => acc | bit, 0)
export const PERM_ALL_CHANNEL = (1 << 14) - 1
export const isServerPermBit = (bit: number): boolean => (PERM_ALL & bit) !== 0
/** The moderation bits that make a role part of the place's staff (`placeStaff`). */
const STAFF_PERMS = PERM.MODERATE_VOICE | PERM.TIMEOUT | PERM.TIMEOUT_BAN | PERM.MANAGE_ROLES
export const PERM_MOD_ONLY = PERM.MANAGE_CHANNELS | PERM.MANAGE_ROLES | PERM.VIEW_MOD_LOG | PERM.PIN_MESSAGES | PERM.MANAGE_MESSAGES | PERM.MODERATE_VOICE | PERM.TIMEOUT | PERM.TIMEOUT_BAN
export const DEFAULT_MEMBER_PERMS = PERM.CREATE_INVITE | PERM.SEND_MESSAGES | PERM.ATTACH_FILES | PERM.CONNECT_SPEAK | PERM.STREAM_VIDEO
/** Trial Mod: calms and cleans (timeout, voice moderation, delete/pin messages, mod log), with zero ban, server kick, or channel/role edits. */
export const DEFAULT_TRIAL_MOD_PERMS = DEFAULT_MEMBER_PERMS | PERM.VIEW_MOD_LOG | PERM.PIN_MESSAGES | PERM.MANAGE_MESSAGES | PERM.MODERATE_VOICE | PERM.TIMEOUT
export const DEFAULT_MOD_PERMS = DEFAULT_TRIAL_MOD_PERMS | PERM.TIMEOUT_BAN
/** A server's Moderator also manages its channels; a mod of one room alone does not. */
export const DEFAULT_MOD_ROLE_PERMS = DEFAULT_MOD_PERMS | PERM.MANAGE_CHANNELS
export const GUEST_BASE_PERMS = PERM.SEND_MESSAGES | PERM.CONNECT_SPEAK | PERM.STREAM_VIDEO
export const ROOM_MOD_OVERRIDE_ALLOW = PERM.SEND_MESSAGES | PERM.PIN_MESSAGES | PERM.MANAGE_MESSAGES | PERM.CONNECT_SPEAK | PERM.MODERATE_VOICE | PERM.TIMEOUT | PERM.TIMEOUT_BAN | PERM.VIEW_CHANNEL

export const SYSTEM_ROLE_IDS = {
  OWNER: 'owner',
  ADMIN: 'admin',
  MOD: 'mod',
  MEMBER: 'member',
} as const

/** Iconic WoW item rarity palette calibrated for WCAG AA (>= 4.5:1) on Obsidian `#0A0A0C` / `#1C1C22`. */
export const WOW_RARITY = {
  legendary: { label: 'Legendary', hex: '#FF8000' },
  epic: { label: 'Epic', hex: '#B557FF' },
  rare: { label: 'Rare', hex: '#2E90FF' },
  uncommon: { label: 'Uncommon', hex: '#1EFF00' },
  common: { label: 'Common', hex: '#FFFFFF' },
  poor: { label: 'Poor', hex: '#9D9D9D' },
  artifact: { label: 'Artifact', hex: '#E6CC80' },
  heirloom: { label: 'Heirloom', hex: '#00CCFF' },
} as const

/** 8 curated swatches for custom roles (led by Uncommon, Artifact, Heirloom, Mythic). */
export const CUSTOM_ROLE_SWATCHES = [
  { label: 'Uncommon', hex: '#1EFF00' },
  { label: 'Artifact', hex: '#E6CC80' },
  { label: 'Heirloom', hex: '#00CCFF' },
  { label: 'Mythic', hex: '#FF5468' },
  { label: 'Rose', hex: '#F48CBA' },
  { label: 'Ambre', hex: '#FBBF24' },
  { label: 'Jade', hex: '#2EE69C' },
  { label: 'Acier', hex: '#94A3B8' },
] as const

export const SYSTEM_ROLES_SEED: readonly Role[] = [
  { id: 'owner', name: 'Propriétaire', color: WOW_RARITY.legendary.hex, icon: 'crown', position: 100, hoist: true, perms: PERM_ALL, isSystem: true },
  { id: 'admin', name: 'Admin', color: WOW_RARITY.epic.hex, icon: 'shield', position: 80, hoist: true, perms: PERM_ALL, isSystem: true },
  { id: 'mod', name: 'Modérateur', color: WOW_RARITY.rare.hex, badge: 'MOD', icon: '', position: 60, hoist: true, perms: DEFAULT_MOD_ROLE_PERMS, isSystem: true },
  { id: 'member', name: 'Membre', color: WOW_RARITY.common.hex, icon: '', position: 0, hoist: false, perms: DEFAULT_MEMBER_PERMS, isDefault: true, isSystem: true },
]

export const ROLE_TEMPLATES = [
  { key: 'mod', nameFr: 'Modo', nameEn: 'Mod', color: WOW_RARITY.rare.hex, badge: 'MOD', hoist: true, perms: DEFAULT_MOD_ROLE_PERMS },
  { key: 'trial_mod', nameFr: 'Trial Mod', nameEn: 'Trial Mod', color: WOW_RARITY.heirloom.hex, badge: 'TRIAL', hoist: true, perms: DEFAULT_TRIAL_MOD_PERMS },
  { key: 'helper', nameFr: 'Helper', nameEn: 'Helper', color: WOW_RARITY.uncommon.hex, badge: 'HELPER', hoist: true, perms: DEFAULT_MEMBER_PERMS },
  { key: 'guild', nameFr: 'Guilde', nameEn: 'Guild', color: WOW_RARITY.uncommon.hex, badge: 'GUILDE', hoist: true, perms: DEFAULT_MEMBER_PERMS },
  { key: 'vip', nameFr: 'VIP', nameEn: 'VIP', color: WOW_RARITY.artifact.hex, badge: 'VIP', hoist: false, perms: DEFAULT_MEMBER_PERMS },
  { key: 'bot', nameFr: 'Bot', nameEn: 'Bot', color: '#94A3B8', badge: 'BOT', hoist: false, perms: DEFAULT_MEMBER_PERMS },
] as const

export const PERM_GROUPS = [
  {
    key: 'moderation',
    labelFr: 'Modération',
    labelEn: 'Moderation',
    items: [
      { bit: PERM.TIMEOUT, labelFr: 'Mettre en pause', labelEn: 'Timeout members', descFr: 'Suspendre temporairement un membre sans le bannir.', descEn: 'Temporarily pause a member without banning them.' },
      { bit: PERM.TIMEOUT_BAN, labelFr: 'Bannir et expulser', labelEn: 'Ban & remove', descFr: 'Bannir d’un salon ou du serveur, ou expulser du serveur.', descEn: 'Ban from a room or server, or remove from the server.' },
      { bit: PERM.MODERATE_VOICE, labelFr: 'Couper micro, déplacer et expulser', labelEn: 'Moderate voice', descFr: 'Gérer les participants d’un rang inférieur en vocal.', descEn: 'Mute, move, or kick lower-ranked participants in voice.' },
    ],
  },
  {
    key: 'text',
    labelFr: 'Texte',
    labelEn: 'Text',
    items: [
      { bit: PERM.MANAGE_MESSAGES, labelFr: 'Supprimer et mentionner le salon', labelEn: 'Manage messages', descFr: 'Retirer le message d’un tiers et alerter les actifs.', descEn: 'Delete other people’s messages and ping active members.' },
      { bit: PERM.PIN_MESSAGES, labelFr: 'Épingler des messages', labelEn: 'Pin messages', descFr: 'Mettre en avant un message important en haut du salon.', descEn: 'Highlight an important message at the top of a channel.' },
      { bit: PERM.MANAGE_CHANNELS, labelFr: 'Gérer les salons et catégories', labelEn: 'Manage channels & categories', descFr: 'Créer, renommer, déplacer ou supprimer les salons du serveur.', descEn: 'Create, rename, move, or delete server channels.' },
      { bit: PERM.SEND_MESSAGES, labelFr: 'Écrire et répondre', labelEn: 'Send messages', descFr: 'Poster dans les salons ouverts et les fils.', descEn: 'Post messages in open channels and threads.' },
      { bit: PERM.ATTACH_FILES, labelFr: 'Envoyer des fichiers et médias', labelEn: 'Attach files & media', descFr: 'Joindre images, vidéos, audio ou documents.', descEn: 'Upload images, videos, audio, or documents.' },
    ],
  },
  {
    key: 'general',
    labelFr: 'Général',
    labelEn: 'General',
    items: [
      { bit: PERM.VIEW_MOD_LOG, labelFr: 'Voir le journal de modération', labelEn: 'View moderation log', descFr: 'Consulter l’historique des sanctions et suppressions.', descEn: 'Review the history of bans, kicks, and deletions.' },
      { bit: PERM.MANAGE_ROLES, labelFr: 'Gérer les rôles inférieurs', labelEn: 'Manage lower roles', descFr: 'Modifier ou attribuer les rôles placés sous ce rang.', descEn: 'Edit or assign roles positioned below this rank.' },
      { bit: PERM.CONNECT_SPEAK, labelFr: 'Parler et rejoindre un vocal', labelEn: 'Connect & speak', descFr: 'Entrer dans les salons vocaux autorisés.', descEn: 'Join and speak in allowed voice channels.' },
      { bit: PERM.STREAM_VIDEO, labelFr: 'Partager l’écran et la caméra', labelEn: 'Share screen & video', descFr: 'Lancer un flux vidéo en appel.', descEn: 'Stream your screen or camera in a call.' },
      { bit: PERM.CREATE_INVITE, labelFr: 'Inviter des amis', labelEn: 'Create invites', descFr: 'Copier et partager le lien d’invitation du serveur.', descEn: 'Copy and share the server invite link.' },
    ],
  },
] as const

/**
 * A room's « Accès » tab, identical on the desktop app and the web client: who comes in, then one
 * line per role and four boxes, replacing the legacy room presets.
 */
export const ACCESS_PERMS = [PERM.VIEW_CHANNEL, PERM.SEND_MESSAGES, PERM.CONNECT_SPEAK, PERM.STREAM_VIDEO] as const
/** The line for those who came by a link without an account: an override on this id. */
export const GUEST_TARGET = 'guest'
/** Who comes in (M1, a field of the room): the server and its guests by their line, the roles ticked, or the key. */
export type AccessWho = 'all' | 'roles' | 'key'
export const isAccessWho = (raw: unknown): raw is AccessWho => raw === 'all' || raw === 'roles' || raw === 'key'
/** A room's mode: its own field, « everyone » when it has none. */
export const accessWho = (room: Partial<Channel> | null | undefined): AccessWho => room?.access ?? 'all'
/** The staff's lines (M2): they hold the four boxes in every room they see, and nobody edits them in the grid. */
export const isStaffLine = (id: string): boolean => id === SYSTEM_ROLE_IDS.OWNER || id === SYSTEM_ROLE_IDS.ADMIN || id === SYSTEM_ROLE_IDS.MOD

type AccessRoom = Pick<Channel, 'access' | 'readonly' | 'overrides'>

/** Whether a role (or the guests' line) may do `bit` in the room, as `canIn` decides it for someone holding only it. */
export function accessCell(room: AccessRoom, roles: readonly Role[], target: string, bit: number): boolean {
  if (isStaffLine(target)) return true
  const mode = accessWho(room)
  const list = room.overrides ?? []
  const ov = (id: string): ChannelOverride | undefined => list.find((o) => o.targetKind === 'role' && o.targetId === id)
  const said = (o: ChannelOverride | undefined): boolean | null => (!o ? null : (o.deny & bit) !== 0 ? false : (o.allow & bit) !== 0 ? true : null)
  if (target === GUEST_TARGET) {
    if (bit === PERM.VIEW_CHANNEL) return mode !== 'roles' && said(ov(GUEST_TARGET)) !== false
    const own = said(ov(GUEST_TARGET))
    if (own !== null) return own
    if (bit === PERM.SEND_MESSAGES && room.readonly) return false
    return (GUEST_BASE_PERMS & bit) !== 0
  }
  const def = roles.find((r) => r.isDefault) ?? roles.find((r) => r.id === SYSTEM_ROLE_IDS.MEMBER)
  const defId = def?.id ?? SYSTEM_ROLE_IDS.MEMBER
  const line = said(ov(target)) ?? (target !== defId ? said(ov(SYSTEM_ROLE_IDS.MEMBER)) : null)
  if (bit === PERM.VIEW_CHANNEL) return mode === 'all' ? line !== false : line === true
  if (line !== null) return line
  if (bit === PERM.SEND_MESSAGES && room.readonly) return false
  const mask = (roles.find((r) => r.id === target)?.perms ?? 0) | (def?.perms ?? DEFAULT_MEMBER_PERMS)
  return (mask & bit) !== 0
}

export function cleanRoleName(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  return raw.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, ROLE_NAME_MAX)
}

export function cleanRoleBadge(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  return raw.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().toUpperCase().slice(0, ROLE_BADGE_MAX)
}

export function cleanRoleColor(raw: unknown, fallback: string = WOW_RARITY.uncommon.hex): string {
  if (typeof raw === 'string' && ROLE_COLOR_RE.test(raw.trim())) return raw.trim().toUpperCase()
  return fallback
}

export function effectiveRoleIdsOf(who: Someone | null | undefined, roles: readonly Role[]): Set<string> {
  const out = new Set<string>()
  if (!who) return out
  for (const id of who.roleIds ?? []) out.add(id)
  if (who.admin) out.add(SYSTEM_ROLE_IDS.OWNER)
  if (who.mod && !out.has(SYSTEM_ROLE_IDS.ADMIN)) out.add(SYSTEM_ROLE_IDS.MOD)
  const isGuest = who.player === false && out.size === 0
  if (!isGuest) {
    const def = roles.find((r) => r.isDefault) ?? roles.find((r) => r.id === SYSTEM_ROLE_IDS.MEMBER)
    out.add(def ? def.id : SYSTEM_ROLE_IDS.MEMBER)
  }
  return out
}

export function highestRolePosition(who: Someone | null | undefined, roles: readonly Role[]): number {
  if (!who) return -1
  if (who.platformOwner) return 1000
  if (who.admin || who.roleIds?.includes(SYSTEM_ROLE_IDS.OWNER)) return 100
  if (who.bot) return 60
  const ids = effectiveRoleIdsOf(who, roles)
  if (ids.size === 0) return -1
  let top = 0
  for (const r of roles) {
    if (ids.has(r.id) && r.position > top) top = r.position
  }
  if (top === 0) {
    if (ids.has(SYSTEM_ROLE_IDS.ADMIN)) return 80
    if (ids.has(SYSTEM_ROLE_IDS.MOD) || who.mod) return 60
  }
  return top
}

export function canManageRole(actor: Someone | null | undefined, targetRole: Pick<Role, 'id' | 'position' | 'isSystem' | 'isDefault'>, roles: readonly Role[]): boolean {
  if (!actor) return false
  if (targetRole.id === SYSTEM_ROLE_IDS.OWNER) return false
  if (actor.platformOwner || actor.admin || actor.roleIds?.includes(SYSTEM_ROLE_IDS.OWNER)) return true
  if (!canIn(actor, null, PERM.MANAGE_ROLES, roles)) return false
  if (targetRole.isDefault) return true
  return highestRolePosition(actor, roles) > targetRole.position
}

/** Next explicit role id list when toggling `roleId` on `target` (preserving legacy `mod` when `roleIds` is absent). */
export function toggledRoleIds(target: Pick<Someone, 'mod' | 'roleIds'>, roleId: string): string[] {
  const base = target.roleIds && target.roleIds.length > 0
    ? target.roleIds
    : (target.mod ? [SYSTEM_ROLE_IDS.MOD] : [])
  const next = new Set(base)
  if (next.has(roleId)) next.delete(roleId)
  else next.add(roleId)
  return [...next]
}

/**
 * Whether `actor` may give or take `targetRole` on `target` (`server/place/messages/roles.ts` `op: 'assign'`):
 * - Actor must be able to manage `targetRole` (never `owner`, never default role, strictly below actor unless owner).
 * - Target must be an active non-bot member (`!bot && !left && !banned`).
 * - Unless `actor` owns the server, `target` must be strictly below `actor` (or `actor` themselves, without dropping
 *   their own `MANAGE_ROLES` right or gaining any server permission they did not already hold).
 */
export function canAssignRoleTo(
  actor: Someone | null | undefined,
  target: (Someone & { left?: boolean; banned?: boolean }) | null | undefined,
  targetRole: Pick<Role, 'id' | 'position' | 'isSystem' | 'isDefault'>,
  roles: readonly Role[],
): boolean {
  if (!actor || !target) return false
  if (targetRole.id === SYSTEM_ROLE_IDS.OWNER || targetRole.isDefault) return false
  if (!canManageRole(actor, targetRole, roles)) return false
  if (target.bot) return false
  const currentlyHolds = Boolean(
    target.roleIds?.includes(targetRole.id)
    || (targetRole.id === SYSTEM_ROLE_IDS.MOD && target.mod && !target.roleIds?.length),
  )
  // Departed, banned, or guest members (no account) can have existing roles stripped, never new ones granted.
  if ((target.left || target.banned || target.player === false) && !currentlyHolds) return false
  const isOwner = Boolean(actor.platformOwner || actor.admin || actor.roleIds?.includes(SYSTEM_ROLE_IDS.OWNER))
  if (isOwner) return true
  const actorPos = highestRolePosition(actor, roles)
  if (target.id !== actor.id && highestRolePosition(target, roles) >= actorPos) return false
  if (target.id === actor.id) {
    const next = toggledRoleIds(target, targetRole.id)
    const after: Someone = {
      ...actor,
      roleIds: next,
      mod: next.includes(SYSTEM_ROLE_IDS.MOD) || next.includes(SYSTEM_ROLE_IDS.ADMIN),
    }
    if (!canIn(after, null, PERM.MANAGE_ROLES, roles)) return false
    for (const bit of SERVER_PERM_BITS) {
      if (canIn(after, null, bit, roles) && !canIn(actor, null, bit, roles)) return false
    }
  }
  return true
}

export interface DisplayRole {
  id: string
  name: string
  color: string
  badge: string
  icon: 'crown' | 'shield' | ''
  hoist: boolean
  position: number
  isCustomOrStaff: boolean
}

export function memberDisplayRole(who: Someone | null | undefined, roles: readonly Role[]): DisplayRole {
  if (!who || (who.player === false && !who.admin && !who.mod && !who.roleIds?.length && !who.platformOwner)) {
    return { id: 'guest', name: 'Invité', color: WOW_RARITY.poor.hex, badge: 'INVITÉ', icon: '', hoist: false, position: -1, isCustomOrStaff: false }
  }
  if (who.admin || who.platformOwner || who.roleIds?.includes(SYSTEM_ROLE_IDS.OWNER)) {
    const r = roles.find((x) => x.id === SYSTEM_ROLE_IDS.OWNER)
    return { id: 'owner', name: r?.name ?? 'Propriétaire', color: r?.color ?? WOW_RARITY.legendary.hex, badge: r?.badge ?? '', icon: 'crown', hoist: r?.hoist ?? true, position: r?.position ?? 100, isCustomOrStaff: true }
  }
  const ids = effectiveRoleIdsOf(who, roles)
  let best: Role | null = null
  for (const r of roles) {
    if (r.isDefault || !ids.has(r.id)) continue
    if (!best || r.position > best.position) best = r
  }
  if (best) {
    return { id: best.id, name: best.name, color: best.color, badge: best.badge ?? '', icon: best.icon ?? '', hoist: best.hoist, position: best.position, isCustomOrStaff: true }
  }
  if (who.mod) {
    return { id: 'mod', name: 'Modérateur', color: WOW_RARITY.rare.hex, badge: 'MOD', icon: '', hoist: true, position: 60, isCustomOrStaff: true }
  }
  const def = roles.find((r) => r.isDefault)
  return { id: 'member', name: def?.name ?? 'Membre', color: def?.color ?? WOW_RARITY.common.hex, badge: '', icon: '', hoist: false, position: 0, isCustomOrStaff: false }
}

function evalOverrides(
  who: Someone,
  perm: number,
  ids: ReadonlySet<string>,
  list: readonly ChannelOverride[],
): 'allow' | 'deny' | 'inherit' {
  let memAllow = 0, memDeny = 0
  let roleAllow = 0, roleDeny = 0
  let defAllow = 0, defDeny = 0
  for (const ov of list) {
    if (ov.targetKind === 'member' && ov.targetId === who.id) {
      memAllow |= ov.allow; memDeny |= ov.deny
    } else if (ov.targetKind === 'role' && ids.has(ov.targetId)) {
      if (ov.targetId === SYSTEM_ROLE_IDS.MEMBER) { defAllow |= ov.allow; defDeny |= ov.deny }
      else { roleAllow |= ov.allow; roleDeny |= ov.deny }
    }
  }
  if ((memDeny & perm) !== 0) return 'deny'
  if ((memAllow & perm) !== 0) return 'allow'
  if ((roleDeny & perm) !== 0) return 'deny'
  if ((roleAllow & perm) !== 0) return 'allow'
  if ((defDeny & perm) !== 0) return 'deny'
  if ((defAllow & perm) !== 0) return 'allow'
  return 'inherit'
}

/**
 * Deterministic permission evaluation:
 * 1. Server owner / platform owner / room owner always passes (except room ban on view, handled by caller).
 * 2. Channel overrides in specificity order: member-specific > non-default roles > default @member (deny beats allow within each tier).
 * 3. Otherwise, union of all effective role masks held by the member.
 */
export function canIn(
  who: Someone | null | undefined,
  room: (Pick<Channel, 'id' | 'owner' | 'mods' | 'access' | 'readonly' | 'modKickOnly' | 'keys' | 'overrides'>) | null | undefined,
  perm: number,
  roles: readonly Role[],
  overrides?: readonly ChannelOverride[],
): boolean {
  if (!who) return false
  if (who.platformOwner) return true
  if (who.bot) return perm === PERM.VIEW_CHANNEL ? accessWho(room) === 'all' : (DEFAULT_MOD_PERMS & perm) !== 0

  const isServerAdmin = isPlaceAdmin(who)
  const ownedByOther = Boolean(room?.owner && room.owner !== who.id)

  if (room?.owner === who.id) return true
  // The server's owner and system admins bypass channel permission overrides on every room, but see into a locked
  // member-owned room only with a key or explicit access like anyone else.
  if (isServerAdmin && (!ownedByOther || perm !== PERM.VIEW_CHANNEL)) return true

  const ids = effectiveRoleIdsOf(who, roles)
  const list = overrides ?? room?.overrides ?? []
  // M2: the server's staff (on its own rooms) and a room's mods see, write, speak and share there, whatever a box says.
  const staff = !ownedByOther && (ids.has(SYSTEM_ROLE_IDS.ADMIN) || ids.has(SYSTEM_ROLE_IDS.MOD) || Boolean(who.mod))
  const roomMod = !!room?.mods?.includes(who.id)
  if (room && (staff || roomMod) && (ACCESS_PERMS as readonly number[]).includes(perm)) return true
  // Guests read their own line, never the members'.
  const ovDecision = evalOverrides(who, perm, ids.size === 0 ? new Set([GUEST_TARGET]) : ids, list)

  // M1 « Voir »: on a key, as before « Accès », the key or a line ticked, never someone unticked; on « Rôles choisis »
  // a line ticked, never a guest; otherwise not unticked.
  if (perm === PERM.VIEW_CHANNEL && room) {
    const mode = accessWho(room)
    if (mode === 'key') return ovDecision === 'allow' || (ovDecision !== 'deny' && !!room.keys?.includes(who.id))
    if (mode === 'roles') return ids.size > 0 && ovDecision === 'allow'
    return ovDecision !== 'deny'
  }
  if (ovDecision === 'deny') return false
  if (ovDecision === 'allow') return true

  // Local room mod grants moderation perms in their owned room.
  if (roomMod && (DEFAULT_MOD_PERMS & perm) !== 0) return true
  if (perm === PERM.VIEW_CHANNEL) return true

  let baseMask = 0
  let matchedRole = false
  if (ids.size === 0) {
    baseMask = GUEST_BASE_PERMS
  } else {
    for (const r of roles) {
      if (ids.has(r.id)) {
        baseMask |= r.perms
        matchedRole = true
      }
    }
    if (!matchedRole) {
      if (ids.has(SYSTEM_ROLE_IDS.ADMIN)) baseMask = PERM_ALL
      else if (ids.has(SYSTEM_ROLE_IDS.MOD) || who.mod) baseMask = DEFAULT_MOD_ROLE_PERMS
      else baseMask = DEFAULT_MEMBER_PERMS
    }
  }
  // In a room someone made, only the place's staff (a role that moderates) keep their moderation rights.
  if (ownedByOther && (baseMask & STAFF_PERMS) === 0) baseMask &= ~PERM_MOD_ONLY

  if (perm === PERM.SEND_MESSAGES && room?.readonly && !leads(room, who)) return false
  return (baseMask & perm) !== 0
}

/** Whether one may write in a room now, for the composer and the field over a stream alike: « Écrire » there
 *  (`canIn`: read only, custom overrides, roles) and no pause running. Before one's own member is known, only read
 *  only says no. */
export const mayWriteIn = (
  room: Parameters<typeof canIn>[1],
  who: Someone | null | undefined,
  roles: readonly Role[],
  pausedUntil: number,
  now: number,
): boolean => (who ? canIn(who, room, PERM.SEND_MESSAGES, roles) : !room?.readonly) && pausedUntil <= now


/**
 * R2 « Voir », the one rule for every path (entering, its text, the list of rooms, voice seen from outside, the
 * directory): not banned from it, and its « Voir » for them (`canIn`).
 */
export function seesRoom(
  who: Someone | null | undefined,
  room: Pick<Channel, 'id' | 'owner' | 'mods' | 'access' | 'readonly' | 'modKickOnly' | 'keys' | 'overrides' | 'bans'>,
  roles: readonly Role[],
  overrides?: readonly ChannelOverride[],
): boolean {
  if (!who || room.bans?.includes(who.id)) return false
  // Rooftop's own team does not see into people's rooms: on a key, it needs the key like anyone.
  return canIn(who.platformOwner ? { ...who, platformOwner: false } : who, room, PERM.VIEW_CHANNEL, roles, overrides)
}

/** Open to anyone who comes (the public directory): « everyone », no role nor the guests unticked in « Voir ». */
export function openToAll(room: Pick<Channel, 'access'>, overrides: readonly ChannelOverride[]): boolean {
  return accessWho(room) === 'all' && !overrides.some((o) => o.targetKind === 'role' && (o.deny & PERM.VIEW_CHANNEL) !== 0)
}

const MEMBER_PROBE: Someone = { id: '\0member', player: true }

/**
 * Open to every signed-in member on the server (even when anonymous guests are kept out via a `guest` override):
 * `access: 'all'` and the default member role can view the room.
 * Keeps public Hub channels like `#general` and `#Lobby` covered by Auto-Guard while leaving key-locked,
 * role-restricted, and staff-only channels untouched.
 */
export function openToMembers(
  room: Pick<Channel, 'id' | 'owner' | 'mods' | 'access' | 'readonly' | 'modKickOnly' | 'keys' | 'overrides'>,
  roles: readonly Role[],
  overrides?: readonly ChannelOverride[],
): boolean {
  return accessWho(room) === 'all' && canIn(MEMBER_PROBE, room, PERM.VIEW_CHANNEL, roles, overrides)
}

/**
 * M4, seen alike by everyone (who talks in its call): open to all, and nobody unticked alone nor banned there. Any of
 * these, and what it shows goes person by person (`seesRoom`).
 */
export function seenAlike(room: Pick<Channel, 'access' | 'bans'>, overrides: readonly ChannelOverride[]): boolean {
  return openToAll(room, overrides) && !room.bans?.length && !overrides.some((o) => (o.deny & PERM.VIEW_CHANNEL) !== 0)
}

type AccessActorRoom = Pick<Channel, 'id' | 'owner' | 'mods' | 'access' | 'readonly' | 'modKickOnly' | 'keys' | 'overrides'>

/** A rank in a room's « Accès »: its owner and the server's owner above all, the guests below all. */
function accessRank(who: Someone, room: Pick<Channel, 'owner'>, roles: readonly Role[]): number {
  if (who.platformOwner || room.owner === who.id || (!room.owner && (who.admin || who.roleIds?.includes(SYSTEM_ROLE_IDS.OWNER)))) return Infinity
  return highestRolePosition(who, roles)
}

/** Who opens a room's « Accès » tab at all: its owner, the server's admins, or whoever manages the server's channels on one of its rooms. */
export const mayEditAccess = (actor: Someone | null | undefined, room: Pick<Channel, 'owner' | 'mods'>, roles: readonly Role[]): boolean =>
  ownsOrAdmin(room, actor) || owns(room, actor) || (!room.owner && canIn(actor, null, PERM.MANAGE_CHANNELS, roles))

/**
 * R1, who may change what in a room's « Accès », the one rule for the site, the desktop app and the server.
 * - « Qui entre ici » (`who`): the room's maker, or the server's admins on the server's rooms.
 * - A key given or taken back (`key`): whoever leads the room (in a room someone made, its maker and their mods
 *   alone), never from someone level with or above them.
 * - A box (`bits`): whoever may edit the room, for a line strictly below their own rank (the guests lowest), and only
 *   a right they hold themselves in that room. Nobody changes their own line, one level with or above theirs, nor the
 *   staff's (M2). « Voir » never the guests' on « Rôles choisis ».
 */
export function mayChangeAccess(
  actor: Someone | null | undefined,
  room: AccessActorRoom,
  roles: readonly Role[],
  change: { kind: 'who' } | { kind: 'key'; rank: number } | { kind: 'bits'; target: { role: string } | { rank: number }; bits: number },
): boolean {
  if (!actor) return false
  // A room someone made: its maker alone says who comes in, and only they and their mods hold its keys.
  const top = room.owner ? room.owner === actor.id : ownsOrAdmin(room, actor)
  if (change.kind === 'key') {
    const canSeeRoom = seesRoom(actor, room, roles, room.overrides)
    const holds = room.owner
      ? makerOrRoomMod(room, actor)
      : canSeeRoom && (leads(room, actor) || mayEditAccess(actor, room, roles))
    return holds && change.rank < accessRank(actor, room, roles)
  }
  if (!mayEditAccess(actor, room, roles)) return false
  if (change.kind === 'who') return top
  if (!change.bits) return false
  const mode = accessWho(room)
  const seeing = (change.bits & PERM.VIEW_CHANNEL) !== 0
  let targetRank: number
  if ('role' in change.target) {
    const roleId = change.target.role
    if (roleId === GUEST_TARGET) {
      targetRank = -Infinity
      if (seeing && (!top || mode === 'roles')) return false
    } else {
      const role = roles.find((r) => r.id === roleId)
      if (!role || isStaffLine(role.id)) return false
      targetRank = role.isDefault ? 0 : role.position
    }
  } else targetRank = change.target.rank
  if (!(targetRank < accessRank(actor, room, roles))) return false
  for (let bit = 1; bit <= change.bits; bit <<= 1) {
    if ((change.bits & bit) !== 0 && !canIn(actor, room, bit, roles)) return false
  }
  return true
}

export function roleDisplayName(role: Pick<Role, 'id' | 'name' | 'isSystem'>, lang: 'fr' | 'en'): string {
  if (!role.isSystem) return role.name
  if (role.id === SYSTEM_ROLE_IDS.OWNER && (role.name === 'Propriétaire' || role.name === 'Owner')) return lang === 'fr' ? 'Propriétaire' : 'Owner'
  if (role.id === SYSTEM_ROLE_IDS.MOD && (role.name === 'Modérateur' || role.name === 'Moderator')) return lang === 'fr' ? 'Modérateur' : 'Moderator'
  if (role.id === SYSTEM_ROLE_IDS.MEMBER && (role.name === 'Membre' || role.name === 'Member')) return lang === 'fr' ? 'Membre' : 'Member'
  return role.name
}

/** Voice channels and text channels are strictly independent: a voice room is its own scope, and a text channel never belongs to a voice room. */
export function roomOfText<C extends Pick<Channel, 'id' | 'kind' | 'textId'>>(_channels: readonly C[], text: C): C | null {
  return text.kind === 'voice' ? text : null
}

/**
 * Whether `who` may say something in a room (the voice room a text belongs to, else the text): `mayWriteIn` (the one
 * rule to write, pause included), and the right to attach when files go, as the server checks a say.
 */
export function maySayIn(
  who: Someone | null | undefined,
  room: Pick<Channel, 'id' | 'owner' | 'mods' | 'closed' | 'readonly' | 'modKickOnly' | 'keys' | 'overrides'> | null | undefined,
  roles: readonly Role[],
  { paused, files, open = false }: { paused: boolean; files: boolean; open?: boolean },
): boolean {
  if (!who || !mayWriteIn(room, who, roles, paused ? Infinity : 0, 0)) return false
  // Files are checked for accounts (and anyone on an open server), as `server/place/messages/chat.ts` does.
  return !room || !files || !(who.player || open) || canIn(who, room, PERM.ATTACH_FILES, roles)
}

/** Human- and AI-readable names for the 12 server-level role permission bits. */
export const PERM_NAME_BITS = {
  manage_channels: PERM.MANAGE_CHANNELS,
  manage_roles: PERM.MANAGE_ROLES,
  create_invite: PERM.CREATE_INVITE,
  view_mod_log: PERM.VIEW_MOD_LOG,
  send_messages: PERM.SEND_MESSAGES,
  attach_files: PERM.ATTACH_FILES,
  pin_messages: PERM.PIN_MESSAGES,
  manage_messages: PERM.MANAGE_MESSAGES,
  connect_speak: PERM.CONNECT_SPEAK,
  stream_video: PERM.STREAM_VIDEO,
  moderate_voice: PERM.MODERATE_VOICE,
  timeout: PERM.TIMEOUT,
  timeout_ban: PERM.TIMEOUT_BAN,
} as const
export type PermName = keyof typeof PERM_NAME_BITS
const PERM_NAME_ENTRIES = Object.entries(PERM_NAME_BITS) as Array<[PermName, number]>

/** List the canonical permission names enabled in a role bitmask. */
export function permNamesOf(mask: number): PermName[] {
  const out: PermName[] = []
  for (const [name, bit] of PERM_NAME_ENTRIES) {
    if ((mask & bit) !== 0) out.push(name)
  }
  return out
}

/** Convert an array of permission names into a bitmask; returns null if any item is unknown. */
export function permMaskFromNames(raw: readonly unknown[]): number | null {
  let mask = 0
  for (const item of raw) {
    if (typeof item !== 'string') return null
    const key = item.trim().toLowerCase() as PermName
    const bit = PERM_NAME_BITS[key]
    if (bit === undefined) return null
    mask |= bit
  }
  return mask
}

// ============================================================================
// Single Source of Truth: canonical Lobby guard + server-authoritative capabilities
// ============================================================================

/**
 * The shared open hub's permanent voice `#Lobby` (`openHub && kind === 'voice' && !owner && name === 'lobby'`).
 * Standalone text channels named `Lobby` are regular text channels and are NEVER protected by this guard.
 */
export function isPermanentHubLobby(
  room: Pick<Channel, 'kind' | 'owner' | 'name'> | null | undefined,
  openHub: boolean,
): boolean {
  return Boolean(
    openHub
    && room
    && room.kind === 'voice'
    && !room.owner
    && room.name.trim().toLowerCase() === 'lobby',
  )
}

export interface PlaceCapabilityContext {
  openHub: boolean
  hubStaff: boolean
  isRealOwner: boolean
  roles: readonly Role[]
}

/**
 * Canonical place-wide capabilities for `actor` on a server.
 * Used directly by EVERY server WS handler AND broadcast to clients (`welcome.caps` / `{ t: 'caps' }`),
 * eliminating all ad-hoc client-side re-implementations.
 */
export function computePlaceCapabilities(
  actor: Someone | null | undefined,
  ctx: PlaceCapabilityContext,
): PlaceCapabilities {
  const isGuest = !actor || (!actor.platformOwner && effectiveRoleIdsOf(actor, ctx.roles).size === 0)
  const placeAdmin = !isGuest && isPlaceAdmin(actor)
  const staff = !isGuest && ctx.openHub && ctx.hubStaff
  const manageChannels = !isGuest && (placeAdmin || staff || canIn(actor, null, PERM.MANAGE_CHANNELS, ctx.roles))
  const manageRoles = !isGuest && (placeAdmin || canIn(actor, null, PERM.MANAGE_ROLES, ctx.roles))
  const manageServer = placeAdmin
  const manageAfk = placeAdmin || staff
  const manageEmojis = placeAdmin || staff
  const viewAuditLog = !isGuest && (leads(null, actor) || staff || canIn(actor, null, PERM.VIEW_MOD_LOG, ctx.roles))
  const banMembers = !isGuest && (placeAdmin || canIn(actor, null, PERM.TIMEOUT_BAN, ctx.roles))
  const removeMembers = !ctx.openHub && banMembers
  const deleteServer = !ctx.openHub && ctx.isRealOwner
  const transferServer = !ctx.openHub && ctx.isRealOwner
  const createInvite = !isGuest && (placeAdmin || canIn(actor, null, PERM.CREATE_INVITE, ctx.roles))
  const hasPlaceMod = placeAdmin || leads(null, actor) || placeStaff(actor, ctx.roles)
  const renameOthers = !isGuest && (ctx.openHub ? placeAdmin : hasPlaceMod)
  const setOthersMood = !ctx.openHub && !isGuest && hasPlaceMod
  const manageEvents = !isGuest && (leads(null, actor) || staff)
  return {
    manageChannels,
    manageRoles,
    manageServer,
    manageAfk,
    manageEmojis,
    viewAuditLog,
    banMembers,
    removeMembers,
    deleteServer,
    transferServer,
    createInvite,
    renameOthers,
    setOthersMood,
    manageEvents,
  }
}

export interface ChannelCapabilityContext extends PlaceCapabilityContext {
  isAfk: boolean
  textChannelCount: number
  overrides?: readonly ChannelOverride[]
  placeCaps?: PlaceCapabilities
  roomOwner?: Someone | null
}

/**
 * Canonical per-channel capabilities for `actor` on `room`.
 * Enforced directly by EVERY channel/room/chat/webhook handler on the server AND shipped on `Channel.caps`
 * in `welcome` and `channels` broadcasts so Web, Desktop, and Mobile UIs match server behavior 1:1.
 */
export function computeChannelCapabilities(
  actor: Someone | null | undefined,
  room: Pick<Channel, 'id' | 'name' | 'kind' | 'owner' | 'mods' | 'access' | 'readonly' | 'micLocked' | 'modKickOnly' | 'keys' | 'overrides' | 'bans' | 'encrypted'>,
  ctx: ChannelCapabilityContext,
): ChannelCapabilities {
  const placeCaps = ctx.placeCaps ?? computePlaceCapabilities(actor, ctx)
  const overrides = ctx.overrides ?? room.overrides ?? []
  const permanentLobby = isPermanentHubLobby(room, ctx.openHub)
  const afkVoice = room.kind === 'voice' && ctx.isAfk
  const canSee = Boolean(actor && seesRoom(actor, room, ctx.roles, overrides))
  const isMakerOrRoomMod = makerOrRoomMod(room, actor)
  const leadsHere = Boolean(actor && leads(room, actor) && (isMakerOrRoomMod || canSee))
  const unownedManager = Boolean(!room.owner && canSee && placeCaps.manageChannels)

  const adminOwned = canAdminOwnedRoom(room, actor, ctx.roomOwner, ctx.roles)
  const edit = !afkVoice && (leadsHere || unownedManager)
  const rename = !permanentLobby && (leadsHere || unownedManager)
  const isLastText = room.kind === 'text' && ctx.textChannelCount <= 1
  const canDelete = !permanentLobby
    && !isLastText
    && ((adminOwned && (!room.owner || isMakerOrRoomMod || canSee)) || (ctx.openHub && ctx.hubStaff && canSee) || unownedManager)
  const manageAccess = !afkVoice
    && mayEditAccess(actor, room, ctx.roles)
    && (isMakerOrRoomMod || canSee)
  const changeAccessMode = manageAccess
    && mayChangeAccess(actor, { ...room, overrides: [...overrides] }, ctx.roles, { kind: 'who' })
  const lockWithKey = changeAccessMode && !permanentLobby
  const moderate = Boolean(
    leadsHere
    || (actor && canSee && (
      canIn(actor, room, PERM.MODERATE_VOICE, ctx.roles, overrides)
      || canIn(actor, room, PERM.TIMEOUT, ctx.roles, overrides)
      || canIn(actor, room, PERM.TIMEOUT_BAN, ctx.roles, overrides)
    )),
  )
  const manageWebhooks = Boolean(
    room.kind === 'text'
    && !room.encrypted
    && adminOwned
    && (!room.owner || isMakerOrRoomMod || canSee),
  )
  const deleteOthersMsg = Boolean(
    actor
    && canSee
    && (leads(room, actor) || canIn(actor, room, PERM.MANAGE_MESSAGES, ctx.roles, overrides)),
  )
  const purgeMessages = Boolean(
    actor
    && room.kind === 'text'
    && canSee
    && canIn(actor, room, PERM.MANAGE_MESSAGES, ctx.roles, overrides),
  )
  const pinMessages = Boolean(
    actor
    && room.kind === 'text'
    && !afkVoice
    && canSee
    && (leadsHere || unownedManager || canIn(actor, room, PERM.PIN_MESSAGES, ctx.roles, overrides)),
  )
  const write = Boolean(actor && canSee && canIn(actor, room, PERM.SEND_MESSAGES, ctx.roles, overrides))
  const speak = Boolean(
    room.kind === 'voice'
    && !afkVoice
    && !room.micLocked
    && actor
    && canSee
    && canIn(actor, room, PERM.CONNECT_SPEAK, ctx.roles, overrides),
  )
  const attachFiles = Boolean(
    write
    && actor
    && (!(actor.player || ctx.openHub) || canIn(actor, room, PERM.ATTACH_FILES, ctx.roles, overrides)),
  )
  const manageRoomMods = Boolean(
    room.owner
    && actor
    && adminOwned
    && (room.owner === actor.id || canSee),
  )

  return {
    edit,
    rename,
    delete: canDelete,
    manageAccess,
    changeAccessMode,
    lockWithKey,
    moderate,
    manageWebhooks,
    deleteOthersMsg,
    purgeMessages,
    pinMessages,
    write,
    speak,
    attachFiles,
    manageRoomMods,
    permanentLobby,
  }
}

/**
 * Canonical check for renaming another member (`server/place/messages/account.ts` `rename`):
 * - Open hub: Admin/Owner (`placeCaps.renameOthers`) who outranks target.
 * - Private server: Mod+ (`placeCaps.renameOthers`) who outranks target.
 */
export function canRenameOtherMember(
  actor: Someone | null | undefined,
  target: Someone | null | undefined,
  placeCaps: Pick<PlaceCapabilities, 'renameOthers'>,
  roles: readonly Role[],
): boolean {
  return Boolean(actor && target && actor.id !== target.id && placeCaps.renameOthers && outranks(null, actor, target, roles))
}

/**
 * Canonical check for clearing or overwriting another member's mood (`server/place/messages/account.ts` `set_mood`):
 * - Clearing (`nonEmpty === false`): anyone who outranks target in the place.
 * - Setting non-empty text (`nonEmpty === true`): private server only (`placeCaps.setOthersMood`) + outranks target.
 */
export function canEditOtherMemberMood(
  actor: Someone | null | undefined,
  target: Someone | null | undefined,
  placeCaps: Pick<PlaceCapabilities, 'setOthersMood'>,
  roles: readonly Role[],
  nonEmpty: boolean,
): boolean {
  if (!actor || !target || actor.id === target.id) return false
  if (!outranks(null, actor, target, roles)) return false
  return !nonEmpty || placeCaps.setOthersMood
}
