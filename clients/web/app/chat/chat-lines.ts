/** The chat's lines, painted. */
import { type Channel, type Message, formatSystemEvent, replyImageId } from '../../../../shared/protocol'
import { accessWho, mayWriteIn } from '../../../../shared/roles'
import { isGroupId, personStatus, GROUP_MAX, type Note, formatCallDuration } from '../../../../shared/home'
import { DM_INFO_DOCK_MIN_VP } from '../../../../shared/dm-ui'
import { icon } from '../../icons'
import { iconTextButton, textButton } from '../../buttons'
import { setEmojiText } from '../../runtime/emoji-sprites'
import { isMemberIgnored } from '../friends/ignored'
import { hugBubbles } from './bubble-width'
import { lineAuthor } from './line-author'
import { adaptBgSurface, effectiveStyleView } from '../../../../shared/profiles'
import { themeChatSurfaces } from '../../chatstyle-ui'
import { t, lang } from '../../words'
import { win } from '../../scene'
import { $, isUniversalLobbyRoom, kept, make, net, rooftop, voice } from '../core'
import { shell } from '../shell'
import {
  captureVisibleChatScroll,
  chatScrollScope,
  enterChatScrollScope,
  restoreChatScrollPosition,
  withProgrammaticScroll,
} from '../shell/viewport-scroll'
import type { TalkView } from './talk-view'
import {
  accountState, autoTranslateVisible, awayFromPresent, BLOCK, boardMode, boardView, callIn, cancelSmoothJump,
  canEditRoomImage as mayEditRoomImage, changeRoomPicture, closeBoard, closeDm, closeMenu, conversation, dayName, decryptChannelMessageForUi, discoverPanel, distFromBottom, dmInfoOpenNow,
  e2eeUiRev, e2eeUnreadableReasonFor, followJump, friendState, friendWhat, getMsgTranslationState, groupAvatarEl, groupDisplayName,
  home, iconButton, inboxState, inviteScope, isAfk, isBlocked, isEncryptedChannel, isEncryptedDmTarget, isLightTheme, isRoomTranslateOn, isTrustedRooftopServer,
  lineOf, linesBox, localFileUrl, lootPanel, marksOn, me, messageTextState, myName, myPhoto, myRoom,
  jumpInView, mainView, navigationState, noteAsMessage, paintBubbles, whereKey, online, openChannelE2eePopover, openGroupModal, paint, paintCallStrip, paintDmInfo,
  notifyOfChannel, paintInviteBanner, paintNewBanner, paintNoConversation, syncPins, paintRoomStage, paintTalkTopic, pausedIn,
  pendingHere, pendingLine, personOf, placeChildren, placeNames, presenceOf, rankIn, type Reacting,
  readerStyleView, readTags, refreshInviteCards, refreshLinkCards, resolveAttachmentUrl, resolveAvatarUrl,
  roomPicture, rooms, roomStageState, scrollToEnd, searchState, serverMark, settingsControlsState,
  soundEmoji, soundName, stamp, swapDraft, syncJumpBottom, syncVoiceNote,
  hasActiveJumpForView, isJumpSettling, syncTopNewRoom, tagsAway, textOf, thumb, told, togglePins, tr, translateEnabledByUser, jumpToDm, openMessage,
  translateScopeKey, translateState, translateTargetLang, typingDots, typingSentence, withOwnText, wordsWaiting, paintBar,
} from '../index'

/** The picture by a room's line, in the chat and over a stream alike: one's own photo, else the member's. */
export function roomLinePicture(author: string): string | undefined {
  const member = resolveAvatarUrl(net.members.get(author)?.avatar, 'server')
  return author === net.me ? myPhoto() ?? member : member
}

/** A room's line the chat keeps out of sight, and the stream's text with it: someone blocked, or quietly ignored. */
export function hiddenLine(message: Pick<Message, 'author'>): 'blocked' | 'ignored' | null {
  const member = net.members.get(message.author)
  if (isBlocked(member)) return 'blocked'
  if (isMemberIgnored(message.author, member?.name)) return 'ignored'
  return null
}

/** « X pinned a message to this channel. See all pinned messages. »: the first words lead to the line pinned, the last
 * ones open the panel of the pins. */
function pinSysLine(id: number, at: number, who: string, inConversation: boolean, jump: (() => void) | undefined, all: () => void): HTMLElement {
  const line = make('p', 'sysline sysline-pin')
  const body = make('span', 'sysline-body')
  const ico = make('span', 'sysline-ico')
  ico.innerHTML = icon('pin')
  const label = make('span', 'sysline-text')
  const said = `${who} ${inConversation
    ? tr('a épinglé un message dans cette conversation.', 'pinned a message to this conversation.')
    : tr('a épinglé un message dans ce salon.', 'pinned a message to this channel.')}`
  if (jump) {
    const go = textButton('sysline-link sysline-go', said, (event) => { event.stopPropagation(); jump() })
    go.title = t.replyJump
    label.append(go)
  } else label.append(said)
  const seeAll = textButton('sysline-link', tr('Voir tous les messages épinglés.', 'See all pinned messages.'), (event) => { event.stopPropagation(); all() })
  label.append(' ', seeAll)
  body.append(ico, label)
  line.append(body, make('time', 'sysline-at', stamp(at)))
  line.dataset.sys = String(id)
  line.title = stamp(at)
  return line
}

/** Bounded LRU cache of detached thread DOM fragments so A->B->A switches reuse live nodes & images in <1ms. */
const MAX_CACHED_THREADS = 8
interface ParkedThreadDom {
  fragment: DocumentFragment
  cache: Map<string, { sig: string; el: HTMLElement }>
  cacheSig: string
  marks: string
  lastLine: number
}
const threadDomLru = new Map<string, ParkedThreadDom>()
let mountedMainScope = ''

function parkCurrentMainThread(scope: string): void {
  if (!scope || !linesBox.childElementCount) return
  const fragment = document.createDocumentFragment()
  while (linesBox.firstChild) fragment.appendChild(linesBox.firstChild)
  threadDomLru.delete(scope)
  threadDomLru.set(scope, {
    fragment,
    cache: new Map(mainView.cache),
    cacheSig: mainView.cacheSig,
    marks: linesBox.dataset.marks ?? '',
    lastLine: searchState.lastLine,
  })
  while (threadDomLru.size > MAX_CACHED_THREADS) {
    const oldest = threadDomLru.keys().next().value
    if (oldest !== undefined) threadDomLru.delete(oldest)
    else break
  }
}

function takeParkedMainThread(scope: string): ParkedThreadDom | undefined {
  const hit = threadDomLru.get(scope)
  if (!hit) return undefined
  threadDomLru.delete(scope)
  return hit
}

/** Clear all parked thread DOM trees on sign-out or account switch (zero cross-account leaks). */
export function resetThreadDomCache(): void {
  threadDomLru.clear()
  mountedMainScope = ''
}

export function paintLines(): void {
  paintMain()
  // What changes every line (a theme, a translation, a profile) changes the bubbles' too.
  paintBubbles()
}
/** The colour a room asks behind its text. */
const roomBgOf = (room: Channel | undefined): string => room?.bg ? adaptBgSurface(room.bg, isLightTheme()).bg : ''

