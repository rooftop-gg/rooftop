import { readPass, type AgentScope } from '../../shared/account'
import type { Group, Note, Person, RoomNotifyMode } from '../../shared/home'
import { cleanMessageText, FILES_MAX, MESSAGE_MAX, type FileRef } from '../../shared/protocol'
import { foldWord } from '../../shared/search'
import { AGENT_BANNER_MAX_BYTES, AGENT_EMOJI_MAX_BYTES, AGENT_ICON_MAX_BYTES } from '../place/agent-servers'
import type {
  AgentChannelInput, AgentChannelNote, AgentChannelUpdatePatch, AgentRoleInput, AgentRoleUpdatePatch, AgentServerSettingsPatch,
  AgentServerSetupInput, AgentWebhookInput, AgentWebhookUpdatePatch,
} from '../place/types'
import { readBoundedBytes } from './agent-body'
import { handleAgentMcp, type McpAuthContext } from './agent-mcp'
import type { AgentObsReport } from './agent-obs'
import type { Home } from './types'

/** What an AI agent may read and write for the one who allowed it, over HTTP. */
export const agentOf = (home: Home) => {
  const { mainSlugClean, db, agentHits, mcpAnonHits, agentObs, tellAll } = home
  const { address, accountKey, places, barred, allowedOrigins, version } = home.given

  return {
    /** Scoped HTTP API & stateless Streamable HTTP MCP server for connected personal AI agents and CLI clients. */
    async agent(
      request: Request,
      url: URL,
      clientIp?: string,
      internal?: { claim: NonNullable<Awaited<ReturnType<typeof readPass>>>; body?: Record<string, unknown> },
    ): Promise<Response> {
      const AGENT_DOCS = 'https://rooftop.gg/agent/SKILL.md'
      const hdrs = { 'Cache-Control': 'no-store', Link: `<${AGENT_DOCS}>; rel="describedby"` }
      const sub = url.pathname.slice('/api/agent'.length).replace(/\/+$/, '')
      const ua = request.headers.get('user-agent')
      const takeRateSlot = (bucket: string, limit: number): boolean => {
        const t = Date.now()
        const list = (agentHits.get(bucket) ?? []).filter((at) => t - at < 60_000)
        if (list.length >= limit) return false
        agentHits.set(bucket, [...list, t])
        if (agentHits.size > 5000) for (const [k, v] of agentHits) if (!v.length || t - v[v.length - 1]! >= 60_000) agentHits.delete(k)
        return true
      }
      const takeAnonSlot = (): boolean => {
        const ipKey = (clientIp || 'unknown').slice(0, 64)
        const t = Date.now()
        const list = (mcpAnonHits.get(ipKey) ?? []).filter((at) => t - at < 60_000)
        if (list.length >= 30) return false
        mcpAnonHits.set(ipKey, [...list, t])
        if (mcpAnonHits.size > 5000) for (const [k, v] of mcpAnonHits) if (!v.length || t - v[v.length - 1]! >= 60_000) mcpAnonHits.delete(k)
        return true
      }

      if (!internal && sub === '/docs' && (request.method === 'GET' || request.method === 'HEAD')) {
        if (takeAnonSlot()) agentObs.recordHttpRoute(request.method, '/docs', 302, ua)
        return Response.redirect(AGENT_DOCS, 302)
      }

      if (!internal && sub === '/mcp') {
        const rawAuth = request.headers.get('authorization')?.trim() ?? ''
        let auth: McpAuthContext | null = null
        let authRejected = false
        if (rawAuth) {
          const pass = rawAuth.startsWith('Bearer ') ? rawAuth.slice(7).trim() : ''
          const verified = pass ? await readPass(pass, accountKey, address || url.hostname.toLowerCase()) : null
          if (!verified || barred?.(verified.account) || home.door.isSidRevoked(verified.account, verified.sid)) {
            authRejected = true
          } else {
            const mcpScopes: AgentScope[] = verified.agent ? (verified.scopes ?? ['read']) : ['read', 'draft', 'send', 'servers']
            auth = {
              account: verified.account,
              name: verified.name,
              scopes: mcpScopes,
              takeRateSlot: () => takeRateSlot(`mcp:${verified.account}`, 120),
              dispatch: async (method, subPath, query, body) => {
                const syntheticUrl = new URL(`${url.origin}/api/agent${subPath}`)
                if (query) for (const [k, v] of Object.entries(query)) syntheticUrl.searchParams.set(k, v)
                const syntheticReq = new Request(syntheticUrl.toString(), { method, headers: { host: request.headers.get('host') ?? url.host } })
                const resp = await this.agent(syntheticReq, syntheticUrl, clientIp, { claim: verified, body: body ?? {} })
                return { status: resp.status, body: await resp.json().catch(() => null) }
              },
            }
          }
        }
        const res = await handleAgentMcp(request, url, {
          allowedOrigins,
          version,
          auth,
          authRejected,
          takeAnonSlot,
          obs: agentObs,
        })
        if (auth || (res.status !== 429 && takeAnonSlot())) {
          agentObs.recordHttpRoute(request.method, '/mcp', res.status, ua)
        }
        return res
      }

      let claim = internal?.claim ?? null
      /** An account of ours, a monitor: what it asks is not counted. */
      const ours = (): boolean => !!claim && (home.given.internal?.(claim.account) ?? false)
      const onTelemetry = (event: string, detail?: string): void => { if (!ours()) home.given.onTelemetry?.(event, detail) }
      const answer = (status: number, body: unknown): Response => {
        if (!internal && !ours() && (status !== 401 || takeAnonSlot())) {
          agentObs.recordHttpRoute(request.method, sub, status, ua)
        }
        const payload = status >= 400 && body && typeof body === 'object' && !Array.isArray(body)
          ? { ...(body as Record<string, unknown>), docs: AGENT_DOCS }
          : body
        return Response.json(payload, { status, headers: hdrs })
      }

      if (!claim) {
        const rawAuth = request.headers.get('authorization') ?? ''
        const pass = rawAuth.startsWith('Bearer ') ? rawAuth.slice(7).trim() : ''
        claim = await readPass(pass, accountKey, address || url.hostname.toLowerCase())
        if (!claim || barred?.(claim.account) || home.door.isSidRevoked(claim.account, claim.sid)) return answer(401, { error: 'unauthorized' })
      }

      const me = claim.account
      const now = Date.now()
      if (!internal) {
        if (!takeRateSlot(`rest:${me}`, 60)) return answer(429, { error: 'slow' })
        if (!ours()) agentObs.recordActor('http', me)
      }

      home.people.applyAccountHandle(me, claim.name, now, true, { updateSeen: false, passExp: claim.exp, strictNewer: true, isAgent: claim.agent })

      const scopes: AgentScope[] = claim.agent ? (claim.scopes ?? ['read']) : ['read', 'draft', 'send', 'servers']
      const allow = (need: AgentScope): boolean => scopes.includes(need)
      const nameOf = (account: string): string => account === 'deleted' ? 'Compte supprimé' : (home.people.row(account)?.display_name || home.people.row(account)?.name || account)
      const hydrate = (note: Note) => ({ ...note, authorName: nameOf(note.from) })

      const allFriends = (): Person[] => home.friends.friendsOf(me)
      const allGroups = (): Group[] =>
        home.groups.groupsOf(me).flatMap((id) => {
          const g = home.groups.groupOf(id, me)
          return g ? [g] : []
        })
      const groupTitle = (g: Group): string =>
        g.name || g.people.filter((p) => p.id !== me).map((p) => p.name).join(', ') || g.id

      const spaceNotify = (roomId: string, fallback: RoomNotifyMode): RoomNotifyMode => home.spaces.roomNotifyOf(me, roomId, fallback)
      const mySpaceSlugs = (): string[] => {
        const list = home.spaces.spacesOf(me).slice(0, 40).map((s) => s.slug)
        if (mainSlugClean && !home.spaces.hasLeftMain(me) && !list.includes(mainSlugClean)) list.push(mainSlugClean)
        return list
      }
      const allSpaces = () => (places.agentSpaces ? places.agentSpaces(mySpaceSlugs(), me, spaceNotify) : [])
      const channelTargetId = (slug: string, channelId: string): string => `c:${slug}:${channelId}`
      const channelLabel = (serverName: string, channelName: string): string => `${serverName} / #${channelName}`

      type Resolved =
        | { id: string; kind: 'dm'; name: string }
        | { id: string; kind: 'group'; name: string; people: { id: string; name: string }[] }
        | { id: string; kind: 'channel'; name: string; slug: string; serverName: string; channelId: string; channelName: string; canWrite: boolean }

      const allChannels = (): Extract<Resolved, { kind: 'channel' }>[] => {
        const out: Extract<Resolved, { kind: 'channel' }>[] = []
        for (const sp of allSpaces()) {
          for (const ch of sp.channels) {
            out.push({
              id: channelTargetId(sp.slug, ch.channelId),
              kind: 'channel',
              name: channelLabel(sp.name, ch.name),
              slug: sp.slug,
              serverName: sp.name,
              channelId: ch.channelId,
              channelName: ch.name,
              canWrite: ch.canWrite,
            })
          }
        }
        return out
      }

      const foldTarget = (s: string): string => foldWord(s.trim())
      const pickUnique = (
        list: Resolved[],
      ): { ok: true; chat: Resolved } | { ok: false; status: number; error: string; matches?: { id: string; kind: 'dm' | 'group' | 'channel'; name: string }[] } | null => {
        if (list.length === 1) return { ok: true, chat: list[0]! }
        if (list.length > 1) return { ok: false, status: 409, error: 'ambiguous', matches: list.map(({ id, kind, name }) => ({ id, kind, name })) }
        return null
      }

      const splitServerChannel = (trimmed: string): { srv: string; ch: string } | null => {
        // Prefer an explicit `#` delimiter so server names containing `/` or `:` (e.g. "Guild: FR / #general") split cleanly.
        const hashSep = /^(.+?)\s*(?:\/|:|\s)\s*#(.+)$/.exec(trimmed)
        if (hashSep) return { srv: hashSep[1]!.trim(), ch: hashSep[2]!.trim() }
        // Otherwise split on the last `/` or `:` (handles "Guild/updates", "Guild: FR/general", "guild:updates").
        const slashAt = trimmed.lastIndexOf('/')
        if (slashAt > 0 && slashAt < trimmed.length - 1) {
          return { srv: trimmed.slice(0, slashAt).trim(), ch: trimmed.slice(slashAt + 1).trim().replace(/^#/, '') }
        }
        const colonAt = trimmed.lastIndexOf(':')
        if (colonAt > 0 && colonAt < trimmed.length - 1) {
          return { srv: trimmed.slice(0, colonAt).trim(), ch: trimmed.slice(colonAt + 1).trim().replace(/^#/, '') }
        }
        return null
      }

      const resolveChat = (raw: string): { ok: true; chat: Resolved } | { ok: false; status: number; error: string; matches?: { id: string; kind: 'dm' | 'group' | 'channel'; name: string }[] } => {
        const trimmed = raw.trim()
        const needle = trimmed.replace(/^@/, '')
        if (!needle) return { ok: false, status: 400, error: 'missing_target' }
        const lower = needle.toLowerCase()
        const friendList = allFriends()
        const groupList = allGroups()
        const byFriendId = friendList.find((f) => f.id === needle)
        if (byFriendId) return { ok: true, chat: { id: byFriendId.id, kind: 'dm', name: byFriendId.name } }
        const byGroupId = groupList.find((g) => g.id === needle)
        if (byGroupId) return { ok: true, chat: { id: byGroupId.id, kind: 'group', name: groupTitle(byGroupId), people: byGroupId.people.map((p) => ({ id: p.id, name: p.name })) } }

        // Canonical server text channel ID: fast-path directly to that one server without opening other spaces.
        if (needle.startsWith('c:')) {
          const parsed = /^c:([^:]+):(.+)$/.exec(needle)
          if (!parsed) return { ok: false, status: 404, error: 'not_found' }
          const [, slug, channelId] = parsed
          const meta = places.agentChannelMeta?.(slug!, channelId!, me)
          if (!meta) return { ok: false, status: 404, error: 'not_found' }
          const serverName = meta.serverName || slug!
          return {
            ok: true,
            chat: {
              id: channelTargetId(slug!, channelId!),
              kind: 'channel',
              name: channelLabel(serverName, meta.channelName),
              slug: slug!,
              serverName,
              channelId: channelId!,
              channelName: meta.channelName,
              canWrite: meta.canWrite,
            },
          }
        }

        const exactDmGroup: Resolved[] = [
          ...friendList.filter((f) => f.name.toLowerCase() === lower).map((f) => ({ id: f.id, kind: 'dm' as const, name: f.name })),
          ...groupList.filter((g) => groupTitle(g).toLowerCase() === lower || g.name.toLowerCase() === lower).map((g) => ({ id: g.id, kind: 'group' as const, name: groupTitle(g), people: g.people.map((p) => ({ id: p.id, name: p.name })) })),
        ]
        const partialDmGroup: Resolved[] = [
          ...friendList.filter((f) => f.name.toLowerCase().includes(lower)).map((f) => ({ id: f.id, kind: 'dm' as const, name: f.name })),
          ...groupList.filter((g) => groupTitle(g).toLowerCase().includes(lower) || g.name.toLowerCase().includes(lower)).map((g) => ({ id: g.id, kind: 'group' as const, name: groupTitle(g), people: g.people.map((p) => ({ id: p.id, name: p.name })) })),
        ]

        // Server text channels require explicit syntax ("Server/#channel", "Server/channel", "slug:channel", "#channel", or "c:...").
        // Bare names stay strictly scoped to friends and groups so existing DM/group callers never break or misroute to a server channel.
        const isHashChannel = trimmed.startsWith('#')
        const split = isHashChannel ? null : splitServerChannel(trimmed)
        if (isHashChannel || split) {
          const channelList = allChannels()
          let chExact: Extract<Resolved, { kind: 'channel' }>[] = []
          let chPart: Extract<Resolved, { kind: 'channel' }>[] = []

          if (isHashChannel) {
            const chRaw = trimmed.slice(1).trim().toLowerCase()
            const chNeed = foldTarget(trimmed.slice(1))
            if (!chNeed) return { ok: false, status: 400, error: 'missing_target' }
            const strict = channelList.filter((ch) => ch.channelName.toLowerCase() === chRaw)
            chExact = strict.length ? strict : channelList.filter((ch) => foldTarget(ch.channelName) === chNeed)
            chPart = channelList.filter((ch) => foldTarget(ch.channelName).includes(chNeed))
          } else if (split && split.srv && split.ch) {
            const foldedFull = foldTarget(trimmed)
            const fullExact = channelList.filter((ch) => foldTarget(ch.name) === foldedFull)
            if (fullExact.length) {
              chExact = fullExact
            } else {
              const srvRaw = split.srv.toLowerCase()
              const chRaw = split.ch.toLowerCase()
              const srvNeed = foldTarget(split.srv)
              const chNeed = foldTarget(split.ch)
              if (srvNeed && chNeed) {
                const srvExact = channelList.filter((ch) => foldTarget(ch.serverName) === srvNeed || foldTarget(ch.slug) === srvNeed)
                const srvStrict = srvExact.filter((ch) => ch.serverName.toLowerCase() === srvRaw || ch.slug.toLowerCase() === srvRaw)
                const srvPoolExact = srvStrict.length ? srvStrict : srvExact
                const strictOnExact = srvPoolExact.filter((ch) => ch.channelName.toLowerCase() === chRaw)
                chExact = strictOnExact.length ? strictOnExact : srvPoolExact.filter((ch) => foldTarget(ch.channelName) === chNeed)

                const srvPoolAny = srvPoolExact.length ? srvPoolExact : channelList.filter((ch) => foldTarget(ch.serverName).includes(srvNeed) || foldTarget(ch.slug).includes(srvNeed))
                const strictOnAny = srvPoolAny.filter((ch) => ch.channelName.toLowerCase() === chRaw)
                const foldedOnAny = strictOnAny.length ? strictOnAny : srvPoolAny.filter((ch) => foldTarget(ch.channelName) === chNeed)
                chPart = foldedOnAny.length ? foldedOnAny : srvPoolAny.filter((ch) => foldTarget(ch.channelName).includes(chNeed))
              }
            }
          }

          if (exactDmGroup.length || chExact.length) {
            const picked = pickUnique([...exactDmGroup, ...chExact])
            if (picked) return picked
          }
          if (partialDmGroup.length || chPart.length) {
            const picked = pickUnique([...partialDmGroup, ...chPart])
            if (picked) return picked
          }
          return { ok: false, status: 404, error: 'not_found' }
        }

        const pickedExact = pickUnique(exactDmGroup)
        if (pickedExact) return pickedExact
        const pickedPart = pickUnique(partialDmGroup)
        if (pickedPart) return pickedPart
        return { ok: false, status: 404, error: 'not_found' }
      }

      if (sub === '/me' && request.method === 'GET') {
        if (!allow('read')) return answer(403, { error: 'scope_required', scope: 'read' })
        const friendList = allFriends()
        const groupList = allGroups()
        const spaceList = allSpaces()
        const serverMeta = new Map((places.agentListServers?.(mySpaceSlugs(), me) ?? []).map((s) => [s.slug, s]))
        const servers = spaceList.map((sp) => {
          const meta = serverMeta.get(sp.slug)
          return {
            slug: sp.slug,
            name: sp.name,
            ...(meta ? { address: meta.address, access: meta.access, isOwner: meta.isOwner, canManage: meta.canManage } : {}),
            channels: sp.channels.map((ch) => ({
              id: channelTargetId(sp.slug, ch.channelId),
              channelId: ch.channelId,
              name: ch.name,
              unread: ch.unread,
              mentions: ch.mentions,
              canWrite: ch.canWrite,
            })),
          }
        })
        const unreadTotal = friendList.reduce((s, f) => s + f.unread, 0) + groupList.reduce((s, g) => s + g.unread, 0)
        const serverUnreadTotal = servers.reduce((s, sv) => s + sv.channels.reduce((cs, ch) => cs + ch.unread, 0), 0)
        return answer(200, {
          apiVersion: 1,
          docs: AGENT_DOCS,
          account: me,
          name: claim.name,
          agent: Boolean(claim.agent),
          scopes,
          friends: friendList,
          groups: groupList,
          servers,
          unreadTotal,
          serverUnreadTotal,
          drafts: home.prefs.draftsOf(me),
        })
      }

      if (sub === '/unread' && request.method === 'GET') {
        if (!allow('read')) return answer(403, { error: 'scope_required', scope: 'read' })
        const friendList = allFriends().filter((f) => f.unread > 0)
        const groupList = allGroups().filter((g) => g.unread > 0)
        const conversations: Array<{
          with: string
          kind: 'dm' | 'group' | 'channel'
          name: string
          serverSlug?: string
          serverName?: string
          channelName?: string
          unread: number
          mentions?: number
          notes: Array<ReturnType<typeof hydrate> | AgentChannelNote>
        }> = []
        const loadUnread = (target: string, kind: 'dm' | 'group', name: string, count: number): void => {
          const [one, two] = home.notes.keyOf(me, target)
          const seen = (db.query('SELECT up_to FROM reads WHERE who = ? AND other = ?').get(me, target) as { up_to: number } | null)?.up_to ?? 0
          const rawRows = db.query('SELECT id, author, text, files, at, kind, sound, reply, edited FROM notes WHERE one = ? AND other = ? AND id > ? ORDER BY id DESC LIMIT 20').all(one, two, seen) as Parameters<typeof home.notes.noteOf>[0][]
          const kept = rawRows.filter((r) => !home.rights.isHidden(r.author, me)).reverse()
          const under = home.notes.reactionsOf(kept.map((r) => r.id))
          const refs = home.notes.repliesOf(one, two, kept.map((r) => r.reply ?? 0))
          const notes = kept.map((raw) => {
            const ref = raw.reply ? (refs.get(raw.reply) ?? { id: raw.reply, author: '', name: '', text: '', gone: true as const }) : undefined
            return hydrate(home.notes.noteOf(raw, under.get(raw.id), ref))
          })
          conversations.push({ with: target, kind, name, unread: count, notes })
        }
        for (const f of friendList) loadUnread(f.id, 'dm', f.name, f.unread)
        for (const g of groupList) loadUnread(g.id, 'group', groupTitle(g), g.unread)
        for (const sp of allSpaces()) {
          for (const ch of sp.channels) {
            if (ch.unread <= 0) continue
            const notes = places.agentUnreadChannelNotes?.(sp.slug, ch.channelId, me, 20) ?? []
            conversations.push({
              with: channelTargetId(sp.slug, ch.channelId),
              kind: 'channel',
              name: channelLabel(sp.name, ch.name),
              serverSlug: sp.slug,
              serverName: sp.name,
              channelName: ch.name,
              unread: ch.unread,
              mentions: ch.mentions,
              notes,
            })
          }
        }
        conversations.sort((a, b) => (b.notes[b.notes.length - 1]?.at ?? 0) - (a.notes[a.notes.length - 1]?.at ?? 0))
        return answer(200, {
          unreadTotal: conversations.reduce((s, c) => s + c.unread, 0),
          conversations,
        })
      }

      if (sub === '/thread' && request.method === 'GET') {
        if (!allow('read')) return answer(403, { error: 'scope_required', scope: 'read' })
        const res = resolveChat(url.searchParams.get('with') ?? '')
        if (!res.ok) return answer(res.status, { error: res.error, ...(res.matches ? { matches: res.matches } : {}) })
        const { chat } = res
        const limit = Math.max(1, Math.min(50, Math.round(Number(url.searchParams.get('limit')) || 30)))
        const beforeRaw = Math.round(Number(url.searchParams.get('before')) || 0)
        const draftRow = db.query('SELECT other, text, reply, at FROM agent_drafts WHERE who = ? AND other = ?').get(me, chat.id) as { other: string; text: string; reply: number | null; at: number } | null
        if (chat.kind === 'channel') {
          const loaded = places.agentReadChannel?.(chat.slug, chat.channelId, me, { limit, ...(beforeRaw > 0 ? { before: beforeRaw } : {}), roomNotify: spaceNotify })
          if (!loaded) return answer(404, { error: 'not_found' })
          return answer(200, {
            with: chat.id,
            kind: 'channel',
            name: chat.name,
            serverSlug: chat.slug,
            serverName: loaded.serverName || chat.serverName,
            channelId: chat.channelId,
            channelName: loaded.channelName || chat.channelName,
            canWrite: loaded.canWrite,
            unread: loaded.unread,
            mentions: loaded.mentions,
            notes: loaded.notes,
            more: loaded.more,
            ...(draftRow ? { draft: { with: draftRow.other, text: draftRow.text, ...(draftRow.reply ? { reply: draftRow.reply } : {}), at: draftRow.at } } : {}),
          })
        }
        const before = beforeRaw || Number.MAX_SAFE_INTEGER
        const [one, two] = home.notes.keyOf(me, chat.id)
        const rows = db.query('SELECT id, author, text, files, at, kind, sound, reply, edited FROM notes WHERE one = ? AND other = ? AND id < ? ORDER BY id DESC LIMIT ?').all(one, two, before, limit + 1) as Parameters<typeof home.notes.noteOf>[0][]
        const kept = rows.slice(0, limit).filter((r) => !home.rights.isHidden(r.author, me)).reverse()
        const under = home.notes.reactionsOf(kept.map((r) => r.id))
        const refs = home.notes.repliesOf(one, two, kept.map((r) => r.reply ?? 0))
        const notes = kept.map((raw) => {
          const ref = raw.reply ? (refs.get(raw.reply) ?? { id: raw.reply, author: '', name: '', text: '', gone: true as const }) : undefined
          return hydrate(home.notes.noteOf(raw, under.get(raw.id), ref))
        })
        return answer(200, {
          with: chat.id,
          kind: chat.kind,
          name: chat.name,
          ...(chat.kind === 'group' ? { people: chat.people } : {}),
          unread: home.notes.unread(me, chat.id),
          notes,
          more: rows.length > limit,
          ...(draftRow ? { draft: { with: draftRow.other, text: draftRow.text, ...(draftRow.reply ? { reply: draftRow.reply } : {}), at: draftRow.at } } : {}),
        })
      }

      if (sub === '/search' && request.method === 'GET') {
        if (!allow('read')) return answer(403, { error: 'scope_required', scope: 'read' })
        const q = (url.searchParams.get('q') ?? '').trim()
        if (!q || q.length > 120) return answer(400, { error: 'bad_query' })
        const limit = Math.max(1, Math.min(30, Math.round(Number(url.searchParams.get('limit')) || 20)))
        const rawHits: Array<{ with: string; kind: 'dm' | 'group' | 'channel'; chatName: string; serverSlug?: string; serverName?: string; channelName?: string; id: number; from: string; authorName: string; text: string; at: number }> = [
          ...await home.search.searchDmsForAgent(me, q, limit),
        ]
        if (home.shutDown) return answer(503, { error: 'closing' })
        if (places.agentSearchChannels) {
          for (const h of places.agentSearchChannels(mySpaceSlugs(), me, q, limit)) {
            const text = h.text || (h.files?.length ? h.files.map((f) => f.name ?? '').filter(Boolean).join(' ') : '')
            rawHits.push({
              with: channelTargetId(h.slug, h.channelId),
              kind: 'channel',
              chatName: channelLabel(h.serverName, h.channelName),
              serverSlug: h.slug,
              serverName: h.serverName,
              channelName: h.channelName,
              id: h.id,
              from: h.from,
              authorName: h.authorName,
              text,
              at: h.at,
            })
          }
        }
        rawHits.sort((a, b) => b.at - a.at)
        return answer(200, { query: q, hits: rawHits.slice(0, limit) })
      }

      // ---- Server creation & management (/api/agent/servers*) ----
      if (sub === '/servers' || sub.startsWith('/servers/')) {
        const AGENT_BODY_MAX = 65_536
        const readJsonBody = async (maxBytes = AGENT_BODY_MAX): Promise<{ ok: true; body: Record<string, unknown> } | { ok: false; status: number; error: string }> => {
          if (internal?.body !== undefined) return { ok: true, body: internal.body }
          const bytesRes = await readBoundedBytes(request, maxBytes)
          if (!bytesRes.ok) return bytesRes
          try {
            const raw = new TextDecoder('utf-8', { fatal: true }).decode(bytesRes.bytes)
            const parsed = JSON.parse(raw) as Record<string, unknown> | null
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { ok: false, status: 400, error: 'bad_json' }
            return { ok: true, body: parsed }
          } catch {
            return { ok: false, status: 400, error: 'bad_json' }
          }
        }
        const decodeBase64Image = (raw: unknown, maxBytes: number): { ok: true; bytes: Uint8Array } | { ok: false; status: number; error: string } => {
          if (typeof raw !== 'string') return { ok: false, status: 400, error: 'missing_image' }
          let cleaned = raw.trim()
          const dataUri = /^data:image\/[a-z0-9.+-]+;base64,(.+)$/is.exec(cleaned)
          if (dataUri) cleaned = dataUri[1]!
          cleaned = cleaned.replace(/\s+/g, '')
          if (!cleaned) return { ok: false, status: 400, error: 'empty_file' }
          const maxB64Len = Math.ceil(maxBytes / 3) * 4 + 4
          if (cleaned.length > maxB64Len) return { ok: false, status: 413, error: 'payload_too_large' }
          if (cleaned.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(cleaned)) {
            return { ok: false, status: 400, error: 'bad_base64' }
          }
          const buf = Buffer.from(cleaned, 'base64')
          if (!buf.length) return { ok: false, status: 400, error: 'empty_file' }
          if (buf.length > maxBytes) return { ok: false, status: 413, error: 'payload_too_large' }
          return { ok: true, bytes: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength) }
        }
        const readImageUpload = async (
          maxBytes: number,
        ): Promise<{ ok: true; bytes: Uint8Array; name?: unknown; dims: { width?: number; height?: number } } | { ok: false; status: number; error: string }> => {
          const queryDim = (k: string): number | undefined => {
            const n = Number(url.searchParams.get(k))
            return Number.isFinite(n) && n > 0 ? Math.min(20_000, Math.round(n)) : undefined
          }
          const ct = (request.headers.get('content-type') ?? '').toLowerCase()
          const isJson = internal?.body !== undefined || ct.includes('application/json')
          if (isJson) {
            const jsonMax = Math.ceil(maxBytes / 3) * 4 + 8192
            const parsed = await readJsonBody(jsonMax)
            if (!parsed.ok) return parsed
            const decoded = decodeBase64Image(parsed.body.dataBase64, maxBytes)
            if (!decoded.ok) return decoded
            return {
              ok: true,
              bytes: decoded.bytes,
              name: parsed.body.name ?? url.searchParams.get('name') ?? undefined,
              dims: {
                width: typeof parsed.body.width === 'number' ? parsed.body.width : queryDim('w'),
                height: typeof parsed.body.height === 'number' ? parsed.body.height : queryDim('h'),
              },
            }
          }
          const rawBytes = await readBoundedBytes(request, maxBytes)
          if (!rawBytes.ok) return rawBytes
          return {
            ok: true,
            bytes: rawBytes.bytes,
            name: url.searchParams.get('name') ?? undefined,
            dims: { width: queryDim('w'), height: queryDim('h') },
          }
        }
        const decodeSeg = (raw: string): string | null => {
          try { return decodeURIComponent(raw) } catch { return null }
        }
        const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$/

        if (sub === '/servers') {
          if (request.method === 'GET') {
            if (!allow('read')) return answer(403, { error: 'scope_required', scope: 'read' })
            const servers = places.agentListServers?.(mySpaceSlugs(), me) ?? []
            return answer(200, { servers })
          }
          if (request.method === 'POST') {
            if (!allow('servers')) return answer(403, { error: 'scope_required', scope: 'servers' })
            if (!places.agentCreateServer) return answer(503, { error: 'unsupported' })
            const parsed = await readJsonBody()
            if (!parsed.ok) return answer(parsed.status, { error: parsed.error })
            const res = await places.agentCreateServer(me, claim.name, request, url, parsed.body as unknown as { name: unknown } & AgentServerSetupInput)
            if (!res.ok) return answer(res.status, { error: res.error })
            onTelemetry('feat_agent_server', 'agent_create')
            return answer(201, { ok: true, server: res.server })
          }
          return answer(405, { error: 'method_not_allowed' })
        }

        const parts = sub.slice('/servers/'.length).split('/').filter(Boolean)
        const rawSlug = parts[0] ? decodeSeg(parts[0]) : null
        if (!rawSlug || !SLUG_RE.test(rawSlug.toLowerCase())) return answer(404, { error: 'not_found' })
        const slug = rawSlug.toLowerCase()

        if (parts.length === 1) {
          if (request.method === 'GET') {
            if (!allow('read')) return answer(403, { error: 'scope_required', scope: 'read' })
            const server = places.agentGetServer?.(slug, me, allow('servers')) ?? null
            if (!server) return answer(404, { error: 'not_found' })
            return answer(200, { server })
          }
          if (request.method === 'PATCH') {
            if (!allow('servers')) return answer(403, { error: 'scope_required', scope: 'servers' })
            if (!places.agentUpdateServer) return answer(503, { error: 'unsupported' })
            const parsed = await readJsonBody()
            if (!parsed.ok) return answer(parsed.status, { error: parsed.error })
            const res = await places.agentUpdateServer(slug, me, claim.name, parsed.body as AgentServerSettingsPatch)
            if (!res.ok) return answer(res.status, { error: res.error })
            onTelemetry('feat_agent_server', 'agent_settings')
            return answer(200, { ok: true, server: res.server })
          }
          if (request.method === 'DELETE') {
            return answer(403, { error: 'agent_cannot_delete_server' })
          }
          return answer(405, { error: 'method_not_allowed' })
        }

        const resource = parts[1]
        const targetId = parts[2] ? decodeSeg(parts[2]) : null
        const subResource = parts[3] ? decodeSeg(parts[3]) : null
        const subTargetId = parts[4] ? decodeSeg(parts[4]) : null
        const subAction = parts[5] ? decodeSeg(parts[5]) : null
        const isChannelImageRoute = resource === 'channels' && Boolean(targetId) && subResource === 'image' && parts.length === 4
        const isChannelWebhookRoute = resource === 'channels' && Boolean(targetId) && subResource === 'webhooks' && parts.length >= 4 && parts.length <= 6
        if (parts.length > 3 && !isChannelWebhookRoute && !isChannelImageRoute) return answer(404, { error: 'not_found' })
        if ((parts.length === 3 && !targetId) || (parts.length >= 5 && !subTargetId) || (parts.length === 6 && !subAction)) {
          return answer(404, { error: 'not_found' })
        }

        if (resource === 'emojis' && parts.length === 2 && request.method === 'GET') {
          if (!allow('read')) return answer(403, { error: 'scope_required', scope: 'read' })
          const emojis = places.agentListEmojis?.(slug, me) ?? null
          if (!emojis) return answer(404, { error: 'not_found' })
          return answer(200, { emojis })
        }

        if (!allow('servers')) return answer(403, { error: 'scope_required', scope: 'servers' })

        if ((resource === 'icon' || resource === 'banner') && parts.length === 2) {
          if (!places.agentSetServerMedia) return answer(503, { error: 'unsupported' })
          if (request.method === 'PUT' || request.method === 'POST') {
            if (!takeRateSlot(`media:${me}`, 20)) return answer(429, { error: 'slow' })
            const maxBytes = resource === 'banner' ? AGENT_BANNER_MAX_BYTES : AGENT_ICON_MAX_BYTES
            const uploaded = await readImageUpload(maxBytes)
            if (!uploaded.ok) return answer(uploaded.status, { error: uploaded.error })
            const res = await places.agentSetServerMedia(slug, me, claim.name, resource, uploaded.bytes, uploaded.dims)
            if (!res.ok) return answer(res.status, { error: res.error })
            onTelemetry('feat_agent_server', `agent_${resource}`)
            return answer(200, { ok: true, server: res.server, ...(res.file ? { file: res.file } : {}) })
          }
          if (request.method === 'DELETE') {
            const res = await places.agentSetServerMedia(slug, me, claim.name, resource, null)
            if (!res.ok) return answer(res.status, { error: res.error })
            onTelemetry('feat_agent_server', `agent_${resource}`)
            return answer(200, { ok: true, server: res.server })
          }
          return answer(405, { error: 'method_not_allowed' })
        }

        if (resource === 'emojis') {
          if (parts.length === 2 && request.method === 'POST') {
            if (!places.agentAddEmoji) return answer(503, { error: 'unsupported' })
            if (!takeRateSlot(`media:${me}`, 20)) return answer(429, { error: 'slow' })
            const uploaded = await readImageUpload(AGENT_EMOJI_MAX_BYTES)
            if (!uploaded.ok) return answer(uploaded.status, { error: uploaded.error })
            const res = await places.agentAddEmoji(slug, me, claim.name, uploaded.name, uploaded.bytes, uploaded.dims)
            if (!res.ok) return answer(res.status, { error: res.error })
            onTelemetry('feat_agent_server', 'agent_emoji')
            return answer(201, { ok: true, emoji: res.emoji })
          }
          if (parts.length === 3 && targetId && request.method === 'DELETE') {
            if (!places.agentDeleteEmoji) return answer(503, { error: 'unsupported' })
            const res = places.agentDeleteEmoji(slug, me, claim.name, targetId)
            if (!res.ok) return answer(res.status, { error: res.error })
            onTelemetry('feat_agent_server', 'agent_emoji')
            return answer(200, { ok: true, deleted: res.deleted })
          }
          return answer(404, { error: 'not_found' })
        }

        if (resource === 'categories') {
          if (parts.length === 2 && request.method === 'POST') {
            const parsed = await readJsonBody()
            if (!parsed.ok) return answer(parsed.status, { error: parsed.error })
            const res = places.agentCreateCategory?.(slug, me, claim.name, parsed.body.name) ?? { ok: false as const, status: 503, error: 'unsupported' }
            if (!res.ok) return answer(res.status, { error: res.error })
            onTelemetry('feat_agent_server', 'agent_category')
            return answer(201, { ok: true, category: res.category })
          }
          if (parts.length === 3 && targetId === 'reorder' && request.method === 'POST') {
            const parsed = await readJsonBody()
            if (!parsed.ok) return answer(parsed.status, { error: parsed.error })
            const res = places.agentReorderCategories?.(slug, me, claim.name, parsed.body.ids) ?? { ok: false as const, status: 503, error: 'unsupported' }
            if (!res.ok) return answer(res.status, { error: res.error })
            onTelemetry('feat_agent_server', 'agent_category')
            return answer(200, { ok: true, categories: res.categories })
          }
          if (parts.length === 3 && targetId && request.method === 'PATCH') {
            const parsed = await readJsonBody()
            if (!parsed.ok) return answer(parsed.status, { error: parsed.error })
            const res = places.agentRenameCategory?.(slug, me, claim.name, targetId, parsed.body.name) ?? { ok: false as const, status: 503, error: 'unsupported' }
            if (!res.ok) return answer(res.status, { error: res.error })
            onTelemetry('feat_agent_server', 'agent_category')
            return answer(200, { ok: true, category: res.category })
          }
          if (parts.length === 3 && targetId && request.method === 'DELETE') {
            const res = places.agentDeleteCategory?.(slug, me, claim.name, targetId) ?? { ok: false as const, status: 503, error: 'unsupported' }
            if (!res.ok) return answer(res.status, { error: res.error })
            onTelemetry('feat_agent_server', 'agent_category')
            return answer(200, { ok: true, deleted: res.deleted })
          }
          return answer(404, { error: 'not_found' })
        }

        if (resource === 'channels') {
          if (parts.length === 2 && request.method === 'POST') {
            const parsed = await readJsonBody()
            if (!parsed.ok) return answer(parsed.status, { error: parsed.error })
            const res = places.agentCreateChannel?.(slug, me, claim.name, parsed.body as unknown as AgentChannelInput) ?? { ok: false as const, status: 503, error: 'unsupported' }
            if (!res.ok) return answer(res.status, { error: res.error })
            onTelemetry('feat_agent_server', 'agent_channel')
            return answer(201, { ok: true, channel: res.channel })
          }
          if (parts.length === 3 && targetId === 'reorder' && request.method === 'POST') {
            const parsed = await readJsonBody()
            if (!parsed.ok) return answer(parsed.status, { error: parsed.error })
            const res = places.agentReorderChannels?.(slug, me, claim.name, parsed.body.kind, parsed.body.ids) ?? { ok: false as const, status: 503, error: 'unsupported' }
            if (!res.ok) return answer(res.status, { error: res.error })
            onTelemetry('feat_agent_server', 'agent_channel')
            return answer(200, { ok: true, channels: res.channels })
          }
          if (parts.length === 3 && targetId && request.method === 'PATCH') {
            const parsed = await readJsonBody()
            if (!parsed.ok) return answer(parsed.status, { error: parsed.error })
            const res = places.agentUpdateChannel?.(slug, me, claim.name, targetId, parsed.body as AgentChannelUpdatePatch) ?? { ok: false as const, status: 503, error: 'unsupported' }
            if (!res.ok) return answer(res.status, { error: res.error })
            onTelemetry('feat_agent_server', 'agent_channel')
            return answer(200, { ok: true, channel: res.channel })
          }
          if (parts.length === 3 && targetId && request.method === 'DELETE') {
            const res = places.agentDeleteChannel?.(slug, me, claim.name, targetId) ?? { ok: false as const, status: 503, error: 'unsupported' }
            if (!res.ok) return answer(res.status, { error: res.error })
            onTelemetry('feat_agent_server', 'agent_channel')
            return answer(200, { ok: true, deleted: res.deleted })
          }
          if (isChannelImageRoute && targetId) {
            if (!places.agentSetChannelImage) return answer(503, { error: 'unsupported' })
            if (request.method === 'PUT' || request.method === 'POST') {
              if (!takeRateSlot(`media:${me}`, 20)) return answer(429, { error: 'slow' })
              const uploaded = await readImageUpload(AGENT_ICON_MAX_BYTES)
              if (!uploaded.ok) return answer(uploaded.status, { error: uploaded.error })
              const res = await places.agentSetChannelImage(slug, me, claim.name, targetId, uploaded.bytes, uploaded.dims)
              if (!res.ok) return answer(res.status, { error: res.error })
              onTelemetry('feat_agent_server', 'agent_channel_image')
              return answer(200, { ok: true, channel: res.channel, ...(res.file ? { file: res.file } : {}) })
            }
            if (request.method === 'DELETE') {
              const res = await places.agentSetChannelImage(slug, me, claim.name, targetId, null)
              if (!res.ok) return answer(res.status, { error: res.error })
              onTelemetry('feat_agent_server', 'agent_channel_image')
              return answer(200, { ok: true, channel: res.channel })
            }
            return answer(405, { error: 'method_not_allowed' })
          }
          if (isChannelWebhookRoute && targetId) {
            if (parts.length === 4 && request.method === 'GET') {
              const res = places.agentListWebhooks?.(slug, me, claim.name, targetId) ?? { ok: false as const, status: 503, error: 'unsupported' }
              if (!res.ok) return answer(res.status, { error: res.error })
              return answer(200, { webhooks: res.webhooks })
            }
            if (parts.length === 4 && request.method === 'POST') {
              // Minting a webhook creates a bearer write URL: require `send` alongside `servers`.
              if (!allow('send')) return answer(403, { error: 'scope_required', scope: 'send' })
              const parsed = await readJsonBody()
              if (!parsed.ok) return answer(parsed.status, { error: parsed.error })
              const res = places.agentCreateWebhook?.(slug, me, claim.name, targetId, parsed.body as unknown as AgentWebhookInput) ?? { ok: false as const, status: 503, error: 'unsupported' }
              if (!res.ok) return answer(res.status, { error: res.error })
              onTelemetry('feat_agent_server', 'agent_webhook')
              return answer(201, { ok: true, webhook: res.webhook, url: res.url, githubUrl: res.githubUrl })
            }
            if (parts.length === 5 && subTargetId && request.method === 'PATCH') {
              const parsed = await readJsonBody()
              if (!parsed.ok) return answer(parsed.status, { error: parsed.error })
              const res = places.agentUpdateWebhook?.(slug, me, claim.name, targetId, subTargetId, parsed.body as AgentWebhookUpdatePatch) ?? { ok: false as const, status: 503, error: 'unsupported' }
              if (!res.ok) return answer(res.status, { error: res.error })
              onTelemetry('feat_agent_server', 'agent_webhook')
              return answer(200, { ok: true, webhook: res.webhook })
            }
            if (parts.length === 5 && subTargetId && request.method === 'DELETE') {
              const res = places.agentDeleteWebhook?.(slug, me, claim.name, targetId, subTargetId) ?? { ok: false as const, status: 503, error: 'unsupported' }
              if (!res.ok) return answer(res.status, { error: res.error })
              onTelemetry('feat_agent_server', 'agent_webhook')
              return answer(200, { ok: true, deleted: res.deleted })
            }
            if (parts.length === 6 && subTargetId && subAction === 'rotate' && request.method === 'POST') {
              if (!allow('send')) return answer(403, { error: 'scope_required', scope: 'send' })
              const res = places.agentRotateWebhook?.(slug, me, claim.name, targetId, subTargetId) ?? { ok: false as const, status: 503, error: 'unsupported' }
              if (!res.ok) return answer(res.status, { error: res.error })
              onTelemetry('feat_agent_server', 'agent_webhook')
              return answer(200, { ok: true, webhook: res.webhook, url: res.url, githubUrl: res.githubUrl })
            }
            if (parts.length === 6 && subTargetId && subAction === 'avatar') {
              if (!places.agentSetWebhookAvatar) return answer(503, { error: 'unsupported' })
              if (request.method === 'PUT' || request.method === 'POST') {
                if (!takeRateSlot(`media:${me}`, 20)) return answer(429, { error: 'slow' })
                const uploaded = await readImageUpload(AGENT_ICON_MAX_BYTES)
                if (!uploaded.ok) return answer(uploaded.status, { error: uploaded.error })
                const res = await places.agentSetWebhookAvatar(slug, me, claim.name, targetId, subTargetId, uploaded.bytes, uploaded.dims)
                if (!res.ok) return answer(res.status, { error: res.error })
                onTelemetry('feat_agent_server', 'agent_webhook_avatar')
                return answer(200, { ok: true, webhook: res.webhook, ...(res.file ? { file: res.file } : {}) })
              }
              if (request.method === 'DELETE') {
                const res = await places.agentSetWebhookAvatar(slug, me, claim.name, targetId, subTargetId, null)
                if (!res.ok) return answer(res.status, { error: res.error })
                onTelemetry('feat_agent_server', 'agent_webhook_avatar')
                return answer(200, { ok: true, webhook: res.webhook })
              }
              return answer(405, { error: 'method_not_allowed' })
            }
            return answer(404, { error: 'not_found' })
          }
          return answer(404, { error: 'not_found' })
        }

        if (resource === 'roles') {
          if (parts.length === 2 && request.method === 'POST') {
            const parsed = await readJsonBody()
            if (!parsed.ok) return answer(parsed.status, { error: parsed.error })
            const res = places.agentCreateRole?.(slug, me, claim.name, parsed.body as unknown as AgentRoleInput) ?? { ok: false as const, status: 503, error: 'unsupported' }
            if (!res.ok) return answer(res.status, { error: res.error })
            onTelemetry('feat_agent_server', 'agent_role')
            return answer(201, { ok: true, role: res.role })
          }
          if (parts.length === 3 && targetId === 'reorder' && request.method === 'POST') {
            const parsed = await readJsonBody()
            if (!parsed.ok) return answer(parsed.status, { error: parsed.error })
            const res = places.agentReorderRoles?.(slug, me, claim.name, parsed.body.ids) ?? { ok: false as const, status: 503, error: 'unsupported' }
            if (!res.ok) return answer(res.status, { error: res.error })
            onTelemetry('feat_agent_server', 'agent_role')
            return answer(200, { ok: true, roles: res.roles })
          }
          if (parts.length === 3 && targetId && request.method === 'PATCH') {
            const parsed = await readJsonBody()
            if (!parsed.ok) return answer(parsed.status, { error: parsed.error })
            const res = places.agentUpdateRole?.(slug, me, claim.name, targetId, parsed.body as AgentRoleUpdatePatch) ?? { ok: false as const, status: 503, error: 'unsupported' }
            if (!res.ok) return answer(res.status, { error: res.error })
            onTelemetry('feat_agent_server', 'agent_role')
            return answer(200, { ok: true, role: res.role })
          }
          if (parts.length === 3 && targetId && request.method === 'DELETE') {
            const res = places.agentDeleteRole?.(slug, me, claim.name, targetId) ?? { ok: false as const, status: 503, error: 'unsupported' }
            if (!res.ok) return answer(res.status, { error: res.error })
            onTelemetry('feat_agent_server', 'agent_role')
            return answer(200, { ok: true, deleted: res.deleted })
          }
          return answer(404, { error: 'not_found' })
        }

        return answer(404, { error: 'not_found' })
      }

      if (request.method !== 'POST') return answer(404, { error: 'not_found' })

      if (sub === '/files') {
        if (!allow('send')) return answer(403, { error: 'scope_required', scope: 'send' })
        if (!takeRateSlot(`files:${me}`, 30)) return answer(429, { error: 'slow' })
        const ct = (request.headers.get('content-type') ?? '').toLowerCase()
        const isJson = internal?.body !== undefined || ct.includes('application/json')
        let rawTarget = (url.searchParams.get('to') ?? url.searchParams.get('with') ?? '').trim()
        let fileName = url.searchParams.get('name') ?? ''
        let widthParam = url.searchParams.get('w')
        let heightParam = url.searchParams.get('h')
        let uploadReq: Request = request
        if (isJson) {
          const maxB64Bytes = 4 * 1024 * 1024
          const jsonMax = Math.ceil(maxB64Bytes / 3) * 4 + 8192
          let parsed: Record<string, unknown> | null = internal?.body ?? null
          if (!parsed) {
            const raw = await readBoundedBytes(request, jsonMax)
            if (!raw.ok) return answer(raw.status, { error: raw.error })
            try {
              const obj = JSON.parse(new TextDecoder().decode(raw.bytes)) as unknown
              parsed = obj && typeof obj === 'object' && !Array.isArray(obj) ? (obj as Record<string, unknown>) : null
            } catch {
              parsed = null
            }
          }
          if (!parsed) return answer(400, { error: 'bad_json' })
          rawTarget = String(parsed.to ?? parsed.with ?? rawTarget).trim()
          if (typeof parsed.name === 'string') fileName = parsed.name
          if (typeof parsed.width === 'number' && Number.isFinite(parsed.width) && parsed.width > 0) widthParam = String(Math.round(parsed.width))
          if (typeof parsed.height === 'number' && Number.isFinite(parsed.height) && parsed.height > 0) heightParam = String(Math.round(parsed.height))
          const rawB64 = typeof parsed.dataBase64 === 'string' ? parsed.dataBase64.trim() : ''
          if (!rawB64) return answer(400, { error: 'missing_file' })
          const cleaned = rawB64.replace(/^data:[^;]+;base64,/i, '').replace(/\s+/g, '')
          if (!/^[A-Za-z0-9+/]*={0,2}$/.test(cleaned) || cleaned.length % 4 === 1) return answer(400, { error: 'bad_base64' })
          const est = Math.floor((cleaned.length * 3) / 4)
          if (est > maxB64Bytes) return answer(413, { error: 'too_large' })
          const bytes = new Uint8Array(Buffer.from(cleaned, 'base64'))
          if (!bytes.length) return answer(400, { error: 'empty_file' })
          if (bytes.length > maxB64Bytes) return answer(413, { error: 'too_large' })
          uploadReq = new Request(url.toString(), {
            method: 'POST',
            headers: { 'content-type': 'application/octet-stream', 'content-length': String(bytes.length) },
            body: bytes,
          })
        }
        const res = resolveChat(rawTarget)
        if (!res.ok) return answer(res.status, { error: res.error, ...(res.matches ? { matches: res.matches } : {}) })
        const { chat } = res
        const cleanUrl = new URL('/api/files', 'http://localhost')
        if (fileName) cleanUrl.searchParams.set('name', fileName)
        if (widthParam) cleanUrl.searchParams.set('w', widthParam)
        if (heightParam) cleanUrl.searchParams.set('h', heightParam)
        if (chat.kind === 'channel') {
          if (!places.agentUploadChannelFile) return answer(503, { error: 'unsupported' })
          const up = await places.agentUploadChannelFile(chat.slug, chat.channelId, me, uploadReq, cleanUrl)
          if (!up.ok) return answer(up.status, { error: up.error, ...(up.code ? { code: up.code } : {}) })
          return answer(200, {
            ok: true,
            with: chat.id,
            kind: 'channel',
            name: chat.name,
            serverSlug: chat.slug,
            serverName: chat.serverName,
            channelName: chat.channelName,
            file: up.file,
          })
        }
        if (!home.rights.othersIn(me, chat.id)) return answer(403, { error: 'friends' })
        if (home.e2ee.isDmE2eeEnabled(me, chat.id)) return answer(400, { error: 'e2ee_required' })
        const homeUrl = new URL('/api/home/files', 'http://localhost')
        if (fileName) homeUrl.searchParams.set('name', fileName)
        if (widthParam) homeUrl.searchParams.set('w', widthParam)
        if (heightParam) homeUrl.searchParams.set('h', heightParam)
        const upRes = await home.files.upload(uploadReq, homeUrl, { member: me, allowDirect: false })
        const upData = (await upRes.json().catch(() => ({}))) as Record<string, unknown>
        if (!upRes.ok) {
          return answer(upRes.status, { error: String(upData.error ?? 'upload_failed'), ...(typeof upData.code === 'string' ? { code: upData.code } : {}) })
        }
        return answer(200, { ok: true, with: chat.id, kind: chat.kind, name: chat.name, file: upData as unknown as FileRef })
      }

      const body = internal?.body !== undefined
        ? internal.body
        : ((await request.json().catch(() => null)) as Record<string, unknown> | null)
      if (!body || typeof body !== 'object') return answer(400, { error: 'bad_json' })

      if (sub === '/read') {
        if (!allow('read')) return answer(403, { error: 'scope_required', scope: 'read' })
        const res = resolveChat(String(body.with ?? body.to ?? ''))
        if (!res.ok) return answer(res.status, { error: res.error, ...(res.matches ? { matches: res.matches } : {}) })
        if (res.chat.kind === 'channel') {
          if (!places.agentMarkChannelRead?.(res.chat.slug, res.chat.channelId, me)) return answer(404, { error: 'not_found' })
          return answer(200, { ok: true, with: res.chat.id, kind: 'channel', name: res.chat.name })
        }
        home.notes.markRead(me, res.chat.id)
        return answer(200, { ok: true, with: res.chat.id, kind: res.chat.kind, name: res.chat.name })
      }

      if (sub === '/draft') {
        if (!allow('draft')) return answer(403, { error: 'scope_required', scope: 'draft' })
        const rawTarget = String(body.to ?? body.with ?? '').trim()
        const said = cleanMessageText(String(body.text ?? '')).slice(0, MESSAGE_MAX)
        const res = resolveChat(rawTarget)
        if (!said) {
          // Clearing a draft must always work, even if a channel became read-only, paused, left, or deleted.
          if (res.ok) {
            home.prefs.clearDraft(me, res.chat.id)
            return answer(200, { ok: true, with: res.chat.id, kind: res.chat.kind, name: res.chat.name, cleared: true })
          }
          if (rawTarget) {
            const existing = db.query('SELECT other FROM agent_drafts WHERE who = ? AND other = ?').get(me, rawTarget) as { other: string } | null
            if (existing) {
              home.prefs.clearDraft(me, existing.other)
              const kind = existing.other.startsWith('c:') ? 'channel' : existing.other.startsWith('g:') ? 'group' : 'dm'
              return answer(200, { ok: true, with: existing.other, kind, name: existing.other, cleared: true })
            }
          }
          return answer(res.status, { error: res.error, ...(res.matches ? { matches: res.matches } : {}) })
        }
        if (!res.ok) return answer(res.status, { error: res.error, ...(res.matches ? { matches: res.matches } : {}) })
        const { chat } = res
        if (chat.kind === 'channel') {
          const perm = places.agentCanWriteChannel?.(chat.slug, chat.channelId, me) ?? { ok: false as const, status: 404, error: 'not_found' }
          if (!perm.ok) return answer(perm.status, { error: perm.error })
        } else {
          if (!home.rights.othersIn(me, chat.id)) {
            return answer(403, { error: 'friends' })
          }
          if (home.e2ee.isDmE2eeEnabled(me, chat.id)) {
            return answer(400, { error: 'e2ee_required' })
          }
        }
        const reply = typeof body.reply === 'number' && Number.isInteger(body.reply) && body.reply > 0 ? body.reply : null
        db.query('INSERT INTO agent_drafts (who, other, text, reply, at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (who, other) DO UPDATE SET text = excluded.text, reply = excluded.reply, at = excluded.at').run(me, chat.id, said, reply, now)
        tellAll(me, { t: 'draft', with: chat.id, text: said, ...(reply ? { reply } : {}), at: now })
        return answer(200, { ok: true, with: chat.id, kind: chat.kind, name: chat.name, text: said, ...(reply ? { reply } : {}), at: now })
      }

      if (sub === '/send') {
        if (!allow('send')) return answer(403, { error: 'scope_required', scope: 'send' })
        const res = resolveChat(String(body.to ?? body.with ?? ''))
        if (!res.ok) return answer(res.status, { error: res.error, ...(res.matches ? { matches: res.matches } : {}) })
        const { chat } = res
        const rawText = String(body.text ?? '')
        let fileIds: string[] = []
        if (body.files !== undefined) {
          if (!Array.isArray(body.files)) return answer(400, { error: 'bad_files' })
          if (body.files.length > FILES_MAX) return answer(400, { error: 'too_many_files' })
          for (const entry of body.files) {
            if (typeof entry !== 'string' || !/^[a-f0-9]{32}$/.test(entry)) return answer(400, { error: 'bad_file' })
            fileIds.push(entry)
          }
        }
        const reply = typeof body.reply === 'number' && Number.isInteger(body.reply) && body.reply > 0 ? body.reply : undefined
        const persona = home.profiles.activePersonaOf(me)
        if (chat.kind === 'channel') {
          const sent = places.agentSendChannel?.(chat.slug, chat.channelId, me, rawText, reply, persona, fileIds) ?? { ok: false as const, status: 404, error: 'not_found' }
          if (!sent.ok) return answer(sent.status, { error: sent.error, ...(sent.wait ? { wait: sent.wait } : {}) })
          home.prefs.clearDraft(me, chat.id)
          return answer(200, {
            ok: true,
            with: chat.id,
            kind: 'channel',
            name: chat.name,
            serverSlug: chat.slug,
            serverName: chat.serverName,
            channelName: chat.channelName,
            note: sent.note,
          })
        }
        const said = cleanMessageText(rawText).slice(0, MESSAGE_MAX)
        if (!said && !fileIds.length) return answer(400, { error: 'empty' })
        const reached = home.rights.othersIn(me, chat.id)
        if (!reached) return answer(403, { error: 'friends' })
        if (home.e2ee.isDmE2eeEnabled(me, chat.id)) {
          return answer(400, { error: 'e2ee_required' })
        }
        for (const fid of fileIds) {
          if (!home.files.isAttachment(fid)) return answer(400, { error: 'bad_file' })
        }
        const note = home.say.post(me, chat.id, { text: said, ...(fileIds.length ? { files: fileIds } : {}), ...(reply ? { reply } : {}), ...(persona ? { persona } : {}) })
        home.say.notifyPosted(me, chat.id, reached, said, fileIds, null, persona?.name)
        return answer(200, { ok: true, with: chat.id, kind: chat.kind, name: chat.name, note: hydrate(note) })
      }

      return answer(404, { error: 'not_found' })
    },
    /** Anonymous passive AI agent & MCP observability report (zero PII). */
    agentObs(days = 30): AgentObsReport {
      return agentObs.report(days)
    },
  }
}
