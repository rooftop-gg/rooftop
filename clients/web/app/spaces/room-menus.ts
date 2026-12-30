/** The menus of groups, categories and rooms. */
import { type Channel } from '../../../../shared/protocol'
import { GROUP_MAX, snoozeEnd } from '../../../../shared/home'
import { moveChannelInList } from '../../../../shared/mobile-gestures'
import { bindLongPress } from '../../menu'
import { t, lang, locale } from '../../words'
import { copyPicture, net, rooftop, savePicture, voice } from '../core'
import '../shell'
import {
  askedMenu, askMenu, callSeatMenu, canEditRoomImage, changeRoomPicture, channelCaps, closeMenu, dmDockReply, dockCamMenu, dockHeadMenu, dockMicMenu,
  dockToolsMenu, friendMenu, groupDisplayName, home, isAfk, isSelfGuest, leadsRoom,
  leaveRoomVoice, listedRooms, menu, messageMenu, online, openDm, openGroupModal, openRoomChat,
  openRoomModal, openSpaceMenu, paint, personMenu, placeCaps, readTags, requestJoinRoom, roomCutUntil,
  roomIsNew, roomNotifyOf, rooms, searchState, setRoomNotify, soundMenu, stamp, streamTileMenu, tagCount, textOf,
  thumb, tr, unmuteRoom, voiceAway,
  openRoomWindow,
  askLeaveGroup,
} from '../index'

