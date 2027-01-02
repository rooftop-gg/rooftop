import { join } from 'node:path'
import { EARLY_26_CUTOFF_MS } from '../../shared/badges'
import { RELEASES } from '../../shared/notes'
import { cleanAbout, cleanName, cleanTags } from '../../shared/protocol'
import { attachmentType, pictureType } from '../files/kinds'
import { openHome } from '../home/home'
import { parseStrictAccess, validateAgentServerSetup } from '../place/agent-servers'
import { seedLang } from '../place/store'
import type { AgentServerSummary, Live } from '../place/types'
import { pushFromSettings } from '../services/push'
import { hasForbiddenIdentityText } from '../services/safety'
import { placeCreated, placesCapacityWarning, pushFailed } from '../services/zenhook'
import { prefixMedia } from './spaces'
import type { Host, Hosted } from './types'

/** The friends' side of the app, told what happens in the places and telling them back. Works on both multi-place hubs and standalone self-hosted servers. */
export const openDesk = (host: Host, hosted: Hosted | null) => {
  const { options, dataDir, media, accountKey, blob, domain, appOrigin, rootAddress, main, usage, steps, root } = host
  const standaloneHost = (raw: string): string => {
    if (!raw) return ''
    try { return new URL(raw.includes('://') ? raw : `https://${raw}`).hostname.toLowerCase() } catch { return '' }
  }
  const homeAddress = hosted ? hosted.front : standaloneHost(rootAddress)
  const placeForSlug = (slug: string): Live | null => {
    if (hosted) return hosted.at(`${slug}.${hosted.domain}`) ?? null
    return slug === 'root' || slug === root.slug ? root : null
  }
  const AGENT_CREATE_WINDOW_MS = 3_600_000
  const AGENT_CREATE_PER_HOUR = 5
  const agentCreates = new Map<string, number[]>()
  /** The spaces of these names that can be opened, each distinct place once with its canonical slug. */
  function* eachSpace(slugs: string[]): Generator<[string, Live]> {
    if (!hosted) {
      yield [root.slug || 'root', root]
      return
    }
    const seen = new Set<Live>()
    for (const slug of new Set(slugs)) {
      const live = slug ? hosted.at(`${slug}.${hosted.domain}`) : null
      if (!live || seen.has(live)) continue
      seen.add(live)
      yield [live.slug || slug, live]
    }
  }
  return openHome({
    folder: join(dataDir, 'home'),
    address: homeAddress,
    allowedOrigins: host.allowedOrigins,
    version: RELEASES[0]?.version ?? '1',
    ...(main ? { mainSlug: main.name } : {}),
    blob,
    accountKey,
    pictureType,
    fileType: attachmentType,
    accountNamed: options.accountNamed ?? (host.accountService
      ? async (name) => host.accountService!.findByName(name)
      : async (name) => {
          // The account service's own answer (the player pages it once used lead home since the games were archived).
          const answer = await fetch(`${appOrigin}/account/named/${encodeURIComponent(name)}`, { signal: AbortSignal.timeout(4000), redirect: 'error' })
          if (answer.status === 404) return null
          if (!answer.ok) throw new Error(`the account service said ${answer.status}`)
          return (await answer.json() as { name: string }).name
        }),
    onTelemetry: (event, detail) => { steps?.telemetry(event, 'server', detail ?? '') },
    internal: (account) => host.internal?.has(account) ?? false,
    getUploadMaxBytes: () => host.uploadLimitService.maxBytes(),
    onAvatar: (account, avatar) => {
      root.syncAvatar(account, avatar)
      for (const live of hosted?.each() ?? []) live.syncAvatar(account, avatar)
    },
    onMood: (account, mood) => {
      root.syncMood(account, mood)
      for (const live of hosted?.each() ?? []) live.syncMood(account, mood)
    },
    onHandle: (account, handle, prevHandle, passExp) => {
      if (prevHandle && prevHandle !== handle) host.admin?.recordHandleChange(account, prevHandle, handle)
      root.syncHandle(account, handle, prevHandle, passExp)
      for (const live of hosted?.each() ?? []) live.syncHandle(account, handle, prevHandle, passExp)
    },
    onDisplayName: (account, displayName) => {
      root.syncDisplayName(account, displayName)
      for (const live of hosted?.each() ?? []) live.syncDisplayName(account, displayName)
    },
    onPresence: (account) => {
      root.syncPresence(account)
      for (const live of hosted?.each() ?? []) live.syncPresence(account)
    },
    onStatus: (account) => {
      root.syncStatus(account)
      for (const live of hosted?.each() ?? []) live.syncStatus(account)
    },
    onClient: (account) => {
      root.syncClient(account)
      for (const live of hosted?.each() ?? []) live.syncClient(account)
    },
    onKickDevice: (account, sid) => {
      root.kickSession(account, sid)
      for (const live of hosted?.each() ?? []) live.kickSession(account, sid)
    },
    onKickOtherDevices: (account, keepSid) => {
      root.kickOtherSessions(account, keepSid)
      for (const live of hosted?.each() ?? []) live.kickOtherSessions(account, keepSid)
    },
    onVoiceEntered: (account) => host.spaces.evictVoiceElsewhere('home', account),
    onSeat: (account, room, inside) => {
      if (inside) usage?.enter(account, room)
      else if (usage) {
        const hadTogether = usage.hasTogetherRoom()
        usage.leave(account, room)
        if (hadTogether) host.accounts.syncEarly26()
      }
    },
    onStream: (room, active) => usage?.stream('home', room, active),
    onAppDay: (account, version, platform, sid, actual) => usage?.appDay(account, version, platform, Date.now(), sid, actual),
    onMetricActivity: (account, platform) => usage?.metricActivity(account, platform),
    onMetricSeat: (account, room, platform, screen, version, camera, callType) => usage?.metricSeat(account, room, platform, screen, Date.now(), version, camera, callType),
    onCallStartMetric: (caller,other,id,device,at) => usage?.metrics.individual.communications.begin(caller,other,id,device,at),
    onCallEndMetric: (caller,id,seconds) => usage?.metrics.individual.communications.finish(caller,id,seconds),
    onMetricAction: (account, platform, kind, key) => usage?.metricAction(account, platform, kind, 'home:'+key),
    onSupportReply: (said) => {
      host.admin?.extension?.onSupportReply?.(said.authorAccount, said.authorName, said.text, said.files)
      return options.onSupportReply?.(said)
    },
    inventoryOf: (account) => {
      if (!host.admin) return { crates: [], badges: [], early26VoiceMs: 0 }
      return host.admin.inventoryOf(account, usage?.togetherMsFor(account, EARLY_26_CUTOFF_MS) ?? 0)
    },
    openLoot: (account, lootId) => {
      if (!host.admin) return null
      const res = host.admin.openLoot(account, lootId)
      if (res) {
        steps?.telemetry('feat_loot', 'server', 'loot_crate_open')
        for (const live of host.spaces.openPlaces()) live.syncBadges(account)
      }
      return res
    },
    setBadgeEquipped: (account, badge, equipped) => {
      if (!host.admin) return null
      const res = host.admin.setBadgeEquipped(account, badge, equipped)
      if (res) {
        steps?.telemetry('feat_loot', 'server', equipped ? 'badge_equip' : 'badge_hide')
        for (const live of host.spaces.openPlaces()) live.syncBadges(account)
      }
      return res
    },
    rating: host.accounts.rating,
    push: options.push ?? pushFromSettings(), ...(options.deskHold ? { deskHold: options.deskHold } : {}), ...(options.presenceGraceMs !== undefined ? { presenceGraceMs: options.presenceGraceMs } : {}), onPushFailed: pushFailed, report: host.accounts.report, isNewReporter: host.accounts.isNewReporter, accountCreatedAt: (account) => host.admin?.accountCreatedAt(account) ?? null, ...(options.dmRequestMinAgeMs !== undefined ? { dmRequestMinAgeMs: options.dmRequestMinAgeMs } : {}), reportWaitSeconds: host.accounts.reportWaitSeconds, reportSame: host.accounts.reportSame, barred: host.accounts.barred, stands: host.accounts.stands, hiddenFrom: (author, viewer) => host.admin?.isHiddenFrom(author, viewer) ?? false, onSignal: host.accounts.onSignal, onProfile: host.accounts.onProfile, onArrived: host.accounts.onArrived, isStaff: host.accounts.isStaff, hasEarly26: host.accounts.hasEarly26, hasO4bBadge: host.accounts.hasO4bBadge, hasWerewolfBadge: host.accounts.hasWerewolfBadge, inspectAccount: (actor, target) => host.admin ? host.admin.inspectAccount(target, { includePii: host.admin.hasPermission(actor, 'users.pii') }) : null, media: prefixMedia(media, host.mediaNamespace ? `h:${host.mediaNamespace}:` : ''),
    places: {
      describe(base, room, viewer) {
        const place = host.spaces.placeAt(base) ?? (!hosted ? root : null)
        if (!place) return null
        const found = room ? place.store.channel(room) : null
        const looking = found?.kind === 'voice' && viewer ? place.store.memberOfAccount(viewer) : null
        const named = looking && found!.bans?.includes(looking.id) ? null : found
        return { server: place.info().name, ...(named ? { room: named.name, roomId: named.id } : {}) }
      },
      card(slug) {
        const card = hosted?.cardOf(slug)
        if (card) return { name: card.called, access: card.access === 'public' || card.shared ? 'public' : 'private', owner: card.owner, ...(card.icon ? { icon: card.icon } : {}), ...(card.banner ? { banner: card.banner } : {}) }
        return host.placeHosts?.cachedCard(slug) ?? null
      },
      async fetchCard(slug) {
        const card = hosted?.cardOf(slug)
        if (card) return { name: card.called, access: card.access === 'public' || card.shared ? 'public' : 'private', owner: card.owner, ...(card.icon ? { icon: card.icon } : {}), ...(card.banner ? { banner: card.banner } : {}) }
        return (await host.placeHosts?.fetchRemoteCard(slug)) ?? null
      },
      // The place everyone shares: every account belongs, whoever has not come in yet too, until banned.
      belongs(base, account) {
        const live = host.spaces.placeAt(base) ?? (!hosted ? root : null)
        const member = live?.store.memberOfAccount(account)
        if (live?.info().open && !member) return !host.accounts.barred(account)
        return !!member && !member.banned && !member.left
      },
      sharesServer(a, b) {
        if (!a || !b || a === b) return false
        const activeIn = (live: Live): boolean => {
          const ma = live.store.memberOfAccount(a)
          if (!ma || ma.banned || ma.left) return false
          const mb = live.store.memberOfAccount(b)
          return !!mb && !mb.banned && !mb.left
        }
        if (activeIn(root)) return true
        for (const live of hosted?.each() ?? []) if (activeIn(live)) return true
        return hosted?.shareClosedSpace(a, b) ?? false
      },
      sharesPrivateServer(a, b) {
        if (!a || !b || a === b) return false
        const activePrivateIn = (live: Live): boolean => {
          if (live.info().open || live.store.setting('access_mode') === 'public') return false
          const ma = live.store.memberOfAccount(a)
          if (!ma || ma.banned || ma.left) return false
          const mb = live.store.memberOfAccount(b)
          return !!mb && !mb.banned && !mb.left
        }
        if (activePrivateIn(root)) return true
        for (const live of hosted?.each() ?? []) if (activePrivateIn(live)) return true
        return hosted?.shareClosedPrivateSpace(a, b) ?? false
      },
      defaultRoomNotify(room) {
        if (main) {
          const hub = hosted?.at(`${main.name}.${domain}`)
          if (hub?.info().open && hub.store.channel(room)) return 'mentions'
        }
        if (root.info().open && root.store.channel(room)) return 'mentions'
        return 'all'
      },
      markAllRead(slug, account) {
        const live = placeForSlug(slug)
        if (!live) return false
        return live.markAllReadForAccount(account)
      },
      agentSpaces(slugs, account, roomNotify) {
        const out: Array<{ slug: string; name: string; channels: Array<{ channelId: string; name: string; unread: number; mentions: number; canWrite: boolean }> }> = []
        for (const [slug, live] of eachSpace([...slugs, ...(hosted?.slugsWithAccount(account) ?? [])])) {
          const res = live.agentChannelsForAccount(account, roomNotify)
          if (!res) continue
          out.push({ slug, name: res.serverName || slug, channels: res.channels })
        }
        return out
      },
      agentChannelMeta(slug, channelId, account) {
        const live = placeForSlug(slug)
        return live ? live.agentChannelMeta(account, channelId) : null
      },
      agentReadChannel(slug, channelId, account, opts) {
        const live = placeForSlug(slug)
        return live ? live.agentReadChannel(account, channelId, opts) : null
      },
      agentUnreadChannelNotes(slug, channelId, account, limit) {
        const live = placeForSlug(slug)
        return live ? live.agentUnreadChannelNotes(account, channelId, limit) : []
      },
      agentSearchChannels(slugs, account, query, limit, sort) {
        const out: Array<{ slug: string; serverName: string; channelId: string; channelName: string; parentChannelId?: string; id: number; from: string; authorName: string; text: string; at: number; files?: import('../../shared/protocol').FileRef[]; embeds?: import('../../shared/protocol').WebhookEmbed[] }> = []
        for (const [slug, live] of eachSpace([...slugs, ...(hosted?.slugsWithAccount(account) ?? [])])) {
          const res = live.agentSearchChannels(account, query, limit, sort)
          if (!res) continue
          for (const h of res.hits) out.push({ slug, serverName: res.serverName || slug, ...h })
        }
        return out
      },
      agentMarkChannelRead(slug, channelId, account) {
        const live = placeForSlug(slug)
        return live ? live.agentMarkChannelRead(account, channelId) : false
      },
      agentCanWriteChannel(slug, channelId, account) {
        const live = placeForSlug(slug)
        return live ? live.agentCanWriteChannel(account, channelId) : { ok: false, status: 404, error: 'not_found' }
      },
      async agentUploadChannelFile(slug, channelId, account, request, url) {
        const live = placeForSlug(slug)
        return live ? live.agentUploadChannelFile(account, channelId, request, url) : { ok: false, status: 404, error: 'not_found' }
      },
      agentSendChannel(slug, channelId, account, text, reply, persona, files) {
        const live = placeForSlug(slug)
        return live ? live.agentSendChannel(account, channelId, text, reply, persona, files) : { ok: false, status: 404, error: 'not_found' }
      },
      agentListServers(slugs, account) {
        const out: AgentServerSummary[] = []
        const ownedSlugs = hosted?.listed().filter((l) => l.card.owner === account).map((l) => l.name) ?? []
        for (const [, live] of eachSpace([...slugs, ...(hosted?.slugsWithAccount(account) ?? []), ...ownedSlugs])) {
          const summary = live.agentServerSummary(account)
          if (summary) out.push(summary)
        }
        return out
      },
      agentGetServer(slug, account, includePrivateInvite) {
        const live = placeForSlug(slug)
        return live ? live.agentServerDetail(account, appOrigin, includePrivateInvite) : null
      },
      async agentCreateServer(account, accountName, request, url, input) {
        if (!hosted) return { ok: false, status: 503, error: 'unsupported' }
        const called = cleanName(input.name)
        if (!called || hasForbiddenIdentityText(called)) return { ok: false, status: 400, error: 'name' }
        // Fail-closed default: AI-created servers stay private unless explicitly requested as 'public'.
        let access: 'public' | 'private' = 'private'
        if (input.access !== undefined) {
          const parsed = parseStrictAccess(input.access)
          if (!parsed) return { ok: false, status: 400, error: 'bad_access' }
          access = parsed
        }
        const setupErr = validateAgentServerSetup(input)
        if (setupErr) return { ok: false, status: 400, error: setupErr }
        const placeTags = cleanTags(input.tags)
        if (placeTags.some((tg) => hasForbiddenIdentityText(tg))) return { ok: false, status: 400, error: 'name' }
        const now = Date.now()
        const recent = (agentCreates.get(account) ?? []).filter((at) => now - at < AGENT_CREATE_WINDOW_MS)
        if (recent.length >= AGENT_CREATE_PER_HOUR) return { ok: false, status: 429, error: 'slow' }
        const ours = host.internal?.has(account) ?? false
        if (!ours) steps?.asked()
        if (
          access === 'public'
          && host.accounts.safety.enabled()
          && host.safety.llmEnabled()
          && hosted.count() < hosted.most
          && (hosted.mostPerAccount <= 0 || hosted.ownedCount(account) < hosted.mostPerAccount)
        ) {
          const aboutText = input.about !== undefined ? cleanAbout(input.about) : ''
          const verdict = await host.safety.reviewPublicServer({ actorKey: account, name: called, about: aboutText, tags: placeTags })
          if (verdict?.action === 'rate_limited') {
            return { ok: false, status: 429, error: 'slow' }
          }
          if (verdict?.action === 'block') {
            steps?.telemetry('safety_guard', 'public_server_blocked')
            host.accounts.safety.alert({ place: 'public-directory', category: verdict.category, action: 'block_public_server', source: 'llm' })
            return { ok: false, status: 400, error: 'name' }
          }
          const postNow = Date.now()
          const postRecent = (agentCreates.get(account) ?? []).filter((at) => postNow - at < AGENT_CREATE_WINDOW_MS)
          if (postRecent.length >= AGENT_CREATE_PER_HOUR) return { ok: false, status: 429, error: 'slow' }
        }
        const made = hosted.create(
          called,
          account,
          (name) => host.spaces.placeAddress(request, url, name),
          { access, tags: placeTags, owner: account, ownerName: accountName, lang: seedLang(input.lang) },
        )
        if ('error' in made) {
          if (made.error === 'full') placesCapacityWarning(hosted.domain, hosted.count(), hosted.most)
          return {
            ok: false,
            status: made.error === 'name' ? 400 : made.error === 'limit' ? 403 : made.error === 'slow' ? 429 : 503,
            error: made.error,
          }
        }
        const madeSlug = new URL(made.address).hostname.slice(0, -(hosted.domain.length + 1))
        const live = hosted.at(`${madeSlug}.${hosted.domain}`)
        if (!live) {
          hosted.remove(madeSlug)
          return { ok: false, status: 500, error: 'server_unavailable' }
        }
        let boot: ReturnType<Live['agentBootstrapServer']>
        try {
          boot = live.agentBootstrapServer(account, accountName, appOrigin, input)
        } catch (err) {
          hosted.remove(madeSlug)
          throw err
        }
        if (!boot.ok) {
          hosted.remove(madeSlug)
          return boot
        }
        const doneNow = Date.now()
        const doneRecent = (agentCreates.get(account) ?? []).filter((at) => doneNow - at < AGENT_CREATE_WINDOW_MS)
        agentCreates.set(account, [...doneRecent, doneNow])
        if (agentCreates.size > 5000) {
          for (const [k, v] of agentCreates) if (!v.length || doneNow - v[v.length - 1]! >= AGENT_CREATE_WINDOW_MS) agentCreates.delete(k)
        }
        hosted.saveCard(madeSlug)
        if (!options.quiet) console.log(`[rooftop] a place was created (agent): ${made.address}`)
        if (!ours) steps?.first(madeSlug, 'created')
        host.home?.spaceAdded(account, madeSlug)
        if (!ours) placeCreated(called, made.address, hosted.count(), hosted.most)
        placesCapacityWarning(hosted.domain, hosted.count(), hosted.most)
        return boot
      },
      async agentUpdateServer(slug, account, accountName, patch) {
        const live = hosted?.at(`${slug}.${hosted.domain}`) ?? null
        return live ? await live.agentUpdateServerSettings(account, accountName, appOrigin, patch) : { ok: false, status: 404, error: 'not_found' }
      },
      async agentSetServerMedia(slug, account, accountName, kind, bytes, dims) {
        const live = hosted?.at(`${slug}.${hosted.domain}`) ?? null
        return live ? live.agentSetServerMedia(account, accountName, appOrigin, kind, bytes, dims) : { ok: false, status: 404, error: 'not_found' }
      },
      agentListEmojis(slug, account) {
        const live = hosted?.at(`${slug}.${hosted.domain}`) ?? null
        return live ? live.agentListEmojis(account) : null
      },
      async agentAddEmoji(slug, account, accountName, name, bytes, dims) {
        const live = hosted?.at(`${slug}.${hosted.domain}`) ?? null
        return live ? live.agentAddEmoji(account, accountName, name, bytes, dims) : { ok: false, status: 404, error: 'not_found' }
      },
      agentDeleteEmoji(slug, account, accountName, emojiId) {
        const live = hosted?.at(`${slug}.${hosted.domain}`) ?? null
        return live ? live.agentDeleteEmoji(account, accountName, emojiId) : { ok: false, status: 404, error: 'not_found' }
      },
      agentCreateCategory(slug, account, accountName, name) {
        const live = hosted?.at(`${slug}.${hosted.domain}`) ?? null
        return live ? live.agentCreateCategory(account, accountName, name) : { ok: false, status: 404, error: 'not_found' }
      },
      agentRenameCategory(slug, account, accountName, categoryId, name) {
        const live = hosted?.at(`${slug}.${hosted.domain}`) ?? null
        return live ? live.agentRenameCategory(account, accountName, categoryId, name) : { ok: false, status: 404, error: 'not_found' }
      },
      agentDeleteCategory(slug, account, accountName, categoryId) {
        const live = hosted?.at(`${slug}.${hosted.domain}`) ?? null
        return live ? live.agentDeleteCategory(account, accountName, categoryId) : { ok: false, status: 404, error: 'not_found' }
      },
      agentReorderCategories(slug, account, accountName, ids) {
        const live = hosted?.at(`${slug}.${hosted.domain}`) ?? null
        return live ? live.agentReorderCategories(account, accountName, ids) : { ok: false, status: 404, error: 'not_found' }
      },
      agentCreateChannel(slug, account, accountName, input) {
        const live = hosted?.at(`${slug}.${hosted.domain}`) ?? null
        return live ? live.agentCreateChannel(account, accountName, input) : { ok: false, status: 404, error: 'not_found' }
      },
      agentUpdateChannel(slug, account, accountName, channelId, patch) {
        const live = hosted?.at(`${slug}.${hosted.domain}`) ?? null
        return live ? live.agentUpdateChannel(account, accountName, channelId, patch) : { ok: false, status: 404, error: 'not_found' }
      },
      async agentSetChannelImage(slug, account, accountName, channelId, bytes, dims) {
        const live = hosted?.at(`${slug}.${hosted.domain}`) ?? null
        return live ? live.agentSetChannelImage(account, accountName, channelId, bytes, dims) : { ok: false, status: 404, error: 'not_found' }
      },
      agentDeleteChannel(slug, account, accountName, channelId) {
        const live = hosted?.at(`${slug}.${hosted.domain}`) ?? null
        return live ? live.agentDeleteChannel(account, accountName, channelId) : { ok: false, status: 404, error: 'not_found' }
      },
      agentReorderChannels(slug, account, accountName, kind, ids) {
        const live = hosted?.at(`${slug}.${hosted.domain}`) ?? null
        return live ? live.agentReorderChannels(account, accountName, kind, ids) : { ok: false, status: 404, error: 'not_found' }
      },
      agentCreateRole(slug, account, accountName, input) {
        const live = hosted?.at(`${slug}.${hosted.domain}`) ?? null
        return live ? live.agentCreateRole(account, accountName, input) : { ok: false, status: 404, error: 'not_found' }
      },
      agentUpdateRole(slug, account, accountName, roleId, patch) {
        const live = hosted?.at(`${slug}.${hosted.domain}`) ?? null
        return live ? live.agentUpdateRole(account, accountName, roleId, patch) : { ok: false, status: 404, error: 'not_found' }
      },
      agentDeleteRole(slug, account, accountName, roleId) {
        const live = hosted?.at(`${slug}.${hosted.domain}`) ?? null
        return live ? live.agentDeleteRole(account, accountName, roleId) : { ok: false, status: 404, error: 'not_found' }
      },
      agentReorderRoles(slug, account, accountName, ids) {
        const live = hosted?.at(`${slug}.${hosted.domain}`) ?? null
        return live ? live.agentReorderRoles(account, accountName, ids) : { ok: false, status: 404, error: 'not_found' }
      },
      agentListWebhooks(slug, account, accountName, channelId) {
        const live = hosted?.at(`${slug}.${hosted.domain}`) ?? null
        return live ? live.agentListWebhooks(account, accountName, channelId) : { ok: false, status: 404, error: 'not_found' }
      },
      agentCreateWebhook(slug, account, accountName, channelId, input) {
        const live = hosted?.at(`${slug}.${hosted.domain}`) ?? null
        return live ? live.agentCreateWebhook(account, accountName, channelId, input) : { ok: false, status: 404, error: 'not_found' }
      },
      agentUpdateWebhook(slug, account, accountName, channelId, webhookId, patch) {
        const live = hosted?.at(`${slug}.${hosted.domain}`) ?? null
        return live ? live.agentUpdateWebhook(account, accountName, channelId, webhookId, patch) : { ok: false, status: 404, error: 'not_found' }
      },
      async agentSetWebhookAvatar(slug, account, accountName, channelId, webhookId, bytes, dims) {
        const live = hosted?.at(`${slug}.${hosted.domain}`) ?? null
        return live ? live.agentSetWebhookAvatar(account, accountName, channelId, webhookId, bytes, dims) : { ok: false, status: 404, error: 'not_found' }
      },
      agentRotateWebhook(slug, account, accountName, channelId, webhookId) {
        const live = hosted?.at(`${slug}.${hosted.domain}`) ?? null
        return live ? live.agentRotateWebhook(account, accountName, channelId, webhookId) : { ok: false, status: 404, error: 'not_found' }
      },
      agentDeleteWebhook(slug, account, accountName, channelId, webhookId) {
        const live = hosted?.at(`${slug}.${hosted.domain}`) ?? null
        return live ? live.agentDeleteWebhook(account, accountName, channelId, webhookId) : { ok: false, status: 404, error: 'not_found' }
      },
    },
  })
}
