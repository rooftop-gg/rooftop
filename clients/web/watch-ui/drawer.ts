/** The queue drawer: what comes next, reordering it, adding to it. */

import { type Channel, type WatchState, watchThumbnailUrl } from '../../../shared/protocol'
import { glyphButton, iconTextButton } from '../buttons'
import { el, sourceTabs } from './helpers'
import type { WatchStageDeps, WatchStageState } from './types'

/** What it uses of createWatchController. */
interface Uses {
  buildCustomRadiosSection: (room: Channel, activeUrl: string | null, onDone?: () => void) => HTMLElement
  buildRadioForm: (room: Channel, onDone?: () => void) => HTMLFormElement
  buildRadioPresetsGrid: (room: Channel, activeUrl: string | null, onDone?: () => void) => HTMLElement
  buildUrlForm: (channelId: string, hasActive: boolean, onSubmitted?: () => void) => HTMLElement
  clearLocalJoin: (channelId: string) => void
  deps: WatchStageDeps
  drawer: HTMLDivElement
  frameWrap: HTMLDivElement
  joinedWatch: Set<string>
  renderHeader: (room: Channel, watch: WatchState, canLead: boolean, canControl: boolean, dismissed: boolean) => void
  root: HTMLDivElement
  s: WatchStageState
  syncIframeToState: (watch: WatchState, forceReload?: boolean) => void
  tearDownPlayer: () => void
  tr: (fr: string, en: string) => string
}

/** A video of the queue: its picture when it has one, its title, and what is said under it. */
function videoRow(item: Parameters<typeof watchThumbnailUrl>[0] & { title: string }, ...under: HTMLElement[]): HTMLElement {
  const row = el('div', 'wt-qrow')
  const thumbUrl = watchThumbnailUrl(item)
  if (thumbUrl) {
    const thumb = el('img', 'wt-qthumb')
    thumb.src = thumbUrl
    thumb.alt = ''
    thumb.loading = 'lazy'
    thumb.addEventListener('error', () => thumb.remove(), { once: true })
    row.append(thumb)
  }
  const info = el('div', 'wt-qinfo')
  info.append(el('b', '', item.title), ...under)
  row.append(info)
  return row
}
export function drawerPart({
  buildCustomRadiosSection, buildRadioForm, buildRadioPresetsGrid, buildUrlForm, clearLocalJoin,
  deps, drawer, frameWrap, joinedWatch, renderHeader, root, s, syncIframeToState, tearDownPlayer, tr,
}: Uses) {
  function renderDrawer(room: Channel, watch: WatchState, canLead: boolean, canControl: boolean, dismissed: boolean): void {
    drawer.hidden = !s.drawerOpen
    if (!s.drawerOpen) return
    const canActOnRoom = canControl && (!dismissed || canLead)
    const activeTab: 'radio' | 'youtube' = s.launcherTab ?? 'youtube'
    const sig = JSON.stringify([room.id, activeTab, canLead, canControl, dismissed, watch.queue, deps.lang()])
    if (s.lastDrawerSig === sig) return
    s.lastDrawerSig = sig

    const frag = document.createDocumentFragment()
    const quickBar = el('div', 'wt-drawer-bar')
    if (dismissed) {
      const showBtn = iconTextButton('b b-main b-sm', 'play', tr('Regarder', 'Watch'), () => {
        joinedWatch.add(room.id)
        s.drawerOpen = false
        drawer.hidden = true
        root.classList.add('stage-video')
        root.classList.toggle('twitch-active', watch.provider === 'twitch')
        root.parentElement?.parentElement?.classList.add('has-watch-video')
        frameWrap.hidden = false
        s.lastMetaSig = ''
        s.lastDrawerSig = ''
        renderHeader(room, watch, deps.canLeadRoom(room), canControl, false)
        syncIframeToState(watch)
      })
      quickBar.append(showBtn)
    } else {
      const localOff = iconTextButton('b b-soft b-sm wt-local-off', 'volume-x', tr('Couper le son (pour moi)', 'Mute & hide (for me)'), () => {
        clearLocalJoin(room.id)
        s.drawerOpen = false
        tearDownPlayer()
        root.classList.remove('stage-video', 'twitch-active')
        root.parentElement?.parentElement?.classList.remove('has-watch-video')
        frameWrap.hidden = true
        drawer.hidden = true
        s.lastMetaSig = ''
        s.lastDrawerSig = ''
        renderHeader(room, watch, deps.canLeadRoom(room), canControl, true)
      })
      quickBar.append(localOff)
    }
    if (canActOnRoom) {
      const stopRoom = iconTextButton('b b-quiet b-sm wt-stop-btn', 'square', tr('Arrêter pour tout le salon', 'Stop for everyone'), () => {
        s.drawerOpen = false
        clearLocalJoin(room.id)
        tearDownPlayer()
        deps.sendWatch(room.id, { op: 'stop' })
      })
      quickBar.append(stopRoom)
    }
    if (quickBar.childElementCount > 0) frag.append(quickBar)
    if (canActOnRoom) {
      const closeDrawer = () => {
        s.drawerOpen = false
        s.lastMetaSig = ''
        s.lastDrawerSig = ''
        drawer.hidden = true
      }
      const tabs = sourceTabs(tr, activeTab, (tab) => {
        s.launcherTab = tab
        s.lastDrawerSig = ''
        renderDrawer(room, watch, canLead, canControl, dismissed)
      })
      frag.append(tabs)
      if (activeTab === 'radio') {
        frag.append(el('small', 'wt-sec-lbl', tr('Passer en radio 24/7 sans pub (1 clic)', 'Switch to 24/7 ad-free radio (1 click)')))
        frag.append(buildRadioPresetsGrid(room, null, closeDrawer))
        frag.append(buildCustomRadiosSection(room, null, closeDrawer))
        frag.append(buildRadioForm(room, closeDrawer))
      } else {
        frag.append(buildUrlForm(room.id, true, closeDrawer))
      }
    }
    if (watch.queue.length > 0) {
      frag.append(el('small', 'wt-sec-lbl', `${tr("File d'attente", 'Up next')} (${watch.queue.length})`))
      const list = el('div', 'wt-queue')
      for (const item of watch.queue) {
        const row = videoRow(item, el('small', '', `${tr('ajouté par', 'added by')} ${item.addedBy}`))
        if (canActOnRoom) {
          const rm = glyphButton('b b-quiet b-icon b-sm', 'trash-2', tr('Retirer', 'Remove'), () => deps.sendWatch(room.id, { op: 'queue_remove', itemId: item.id }))
          row.append(rm)
        }
        list.append(row)
      }
      frag.append(list)
    }
    drawer.replaceChildren(frag)
  }
  return { renderDrawer }
}
