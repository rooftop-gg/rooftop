/** Settings: account and app, navigation, search and the page itself. */
import { play as sound } from '../../runtime/sounds'
import { NAME_MAX } from '../../../../shared/protocol'
import { type DmPrivacy, DM_PRIVACY_MODES } from '../../../../shared/home'
import { foldWord } from '../../../../shared/search'
import { icon } from '../../icons'
import { glyphButton, iconTextButton, plainGlyphButton, textButton } from '../../buttons'
import { DEFAULT_PROFILE_ID } from '../../../../shared/profiles'
import { lang, t } from '../../words'
import { win } from '../../scene'
import { $, act, addresses, kept, make, net, rooftop, voice } from '../core'
import '../shell'
import {
  accountState, activeSettingsTab, openTeamPage, agentCards, askDeletion, card, devicesCard, devicesError, devicesLoaded, devicesLoading, e2eeVaultCard, feedbackUi, friendsProfileState, frontFeedbackAvailable, home,
  isStandaloneServer, isStreamerMode, keysState, kw, maskEmail, me, notesOpen, notificationsCards, online,
  paint, pairCode, pairLoading, pairReviewCard, prefsCards, profileCards, rulesAddress, runMeters,
  serverSettings, setNotes, setRow, setStreamerMode, settingsControlsState, type SettingsTab,
  sureAct, switchAccount, switchRow, syncRoute, tr, unblockHomePerson, voiceCards, warn,
} from '../index'

/** What other parts of the app change here: one object, since a module's own variables can't be assigned from outside. */
export const pageState = {} as {
  weakLink: boolean
  linkNow: string
}

/** Signing out, beside the account it leaves. It asks once more. */
function signOutButton(): HTMLElement {
  const leave = warn(sureAct(t.switchAccount, () => switchAccount(), 'account'))
  leave.classList.add('settings-logout')
  return leave
}

/** Everyone one blocked, each with the way back. */
function blockedPeople(again: () => void): HTMLElement {
  const box = make('div', 'blocked-people')
  const people = [...home.blocked.values()]
  if (!people.length) box.append(setRow(tr('Personnes bloquées', 'Blocked people'), tr("Personne n'est bloqué.", 'No one is blocked.')))
  for (const person of people) {
    const row = setRow(person.name, tr('Personne bloquée', 'Blocked person'), act(t.unblock, false, () => { unblockHomePerson(person); home.blocked.delete(person.id); again() }))
    row.dataset.blocked = person.id
    box.append(row)
  }
  return box
}

/** Who may write in private. */
function dmPrivacyRow(again: () => void): HTMLElement {
  const labels: Record<DmPrivacy, string> = {
    friends: tr('Amis uniquement', 'Friends only'),
    private_servers: tr('Serveurs privés', 'Private servers'),
    servers: tr('Tous mes serveurs', 'All shared servers'),
    everyone: tr('Tout le monde', 'Everyone'),
  }
  const pills = make('div', 'dm-pills')
  pills.setAttribute('role', 'radiogroup')
  for (const mode of DM_PRIVACY_MODES) {
    const on = home.dmPrivacy === mode
    const pill = make('button', on ? 'on' : '', labels[mode])
    pill.type = 'button'
    pill.setAttribute('role', 'radio')
    pill.setAttribute('aria-checked', String(on))
    pill.addEventListener('click', () => { home.setPrivacy({ dmPrivacy: mode }); again() })
    pills.append(pill)
  }
  const row = setRow(tr("Qui peut m'écrire ?", 'Who can send you a direct message?'), tr('Les messages des autres arrivent silencieusement en demande de message (1 message texte sans lien).', 'Messages from non-friends arrive silently as message requests (1 plain-text message, no links).'), pills)
  row.classList.add('dm-privacy')
  return row
}

const streamerRow = (again: () => void): HTMLElement => kw(switchRow(
  tr('Mode Streamer', 'Streamer Mode'),
  tr(
    'Masque l\'email et les liens d\'invitation, coupe les notifications, sons et Wizz.',
    'Masks email and invite links, suppresses notifications, sounds, and nudges.',
  ),
  isStreamerMode(),
  (on) => { setStreamerMode(on); again() },
), 'mode streamer obs streamlabs live confidentialite privacy masquer email invitations notifications sons wizz')

