/** The people of each room, the room rows and the room form. */
import { spaceBase, spaceSlug } from '../../../../shared/spaces'
import { baseKey } from '../../spaces'
import { type Channel, isAfkChannel, type Member } from '../../../../shared/protocol'
import { dmInfoEffectiveOpen } from '../../../../shared/dm-ui'
import { classifyInviteCopyLink } from '../../../../shared/invite-funnel'
import { icon } from '../../icons'
import { setEmojiText } from '../../runtime/emoji-sprites'
import { glyphButton, textButton } from '../../buttons'
import { groupChannelsByCategory } from '../../../../shared/mobile-gestures'
import { t, lang } from '../../words'
import { win, after } from '../../scene'
import { $, act, addresses, kept, make, net, rooftop, voice } from '../core'
import '../shell'
import {
  accountState, activeProfileForContext, binding, buildSharedHallSections, categoryMenu, closeMenu,
  collapsedCategories, conversation, defaultAvatar, enter, friendsState, hallFriendSearch, hallFriendsSection,
  type HallRoomEntry, hasMobileSpaceRail, home, isAfk, isSelfGuest, isStreamerMode, keysState, leadsRoom, marksOn, menu,
  navigationState, online, openAddSpaceModal, openRoomModal, openRoomWindow, openSpaceMenu, outranks, paint, placeCaps, profileAvatarUrl, ranked, rankIn, reportTelemetry, resolveAvatarUrl,
  roomIsNew, roomMembers, roomNote, roomPicture, rooms, roomVoiceTimerStart, screensState, searchState, shared,
  serverCardBanner, serverCardBody, serverCardLogo, serverCardSig, showNoticeToast, sidebarState, spacesInOrder, stampVoiceTimer, streamPopouts, tagCount, textOf, tr, voiceAway,
} from '../index'

/** What other parts of the app change here: one object, since a module's own variables can't be assigned from outside. */
export const roomPeopleState = {} as {
  browseHall: boolean
  headerTopicEditing: boolean
}

// ---- the people of each room: rows are kept, so someone arriving lights up and someone leaving burns

const rows = new Map<string, HTMLElement>()
const seen = new Map<string, number>()
let firstPaint = true

export function clearPeople(): void {
  rows.clear()
  seen.clear()
  firstPaint = true
  $('#people').replaceChildren()
}

function roomRow(room: Channel, count: number): HTMLElement {
  const key = `room:${room.id}`
  let el = rows.get(key)
  if (!el) {
    el = make('div', 'room')
    el.dataset.room = room.id
    const name = make('span', 'rname')
    const glyph = make('i', 'roomico')
    el.append(name, glyph, moreButton(), ...(room.kind === 'voice' ? [make('small', 'rtimer')] : []), make('small', 'rcount'))
    rows.set(key, el)
  }
  el.classList.toggle('mine', voice.channel === room.id)
  el.classList.toggle('text-only', room.kind === 'text')
  el.toggleAttribute('data-here', count > 0)
  el.toggleAttribute('data-reading', win.classList.contains('extended') && !conversation() && room.id !== 'between' && (searchState.readRoom ? searchState.readRoom === room.id : voice.channel === room.id))
  // Written there since its text was last on screen: lit. One's own room in the place everyone shares: its menu.
  el.toggleAttribute('data-new', marksOn() && room.id !== 'between' && roomIsNew(net.base, room.id))
  el.toggleAttribute('data-own', !!room.owner && room.owner === net.me)
  // Lines that tag you in its text and you have not read: how many, in red, beside its name.
  const tags = marksOn() ? tagCount(textOf(room).channel?.id) : 0
  const tagged = tags > 0
  el.classList.toggle('tagged', tagged)
  const nameEl = el.firstElementChild as HTMLElement
  if (tagged) nameEl.dataset.tags = tags > 99 ? '99+' : String(tags)
  else delete nameEl.dataset.tags
  el.title = tagged ? t.taggedHere : ''
  if (nameEl.dataset.rawName !== room.name) {
    nameEl.dataset.rawName = room.name
    setEmojiText(nameEl, room.name)
  }
  const glyph = el.querySelector<HTMLElement>(':scope > i.roomico')!
  const roomImgSrc = room.id !== 'between' && room.image ? net.file(room.image) : ''
  const baseKind = room.id === 'between' ? 'users' : room.kind === 'text' ? 'hash' : isAfkChannel(room, net.info) ? 'volume-x' : room.access === 'key' ? 'lock' : 'volume-2'
  const kind = roomImgSrc ? `${baseKind}+img:${roomImgSrc}` : baseKind
  if (glyph.dataset.kind !== kind) {
    glyph.dataset.kind = kind
    glyph.classList.toggle('rhash', baseKind === 'hash')
    glyph.classList.toggle('has-img', !!roomImgSrc)
    const typeSpan = make('span', 'roomico-type')
    if (baseKind === 'hash') typeSpan.textContent = '#'
    else typeSpan.innerHTML = icon(baseKind)
    glyph.replaceChildren(typeSpan, ...(roomImgSrc ? [roomPicture(roomImgSrc)] : []))
  }
  const rtimer = el.querySelector<HTMLElement>(':scope > small.rtimer')
  if (rtimer) {
    const startedAt = room.id !== 'between' ? roomVoiceTimerStart(room, count) : null
    rtimer.classList.toggle('live', !voiceAway() && voice.channel === room.id)
    stampVoiceTimer(rtimer, startedAt)
  }
  const rcount = el.querySelector<HTMLElement>(':scope > small.rcount')!
  rcount.textContent = count ? String(count) : ''
  // Live IRC topic on a quiet second line only when set; empty rooms stay one crisp line.
  let topicEl = el.querySelector<HTMLElement>(':scope > .roomtopic')
  if (room.topic) {
    if (!topicEl) { topicEl = make('div', 'roomtopic'); el.append(topicEl) }
    if (topicEl.textContent !== room.topic) topicEl.textContent = room.topic
    topicEl.title = room.topic
  } else if (topicEl) topicEl.remove()
  return el
}

