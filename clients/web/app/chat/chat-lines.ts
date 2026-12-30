/** The chat's lines, painted. */
import { type Message } from '../../../../shared/protocol'
import { accessWho, mayWriteIn } from '../../../../shared/roles'
import { isGroupId, personStatus, GROUP_MAX } from '../../../../shared/home'
import { DM_INFO_DOCK_MIN_VP } from '../../../../shared/dm-ui'
import { icon } from '../../icons'
import { iconTextButton, textButton } from '../../buttons'
import { setEmojiText } from '../../runtime/emoji-sprites'
import { isMemberIgnored } from '../friends/ignored'
import { adaptBgSurface } from '../../../../shared/profiles'
import { t, lang } from '../../words'
import { win } from '../../scene'
import { $, isUniversalLobbyRoom, make, net, rooftop, voice } from '../core'
import { shell } from '../shell'
import {
  awayFromPresent, boardMode, cancelSmoothJump,
  canEditRoomImage as mayEditRoomImage, changeRoomPicture, closeBoard, closeDm, conversation, createThreadView, decryptChannelMessageForUi, distFromBottom, dmInfoOpenNow,
  followJump, friendState, friendWhat, groupAvatarEl, groupDisplayName,
  home, iconButton, inboxState, isAfk, isBlocked, isEncryptedDmTarget, isLightTheme,
  linesBox, me, messageTextState, myPhoto, myRoom,
  navigationState, noteAsMessage, online, openChannelE2eePopover, openGroupModal, paint, paintCallStrip, paintDmInfo,
  paintInviteBanner, paintNewBanner, paintNoConversation, syncPins, paintReplyBar, paintRoomStage, paintTalkTopic, pausedIn,
  pendingHere, placeNames, presenceOf,
  readTags, resolveAvatarUrl,
  roomPicture, rooms, roomStageState, scrollToEnd, searchState, serverMark,
  stamp, swapDraft, syncDmWizzButtons, syncDraftTranslateButton, syncJumpBottom,
  hasActiveJumpForView, isJumpSettling, syncTopNewRoom, tagsAway, talksHere, textOf, thumb, told, tr,
  typingDots, typingSentence, withOwnText,
} from '../index'

const mainThread = createThreadView(linesBox)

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

