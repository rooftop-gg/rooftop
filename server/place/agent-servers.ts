import { createHmac, randomBytes } from 'node:crypto'
import { cleanPlaceAccess } from '../host/places'
import { join } from 'node:path'
import { stripImageMetadata } from '../../shared/image-meta'
import { isChatStyleView } from '../../shared/profiles'
import {
  cleanAbout, cleanAfkTimeoutSecs, cleanCustomEmojiName, cleanName, cleanRules, cleanSite, cleanTags, cleanTopic,
  CUSTOM_EMOJIS_MAX, UPLOAD_INFLIGHT_MAX, VOICE_BITRATE_MAX, VOICE_BITRATE_MIN,
  type Channel, type CustomEmoji, type FileRef, type Role, type ServerMessage,
} from '../../shared/protocol'
import {
  canIn, canManageRole, cleanRoleBadge, cleanRoleColor, cleanRoleName, highestRolePosition,
  isAccessWho, isPermanentHubLobby, isPlaceAdmin, PERM, PERM_ALL, permMaskFromNames, permNamesOf, SERVER_PERM_BITS, SYSTEM_ROLE_IDS,
} from '../../shared/roles'
import { spaceLink } from '../../shared/space-search'
import { cleanWebhookColor, cleanWebhookName, WEBHOOK_MAX_PER_CHANNEL, WEBHOOK_MAX_PER_SPACE } from '../../shared/webhooks'
import { acquireUploadSlot } from '../files/blob'
import { pictureType } from '../files/kinds'
import { scanUpload } from '../files/scan'
import type { PlaceAccess } from '../host/places'
import { hasForbiddenIdentityText } from '../services/safety'
import { serverError } from '../services/zenhook'
import { newKey } from './keys'
import { isOwner } from './owner'
import { generateWebhookId, generateWebhookToken, hashWebhookToken } from './webhooks'
import type {
  AgentActionResult, AgentChannelInput,
  AgentServerChannel, AgentServerDetail, AgentServerEmoji, AgentServerRole,
  AgentServerSetupInput, AgentServerSummary, AgentWebhookInput, AgentWebhookUpdatePatch, Live, Place, RichMember,
} from './types'

const AGENT_CATEGORIES_MAX = 30
const AGENT_CHANNELS_MAX = 80
const AGENT_SETUP_CATEGORIES_MAX = 20
const AGENT_SETUP_CHANNELS_MAX = 40
const AGENT_SETUP_ROLES_MAX = 25
export const AGENT_ICON_MAX_BYTES = 2 * 1024 * 1024
export const AGENT_BANNER_MAX_BYTES = 4 * 1024 * 1024
export const AGENT_EMOJI_MAX_BYTES = 512 * 1024

/** Probe image dimensions from PNG/GIF/WebP/JPEG headers without decoding pixels (returns 0x0 on unknown). */
function probeImageDimensions(bytes: Uint8Array, type: string): { width: number; height: number } {
  const clamp = (n: number): number => (Number.isFinite(n) && n > 0 && n <= 20_000 ? Math.round(n) : 0)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (type === 'image/png' && bytes.length >= 24) {
    return { width: clamp(view.getUint32(16, false)), height: clamp(view.getUint32(20, false)) }
  }
  if (type === 'image/gif' && bytes.length >= 10) {
    return { width: clamp(view.getUint16(6, true)), height: clamp(view.getUint16(8, true)) }
  }
  if (type === 'image/webp' && bytes.length >= 30) {
    const chunk = String.fromCharCode(bytes[12]!, bytes[13]!, bytes[14]!, bytes[15]!)
    if (chunk === 'VP8X' && bytes.length >= 30) {
      const w = 1 + (bytes[24]! | (bytes[25]! << 8) | (bytes[26]! << 16))
      const h = 1 + (bytes[27]! | (bytes[28]! << 8) | (bytes[29]! << 16))
      return { width: clamp(w), height: clamp(h) }
    }
    if (chunk === 'VP8 ' && bytes.length >= 30 && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
      return { width: clamp(view.getUint16(26, true) & 0x3fff), height: clamp(view.getUint16(28, true) & 0x3fff) }
    }
    if (chunk === 'VP8L' && bytes.length >= 25 && bytes[20] === 0x2f) {
      const bits = view.getUint32(21, true)
      return { width: clamp((bits & 0x3fff) + 1), height: clamp(((bits >> 14) & 0x3fff) + 1) }
    }
  }
  if (type === 'image/jpeg' && bytes.length >= 4) {
    let i = 2
    while (i + 3 < bytes.length) {
      while (i < bytes.length && bytes[i] === 0xff) i += 1
      if (i >= bytes.length) break
      const marker = bytes[i++]!
      if (marker === 0xd9 || marker === 0xda) break
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue
      if (i + 1 >= bytes.length) break
      const segLen = view.getUint16(i, false)
      if (segLen < 2 || i + segLen > bytes.length) break
      const isSof = (marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7) || (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf)
      if (isSof && segLen >= 7) {
        return { width: clamp(view.getUint16(i + 5, false)), height: clamp(view.getUint16(i + 3, false)) }
      }
      i += segLen
    }
  }
  return { width: 0, height: 0 }
}

/** Strict fail-closed access validator: ONLY exact 'public' or 'private' (never silently promotes typos to 'public'). */
export function parseStrictAccess(raw: unknown): PlaceAccess | null {
  if (raw === 'public' || raw === 'private') return raw
  return null
}

function resolvePermsInput(
  input: { perms?: unknown; permissions?: unknown },
): { ok: true; mask: number | undefined } | { ok: false; error: string } {
  const hasPerms = input.perms !== undefined
  const hasNames = input.permissions !== undefined
  if (!hasPerms && !hasNames) return { ok: true, mask: undefined }
  let mask = 0
  if (hasPerms) {
    if (typeof input.perms !== 'number' || !Number.isFinite(input.perms)) return { ok: false, error: 'bad_perms' }
    mask |= Math.trunc(input.perms) & PERM_ALL
  }
  if (hasNames) {
    if (!Array.isArray(input.permissions)) return { ok: false, error: 'bad_permissions' }
    const fromNames = permMaskFromNames(input.permissions)
    if (fromNames === null) return { ok: false, error: 'bad_permissions' }
    mask |= fromNames & PERM_ALL
  }
  return { ok: true, mask }
}

/** Validate a declarative server setup payload BEFORE allocating a new hosted space folder. */
export function validateAgentServerSetup(setup: AgentServerSetupInput): string | null {
  if (setup.about !== undefined) {
    const cleanedAbout = cleanAbout(setup.about)
    if (cleanedAbout && hasForbiddenIdentityText(cleanedAbout)) return 'bad_about'
  }
  if (setup.site !== undefined && setup.site !== null && setup.site !== '') {
    if (cleanSite(setup.site) === null) return 'bad_site'
  }
  if (setup.categories !== undefined) {
    if (!Array.isArray(setup.categories) || setup.categories.length > AGENT_SETUP_CATEGORIES_MAX) return 'bad_categories'
  }
  if (setup.channels !== undefined) {
    if (!Array.isArray(setup.channels)) return 'bad_channels'
  }
  if (setup.roles !== undefined) {
    if (!Array.isArray(setup.roles) || setup.roles.length > AGENT_SETUP_ROLES_MAX) return 'bad_roles'
  }
  let totalChannels = 0
  const seenTextNames = new Set<string>()
  const seenVoiceNames = new Set<string>()
  const checkChannel = (ch: unknown): string | null => {
    if (!ch || typeof ch !== 'object') return 'bad_channel'
    const c = ch as Record<string, unknown>
    const cleanedName = cleanName(c.name)
    if (!cleanedName || hasForbiddenIdentityText(cleanedName)) return 'bad_channel_name'
    if (c.topic !== undefined) {
      const cleanedTopic = cleanTopic(c.topic)
      if (cleanedTopic && hasForbiddenIdentityText(cleanedTopic)) return 'bad_channel_topic'
    }
    const kind = c.kind === undefined ? 'text' : c.kind
    if (kind !== 'text' && kind !== 'voice') return 'bad_channel_kind'
    const key = cleanedName.trim().toLowerCase()
    const bucket = kind === 'voice' ? seenVoiceNames : seenTextNames
    if (bucket.has(key)) return 'name_taken'
    bucket.add(key)
    if (c.access !== undefined && !isAccessWho(c.access)) return 'bad_channel_access'
    if (c.bitrate !== undefined && (typeof c.bitrate !== 'number' || !Number.isFinite(c.bitrate))) return 'bad_bitrate'
    if (c.stylePolicy !== undefined && !isChatStyleView(c.stylePolicy)) return 'bad_style_policy'
    totalChannels += 1
    return totalChannels > AGENT_SETUP_CHANNELS_MAX ? 'channels_max' : null
  }
  for (const cat of setup.categories ?? []) {
    const cObj = cat as unknown as Record<string, unknown>
    const catName = cObj && typeof cObj === 'object' ? cleanName(cObj.name) : ''
    if (!catName || hasForbiddenIdentityText(catName)) return 'bad_category_name'
    const list = cObj.channels
    if (list !== undefined) {
      if (!Array.isArray(list)) return 'bad_channels'
      for (const ch of list) {
        const err = checkChannel(ch)
        if (err) return err
      }
    }
  }
  for (const ch of setup.channels ?? []) {
    const err = checkChannel(ch)
    if (err) return err
  }
  for (const role of setup.roles ?? []) {
    const r = role as unknown as Record<string, unknown>
    if (!r || typeof r !== 'object') return 'bad_role'
    const rName = cleanRoleName(r.name)
    if (!rName || hasForbiddenIdentityText(rName)) return 'bad_role_name'
    const perms = resolvePermsInput({ perms: r.perms, permissions: r.permissions })
    if (!perms.ok) return perms.error
  }
  return null
}

