/** Settings: the shared controls (rows, switches, sliders, meters) and devices. */
import type { AccountDevice } from '../../../../shared/account-client'
import { icon } from '../../icons'
import { t, type Locale } from '../../words'
import { clamp, win } from '../../scene'
import { $, make, rooftop, voice } from '../core'
import { shell } from '../shell'
import {
  accountState, activeSettingsTab, agentTierOf, applySettingsSection, defaultSettingsTab, friendsProfileState, inboxState, keysState, lootPanel,
  measureLink, notesOpen, paint, paintPeople, paintSettings, setNotes, syncRoute, wantRoutePush,
} from '../index'
import { dropPhotoCrop } from './photo-crop'
import { invalidateSettingsDom, patchDevicesInSettings, patchPairCardInSettings, saveSettingsScroll } from './page'

/** What other parts of the app change here: one object, since a module's own variables can't be assigned from outside. */
export const settingsControlsState = {} as {
  agentDrawerOpen: boolean
  prefs: boolean
  profileNameDraft: string
  profileNameNote: string
  profileEditingName: boolean
  micTesting: boolean
  hearing: boolean
  camTesting: boolean
  audioAdvancedOpen: boolean
  deviceEditingDraft: string
  deviceEditingId: string
  deviceBusyId: string
  accountDevices: AccountDevice[]
  deviceBusyAll: boolean
  pairLabelDraft: string
  pairTier: 'read' | 'draft' | 'send'
  pairServers: boolean
  /** Null when the agent did not ask for the team's feedbacks and cards. */
  pairTeam: boolean | null
  pairProveNeeded: boolean
  pairSubmitting: boolean
  pairInfoError: string
  agentCopiedWhich: '' | 'token' | 'prompt' | 'quick'
  agentCreatedToken: string
  agentNameDraft: string
  agentTier: 'read' | 'draft' | 'send'
  agentServers: boolean
  agentCreating: boolean
  agentError: string
  agentManualOpen: boolean
  handleDraft: string
  handleNote: string
  handleEditing: boolean
  settingsSearchQuery: string
}

// ---- the settings: reachable with or without a server, in both sizes. Four sections on one page:
// the big window lists them on the left and marks the one in view, the small one stacks them under four icons.

settingsControlsState.prefs = false
settingsControlsState.settingsSearchQuery = ''
settingsControlsState.micTesting = false
settingsControlsState.hearing = false
let metering: ReturnType<typeof setInterval> | null = null
const percent = (db: number): number => clamp((db + 70) / 70, 0, 1) * 100
/** When the mic last crossed the mark, and last came near it: what the line under the bar says. */
let heardAt = 0, nearAt = 0, shownLevel = -100
function micLine(level: number): string {
  if (voice.listening) return t.noMicFound
  const now = Date.now()
  if (voice.settings.mode === 'ptt') {
    if (level > -60) heardAt = now
    return now - heardAt < 1500 ? t.micWorks : t.meterLine
  }
  const autoSens = voice.settings.autoSensitivity !== false
  if (autoSens) {
    if (voice.transmitting || level > -56) heardAt = now
    return now - heardAt < 1500 ? t.micHeard : t.meterLine
  }
  if (level > voice.settings.gate) heardAt = now
  else if (level > voice.settings.gate - 15) nearAt = now
  return now - heardAt < 1500 ? t.micHeard : now - nearAt < 1500 ? t.micLow : t.meterLine
}
/** The mic meter runs only while an explicit test is active or inside a live call, never auto-opening the mic on Settings open. */
export function runMeters(): void {
  if (!settingsControlsState.prefs) {
    if (metering) { clearInterval(metering); metering = null; shownLevel = -100 }
    if (settingsControlsState.micTesting) { settingsControlsState.micTesting = false; void voice.checkMic(false) }
    if (settingsControlsState.hearing) { settingsControlsState.hearing = false; voice.hearSelf(false) }
    if (settingsControlsState.camTesting) { settingsControlsState.camTesting = false; void voice.previewCamera(false) }
    return
  }
  const inLiveCall = Boolean(voice.channel || voice.call)
  const wantMeter = settingsControlsState.micTesting || inLiveCall
  if (!wantMeter) {
    if (metering) { clearInterval(metering); metering = null; shownLevel = -100 }
    void voice.checkMic(false)
    if (settingsControlsState.hearing) { settingsControlsState.hearing = false; voice.hearSelf(false) }
    const bar = document.querySelector<HTMLElement>('#settings .meter')
    const fill = bar?.firstElementChild as HTMLElement | undefined
    if (fill) { fill.style.width = '0%'; fill.classList.remove('open') }
    const line = document.getElementById('micline')
    if (line) { line.textContent = voice.listening ? t.noMicFound : t.micTestIdle; line.classList.remove('good') }
    return
  }
  if (settingsControlsState.micTesting) void voice.checkMic(true)
  metering ??= setInterval(() => {
    const level = voice.micLevel()
    const bar = document.querySelector<HTMLElement>('#settings .meter')
    if (!bar) return
    // It jumps up with the voice and falls back slowly, about 40 dB a second, so a word stays readable.
    shownLevel = Math.max(level, shownLevel - 2.5)
    const fill = bar.firstElementChild as HTMLElement
    fill.style.width = `${percent(shownLevel)}%`
    // Above the mark the bar takes the colour of someone talking: what the others get.
    const autoSens = voice.settings.autoSensitivity !== false
    fill.classList.toggle('open', voice.settings.mode === 'ptt' ? level > -60 : autoSens ? (voice.transmitting || level > -56) : level > voice.settings.gate)
    const line = document.getElementById('micline')
    if (!line) return
    const says = micLine(level)
    if (line.textContent !== says) { line.textContent = says; line.classList.toggle('good', says === t.micHeard || says === t.micWorks) }
  }, 60)
}

