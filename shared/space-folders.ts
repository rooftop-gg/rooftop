/**
 * Folders of servers in the servers column, kept on the account beside the order of the servers, with a copy on each device. The desktop app has
 * the same functions (clients/desktop/crates/rooftop-core/src/store/space_folders.rs) and both run space-folders.cases.json.
 *
 * What is kept, the same on both (web: `rooftop.spaceOrder` and `rooftop.spaceFolders`; desktop: `space_order` and
 * `space_folders`):
 *   order:   ["a", "b", "c"]    every server, folders or not: an app that knows nothing of folders keeps the order
 *   folders: [{ "id": "k3x", "name": "Games", "color": "#2EE69C", "slugs": ["b", "c"] }]
 * A folder shows where the first of its servers is in the order, and its servers in that order. `name` and `color` may
 * be ''. Which folders are open is of this device alone, so it is kept apart (`rooftop.spaceFoldersOpen`, `space_folders_open`).
 */
import { applyCustomSpaceOrder } from './spaces'

export interface SpaceFolder {
  id: string
  /** '' when nobody named it: it is called by its servers. */
  name: string
  /** `#RRGGBB`, or '' for the plain one. */
  color: string
  slugs: string[]
}
/** One place of the column: a server, or a folder with its servers in order. */
export type SpaceRailItem = string | SpaceFolder
/** What is dragged, or dropped on. */
export type SpaceRef = { slug: string } | { folder: string }
export type SpaceDrop = 'before' | 'after' | 'into'

export const SPACE_FOLDER_NAME_MAX = 32
/** How much of a tile, from its top, means « above it » rather than « with it » (the gap above it does too). */
export const SPACE_DROP_EDGE = 1 / 3
/** A tooltip stays small: so many characters of names, so many servers with a line of their own. */
export const SPACE_FOLDER_NAMES_CUT = 64
export const SPACE_FOLDER_LINES_MAX = 5

/** Folders as they were kept, without what is not a folder. */
export function readSpaceFolders(kept: unknown): SpaceFolder[] {
  if (!Array.isArray(kept)) return []
  const out: SpaceFolder[] = []
  for (const one of kept as Partial<SpaceFolder>[]) {
    if (!one || typeof one.id !== 'string' || !one.id || !Array.isArray(one.slugs)) continue
    out.push({
      id: one.id,
      name: typeof one.name === 'string' ? one.name.trim().slice(0, SPACE_FOLDER_NAME_MAX) : '',
      color: typeof one.color === 'string' && /^#[0-9a-f]{6}$/i.test(one.color) ? one.color : '',
      slugs: one.slugs.filter((s): s is string => typeof s === 'string' && s.length > 0),
    })
  }
  return out
}

/** A folder goes with its last server, not before. */
const settled = (items: SpaceRailItem[]): SpaceRailItem[] => items.filter((one) => typeof one === 'string' || one.slugs.length > 0)

/** The column: the servers one has now, in the kept order and folders. A server just joined comes last, in no folder. */
export function spaceRail(slugs: readonly string[], order: readonly string[], folders: readonly SpaceFolder[]): SpaceRailItem[] {
  const folderOf = new Map<string, SpaceFolder>()
  const ids = new Set<string>()
  for (const folder of folders) {
    if (ids.has(folder.id)) continue
    ids.add(folder.id)
    for (const slug of folder.slugs) if (!folderOf.has(slug)) folderOf.set(slug, folder)
  }
  const items: SpaceRailItem[] = []
  const shown = new Map<string, SpaceFolder>()
  for (const slug of applyCustomSpaceOrder(slugs, order)) {
    const folder = folderOf.get(slug)
    const here = folder && shown.get(folder.id)
    if (!folder) items.push(slug)
    else if (here) here.slugs.push(slug)
    else {
      const first = { ...folder, slugs: [slug] }
      shown.set(folder.id, first)
      items.push(first)
    }
  }
  return items
}

/** Every server of the column, from top to bottom, folders open or not: what follows the order on screen reads this. */
export const spaceRailSlugs = (items: readonly SpaceRailItem[]): string[] =>
  items.flatMap((one) => (typeof one === 'string' ? [one] : one.slugs))

/** What to keep of a column. */
export const spaceLayout = (items: readonly SpaceRailItem[]): { order: string[]; folders: SpaceFolder[] } => ({
  order: spaceRailSlugs(items),
  folders: items.filter((one): one is SpaceFolder => typeof one !== 'string'),
})

const copy = (items: readonly SpaceRailItem[]): SpaceRailItem[] =>
  items.map((one) => (typeof one === 'string' ? one : { ...one, slugs: one.slugs.slice() }))