/** Server creation & structure management endpoints for scoped AI agents (`scope: 'servers'`). */
export const openAgentServers = (place: Place) => {
  const { given, store, media, sockets, voices, holders, lastVoiceActiveAt, serverMuted, everyone } = place

  const toAgentRole = (r: Role): AgentServerRole => ({
    id: r.id,
    name: r.name,
    color: r.color,
    badge: r.badge ?? '',
    hoist: Boolean(r.hoist),
    position: r.position,
    isSystem: Boolean(r.isSystem),
    isDefault: Boolean(r.isDefault),
    perms: r.perms,
    permissions: permNamesOf(r.perms),
  })

  const toAgentChannel = (
    ch: Channel,
    rich: RichMember | null,
    memberId: string | null,
    ownerVirtual: boolean,
  ): AgentServerChannel => {
    let canWrite = false
    if (ch.kind === 'text') {
      if (ownerVirtual) {
        canWrite = true
      } else if (rich && memberId) {
        canWrite = place.rights.writesIn(rich, ch.id) && !place.moderation.pausedIn(ch.id, memberId)
      }
    }
    return {
      id: ch.id,
      name: ch.name,
      kind: ch.kind,
      categoryId: ch.categoryId ?? null,
      position: ch.position,
      topic: ch.topic ?? '',
      readonly: Boolean(ch.readonly),
      access: ch.access ?? 'all',
      bitrate: ch.bitrate ?? 64_000,
      muteOnJoin: Boolean(ch.muteOnJoin),
      tags: ch.tags ?? [],
      stylePolicy: ch.stylePolicy ?? 'full',
      canWrite,
    }
  }

  /** Resolve caller's permissions for read-only views (never mutates the database). */
  const readContext = (account: string) => {
    const found = store.memberOfAccount(account)
    if (found?.banned || found?.left) return null
    const active = found ?? null
    const ownerBySetting = isOwner(store, account)
    const hubPlatformOwner = Boolean(given.open && given.isPlatformOwner?.(account) && (active?.admin || !store.hasAdmin()))
    if (!active && !ownerBySetting && !hubPlatformOwner) return null
    const rich = active ? place.members.roleOf(active.id) : null
    const placeOwner = ownerBySetting || hubPlatformOwner || Boolean(rich && (rich.admin || rich.platformOwner || rich.roleIds?.includes(SYSTEM_ROLE_IDS.OWNER)))
    const placeAdmin = placeOwner || Boolean(rich && isPlaceAdmin(rich))
    const roles = store.roles()
    const canManageChannels = placeAdmin || Boolean(rich && canIn(rich, null, PERM.MANAGE_CHANNELS, roles))
    const canManageRoles = placeAdmin || Boolean(rich && canIn(rich, null, PERM.MANAGE_ROLES, roles))
    const canManage = placeAdmin || canManageChannels || canManageRoles
    return { active, rich, placeOwner, placeAdmin, canManage, canManageChannels, canManageRoles }
  }

  /** Resolve caller for mutating server-management actions (unified permission model across all servers, lazily admits unvisited server owner). */
  const mutateActor = (
    account: string,
    accountName: string,
  ):
    | { ok: true; memberId: string; me: RichMember; placeOwner: boolean; placeAdmin: boolean; canManageChannels: boolean; canManageRoles: boolean }
    | { ok: false; status: number; error: string } => {
    let found = store.memberOfAccount(account)
    if (found?.banned) return { ok: false, status: 404, error: 'not_found' }
    const ownerBySetting = isOwner(store, account)
    const hubPlatformOwner = Boolean(given.open && given.isPlatformOwner?.(account) && !store.hasAdmin())
    if (!found && (ownerBySetting || hubPlatformOwner)) {
      const clean = cleanName(accountName) || 'Owner'
      const id = crypto.randomUUID()
      store.admit(id, clean, account)
      store.makeAdmin(id)
      store.setProfileMeta(id, { handle: clean })
      found = store.member(id)
    }
    if (!found || found.left) return { ok: false, status: 404, error: 'not_found' }
    const me = place.members.roleOf(found.id)
    if (!me) return { ok: false, status: 404, error: 'not_found' }
    const roles = store.roles()
    const placeOwner = ownerBySetting || Boolean(me.admin || me.platformOwner || me.roleIds?.includes(SYSTEM_ROLE_IDS.OWNER))
    if (!placeOwner && place.moderation.antiNukeFrozen(me.id)) {
      return { ok: false, status: 429, error: 'slow_down' }
    }
    const placeAdmin = placeOwner || isPlaceAdmin(me)
    const canManageChannels = placeAdmin || canIn(me, null, PERM.MANAGE_CHANNELS, roles)
    const canManageRoles = placeAdmin || canIn(me, null, PERM.MANAGE_ROLES, roles)
    return { ok: true, memberId: found.id, me, placeOwner, placeAdmin, canManageChannels, canManageRoles }
  }

  const actorPermMask = (me: RichMember, placeAdmin: boolean, roles: readonly Role[]): number => {
    if (placeAdmin) return PERM_ALL
    let m = 0
    for (const bit of SERVER_PERM_BITS) if (canIn(me, null, bit, roles)) m |= bit
    return m
  }

  const buildSummary = (account: string): AgentServerSummary | null => {
    const ctx = readContext(account)
    if (!ctx) return null
    const info = place.page.info()
    const access = store.setting('access_mode') === 'public' || info.open ? 'public' : 'private'
    return {
      slug: given.slug,
      name: info.name,
      address: given.address,
      access,
      about: info.about ?? '',
      tags: info.tags ?? [],
      open: Boolean(info.open),
      isOwner: ctx.placeOwner,
      canManage: ctx.canManage,
      canManageChannels: ctx.canManageChannels,
      canManageRoles: ctx.canManageRoles,
      members: info.members ?? 0,
      rooms: info.rooms ?? 0,
    }
  }

  const toAgentEmoji = (e: CustomEmoji): AgentServerEmoji => ({
    id: e.id,
    name: e.name,
    fileId: e.fileId,
    url: `${given.address}/files/${e.fileId}`,
    createdAt: e.createdAt,
  })

  const storeAgentImage = async (
    actorId: string,
    bytes: Uint8Array,
    maxBytes: number,
    dims?: { width?: number; height?: number },
  ): Promise<AgentActionResult<{ file: FileRef }>> => {
    if (!bytes.length) return { ok: false, status: 400, error: 'empty_file' }
    if (bytes.length > maxBytes) return { ok: false, status: 413, error: 'payload_too_large' }
    const type = pictureType(bytes)
    if (!type) return { ok: false, status: 415, error: 'unsupported_media_type' }
    const scan = await scanUpload(bytes, type)
    if (!scan.ok) {
      if (scan.code === 'unavailable') return { ok: false, status: 503, error: 'antivirus_unavailable' }
      return { ok: false, status: 422, error: 'file_blocked' }
    }
    const storedBytes = stripImageMetadata(bytes, type)
    const releaseSlot = acquireUploadSlot(storedBytes.length, UPLOAD_INFLIGHT_MAX)
    if (!releaseSlot) return { ok: false, status: 503, error: 'server_busy' }
    try {
      const probed = probeImageDimensions(storedBytes, type)
      const clampDim = (v?: number): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.min(20_000, Math.round(v)) : 0)
      const width = probed.width || clampDim(dims?.width)
      const height = probed.height || clampDim(dims?.height)
      let fileSalt = store.setting('file_id_salt')
      if (!fileSalt) {
        fileSalt = randomBytes(32).toString('hex')
        store.setSetting('file_id_salt', fileSalt)
      }
      const id = createHmac('sha256', fileSalt).update(storedBytes).digest('hex').slice(0, 32)
      const ref: FileRef = { id, type, width, height }
      if (!store.file(ref.id)) {
        try {
          await given.blob.put(given.blobNamespace, ref, storedBytes, join(place.filesDir, ref.id))
        } catch (error) {
          const detail = error instanceof Error ? error.message : String(error)
          serverError('storage', detail)
          return { ok: false, status: 502, error: 'upload_failed' }
        }
        store.addFile(ref, storedBytes.length, actorId)
      } else if (width > 0 && height > 0) {
        store.addFile(ref, storedBytes.length, actorId)
      }
      const kept = store.file(ref.id)!
      return { ok: true, file: { id: kept.id, type: kept.type, width: kept.width, height: kept.height } }
    } finally {
      releaseSlot()
    }
  }

  const buildDetail = (account: string, appOrigin: string, includePrivateInvite = false): AgentServerDetail | null => {
    const ctx = readContext(account)
    if (!ctx) return null
    const summary = buildSummary(account)
    if (!summary) return null
    const info = place.page.info(true)
    const roles = store.roles()
    const canSeePrivateInvite = includePrivateInvite && !given.open && (
      ctx.placeOwner
      || ctx.placeAdmin
      || Boolean(ctx.rich && canIn(ctx.rich, null, PERM.CREATE_INVITE, roles))
    )
    const inviteKey = canSeePrivateInvite && summary.access === 'private' ? place.door.invite() : ''
    const inviteUrl = summary.access === 'public'
      ? spaceLink(appOrigin, given.slug, 'public')
      : (canSeePrivateInvite ? spaceLink(appOrigin, given.slug, 'private', inviteKey) : null)
    const rawChannels = ctx.active
      ? place.rooms.channelsFor(ctx.active.id).filter((ch) => place.rights.mayIn(ctx.active!.id, ch.id))
      : store.channels()
    const ownerVirtual = !ctx.active && ctx.placeOwner
    const iconId = info.icon?.trim() || null
    const bannerId = info.banner?.trim() || null
    return {
      ...summary,
      icon: iconId,
      iconUrl: iconId ? `${given.address}/files/${iconId}` : null,
      banner: bannerId,
      bannerUrl: bannerId ? `${given.address}/files/${bannerId}` : null,
      site: info.site ?? '',
      rules: info.rules ?? [],
      afkChannelId: info.afkChannelId ?? null,
      afkTimeoutSecs: info.afkTimeoutSecs ?? 600,
      inviteUrl,
      categories: store.categories(),
      channels: rawChannels.map((ch) => toAgentChannel(ch, ctx.rich, ctx.active?.id ?? null, ownerVirtual)),
      roles: store.roles().map(toAgentRole),
      emojis: store.customEmojis().map(toAgentEmoji),
    }
  }

  const createSingleChannel = (
    actorId: string,
    input: AgentChannelInput,
    overrideCategoryId?: string | null,
  ): AgentActionResult<{ created: Channel }> => {
    if (store.channels().length >= AGENT_CHANNELS_MAX) return { ok: false, status: 400, error: 'channels_max' }
    const name = cleanName(input.name)
    if (!name || hasForbiddenIdentityText(name)) return { ok: false, status: 400, error: 'bad_name' }
    const topic = cleanTopic(input.topic)
    if (topic && hasForbiddenIdentityText(topic)) return { ok: false, status: 400, error: 'bad_topic' }
    const kind = input.kind ?? 'text'
    if (kind !== 'text' && kind !== 'voice') return { ok: false, status: 400, error: 'bad_kind' }
    if (store.channels().some((one) => one.kind === kind && place.rights.sameName(one.name, name))) {
      return { ok: false, status: 409, error: 'name_taken' }
    }
    const catId = overrideCategoryId !== undefined ? overrideCategoryId : (input.categoryId ?? null)
    if (catId !== null && !store.category(catId)) return { ok: false, status: 400, error: 'bad_category' }
    if (input.access !== undefined && !isAccessWho(input.access)) return { ok: false, status: 400, error: 'bad_access' }
    if (input.bitrate !== undefined && (typeof input.bitrate !== 'number' || !Number.isFinite(input.bitrate))) {
      return { ok: false, status: 400, error: 'bad_bitrate' }
    }
    if (input.stylePolicy !== undefined && !isChatStyleView(input.stylePolicy)) {
      return { ok: false, status: 400, error: 'bad_style_policy' }
    }
    const bitrate = input.bitrate !== undefined
      ? Math.max(VOICE_BITRATE_MIN, Math.min(VOICE_BITRATE_MAX, Math.round(input.bitrate)))
      : undefined
    const made = store.createChannel(name, kind, undefined, {
      categoryId: catId,
      readonly: Boolean(input.readonly),
      access: input.access ?? 'all',
      muteOnJoin: Boolean(input.muteOnJoin),
      ...(bitrate !== undefined ? { bitrate } : {}),
      ...(input.tags ? { tags: cleanTags(input.tags) } : {}),
      ...(input.stylePolicy && isChatStyleView(input.stylePolicy) ? { stylePolicy: input.stylePolicy } : {}),
    })
    if (input.topic !== undefined) store.setTopic(made.id, topic)
    place.rooms.recordRoomVisit(made.id, actorId, false)
    return { ok: true, created: store.channel(made.id) ?? made }
  }

  return {
    agentServerSummary: buildSummary,
    agentServerDetail: buildDetail,
    agentBootstrapServer(account, accountName, appOrigin, setup) {
      const actor = mutateActor(account, accountName)
      if (!actor.ok) return actor
      if (!actor.placeAdmin) return { ok: false, status: 403, error: 'forbidden' }
      const validationErr = validateAgentServerSetup(setup)
      if (validationErr) return { ok: false, status: 400, error: validationErr }

      if (setup.about !== undefined) store.setSetting('about', cleanAbout(setup.about))
      if (setup.site !== undefined && setup.site !== null) {
        const cleanedSite = setup.site === '' ? '' : cleanSite(setup.site)
        if (cleanedSite === null) return { ok: false, status: 400, error: 'bad_site' }
        store.setSetting('site', cleanedSite)
      }
      if (setup.rules !== undefined) {
        const cleanedRules = cleanRules(setup.rules)
        store.setSetting('rules', cleanedRules.length ? JSON.stringify(cleanedRules) : '')
      }

      // Roles
      for (const r of setup.roles ?? []) {
        const rName = cleanRoleName(r.name)
        if (!rName) return { ok: false, status: 400, error: 'bad_role_name' }
        const permsRes = resolvePermsInput(r)
        if (!permsRes.ok) return { ok: false, status: 400, error: permsRes.error }
        const created = store.createRole({
          name: rName,
          color: cleanRoleColor(r.color),
          badge: cleanRoleBadge(r.badge ?? ''),
          hoist: Boolean(r.hoist),
          ...(permsRes.mask !== undefined ? { perms: permsRes.mask } : {}),
        })
        if (created === 'bad' || created === 'roles_max') return { ok: false, status: 400, error: created }
      }

      // Replace default seeded channels/categories when explicitly requested AND custom channels are provided.
      const customChannelCount =
        (setup.channels?.length ?? 0)
        + (setup.categories ?? []).reduce((sum, cat) => sum + (cat.channels?.length ?? 0), 0)
      if (setup.replaceDefault && customChannelCount > 0) {
        for (const ch of [...store.channels()]) place.rooms.forgetChannel(ch.id)
        for (const cat of [...store.categories()]) store.deleteCategory(cat.id)
        store.setSetting('afk_channel_id', '')
      }

      let afkVoiceId: string | null = null
      for (const catSpec of setup.categories ?? []) {
        if (store.categories().length >= AGENT_CATEGORIES_MAX) return { ok: false, status: 400, error: 'categories_max' }
        const catName = cleanName(catSpec.name)
        if (!catName) return { ok: false, status: 400, error: 'bad_category_name' }
        const existingCat = store.categories().find((c) => place.rights.sameName(c.name, catName))
        const cat = existingCat ?? store.createCategory(catName)
        for (const chSpec of catSpec.channels ?? []) {
          const made = createSingleChannel(actor.memberId, chSpec, cat.id)
          if (!made.ok) return made
          if (made.created.kind === 'voice' && chSpec.afk && !afkVoiceId) {
            afkVoiceId = made.created.id
          }
        }
      }
      for (const chSpec of setup.channels ?? []) {
        const made = createSingleChannel(actor.memberId, chSpec, chSpec.categoryId ?? null)
        if (!made.ok) return made
        if (made.created.kind === 'voice' && chSpec.afk && !afkVoiceId) {
          afkVoiceId = made.created.id
        }
      }
      if (afkVoiceId) store.setSetting('afk_channel_id', afkVoiceId)

      given.onCardChanged?.(true)
      const detail = buildDetail(account, appOrigin, true)
      if (!detail) return { ok: false, status: 500, error: 'server_unavailable' }
      return { ok: true, server: detail }
    },
    async agentUpdateServerSettings(account, accountName, appOrigin, patch) {
      if (patch.remove) return { ok: false, status: 403, error: 'agent_cannot_delete_server' }
      const actor = mutateActor(account, accountName)
      if (!actor.ok) return actor
      if (!actor.placeAdmin) return { ok: false, status: 403, error: 'forbidden' }

      // Validate every field before writing anything.
      let nextName: string | undefined
      if (patch.name !== undefined) {
        nextName = cleanName(patch.name)
        if (!nextName || hasForbiddenIdentityText(nextName)) return { ok: false, status: 400, error: 'bad_name' }
      }
      let nextAbout: string | undefined
      if (patch.about !== undefined) {
        nextAbout = cleanAbout(patch.about)
        if (nextAbout && hasForbiddenIdentityText(nextAbout)) return { ok: false, status: 400, error: 'bad_about' }
      }
      let nextTags: string[] | undefined
      if (patch.tags !== undefined) {
        nextTags = cleanTags(patch.tags)
        if (nextTags.some((tg) => hasForbiddenIdentityText(tg))) return { ok: false, status: 400, error: 'bad_tags' }
      }
      if (patch.icon !== undefined && patch.icon !== null) return { ok: false, status: 400, error: 'bad_icon' }
      if (patch.banner !== undefined && patch.banner !== null) return { ok: false, status: 400, error: 'bad_banner' }
      let nextSite: string | undefined
      if (patch.site !== undefined) {
        if (patch.site === null || patch.site === '') nextSite = ''
        else {
          const cleaned = cleanSite(patch.site)
          if (cleaned === null) return { ok: false, status: 400, error: 'bad_site' }
          nextSite = cleaned
        }
      }
      let nextAccess: PlaceAccess | undefined
      if (patch.access !== undefined) {
        const parsed = parseStrictAccess(patch.access)
        if (!parsed || (given.open && parsed !== 'public')) return { ok: false, status: 400, error: 'bad_access' }
        nextAccess = parsed
      }
      if (patch.afkChannelId !== undefined && patch.afkChannelId !== null && patch.afkChannelId !== '') {
        if (typeof patch.afkChannelId !== 'string' || store.channel(patch.afkChannelId)?.kind !== 'voice') {
          return { ok: false, status: 400, error: 'bad_afk_channel' }
        }
      }
      let nextAfkSecs: number | undefined
      if (patch.afkTimeoutSecs !== undefined) {
        const secs = cleanAfkTimeoutSecs(patch.afkTimeoutSecs)
        if (secs === null) return { ok: false, status: 400, error: 'bad_afk_timeout' }
        nextAfkSecs = secs
      }
      const currentAccess = given.byInvitation
        ? (store.setting('access_mode') === 'public' ? 'public' : 'private')
        : cleanPlaceAccess(store.setting('access_mode'))
      const beforeListing = {
        access: currentAccess,
        name: store.setting('name') ?? '',
        about: store.setting('about') ?? '',
        tags: store.setting('tags') ?? '[]',
      }
      const effectiveAccess = nextAccess ?? currentAccess
      if (patch.rotateInvite && (given.open || (!given.byInvitation && effectiveAccess !== 'private'))) {
        return { ok: false, status: 400, error: 'invite_unsupported' }
      }
      const effectiveName = nextName ?? beforeListing.name
      const effectiveAbout = nextAbout ?? beforeListing.about
      let currentTags: string[] = []
      try { currentTags = cleanTags(JSON.parse(beforeListing.tags)) } catch { currentTags = [] }
      const effectiveTags = nextTags ?? currentTags

      if (!given.open && effectiveAccess === 'public' && currentAccess !== 'public') {
        if (effectiveName && hasForbiddenIdentityText(effectiveName)) return { ok: false, status: 400, error: 'bad_name' }
        if (effectiveAbout && hasForbiddenIdentityText(effectiveAbout)) return { ok: false, status: 400, error: 'bad_about' }
        if (effectiveTags.some((tg) => hasForbiddenIdentityText(tg))) return { ok: false, status: 400, error: 'bad_tags' }
      }

      if (
        !given.open
        && effectiveAccess === 'public'
        && (currentAccess !== 'public' || nextName !== undefined || nextAbout !== undefined || nextTags !== undefined)
        && given.safety?.enabled()
        && given.safety.engine.llmEnabled()
      ) {
        const watchedKeys = ['access_mode', 'name', 'about', 'tags']
        if (patch.icon === null) watchedKeys.push('icon')
        if (patch.banner === null) watchedKeys.push('banner')
        if (nextSite !== undefined) watchedKeys.push('site')
        if (patch.rules !== undefined) watchedKeys.push('rules')
        if (patch.afkChannelId !== undefined) watchedKeys.push('afk_channel_id')
        if (nextAfkSecs !== undefined) watchedKeys.push('afk_timeout_secs')
        if (patch.rotateInvite) watchedKeys.push('invite')
        const watchedRevs = watchedKeys.map((k) => [k, store.settingRev(k)] as const)

        const verdict = await given.safety.engine.reviewPublicServer({
          actorKey: account,
          name: effectiveName,
          about: effectiveAbout,
          tags: effectiveTags,
        })
        if (place.shutDown) return { ok: false, status: 503, error: 'server_unavailable' }
        const recheck = mutateActor(account, accountName)
        if (!recheck.ok) return recheck
        if (!recheck.placeAdmin) return { ok: false, status: 403, error: 'forbidden' }
        if (watchedRevs.some(([k, rev]) => store.settingRev(k) !== rev)) {
          return { ok: false, status: 409, error: 'conflict' }
        }
        if (patch.afkChannelId !== undefined && patch.afkChannelId !== null && patch.afkChannelId !== '') {
          if (typeof patch.afkChannelId !== 'string' || store.channel(patch.afkChannelId)?.kind !== 'voice') {
            return { ok: false, status: 400, error: 'bad_afk_channel' }
          }
        }
        if (verdict?.action === 'rate_limited') {
          return { ok: false, status: 429, error: 'slow' }
        }
        if (verdict?.action === 'block') {
          given.onTelemetry?.('safety_guard', 'public_server_blocked')
          given.safety.alert({ place: 'public-directory', category: verdict.category, action: 'block_public_server', source: 'llm' })
          return { ok: false, status: 400, error: nextName !== undefined ? 'bad_name' : nextAbout !== undefined ? 'bad_about' : nextTags !== undefined ? 'bad_tags' : 'bad_name' }
        }
      }

      let cardChanged = false
      let listChanged = false
      if (nextName !== undefined) {
        store.setSetting('name', nextName)
        cardChanged = true
        listChanged = true
      }
      if (nextAbout !== undefined) {
        store.setSetting('about', nextAbout)
        cardChanged = true
      }
      if (patch.icon === null) {
        const prev = store.setting('icon')
        store.setSetting('icon', '')
        if (prev) place.rooms.letGo(prev)
        cardChanged = true
        listChanged = true
      }
      if (patch.banner === null) {
        const prev = store.setting('banner')
        store.setSetting('banner', '')
        if (prev) place.rooms.letGo(prev)
        given.onTelemetry?.('feat_server_card', 'banner_off')
      }
      if (nextSite !== undefined) store.setSetting('site', nextSite)
      if (patch.rules !== undefined) {
        const rules = cleanRules(patch.rules)
        store.setSetting('rules', rules.length ? JSON.stringify(rules) : '')
      }
      if (nextAccess !== undefined) {
        store.setSetting('access_mode', nextAccess)
        cardChanged = true
        listChanged = true
      }
      if (nextTags !== undefined) {
        store.setSetting('tags', JSON.stringify(nextTags))
        cardChanged = true
      }
      if (patch.afkChannelId !== undefined) {
        store.setSetting('afk_channel_id', patch.afkChannelId ?? '')
      }
      if (nextAfkSecs !== undefined) store.setSetting('afk_timeout_secs', String(nextAfkSecs))
      const accessChanged = nextAccess !== undefined && nextAccess !== currentAccess
      if (patch.rotateInvite) {
        store.setSetting('invite', newKey())
      }
      if (patch.rotateInvite || (!given.byInvitation && accessChanged)) {
        const told = JSON.stringify({ t: 'invite', invite: place.door.invite() } satisfies ServerMessage)
        for (const [memberId, theirs] of sockets) {
          if (place.rights.mayInvite(memberId)) for (const socket of theirs) socket.send(told)
        }
      }
      everyone({ t: 'info', info: place.page.info(true) })
      if (cardChanged) given.onCardChanged?.(listChanged)
      const detail = buildDetail(account, appOrigin, true)
      if (!detail) return { ok: false, status: 500, error: 'server_unavailable' }
      return { ok: true, server: detail }
    },
    async agentSetServerMedia(account, accountName, appOrigin, kind, bytes, dims) {
      const actor = mutateActor(account, accountName)
      if (!actor.ok) return actor
      if (!actor.placeAdmin) return { ok: false, status: 403, error: 'forbidden' }
      let storedFile: FileRef | undefined
      if (bytes === null) {
        const prev = store.setting(kind)
        store.setSetting(kind, '')
        if (prev) place.rooms.letGo(prev)
        if (kind === 'banner') given.onTelemetry?.('feat_server_card', 'banner_off')
      } else {
        const maxBytes = kind === 'banner' ? AGENT_BANNER_MAX_BYTES : AGENT_ICON_MAX_BYTES
        const uploaded = await storeAgentImage(actor.memberId, bytes, maxBytes, dims)
        if (!uploaded.ok) return uploaded
        // Re-verify admin rights and previous file id after async scan/upload (prevents TOCTOU & orphaned blobs).
        const recheck = mutateActor(account, accountName)
        if (!recheck.ok || !recheck.placeAdmin) {
          place.rooms.letGo(uploaded.file.id)
          return recheck.ok ? { ok: false, status: 403, error: 'forbidden' } : recheck
        }
        storedFile = uploaded.file
        const prev = store.setting(kind)
        store.setSetting(kind, storedFile.id)
        if (prev && prev !== storedFile.id) place.rooms.letGo(prev)
        if (kind === 'banner') given.onTelemetry?.('feat_server_card', 'banner')
      }
      everyone({ t: 'info', info: place.page.info(true) })
      if (kind === 'icon') given.onCardChanged?.(true)
      const detail = buildDetail(account, appOrigin, true)
      if (!detail) return { ok: false, status: 500, error: 'server_unavailable' }
      return { ok: true, server: detail, ...(storedFile ? { file: storedFile } : {}) }
    },
    agentListEmojis(account) {
      const ctx = readContext(account)
      if (!ctx) return null
      return store.customEmojis().map(toAgentEmoji)
    },
    async agentAddEmoji(account, accountName, rawName, bytes, dims) {
      const actor = mutateActor(account, accountName)
      if (!actor.ok) return actor
      if (!actor.placeAdmin) return { ok: false, status: 403, error: 'forbidden' }
      const name = cleanCustomEmojiName(rawName)
      if (!name || hasForbiddenIdentityText(name)) return { ok: false, status: 400, error: 'bad_name' }
      if (store.customEmojiByName(name)) return { ok: false, status: 409, error: 'name_taken' }
      if (store.customEmojiCount() >= CUSTOM_EMOJIS_MAX) return { ok: false, status: 400, error: 'emojis_max' }
      const uploaded = await storeAgentImage(actor.memberId, bytes, AGENT_EMOJI_MAX_BYTES, dims)
      if (!uploaded.ok) return uploaded
      const recheck = mutateActor(account, accountName)
      if (!recheck.ok || !recheck.placeAdmin) {
        place.rooms.letGo(uploaded.file.id)
        return recheck.ok ? { ok: false, status: 403, error: 'forbidden' } : recheck
      }
      const added = store.addCustomEmoji(name, uploaded.file.id, recheck.memberId)
      if (added === 'name_taken') {
        place.rooms.letGo(uploaded.file.id)
        return { ok: false, status: 409, error: 'name_taken' }
      }
      if (added === 'emojis_max') {
        place.rooms.letGo(uploaded.file.id)
        return { ok: false, status: 400, error: 'emojis_max' }
      }
      given.onTelemetry?.('feat_custom_emoji', 'add')
      everyone({ t: 'emojis', emojis: store.customEmojis() })
      return { ok: true, emoji: toAgentEmoji(added) }
    },
    agentDeleteEmoji(account, accountName, emojiId) {
      const actor = mutateActor(account, accountName)
      if (!actor.ok) return actor
      if (!actor.placeAdmin) return { ok: false, status: 403, error: 'forbidden' }
      const cleanId = typeof emojiId === 'string' ? emojiId.trim() : ''
      if (!cleanId) return { ok: false, status: 400, error: 'bad_id' }
      const removed = store.deleteCustomEmoji(cleanId)
      if (!removed) return { ok: false, status: 404, error: 'not_found' }
      place.rooms.letGo(removed.fileId)
      given.onTelemetry?.('feat_custom_emoji', 'delete')
      everyone({ t: 'emojis', emojis: store.customEmojis() })
      return { ok: true, deleted: removed.id }
    },
    agentCreateCategory(account, accountName, rawName) {
      const actor = mutateActor(account, accountName)
      if (!actor.ok) return actor
      if (!actor.canManageChannels) return { ok: false, status: 403, error: 'forbidden' }
      if (store.categories().length >= AGENT_CATEGORIES_MAX) return { ok: false, status: 400, error: 'categories_max' }
      const name = cleanName(rawName)
      if (!name || hasForbiddenIdentityText(name)) return { ok: false, status: 400, error: 'bad_name' }
      const category = store.createCategory(name)
      place.rooms.broadcastCategories()
      return { ok: true, category }
    },
    agentRenameCategory(account, accountName, categoryId, rawName) {
      const actor = mutateActor(account, accountName)
      if (!actor.ok) return actor
      if (!actor.canManageChannels) return { ok: false, status: 403, error: 'forbidden' }
      if (!store.category(categoryId)) return { ok: false, status: 404, error: 'not_found' }
      const name = cleanName(rawName)
      if (!name || hasForbiddenIdentityText(name)) return { ok: false, status: 400, error: 'bad_name' }
      store.renameCategory(categoryId, name)
      place.rooms.broadcastCategories()
      return { ok: true, category: store.category(categoryId)! }
    },
    agentDeleteCategory(account, accountName, categoryId) {
      const actor = mutateActor(account, accountName)
      if (!actor.ok) return actor
      if (!actor.canManageChannels) return { ok: false, status: 403, error: 'forbidden' }
      if (!store.category(categoryId)) return { ok: false, status: 404, error: 'not_found' }
      const guard = place.moderation.guardAntiNuke(actor.me, 'channel_delete')
      if (!guard.ok) return { ok: false, status: 429, error: 'slow_down' }
      store.deleteCategory(categoryId)
      place.rooms.broadcastChannels()
      place.rooms.broadcastCategories()
      return { ok: true, deleted: categoryId }
    },
    agentReorderCategories(account, accountName, rawIds) {
      const actor = mutateActor(account, accountName)
      if (!actor.ok) return actor
      if (!actor.canManageChannels) return { ok: false, status: 403, error: 'forbidden' }
      if (!Array.isArray(rawIds) || rawIds.length === 0 || rawIds.some((x) => typeof x !== 'string' || !x)) {
        return { ok: false, status: 400, error: 'bad_ids' }
      }
      if (!store.reorderCategories(rawIds as string[])) return { ok: false, status: 400, error: 'bad_ids' }
      place.rooms.broadcastCategories()
      return { ok: true, categories: store.categories() }
    },
    agentCreateChannel(account, accountName, input) {
      const actor = mutateActor(account, accountName)
      if (!actor.ok) return actor
      if (!actor.canManageChannels) return { ok: false, status: 403, error: 'forbidden' }
      if (input.afk) {
        if ((input.kind ?? 'text') !== 'voice') return { ok: false, status: 400, error: 'bad_afk_channel' }
        if (!actor.placeAdmin) return { ok: false, status: 403, error: 'forbidden' }
      }
      const made = createSingleChannel(actor.memberId, input)
      if (!made.ok) return made
      if (input.afk && made.created.kind === 'voice') {
        store.setSetting('afk_channel_id', made.created.id)
        everyone({ t: 'info', info: place.page.info(true) })
      }
      place.rooms.broadcastChannels()
      given.onCardChanged?.(false)
      return { ok: true, channel: toAgentChannel(made.created, actor.me, actor.memberId, false) }
    },
    agentUpdateChannel(account, accountName, channelId, patch) {
      const actor = mutateActor(account, accountName)
      if (!actor.ok) return actor
      if (!actor.canManageChannels) return { ok: false, status: 403, error: 'forbidden' }
      const target = store.channel(channelId)
      if (!target) return { ok: false, status: 404, error: 'not_found' }
      if (!place.rights.mayIn(actor.memberId, target.id)) return { ok: false, status: 403, error: 'forbidden' }
      const caps = place.rights.channelCaps(actor.memberId, target, { member: actor.me })
      const touchesSettings = patch.topic !== undefined || patch.categoryId !== undefined
        || patch.readonly !== undefined || patch.muteOnJoin !== undefined || patch.bitrate !== undefined
        || patch.tags !== undefined || patch.stylePolicy !== undefined
      if (patch.name !== undefined && !caps.rename) return { ok: false, status: 403, error: 'forbidden' }
      if (touchesSettings && !caps.edit) return { ok: false, status: 403, error: 'forbidden' }
      if (patch.access !== undefined && !caps.changeAccessMode) return { ok: false, status: 403, error: 'forbidden' }

      // Validate before mutating
      let nextName: string | undefined
      if (patch.name !== undefined) {
        nextName = cleanName(patch.name)
        if (!nextName || hasForbiddenIdentityText(nextName)) return { ok: false, status: 400, error: 'bad_name' }
        if (store.channels().some((one) => one.kind === target.kind && one.id !== target.id && place.rights.sameName(one.name, nextName!))) {
          return { ok: false, status: 409, error: 'name_taken' }
        }
      }
      const nextTopic = cleanTopic(patch.topic)
      if (nextTopic && hasForbiddenIdentityText(nextTopic)) return { ok: false, status: 400, error: 'bad_topic' }
      if (patch.categoryId !== undefined && patch.categoryId !== null) {
        if (typeof patch.categoryId !== 'string' || !store.category(patch.categoryId)) {
          return { ok: false, status: 400, error: 'bad_category' }
        }
      }
      if (patch.access !== undefined && !isAccessWho(patch.access)) return { ok: false, status: 400, error: 'bad_access' }
      if (patch.bitrate !== undefined && (typeof patch.bitrate !== 'number' || !Number.isFinite(patch.bitrate))) {
        return { ok: false, status: 400, error: 'bad_bitrate' }
      }
      if (patch.stylePolicy !== undefined && !isChatStyleView(patch.stylePolicy)) {
        return { ok: false, status: 400, error: 'bad_style_policy' }
      }
      if (patch.access !== undefined) {
        if (place.rights.setWho(target, patch.access, actor.me) === 'forbidden') {
          return { ok: false, status: 403, error: 'forbidden' }
        }
      }
      if (nextName !== undefined) store.renameChannel(target.id, nextName)
      if (patch.categoryId !== undefined) store.setChannelCategory(target.id, patch.categoryId)
      if (patch.topic !== undefined) store.setTopic(target.id, nextTopic)
      if (patch.readonly !== undefined) {
        const ro = Boolean(patch.readonly)
        store.setReadonly(target.id, ro)
        if (!ro) {
          const curMemOv = store.channelOverrides(target.id).find((o) => o.targetKind === 'role' && o.targetId === SYSTEM_ROLE_IDS.MEMBER)
          if (curMemOv && (curMemOv.deny & PERM.SEND_MESSAGES) !== 0) {
            const nextDeny = curMemOv.deny & ~PERM.SEND_MESSAGES
            if (curMemOv.allow === 0 && nextDeny === 0) store.clearChannelOverride(target.id, 'role', SYSTEM_ROLE_IDS.MEMBER)
            else store.setChannelOverride(target.id, 'role', SYSTEM_ROLE_IDS.MEMBER, curMemOv.allow, nextDeny)
          }
        }
      }
      if (patch.muteOnJoin !== undefined) store.setMuteOnJoin(target.id, Boolean(patch.muteOnJoin))
      if (patch.bitrate !== undefined) {
        const br = Math.max(VOICE_BITRATE_MIN, Math.min(VOICE_BITRATE_MAX, Math.round(patch.bitrate)))
        store.setBitrate(target.id, br)
      }
      if (patch.tags !== undefined) store.setRoomTags(target.id, cleanTags(patch.tags))
      if (patch.stylePolicy !== undefined && isChatStyleView(patch.stylePolicy)) store.setStylePolicy(target.id, patch.stylePolicy)

      place.rooms.broadcastChannels()
      const fresh = store.channel(target.id)!
      return { ok: true, channel: toAgentChannel(fresh, actor.me, actor.memberId, false) }
    },
    async agentSetChannelImage(account, accountName, channelId, bytes, dims) {
      const actor = mutateActor(account, accountName)
      if (!actor.ok) return actor
      if (!actor.canManageChannels) return { ok: false, status: 403, error: 'forbidden' }
      const target = store.channel(channelId)
      if (!target || (target.kind !== 'voice' && target.kind !== 'text')) return { ok: false, status: 404, error: 'not_found' }
      if (!place.rights.mayIn(actor.memberId, target.id)) return { ok: false, status: 403, error: 'forbidden' }
      const caps = place.rights.channelCaps(actor.memberId, target, { member: actor.me })
      if (!caps.edit) return { ok: false, status: 403, error: 'forbidden' }
      let storedFile: FileRef | undefined
      if (bytes === null) {
        const prev = target.image
        store.setImage(target.id, null)
        if (prev) place.rooms.letGo(prev)
      } else {
        const uploaded = await storeAgentImage(actor.memberId, bytes, AGENT_ICON_MAX_BYTES, dims)
        if (!uploaded.ok) return uploaded
        const recheck = mutateActor(account, accountName)
        const latest = store.channel(channelId)
        const reCaps = recheck.ok && latest ? place.rights.channelCaps(recheck.memberId, latest, { member: recheck.me }) : null
        if (!recheck.ok || !recheck.canManageChannels || !latest || !reCaps?.edit) {
          place.rooms.letGo(uploaded.file.id)
          return recheck.ok ? { ok: false, status: latest ? 403 : 404, error: latest ? 'forbidden' : 'not_found' } : recheck
        }
        storedFile = uploaded.file
        const prev = latest.image
        store.setImage(latest.id, storedFile.id)
        if (prev && prev !== storedFile.id) place.rooms.letGo(prev)
      }
      place.rooms.broadcastChannels()
      const fresh = store.channel(target.id)!
      return { ok: true, channel: toAgentChannel(fresh, actor.me, actor.memberId, false), ...(storedFile ? { file: storedFile } : {}) }
    },
    agentDeleteChannel(account, accountName, channelId) {
      const actor = mutateActor(account, accountName)
      if (!actor.ok) return actor
      if (!actor.canManageChannels) return { ok: false, status: 403, error: 'forbidden' }
      const target = store.channel(channelId)
      if (!target) return { ok: false, status: 404, error: 'not_found' }
      if (!place.rights.mayIn(actor.memberId, target.id)) return { ok: false, status: 403, error: 'forbidden' }
      const caps = place.rights.channelCaps(actor.memberId, target, { member: actor.me })
      if (!caps.delete) return { ok: false, status: 403, error: 'forbidden' }
      if (!target.ephemeral) {
        const guard = place.moderation.guardAntiNuke(actor.me, 'channel_delete')
        if (!guard.ok) return { ok: false, status: 429, error: 'slow_down' }
      }
      place.rooms.keepAlive(target.id)
      place.rooms.forgetChannel(target.id)
      for (const [member, voice] of [...voices]) {
        if (voice.channel === target.id) {
          place.voice.cancelLeave(member)
          voices.delete(member)
          lastVoiceActiveAt.delete(member)
          serverMuted.delete(member)
          holders.delete(member)
          place.members.announce(member)
        }
      }
      place.e2ee.clearChannel(target.id)
      if (target.kind === 'voice') {
        place.mls.clearRoom(target.id)
        media.close(target.id)
      }
      if (store.setting('afk_channel_id') === target.id) {
        store.setSetting('afk_channel_id', '')
        everyone({ t: 'info', info: place.page.info(true) })
      }
      place.rooms.broadcastChannels()
      given.onCardChanged?.(false)
      return { ok: true, deleted: target.id }
    },
    agentReorderChannels(account, accountName, kind, rawIds) {
      const actor = mutateActor(account, accountName)
      if (!actor.ok) return actor
      if (!actor.canManageChannels) return { ok: false, status: 403, error: 'forbidden' }
      if ((kind !== 'text' && kind !== 'voice') || !Array.isArray(rawIds) || rawIds.length === 0 || rawIds.some((x) => typeof x !== 'string' || !x)) {
        return { ok: false, status: 400, error: 'bad_ids' }
      }
      let finalIds = rawIds as string[]
      if (given.open && kind === 'voice') {
        const pinnedLobby = store.channels().find((one) => isPermanentHubLobby(one, true))
        if (pinnedLobby) finalIds = [pinnedLobby.id, ...finalIds.filter((x) => x !== pinnedLobby.id)]
      }
      if (!store.reorderChannels(kind, finalIds)) return { ok: false, status: 400, error: 'bad_ids' }
      place.rooms.broadcastChannels()
      const visible = place.rooms.channelsFor(actor.memberId).filter((c) => c.kind === kind && place.rights.mayIn(actor.memberId, c.id))
      return {
        ok: true,
        channels: visible.map((ch) => toAgentChannel(ch, actor.me, actor.memberId, false)),
      }
    },
    agentCreateRole(account, accountName, input) {
      const actor = mutateActor(account, accountName)
      if (!actor.ok) return actor
      if (!actor.canManageRoles) return { ok: false, status: 403, error: 'forbidden' }
      const name = cleanRoleName(input.name)
      if (!name) return { ok: false, status: 400, error: 'bad_name' }
      const permsRes = resolvePermsInput(input)
      if (!permsRes.ok) return { ok: false, status: 400, error: permsRes.error }
      const curRoles = store.roles()
      const perms = permsRes.mask === undefined
        ? undefined
        : (actor.placeAdmin ? permsRes.mask : permsRes.mask & actorPermMask(actor.me, false, curRoles))
      const created = store.createRole({
        name,
        color: cleanRoleColor(input.color),
        badge: cleanRoleBadge(input.badge ?? ''),
        hoist: Boolean(input.hoist),
        ...(perms !== undefined ? { perms } : {}),
      })
      if (created === 'bad' || created === 'roles_max') return { ok: false, status: 400, error: created }
      place.moderation.logMod('', actor.me, 'role-create', null, created.name)
      given.onTelemetry?.('ux_roles', 'role_create')
      place.rooms.broadcastRoles()
      return { ok: true, role: toAgentRole(created) }
    },
    agentUpdateRole(account, accountName, roleId, patch) {
      const actor = mutateActor(account, accountName)
      if (!actor.ok) return actor
      const curRoles = store.roles()
      const target = store.role(roleId)
      if (!target) return { ok: false, status: 404, error: 'not_found' }
      if (!canManageRole(actor.me, target, curRoles)) return { ok: false, status: 403, error: 'forbidden' }
      let nextPerms: number | undefined
      if (patch.perms !== undefined || patch.permissions !== undefined) {
        const permsRes = resolvePermsInput(patch)
        if (!permsRes.ok) return { ok: false, status: 400, error: permsRes.error }
        const masked = permsRes.mask!
        if (!actor.placeAdmin) {
          const held = actorPermMask(actor.me, false, curRoles)
          const added = masked & ~target.perms
          if ((added & ~held) !== 0) return { ok: false, status: 403, error: 'forbidden' }
          if ((target.perms & PERM.MANAGE_ROLES) !== 0 && (masked & PERM.MANAGE_ROLES) === 0) {
            const simulated = curRoles.map((r) => (r.id === target.id ? { ...r, perms: masked } : r))
            if (!canIn(actor.me, null, PERM.MANAGE_ROLES, simulated)) return { ok: false, status: 403, error: 'forbidden' }
          }
        }
        nextPerms = masked
      }
      let nextName: string | undefined
      if (patch.name !== undefined) {
        nextName = cleanRoleName(patch.name)
        if (!nextName) return { ok: false, status: 400, error: 'bad_name' }
      }
      const beforeAccess = nextPerms !== undefined
        ? place.reads.captureReadableText(target.isSystem ? undefined : store.membersWithRole(target.id))
        : null
      const updated = store.updateRole(target.id, {
        ...(nextName !== undefined ? { name: nextName } : {}),
        ...(patch.color !== undefined ? { color: cleanRoleColor(patch.color, target.color) } : {}),
        ...(patch.badge !== undefined ? { badge: cleanRoleBadge(patch.badge) } : {}),
        ...(patch.hoist !== undefined ? { hoist: Boolean(patch.hoist) } : {}),
        ...(nextPerms !== undefined ? { perms: nextPerms } : {}),
      })
      if (!updated) return { ok: false, status: 400, error: 'bad' }
      if (beforeAccess) place.reads.baselineNewlyReadable(beforeAccess)
      place.moderation.logMod('', actor.me, 'role-update', null, updated.name)
      given.onTelemetry?.('ux_roles', 'role_update')
      place.rooms.broadcastRoles()
      if (nextPerms !== undefined) {
        place.rights.changed(target.isSystem ? undefined : { memberIds: new Set(store.membersWithRole(target.id)) })
      }
      return { ok: true, role: toAgentRole(updated) }
    },
    agentDeleteRole(account, accountName, roleId) {
      const actor = mutateActor(account, accountName)
      if (!actor.ok) return actor
      const curRoles = store.roles()
      const target = store.role(roleId)
      if (!target) return { ok: false, status: 404, error: 'not_found' }
      if (target.isSystem) return { ok: false, status: 400, error: 'system_role' }
      if (!canManageRole(actor.me, target, curRoles)) return { ok: false, status: 403, error: 'forbidden' }
      const guard = place.moderation.guardAntiNuke(actor.me, 'role_delete')
      if (!guard.ok) return { ok: false, status: 429, error: 'slow_down' }
      const affected = store.membersWithRole(target.id)
      const beforeAccess = place.reads.captureReadableText(affected)
      if (!store.deleteRole(target.id)) return { ok: false, status: 400, error: 'bad' }
      place.reads.baselineNewlyReadable(beforeAccess)
      place.moderation.logMod('', actor.me, 'role-delete', null, target.name)
      given.onTelemetry?.('ux_roles', 'role_delete')
      place.rooms.broadcastRoles()
      for (const mid of affected) place.members.announce(mid)
      place.rights.changed({ memberIds: new Set(affected) })
      return { ok: true, deleted: target.id }
    },
    agentReorderRoles(account, accountName, rawIds) {
      const actor = mutateActor(account, accountName)
      if (!actor.ok) return actor
      if (!actor.canManageRoles) return { ok: false, status: 403, error: 'forbidden' }
      if (!Array.isArray(rawIds) || rawIds.some((x) => typeof x !== 'string')) {
        return { ok: false, status: 400, error: 'bad_ids' }
      }
      const curRoles = store.roles()
      const byId = new Map(curRoles.map((r) => [r.id, r]))
      const nextMiddle: string[] = []
      const seen = new Set<string>()
      for (const rid of rawIds as string[]) {
        const r = byId.get(rid)
        if (!r || r.id === SYSTEM_ROLE_IDS.OWNER || r.isDefault || seen.has(rid)) continue
        seen.add(rid)
        nextMiddle.push(rid)
      }
      for (const r of curRoles) {
        if (r.id !== SYSTEM_ROLE_IDS.OWNER && !r.isDefault && !seen.has(r.id)) nextMiddle.push(r.id)
      }
      if (!actor.placeOwner) {
        const myPos = highestRolePosition(actor.me, curRoles)
        const lockedOrder = curRoles.filter((r) => r.id !== SYSTEM_ROLE_IDS.OWNER && !r.isDefault && r.position >= myPos).map((r) => r.id)
        for (let i = 0; i < lockedOrder.length; i += 1) {
          if (nextMiddle[i] !== lockedOrder[i]) return { ok: false, status: 403, error: 'forbidden' }
        }
      }
      store.reorderRoles(nextMiddle)
      place.moderation.logMod('', actor.me, 'role-reorder')
      given.onTelemetry?.('ux_roles', 'role_reorder')
      place.rooms.broadcastRoles()
      return { ok: true, roles: store.roles().map(toAgentRole) }
    },
    agentListWebhooks(account, accountName, channelId) {
      const actor = mutateActor(account, accountName)
      if (!actor.ok) return actor
      const target = typeof channelId === 'string' ? place.hooks.webhookTargetChannel(channelId) : null
      if (!target) return { ok: false, status: 400, error: 'bad' }
      if (!place.rights.mayIn(actor.memberId, target.text.id)) return { ok: false, status: 403, error: 'forbidden' }
      if (!place.rights.channelCaps(actor.memberId, target.room ?? target.text, { member: actor.me }).manageWebhooks) {
        return { ok: false, status: 403, error: 'forbidden' }
      }
      return { ok: true, webhooks: store.webhooks(target.text.id) }
    },
    agentCreateWebhook(account, accountName, channelId, input: AgentWebhookInput) {
      const actor = mutateActor(account, accountName)
      if (!actor.ok) return actor
      const target = typeof channelId === 'string' ? place.hooks.webhookTargetChannel(channelId) : null
      if (!target) return { ok: false, status: 400, error: 'bad' }
      if (!place.rights.mayIn(actor.memberId, target.text.id)) return { ok: false, status: 403, error: 'forbidden' }
      if (!place.rights.channelCaps(actor.memberId, target.room ?? target.text, { member: actor.me }).manageWebhooks) {
        return { ok: false, status: 403, error: 'forbidden' }
      }
      const name = cleanWebhookName(input.name)
      if (!name || hasForbiddenIdentityText(name)) return { ok: false, status: 400, error: 'bad_name' }
      if (store.webhooks(target.text.id).length >= WEBHOOK_MAX_PER_CHANNEL || store.webhookCount() >= WEBHOOK_MAX_PER_SPACE) {
        return { ok: false, status: 400, error: 'webhooks_max' }
      }
      const color = cleanWebhookColor(input.color)
      const rawSecret = input.githubSecret === undefined || input.githubSecret === null
        ? ''
        : typeof input.githubSecret === 'string'
          ? input.githubSecret.trim()
          : null
      if (rawSecret === null) return { ok: false, status: 400, error: 'bad_github_secret' }
      if (rawSecret && (rawSecret.length < 8 || rawSecret.length > 128)) {
        return { ok: false, status: 400, error: 'bad_github_secret' }
      }
      const hookId = generateWebhookId()
      const token = generateWebhookToken()
      const webhook = store.createWebhook({
        id: hookId,
        channel: target.text.id,
        room: target.room?.id ?? null,
        name,
        color,
        tokenHash: hashWebhookToken(token),
        tokenHint: token.slice(-4),
        ...(rawSecret ? { githubSecret: rawSecret } : {}),
        createdBy: actor.memberId,
      })
      place.moderation.logMod(target.room?.id ?? '', actor.me, 'webhook-create', null, name)
      const base = given.address.replace(/\/$/, '')
      const url = `${base}/api/webhooks/${hookId}/${token}`
      return { ok: true, webhook, url, githubUrl: `${url}/github` }
    },
    agentUpdateWebhook(account, accountName, channelId, webhookId, patch: AgentWebhookUpdatePatch) {
      const actor = mutateActor(account, accountName)
      if (!actor.ok) return actor
      const target = typeof channelId === 'string' ? place.hooks.webhookTargetChannel(channelId) : null
      if (!target) return { ok: false, status: 400, error: 'bad' }
      if (!place.rights.mayIn(actor.memberId, target.text.id)) return { ok: false, status: 403, error: 'forbidden' }
      if (!place.rights.channelCaps(actor.memberId, target.room ?? target.text, { member: actor.me }).manageWebhooks) {
        return { ok: false, status: 403, error: 'forbidden' }
      }
      const existing = typeof webhookId === 'string' ? store.webhook(webhookId) : null
      if (!existing || existing.channel !== target.text.id) return { ok: false, status: 404, error: 'not_found' }
      const next: { name?: string; color?: string; enabled?: boolean; githubSecret?: string | null } = {}
      if (patch.name !== undefined) {
        const name = cleanWebhookName(patch.name)
        if (!name || hasForbiddenIdentityText(name)) return { ok: false, status: 400, error: 'bad_name' }
        next.name = name
      }
      if (patch.color !== undefined) next.color = cleanWebhookColor(patch.color)
      if (patch.enabled !== undefined) {
        if (typeof patch.enabled !== 'boolean') return { ok: false, status: 400, error: 'bad' }
        next.enabled = patch.enabled
      }
      if (patch.githubSecret !== undefined) {
        if (patch.githubSecret === null || patch.githubSecret === '') {
          next.githubSecret = null
        } else if (typeof patch.githubSecret === 'string') {
          const trimmed = patch.githubSecret.trim()
          if (trimmed.length < 8 || trimmed.length > 128) return { ok: false, status: 400, error: 'bad_github_secret' }
          next.githubSecret = trimmed
        } else {
          return { ok: false, status: 400, error: 'bad_github_secret' }
        }
      }
      const updated = store.updateWebhook(webhookId, target.text.id, next)
      if (!updated) return { ok: false, status: 400, error: 'bad' }
      if (next.enabled !== undefined) {
        place.moderation.logMod(target.room?.id ?? '', actor.me, next.enabled ? 'webhook-resume' : 'webhook-pause', null, updated.name)
      }
      return { ok: true, webhook: updated }
    },
    async agentSetWebhookAvatar(account, accountName, channelId, webhookId, bytes, dims) {
      const actor = mutateActor(account, accountName)
      if (!actor.ok) return actor
      const target = typeof channelId === 'string' ? place.hooks.webhookTargetChannel(channelId) : null
      if (!target) return { ok: false, status: 400, error: 'bad' }
      if (!place.rights.mayIn(actor.memberId, target.text.id)) return { ok: false, status: 403, error: 'forbidden' }
      if (!place.rights.channelCaps(actor.memberId, target.room ?? target.text, { member: actor.me }).manageWebhooks) {
        return { ok: false, status: 403, error: 'forbidden' }
      }
      const existing = typeof webhookId === 'string' ? store.webhook(webhookId) : null
      if (!existing || existing.channel !== target.text.id) return { ok: false, status: 404, error: 'not_found' }
      let storedFile: FileRef | undefined
      let nextAvatar: string | null = null
      if (bytes !== null) {
        const uploaded = await storeAgentImage(actor.memberId, bytes, AGENT_ICON_MAX_BYTES, dims)
        if (!uploaded.ok) return uploaded
        const recheck = mutateActor(account, accountName)
        const latestHook = store.webhook(webhookId)
        const canManage = recheck.ok && latestHook && latestHook.channel === target.text.id
          && place.rights.mayIn(recheck.memberId, target.text.id)
          && place.rights.channelCaps(recheck.memberId, target.room ?? target.text, { member: recheck.me }).manageWebhooks
        if (!recheck.ok || !canManage) {
          place.rooms.letGo(uploaded.file.id)
          return recheck.ok ? { ok: false, status: latestHook ? 403 : 404, error: latestHook ? 'forbidden' : 'not_found' } : recheck
        }
        storedFile = uploaded.file
        nextAvatar = storedFile.id
      }
      const prevAvatar = store.webhook(webhookId)?.avatar
      const updated = store.updateWebhook(webhookId, target.text.id, { avatar: nextAvatar })
      if (!updated) {
        if (storedFile) place.rooms.letGo(storedFile.id)
        return { ok: false, status: 404, error: 'not_found' }
      }
      if (prevAvatar && prevAvatar !== nextAvatar) place.rooms.letGo(prevAvatar)
      place.rooms.toWhoMay(target.text.id, { t: 'webhook_avatar', channel: target.text.id, id: updated.id, avatar: updated.avatar ?? null })
      given.onTelemetry?.('feat_webhook', nextAvatar ? 'avatar_set' : 'avatar_clear')
      return { ok: true, webhook: updated, ...(storedFile ? { file: storedFile } : {}) }
    },
    agentRotateWebhook(account, accountName, channelId, webhookId) {
      const actor = mutateActor(account, accountName)
      if (!actor.ok) return actor
      const target = typeof channelId === 'string' ? place.hooks.webhookTargetChannel(channelId) : null
      if (!target) return { ok: false, status: 400, error: 'bad' }
      if (!place.rights.mayIn(actor.memberId, target.text.id)) return { ok: false, status: 403, error: 'forbidden' }
      if (!place.rights.channelCaps(actor.memberId, target.room ?? target.text, { member: actor.me }).manageWebhooks) {
        return { ok: false, status: 403, error: 'forbidden' }
      }
      const existing = typeof webhookId === 'string' ? store.webhook(webhookId) : null
      if (!existing || existing.channel !== target.text.id) return { ok: false, status: 404, error: 'not_found' }
      const token = generateWebhookToken()
      const rotated = store.rotateWebhook(webhookId, target.text.id, hashWebhookToken(token), token.slice(-4))
      if (!rotated) return { ok: false, status: 404, error: 'not_found' }
      place.moderation.logMod(target.room?.id ?? '', actor.me, 'webhook-rotate', null, rotated.name)
      const base = given.address.replace(/\/$/, '')
      const url = `${base}/api/webhooks/${rotated.id}/${token}`
      return { ok: true, webhook: rotated, url, githubUrl: `${url}/github` }
    },
    agentDeleteWebhook(account, accountName, channelId, webhookId) {
      const actor = mutateActor(account, accountName)
      if (!actor.ok) return actor
      const target = typeof channelId === 'string' ? place.hooks.webhookTargetChannel(channelId) : null
      if (!target) return { ok: false, status: 400, error: 'bad' }
      if (!place.rights.mayIn(actor.memberId, target.text.id)) return { ok: false, status: 403, error: 'forbidden' }
      if (!place.rights.channelCaps(actor.memberId, target.room ?? target.text, { member: actor.me }).manageWebhooks) {
        return { ok: false, status: 403, error: 'forbidden' }
      }
      const existing = typeof webhookId === 'string' ? store.webhook(webhookId) : null
      if (!existing || existing.channel !== target.text.id) return { ok: false, status: 404, error: 'not_found' }
      if (!store.deleteWebhook(webhookId, target.text.id)) return { ok: false, status: 404, error: 'not_found' }
      if (existing.avatar) place.rooms.letGo(existing.avatar)
      place.moderation.logMod(target.room?.id ?? '', actor.me, 'webhook-delete', null, existing.name)
      return { ok: true, deleted: webhookId }
    },
  } satisfies Partial<Live>
}
