/** Space menus and settings, the mood form and the status menu. */
import { baseKey } from '../../spaces'
import { SERVER_TABS, createServerSettingsController, type ServerTab } from '../../server-settings'
import { buildHostingAccountsTab, buildHostingAuthTab, buildHostingHealthTab, hostingAccountCount, resetHostingPanel } from './hosting-panel'
import { spaceBase, spaceSlug } from '../../../../shared/spaces'
import { play as sound } from '../../runtime/sounds'
import type { Member } from '../../../../shared/protocol'
import { leads as leadsIn, owns as ownsIn, roleDisplayName } from '../../../../shared/roles'
import { createRolesPanel } from '../../roles-ui'
import {
  MOOD_EMOJI_MAX, MOOD_MAX, type MoodExpiry, MOOD_EXPIRIES, cleanMood, cleanMoodEmoji, moodExpiryEnd,
  PRESENCE_STATUSES, snoozeEnd,
} from '../../../../shared/home'
import { icon } from '../../icons'
import { glyphButton, iconTextButton, textButton } from '../../buttons'
import { createMenuController } from '../../menu'
import { lang, locale, t } from '../../words'
import { win } from '../../scene'
import { $, addresses, coreState, kept, make, net, rooftop, spacePool, voice, voiceNet } from '../core'
import { uploadErrorReason } from '../chat/upload-reason'
import { shell } from '../shell'
import { askFirst } from '../shell/small-window'
import {
  accountState, clearPeople, discoverPanel, face, hasSpaceRail, home, iconButton, inviteLink, isSpaceMuted, joiningState, leads, leaveRoomVoice, markServerAllRead, me, modLogOf, moveToFolderRow, muteSpace,
  myPhoto, myStatus, myStatusLine, navigationState, online, openEventsModal, openProfilePage, openSpace, paint, pickPicture, placeCaps,
  placeName, serverBansCard, serverMembers, presenceState, resolveAvatarUrl, roomIsNew, rooms, serverAfkCard, serverAuditKey, serverAuditLogCard, serverEmojisCard, setMyMood,
  setMyStatus, setNotifyGloballyMuted, settingsControlsState, shared, showNoticeToast, spaceCutUntil, stamp, statusDotClass, statusLabel, switchRows, tagCount,
  notifyMuteRemainingLabel,
  textOf, tr, unmuteSpace,
  openRoomWindow, syncPlus,
} from '../index'

/** What other parts of the app change here: one object, since a module's own variables can't be assigned from outside. */
export const spaceMenuState = {} as {
  dockDeviceMenuGen: number
  serverSettingsExtraSig: string
}

// ---- adaptive menus (desktop floating popovers + mobile bottom action sheets), webcam & recording

spaceMenuState.dockDeviceMenuGen = 0
export const menu = createMenuController($('#menu'), () => {
  spaceMenuState.dockDeviceMenuGen++
  if (!(menu.open && menu.tag === 'status')) {
    $('#me')?.classList.remove('on')
  }
  syncDockMenuButtons()
  syncPlus()
})
export function syncDockMenuButtons(): void {
  const micOpen = menu.open && menu.tag === 'dock:mic'
  const headOpen = menu.open && menu.tag === 'dock:head'
  const toolsOpen = menu.open && menu.tag === 'dock:tools'
  const micMore = $('#micmore'), headMore = $('#headmore'), toolsBtn = $('#docktools')
  micMore?.classList.toggle('on', micOpen)
  micMore?.setAttribute('aria-expanded', String(micOpen))
  headMore?.classList.toggle('on', headOpen)
  headMore?.setAttribute('aria-expanded', String(headOpen))
  toolsBtn?.setAttribute('aria-expanded', String(toolsOpen))
  const srvOpen = menu.open && menu.tag === 'space:head'
  const srvHead = document.querySelector<HTMLElement>('#contactbook .cb-srv-head')
  const srvBtn = document.querySelector<HTMLButtonElement>('#spacename')
  srvHead?.classList.toggle('open', srvOpen)
  if (srvBtn) {
    srvBtn.classList.toggle('open', srvOpen)
    srvBtn.setAttribute('aria-expanded', String(srvOpen))
    if (srvBtn.classList.contains('cb-srv-act')) {
      iconButton(srvBtn, srvOpen ? 'chevron-up' : 'chevron-down', tr('Menu du serveur', 'Server menu'))
    }
  }
}

export const hubMarkSrc = (): string => new URL('assets/rooftop-mark.svg', document.baseURI).href
const SAFE_SPACE_ICON_ID = /^[a-zA-Z0-9_-]+$/

