/** Window sizes and every press on the page. */
import { spaceSlug } from '../../../shared/spaces'
import { type Channel } from '../../../shared/protocol'
import { formatFilterValue } from '../../../shared/search'
import { exitTileFullscreen, isTileFullscreen } from './voice/screens'
import { t, lang } from '../words'
import { win } from '../scene'
import { $, addresses, kept, make, net, rooftop, saveAttachment, viewer, voice } from './core'
import { shell } from './shell'
import { resolveRoomBack } from './shell/mobile-nav'
import {
  accountState, atHome, boardMode, callIn, callSeatMenu, cameraState,
  canPreviewFile, closeBoard, closeComposerDrawer, closeDm, closeInbox, closeMenu, closeRoomModal, closeSearch,
  closeSotaModal, closeSwitch, COLUMN_HIDDEN_PREF, conversation, copyInvite, disconnect, DM_INFO_PREF,
  dmInfoOpenNow, dmInviteRoomMenu, dockHeadMenu, dockMicMenu, dockToolsMenu, feedbackUi, followLink, friendMenu,
  goToFriend, goToRoom, hangUp, hasRealFriends, hasSpaceRail, heroOf, home, inboxOpen, inboxState, inviteMenu, discoverPanel, lootPanel,
  isAfk, isRoomPinned, isStreamerLive, joiningState, leavePrefs, leaveRoomVoice, MEMBERS_PANEL_PREF, menu, menuFor, myRoom,
  navigationState, notesOpen, online, openConnectionInfoMenu, openDm, openLarge, openProfileCard, openRoomModal, openRoomNotifyMenu, openRoomWindow, openSearch,
  openSpaceMenu, openStatusMenu, openSwitch, paint, paintLines, paintSettings, paintUpdate,
  personMenu, popoutStream, qualityMenu, recUi, requestJoinRoom, resolveAvatarUrl, roomLink, roomMembers,
  roomPeopleState, rooms, roomStageState, screensState, searchField, searchPop, searchState,
  sendInviteTo, serverSettings, setBigStream, setHero, setNotes, setTab, settingsControlsState,
  setWatching, shared, shownRoomId, sidebarState, sizeSayInput, sotaModalMode, startShare, streamPopouts,
  switchPop, textOf, toggleCamera, toggleHeadControl, toggleMicControl, togglePinCam, toggleRoomPin,
  togglePins, toggleRoomTranslate, toggleTileFullscreen, toHome, toPlace, tr, translateScopeKey, triggerStreamClip, triggerSwitchShare,
  voiceAway, watchUi, withOwnText,
} from './index'

// ---- the two sizes, one window

/** A browser's tab or a phone follows its width: the narrow column, or the big one. */
export function setSize(size: 'compact' | 'extended'): void {
  win.classList.toggle('compact', size === 'compact')
  win.classList.toggle('extended', size === 'extended')
  paint()
  if (settingsControlsState.prefs) paintSettings()
  paintUpdate()
  sizeSayInput()
}
addEventListener('resize', () => {
  sizeSayInput()
  if (conversation()) paintLines()
  void rooftop.currentSize().then((size) => { if (!win.classList.contains(size)) setSize(size) })
})


// ---- presses

