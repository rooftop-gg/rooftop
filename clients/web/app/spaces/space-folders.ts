/** Folders of servers in the rail: what this device keeps of them, dragging, their menu. */
import {
  type SpaceDrop, type SpaceFolder, type SpaceRailItem, type SpaceRef, type SpaceSync,
  SPACE_FOLDER_NAME_MAX, keepHiddenSpaces, moveInSpaceRail, newSpaceFolder, outOfSpaceFolder, readSpaceFolders, spaceDropAt, spaceFolderTitle, spaceLayout, spaceRail, spaceRailSlugs, spaceSync, ungroupSpaces,
} from '../../../../shared/space-folders'
import type { SpaceLayout } from '../../../../shared/home'
import { spaceSlug } from '../../../../shared/spaces'
import { CUSTOM_ROLE_SWATCHES } from '../../../../shared/roles'
import { addresses, make, net } from '../core'
import { home, loadSpaceOrder, markServerAllRead, menu, online, paint, roomModalState, saveSpaceOrder, SPACE_ORDER_KEY, showNoticeToast, tr } from '../index'

export const SPACE_FOLDERS_KEY = 'rooftop.spaceFolders'
export const SPACE_FOLDERS_OPEN_KEY = 'rooftop.spaceFoldersOpen'
/** How this device stands with the column the account keeps: `{ at, changed }`. */
export const SPACE_SYNC_KEY = 'rooftop.spaceSync'

const kept = (key: string): unknown => {
  try { return JSON.parse(localStorage.getItem(key) ?? 'null') } catch { return null }
}
const keep = (key: string, value: unknown[]): void => {
  try { if (value.length) localStorage.setItem(key, JSON.stringify(value)); else localStorage.removeItem(key) } catch { /* only for this visit */ }
}
let folders: SpaceFolder[] | null = null
let opened: Set<string> | null = null
/** The rail as last painted: what the menus and a drop change. */
let rail: SpaceRailItem[] = []

export const loadSpaceFolders = (): SpaceFolder[] => (folders ??= readSpaceFolders(kept(SPACE_FOLDERS_KEY)))
const openedFolders = (): Set<string> => {
  if (!opened) {
    const ids = kept(SPACE_FOLDERS_OPEN_KEY)
    opened = new Set(Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : [])
  }
  return opened
}
export const isFolderOpen = (id: string): boolean => openedFolders().has(id)
export const openFoldersSig = (): string => [...openedFolders()].join()

function saveFolders(next: SpaceFolder[]): void {
  folders = next
  keep(SPACE_FOLDERS_KEY, next)
  opened = new Set([...openedFolders()].filter((id) => next.some((one) => one.id === id)))
  keep(SPACE_FOLDERS_OPEN_KEY, [...opened])
}

/** The folder being opened or closed: only its paint is animated. */
export let justToggled = ''
export function toggleSpaceFolder(id: string): void {
  const ids = openedFolders()
  if (!ids.delete(id)) ids.add(id)
  keep(SPACE_FOLDERS_OPEN_KEY, [...ids])
  justToggled = id
  const focused = document.activeElement instanceof HTMLElement && document.activeElement.dataset.spaceFolder === id
  paint()
  justToggled = ''
  if (focused) folderTile(id)?.focus()
}

/** The rail for these servers, folders included. */
export const railOf = (slugs: readonly string[]): SpaceRailItem[] => (rail = spaceRail(slugs, loadSpaceOrder(), loadSpaceFolders()))
/** These servers from top to bottom, as the rail shows them. */
export const spacesInOrder = (slugs: readonly string[]): string[] => spaceRailSlugs(spaceRail(slugs, loadSpaceOrder(), loadSpaceFolders()))