const rolesUiDeps = {
  lang: (): 'fr' | 'en' => (lang === 'fr' ? 'fr' : 'en'),
  tr,
  serverName: () => net.info?.name || 'Rooftop',
  me: () => me(),
  roles: () => net.roles,
  members: () => [...net.members.values()],
  send: (msg: Parameters<typeof net.send>[0]) => net.send(msg),
  makeAvatar: (m: Member) => face(m.name, resolveAvatarUrl(m.avatar, 'server'), 'round'),
  previewRoleId: () => joiningState.previewRoleId,
  setPreviewRoleId: (id: string | null) => {
    joiningState.previewRoleId = id
    paintRolePreviewBanner()
    paint()
  },
  close: () => serverSettings.closeAll(),
}
const rolesPanel = createRolesPanel(rolesUiDeps)
/** The server's roles: the « Rôles » tab of its settings, opened on a role or on someone. */
export const rolesModal = {
  open(at?: string | { role?: string; member?: string }): void {
    rolesPanel.focus(typeof at === 'string' ? { role: at } : at ?? {})
    serverSettings.openModal({ tab: 'roles' })
    rolesPanel.sync()
  },
  sync: () => rolesPanel.sync(),
  clearPendingCreate: () => rolesPanel.clearPendingCreate(),
  isOpen: () => rolesPanel.isOpen(),
}

export function paintRolePreviewBanner(): void {
  const role = joiningState.previewRoleId ? net.roles.find((r) => r.id === joiningState.previewRoleId) : undefined
  if (!role || !online()) {
    win.classList.remove('role-preview')
    joiningState.rolePreviewBanner?.remove()
    joiningState.rolePreviewBanner = null
    return
  }
  win.classList.add('role-preview')
  if (!joiningState.rolePreviewBanner) {
    joiningState.rolePreviewBanner = make('div', 'role-preview-banner')
    joiningState.rolePreviewBanner.setAttribute('role', 'status')
    win.prepend(joiningState.rolePreviewBanner)
  }
  const label = make('span', '', tr(`Aperçu en tant que ${roleDisplayName(role, 'fr')}`, `Viewing as ${roleDisplayName(role, 'en')}`))
  const dot = make('i', 'rl-dot sm')
  dot.style.background = role.color
  const exitBtn = textButton('streamer-banner-btn', tr('Quitter', 'Exit'), () => rolesUiDeps.setPreviewRoleId(null))
  joiningState.rolePreviewBanner.replaceChildren(dot, label, exitBtn)
}

export const serverSettings = createServerSettingsController({
  tr,
  badPictureText: (error) => error ? uploadErrorReason(error, true) : t.badPicture,
  copiedText: () => t.copied,
  closeText: () => t.close,
  cancelText: () => t.cancel,
  online: () => online(),
  baseKey: () => baseKey(net.base),
  info: () => net.info,
  isHub: () => Boolean(net.info?.open) || (Boolean(shared) && baseKey(net.base) === baseKey(shared)),
  canAdmin: () => placeCaps().manageServer,
  canDelete: () => placeCaps().deleteServer && Boolean(net.info?.removable ?? net.info?.invitation),
  inviteLink: () => inviteLink(),
  fileUrl: (id) => net.file(id),
  hubMarkUrl: hubMarkSrc,
  makeFace: (name) => face(name, undefined, ''),
  pickPicture: (picked) => pickPicture(picked),
  uploadPicture: (blob, w, h) => net.upload(blob, w, h),
  sendServer: (patch) => net.send({ t: 'server', ...patch }),
  copy: (text) => rooftop.copy(text),
  toast: (message, tone) => { showNoticeToast(message, tone) },
  sound: (cue) => sound(cue),
  tabs: () => {
    if (!online()) return []
    const c = placeCaps()
    const isStandaloneOwner = Boolean(net.info?.standalone && me()?.admin)
    const may: Record<ServerTab, boolean> = {
      overview: c.manageServer,
      roles: c.manageRoles || c.manageServer,
      voice_emojis: c.manageAfk || c.manageEmojis,
      members: c.manageServer || c.manageRoles || c.banMembers || c.renameOthers || c.transferServer || leads(),
      audit: c.viewAuditLog,
      hosting_auth: isStandaloneOwner,
      hosting_accounts: isStandaloneOwner,
      hosting_health: isStandaloneOwner,
      danger: c.deleteServer && Boolean(net.info?.removable ?? net.info?.invitation),
    }
    return SERVER_TABS.filter((id) => may[id])
  },
  people: () => [...net.members.values()].filter((m) => !m.left && !m.banned).length,
  countOf: (tab) => tab === 'roles' ? net.roles.length
    : tab === 'members' ? [...net.members.values()].filter((m) => !m.left && !m.banned).length
    : tab === 'voice_emojis' ? net.emojis.length
    : tab === 'hosting_accounts' ? hostingAccountCount() : 0,
  buildTab: (tab, again) => {
    spaceMenuState.serverSettingsExtraSig = computeServerSettingsExtraSig()
    const c = placeCaps()
    switch (tab) {
      // Drawn once: the panel then follows the server by itself, with what is not saved yet.
      case 'roles': return [rolesPanel.isOpen() ? rolesPanel.host : rolesPanel.panel()]
      case 'voice_emojis': return [...(c.manageAfk ? [serverAfkCard(again)] : []), ...(c.manageEmojis ? [serverEmojisCard(again)] : [])]
      case 'members': return [serverMembers.panel(), ...(c.banMembers || leads() ? [serverBansCard()] : [])]
      case 'audit': ensureServerAuditLogRequested(false); return [serverAuditLogCard(again)]
      case 'hosting_auth': return buildHostingAuthTab(again)
      case 'hosting_accounts': return buildHostingAccountsTab(again)
      case 'hosting_health': return buildHostingHealthTab(again)
      default: return []
    }
  },
  closed: () => { rolesPanel.reset(); serverMembers.reset(); resetHostingPanel() },
})

