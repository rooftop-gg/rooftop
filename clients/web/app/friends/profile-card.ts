/** Someone's card: who they are, hearing them when in a call together, then what one does with them. Blocking them is asked in the card itself. */
import type { Member } from '../../../../shared/protocol'
import { type Person, personStatus } from '../../../../shared/home'
import { BANNER_DEFAULT, bannerColor, bannerGradient } from '../../../../shared/banners'
import { adaptTextColor } from '../../../../shared/profiles'
import { canAssignRoleTo, memberDisplayRole, roleDisplayName, toggledRoleIds } from '../../../../shared/roles'
import { botPillEl, early26PillEl, o4bPillEl, officialPillEl, teamPillEl, werewolfPillEl } from '../../roles-ui'
import { icon } from '../../icons'
import { glyphButton, iconTextButton } from '../../buttons'
import { lang, t } from '../../words'
import { make, net, norm, viewer, voice, voiceNet } from '../core'
import { shownName } from './nicknames'
import { noteOf } from './friend-notes'
import { snapVolume, verifiedHandle } from './blocked'
import {
  activeProfileForContext, blockIdOf, blockPerson, callIn, face, friendNamed, friendState, home, isBlocked, isLightTheme,
  isTrustedRooftopServer, me, menu, myStatus, myStatusLine, online, openDm, openSettingsAt, openSpace, personMenu, personOf,
  profileAvatarUrl, reportForm, resolveAvatarUrl, tr, unblockHomePerson, unblockMember,
} from '../index'

export interface ProfileCardTarget {
  memberId?: string
  /** An account: a friend, someone who asked, someone blocked, or someone in the same private call. */
  friendId?: string
  /** What the card asks as it opens. */
  ask?: Asking
}
type Asking = 'block' | 'unfriend' | null

let activeClose: (() => void) | null = null

export function closeProfileCard(): void {
  activeClose?.()
  activeClose = null
}

/** Deterministic banner color fallback for members without a custom profile color. */
function fallbackBannerHex(seed: string): string {
  const palette = ['#6C5BFF', '#2563EB', '#0891B2', '#059669', '#D97706', '#DC2626', '#9333EA', '#DB2777']
  let h = 0
  for (const ch of seed.trim().toLowerCase()) h = (Math.imul(h, 37) + ch.codePointAt(0)!) >>> 0
  return palette[h % palette.length] ?? BANNER_DEFAULT
}

/** Someone's account as this app knows it, friend or not. */
const accountKnown = (id: string): Person | undefined => {
  const found = home.friends.get(id) ?? home.blocked.get(id) ?? home.asks.get(id) ?? home.asked.get(id)
  if (found) return found
  const who = personOf(id)
  return who.name === '?' ? undefined : { id, name: who.name, online: false, unread: 0 }
}

/** The one heard in the call one is in, when it is them: volume and mute go by it. Null: not in a call together. */
function heardWith(member: Member | undefined, handle: string, account: string | undefined): string | null {
  if (voice.call) return account && home.calls.get(voice.call)?.some((one) => one.id === account) ? account : null
  if (!voice.channel) return null
  for (const one of voiceNet.members.values()) {
    if (one.voice?.channel !== voice.channel || one.id === voiceNet.me) continue
    if ((member && net.base === voiceNet.base && one.id === member.id) || (handle && one.accountHandle && norm(one.accountHandle) === norm(handle))) return one.id
  }
  return null
}

const percent = (value: number): string => lang === 'fr' ? `${value} %` : `${value}%` // lang-ok: a unit