let sending: ReturnType<typeof setTimeout> | undefined
const loadSync = (): SpaceSync => {
  const one = kept(SPACE_SYNC_KEY) as Partial<SpaceSync> | null
  return { at: typeof one?.at === 'number' ? one.at : 0, changed: one?.changed === true }
}
const saveSync = (sync: SpaceSync): void => {
  try { localStorage.setItem(SPACE_SYNC_KEY, JSON.stringify(sync)) } catch { /* only for this visit */ }
}
const sendLayout = (): void => {
  clearTimeout(sending)
  sending = undefined
  if (!home.live) return
  // An older server keeps the order alone: the folders stay on this device.
  if (home.keepsFolders) home.saveSpaceLayout(loadSpaceOrder(), loadSpaceFolders())
  else home.setSpaceOrder(loadSpaceOrder())
}
/** A change made here is about to go: it is the last word. */
export const spaceLayoutWaits = (): boolean => sending !== undefined
/** The person changed the column: the account hears of it once they are done, or at the next connection. */
function layoutChanged(): void {
  saveSync({ ...loadSync(), changed: true })
  clearTimeout(sending)
  sending = setTimeout(sendLayout, 500)
}
home.onSpaceLayout((layout, welcome) => {
  takeLayout(layout, welcome)
  if (welcome || layout.folders.some((one) => one.id === unsaid)) unsaid = ''
  closeGoneSettings()
})
function takeLayout(layout: SpaceLayout, welcome: boolean): void {
  const own = loadSync()
  if (!welcome && spaceLayoutWaits()) { saveSync({ at: Math.max(own.at, layout.at), changed: true }); return }
  const what = spaceSync(own, layout.at, layout.order.length > 0, welcome, loadSpaceOrder().length > 0, loadSpaceFolders().length > 0)
  if (what === 'keep') return
  if (what !== 'send') saveSpaceOrder(layout.order, false)
  if (what !== 'take') sendLayout()
  else {
    clearTimeout(sending)
    sending = undefined
    saveFolders(readSpaceFolders(layout.folders))
    saveSync({ at: layout.at, changed: false })
  }
  paint()
}

// Another tab changed them.
if (typeof window !== 'undefined') window.addEventListener('storage', (ev) => {
  if (ev.key !== null && ev.key !== SPACE_ORDER_KEY && ev.key !== SPACE_FOLDERS_KEY && ev.key !== SPACE_FOLDERS_OPEN_KEY) return
  roomModalState.spaceOrderCache = null
  folders = null
  opened = null
  paint()
  closeGoneSettings()
})

/** `newId`: the id a folder made by this change has. Its settings open at once, so it gets a name. */
function saveRail(next: SpaceRailItem[] | null, newId = ''): void {
  // Before the list of servers came, the rail is not one's own yet.
  if (!next || !home.spaces.length) return
  const layout = spaceLayout(keepHiddenSpaces(next, loadSpaceOrder(), loadSpaceFolders()))
  saveSpaceOrder(layout.order, false)
  saveFolders(layout.folders)
  layoutChanged()
  paint()
  const made = layout.folders.find((one) => one.id === newId)
  const tile = made && folderTile(newId)
  if (!made || !tile) return
  unsaid = newId
  const at = tile.getBoundingClientRect()
  openFolderSettings({ x: at.right + 8, y: at.top }, made)
}
const folderTile = (id: string): HTMLElement | null => document.querySelector<HTMLElement>(`#spacerail [data-space-folder="${CSS.escape(id)}"]`)
const newFolderId = (): string => Math.random().toString(36).slice(2, 10)

const nameOf = (slug: string): string =>
  (online() && net.info?.name && spaceSlug(addresses.front, net.base) === slug ? net.info.name : home.spaces.find((one) => one.slug === slug)?.name) ?? (slug === 'hub' ? 'Rooftop' : slug)
const folderName = (folder: SpaceFolder): string => spaceFolderTitle(folder.name, folder.slugs.map(nameOf))

const DROPS = ['drop-before', 'drop-after', 'drop-into']
/**
 * A tile that is dragged and dropped on. `ref` null: the end of the rail, only dropped on. `row` is what the pointer
 * is over, the gap above the tile included. `flat`: the rail of a phone, without folders. `name`: said beside the tile
 * when a drop goes with it.
 */
