/** Painting: everything on screen comes from here. */
import { icon } from '../icons'
import { iconTextButton } from '../buttons'
import { BANNER_DEFAULT } from '../../../shared/banners'
import { adaptTextColor } from '../../../shared/profiles'
import { lang, t } from '../words'
import { win, clamp, onVoices } from '../scene'
import { $, kept, make, net, rooftop, voice, voiceNet } from './core'
import { shell } from './shell'
import {
  accountState, activeProfileForContext, canEditRoomImage, channelCaps, columnFoldable, conversation, copyInvite, face, friendState,
  hasMobileSpaceRail, hasRealFriends, hasSpaceRail, home, iconButton, inboxState, isAfk, isLightTheme,
  inVoiceHere, isRoomPinned, isRoomTranslateOn, isVoiceAway, LAST_ROOM, leads, discoverPanel, lootPanel, marksOn, me, menu,
  myRoom, myStatus, myStatusLine, navigationState, notesOpen, online, paced, pageState, paintContactBook, paintControls,
  paintDoor, paintFriends, paintHomeDock, paintInboxButton, paintLines, paintMembersPanel, paintMobilePingPill,
  paintPeople, paintRadioBar, paintRing, paintScreen, paintSpaceRail, paintTopSearch,
  paintUpdate, placeCaps, planCutEnd, presenceState, profileAvatarUrl, radioEngine, readServerText,
  resolveAvatarUrl, roomCutUntil, roomLink, roomMembers, roomNotifyOf, roomPeopleState, roomStageState, roomToOpen, roomVoiceTimerStart, runMeters, searchState,
  servers, settingsControlsState, shared, shownRoomId, sidebarEligible, sidebarState, stampVoiceTimer, statusDotClass,
  statusLabel, syncRoute, syncSearch, syncTopNewRoom, syncVoiceTimerTicker, taggedIn, tagsAway, textOf, thumb, tr, translateAvailable,
  translateScopeKey, voiceRoom, whatsNewOnce,
} from './index'

// ---- everything on screen comes from here

/** What a server said, drawn with the rest of what it says at the same moment. What one does oneself is drawn by `paint`, at once. */
export function paintSoon(): void { paced.soon(paint) }

export function paint(): void {
  paced.started()
  try { paintAll() } finally { paced.ended() }
}

