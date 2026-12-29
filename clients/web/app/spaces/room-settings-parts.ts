/** The parts of a room's settings page, in their order: each shows only to whoever may use it. */
import { PROFILE_BG_PRESETS } from '../../../../shared/profiles'
import {
  type Channel, type Member, NAME_MAX, TOPIC_MAX, cleanName, cleanTopic, VOICE_BITRATE_DEFAULT, VOICE_BITRATE_PRESETS,
} from '../../../../shared/protocol'
import { WEBHOOK_COLORS } from '../../../../shared/webhooks'
import { PAUSE_MINUTES, roomRoleWord, outranks as outranksIn, mayNameRoomMod } from '../../../../shared/roles'
import { ROOM_NOTIFY_MODES, SNOOZES, snoozeEnd } from '../../../../shared/home'
import { buildChannelAccessSection } from '../../roles-ui'
import { icon } from '../../icons'
import { t, lang, locale } from '../../words'
import { make, net, rooftop } from '../core'
import {
  canDeleteChannel, channelCaps, createAvatar, deleteChannelNow, face, hasRealFriends, home, iconButton, inviteMenu, isAfk,
  isTrustedRooftopServer, joiningState, me, modLogOf, placeCaps, reportsOf, resolveAvatarUrl, rolesModal, roomActionsState,
  roomCutUntil, roomLink, roomMembers, roomNotifyOf, roomPicture, setRoomNotify, showNoticeToast, stamp, tr, unmuteRoom, webhooksOf,
} from '../index'
import { modLogList } from './mod-log'
import {
  canEditRoomImage, changeRoomBanner, changeRoomPicture, changeWebhookAvatar, closeRoomModal, removeRoomBanner, removeRoomPicture, removeWebhookAvatar,
} from './room-modal'

/** One part: its name, what acts on the whole of it at the right, then its content. */
function part(id: string, name: string, right: readonly HTMLElement[], ...content: HTMLElement[]): HTMLElement {
  const sec = make('section', 'rm-sec')
  sec.dataset.part = id
  const head = make('div', 'rm-sec-head')
  head.append(make('h4', '', name), ...right)
  sec.append(head, ...content)
  return sec
}

function button(kind: string, label: string, run: (at: HTMLButtonElement) => void, ico?: string): HTMLButtonElement {
  const b = make('button', `b b-sm ${kind}`)
  b.type = 'button'
  if (ico) b.innerHTML = icon(ico)
  b.append(make('span', '', label))
  b.addEventListener('click', () => run(b))
  return b
}

function iconOnly(kind: string, ico: string, label: string, run: () => void): HTMLButtonElement {
  const b = make('button', `b b-sm b-icon ${kind}`)
  b.type = 'button'
  iconButton(b, ico, label)
  b.addEventListener('click', run)
  return b
}

interface Choice { label: string; on: boolean; run: () => void; title?: string }
function segment(name: string, choices: readonly Choice[]): HTMLElement {
  const seg = make('div', 'seg rm-seg')
  seg.setAttribute('role', 'group')
  seg.setAttribute('aria-label', name)
  for (const c of choices) {
    const b = make('button', `b b-tab b-sm${c.on ? ' on' : ''}`, c.label)
    b.type = 'button'
    b.setAttribute('aria-pressed', String(c.on))
    if (c.title) b.title = c.title
    b.addEventListener('click', c.run)
    seg.append(b)
  }
  return seg
}

function field(keep: string, value: string, placeholder: string, max: number): HTMLInputElement {
  const input = make('input', 'rm-input')
  input.dataset.keep = keep
  input.defaultValue = value
  input.maxLength = max
  input.placeholder = placeholder
  input.setAttribute('aria-label', placeholder)
  return input
}