function accountAndAppCards(again: () => void): HTMLElement[] {
  const out: HTMLElement[] = []
  if (accountState.account.signedIn) {
    const pairCard = pairReviewCard(again)
    if (pairCard) out.push(kw(pairCard, 'agent appairage pairing code autoriser approve cli'))
    const realName = kept.get('rooftop.name') || accountState.account.name || ''
    const handleLabel = tr('@identifiant', '@handle')
    const handleWarning = tr(
      "Modifier ton @identifiant change aussi ton lien d'invitation.",
      'Changing your @handle also updates your invite link.',
    )
    let handleCtrl: HTMLElement
    if (settingsControlsState.handleEditing) {
      const form = make('form', 'prof-name-form')
      const input = make('input', 'prof-name-in') as HTMLInputElement
      input.value = settingsControlsState.handleDraft || realName
      input.placeholder = t.namePlaceholder
      input.setAttribute('aria-label', handleLabel)
      input.maxLength = NAME_MAX
      input.spellcheck = false
      input.autocomplete = 'off'
      input.addEventListener('input', () => { settingsControlsState.handleDraft = input.value; settingsControlsState.handleNote = '' })
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') { e.preventDefault(); settingsControlsState.handleEditing = false; settingsControlsState.handleDraft = ''; settingsControlsState.handleNote = ''; again() }
      })
      const saveBtn = make('button', 'b b-main b-sm', t.profileSave)
      saveBtn.type = 'submit'
      const cancelBtn = plainGlyphButton('b b-quiet b-icon b-sm', 'x', t.cancel, () => { settingsControlsState.handleEditing = false; settingsControlsState.handleDraft = ''; settingsControlsState.handleNote = ''; again() })
      form.addEventListener('submit', async (e) => {
        e.preventDefault()
        const next = input.value.trim()
        if (!next) {
          settingsControlsState.handleNote = tr("L'identifiant ne peut pas être vide.", 'Handle cannot be empty.')
          again()
          return
        }
        if (next === realName) { settingsControlsState.handleEditing = false; settingsControlsState.handleDraft = ''; settingsControlsState.handleNote = ''; again(); return }
        saveBtn.disabled = true
        const saved = await rooftop.account.save({ name: next })
        if (saved.error) {
          settingsControlsState.handleNote = saved.error === 'taken' ? t.pseudoTaken : saved.error === 'reserved' ? t.pseudoReserved : saved.error === 'chars' ? t.pseudoRule : t.accountDown
          again()
          return
        }
        const prevRealName = realName
        accountState.account = { ...accountState.account, ...saved }
        kept.set('rooftop.name', next)
        settingsControlsState.handleEditing = false
        settingsControlsState.handleDraft = ''
        settingsControlsState.handleNote = ''
        const def = home.profiles.find((p) => p.id === DEFAULT_PROFILE_ID)
        const followHandle = !def || !def.name || def.name === prevRealName
        if (def && followHandle) {
          def.name = next
          home.saveProfile({ id: DEFAULT_PROFILE_ID, name: next })
        }
        // Re-authenticate home with a fresh ES256 pass so people.name, friends, groups, and connected servers sync handle live.
        void home.refreshPass()
        if (online()) {
          const selfMember = net.me ? net.members.get(net.me) : undefined
          if (selfMember) selfMember.handle = next
          if (followHandle || def?.name === next) net.send({ t: 'rename', name: next })
        }
        sound('tick')
        again()
        paint()
      })
      form.append(input, saveBtn, cancelBtn)
      handleCtrl = form
    } else {
      const rowCtrl = make('div', 'prof-handle-row')
      rowCtrl.append(make('span', 'prof-handle', `@${realName}`))
      const editBtn = make('button', 'b b-soft b-sm prof-edit-btn')
      editBtn.type = 'button'
      editBtn.innerHTML = icon('pencil')
      editBtn.append(make('span', '', t.profileEdit))
      editBtn.addEventListener('click', () => { settingsControlsState.handleEditing = true; settingsControlsState.handleDraft = realName; settingsControlsState.handleNote = ''; again() })
      rowCtrl.append(editBtn)
      handleCtrl = rowCtrl
    }
    out.push(kw(card(
      { icon: 'user', title: t.groupSignIn },
      kw(setRow(t.accountLabel, accountState.account.email ? (isStreamerMode() ? maskEmail(accountState.account.email) : accountState.account.email) : '', signOutButton()), 'compte account email mail deconnexion deconnecter logout sign out quitter changer compte'),
      kw(setRow(handleLabel, handleWarning, handleCtrl), 'identifiant handle pseudo nom lien invitation invite'),
      settingsControlsState.handleNote ? make('p', 'bad prof-err', settingsControlsState.handleNote) : null,
    ), 'compte account email identifiant handle'))
    out.push(kw(card(
      { icon: 'lock', title: tr('Confidentialité', 'Privacy') },
      kw(dmPrivacyRow(again), 'dm messages prives demandes requests amis serveurs'),
      kw(blockedPeople(again), 'bloque bloques bloquees blocked block debloquer unblock'),
      streamerRow(again),
    ), 'confidentialite privacy'))
    out.push(kw(e2eeVaultCard(again), 'e2ee chiffrement encryption coffre vault cle recovery key passkey prf post quantique xwing securite verrouille locked deverrouiller unlock reinitialiser reset perdue lost key transparency merkle dm mp'))
    out.push(kw(devicesCard(again), 'session sessions appareil appareils device connecte telephone mobile desktop'))
  } else {
    out.push(card({ icon: 'lock', title: tr('Confidentialité', 'Privacy') }, streamerRow(again)))
  }
  out.push(kw(card({ icon: 'package', title: t.secApp }, kw(setRow(t.rules, t.rulesAbout, act(t.read, false, () => void rooftop.open(rulesAddress()))), 'regles rules charte')), 'mise a jour update version application app'))
  if (accountState.account.signedIn) {
    const drawer = kw(make('details', 'sbox sadv adv-drawer') as HTMLDetailsElement, 'agent agents ia ai mcp bot token cle api')
    drawer.dataset.subsec = 'agent'
    drawer.open = settingsControlsState.agentDrawerOpen
    const sum = make('summary', 'sadv-sum adv-drawer-sum')
    const sumTitle = make('span', 'adv-drawer-title')
    const sumIco = make('i', 'adv-drawer-ico')
    sumIco.innerHTML = icon('bot')
    const sumText = make('span', 'adv-drawer-text')
    sumText.append(make('b', '', t.secAdvancedAgents), make('small', '', t.agentSub))
    sumTitle.append(sumIco, sumText)
    const chev = make('i', 'sadv-chev')
    chev.innerHTML = icon('chevron-down')
    sum.append(sumTitle, chev)
    const body = make('div', 'sadv-body adv-drawer-body')
    if (drawer.open) body.append(...agentCards(again))
    drawer.addEventListener('toggle', () => {
      settingsControlsState.agentDrawerOpen = drawer.open
      if (!drawer.open) accountState.pendingAgentAutoScroll = false
      if (drawer.open && !body.childElementCount) body.append(...agentCards(again))
    })
    drawer.append(sum, body)
    out.push(drawer)
    out.push(kw(card({ icon: 'trash-2', title: t.groupDanger }, kw(setRow(t.deleteLabel, '', warn(act(t.deleteAccount, false, () => void askDeletion()))), 'supprimer delete compte account danger effacer')), 'danger supprimer delete compte account'))
  }
  return out
}