/** A line of the settings: what it is, a word on it, and what changes it on the right. */
export function setRow(label: string, about: string, ...controls: HTMLElement[]): HTMLElement {
  const row = make('div', 'srow')
  const what = make('span', 'what')
  what.append(make('b', '', label))
  if (about) what.append(make('small', '', about))
  row.append(what, ...controls)
  return row
}
/** On or off: the whole line is the switch, and it flips where it is, nothing redrawn. */
export function switchRow(label: string, about: string, on: boolean, flip: (on: boolean) => void): HTMLButtonElement {
  const row = make('button', 'srow switch b b-row')
  row.type = 'button'
  row.setAttribute('role', 'switch')
  row.setAttribute('aria-checked', String(on))
  const what = make('span', 'what')
  what.append(make('b', '', label))
  if (about) what.append(make('small', '', about))
  row.append(what, make('i', 'knob'))
  row.addEventListener('click', () => {
    const next = row.getAttribute('aria-checked') !== 'true'
    row.setAttribute('aria-checked', String(next))
    flip(next)
  })
  return row
}
/** One of a few, joined: the chosen one lit. */
export function segmented(options: { label: string; on: boolean; pick: () => void; lang?: Locale }[]): HTMLElement {
  const group = make('div', 'seg')
  group.setAttribute('role', 'radiogroup')
  for (const option of options) {
    const button = make('button', option.on ? 'on b b-tab b-sm' : 'b b-tab b-sm', option.label)
    button.type = 'button'
    button.setAttribute('role', 'radio')
    button.setAttribute('aria-checked', String(option.on))
    if (option.lang) { button.dataset.lang = option.lang; button.lang = option.lang }
    button.addEventListener('click', option.pick)
    group.append(button)
  }
  return group
}
/** A slider whose track fills up to its thumb, the value said beside it. */
export function slider(id: string, min: number, max: number, value: number, say: (value: number) => string, set: (value: number) => void): HTMLElement {
  const box = make('div', 'slide')
  const range = make('input')
  range.type = 'range'; range.min = String(min); range.max = String(max); range.value = String(value); range.id = id
  const shown = make('output', '', say(value))
  const fill = (): void => range.style.setProperty('--fill', `${((Number(range.value) - min) / (max - min)) * 100}%`)
  fill()
  range.addEventListener('input', () => { fill(); shown.textContent = say(Number(range.value)); set(Number(range.value)) })
  box.append(range, shown)
  return box
}
export function kw<T extends HTMLElement>(el: T, keywords: string): T {
  el.dataset.keywords = keywords
  return el
}

export function card(title: string | { icon: string; title: string }, ...rows: (HTMLElement | null | false)[]): HTMLElement {
  const box = make('div', 'sbox')
  const heading = typeof title === 'string' ? title : title.title
  const glyph = typeof title === 'string' ? '' : title.icon
  if (heading) {
    const head = make('div', 'sbox-head')
    if (glyph) {
      const ico = make('i', 'sbox-ico')
      ico.innerHTML = icon(glyph)
      head.append(ico)
    }
    head.append(make('h4', '', heading))
    box.append(head)
  }
  box.append(...rows.filter((row): row is HTMLElement => !!row))
  return box
}