/** What a row can do, for those who do not think of a right click. */
export function moreButton(): HTMLButtonElement {
  const button = glyphButton('more b b-quiet b-icon b-sm', 'more', t.more)
  return button
}

/** Who may set or clear a room's live topic: whoever leads it or is currently inside (except AFK, never a guest). */
export const mayEditTopic = (room: Channel | undefined): boolean =>
  !!room && room.id !== 'between' && !isAfk(room) && !isSelfGuest(room) && (leadsRoom(room) || voice.channel === room.id)

export let roomFilter = ''
roomPeopleState.headerTopicEditing = false
/** Browsing the full-window Hall while still live in a voice room (identical in wide and compact). */
roomPeopleState.browseHall = false
export const DM_INFO_PREF = 'rooftop.dmInfoPanel'
export const EXPANDED_LONG_MSGS_CAP = 256
export const expandedLongMsgs = new Set<string>()
export const longMsgKey = (friend: string | null, id: number): string => `${friend ? `dm:${friend}` : 'room'}:${id}`
export const dmInfoOpenNow = (): boolean => dmInfoEffectiveOpen(kept.get(DM_INFO_PREF), window.innerWidth)

export function roomFilterField(onInput: () => void): HTMLElement {
  const wrap = make('div', 'roomfind')
  const input = make('input', 'find')
  input.type = 'search'
  input.placeholder = t.filterRooms
  input.value = roomFilter
  input.spellcheck = false
  input.addEventListener('input', () => { roomFilter = input.value; onInput() })
  wrap.append(input)
  return wrap
}

