/** A room's settings window. */
import { textButton } from '../../buttons'
import { prepare, roomBanner, square } from '../../runtime/pictures'
import type { SpaceRef } from '../../../../shared/space-folders'
import type { Channel, FileRef } from '../../../../shared/protocol'
import { icon } from '../../icons'
import { setEmojiText } from '../../runtime/emoji-sprites'
import { t } from '../../words'
import { $, make, net } from '../core'
import { uploadErrorReason } from '../chat/upload-reason'
import '../shell'
import {
  channelCaps, iconButton, isAfk, joiningState, pickPicture, placeCaps, roomPicture, rooms, showNoticeToast, tr,
} from '../index'
import { roomSettingsParts } from './room-settings-parts'

/** What other parts of the app change here: one object, since a module's own variables can't be assigned from outside. */
export const roomModalState = {} as {
  cbAddFriendOpen: boolean
  cbSortMode: 'recent' | 'presence'
  spaceOrderCache: string[] | null
  contactBookSig: string
  spaceRailSig: string
  draggedSpace: SpaceRef | null
}

/** Sends a picture to the server on screen, or says why it did not go. */
const sendPicture = (picture: Blob, width: number, height: number): Promise<FileRef | null> =>
  net.upload(picture, width, height).catch((error: unknown) => { showNoticeToast(uploadErrorReason(error, true), 'warn'); return null })

export function canEditRoomImage(room: Channel | undefined): boolean {
  if (!room) return false
  const caps = channelCaps(room)
  if (caps.edit) return true
  return isAfk(room) && (caps.moderate || (!room.owner && placeCaps().manageChannels))
}

export function changeRoomPicture(roomId: string): void {
  const room = rooms().find((r) => r.id === roomId)
  if (!room || !canEditRoomImage(room)) return
  pickPicture(async (file) => {
    let payload: Blob = file
    let w = 512
    let h = 512
    if (file.type !== 'image/gif') {
      const made = await square(file).catch(() => null)
      if (made) URL.revokeObjectURL(made.url)
      if (!made) { showNoticeToast(t.badPicture, 'warn'); return }
      payload = made.blob
      w = made.width
      h = made.height
    }
    const sent = await sendPicture(payload, w, h)
    if (!sent) return
    net.send({ t: 'roomcfg', channel: roomId, image: sent.id })
    showNoticeToast(t.roomImageUpdated, 'info')
  })
}

export function removeRoomPicture(roomId: string): void {
  const room = rooms().find((r) => r.id === roomId)
  if (!room || !canEditRoomImage(room) || !room.image) return
  net.send({ t: 'roomcfg', channel: roomId, image: null })
  showNoticeToast(t.roomImageRemoved, 'info')
}

// Keep the preview in the settings page across live room updates.
let bannerPreview: { node: HTMLElement; url: string; valid: () => boolean } | undefined
let bannerGeneration = 0
function discardBanner(): void {
  bannerGeneration++
  if (!bannerPreview) return
  bannerPreview.node.remove()
  URL.revokeObjectURL(bannerPreview.url)
  bannerPreview = undefined
}

export function changeRoomBanner(roomId: string): void {
  const room = rooms().find((r) => r.id === roomId)
  if (!room || !channelCaps(room).edit || isAfk(room)) return
  const startBase = net.base
  const canStillEdit = (): boolean => {
    if (net.base !== startBase) return false
    const cur = rooms().find((r) => r.id === roomId)
    return Boolean(cur && channelCaps(cur).edit && !isAfk(cur))
  }
  discardBanner()
  const generation = bannerGeneration
  const valid = (): boolean => generation === bannerGeneration && joiningState.roomModalId === roomId && canStillEdit()
  pickPicture(async (file) => {
    const blob = await roomBanner(file).catch(() => null)
    if (!valid()) return
    if (!blob) { showNoticeToast(t.badPicture, 'warn'); return }
    const url = URL.createObjectURL(blob)
    const preview = make('div', 'room-banner-preview')
    bannerPreview = { node: preview, url, valid }
    for (const label of [tr('Ordinateur', 'Desktop'), tr('Mobile', 'Mobile')]) {
      const row = make('figure')
      const image = make('img')
      image.alt = ''
      image.src = url
      row.append(make('figcaption', '', label), image)
      preview.append(row)
    }
    const foot = make('div', 'small-foot')
    const cancel = textButton('b b-soft', t.cancel, discardBanner)
    foot.append(cancel, textButton('b b-main', tr('Appliquer', 'Apply'), async () => {
      if (!valid()) return
      discardBanner()
      const sent = await sendPicture(blob, 1600, 200)
      if (!sent) return
      if (!canStillEdit()) {
        showNoticeToast(tr("Impossible d'appliquer la bannière sur ce salon.", 'Could not apply banner to this room.'), 'warn')
        return
      }
      net.send({ t: 'roomcfg', channel: roomId, banner: sent.id })
      showNoticeToast(tr('Bannière du salon mise à jour', 'Room banner updated'), 'info')
    }))
    preview.append(foot)
    renderRoomModal()
    cancel.focus()
  })
}

export function removeRoomBanner(roomId: string): void {
  const room = rooms().find((r) => r.id === roomId)
  if (!room || !channelCaps(room).edit || isAfk(room) || !room.banner) return
  discardBanner()
  net.send({ t: 'roomcfg', channel: roomId, banner: null })
  showNoticeToast(tr('Bannière du salon retirée', 'Room banner removed'), 'info')
}