let lastAuditLogReqKey = ''
export function resetServerAuditLogRequest(): void {
  lastAuditLogReqKey = ''
}
export function ensureServerAuditLogRequested(force: boolean): void {
  if (!online() || !placeCaps().viewAuditLog) return
  const key = serverAuditKey(net.base)
  if (!force && (modLogOf.get(key) !== undefined || lastAuditLogReqKey === key)) return
  lastAuditLogReqKey = key
  net.send({ t: 'modlog', channel: '' })
}

spaceMenuState.serverSettingsExtraSig = ''
export const computeServerSettingsExtraSig = (): string => {
  const srvLog = modLogOf.get(serverAuditKey(net.base))
  const c = placeCaps()
  return JSON.stringify([
    lang,
    baseKey(net.base),
    c,
    Boolean(leads()),
    net.info?.afkChannelId ?? '',
    net.info?.afkTimeoutSecs ?? 0,
    srvLog === undefined,
    srvLog?.length ?? 0,
    srvLog?.[0]?.id ?? 0,
    srvLog?.[0]?.at ?? 0,
    srvLog?.[0]?.action ?? '',
    net.emojis.map((e) => [e.id, e.name, e.fileId]),
    net.roles.map((r) => [r.id, r.name, r.color, r.badge ?? '', r.position, r.hoist, r.perms]),
    [...net.members.values()].filter((m) => (m.mod && !m.left) || m.banned || m.roleIds?.length).map((m) => [m.id, m.name, Boolean(m.mod), Boolean(m.banned), m.banNote ?? '', m.roleIds ?? []]),
  ])
}

let pendingSpaceAction: { baseKey: string; pickIcon: boolean; focusDelete: boolean; timer: ReturnType<typeof setTimeout> } | null = null
export const clearPendingSpaceAction = (): void => {
  if (!pendingSpaceAction) return
  clearTimeout(pendingSpaceAction.timer)
  pendingSpaceAction = null
}

function runSpaceSettingsHere(pickIcon: boolean, focusDelete = false): void {
  if (!online()) return
  const c = placeCaps()
  const admin = c.manageServer
  if (pickIcon) {
    if (!admin) {
      showNoticeToast(tr("Tu n'as pas les droits pour changer le logo.", 'You do not have permission to change the icon.'), 'warn')
      return
    }
    serverSettings.pickIcon()
    return
  }
  if (!admin && !c.manageRoles && !c.manageAfk && !c.manageEmojis && !c.viewAuditLog && !leads()) {
    showNoticeToast(tr("Tu n'as pas les droits pour modifier ce serveur.", 'You do not have permission to edit this server.'), 'warn')
    return
  }
  ensureServerAuditLogRequested(true)
  serverSettings.openModal(focusDelete ? { tab: 'danger' } : {})
}

let pendingHostingHash = typeof location !== 'undefined' && location.hash === '#server-settings=hosting'
let pendingClaimedOwner = false

if (typeof window !== 'undefined') {
  window.addEventListener('hashchange', () => {
    if (location.hash === '#server-settings=hosting') {
      pendingHostingHash = true
      consumePendingSpaceAction()
    }
  })
}

/** Remember that this session just attempted an `#admin=` owner claim so welcome can open Server settings. */
export function noteAdminClaimAttempt(): void {
  pendingClaimedOwner = true
}

export function consumePendingSpaceAction(): void {
  if (!online() || !me()) return
  if (rooftop.platform === 'web' && (pendingHostingHash || location.hash === '#server-settings=hosting') && net.info?.standalone && me()?.admin) {
    pendingHostingHash = false
    if (location.hash === '#server-settings=hosting') {
      history.replaceState(null, '', location.pathname + location.search)
    }
    ensureServerAuditLogRequested(true)
    serverSettings.openModal({ tab: 'hosting_auth' })
    return
  }
  if (pendingClaimedOwner && net.info?.standalone && me()?.admin) {
    pendingClaimedOwner = false
    showNoticeToast(tr('Propriété récupérée ! Configure ton serveur dans Paramètres du serveur.', 'Ownership claimed! Configure your server in Server settings.'), 'info')
    ensureServerAuditLogRequested(true)
    serverSettings.openModal({ tab: 'overview' })
    return
  }
  if (!pendingSpaceAction) return
  if (baseKey(net.base) !== pendingSpaceAction.baseKey) return
  const { pickIcon, focusDelete } = pendingSpaceAction
  clearPendingSpaceAction()
  // After an async reconnect, browsers block programmatic file-input clicks without a fresh user gesture,
  // so open the server settings modal focused on the icon picker button instead of silently dropping it.
  if (pickIcon) {
    if (!placeCaps().manageServer) {
      showNoticeToast(tr("Tu n'as pas les droits pour changer le logo.", 'You do not have permission to change the icon.'), 'warn')
      return
    }
    ensureServerAuditLogRequested(true)
    serverSettings.openModal({ tab: 'overview', focusIcon: true })
    return
  }
  runSpaceSettingsHere(false, focusDelete)
}

