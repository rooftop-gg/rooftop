/** The order of spaces, the rail's rules, the ping pill and the connection menu. */
import { VOICE_MLS_SUITE } from '../../../../shared/mls'
import { icon } from '../../icons'
import { lang } from '../../words'
import { win } from '../../scene'
import { kept, make, net, voice, voiceNet } from '../core'
import { shell } from '../shell'
import {
  accountState, activeVoiceTimerStart, closeMenu, conversation, home, inboxState, linkMs, linkStats, lootPanel, menu, navigationState,
  roomModalState, settingsControlsState, SPACE_ORDER_KEY, spaceLayoutWaits, stampVoiceTimer, thumb, tr,
} from '../index'

/** What other parts of the app change here: one object, since a module's own variables can't be assigned from outside. */
export const sidebarState = {} as {
  mobileMembersOpen: boolean
  spaceTextCollapsed: boolean
  spaceVoiceCollapsed: boolean
  homeDockSig: string
  membersPanelSig: string
  spaceMembersOpen: boolean
  /** The column beside the rail, hidden from the top bar's button to leave its place to the conversation. */
  columnHidden: boolean
  /** On a phone, the Servers tab was chosen: a server's rooms show, not the home, until the home is opened again. */
  mobileServersOpen: boolean
}

export function loadSpaceOrder(): string[] {
  if (roomModalState.spaceOrderCache) return roomModalState.spaceOrderCache
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(SPACE_ORDER_KEY) : null
    if (!raw) {
      roomModalState.spaceOrderCache = []
      return roomModalState.spaceOrderCache
    }
    const parsed: unknown = JSON.parse(raw)
    roomModalState.spaceOrderCache = Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string' && x.length > 0) : []
  } catch {
    roomModalState.spaceOrderCache = []
  }
  return roomModalState.spaceOrderCache
}

export function saveSpaceOrder(order: string[], syncServer = true): void {
  roomModalState.spaceOrderCache = order.slice()
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(SPACE_ORDER_KEY, JSON.stringify(roomModalState.spaceOrderCache))
  } catch {}
  if (syncServer && home.live) home.setSpaceOrder(roomModalState.spaceOrderCache)
}

export function syncSpaceOrderFromHome(): void {
  // The order comes with the folders (space-folders.ts).
  if (home.keepsFolders || spaceLayoutWaits()) return
  const remote = home.spaceOrder
  if (remote.length > 0) {
    const local = loadSpaceOrder()
    if (local.length !== remote.length || local.some((s, i) => s !== remote[i])) {
      saveSpaceOrder([...remote], false)
    }
    return
  }
  const local = loadSpaceOrder()
  if (local.length > 0 && home.live) home.setSpaceOrder(local)
}
sidebarState.membersPanelSig = ''
sidebarState.spaceTextCollapsed = false
sidebarState.spaceVoiceCollapsed = false
/** The members panel of the big window, open or closed as the user last left it (open the first time). */
export const MEMBERS_PANEL_PREF = 'rooftop.membersPanel'
sidebarState.spaceMembersOpen = (() => { try { return localStorage.getItem(MEMBERS_PANEL_PREF) !== '0' } catch { return true } })()
/** The column of the big window, hidden or not as the user last left it on this device (shown the first time). */
export const COLUMN_HIDDEN_PREF = 'rooftop.columnHidden'
sidebarState.columnHidden = kept.get(COLUMN_HIDDEN_PREF) === '1'
sidebarState.mobileMembersOpen = false
sidebarState.mobileServersOpen = false
// The room's chat starts open and remembers the user's choice across reloads.
export const collapsedCategories = new Set<string>()

export function hasMobileSpaceRail(): boolean {
  return win.classList.contains('compact')
    && accountState.inside
    && !win.classList.contains('login')
    && !settingsControlsState.prefs
    && !navigationState.door
    && inboxState.tab === 'community'
    && !shell.isHomeOpen()
    && !win.classList.contains('inroom')
    && !conversation()
}

/** The servers' rail on the left of a wide window: everywhere but in the settings, which have their own menu there. */
export function hasSpaceRail(): boolean {
  return win.classList.contains('extended')
    && !thumb
    && accountState.inside
    && !win.classList.contains('login')
    && !settingsControlsState.prefs
}