export function deviceSelect(kind: 'input' | 'output' | 'camera'): HTMLSelectElement {
  const el = make('select')
  el.append(new Option(t.systemDefault, ''))
  el.value = ''
  void voice.list().then((all) => {
    el.append(...all[kind].map((device) => new Option(device.label || device.deviceId.slice(0, 8), device.deviceId)))
    el.value = voice.devices[kind]
  }).catch(() => undefined)
  el.addEventListener('change', () => void voice.choose(kind, el.value))
  return el
}

settingsControlsState.camTesting = false
settingsControlsState.profileEditingName = false
settingsControlsState.profileNameDraft = ''
settingsControlsState.profileNameNote = ''
settingsControlsState.handleEditing = false
settingsControlsState.handleDraft = ''
settingsControlsState.handleNote = ''
settingsControlsState.audioAdvancedOpen = false
export let devicesLoading = false
export let devicesLoaded = false
let devicesInFlight = 0
export let devicesError = ''
settingsControlsState.accountDevices = []
settingsControlsState.deviceEditingId = ''
settingsControlsState.deviceEditingDraft = ''
settingsControlsState.deviceBusyId = ''
settingsControlsState.deviceBusyAll = false
settingsControlsState.agentNameDraft = ''
settingsControlsState.agentTier = 'send'
settingsControlsState.agentServers = false
settingsControlsState.agentCreating = false
settingsControlsState.agentError = ''
settingsControlsState.agentCreatedToken = ''
settingsControlsState.agentCopiedWhich = ''
settingsControlsState.agentManualOpen = false
settingsControlsState.agentDrawerOpen = false
export let pairCode = ''
export let pairLoading = false
settingsControlsState.pairInfoError = ''
settingsControlsState.pairLabelDraft = ''
settingsControlsState.pairTier = 'send'
settingsControlsState.pairServers = false
settingsControlsState.pairTeam = null
settingsControlsState.pairProveNeeded = false
settingsControlsState.pairSubmitting = false

export function clearPairReview(): void {
  pairCode = ''
  pairLoading = false
  settingsControlsState.pairInfoError = ''
  settingsControlsState.pairLabelDraft = ''
  settingsControlsState.pairServers = false
  settingsControlsState.pairTeam = null
  settingsControlsState.pairProveNeeded = false
  settingsControlsState.pairSubmitting = false
  if (rooftop.platform === 'web' && location.search.includes('pair=')) {
    try { history.replaceState({ rooftop: true, path: location.pathname }, '', location.pathname) } catch { /* ignore */ }
  }
}

export async function startPairReview(rawCode: string): Promise<void> {
  const code = rawCode.trim().toUpperCase()
  if (!code) return
  pairCode = code
  pairLoading = true
  settingsControlsState.pairInfoError = ''
  settingsControlsState.pairProveNeeded = false
  settingsControlsState.pairSubmitting = false
  accountState.pendingAgentAutoScroll = false
  accountState.pendingSettingsSub = null
  if (settingsControlsState.prefs) {
    if (!patchPairCardInSettings(true)) paintSettings({ scrollTo: 'account' })
  }
  const res = await rooftop.account.pairInfo(code)
  if (pairCode !== code) return
  pairLoading = false
  if (res.code) {
    pairCode = res.code
    settingsControlsState.pairLabelDraft = res.label ?? ''
    settingsControlsState.pairTier = agentTierOf(res.scopes)
    settingsControlsState.pairServers = Boolean(res.scopes?.includes('servers'))
    settingsControlsState.pairTeam = res.scopes?.includes('team') ? true : null
    settingsControlsState.pairInfoError = ''
  } else {
    settingsControlsState.pairInfoError = res.error === 'busy'
      ? t.tooMany
      : res.error === 'down'
        ? t.accountDown
        : t.agentPairExpired
  }
  if (settingsControlsState.prefs) {
    if (!patchPairCardInSettings(true)) paintSettings({ scrollTo: 'account' })
  }
}
export async function refreshDevices(silent = false): Promise<void> {
  if (!accountState.account.signedIn) return
  devicesInFlight += 1
  const needsDevices = (): boolean => inboxState.tab === 'settings'
    && !document.activeElement?.closest('#settings input, #settings textarea')
    && (!win.classList.contains('compact') || activeSettingsTab() === 'account' || !!settingsControlsState.settingsSearchQuery.trim())
  if (!silent) {
    devicesLoading = true
    if (needsDevices() && !patchDevicesInSettings()) paintSettings()
  }
  try {
    const res = await rooftop.account.devices()
    devicesLoading = false
    devicesLoaded = true
    if (res.devices) {
      settingsControlsState.accountDevices = res.devices
      devicesError = ''
    } else {
      devicesError = res.error ?? 'down'
    }
  } finally {
    devicesInFlight = Math.max(0, devicesInFlight - 1)
  }
  if (needsDevices()) {
    if (!pairCode && accountState.pendingAgentAutoScroll && settingsControlsState.agentDrawerOpen) {
      accountState.pendingSettingsSub = 'agent'
      if (devicesInFlight === 0 && !pairLoading) accountState.pendingAgentAutoScroll = false
    }
    if (!patchDevicesInSettings()) paintSettings()
  }
}