function syncSettingsNavUI(active: SettingsTab): void {
  const nav = document.querySelector<HTMLElement>('#settings .secnav')
  if (!nav) return
  for (const btn of nav.querySelectorAll<HTMLButtonElement>('[role="tab"]')) {
    const on = btn.dataset.sec === active
    btn.classList.toggle('on', on)
    btn.setAttribute('aria-selected', String(on))
    if (on) btn.setAttribute('aria-current', 'location')
    else btn.removeAttribute('aria-current')
    btn.tabIndex = on ? 0 : -1
  }
}

export function clearSettingsSearch(refocus = false): void {
  settingsControlsState.settingsSearchQuery = ''
  const input = document.getElementById('settings-search-input') as HTMLInputElement | null
  if (input) {
    input.value = ''
    if (refocus) input.focus({ preventScroll: true })
  }
  filterSettingsDom('')
}

// Build hidden mobile panels only when selected or searched.
const pendingCards = new WeakMap<HTMLElement, () => HTMLElement[]>()
function mountSettingsPanel(panel: HTMLElement): void {
  const build = pendingCards.get(panel)
  if (!build) return
  pendingCards.delete(panel)
  panel.querySelector('.sgrid')!.append(...build())
}

function filterSettingsDom(query: string): void {
  const box = $('#settings')
  const pages = box.querySelector<HTMLElement>('.secs')
  const nav = box.querySelector<HTMLElement>('.secnav')
  const clearBtn = box.querySelector<HTMLButtonElement>('.settings-search-clear')
  const kbdHint = box.querySelector<HTMLElement>('.settings-search-kbd')
  const countBadge = box.querySelector<HTMLElement>('.settings-search-count')
  const emptyEl = box.querySelector<HTMLElement>('.settings-search-empty')
  const hasQuery = query.length > 0
  if (clearBtn) clearBtn.hidden = !hasQuery
  if (kbdHint) kbdHint.hidden = hasQuery
  if (!pages) return

  const tokens = foldWord(query).split(/\s+/).filter(Boolean)
  box.classList.toggle('is-searching', tokens.length > 0)
  if (!tokens.length) {
    const curTab = activeSettingsTab()
    for (const el of pages.querySelectorAll<HTMLElement>('.search-hidden')) el.classList.remove('search-hidden')
    for (const sec of pages.querySelectorAll<HTMLElement>('.sec[data-sec]')) {
      sec.classList.remove('sec-sep')
      sec.hidden = sec.dataset.sec !== curTab
    }
    if (nav) {
      for (const btn of nav.querySelectorAll<HTMLButtonElement>('[role="tab"]')) {
        btn.classList.remove('search-dim')
        const pill = btn.querySelector<HTMLElement>('.sec-nav-count')
        if (pill) { pill.hidden = true; pill.textContent = '' }
      }
      syncSettingsNavUI(curTab)
    }
    for (const group of pages.querySelectorAll<HTMLDetailsElement>('details[data-profile-group][data-search-opened]')) {
      group.open = false
      delete group.dataset.searchOpened
    }
    for (const det of pages.querySelectorAll<HTMLDetailsElement>('details.sadv[data-search-opened="1"]')) {
      delete det.dataset.searchOpened
      det.open = det.dataset.subsec === 'agent' ? settingsControlsState.agentDrawerOpen : settingsControlsState.audioAdvancedOpen
    }
    if (countBadge) { countBadge.hidden = true; countBadge.textContent = '' }
    if (emptyEl) emptyEl.hidden = true
    return
  }

  const matchesAll = (text: string): boolean => {
    const folded = foldWord(text)
    return tokens.every((tok) => folded.includes(tok))
  }

  let visibleSections = 0
  let totalMatches = 0
  for (const sec of pages.querySelectorAll<HTMLElement>('.sec[data-sec]')) {
    sec.hidden = false
    mountSettingsPanel(sec)
    const secId = sec.dataset.sec ?? ''
    const secHeadText = `${sec.querySelector('.sec-head')?.textContent ?? ''} ${sec.dataset.keywords ?? ''}`
    const grid = sec.querySelector<HTMLElement>('.sgrid')
    let secMatches = 0

    if (grid) {
      for (const cardEl of [...grid.children] as HTMLElement[]) {
        if (cardEl.tagName === 'DETAILS' && cardEl.classList.contains('sadv')) {
          const det = cardEl as HTMLDetailsElement
          const sumText = `${det.querySelector(':scope > summary')?.textContent ?? ''} ${det.dataset.keywords ?? ''} ${secHeadText}`
          const body = det.querySelector<HTMLElement>(':scope > .sadv-body')
          const rows = body ? [...body.querySelectorAll<HTMLElement>(':scope > .srow')] : []
          const sumMatches = matchesAll(sumText)
          let anyRowMatches = false
          if (rows.length > 0) {
            for (const row of rows) {
              const hit = sumMatches || matchesAll(`${row.textContent ?? ''} ${row.dataset.keywords ?? ''} ${sumText}`)
              row.classList.toggle('search-hidden', !hit)
              if (hit) anyRowMatches = true
            }
          }
          const cardVisible = sumMatches || anyRowMatches
          det.classList.toggle('search-hidden', !cardVisible)
          if (cardVisible) {
            if (!det.open) {
              det.open = true
              det.dataset.searchOpened = '1'
            }
            secMatches += 1
          }
          continue
        }

        const rows = [...cardEl.querySelectorAll<HTMLElement>(':scope > .srow')]
        const cardHead = `${cardEl.querySelector(':scope > h4, :scope > .sbox-head h4, :scope > .dev-head h4, :scope > .prof-studio-head h4')?.textContent ?? ''} ${cardEl.dataset.keywords ?? ''} ${secHeadText}`
        if (rows.length > 0) {
          let anyRowMatches = false
          for (const row of rows) {
            const hit = matchesAll(`${row.textContent ?? ''} ${row.dataset.keywords ?? ''} ${cardHead}`)
            row.classList.toggle('search-hidden', !hit)
            if (hit) anyRowMatches = true
          }
          cardEl.classList.toggle('search-hidden', !anyRowMatches)
          if (anyRowMatches) secMatches += 1
        } else {
          const hit = matchesAll(`${cardEl.textContent ?? ''} ${cardEl.dataset.keywords ?? ''} ${secHeadText}`)
          if (hit && cardEl instanceof HTMLDetailsElement && !cardEl.open) {
            cardEl.open = true
            cardEl.dataset.searchOpened = '1'
          }
          cardEl.classList.toggle('search-hidden', !hit)
          if (hit) secMatches += 1
        }
      }
    }

    const secVisible = secMatches > 0
    sec.classList.toggle('search-hidden', !secVisible)
    sec.classList.toggle('sec-sep', secVisible && visibleSections > 0)
    if (secVisible) {
      visibleSections += 1
      totalMatches += secMatches
    }
    const navBtn = nav?.querySelector<HTMLButtonElement>(`[role="tab"][data-sec="${secId}"]`)
    if (navBtn) {
      navBtn.classList.remove('on')
      navBtn.setAttribute('aria-selected', 'false')
      navBtn.removeAttribute('aria-current')
      navBtn.classList.toggle('search-dim', !secVisible)
      const pill = navBtn.querySelector<HTMLElement>('.sec-nav-count')
      if (pill) {
        pill.hidden = !secVisible
        pill.textContent = secVisible ? String(secMatches) : ''
      }
    }
  }

  if (countBadge) {
    countBadge.hidden = false
    countBadge.textContent = totalMatches === 1 ? tr('1 résultat', '1 result') : `${totalMatches} ${tr('résultats', 'results')}`
    countBadge.classList.toggle('zero', totalMatches === 0)
  }
  if (emptyEl) emptyEl.hidden = visibleSections > 0
}

