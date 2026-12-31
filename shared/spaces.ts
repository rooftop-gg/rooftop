/**
 * The spaces of an account, kept on the hub (home.db) so every device shows the same list: « Tes espaces », and
 * « Récents », the public spaces where one talked. The one where one last talked in voice comes first; looking at a
 * space changes nothing.
 */
export interface SpaceEntry {
  /** The name in its address: `slug.rooftop.gg`. Renaming a space keeps it. */
  slug: string
  /** What it is called now. */
  name: string
  /** Yours (created, or came in by a friend's link), or a public one where you talked. */
  kind: 'mine' | 'recent'
  /** When you last talked in its voice (0: never). */
  talked: number
  /** When it came on your list. */
  added: number
  /** Public (in the directory) or private (by its link only). */
  access: 'public' | 'private'
  /** You lead it (Propriétaire). */
  owner?: true
  /** Optional custom server icon file id (served at `<spaceBase>/files/<icon>`). */
  icon?: string
  /** Optional custom server banner file id (served at `<spaceBase>/files/<banner>`). */
  banner?: string
  /** Unread message count while away from this space (omitted when 0). */
  unread?: number
  /** Unread mention/reply count while away from this space (omitted when 0). */
  mentions?: number
}

/** Récents keeps five, and each one leaves by itself after thirty days without talking there. */
export const RECENT_MAX = 5
export const RECENT_DAYS = 30
const DAY = 24 * 3600 * 1000

/** The order of the list: talked last first, then added last; Récents within thirty days, five at most. */
export function orderSpaces(list: readonly SpaceEntry[], now = Date.now()): { mine: SpaceEntry[]; recent: SpaceEntry[] } {
  const latest = (a: SpaceEntry, b: SpaceEntry): number => (b.talked - a.talked) || (b.added - a.added) || a.name.localeCompare(b.name)
  const mine = list.filter((one) => one.kind === 'mine').sort(latest)
  const recent = list.filter((one) => one.kind === 'recent' && now - one.talked <= RECENT_DAYS * DAY).sort(latest).slice(0, RECENT_MAX)
  return { mine, recent }
}

/**
 * Apply a locally saved custom space rail order to the currently available space slugs.
 * Preserves the saved order for existing spaces, appends newly joined spaces at the end,
 * and prunes removed or duplicate slugs automatically.
 */
export function applyCustomSpaceOrder(slugs: readonly string[], savedOrder: readonly string[]): string[] {
  const present = new Set<string>()
  const uniqueSlugs: string[] = []
  for (const s of slugs) {
    if (!s || present.has(s)) continue
    present.add(s)
    uniqueSlugs.push(s)
  }
  const out: string[] = []
  const placed = new Set<string>()
  for (const s of savedOrder) {
    if (present.has(s) && !placed.has(s)) {
      placed.add(s)
      out.push(s)
    }
  }
  for (const s of uniqueSlugs) {
    if (!placed.has(s)) {
      placed.add(s)
      out.push(s)
    }
  }
  return out
}

/** Strict 1- or 2-label DNS slug for first-party hosted spaces (e.g. `guild` or regional `guild.ap`), matching `server/host/place-hosts.ts`. */
const SPACE_SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,29}[a-z0-9])?)?$/

/** True when `raw` is a valid first-party Rooftop space slug (single-label or regional `guild.<region>`). */
export function isValidSpaceSlug(raw: string): boolean {
  const clean = raw.trim().toLowerCase()
  return clean.length > 0 && SPACE_SLUG_RE.test(clean)
}

/** A space's address, from the front desk's (`https://new.rooftop.gg` → `https://guild.rooftop.gg`). */
export const spaceBase = (front: string, slug: string): string => {
  try {
    const url = new URL(front)
    const domain = url.hostname.replace(/^new\./, '')
    return `${url.protocol}//${slug}.${domain}${url.port ? `:${url.port}` : ''}`
  } catch { return '' }
}