export function paintLines(): void {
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
      const subEl = make('span', `state${dmTyping.length ? ' live' : ''}`, dmState)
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
    talkLabel.classList.toggle('person', !!person)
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
  if (showing !== roomStageState.shownLines) {
    if (boardMode) closeBoard()
    roomStageState.shownLines = showing
    mainThread.clear()
    searchState.newSince = undefined
    searchState.newBanner = null
    searchState.manualUnreadChannel = null
    messageTextState.openedAtNew = false
    searchState.lastLine = 0
    searchState.atTheEnd = true
    searchState.unreadBelow = 0
    cancelSmoothJump()
    linesBox.replaceChildren()
    syncJumpBottom()
    paintReplyBar()
  }
  // A conversation: joining their live voice room, calling, inviting into active voice room, from its head.
  const isOfficialDm = !!person?.official
  const is1to1Dm = Boolean(friend && !isGroupId(friend))
  const talkEl = $('#talk')
  talkEl.classList.toggle('dm-bubbles', is1to1Dm)
  if (is1to1Dm) talkEl.dataset.feature = 'dm.bubbles'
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
  const customRoomBg = !inMessages && !friend && room?.bg ? adaptBgSurface(room.bg, isLightTheme()).bg : ''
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
  if (friend) {
    iconButton(dmSearchBtn, 'search', tr('Rechercher dans la conversation (Ctrl+F)', 'Search conversation (Ctrl+F)'))
  }
  const dmPinsBtn = $<HTMLButtonElement>('#dmpinsbtn')
  dmPinsBtn.hidden = !friend || !!request?.mode
  if (friend) {
    const pinCnt = home.pinnedNotes(friend).length
    const pinLabel = pinCnt > 0
      ? tr(`Messages épinglés (${pinCnt})`, `Pinned messages (${pinCnt})`)
      : tr('Messages épinglés', 'Pinned messages')
    dmPinsBtn.classList.toggle('on', pinCnt > 0)
    iconButton(dmPinsBtn, 'pin', pinLabel, pinCnt > 0 ? String(pinCnt) : '')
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
    iconButton(dmInfoBtn, dmInfoOpen ? 'panel-right-close' : 'panel-right-open', dmInfoOpen ? t.dmInfoHide : t.dmInfoShow)
  }
  talkEl.classList.toggle('dm-info-open', dmInfoDocked)
  talkEl.classList.toggle('dm-info-overlay', dmInfoOpen && !dmInfoDocked)
  paintDmInfo(dmInfoOpen ? person : undefined, dmInfoOpen ? activeGroup : undefined, dmInfoOpen && friend ? home.talk(friend).notes : [], dmInfoDocked)
  syncDmWizzButtons(friend)
  // The soundbox where someone hears it: a conversation, or the text of a server while one is in a room.
  $('#soundbutton').hidden = isOfficialDm || (!friend && !(voice.channel && talksHere()))
  syncDraftTranslateButton()
  if (friend) {
    const inIt = voice.call === friend
    const compact = win.classList.contains('compact')
    const callBtn = $<HTMLButtonElement>('#call')
    const iconOnly = compact || thumb
    const callIco = inIt ? 'hang-up' : 'phone'
    const callLabel = inIt ? t.hangUp : t.call
    callBtn.classList.toggle('on', inIt)
    callBtn.classList.toggle('b-icon', iconOnly)
    iconButton(callBtn, callIco, callLabel, iconOnly ? '' : callLabel)
    iconButton($('#dmclose'), compact ? 'arrow-left' : 'x', compact ? t.back : t.close)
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
  swapDraft()
  if (!showing) { searchState.unreadBelow = 0; cancelSmoothJump(); syncJumpBottom(); return }
  if (friend && person?.unread && document.hasFocus() && searchState.manualUnreadChannel !== `dm:${friend}`) home.read(friend)
  if (friend && document.hasFocus()) void rooftop.unnotify(`dm:${friend}`)
  // Older servers stored voice arrivals and departures in Lobby history. Keep
  // the original log intact for read receipts, pagination and moderation.
  const history = friend ? [] : net.log(id!).messages
  const lobby = room?.name.trim().toLowerCase() === 'lobby'
  const visible = lobby ? history.filter((m) => m.event?.kind !== 'join' && m.event?.kind !== 'leave') : history
  const messages = friend ? home.talk(friend).notes.map(noteAsMessage(friend)) : visible.map(decryptChannelMessageForUi)
  const names = friend && !isGroupId(friend) ? [] : placeNames()
  // Where we had stopped, taken once as the text comes on screen: the « New » line stays there while it is shown.
  if (!friend && id && searchState.newSince === undefined) {
    const mark = serverMark(id)
    if (mark) {
      searchState.newSince = mark.unread > 0 ? mark.upTo : null
      searchState.newBanner = mark.unread > 0 ? { count: mark.unread, tagged: mark.tagged } : null
    }
  }
  // Its text on screen at the live bottom: the tags in it are read, and so is all of it, on every device.
  const atLiveBottom = !awayFromPresent() && (searchState.atTheEnd || distFromBottom() < 24 || linesBox.childElementCount === 0)
  if (!friend && id && document.hasFocus() && atLiveBottom && searchState.manualUnreadChannel !== id) {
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
  const count = linesBox.querySelectorAll(':scope > p:not(.pending)').length
  const newest = messages[messages.length - 1]?.id ?? 0
  const mine = friend ? home.me : net.me
  const waiting = pendingHere()
  paintNewBanner(messages, mine, names)

  const wasAway = searchState.paintedAway
  const jumpingNow = hasActiveJumpForView()
  const pinned = !jumpingNow && (searchState.atTheEnd || (!wasAway && linesBox.scrollHeight - linesBox.scrollTop - linesBox.clientHeight < 24))
  const fromBottom = linesBox.scrollHeight - linesBox.scrollTop
  const growing = messages.length > count && newest > searchState.lastLine && searchState.lastLine > 0
  const arrived = growing ? messages.filter((m) => m.id > searchState.lastLine).length : 0

  const result = mainThread.render({
    target: friend ? { kind: 'dm', id: friend } : { kind: 'room', channelId: id!, roomId: room?.id },
    messages,
    waiting,
    notes: friend ? home.talk(friend).notes : undefined,
    room,
    customRoomBg,
    newSince: searchState.newSince,
    manualUnread: friend ? searchState.manualUnreadChannel === `dm:${friend}` : false,
    growing,
    lastLine: searchState.lastLine,
  })
  if (result.skipped) {
    // A line asked for that is already drawn (a result, a link): brought on screen all the same.
    if (!followJump()) syncJumpBottom()
    return
  }
  searchState.paintedAway = awayFromPresent()
  if (pinned) searchState.holdingEnd = true
  searchState.lastLine = newest
  if (followJump()) return
  if (isJumpSettling()) { syncJumpBottom(); return }
  // Opened where it was left: the first new line near the top, not the newest at the bottom.
  const firstNew = messageTextState.openedAtNew ? null : linesBox.querySelector<HTMLElement>(':scope > .newsince')
  if (firstNew) {
    messageTextState.openedAtNew = true
    const top = firstNew.getBoundingClientRect().top - linesBox.getBoundingClientRect().top + linesBox.scrollTop
    if (top < linesBox.scrollHeight - linesBox.clientHeight) {
      searchState.atTheEnd = false
      linesBox.scrollTop = Math.max(0, top - 12)
      syncJumpBottom()
      return
    }
  }
  if (pinned) scrollToEnd()
  else if (wasAway) syncJumpBottom()
  else {
    linesBox.scrollTop = linesBox.scrollHeight - fromBottom
    if (arrived > 0) searchState.unreadBelow += arrived
    syncJumpBottom()
  }
}
