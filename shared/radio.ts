/**
 * Background Radio / Ambiance streams (Icecast / direct HTTPS MP3, AAC, Ogg, FLAC, HLS).
 * Runs natively in-app and in browser `<audio>` so music keeps playing cleanly in the background
 * across Home, Messages, other rooms, or while minimized/gaming — 100% independent of YouTube ToS.
 */

export const RADIO_TITLE_MAX = 120
export const RADIO_GENRE_MAX = 32
export const RADIO_URL_MAX = 512
export const CUSTOM_RADIOS_MAX = 24
export const CUSTOM_RADIO_NAME_MAX = 48

export interface CustomRadio {
  id: string
  name: string
  /** Validated public HTTPS radio stream OR YouTube video/playlist OR Twitch link. */
  url: string
  /** When true, shown in the Radio launcher of every server the user visits; otherwise scoped to `serverKey`. */
  allServers: boolean
  /** Normalized server key when `allServers` is false. */
  serverKey?: string
  createdAt?: number
}

export function cleanCustomRadioName(raw: unknown, fallbackUrl?: string): string {
  if (typeof raw === 'string') {
    const cleaned = raw.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, CUSTOM_RADIO_NAME_MAX)
    if (cleaned) return cleaned
  }
  return fallbackUrl ? cleanRadioTitle(undefined, fallbackUrl).slice(0, CUSTOM_RADIO_NAME_MAX) : ''
}

export function visibleCustomRadios(list: readonly CustomRadio[], currentServerKey: string): CustomRadio[] {
  const cur = currentServerKey.trim().toLowerCase().replace(/\/+$/, '')
  return list.filter((r) => r.allServers || !cur || (r.serverKey ?? '').trim().toLowerCase().replace(/\/+$/, '') === cur)
}

export interface RadioState {
  /** Validated public HTTPS stream URL (Icecast / MP3 / AAC / Ogg / FLAC / HLS). */
  url: string
  /** Preset ID when started from a curated station. */
  presetId?: string
  /** Human-readable station title. */
  title: string
  /** Short vibe/genre tag (e.g. 'Lo-Fi', 'Synthwave', 'Jazz'). */
  genre?: string
  /** Display name of whoever started or last switched the station. */
  by: string
  /** When true, only room owner / room mods / server admins can switch or stop the room radio. */
  hostOnly?: boolean
  /** Server wall-clock timestamp (ms) when this station started. */
  startedAt: number
}

export type RadioClientOp =
  | { op: 'start'; url: string; presetId?: string; title?: string; genre?: string }
  | { op: 'stop' }
  | { op: 'policy'; hostOnly: boolean }

export interface RadioPreset {
  id: string
  url: string
  labelFr: string
  labelEn: string
  genreFr: string
  genreEn: string
  title: string
}

/** Curated 24/7 ad-free / listener-supported / public HTTPS MP3 streams (empirically verified HTTP 200 + CORS + audio/mpeg). */
export const RADIO_PRESETS: readonly RadioPreset[] = [
  {
    id: 'rooftop',
    url: 'https://srv1308206.hstgr.cloud/rooftop.mp3',
    labelFr: 'Rooftop Live',
    labelEn: 'Rooftop Live',
    genreFr: 'Lo-Fi · Chill',
    genreEn: 'Lo-Fi · Chill',
    title: 'Rooftop Live · 24/7',
  },
  {
    id: 'lofi',
    url: 'https://play.streamafrica.net/lofiradio',
    labelFr: 'Lofi Beats',
    labelEn: 'Lofi Beats',
    genreFr: 'Lo-Fi · Study',
    genreEn: 'Lo-Fi · Study',
    title: 'Lofi Beats · 24/7',
  },
  {
    id: 'chillsynth',
    url: 'https://stream.nightride.fm/chillsynth.mp3',
    labelFr: 'Chillsynth',
    labelEn: 'Chillsynth',
    genreFr: 'Chill · Focus',
    genreEn: 'Chill · Focus',
    title: 'Nightride · Chillsynth',
  },
  {
    id: 'nightride',
    url: 'https://stream.nightride.fm/nightride.mp3',
    labelFr: 'Nightride FM',
    labelEn: 'Nightride FM',
    genreFr: 'Synthwave',
    genreEn: 'Synthwave',
    title: 'Nightride FM · Synthwave',
  },
  {
    id: 'plaza',
    url: 'https://radio.plaza.one/mp3',
    labelFr: 'Nightwave Plaza',
    labelEn: 'Nightwave Plaza',
    genreFr: 'Vaporwave',
    genreEn: 'Vaporwave',
    title: 'Nightwave Plaza · Vaporwave',
  },
  {
    id: 'fip',
    url: 'https://icecast.radiofrance.fr/fip-midfi.mp3',
    labelFr: 'FIP',
    labelEn: 'FIP Radio',
    genreFr: 'Éclectique · 0 pub',
    genreEn: 'Eclectic · Ad-free',
    title: 'FIP · Radio France',
  },
  {
    id: 'fip-jazz',
    url: 'https://icecast.radiofrance.fr/fipjazz-midfi.mp3',
    labelFr: 'FIP Jazz',
    labelEn: 'FIP Jazz',
    genreFr: 'Jazz Café',
    genreEn: 'Jazz Cafe',
    title: 'FIP Jazz · Café',
  },
  {
    id: 'fip-electro',
    url: 'https://icecast.radiofrance.fr/fipelectro-midfi.mp3',
    labelFr: 'FIP Electro',
    labelEn: 'FIP Electro',
    genreFr: 'Electro · Deep',
    genreEn: 'Electro · Deep',
    title: 'FIP Electro · Deep',
  },
  {
    id: 'france-musique',
    url: 'https://icecast.radiofrance.fr/francemusique-midfi.mp3',
    labelFr: 'France Musique',
    labelEn: 'France Musique',
    genreFr: 'Classique',
    genreEn: 'Classical',
    title: 'France Musique · Classique',
  },
  {
    id: 'radioparadise',
    url: 'https://stream.radioparadise.com/mellow-192',
    labelFr: 'Radio Paradise',
    labelEn: 'Radio Paradise',
    genreFr: 'Mellow Mix',
    genreEn: 'Mellow Mix',
    title: 'Radio Paradise · Mellow',
  },
]