/** How loud one hears them, for oneself alone. */
function soundSection(id: string): HTMLElement {
  const box = make('div', 'pcard-sound')
  const top = make('div', 'pcard-sound-top')
  const value = make('button', 'pcard-sound-val') as HTMLButtonElement
  value.type = 'button'
  value.title = tr('Revenir à 100 %', 'Back to 100%')
  const range = make('input', 'menu-range pcard-range') as HTMLInputElement
  Object.assign(range, { type: 'range', min: '0', max: '200' })
  range.setAttribute('aria-label', tr('Volume pour toi', 'Volume for you'))
  const line = make('div', 'pcard-sound-line')
  const track = make('div', 'pcard-sound-track')
  track.append(make('i', 'pcard-sound-mark'), range)
  const glyph = make('span', 'pcard-sound-ico')
  const mute = iconTextButton('b b-soft b-sm', 'volume-x', t.muteFor, () => {
    voice.setListen(id, { ...voice.listenTo(id), muted: !voice.listenTo(id).muted })
    show()
  })
  const show = (): void => {
    const { volume, muted } = voice.listenTo(id)
    const now = Math.round(volume * 100)
    range.value = String(now)
    range.style.setProperty('--fill', `${now / 2}%`)
    range.setAttribute('aria-valuetext', percent(now))
    value.textContent = percent(now)
    value.disabled = now === 100
    box.classList.toggle('muted', muted)
    glyph.innerHTML = icon(muted ? 'volume-x' : 'volume-2')
    mute.innerHTML = icon(muted ? 'volume-2' : 'volume-x')
    mute.append(make('span', '', muted ? t.unmuteFor : t.muteFor))
  }
  const set = (now: number): void => { voice.setListen(id, { ...voice.listenTo(id), volume: now / 100 }); show() }
  // The keyboard moves by one: only the finger and the mouse are drawn to the mark.
  let pressed = false
  range.addEventListener('pointerdown', () => { pressed = true })
  for (const over of ['pointerup', 'pointercancel', 'blur']) range.addEventListener(over, () => { pressed = false })
  range.addEventListener('input', () => set(pressed ? snapVolume(Number(range.value)) : Number(range.value)))
  value.addEventListener('click', () => set(100))
  top.append(make('span', 'pcard-sec-lbl', tr('Volume pour toi', 'Volume for you')), value)
  line.append(glyph, track)
  box.append(top, line, mute)
  show()
  return box
}