let settingsDomSig = ''
let settingsSavedScroll = 0

/** Capture the active settings scroll position BEFORE hiding `#settings` (`display: none` zeroes scrollTop). */
export function saveSettingsScroll(): void {
  const box = $('#settings')
  if (box.hidden || !box.childElementCount || box.clientHeight <= 0) return
  settingsSavedScroll = Math.max(box.scrollTop, box.querySelector<HTMLElement>('.secs')?.scrollTop ?? 0)
}

/** Invalidate cached settings DOM whenever transient edits or one-time secrets are cleared on close. */
export function invalidateSettingsDom(clearNow = false): void {
  settingsDomSig = ''
  if (clearNow) {
    settingsSavedScroll = 0
    $('#settings').replaceChildren()
  }
}

function settingsRenderSignature(): string {
  return JSON.stringify([
    accountState.account.signedIn,
    accountState.account.name ?? '',
    accountState.account.email ?? '',
    accountState.switching,
    home.version,
    home.staff,
    home.dmPrivacy,
    home.devices.map((d) => `${d.id}:${d.current ? 1 : 0}:${d.connectedAt}`).join('|'),
    kept.get('rooftop.name') ?? '',
    lang,
    document.documentElement.dataset.theme ?? '',
    document.documentElement.dataset.palette ?? '',
    win.classList.contains('compact'),
    online(),
    [...home.blocked.keys()].join('|'),
    net.base,
    settingsControlsState.handleEditing,
    settingsControlsState.handleNote,
    settingsControlsState.profileEditingName,
    settingsControlsState.profileNameDraft,
    settingsControlsState.profileNameNote,
    settingsControlsState.deviceEditingId,
    settingsControlsState.deviceEditingDraft,
    settingsControlsState.deviceBusyId,
    settingsControlsState.deviceBusyAll,
    devicesLoading,
    devicesLoaded,
    devicesError,
    settingsControlsState.accountDevices.map((d) => `${d.id}:${d.label}:${d.lastSeenAt}`).join('|'),
    pairCode,
    pairLoading,
    settingsControlsState.pairInfoError,
    settingsControlsState.pairSubmitting,
    settingsControlsState.pairTier,
    settingsControlsState.pairServers,
    settingsControlsState.pairTeam,
    settingsControlsState.pairLabelDraft,
    settingsControlsState.agentCreatedToken,
    settingsControlsState.agentError,
    settingsControlsState.agentCreating,
    settingsControlsState.agentCopiedWhich,
    settingsControlsState.agentTier,
    settingsControlsState.agentServers,
    settingsControlsState.agentManualOpen,
    friendsProfileState.profileMoodDraft !== null,
    friendsProfileState.photoPanel,
    friendsProfileState.photoCrop?.url ?? '',
    settingsControlsState.audioAdvancedOpen,
    settingsControlsState.agentDrawerOpen,
    settingsControlsState.settingsSearchQuery,
    isStreamerMode(),
    rooftop.notifyState(),
    voice.settings,
    keysState.capturing,
    keysState.capturingToggle ?? '',
    kept.get('rooftop.theme') ?? '',
    kept.get('rooftop.fontScale') ?? '',
    kept.get('rooftop.marks') ?? '',
    kept.get('rooftop.sounds') ?? '',
    kept.get('rooftop.dmPrivacy') ?? '',
  ])
}

