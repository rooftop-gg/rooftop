/**
 * Tagging someone in a room's text: « @Name », « @here » / « @ici », « @everyone » / « @tous ».
 * A name is a member's as the server keeps it, spaces and all, so a text is read against the names of the place
 * (plus broadcast tokens), the longest first, and a name counts only where it ends (« @Ayk » is not inside « @AykAuPaicCitron »).
 */

const fold = (text: string): string => text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
const WORD = /[\p{L}\p{N}_]/u

export type BroadTagKind = 'here' | 'everyone'

export const HERE_TOKENS = ['here', 'ici'] as const
export const EVERYONE_TOKENS = ['everyone', 'tous'] as const
const BROAD_TOKENS: readonly string[] = [...EVERYONE_TOKENS, ...HERE_TOKENS]

export function broadTagKind(word: string): BroadTagKind | null {
  const f = fold(word.trim())
  if (f === 'here' || f === 'ici') return 'here'
  if (f === 'everyone' || f === 'tous') return 'everyone'
  return null
}

export interface Tag {
  /** Where « @ » is, and the first character after the name. */
  start: number
  end: number
  /** The name as the member has it (or broad token such as `here` / `everyone`). */
  name: string
  /** Set on broadcast tokens (`@here` / `@ici` or `@everyone` / `@tous`); omitted for normal member tags. */
  kind?: BroadTagKind
}

export interface PingOptions {
  /** Extra local names that also belong to this member (e.g. active RP alt / profile display name). */
  aliases?: readonly string[]
  /** Whether `@here` / `@ici` should ping this member (defaults to true for live connected clients). */
  allowHere?: boolean
  /** Whether `@everyone` / `@tous` should ping this member (defaults to true). */
  allowEveryone?: boolean
}

/** Every « @Name », « @here » / « @ici », or « @everyone » / « @tous » of a text. */
export function tagsIn(text: string, names: readonly string[]): Tag[] {
  if (!text.includes('@')) return []
  // Folded the same length as written, or the places found would not be the text's: else only the case is ignored.
  const even = fold(text).length === text.length
  const f = (s: string): string => (even && fold(s).length === s.length ? fold(s) : s.toLowerCase())
  const userSet = new Set<string>()
  for (const one of names) {
    const clean = one.trim()
    if (clean) userSet.add(clean)
  }
  const known = [...new Set([...userSet, ...BROAD_TOKENS])].sort((a, b) => b.length - a.length)
  const folded = f(text)
  const out: Tag[] = []
  for (let at = folded.indexOf('@'); at !== -1; at = folded.indexOf('@', at + 1)) {
    if (at > 0 && WORD.test(folded[at - 1]!)) continue
    const name = known.find((one) => folded.startsWith(f(one), at + 1) && !WORD.test(folded[at + 1 + f(one).length] ?? ''))
    if (!name) continue
    const broad = broadTagKind(name)
    out.push(broad ? { start: at, end: at + 1 + f(name).length, name, kind: broad } : { start: at, end: at + 1 + f(name).length, name })
    at += f(name).length
  }
  return out
}

/** Whether a text tags this member (by canonical name, active alt alias, `@here`, or `@everyone`). */
export function tags(text: string, name: string | undefined, names: readonly string[], opts?: PingOptions): boolean {
  if (!text.includes('@')) return false
  const extraNames = opts?.aliases?.length ? [...names, ...opts.aliases] : names
  return tagsMember(tagsIn(text, extraNames), name, opts)
}

/** The same, of tags already found with everyone's names, aliases included: a text is read once for many members. */
export function tagsMember(found: readonly Tag[], name: string | undefined, opts?: PingOptions): boolean {
  if (!found.length) return false
  const myNeedles = new Set<string>()
  if (name?.trim()) myNeedles.add(fold(name.trim()))
  if (opts?.aliases) {
    for (const a of opts.aliases) {
      if (a.trim()) myNeedles.add(fold(a.trim()))
    }
  }
  const allowHere = opts?.allowHere ?? true
  const allowEveryone = opts?.allowEveryone ?? true
  return found.some((tag) => {
    if (tag.kind === 'here') return allowHere
    if (tag.kind === 'everyone') return allowEveryone
    return myNeedles.has(fold(tag.name))
  })
}

/**
 * Whether a line tells this member, as an @mention does: it tags their name/alias, `@here`/`@everyone`,
 * or it answers one of their messages and its author left « @ prévenir » on (like a reply ping).
 * The caller leaves out the member's own lines.
 */
export const pings = (
  said: { text: string; reply?: { author: string }; quiet?: true },
  member: string | undefined,
  name: string | undefined,
  names: readonly string[],
  opts?: PingOptions,
): boolean =>
  (!!member && said.reply?.author === member && !said.quiet) || tags(said.text, name, names, opts)

/** The « @word » being typed just before the caret, at the start of the text or after a space: what to suggest names for.
 *  When `names` are provided, also keeps multi-word names open across single spaces (e.g. « @Jean P » for « Jean Pierre »)
 *  while still closing immediately once no known member matches (e.g. « @Ayk salut »). */
export function typing(value: string, caret: number, names?: readonly string[]): { start: number; word: string } | null {
  const before = value.slice(0, caret)
  const found = /(?:^|\s)@([^\s@]{0,32})$/u.exec(before)
  if (found) return { start: caret - found[1]!.length - 1, word: found[1]! }
  if (!names?.length) return null
  const spaced = /(?:^|\s)@([^\s@\r\n][^@\r\n]{0,31})$/u.exec(before)
  if (!spaced) return null
  const word = spaced[1]!
  if (/  |\t/.test(word)) return null
  const q = fold(word)
  if (!names.some((name) => fold(name).includes(q))) return null
  return { start: caret - word.length - 1, word }
}

/** The people to suggest for a word: names that start with it first, then those that hold it; the connected before the rest. */
export function suggest<T extends { name: string; online?: boolean }>(word: string, people: readonly T[], most = 8): T[] {
  const w = fold(word)
  const rank = (one: T): number => {
    const name = fold(one.name)
    const where = name.startsWith(w) ? 0 : name.includes(w) ? 1 : 2
    return where * 2 + (one.online ? 0 : 1)
  }
  return people
    .filter((one) => rank(one) < 4)
    .sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name))
    .slice(0, most)
}

/** The text once a name is chosen: « @word » replaced by « @Name », a space after it, and where the caret goes. */
export function choose(value: string, at: { start: number; word: string }, name: string): { value: string; caret: number } {
  const head = `${value.slice(0, at.start)}@${name} `
  const tail = value.slice(at.start + 1 + at.word.length).replace(/^ /, '')
  return { value: head + tail, caret: head.length }
}

/** While typing in a room: the « @word » before the caret, read against the people's names so « @Jean P » stays open
 *  for « Jean Pierre », and who to suggest for it, in the people's own order (the room's first, then one's friends). */
export function suggestTyping<T extends { name: string; online?: boolean }>(value: string, caret: number, people: readonly T[], most = 8): { at: { start: number; word: string }; found: T[] } | null {
  const at = typing(value, caret, people.map((one) => one.name))
  if (!at) return null
  const order = new Map(people.map((one, i) => [one, i]))
  return { at, found: suggest(at.word, people, people.length).sort((a, b) => order.get(a)! - order.get(b)!).slice(0, most) }
}