const same = (a: readonly SpaceRailItem[], b: readonly SpaceRailItem[]): boolean => JSON.stringify(a) === JSON.stringify(b)
const holderOf = (items: readonly SpaceRailItem[], slug: string): SpaceFolder | undefined =>
  items.find((one): one is SpaceFolder => typeof one !== 'string' && one.slugs.includes(slug))
const placeOf = (items: readonly SpaceRailItem[], ref: SpaceRef): number =>
  items.findIndex((one) => ('slug' in ref ? one === ref.slug : typeof one !== 'string' && one.id === ref.folder))

/**
 * The column as it was changed on screen, with the servers and folders this device knows and does not show now (a list
 * not all there yet, a server away): each stays in its folder, or under what it was under. Only shown ones move.
 */
export function keepHiddenSpaces(items: readonly SpaceRailItem[], order: readonly string[], folders: readonly SpaceFolder[]): SpaceRailItem[] {
  const shown = new Set(spaceRailSlugs(items))
  const known = [...new Set([...order, ...folders.flatMap((one) => one.slugs)])]
  const out = copy(items)
  let next = 0
  for (const one of spaceRail(known, order, folders)) {
    const slugs = typeof one === 'string' ? [one] : one.slugs
    const hidden = slugs.filter((slug) => !shown.has(slug))
    const still = typeof one === 'string' ? -1 : placeOf(out, { folder: one.id })
    const place = still >= 0 ? still : out.findIndex((x) => (typeof x === 'string' ? slugs.includes(x) : x.slugs.some((slug) => slugs.includes(slug))))
    if (place >= 0) next = place + 1
    const folder = out[still]
    if (folder && typeof folder !== 'string') {
      let at = 0
      for (const slug of slugs) {
        const here = folder.slugs.indexOf(slug)
        if (here >= 0) at = here + 1
        else if (!shown.has(slug)) folder.slugs.splice(at++, 0, slug)
      }
    } else if (hidden.length) {
      // A folder of hidden servers alone stays one; one undone on screen is undone for them too.
      const kept: SpaceRailItem[] = typeof one !== 'string' && hidden.length === slugs.length ? [one] : hidden
      out.splice(next, 0, ...kept)
      next += kept.length
    }
  }
  return out
}

/**
 * The column after `dragged` is dropped before, after or into `target` (null: at the very end, in no folder). A server
 * into a server makes the folder `newId`. A folder never goes into another: dropped by a server of one, it goes beside
 * that folder. Null when nothing changes.
 */
export function moveInSpaceRail(items: readonly SpaceRailItem[], dragged: SpaceRef, target: SpaceRef | null, where: SpaceDrop, newId: string): SpaceRailItem[] | null {
  const next = copy(items)
  let moving: SpaceRailItem
  if ('folder' in dragged) {
    const from = placeOf(next, dragged)
    if (from < 0 || (target && where === 'into')) return null
    moving = next.splice(from, 1)[0]!
  } else {
    const holder = holderOf(next, dragged.slug)
    if (holder) holder.slugs.splice(holder.slugs.indexOf(dragged.slug), 1)
    else {
      const from = placeOf(next, dragged)
      if (from < 0) return null
      next.splice(from, 1)
    }
    moving = dragged.slug
  }
  const holder = target && 'slug' in target ? holderOf(next, target.slug) : undefined
  if (!target) next.push(moving)
  else if (holder && 'slug' in target && typeof moving === 'string') {
    holder.slugs.splice(holder.slugs.indexOf(target.slug) + (where === 'before' ? 0 : 1), 0, moving)
  } else {
    const at = placeOf(next, holder ? { folder: holder.id } : target)
    if (at < 0) return null
    const on = next[at]!
    if (where !== 'into' || typeof moving !== 'string') next.splice(where === 'before' ? at : at + 1, 0, moving)
    else if (typeof on === 'string') next[at] = { id: newId, name: '', color: '', slugs: [on, moving] }
    // Already in this folder: it keeps its place there.
    else if ('slug' in dragged && holderOf(items, dragged.slug)?.id === on.id) return null
    else on.slugs.push(moving)
  }
  const done = settled(next)
  return same(done, items) ? null : done
}

/** A server out of its folder, right under it. */
export function outOfSpaceFolder(items: readonly SpaceRailItem[], slug: string): SpaceRailItem[] | null {
  const holder = holderOf(items, slug)
  return holder ? moveInSpaceRail(items, { slug }, { folder: holder.id }, 'after', '') : null
}

