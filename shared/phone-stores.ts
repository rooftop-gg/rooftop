/** What each phone store says publicly of the app, and the version in it: read by the server and by the site's worker. */
export const PLAY_STORE_PAGE = 'https://play.google.com/store/apps/details?id=gg.rooftop.Rooftop&hl=en&gl=US'
export const PLAY_STORE_HEADERS: Record<string, string> = {
  'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'Accept-Language': 'en-US,en;q=0.9',
}

export function parsePlayStoreVersionHtml(html: string): number | null {
  if (!html) return null
  const field141 = html.match(/"141":\[\[\["(\d{1,6})(?:\.\d+)*"\]\]/)
  if (field141) return Number(field141[1])
  const tuple = html.match(/\[\[\["(\d{3,6})(?:\.\d+)*"\]\],\s*\[\[\[\d{2}\]\]/)
  if (tuple) return Number(tuple[1])
  return null
}

export const APP_STORE_LOOKUP = 'https://itunes.apple.com/lookup?id=6841462388&country=fr'

export interface AppStoreLookupInfo {
  version: number
  releasedAt: string | null
}

export function parseAppStoreLookupInfo(json: string): AppStoreLookupInfo | null {
  try {
    const said = JSON.parse(json) as { results?: Array<{ version?: unknown; currentVersionReleaseDate?: unknown }> }
    const first = said.results?.[0]
    const version = /^(\d{1,6})(?:\.0\.0)?$/.exec(String(first?.version ?? ''))?.[1]
    if (!version) return null
    const rawDate = typeof first?.currentVersionReleaseDate === 'string' ? first.currentVersionReleaseDate.trim() : ''
    const releasedAt = rawDate && Number.isFinite(Date.parse(rawDate)) ? new Date(Date.parse(rawDate)).toISOString() : null
    return { version: Number(version), releasedAt }
  } catch { return null }
}

export function parseAppStoreLookup(json: string): number | null {
  return parseAppStoreLookupInfo(json)?.version ?? null
}