/** The column beside the rail: a server's rooms, or one's friends. A question at a server's door takes its place. */
export function sidebarEligible(): boolean {
  if (!hasSpaceRail() || shell.isHomeOpen()) return false
  return inboxState.tab === 'friends' || (inboxState.tab === 'community' && !navigationState.door)
}

/** The column can be hidden beside an open room or conversation only: elsewhere it is what one chooses from. */
export function columnFoldable(): boolean {
  return sidebarEligible() && !lootPanel.isOpen() && (!!conversation() || win.classList.contains('inroom'))
}



sidebarState.homeDockSig = ''

export function paintMobilePingPill(): void {
  const pill = document.getElementById('roomping') as HTMLButtonElement | null
  if (!pill) return
  const inVoice = !!(voice.channel || voice.call)
  const show = win.classList.contains('compact') && inVoice && ((win.classList.contains('inroom') && !win.classList.contains('chanread')) || (win.classList.contains('dm') && !!voice.call))
  pill.hidden = !show
  if (!show) return
  const ms = linkStats?.ms ?? linkMs
  const lost = linkStats?.lost ?? null
  const mediaState = !voice.call && voiceNet.status !== 'online' ? 'reconnecting' : voice.mediaState
  const pending = mediaState === 'connecting' || mediaState === 'reconnecting'
  const e2ee = voice.e2ee
  const e2eeUnavailable = e2ee.status === 'warning' && e2ee.warningReason === 'e2ee_unavailable'
  const e2eeGated = e2ee.status === 'negotiating' || (e2ee.status === 'warning' && e2ee.warningReason === 'downgrade_blocked')
  const netBad = (lost !== null && lost >= 5) || (ms !== null && ms >= 220)
  const netWarn = (lost !== null && lost >= 1.5) || (ms !== null && ms >= 110)
  const tone = pending
    ? 'warn'
    : (netBad || (e2ee.status === 'warning' && e2ee.warningReason === 'ghost_peer'))
      ? 'bad'
      : (netWarn || e2ee.status === 'warning' || e2eeGated)
        ? 'warn'
        : 'ok'
  const text = mediaState === 'connecting'
    ? tr('Connexion…', 'Connecting…')
    : mediaState === 'reconnecting'
      ? tr('Reconnexion…', 'Reconnecting…')
      : e2eeUnavailable
        ? tr('E2EE bloqué', 'E2EE blocked')
        : e2eeGated
          ? 'E2EE…'
          : ms !== null
            ? `${ms} ms`
            : 'OK'
  const sig = `${lang}|${mediaState}|${text}|${tone}|${e2ee.status}|${e2ee.warningReason ?? ''}`
  if (pill.dataset.shown === sig) return
  pill.dataset.shown = sig
  pill.className = `b roomping ${tone}${pending ? ' connecting' : ''}`
  const shieldHtml = e2ee.status === 'active' || (e2ee.status === 'warning' && e2ee.warningReason !== 'e2ee_unavailable')
    ? icon('shield')
    : ''
  pill.innerHTML = `${icon('audio-lines')}${shieldHtml}<span>${text}</span>`
  pill.title = e2ee.status === 'active'
    ? (e2ee.suite === VOICE_MLS_SUITE
      ? tr('Infos de connexion · Appel chiffré E2EE post-quantique', 'Connection info · Post-quantum E2EE call')
      : tr('Infos de connexion · Appel chiffré E2EE', 'Connection info · E2EE call'))
    : tr('Infos de connexion', 'Connection info')
  pill.setAttribute('aria-label', pill.title)
  pill.setAttribute('aria-haspopup', 'menu')
}

