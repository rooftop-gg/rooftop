import { cleanAbout, cleanAfkTimeoutSecs, cleanCustomEmojiName, cleanName, cleanRules, cleanSite, cleanTags, isImageType, type ServerMessage } from '../../../shared/protocol'
import { cleanPlaceAccess } from '../../host/places'
import { hasForbiddenIdentityText } from '../../services/safety'
import { newKey } from '../keys'
import type { Handlers, Place } from '../types'

/** The place's own settings: its name, its door, its quiet room, its emojis. */
export const settingsMessages = (place: Place) => {
  const { given, store, media, sockets, open, everyone, fail } = place
  return {
    settings({ ws, id, me }, message) {
      if (!place.rights.placeCaps(id, me).manageAfk) return fail(ws, 'forbidden')
      if (message.afkChannelId !== undefined) {
        if (message.afkChannelId === null || message.afkChannelId === '') {
          store.setSetting('afk_channel_id', '')
        } else if (typeof message.afkChannelId === 'string' && store.channel(message.afkChannelId)?.kind === 'voice') {
          store.setSetting('afk_channel_id', message.afkChannelId)
        } else {
          return fail(ws, 'bad')
        }
      }
      if (message.afkTimeoutSecs !== undefined) {
        const secs = cleanAfkTimeoutSecs(message.afkTimeoutSecs)
        if (secs === null) return fail(ws, 'bad')
        store.setSetting('afk_timeout_secs', String(secs))
      }
      everyone({ t: 'info', info: place.page.info(true) })
    },
    server({ ws, id, me }, message) {
      const myAccount = store.accountOfMember(id)
      const pCaps = place.rights.placeCaps(id, me)
      const onlyAfk =
        message.name === undefined
        && message.icon === undefined
        && message.about === undefined
        && message.banner === undefined
        && message.site === undefined
        && message.rules === undefined
        && message.access === undefined
        && message.tags === undefined
        && !message.newInvite
        && !message.remove
        && (message.afkChannelId !== undefined || message.afkTimeoutSecs !== undefined)
      if (message.remove) {
        if (!pCaps.deleteServer) return fail(ws, 'forbidden')
      } else if (onlyAfk) {
        if (!pCaps.manageAfk) return fail(ws, 'forbidden')
      } else if (!pCaps.manageServer) {
        return fail(ws, 'forbidden')
      }
      // Checked before anything is written: a bad banner, icon, AFK setting, or site leaves the server as it was.
      if (message.banner !== undefined) {
        const chosen = typeof message.banner === 'string' ? store.file(message.banner) : null
        if (message.banner !== null && (!chosen || !isImageType(chosen.type))) return fail(ws, 'bad')
      }
      if (message.icon !== undefined) {
        const chosen = typeof message.icon === 'string' ? store.file(message.icon) : null
        if (message.icon !== null && (!chosen || !isImageType(chosen.type))) return fail(ws, 'bad')
      }
      const site = message.site === undefined ? undefined : cleanSite(message.site)
      if (site === null) return fail(ws, 'bad')
      const nextName = message.name === undefined ? undefined : cleanName(message.name)
      if (nextName !== undefined && (!nextName || hasForbiddenIdentityText(nextName))) return fail(ws, 'bad')
      const nextAbout = message.about === undefined ? undefined : cleanAbout(message.about)
      if (nextAbout && hasForbiddenIdentityText(nextAbout)) return fail(ws, 'bad')
      const nextRules = message.rules === undefined ? undefined : cleanRules(message.rules)
      const nextTags = message.tags === undefined ? undefined : cleanTags(message.tags)
      if (nextTags?.some((tg) => hasForbiddenIdentityText(tg))) return fail(ws, 'bad')
      if (message.afkChannelId !== undefined && message.afkChannelId !== null && message.afkChannelId !== '') {
        if (typeof message.afkChannelId !== 'string' || store.channel(message.afkChannelId)?.kind !== 'voice') return fail(ws, 'bad')
      }
      const nextAfkSecs = message.afkTimeoutSecs === undefined ? undefined : cleanAfkTimeoutSecs(message.afkTimeoutSecs)
      if (nextAfkSecs === null) return fail(ws, 'bad')
      const currentAccess = given.byInvitation
        ? (store.setting('access_mode') === 'public' ? 'public' : 'private')
        : cleanPlaceAccess(store.setting('access_mode'))
      const nextAccess = message.access === undefined ? undefined : cleanPlaceAccess(message.access)
      const effectiveAccess = nextAccess ?? currentAccess
      if (message.newInvite && (given.open || (!given.byInvitation && effectiveAccess !== 'private'))) return fail(ws, 'bad')
      const beforeListing = {
        access: currentAccess,
        name: store.setting('name') ?? '',
        about: store.setting('about') ?? '',
        tags: store.setting('tags') ?? '[]',
      }
      const effectiveName = nextName ?? beforeListing.name
      const effectiveAbout = nextAbout ?? beforeListing.about
      let currentTags: string[] = []
      try { currentTags = cleanTags(JSON.parse(beforeListing.tags)) } catch { currentTags = [] }
      const effectiveTags = nextTags ?? currentTags

      if (!message.remove && !given.open && effectiveAccess === 'public' && currentAccess !== 'public') {
        if (
          (effectiveName && hasForbiddenIdentityText(effectiveName))
          || (effectiveAbout && hasForbiddenIdentityText(effectiveAbout))
          || effectiveTags.some((tg) => hasForbiddenIdentityText(tg))
        ) {
          return fail(ws, 'bad')
        }
      }

      const commit = (): void => {
        if (place.shutDown) return
        let cardChanged = false
        let listChanged = false
        if (nextName !== undefined) {
          store.setSetting('name', nextName)
          cardChanged = true
          listChanged = true
        }
        if (message.icon !== undefined) {
          store.setSetting('icon', message.icon ?? '')
          cardChanged = true
          listChanged = true
        }
        if (nextAbout !== undefined) {
          store.setSetting('about', nextAbout)
          cardChanged = true
        }
        if (message.banner !== undefined) {
          store.setSetting('banner', message.banner ?? '')
          given.onTelemetry?.('feat_server_card', message.banner ? 'banner' : 'banner_off')
        }
        if (site !== undefined) {
          store.setSetting('site', site)
          given.onTelemetry?.('feat_server_card', site ? 'site' : 'site_off')
        }
        if (nextRules !== undefined) {
          store.setSetting('rules', nextRules.length ? JSON.stringify(nextRules) : '')
          given.onTelemetry?.('feat_server_card', nextRules.length ? 'rules' : 'rules_off')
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
        if (message.afkChannelId !== undefined) {
          store.setSetting('afk_channel_id', message.afkChannelId ?? '')
        }
        if (nextAfkSecs !== undefined) {
          store.setSetting('afk_timeout_secs', String(nextAfkSecs))
        }
        const accessChanged = nextAccess !== undefined && nextAccess !== currentAccess
        if (message.newInvite) {
          store.setSetting('invite', newKey())
        }
        if (message.newInvite || (!given.byInvitation && accessChanged)) {
          const told = JSON.stringify({ t: 'invite', invite: place.door.invite() } satisfies ServerMessage)
          for (const [memberId, theirs] of sockets) if (place.rights.mayInvite(memberId)) for (const socket of theirs) socket.send(told)
        }
        if (message.remove) {
          if (!given.remove) return fail(ws, 'forbidden')
          for (const channel of store.channels()) if (channel.kind === 'voice') media.close(channel.id)
          for (const memberId of [...sockets.keys()]) place.voice.putOut(memberId, 'gone')
          for (const socket of open) socket.close(1001)
          given.remove()
          return
        }
        everyone({ t: 'info', info: place.page.info(true) })
        if (cardChanged) given.onCardChanged?.(listChanged)
      }

      const needsPublicReview = !message.remove
        && !given.open
        && effectiveAccess === 'public'
        && (currentAccess !== 'public' || nextName !== undefined || nextAbout !== undefined || nextTags !== undefined)
        && Boolean(given.safety?.enabled() && given.safety.engine.llmEnabled())

      if (!needsPublicReview) {
        commit()
        return
      }

      const watchedKeys = ['access_mode', 'name', 'about', 'tags']
      if (message.icon !== undefined) watchedKeys.push('icon')
      if (message.banner !== undefined) watchedKeys.push('banner')
      if (site !== undefined) watchedKeys.push('site')
      if (nextRules !== undefined) watchedKeys.push('rules')
      if (message.afkChannelId !== undefined) watchedKeys.push('afk_channel_id')
      if (nextAfkSecs !== undefined) watchedKeys.push('afk_timeout_secs')
      if (message.newInvite) watchedKeys.push('invite')
      const watchedRevs = watchedKeys.map((k) => [k, store.settingRev(k)] as const)

      const actorKey = myAccount ?? id
      void given.safety!.engine
        .reviewPublicServer({ actorKey, name: effectiveName, about: effectiveAbout, tags: effectiveTags })
        .then((verdict) => {
          if (place.shutDown) return
          const freshMe = place.members.roleOf(id)
          if (!freshMe || !place.rights.placeCaps(id, freshMe).manageServer) {
            if (ws.readyState === 1) fail(ws, 'forbidden')
            return
          }
          // Reject stale mutations if any listing field or any field touched by this deferred message was written concurrently
          // (including cancelled promotions like access: 'public' -> 'private' or overlapping AFK/rules/icon edits).
          if (watchedRevs.some(([k, rev]) => store.settingRev(k) !== rev)) {
            if (ws.readyState === 1) fail(ws, 'bad')
            return
          }
          if (typeof message.banner === 'string') {
            const chosen = store.file(message.banner)
            if (!chosen || !isImageType(chosen.type)) { if (ws.readyState === 1) fail(ws, 'bad'); return }
          }
          if (typeof message.icon === 'string') {
            const chosen = store.file(message.icon)
            if (!chosen || !isImageType(chosen.type)) { if (ws.readyState === 1) fail(ws, 'bad'); return }
          }
          if (typeof message.afkChannelId === 'string' && message.afkChannelId !== '') {
            if (store.channel(message.afkChannelId)?.kind !== 'voice') { if (ws.readyState === 1) fail(ws, 'bad'); return }
          }
          if (verdict?.action === 'rate_limited') {
            if (ws.readyState === 1) fail(ws, 'slow_down')
            return
          }
          if (verdict?.action === 'block') {
            given.onTelemetry?.('safety_guard', 'public_server_blocked')
            given.safety?.alert({ place: 'public-directory', category: verdict.category, action: 'block_public_server', source: 'llm' })
            if (ws.readyState === 1) fail(ws, 'bad')
            return
          }
          commit()
        })
        .catch((err) => {
          given.safety?.onError(err)
        })
    },
    emoji({ ws, id, me }, message) {
      if (!place.rights.placeCaps(id, me).manageEmojis) return fail(ws, 'forbidden')
      if (message.op === 'add') {
        const name = cleanCustomEmojiName(message.name)
        const chosen = typeof message.fileId === 'string' ? store.file(message.fileId) : null
        if (!name || hasForbiddenIdentityText(name) || !chosen || !isImageType(chosen.type)) return fail(ws, 'bad')
        const added = store.addCustomEmoji(name, chosen.id, id)
        if (added === 'name_taken' || added === 'emojis_max') return fail(ws, added)
        given.onTelemetry?.('feat_custom_emoji', 'add')
        everyone({ t: 'emojis', emojis: store.customEmojis() })
        return
      }
      if (message.op === 'delete') {
        const targetId = typeof message.id === 'string' ? message.id.trim() : ''
        if (!targetId) return fail(ws, 'bad')
        const removed = store.deleteCustomEmoji(targetId)
        if (!removed) return fail(ws, 'bad')
        given.onTelemetry?.('feat_custom_emoji', 'delete')
        everyone({ t: 'emojis', emojis: store.customEmojis() })
        return
      }
      return fail(ws, 'bad')
    },
  } satisfies Partial<Handlers>
}
