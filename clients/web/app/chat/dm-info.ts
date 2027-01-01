/** A conversation's info panel and the « new messages » banner. */
import { gifIn, extractInvites, isVideoType, isAudioType, type Message } from '../../../../shared/protocol'
import { type Person, type Group, type Note, personStatus, GROUP_MAX } from '../../../../shared/home'
import { collectDmSharedItems } from '../../../../shared/dm-ui'
import { isSafeHttpUrl } from '../../../../shared/links'
import { pings } from '../../../../shared/mentions'
import { early26PillEl, o4bPillEl, officialPillEl, teamPillEl, werewolfPillEl } from '../../roles-ui'
import { icon } from '../../icons'
import { glyphButton, iconTextButton, textButton } from '../../buttons'
import { lang, t } from '../../words'
import { $, addresses, make, net, voice } from '../core'
import { shownName } from '../friends/nicknames'
import { noteOf } from '../friends/friend-notes'
import '../shell'
import { askFirst } from '../shell/small-window'
import {
  applySurfaceScroll,
  captureSurfaceScroll,
  captureVisibleChatScroll,
  chatScrollScope,
  enterSurfaceScroll,
  isProgrammaticScroll,
} from '../shell/viewport-scroll'
import {
  awayFromPresent, hasActiveJumpForView, buildE2eeInfoSection, cancelSmoothJump, decryptDmMessageForUi, dismissNew, distFromBottom, e2eeUiRev, friendState, groupAvatarEl,
  groupDisplayName, home, iconButton, inviteScope, isAfk, linesBox, menu, myName, newWrap, online,
  openGroupModal, paint, paintLines, presenceOf, readServerText, resolveAttachmentUrl, roomIsNew, roomMembers, rooms, searchState,
  sendInviteTo, shownRoomId, mainView, stamp, syncJumpBottom, tagCount, tr,
} from '../index'
import type { TalkView } from './talk-view'

/** What other parts of the app change here: one object, since a module's own variables can't be assigned from outside. */
export const dmInfoState = {} as {
  /** What the panel asks before doing it: leaving the group, taking someone out, giving it to them. */
  ask: { group: string; what: 'leave' | 'kick' | 'owner'; who?: string } | null
}
dmInfoState.ask = null

/** From a menu, where no panel is open: the same question, in a small window. */
export function askLeaveGroup(groupId: string): void {
  const group = home.groups.get(groupId)
  if (!group) return
  const name = groupDisplayName(group)
  askFirst(tr(`Quitter ${name} ?`, `Leave ${name}?`), tr('Quitter', 'Leave'), () => home.leaveGroup(groupId))
}
function askInPanel(ask: typeof dmInfoState.ask): void {
  dmInfoState.ask = ask
  paint()
  document.querySelector<HTMLElement>('#dminfo .dminfo-ask .b-soft')?.focus()
}
/** The question itself, where the thing was pressed. Someone gone meanwhile: nothing to ask. */
function askBox(group: Group): HTMLElement | null {
  const ask = dmInfoState.ask
  if (!ask || ask.group !== group.id) return null
  const who = ask.who ? group.people.find((one) => one.id === ask.who) : undefined
  if (ask.what !== 'leave' && (!who || group.owner !== home.me)) return null
  const name = who?.name ?? groupDisplayName(group)
  const [title, yes] = ask.what === 'leave' ? [tr(`Quitter ${name} ?`, `Leave ${name}?`), tr('Quitter', 'Leave')]
    : ask.what === 'kick' ? [tr(`Retirer ${name} du groupe ?`, `Remove ${name} from the group?`), tr('Retirer', 'Remove')]
      : [tr(`Donner la gestion à ${name} ?`, `Make ${name} the group owner?`), tr('Transférer', 'Transfer')]
  const box = make('div', 'dminfo-ask')
  box.setAttribute('role', 'group')
  box.setAttribute('aria-label', title)
  const foot = make('div', 'small-foot')
  foot.append(
    textButton('b b-soft', t.cancel, () => askInPanel(null)),
    textButton(`b ${ask.what === 'owner' ? 'b-main' : 'b-danger'} ask-yes`, yes, () => {
      dmInfoState.ask = null
      if (ask.what === 'leave') home.leaveGroup(group.id)
      else if (ask.what === 'kick') home.kickGroup(group.id, ask.who!)
      else home.transferGroup(group.id, ask.who!)
      paint()
    }),
  )
  box.append(make('b', '', title), foot)
  box.addEventListener('keydown', (event) => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); askInPanel(null) } })
  return box
}