/** The name in a space's address, from its address and the front desk's: '' when it is not a space of this hub. */
export const spaceSlug = (front: string, base: string): string => {
  try {
    const domain = new URL(front).hostname.replace(/^new\./, '')
    const host = new URL(base).hostname
    return host.endsWith(`.${domain}`) && host !== `new.${domain}` ? host.slice(0, -(domain.length + 1)) : ''
  } catch { return '' }
}

/** The hub (the place everyone shares) or one of its spaces: the app opens those itself; any other server stays outside. */
export function ofThisHub(front: string, shared: string, base: string): boolean {
  try {
    if (shared && new URL(base).host === new URL(shared).host) return true
  } catch { return false }
  return !!spaceSlug(front, base)
}

/** Inputs deciding whether a signed-in user should see the first-launch Join-or-Create server choice. */
export interface FirstLaunchChoiceInput {
  isMobileShell: boolean
  isE2e: boolean
  fromDeepLink: boolean
  onboardedAtServer: boolean
  alreadySeenLocally: boolean
  justSignedUp: boolean
  hasNonHubSpace: boolean
  hasFriends: boolean
}

/**
 * Non-blocking onboarding: the full-screen first-launch popup modal was retired after telemetry
 * showed ~65% immediate dismissal; brand-new Web and Desktop accounts now land directly on Home
 * where 1-click voice invite and Join-or-create-server sit inline without interrupting them.
 */
export function shouldShowFirstLaunchChoice(_input: FirstLaunchChoiceInput): boolean {
  return false
}

/** True when the account belongs to at least one space other than the shared hub. */
export function hasNonHubSpace(spaces: readonly Pick<SpaceEntry, 'slug'>[], hubSlug = ''): boolean {
  const normHub = hubSlug.trim().toLowerCase()
  return spaces.some((s) => {
    const slug = s.slug.trim().toLowerCase()
    return slug.length > 0 && slug !== 'hub' && (normHub === '' || slug !== normHub)
  })
}

export interface ParsedSelfHostUrl {
  base: string
  invite?: string
}

const isLocalHost = (host: string): boolean => {
  const h = host.toLowerCase()
  return h === 'localhost' || h === '127.0.0.1' || h === '[::1]' || h === '::1' || h.endsWith('.localhost')
}

/**
 * Normalize and validate a user-entered self-hosted Rooftop server address.
 * Requires HTTPS for remote hosts (HTTP is allowed only for loopback) and rejects credentials.
 */
export function parseSelfHostUrl(raw: string): ParsedSelfHostUrl | null {
  const trimmed = raw.trim()
  if (!trimmed || /\s/.test(trimmed)) return null
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
  try {
    const url = new URL(withScheme)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
    if (url.username || url.password || !url.hostname) return null
    if (url.protocol === 'http:' && !isLocalHost(url.hostname)) return null
    const hash = url.hash.startsWith('#') ? url.hash.slice(1) : ''
    let invite = ''
    if (hash) {
      if (hash.includes('=')) invite = new URLSearchParams(hash).get('i')?.trim() ?? ''
      else if (/^[a-zA-Z0-9_-]{4,128}$/.test(hash)) invite = hash
    }
    return { base: url.origin, ...(invite ? { invite } : {}) }
  } catch {
    return null
  }
}

/**
 * Default private server name for the 1-click first-session voice room launcher.
 * Bounded to `maxLen` characters so `POST /api/places` always accepts it cleanly.
 */
export function quickVoiceRoomName(displayName: string, isFr: boolean, maxLen = 32): string {
  const clean = displayName.replace(/[\x00-\x1f\x7f]+/g, ' ').replace(/\s+/g, ' ').trim()
  if (!clean) return isFr ? 'Mon salon' : 'My room'
  const candidate = isFr ? `Salon de ${clean}` : `${clean}'s room`
  const chars = [...candidate]
  if (chars.length <= maxLen) return candidate
  return chars.slice(0, maxLen).join('').trim() || (isFr ? 'Mon salon' : 'My room')
}

