import { roomIcon } from './room-icon'
/** The column of rooms. */
import { nicknamesSig } from '../friends/nicknames'
import { spaceSlug } from '../../../../shared/spaces'
import type { Channel } from '../../../../shared/protocol'
import { isEventUpcomingOrLive } from '../../../../shared/protocol'
import { outranks } from '../../../../shared/roles'
import { icon } from '../../icons'
import { glyphButton, iconTextButton } from '../../buttons'
import { rooftopEmojiNode, setEmojiText } from '../../runtime/emoji-sprites'
import { t, lang } from '../../words'
import { win } from '../../scene'
import { $, addresses, kept, make, net, voice, voiceNet } from '../core'
import { shell } from '../shell'
import {
  applySurfaceScroll,
  captureSurfaceScroll,
  enterSurfaceScroll,
  normalizeScrollServerKey,
} from '../shell/viewport-scroll'
import {
  accountState, buildUserDock, categoryMenu, cbFriendSearch, cbFriendsPart, channelCaps, closeMenu,
  collapsedCategories, conversation, copyInvite, face, friendsState, home, iconButton, inboxState,
  inVoiceHere, inviteLink, listedRooms, marksOn, me, menu, myPhoto, myStatus, navigationState, online,
  openRoomChat, openRoomWindow, openEventsModal, openSpaceMenu, paint, placeCaps, placeChildren, requestJoinRoom, resolveAvatarUrl, roomIsNew, roomMembers,
  roomMenu, roomModalState, roomNote, roomNotifyOf, roomPeopleState, roomPicture, roomsListSig, roomVoiceTimerStart, searchState,
  serverCardBanner, serverCardBody, serverCardLogo, serverCardSig, shownRoomId, sidebarState, stampVoiceTimer, tagCount, textOf, tr, userDockSig, wantRoutePush,
} from '../index'

/** Cached persistent contact-book regions so channel/DM switches never tear down server banner, logo, or user dock. */
let cbTopSig = ''
let cbTopEls: HTMLElement[] = []
let cbListSig = ''
let cbListStructSig = ''
let cbScrollEl: HTMLElement | null = null
let cbDockSig = ''
let cbDockEl: HTMLElement | null = null