function openSpaceSettings(slug: string, pickIcon: boolean, focusDelete = false): void {
  const targetBase = slug ? spaceBase(addresses.front, slug) : net.base
  if (!targetBase) return
  const targetKey = baseKey(targetBase)
  if (online() && me() && baseKey(net.base) === targetKey) {
    clearPendingSpaceAction()
    runSpaceSettingsHere(pickIcon, focusDelete)
    return
  }
  openSpace(targetBase)
  // If the target space was already connected in the pool, `openSpace` switched to it synchronously.
  if (online() && me() && baseKey(net.base) === targetKey) {
    runSpaceSettingsHere(pickIcon, focusDelete)
    return
  }
  pendingSpaceAction = {
    baseKey: targetKey,
    pickIcon,
    focusDelete,
    timer: setTimeout(() => {
      if (!pendingSpaceAction || pendingSpaceAction.baseKey !== targetKey) return
      pendingSpaceAction = null
      showNoticeToast(tr('Impossible d’ouvrir ce serveur à temps.', 'Could not open that server in time.'), 'warn')
    }, 30_000),
  }
}

function copySpaceLink(slug: string): void {
  const isActive = !slug || (online() && spaceSlug(addresses.front, net.base) === slug)
  const entry = slug ? home.spaces.find((s) => s.slug === slug) : undefined
  let link = ''
  if (isActive) {
    link = inviteLink()
  } else if (entry && entry.access !== 'public') {
    showNoticeToast(tr('Ouvre ce serveur privé pour copier son lien.', 'Open this private server to copy its link.'))
    return
  } else {
    link = `${addresses.site.replace(/\/$/, '')}/i/${slug}`
  }
  if (!link) return
  void rooftop.copy(link)
  sound('tick')
  showNoticeToast(t.copied)
}