document.addEventListener('click', (event) => {
  const target = event.target as Element
  const prevTag = menu.open ? menu.tag : null
  const wasShown = $('#menu').hidden ? undefined : $('#menu').dataset.person
  const wasQuality = $('#menu').hidden ? undefined : $('#menu').dataset.quality
  const wasStatusMenu = prevTag === 'status'
  if (!target.closest('#menu')) closeMenu()
  if (target.closest('#heroclose')) { setHero(null); return }
  const more = target.closest('.more')
  if (more) {
    event.stopPropagation()
    const itemEl = more.closest<HTMLElement>('[data-friend], .group-dm-row[data-id], .p[data-id], .room[data-room]')
    const tag = itemEl?.dataset.friend ? `friend:${itemEl.dataset.friend}`
      : itemEl?.classList.contains('group-dm-row') && itemEl.dataset.id ? `group:${itemEl.dataset.id}`
        : itemEl?.dataset.id ? `person:${itemEl.dataset.id}`
          : itemEl?.dataset.room ? `room:${itemEl.dataset.room}` : null
    if (tag && prevTag === tag) return
    const at = more.getBoundingClientRect()
    menuFor(more, at.left, at.bottom + 2, more)
    return
  }
  // A name opens that person's card; pressed again, it closes.
  const watch = target.closest<HTMLElement>('[data-watch]')
  if (watch) { if (isTileFullscreen() && watch.closest('.tile')) exitTileFullscreen(); setWatching(watch.dataset.watch!); return }
  const popout = target.closest<HTMLElement>('[data-popout]')
  if (popout) { popoutStream(popout.dataset.popout!); return }
  const pip = target.closest<HTMLElement>('[data-pip]')
  if (pip) {
    const id = pip.dataset.pip!
    void streamPopouts.togglePip(id, voice.screens.get(id) ?? null)
    return
  }
  const clipIt = target.closest<HTMLElement>('[data-clipit]')
  if (clipIt) { void triggerStreamClip(clipIt.dataset.clipit!); return }
  const big = target.closest<HTMLElement>('[data-big]')
  if (big) { setBigStream(big.dataset.big!); return }
  const full = target.closest<HTMLElement>('[data-full]')
  if (full) {
    const tile = full.closest<HTMLElement>('.tile')
    if (tile) toggleTileFullscreen(tile)
    return
  }
  const hush = target.closest<HTMLElement>('[data-hush]')
  if (hush) { const id = hush.dataset.hush!; voice.setListen(id, { ...voice.listenTo(id), muted: !voice.listenTo(id).muted }); return }
  const hear = target.closest<HTMLElement>('[data-hear]')
  if (hear) {
    const id = hear.dataset.hear!
    if (id === voice.line.me) voice.setShareAudioMuted(!voice.shareAudioMuted)
    else voice.setListen(id, { ...voice.listenTo(id), screenMuted: !voice.listenTo(id).screenMuted })
    return
  }
  const quality = target.closest<HTMLElement>('[data-quality]')
  if (quality) { if (wasQuality !== quality.dataset.quality) qualityMenu(quality); return }
  // A photo inside a menu head, profile settings, or DM message opens the lightbox (never hijack #talklabel menu trigger!).
  const photo = target.closest<HTMLImageElement>(':is(#menu .head, #settings .head) img.face') ?? (conversation() ? target.closest<HTMLImageElement>('.lines p[data-message] > img.face') : null)
  if (photo) { closeMenu(); viewer.open(photo.src); return }
  const author = !conversation() && searchState.shownChannel ? (target.closest<HTMLElement>('.lines p[data-message] > .who b') ?? target.closest<HTMLElement>('.lines p[data-message] > .face')) : null
  if (author) {
    const said = net.log(searchState.shownChannel!).messages.find((m) => m.id === Number(author.closest<HTMLElement>('p[data-message]')!.dataset.message))
    if (said && net.members.has(said.author)) {
      openProfileCard({ memberId: said.author })
      return
    }
  }
  const callSeat = target.closest<HTMLElement>('#callstrip .seat[data-call-seat]')
  if (callSeat?.dataset.callSeat) {
    const id = callSeat.dataset.callSeat
    if (prevTag !== `callseat:${id}`) {
      const at = callSeat.getBoundingClientRect()
      callSeatMenu(id, at.left, at.bottom + 4, callSeat)
    }
    return
  }
  const person = target.closest<HTMLElement>('.p[data-id]')
  if (person) {
    const at = person.getBoundingClientRect()
    if (wasShown !== person.dataset.id) menuFor(person, at.left + 12, at.bottom + 2, person)
    return
  }
  // Someone in the members list or under a room: their card, opened here after the menus close, not on the row.
  const listed = target.closest<HTMLElement>('.mp-row[data-id], .cb-room-person[data-cb-person]')
  if (listed) {
    const id = listed.dataset.id ?? listed.dataset.cbPerson!
    if (net.members.has(id)) {
      openProfileCard({ memberId: id })
    } else if (wasShown !== id) {
      const at = listed.getBoundingClientRect()
      personMenu(id, at.left, at.bottom + 4, listed)
    }
    return
  }
  const seat = target.closest<HTMLElement>('.stage-seat[data-id]')
  if (seat) {
    const seatId = seat.dataset.id!
    if (seatId !== net.me && isStreamerLive(seatId) && !screensState.watching.includes(seatId)) {
      setWatching(seatId)
      return
    }
    if (win.classList.contains('watching') && seat.classList.contains('has-cam')) {
      if (!cameraState.pinnedCams.includes(seatId)) {
        togglePinCam(seatId)
        return
      }
      if (event.detail >= 2) return
    }
    const at = seat.getBoundingClientRect()
    if (wasShown !== seatId) personMenu(seatId, at.left, at.bottom + 4, seat)
    return
  }
  const link = target.closest<HTMLElement>('.lines a[data-href]')
  if (link) { void followLink(link.dataset.href!); return }
  const lCard = target.closest<HTMLElement>('.lines .linkcard[data-link-href]')
  if (lCard && !target.closest('button, iframe, .linkcard-direct-img, .linkcard-post-img') && !getSelection()?.toString()) {
    void followLink(lCard.dataset.linkHref!)
    return
  }
  const invCard = target.closest<HTMLElement>('.lines .invitecard.clickable')
  if (invCard && !getSelection()?.toString()) {
    const go = invCard.querySelector<HTMLElement>('a.invitecard-go[data-href]')
    if (go?.dataset.href) { void followLink(go.dataset.href); return }
  }
  const pic = target.closest<HTMLImageElement>('.lines .pic')
  if (pic && pic.dataset.picFailed !== '1') { openLarge(pic); return }
  const filecard = target.closest<HTMLElement>('.lines .filecard')
  if (filecard) {
    const down = filecard.querySelector<HTMLButtonElement>('.filedown')
    const url = filecard.dataset.fileUrl!
    const name = filecard.dataset.fileName!
    const type = filecard.dataset.fileType!
    if (!target.closest('.filedown') && canPreviewFile(name, type)) openLarge(filecard)
    else void saveAttachment(url, name, type, down ?? undefined)
    return
  }
  if (target.closest('#dmjoin')) {
    const friend = conversation()
    const person = friend ? home.friends.get(friend) : undefined
    if (person?.online && person.where?.roomId) goToFriend(person.where)
    return
  }
  if (target.closest('#dminvite')) {
    const btn = target.closest<HTMLButtonElement>('#dminvite')!
    const friend = conversation()
    const live = myRoom()
    if (friend && live && !isAfk(live)) {
      sendInviteTo(friend, live)
      btn.disabled = true
      btn.textContent = t.invited
      setTimeout(() => { if (btn.isConnected) { btn.disabled = false; btn.textContent = t.inviteTo(live.name) } }, 2200)
    } else if (friend && btn.dataset.room === '__pick__') {
      event.stopPropagation()
      if (prevTag !== `dminvite:${friend}`) dmInviteRoomMenu(friend, btn)
    }
    return
  }
  if (target.closest('#roomsearch')) {
    event.stopPropagation()
    const btn = target.closest<HTMLElement>('#roomsearch')!
    if (!searchPop.hidden) { closeSearch(); return }
    const activeId = shownRoomId()
    const activeCh = activeId ? rooms().find((r) => r.id === activeId) : undefined
    const prefix = activeCh ? `${lang === 'fr' ? 'dans' : 'in'}:${formatFilterValue(activeCh.name)} ` : '' // lang-ok: a filter as it is typed
    openSearch(btn, prefix)
    if (prefix) searchField.setSelectionRange(prefix.length, prefix.length)
    return
  }
  if (target.closest('#membersbtn')) {
    const overlayMode = !hasSpaceRail() || window.innerWidth < 960
    if (overlayMode) sidebarState.mobileMembersOpen = !sidebarState.mobileMembersOpen
    else {
      sidebarState.spaceMembersOpen = !sidebarState.spaceMembersOpen
      kept.set(MEMBERS_PANEL_PREF, sidebarState.spaceMembersOpen ? '1' : '0')
    }
    paint()
    return
  }
  if (target.closest('#colfold')) {
    sidebarState.columnHidden = !sidebarState.columnHidden
    kept.set(COLUMN_HIDDEN_PREF, sidebarState.columnHidden ? '1' : '0')
    paint()
    return
  }
  if (target.closest('#membersclose') || target.closest('#membersbackdrop')) {
    sidebarState.mobileMembersOpen = false
    paint()
    return
  }
  if (target.closest('#dmsearchbtn')) {
    event.stopPropagation()
    openSearch(target.closest<HTMLElement>('#dmsearchbtn'))
    return
  }
  if (target.closest('#dmpinsbtn')) {
    const friend = conversation()
    if (friend) {
      event.stopPropagation()
      togglePins(target.closest<HTMLElement>('#dmpinsbtn'), { kind: 'dm', with: friend })
    }
    return
  }
  if (target.closest('#roompins')) {
    const roomId = (rooms().find((r) => r.id === searchState.readRoom) ?? myRoom())?.id
    if (roomId) {
      event.stopPropagation()
      togglePins(target.closest<HTMLElement>('#roompins'), { kind: 'room', room: roomId })
    }
    return
  }
  if (target.closest('#dminfobtn')) {
    const next = !dmInfoOpenNow()
    kept.set(DM_INFO_PREF, next ? '1' : '0')
    paintLines()
    return
  }
  if (target.closest('#dminfoclose') || target.closest('#dminfobackdrop')) {
    kept.set(DM_INFO_PREF, '0')
    paintLines()
    return
  }
  const dmInfoImg = target.closest<HTMLAnchorElement>('#dminfo [data-dminfo-img]')
  if (dmInfoImg) {
    event.preventDefault()
    viewer.open(dmInfoImg.dataset.dminfoImg!)
    return
  }
  const dmInfoLink = target.closest<HTMLAnchorElement>('#dminfo a.dminfo-link[data-href]')
  if (dmInfoLink) {
    event.preventDefault()
    void followLink(dmInfoLink.dataset.href!)
    return
  }
  if (target.closest('#dminfo [data-dminfo-join]')) {
    const friend = conversation()
    const person = friend ? home.friends.get(friend) : undefined
    if (person?.online && person.where?.roomId) goToFriend(person.where)
    return
  }
  const dmInfoFriend = target.closest<HTMLElement>('#dminfo [data-dminfo-friend]')
  if (dmInfoFriend?.dataset.dminfoFriend) {
    openDm(dmInfoFriend.dataset.dminfoFriend)
    return
  }
  const dmInfoServer = target.closest<HTMLElement>('#dminfo [data-dminfo-server]')
  if (dmInfoServer?.dataset.dminfoServer) {
    if (inboxState.tab !== 'community') setTab('community')
    goToRoom(dmInfoServer.dataset.dminfoServer)
    return
  }
  if (target.closest('#me')) {
    if (accountState.inside) { if (!wasStatusMenu) openStatusMenu(); return }
    setTab(inboxState.tab === 'settings' ? inboxState.settingsFrom : 'settings')
    return
  }
  if (target.closest('#gear')) { setTab(inboxState.tab === 'settings' ? inboxState.settingsFrom : 'settings'); return }
  if (target.closest('#newroom')) {
    openRoomWindow()
    return
  }
  if (target.closest('#dmclose')) { closeDm(); return }
  if (target.closest('#prefsclose')) { leavePrefs(); return }
  if (target.closest('#notesclose') || target === $('#notes')) { setNotes(false); return }
  if (target.closest('#sbfeedback')) { void feedbackUi.open(); return }
  if (target.closest('#sbnews, #corner')) { if (!win.classList.contains('login')) setNotes(!notesOpen); return }
  if (target.closest('#sbcheck')) return
  if (target.closest('#sbmid')) { if (voice.channel) setTab('settings'); return }
  const reader = target.closest('#talklabel')
  if (reader) {
    const at = reader.getBoundingClientRect()
    const friend = conversation()
    if (friend) { if (prevTag !== `friend:${friend}`) friendMenu(friend, at.left, at.bottom + 2, reader); return }
    const sidebarOpen = win.classList.contains('has-sidebar')
    if (sidebarOpen) return
    const here = rooms().find((r) => r.id === searchState.readRoom) ?? myRoom()
    const switchRooms = withOwnText()
    if (switchRooms.length > 1) {
      if (prevTag === 'talk:rooms') return
      const switchTitle = tr('Changer de salon', 'Switch room')
      menu.openFrom(reader, (box) => {
        const favRooms = switchRooms.filter((r) => isRoomPinned(r.id))
        const otherRooms = switchRooms.filter((r) => !isRoomPinned(r.id))
        const appendRoomRow = (room: Channel, pinned: boolean) => {
          const inVoiceHere = room.id === voice.channel
          const liveMembers = roomMembers(room.id)
          const row = menu.item({
            icon: pinned ? 'star' : (inVoiceHere ? 'audio-lines' : liveMembers.length > 0 ? 'volume-2' : 'message-square'),
            label: room.name,
            badge: inVoiceHere ? t.cbInVoice : undefined,
            checked: room.id === here?.id,
            run: () => { searchState.readRoom = room.id === voice.channel ? null : room.id; paint() },
          })
          row.classList.add('rs-item')
          if (pinned) {
            row.classList.add('is-fav')
            const ico = row.querySelector<HTMLElement>('.mi-ico')
            if (ico) ico.classList.add('room-switch-star')
          }
          if (inVoiceHere) {
            row.classList.add('is-my-voice')
            const badgeEl = row.querySelector<HTMLElement>('.mi-badge')
            if (badgeEl) badgeEl.classList.add('rs-in-voice')
          }
          if (liveMembers.length > 0) {
            row.classList.add('is-live')
            row.title = `${room.name} · ${t.inVoiceCount(liveMembers.length)} (${liveMembers.map((m) => m.name).join(', ')})`
            const liveWrap = make('span', 'room-switch-live')
            for (const m of liveMembers.slice(0, 4)) {
              const img = make('img', 'room-switch-ava') as HTMLImageElement
              img.src = resolveAvatarUrl(m.avatar, 'server', m.name)!
              img.alt = m.name
              img.draggable = false
              liveWrap.append(img)
            }
            liveWrap.append(make('span', 'room-switch-count', String(liveMembers.length)))
            const before = row.querySelector('.mi-badge') ?? row.querySelector('.mi-check')
            if (before) row.insertBefore(liveWrap, before)
            else row.append(liveWrap)
          }
          box.append(row)
        }
        box.append(make('div', 'menu-note menuhead rs-head', switchTitle))
        if (favRooms.length > 0) {
          box.append(menu.section(tr('Favoris', 'Favorites')))
          for (const room of favRooms) appendRoomRow(room, true)
          if (otherRooms.length > 0) {
            box.append(menu.section(tr('Autres salons', 'Other rooms')))
            for (const room of otherRooms) appendRoomRow(room, false)
          }
        } else {
          for (const room of otherRooms) appendRoomRow(room, false)
        }
      }, { tag: 'talk:rooms', classes: ['room-switcher-menu'], ariaLabel: switchTitle })
    }
    return
  }
  if (target.closest('#roomback')) {
    const next = resolveRoomBack({
      compact: win.classList.contains('compact'),
      inVoice: !!voice.channel,
      browseHall: roomPeopleState.browseHall,
      readRoom: searchState.readRoom,
      reading: inboxState.reading,
      mobileMembersOpen: sidebarState.mobileMembersOpen,
      mobileServersOpen: sidebarState.mobileServersOpen,
      tab: inboxState.tab,
      homeOpen: shell.isHomeOpen(),
    })
    roomPeopleState.browseHall = next.browseHall
    searchState.readRoom = next.readRoom
    inboxState.reading = next.reading
    sidebarState.mobileMembersOpen = next.mobileMembersOpen
    sidebarState.mobileServersOpen = next.mobileServersOpen
    if (next.closeHome) shell.closeHome()
    if (next.switchToCommunity) setTab('community')
    paint()
    return
  }
  if (target.closest('#roomtranslate')) {
    const friend = conversation()
    const shown = friend ? undefined : (rooms().find((r) => r.id === searchState.readRoom) ?? myRoom())
    const chId = shown ? textOf(shown).channel?.id ?? null : null
    const scope = translateScopeKey(friend, chId)
    if (scope) toggleRoomTranslate(scope)
    return
  }
  if (target.closest('#roomfav')) {
    const shown = rooms().find((r) => r.id === searchState.readRoom) ?? myRoom()
    if (shown && !isAfk(shown)) toggleRoomPin(shown.id)
    return
  }
  if (target.closest('#roomnotify')) {
    const btn = target.closest<HTMLElement>('#roomnotify')
    const shown = rooms().find((r) => r.id === searchState.readRoom) ?? myRoom()
    if (shown && btn && !isAfk(shown)) openRoomNotifyMenu(shown.id, btn)
    return
  }
  if (target.closest('#roomsettings')) {
    const shown = rooms().find((r) => r.id === searchState.readRoom) ?? myRoom()
    if (shown) openRoomModal(shown.id)
    return
  }
  if (target.closest('#topsearch')) {
    openSwitch()
    return
  }
  if (target.closest('#roomwatch')) {
    const shown = rooms().find((r) => r.id === searchState.readRoom) ?? myRoom()
    if (shown && !isAfk(shown)) {
      if (shown.watch || shown.radio) {
        watchUi.toggleDrawer()
        paint()
      } else {
        roomStageState.watchPickerRoom = roomStageState.watchPickerRoom === shown.id ? null : shown.id
        paint()
      }
    }
    return
  }
  if (target.closest('#roominvite')) {
    const button = target.closest<HTMLButtonElement>('#roominvite')!
    const shown = rooms().find((r) => r.id === searchState.readRoom) ?? myRoom()
    if (shown && hasRealFriends()) { if (prevTag !== 'invite:roominvite') inviteMenu(button, shown) } else if (shown) copyInvite(button, t.invite, roomLink(shown.id))
    return
  }
  if (target.closest('#roomjoinvoice')) {
    const active = rooms().find((r) => r.id === searchState.readRoom) ?? myRoom()
    if (active) {
      requestJoinRoom(active.id, {
        beforeJoin: () => {
          searchState.readRoom = null
          roomPeopleState.browseHall = false
        },
      })
    }
    return
  }
  if (target.closest('#roomping')) {
    const pill = target.closest<HTMLButtonElement>('#roomping')!
    if (prevTag !== 'conn:info') openConnectionInfoMenu(pill)
    return
  }
  if (target.closest('#home')) { goBack(); return }
  if (target.closest('#leave')) {
    if (voice.call) hangUp()
    else if (voice.channel) leaveRoomVoice()
    else if (online() && net.base !== shared) toHome()
  }
  else if (target.closest('#call')) { const conv = conversation(); if (conv) { if (voice.call === conv) hangUp(); else callIn(conv) } }
  else if (target.closest('[data-answer]')) callIn(target.closest<HTMLElement>('[data-answer]')!.dataset.answer!)
  else if (target.closest('[data-decline]')) { const conv = target.closest<HTMLElement>('[data-decline]')!.dataset.decline!; home.decline(conv); void rooftop.unnotify(`call:${conv}`); paint() }
  else if (target.closest('[data-callin]')) callIn(target.closest<HTMLElement>('[data-callin]')!.dataset.callin!)

  else if (target.closest('#people .room[data-room]:not(.hall-chan)')) {
    const id = (target.closest('#people .room[data-room]:not(.hall-chan)') as HTMLElement).dataset.room!
    if (id === voice.channel && !voiceAway() && roomPeopleState.browseHall) { roomPeopleState.browseHall = false; paint(); return }
    if (id !== 'between' && (id !== voice.channel || voiceAway())) {
      requestJoinRoom(id)
    }
  } else if (target.closest('#micmore')) {
    const btn = target.closest('#micmore')!
    if (prevTag !== 'dock:mic') dockMicMenu(btn)
  } else if (target.closest('#headmore')) {
    const btn = target.closest('#headmore')!
    if (prevTag !== 'dock:head') dockHeadMenu(btn)
  } else if (target.closest('#mic')) {
    toggleMicControl()
  } else if (target.closest('#shareswitch') || target.closest('[data-switchshare]')) {
    triggerSwitchShare()
  } else if (target.closest('[data-unshare]')) {
    exitTileFullscreen()
    voice.unshare()
  } else if (target.closest('#cam')) {
    void toggleCamera()
  } else if (target.closest('#docktools')) {
    const btn = target.closest('#docktools')!
    if (prevTag !== 'dock:tools') dockToolsMenu(btn)
  } else if (target.closest('#share')) {
    if (voice.sharing) voice.unshare()
    else startShare()
  } else if (target.closest('#head')) {
    toggleHeadControl()
  }
  else if (target.closest('#invite')) { const button = target.closest<HTMLButtonElement>('#invite')!; if (hasRealFriends()) { if (prevTag !== 'invite:invite') inviteMenu(button) } else copyInvite(button, t.invite) }
  else if (target.closest('#servername')) {
    const btn = target.closest<HTMLElement>('#servername')!
    const friend = conversation()
    if (friend && win.classList.contains('compact')) { const at = btn.getBoundingClientRect(); friendMenu(friend, at.left, at.bottom + 2); return }
    if (win.classList.contains('compact') && online()) {
      if (prevTag !== 'space:head') openSpaceMenu(btn, spaceSlug(addresses.front, net.base), 'space:head')
      return
    }
    if (kept.get('rooftop.name')) { navigationState.note = ''; toHome() }
  }
})