/** The left column of the big window: the rooms or the friends, one's voice, oneself. */
export function paintContactBook(visible: boolean): void {
  const host = $('#contactbook')
  host.setAttribute('aria-label', t.cbLabel)
  host.hidden = !visible
  if (!visible) {
    if (!accountState.inside && (roomModalState.contactBookSig || cbTopEls.length || cbScrollEl || cbDockEl)) {
      roomModalState.contactBookSig = ''
      cbTopSig = ''
      cbTopEls = []
      cbListSig = ''
      cbListStructSig = ''
      cbScrollEl = null
      cbDockSig = ''
      cbDockEl = null
      host.replaceChildren()
    }
    return
  }

  const self = me()
  const myName = self?.name ?? kept.get('rooftop.name') ?? ''
  const st = myStatus()
  const mood = home.mood
  const myPic = myPhoto()
  const conv = conversation()
  const micShownOff = (voice.channel || voice.call) ? voice.muted || voice.deafened : !navigationState.micOn
  const headShownOff = (voice.channel || voice.call) ? voice.deafened : navigationState.headOff

  const activeSlug = spaceSlug(addresses.front, net.base)
  const activeSpace = activeSlug ? home.spaces.find((s) => s.slug === activeSlug) : undefined
  const showServerCard = inboxState.tab === 'community' && (online() || !!net.info || !!activeSpace)
  const voiceChanName = voice.call
    ? (home.friends.get(voice.call)?.name ?? '')
    : (voice.channel ? (voiceNet.channels.find((c) => c.id === voice.channel)?.name ?? net.channels.find((c) => c.id === voice.channel)?.name ?? '') : '')
  const activeRoomId = shownRoomId() ?? ''
  const srvOpen = showServerCard && online() && menu.open && menu.tag === 'space:head'
  const topSig = showServerCard
    ? JSON.stringify([lang, activeSlug, online(), srvOpen, net.info?.name ?? activeSpace?.name ?? 'Rooftop', net.info?.open ?? null, net.info?.access ?? activeSpace?.access ?? '', net.info?.invitation ?? null, serverCardSig()])
    : ''
  const dockSig = JSON.stringify([lang, voiceNet.base, voiceChanName, myName, myPic ?? '', st, mood, voice.channel ?? '', voice.call ?? '', micShownOff, headShownOff, userDockSig()])
  const listStructSig = JSON.stringify([
    lang,
    inboxState.tab,
    net.base,
    online(),
    voice.channel ?? '',
    voice.call ?? '',
    roomModalState.cbAddFriendOpen,
    roomModalState.cbSortMode,
    cbFriendSearch,
    roomNote,
    friendsState.friendNote,
    home.version,
    nicknamesSig(),
    marksOn(),
    inboxState.tab === 'community' && online() ? roomsListSig() : '',
  ])
  const listSig = `${listStructSig}|${searchState.readRoom ?? ''}|${conv ?? ''}|${activeRoomId}`
  const sig = `${topSig}##${listSig}##${dockSig}`
  if (sig === roomModalState.contactBookSig) return
  roomModalState.contactBookSig = sig

  const nextScrollScope = inboxState.tab === 'friends'
    ? 'friends'
    : `server:${normalizeScrollServerKey(net.base || activeSlug || '')}`

  if (topSig !== cbTopSig) {
    cbTopSig = topSig
    const nextTop: HTMLElement[] = []
    if (showServerCard) {
      const isOnline = online()
      const srvHead = make('div', `cb-srv-head${isOnline ? ' clickable' : ''}${srvOpen ? ' open' : ''}`)
      const titleWrap = make('div', 'cb-srv-title-wrap')
      const srvTitle = make('span', 'cb-srv-title')
      setEmojiText(srvTitle, net.info?.name ?? activeSpace?.name ?? 'Rooftop')
      titleWrap.append(serverCardLogo(), srvTitle)
      const isPrivate = net.info
        ? (!net.info.open && (net.info.access === 'private' || (net.info.access === undefined && net.info.invitation !== false)))
        : activeSpace?.access === 'private'
      if (isPrivate) {
        const lock = make('i', 'cb-srv-lock')
        lock.innerHTML = icon('lock')
        titleWrap.append(lock)
      }
      srvHead.append(titleWrap)
      const srvActs = make('div', 'cb-srv-acts')
      const invBtn = glyphButton('b b-quiet b-icon b-sm cb-srv-act', 'user-plus', tr('Copier le lien d\'invitation', 'Copy invite link'), (ev) => { ev.stopPropagation(); if (online()) copyInvite(invBtn, t.copyLink, inviteLink()) })
      invBtn.disabled = !isOnline
      srvActs.append(invBtn)
      const swBtn = make('button', `b b-quiet b-icon b-sm${srvOpen ? ' open' : ''}`) as HTMLButtonElement
      swBtn.type = 'button'
      swBtn.id = 'spacename'
      swBtn.disabled = !isOnline
      swBtn.setAttribute('aria-haspopup', 'menu')
      swBtn.setAttribute('aria-expanded', String(srvOpen))
      iconButton(swBtn, srvOpen ? 'chevron-up' : 'chevron-down', tr('Menu du serveur', 'Server menu'))
      const toggleHeadMenu = (ev: MouseEvent): void => {
        ev.stopPropagation()
        if (!online()) return
        if (menu.open && menu.tag === 'space:head') closeMenu()
        else openSpaceMenu(srvHead, activeSlug, 'space:head')
      }
      swBtn.addEventListener('click', toggleHeadMenu)
      titleWrap.append(swBtn)
      srvHead.addEventListener('click', toggleHeadMenu)
      srvHead.addEventListener('contextmenu', (ev) => { ev.preventDefault(); ev.stopPropagation(); if (online()) openSpaceMenu({ x: ev.clientX, y: ev.clientY }, activeSlug) })
      srvHead.append(srvActs)
      const banner = serverCardBanner()
      if (banner) nextTop.push(banner)
      nextTop.push(srvHead)
      if (net.info) nextTop.push(serverCardBody())
    }
    cbTopEls = nextTop
  }

  let focused: { id: string; at: readonly [number, number] } | null = null
  let scrollNeedsApply = false
  let targetScroll = 0

  if (listSig !== cbListSig || !cbScrollEl) {
    // Fast path: clicking another visible channel in the same server toggles `.on` in place
    // with zero DOM teardown or scroll reset.
    const canToggleRoomInPlace = inboxState.tab === 'community'
      && !conv
      && listStructSig === cbListStructSig
      && cbScrollEl !== null
      && cbScrollEl.dataset.scrollScope === nextScrollScope
      && (!activeRoomId || cbScrollEl.querySelector(`.cb-room[data-cb-room="${CSS.escape(activeRoomId)}"]`) !== null)
      && collapsedCategories.size === 0
    if (canToggleRoomInPlace && cbScrollEl) {
      cbScrollEl.querySelectorAll<HTMLElement>('.cb-room[data-cb-room]').forEach((row) => {
        const isOpen = row.dataset.cbRoom === activeRoomId
        row.classList.toggle('on', isOpen)
        if (isOpen) row.classList.remove('unread')
      })
      cbListSig = listSig
    } else {
      const prevScrollEl = cbScrollEl ?? host.querySelector<HTMLElement>('.cb-scroll')
      const prevScrollScope = prevScrollEl?.dataset.scrollScope ?? ''
      if (prevScrollEl && prevScrollScope) {
        captureSurfaceScroll('contactbook', prevScrollScope, prevScrollEl)
      }
      targetScroll = enterSurfaceScroll('contactbook', nextScrollScope)
      const activeInput = document.activeElement instanceof HTMLInputElement && host.contains(document.activeElement) && document.activeElement.id ? document.activeElement : null
      focused = activeInput ? { id: activeInput.id, at: [activeInput.selectionStart ?? activeInput.value.length, activeInput.selectionEnd ?? activeInput.value.length] as const } : null

      const scroll = make('div', 'cb-scroll')
      scroll.dataset.scrollScope = nextScrollScope
      scroll.addEventListener('scroll', () => {
        captureSurfaceScroll('contactbook', nextScrollScope, scroll)
      }, { passive: true })
      if (inboxState.tab === 'friends') scroll.append(cbFriendsPart(conv))
      else scroll.append(cbRoomsPart())
      cbScrollEl = scroll
      cbListSig = listSig
      cbListStructSig = listStructSig
      scrollNeedsApply = true
    }
  }

  if (dockSig !== cbDockSig || !cbDockEl) {
    cbDockSig = dockSig
    cbDockEl = buildUserDock()
  }

  const children: HTMLElement[] = [...cbTopEls, cbScrollEl, cbDockEl]
  placeChildren(host, children)
  if (scrollNeedsApply && cbScrollEl) {
    applySurfaceScroll(cbScrollEl, targetScroll)
  }
  if (focused) {
    const inp = host.querySelector<HTMLInputElement>(`#${focused.id}`)
    if (inp) {
      inp.focus({ preventScroll: true })
      inp.setSelectionRange(focused.at[0], focused.at[1])
    }
  }
}