/** A server in a new folder, there where it is; right under its folder when it was in one with others. */
export function newSpaceFolder(items: readonly SpaceRailItem[], slug: string, newId: string): SpaceRailItem[] | null {
  if (holderOf(items, slug)?.slugs.length === 1) return null
  const next = (outOfSpaceFolder(items, slug) ?? items).slice()
  const at = placeOf(next, { slug })
  if (at < 0) return null
  next[at] = { id: newId, name: '', color: '', slugs: [slug] }
  return next
}

/** A folder's servers, each by itself again. */
export function ungroupSpaces(items: readonly SpaceRailItem[], id: string): SpaceRailItem[] | null {
  if (placeOf(items, { folder: id }) < 0) return null
  return items.flatMap((one) => (typeof one !== 'string' && one.id === id ? one.slugs : [one]))
}

/**
 * Where a drop would go, from how far down the tile the pointer is (0 the top, 1 the bottom). `open`: the target is a
 * folder, open. Null: nothing can be dropped there.
 */
export function spaceDropAt(items: readonly SpaceRailItem[], dragged: SpaceRef, target: SpaceRef, down: number, open: boolean): SpaceDrop | null {
  const half: SpaceDrop = down < 0.5 ? 'before' : 'after'
  const holder = 'slug' in target ? holderOf(items, target.slug) : undefined
  if ('folder' in dragged) {
    if ('folder' in target) return target.folder === dragged.folder ? null : open ? 'before' : half
    if (!holder) return half
    return holder.id !== dragged.folder && holder.slugs.at(-1) === target.slug ? 'after' : null
  }
  if ('slug' in target && target.slug === dragged.slug) return null
  if (holder) return half
  if (down < SPACE_DROP_EDGE) return 'before'
  return 'folder' in target && holderOf(items, dragged.slug)?.id === target.folder ? null : 'into'
}

/** What a server shows in the rail now. `mine`: one is in voice there; `live`: how many are, oneself included. */
export interface SpaceShows { name: string; mentions: number; unread: boolean; mine: boolean; live: number }

const cut = (names: string[]): string => {
  const all = [...names.join(', ')]
  return all.length > SPACE_FOLDER_NAMES_CUT ? `${all.slice(0, SPACE_FOLDER_NAMES_CUT - 1).join('').trimEnd()}…` : all.join('')
}
/** What a folder is called: its name, else its servers' names. */
export const spaceFolderTitle = (name: string, servers: string[]): string => name || cut(servers)

/**
 * What a closed folder shows for its servers: their mentions together, whether something is unread, and voice (oneself
 * there before the others). Then its tooltip: its title, a line for each server with mentions or people in voice, and
 * the names of the rest ('' when the title says them already).
 */
export function spaceFolderShows(name: string, servers: readonly SpaceShows[]): {
  mentions: number; unread: boolean; voice: '' | 'mine' | 'others'; title: string; lines: SpaceShows[]; rest: string
} {
  const lines = servers.filter((one) => one.mentions > 0 || one.live > 0).slice(0, SPACE_FOLDER_LINES_MAX)
  return {
    mentions: servers.reduce((all, one) => all + one.mentions, 0),
    unread: servers.some((one) => one.unread || one.mentions > 0),
    voice: servers.some((one) => one.mine) ? 'mine' : servers.some((one) => one.live > 0) ? 'others' : '',
    title: spaceFolderTitle(name, servers.map((one) => one.name)),
    lines,
    rest: name ? cut(servers.filter((one) => !lines.includes(one)).map((one) => one.name)) : '',
  }
}

/** How this device stands with the column the account keeps. */
export interface SpaceSync {
  /** The account's own time of what this device holds; 0 before the first. */
  at: number
  /** Changed here, and the account has not said it back yet. */
  changed: boolean
}
/**
 * What to do with the account's column of time `at`: take it, keep one's own, send one's own, or `join`: take its order
 * and send it back with one's own folders. `welcome`: it came with the connection, not from a change just made.
 * `ordered`: it has an order, which an app without folders may have saved. `order`, `folders`: this device has some.
 */
export function spaceSync(own: SpaceSync, at: number, ordered: boolean, welcome: boolean, order: boolean, folders: boolean): 'take' | 'keep' | 'send' | 'join' {
  if (!welcome) return at < own.at ? 'keep' : 'take'
  // The account never kept folders: the first device that has some gives its own.
  if (!at) return folders ? (ordered ? 'join' : 'send') : ordered ? 'take' : order ? 'send' : 'keep'
  // Changed while away: sent if nobody changed the account's meanwhile.
  return own.changed && at === own.at ? 'send' : 'take'
}
