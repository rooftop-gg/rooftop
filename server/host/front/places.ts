import { readPass } from '../../../shared/account'
import { cleanName, cleanTags } from '../../../shared/protocol'
import { trustedClientCountry } from '../../place/request'
import type { Listener } from '../../place/types'
import { hasForbiddenIdentityText } from '../../services/safety'
import { placeCreated, placesCapacityWarning } from '../../services/zenhook'
import { seedLang } from '../../place/store'
import { verifyHostSecret } from '../place-hosts'
import { cleanPlaceAccess } from '../places'
import type { Host, Hosted } from '../types'
import { readBoundedJson } from './body'

const CAPACITOR_ORIGINS = new Set(['https://localhost', 'capacitor://localhost'])

/**
 * Browser origins allowed to create hosted spaces via Bearer-authenticated `POST /api/places`:
 * the web app (`allowedOrigins`) plus the native Android (`https://localhost`) and iOS
 * (`capacitor://localhost`) Capacitor shells.
 */
export function isAllowedPlaceOrigin(origin: string, allowedOrigins: ReadonlySet<string>): boolean {
  return Boolean(origin) && (allowedOrigins.has(origin) || CAPACITOR_ORIGINS.has(origin))
}

/** Grace window during which a freshly created 1-member offline public server stays visible while its owner sets up. */
export const PUBLIC_SOLO_GRACE_MS = 60 * 60 * 1000

/**
 * Pure public directory visibility rule for `/api/places` (`/list`):
 * - Always hides locked or non-public places (except the shared Hub).
 * - Keeps active (`online >= 1` or `voice >= 1`) and multi-member (`members >= 2`) public servers visible.
 * - Keeps a freshly created public server (`members <= 1`) visible for `PUBLIC_SOLO_GRACE_MS`, then hides abandoned solo/empty tests.
 */
export function isDirectoryEligible(
  place: {
    shared?: boolean
    access?: string
    locked?: boolean
    members: number
    online: number
    voice: number
    created?: number
  },
  now = Date.now(),
): boolean {
  if (place.locked) return false
  if (place.shared) return true
  if (place.access !== 'public') return false
  if (place.online >= 1 || place.voice >= 1) return true
  if (place.members >= 2) return true
  if (place.members <= 1 && typeof place.created === 'number' && place.created > 0 && now - place.created < PUBLIC_SOLO_GRACE_MS) {
    return true
  }
  return false
}