const YOUTUBE_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtu.be',
  'www.youtu.be',
  'youtube-nocookie.com',
  'www.youtube-nocookie.com',
])

const PRIVATE_HOST_SUFFIXES = ['.localhost', '.local', '.internal', '.lan', '.home.arpa', '.localdomain']

function isPrivateOrDisallowedHost(hostRaw: string): boolean {
  const host = hostRaw.toLowerCase().replace(/\.+$/, '')
  if (!host || !host.includes('.')) return true
  if (host.startsWith('[') || host.includes(':')) return true // Reject IPv6 literals
  if (YOUTUBE_HOSTS.has(host)) return true
  if (host === 'localhost' || PRIVATE_HOST_SUFFIXES.some((s) => host.endsWith(s))) return true
  // Reject bare numeric IPv4 literals (private/loopback/link-local/SSRF obfuscation)
  const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/)
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])]
    if (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      a >= 224
    ) {
      return true
    }
  }
  return false
}

/**
 * Strictly validates a public HTTPS audio/radio stream URL.
 * Rejects cleartext HTTP, credentials, localhost/LAN/private IPs, YouTube URLs, and malformed URLs.
 */
export function parseRadioStreamUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const s = raw.trim()
  if (!s || s.length > RADIO_URL_MAX || /[\s\x00-\x1f\x7f]/.test(s)) return null
  let url: URL
  try {
    url = new URL(s)
  } catch {
    return null
  }
  if (url.protocol !== 'https:') return null
  if (url.username || url.password) return null
  if (isPrivateOrDisallowedHost(url.hostname)) return null
  return url.toString()
}

export function findRadioPreset(urlOrId: string): RadioPreset | undefined {
  const trimmed = urlOrId.trim()
  return RADIO_PRESETS.find((p) => p.id === trimmed || p.url === trimmed)
}

export function cleanRadioTitle(raw: unknown, url: string, presetId?: string): string {
  if (typeof raw === 'string') {
    const cleaned = raw.replace(/\s+/g, ' ').trim().slice(0, RADIO_TITLE_MAX)
    if (cleaned) return cleaned
  }
  const preset = (presetId ? findRadioPreset(presetId) : undefined) ?? findRadioPreset(url)
  if (preset) return preset.title
  try {
    const u = new URL(url)
    const seg = decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() ?? '')
      .replace(/\.(mp3|aac|ogg|opus|flac|m3u8|pls)$/i, '')
      .replace(/[-_]+/g, ' ')
      .trim()
    if (seg.length >= 2) return `${u.hostname.replace(/^www\./, '')} · ${seg}`.slice(0, RADIO_TITLE_MAX)
    return u.hostname.replace(/^www\./, '').slice(0, RADIO_TITLE_MAX)
  } catch {
    return 'Radio'
  }
}

export function cleanRadioGenre(raw: unknown, presetId?: string, url?: string): string | undefined {
  if (typeof raw === 'string') {
    const cleaned = raw.replace(/\s+/g, ' ').trim().slice(0, RADIO_GENRE_MAX)
    if (cleaned) return cleaned
  }
  const preset = (presetId ? findRadioPreset(presetId) : undefined) ?? (url ? findRadioPreset(url) : undefined)
  return preset?.genreFr
}