function paintAll(): void {
  paintInboxButton()
  planCutEnd()
  // A question at the door (a link, a password, a name) is asked where the servers are. Reaching a server in the
  // background (« connecting », as at launch) leaves Messages on screen.
  if (inboxState.tab === 'friends' && navigationState.door && navigationState.door !== 'none' && navigationState.door !== 'connecting') inboxState.tab = 'community'
  const self = me()
  const activeMe = activeProfileForContext(!online() || inboxState.tab === 'friends')
  const myName = activeMe.name || self?.name || kept.get('rooftop.name') || ''
  const myAvatarUrl = profileAvatarUrl(activeMe)
  const myCol = activeMe.color
  const mine = $('#me')
  const st = myStatus()
  const mood = activeMe.mood ?? home.mood
  const meSub = mood ? (st === 'online' ? mood : `${statusLabel(st)} · ${mood}`) : myStatusLine()
  const shownMe = `${myName}|${myAvatarUrl ?? ''}|${myCol}|${accountState.inside ? st : ''}|${accountState.inside ? mood : ''}|${lang}|${document.documentElement.dataset.theme ?? 'dark'}`
  if (mine.dataset.shown !== shownMe) {
    mine.dataset.shown = shownMe
    const presence = make('span', 'presence')
    const av = face(myName, myAvatarUrl, 'round')
    if (!activeMe.default || myCol !== BANNER_DEFAULT) av.style.boxShadow = `0 0 0 1.5px ${adaptTextColor(myCol, isLightTheme())}`
    presence.append(av)
    if (accountState.inside) presence.append(make('i', statusDotClass(st)))
    const named = make('span', 'what')
    const bName = make('b', '', myName)
    if (!activeMe.default) bName.style.color = adaptTextColor(myCol, isLightTheme())
    named.append(bName)
    if (accountState.inside) named.append(make('small', '', meSub))
    mine.replaceChildren(presence, named)
    mine.classList.toggle('nophoto', !myAvatarUrl)
    mine.title = accountState.inside ? `${t.statusTitle} · ${meSub}` : t.settings
    mine.setAttribute('aria-label', accountState.inside ? `${myName}, ${meSub}` : `${myName}, ${t.settings}`)
  }
  const statusOpen = menu.open && menu.tag === 'status'
  mine.classList.toggle('on', statusOpen || (!accountState.inside && inboxState.tab === 'settings'))
  $('#gear').classList.toggle('on', inboxState.tab === 'settings')
  win.classList.toggle('nobody', !online())
  win.dataset.view = inboxState.tab
  const inRoom = online() && !navigationState.door
  const friend = conversation()
  const big = win.classList.contains('extended')
  // In the small window a conversation takes the column, and its plate says who with.
  const talkingTo = friend && !big ? home.friends.get(friend) : undefined
  win.classList.toggle('dm', !!friend)
  win.classList.toggle('incall', !!voice.call)
  win.classList.toggle('in-this-call', !!friend && voice.call === friend)
  win.classList.toggle('invoice', !!voice.channel || !!voice.call)
  win.classList.toggle('noplate', !talkingTo && (inboxState.tab === 'friends' || (!inRoom && net.status !== 'offline' && navigationState.door !== 'connecting' && navigationState.door !== 'password')))
  win.classList.toggle('listing', online() && !!navigationState.door && !friend)
  win.classList.toggle('leads', leads())
  // Unified flow on both wide and compact: 3-zone Hall, focused Live Room, or Permanent Channel Chat (Lire != Parler).
  const social = inboxState.tab === 'community' || inboxState.tab === 'friends'
  const onShared = !talkingTo && inboxState.tab === 'community' && !!shared && inRoom && net.base === shared
  // The big window has no Hall: the rooms are in the column, and one of them is always open beside it.
  if (sidebarEligible() && inboxState.tab === 'community' && online() && !friend) {
    roomPeopleState.browseHall = false
    if (!shownRoomId()) searchState.readRoom = roomToOpen()
  }
  const lookedAt = inboxState.tab === 'community' && online() && !friend ? shownRoomId() : null
  if (lookedAt && kept.get(LAST_ROOM) !== lookedAt) kept.set(LAST_ROOM, lookedAt)
  const validReadRoom = !!searchState.readRoom && net.channels.some((r) => r.id === searchState.readRoom)
  if (!validReadRoom && searchState.readRoom && inRoom) searchState.readRoom = null
  if (!voice.channel && !validReadRoom) roomPeopleState.browseHall = false
  const readingChan = inRoom && !friend && inboxState.tab === 'community' && !settingsControlsState.prefs && !roomPeopleState.browseHall && validReadRoom && !inVoiceHere(searchState.readRoom)
  const inLiveRoom = inRoom && !friend && inboxState.tab === 'community' && !settingsControlsState.prefs && !roomPeopleState.browseHall && !!voice.channel && !readingChan
  const inRoomScreen = inLiveRoom || readingChan
  // Home opens before the classes are decided: decided after, the servers' rail stayed over it (back from Games on a phone).
  if (accountState.inside && !win.classList.contains('login') && inboxState.tab === 'community' && !friend && !settingsControlsState.prefs && !notesOpen && !discoverPanel.isOpen() && !lootPanel.isOpen() && !inRoomScreen && !sidebarEligible() && !(win.classList.contains('compact') && sidebarState.mobileServersOpen) && (!navigationState.door || navigationState.door === 'none')) {
    shell.ensureHome()
  }
  const mobServersBrowse = win.classList.contains('compact') && accountState.inside && !settingsControlsState.prefs && inboxState.tab === 'community' && !friend && !shell.isHomeOpen() && !inRoomScreen
  const inHall = (!mobServersBrowse && onShared && !settingsControlsState.prefs && (!inRoom || roomPeopleState.browseHall || (!voice.channel && !readingChan)))
  win.classList.toggle('hall', inHall)
  win.classList.toggle('inroom', inRoomScreen)
  // The big window shows a room the same way in voice or not: its stage on the left, its text on the right.
  // .chanread (full-width chat + voice strip + Join Voice header button) is strictly for mobile/compact mode.
  const activeRoom = inRoomScreen ? (net.channels.find((r) => r.id === searchState.readRoom) ?? myRoom()) : undefined
  const isTextOnly = !!activeRoom && activeRoom.kind === 'text'
  // .chanread (full-width chat) applies on mobile/compact AND always on standalone text-only channels.
  win.classList.toggle('chanread', (readingChan && !big) || isTextOnly)
  win.classList.toggle('reading', inRoomScreen || (big ? social && accountState.inside && !inHall : (inboxState.tab === 'community' && inboxState.reading && inRoom) || !!friend))
  // Under the room's name, small and grey: how many talk in it (« 4 en vocal ») and its separate live timer element (« 14:05 »).
  const roomCount = $('#roomcount')
  const roomTimer = $('#roomtimer')
  roomCount.hidden = !inRoomScreen || !activeRoom || isAfk(activeRoom) || isTextOnly
  if (!roomCount.hidden && activeRoom) {
    const hereCount = roomMembers(activeRoom.id).length
    const said = t.inVoiceCount(hereCount)
    if (roomCount.textContent !== said) roomCount.textContent = said
    stampVoiceTimer(roomTimer, roomVoiceTimerStart(activeRoom, hereCount))
  } else {
    stampVoiceTimer(roomTimer, null)
  }
  paintMobilePingPill()
  // Compact voice strip right under the header when viewing a room out of voice (mobile/compact only)
  const rvBar = $('#roomvoicebar')
  rvBar.hidden = !readingChan || !activeRoom || isAfk(activeRoom) || big || isTextOnly
  if (!rvBar.hidden && activeRoom) {
    const here = roomMembers(activeRoom.id)
    const preMuteTag = navigationState.headOff ? t.deafened : !navigationState.micOn ? t.muted : ''
    const rvSig = JSON.stringify([activeRoom.id, activeRoom.name, lang, preMuteTag, here.map((m) => [m.id, m.name, m.avatar ?? ''])])
    if (rvBar.dataset.shown !== rvSig) {
      rvBar.dataset.shown = rvSig
      const left = make('div', 'rvb-left')
      if (here.length) {
        left.append(make('i', 'rvb-dot live'))
        const stack = make('div', 'rvb-stack')
        for (const m of here.slice(0, 4)) {
          const img = make('img', 'rvb-ava') as HTMLImageElement
          img.src = resolveAvatarUrl(m.avatar, 'server', m.name)!
          img.alt = m.name
          img.draggable = false
          stack.append(img)
        }
        left.append(stack, make('span', 'rvb-txt', t.voiceBarLive(here.map((m) => m.name).join(', '))))
      } else {
        left.append(make('i', 'rvb-dot'), make('span', 'rvb-txt', t.voiceBarNobody(activeRoom.name)))
      }
      if (preMuteTag) left.append(make('span', 'rvb-mute-pill', preMuteTag))
      const copyBtn = iconTextButton('b b-soft b-sm rvb-copy', 'link', t.copyLink, () => copyInvite(copyBtn, t.copyLink, roomLink(activeRoom.id)))
      rvBar.replaceChildren(left, copyBtn)
    }
  }
  // 1-click Join Voice (mobile/compact only when reading a channel without being in voice; desktop has the stage Join button).
  const joinVoiceBtn = $('#roomjoinvoice')
  joinVoiceBtn.hidden = !readingChan || !activeRoom || isAfk(activeRoom) || big || isTextOnly
  // Search the space's texts, from the middle of the bar: « Rechercher dans Guild · Ctrl K ».
  paintTopSearch()
  paintRadioBar(inRoomScreen && !shell.isHomeOpen() && !settingsControlsState.prefs && !notesOpen && activeRoom ? activeRoom.id : null)
  // Watch Together & Background Radio button right inside the room header next to Invite.
  const roomWatch = $('#roomwatch')
  roomWatch.hidden = !inRoomScreen || !activeRoom || isAfk(activeRoom) || isTextOnly
  if (!roomWatch.hidden && activeRoom) {
    const hasWatch = !!activeRoom.watch
    const hasRadio = !hasWatch && !!activeRoom.radio
    const rSnap = radioEngine.snapshot()
    const hasBgRadio = !hasWatch && !hasRadio && !!rSnap.roomId && !!rSnap.radio
    const openPicker = roomStageState.watchPickerRoom === activeRoom.id
    const watchSig = `${lang}|${hasWatch ? 'w' : hasRadio ? 'r' : hasBgRadio ? 'b' : '0'}|${openPicker ? '1' : '0'}`
    roomWatch.classList.toggle('on', hasWatch || hasRadio || hasBgRadio || openPicker)
    roomWatch.classList.toggle('is-radio', hasRadio || hasBgRadio)
    if (roomWatch.dataset.shown !== watchSig) {
      roomWatch.dataset.shown = watchSig
      if (hasRadio) {
        iconButton(roomWatch, 'music', tr('Radio en fond · Couper ou changer de station', 'Background radio · Stop or switch station'), tr('Radio', 'Radio'))
      } else if (hasBgRadio) {
        iconButton(roomWatch, 'music', tr('Musique en cours · Cliquer pour couper ou lancer ici', 'Music playing · Click to stop or switch'), tr('Radio active', 'Radio on'))
      } else if (hasWatch) {
        iconButton(roomWatch, 'film', tr('Watch Together · Couper ou gérer la lecture', 'Watch Together · Stop or manage playback'), tr('Watch actif', 'Watching'))
      } else {
        iconButton(roomWatch, 'music', tr('Radio en fond & Watch Together (YouTube)', 'Background Radio & Watch Together (YouTube)'), tr('Radio / Watch', 'Radio / Watch'))
      }
    }
  }
  // Inviting & Room settings (...) right inside the room header so moderation/webhooks stay 1 click away.
  const roomInvite = $('#roominvite')
  roomInvite.hidden = !inRoomScreen || !activeRoom || isAfk(activeRoom)
  if (!roomInvite.hidden && activeRoom && roomInvite.dataset.shown !== `${lang}|${activeRoom.name}`) {
    roomInvite.dataset.shown = `${lang}|${activeRoom.name}`
    iconButton(roomInvite, 'user-plus', t.inviteTo(activeRoom.name), t.invite)
  }
  const roomTranslateBtn = $('#roomtranslate')
  const activeDm = conversation()
  const activeTrChan = activeDm ? null : (inRoomScreen && activeRoom && !isAfk(activeRoom) ? textOf(activeRoom).channel?.id ?? null : null)
  const headerTrScope = translateScopeKey(activeDm, activeTrChan)
  roomTranslateBtn.hidden = !translateAvailable() || !headerTrScope
  if (!roomTranslateBtn.hidden) {
    const trOn = isRoomTranslateOn(headerTrScope)
    roomTranslateBtn.classList.toggle('on', trOn)
    roomTranslateBtn.setAttribute('aria-pressed', String(trOn))
    const trSig = `${lang}|${trOn ? 1 : 0}|${activeDm ? 1 : 0}`
    if (roomTranslateBtn.dataset.shown !== trSig) {
      roomTranslateBtn.dataset.shown = trSig
      const lbl = activeDm
        ? (trOn ? tr('Conversation traduite (cliquer pour couper)', 'Conversation translated (click to turn off)') : tr('Traduire cette conversation', 'Translate this conversation'))
        : (trOn ? tr('Salon traduit (cliquer pour couper)', 'Room translated (click to turn off)') : tr('Traduire ce salon', 'Translate this room'))
      iconButton(roomTranslateBtn, 'globe', lbl)
    }
  }
  const roomFavBtn = $('#roomfav')
  roomFavBtn.hidden = !inRoomScreen || !activeRoom || isAfk(activeRoom)
  if (!roomFavBtn.hidden && activeRoom) {
    const favOn = isRoomPinned(activeRoom.id)
    roomFavBtn.classList.toggle('on', favOn)
    roomFavBtn.setAttribute('aria-pressed', String(favOn))
    const favSig = `${lang}|${favOn ? 1 : 0}`
    if (roomFavBtn.dataset.shown !== favSig) {
      roomFavBtn.dataset.shown = favSig
      iconButton(roomFavBtn, 'star', favOn ? tr('Retirer des favoris', 'Remove from favorites') : tr('Ajouter aux favoris', 'Add to favorites'))
    }
  }
  const roomNotifyBtn = $('#roomnotify')
  roomNotifyBtn.hidden = !inRoomScreen || !activeRoom || isAfk(activeRoom) || !!activeDm
  if (!roomNotifyBtn.hidden && activeRoom) {
    const mode = roomNotifyOf(activeRoom.id)
    const isMuted = mode === 'muted' || !!roomCutUntil(activeRoom.id)
    const isAll = !isMuted && mode === 'all'
    roomNotifyBtn.classList.toggle('on', isAll && !!net.info?.open)
    roomNotifyBtn.classList.toggle('muted', isMuted)
    const modeLabel = isMuted ? t.roomNotifyMuted : mode === 'mentions' ? t.roomNotifyMentions : t.roomNotifyAll
    const nSig = `${lang}|${mode}|${isMuted ? 1 : 0}|${net.info?.open ? 1 : 0}`
    if (roomNotifyBtn.dataset.shown !== nSig) {
      roomNotifyBtn.dataset.shown = nSig
      iconButton(roomNotifyBtn, isMuted ? 'bell-off' : 'bell', `${tr('Notifications', 'Notifications')} : ${modeLabel}`)
    }
  }
  // The pinned messages of a text room, in a panel under this pin.
  const roomPinsBtn = $('#roompins')
  roomPinsBtn.hidden = !inRoomScreen || !activeRoom || !isTextOnly || !!activeDm
  if (!roomPinsBtn.hidden && activeRoom) {
    const pinCount = activeRoom.pins?.length ?? (activeRoom.pinnedMsg ? 1 : 0)
    const pinsSig = `${lang}|${pinCount}`
    if (roomPinsBtn.dataset.shown !== pinsSig) {
      roomPinsBtn.dataset.shown = pinsSig
      iconButton(roomPinsBtn, 'pin', pinCount > 0 ? tr(`Messages épinglés (${pinCount})`, `Pinned messages (${pinCount})`) : tr('Messages épinglés', 'Pinned messages'))
    }
  }
  const roomSettingsBtn = $('#roomsettings')
  roomSettingsBtn.hidden = !inRoomScreen || !activeRoom || (isAfk(activeRoom) && !canEditRoomImage(activeRoom))
  if (!roomSettingsBtn.hidden && activeRoom) {
    const chCaps = channelCaps(activeRoom)
    const canManageRoom = chCaps.edit || canEditRoomImage(activeRoom) || chCaps.moderate || chCaps.manageWebhooks || chCaps.delete
    roomSettingsBtn.classList.toggle('is-admin', canManageRoom)
    const rsSig = `${lang}|${canManageRoom ? 1 : 0}`
    if (roomSettingsBtn.dataset.shown !== rsSig) {
      roomSettingsBtn.dataset.shown = rsSig
      iconButton(
        roomSettingsBtn,
        'sliders',
        canManageRoom ? tr('Gérer le salon (modération, webhooks)', 'Manage room (moderation, webhooks)') : tr('Réglages du salon', 'Room settings'),
        canManageRoom ? tr('Gérer', 'Manage') : '',
      )
    }
  }
  if (!joinVoiceBtn.hidden && activeRoom) {
    const vcCount = roomMembers(activeRoom.id).length
    const label = vcCount > 0 ? `${t.hallJoinVoice} (${vcCount})` : t.hallJoinVoice
    if (joinVoiceBtn.dataset.shown !== label) {
      joinVoiceBtn.dataset.shown = label
      joinVoiceBtn.innerHTML = `${icon('audio-lines')}<span></span>`
      joinVoiceBtn.querySelector('span')!.textContent = label
    }
  }
  // The magnifier of a room searches the whole server, as on the desktop app.
  const roomSearchBtn = $<HTMLButtonElement>('#roomsearch')
  const showRoomSearch = inRoomScreen && !friend && online() && !!activeRoom && (isTextOnly || (big && !thumb))
  roomSearchBtn.hidden = !showRoomSearch
  if (showRoomSearch && roomSearchBtn.dataset.shown !== lang) {
    roomSearchBtn.dataset.shown = lang
    iconButton(roomSearchBtn, 'search', tr('Rechercher (Ctrl+F)', 'Search (Ctrl+F)'))
  }
  const railOn = hasSpaceRail()
  const mobServersRailOn = !railOn && hasMobileSpaceRail()
  const membersBtn = $<HTMLButtonElement>('#membersbtn')
  const membersDockedMode = railOn && window.innerWidth >= 960
  // Discover and Loot are full pages right of the rail: no members panel over them.
  const membersEligible = online() && inRoomScreen && !friend && !shell.isHomeOpen() && !discoverPanel.isOpen() && !lootPanel.isOpen() && (membersDockedMode ? isTextOnly : true)
  if (!membersEligible && sidebarState.mobileMembersOpen) sidebarState.mobileMembersOpen = false
  membersBtn.hidden = !membersEligible
  const membersActive = membersDockedMode ? sidebarState.spaceMembersOpen : sidebarState.mobileMembersOpen
  if (membersEligible) {
    membersBtn.classList.toggle('on', membersActive)
    const mSig = `${lang}|${membersActive ? 1 : 0}`
    if (membersBtn.dataset.shown !== mSig) {
      membersBtn.dataset.shown = mSig
      iconButton(membersBtn, 'users', membersActive ? tr('Masquer les membres', 'Hide members') : tr('Afficher les membres', 'Show members'))
    }
  }
  const membersOn = membersEligible && membersActive
  const membersOverlay = membersOn && !membersDockedMode
  win.classList.toggle('has-rail', railOn)
  win.classList.toggle('mob-servers', mobServersRailOn)
  win.classList.toggle('in-rail-rooms', railOn && inboxState.tab === 'community' && !shell.isHomeOpen())
  win.classList.toggle('has-members', membersOn && membersDockedMode)
  win.classList.toggle('members-overlay', membersOverlay)
  paintSpaceRail(railOn || mobServersRailOn)
  paintMembersPanel(membersOn, membersOverlay, activeRoom?.bans)
  const voiceAway = isVoiceAway(inLiveRoom)
  win.classList.toggle('voice-away', voiceAway)
  const hasSidebar = sidebarEligible()
  win.classList.toggle('has-sidebar', hasSidebar)
  const colFold = $<HTMLButtonElement>('#colfold')
  colFold.hidden = !columnFoldable()
  const colFolded = !colFold.hidden && sidebarState.columnHidden
  win.classList.toggle('col-folded', colFolded)
  const colSig = `${lang}|${colFolded ? 1 : 0}`
  if (!colFold.hidden && colFold.dataset.shown !== colSig) {
    colFold.dataset.shown = colSig
    iconButton(colFold, colFolded ? 'panel-left-open' : 'panel-left-close', colFolded ? t.unfoldColumn : t.foldColumn)
  }
  win.classList.toggle('at-door', railOn && !hasSidebar && !shell.isHomeOpen() && !!navigationState.door)
  // Back arrow stays for mobile/compact fullscreen rooms (Desktop always has Accueil pinned in the immutable topbar).
  $('#roomback').hidden = !inRoomScreen || big
  paintContactBook(hasSidebar)
  paintHomeDock()
  const server = $('#servername')
  const meta = $('#roomsmeta')
  const newRoom = $('#newroom')
  const serverBar = server.parentElement!

  server.className = 'b b-quiet'
  const named = net.info?.name ?? servers().find((s) => s.base === net.base)?.name ?? (onShared ? 'Rooftop' : '')
  const serverTitle = talkingTo?.name ?? (online() || net.status === 'offline' || net.status === 'connecting' ? named || t.noServer : (onShared ? 'Rooftop' : t.noServer))
  const serverTrouble = talkingTo ? friendState(talkingTo) : net.status === 'offline' ? t.reconnecting : pageState.weakLink && online() ? t.weak : ''

  if (onShared) {
    const peopleCount = [...net.members.values()].filter((m) => m.online && !!m.voice?.channel).length
    meta.hidden = false
    meta.classList.toggle('warn', !!serverTrouble)
    meta.textContent = serverTrouble || (peopleCount > 0 ? t.liveNow(peopleCount) : t.roomsTitle)
    const plate = `${serverTitle}|`
    if (server.dataset.shown !== plate) {
      server.dataset.shown = plate
      server.title = ''
      server.removeAttribute('aria-label')
      server.innerHTML = `<span></span>${icon('chevron-down')}`
      server.firstElementChild!.textContent = serverTitle
    }
    $('#invite').hidden = !(inRoom || hasRealFriends())
  } else {
    meta.hidden = true
    const plate = `${serverTitle}|${serverTrouble}`
    if (server.dataset.shown !== plate) {
      server.dataset.shown = plate
      server.title = ''
      server.removeAttribute('aria-label')
      server.innerHTML = `<span></span>${icon('chevron-down')}`
      server.firstElementChild!.textContent = serverTitle
      if (serverTrouble) server.append(make('small', '', serverTrouble))
    }
    $('#invite').hidden = !online() || !!talkingTo
  }
  serverBar.classList.toggle('has-meta', !meta.hidden)

  // Unified + Salon button on both shared hub and private servers
  const canCreate = talkingTo
    ? false
    : onShared
      ? placeCaps().manageChannels
      : (inRoom && placeCaps().manageChannels)
  newRoom.hidden = !canCreate
  if (!newRoom.hidden) {
    const nrKey = big ? `pill:${lang}` : 'icon'
    newRoom.className = big ? 'b b-soft b-sm newroom-pill' : 'b b-soft b-icon b-sm'
    if (newRoom.dataset.ico !== nrKey) {
      newRoom.dataset.ico = nrKey
      newRoom.innerHTML = big ? `${icon('plus')}<span>${tr('Salon', 'Room')}</span>` : icon('plus')
    }
    newRoom.title = t.openRoom
    newRoom.setAttribute('aria-label', t.openRoom)
  }
  // The arrow only takes back from a step: a conversation, a place met by a link, a line being waited for.
  $('#home').hidden = !talkingTo && !(net.status === 'offline' && !navigationState.door)
  $('#door').hidden = !navigationState.door
  $('#people').hidden = !!navigationState.door
  paintDoor()
  paintFriends()
  paintUpdate()
  paintPeople()
  paintLines()
  paintScreen()
  paintControls()
  paintRing()
  readServerText()
  tellBadge()
  tellFriends()
  runMeters()
  whatsNewOnce()
  if (!accountState.inside || win.classList.contains('login')) {
    discoverPanel.reset()
    lootPanel.reset()
  } else {
    if (discoverPanel.isOpen() && settingsControlsState.prefs) discoverPanel.close()
    if (lootPanel.isOpen() && settingsControlsState.prefs) lootPanel.close()
  }
  win.classList.toggle('discover-open', discoverPanel.isOpen())
  discoverPanel.paint()
  lootPanel.paint()
  shell.paint()
  if (menu.open && menu.tag === 'conn:info' && !voice.channel && !voice.call) menu.close()
  syncTopNewRoom()
  syncSearch()
  syncVoiceTimerTicker()
  syncRoute('replace')
}