function personRow(member: Member, _room?: Channel): HTMLElement {
  const key = `person:${member.id}`
  let el = rows.get(key)
  if (!el) {
    el = make('div', 'p')
    el.dataset.id = member.id
    // How they sound, apart from who they are: the mic at the left, their face, their name, then what they show.
    el.append(make('b', 'voice'), make('i'), make('span'), make('div', 'state'), moreButton())
    rows.set(key, el)
    if (!firstPaint) {
      el.classList.add('ignite')
      const row = el
      after(1000, () => row.classList.remove('ignite'))
    }
  }
  el.classList.remove('tile', 'listener')
  el.classList.add('chip')
  el.classList.toggle('me-row', member.id === net.me)
  el.draggable = member.id !== net.me && outranks(member)
  const isMeRow = member.id === net.me
  const apRow = isMeRow ? activeProfileForContext(false) : undefined
  const rowName = apRow ? apRow.name : member.name
  ranked(el.querySelector<HTMLElement>(':scope > span')!, rankIn(member, member.voice?.channel)).textContent = rowName
  // Their photo, or with none their assigned round gaming portrait.
  const dot = el.querySelector<HTMLElement>(':scope > i')!
  const photo = `url("${apRow ? (profileAvatarUrl(apRow) ?? defaultAvatar(rowName)) : resolveAvatarUrl(member.avatar, 'server', member.name)!}")`
  if (dot.dataset.photo !== photo || dot.textContent !== '') {
    dot.dataset.photo = photo
    dot.style.backgroundImage = photo
    dot.textContent = ''
    dot.classList.remove('letter')
    el.classList.add('photo')
  }
  // The mic says how they sound: lit while they talk, struck through in red when cut, the headset when they hear nothing.
  // Deafened shows both, side by side: the mic cut, and the headset cut.
  const sound = !member.voice ? '' : member.voice.deafened ? 'deaf' : member.voice.muted ? 'mic-off' : 'mic'
  const mic = el.querySelector<HTMLElement>(':scope > .voice')!
  if (mic.dataset.sound !== sound) {
    mic.dataset.sound = sound
    mic.innerHTML = sound === 'deaf' ? icon('mic-off') + icon('headphone-off') : sound ? icon(sound) : ''
    mic.classList.toggle('off', sound !== 'mic' && !!sound)
    mic.classList.toggle('both', sound === 'deaf')
    mic.title = sound === 'deaf' ? t.deafened : sound === 'mic-off' ? t.muted : ''
  }
  // Anyone else in a call is cut for me in one click on their row, the way a game's voice does: the button shows on
  // hover, and stays while they are cut so the row says why they are silent.
  const escAttr = (s: string): string => s.replace(/[&"<>]/g, (c) => ({ '&': '&amp;', '"': '&quot;', '<': '&lt;', '>': '&gt;' }[c]!))
  const safeId = escAttr(member.id)
  const cut = member.id !== net.me && voice.listenTo(member.id).muted
  const hushTitle = escAttr(cut ? t.unmuteFor : t.muteFor)
  const hush = member.voice && member.id !== net.me ? `<button type="button" class="hush b b-quiet b-icon b-sm${cut ? ' cut' : ''}" data-hush="${safeId}" title="${hushTitle}" aria-label="${hushTitle}" aria-pressed="${cut}">${icon(cut ? 'volume-x' : 'volume-2')}</button>` : ''
  el.classList.toggle('cut', cut)
  // Sharing their screen or camera: LIVE in red (press to watch) + subtle camera badge when video is active.
  const onView = screensState.watching.includes(member.id)
  const popped = streamPopouts.has(member.id)
  const camBadge = member.voice?.cam ? `<i class="cam-mini" title="${escAttr(t.camLive)}">${icon('video')}</i>` : ''
  const watchTitle = escAttr(popped ? t.streamRedock : onView ? t.stopWatching : t.watchStream)
  const watchLabel = escAttr(popped ? t.streamPoppedBadge : onView ? 'LIVE' : t.liveWatchPill)
  const state = hush + camBadge + (member.voice?.screen ? `<button type="button" class="watch live b b-badge${onView ? ' active' : ''}${popped ? ' popped' : ''}" data-watch="${safeId}" title="${watchTitle}" aria-label="${watchTitle}" aria-pressed="${onView}">${watchLabel}</button>` : '')
  const box = el.querySelector<HTMLElement>(':scope > .state')!
  if (box.dataset.state !== state) { box.dataset.state = state; box.innerHTML = state }
  return el
}


export function paintPeople(): void {
  const box = $('#people')
  const mobRail = hasMobileSpaceRail()
  if (!online()) {
    if (mobRail) {
      const connecting = net.status === 'connecting' || navigationState.door === 'connecting'
      const hubOptedOut = home.hubLeft || kept.get('rooftop.hubLeft') === '1'
      const slugs = home.spaces.map((s) => s.slug).filter((s) => !(hubOptedOut && s === 'hub'))
      if (shared && !hubOptedOut && !slugs.includes('hub')) slugs.push('hub')
      const ordered = spacesInOrder(slugs)
      const firstOrdered = ordered[0] ? spaceBase(addresses.front, ordered[0]) : ''
      const isOptedOutHub = (b: string): boolean => Boolean(b && hubOptedOut && ((shared && baseKey(b) === baseKey(shared)) || spaceSlug(addresses.front, b) === 'hub'))
      const liveNetBase = net.status !== 'idle' && !isOptedOutHub(net.base) ? net.base : ''
      const savedCurrent = !isOptedOutHub(kept.get('rooftop.current')) ? kept.get('rooftop.current') : ''
      const retryTarget = liveNetBase || savedCurrent || firstOrdered || (hubOptedOut ? '' : shared)
      const mode = connecting ? 'connecting' : retryTarget ? 'offline' : 'empty'
      const stateKey = `${lang}:${mode}:${retryTarget}`
      let loading = rows.get('mob:loading')
      if (!loading || loading.dataset.state !== stateKey) {
        loading = make('div', 'mob-srv-loading')
        loading.dataset.state = stateKey
        if (connecting) {
          loading.append(make('span', '', tr('Connexion au serveur…', 'Connecting to server…')))
        } else if (retryTarget) {
          loading.append(make('span', '', tr('Serveur hors ligne', 'Server offline')))
          const retryBtn = textButton('b b-soft b-sm', tr('Réessayer', 'Retry'), () => enter(retryTarget))
          loading.append(retryBtn)
        } else {
          loading.append(make('span', '', tr('Aucun serveur rejoint', 'No servers joined yet')))
          const addBtn = textButton('b b-main b-sm', tr('Ajouter un serveur', 'Add a server'), () => openAddSpaceModal())
          loading.append(addBtn)
        }
        rows.set('mob:loading', loading)
      }
      if (box.firstElementChild !== loading || box.childElementCount !== 1) box.replaceChildren(loading)
    }
    return
  }
  const now = Date.now()
  const people = [...net.members.values()].filter((m) => m.online)
  for (const id of seen.keys()) if (!net.members.get(id)?.online) seen.delete(id)
  const countIn = (roomId: string): number => roomMembers(roomId).length
  const allRooms = [...rooms()].sort((a, b) => Number(isAfk(a)) - Number(isAfk(b)) || countIn(b.id) - countIn(a.id) || a.position - b.position)
  const q = allRooms.length > 6 ? roomFilter.trim().toLowerCase() : ''
  const list = q ? allRooms.filter((r) => r.name.toLowerCase().includes(q) || (r.topic ?? '').toLowerCase().includes(q)) : allRooms
  const byName = (a: Member, b: Member): number => a.name.localeCompare(b.name)
  const order: HTMLElement[] = []
  const keptNodes = new Set<HTMLElement>()
  let restoreHallSearch: readonly [number, number] | null = null
  if (allRooms.length > 6) {
    let filterEl = rows.get('room:filter')
    if (!filterEl) { filterEl = roomFilterField(paintPeople); rows.set('room:filter', filterEl) }
    order.push(filterEl)
  }
  if (!win.classList.contains('inroom') && voice.settings.mode === 'ptt' && !binding && !voice.listening) order.push(keyRow())
  const canManageRooms = placeCaps().manageChannels
  // Rooms are made by whoever manages the place's channels, on the hub too (20 Dec. 2026).
  const canCreateAnyRoom = canManageRooms
  if (roomNote) order.push(roomNoteRow())
  if (net.base === shared && !mobRail) {
    const canAdd = canCreateAnyRoom
    const entries: HallRoomEntry[] = allRooms.map((room) => {
      const here = roomMembers(room.id).sort(byName)
      return {
        id: room.id,
        kind: room.kind,
        name: room.name,
        topic: room.topic,
        ...(room.image ? { image: net.file(room.image) } : {}),
        ephemeral: !!room.ephemeral,
        permanent: !room.ephemeral,
        readonly: !!room.readonly,
        mine: leadsRoom(room),
        peopleCount: here.length,
        hasLiveScreen: here.some((m) => !!m.voice?.screen),
        isMyVoice: voice.channel === room.id,
        isNew: roomIsNew(net.base, room.id),
        tags: tagCount(textOf(room).channel?.id),
        peopleNames: here.map((m) => m.name),
        renderFaces: () => here.map((m) => {
          const node = personRow(m, room)
          keptNodes.add(node)
          return node
        }),
        openMore: () => openRoomModal(room.id),
      }
    })
    for (const sec of buildSharedHallSections(entries, net.base, { canCreate: canAdd, onCreate: () => openRoomWindow(), onRefresh: paint })) {
      keptNodes.add(sec)
      order.push(sec)
    }
    if (accountState.inside) {
      const fSig = JSON.stringify([lang, marksOn(), home.version, hallFriendSearch, friendsState.friendNote])
      let fSec = rows.get('hall:friends')
      if (!fSec || fSec.dataset.shown !== fSig) {
        const activeEl = document.activeElement?.id === 'hallfriendfind' ? (document.activeElement as HTMLInputElement) : null
        if (activeEl) restoreHallSearch = [activeEl.selectionStart ?? activeEl.value.length, activeEl.selectionEnd ?? activeEl.value.length]
        const built = hallFriendsSection()
        if (built) {
          if (fSec) {
            fSec.className = built.className
            fSec.replaceChildren(...built.childNodes)
            fSec.dataset.shown = fSig
          } else {
            built.dataset.shown = fSig
            rows.set('hall:friends', built)
            fSec = built
          }
        }
      }
      if (fSec) order.push(fSec)
    }
  } else {
    if (mobRail) {
      const srvName = net.info?.name || 'Rooftop'
      const srvPriv = net.info?.access === 'private'
      const srvSlug = spaceSlug(addresses.front, net.base)
      const headSig = `${srvName}|${srvPriv ? 1 : 0}|${srvSlug}|${lang}|${serverCardSig()}`
      let srvHead = rows.get('mob:srv-head')
      if (!srvHead || srvHead.dataset.shown !== headSig) {
        srvHead = make('div', 'mob-srv-head')
        srvHead.dataset.shown = headSig
        const titleBtn = make('button', 'go mob-srv-title') as HTMLButtonElement
        titleBtn.type = 'button'
        titleBtn.append(serverCardLogo(), make('span', 'mob-srv-name', srvName))
        if (srvPriv) {
          const lk = make('i', 'mob-srv-lock')
          lk.innerHTML = icon('lock')
          titleBtn.append(lk)
        }
        const chev = make('i', 'mob-srv-chev')
        chev.innerHTML = icon('chevron-down')
        titleBtn.append(chev)
        titleBtn.addEventListener('click', (ev) => {
          ev.stopPropagation()
          if (menu.open && menu.tag === 'space:head') closeMenu()
          else openSpaceMenu(titleBtn, srvSlug, 'space:head')
        })
        srvHead.append(titleBtn)
        const banner = serverCardBanner()
        const card = make('div', 'mob-srv-card')
        card.dataset.shown = headSig
        card.append(...(banner ? [banner] : []), srvHead, serverCardBody())
        srvHead = card
        rows.set('mob:srv-head', srvHead)
      }
      order.push(srvHead)
    }
    const canManageCh = placeCaps().manageChannels
    const canReorder = canManageCh
    const canAddChan = canManageCh
    const grouped = groupChannelsByCategory(list, net.categories, lang)
    const hasStructuredCats = grouped.categories.length > 0 || (grouped.uncategorizedText.length > 0 && grouped.uncategorizedVoice.length > 0) || canAddChan
    const isVisibleWhenCollapsed = (room: Channel): boolean => {
      if (q) return true
      if (room.kind === 'voice' && (voice.channel === room.id || roomMembers(room.id).length > 0)) return true
      if (marksOn() && (roomIsNew(net.base, room.id) || tagCount(textOf(room).channel?.id) > 0)) return true
      return false
    }
    const pushRoomWithMembers = (room: Channel): void => {
      const here = room.kind === 'text' ? [] : roomMembers(room.id).sort(byName)
      order.push(roomRow(room, here.length))
      order.push(...here.map((m) => personRow(m, room)))
    }
    const pushMobCat = (
      key: string,
      label: string,
      collapsed: boolean,
      onToggle: () => void,
      customCatId: string | null,
      textKind: boolean,
    ): void => {
      const cat = make('div', 'mob-cat')
      if (customCatId) cat.dataset.cbCat = customCatId
      const tog = make('button', 'go mob-cat-toggle') as HTMLButtonElement
      tog.type = 'button'
      tog.setAttribute('aria-expanded', String(!collapsed))
      tog.innerHTML = `${icon(collapsed ? 'chevron-right' : 'chevron-down')}<span></span>`
      tog.lastElementChild!.textContent = label
      tog.addEventListener('click', onToggle)
      cat.append(tog)
      if (canAddChan || (customCatId && canReorder)) {
        const acts = make('div', 'mob-cat-acts')
        if (canAddChan) {
          const says = customCatId
            ? tr('Créer un salon dans la catégorie', 'Create channel in category')
            : textKind ? tr('Créer un salon texte', 'Create text channel') : tr('Créer un salon vocal', 'Create voice channel')
          const plus = glyphButton('go mob-cat-btn', 'plus', says, (ev) => {
            ev.stopPropagation()
            openRoomWindow({ kind: textKind ? 'text' : 'voice', categoryId: customCatId })
          })
          acts.append(plus)
        }
        if (customCatId && canReorder) {
          const more = glyphButton('go mob-cat-btn', 'more', tr('Gérer la catégorie', 'Manage category'), (ev) => { ev.stopPropagation(); categoryMenu(customCatId, 0, 0, more) })
          acts.append(more)
        }
        cat.append(acts)
      }
      rows.set(`mobcat:${key}`, cat)
      order.push(cat)
    }
    if (hasStructuredCats) {
      const showDefaultHeaders = grouped.categories.length === 0
      const voiceFirst = grouped.uncategorizedVoice.length > 0
        && grouped.uncategorizedText.length > 0
        && grouped.uncategorizedVoice[0]!.position < grouped.uncategorizedText[0]!.position
      const pushMobTextSection = (): void => {
        if (grouped.uncategorizedText.length || canAddChan) {
          pushMobCat('text', tr('SALONS TEXTE', 'TEXT CHANNELS'), !q && sidebarState.spaceTextCollapsed, () => { sidebarState.spaceTextCollapsed = !sidebarState.spaceTextCollapsed; paint() }, null, true)
          for (const room of grouped.uncategorizedText) {
            if (q || !sidebarState.spaceTextCollapsed || isVisibleWhenCollapsed(room)) pushRoomWithMembers(room)
          }
        }
      }
      const pushMobVoiceSection = (): void => {
        if (grouped.uncategorizedVoice.length || canAddChan) {
          pushMobCat('voice', tr('SALONS VOCAUX', 'VOICE CHANNELS'), !q && sidebarState.spaceVoiceCollapsed, () => { sidebarState.spaceVoiceCollapsed = !sidebarState.spaceVoiceCollapsed; paint() }, null, false)
          for (const room of grouped.uncategorizedVoice) {
            if (q || !sidebarState.spaceVoiceCollapsed || isVisibleWhenCollapsed(room)) pushRoomWithMembers(room)
          }
        }
      }
      if (showDefaultHeaders) {
        if (voiceFirst) {
          pushMobVoiceSection()
          pushMobTextSection()
        } else {
          pushMobTextSection()
          pushMobVoiceSection()
        }
      } else {
        const uncatOrdered = [...grouped.uncategorizedText, ...grouped.uncategorizedVoice]
          .sort((a, b) => (a.position - b.position) || a.name.localeCompare(b.name, lang))
        for (const room of uncatOrdered) pushRoomWithMembers(room)
      }
      for (const { category, channels: catRooms } of grouped.categories) {
        if (q && !catRooms.length) continue
        const collapsed = !q && collapsedCategories.has(category.id)
        const isVoiceCat = (catRooms.length > 0 && catRooms.every((r) => r.kind === 'voice')) || /\b(?:voc|voice|vocal|vocaux)\b/i.test(category.name)
        pushMobCat(
          category.id,
          category.name,
          collapsed,
          () => {
            if (collapsedCategories.has(category.id)) collapsedCategories.delete(category.id)
            else collapsedCategories.add(category.id)
            paint()
          },
          category.id,
          canManageCh && !isVoiceCat,
        )
        for (const room of catRooms) {
          if (q || !collapsed || isVisibleWhenCollapsed(room)) pushRoomWithMembers(room)
        }
      }
    } else {
      for (const room of list) pushRoomWithMembers(room)
    }
    if (!allRooms.length) {
      let empty = rows.get('room:empty')
      if (!empty) { empty = make('div', 'norooms'); rows.set('room:empty', empty) }
      const canAdd = canCreateAnyRoom
      const shown = `${canAdd}|${lang}`
      if (empty.dataset.shown !== shown) {
        empty.dataset.shown = shown
        empty.replaceChildren(make('p', '', t.noRooms))
        if (canAdd) empty.append(act(`+ ${t.addRoom}`, true, () => openRoomWindow()))
      }
      order.push(empty)
    }
  }
  for (const member of people) {
    if (member.voice) seen.delete(member.id)
    else if (!seen.has(member.id)) seen.set(member.id, now)
  }
  if (people.length <= 1 && !net.info?.open) order.push(aloneRow())

  // Who left burns where they stood; who moved keeps their row.
  const wanted = new Set(order)
  for (const el of keptNodes) wanted.add(el)
  for (const [key, el] of rows) {
    if (wanted.has(el)) continue
    // On the way to another room (a moment with no room at all): the row waits, unseen, for where they land; no fire.
    const id = key.startsWith('person:') ? key.slice('person:'.length) : ''
    if (id && seen.has(id) && net.members.get(id)?.online) { el.remove(); continue }
    rows.delete(key)
    if (key.startsWith('person:') && !firstPaint) {
      el.classList.remove('ignite')
      el.classList.add('burn')
      after(800, () => el.remove())
    } else el.remove()
  }
  let cursor = box.firstElementChild
  for (const el of order) {
    if (el === cursor) cursor = cursor.nextElementSibling
    else box.insertBefore(el, cursor)
  }
  while (cursor) {
    const next = cursor.nextElementSibling
    if (!wanted.has(cursor as HTMLElement) && !cursor.classList.contains('burn')) cursor.remove()
    cursor = next
  }
  if (restoreHallSearch) {
    const inp = box.querySelector<HTMLInputElement>('#hallfriendfind')
    if (inp) { inp.focus(); inp.setSelectionRange(restoreHallSearch[0], restoreHallSearch[1]) }
  }

  if (list.length) firstPaint = false
}

function roomNoteRow(): HTMLElement {
  let el = rows.get('roomnote')
  if (!el) { el = make('p', 'bad roomnote'); rows.set('roomnote', el) }
  el.textContent = roomNote
  return el
}
/** No key yet: you hear them, nobody hears you. A letter chosen for you would open your mic each time you type it elsewhere. */
function keyRow(): HTMLElement {
  let el = rows.get('key')
  if (!el) {
    el = make('div', 'keyrow')
    el.append(make('p', '', t.keyLine), act(t.pickKey, false, () => { keysState.capturing = true; paint() }))
    rows.set('key', el)
  }
  const pick = el.lastElementChild as HTMLButtonElement
  pick.textContent = keysState.capturing ? t.pressKey : t.pickKey
  pick.classList.toggle('waiting', keysState.capturing)
  return el
}
function aloneRow(): HTMLElement {
  const key = 'alone'
  let el = rows.get(key)
  if (!el) {
    el = make('div', 'alone')
    el.append(make('p', '', t.aloneLine), act(t.copyLink, true, () => copyInvite(el!.lastElementChild as HTMLButtonElement, t.copyLink)))
    rows.set(key, el)
  }
  return el
}

/** The name of a place under the host: rooftop.gg/i/<name> is its link. A server of its own keeps its address. */
export const placeName = (base: string): string => {
  try {
    const under = new URL(addresses.front).host.replace(/^new\./, '.')
    const { host } = new URL(base)
    return host.endsWith(under) ? host.slice(0, -under.length) : ''
  } catch { return '' }
}
export const activeBase = (): string => (online() ? net.base : shared)
const activeInvite = (): string => (online() ? net.invite : '')
export const inviteLink = (base = activeBase(), key = activeInvite()): string => {
  const name = placeName(base)
  // The place's name and its key, nothing more: the page answers in the friend's own language, not the sender's
  // (2026-11-06: « l'URL quand on invite quelqu'un, elle n'est pas jolie »). A server at its own address keeps « /join ».
  return name ? `${addresses.site}/i/${name}${key ? `#${key}` : ''}` : `${base}/join?lang=${lang}${key ? `#i=${key}` : ''}`
}
export function copyInvite(button: HTMLButtonElement, label: string, link = inviteLink()): void {
  if (isStreamerMode()) {
    showNoticeToast(
      tr('Lien d\'invitation masqué (Mode Streamer)', 'Invite link hidden (Streamer Mode)'),
      'warn',
    )
    return
  }
  void rooftop.copy(link)
  reportTelemetry('ux_invite_funnel', classifyInviteCopyLink(link))
  button.textContent = t.copied
  setTimeout(() => { button.textContent = label }, 1600)
}