export function roomSettingsParts(room: Channel, redraw: () => void): HTMLElement[] {
  const caps = channelCaps(room)
  const afk = isAfk(room)
  const cfg = (change: object): void => net.send({ t: 'roomcfg', channel: room.id, ...change })
  const unfold = (what: string): void => {
    if (!joiningState.roomUnfolded.delete(what)) joiningState.roomUnfolded.add(what)
    redraw()
  }
  /** What destroys asks once more: the first click says so, the second does it. */
  const twice = (what: string, run: () => void): void => {
    const sure = joiningState.roomArmed === what
    joiningState.roomArmed = sure ? null : what
    if (sure) run()
    redraw()
  }
  return [
    identity(), voice(), mine(), access(), people(), moderation(), webhooks(), remove(),
  ].filter((one): one is HTMLElement => !!one)

  function identity(): HTMLElement | null {
    const picture = canEditRoomImage(room)
    if (!caps.edit && !caps.rename && !picture) return null
    const nameIn = field('name', room.name, t.roomName, NAME_MAX)
    nameIn.disabled = !caps.rename
    const topicIn = field('topic', room.topic ?? '', t.topicPlaceholder, TOPIC_MAX)
    topicIn.disabled = !caps.edit
    const form = make('form', 'rm-id')
    form.id = 'rm-id'
    const tile = make('span', 'rm-id-pic')
    if (room.image) tile.append(roomPicture(net.file(room.image)))
    else tile.innerHTML = icon(room.kind === 'voice' ? 'volume-2' : 'hash')
    const fields = make('div', 'rm-id-fields')
    fields.append(nameIn, topicIn)
    form.append(tile, fields)
    form.addEventListener('submit', (ev) => {
      ev.preventDefault()
      const nextName = cleanName(nameIn.value)
      const renamed = caps.rename && !!nextName && nextName !== room.name
      const nextTopic = cleanTopic(topicIn.value)
      const retopic = caps.edit && nextTopic !== (room.topic ?? '')
      if (!renamed && !retopic) { showNoticeToast(t.saved); return }
      // « Enregistré » once the server has it; a refusal (a name taken) is said instead.
      roomActionsState.roomSaving = { room: room.id, name: renamed ? nextName : room.name, topic: nextTopic, at: Date.now() }
      if (renamed) net.send({ t: 'channel', op: 'rename', id: room.id, name: nextName })
      if (retopic) net.send({ t: 'topic', channel: room.id, topic: nextTopic })
    })
    const save = make('button', 'b b-main b-sm', t.save)
    save.type = 'submit'
    save.setAttribute('form', 'rm-id')

    const look = make('div', 'rm-look')
    if (picture) {
      look.append(button('b-soft', room.image ? t.roomChangeImage : t.roomAddImage, () => changeRoomPicture(room.id), 'image-plus'))
      if (room.image) look.append(iconOnly('b-quiet danger', 'trash-2', t.roomRemoveImage, () => removeRoomPicture(room.id)))
    }
    if (caps.edit && !afk) {
      const banner = button('b-soft', room.banner ? tr('Changer la bannière', 'Change banner') : tr('Ajouter une bannière', 'Add banner'), () => changeRoomBanner(room.id), room.banner ? undefined : 'image-plus')
      if (room.banner) {
        const im = make('img', 'rm-banner-img')
        im.src = net.file(room.banner)
        im.alt = ''
        banner.prepend(im)
      }
      look.append(banner)
      if (room.banner) look.append(iconOnly('b-quiet danger', 'trash-2', tr('Retirer', 'Remove'), () => removeRoomBanner(room.id)))
      const tints = make('div', 'rm-bg-row')
      const now = room.bg?.toUpperCase() ?? null
      const dot = (hex: string | null, label: string): void => {
        const on = now === (hex?.toUpperCase() ?? null)
        const b = make('button', `rm-bg-dot${on ? ' on' : ''}`)
        b.type = 'button'
        if (hex) b.style.background = hex
        b.title = label
        b.setAttribute('aria-label', label)
        b.setAttribute('aria-pressed', String(on))
        b.addEventListener('click', () => { if (!on) cfg({ bg: hex }) })
        tints.append(b)
      }
      dot(null, tr('Par défaut', 'Default'))
      for (const p of PROFILE_BG_PRESETS) dot(p.hex, tr(p.fr, p.en))
      look.append(tints)
    }
    const content: HTMLElement[] = [form]
    if (look.childElementCount) content.push(look)
    // Settings this page no longer offers, still on in an older room: one way back to a plain room, then the line goes.
    if (caps.edit && !afk && (room.readonly || room.noInvite)) {
      const old = make('div', 'rm-old')
      old.append(make('p', 'rm-note', t.roomOldSettings), button('b-soft', t.roomBackToPlain, () => {
        if (room.readonly || room.noInvite) cfg({ readonly: false, noInvite: false })
      }))
      content.push(old)
    }
    return part('room', t.roomTabRoom, caps.edit || caps.rename ? [save] : [], ...content)
  }

  function voice(): HTMLElement | null {
    if (room.kind !== 'voice') return null
    const name = tr('Voix', 'Voice')
    if (afk) {
      return part('voice', name, [], make('p', 'rm-note', tr(
        'Salon AFK : le micro est toujours coupé automatiquement ici.',
        'AFK room: mics are always muted automatically here.',
      )))
    }
    if (!caps.edit) return null
    const rows = make('div', 'rm-list')
    const row = (label: string, choices: readonly Choice[]): void => {
      const one = make('div', 'rm-row rm-choice')
      one.append(make('b', '', label), segment(label, choices))
      rows.append(one)
    }
    const mode = room.micLocked ? 'locked' : room.muteOnJoin ? 'muted' : 'normal'
    const mic = (id: string, label: string, muteOnJoin: boolean, micLocked: boolean, title?: string): Choice =>
      ({ label, on: mode === id, run: () => { if (mode !== id) cfg({ muteOnJoin, micLocked }) }, ...(title ? { title } : {}) })
    row(tr('Micro', 'Microphone'), [
      mic('normal', tr('Micro normal', 'Normal mic'), false, false),
      mic('muted', tr('Entrée muette', 'Mute on join'), true, false),
      mic('locked', tr('Micro bloqué (Chill)', 'Mic locked (Chill)'), true, true, tr(
        'Salon Chill : personne ne peut activer son micro. Watch Together et la Radio restent actifs.',
        'Chill room: nobody can unmute their mic. Watch Together and Radio stay available.',
      )),
    ])
    row(tr('Exclure du vocal', 'Voice kick'), [
      { label: tr('Tout le monde', 'Everyone'), on: !room.modKickOnly, run: () => { if (room.modKickOnly) cfg({ modKickOnly: false }) } },
      { label: tr('Modos uniquement', 'Mods only'), on: !!room.modKickOnly, run: () => { if (!room.modKickOnly) cfg({ modKickOnly: true }) } },
    ])
    const rate = room.bitrate ?? VOICE_BITRATE_DEFAULT
    row(`${t.roomBitrate} (kbps)`, VOICE_BITRATE_PRESETS.map((one) => (
      { label: String(one / 1000), on: rate === one, run: () => { if (rate !== one) cfg({ bitrate: one }) } }
    )))
    return part('voice', name, [], rows)
  }

  /** For everyone: what rings for oneself, and bringing friends in. */
  function mine(): HTMLElement {
    const notify = roomNotifyOf(room.id)
    const until = roomCutUntil(room.id)
    const name = tr('Mes notifications', 'My notifications')
    const seg = segment(name, ROOM_NOTIFY_MODES.map((mode) => ({
      label: mode === 'muted' ? t.roomNotifyMuted : mode === 'mentions' ? t.roomNotifyMentions : t.roomNotifyAll,
      on: notify === mode,
      run: () => { setRoomNotify(room.id, mode); redraw() },
    })))
    // Cut for a while (a match night): back by itself to what it was.
    const cut = make('div', 'rm-cut')
    if (until) {
      const end = new Date(until)
      const today = end.toDateString() === new Date().toDateString()
      cut.append(make('span', 'rm-cut-until', t.roomCutUntil(today ? stamp(until) : `${end.toLocaleDateString(locale, { weekday: 'long' })} ${stamp(until)}`)))
    } else cut.append(make('span', 'rm-cut-label', t.roomCutFor))
    if (until || notify === 'muted') cut.append(button('b-main rm-unmute-btn', tr('Réactiver', 'Unmute'), () => { unmuteRoom(room.id); redraw() }))
    for (const choice of SNOOZES) {
      const b = button('b-quiet rm-cut-btn', t.roomCut[choice] ?? choice, () => { setRoomNotify(room.id, 'muted', snoozeEnd(choice)); redraw() })
      b.dataset.cut = choice
      cut.append(b)
    }
    // A room made before its members could no longer invite keeps that rule: only who leads it hands its link out.
    const share: HTMLElement[] = []
    if ((!room.noInvite || caps.moderate) && !afk) {
      if (hasRealFriends()) share.push(button('b-soft rm-invite-friends', t.inviteFriends, (at) => inviteMenu(at, room), 'user-plus'))
      share.push(button('b-soft rm-copy-link', t.copyLink, () => { void rooftop.copy(roomLink(room.id)); showNoticeToast(t.copied) }, 'copy'))
    }
    return part('notify', name, share, seg, cut)
  }

  /** Who comes in and what each role does there: what the server says of `manageAccess` decides. */
  function access(): HTMLElement | null {
    if (!caps.manageAccess || afk) return null
    const sec = make('section', 'rm-sec')
    sec.dataset.part = 'access'
    sec.append(buildChannelAccessSection({
      room,
      lang: lang === 'fr' ? 'fr' : 'en',
      tr,
      roles: net.roles,
      members: [...net.members.values()],
      friendHandles: new Set(isTrustedRooftopServer(net.base) ? [...home.friends.values()].map((f) => f.name.toLowerCase()) : []),
      me: me(),
      permanentLobby: caps.permanentLobby,
      ...(placeCaps().manageRoles ? { manageRoles: () => { closeRoomModal(); rolesModal.open() } } : {}),
      send: (msg) => net.send(msg),
    }))
    return sec
  }

  function people(): HTMLElement | null {
    const self = me()
    const ids = new Set([...(room.owner ? [room.owner] : []), ...(room.mods ?? []), ...roomMembers(room.id).map((m) => m.id)])
    const weight = (m: Member): number => room.owner === m.id ? 3 : room.mods?.includes(m.id) ? 2 : m.voice?.channel === room.id ? 1 : 0
    const known = (id: string): Member[] => { const m = net.members.get(id); return m ? [m] : [] }
    const list = [...ids].flatMap(known).filter((m) => !m.left && !m.banned)
      .sort((a, b) => weight(b) - weight(a) || a.name.localeCompare(b.name, lang))
    // Who leads the room sees whom it banned, and lets them back.
    const bans = caps.moderate ? (room.bans ?? []).flatMap(known) : []
    if (!list.length && !bans.length) return null
    const rows = make('div', 'rm-list')
    const person = (m: Member, name: string, sub: string, here: boolean, acts: readonly HTMLElement[]): HTMLElement => {
      const row = make('div', 'rm-row')
      const who = make('div', 'rm-who')
      const meta = make('div', 'rm-meta')
      meta.append(make('b', '', name), make('small', here ? 'here' : '', sub))
      who.append(face(m.name, resolveAvatarUrl(m.avatar, 'server'), 'round'), meta)
      const box = make('div', 'rm-row-acts')
      box.append(...acts)
      row.append(who, box)
      return row
    }
    const op = (what: 'mod' | 'unmod' | 'transfer' | 'ban' | 'unban' | 'unpause', member: string, extra: { purge?: boolean } = {}): void =>
      net.send({ t: 'room', op: what, channel: room.id, member, ...extra })
    const owner = room.owner ? net.members.get(room.owner) ?? null : null
    for (const m of list) {
      const step = roomRoleWord(room, m)
      const words: string[] = [step === 'creator' ? t.roomRoleCreator : step === 'owner' ? t.roomRoleOwner : step === 'mod' ? t.roomRoleMod : step === 'guest' ? t.roleGuest : t.roomRoleMember]
      const here = m.voice?.channel === room.id
      if (here) words.push(t.inviteCardHere)
      const below = m.id !== net.me && outranksIn(room, self, m, net.roles)
      const paused = (room.pauses?.[m.id] ?? 0) > Date.now()
      if (paused) words.push(tr('en pause', 'paused'))
      const acts: HTMLElement[] = []
      if (paused && below) acts.push(button('b-soft', tr('Lever la pause', 'Lift pause'), () => op('unpause', m.id)))
      if (caps.manageRoomMods && mayNameRoomMod(room, self, m, owner, net.roles)) {
        const isMod = !!room.mods?.includes(m.id)
        acts.push(button('b-soft', isMod ? t.unmakeMod : t.makeMod, () => op(isMod ? 'unmod' : 'mod', m.id)))
      }
      if (caps.manageRoomMods && m.id !== net.me && m.id !== room.owner && !m.bot && m.player && !m.banned && !room.bans?.includes(m.id)) {
        const sure = joiningState.roomArmed === `transfer:${m.id}`
        acts.push(button(`rm-transfer-btn ${sure ? 'b-danger' : 'b-soft'}`, sure ? tr('Confirmer ?', 'Confirm?') : tr('Transférer', 'Transfer'), () => twice(`transfer:${m.id}`, () => op('transfer', m.id))))
      }
      if (below) {
        const sure = joiningState.roomArmed === `ban:${m.id}`
        acts.push(button('b-danger rm-ban-btn', sure ? t.sure : tr('Bannir', 'Ban'), () => twice(`ban:${m.id}`, () => op('ban', m.id))))
        if (sure) acts.push(button('b-danger', tr('Bannir et effacer 24 h', 'Ban and wipe 24 h'), () => twice(`ban:${m.id}`, () => op('ban', m.id, { purge: true }))))
      }
      rows.append(person(m, m.id === net.me ? `${m.name} (${t.you})` : m.name, words.join(' · '), here, acts))
    }
    for (const m of bans) {
      const row = person(m, m.name, tr('Banni', 'Banned'), false, [button('b-soft', t.roomUnban, () => op('unban', m.id))])
      row.classList.add('banned')
      rows.append(row)
    }
    return part('people', tr('Personnes', 'People'), [], rows)
  }

  /** For its owner and mods: the reports waiting (what was reported, never who reported it), and 90 days of log. */
  function moderation(): HTMLElement | null {
    if (!caps.moderate) return null
    const rows = make('div', 'rm-list')
    const reports = reportsOf.get(room.id) ?? []
    if (!reports.length) rows.append(make('p', 'rm-row rm-empty', t.reportsNone))
    for (const one of reports) {
      const row = make('div', 'rm-row rm-report')
      const what = make('div', 'rm-meta')
      what.append(make('b', '', `${one.targetName} · ${t.reportWhys[one.why]}`), make('small', '', one.text ? `« ${one.text.slice(0, 140)} »` : stamp(one.at)))
      const acts = make('div', 'rm-row-acts')
      if (one.message) acts.append(button('b-danger', t.reportDelete, () => net.send({ t: 'report_act', id: one.id, act: 'delete' })))
      acts.append(
        button('b-soft', t.reportPause, () => net.send({ t: 'report_act', id: one.id, act: 'pause', minutes: PAUSE_MINUTES[0]! })),
        button('b-soft', t.reportDismiss, () => net.send({ t: 'report_act', id: one.id, act: 'dismiss' })),
      )
      row.append(what, acts)
      rows.append(row)
    }
    const log = modLogOf.get(room.id) ?? []
    const open = joiningState.roomUnfolded.has('log')
    const fold = make('button', 'rm-row rm-fold rm-log')
    fold.type = 'button'
    fold.setAttribute('aria-expanded', String(open))
    fold.innerHTML = `<b></b><small></small>${icon('chevron-down')}`
    fold.querySelector('b')!.textContent = t.modLogTitle
    fold.querySelector('small')!.textContent = log.length ? String(log.length) : t.modLogNone
    fold.disabled = !log.length
    fold.addEventListener('click', () => unfold('log'))
    rows.append(fold)
    if (open && log.length) {
      const box = make('div', 'rm-row rm-unfolded')
      box.append(modLogList(log, false))
      rows.append(box)
    }
    return part('moderation', t.roomTabModeration, [], rows)
  }

  function webhooks(): HTMLElement | null {
    if (!caps.manageWebhooks) return null
    const content: HTMLElement[] = []
    const reveal = joiningState.webhookSecretReveal
    if (reveal?.channel === room.id) {
      const box = make('div', 'wh-secret')
      const top = make('div', 'rm-sec-head')
      top.append(make('b', '', reveal.rotated ? t.webhooksSecretRotated : t.webhooksSecretOnce),
        iconOnly('b-quiet', 'x', t.close, () => { joiningState.webhookSecretReveal = null; redraw() }))
      const acts = make('div', 'rm-row-acts')
      acts.append(
        button('b-soft', t.webhooksCopyUrl, () => { void navigator.clipboard?.writeText(reveal.url); showNoticeToast(t.webhooksCopied, 'info') }, 'copy'),
        button('b-soft', t.webhooksCopyGh, () => { void navigator.clipboard?.writeText(reveal.githubUrl); showNoticeToast(t.webhooksGhCopied, 'info') }, 'copy'),
      )
      box.append(top, make('code', '', reveal.url), acts)
      content.push(box)
    }
    const rows = make('div', 'rm-list')
    for (const h of webhooksOf.get(room.id) ?? []) {
      const logo = typeof h.avatar === 'string' && /^[0-9a-f]{32}$/.test(h.avatar) ? h.avatar : ''
      const row = make('div', 'rm-row')
      const who = make('div', 'rm-who')
      const meta = make('div', 'rm-meta')
      const words = [h.enabled ? t.webhooksActive : t.webhooksPaused, `•••${h.tokenHint}`, `${h.messageCount} msg${h.messageCount === 1 ? '' : 's'}`]
      if (h.hasGithubSecret) words.push('HMAC')
      meta.append(make('b', '', h.name), make('small', h.enabled ? 'here' : '', words.join(' · ')))
      who.append(createAvatar({ kind: 'webhook', name: h.name, src: logo ? net.file(logo) : undefined, color: h.color, iconName: 'zap', alt: h.name }), meta)
      const acts = make('div', 'rm-row-acts')
      if (h.enabled) acts.append(button('b-soft', t.webhooksTest, () => { net.send({ t: 'webhook_test', channel: room.id, id: h.id }); showNoticeToast(t.webhooksTestSent, 'info') }))
      const more = iconOnly('b-quiet', 'more', `${h.name} : ${tr("Plus d'options", 'More options')}`, () => unfold(`hook:${h.id}`))
      const open = joiningState.roomUnfolded.has(`hook:${h.id}`)
      more.setAttribute('aria-expanded', String(open))
      acts.append(more)
      row.append(who, acts)
      rows.append(row)
      if (!open) continue
      const all = make('div', 'rm-row rm-unfolded rm-row-acts')
      const sure = joiningState.roomArmed === `webhook:${h.id}`
      all.append(button('b-soft', logo ? t.webhooksChangeLogo : t.webhooksAddLogo, () => changeWebhookAvatar(room.id, h.id)))
      if (logo) all.append(button('b-soft', t.webhooksRemoveLogo, () => removeWebhookAvatar(room.id, h.id)))
      all.append(
        button('b-soft', h.enabled ? t.webhooksPause : t.webhooksResume, () => net.send({ t: 'webhook_update', channel: room.id, id: h.id, enabled: !h.enabled })),
        button('b-soft', t.webhooksRotate, () => net.send({ t: 'webhook_rotate', channel: room.id, id: h.id })),
        button('b-danger', sure ? t.webhooksConfirm : t.webhooksDelete, () => twice(`webhook:${h.id}`, () => {
          if (joiningState.webhookSecretReveal?.id === h.id) joiningState.webhookSecretReveal = null
          net.send({ t: 'webhook_delete', channel: room.id, id: h.id })
        })),
      )
      rows.append(all)
    }
    const adding = joiningState.roomUnfolded.has('hook')
    const add = make('button', 'rm-row rm-fold rm-hook-new')
    add.type = 'button'
    add.setAttribute('aria-expanded', String(adding))
    add.innerHTML = `${icon('plus')}<b></b>`
    add.querySelector('b')!.textContent = t.webhooksNew
    add.addEventListener('click', () => unfold('hook'))
    rows.append(add)
    if (adding) rows.append(webhookForm())
    content.push(rows)
    return part('webhooks', t.roomTabWebhooks, [], ...content)
  }

  function webhookForm(): HTMLElement {
    const form = make('form', 'rm-row rm-unfolded rm-hook-form')
    const nameIn = field('hook-name', '', t.webhooksNamePh, 48)
    const secretIn = field('hook-secret', '', t.webhooksGhPh, 128)
    secretIn.type = 'password'
    secretIn.autocomplete = 'off'
    const colors = make('div', 'rm-bg-row')
    WEBHOOK_COLORS.forEach((hex, idx) => {
      const on = joiningState.webhookColorIdx === idx
      const dot = make('button', `rm-bg-dot${on ? ' on' : ''}`)
      dot.type = 'button'
      dot.style.background = hex
      dot.setAttribute('aria-label', hex)
      dot.setAttribute('aria-pressed', String(on))
      dot.addEventListener('click', () => { joiningState.webhookColorIdx = idx; redraw() })
      colors.append(dot)
    })
    const create = make('button', 'b b-main b-sm', t.webhooksCreate)
    create.type = 'submit'
    const foot = make('div', 'rm-sec-head')
    foot.append(colors, create)
    form.append(make('p', 'rm-note', t.webhooksIntroDesc), nameIn, secretIn, foot)
    form.addEventListener('submit', (ev) => {
      ev.preventDefault()
      const name = nameIn.value.trim()
      if (!name) { showNoticeToast(t.webhooksNameErr); return }
      const secret = secretIn.value.trim()
      if (secret && (secret.length < 8 || secret.length > 128)) { showNoticeToast(t.webhooksGhErr); return }
      net.send({ t: 'webhook_create', channel: room.id, name, color: WEBHOOK_COLORS[joiningState.webhookColorIdx] ?? WEBHOOK_COLORS[0], ...(secret ? { githubSecret: secret } : {}) })
    })
    return form
  }

  /** Its owner's, or the Rooftop team's on the shared hub (never its permanent Lobby nor its last text room). */
  function remove(): HTMLElement | null {
    if (!canDeleteChannel(room)) return null
    const sure = joiningState.roomArmed === 'delete'
    const row = make('div', 'rm-sec')
    row.dataset.part = 'delete'
    row.append(button('b-danger rm-del', sure ? tr('Sûr ? Supprimer ce salon', 'Sure? Delete this room') : t.deleteRoom, () => {
      if (!sure) { twice('delete', () => {}); return }
      deleteChannelNow(room)
      closeRoomModal()
    }, 'trash-2'))
    return row
  }
}