/** Resolve any Rooftop UI item into its exact SOTA context menu / mobile bottom sheet. Returns false when no custom menu applies. */
export function menuFor(target: Element, x: number, y: number, anchor?: Element | null): boolean {
  const dockMic = target.closest('#mic, #micmore')
  if (dockMic) { dockMicMenu(dockMic); return true }
  const dockHead = target.closest('#head, #headmore')
  if (dockHead) { dockHeadMenu(dockHead); return true }
  const dockCam = target.closest('#cam')
  if (dockCam) { dockCamMenu(dockCam); return true }
  const dockTools = target.closest('#docktools')
  if (dockTools) { dockToolsMenu(dockTools); return true }

  const ownSound = target.closest<HTMLElement>('[data-own]')
  if (ownSound?.dataset.own) return soundMenu(ownSound.dataset.own, x, y, anchor ?? ownSound)

  const tile = target.closest<HTMLElement>('#screenview .tile[data-id]')
  if (tile) return streamTileMenu(tile, x, y)

  const callSeat = target.closest<HTMLElement>('#callstrip .seat[data-call-seat]')
  if (callSeat?.dataset.callSeat) { callSeatMenu(callSeat.dataset.callSeat, x, y, anchor ?? callSeat); return true }

  const friendEl = target.closest<HTMLElement>('[data-friend]')
  if (friendEl?.dataset.friend && home.friends.has(friendEl.dataset.friend)) {
    friendMenu(friendEl.dataset.friend, x, y, anchor ?? friendEl)
    return true
  }

  const askEl = target.closest<HTMLElement>('[data-ask]')
  if (askEl?.dataset.ask && home.asks.has(askEl.dataset.ask)) {
    askMenu(askEl.dataset.ask, x, y, anchor ?? askEl)
    return true
  }

  const askedEl = target.closest<HTMLElement>('[data-asked]')
  if (askedEl?.dataset.asked && home.asked.has(askedEl.dataset.asked)) {
    askedMenu(askedEl.dataset.asked, x, y, anchor ?? askedEl)
    return true
  }

  const viewerImg = target.closest<HTMLImageElement>('#viewerimg')
  if (viewerImg?.src) {
    const src = viewerImg.src
    menu.openAt(x, y, (box) => {
      box.append(menu.item({ icon: 'copy', label: t.copyImage, run: () => { void copyPicture(src, document.querySelector<HTMLButtonElement>('#viewercopy')) } }))
      if (rooftop.canSave()) {
        box.append(menu.item({ icon: 'download', label: t.downloadImage, run: () => { void savePicture(src) } }))
      }
      if (/^https?:/.test(src)) {
        box.append(menu.item({ icon: 'external-link', label: t.openOutside, run: () => { void rooftop.open(src) } }))
      }
    }, { tag: 'viewer-img', classes: ['over-viewer'] })
    return true
  }

  const said = target.closest<HTMLElement>('.lines p[data-message]')
  const hitLink = target.closest<HTMLElement>('.msglink[data-href], .linkcard[data-link-href]')
  const clickedHref = hitLink?.dataset.href ?? hitLink?.dataset.linkHref
  const clickedFileId = target.closest<HTMLElement>('.pic[data-file-id]')?.dataset.fileId
  if (said) {
    const container = said.closest<HTMLElement>('.lines') ?? undefined
    const dmId = container?.dataset.dmTarget || undefined
    const inDock = Boolean(dmId && container?.closest('#dmdock'))
    return messageMenu(Number(said.dataset.message), x, y, anchor ?? said, clickedHref, clickedFileId, {
      dmId,
      container,
      onReply: inDock && dmId ? (mid) => dmDockReply(dmId, mid) : undefined,
    })
  }

  const person = target.closest<HTMLElement>('.p[data-id], .stage-seat[data-id], .mp-row[data-id], .cb-room-person[data-cb-person]')
  const personId = person?.dataset.id ?? person?.dataset.cbPerson
  if (personId) { personMenu(personId, x, y, anchor ?? person); return true }

  const spaceBtn = target.closest<HTMLElement>('[data-space-slug]')
  if (spaceBtn?.dataset.spaceSlug) { openSpaceMenu(anchor ?? { x, y }, spaceBtn.dataset.spaceSlug); return true }

  const groupEl = target.closest<HTMLElement>('.group-dm-row[data-id]')
  if (groupEl?.dataset.id && home.groups.has(groupEl.dataset.id)) {
    groupMenu(groupEl.dataset.id, x, y, anchor ?? groupEl)
    return true
  }

  const catHead = target.closest<HTMLElement>('[data-cb-cat]')
  if (catHead?.dataset.cbCat && online()) { categoryMenu(catHead.dataset.cbCat, x, y, anchor ?? catHead); return true }

  const roomRowEl = target.closest<HTMLElement>('[data-cb-room], .room[data-room]')
  const resolvedRoomId = roomRowEl?.dataset.cbRoom || roomRowEl?.dataset.room
  if (resolvedRoomId && online()) { roomMenu(resolvedRoomId, x, y, anchor ?? roomRowEl); return true }
  return false
}
function groupMenu(groupId: string, x: number, y: number, anchor?: Element): void {
  const grp = home.groups.get(groupId)
  if (!grp) return
  const fill = (box: HTMLElement): void => {
    box.append(
      menu.item({
        icon: 'message-square',
        label: tr('Ouvrir', 'Open'),
        run: () => openDm(groupId),
      }),
      menu.sub({
        icon: 'pencil',
        label: tr('Renommer', 'Rename'),
        title: tr('Nom du groupe', 'Group name'),
        build: (subBox) => {
          subBox.append(menu.form({
            label: tr('Nom du groupe', 'Group name'),
            value: grp.name ?? '',
            placeholder: groupDisplayName(grp),
            maxLength: 40,
            submitLabel: t.menuSave,
            onSubmit: (raw) => {
              const trimmed = raw.trim()
              home.nameGroup(groupId, trimmed || undefined)
            },
          }))
        },
      }),
    )
    if (grp.people.length < GROUP_MAX) {
      box.append(menu.item({
        icon: 'user-plus',
        label: tr('Ajouter des amis', 'Add friends'),
        run: () => openGroupModal('add', groupId),
      }))
    }
    box.append(
      menu.sep(),
      menu.item({
        icon: 'log-out',
        label: tr('Quitter le groupe', 'Leave group'),
        danger: true,
        run: () => askLeaveGroup(groupId),
      }),
    )
  }
  const opts = { tag: `group:${groupId}`, ariaLabel: groupDisplayName(grp) }
  if (anchor) menu.openFrom(anchor, fill, opts)
  else menu.openAt(x, y, fill, opts)
}
export function categoryMenu(catId: string, x: number, y: number, anchor?: Element): void {
  if (isSelfGuest()) return
  const canManage = placeCaps().manageChannels
  const cat = net.categories.find((c) => c.id === catId)
  if (!cat) return
  const catRooms = rooms().filter((r) => r.categoryId === cat.id)
  const hasUnread = catRooms.some((r) => roomIsNew(net.base, r.id) || tagCount(textOf(r).channel?.id) > 0)
  const fill = (box: HTMLElement): void => {
    const readCat = menu.item({
      icon: 'check',
      label: tr('Marquer comme lu', 'Mark as read'),
      run: () => {
        for (const r of catRooms) {
          const cid = textOf(r).channel?.id
          if (!cid) continue
          if (roomIsNew(net.base, r.id) || tagCount(cid) > 0 || searchState.manualUnreadChannel === cid) {
            if (searchState.manualUnreadChannel === cid) searchState.manualUnreadChannel = null
            if (searchState.shownChannel === cid) { searchState.newBanner = null; searchState.newSince = null }
            // Server clamps `upTo` to the channel's latest message id (same convention as `roomMenu`).
            net.markRead(cid, Number.MAX_SAFE_INTEGER)
            readTags(cid)
          }
        }
        paint()
      },
    })
    readCat.disabled = !hasUnread
    box.append(readCat)
    if (canManage) {
      box.append(
        menu.sep(),
        menu.item({
          icon: 'pencil',
          label: tr('Renommer', 'Rename'),
          run: () => openRoomWindow({ rename: { id: cat.id, name: cat.name } }),
        }),
        menu.sep(),
        menu.item({
          icon: 'trash-2',
          label: tr('Supprimer la catégorie', 'Delete category'),
          danger: true,
          run: () => {
            net.send({ t: 'category', op: 'delete', id: cat.id })
          },
        }),
      )
    }
  }
  if (anchor) menu.openFrom(anchor, fill, { tag: `cat:${catId}` })
  else menu.openAt(x, y, fill, { tag: `cat:${catId}` })
}
/** Whether the current user may delete a channel: directly from server-authoritative `channelCaps(room).delete`. */
export function canDeleteChannel(room: Channel): boolean {
  return channelCaps(room).delete
}