/** Whether Home was open when the settings opened. */
let fromHome = false
/** « Retour » and Escape: the settings close on what they covered, Home included. */
export function leavePrefs(): void {
  const toHome = fromHome
  setPrefs(false)
  if (toHome) shell.openHome(false)
}

export function setPrefs(on: boolean): void {
  if (on && !settingsControlsState.prefs) fromHome = shell.isHomeOpen()
  wantRoutePush()
  settingsControlsState.prefs = on
  const was = inboxState.tab
  // The settings are a tab: closed, the window goes back to the one it was on.
  if (on && inboxState.tab !== 'settings') { inboxState.settingsFrom = inboxState.tab; inboxState.tab = 'settings' } else if (!on && inboxState.tab === 'settings') inboxState.tab = inboxState.settingsFrom
  keysState.capturing = false
  if (!on) {
    saveSettingsScroll()
    const hadTransientSecret = Boolean(settingsControlsState.agentCreatedToken)
    const hadTransientEdit = Boolean(
      friendsProfileState.profileMoodDraft !== null
      || friendsProfileState.photoPanel
      || settingsControlsState.settingsSearchQuery
      || settingsControlsState.profileEditingName
      || settingsControlsState.handleEditing
      || settingsControlsState.deviceEditingId
      || settingsControlsState.agentError
      || settingsControlsState.agentDrawerOpen,
    )
    friendsProfileState.profileMoodDraft = null; friendsProfileState.photoPanel = false; dropPhotoCrop(); settingsControlsState.settingsSearchQuery = ''; settingsControlsState.profileEditingName = false; settingsControlsState.profileNameDraft = ''; settingsControlsState.profileNameNote = ''; settingsControlsState.handleEditing = false; settingsControlsState.handleDraft = ''; settingsControlsState.handleNote = ''; settingsControlsState.deviceEditingId = ''; settingsControlsState.deviceEditingDraft = ''; settingsControlsState.agentCreatedToken = ''; settingsControlsState.agentError = ''; settingsControlsState.agentCopiedWhich = ''; settingsControlsState.agentDrawerOpen = false; accountState.pendingSettingsSec = null; accountState.pendingSettingsSub = null; accountState.pendingAgentAutoScroll = false
    if (hadTransientSecret) invalidateSettingsDom(true)
    else if (hadTransientEdit) invalidateSettingsDom(false)
  }
  const hadExplicitTarget = on && Boolean(accountState.pendingSettingsSec || accountState.pendingSettingsSub)
  if (on) {
    accountState.pendingNotifyKey = null
    accountState.pendingNotifyAt = 0
    lootPanel.close()
    if (accountState.pendingSettingsSec) {
      applySettingsSection(accountState.pendingSettingsSec)
      accountState.pendingSettingsSec = null
    } else if (!win.classList.contains('compact') || !$('#settings').childElementCount) {
      accountState.currentSettingsSec = defaultSettingsTab()
      accountState.pendingSettingsSub = null
      accountState.pendingAgentAutoScroll = false
    }
  }
  if (on && accountState.account.signedIn) void refreshDevices(devicesLoaded)
  if (on && notesOpen) setNotes(false)
  if (!win.classList.contains('compact') || !on) paintPeople()
  accountState.switching = false
  $('#settings').hidden = !on
  // Back from desktop settings overlay, fade the app gently back in; on mobile bottom tabs stay instant and crisp.
  if (!on && was === 'settings' && !win.classList.contains('compact')) { win.classList.remove('back-in'); void win.offsetWidth; win.classList.add('back-in'); setTimeout(() => win.classList.remove('back-in'), 220) }
  win.classList.toggle('prefs', notesOpen)
  if (!on && settingsControlsState.hearing) { settingsControlsState.hearing = false; voice.hearSelf(false) }
  if (!on && settingsControlsState.camTesting) { settingsControlsState.camTesting = false; void voice.previewCamera(false) }
  if (inboxState.tab !== was) paint()
  else syncRoute('replace')
  const compactMode = win.classList.contains('compact')
  paintSettings(
    on
      ? {
          scrollTo: !compactMode || hadExplicitTarget ? activeSettingsTab() : undefined,
          preserveDom: compactMode && !hadExplicitTarget,
        }
      : undefined,
  )
  runMeters()
  if (on) measureLink()
}