export function openConnectionInfoMenu(anchor: Element): void {
  const tag = 'conn:info'
  if (menu.open && menu.tag === tag) { closeMenu(); return }
  const mediaState = !voice.call && voiceNet.status !== 'online' ? 'reconnecting' : voice.mediaState
  const st = linkStats
  const ms = st?.ms ?? linkMs
  const lost = st?.lost ?? null
  const jitter = st?.jitterMs ?? null
  const audioCodec = st?.audioCodec ?? 'Opus'
  const videoCodec = st?.videoCodec ?? null
  const upKbps = st?.uploadKbps ?? null
  const quality = mediaState === 'connecting'
    ? { lbl: tr('Connexion au serveur vocal…', 'Connecting to voice…'), cls: 'warn' }
    : mediaState === 'reconnecting'
      ? { lbl: tr('Reconnexion…', 'Reconnecting…'), cls: 'warn' }
      : (lost !== null && lost >= 5) || (ms !== null && ms >= 220)
        ? { lbl: tr('Instable', 'Poor'), cls: 'bad' }
        : (lost !== null && lost >= 1.5) || (ms !== null && ms >= 110)
          ? { lbl: tr('Moyenne', 'Fair'), cls: 'warn' }
          : ms !== null && ms >= 55
            ? { lbl: tr('Bonne', 'Good'), cls: 'ok' }
          : { lbl: tr('Excellente', 'Excellent'), cls: 'ok' }
  const vcName = voice.call
    ? (home.friends.get(voice.call)?.name ?? tr('Appel', 'Call'))
    : (voice.channel ? (voiceNet.channels.find((c) => c.id === voice.channel)?.name ?? net.channels.find((c) => c.id === voice.channel)?.name ?? tr('Salon vocal', 'Voice channel')) : tr('Salon vocal', 'Voice channel'))
  const srvName = voice.call
    ? tr('Appel privé', 'Direct call')
    : (voiceNet.info?.name ?? net.info?.name ?? 'Rooftop')

  menu.openFrom(anchor, (box) => {
    const wrap = make('div', 'conninfo-pop')
    const head = make('div', 'ci-head')
    const title = make('div', 'ci-title')
    title.innerHTML = `${icon('audio-lines')}<span></span>`
    title.lastElementChild!.textContent = tr('Infos de connexion', 'Connection info')
    const badge = make('span', `ci-badge ${quality.cls}`, quality.lbl)
    head.append(title, badge)
    const subRow = make('div', 'ci-sub-row')
    const sub = make('div', 'ci-sub', `${vcName} · ${srvName}`)
    subRow.append(sub)
    const activeSince = activeVoiceTimerStart()
    if (activeSince !== null) {
      const ciTimer = make('span', 'ci-timer')
      ciTimer.title = tr('Durée de la session vocale', 'Voice session duration')
      stampVoiceTimer(ciTimer, activeSince)
      subRow.append(ciTimer)
    }
    const grid = make('div', 'ci-grid')
    const cell = (lbl: string, val: string, cls = '') => {
      const c = make('div', 'ci-cell')
      c.append(make('span', 'ci-lbl', lbl), make('strong', `ci-val ${cls}`, val))
      return c
    }
    grid.append(
      cell(tr('Latence (RTT)', 'Ping (RTT)'), ms !== null ? `${ms} ms` : '—', quality.cls),
      cell(tr('Perte paquets', 'Packet loss'), lost !== null ? `${lost.toFixed(1)}%` : '—', lost !== null && lost >= 2 ? 'warn' : ''),
      cell('Jitter', jitter !== null ? `${jitter.toFixed(1)} ms` : '—'),
      cell(tr('Débit montant', 'Upload'), upKbps !== null ? `${upKbps} kbps` : '—'),
    )
    const codecs = make('div', 'ci-codecs')
    const addCodecRow = (lbl: string, val: string) => {
      const r = make('div', 'ci-codec-row')
      r.append(make('span', 'ci-lbl', lbl), make('span', 'ci-pill', val))
      codecs.append(r)
    }
    addCodecRow(tr('Codec audio', 'Audio codec'), audioCodec)
    if (videoCodec || voice.camera || voice.sharing) {
      addCodecRow(tr('Codec vidéo', 'Video codec'), videoCodec ?? '—')
    }
    const e2ee = voice.e2ee
    const e2eeBox = make('div', 'ci-e2ee')
    const e2eeHead = make('div', 'ci-e2ee-head')
    const e2eeTitle = make('div', 'ci-e2ee-title')
    e2eeTitle.innerHTML = `${icon('shield')}<span></span>`
    e2eeTitle.lastElementChild!.textContent = tr('Chiffrement vocal', 'Voice encryption')
    const isPostQuantumSuite = e2ee.suite === VOICE_MLS_SUITE
    const e2eeBadgeInfo = e2ee.status === 'active'
      ? {
          lbl: isPostQuantumSuite ? tr('E2EE · Post-quantique', 'E2EE · Post-quantum') : 'E2EE',
          cls: 'ok',
        }
      : e2ee.status === 'negotiating'
        ? { lbl: tr('Négociation…', 'Negotiating…'), cls: 'warn' }
        : e2ee.status === 'warning' && e2ee.warningReason === 'ghost_peer'
          ? { lbl: tr('Pair non vérifié', 'Unverified peer'), cls: 'bad' }
          : e2ee.status === 'warning' && e2ee.warningReason === 'downgrade_blocked'
            ? { lbl: tr('Clés E2EE en attente', 'E2EE key sync'), cls: 'warn' }
            : e2ee.status === 'warning' && e2ee.warningReason === 'e2ee_unavailable'
              ? { lbl: tr('E2EE indisponible', 'E2EE unavailable'), cls: 'warn' }
              : e2ee.status === 'warning'
                ? { lbl: tr('Client sans E2EE', 'Non-E2EE peer'), cls: 'warn' }
                : { lbl: 'TLS / DTLS', cls: 'muted' }
    e2eeHead.append(e2eeTitle, make('span', `ci-badge ${e2eeBadgeInfo.cls}`, e2eeBadgeInfo.lbl))
    e2eeBox.append(e2eeHead)
    if (e2ee.privacyCode) {
      const count = e2ee.verifiedMembers.length
      const suiteName = isPostQuantumSuite ? 'OpenMLS X-Wing (ML-KEM-768)' : (e2ee.suite ?? 'MLS')
      e2eeBox.append(
        make(
          'div',
          'ci-e2ee-meta',
          tr(
            `${suiteName} · Époque ${e2ee.epoch} · ${count} vérifié${count > 1 ? 's' : ''}`,
            `${suiteName} · Epoch ${e2ee.epoch} · ${count} verified`,
          ),
        ),
        make('div', 'ci-e2ee-lbl', tr('Code de confidentialité vocal', 'Voice privacy code')),
      )
      const codeGrid = make('div', 'ci-e2ee-code')
      for (const group of e2ee.privacyCode.split(' ')) {
        codeGrid.append(make('span', 'ci-e2ee-grp', group))
      }
      e2eeBox.append(codeGrid)
    }
    if (e2ee.status === 'warning') {
      const warnText = e2ee.warningReason === 'ghost_peer'
        ? tr(
            `${e2ee.unverifiedPeers.length} participant(s) média absent(s) de l'arbre cryptographique MLS.`,
            `${e2ee.unverifiedPeers.length} media participant(s) missing from the MLS cryptographic tree.`,
          )
        : e2ee.warningReason === 'downgrade_blocked'
          ? tr(
              'Chiffrement actif maintenu ; resynchronisation des clés E2EE en cours…',
              'Active encryption held; resyncing E2EE keys…',
            )
          : e2ee.warningReason === 'e2ee_unavailable'
            ? tr(
                'Ce navigateur ne supporte pas le chiffrement vocal E2EE (ou son initialisation a échoué). Dans un salon chiffré, l\'audio sera bloqué.',
                'This browser does not support voice E2EE (or initialization failed). Audio in encrypted rooms will be blocked.',
              )
            : tr(
                'Un participant sans E2EE (client ancien ou navigateur non compatible) est dans le salon. Le chiffrement actif reste verrouillé (son audio est bloqué).',
                'A participant without E2EE (older client or unsupported browser) joined this room. Active encryption stays locked (their audio is blocked).',
              )
      e2eeBox.append(make('div', `ci-e2ee-warn ${e2ee.warningReason === 'ghost_peer' ? 'bad' : 'warn'}`, warnText))
    }
    wrap.append(head, subRow, grid, codecs, e2eeBox)
    box.append(wrap)
  }, { tag, preferAbove: true, ariaLabel: tr('Infos de connexion', 'Connection info') })
}
