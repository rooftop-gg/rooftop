/** The shell around every screen: Home, Messages, the call pill and Profile, and the small helpers they share. */
import { spaceSlug, spaceBase } from '../../../../shared/spaces'
import { personStatus } from '../../../../shared/home'
import { filterDiscoverableVoiceRooms } from '../../../../shared/home-sections'
import type { ToggleKeys } from '../../../../shared/hotkeys'
import { accessWho } from '../../../../shared/roles'
import { createShell } from './shell'
import { baseKey } from '../../spaces'
import { lang, t } from '../../words'
import { win } from '../../scene'
import { addresses, isUniversalLobbyRoom, kept, net, rooftop, viewer, voice, voiceNet } from '../core'
import {
  placeCaps,
  accountState, activeProfileForContext, activeVoiceTimerStart, askRoom, callIn, catchupItemsCache,
  catchupHiddenServers, catchupStatus, catchupUnreadOnly, channelCaps, clearCatchupHiddenServers, clearHomeFeedCache, closeDm, closeMenu, conversation, createAvatar, enter, face, faceOf, feedbackUi, feedSelectedServer,
  friendsState, getHomeFeedServers, goToFriend, hangUp, heroOf, home, inboxState, isAfk,
  isRoomPinned, isSelfGuest, joiningState, launchQuickVoiceRoom,
  leaveRoomVoice, linkMs, linkStats, discoverPanel, lootPanel, marksOn, me, menu, myRoom, myStatus, myStatusTip,
  navigationState, notesOpen, online, openAddSpaceModal, openConnectionInfoMenu, openDm, openProfilePage, openRoomChat,
  openRoomModal, openSpace, openSwitch, paint, peopleWaiting, profileAvatarUrl, refreshHomeFeed,
  reportTelemetry, requestJoinRoom, resolveAvatarUrl, roomActionsState, roomMembers, roomPeopleState,
  rooms, searchState, selectHomeFeedServer, setHero, setNotes, setPrefs, setTab,
  settingsControlsState, shared, sidebarState, spacesInOrder, statusDotClass, statusLabel, tagCount, talkName, textOf,
  toggleCatchupHiddenServer, toggleCatchupUnreadOnly, toggleHeadControl, toggleMicControl, toggleRoomPin, tr, trackZenhook, voiceDockShown,
} from '../index'