/** Messages, or a room's text: its head, where one writes, then its lines. */
function paintMain(): void {
  const inMessages = inboxState.tab === 'friends'
  const friend = conversation()
  const person = friend && !isGroupId(friend) ? home.friends.get(friend) : undefined
  const request = friend ? home.dmRequests.find(r => r.from === friend) : undefined
  const activeGroup = friend && isGroupId(friend) ? home.groups.get(friend) : undefined
  // The Messages view only ever renders direct conversations, never a server room's header/stage/pins.
  const room = inMessages ? undefined : (rooms().find((r) => r.id === searchState.readRoom) ?? myRoom())
  const { channel, own } = textOf(room)
  const talkLabel = $('#talklabel')
  // Named by what it is: the active voice room or standalone text channel by its name.
  const textName = room?.name ?? ''
  // A room's picture heads its text, where it has one.
  const roomImage = room?.image || (own ? channel?.image : undefined)
  const roomImageAt = roomImage ? net.file(roomImage) : ''
  const dmTyping = person && home.typing(person.id).length
    ? [person.name]
    : activeGroup
      ? home.typing(activeGroup.id).map((uid) => activeGroup.people.find((p) => p.id === uid)?.name).filter((n): n is string => !!n)
      : []
  const dmState = person
    ? (dmTyping.length
      ? t.typingShort
      : (person.online && person.where?.room ? `${tr('En vocal', 'In voice')} · ${friendState(person)}` : friendState(person)))
    : activeGroup
      ? (dmTyping.length ? typingSentence(dmTyping) : `${activeGroup.people.length} ${tr('membres', 'members')}`)
      : ''
  const inThisVoice = !friend && !!room && voice.channel === room.id && !win.classList.contains('chanread')
  const sidebarOpen = win.classList.contains('has-sidebar')
  const canEditRoomImage = !person && !activeGroup && !inMessages && !!room && mayEditRoomImage(room)
  const roomClosed = !person && !activeGroup && !inMessages && accessWho(room) === 'key'
  const dmE2eeOn = Boolean(friend && isEncryptedDmTarget(friend))
  const shownAs = person
    ? `${person.name}, ${dmState}|${personStatus(person)}|${person.mood ?? ''}|${dmTyping.length ? 'typing' : ''}|${person.avatar ?? ''}|${person.official ? '1' : ''}|${person.rooftopTeam ? '1' : ''}|${dmE2eeOn ? '1' : '0'}`
    : activeGroup
      ? `grp:${activeGroup.id}|${activeGroup.name}|${activeGroup.icon ?? ''}|${activeGroup.people.length}|${dmState}|${dmE2eeOn ? '1' : '0'}`
      : request ? `request:${request.from}:${request.name}` : (inMessages || !room) ? '' : `${room.id}|${room.kind}|${textName}|${roomImageAt}|${inThisVoice ? '1' : '0'}|${canEditRoomImage ? '1' : '0'}|${roomClosed ? '1' : '0'}`
  const many = !!person || (!activeGroup && !inMessages && !sidebarOpen && withOwnText().length > 1)
  if (talkLabel.dataset.shown !== `${shownAs}|${many}`) {
    talkLabel.dataset.shown = `${shownAs}|${many}`
    const makeDmE2eeBadge = (): HTMLSpanElement => {
      const pill = make('span', 'hv-e2ee-badge')
      pill.innerHTML = `${icon('shield-check')}<span>E2EE</span>`
      pill.title = tr('Chiffrement post-quantique actif (cliquer pour le code de sécurité)', 'Post-quantum E2EE active (click for safety code)')
      pill.addEventListener('click', (ev) => {
        ev.stopPropagation()
        const infoBtn = document.getElementById('dminfobtn')
        if (infoBtn && !infoBtn.classList.contains('on')) infoBtn.click()
      })
      return pill
    }
    // A friend is shown with their avatar + live presence dot (green/amber/red/muted ring) and clean name/status.
    if (person) {
      const nodes: Node[] = [presenceOf(person, true), friendWhat(person, dmState, dmTyping.length > 0)]
      if (dmE2eeOn) nodes.push(makeDmE2eeBadge())
      talkLabel.replaceChildren(...nodes)
    }
    else if (activeGroup) {
      const grpTitle = groupDisplayName(activeGroup)
      const what = make('span', 'what')
      const titleRow = make('span', 'grp-head-title')
      titleRow.append(make('b', '', grpTitle))
      if (dmE2eeOn) titleRow.append(makeDmE2eeBadge())
      const subEl = make('small', dmTyping.length ? 'is-typing' : '', dmState)
      what.append(titleRow, subEl)
      talkLabel.replaceChildren(groupAvatarEl(activeGroup), what)
    }
    else if (request) talkLabel.replaceChildren(make('b', '', request.name))
    else if (inMessages || !room) talkLabel.replaceChildren()
    else {
      const typeIco = make('i', `roomico${inThisVoice ? ' live' : ''}`)
      typeIco.innerHTML = icon(room.kind === 'text' ? 'hash' : inThisVoice ? 'audio-lines' : 'volume-2')
      const pic = roomImageAt ? roomPicture(roomImageAt) : null
      const editTarget = pic ?? typeIco
      if (canEditRoomImage) {
        const rid = room.id
        editTarget.classList.add('editable')
        editTarget.title = roomImageAt ? t.roomChangeImage : t.roomAddImage
        editTarget.addEventListener('click', (ev) => { ev.stopPropagation(); ev.preventDefault(); changeRoomPicture(rid) })
      }
      const titleSpan = make('span')
      setEmojiText(titleSpan, textName)
      const headNodes: Node[] = pic ? [typeIco, pic, titleSpan] : [typeIco, titleSpan]
      if (roomClosed) {
        const badge = make('span', 'hv-priv-badge')
        badge.innerHTML = `${icon('lock')}<span>${tr('Privé', 'Private')}</span>`
        headNodes.push(badge)
      }
      if (room.encrypted) {
        const e2eeBtn = iconTextButton('hv-e2ee-badge', 'shield-check', 'E2EE', (ev) => {
          ev.stopPropagation()
          openChannelE2eePopover(room, e2eeBtn)
        })
        e2eeBtn.title = tr('Chiffrement post-quantique actif (cliquer pour le code de sécurité)', 'Post-quantum E2EE active (click for safety code)')
        headNodes.push(e2eeBtn)
      }
      talkLabel.replaceChildren(...headNodes)
    }
    talkLabel.classList.toggle('person', !!person || !!activeGroup)
    talkLabel.classList.toggle('live', !person && inThisVoice)
    talkLabel.classList.toggle('is-static', !many)
    if (many) { talkLabel.insertAdjacentHTML('beforeend', icon('chevron-down')); talkLabel.title = person ? t.card : tr('Changer de salon', 'Switch room') } else talkLabel.title = ''
  }
  paintTalkTopic(friend || inMessages ? undefined : room)
  syncPins()
  paintInviteBanner(friend || inMessages ? undefined : room)
  paintRoomStage(friend || inMessages ? undefined : room)
  // Announcement-only channels hide the composer for regular members and show a calm notice.
  // Paused here: the field gives way to how long and until when, as on the desktop app; nothing typed to be refused.
  const pendingReq = request?.mode === 'compose' ? undefined : request
  const pausedUntil = !friend && room ? pausedIn.get(room.id) ?? 0 : 0
  const pausedLeft = pausedUntil - Date.now()
  // The one rule to write in a room, the field over a stream's too (`mayWriteIn`): read only, « Écrire » denied, paused.
  const canWriteHere = !pendingReq && Boolean(friend || !room || mayWriteIn(room, me(), net.roles, pausedUntil, Date.now()))
  const roBar = $('#readonlybar')
  roBar.hidden = canWriteHere
  const sayInput = $<HTMLTextAreaElement>('#sayinput')
  const wantPlaceholder = !friend && !inMessages && isUniversalLobbyRoom(room)
    ? tr('Pose une question rapide…', 'Ask a quick question…')
    : t.write
  if (sayInput.placeholder !== wantPlaceholder) sayInput.placeholder = wantPlaceholder
  if (pendingReq?.mode === 'history') {
    roBar.classList.remove('paused', 'dm-req-bar')
    delete roBar.dataset.reqKey
    roBar.textContent = tr('Historique en lecture seule', 'Read-only history')
  } else if (pendingReq) {
    roBar.classList.remove('paused')
    roBar.classList.add('dm-req-bar')
    const reqKey = `dmreq:${pendingReq.from}:${lang}`
    if (roBar.dataset.reqKey !== reqKey) {
      roBar.dataset.reqKey = reqKey
      const msgEl = make('span', 'dm-req-bar-msg', tr(`${pendingReq.name} souhaite vous envoyer un message (aperçu sans accusé de lecture).`, `${pendingReq.name} wants to message you (read-only preview).`))
      const actsEl = make('span', 'dm-req-bar-acts')
      const accBtn = textButton('b b-main b-sm', tr('Accepter', 'Accept'), () => { home.dmRequestAction(pendingReq.from, 'accept'); paint() })
      const ignBtn = textButton('b b-soft b-sm', tr('Ignorer', 'Ignore'), () => { home.dmRequestAction(pendingReq.from, 'ignore'); closeDm() })
      const blkBtn = textButton('b b-soft b-sm warn', tr('Bloquer', 'Block'), () => { home.dmRequestAction(pendingReq.from, 'block'); closeDm() })
      actsEl.append(accBtn, ignBtn, blkBtn)
      roBar.replaceChildren(msgEl, actsEl)
    }
  } else {
    roBar.classList.remove('dm-req-bar')
    delete roBar.dataset.reqKey
    const roText = pausedLeft > 0 ? t.pausedBar(pausedLeft, stamp(pausedUntil)) : t.roomReadonlyBar
    if (!canWriteHere && roBar.textContent !== roText) roBar.textContent = roText
    roBar.classList.toggle('paused', pausedLeft > 0)
  }
  if (pausedLeft > 0 && !navigationState.pauseTick) navigationState.pauseTick = window.setTimeout(() => { navigationState.pauseTick = 0; paint() }, Math.min(30_000, pausedLeft + 500))
  // The friends' view reads only a conversation, never a room.
  const id = friend || inMessages ? null : channel?.id ?? null
  const showing = friend ? `@${friend}` : id ?? ''
  const canonicalScope = friend ? chatScrollScope(true, '', friend) : id ? chatScrollScope(false, net.base, id) : ''
  $('#say').hidden = !showing || !canWriteHere
  // Live "is typing…" bar right above #say for DMs, groups, and room chats.
  const roomTyping = !friend && id ? net.typing(id).map((uid) => net.members.get(uid)?.name).filter((n): n is string => !!n) : []
  const activeWriters = friend ? dmTyping : roomTyping
  const typingBar = $('#typingbar')
  const typingText = showing && activeWriters.length ? typingSentence(activeWriters) : ''
  typingBar.hidden = !typingText
  if (typingBar.dataset.shown !== typingText) {
    typingBar.dataset.shown = typingText
    if (typingText) typingBar.replaceChildren(typingDots(), make('span', '', typingText))
    else typingBar.replaceChildren()
  }
  // Nothing to read yet: the big window says what fills this place.
  $('#talk').classList.toggle('empty', !showing)
  const talkCovered = shell.isHomeOpen() || settingsControlsState.prefs || discoverPanel.isOpen() || lootPanel.isOpen()
  if (!accountState.inside) {
    resetThreadDomCache()
  }
  if (showing !== roomStageState.shownLines || canonicalScope !== mountedMainScope) {
    const prevScope = mountedMainScope || (
      roomStageState.shownLines
        ? (roomStageState.shownLines.startsWith('@')
          ? chatScrollScope(true, '', roomStageState.shownLines.slice(1))
          : chatScrollScope(false, net.base, roomStageState.shownLines))
        : ''
    )
    if (prevScope && linesBox.clientHeight > 0) {
      captureVisibleChatScroll(linesBox, prevScope, searchState.atTheEnd)
    }
    if (boardMode && boardView.main) closeBoard()
    if (mainView.say.bar.plus.getAttribute('aria-expanded') === 'true') closeMenu()
    if (prevScope && accountState.inside && !searchState.editing) {
      parkCurrentMainThread(prevScope)
    }
    roomStageState.shownLines = showing
    mountedMainScope = canonicalScope
    mainView.scroll.settle.cancel()
    cancelAnimationFrame(searchState.holdFrame)
    searchState.holdingEnd = false
    searchState.manualUnreadChannel = null
    const entered = canonicalScope ? enterChatScrollScope(canonicalScope) : null
    searchState.atTheEnd = !entered || entered.mode === 'pinned_bottom'
    searchState.unreadBelow = 0
    cancelSmoothJump()
    // What is new is asked again each time one comes in: the lines kept aside may have been read, or written under, since.
    searchState.newSince = undefined
    searchState.newBanner = null
    messageTextState.openedAtNew = false
    const parked = canonicalScope && accountState.inside ? takeParkedMainThread(canonicalScope) : undefined
    if (parked) {
      mainView.cache.clear()
      for (const [k, v] of parked.cache) mainView.cache.set(k, v)
      mainView.cacheSig = parked.cacheSig
      linesBox.dataset.marks = parked.marks
      searchState.lastLine = parked.lastLine
      withProgrammaticScroll(linesBox, () => {
        linesBox.replaceChildren(parked.fragment)
        if (linesBox.clientHeight > 0) {
          const res = restoreChatScrollPosition(linesBox, canonicalScope)
          if (res === 'restored_up') searchState.atTheEnd = false
          else if (res === 'pinned_bottom') searchState.atTheEnd = true
        }
      })
      // Left while reading higher up: back to that very place, not to what is new.
      if (!searchState.atTheEnd) messageTextState.openedAtNew = true
    } else {
      mainView.cache.clear()
      mainView.cacheSig = ''
      delete linesBox.dataset.marks
      searchState.lastLine = 0
      withProgrammaticScroll(linesBox, () => {
        linesBox.replaceChildren()
        linesBox.scrollTop = 0
      })
    }
    syncJumpBottom()
  }
  // A conversation: joining their live voice room, calling, inviting into active voice room, from its head.
  const isOfficialDm = !!person?.official
  const is1to1Dm = Boolean(friend && !isGroupId(friend))
  const talkEl = $('#talk')
  // Between friends, two or more: bubbles, as on the desktop app. A room's text stays in lines.
  talkEl.classList.toggle('dm-bubbles', Boolean(friend))
  talkEl.classList.toggle('dm-group', !!activeGroup)
  if (friend) talkEl.dataset.feature = 'dm.bubbles'
  else delete talkEl.dataset.feature
  let trustBar = talkEl.querySelector<HTMLElement>(':scope > .official-trust-bar')
  if (isOfficialDm) {
    const trustText = tr(
      "Compte officiel Rooftop vérifié · L'équipe ne te demandera jamais ton code de connexion ni ton mot de passe.",
      'Verified official Rooftop account · Our team will never ask for your login code or password.',
    )
    if (!trustBar) {
      trustBar = make('div', 'official-trust-bar')
      const headEl = talkEl.querySelector(':scope > .talkhead')
      if (headEl) headEl.after(trustBar)
      else talkEl.prepend(trustBar)
    }
    if (trustBar.dataset.text !== trustText) {
      trustBar.dataset.text = trustText
      const ico = make('i', 'verified-shield')
      ico.innerHTML = icon('shield')
      trustBar.replaceChildren(ico, make('span', '', trustText))
    }
  } else if (trustBar) {
    trustBar.remove()
  }
  const customRoomBg = roomBgOf(friend ? undefined : room)
  if (talkEl.style.backgroundColor !== customRoomBg) talkEl.style.backgroundColor = customRoomBg
  const customRoomBanner = !inMessages && !friend && room?.banner ? net.file(room.banner) : ''
  let bannerEl = talkEl.querySelector<HTMLElement>(':scope > .room-banner-bar')
  if (customRoomBanner) {
    if (!bannerEl) {
      bannerEl = make('div', 'room-banner-bar')
      const headEl = talkEl.querySelector(':scope > .talkhead')
      if (headEl) headEl.after(bannerEl)
      else talkEl.prepend(bannerEl)
    }
    if (bannerEl.dataset.src !== customRoomBanner) {
      bannerEl.dataset.src = customRoomBanner
      const im = make('img', 'room-banner-img') as HTMLImageElement
      im.src = customRoomBanner
      im.alt = ''
      im.decoding = 'async'
      bannerEl.replaceChildren(im)
    }
  } else if (bannerEl) {
    bannerEl.remove()
  }
  const dmJoin = $('#dmjoin') as HTMLButtonElement
  const friendWhere = !isOfficialDm && person?.online && person.where?.roomId && voice.channel !== person.where.roomId ? person.where : undefined
  dmJoin.hidden = !friendWhere
  if (friendWhere) {
    const label = friendWhere.room ? `${tr('Rejoindre', 'Join')} · ${friendWhere.room}` : tr('Rejoindre', 'Join')
    if (dmJoin.dataset.shown !== `${friendWhere.base}|${friendWhere.roomId}|${label}`) {
      dmJoin.dataset.shown = `${friendWhere.base}|${friendWhere.roomId}|${label}`
      dmJoin.innerHTML = `${icon('audio-lines')}<span></span>`
      dmJoin.lastElementChild!.textContent = label
      dmJoin.title = t.joinThem(friendWhere.room ?? friendWhere.server)
      dmJoin.setAttribute('aria-label', dmJoin.title)
    }
  }
  const liveForDm = !isOfficialDm && person && voice.channel ? myRoom() : undefined
  const invitableRooms = !isOfficialDm && person && !liveForDm && online() ? rooms().filter((r) => !isAfk(r)) : []
  const dmInvite = $('#dminvite') as HTMLButtonElement
  const showDirectRoomInvite = Boolean(liveForDm && !isAfk(liveForDm))
  const showPickerRoomInvite = !showDirectRoomInvite && invitableRooms.length > 0
  dmInvite.hidden = !(showDirectRoomInvite || showPickerRoomInvite)
  if (showDirectRoomInvite) {
    const invLabel = t.inviteTo(liveForDm!.name)
    if (dmInvite.dataset.room !== liveForDm!.id || dmInvite.dataset.label !== invLabel) {
      dmInvite.dataset.room = liveForDm!.id
      dmInvite.dataset.label = invLabel
      dmInvite.disabled = false
      dmInvite.innerHTML = `${icon('user-plus')}<span></span>`
      dmInvite.lastElementChild!.textContent = invLabel
      dmInvite.title = invLabel
      dmInvite.setAttribute('aria-label', invLabel)
    }
  } else if (showPickerRoomInvite) {
    const invLabel = t.inviteToRoom
    if (dmInvite.dataset.room !== '__pick__' || dmInvite.dataset.label !== invLabel) {
      dmInvite.dataset.room = '__pick__'
      dmInvite.dataset.label = invLabel
      dmInvite.disabled = false
      dmInvite.innerHTML = `${icon('user-plus')}<span></span>`
      dmInvite.lastElementChild!.textContent = invLabel
      dmInvite.title = invLabel
      dmInvite.setAttribute('aria-label', invLabel)
    }
  }
  $('#call').hidden = !friend || isOfficialDm || !!request
  const dmSearchBtn = $<HTMLButtonElement>('#dmsearchbtn')
  dmSearchBtn.hidden = !friend || !!request?.mode
  if (friend && dmSearchBtn.dataset.shown !== lang) {
    dmSearchBtn.dataset.shown = lang
    iconButton(dmSearchBtn, 'search', tr('Rechercher dans la conversation (Ctrl+F)', 'Search conversation (Ctrl+F)'))
  }
  const dmPinsBtn = $<HTMLButtonElement>('#dmpinsbtn')
  dmPinsBtn.hidden = !friend || !!request?.mode
  if (friend) {
    const pinCnt = home.pinnedNotes(friend).length
    const pinSig = `${lang}|${pinCnt}`
    dmPinsBtn.classList.toggle('on', pinCnt > 0)
    if (dmPinsBtn.dataset.shown !== pinSig) {
      dmPinsBtn.dataset.shown = pinSig
      const pinLabel = pinCnt > 0
        ? tr(`Messages épinglés (${pinCnt})`, `Pinned messages (${pinCnt})`)
        : tr('Messages épinglés', 'Pinned messages')
      iconButton(dmPinsBtn, 'pin', pinLabel, pinCnt > 0 ? String(pinCnt) : '')
    }
  }
  // Group DM "+ Ajouter un ami" button in the header (created lazily right before #call).
  let grpAddBtn = document.getElementById('dmgroupadd') as HTMLButtonElement | null
  if (!grpAddBtn) {
    grpAddBtn = make('button', 'b b-soft b-sm') as HTMLButtonElement
    grpAddBtn.type = 'button'
    grpAddBtn.id = 'dmgroupadd'
    const addLabel = tr('Ajouter un ami au groupe', 'Add a friend to group')
    grpAddBtn.title = addLabel
    grpAddBtn.setAttribute('aria-label', addLabel)
    grpAddBtn.innerHTML = `${icon('user-plus')}<span>${tr('Ajouter', 'Add')}</span>`
    grpAddBtn.addEventListener('click', () => {
      const cur = conversation()
      if (cur && isGroupId(cur)) openGroupModal('add', cur)
    })
    $('#call').before(grpAddBtn)
  }
  grpAddBtn.hidden = !(activeGroup && activeGroup.people.length < GROUP_MAX)
  const dmInfoEligible = ((is1to1Dm && !isOfficialDm && !!person) || !!activeGroup) && voice.call !== friend
  const dmInfoOpen = dmInfoEligible && dmInfoOpenNow()
  const dmInfoDocked = dmInfoOpen && !win.classList.contains('compact') && window.innerWidth >= DM_INFO_DOCK_MIN_VP
  const dmInfoBtn = $<HTMLButtonElement>('#dminfobtn')
  dmInfoBtn.hidden = !dmInfoEligible
  if (dmInfoEligible) {
    dmInfoBtn.classList.toggle('on', dmInfoOpen)
    const infoSig = `${lang}|${dmInfoOpen ? 1 : 0}`
    if (dmInfoBtn.dataset.shown !== infoSig) {
      dmInfoBtn.dataset.shown = infoSig
      iconButton(dmInfoBtn, dmInfoOpen ? 'panel-right-close' : 'panel-right-open', dmInfoOpen ? t.dmInfoHide : t.dmInfoShow)
    }
  }
  talkEl.classList.toggle('dm-info-open', dmInfoDocked)
  talkEl.classList.toggle('dm-info-overlay', dmInfoOpen && !dmInfoDocked)
  paintDmInfo(dmInfoOpen ? person : undefined, dmInfoOpen ? activeGroup : undefined, dmInfoOpen && friend ? home.talk(friend).notes : [], dmInfoDocked)
  paintBar(mainView.say)
  if (friend) {
    const inIt = voice.call === friend
    const compact = win.classList.contains('compact')
    const callBtn = $<HTMLButtonElement>('#call')
    const iconOnly = compact || thumb
    const callSig = `${lang}|${inIt ? 1 : 0}|${iconOnly ? 1 : 0}`
    callBtn.classList.toggle('on', inIt)
    callBtn.classList.toggle('b-icon', iconOnly)
    if (callBtn.dataset.shown !== callSig) {
      callBtn.dataset.shown = callSig
      const callIco = inIt ? 'hang-up' : 'phone'
      const callLabel = inIt ? t.hangUp : t.call
      iconButton(callBtn, callIco, callLabel, iconOnly ? '' : callLabel)
    }
    const closeBtn = $('#dmclose')
    const closeSig = `${lang}|${compact ? 1 : 0}`
    if (closeBtn.dataset.shown !== closeSig) {
      closeBtn.dataset.shown = closeSig
      iconButton(closeBtn, compact ? 'arrow-left' : 'x', compact ? t.back : t.close)
    }
  }
  paintCallStrip()
  const hasRooms = rooms().length > 0
  const inLiveVoice = win.classList.contains('inroom') && !win.classList.contains('chanread')
  if (inLiveVoice && room) win.classList.add('chat-closed') // Strict separation: voice channels show only voice/streams/watch/radio — never embedded text chat.
  else win.classList.remove('chat-closed')
  const empty = person ? t.dmEmpty(person.name) : !showing ? (inboxState.tab === 'friends' ? t.friendsHint : hasRooms ? t.talkHint : t.noRoomsHint) : t.roomChatEmpty
  if (empty && linesBox.dataset.empty !== empty) linesBox.dataset.empty = empty
  else if (!empty) delete linesBox.dataset.empty
  // An empty conversation on a wide window says what it is, just above where one writes, as the desktop app.
  const hollow = $('#emptyroom')
  hollow.hidden = !showing
  if (showing) {
    if (!hollow.firstElementChild!.childElementCount) hollow.firstElementChild!.innerHTML = icon('message-square')
    hollow.children[1]!.textContent = person ? person.name : `# ${room?.name ?? ''}`
    hollow.lastElementChild!.textContent = person ? tr('Écris le premier message ici.', 'Write the first message here.') : t.roomChatEmpty
  }
  paintNoConversation(!showing && inboxState.tab === 'friends')
  if (id !== searchState.shownChannel) { searchState.shownChannel = id; net.watch(id) }
  syncVoiceNote()
  swapDraft()
  if (!showing) { searchState.unreadBelow = 0; cancelSmoothJump(); syncJumpBottom(); return }
  // When a full-screen overlay covers #talk (Home, Settings, Discover, Loot), skip rebuilding
  // hidden chat DOM and never mark messages read while out of sight.
  if (talkCovered) return
  if (friend && person?.unread && document.hasFocus() && searchState.manualUnreadChannel !== `dm:${friend}`) home.read(friend)
  if (friend && document.hasFocus()) void rooftop.unnotify(`dm:${friend}`)
  paintThread(mainView, friend ? undefined : room)
}