/** Opens someone's card. It follows what changes under it: their state, a call, a block from another device. */
export function openProfileCard(target: ProfileCardTarget): void {
  closeProfileCard()
  menu.close()
  const openedBase = net.base
  const openedHomeMe = home.me
  let lastMember = target.memberId ? net.members.get(target.memberId) : undefined
  let lastPerson = target.friendId ? accountKnown(target.friendId) : undefined
  if (!lastMember && !lastPerson) return
  let asking: Asking = target.ask ?? null
  let rolesOpen = false
  let drawn = ''

  const backdrop = make('div', 'pcard-backdrop')
  const card = make('div', 'pcard')
  card.setAttribute('role', 'dialog')
  card.setAttribute('aria-modal', 'true')
  backdrop.append(card)
  const isStale = (): boolean =>
    (!!openedHomeMe && home.me !== openedHomeMe) || (!!target.memberId && (net.base !== openedBase || !net.members.has(target.memberId)))
  /** A press on the card: nothing when it is no longer about the person it shows. */
  const on = (run: () => void) => (): void => { if (isStale()) closeProfileCard(); else run() }
  const leaveTo = (run: () => void) => on(() => { closeProfileCard(); run() })
  const ask = (what: Asking) => on(() => { asking = what; draw() })
  const act = (kind: string, glyph: string, words: string, run: () => void): HTMLButtonElement => iconTextButton(`b ${kind} b-sm pcard-act`, glyph, words, run)
  const quiet = (glyph: string, words: string, run: () => void, danger = false): HTMLButtonElement => iconTextButton(`pcard-quiet${danger ? ' danger' : ''}`, glyph, words, run)

  const mutualHost = make('div', 'pcard-mutuals')
  let mutualKey = ''

  const draw = (): void => {
    if (isStale()) return closeProfileCard()
    const member = lastMember = target.memberId ? net.members.get(target.memberId)! : undefined
    const trustedServer = isTrustedRooftopServer(openedBase)
    // Anti-impersonation: a server member is an account only on a trusted Rooftop server AND by the ES256-verified
    // `accountHandle` it gave (never the mutable `name`).
    const handle = member ? verifiedHandle(member, trustedServer) : (lastPerson?.name ?? '')
    const friend = target.friendId ? home.friends.get(target.friendId) : handle ? friendNamed(handle) : undefined
    const blocked = target.friendId ? home.blocked.has(target.friendId) : isBlocked(member)
    const incoming = friend || blocked ? undefined : target.friendId ? home.asks.get(target.friendId) : handle ? friendNamed(handle, home.asks) : undefined
    const outgoing = friend || blocked ? undefined : target.friendId ? home.asked.get(target.friendId) : handle ? friendNamed(handle, home.asked) : undefined
    if (target.friendId) lastPerson = accountKnown(target.friendId) ?? lastPerson
    /** Their account when it is known: a friend, or the person this card was opened on. */
    const person = friend ?? (target.friendId ? lastPerson : undefined)
    const isSelf = (member ? member.id === net.me : target.friendId === home.me)
    const uiLang = lang === 'fr' ? 'fr' : 'en'
    const selfProf = isSelf ? activeProfileForContext(false) : undefined
    const heardId = isSelf || blocked ? null : heardWith(member, member ? member.accountHandle ?? '' : handle, person?.id)

    const displayName = selfProf?.name || (member ? member.name : shownName(person!))
    const rawHandle = member ? (member.accountHandle || member.handle || '') : (person?.name || '')
    const isOfficial = Boolean(!member && person?.official)
    const avatarUrl = (selfProf ? profileAvatarUrl(selfProf) : undefined)
      || (member
        ? (member.avatar ? resolveAvatarUrl(member.avatar, 'server') : undefined)
        : (isOfficial ? 'assets/rooftop-mark.svg' : resolveAvatarUrl(person?.avatar, 'home') ?? personOf(person!.id).picture))
    const regionalBanner = handle && mutualKey === `name:${handle}` ? home.mutualsOf(mutualKey)?.profileBanner : undefined
    const profileBanner = blocked ? undefined : selfProf?.profileBanner ?? person?.profileBanner ?? member?.profileBanner ?? regionalBanner
    const accentHex = bannerColor(selfProf?.color ?? (member ? member.color : person?.color) ?? fallbackBannerHex(displayName))
    // On a server member card, badges/bio/mood come strictly from the server's member record
    // (never copied from a name-matched friend) and Team Rooftop stays strictly gated on trusted servers.
    const isBot = Boolean(member?.bot)
    const shown = member ?? person
    const isTeam = Boolean(!isOfficial && shown?.rooftopTeam && (!member || trustedServer))
    const hasEarly26 = Boolean(shown?.early26)
    const hasO4b = Boolean(shown?.o4b)
    const hasWerewolf = Boolean(shown?.werewolf)
    const moodText = (selfProf?.mood ?? shown?.mood ?? '').trim()
    const vcName = member?.voice?.channel
      ? net.channels.find((c) => c.id === member.voice!.channel)?.name
      : friend?.online && friend.where?.room
        ? friend.where.room
        : ''
    const blockable = !isSelf && !isOfficial && !isBot && !blocked && !!home.me ? blockIdOf(member, person) : ''
    if (asking === 'block' && !blockable) asking = null
    if (asking === 'unfriend' && !friend) asking = null

    let statusClass = 'off'
    let statusText = tr('Hors ligne', 'Offline')
    if (isOfficial) {
      statusClass = 'online'
      statusText = tr('Support officiel Rooftop', 'Official Rooftop Support')
    } else if (isBot) {
      statusClass = member?.online || member?.voice ? 'bot' : 'off'
      statusText = member?.online || member?.voice ? tr('Bot actif', 'Bot active') : tr('Bot hors ligne', 'Bot offline')
    } else if (blocked) {
      statusText = tr(`Tu as bloqué ${displayName}`, `You blocked ${displayName}`)
    } else if (heardId) {
      statusClass = 'online'
      const room = voice.channel ? voiceNet.channels.find((c) => c.id === voice.channel)?.name : ''
      statusText = tr('En vocal avec toi', 'In voice with you') + (room ? ` · ${room}` : '')
    } else if (vcName) {
      statusClass = 'online'
      statusText = `${tr('En vocal', 'In voice')} · ${vcName}`
    } else if (isSelf) {
      statusClass = myStatus()
      statusText = myStatusLine()
    } else if (person) {
      const st = personStatus(person)
      statusClass = st === 'offline' || st === 'invisible' ? 'off' : st
      statusText = friendState(person) || (st === 'offline' || st === 'invisible' ? tr('Hors ligne', 'Offline') : tr('En ligne', 'Online'))
    } else if (member?.online) {
      statusClass = member.status === 'away' || member.status === 'busy' ? member.status : 'online'
      statusText = member.status === 'away'
        ? tr('Absent', 'Away')
        : member.status === 'busy'
          ? tr('Occupé', 'Busy')
          : tr('En ligne', 'Online')
    }

    const self = me()
    const assignableRoles = member && !member.bot && online()
      ? net.roles
          .filter((r) => canAssignRoleTo(self, member, r, net.roles))
          .sort((a, b) => b.position - a.position || a.name.localeCompare(b.name))
      : []
    if (!assignableRoles.length) rolesOpen = false

    // Only what changed is drawn again: a volume being dragged is not taken from under the finger.
    const now = JSON.stringify([
      asking, rolesOpen, blocked, blockable, friend?.id, incoming?.id, outgoing?.id, heardId, displayName, rawHandle, avatarUrl, accentHex, profileBanner, statusClass, statusText,
      moodText, isTeam, hasEarly26, hasO4b, hasWerewolf, member?.roleIds, member?.admin, member?.mod,
      assignableRoles.map((r) => r.id), net.roles.map((r) => `${r.id}:${r.position}:${r.name}:${r.color}`), isLightTheme(),
    ])
    if (now === drawn) return
    drawn = now
    card.setAttribute('aria-label', displayName)
    const focused = card.contains(document.activeElement)
    const scrolled = card.querySelector('.pcard-body')?.scrollTop ?? 0

    const banner = make('div', 'pcard-banner')
    const grad = bannerGradient(accentHex)
    banner.style.background = `linear-gradient(135deg, ${grad.top}, ${grad.bottom})`
    if (profileBanner && /^[a-f0-9]{32}$/.test(profileBanner)) {
      const cover = make('img', 'profile-cover')
      cover.alt = ''
      cover.src = home.file(profileBanner)
      banner.append(cover)
    }
    banner.append(glyphButton('b b-quiet b-icon b-sm pcard-close', 'x', t.close, () => closeProfileCard()))

    const topRow = make('div', 'pcard-top')
    const avWrap = make('div', 'pcard-av')
    const avEl = face(displayName, avatarUrl, 'round')
    if (avatarUrl && !isOfficial) {
      avEl.classList.add('pcard-av-zoom')
      avEl.title = tr("Agrandir l'avatar", 'Enlarge avatar')
      avEl.addEventListener('click', () => {
        closeProfileCard()
        viewer.open(avatarUrl)
      })
    }
    avWrap.append(avEl)
    if (!isOfficial && !blocked) avWrap.append(make('i', `pcard-dot ${statusClass}`))
    topRow.append(avWrap)

    const body = make('div', 'pcard-body')
    const nameBlock = make('div', 'pcard-ident')
    const nameEl = make('h3', 'pcard-name', displayName)
    const dispRole = member ? memberDisplayRole(member, net.roles) : null
    if (dispRole?.isCustomOrStaff) nameEl.style.color = adaptTextColor(dispRole.color, isLightTheme())
    nameBlock.append(nameEl)
    if (rawHandle && norm(rawHandle) !== norm(displayName)) nameBlock.append(make('span', 'pcard-handle', `@${rawHandle}`))
    nameBlock.append(make('span', `pcard-state${blocked ? ' blocked' : heardId || vcName ? ' live' : isBot && statusClass === 'bot' ? ' bot' : ''}`, statusText))
    if (moodText && !blocked) nameBlock.append(make('p', 'pcard-mood', moodText))
    body.append(nameBlock)

    const go = make('div', 'pcard-actions')
    const last = make('div', 'pcard-last')
    if (!isSelf && !isOfficial) {
      if (friend && !isBot) last.append(quiet('user-minus', tr('Retirer des amis', 'Remove friend'), ask('unfriend')))
      const report = quiet('flag', t.report, () => undefined)
      report.addEventListener('click', (ev) => {
        ev.stopPropagation()
        if (isStale()) return closeProfileCard()
        const at = report.getBoundingClientRect()
        menu.openAt(at.left, at.top, (box) => reportForm(box, (why, detail) => member
          ? net.send({ t: 'report', why, member: member.id, ...(detail ? { detail } : {}) })
          : home.report(person!.id, why, undefined, detail), { requireDetail: true }), { anchor: report, classes: ['person'], ariaLabel: t.report })
      })
      last.append(report)
      if (blockable) last.append(quiet('ban', t.block, ask('block'), true))
    }

    if (blocked) {
      body.append(
        make('p', 'pcard-bio', tr("Vous ne pouvez plus vous lire. Tu ne l'entends plus en vocal. Débloquer ne vous remet pas amis.", 'You can no longer read each other. You no longer hear them in voice. Unblocking does not make you friends again.')),
      )
      go.append(act('b-soft', 'refresh-cw', t.unblock, on(() => { if (member) unblockMember(member); else unblockHomePerson(home.blocked.get(person!.id) ?? person!) })))
      body.append(go, last)
    } else if (asking) {
      // All badges visible consistently in one wrapped strip.
      const badgesWrap = make('div', 'pcard-badges')
      if (isOfficial) badgesWrap.append(officialPillEl())
      if (isBot) badgesWrap.append(botPillEl())
      if (isTeam) badgesWrap.append(teamPillEl())
      if (hasEarly26) badgesWrap.append(early26PillEl())
      if (hasO4b) badgesWrap.append(o4bPillEl())
      if (hasWerewolf) badgesWrap.append(werewolfPillEl())
      if (badgesWrap.childElementCount > 0) body.append(badgesWrap)
      const block = asking === 'block'
      const sure = make('div', 'pcard-ask')
      sure.setAttribute('role', 'group')
      const title = block ? tr(`Bloquer ${displayName} ?`, `Block ${displayName}?`) : tr(`Retirer ${displayName} de tes amis ?`, `Remove ${displayName} from your friends?`)
      sure.setAttribute('aria-label', title)
      sure.append(make('h4', '', title))
      if (block) {
        const changes = tr("Vous ne pourrez plus vous lire. Tu ne l'entendras plus en vocal.", 'You will no longer be able to read each other. You will no longer hear them in voice.')
        sure.append(make('p', '', friend ? `${changes} ${tr('Vous ne serez plus amis.', 'You will no longer be friends.')}` : changes))
      }
      const cancel = act('b-soft', 'x', t.cancel, ask(null))
      cancel.dataset.first = ''
      const yes = act('b-danger', block ? 'ban' : 'user-minus', block ? t.block : tr('Retirer', 'Remove'), on(() => {
        // Blocked, the card shows it once the server's list says so; refused, a notice does.
        if (block) blockPerson(blockable)
        else home.remove(friend!.id)
        asking = null
        draw()
      }))
      go.append(cancel, yes)
      sure.append(go)
      body.append(sure)
    } else {
      // All badges visible consistently in one wrapped strip.
      const badgesWrap = make('div', 'pcard-badges')
      if (isOfficial) badgesWrap.append(officialPillEl())
      if (isBot) badgesWrap.append(botPillEl())
      if (isTeam) badgesWrap.append(teamPillEl())
      if (hasEarly26) badgesWrap.append(early26PillEl())
      if (hasO4b) badgesWrap.append(o4bPillEl())
      if (hasWerewolf) badgesWrap.append(werewolfPillEl())
      if (badgesWrap.childElementCount > 0) body.append(badgesWrap)

      // Local private note on this friend (omitted when empty).
      const friendNote = friend && !isSelf && !isOfficial ? noteOf(friend.id) : ''
      if (friendNote) {
        const noteSec = make('div', 'pcard-sec')
        noteSec.append(
          make('div', 'pcard-sec-lbl', tr('Note privée', 'Private note')),
          make('p', 'pcard-bio', friendNote),
        )
        body.append(noteSec)
      }

      // Server roles section (all non-default assigned roles, highest rank first, plus inline + picker when permitted).
      if (member && net.roles.length) {
        const memberRoles = net.roles
          .filter((r) => !r.isDefault && (
            (r.id === 'owner' && (member.admin || member.roleIds?.includes('owner')))
            || member.roleIds?.includes(r.id)
            || (r.id === 'mod' && member.mod && !member.roleIds?.length)
          ))
          .sort((a, b) => b.position - a.position)
        if (memberRoles.length || assignableRoles.length) {
          const roleSec = make('div', 'pcard-sec')
          roleSec.append(make('div', 'pcard-sec-lbl', tr('Rôles', 'Roles')))
          const rlist = make('div', 'pcard-roles')
          for (const r of memberRoles) {
            const pill = make('span', 'pcard-role')
            const dot = make('i', 'pcard-role-dot')
            dot.style.background = r.color
            pill.append(dot, make('span', '', roleDisplayName(r, uiLang)))
            pill.style.borderColor = `${r.color}55`
            rlist.append(pill)
          }
          if (assignableRoles.length) {
            const addBtn = make('button', `pcard-role-add${rolesOpen ? ' open' : ''}`) as HTMLButtonElement
            addBtn.type = 'button'
            addBtn.innerHTML = icon('plus')
            const lbl = tr('Gérer les rôles', 'Manage roles')
            addBtn.title = lbl
            addBtn.setAttribute('aria-label', lbl)
            addBtn.setAttribute('aria-expanded', String(rolesOpen))
            addBtn.addEventListener('click', on(() => {
              rolesOpen = !rolesOpen
              draw()
            }))
            rlist.append(addBtn)
          }
          roleSec.append(rlist)
          if (rolesOpen && assignableRoles.length) {
            const picker = make('div', 'pcard-role-picker')
            picker.setAttribute('role', 'group')
            picker.setAttribute('aria-label', tr('Gérer les rôles', 'Manage roles'))
            for (const r of assignableRoles) {
              const has = Boolean(
                member.roleIds?.includes(r.id)
                || (r.id === 'mod' && member.mod && !member.roleIds?.length),
              )
              const row = make('button', `pcard-role-opt${has ? ' is-on' : ''}`) as HTMLButtonElement
              row.type = 'button'
              row.setAttribute('role', 'checkbox')
              row.setAttribute('aria-checked', String(has))
              const dot = make('i', 'pcard-role-dot')
              dot.style.background = r.color
              const nameEl = make('span', 'pcard-role-opt-name', roleDisplayName(r, uiLang))
              const checkEl = make('span', 'pcard-role-check')
              if (has) checkEl.innerHTML = icon('check')
              row.append(dot, nameEl, checkEl)
              row.addEventListener('click', on(() => {
                const cur = net.members.get(member.id)
                const actor = me()
                if (!cur || !canAssignRoleTo(actor, cur, r, net.roles)) return
                net.send({ t: 'role', op: 'assign', member: cur.id, roleIds: toggledRoleIds(cur, r.id) })
              }))
              picker.append(row)
            }
            roleSec.append(picker)
          }
          body.append(roleSec)
        }
      }
      if (heardId) body.append(soundSection(heardId))
      // Mutual friends & mutual servers: only query home for verified accounts (never guests or untrusted servers).
      const nextKey = !isSelf && !isOfficial && !isBot ? (person?.id ?? (handle ? `name:${handle}` : '')) : ''
      if (nextKey !== mutualKey) {
        mutualKey = nextKey
        if (mutualKey) home.mutuals(mutualKey)
      }
      renderMutuals()
      body.append(mutualHost)

      if (isSelf) go.append(act('b-main', 'pencil', t.profileSettings, leaveTo(() => openSettingsAt('profile'))))
      else if (friend) {
        go.append(act('b-main', 'message-square', t.writeTo, leaveTo(() => openDm(friend.id))))
        if (!isOfficial && voice.call !== friend.id) go.append(act('b-soft', 'phone', t.call, leaveTo(() => callIn(friend.id))))
      } else if (incoming) {
        go.append(act('b-main', 'check', t.accept, on(() => home.accept(incoming.id))), act('b-soft', 'x', t.refuse, on(() => home.remove(incoming.id))))
      } else if (outgoing) {
        go.append(act('b-soft', 'x', t.cancelAsk, on(() => home.remove(outgoing.id))))
      } else if (handle && home.me && !isBot) {
        const add = act('b-main', 'user-plus', t.addFriend, on(() => {
          add.disabled = true
          add.lastElementChild!.textContent = t.friendAsked
          home.add(handle)
        }))
        go.append(add)
      }
      if (member && handle && !isSelf && !friend && !blocked && !isBot && !isOfficial && home.me) {
        go.append(act('b-soft', 'message-square', t.writeTo, leaveTo(() => home.startDm(handle))))
      }
      if (member && !isSelf) {
        const more = glyphButton('b b-soft b-sm b-icon pcard-more', 'more', t.moreActions, (ev) => {
          ev.stopPropagation()
          if (isStale()) return closeProfileCard()
          const at = more.getBoundingClientRect()
          closeProfileCard()
          personMenu(member.id, at.left, at.bottom + 4)
        })
        go.append(more)
      }
      if (go.childElementCount) body.append(go)
      if (last.childElementCount) body.append(last)
    }

    card.replaceChildren(banner, topRow, body)
    body.scrollTop = scrolled
    const first = card.querySelector<HTMLElement>('[data-first]')
    if (first) { first.focus({ preventScroll: true }); first.scrollIntoView({ block: 'nearest' }) } else if (focused) card.querySelector<HTMLElement>('.pcard-act')?.focus({ preventScroll: true })
  }

  const renderMutuals = (): void => {
    mutualHost.replaceChildren()
    if (!mutualKey) return
    const mut = home.mutualsOf(mutualKey)
    if (!mut) return
    if (mut.servers.length) {
      const sec = make('div', 'pcard-sec')
      sec.append(make('div', 'pcard-sec-lbl', `${tr('Serveurs en commun', 'Mutual servers')} · ${mut.servers.length}`))
      const list = make('div', 'pcard-mut-list')
      for (const srv of mut.servers.slice(0, 6)) {
        const btn = make('button', 'pcard-mut-chip') as HTMLButtonElement
        btn.type = 'button'
        const ico = make('i', 'pcard-mut-ico')
        ico.innerHTML = icon('globe')
        btn.append(ico, make('span', '', srv.name))
        btn.addEventListener('click', () => {
          closeProfileCard()
          openSpace(srv.address)
        })
        list.append(btn)
      }
      sec.append(list)
      mutualHost.append(sec)
    }
    if (mut.friends.length) {
      const sec = make('div', 'pcard-sec')
      sec.append(make('div', 'pcard-sec-lbl', `${tr('Amis en commun', 'Mutual friends')} · ${mut.friends.length}`))
      const list = make('div', 'pcard-mut-list')
      for (const fr of mut.friends.slice(0, 8)) {
        const btn = make('button', 'pcard-mut-chip') as HTMLButtonElement
        btn.type = 'button'
        btn.append(face(fr.name, resolveAvatarUrl(fr.avatar, 'home'), 'round'), make('span', '', fr.name))
        btn.addEventListener('click', () => {
          closeProfileCard()
          openDm(fr.id)
        })
        list.append(btn)
      }
      sec.append(list)
      mutualHost.append(sec)
    }
  }

  draw()
  if (!drawn) return
  document.body.append(backdrop)
  card.querySelector<HTMLElement>('[data-first]')?.focus({ preventScroll: true })

  const onKey = (e: KeyboardEvent): void => {
    // The report's reasons, open over the card, close first.
    if (e.key !== 'Escape' || menu.open) return
    e.preventDefault()
    if (asking) { asking = null; draw() } else if (rolesOpen) { rolesOpen = false; draw() } else closeProfileCard()
  }
  document.addEventListener('keydown', onKey, true)
  const offs = [
    home.onMutuals((res) => { if (res.person === mutualKey) { draw(); renderMutuals() } }),
    net.onChange(draw), voiceNet.onChange(draw), home.onChange(draw), voice.onChange(draw),
  ]
  activeClose = (): void => {
    document.removeEventListener('keydown', onKey, true)
    for (const off of offs) off()
    if (menu.open) menu.close()
    backdrop.remove()
  }
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) closeProfileCard()
  })
}