/** The rooms of the place, each with who is in voice there: one click reads it, the ⋯ is its settings. */
let draggedChannel: { id: string; kind: 'text' | 'voice' } | null = null
let draggedMember: { id: string; fromChannel: string } | null = null
let draggedCategoryId: string | null = null

function reorderChannelIds(current: string[], draggedId: string, targetId: string, insertBefore: boolean): string[] | null {
  if (draggedId === targetId) return null
  const from = current.indexOf(draggedId)
  if (from < 0) return null
  const next = current.slice()
  next.splice(from, 1)
  const targetIdx = next.indexOf(targetId)
  if (targetIdx < 0) return null
  next.splice(insertBefore ? targetIdx : targetIdx + 1, 0, draggedId)
  if (next.every((id, i) => id === current[i])) return null
  return next
}

function cbRoomsPart(): HTMLElement {
  const sec = make('section', 'cb-sec cb-rooms')
  const canAdd = placeCaps().manageChannels
  const canAddText = canAdd
  const canReorder = canAdd
  if (roomNote) sec.append(make('p', 'cb-err', roomNote))
  const shownId = shownRoomId()
  const list = make('div', 'cb-room-list')
  const allListed = listedRooms()
  const nowMs = Date.now()
  const upcomingEvents = net.events.filter((e) => isEventUpcomingOrLive(e, nowMs))
  const hasLiveEvent = upcomingEvents.some((e) => e.status === 'live')
  const eventsBtn = make('button', `cb-events-btn${hasLiveEvent ? ' live' : ''}`) as HTMLButtonElement
  eventsBtn.type = 'button'
  eventsBtn.dataset.feature = 'space.events'
  const evIco = make('span', 'cb-events-ico')
  evIco.append(rooftopEmojiNode(hasLiveEvent ? '🔴' : '📅', 'cb-events-emoji'))
  eventsBtn.append(evIco, make('span', 'cb-events-label', tr('Événements', 'Events')))
  if (hasLiveEvent) {
    eventsBtn.append(make('span', 'cb-events-badge', tr('En cours', 'Live')))
  } else if (upcomingEvents.length > 0) {
    eventsBtn.append(make('span', 'cb-events-badge', String(upcomingEvents.length)))
  }
  eventsBtn.addEventListener('click', () => openEventsModal())
  list.append(eventsBtn)
  const enterVoice = (id: string) => {
    wantRoutePush()
    if (inVoiceHere(id)) {
      shell.closeHome()
      searchState.readRoom = null
      roomPeopleState.browseHall = false
      paint()
    } else requestJoinRoom(id)
  }
  const sortedCats = [...net.categories].sort((a, b) => (a.position - b.position) || a.name.localeCompare(b.name, lang))
  const validCatIds = new Set(sortedCats.map((c) => c.id))
  const textList = allListed.filter((r) => r.kind === 'text')
  const voiceList = allListed.filter((r) => r.kind === 'voice')
  const uncatTextList = textList.filter((r) => !r.categoryId || !validCatIds.has(r.categoryId))
  const uncatVoiceList = voiceList.filter((r) => !r.categoryId || !validCatIds.has(r.categoryId))
  const setChannelCategoryLocal = (channelId: string, catId: string | null): void => {
    const target = net.channels.find((c) => c.id === channelId)
    if (!target) return
    if ((target.categoryId ?? null) === catId) return
    if (catId) target.categoryId = catId
    else delete target.categoryId
    net.send({ t: 'channel', op: 'set_category', id: channelId, categoryId: catId })
    paint()
  }
  const bindCategoryDrop = (el: HTMLElement, targetCatId: string | null, acceptKind?: 'text' | 'voice'): void => {
    if (!canReorder) return
    if (targetCatId) {
      el.draggable = true
      el.addEventListener('dragstart', (ev) => {
        if ((ev.target as Element | null)?.closest('button, input')) return
        draggedCategoryId = targetCatId
        draggedChannel = null
        draggedMember = null
        el.classList.add('dragging')
        if (ev.dataTransfer) {
          ev.dataTransfer.effectAllowed = 'move'
          ev.dataTransfer.setData('text/plain', targetCatId)
        }
      })
      el.addEventListener('dragend', () => {
        draggedCategoryId = null
        el.classList.remove('dragging')
        list.querySelectorAll('.drop-before,.drop-after,.drop-into').forEach((n) => n.classList.remove('drop-before', 'drop-after', 'drop-into'))
      })
    }
    el.addEventListener('dragover', (ev) => {
      if (draggedCategoryId && targetCatId && draggedCategoryId !== targetCatId) {
        ev.preventDefault()
        if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'move'
        const rect = el.getBoundingClientRect()
        const before = ev.clientY < rect.top + rect.height / 2
        el.classList.toggle('drop-before', before)
        el.classList.toggle('drop-after', !before)
        return
      }
      if (!draggedChannel) return
      ev.preventDefault()
      if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'move'
      el.classList.add('drop-into')
    })
    el.addEventListener('dragleave', () => {
      el.classList.remove('drop-into', 'drop-before', 'drop-after')
    })
    el.addEventListener('drop', (ev) => {
      if (draggedCategoryId && targetCatId && draggedCategoryId !== targetCatId) {
        ev.preventDefault()
        const rect = el.getBoundingClientRect()
        const before = ev.clientY < rect.top + rect.height / 2
        const draggedId = draggedCategoryId
        draggedCategoryId = null
        el.classList.remove('drop-before', 'drop-after')
        const curIds = sortedCats.map((c) => c.id)
        const nextIds = reorderChannelIds(curIds, draggedId, targetCatId, before)
        if (!nextIds) return
        nextIds.forEach((cid, idx) => {
          const c = net.categories.find((x) => x.id === cid)
          if (c) c.position = idx + 1
        })
        net.send({ t: 'category', op: 'reorder', ids: nextIds })
        paint()
        return
      }
      if (!draggedChannel) return
      ev.preventDefault()
      el.classList.remove('drop-into')
      const dragged = draggedChannel
      draggedChannel = null
      setChannelCategoryLocal(dragged.id, targetCatId)
      if (!targetCatId && acceptKind) {
        const targetFirst = acceptKind === 'text' ? uncatTextList[0] : uncatVoiceList[0]
        if (targetFirst && targetFirst.id !== dragged.id) {
          const curAll = allListed.map((c) => c.id)
          const nextAll = reorderChannelIds(curAll, dragged.id, targetFirst.id, true)
          if (nextAll) {
            nextAll.forEach((id, i) => {
              const ch = net.channels.find((c) => c.id === id)
              if (ch) ch.position = i + 1
            })
            net.send({ t: 'channel', op: 'reorder', kind: 'all', ids: nextAll })
            paint()
          }
        }
      }
    })
  }
  const isRoomVisibleWhenCollapsed = (room: Channel): boolean => {
    const isText = room.kind === 'text'
    const open = inboxState.tab === 'community' && !conversation() && shownId === room.id
    if (open) return true
    if (!isText) {
      if (inVoiceHere(room.id)) return true
      if (roomMembers(room.id).length > 0) return true
    }
    if (roomNotifyOf(room.id) === 'muted') return false
    const paired = textOf(room)
    const ownTextId = isText ? room.id : (paired.own ? paired.channel?.id : undefined)
    if (marksOn() && (roomIsNew(net.base, room.id) || (ownTextId ? tagCount(ownTextId) > 0 : false))) return true
    return false
  }
  const makeCat = (
    label: string,
    collapsed: boolean,
    onToggle: () => void,
    allowAdd: boolean,
    textKind: boolean,
    customCatId: string | null = null,
  ): HTMLElement => {
    const cat = make('div', 'cb-cat')
    if (customCatId) cat.dataset.cbCat = customCatId
    const tog = make('button', 'go cb-cat-toggle') as HTMLButtonElement
    tog.type = 'button'
    tog.innerHTML = `${icon(collapsed ? 'chevron-right' : 'chevron-down')}<span></span>`
    setEmojiText(tog.lastElementChild as HTMLElement, label)
    tog.addEventListener('click', onToggle)
    cat.append(tog)
    const acts = make('div', 'cb-cat-acts')
    if (allowAdd) {
      const says = customCatId
        ? tr('Créer un salon dans la catégorie', 'Create channel in category')
        : textKind ? tr('Créer un salon texte', 'Create text channel') : tr('Créer un salon vocal', 'Create voice channel')
      const p = glyphButton('go cb-cat-plus', 'plus', says, () => {
        openRoomWindow({ kind: textKind ? 'text' : 'voice', categoryId: customCatId })
      })
      acts.append(p)
    }
    if (customCatId && canReorder) {
      const more = glyphButton('go cb-cat-plus cb-cat-more', 'more', tr('Gérer la catégorie', 'Manage category'), (ev) => { ev.stopPropagation(); categoryMenu(customCatId, 0, 0, more) })
      acts.append(more)
    }
    if (acts.childElementCount) cat.append(acts)
    bindCategoryDrop(cat, customCatId, customCatId ? undefined : (textKind ? 'text' : 'voice'))
    return cat
  }
  // One's friends first, as on the desktop app.
  const friendNames = new Set([...home.friends.values()].map((f) => f.name.toLowerCase()))
  const appendRoom = (room: Channel): void => {
    const isText = room.kind === 'text'
    const here = isText ? [] : roomMembers(room.id).sort((a, b) => Number(friendNames.has(b.name.toLowerCase())) - Number(friendNames.has(a.name.toLowerCase())) || a.name.localeCompare(b.name, lang))
    const open = inboxState.tab === 'community' && !conversation() && shownId === room.id
    const readingChat = open && (isText || !win.classList.contains('chat-closed'))
    const live = !isText && inVoiceHere(room.id)
    const muted = roomNotifyOf(room.id) === 'muted'
    const pairedInfo = isText ? { channel: room, own: true } : textOf(room)
    const ownTextId = isText ? room.id : (pairedInfo.own ? pairedInfo.channel?.id : undefined)
    const tags = marksOn() && !muted && ownTextId ? tagCount(ownTextId) : 0
    const fresh = marksOn() && !readingChat && !muted && (roomIsNew(net.base, room.id) || tags > 0)
    const row = make('div', `cb-room${open ? ' on' : ''}${live ? ' live' : ''}${fresh ? ' unread' : ''}${muted ? ' muted' : ''}${isText ? ' text-only' : ''}`)
    row.dataset.cbRoom = room.id
    if (!isText) {
      row.addEventListener('dragover', (ev) => {
        if (!draggedMember || draggedMember.fromChannel === room.id) return
        const selfM = me()
        const targetM = net.members.get(draggedMember.id)
        const fromCh = net.channels.find((c) => c.id === draggedMember!.fromChannel)
        const canDropMember = draggedMember.id === net.me
          || (selfM && targetM && outranks(room, selfM, targetM, net.roles) && (!fromCh || outranks(fromCh, selfM, targetM, net.roles)))
        if (!canDropMember) return
        ev.preventDefault()
        if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'move'
        row.classList.add('drop-into')
      })
      row.addEventListener('dragleave', () => {
        if (draggedMember) row.classList.remove('drop-into')
      })
      row.addEventListener('drop', (ev) => {
        if (!draggedMember || draggedMember.fromChannel === room.id) return
        ev.preventDefault()
        row.classList.remove('drop-into')
        const mv = draggedMember
        draggedMember = null
        if (mv.id === net.me) {
          requestJoinRoom(room.id)
        } else {
          net.send({ t: 'move', member: mv.id, channel: room.id })
        }
      })
    }
    if (canReorder) {
      const isPinnedLobby = channelCaps(room).permanentLobby
      if (!isPinnedLobby) {
        row.draggable = true
        row.addEventListener('dragstart', (ev) => {
          draggedChannel = { id: room.id, kind: room.kind }
          draggedMember = null
          draggedCategoryId = null
          row.classList.add('dragging')
          if (ev.dataTransfer) {
            ev.dataTransfer.effectAllowed = 'move'
            ev.dataTransfer.setData('text/plain', room.id)
          }
        })
        row.addEventListener('dragend', () => {
          draggedChannel = null
          row.classList.remove('dragging')
          list.querySelectorAll('.drop-before,.drop-after,.drop-into').forEach((el) => el.classList.remove('drop-before', 'drop-after', 'drop-into'))
        })
      }
      row.addEventListener('dragover', (ev) => {
        if (!draggedChannel || draggedChannel.id === room.id) return
        ev.preventDefault()
        if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'move'
        const rect = row.getBoundingClientRect()
        const before = !isPinnedLobby && ev.clientY < rect.top + rect.height / 2
        row.classList.toggle('drop-before', before)
        row.classList.toggle('drop-after', !before)
      })
      row.addEventListener('dragleave', () => {
        row.classList.remove('drop-before', 'drop-after', 'drop-into')
      })
      row.addEventListener('drop', (ev) => {
        if (!draggedChannel || draggedChannel.id === room.id) return
        const targetCat = room.categoryId && validCatIds.has(room.categoryId) ? room.categoryId : null
        ev.preventDefault()
        const rect = row.getBoundingClientRect()
        const before = !isPinnedLobby && ev.clientY < rect.top + rect.height / 2
        const dragged = draggedChannel
        draggedChannel = null
        row.classList.remove('drop-before', 'drop-after')
        const draggedCh = net.channels.find((c) => c.id === dragged.id)
        if (draggedCh && (draggedCh.categoryId ?? null) !== targetCat) {
          if (targetCat) draggedCh.categoryId = targetCat
          else delete draggedCh.categoryId
          net.send({ t: 'channel', op: 'set_category', id: dragged.id, categoryId: targetCat })
        }
        const curIds = allListed.map((c) => c.id)
        let nextIds = reorderChannelIds(curIds, dragged.id, room.id, before)
        if (!nextIds) { paint(); return }
        if (net.info?.open) {
          const lobby = voiceList.find((c) => channelCaps(c).permanentLobby)
          if (lobby) {
            const voiceSet = new Set(voiceList.map((c) => c.id))
            const filtered = nextIds.filter((x) => x !== lobby.id)
            const firstVoiceIdx = filtered.findIndex((x) => voiceSet.has(x))
            if (firstVoiceIdx >= 0) filtered.splice(firstVoiceIdx, 0, lobby.id)
            else filtered.push(lobby.id)
            nextIds = filtered
            if (nextIds.every((id, i) => id === curIds[i])) { paint(); return }
          }
        }
        const posMap = new Map<string, number>()
        let p = 1
        for (const id of nextIds) posMap.set(id, p++)
        for (const c of net.channels) if (!posMap.has(c.id)) posMap.set(c.id, p++)
        for (const c of net.channels) {
          const np = posMap.get(c.id)
          if (np !== undefined) c.position = np
        }
        net.send({ t: 'channel', op: 'reorder', kind: 'all', ids: nextIds })
        paint()
      })
    }
    const go = make('button', 'go b b-row cb-room-go')
    go.type = 'button'
    go.title = room.topic || room.name
    const typeIco = make('i', 'cb-room-ico')
    typeIco.innerHTML = icon(roomIcon(room, net.info, false))
    const pic = room.image ? roomPicture(net.file(room.image)) : null
    const nameWrap = make('span', 'cb-room-name-wrap')
    const rName = make('span', 'cb-room-name')
    setEmojiText(rName, room.name)
    if (pic) nameWrap.append(pic, rName)
    else nameWrap.append(rName)
    go.append(typeIco, nameWrap)
    if (muted && isText) {
      const mutIco = make('i', 'cb-room-muted')
      mutIco.innerHTML = icon('bell-off')
      go.append(mutIco)
    }
    if (tags) go.append(make('i', 'cb-room-dot tagged', tags > 99 ? '99+' : String(tags)))
    else if (!isText && here.length > 0) {
      const startedAt = roomVoiceTimerStart(room, here.length)
      if (startedAt !== null) {
        const timerEl = make('span', `cb-room-timer${live ? ' live' : ''}`)
        timerEl.title = tr('Durée de la session vocale', 'Voice session duration')
        stampVoiceTimer(timerEl, startedAt)
        go.append(timerEl)
      } else go.append(make('span', 'cb-room-cnt', String(here.length)))
    }
    go.addEventListener('click', () => {
      if (isText) openRoomChat(net.base, room.id)
      else enterVoice(room.id)
    })
    const more = make('button', 'b b-quiet b-icon b-sm cb-room-more')
    more.type = 'button'
    iconButton(more, 'more', tr('Gérer le salon', 'Manage room'))
    more.addEventListener('click', (ev) => { ev.stopPropagation(); roomMenu(room.id, 0, 0, more) })
    row.append(go, more)
    list.append(row)
    const selfMember = me()
    for (const member of here) {
      const who = make('button', `go b b-row cb-room-person${member.voice?.muted || member.voice?.deafened ? ' hushed' : ''}`)
      who.type = 'button'
      who.dataset.cbPerson = member.id
      const canDragMember = member.id === net.me || Boolean(selfMember && outranks(room, selfMember, member, net.roles))
      if (canDragMember) {
        who.draggable = true
        who.addEventListener('dragstart', (ev) => {
          draggedMember = { id: member.id, fromChannel: room.id }
          draggedChannel = null
          draggedCategoryId = null
          who.classList.add('dragging')
          if (ev.dataTransfer) {
            ev.dataTransfer.effectAllowed = 'move'
            ev.dataTransfer.setData('text/plain', member.id)
          }
        })
        who.addEventListener('dragend', () => {
          draggedMember = null
          who.classList.remove('dragging')
          list.querySelectorAll('.drop-into').forEach((el) => el.classList.remove('drop-into'))
        })
      }
      who.append(face(member.name, resolveAvatarUrl(member.avatar, 'server'), 'round'), make('span', 'cb-room-pname', member.name))
      if (member.voice?.serverDeafened) {
        const srvIcon = make('i', 'cb-srv-deaf')
        srvIcon.innerHTML = icon('headphone-off')
        srvIcon.title = t.roomDeafenUser
        who.append(srvIcon)
      }
      if (member.voice?.screen) {
        who.append(make('span', 'cb-pill live', 'LIVE'))
        attachStreamHoverPreview(who, room.id, member.id, member.name)
      }
      list.append(who)
    }
  }
  const showDefaultHeaders = sortedCats.length === 0
  const uncatAll = allListed.filter((r) => !r.categoryId || !validCatIds.has(r.categoryId))
  const voiceFirst = uncatVoiceList.length > 0 && uncatTextList.length > 0 && uncatVoiceList[0]!.position < uncatTextList[0]!.position
  const appendTextSection = (): void => {
    if (uncatTextList.length || canAddText) {
      list.append(makeCat(tr('SALONS TEXTE', 'TEXT CHANNELS'), sidebarState.spaceTextCollapsed, () => { sidebarState.spaceTextCollapsed = !sidebarState.spaceTextCollapsed; paint() }, canAddText, true, null))
      for (const r of uncatTextList) if (!sidebarState.spaceTextCollapsed || isRoomVisibleWhenCollapsed(r)) appendRoom(r)
    }
  }
  const appendVoiceSection = (): void => {
    list.append(makeCat(tr('SALONS VOCAUX', 'VOICE CHANNELS'), sidebarState.spaceVoiceCollapsed, () => { sidebarState.spaceVoiceCollapsed = !sidebarState.spaceVoiceCollapsed; paint() }, canAdd, false, null))
    for (const r of uncatVoiceList) if (!sidebarState.spaceVoiceCollapsed || isRoomVisibleWhenCollapsed(r)) appendRoom(r)
  }
  if (showDefaultHeaders) {
    if (voiceFirst) {
      appendVoiceSection()
      appendTextSection()
    } else {
      appendTextSection()
      appendVoiceSection()
    }
  } else {
    for (const r of uncatAll) appendRoom(r)
  }
  for (const cat of sortedCats) {
    const collapsed = collapsedCategories.has(cat.id)
    const catRooms = allListed.filter((r) => r.categoryId === cat.id)
    const isVoiceCat = (catRooms.length > 0 && catRooms.every((r) => r.kind === 'voice')) || /\b(?:voc|voice|vocal|vocaux)\b/i.test(cat.name)
    const allowCatAdd = canAddText || (canAdd && isVoiceCat)
    list.append(makeCat(
      cat.name,
      collapsed,
      () => {
        if (collapsedCategories.has(cat.id)) collapsedCategories.delete(cat.id)
        else collapsedCategories.add(cat.id)
        paint()
      },
      allowCatAdd,
      canAddText && !isVoiceCat,
      cat.id,
    ))
    for (const r of catRooms) if (!collapsed || isRoomVisibleWhenCollapsed(r)) appendRoom(r)
  }
  sec.append(list)
  if (canAdd && !canAddText && sortedCats.length > 0) {
    const add = iconTextButton('b b-quiet b-sm cb-room-add', 'plus', t.addRoom, () => openRoomWindow())
    sec.append(add)
  }
  return sec
}
export type OnboardingChoiceAction = 'shown' | 'quick_voice' | 'quick_voice_ready' | 'joined' | 'directory_join' | 'created' | 'explore' | 'selfhost' | 'skipped' | 'error'