/** What came while one looked elsewhere, said by the banner once one looks again: the « New » line alone stands before. */
let cameAway: typeof searchState.newBanner = null
/** What was new as a room's text came on screen, and what is read now that it is there. */
function readRoomLines(id: string): void {
  // Where we had stopped, taken once as the text comes on screen: the « New » line stays there while it is shown.
  if (searchState.newSince === undefined) {
    const mark = serverMark(id)
    if (mark) {
      searchState.newSince = mark.unread > 0 ? mark.upTo : null
      searchState.newBanner = mark.unread > 0 ? { count: mark.unread, tagged: mark.tagged } : null
      cameAway = null
    }
  }
  // Its text on screen at the live bottom: the tags in it are read, and so is all of it, on every device.
  const atLiveBottom = !awayFromPresent() && (searchState.atTheEnd || distFromBottom() < 24 || linesBox.childElementCount === 0)
  // Come while one looks elsewhere, or higher up: « New » goes over the first of them, and stays there until one leaves.
  if (searchState.newSince !== undefined && !(document.hasFocus() && atLiveBottom) && notifyOfChannel(id) !== 'muted') {
    const mark = serverMark(id)
    if (mark && mark.unread > 0) {
      // The lines stay where they are: this one is not a text opened where it was left.
      if (searchState.newSince === null) { searchState.newSince = mark.upTo; messageTextState.openedAtNew = true }
      cameAway = { count: mark.unread, tagged: mark.tagged }
    }
  }
  if (document.hasFocus() && atLiveBottom && searchState.manualUnreadChannel !== id) {
    if (cameAway) { searchState.newBanner = cameAway; cameAway = null }
    readTags(id)
    const last = net.log(id)
    if (last.loaded && last.messages.length && searchState.newSince !== undefined) net.markRead(id, last.messages[last.messages.length - 1]!.id)
  }
  // A tag from a server one was not on is read where it was written: its room's text, from outside or from inside.
  const away = tagsAway.get(net.base)
  if (away && document.hasFocus() && id === away.channel) {
    const base = net.base
    tagsAway.delete(base)
    for (const key of told) if (key.startsWith('tag:') && key.endsWith(`:${base}`)) { told.delete(key); void rooftop.unnotify(key) }
    shell.paint()
    syncTopNewRoom()
  }
}