/** Delete a channel (voice and text channels are independent). */
export function deleteChannelNow(room: Channel): void {
  net.send({ t: 'channel', op: 'delete', id: room.id })
}

/** A room's short menu, from its ⋯ or a right click, the same as the desktop app's: join or leave its voice, open
 *  its text, mark it read (or the whole place), then its settings and, for who leads it, its moderation. */
export function roomMenu(roomId: string, x: number, y: number, anchor?: Element): void {
  const room = rooms().find((one) => one.id === roomId)
  if (!room) return
  const channel = textOf(room).channel?.id
  const anyNew = rooms().some((one) => roomIsNew(net.base, one.id) || tagCount(textOf(one).channel?.id) > 0)
  const fill = (box: HTMLElement): void => {
    if (room.kind === 'text') {
      box.append(menu.item({ icon: 'hash', label: tr('Ouvrir', 'Open'), run: () => openRoomChat(net.base, room.id) }))
    } else {
      const inThis = voice.channel === room.id && !voiceAway()
      const voiceItem = inThis
        ? menu.item({ icon: 'hang-up', label: t.leaveVoice, danger: true, run: leaveRoomVoice })
        : menu.item({ icon: 'audio-lines', label: t.joinRoomBtn, run: () => { requestJoinRoom(room.id) } })
      if (isAfk(room) && !inThis) voiceItem.disabled = true
      box.append(voiceItem)
    }
    box.append(menu.sep())
    const read = menu.item({ icon: 'check', label: t.markRead, run: () => { if (channel) { net.markRead(channel, Number.MAX_SAFE_INTEGER); readTags(channel) } paint() } })
    read.disabled = !channel || !(roomIsNew(net.base, roomId) || tagCount(channel) > 0)
    const all = menu.item({ icon: 'check', label: t.markAllRead, run: () => { net.markAllRead(); for (const one of rooms()) { const id = textOf(one).channel?.id; if (id) readTags(id) } paint() } })
    all.disabled = !anyNew
    box.append(read, all, menu.sep())
    const cutUntil = roomCutUntil(room.id)
    const notifyMode = roomNotifyOf(room.id)
    const notifyLabel = notifyMode === 'all' ? t.roomNotifyAll : notifyMode === 'mentions' ? t.roomNotifyMentions : t.roomNotifyMuted
    box.append(menu.sub({
      icon: notifyMode === 'muted' ? 'bell-off' : 'bell',
      label: `${tr('Notifications', 'Notifications')} · ${notifyLabel}`,
      title: tr('Notifications', 'Notifications'),
      build: (subBox) => {
        fillRoomNotifyItems(subBox, room.id)
      },
    }))
    if (cutUntil || notifyMode === 'muted') {
      let hint: string | undefined
      if (cutUntil) {
        const end = new Date(cutUntil)
        const sameDay = end.toDateString() === new Date().toDateString()
        hint = t.roomCutUntil(sameDay ? stamp(cutUntil) : `${end.toLocaleDateString(locale, { weekday: 'long' })} ${stamp(cutUntil)}`)
      }
      box.append(menu.item({
        icon: 'bell',
        label: tr('Réactiver les notifications', 'Unmute notifications'),
        ...(hint ? { hint } : {}),
        run: () => unmuteRoom(room.id),
      }))
    } else {
      box.append(menu.sub({
        icon: 'bell-off',
        label: tr('Couper le salon', 'Mute channel'),
        title: tr('Couper le salon', 'Mute channel'),
        build: (subBox) => {
          subBox.append(
            menu.item({ icon: 'clock', label: tr('Pendant 15 min', 'For 15 min'), run: () => setRoomNotify(room.id, 'muted', snoozeEnd('15m')) }),
            menu.item({ icon: 'clock', label: tr('Pendant 1 h', 'For 1 hour'), run: () => setRoomNotify(room.id, 'muted', snoozeEnd('1h')) }),
            menu.item({ icon: 'clock', label: tr('Pendant 8 h', 'For 8 hours'), run: () => setRoomNotify(room.id, 'muted', snoozeEnd('8h')) }),
            menu.item({ icon: 'clock', label: tr("Jusqu'à demain 8 h", 'Until tomorrow 8 AM'), run: () => setRoomNotify(room.id, 'muted', snoozeEnd('tomorrow')) }),
            menu.sep(),
            menu.item({ icon: 'bell-off', label: tr("Jusqu'à réactivation", 'Until I turn it back on'), run: () => setRoomNotify(room.id, 'muted') }),
          )
        },
      }))
    }
    box.append(menu.item({ icon: 'settings', label: tr('Réglages du salon', 'Room settings'), run: () => openRoomModal(room.id) }))
    if (!isSelfGuest() && placeCaps().manageChannels) {
      const sameKind = listedRooms().filter((c) => c.kind === room.kind)
      const sameKindIds = sameKind.map((c) => c.id)
      const pinnedLobbyId = sameKind.find((c) => channelCaps(c).permanentLobby)?.id ?? null
      const upIds = moveChannelInList(sameKindIds, room.id, 'up', pinnedLobbyId)
      const downIds = moveChannelInList(sameKindIds, room.id, 'down', pinnedLobbyId)
      const applyReorder = (nextIds: string[]): void => {
        const posMap = new Map<string, number>()
        let p = 1
        const assignKind = (k: 'text' | 'voice'): void => {
          if (k === room.kind) {
            for (const id of nextIds) posMap.set(id, p++)
            for (const c of net.channels) if (c.kind === k && !posMap.has(c.id)) posMap.set(c.id, p++)
          } else {
            for (const c of net.channels) if (c.kind === k) posMap.set(c.id, p++)
          }
        }
        assignKind('text')
        assignKind('voice')
        for (const c of net.channels) {
          const np = posMap.get(c.id)
          if (np !== undefined) c.position = np
        }
        net.send({ t: 'channel', op: 'reorder', kind: room.kind, ids: nextIds })
        paint()
      }
      if (upIds || downIds) {
        const upItem = menu.item({ icon: 'chevron-up', label: tr('Monter', 'Move up'), run: () => { if (upIds) applyReorder(upIds) } })
        upItem.disabled = !upIds
        const downItem = menu.item({ icon: 'chevron-down', label: tr('Descendre', 'Move down'), run: () => { if (downIds) applyReorder(downIds) } })
        downItem.disabled = !downIds
        box.append(upItem, downItem)
      }
      if (net.categories.length > 0 || room.categoryId) {
        const sortedCats = [...net.categories].sort((a, b) => (a.position - b.position) || a.name.localeCompare(b.name, lang))
        box.append(menu.sub({
          icon: 'folder-open',
          label: tr('Déplacer dans une catégorie', 'Move to category'),
          title: tr('Catégorie', 'Category'),
          build: (subBox) => {
            const setCat = (catId: string | null): void => {
              const target = net.channels.find((c) => c.id === room.id)
              if (target) {
                if (catId) target.categoryId = catId
                else delete target.categoryId
              }
              net.send({ t: 'channel', op: 'set_category', id: room.id, categoryId: catId })
              paint()
            }
            subBox.append(menu.item({
              icon: !room.categoryId ? 'check' : undefined,
              label: tr('Aucune catégorie', 'No category'),
              run: () => setCat(null),
            }))
            for (const cat of sortedCats) {
              subBox.append(menu.item({
                icon: room.categoryId === cat.id ? 'check' : undefined,
                label: cat.name,
                run: () => setCat(cat.id),
              }))
            }
          },
        }))
      }
      box.append(menu.item({
        icon: 'copy',
        label: tr('Dupliquer le salon', 'Duplicate channel'),
        run: () => net.send({ t: 'channel', op: 'clone', id: room.id }),
      }))
    }
    if (canEditRoomImage(room)) {
      box.append(menu.item({
        icon: 'image-plus',
        label: room.image ? t.roomChangeImage : t.roomAddImage,
        run: () => changeRoomPicture(room.id),
      }))
    }
    if (leadsRoom(room)) {
      const waiting = room.reports ?? 0
      box.append(menu.item({
        icon: 'shield',
        label: waiting ? `${t.roomTabModeration} (${waiting})` : t.roomTabModeration,
        run: () => openRoomModal(room.id, 'moderation'),
      }))
    }
    if (canDeleteChannel(room)) {
      box.append(menu.sep(), menu.item({
        icon: 'trash-2',
        label: tr('Supprimer le salon', 'Delete channel'),
        // `danger: true` enforces a 2-click confirm step in src/menu.ts (first click arms `.sure` / `t.sure`).
        danger: true,
        run: () => deleteChannelNow(room),
      }))
    }
  }
  if (anchor) menu.openFrom(anchor, fill, { tag: `room:${roomId}` })
  else menu.openAt(x, y, fill, { tag: `room:${roomId}` })
}