function settingsScroller(box: HTMLElement): HTMLElement {
  const pages = box.querySelector<HTMLElement>('.secs')
  return pages && /auto|scroll/.test(getComputedStyle(pages).overflowY) ? pages : box
}

/** Update the pairing review card in place at the top of Account without rebuilding `#settings` or shifting scroll. */
export function patchPairCardInSettings(scrollToTop = false): boolean {
  const box = $('#settings')
  if (box.hidden || !box.childElementCount || settingsControlsState.settingsSearchQuery.trim()) return false
  if (activeSettingsTab() !== 'account' || !accountState.account.signedIn) return false
  const panel = box.querySelector<HTMLElement>('#settings-panel-account')
  const grid = panel?.querySelector<HTMLElement>('.sgrid')
  if (!panel || panel.hidden || !grid) return false
  const again = (): void => { if (!patchPairCardInSettings()) paintSettings() }
  const existing = grid.querySelector<HTMLElement>('.ag-pair-card')
  const next = pairReviewCard(again)
  if (next) {
    kw(next, 'agent appairage pairing code autoriser approve cli')
    if (existing) {
      existing.replaceWith(next)
      if (scrollToTop) settingsScroller(box).scrollTop = 0
    } else {
      grid.prepend(next)
      settingsScroller(box).scrollTop = 0
    }
  } else if (existing) {
    existing.remove()
  }
  settingsDomSig = settingsRenderSignature()
  return true
}

/** Refresh the Devices card (and open Agents drawer) in place so async device loads never wipe the pairing card or shift scroll. */
export function patchDevicesInSettings(): boolean {
  const box = $('#settings')
  if (box.hidden || !box.childElementCount || settingsControlsState.settingsSearchQuery.trim()) return false
  if (activeSettingsTab() !== 'account' || !accountState.account.signedIn) return false
  const panel = box.querySelector<HTMLElement>('#settings-panel-account')
  const devEl = panel?.querySelector<HTMLElement>('.dev-card')
  if (!panel || panel.hidden || !devEl) return false
  const r = settingsScroller(box)
  const drawer = panel.querySelector<HTMLDetailsElement>('details[data-subsec="agent"]')
  const drawerTopBefore = drawer && r.scrollTop > 0 ? drawer.getBoundingClientRect().top - r.getBoundingClientRect().top : null
  const again = (): void => paintSettings()
  devEl.replaceWith(kw(devicesCard(again), 'session sessions appareil appareils device connecte telephone mobile desktop'))
  if (drawer?.open) {
    const body = drawer.querySelector<HTMLElement>('.adv-drawer-body')
    if (body) body.replaceChildren(...agentCards(again))
  }
  const targetSub = accountState.pendingSettingsSub
  accountState.pendingSettingsSub = null
  if (targetSub) {
    const subEl = panel.querySelector<HTMLElement>(`[data-subsec="${targetSub}"]`)
    if (subEl) {
      const pad = r.classList.contains('secs') ? (parseFloat(getComputedStyle(r).paddingTop) || 0) : (box.querySelector<HTMLElement>('.top')?.offsetHeight ?? 0)
      const raw = r.scrollTop + (subEl.getBoundingClientRect().top - r.getBoundingClientRect().top) - pad
      r.scrollTop = Math.max(0, Math.min(raw, Math.max(0, r.scrollHeight - r.clientHeight)))
    }
  } else if (drawer && drawerTopBefore !== null) {
    const drawerTopAfter = drawer.getBoundingClientRect().top - r.getBoundingClientRect().top
    const delta = drawerTopAfter - drawerTopBefore
    if (Math.abs(delta) > 1) {
      r.scrollTop = Math.max(0, Math.min(r.scrollTop + delta, Math.max(0, r.scrollHeight - r.clientHeight)))
    }
  }
  settingsDomSig = settingsRenderSignature()
  return true
}