const spaceAddress = (slug: string): string => (slug === 'hub' && shared) || spaceBase(addresses.front, slug)
/** Oneself in a space, while a connection to it is held: null when none says it. */
const meIn = (slug: string): Member | null => {
  const held = spacePool.find(spaceAddress(slug))
  return (held?.me && held.members.get(held.me)) || null
}
/** Whoever is in a space may leave it, admins and moderators too: all but its owner, who would leave it to nobody. */
export function canLeaveSpace(slug: string): boolean {
  const entry = home.spaces.find((s) => s.slug === slug)
  const isIn = Boolean(entry) || (slug === 'hub' && Boolean(accountState.account.signedIn) && !home.hubLeft && kept.get('rooftop.hubLeft') !== '1')
  return isIn && !entry?.owner && !ownsIn(null, meIn(slug))
}
/** « Quitter {nom} ? », with what one loses by it. */
function askLeaveSpace(slug: string, opener: () => HTMLElement | null): void {
  const entry = home.spaces.find((s) => s.slug === slug)
  const name = entry?.name || (slug === 'hub' ? 'Rooftop' : slug)
  const about = [entry?.access === 'private' && slug !== 'hub'
    ? tr('Tu ne recevras plus ses notifications. Il faudra une invitation pour revenir.', "You'll stop getting its notifications. You'll need an invite to come back.")
    : tr('Tu ne recevras plus ses notifications. Tu peux revenir quand tu veux.', "You'll stop getting its notifications. You can come back anytime.")]
  if (leadsIn(null, meIn(slug))) about.push(tr('Tu perdras ton rôle.', "You'll lose your role."))
  askFirst(tr(`Quitter ${name} ?`, `Leave ${name}?`), tr('Quitter', 'Leave'), () => { void leaveSpace(slug) }, about.join(' '), opener)
}
/** « Quitter le serveur », in its menu and in Discover. `opener` is what opened it, drawn again or not. */
export const leaveSpaceItem = (slug: string, opener: () => HTMLElement | null): HTMLButtonElement => menu.item({
  icon: 'log-out',
  label: tr('Quitter le serveur', 'Leave server'),
  danger: true,
  asks: true,
  run: () => askLeaveSpace(slug, opener),
})
/** The space on screen was left: Home comes in its place, unless one is already elsewhere, as in Discover. */
export function leaveScreen(): void {
  serverSettings.closeAll()
  net.disconnect()
  clearPeople()
  navigationState.door = null
  navigationState.note = ''
  if (!shell.isHomeOpen() && !discoverPanel.isOpen()) shell.openHome(false)
}
let leaveSpaceBusySlug = ''
export const isLeavingSpace = (slug: string): boolean => Boolean(slug) && leaveSpaceBusySlug === slug
async function leaveSpace(slug: string): Promise<void> {
  if (!slug || leaveSpaceBusySlug === slug || !canLeaveSpace(slug)) return
  const isHub = slug === 'hub'
  const entry = home.spaces.find((s) => s.slug === slug)
  const base = spaceAddress(slug)
  if (!base) return
  const displayName = entry?.name || (isHub ? 'Rooftop' : slug)
  leaveSpaceBusySlug = slug
  try {
    const pass = await Promise.race([
      rooftop.account.pass(new URL(base).hostname),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 8_000)),
    ]).catch(() => null)
    if (!pass) {
      showNoticeToast(tr('Impossible de quitter ce serveur pour le moment.', 'Could not leave this server right now.'), 'warn')
      return
    }
    if (voice.channel && baseKey(voiceNet.base) === baseKey(base)) leaveRoomVoice()
    const res = await fetch(`${base.replace(/\/$/, '')}/api/leave`, { method: 'POST', body: pass, signal: AbortSignal.timeout(10_000) })
    if (res.ok) {
      if (isHub) {
        home.markHubLeft()
        kept.set('rooftop.hubLeft', '1')
      // A regional server does not hold the list: said here too.
      } else home.dropSpace(slug)
      if (kept.get('rooftop.current') && baseKey(kept.get('rooftop.current')) === baseKey(base)) kept.set('rooftop.current', '')
      // Capture active-view check BEFORE removing the server from the pool so cleanup & Home switch always run,
      // including when the socket is offline or refused during reconnect backoff.
      const wasViewing = Boolean(net.base) && baseKey(net.base) === baseKey(base) && net.status !== 'idle'
      if (wasViewing) {
        clearPendingSpaceAction()
        leaveScreen()
      }
      spacePool.remove(base)
      sound('tick')
      showNoticeToast(tr(`Tu as quitté ${displayName}`, `Left ${displayName}`))
      paint()
    } else if (res.status === 403) {
      showNoticeToast(tr('Tu ne peux pas quitter ce serveur.', 'You cannot leave this server.'), 'warn')
    } else {
      showNoticeToast(tr('Impossible de quitter ce serveur pour le moment.', 'Could not leave this server right now.'), 'warn')
    }
  } catch {
    showNoticeToast(tr('Impossible de quitter ce serveur pour le moment.', 'Could not leave this server right now.'), 'warn')
  } finally {
    if (leaveSpaceBusySlug === slug) leaveSpaceBusySlug = ''
  }
}