/** How many public servers are shown before « Tout voir ». */
export const DIRECTORY_FEW = 3

/** What « Découvrir » shows: without a search, those one is not in yet, a few of them; with one, every match. */
export function directoryShown<T extends { slug: string }>(places: readonly T[], mine: ReadonlySet<string>, searching: boolean, all: boolean): { rows: T[]; more: boolean } {
  const left = searching ? [...places] : places.filter((p) => !mine.has(p.slug))
  const rows = searching || all ? left : left.slice(0, DIRECTORY_FEW)
  return { rows, more: rows.length < left.length }
}

/** Sort & filter modes for the full-page `/list` server directory (`Découvrir`). */
export type DiscoverSort = 'active' | 'voice' | 'popular'

export interface DiscoverPlace {
  slug: string
  name: string
  about?: string
  online: number
  voice?: number
  members: number
  tags?: readonly string[]
}

export interface DiscoverResult<T extends DiscoverPlace> {
  rows: T[]
  tags: string[]
  totalServers: number
  totalOnline: number
  totalVoice: number
}

/**
 * Pure filter, tag-extraction, summary, and sort for the full Discover (`/list`) view.
 * - `active`: preserves live activity priority (voice desc -> online desc -> members desc -> name).
 * - `voice`: only servers with active voice participants right now (`voice > 0`).
 * - `popular`: largest communities first (`members` desc -> `online` desc -> `voice` desc -> name).
 */
export function discoverFilterAndSort<T extends DiscoverPlace>(
  places: readonly T[],
  opts: { query?: string; sort?: DiscoverSort; tag?: string | null } = {},
): DiscoverResult<T> {
  const q = (opts.query ?? '').trim().toLowerCase()
  const sort: DiscoverSort = opts.sort ?? 'active'
  const activeTag = (opts.tag ?? '').trim().toLowerCase()

  const tagCounts = new Map<string, { label: string; count: number }>()
  let totalOnline = 0
  let totalVoice = 0
  for (const p of places) {
    totalOnline += Math.max(0, p.online || 0)
    totalVoice += Math.max(0, p.voice || 0)
    for (const raw of p.tags ?? []) {
      const clean = raw.trim()
      if (!clean) continue
      const key = clean.toLowerCase()
      const prev = tagCounts.get(key)
      if (prev) prev.count += 1
      else tagCounts.set(key, { label: clean, count: 1 })
    }
  }
  const tags = [...tagCounts.values()]
    .sort((a, b) => (b.count - a.count) || a.label.localeCompare(b.label))
    .slice(0, 12)
    .map((t) => t.label)

  const filtered = places.filter((p) => {
    if (sort === 'voice' && (p.voice ?? 0) <= 0) return false
    if (activeTag && !(p.tags ?? []).some((t) => t.trim().toLowerCase() === activeTag)) return false
    if (!q) return true
    if (p.name.toLowerCase().includes(q) || p.slug.toLowerCase().includes(q)) return true
    if (p.about && p.about.toLowerCase().includes(q)) return true
    if ((p.tags ?? []).some((t) => t.toLowerCase().includes(q))) return true
    return false
  })

  const rows = [...filtered].sort((a, b) => {
    const va = a.voice ?? 0
    const vb = b.voice ?? 0
    if (sort === 'popular') {
      return (b.members - a.members) || (b.online - a.online) || (vb - va) || a.name.localeCompare(b.name)
    }
    if (sort === 'voice') {
      return (vb - va) || (b.online - a.online) || (b.members - a.members) || a.name.localeCompare(b.name)
    }
    return (vb - va) || (b.online - a.online) || (b.members - a.members) || a.name.localeCompare(b.name)
  })

  return {
    rows,
    tags,
    totalServers: places.length,
    totalOnline,
    totalVoice,
  }
}