export function changeWebhookAvatar(roomId: string, hookId: string): void {
  const startBase = net.base
  pickPicture(async (file) => {
    let payload: Blob = file
    let w = 512
    let h = 512
    if (file.type === 'image/png' || file.type === 'image/webp' || file.type === 'image/gif') {
      const made = await prepare(file).catch(() => null)
      if (made) URL.revokeObjectURL(made.url)
      if (!made) { showNoticeToast(t.badPicture, 'warn'); return }
      payload = made.blob
      w = made.width
      h = made.height
    } else {
      const made = await square(file).catch(() => null)
      if (made) URL.revokeObjectURL(made.url)
      if (!made) { showNoticeToast(t.badPicture, 'warn'); return }
      payload = made.blob
      w = made.width
      h = made.height
    }
    if (net.base !== startBase) return
    const sent = await sendPicture(payload, w, h)
    if (!sent) return
    if (net.base !== startBase) return
    net.send({ t: 'webhook_update', channel: roomId, id: hookId, avatar: sent.id })
    showNoticeToast(t.webhooksLogoUpdated, 'info')
  })
}

export function removeWebhookAvatar(roomId: string, hookId: string): void {
  net.send({ t: 'webhook_update', channel: roomId, id: hookId, avatar: null })
  showNoticeToast(t.webhooksLogoRemoved, 'info')
}

/** Opens a room's settings, all on one page; `at` brings one part of it into view. */
export function openRoomModal(roomId: string, at?: 'moderation'): void {
  discardBanner()
  joiningState.roomModalId = roomId
  joiningState.roomArmed = null
  joiningState.roomUnfolded.clear()
  joiningState.webhookSecretReveal = null
  $('#roommodal').replaceChildren()
  renderRoomModal()
  const room = rooms().find((r) => r.id === roomId)
  if (!room) return
  // The page shows them all: each is asked for as it opens, by whoever may read it.
  const caps = channelCaps(room)
  if (caps.moderate) {
    net.send({ t: 'reports', channel: roomId })
    net.send({ t: 'modlog', channel: roomId })
  }
  if (caps.manageWebhooks) net.send({ t: 'webhooks', channel: roomId })
  if (at) $('#roommodal').querySelector(`.rm-sec[data-part="${at}"]`)?.scrollIntoView({ block: 'start' })
}

export function closeRoomModal(): void {
  discardBanner()
  joiningState.roomModalId = null
  joiningState.roomArmed = null
  joiningState.roomUnfolded.clear()
  joiningState.webhookSecretReveal = null
  const host = $('#roommodal')
  host.hidden = true
  host.replaceChildren()
}

export function renderRoomModal(): void {
  const host = $('#roommodal')
  const room = joiningState.roomModalId ? rooms().find((r) => r.id === joiningState.roomModalId) : undefined
  if (!room) {
    if (joiningState.roomModalId) closeRoomModal()
    return
  }
  const card = make('div', 'rm-card')
  card.setAttribute('role', 'dialog')
  card.setAttribute('aria-modal', 'true')
  card.setAttribute('aria-label', room.name)

  const head = make('div', 'rm-head')
  const ico = make('span', 'rm-ico')
  if (room.image) ico.append(roomPicture(net.file(room.image)))
  else ico.innerHTML = icon(room.kind === 'voice' ? 'volume-2' : 'hash')
  const titles = make('div', 'rm-titles')
  const title = make('h3')
  setEmojiText(title, room.name)
  const server = net.info?.name ?? 'Rooftop'
  titles.append(title, make('small', '', room.ephemeral ? `${server} · ${t.roomEphemeral}` : server))
  const closeBtn = make('button', 'b b-quiet b-icon b-sm')
  closeBtn.type = 'button'
  iconButton(closeBtn, 'x', t.close)
  closeBtn.addEventListener('click', closeRoomModal)
  head.append(ico, titles, closeBtn)

  const body = make('div', 'rm-body')
  body.append(...roomSettingsParts(room, renderRoomModal))
  if (bannerPreview) {
    if (bannerPreview.valid()) body.querySelector('.rm-look')?.after(bannerPreview.node)
    else discardBanner()
  }
  card.append(head, body)

  // The server's news redraws the page: what is being typed and how far one has read stay as they are.
  const was = host.querySelector('.rm-body')
  const top = was?.scrollTop ?? 0
  const typed = new Map([...host.querySelectorAll<HTMLInputElement>('input[data-keep]')].map((one) => [one.dataset.keep, {
    value: one.value, changed: one.value !== one.defaultValue, focused: document.activeElement === one, from: one.selectionStart, to: one.selectionEnd,
  }]))
  host.hidden = false
  host.onclick = (ev) => { if (ev.target === host) closeRoomModal() }
  host.replaceChildren(card)
  for (const input of card.querySelectorAll<HTMLInputElement>('input[data-keep]')) {
    const old = typed.get(input.dataset.keep)
    if (!old) continue
    if (old.changed) input.value = old.value
    if (old.focused) { input.focus({ preventScroll: true }); input.setSelectionRange(old.from, old.to) }
  }
  body.scrollTop = top
}
roomModalState.cbAddFriendOpen = false
roomModalState.cbSortMode = (typeof localStorage !== 'undefined' && localStorage.getItem('rooftop.msgSort') === 'presence') ? 'presence' : 'recent'
roomModalState.contactBookSig = ''
roomModalState.spaceRailSig = ''
roomModalState.draggedSpace = null
export const SPACE_ORDER_KEY = 'rooftop.spaceOrder'
roomModalState.spaceOrderCache = null