export function bindRailDrag(row: HTMLElement, tile: HTMLElement, ref: SpaceRef | null, flat: boolean, name = ''): void {
  tile.dataset.name = name
  if (ref) {
    tile.draggable = true
    tile.addEventListener('dragstart', (ev) => {
      roomModalState.draggedSpace = ref
      tile.classList.add('dragging')
      if (ev.dataTransfer) {
        ev.dataTransfer.effectAllowed = 'move'
        ev.dataTransfer.setData('text/plain', 'slug' in ref ? ref.slug : ref.folder)
      }
    })
    tile.addEventListener('dragend', () => {
      roomModalState.draggedSpace = null
      tile.classList.remove('dragging')
      document.querySelectorAll('#spacerail :is(.drop-before, .drop-after, .drop-into)').forEach((el) => el.classList.remove(...DROPS))
      paint()
    })
  }
  const where = (ev: DragEvent): SpaceDrop | null => {
    const dragged = roomModalState.draggedSpace
    if (!dragged) return null
    if (!ref) return 'before'
    const box = tile.getBoundingClientRect()
    const down = (ev.clientY - box.top) / box.height
    if (flat) return 'slug' in ref && 'slug' in dragged && ref.slug === dragged.slug ? null : down < 0.5 ? 'before' : 'after'
    return spaceDropAt(rail, dragged, ref, down, 'folder' in ref && isFolderOpen(ref.folder))
  }
  row.addEventListener('dragover', (ev) => {
    const drop = where(ev)
    tile.classList.remove(...DROPS)
    if (!drop) return
    ev.preventDefault()
    if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'move'
    tile.classList.add(`drop-${drop}`)
  })
  row.addEventListener('dragleave', (ev) => {
    if (ev.relatedTarget instanceof Node && row.contains(ev.relatedTarget)) return
    tile.classList.remove(...DROPS)
  })
  row.addEventListener('drop', (ev) => {
    const drop = where(ev)
    const dragged = roomModalState.draggedSpace
    tile.classList.remove(...DROPS)
    if (!drop || !dragged) return
    ev.preventDefault()
    roomModalState.draggedSpace = null
    const newId = newFolderId()
    saveRail(moveInSpaceRail(rail, dragged, ref, drop, newId), newId)
  })
}

const SETTINGS_TAG = 'spacefolder-settings:'
/** The folder just made here, until the account says it back: a column without it was sent before the account had it. */
let unsaid = ''
/** A folder undone elsewhere takes its settings with it. */
function closeGoneSettings(): void {
  const id = menu.open && menu.tag?.startsWith(SETTINGS_TAG) ? menu.tag.slice(SETTINGS_TAG.length) : ''
  if (id && id !== unsaid && !loadSpaceFolders().some((one) => one.id === id)) menu.close(true)
}

/** A folder's name and colour, in the place of its menu: nothing changes before « Enregistrer ». */
function openFolderSettings(at: { x: number; y: number }, folder: SpaceFolder): void {
  let color = folder.color.toUpperCase()
  menu.openAt(at.x, at.y, (box) => {
    const form = menu.form({
      label: tr('Nom du dossier', 'Folder name'),
      value: folder.name,
      placeholder: spaceFolderTitle('', folder.slugs.map(nameOf)),
      maxLength: SPACE_FOLDER_NAME_MAX,
      onSubmit: (name) => {
        if (!loadSpaceFolders().some((one) => one.id === folder.id)) return
        saveFolders(loadSpaceFolders().map((one) => (one.id === folder.id ? { ...one, name: name.trim(), color } : one)))
        layoutChanged()
        paint()
      },
    })
    const colors = make('div', 'sr-colors')
    colors.setAttribute('role', 'group')
    colors.setAttribute('aria-label', tr('Couleur', 'Color'))
    const dots = [{ label: tr('Sans couleur', 'No color'), hex: '' }, ...CUSTOM_ROLE_SWATCHES].map(({ label, hex }) => {
      const dot = make('button', `sr-color${hex ? '' : ' none'}`) as HTMLButtonElement
      dot.type = 'button'
      dot.title = label
      dot.setAttribute('aria-label', label)
      if (hex) dot.style.background = hex
      dot.addEventListener('click', () => { color = hex; mark() })
      colors.append(dot)
      return { dot, hex }
    })
    const mark = (): void => {
      for (const { dot, hex } of dots) {
        dot.classList.toggle('on', hex === color)
        dot.setAttribute('aria-pressed', String(hex === color))
      }
    }
    mark()
    form.querySelector('button[type=submit]')!.before(colors)
    box.append(form)
    requestAnimationFrame(() => form.querySelector('input')?.select())
  }, { tag: SETTINGS_TAG + folder.id, ariaLabel: tr('Réglages du dossier', 'Folder settings'), returnTo: () => folderTile(folder.id) })
}