const streamHoverCache = new Map<string, { url: string; at: number }>()
let streamHoverEl: HTMLElement | null = null
let streamHoverTimer: ReturnType<typeof setTimeout> | null = null
let streamHoverKey = ''

function hideStreamHoverPreview(): void {
  if (streamHoverTimer) { clearTimeout(streamHoverTimer); streamHoverTimer = null }
  streamHoverKey = ''
  if (streamHoverEl) { streamHoverEl.remove(); streamHoverEl = null }
}

function attachStreamHoverPreview(row: HTMLElement, channelId: string, memberId: string, name: string): void {
  const key = `${channelId}:${memberId}`
  row.addEventListener('mouseenter', () => {
    if (streamHoverTimer) clearTimeout(streamHoverTimer)
    streamHoverTimer = setTimeout(() => {
      streamHoverTimer = null
      hideStreamHoverPreview()
      streamHoverKey = key
      const rect = row.getBoundingClientRect()
      const card = make('div', 'stream-hover-card')
      const stage = make('div', 'stream-hover-stage')
      const badge = make('span', 'stream-hover-badge', 'LIVE')
      const empty = make('span', 'stream-hover-empty', tr('Aperçu du stream…', 'Stream preview…'))
      stage.append(empty, badge)
      const foot = make('div', 'stream-hover-foot')
      foot.append(make('b', '', name), make('small', '', tr('En direct', 'Live now')))
      card.append(stage, foot)
      const top = Math.max(12, Math.min(window.innerHeight - 190, rect.top - 40))
      const left = Math.min(window.innerWidth - 260, rect.right + 10)
      card.style.top = `${Math.round(top)}px`
      card.style.left = `${Math.round(left)}px`
      document.body.append(card)
      streamHoverEl = card

      const showUrl = (imgUrl: string): void => {
        if (streamHoverKey !== key || !card.isConnected) return
        const img = document.createElement('img')
        img.src = imgUrl
        img.alt = name
        stage.replaceChildren(img, badge)
      }
      const cached = streamHoverCache.get(key)
      if (cached && Date.now() - cached.at < 10_000) {
        showUrl(cached.url)
        return
      }
      void net.fetchStreamPreview(channelId, memberId).then((blob) => {
        if (!blob) return
        const prev = streamHoverCache.get(key)
        if (prev) URL.revokeObjectURL(prev.url)
        const objUrl = URL.createObjectURL(blob)
        streamHoverCache.set(key, { url: objUrl, at: Date.now() })
        if (streamHoverCache.size > 32) {
          const oldest = streamHoverCache.keys().next().value
          if (oldest) {
            const old = streamHoverCache.get(oldest)
            if (old) URL.revokeObjectURL(old.url)
            streamHoverCache.delete(oldest)
          }
        }
        showUrl(objUrl)
      })
    }, 160)
  })
  row.addEventListener('mouseleave', hideStreamHoverPreview)
  row.addEventListener('click', hideStreamHoverPreview)
}
