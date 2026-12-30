import { cleanName, cleanTags, isRoomTag, NAME_MAX, type Channel, type RoomTag } from '../../../shared/protocol'
import { isPermanentHubLobby, PERM } from '../../../shared/roles'
import { hasForbiddenIdentityText } from '../../services/safety'
import type { Handlers, Place } from '../types'

/** The place's channels and the categories that hold them. */
export const channelsMessages = (place: Place) => {
  const { given, store, media, voices, holders, lastVoiceActiveAt, serverMuted, everyone, tell, fail } = place
  return {
    channel({ ws, id, me, placeAdmin }, message) {
      // Single Source of Truth: every channel op checks `place.rights.placeCaps` / `place.rights.channelCaps`.
      const myAccount = store.accountOfMember(id)
      const hasAccount = !!myAccount
      const pCaps = place.rights.placeCaps(id, me)
      const canManageCh = pCaps.manageChannels
      if (message.op === 'reorder') {
        if (!canManageCh) return fail(ws, 'forbidden')
        if ((message.kind !== 'text' && message.kind !== 'voice' && message.kind !== 'all') || !Array.isArray(message.ids) || message.ids.length === 0) {
          return fail(ws, 'bad')
        }
        const ids = message.ids.map((x) => (typeof x === 'string' ? x : ''))
        if (ids.some((x) => !x)) return fail(ws, 'bad')
        let finalIds = ids
        if (given.open && (message.kind === 'voice' || message.kind === 'all')) {
          const pinnedLobby = store.channels().find((one) => isPermanentHubLobby(one, true))
          if (pinnedLobby) {
            if (message.kind === 'voice') {
              finalIds = [pinnedLobby.id, ...ids.filter((x) => x !== pinnedLobby.id)]
            } else {
              // Keep permanent Hub Lobby first among voice channels in unified reorders.
              const voiceSet = new Set(store.channels().filter((c) => c.kind === 'voice').map((c) => c.id))
              const filtered = ids.filter((x) => x !== pinnedLobby.id)
              const firstVoiceIdx = filtered.findIndex((x) => voiceSet.has(x))
              if (firstVoiceIdx >= 0) filtered.splice(firstVoiceIdx, 0, pinnedLobby.id)
              else filtered.push(pinnedLobby.id)
              finalIds = filtered
            }
          }
        }
        if (!store.reorderChannels(message.kind, finalIds)) return fail(ws, 'bad')
        place.rooms.broadcastChannels()
        return
      }
      if (message.op === 'set_category') {
        if (!canManageCh) return fail(ws, 'forbidden')
        const targetId = typeof message.id === 'string' ? message.id : ''
        const catId = message.categoryId === null ? null : (typeof message.categoryId === 'string' ? message.categoryId : undefined)
        if (!targetId || catId === undefined) return fail(ws, 'bad')
        const targetCh = store.channel(targetId)
        if (!targetCh) return fail(ws, 'bad')
        if (!place.rights.mayIn(id, targetCh.id) || !place.rights.channelCaps(id, targetCh, { member: me, pCaps }).rename) {
          return fail(ws, 'forbidden')
        }
        if (!store.setChannelCategory(targetId, catId)) return fail(ws, 'bad')
        place.rooms.broadcastChannels()
        return
      }
      if (message.op === 'clone') {
        if (!canManageCh) return fail(ws, 'forbidden')
        const src = typeof message.id === 'string' ? store.channel(message.id) : null
        if (!src) return fail(ws, 'bad')
        if (!place.rights.mayIn(id, src.id)) return fail(ws, 'forbidden')
        const existing = store.channels().filter((one) => one.kind === src.kind)
        const suffix = '-copie'
        const basePrefix = src.name.slice(0, Math.max(1, NAME_MAX - suffix.length))
        let cloneName = cleanName(`${basePrefix}${suffix}`)
        if (existing.some((one) => place.rights.sameName(one.name, cloneName))) {
          for (let n = 2; n < 100; n += 1) {
            const sfx = `${suffix}-${n}`
            const cand = cleanName(`${src.name.slice(0, Math.max(1, NAME_MAX - sfx.length))}${sfx}`)
            if (!existing.some((one) => place.rights.sameName(one.name, cand))) { cloneName = cand; break }
          }
        }
        if (!cloneName) return fail(ws, 'bad')
        const cloneOwner = given.open && (!canManageCh || src.ephemeral || (src.kind === 'voice' && !src.categoryId && store.categories().length === 0)) ? id : undefined
        const created = store.cloneChannel(src.id, cloneName, cloneOwner)
        if (!created) return fail(ws, 'bad')
        place.rooms.recordRoomVisit(created.id, id, false)
        if (created.ephemeral) place.rooms.expireIfEmpty(created.id)
        place.rooms.broadcastChannels()
        return
      }
      const was = message.op === 'create' ? null : store.channel(message.id)
      if (message.op !== 'create' && !was) {
        if (message.op === 'delete') {
          const prior = place.rooms.cascadedTexts.get(message.id)
          if (prior && prior.by === id && Date.now() - prior.at < 10_000) {
            place.rooms.cascadedTexts.delete(message.id)
            return
          }
        }
        return fail(ws, 'bad')
      }
      const wasCaps = was ? place.rights.channelCaps(id, was, { member: me, pCaps }) : null
      const may = message.op === 'create'
        ? canManageCh
        : message.op === 'delete'
          ? Boolean(wasCaps?.delete)
          : Boolean(wasCaps?.rename)
      if (!may) return fail(ws, 'forbidden')
      const named = (name: string, kind: Channel['kind']): boolean => store.channels().some((one) => one.kind === kind && one.id !== was?.id && place.rights.sameName(one.name, name))
      if (message.op === 'delete') {
        if (!was?.ephemeral) {
          const guard = place.moderation.guardAntiNuke(me, 'channel_delete')
          if (!guard.ok) return tell(ws, { t: 'error', code: 'slow_down', wait: guard.wait })
        }
        place.rooms.keepAlive(message.id)
        place.rooms.forgetChannel(message.id)
        for (const [member, voice] of [...voices]) if (voice.channel === message.id) { place.voice.cancelLeave(member); voices.delete(member); lastVoiceActiveAt.delete(member); serverMuted.delete(member); holders.delete(member); place.members.announce(member) }
        place.mls.clearRoom(message.id)
        place.e2ee.clearChannel(message.id)
        media.close(message.id)
        if (store.setting('afk_channel_id') === message.id) {
          store.setSetting('afk_channel_id', '')
          everyone({ t: 'info', info: place.page.info(true) })
        }
      } else {
        const name = cleanName(message.name)
        if (!name || hasForbiddenIdentityText(name)) return fail(ws, 'bad')
        if (message.op === 'create') {
          if (message.kind !== 'text' && message.kind !== 'voice') return fail(ws, 'bad')
          const closed = Boolean(message.closed)
          const encrypted = Boolean(message.encrypted)
          if (encrypted && (message.kind !== 'text' || !closed)) return fail(ws, 'bad')
          // Never silently publish a room an older client asked to lock.
          if (place.roleRooms && closed && !encrypted) return fail(ws, 'forbidden')
          const access = !closed ? 'all' : place.roleRooms ? 'roles' : 'key'
          if (given.open) {
            if (message.kind === 'voice') {
              // On the shared hub, empty ephemeral rooms from other owners waiting to expire are invisible
              // in the Hall: reclaim them immediately so creating a room never fails with "name_taken" on an empty screen.
              const stale = store.channels().find((one) => one.kind === 'voice' && one.ephemeral && one.owner && one.owner !== id && place.rights.sameName(one.name, name))
              if (stale && ![...voices.values()].some((v) => v.channel === stale.id)) {
                place.rooms.keepAlive(stale.id)
                place.rooms.forgetChannel(stale.id)
                media.close(stale.id)
              }
            }
            // On the shared open hub, regular signed-in members create voice rooms; text channels require channel management rights.
            if (!canManageCh && message.kind === 'text') return fail(ws, 'forbidden')
            if (named(name, message.kind)) return fail(ws, 'name_taken')
          }
          const isVoice = message.kind === 'voice'
          const ephemeral = isVoice ? (given.open && !placeAdmin && !hasAccount ? true : (message.ephemeral ?? Boolean(given.open))) : false
          const tag: RoomTag | '' = isVoice && isRoomTag(message.tag) ? message.tag : ''
          const tags: string[] = isVoice ? cleanTags(message.tags) : []
          const readonly = Boolean(message.readonly)
          const noInvite = isVoice ? Boolean(message.noInvite) : false
          const micLocked = isVoice ? Boolean(message.micLocked) : false
          const muteOnJoin = isVoice ? Boolean(message.muteOnJoin || micLocked) : false
          const modKickOnly = isVoice ? Boolean(message.modKickOnly) : false
          const catId = typeof message.categoryId === 'string' && store.category(message.categoryId) ? message.categoryId : null
          // Permanent server channels (text channels or channels on categorized servers/categories) created by channel managers belong to the server (unowned), not personally to their creator.
          const channelOwner = given.open && (!canManageCh || ephemeral || (isVoice && !catId && store.categories().length === 0)) ? id : undefined
          const created = store.createChannel(name, message.kind, channelOwner, { ephemeral, tag, tags, readonly, noInvite, access, encrypted, muteOnJoin, micLocked, modKickOnly, categoryId: catId })
          if (access === 'key') store.grantRoomKey(created.id, id)
          if (encrypted && place.roleRooms) store.setChannelOverride(created.id, 'member', id, PERM.VIEW_CHANNEL, 0)
          place.rooms.recordRoomVisit(created.id, id, false)
          if (ephemeral) place.rooms.expireIfEmpty(created.id)
        } else {
          if (given.open && named(name, was!.kind)) return fail(ws, 'name_taken')
          store.renameChannel(message.id, name)
        }
      }
      place.rooms.broadcastChannels()
    },
    category({ ws, id, me }, message) {
      if (!place.rights.placeCaps(id, me).manageChannels) return fail(ws, 'forbidden')
      if (message.op === 'create') {
        const name = cleanName(message.name)
        if (!name || hasForbiddenIdentityText(name)) return fail(ws, 'bad')
        store.createCategory(name)
        place.rooms.broadcastCategories()
        return
      }
      if (message.op === 'rename') {
        const name = cleanName(message.name)
        if (!name || hasForbiddenIdentityText(name) || typeof message.id !== 'string' || !store.category(message.id)) return fail(ws, 'bad')
        store.renameCategory(message.id, name)
        place.rooms.broadcastCategories()
        return
      }
      if (message.op === 'delete') {
        if (typeof message.id !== 'string' || !store.category(message.id)) return fail(ws, 'bad')
        const guard = place.moderation.guardAntiNuke(me, 'channel_delete')
        if (!guard.ok) return tell(ws, { t: 'error', code: 'slow_down', wait: guard.wait })
        store.deleteCategory(message.id)
        place.rooms.broadcastChannels()
        place.rooms.broadcastCategories()
        return
      }
      if (message.op === 'reorder') {
        if (!Array.isArray(message.ids) || message.ids.length === 0) return fail(ws, 'bad')
        const ids = message.ids.map((x) => (typeof x === 'string' ? x : ''))
        if (ids.some((x) => !x)) return fail(ws, 'bad')
        if (!store.reorderCategories(ids)) return fail(ws, 'bad')
        place.rooms.broadcastCategories()
        return
      }
      return fail(ws, 'bad')
    },
  } satisfies Partial<Handlers>
}