/** The list of public places, and creating one (locally or on a regional place host). */
export const placesAnswers = (host: Host, hosted: Hosted) => {
  const { options, accountKey, allowedOrigins, steps, home, placeHosts } = host
  async function places(request: Request, url: URL, bun: Listener): Promise<Response> {
    if (request.method === 'GET') {
      const q = (url.searchParams.get('q') ?? '').trim().toLowerCase()
      const tagFilter = (url.searchParams.get('tag') ?? '').trim().replace(/^#+/, '').toLowerCase()
      const multiRegion = Boolean(placeHosts && placeHosts.regions.length > 1)
      const localRegion = placeHosts?.primary.id
      const now = Date.now()
      // From the index: a place nobody is in is not opened to be listed.
      const localPlaces = hosted.listed()
        .map(({ name, created, card, live }) => {
          const online = live?.people().online ?? 0
          const voice = live?.people().voice ?? 0
          if (!isDirectoryEligible({
            shared: card.shared,
            access: card.access,
            locked: card.locked,
            members: card.members,
            online,
            voice,
            created,
          }, now)) return null
          const about = card.about
          const placeTags = card.tags
          if (tagFilter && !placeTags.some((tg) => tg.toLowerCase() === tagFilter)) return null
          if (q && !card.called.toLowerCase().includes(q) && !about.toLowerCase().includes(q) && !name.toLowerCase().includes(q) && !placeTags.some((tg) => tg.toLowerCase().includes(q))) return null
          return {
            slug: name,
            name: card.called,
            address: host.spaces.placeAddress(request, url, name),
            ...(card.icon ? { icon: card.icon } : {}),
            ...(card.banner ? { banner: card.banner } : {}),
            about,
            online,
            voice,
            members: card.members,
            rooms: card.rooms,
            open: card.shared,
            invitation: false,
            access: 'public' as const,
            tags: placeTags,
            ...(multiRegion && localRegion ? { region: localRegion } : {}),
          }
        })
        .filter((p): p is NonNullable<typeof p> => p !== null)
      const remoteRaw = placeHosts ? await placeHosts.remoteDirectory() : []
      const remotePlaces = remoteRaw.filter((p) => {
        if (tagFilter && !p.tags.some((tg) => tg.toLowerCase() === tagFilter)) return false
        if (q && !p.name.toLowerCase().includes(q) && !p.about.toLowerCase().includes(q) && !p.slug.toLowerCase().includes(q) && !p.tags.some((tg) => tg.toLowerCase().includes(q))) return false
        return true
      })
      // Where people talk first: in voice, then here, then the biggest.
      const merged = [...localPlaces, ...remotePlaces]
        .sort((a, b) => (b.voice - a.voice) || (b.online - a.online) || (b.members - a.members) || a.name.localeCompare(b.name))
      steps?.telemetry('ux_directory_query', 'server', (q || tagFilter) ? 'filtered' : 'all')
      return Response.json({ places: merged }, { headers: { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' } })
    }
    // Asked by the web app or mobile Capacitor shell: another site's page cannot send JSON here without being let.
    const reqOrigin = request.headers.get('origin') ?? ''
    const ours: Record<string, string> = isAllowedPlaceOrigin(reqOrigin, allowedOrigins)
      ? { 'Access-Control-Allow-Origin': reqOrigin, Vary: 'Origin' }
      : {}
    if (request.method === 'OPTIONS' && ours['Access-Control-Allow-Origin']) return new Response(null, { status: 204, headers: { ...ours, 'Access-Control-Allow-Methods': 'POST', 'Access-Control-Allow-Headers': 'authorization, content-type', 'Access-Control-Max-Age': '86400' } })
    if (request.method !== 'POST' || !request.headers.get('content-type')?.startsWith('application/json')) return Response.json({ error: 'bad' }, { status: 405 })
    // Creating asks for a Rooftop account: whoever creates leads it, by that account.
    const auth = request.headers.get('authorization') ?? ''
    const creator = auth.startsWith('Bearer ') ? await readPass(auth.slice(7).trim(), accountKey, hosted.front) : null
    if (!creator || creator.agent || host.accounts.barred(creator.account) || host.accounts.isSidRevoked(creator.account, creator.sid)) return Response.json({ error: 'account' }, { status: 401, headers: ours })
    const parsedBody = await readBoundedJson(request, 8192)
    if (!parsedBody.ok) {
      return Response.json({ error: parsedBody.reason === 'too_large' ? 'too_large' : 'name' }, { status: parsedBody.reason === 'too_large' ? 413 : 400, headers: ours })
    }
    const asked = (parsedBody.value && typeof parsedBody.value === 'object' ? parsedBody.value : null) as { name?: unknown; access?: unknown; tags?: unknown; lang?: unknown; region?: unknown } | null
    const called = cleanName(asked?.name)
    const access = cleanPlaceAccess(asked?.access)
    const placeTags = cleanTags(asked?.tags)
    const requestedRegion = typeof asked?.region === 'string' ? asked.region.trim() : ''
    const country = trustedClientCountry(request, bun)
    const targetHost = placeHosts ? placeHosts.pickHost(requestedRegion, country) : null
    if (placeHosts && !targetHost) {
      return Response.json({ error: 'region' }, { status: 400, headers: ours })
    }
    const counted = !(host.internal?.has(creator.account) ?? false)
    if (counted) steps?.asked()
    if (!called || hasForbiddenIdentityText(called) || placeTags.some((tg) => hasForbiddenIdentityText(tg))) {
      return Response.json({ error: 'name' }, { status: 400, headers: ours })
    }
    if (
      access === 'public'
      && host.accounts.safety.enabled()
      && host.safety.llmEnabled()
      && hosted.count() < hosted.most
      && (hosted.mostPerAccount <= 0 || hosted.ownedCount(creator.account) < hosted.mostPerAccount)
    ) {
      const verdict = await host.safety.reviewPublicServer({ actorKey: creator.account, name: called, tags: placeTags })
      if (verdict?.action === 'rate_limited') {
        return Response.json({ error: 'slow' }, { status: 429, headers: ours })
      }
      if (verdict?.action === 'block') {
        steps?.telemetry('safety_guard', 'public_server_blocked')
        host.accounts.safety.alert({ place: 'public-directory', category: verdict.category, action: 'block_public_server', source: 'llm' })
        return Response.json({ error: 'name' }, { status: 400, headers: ours })
      }
    }
    if (placeHosts && targetHost && !targetHost.local) {
      const remote = await placeHosts.createRemote(targetHost, {
        name: called,
        access,
        tags: placeTags,
        owner: creator.account,
        ownerName: creator.name,
        lang: seedLang(asked?.lang),
      })
      if (!remote.ok) {
        return Response.json(
          { error: remote.error, ...(remote.max !== undefined ? { max: remote.max } : {}) },
          { status: remote.status, headers: ours },
        )
      }
      if (!options.quiet) console.log(`[rooftop] a regional place was created (${targetHost.id}): ${remote.created.address}`)
      if (counted) steps?.first(remote.compositeSlug, 'created')
      home?.spaceAdded(creator.account, remote.compositeSlug)
      if (counted) placeCreated(called, remote.created.address, hosted.count(), hosted.most)
      return Response.json({ address: remote.created.address, admin: remote.created.admin, region: targetHost.id }, { headers: { ...ours, 'Cache-Control': 'no-store' } })
    }
    const made = hosted.create(called, creator.account, (name) => host.spaces.placeAddress(request, url, name), { access, tags: placeTags, owner: creator.account, lang: seedLang(asked?.lang) })
    if ('error' in made) {
      if (made.error === 'full') placesCapacityWarning(hosted.domain, hosted.count(), hosted.most)
      const status = made.error === 'name' ? 400 : made.error === 'limit' ? 403 : made.error === 'slow' ? 429 : 503
      return Response.json(made, { status, headers: ours })
    }
    if (!options.quiet) console.log(`[rooftop] a place was created: ${made.address}`)
    const madeSlug = new URL(made.address).hostname.slice(0, -(hosted.domain.length + 1))
    if (counted) steps?.first(madeSlug, 'created')
    home?.spaceAdded(creator.account, madeSlug)
    if (counted) placeCreated(cleanName(asked?.name), made.address, hosted.count(), hosted.most)
    placesCapacityWarning(hosted.domain, hosted.count(), hosted.most)
    const multiRegion = Boolean(placeHosts && placeHosts.regions.length > 1)
    return Response.json(
      multiRegion && targetHost ? { ...made, region: targetHost.id } : made,
      { headers: { ...ours, 'Cache-Control': 'no-store' } },
    )
  }

  /**
   * Authenticated server-to-server place provisioning & card lookup on regional hosts
   * (`POST /api/internal/places`, `GET /api/internal/places/<slug>`).
   */
  async function internalPlaces(request: Request, url: URL): Promise<Response> {
    const hdrs = { 'Cache-Control': 'no-store' }
    if (!host.placeHostSecret) return new Response('Not found', { status: 404, headers: hdrs })
    const rawAuth = request.headers.get('authorization') ?? ''
    const token = rawAuth.startsWith('Bearer ') ? rawAuth.slice(7).trim() : ''
    if (!verifyHostSecret(token, host.placeHostSecret)) {
      return Response.json({ error: 'unauthorized' }, { status: 401, headers: hdrs })
    }
    if (request.method === 'GET' && url.pathname.startsWith('/api/internal/places/')) {
      const slug = decodeURIComponent(url.pathname.slice('/api/internal/places/'.length)).trim().toLowerCase()
      const card = slug ? hosted.cardOf(slug) : null
      if (!card) return Response.json({ error: 'not_found' }, { status: 404, headers: hdrs })
      return Response.json({
        name: card.called,
        access: card.access === 'public' || card.shared ? 'public' : 'private',
        owner: card.owner,
        ...(card.icon ? { icon: card.icon } : {}),
        ...(card.banner ? { banner: card.banner } : {}),
        members: card.members,
        rooms: card.rooms,
      }, { headers: hdrs })
    }
    if (request.method !== 'POST') return Response.json({ error: 'method' }, { status: 405, headers: hdrs })
    const parsedBody = await readBoundedJson(request, 8192)
    if (!parsedBody.ok || !parsedBody.value || typeof parsedBody.value !== 'object') {
      return Response.json({ error: 'bad' }, { status: 400, headers: hdrs })
    }
    const asked = parsedBody.value as { name?: unknown; access?: unknown; tags?: unknown; owner?: unknown; ownerName?: unknown; lang?: unknown }
    const called = cleanName(asked.name)
    const owner = typeof asked.owner === 'string' ? asked.owner.trim() : ''
    const ownerName = typeof asked.ownerName === 'string' ? asked.ownerName.trim() : undefined
    const access = cleanPlaceAccess(asked.access)
    const placeTags = cleanTags(asked.tags)
    if (!called || !owner || hasForbiddenIdentityText(called) || placeTags.some((tg) => hasForbiddenIdentityText(tg))) {
      return Response.json({ error: 'name' }, { status: 400, headers: hdrs })
    }
    const made = hosted.create(
      called,
      owner,
      (name) => host.spaces.placeAddress(request, url, name),
      { access, tags: placeTags, owner, ...(ownerName ? { ownerName } : {}), lang: seedLang(asked.lang) },
    )
    if ('error' in made) {
      if (made.error === 'full') placesCapacityWarning(hosted.domain, hosted.count(), hosted.most)
      const status = made.error === 'name' ? 400 : made.error === 'limit' ? 403 : made.error === 'slow' ? 429 : 503
      return Response.json(made, { status, headers: hdrs })
    }
    placesCapacityWarning(hosted.domain, hosted.count(), hosted.most)
    const slug = new URL(made.address).hostname.slice(0, -(hosted.domain.length + 1))
    return Response.json({ ...made, slug, domain: hosted.domain }, { headers: hdrs })
  }

  return { places, internalPlaces }
}