function fillRoomNotifyItems(box: HTMLElement, roomId: string): void {
  const cutUntil = roomCutUntil(roomId)
  const mode = roomNotifyOf(roomId)
  const isMuted = Boolean(cutUntil) || mode === 'muted'
  box.append(
    menu.item({
      icon: 'bell',
      label: t.roomNotifyAll,
      checked: !isMuted && mode === 'all',
      run: () => setRoomNotify(roomId, 'all'),
    }),
    menu.item({
      icon: 'bell',
      label: t.roomNotifyMentions,
      checked: !isMuted && mode === 'mentions',
      run: () => setRoomNotify(roomId, 'mentions'),
    }),
    menu.sep(),
  )
  if (isMuted) {
    let hint: string | undefined
    if (cutUntil) {
      const end = new Date(cutUntil)
      const sameDay = end.toDateString() === new Date().toDateString()
      hint = t.roomCutUntil(sameDay ? stamp(cutUntil) : `${end.toLocaleDateString(locale, { weekday: 'long' })} ${stamp(cutUntil)}`)
    }
    box.append(menu.item({
      icon: 'bell',
      label: tr('Réactiver les notifications', 'Unmute notifications'),
      ...(hint ? { hint } : {}),
      run: () => unmuteRoom(roomId),
    }))
  } else {
    box.append(
      menu.item({ icon: 'clock', label: tr('Pendant 15 min', 'For 15 min'), run: () => setRoomNotify(roomId, 'muted', snoozeEnd('15m')) }),
      menu.item({ icon: 'clock', label: tr('Pendant 1 h', 'For 1 hour'), run: () => setRoomNotify(roomId, 'muted', snoozeEnd('1h')) }),
      menu.item({ icon: 'clock', label: tr('Pendant 8 h', 'For 8 hours'), run: () => setRoomNotify(roomId, 'muted', snoozeEnd('8h')) }),
      menu.item({ icon: 'clock', label: tr("Jusqu'à demain 8 h", 'Until tomorrow 8 AM'), run: () => setRoomNotify(roomId, 'muted', snoozeEnd('tomorrow')) }),
      menu.item({ icon: 'bell-off', label: t.roomNotifyMuted, run: () => setRoomNotify(roomId, 'muted') }),
    )
  }
}

export function openRoomNotifyMenu(roomId: string, anchor: HTMLElement): void {
  menu.openFrom(anchor, (box) => {
    fillRoomNotifyItems(box, roomId)
  }, { tag: `roomnotify:${roomId}`, ariaLabel: tr('Notifications', 'Notifications') })
}

document.addEventListener('contextmenu', (event) => {
  const target = event.target as Element
  // Keep native Copy / Paste / Cut on text inputs and active desktop text selections outside custom menu items!
  if (target.closest('input, textarea, [contenteditable="true"]')) return
  const onMessage = Boolean(target.closest('.lines p[data-message]'))
  if (thumb && onMessage) {
    try { getSelection()?.removeAllRanges() } catch { /* ignore */ }
  } else {
    const sel = getSelection()?.toString().trim()
    if (sel && !target.closest('.p[data-id], .stage-seat[data-id], [data-friend], [data-own], #screenview .tile')) return
  }
  if (menuFor(target, event.clientX, event.clientY)) {
    event.preventDefault()
  } else {
    closeMenu()
  }
})

// Universal touch / pen long-press -> opens the mobile Bottom Action Sheet on any item!
bindLongPress(document, (target, x, y) => menuFor(target, x, y))