export function paintSettings(opts?: { scrollTo?: SettingsTab; smooth?: boolean; preserveDom?: boolean }): void {
  const box = $('#settings')
  if (box.hidden) {
    if (!accountState.inside && (settingsDomSig || box.childElementCount > 0)) {
      invalidateSettingsDom(true)
    }
    return
  }
  const activeTab = activeSettingsTab()
  const domSig = settingsRenderSignature()
  if (opts?.preserveDom && box.childElementCount > 0 && domSig === settingsDomSig && !accountState.pendingSettingsSub) {
    const targetTab = opts.scrollTo ?? activeTab
    if (opts.scrollTo) accountState.currentSettingsSec = targetTab
    syncSettingsNavUI(targetTab)
    const pages = box.querySelector<HTMLElement>('.secs')
    const scroller = pages && /auto|scroll/.test(getComputedStyle(pages).overflowY) ? pages : box
    if (!settingsControlsState.settingsSearchQuery.trim() && pages) {
      for (const sec of pages.querySelectorAll<HTMLElement>('.sec[data-sec]')) {
        if (sec.dataset.sec === targetTab) mountSettingsPanel(sec)
        sec.hidden = sec.dataset.sec !== targetTab
      }
    }
    if (opts.scrollTo && opts.scrollTo !== activeTab) {
      scroller.scrollTop = 0
    } else if (settingsSavedScroll > 0) {
      scroller.scrollTop = settingsSavedScroll
    }
    settingsSavedScroll = 0
    return
  }
  const liveScroll = Math.max(box.scrollTop, box.querySelector<HTMLElement>('.secs')?.scrollTop ?? 0)
  const scrolled = liveScroll > 0 ? liveScroll : settingsSavedScroll
  settingsSavedScroll = 0
  // Anchor visible subsection before full DOM rebuild so async cards growing above never push it out of view.
  let scrollAnchor: { subsec: string; offsetTop: number } | null = null
  if (!opts?.scrollTo && !accountState.pendingSettingsSub && liveScroll > 0) {
    const prevRoller = settingsScroller(box)
    const prevRect = prevRoller.getBoundingClientRect()
    const prevActive = box.querySelector<HTMLElement>(`.sec[data-sec="${activeTab}"]:not([hidden])`)
    if (prevActive && prevRect.height > 0) {
      for (const el of prevActive.querySelectorAll<HTMLElement>('[data-subsec]')) {
        const topOffset = el.getBoundingClientRect().top - prevRect.top
        if (topOffset >= -el.offsetHeight && topOffset <= prevRect.height) {
          scrollAnchor = { subsec: el.dataset.subsec!, offsetTop: topOffset }
          break
        }
      }
    }
  }
  const again = (): void => paintSettings()
  settingsDomSig = domSig
  box.onscroll = null
  const expanded = new Set(Array.from(
    box.querySelectorAll<HTMLDetailsElement>('details[data-profile-group][open]:not([data-search-opened])'),
    el => el.dataset.profileGroup,
  ))
  box.replaceChildren()
  const top = make('div', 'top')
  const title = make('div', 'stitle')
  title.append(make('h3', '', tr('Profil & réglages', 'Profile & settings')), make('small', '', t.appliesNow))
  // The way back where the app's switch stands, as Linear does it: « ← Back », and Escape does the same.
  const close = make('button', 'b b-quiet b-row back')
  close.id = 'prefsclose'
  close.type = 'button'
  close.title = `${t.back} (Esc)`
  close.innerHTML = icon('arrow-left')
  close.append(make('span', '', t.back))
  top.append(close, title)

  const nav = make('nav', 'secnav')
  nav.setAttribute('role', 'tablist')
  nav.setAttribute('aria-label', t.settings)
  const pages = make('div', 'secs')
  const sections: Array<{
    id: SettingsTab
    name: string
    shortName?: string
    sub: string
    glyph: string
    badgeTone: string
    cards: () => HTMLElement[]
  }> = [
    ...(accountState.account.signedIn ? [{ id: 'profile' as const, name: t.secProfile, sub: t.profileSub, glyph: 'user', badgeTone: 'violet', cards: () => profileCards(again) }] : []),
    { id: 'voice', name: t.secAudioVideo, shortName: tr('Audio', 'Audio'), sub: t.voiceSub, glyph: 'mic', badgeTone: 'emerald', cards: () => voiceCards(again) },
    {
      id: 'notifications',
      name: tr('Notifications & Sons', 'Notifications & Sounds'),
      shortName: tr('Notifs', 'Alerts'),
      sub: tr('Notifications système, alertes de messages, sons et réglages par salon.', 'System notifications, message alerts, sounds, and per-room overrides.'),
      glyph: 'bell',
      badgeTone: 'rose',
      cards: () => notificationsCards(again),
    },
    {
      id: 'prefs',
      name: t.secPrefs,
      sub: t.prefsSub,
      glyph: 'palette',
      badgeTone: 'amber',
      cards: () => prefsCards(again),
    },
    { id: 'account', name: t.secAccount, sub: t.accountSub, glyph: 'lock', badgeTone: 'indigo', cards: () => accountAndAppCards(again) },
  ]
  const roll = (): HTMLElement => (/auto|scroll/.test(getComputedStyle(pages).overflowY) ? pages : box)
  const scrollTargetTop = (r: HTMLElement, el: HTMLElement): number => {
    const pad = r === pages ? (parseFloat(getComputedStyle(pages).paddingTop) || 0) : top.offsetHeight
    const raw = r.scrollTop + (el.getBoundingClientRect().top - r.getBoundingClientRect().top) - pad
    return Math.max(0, Math.min(raw, Math.max(0, r.scrollHeight - r.clientHeight)))
  }
  const scrollToEl = (r: HTMLElement, el: HTMLElement, smooth: boolean): void => {
    const targetTop = scrollTargetTop(r, el)
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
    if (smooth && !reduced && typeof r.scrollTo === 'function' && Math.abs(r.scrollTop - targetTop) > 2) {
      r.scrollTo({ top: targetTop, behavior: 'smooth' })
    } else {
      r.scrollTop = targetTop
    }
  }
  const selectSettingsTab = (id: SettingsTab, focusTab = false): void => {
    if (settingsControlsState.settingsSearchQuery) clearSettingsSearch(false)
    const prevTab = activeSettingsTab()
    const hadTabFocus = !!document.activeElement?.closest('#settings .secnav [role="tab"]')
    const wasCapturing = keysState.capturing && prevTab === 'voice' && id !== 'voice'
    if (wasCapturing) keysState.capturing = false
    if (prevTab === 'voice' && id !== 'voice') keysState.capturingToggle = null
    accountState.currentSettingsSec = id
    accountState.pendingSettingsSub = null
    accountState.pendingAgentAutoScroll = false
    settingsSavedScroll = 0
    const panel = pages.querySelector<HTMLElement>(`#settings-panel-${id}`)
    if (wasCapturing || !panel) {
      paintSettings({ scrollTo: id })
    } else {
      mountSettingsPanel(panel)
      for (const sec of pages.querySelectorAll<HTMLElement>('.sec[data-sec]')) {
        sec.hidden = sec.dataset.sec !== id
      }
      syncSettingsNavUI(id)
      roll().scrollTop = 0
    }
    if (focusTab || hadTabFocus) document.getElementById(`settings-tab-${id}`)?.focus({ preventScroll: true })
    runMeters()
    syncRoute('push')
  }
  nav.addEventListener('keydown', (event) => {
    if (keysState.capturing || event.altKey || event.ctrlKey || event.metaKey) return
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight' && event.key !== 'ArrowUp' && event.key !== 'ArrowDown' && event.key !== 'Home' && event.key !== 'End') return
    const current = (event.target as HTMLElement | null)?.closest<HTMLButtonElement>('[role="tab"]')
    const idx = current ? sections.findIndex((s) => s.id === current.dataset.sec) : sections.findIndex((s) => s.id === activeSettingsTab())
    if (idx < 0 || !sections.length) return
    event.preventDefault()
    let nextIdx = idx
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') nextIdx = (idx + 1) % sections.length
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') nextIdx = (idx - 1 + sections.length) % sections.length
    else if (event.key === 'Home') nextIdx = 0
    else if (event.key === 'End') nextIdx = sections.length - 1
    const nextSec = sections[nextIdx]
    if (nextSec) selectSettingsTab(nextSec.id, true)
  })
  const isCompact = win.classList.contains('compact')
  const shownTab = opts?.scrollTo ?? activeTab
  if (opts?.scrollTo) accountState.currentSettingsSec = shownTab
  for (const sec of sections) {
    const isActive = sec.id === shownTab
    const page = make('section', 'sec')
    page.id = `settings-panel-${sec.id}`
    page.dataset.sec = sec.id
    page.hidden = !isActive
    page.setAttribute('role', 'tabpanel')
    page.setAttribute('aria-labelledby', `settings-tab-${sec.id}`)
    const head = make('div', 'sec-head')
    const headIco = make('i', `sec-head-ico sec-ico-${sec.badgeTone}`)
    headIco.setAttribute('aria-hidden', 'true')
    headIco.innerHTML = icon(sec.glyph)
    const headCopy = make('div', 'sec-head-copy')
    headCopy.append(make('h3', '', sec.name), make('small', '', sec.sub))
    head.append(headIco, headCopy)
    const grid = make('div', 'sgrid')
    if (isCompact && !isActive) pendingCards.set(page, sec.cards)
    else grid.append(...sec.cards())
    for (const group of grid.querySelectorAll<HTMLDetailsElement>('details[data-profile-group]')) {
      group.open = expanded.has(group.dataset.profileGroup)
    }
    page.append(head, grid)
    pages.append(page)
    const go = make('button', isActive ? 'b b-tab on' : 'b b-tab')
    go.type = 'button'
    go.id = `settings-tab-${sec.id}`
    go.dataset.sec = sec.id
    go.setAttribute('role', 'tab')
    go.setAttribute('aria-selected', String(isActive))
    if (isActive) go.setAttribute('aria-current', 'location')
    go.setAttribute('aria-controls', `settings-panel-${sec.id}`)
    go.tabIndex = isActive ? 0 : -1
    const badge = make('i', `sec-ico sec-ico-${sec.badgeTone}`)
    badge.innerHTML = icon(sec.glyph)
    const navCount = make('span', 'sec-nav-count')
    navCount.hidden = true
    if (sec.shortName) go.append(badge, make('span', 'sec-label-full', sec.name), make('span', 'sec-label-short', sec.shortName), navCount)
    else go.append(badge, make('span', '', sec.name), navCount)
    go.title = sec.name
    go.setAttribute('aria-label', sec.name)
    go.addEventListener('click', () => selectSettingsTab(sec.id))
    nav.append(go)
  }
  // Utility footer inside Profile/Settings rail (replaces permanent IDE bottom statusbar)
  const utils = make('div', 'secnav-utils')
  if (accountState.account.signedIn) {
    const copyLink = make('button', 'b secnav-util') as HTMLButtonElement
    copyLink.type = 'button'
    const friendUrl = `${addresses.site}/i/@${encodeURIComponent(kept.get('rooftop.name'))}`
    copyLink.innerHTML = `${icon('link')}<span>${tr("Copier mon lien d'ami", 'Copy my friend link')}</span>`
    copyLink.addEventListener('click', () => {
      void rooftop.copy(friendUrl)
      copyLink.innerHTML = `${icon('check')}<span>${tr("Lien d'ami copié", 'Friend link copied')}</span>`
      setTimeout(() => { if (copyLink.isConnected) copyLink.innerHTML = `${icon('link')}<span>${tr("Copier mon lien d'ami", 'Copy my friend link')}</span>` }, 1600)
    })
    utils.append(copyLink)
  }
  const fbUtil = iconTextButton('b secnav-util', 'message-square', t.feedbackOpen, () => { void feedbackUi.open() })
  fbUtil.hidden = !frontFeedbackAvailable
  const wnUtil = make('button', 'b secnav-util') as HTMLButtonElement
  wnUtil.type = 'button'
  wnUtil.innerHTML = `${icon('sparkles')}<span>${t.whatsNew}</span><span class="ver">${addresses.version}</span>`
  wnUtil.addEventListener('click', () => setNotes(!notesOpen))
  if (home.staff || (isStandaloneServer() && me()?.admin)) {
    const adminBtn = make('button', 'b b-tab secnav-admin') as HTMLButtonElement
    adminBtn.type = 'button'
    adminBtn.id = 'settings-admin-btn'
    const adminBadge = make('i', 'sec-ico sec-ico-violet')
    adminBadge.innerHTML = icon('shield')
    adminBtn.append(adminBadge, make('span', '', tr('Administration', 'Administration')))
    adminBtn.addEventListener('click', () => {
      // Standalone self-hosted servers do not serve the hosted /admin page: their admin
      // controls live in Server settings (Self-hosted VPS tabs). The server's own
      // standalone flag is false on hosted infrastructure and admin extension hosts.
      if (net.info?.standalone) serverSettings.openModal({ tab: 'hosting_auth' })
      else openTeamPage()
    })
    nav.append(adminBtn)
  }
  utils.append(...(frontFeedbackAvailable ? [fbUtil] : []), wnUtil)
  const emptyState = make('div', 'settings-search-empty')
  emptyState.hidden = true
  const emptyIcon = make('i', 'settings-search-empty-ico')
  emptyIcon.setAttribute('aria-hidden', 'true')
  emptyIcon.innerHTML = icon('search')
  const emptyMsg = make('p', '', tr('Aucun réglage trouvé', 'No matching settings'))
  const emptyClear = textButton('b b-soft b-sm', tr('Effacer', 'Clear'), () => clearSettingsSearch(true))
  emptyState.append(emptyIcon, emptyMsg, emptyClear)
  pages.append(emptyState)

  const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)
  const searchHost = make('div', 'settings-search-host')
  const searchWrap = make('div', 'settings-search')
  const searchIcon = make('i', 'settings-search-ico')
  searchIcon.setAttribute('aria-hidden', 'true')
  searchIcon.innerHTML = icon('search')
  const searchInput = make('input', 'settings-search-in') as HTMLInputElement
  searchInput.id = 'settings-search-input'
  searchInput.type = 'search'
  searchInput.autocomplete = 'off'
  searchInput.spellcheck = false
  searchInput.placeholder = isCompact
    ? tr('Rechercher un réglage…', 'Search settings…')
    : tr(
        'Rechercher un réglage… (micro, thème, coffre, raccourci…)',
        'Search settings… (mic, theme, vault, hotkey…)',
      )
  searchInput.setAttribute('aria-label', tr('Rechercher dans les réglages', 'Search settings'))
  searchInput.value = settingsControlsState.settingsSearchQuery
  const searchKbd = make('kbd', 'settings-search-kbd', isMac ? '⌘F' : 'Ctrl F')
  searchKbd.hidden = settingsControlsState.settingsSearchQuery.length > 0
  const searchCount = make('span', 'settings-search-count')
  searchCount.hidden = true
  const searchClear = glyphButton('settings-search-clear', 'x', tr('Effacer', 'Clear'))
  searchClear.hidden = !settingsControlsState.settingsSearchQuery.length
  searchInput.addEventListener('input', () => {
    settingsControlsState.settingsSearchQuery = searchInput.value
    filterSettingsDom(settingsControlsState.settingsSearchQuery)
  })
  searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && settingsControlsState.settingsSearchQuery.length) {
      e.preventDefault()
      e.stopPropagation()
      clearSettingsSearch(true)
    }
  })
  searchClear.addEventListener('click', () => clearSettingsSearch(true))
  searchWrap.append(searchIcon, searchInput, searchKbd, searchCount, searchClear)
  searchHost.append(searchWrap)

  if (isCompact) {
    pages.append(utils)
    box.append(top, searchHost, nav, pages)
  } else {
    nav.append(utils)
    const main = make('div', 'smain')
    main.append(searchHost, pages)
    box.append(top, nav, main)
  }
  if (settingsControlsState.settingsSearchQuery.trim()) filterSettingsDom(settingsControlsState.settingsSearchQuery)
  // Focus inside the original tap. iOS may ignore a timer after the gesture.
  const rename = pages.querySelector<HTMLInputElement>('.sec:not([hidden]) .prof-name-in')
  if (rename) {
    rename.focus({ preventScroll: true })
    rename.select()
  }
  const r = roll()
  const targetSub = accountState.pendingSettingsSub
  accountState.pendingSettingsSub = null
  if (targetSub) {
    const activePage = pages.querySelector<HTMLElement>(`.sec[data-sec="${shownTab}"]`)
    const subEl = activePage?.querySelector<HTMLElement>(`[data-subsec="${targetSub}"]`)
    if (subEl) {
      r.scrollTop = 0
      scrollToEl(r, subEl, Boolean(opts?.smooth))
    } else {
      r.scrollTop = 0
    }
  } else if (opts?.scrollTo) {
    r.scrollTop = 0
  } else if (scrollAnchor) {
    const activePage = pages.querySelector<HTMLElement>(`.sec[data-sec="${shownTab}"]`)
    const anchorEl = activePage?.querySelector<HTMLElement>(`[data-subsec="${scrollAnchor.subsec}"]`)
    if (anchorEl) {
      r.scrollTop = 0
      const raw = (anchorEl.getBoundingClientRect().top - r.getBoundingClientRect().top) - scrollAnchor.offsetTop
      r.scrollTop = Math.max(0, Math.min(raw, Math.max(0, r.scrollHeight - r.clientHeight)))
    } else {
      r.scrollTop = scrolled
    }
  } else {
    r.scrollTop = scrolled
  }
  const syncLiveScroll = (): void => {
    if (!box.hidden && box.clientHeight > 0) {
      settingsSavedScroll = Math.max(box.scrollTop, pages.scrollTop)
    }
  }
  pages.onscroll = syncLiveScroll
  box.onscroll = syncLiveScroll
}

// How the way to the voices is doing: on the settings, and on the plate when it is what spoils the sound.
pageState.linkNow = ''
pageState.weakLink = false