let friendsKnow = ''
/** Connected to which server and room: the server says it only to friends who are on it too. */
function tellFriends(): void {
  // In voice, the call's space, whichever is on screen.
  const base = voice.channel ? (voiceNet.status === 'online' ? voiceNet.base : '') : online() ? net.base : ''
  const room = base ? voice.channel : null
  const afk = isAfk(voiceRoom())
  const state = JSON.stringify([base, room, afk])
  if (state === friendsKnow) return
  friendsKnow = state
  home.where(base, room, afk)
}
/** Friends' words not read and requests not answered: what the friends' half counts. */
export const peopleWaiting = (): number => (marksOn() ? [...home.friends.values()].reduce((sum, one) => sum + one.unread, 0) + home.asks.size : 0)
/**
 * What the app's icon counts, on every system (the Mac's dock, Windows' taskbar, a Linux dock, a browser's tab): what is
 * for you alone. Friends' words and requests, and the rooms where someone tagged you. A room merely
 * written in lights inside the app, never the icon: the place everyone shares talks all day.
 */
const forYou = (): number => peopleWaiting() + (marksOn() ? [...taggedIn.values()].reduce((sum, one) => sum + one, 0) + tagsAway.size : 0)
let badgeKnows = 0
function tellBadge(): void {
  const count = forYou()
  if (count === badgeKnows) return
  badgeKnows = count
  void rooftop.badge(count)
}

// who talks: the row lights with the real voice
const level = (time: number, k: number): number => clamp(.5 + .42 * Math.sin(time * 13 + k) * Math.sin(time * 5.3 + k * 2) + .28 * Math.sin(time * 29 + k * 3), .06, 1)
onVoices((time) => {
  let ours = 0
  const myLive = voice.line.me
  if (myLive && voice.transmitting && voice.speaking(myLive)) presenceState.lastVoiceTalkAt = Date.now()
  document.querySelectorAll<HTMLElement>(':is(.p, .stage-seat, .fs-dot)[data-id]').forEach((row) => {
    const id = row.dataset.id!
    const talking = voice.speaking(id) && !net.members.get(id)?.voice?.muted
    if (talking) {
      const v = level(time, id.charCodeAt(0))
      row.classList.add('talking')
      row.style.setProperty('--v', v.toFixed(2))
      if (id === net.me && voice.transmitting) ours = v
    } else if (row.classList.contains('talking')) {
      row.classList.remove('talking')
      row.style.setProperty('--v', '0')
    }
  })
  return ours
})