export function openFolderMenu(at: { x: number; y: number }, id: string, unread: boolean): void {
  const place = rail.findIndex((one) => typeof one !== 'string' && one.id === id)
  const folder = rail[place]
  if (!folder || typeof folder === 'string') return
  const first = rail[0]!
  const row = (iconName: string, label: string, run: () => void, disabled = false): HTMLElement => {
    const button = menu.item({ icon: iconName, label, run })
    button.disabled = disabled
    return button
  }
  menu.openAt(at.x, at.y, (box) => {
    box.append(
      row('check', tr('Marquer comme lu', 'Mark as read'), () => {
        for (const slug of folder.slugs) {
          if (online() && spaceSlug(addresses.front, net.base) === slug) markServerAllRead()
          else if (home.spaces.some((one) => one.slug === slug && ((one.unread ?? 0) > 0 || (one.mentions ?? 0) > 0))) home.markSpaceRead(slug)
        }
        paint()
        showNoticeToast(tr('Dossier marqué comme lu', 'Folder marked as read'))
      }, !unread),
      menu.sep(),
      row('chevron-up', tr('Placer en premier', 'Move to the top'), () => {
        saveRail(moveInSpaceRail(rail, { folder: id }, typeof first === 'string' ? { slug: first } : { folder: first.id }, 'before', ''))
      }, place === 0),
      row('chevron-down', tr('Placer en dernier', 'Move to the bottom'), () => saveRail(moveInSpaceRail(rail, { folder: id }, null, 'after', '')), place === rail.length - 1),
      menu.sep(),
      row('settings', tr('Réglages du dossier', 'Folder settings'), () => openFolderSettings(at, folder)),
    )
    if (openedFolders().size) {
      box.append(row('minimize-2', tr('Fermer tous les dossiers', 'Close all folders'), () => {
        opened = new Set()
        keep(SPACE_FOLDERS_OPEN_KEY, [])
        paint()
      }))
    }
    box.append(row('x', tr('Dégrouper les serveurs', 'Ungroup servers'), () => saveRail(ungroupSpaces(rail, id))))
  }, { tag: `spacefolder:${id}`, ariaLabel: folderName(folder) })
}

/** « Mettre en dossier », for a server's menu. */
export function moveToFolderRow(slug: string): HTMLElement | null {
  if (!spaceRailSlugs(rail).includes(slug)) return null
  const all = rail.filter((one): one is SpaceFolder => typeof one !== 'string')
  const inIt = all.find((one) => one.slugs.includes(slug))
  return menu.sub({
    icon: 'folder-open',
    label: tr('Mettre en dossier', 'Move to folder'),
    build: (box) => {
      if (all.length) box.append(menu.item({ label: tr('Aucun dossier', 'No folder'), checked: !inIt, run: () => saveRail(outOfSpaceFolder(rail, slug)) }))
      for (const one of all) {
        box.append(menu.item({
          label: folderName(one),
          checked: one === inIt,
          run: () => { if (one !== inIt) saveRail(moveInSpaceRail(rail, { slug }, { folder: one.id }, 'into', '')) },
        }))
      }
      if (all.length) box.append(menu.sep())
      const add = menu.item({ icon: 'plus', label: tr('Nouveau dossier', 'New folder'), run: () => {
        const newId = newFolderId()
        saveRail(newSpaceFolder(rail, slug, newId), newId)
      } })
      add.disabled = inIt?.slugs.length === 1
      box.append(add)
    },
  })
}