/** The server's own screen in front: what covered it closes. */
function showServer(): void {
  discoverPanel.close()
  lootPanel.close()
  if (notesOpen) setNotes(false)
  if (settingsControlsState.prefs) setPrefs(false)
  if (inboxState.tab !== 'community') setTab('community')
  roomPeopleState.browseHall = false
  searchState.readRoom = null
}
/** Top/bottom navigation & living Home feed (shell.ts): Accueil, Messages, + Salon, live call pill, Profil. */
export const shell = createShell({
  inside: () => accountState.inside && !win.classList.contains('login'),
  place: () => (settingsControlsState.prefs || inboxState.tab === 'settings' ? 'profile' : discoverPanel.isOpen() || lootPanel.isOpen() ? null : inboxState.tab === 'friends' ? 'messages' : win.classList.contains('inroom') ? 'room' : inboxState.tab === 'community' ? 'servers' : null),
  inRoom: () => win.classList.contains('inroom'),
  inActiveVoiceStage: () => {
    if (!voice.channel || settingsControlsState.prefs || discoverPanel.isOpen() || lootPanel.isOpen()) return false
    if (inboxState.tab !== 'community' || !!conversation() || roomPeopleState.browseHall) return false
    if (voiceNet.base && baseKey(voiceNet.base) !== baseKey(net.base)) return false
    if (searchState.readRoom && searchState.readRoom !== voice.channel) return false
    return win.classList.contains('inroom') && !win.classList.contains('chanread')
  },
  inDm: () => !!conversation() && inboxState.tab === 'friends' && !settingsControlsState.prefs,
  inActiveDmCall: () => !!voice.call && conversation() === voice.call && inboxState.tab === 'friends' && !settingsControlsState.prefs,
  waiting: () => peopleWaiting(),
  serversUnread: () => {
    if (!marksOn()) return 0
    let total = 0
    const curSlug = online() ? spaceSlug(addresses.front, net.base) : ''
    if (online()) {
      for (const r of rooms()) total += tagCount(textOf(r).channel?.id)
    }
    for (const sp of home.spaces) {
      if (sp.slug === curSlug) continue
      total += sp.mentions ?? 0
    }
    return total
  },
  standing: () => JSON.stringify([inboxState.tab, conversation(), voice.channel, voice.call, searchState.readRoom, settingsControlsState.prefs, navigationState.door === 'befriend' || navigationState.door === 'delete' || navigationState.door === 'password' ? navigationState.door : '']),
  clearForHome: () => { closeMenu(); discoverPanel.close(); lootPanel.close(); sidebarState.mobileMembersOpen = false; sidebarState.mobileServersOpen = false; if (notesOpen) setNotes(false); if (heroOf) setHero(null); if (settingsControlsState.prefs) setPrefs(false) },
  onOpenHome: () => { void refreshHomeFeed({ minAgeMs: 10_000 }) },
  onResetHome: () => { clearHomeFeedCache() },
  repaint: () => paint(),
  openServers: () => {
    // Set before anything closes: closing Settings or What's new paints, and a paint without it reopens Home.
    if (win.classList.contains('compact')) sidebarState.mobileServersOpen = true
    discoverPanel.close()
    lootPanel.close()
    sidebarState.mobileMembersOpen = false
    if (notesOpen) setNotes(false)
    if (settingsControlsState.prefs) setPrefs(false)
    if (win.classList.contains('compact')) {
      roomPeopleState.browseHall = true
      searchState.readRoom = null
      // No room is read any more: left set, the rooms' list kept the 170 px band of a room's screen.
      inboxState.reading = false
      sidebarState.mobileServersOpen = true
    }
    if (inboxState.tab !== 'community') setTab('community')
    if (!online() && navigationState.door !== 'connecting') {
      const hubOptedOut = home.hubLeft || kept.get('rooftop.hubLeft') === '1'
      const slugs = home.spaces.map((s) => s.slug).filter((s) => !(hubOptedOut && s === 'hub'))
      if (shared && !hubOptedOut && !slugs.includes('hub')) slugs.push('hub')
      const ordered = spacesInOrder(slugs)
      const firstOrdered = ordered[0] ? spaceBase(addresses.front, ordered[0]) : ''
      const savedCurrent = kept.get('rooftop.current')
      const validCurrent = savedCurrent && !(hubOptedOut && ((shared && baseKey(savedCurrent) === baseKey(shared)) || spaceSlug(addresses.front, savedCurrent) === 'hub')) ? savedCurrent : ''
      const preferred = validCurrent || firstOrdered || (hubOptedOut ? '' : shared)
      if (preferred) {
        enter(preferred)
        return
      }
    }
    paint()
  },
  openMessages: () => {
    // Messages keeps the friends & DM list in the left column; tapping Messages inside a mobile DM returns to the list.
    discoverPanel.close()
    lootPanel.close()
    sidebarState.mobileMembersOpen = false
    if (notesOpen) setNotes(false)
    if (settingsControlsState.prefs) setPrefs(false)
    if (win.classList.contains('compact') && inboxState.tab === 'friends' && conversation()) { closeDm(); return }
    setTab('friends')
  },
  openProfile: () => { discoverPanel.close(); lootPanel.close(); sidebarState.mobileMembersOpen = false; openProfilePage() },
  openSearch: () => { openSwitch() },
  openFeedback: () => { void feedbackUi.open() },
  isStaff: () => home.staff,
  downloadApp: () => rooftop.platform === 'web' && addresses.site
    ? { url: `${addresses.site}/download?lang=${lang}`, label: t.getTheApp, track: () => trackZenhook('download_app_click') }
    : null,
  toggleAddFriend: () => {
    friendsState.addOpen = !friendsState.addOpen
    friendsState.friendNote = ''
    paint()
    if (friendsState.addOpen) setTimeout(() => document.getElementById('addfriend')?.focus(), 0)
  },
  canCreateRoom: () => placeCaps().manageChannels,
  isSelfGuest: () => isSelfGuest(),
  launchQuickVoice: () => launchQuickVoiceRoom(),
  openAddServer: () => openAddSpaceModal(),
  createRoom: (name, topic, closed) => {
    if (isSelfGuest()) return
    reportTelemetry('feat_quick_launch', 'starter')
    discoverPanel.close()
    lootPanel.close()
    if (notesOpen) setNotes(false)
    if (settingsControlsState.prefs) setPrefs(false)
    if (inboxState.tab !== 'community') setTab('community')
    if (online()) {
      askRoom({ name, topic: topic ?? '', closed: !!closed })
    } else if (shared) {
      roomActionsState.wantRoom = { kind: 'voice', name, topic: topic ?? '', categoryId: null, closed: !!closed, encrypted: false }
      enter(shared)
    }
  },
  friendLink: () => `${addresses.site}/i/@${encodeURIComponent(kept.get('rooftop.name'))}`,
  copy: (text) => { void rooftop.copy(text) },
  friends: () => [...home.friends.values()].filter((f) => !f.official),
  discoverRooms: () => {
    const friendNames = new Set([...home.friends.values()].filter((f) => !f.official).map((f) => f.name.toLowerCase()))
    const list = filterDiscoverableVoiceRooms(rooms(), isAfk).map((r) => {
      const mems = roomMembers(r.id).slice().sort((a, b) => {
        const af = friendNames.has(a.name.toLowerCase()) ? 1 : 0
        const bf = friendNames.has(b.name.toLowerCase()) ? 1 : 0
        return bf - af || a.name.localeCompare(b.name, lang)
      })
      const hasStream = mems.some((m) => !!(m.voice?.screen || m.voice?.cam)) || !!r.watch || !!r.radio
      return {
        id: r.id,
        name: r.name,
        ...(r.topic ? { topic: r.topic } : r.watch ? { topic: `Watch · ${r.watch.title}` } : r.radio ? { topic: `Radio · ${r.radio.title}` } : {}),
        ...(r.image ? { image: net.file(r.image) } : {}),
        ...(accessWho(r) === 'key' ? { closed: true } : {}),
        members: mems.map((m) => {
          const isMe = m.id === net.me
          const ap = isMe ? activeProfileForContext(false) : undefined
          return { name: ap ? ap.name : m.name, ...((ap ? ap.avatar : m.avatar) ? { avatar: (ap ? ap.avatar : m.avatar)! } : {}) }
        }),
        hasStream,
        inThisRoom: voice.channel === r.id,
        persistent: !r.ephemeral,
        pinned: isRoomPinned(r.id),
        ...(tagCount(textOf(r)?.channel?.id) > 0 ? { mentions: tagCount(textOf(r)?.channel?.id) } : {}),
        ...(isUniversalLobbyRoom(r) ? { isLobby: true } : {}),
        canManage: channelCaps(r).edit || channelCaps(r).moderate || channelCaps(r).delete,
      }
    })
    list.sort((a, b) => {
      const af = a.members.filter((m) => friendNames.has(m.name.toLowerCase())).length
      const bf = b.members.filter((m) => friendNames.has(m.name.toLowerCase())).length
      return Number(b.inThisRoom) - Number(a.inThisRoom)
        || Number(bf > 0) - Number(af > 0)
        || bf - af
        || b.members.length - a.members.length
        || Number(b.hasStream) - Number(a.hasStream)
        || Number(b.persistent) - Number(a.persistent)
        || a.name.localeCompare(b.name, lang)
    })
    return list
  },
  faceOf: (person) => faceOf(person),
  memberFaceOf: (name, avatar) => face(name, resolveAvatarUrl(avatar, 'server') ?? '', 'round'),
  statusOf: (person) => { const st = personStatus(person); return { word: statusLabel(st), tone: st } },
  openDm: (id) => openDm(id),
  callDm: (id) => { callIn(id) },
  joinFriend: (where) => goToFriend(where),
  joinRoomById: (id) => {
    requestJoinRoom(id, {
      beforeJoin: () => {
        showServer()
        paint()
      },
    })
  },
  peekRoomById: (id) => { openRoomChat(net.base, id) },
  toggleRoomPin: (id) => { toggleRoomPin(id) },
  openRoomSettings: (id) => { openRoomModal(id) },
  myFace: () => {
    const ap = activeProfileForContext(!online() || inboxState.tab === 'friends')
    const name = ap.name || me()?.name || kept.get('rooftop.name') || ''
    return face(name, profileAvatarUrl(ap), 'round')
  },
  myName: () => activeProfileForContext(!online() || inboxState.tab === 'friends').name || me()?.name || kept.get('rooftop.name') || '',
  myPhotoKey: () => profileAvatarUrl(activeProfileForContext(!online() || inboxState.tab === 'friends')) ?? '',
  myStatusTone: () => myStatus(),
  myPresence: () => {
    const ap = activeProfileForContext(!online() || inboxState.tab === 'friends')
    const name = ap.name || me()?.name || kept.get('rooftop.name') || ''
    return { dot: statusDotClass(myStatus()), tip: myStatusTip(name) }
  },
  inRoomVoice: () => {
    const room = myRoom()
    return !!voice.channel && online() && !!room && !isAfk(room)
  },
  activeVoiceSpot: () => {
    if (!voice.channel || !online()) return null
    const slug = spaceSlug(addresses.front, voiceNet.base || net.base) ?? 'hub'
    return { slug, channelId: voice.channel }
  },
  voiceBanner: () => {
    if (document.fullscreenElement || win.classList.contains('mobile-tile-fs')) return null
    const showControls = !voiceDockShown()
    const ms = linkStats?.ms ?? linkMs
    const lost = linkStats?.lost ?? null
    const rawState = !voice.call && voiceNet.status !== 'online' ? 'reconnecting' : voice.mediaState
    const mediaState: 'connecting' | 'connected' | 'reconnecting' = rawState === 'idle' ? 'connecting' : rawState
    const pending = mediaState !== 'connected'
    const quality: 'ok' | 'warn' | 'bad' = pending
      ? 'warn'
      : ((lost !== null && lost >= 5) || (ms !== null && ms >= 220))
        ? 'bad'
        : ((lost !== null && lost >= 1.5) || (ms !== null && ms >= 110))
          ? 'warn'
          : 'ok'
    if (voice.call) {
      const name = home.friends.get(voice.call)?.name ?? talkName(voice.call)
      return {
        label: name,
        isCall: true,
        count: Math.max(2, home.calls.get(voice.call)?.length ?? 2),
        muted: voice.listening || voice.muted || voice.deafened,
        deafened: voice.deafened,
        pingMs: ms,
        startedAt: activeVoiceTimerStart(),
        quality,
        mediaState,
        showControls,
      }
    }
    const room = voiceNet.channels.find((c) => c.id === voice.channel) ?? myRoom()
    const connected = online() || voiceNet.status === 'online'
    if (!voice.channel || !connected || !room || isAfk(room)) return null
    const otherServer = !!voiceNet.base && baseKey(voiceNet.base) !== baseKey(net.base)
    const outsideServerView = otherServer || inboxState.tab !== 'community' || settingsControlsState.prefs || discoverPanel.isOpen() || lootPanel.isOpen() || shell.isHomeOpen()
    const srvName = outsideServerView
      ? (otherServer ? (voiceNet.info?.name || undefined) : (voiceNet.info?.name ?? net.info?.name ?? undefined))
      : undefined
    const livePeople = voiceNet.members.size > 0
      ? [...voiceNet.members.values()].filter((m) => m.voice?.channel === room.id).length
      : roomMembers(room.id).length
    return {
      label: room.name,
      serverName: srvName,
      isCall: false,
      count: Math.max(1, livePeople),
      muted: voice.listening || voice.muted || voice.deafened,
      deafened: voice.deafened,
      pingMs: ms,
      startedAt: activeVoiceTimerStart(),
      quality,
      mediaState,
      showControls,
    }
  },
  toggleMic: () => toggleMicControl(),
  toggleHead: () => toggleHeadControl(),
  leaveVoice: () => { if (voice.call) hangUp(); else leaveRoomVoice() },
  backToVoice: () => {
    if (voice.call) { openDm(voice.call); return }
    if (!voice.channel) return
    if (voiceNet.base && baseKey(voiceNet.base) !== baseKey(net.base)) {
      openSpace(voiceNet.base)
    }
    roomPeopleState.browseHall = false
    searchState.readRoom = null
    setTab('community')
  },
  openConnectionInfo: (anchor) => openConnectionInfoMenu(anchor),
  catchupItems: () => catchupItemsCache,
  catchupStatus: () => catchupStatus,
  retryCatchup: () => { void refreshHomeFeed() },
  feedServers: () => getHomeFeedServers(),
  feedSelectedServer: () => feedSelectedServer,
  onSelectFeedServer: (slug) => { selectHomeFeedServer(slug) },
  catchupUnreadOnly: () => catchupUnreadOnly,
  onToggleCatchupUnread: () => { toggleCatchupUnreadOnly() },
  catchupHiddenServers: () => catchupHiddenServers,
  onToggleCatchupHiddenServer: (slug) => { toggleCatchupHiddenServer(slug) },
  onClearCatchupHiddenServers: () => { clearCatchupHiddenServers() },
  openCatchupFilterMenu: (anchor) => {
    const srvs = getHomeFeedServers()
    if (srvs.length < 2) return
    const openPop = (): void => {
      menu.openFrom(anchor, (box) => {
        box.append(menu.section(tr('Serveurs dans « Tous »', 'Servers shown in "All"')))
        for (const srv of srvs) {
          const visibleInAll = !catchupHiddenServers.has(srv.slug)
          box.append(menu.item({
            icon: visibleInAll ? 'check' : 'eye-off',
            label: srv.name,
            checked: visibleInAll,
            keepOpen: true,
            run: () => {
              toggleCatchupHiddenServer(srv.slug)
              shell.paint()
              openPop()
            },
          }))
        }
        if (catchupHiddenServers.size > 0) {
          box.append(
            menu.sep(),
            menu.item({
              icon: 'eye',
              label: tr('Tout afficher', 'Show all servers'),
              run: () => {
                clearCatchupHiddenServers()
                shell.paint()
              },
            }),
          )
        }
      }, { tag: 'catchup-filter', preferAbove: false })
    }
    openPop()
  },
  peekFeedPostRoom: (serverSlug, channelId) => {
    const curSlug = online() ? spaceSlug(addresses.front, net.base) : null
    const targetUrl = serverSlug ? spaceBase(addresses.front, serverSlug) : null
    const isCurrent = !serverSlug || serverSlug === curSlug
      || (targetUrl ? (online() && baseKey(targetUrl) === baseKey(net.base)) : Boolean(online() && net.base))
    if (isCurrent) {
      openRoomChat(net.base, channelId)
      return
    }
    if (targetUrl) openRoomChat(targetUrl, channelId)
  },
  joinCatchupVoice: (serverSlug, channelId) => {
    const curSlug = online() ? spaceSlug(addresses.front, net.base) : null
    const targetUrl = serverSlug ? spaceBase(addresses.front, serverSlug) : null
    const isCurrent = !serverSlug || serverSlug === curSlug
      || (targetUrl ? (online() && baseKey(targetUrl) === baseKey(net.base)) : Boolean(online() && net.base))
    if (isCurrent) {
      requestJoinRoom(channelId, {
        beforeJoin: () => {
          showServer()
          paint()
        },
      })
      return
    }
    if (!targetUrl) return
    showServer()
    joiningState.goingTo = channelId; joiningState.goingToMessage = 0
    joiningState.wantReadOnly = false
    joiningState.joinedFromInvite = false
    enter(targetUrl)
  },
  catchupAuthorFace: (serverSlug, name, avatar, opts) => {
    const clean = (avatar ?? '').trim()
    let url = ''
    if (clean) {
      if (clean.startsWith('http://') || clean.startsWith('https://')) {
        url = clean
      } else if (/^[a-zA-Z0-9_-]+$/.test(clean)) {
        const curSlug = online() ? spaceSlug(addresses.front, net.base) : null
        if (curSlug === serverSlug) url = net.file(clean)
        else {
          const base = spaceBase(addresses.front, serverSlug)
          url = base ? `${base.replace(/\/$/, '')}/files/${clean}` : (resolveAvatarUrl(clean, 'server') ?? '')
        }
      } else {
        url = resolveAvatarUrl(clean, 'server') ?? ''
      }
    }
    if (opts?.isWebhook) {
      return createAvatar({
        kind: 'webhook',
        name,
        src: url || undefined,
        color: opts.color,
        iconName: 'rocket',
      })
    }
    return face(name, url || undefined, 'round')
  },
  catchupServerIconUrl: (serverSlug, iconId) => {
    const clean = (iconId ?? '').trim()
    if (!clean || !/^[a-zA-Z0-9_-]+$/.test(clean)) return undefined
    const curSlug = online() ? spaceSlug(addresses.front, net.base) : null
    if (curSlug === serverSlug) return net.file(clean)
    const base = spaceBase(addresses.front, serverSlug)
    return base ? `${base.replace(/\/$/, '')}/files/${clean}` : undefined
  },
  catchupMediaUrl: (serverSlug, raw) => {
    const clean = (raw ?? '').trim()
    if (!clean) return undefined
    if (clean.startsWith('https://')) return clean
    if (!/^[a-zA-Z0-9_-]+$/.test(clean)) return undefined
    const curSlug = online() ? spaceSlug(addresses.front, net.base) : null
    if (curSlug === serverSlug) return net.file(clean)
    const base = spaceBase(addresses.front, serverSlug)
    return base ? `${base.replace(/\/$/, '')}/files/${clean}` : undefined
  },
  openImage: (url) => { viewer.open(url) },
  onFeedTelemetry: (event, detail) => reportTelemetry(event, detail),
})
// Every answer the page waits for is asked here, before anything listens: from the first listener to the window's size
// the page builds itself in one go. A wait further down let a focus paint a state not made yet (the addons' list, 0.9.2).
export const [keptKey, keptToggles] = await Promise.all([
  rooftop.pttKey(),
  rooftop.keysGet().catch((): ToggleKeys => ({})),
])
