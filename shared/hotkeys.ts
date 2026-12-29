/**
 * The keys that switch the mic and the headset, read the same way by the window and by the system hook.
 *
 * A shortcut is one key (KeyboardEvent.code, or `Mouse4` / `Mouse5`) with the modifiers held with it, written
 * `Ctrl+Shift+KeyM`. Push to talk stays a single key: it is held, and a modifier held with it would leak into
 * the game. A switch is tapped, so a chord costs nothing and keeps a letter bound system-wide from firing on
 * every word typed elsewhere (global voice mute hotkeys use chords for the same reason).
 */

export const TOGGLE_ACTIONS = ['mute', 'deafen'] as const
export type ToggleAction = (typeof TOGGLE_ACTIONS)[number]

/** As kept: what is matched and what is shown. */
export interface Hotkey { code: string; label: string }
export type ToggleKeys = Partial<Record<ToggleAction, Hotkey>>

/** In the order they are written, so one chord has one spelling. */
export const MODS = ['Ctrl', 'Shift', 'Alt', 'Meta'] as const
export type Mod = (typeof MODS)[number]

export interface Held { ctrl: boolean; shift: boolean; alt: boolean; meta: boolean }

/** The modifier a key is, if it is one: `ShiftRight` → `Shift`. */
export function modOf(code: string | undefined | null): Mod | null {
  if (!code) return null
  const side = code.match(/^(Control|Shift|Alt|Meta)(Left|Right)$/)?.[1]
  if (!side) return null
  return side === 'Control' ? 'Ctrl' : (side as Mod)
}

/** The chord pressed: the key, and every modifier held other than the key itself. */
export function chordOf(code: string | undefined | null, held: Held): string {
  if (!code) return ''
  const self = modOf(code)
  const on: Record<Mod, boolean> = { Ctrl: held.ctrl, Shift: held.shift, Alt: held.alt, Meta: held.meta }
  return [...MODS.filter((mod) => on[mod] && mod !== self), code].join('+')
}

/** The key under a chord, and its modifiers. */
export function split(chord: string | undefined | null): { code: string; mods: Mod[] } {
  if (!chord) return { code: '', mods: [] }
  const parts = chord.split('+')
  const code = parts.pop() ?? ''
  return { code, mods: parts.filter((part): part is Mod => (MODS as readonly string[]).includes(part)) }
}

/** A chord typed into text would write a letter: those are left to the field that has the focus. */
export function writes(chord: string): boolean {
  const { code, mods } = split(chord)
  if (mods.some((mod) => mod !== 'Shift')) return false
  return /^(Key[A-Z]|Digit\d|Space|Minus|Equal|Bracket(Left|Right)|Backslash|Semicolon|Quote|Comma|Period|Slash|Backquote|IntlBackslash|Enter|Backspace)$/.test(code)
}

/** Which switch a chord belongs to, if any. */
export function actionFor(keys: ToggleKeys, chord: string): ToggleAction | null {
  if (!chord) return null
  return TOGGLE_ACTIONS.find((action) => keys[action]?.code === chord) ?? null
}

/**
 * The keys after `action` takes `key`: the newest choice wins, so a chord is never on two switches.
 * The push-to-talk key is never taken from it: it returns `null` then, and the caller says so.
 */
export function rebind(keys: ToggleKeys, action: ToggleAction, key: Hotkey | null, pttCode?: string | null): ToggleKeys | null {
  if (key && pttCode && key.code === pttCode) return null
  const next: ToggleKeys = {}
  for (const other of TOGGLE_ACTIONS) {
    const kept = other === action ? key : keys[other]
    if (kept && !(other !== action && key && kept.code === key.code)) next[other] = kept
  }
  return next
}

/** The label of a chord, from the key's own label: `Ctrl + Shift + M`, in French `Ctrl + Maj + M`. */
export function labelChord(mods: Mod[], key: string, lang: 'fr' | 'en', mac = false): string {
  const names: Record<Mod, string> = { Ctrl: 'Ctrl', Shift: lang === 'fr' ? 'Maj' : 'Shift', Alt: mac ? 'Option' : 'Alt', Meta: mac ? 'Cmd' : 'Win' }
  return [...mods.map((mod) => names[mod]), key].join(' + ')
}