/** Collapsible DM / Group DM right info panel: profile or group members + strictly real shared media, files & links. */
export function paintDmInfo(person: Person | undefined, group: Group | undefined, notes: readonly Note[], docked: boolean): void {
  const panel = $('#dminfo')
  const backdrop = $('#dminfobackdrop')
  if (dmInfoState.ask && dmInfoState.ask.group !== group?.id) dmInfoState.ask = null
  if (!person && !group) {
    panel.hidden = true
    backdrop.hidden = true
    panel.dataset.sig = ''
    searchState.lastMutualsAskedId = null
    return
  }
  panel.hidden = false
  backdrop.hidden = docked
  if (person && searchState.lastMutualsAskedId !== person.id) {
    searchState.lastMutualsAskedId = person.id
    home.mutuals(person.id)
  }
  const mut = person ? home.mutualsOf(person.id) : undefined
  const scope = inviteScope()
  const dmTargetId = group?.id ?? person?.id ?? ''
  const dmOrigin = home.front || addresses.front
  const decryptedNotes: Note[] = dmTargetId
    ? notes.map((n) => {
        if (!n.e2ee) return n
        const dec = decryptDmMessageForUi(
          dmTargetId,
          { id: n.id, channel: dmTargetId, author: n.from, name: '', text: n.text, at: n.at, files: n.files, e2ee: n.e2ee },
          n,
        )
        return { ...n, text: dec.text, ...(dec.files?.length ? { files: dec.files } : { files: undefined }) }
      })
    : [...notes]
  const shared = collectDmSharedItems(
    decryptedNotes,
    (fid) => resolveAttachmentUrl(fid, (id) => home.file(id), dmOrigin),
    (s) => gifIn(s)?.url,
    (raw) => extractInvites(raw, scope).text,
  )
  const whereRoom = person && person.online && person.where?.roomId && voice.channel !== person.where.roomId ? person.where : undefined
  const mutSig = mut ? `${mut.friends.map((x) => `${x.id}:${x.name}`).join(',')}|${mut.servers.map((x) => `${x.address}:${x.name}`).join(',')}` : ''
  const friendNote = person && !person.official ? noteOf(person.id) : ''
  const dmE2eeOn = dmTargetId && home.isDmE2eeEnabled(dmTargetId) ? 1 : 0
  const sig = group
    ? `grp|${JSON.stringify(dmInfoState.ask)}|${lang}|${e2eeUiRev()}|${dmE2eeOn}|${group.id}|${group.name}|${group.icon ?? ''}|${group.owner ?? ''}|${group.people.map((m) => `${m.id}:${m.name}:${home.friends.get(m.id)?.online ? 1 : 0}`).join(',')}|${shared.images.map((x) => `${x.id}:${x.url}`).join(',')}|${shared.files.map((x) => `${x.id}:${x.url}`).join(',')}|${shared.links.map((x) => x.url).join(',')}`
    : `${lang}|${e2eeUiRev()}|${dmE2eeOn}|${person!.id}|${person!.name}|${person!.avatar ?? ''}|${personStatus(person!)}|${person!.mood ?? ''}|${friendNote}|${person!.official ? 1 : 0}|${person!.rooftopTeam ? 1 : 0}|${person!.early26 ? 1 : 0}|${person!.o4b ? 1 : 0}|${person!.werewolf ? 1 : 0}|${shownName(person!)}|${whereRoom?.roomId ?? ''}:${whereRoom?.room ?? ''}|${shared.images.map((x) => `${x.id}:${x.url}`).join(',')}|${shared.files.map((x) => `${x.id}:${x.url}`).join(',')}|${shared.links.map((x) => x.url).join(',')}|${mutSig}`
  if (panel.dataset.sig === sig) return
  panel.dataset.sig = sig

  const head = make('div', 'dminfo-head')
  head.append(make('span', 'dminfo-title', group ? tr('Infos du groupe', 'Group info') : t.dmInfoTitle))
  const closeBtn = make('button', 'b b-quiet b-icon b-sm')
  closeBtn.type = 'button'
  closeBtn.id = 'dminfoclose'
  iconButton(closeBtn, 'x', t.close)
  head.append(closeBtn)

  const body = make('div', 'dminfo-body')
  const card = make('div', 'dminfo-card')
  if (group) {
    card.append(groupAvatarEl(group))
    const title = make('span', 'grp-head-title')
    const rename = glyphButton('b b-quiet b-icon b-sm grp-rename-btn', 'pencil', tr('Renommer le groupe', 'Rename group'), () => {
      menu.openFrom(rename, (box) => {
        box.append(menu.form({
          label: tr('Nom du groupe', 'Group name'),
          value: home.groups.get(group.id)?.name ?? '',
          placeholder: tr('Nom du groupe…', 'Group name…'),
          maxLength: 40,
          submitLabel: tr('Enregistrer', 'Save'),
          onSubmit: (val: string) => { home.nameGroup(group.id, val.trim() || undefined) },
        }))
      }, { tag: `grprename:${group.id}`, anchor: rename, ariaLabel: tr('Renommer le groupe', 'Rename group') })
    })
    title.append(make('b', 'dminfo-name', groupDisplayName(group)), rename)
    card.append(title)
    card.append(make('span', 'dminfo-state', tr(`${group.people.length} membres sur ${GROUP_MAX}`, `${group.people.length} of ${GROUP_MAX} members`)))
    if (group.people.length < GROUP_MAX) {
      const addBtn = iconTextButton('b b-soft b-sm dminfo-add', 'user-plus', tr('Ajouter un ami', 'Add friend'), () => openGroupModal('add', group.id))
      card.append(addBtn)
    }
    body.append(card)

    const membersSec = make('div', 'dminfo-sec')
    const mh = make('div', 'dminfo-sechead')
    mh.append(make('span', '', tr('Membres', 'Members')), make('span', 'dminfo-cnt', String(group.people.length)))
    membersSec.append(mh)
    const mlist = make('div', 'dminfo-list grp-members-list')
    const isOwner = group.owner === home.me
    for (const m of group.people) {
      const isSelf = m.id === home.owner
      const isMOwner = group.owner === m.id
      const friendRec = home.friends.get(m.id)
      const row = make('div', 'grp-member-row')
      const words = make('span', 'grp-member-left')
      const on = isSelf || !!friendRec?.online
      words.append(
        make('span', 'grp-member-name', isSelf ? `${m.name} (${tr('toi', 'you')})` : friendRec ? shownName(friendRec) : m.name),
        make('small', '', isMOwner ? tr('Chef du groupe', 'Group owner') : on ? tr('En ligne', 'Online') : friendRec ? tr('Hors ligne', 'Offline') : ''),
      )
      row.append(presenceOf(friendRec ?? { ...m, online: isSelf, unread: 0 }, true), words)
      if (isMOwner) {
        const crown = make('i', 'grp-owner-badge')
        crown.innerHTML = icon('crown')
        row.append(crown)
      }
      if (isOwner && !isSelf) {
        const acts = make('div', 'grp-member-acts')
        const trBtn = glyphButton('b b-quiet b-icon b-sm grp-owner-btn', 'crown', tr('Transférer la gestion', 'Transfer ownership'), () => askInPanel({ group: group.id, what: 'owner', who: m.id }))
        const kickBtn = glyphButton('b b-quiet b-icon b-sm grp-kick-btn', 'user-x', tr('Retirer du groupe', 'Remove from group'), () => askInPanel({ group: group.id, what: 'kick', who: m.id }))
        acts.append(trBtn, kickBtn)
        row.append(acts)
      }
      mlist.append(row)
      if (dmInfoState.ask?.who === m.id) { const box = askBox(group); if (box) mlist.append(box) }
    }
    membersSec.append(mlist)
    body.append(membersSec)
  } else if (person) {
    card.append(presenceOf(person, true))
    card.append(make('b', 'dminfo-name', shownName(person)))
    if (shownName(person) !== person.name) card.append(make('span', 'dminfo-mood', '@' + person.name))
    const state = make('span', `dminfo-state${person.online && person.where?.room ? ' live' : ''}`, friendState(person))
    card.append(state)
    const badgesWrap = make('div', 'dminfo-badges')
    if (person.official) badgesWrap.append(officialPillEl())
    if (!person.official && person.rooftopTeam) badgesWrap.append(teamPillEl())
    if (person.early26) badgesWrap.append(early26PillEl())
    if (person.o4b) badgesWrap.append(o4bPillEl())
    if (person.werewolf) badgesWrap.append(werewolfPillEl())
    if (badgesWrap.childElementCount > 0) card.append(badgesWrap)
    if (person.mood) card.append(make('span', 'dminfo-mood', person.mood))
    if (whereRoom) {
      const joinBtn = make('button', 'b b-main b-sm dminfo-join')
      joinBtn.type = 'button'
      joinBtn.dataset.dminfoJoin = '1'
      const label = whereRoom.room ? `${tr('Rejoindre', 'Join')} · ${whereRoom.room}` : tr('Rejoindre', 'Join')
      joinBtn.innerHTML = `${icon('audio-lines')}<span></span>`
      joinBtn.lastElementChild!.textContent = label
      card.append(joinBtn)
    }
    body.append(card)
    if (friendNote) {
      const noteSec = make('div', 'dminfo-sec')
      const nh = make('div', 'dminfo-sechead')
      nh.append(make('span', '', tr('Note privée', 'Private note')))
      noteSec.append(nh, make('p', 'dminfo-bio', friendNote))
      body.append(noteSec)
    }
  }

  if (!shared.images.length && !shared.files.length && !shared.links.length) {
    const sec = make('div', 'dminfo-sec')
    const sh = make('div', 'dminfo-sechead')
    sh.append(make('span', '', tr('Médias, fichiers et liens', 'Media, files and links')))
    sec.append(sh, make('p', 'dminfo-none', tr("Rien de partagé pour l'instant.", 'Nothing shared yet.')))
    body.append(sec)
  }
  if (shared.images.length || shared.files.length) {
    const sec = make('div', 'dminfo-sec')
    const sh = make('div', 'dminfo-sechead')
    sh.append(make('span', '', t.dmSharedMedia), make('span', 'dminfo-cnt', String(shared.images.length + shared.files.length)))
    sec.append(sh)
    const isSafeSharedUrl = (raw: string): boolean => {
      if (raw.startsWith('blob:')) {
        try { return new URL(raw).origin === location.origin } catch { return false }
      }
      return isSafeHttpUrl(raw)
    }
    if (shared.images.length) {
      const grid = make('div', 'dminfo-grid')
      for (const item of shared.images) {
        if (!isSafeSharedUrl(item.url)) continue
        const a = make('a', 'dminfo-thumb')
        a.href = item.url
        a.dataset.dminfoImg = item.url
        const im = make('img')
        im.src = item.url
        im.alt = ''
        im.loading = 'lazy'
        a.append(im)
        grid.append(a)
      }
      if (grid.childElementCount > 0) sec.append(grid)
    }
    if (shared.files.length) {
      const flist = make('div', 'dminfo-list')
      for (const f of shared.files) {
        if (!isSafeSharedUrl(f.url)) continue
        const a = make('a', 'dminfo-row')
        a.href = f.url
        a.target = '_blank'
        a.rel = 'noopener noreferrer'
        const ico = make('i', 'dminfo-ico')
        ico.innerHTML = icon(isVideoType(f.type) ? 'video' : isAudioType(f.type) ? 'music' : 'file-text')
        const nm = make('span', 'dminfo-row-main', f.name)
        a.append(ico, nm)
        if (typeof f.size === 'number') a.append(make('span', 'dminfo-row-sub', t.bytes(f.size)))
        flist.append(a)
      }
      if (flist.childElementCount > 0) sec.append(flist)
    }
    body.append(sec)
  }

  if (shared.links.length) {
    const sec = make('div', 'dminfo-sec')
    const sh = make('div', 'dminfo-sechead')
    sh.append(make('span', '', t.dmRecentLinks), make('span', 'dminfo-cnt', String(shared.links.length)))
    sec.append(sh)
    const llist = make('div', 'dminfo-list')
    for (const item of shared.links) {
      if (!isSafeHttpUrl(item.url)) continue
      const a = make('a', 'dminfo-row dminfo-link')
      a.href = item.url
      a.dataset.href = item.url
      a.target = '_blank'
      a.rel = 'noopener noreferrer'
      const ico = make('i', 'dminfo-ico')
      ico.innerHTML = icon('link')
      const txt = make('span', 'dminfo-link-text')
      txt.append(make('span', 'dminfo-row-main', item.host), make('span', 'dminfo-row-sub', item.url.replace(/^https?:\/\//i, '')))
      const ext = make('i', 'dminfo-ext')
      ext.innerHTML = icon('external-link')
      a.append(ico, txt, ext)
      llist.append(a)
    }
    sec.append(llist)
    body.append(sec)
  }

  const e2eeTarget = group ? group.id : person?.id
  const e2eeSec = e2eeTarget ? buildE2eeInfoSection(e2eeTarget) : null
  if (e2eeSec) body.append(e2eeSec)

  if (mut?.friends.length) {
    const sec = make('div', 'dminfo-sec')
    const sh = make('div', 'dminfo-sechead')
    sh.append(make('span', '', tr('Amis en commun', 'Mutual friends')), make('span', 'dminfo-cnt', String(mut.friends.length)))
    sec.append(sh)
    const flist = make('div', 'dminfo-list')
    for (const mf of mut.friends) {
      const btn = make('button', 'dminfo-row') as HTMLButtonElement
      btn.type = 'button'
      btn.dataset.dminfoFriend = mf.id
      const ico = make('i', 'dminfo-ico')
      ico.innerHTML = icon('user')
      btn.append(ico, make('span', 'dminfo-row-main', mf.name))
      flist.append(btn)
    }
    sec.append(flist)
    body.append(sec)
  }

  if (mut?.servers.length) {
    const sec = make('div', 'dminfo-sec')
    const sh = make('div', 'dminfo-sechead')
    sh.append(make('span', '', tr('Serveurs en commun', 'Mutual servers')), make('span', 'dminfo-cnt', String(mut.servers.length)))
    sec.append(sh)
    const slist = make('div', 'dminfo-list')
    for (const ms of mut.servers) {
      const btn = make('button', 'dminfo-row') as HTMLButtonElement
      btn.type = 'button'
      btn.dataset.dminfoServer = ms.address
      const ico = make('i', 'dminfo-ico')
      ico.innerHTML = icon('globe')
      btn.append(ico, make('span', 'dminfo-row-main', ms.name))
      slist.append(btn)
    }
    sec.append(slist)
    body.append(sec)
  }

  const prevBody = panel.querySelector<HTMLElement>('.dminfo-body')
  const prevScope = panel.dataset.scrollScope ?? ''
  if (prevBody && prevScope) captureSurfaceScroll('dminfo', prevScope, prevBody)
  const nextScope = person ? `dm:${person.id}` : group ? `grp:${group.id}` : ''
  panel.dataset.scrollScope = nextScope
  const nextScroll = nextScope ? enterSurfaceScroll('dminfo', nextScope) : 0
  panel.replaceChildren(head, body)
  if (group) {
    const leaveBtn = iconTextButton('b b-sm grp-leave-btn', 'log-out', tr('Quitter le groupe', 'Leave group'), () => askInPanel({ group: group.id, what: 'leave' }))
    panel.append((dmInfoState.ask?.what === 'leave' && askBox(group)) || leaveBtn)
  }
  if (nextScroll > 0) applySurfaceScroll(body, nextScroll)
  body.addEventListener('scroll', () => {
    if (nextScope) captureSurfaceScroll('dminfo', nextScope, body)
  }, { passive: true })
}

/** Room picker anchored under `#dminvite` when inviting a DM friend while not currently in voice. */
export function dmInviteRoomMenu(friendId: string, anchor: HTMLButtonElement): void {
  const list = rooms().filter((r) => !isAfk(r))
  menu.openFrom(anchor, (box) => {
    box.append(make('h6', 'group', t.inviteToRoom))
    for (const room of list) {
      const count = roomMembers(room.id).length
      box.append(menu.item({
        icon: 'audio-lines',
        label: room.name,
        hint: count > 0 ? t.inVoiceCount(count) : undefined,
        run: () => {
          if (!online()) return
          sendInviteTo(friendId, room)
          anchor.disabled = true
          anchor.textContent = t.invited
          setTimeout(() => {
            if (anchor.isConnected) {
              anchor.disabled = false
              anchor.dataset.room = ''
              paintLines()
            }
          }, 2200)
        },
      }))
    }
  }, { tag: `dminvite:${friendId}` })
}

/** Make a box hold these children in this order, moving as few as it can: the ones kept stay where they are. */
export function placeChildren(box: HTMLElement, next: readonly HTMLElement[]): void {
  const wanted = new Set<Element>(next)
  for (const child of [...box.children]) if (!wanted.has(child)) child.remove()
  let cursor = box.firstElementChild
  for (const el of next) {
    if (el === cursor) { cursor = cursor.nextElementSibling; continue }
    box.insertBefore(el, cursor)
  }
}
/** Over the lines, what was new when the text came on screen: « 140 new since 18:02 », « @ 1 », and a tick for read. */
export function paintNewBanner(messages: readonly Message[], mine: string | undefined, names: readonly string[]): void {
  const since = searchState.newSince
  const first = typeof since === 'number' ? messages.find((one) => one.id > since && one.author !== mine) : undefined
  newWrap.hidden = !searchState.newBanner || !first
  if (!searchState.newBanner || !first) return
  const tagged = searchState.newBanner.tagged ? messages.find((one) => one.id > (since as number) && one.author !== mine && pings(one, mine, myName(), names)) : undefined
  const sig = `${searchState.newBanner.count}:${first.id}:${tagged?.id ?? ''}:${lang}`
  if (newWrap.dataset.sig === sig) return
  newWrap.dataset.sig = sig
  const go = (id: number): void => {
    const line = linesBox.querySelector<HTMLElement>(`:scope > p[data-message="${id}"]`)
    if (!line) return
    searchState.atTheEnd = false
    line.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }
  const bar = make('div', 'newbar')
  const all = textButton('newbar-go', t.newSinceBanner(searchState.newBanner.count, stamp(first.at)), () => go(first.id))
  bar.append(all)
  if (tagged) {
    const at = textButton('newbar-at', `@ ${searchState.newBanner.tagged}`, () => go(tagged.id))
    at.title = t.newTaggedJump
    bar.append(at)
  }
  const done = textButton('newbar-read', '✓', dismissNew)
  done.title = t.markReadEsc
  done.setAttribute('aria-label', done.title)
  bar.append(done)
  newWrap.replaceChildren(bar)
}
/** Lines scrolled: at the end or not, read once there, and the next ones asked for near either edge. */
export function wireReading(view: TalkView, seen: () => void): void {
  const { lines, state } = view
  lines.addEventListener('scroll', () => {
    if (lines.clientHeight <= 0 || isProgrammaticScroll(lines)) return
    if (!state.holdingEnd) {
      // On its way there by its button, it was counted at the end before it was.
      const wasAtEnd = state.atTheEnd && !view.scroll.smooth
      const dist = distFromBottom(view)
      if (view.scroll.smooth) {
        if (dist < 24) {
          cancelSmoothJump(view)
          state.atTheEnd = true
          state.unreadBelow = 0
          syncJumpBottom(view)
        }
      } else {
        state.atTheEnd = dist < 24
        if (state.atTheEnd && state.unreadBelow > 0) state.unreadBelow = 0
        syncJumpBottom(view)
      }
      if (view.main && !view.scroll.smooth) {
        const { friend, channel, base } = view.where()
        const scope = friend ? chatScrollScope(true, '', friend) : channel ? chatScrollScope(false, base, channel) : ''
        if (scope) captureVisibleChatScroll(lines, scope, state.atTheEnd)
      }
      if (!wasAtEnd && state.atTheEnd && !awayFromPresent(view) && document.hasFocus()) seen()
    }
    if (hasActiveJumpForView(view)) return
    const { friend, channel } = view.where()
    // Away from the present, the bottom brings the next lines toward it.
    if (awayFromPresent(view) && distFromBottom(view) < 200) {
      if (friend) home.newer(friend)
      else if (channel) net.newer(channel)
    }
    if (lines.scrollTop >= 20) return
    if (friend) home.older(friend)
    else if (channel) net.older(channel)
  })
}
wireReading(mainView, () => {
  readServerText()
  const r = shownRoomId()
  if (searchState.shownChannel && ((r && roomIsNew(net.base, r)) || tagCount(searchState.shownChannel) > 0)) paint()
})