export function openSpaceMenu(target: Element | { x: number; y: number }, slug: string, tag?: string): void {
  const activeSlug = online() ? spaceSlug(addresses.front, net.base) : ''
  const isActive = !slug || (online() && activeSlug === slug)
  const entry = slug ? home.spaces.find((s) => s.slug === slug) : undefined
  const isHub = slug === 'hub' || (isActive && Boolean(net.info?.open))
  const name = (isActive && net.info?.name) || entry?.name || (slug || 'Rooftop')
  const pCaps = isActive ? placeCaps() : null
  const isOwner = entry?.owner === true
  const canAdmin = isActive ? Boolean(pCaps?.manageServer) : isOwner
  const canStaff = isActive && Boolean(pCaps && (pCaps.manageRoles || pCaps.manageAfk || pCaps.manageEmojis || pCaps.viewAuditLog || leads()))
  const iconId = (isActive && net.info ? (net.info.icon ?? '') : (entry?.icon ?? '')).trim()
  const base = slug ? spaceBase(addresses.front, slug) : net.base
  const iconSrc = iconId && SAFE_SPACE_ICON_ID.test(iconId)
    ? (isActive ? net.file(iconId) : (base ? `${base.replace(/\/$/, '')}/files/${iconId}` : ''))
    : (isHub ? hubMarkSrc() : '')
  const lead = make('span', 'sm-lead')
  if (iconSrc) {
    const im = make('img')
    im.src = iconSrc
    im.alt = ''
    im.draggable = false
    im.addEventListener('error', () => { im.replaceWith(face(name, undefined, '')) })
    lead.append(im)
  } else {
    lead.append(face(name, undefined, ''))
  }
  const sub = isHub
    ? tr('Serveur public', 'Public server')
    : ((isActive && net.info ? (net.info.access === 'private' || (net.info.access === undefined && net.info.invitation === true)) : entry?.access === 'private')
      ? tr('Serveur privé', 'Private server')
      : tr('Serveur public', 'Public server'))

  const fill = (box: HTMLElement): void => {
    box.append(menu.head(lead, name, sub))
    const targetSlug = slug || activeSlug
    const slugValid = /^[a-z0-9][a-z0-9-]{0,63}$/.test(targetSlug.trim().toLowerCase())
    const hasUnread = isActive
      ? rooms().some((r) => roomIsNew(net.base, r.id) || tagCount(textOf(r).channel?.id) > 0)
      : slugValid && Boolean((entry?.unread ?? 0) > 0 || (entry?.mentions ?? 0) > 0)
    const readAll = menu.item({
      icon: 'check',
      label: tr('Marquer comme lu', 'Mark as read'),
      run: () => {
        if (isActive) {
          markServerAllRead()
        } else if (targetSlug && home.markSpaceRead(targetSlug)) {
          paint()
          showNoticeToast(tr('Serveur marqué comme lu', 'Server marked as read'))
        }
      },
    })
    readAll.disabled = !hasUnread
    box.append(readAll)
    if (slugValid) {
      const spMuted = isSpaceMuted(targetSlug)
      const spUntil = spaceCutUntil(targetSlug)
      if (spMuted || spUntil) {
        let hint: string | undefined
        if (spUntil) {
          const end = new Date(spUntil)
          const sameDay = end.toDateString() === new Date().toDateString()
          hint = t.roomCutUntil(sameDay ? stamp(spUntil) : `${end.toLocaleDateString(locale, { weekday: 'long' })} ${stamp(spUntil)}`)
        }
        box.append(menu.item({
          icon: 'bell',
          label: tr('Réactiver les notifications', 'Unmute notifications'),
          ...(hint ? { hint } : {}),
          run: () => unmuteSpace(targetSlug),
        }))
      } else {
        box.append(menu.sub({
          icon: 'bell-off',
          label: tr('Couper le serveur', 'Mute server'),
          title: tr('Couper le serveur', 'Mute server'),
          build: (subBox) => {
            subBox.append(
              menu.item({ icon: 'clock', label: tr('Pendant 15 min', 'For 15 min'), run: () => muteSpace(targetSlug, snoozeEnd('15m')) }),
              menu.item({ icon: 'clock', label: tr('Pendant 1 h', 'For 1 hour'), run: () => muteSpace(targetSlug, snoozeEnd('1h')) }),
              menu.item({ icon: 'clock', label: tr('Pendant 8 h', 'For 8 hours'), run: () => muteSpace(targetSlug, snoozeEnd('8h')) }),
              menu.item({ icon: 'clock', label: tr("Jusqu'à demain 8 h", 'Until tomorrow 8 AM'), run: () => muteSpace(targetSlug, snoozeEnd('tomorrow')) }),
              menu.sep(),
              menu.item({ icon: 'bell-off', label: tr("Jusqu'à réactivation", 'Until I turn it back on'), run: () => muteSpace(targetSlug) }),
            )
          },
        }))
      }
    }
    box.append(menu.item({
      icon: 'user-plus',
      label: tr('Inviter des amis', 'Invite people'),
      run: () => copySpaceLink(slug),
    }))
    if (isActive) {
      box.append(menu.item({
        icon: 'calendar',
        label: tr('Événements', 'Events'),
        run: () => openEventsModal(),
      }))
    }
    const folderRow = hasSpaceRail() ? moveToFolderRow(targetSlug) : null
    if (folderRow) box.append(folderRow)
    const canManageCh = isActive && Boolean(pCaps?.manageChannels)
    if (canManageCh) {
      box.append(
        menu.sep(),
        menu.item({
          icon: 'plus',
          label: tr('Créer un salon', 'Create channel'),
          run: () => openRoomWindow({ kind: 'text' }),
        }),
        menu.item({
          icon: 'folder-open',
          label: tr('Créer une catégorie', 'Create category'),
          run: () => openRoomWindow({ kind: 'category' }),
        }),
      )
    }
    if (canAdmin || canStaff) {
      box.append(menu.item({
        icon: 'settings',
        label: tr('Paramètres du serveur', 'Server settings'),
        run: () => openSpaceSettings(slug, false),
      }))
    }
    const canManageRolesHere = isActive && net.roles.length > 0 && Boolean(pCaps?.manageRoles)
    if (canManageRolesHere) {
      box.append(menu.item({
        icon: 'shield',
        label: tr('Gérer les rôles', 'Manage roles'),
        run: () => rolesModal.open(),
      }))
    }
    if (canAdmin) {
      box.append(menu.item({
        icon: 'image-plus',
        label: tr('Changer le logo', 'Change server icon'),
        run: () => openSpaceSettings(slug, true),
      }))
    }
    if (!hasSpaceRail()) {
      const others = switchRows().filter((r) => !r.on)
      if (others.length) {
        box.append(menu.sep())
        box.append(menu.sub({
          icon: 'globe',
          label: tr('Changer de serveur', 'Switch server'),
          build: (subBox) => {
            for (const row of others) {
              subBox.append(menu.item({
                label: row.name || placeName(row.base) || row.base,
                run: () => openSpace(row.base),
              }))
            }
          },
        }))
      }
    }
    const canDeleteHere = !isHub && (isActive
      ? Boolean(me()?.admin) && (!entry || isOwner) && Boolean(net.info?.removable ?? net.info?.invitation)
      : isOwner)
    if (canDeleteHere) {
      box.append(menu.sep())
      box.append(menu.item({
        icon: 'trash-2',
        label: tr('Supprimer le serveur', 'Delete server'),
        danger: true,
        run: () => openSpaceSettings(slug, false, true),
      }))
    }
    const leaveSlug = isHub ? 'hub' : slug
    if (canLeaveSpace(leaveSlug)) {
      box.append(menu.sep())
      box.append(leaveSpaceItem(leaveSlug, () => document.querySelector(`#spacerail [data-space-slug="${leaveSlug}"]`)))
    }
  }
  const opts = { tag: tag ?? `space:${slug || 'active'}`, ariaLabel: name, classes: ['space-menu'] }
  if (target instanceof Element) menu.openFrom(target, fill, { ...opts, anchor: target })
  else menu.openAt(target.x, target.y, fill, opts)
}
export function closeMenu(): void {
  spaceMenuState.dockDeviceMenuGen++
  if (coreState.dockCamPreviewOn) {
    coreState.dockCamPreviewOn = false
    if (!settingsControlsState.camTesting) void voice.previewCamera(false)
  }
  menu.close(false)
}

