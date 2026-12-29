/**
 * The soundbox: short sounds played to everyone in a call, or sent in a conversation, like classic chat soundboards
 * soundboard. Everyone starts with Rooftop's own; each person adds their own, kept on the front desk.
 */
export const STARTERS = [
  { id: 'airhorn', emoji: '📯', fr: 'Klaxon', en: 'Air horn', group: 'rooftop' },
  { id: 'rimshot', emoji: '🥁', fr: 'Ba dum tss', en: 'Ba dum tss', group: 'rooftop' },
  { id: 'applause', emoji: '👏', fr: 'Bravo', en: 'Applause', group: 'rooftop' },
  { id: 'laugh', emoji: '😂', fr: 'Rires', en: 'Laughs', group: 'rooftop' },
  { id: 'trombone', emoji: '🎺', fr: 'Raté', en: 'Sad trombone', group: 'rooftop' },
  { id: 'boo', emoji: '👎', fr: 'Hou', en: 'Boo', group: 'rooftop' },
  { id: 'crickets', emoji: '🦗', fr: 'Grillons', en: 'Crickets', group: 'rooftop' },
  { id: 'levelup', emoji: '⬆️', fr: 'Level up', en: 'Level up', group: 'rooftop' },
] as const
export type Starter = (typeof STARTERS)[number]['id']
export const isStarter = (id: unknown): id is Starter => STARTERS.some((one) => one.id === id)

/** One's own sounds: up to 24 custom sounds per server. */
export const SOUNDS_MAX = 24
export const SOUND_SECONDS = 5
/** Five seconds of one channel at 48 kHz in 16 bits, and its header: what the app sends. */
export const SOUND_BYTES = 520_000
export const SOUND_NAME_MAX = 24

/** A sound of one's own: its file on the front desk, its name and an emoji. */
export interface OwnSound { file: string; name: string; emoji?: string }
/** What plays: one of Rooftop's, or one of someone's own (its file, the name it had when sent). */
export type Played = { box: Starter } | { file: string; name: string }
/** Minimum interval between Soundbox triggers from one person in one call (ms). */
export const ROOM_SOUND_EVERY = 500
/** Maximum number of starred Soundbox favorites kept per user. */
export const SOUNDBOX_FAVS_MAX = 24
/** Anti-spam cooldown between automatic voice entrance sounds across room hops (ms). */
export const ENTRANCE_SOUND_COOLDOWN_MS = 10_000
/** Web localStorage keys for Soundbox favorites and personal voice entrance sound. */
export const SOUNDBOX_FAVS_STORAGE_KEY = 'rooftop.soundbox.favs'
export const ENTRANCE_SOUND_STORAGE_KEY = 'rooftop.soundbox.entrance'

const HEX32_RE = /^[a-f0-9]{32}$/i

/** Normalize a raw stored sound key (accepts `"box:<id>"`, bare starter `"<id>"`, or `"file:<hex32>"`). */
export function normalizeSoundKey(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  if (trimmed.startsWith('box:')) {
    const id = trimmed.slice(4)
    return isStarter(id) ? `box:${id}` : null
  }
  if (trimmed.startsWith('file:')) {
    const file = trimmed.slice(5)
    return HEX32_RE.test(file) ? `file:${file.toLowerCase()}` : null
  }
  return isStarter(trimmed) ? `box:${trimmed}` : null
}

/** Resolve a canonical sound key to a `Played` payload against the user's current custom sounds. */
export function resolveSoundKey(key: string | null | undefined, customSounds: readonly OwnSound[]): Played | null {
  const norm = normalizeSoundKey(key)
  if (!norm) return null
  if (norm.startsWith('box:')) {
    const id = norm.slice(4)
    return isStarter(id) ? { box: id } : null
  }
  const file = norm.slice(5)
  const found = customSounds.find((one) => one.file.toLowerCase() === file)
  return found ? { file: found.file, name: found.name } : null
}

/** Deduplicate, validate, and cap a list of Soundbox favorite keys. */
export function normalizeSoundboxFavorites(raw: readonly unknown[], max = SOUNDBOX_FAVS_MAX): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of raw) {
    const norm = normalizeSoundKey(item)
    if (!norm || seen.has(norm)) continue
    seen.add(norm)
    out.push(norm)
    if (out.length >= max) break
  }
  return out
}

/** Toggle a sound key in the favorites list (deduplicated and capped to `SOUNDBOX_FAVS_MAX`). */
export function toggleSoundboxFavorite(list: readonly string[], key: string, max = SOUNDBOX_FAVS_MAX): string[] {
  const norm = normalizeSoundKey(key)
  const clean = normalizeSoundboxFavorites(list, max)
  if (!norm) return clean
  const idx = clean.indexOf(norm)
  if (idx >= 0) {
    clean.splice(idx, 1)
    return clean
  }
  clean.push(norm)
  if (clean.length > max) clean.splice(0, clean.length - max)
  return clean
}

export interface EntranceSoundCheck {
  entranceKey: string | null | undefined
  isAfk: boolean
  mutedOnJoin: boolean
  serverMuted: boolean
  paused: boolean
  canTalk: boolean
  lastPlayedAt: number | null
  now: number
  cooldownMs?: number
}

/** Whether the user's personal entrance sound should auto-play on joining a voice channel. */
export function canPlayEntranceSound(opts: EntranceSoundCheck): boolean {
  if (!normalizeSoundKey(opts.entranceKey)) return false
  if (opts.isAfk || opts.mutedOnJoin || opts.serverMuted || opts.paused || !opts.canTalk) return false
  const cooldown = opts.cooldownMs ?? ENTRANCE_SOUND_COOLDOWN_MS
  if (opts.lastPlayedAt !== null && opts.now - opts.lastPlayedAt < cooldown) return false
  return true
}

/** The seconds a WAV file lasts, read from its header; null for anything else. */
export function wavSeconds(bytes: Uint8Array): number | null {
  if (bytes.length < 44) return null
  const text = (at: number): string => String.fromCharCode(...bytes.subarray(at, at + 4))
  if (text(0) !== 'RIFF' || text(8) !== 'WAVE') return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let rate = 0
  for (let at = 12; at + 8 <= bytes.length;) {
    const id = text(at)
    const size = view.getUint32(at + 4, true)
    if (id === 'fmt ' && at + 16 <= bytes.length) rate = view.getUint32(at + 16, true)
    if (id === 'data') return rate > 0 ? Math.min(size, bytes.length - at - 8) / rate : null
    at += 8 + size + (size % 2)
  }
  return null
}