// Mouse clicks on buttons should not leave a stuck keyboard focus outline; Tab navigation keeps :focus-visible intact.
document.addEventListener('click', (event) => {
  if (event.detail <= 0) return
  const button = (event.target as Element).closest<HTMLElement>('button, .room[tabindex]')
  if (button && document.activeElement === button) button.blur()
})
// Anything pressed beside the headline puts it away, and still does what it does; on the way down, so the press that opens it does not.
document.addEventListener('pointerdown', (event) => { if (heroOf && !(event.target as Element).closest('#whatsnew .panel')) setHero(null) }, true)

/** One way back, whatever asks for it: the arrow, a phone's button, a browser's. False when there is nothing to go back from. */
export function goBack(): boolean {
  if (isTileFullscreen()) { exitTileFullscreen(); return true }
  if (viewer.shown) { viewer.close(); return true }
  if (sotaModalMode) { closeSotaModal(true); return true }
  if (feedbackUi.isOpen) { feedbackUi.close(); return true }
  if (inboxOpen) { closeInbox(); return true }
  if (sidebarState.mobileMembersOpen) { sidebarState.mobileMembersOpen = false; paint(); return true }
  if (serverSettings.closeTop()) return true
  const openModalBack = document.querySelector<HTMLElement>('.asm-back:not([hidden])')
  if (openModalBack) {
    const closeBtn = openModalBack.querySelector<HTMLButtonElement>('[data-close], .asm-close, .b-icon')
    if (closeBtn) closeBtn.click()
    else openModalBack.remove()
    return true
  }
  if (joiningState.roomModalId) { closeRoomModal(); return true }
  if (recUi.open) { recUi.close(); return true }
  if (menu.open) { if (!menu.popSub()) closeMenu(); return true }
  if (boardMode) { closeBoard(); return true }
  if (closeComposerDrawer()) return true
  const pickEl = document.getElementById('pick')
  if (pickEl && !pickEl.hidden) { pickEl.hidden = true; return true }
  if (!searchPop.hidden) { closeSearch(); return true }
  if (!switchPop.hidden) { closeSwitch(); return true }
  if (discoverPanel.isOpen()) {
    discoverPanel.close()
    paint()
    return true
  }
  if (lootPanel.isOpen()) {
    lootPanel.close()
    paint()
    return true
  }
  const dmInfoEl = document.getElementById('dminfo')
  if (dmInfoEl && !dmInfoEl.hidden && (win.classList.contains('compact') || $('#talk').classList.contains('dm-info-overlay'))) {
    kept.set(DM_INFO_PREF, '0')
    paintLines()
    return true
  }
  if (heroOf) { setHero(null); return true }
  if (notesOpen) { setNotes(false); return true }
  if (settingsControlsState.prefs) { leavePrefs(); return true }
  if (screensState.watching.length || cameraState.pinnedCams.length) { cameraState.pinnedCams = []; setWatching(null); return true }
  if (conversation() && win.classList.contains('compact')) { closeDm(); return true }
  if (win.classList.contains('inroom')) {
    if (win.classList.contains('compact')) {
      roomPeopleState.browseHall = true
      searchState.readRoom = null
      paint()
      return true
    }
    roomPeopleState.browseHall = true
    if (!voice.channel) searchState.readRoom = null
    shell.openHome(false)
    return true
  }
  if (win.classList.contains('compact') && accountState.inside && !win.classList.contains('login') && !navigationState.door && !shell.isHomeOpen()) {
    shell.openHome(false)
    paint()
    return true
  }
  if (inboxState.tab !== 'community') { setTab('community'); shell.openHome(false); return true }
  // The rooms of the place everyone shares are the bottom: nothing is behind them.
  if (navigationState.door === 'befriend') { navigationState.befriend = ''; navigationState.note = ''; toPlace(); return true }
  if (atHome() || !kept.get('rooftop.name')) return false
  // Cut off and waiting for the line: given up, back to the rooms.
  if (net.status === 'offline') { disconnect(); toHome(); return true }
  return false
}