/** The lines on screen and where each one is, from the top. */
const linesInView = (lines: HTMLElement): { id: string; top: number }[] => {
  const box = lines.getBoundingClientRect()
  return [...lines.querySelectorAll<HTMLElement>(':scope > p[data-message]')].flatMap((line) => {
    const { top, bottom } = line.getBoundingClientRect()
    return bottom > box.top && top < box.bottom ? [{ id: line.dataset.message!, top }] : []
  })
}

/** This view's lines again: only its own when it is a bubble. */
export const paintThreadOf = (view: TalkView): void => { if (view.main) paintLines(); else paintThread(view) }
/** The lines of a view's conversation, or of a room's text: only what changed since the last time is drawn again. */
export function paintThread(view: TalkView, room?: Channel): void {
  const { lines, state, cache } = view
  const { friend, channel: id } = view.where()
  const activeGroup = friend && isGroupId(friend) ? home.groups.get(friend) : undefined
  const is1to1Dm = Boolean(friend && !isGroupId(friend))
  const customRoomBg = roomBgOf(room)
  const surfaces = themeChatSurfaces(isLightTheme(), customRoomBg)
  // Older servers stored voice arrivals and departures in Lobby history. Keep
  // the original log intact for read receipts, pagination and moderation.
  const history = friend ? [] : net.log(id!).messages
  const lobby = room?.name.trim().toLowerCase() === 'lobby'
  const visible = lobby ? history.filter((m) => m.event?.kind !== 'join' && m.event?.kind !== 'leave') : history
  const messages = friend ? home.talk(friend).notes.map(noteAsMessage(friend)) : visible.map(decryptChannelMessageForUi)
  const rawFileAt = friend ? home.file : net.file
  const fileScopeOrigin = friend ? (home.front || undefined) : net.base
  const fileAt = (fid: string): string => localFileUrl(fid) ?? resolveAttachmentUrl(fid, rawFileAt, fileScopeOrigin)
  const names = is1to1Dm ? [] : placeNames(friend)
  if (id) readRoomLines(id)
  // Its words being rewritten, when that line is of this conversation.
  const rewriting = state.editing && whereKey(state.editing.where) === whereKey(view.where()) ? state.editing : null
  // Words of someone out of sight: several in a row are one quiet line, which says how many it stands for.
  let count = 0
  for (const one of lines.querySelectorAll<HTMLElement>(':scope > p:not(.pending)')) count += Number(one.dataset.standsFor ?? 1)
  const outOfSight = new Map<string, ReturnType<typeof hiddenLine>>()
  if (!friend) for (const one of messages) if (!outOfSight.has(one.author)) outOfSight.set(one.author, hiddenLine(one))
  const sight = `|out:${[...outOfSight].flatMap(([who, how]) => (how ? [`${who}=${how}`] : [])).join(',')}`
  const newest = messages[messages.length - 1]?.id ?? 0
  const mine = friend ? home.owner : net.me
  // Our own words not written yet, greyed under the others.
  const waiting = pendingHere(view.where())
  // What is under the lines changes them too.
  // Words edited, and the line being rewritten, too.
  const roomPolicy = !friend && room?.stylePolicy ? room.stylePolicy : 'full'
  const viewMode = effectiveStyleView(readerStyleView(), roomPolicy)
  const activeTrScopeForMarks = translateScopeKey(friend, id)
  const marks = `${state.newSince ?? ''}:${messages.map((one) => `${one.edited ?? ''}${one.persona?.id ?? ''}${one.persona?.name ?? ''}${one.webhook?.avatar ?? ''}${one.reactions?.map((r) => `${r.emoji}${r.by.length}${r.by.includes(mine ?? '') ? '+' : ''}`).join('') ?? ''}`).join('|')}#${state.editing?.id ?? ''}~${waiting.map((one) => `${one.nonce}${one.state}${one.look ?? wordsWaiting(one)}`).join(',')}|${viewMode}|${document.documentElement.dataset.theme ?? 'dark'}|${document.documentElement.dataset.palette ?? ''}|bg:${customRoomBg}|tr:${translateState.translateUiRev}:${translateEnabledByUser() ? 1 : 0}:${translateTargetLang()}:${isRoomTranslateOn(activeTrScopeForMarks) ? 1 : 0}|em:${net.emojis.map((e) => e.id).join(',')}|e2ee:${e2eeUiRev()}${sight}`
  if (view.main) paintNewBanner(messages, mine, names)
  if (count === messages.length && newest === state.lastLine && marks === (lines.dataset.marks ?? '')) {
    refreshInviteCards()
    refreshLinkCards()
    // Returning to the same conversation after a full-screen overlay (`display: none` zeroed
    // `scrollTop`): restore synchronously BEFORE the next paint so the scrollbar never flashes at 0.
    if (view.main && lines.clientHeight > 0 && !hasActiveJumpForView(view) && lines.scrollTop === 0 && lines.scrollHeight > lines.clientHeight + 4) {
      const scope = friend ? chatScrollScope(true, '', friend) : id ? chatScrollScope(false, net.base, id) : ''
      if (scope) {
        const res = restoreChatScrollPosition(lines, scope)
        if (res === 'restored_up') state.atTheEnd = false
        else if (res === 'pinned_bottom') state.atTheEnd = true
      }
    }
    // A line asked for that is already drawn (a result, a link): brought on screen all the same.
    if (!followJump(view)) syncJumpBottom(view)
    return
  }
  const sightChanged = !!lines.dataset.marks && !lines.dataset.marks.endsWith(sight)
  const newMoved = !(lines.dataset.marks ?? '').startsWith(`${state.newSince ?? ''}:`)
  lines.dataset.marks = marks
  // Away from the present, lines come under the ones read (the next page): the reader stays where they are.
  const wasAway = state.paintedAway
  state.paintedAway = awayFromPresent(view)
  const jumpingNow = hasActiveJumpForView(view)
  const pinned = !jumpingNow && (
    state.atTheEnd
    || (!wasAway && count > 0 && lines.clientHeight > 0 && lines.scrollHeight > lines.clientHeight + 4 && lines.scrollHeight - lines.scrollTop - lines.clientHeight < 24)
  )
  const fromBottom = lines.scrollHeight - lines.scrollTop
  // Someone goes out of sight or comes back, « New » moves, words come under: the lines being read stay where they are.
  const shifts = sightChanged || (state.lastLine > 0 && newest > state.lastLine) || newMoved
  const reading = shifts && !pinned ? linesInView(lines) : []
  const growing = messages.length > count && newest > state.lastLine && state.lastLine > 0
  const arrived = growing ? messages.filter((m) => m.id > state.lastLine).length : 0
  const reacting: Reacting = {
    me: mine ?? '',
    nameOf: (who) => (who === mine ? (friend ? (home.displayName || kept.get('rooftop.name')) : myName()) || t.you : (friend ? personOf(who).name : net.members.get(who)?.name) ?? '?'),
  }
  const pictureOf = (author: string): string | undefined => {
    if (!friend) return roomLinePicture(author)
    if (author === mine) return myPhoto()
    return personOf(author).picture
  }
  const liveMedia = new Map<string, HTMLElement>()
  const wasPlaying: HTMLMediaElement[] = []
  for (const card of lines.querySelectorAll<HTMLElement>('.mediacard[data-media-key]')) {
    liveMedia.set(card.dataset.mediaKey!, card)
    const m = card.querySelector<HTMLMediaElement>('video, audio')
    if (m && !m.paused) wasPlaying.push(m)
  }
  const liveLinks = new Map<string, HTMLElement>()
  for (const card of lines.querySelectorAll<HTMLElement>('.linkcard[data-link-key]')) {
    liveLinks.set(card.dataset.linkKey!, card)
  }
  const painted: HTMLElement[] = []
  // What every line depends on: when it changes, no line is kept.
  const allSig = `${lang}|${mine}|${friend ?? id}|${myName()}|${names.join('\u0001')}|${state.editing?.id ?? ''}|${JSON.stringify(inviteScope())}|${marksOn()}`
  if (allSig !== view.cacheSig) { cache.clear(); view.cacheSig = allSig }
  const seen = new Set<string>()
  /** The element drawn last time for this key and this signature, or a new one. */
  const reuse = (key: string, sig: string, build: () => HTMLElement): HTMLElement => {
    seen.add(key)
    const had = cache.get(key)
    if (had && had.sig === sig) return had.el
    const el = build()
    cache.set(key, { sig, el })
    return el
  }
  // The field of a line being rewritten moves to its line painted again: where the cursor was, it stays.
  const typingIn = state.editing && document.activeElement === state.editing.field ? { from: state.editing.field.selectionStart, to: state.editing.field.selectionEnd } : null
  // What is said across the conversation rather than written in it: a wizz, a sound, a call, or a discreet group system line.
  const across = friend ? new Map(home.talk(friend).notes.filter((note) => note.wizz || note.sound || note.call).map((note) => [note.id, note])) : undefined
  const acrossSys = friend ? new Map(home.talk(friend).notes.filter((note) => note.system).map((note) => [note.id, note])) : undefined
  let before: Message | undefined
  const replyImageById = new Map<number, string>()
  const replyTextById = new Map<number, string>()
  for (const orig of messages) {
    const imgId = replyImageId(orig.files)
    if (imgId) replyImageById.set(orig.id, imgId)
    if (!e2eeUnreadableReasonFor(orig) && orig.text.trim()) {
      replyTextById.set(orig.id, orig.text.replace(/\s+/g, ' ').trim().slice(0, 120))
    }
  }
  // Where we had stopped: « New » over the first line after it that is not ours nor out of sight, a pin or a call as well
  // as words. Chosen here, once: looked for among the words alone, it was lost when anything else came first.
  const since = state.newSince
  const firstNewId = typeof since === 'number' && (!friend || searchState.manualUnreadChannel === `dm:${friend}`)
    ? messages.find((one) => one.id > since && (friend || (one.author !== mine && !outOfSight.get(one.author))))?.id
    : undefined
  for (const message of messages) {
    const day = new Date(message.at).toDateString()
    const newDay = !before || new Date(before.at).toDateString() !== day
    if (newDay) painted.push(reuse(`day:${day}`, dayName(message.at), () => make('div', 'day', dayName(message.at))))
    const firstNew = message.id === firstNewId
    if (firstNew) painted.push(reuse('newsince', t.newSince, () => make('div', 'newsince', t.newSince)))
    // A discreet group DM system line (member added/left/removed, renamed, ownership transferred).
    const grpSys = acrossSys?.get(message.id)
    // « X pinned a message », in a conversation or a room.
    const pinOf = grpSys?.pin ? message.reply?.id ?? 0 : !friend && message.event?.kind === 'pin' ? message.reply?.id ?? 0 : undefined
    if (pinOf !== undefined) {
      const who = message.name || message.event?.target || '?'
      const sig = `pin:${lang}:${who}:${pinOf}`
      if (cache.has(`m:${message.id}`) && cache.get(`m:${message.id}`)!.sig === sig) {
        painted.push(reuse(`m:${message.id}`, sig, () => make('p')))
        before = { ...message, author: '' }
        continue
      }
      const roomId = room?.id
      const line = pinSysLine(message.id, message.at, who, !!friend, pinOf ? () => {
        if (!view.main) jumpInView(view, pinOf)
        else if (friend) jumpToDm(friend, pinOf)
        else if (roomId) openMessage(roomId, pinOf)
      } : undefined, () => {
        if (friend) togglePins(view.main ? document.getElementById('dmpinsbtn') : view.box.querySelector<HTMLElement>('.dmd-head'), { kind: 'dm', with: friend }, true)
        else if (roomId) togglePins(document.getElementById('roompins'), { kind: 'room', room: roomId }, true)
      })
      if (growing && message.id > state.lastLine) line.classList.add('new')
      seen.add(`m:${message.id}`)
      cache.set(`m:${message.id}`, { sig, el: line })
      painted.push(line)
      before = { ...message, author: '' }
      continue
    }
    if (grpSys) {
      const sig = `gsys:${grpSys.text}`
      if (cache.has(`m:${message.id}`) && cache.get(`m:${message.id}`)!.sig === sig) {
        painted.push(reuse(`m:${message.id}`, sig, () => make('p')))
        before = { ...message, author: '' }
        continue
      }
      const line = make('p', 'sysline sysline-group')
      const body = make('span', 'sysline-body')
      const ico = make('span', 'sysline-ico')
      ico.innerHTML = icon('info')
      const label = make('span', 'sysline-text', grpSys.text)
      body.append(ico, label)
      const atEl = make('time', 'sysline-at', stamp(message.at))
      line.append(body, atEl)
      line.dataset.sys = String(message.id)
      line.title = stamp(message.at)
      if (growing && message.id > state.lastLine) line.classList.add('new')
      seen.add(`m:${message.id}`)
      cache.set(`m:${message.id}`, { sig, el: line })
      painted.push(line)
      before = { ...message, author: '' }
      continue
    }
    // A discreet room system event line (voice join/leave, kick, ban, move): never grouped with text bubbles.
    if (!friend && message.event) {
      const ev = message.event
      const sig = `sys:${lang}:${ev.kind}`
      if (cache.has(`m:${message.id}`) && cache.get(`m:${message.id}`)!.sig === sig) {
        painted.push(reuse(`m:${message.id}`, sig, () => make('p')))
        before = { ...message, author: '' }
        continue
      }
      const icoName = ev.kind === 'join' ? 'arrow-right'
        : ev.kind === 'leave' ? 'arrow-left'
          : ev.kind === 'kick' ? 'user-x'
            : ev.kind === 'ban' ? 'ban'
              : 'arrow-right'
      const line = make('p', `sysline sysline-${ev.kind}`)
      const body = make('span', 'sysline-body')
      const ico = make('span', 'sysline-ico')
      ico.innerHTML = icon(icoName)
      const label = make('span', 'sysline-text', formatSystemEvent(ev, lang))
      body.append(ico, label)
      const atEl = make('time', 'sysline-at', stamp(message.at))
      line.append(body, atEl)
      line.dataset.sys = String(message.id)
      line.title = stamp(message.at)
      if (growing && message.id > state.lastLine) line.classList.add('new')
      seen.add(`m:${message.id}`)
      cache.set(`m:${message.id}`, { sig, el: line })
      painted.push(line)
      before = { ...message, author: '' }
      continue
    }
    // A wizz is written across the conversation, as MSN wrote it, and the next words start a new block.
    // A room's wizz or sound action is a line of its text the same way.
    const said: Pick<Note, 'wizz' | 'sound' | 'call' | 'callDurationSec' | 'callMissed'> | undefined = across?.get(message.id) ?? (friend ? undefined : message.wizz ? { wizz: true } : message.sound ? { sound: message.sound } : undefined)
    const canReRing = Boolean(said?.call && friend && !said.callMissed && said.callDurationSec === undefined && voice.call === friend && (home.calls.get(friend)?.length ?? 0) <= 1)
    const acrossSig = said?.call ? `call:${lang}:${said.callMissed ? 'm' : ''}:${said.callDurationSec ?? ''}:${canReRing ? 'r' : ''}` : 'across'
    if (said && cache.has(`m:${message.id}`) && cache.get(`m:${message.id}`)!.sig === acrossSig) {
      painted.push(reuse(`m:${message.id}`, acrossSig, () => make('p')))
      before = { ...message, author: '' }
      continue
    }
    if (said) {
      const who = friend ? personOf(message.author).name : message.name
      const own = message.author === mine
      const named = said.sound ? `${soundEmoji(said.sound)} ${soundName(said.sound)}` : ''
      const text = said.sound ? (own ? t.soundPlayedYou(named) : t.soundPlayed(who, named))
        : said.call
          ? (said.callMissed
            ? tr('Appel manqué', 'Missed call')
            : typeof said.callDurationSec === 'number'
              ? tr(`Appel terminé · ${formatCallDuration(said.callDurationSec, 'fr')}`, `Call ended · ${formatCallDuration(said.callDurationSec, 'en')}`)
              : (own ? t.callStartedYou : t.callStarted(who)))
        : own ? t.wizzYou : `${who} ${!friend ? t.wizzedGroup : t.wizzed}`
      const line = make('p', said.sound ? 'wizzline soundline' : said.call && said.callMissed ? 'wizzline call-missed' : 'wizzline')
      if (said.call) {
        const body = make('span', 'wizz-body')
        const ico = make('span', 'wizz-ico')
        ico.innerHTML = icon('phone')
        body.append(ico, document.createTextNode(text))
        if (said.callMissed && friend) {
          const cbBtn = textButton('b call-back-btn', tr('Rappeler', 'Call back'), () => callIn(friend))
          body.append(cbBtn)
        } else if (canReRing && friend) {
          const rrBtn = textButton('b call-back-btn', tr('Sonner', 'Ring again'), () => { home.ring(friend) })
          body.append(rrBtn)
        }
        line.append(body)
      } else {
        setEmojiText(line, text)
      }
      line.dataset.wizz = String(message.id)
      line.title = stamp(message.at)
      if (growing && message.id > state.lastLine) line.classList.add('new')
      seen.add(`m:${message.id}`)
      cache.set(`m:${message.id}`, { sig: acrossSig, el: line })
      painted.push(line)
      before = { ...message, author: '' }
      continue
    }
    // Someone I blocked, or quietly ignore: their words stay out of my sight, one quiet line in their place.
    const hiddenAs = outOfSight.get(message.author)
    if (hiddenAs) {
      const last = painted.at(-1)
      if (before?.author === message.author && last?.classList.contains('blockedline')) last.dataset.standsFor = String(Number(last.dataset.standsFor) + 1)
      else {
        const line = reuse(`m:${message.id}`, `out:${hiddenAs}`, () => hiddenAs === 'blocked'
          ? make('p', 'blockedline', t.blockedLine)
          : make('p', 'blockedline ignoredline', tr('Message d\'une personne ignorée', 'Message from someone you ignore')))
        line.dataset.standsFor = '1'
        painted.push(line)
      }
      before = message
      continue
    }
    const samePersona = (before?.persona?.id ?? '') === (message.persona?.id ?? '') && (before?.persona?.name ?? '') === (message.persona?.name ?? '') && (before?.persona?.avatar ?? '') === (message.persona?.avatar ?? '')
    const head = firstNew || !!message.reply || !before || newDay || before.author !== message.author || !samePersona || message.at - before.at > BLOCK
    const picture = head ? lineAuthor(message, pictureOf, (avatar) => resolveAvatarUrl(avatar, friend ? 'home' : 'server')).picture : undefined
    // Only a line whose words, reactions, place in its block, style view, theme, translation or author's rank changed is drawn again.
    const trScope = translateScopeKey(friend, id)
    const trSt = getMsgTranslationState(trScope, message.id, message.text)
    const trSig = trSt ? `${trSt.loading ? 'L' : 'D'}:${trSt.entry?.showOriginal ? 'O' : 'T'}:${trSt.entry?.sameLanguage ? 'S' : ''}:${trSt.entry?.targetLang ?? ''}:${trSt.entry?.text ?? ''}` : ''
    const dmSide: 'mine' | 'theirs' | undefined = friend ? (message.author === mine ? 'mine' : 'theirs') : undefined
    const verifiedSig = friend
      ? (home.friends.get(message.author)?.official ? 'o' : ((home.friends.get(message.author)?.rooftopTeam || activeGroup?.people.find((p) => p.id === message.author)?.rooftopTeam || (message.author === home.owner && home.staff)) ? 't' : ''))
      : (net.members.get(message.author)?.rooftopTeam && isTrustedRooftopServer(net.base) ? 't' : '')
    const replyFallback = message.reply && !message.reply.gone && !message.reply.image
      ? replyImageById.get(message.reply.id)
      : undefined
    const replyTextFallback = message.reply && !message.reply.gone && (!message.reply.text.trim() || message.reply.text.trim() === '🔒')
      ? replyTextById.get(message.reply.id)
      : undefined
    const encFileSig = message.files?.some((f) => f.encrypted)
      ? message.files.map((f) => `${f.id}=${fileAt(f.id)}`).join(',')
      : ''
    const e2eeSig = e2eeUnreadableReasonFor(message) ?? ''
    const sig = `${head}|${dmSide ?? ''}|${verifiedSig}|${replyFallback ?? ''}|${replyTextFallback ?? ''}|${customRoomBg}|${document.documentElement.dataset.palette ?? ''}|${picture ?? ''}|${viewMode}|${document.documentElement.dataset.theme ?? 'dark'}|${friend ? '' : rankIn(net.members.get(message.author), message.channel)}|${trSig}|${encFileSig}|${e2eeSig}|${JSON.stringify(message)}`
    const line = reuse(`m:${message.id}`, sig, () => {
      const made = lineOf(message, {
        friend, fileAt, names, head, picture, reacting, liveMedia, liveLinks, styleView: viewMode, dmSide, trScope, surfaces,
        replyImageFallback: replyFallback, replyTextFallback, rewriting: rewriting?.id === message.id ? rewriting.field : undefined,
      })
      if (growing && message.id > state.lastLine) made.classList.add('new')
      return made
    })
    painted.push(line)
    before = message
  }
  const activeTrScope = translateScopeKey(friend, id)
  if (activeTrScope && isRoomTranslateOn(activeTrScope)) {
    // Never send decrypted E2EE plaintext to any external/server auto-translation backend.
    autoTranslateVisible(activeTrScope, messages.filter((m) => !m.e2ee), mine ?? '')
  }
  // Ours still waiting: sent encrypted, or not known yet while the conversations' connection is down.
  const willEncrypt = friend ? !home.connected || home.isDmE2eeEnabled(friend) : isEncryptedChannel(id)
  for (const one of waiting) {
    const said: Message = { id: 0, channel: id ?? '', author: mine ?? '', name: reacting.nameOf(mine ?? ''), text: one.text, at: one.at, ...(one.e2ee ? { e2ee: one.e2ee } : {}), ...(one.out ? { files: one.out, ...(one.persona ? { persona: one.persona } : {}) } : {}) }
    // In a bubble, one still leaving always has its face, as on the desktop app.
    const head = !!friend || !before || before.author !== said.author || said.at - before.at > BLOCK
    const pSide: 'mine' | undefined = friend ? 'mine' : undefined
    painted.push(reuse(`p:${one.nonce}`, `${one.state}|${one.look ?? wordsWaiting(one)}|${head}|${pSide ?? ''}|${customRoomBg}|${willEncrypt ? 'e' : ''}`, () => pendingLine(lineOf(said, {
      friend, fileAt, names, head, picture: head ? pictureOf(said.author) : undefined, styleView: viewMode, dmSide: pSide, surfaces, willEncrypt, waiting: true,
    }), one)))
    before = said
  }
  for (const key of [...cache.keys()]) if (!seen.has(key)) cache.delete(key)
  if (pinned) state.holdingEnd = true
  // Only what changed moves in the page: a screen reader hears the new lines, not the whole thread again.
  placeChildren(lines, painted)
  hugBubbles(lines)
  // Re-inserting an active <video>/<audio> into the DOM pauses it in Chromium: resume seamlessly.
  for (const m of wasPlaying) if (m.isConnected && m.paused) void m.play().catch(() => undefined)
  state.lastLine = newest
  // Its line gone (deleted, another conversation on screen): the rewriting ends with it.
  if (state.editing && !state.editing.field.isConnected) state.editing = null
  else if (state.editing && typingIn) { state.editing.field.focus({ preventScroll: true }); state.editing.field.setSelectionRange(typingIn.from, typingIn.to) }
  lines.dispatchEvent(new Event('painted'))
  if (followJump(view)) return
  if (isJumpSettling(view)) { syncJumpBottom(view); return }
  const activeScope = view.main
    ? (friend ? chatScrollScope(true, '', friend) : id ? chatScrollScope(false, net.base, id) : '')
    : ''
  // Returning to a previously scrolled-up conversation restores its saved message anchor before
  // any unread-divider or bottom snap can run. If `#lines` is still hidden during a mobile view
  // switch (`clientHeight <= 0`), keep `atTheEnd = false` so `ResizeObserver` restores on reveal.
  if (view.main && activeScope && !state.atTheEnd && !wasAway && count === 0 && messages.length > 0) {
    state.holdingEnd = false
    if (lines.clientHeight <= 0) {
      messageTextState.openedAtNew = true
      syncJumpBottom(view)
      return
    }
    const res = restoreChatScrollPosition(lines, activeScope)
    if (res === 'restored_up') {
      messageTextState.openedAtNew = true
      syncJumpBottom(view)
      return
    }
  }
  // Opened where it was left: the first new line near the top, not the newest at the bottom.
  const firstNew = !view.main || messageTextState.openedAtNew ? null : lines.querySelector<HTMLElement>(':scope > .newsince')
  if (firstNew) {
    messageTextState.openedAtNew = true
    const top = firstNew.getBoundingClientRect().top - lines.getBoundingClientRect().top + lines.scrollTop
    if (top < lines.scrollHeight - lines.clientHeight) {
      state.atTheEnd = false
      state.holdingEnd = false
      withProgrammaticScroll(lines, () => {
        lines.scrollTop = Math.max(0, top - 12)
      })
      if (activeScope) captureVisibleChatScroll(lines, activeScope, false)
      syncJumpBottom(view)
      return
    }
  }
  if (pinned) scrollToEnd(view)
  else if (wasAway) syncJumpBottom(view)
  else {
    withProgrammaticScroll(lines, () => {
      lines.scrollTop = lines.scrollHeight - fromBottom
      for (const { id, top } of reading) {
        const line = lines.querySelector<HTMLElement>(`:scope > p[data-message="${id}"]`)
        if (!line) continue
        lines.scrollTop += line.getBoundingClientRect().top - top
        break
      }
    })
    if (arrived > 0) state.unreadBelow += arrived
    syncJumpBottom(view)
  }
}