/** Reusable MSN personal-message input form used in both the status popover and Settings -> Profile. */
export function moodForm(onSaved?: () => void): HTMLFormElement {
  const form = make('form', 'mood-form')
  const row = make('div', 'mood-row')
  const emojiInput = make('input', 'mood-emoji-in') as HTMLInputElement
  emojiInput.type = 'text'
  emojiInput.value = home.moodEmoji
  emojiInput.placeholder = '😊'
  emojiInput.maxLength = MOOD_EMOJI_MAX
  emojiInput.autocomplete = 'off'
  emojiInput.setAttribute('aria-label', tr('Emoji de statut', 'Status emoji'))
  const wrap = make('div', home.mood ? 'mood-wrap filled' : 'mood-wrap')
  const input = make('input', 'mood-in') as HTMLInputElement
  input.type = 'text'
  input.dataset.focusFirst = ''
  input.value = home.mood
  input.placeholder = t.moodPlaceholder
  input.maxLength = MOOD_MAX
  input.autocomplete = 'off'
  input.spellcheck = false
  input.setAttribute('aria-label', t.moodLabel)
  const clear = glyphButton('b b-quiet b-icon b-sm mood-clear', 'x', t.moodClear)
  clear.hidden = !input.value.trim() && !emojiInput.value.trim()
  const expirySelect = make('select', 'mood-expiry') as HTMLSelectElement
  expirySelect.setAttribute('aria-label', tr('Effacer après', 'Clear after'))
  const expiryLabels: Record<MoodExpiry, string> = {
    '30m': tr('Effacer après 30 min', 'Clear after 30 min'),
    '1h': tr('Effacer après 1 h', 'Clear after 1 h'),
    '4h': tr('Effacer après 4 h', 'Clear after 4 h'),
    today: tr("Effacer aujourd'hui", 'Clear today'),
    never: tr('Ne jamais effacer', "Don't clear"),
  }
  for (const choice of MOOD_EXPIRIES) {
    const opt = document.createElement('option')
    opt.value = choice
    opt.textContent = expiryLabels[choice]
    if (choice === 'never') opt.selected = true
    expirySelect.append(opt)
  }
  const syncFilled = (): void => {
    const filled = !!input.value.trim() || !!emojiInput.value.trim()
    clear.hidden = !filled
    wrap.classList.toggle('filled', filled)
  }
  input.addEventListener('input', syncFilled)
  emojiInput.addEventListener('input', syncFilled)
  clear.addEventListener('click', (event) => {
    event.stopPropagation()
    input.value = ''
    emojiInput.value = ''
    expirySelect.value = 'never'
    clear.hidden = true
    wrap.classList.remove('filled')
    setMyMood('', null, null)
    sound('tick')
    input.focus()
  })
  const save = make('button', 'b b-soft b-icon b-sm mood-save')
  save.type = 'submit'
  iconButton(save, 'check', t.save)
  wrap.append(input, clear)
  row.append(emojiInput, wrap, save)
  form.append(row, expirySelect)
  const commitMood = (notifySaved: boolean): void => {
    const cleaned = cleanMood(input.value)
    const cleanedEmoji = cleanMoodEmoji(emojiInput.value)
    const choice = (MOOD_EXPIRIES.includes(expirySelect.value as MoodExpiry) ? expirySelect.value : 'never') as MoodExpiry
    const until = cleaned || cleanedEmoji ? moodExpiryEnd(choice) : null
    input.value = cleaned
    emojiInput.value = cleanedEmoji
    syncFilled()
    if (cleaned === home.mood && cleanedEmoji === home.moodEmoji && choice === 'never' && !notifySaved) return
    setMyMood(cleaned, cleanedEmoji || null, until)
    sound('tick')
    if (notifySaved) {
      save.classList.add('saved')
      save.title = t.profileSaved
      setTimeout(() => {
        save.classList.remove('saved')
        save.title = t.save
      }, 1500)
    }
    onSaved?.()
  }
  input.addEventListener('blur', (event) => {
    const nextFocus = event.relatedTarget
    if (nextFocus === clear || nextFocus === save || nextFocus === emojiInput || nextFocus === expirySelect) return
    if (cleanMood(input.value) !== home.mood || cleanMoodEmoji(emojiInput.value) !== home.moodEmoji) commitMood(false)
  })
  form.addEventListener('submit', (event) => {
    event.preventDefault()
    commitMood(true)
  })
  return form
}
/** MSN-style presence & personal message popover (desktop) / bottom sheet (mobile) anchored to #me or contact book card. */
export function openStatusMenu(anchor?: HTMLElement, preferAbove?: boolean): void {
  const meEl = $('#me')
  const resolvedAnchor = anchor ?? meEl
  const resolvedAbove = preferAbove ?? true
  const selfName = me()?.name ?? kept.get('rooftop.name') ?? ''
  const current = myStatus()
  menu.openFrom(resolvedAnchor, (box) => {
    const head = make('div', 'status-head')
    const presence = make('span', 'presence')
    presence.append(face(selfName, myPhoto(), 'round'), make('i', statusDotClass(current)))
    const meta = make('span', 'what')
    meta.append(make('b', '', selfName), make('small', '', myStatusLine()))
    head.append(presence, meta)
    box.append(head)

    const list = make('div', 'status-list')
    list.setAttribute('role', 'menu')
    for (const status of PRESENCE_STATUSES) {
      const btn = make('button', 'b b-row b-sm status-opt')
      btn.type = 'button'
      btn.dataset.status = status
      btn.setAttribute('role', 'menuitemradio')
      btn.setAttribute('aria-checked', String(current === status))
      const dot = make('i', `sdot sdot-${status}`)
      const what = make('span', 'what')
      const title = make('b', '', statusLabel(status))
      if (status === 'away' && presenceState.autoAwayActive && home.manualStatus === 'online') {
        title.append(make('span', 'auto-tag', t.statusAutoTag))
      }
      what.append(title)
      if (status === 'busy') what.append(make('small', '', t.statusBusyAbout))
      else if (status === 'invisible') what.append(make('small', '', t.statusInvisibleAbout))
      const tick = make('i', 'tick')
      tick.innerHTML = icon('check')
      btn.append(dot, what, tick)
      btn.addEventListener('click', () => {
        setMyStatus(status)
        sound('tick')
        closeMenu()
      })
      list.append(btn)
    }
    box.append(list)
    const gmWrap = make('div', 'status-gmute')
    const gmHead = make('div', 'status-gmute-head')
    const muteRem = notifyMuteRemainingLabel()
    const gmTitle = make('span', `status-gmute-label${muteRem ? ' on' : ''}`)
    gmTitle.innerHTML = `${icon('bell-off')}<span></span>`
    gmTitle.querySelector('span')!.textContent = muteRem
      ? tr(`Notifs coupées (${muteRem})`, `Notifs muted (${muteRem})`)
      : tr('Couper les notifications', 'Mute notifications')
    gmHead.append(gmTitle)
    if (muteRem) {
      const clearBtn = textButton('b b-xs status-gmute-clear', tr('Réactiver', 'Unmute'), () => {
        setNotifyGloballyMuted(null)
        showNoticeToast(tr('Notifications réactivées', 'Notifications unmuted'))
        closeMenu()
      })
      gmHead.append(clearBtn)
    }
    const gmPills = make('div', 'status-gmute-pills')
    for (const [label, dur] of [
      ['15m', 15 * 60_000],
      ['1h', 3_600_000],
      ['2h', 2 * 3_600_000],
      ['8h', 8 * 3_600_000],
      ['∞', Number.POSITIVE_INFINITY],
    ] as const) {
      const p = textButton('b b-xs status-gmute-pill', label, () => {
        setNotifyGloballyMuted(dur)
        const rem = notifyMuteRemainingLabel()
        showNoticeToast(rem ? tr(`Notifications coupées (${rem})`, `Notifications muted (${rem})`) : tr('Notifications coupées', 'Notifications muted'))
        closeMenu()
      })
      gmPills.append(p)
    }
    gmWrap.append(gmHead, gmPills)
    box.append(gmWrap)
    box.append(moodForm(() => closeMenu()))
    box.append(make('hr'))
    const openPrefs = iconTextButton('b b-row b-sm status-settings', 'settings', t.profileAndSettings, () => {
      closeMenu()
      openProfilePage()
    })
    box.append(openPrefs)
  }, { tag: 'status', preferAbove: resolvedAbove, classes: ['statusmenu'], dataset: { statusmenu: '1' }, ariaLabel: t.statusTitle })
  resolvedAnchor.classList.add('on')
}
