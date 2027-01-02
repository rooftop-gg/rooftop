/** Settings: the devices signed in. */
import { play as sound } from '../../runtime/sounds'
import type { DeviceKind } from '../../../../shared/home'
import type { AgentScope } from '../../../../shared/account'
import { icon } from '../../icons'
import { glyphButton } from '../../buttons'
import { t, locale } from '../../words'
import { make, rooftop } from '../core'
import '../shell'
import {
  accountState, devicesError, devicesLoaded, devicesLoading, home, type MergedDevice, myDeviceHint,
  refreshDevices, settingsControlsState, showNoticeToast, sureAct, warn,
} from '../index'

export function deviceTitle(dev: MergedDevice): string {
  if (dev.label) return dev.label
  if (dev.kind === 'agent') return t.devicesAgent
  if (dev.kind === 'web') {
    const base = dev.browser || t.devicesWeb
    return dev.os ? `${base} · ${dev.os}` : base
  }
  if (dev.kind === 'ios') return t.devicesIos
  if (dev.kind === 'android') return t.devicesAndroid
  return dev.os ? `${t.devicesDesktop} · ${dev.os}` : t.devicesDesktop
}

function deviceGlyph(kind: DeviceKind): string {
  if (kind === 'agent') return 'bot'
  if (kind === 'ios' || kind === 'android') return 'smartphone'
  if (kind === 'web') return 'globe'
  return 'monitor'
}

function scopeLabel(scope: AgentScope): string {
  if (scope === 'servers') return t.agentPermServers
  if (scope === 'team') return t.agentPermTeam
  if (scope === 'send') return t.agentPermSend
  if (scope === 'draft') return t.agentPermDraft
  return t.agentPermRead
}

export function deviceAgo(ts: number): string {
  const diff = Math.max(0, Date.now() - ts)
  if (diff < 60_000) return t.devicesActiveNow
  if (diff < 3_600_000) return t.devicesActiveMin(Math.floor(diff / 60_000))
  if (diff < 86_400_000) return t.devicesActiveHour(Math.floor(diff / 3_600_000))
  if (diff < 30 * 86_400_000) return t.devicesActiveDay(Math.floor(diff / 86_400_000))
  return new Date(ts).toLocaleDateString(locale === 'fr' ? 'fr-FR' : locale === 'en' ? 'en-US' : locale, { day: 'numeric', month: 'short' })
}

export function mergedDevices(): MergedDevice[] {
  const liveById = new Map(home.devices.map((d) => [d.id, d]))
  const seenIds = new Set<string>()
  const list: MergedDevice[] = []
  for (const saved of settingsControlsState.accountDevices) {
    seenIds.add(saved.id)
    const live = liveById.get(saved.id)
    const current = saved.current || (!!home.deviceId && saved.id === home.deviceId)
    list.push({
      id: saved.id,
      label: saved.label,
      kind: live?.kind ?? saved.kind,
      os: live?.os || saved.os,
      browser: live?.browser || saved.browser,
      version: live?.version || saved.version,
      location: saved.location,
      scopes: saved.scopes,
      lastSeenAt: saved.lastSeenAt,
      current,
      online: !!live || (current && home.connected),
      persisted: true,
      where: live?.where,
    })
  }
  for (const live of home.devices) {
    if (seenIds.has(live.id)) continue
    seenIds.add(live.id)
    list.push({
      id: live.id,
      label: '',
      kind: live.kind,
      os: live.os,
      browser: live.browser,
      version: live.version,
      lastSeenAt: live.connectedAt,
      current: !!live.current,
      online: true,
      persisted: false,
      where: live.where,
    })
  }
  if (!list.length && accountState.account.signedIn) {
    const hint = myDeviceHint()
    list.push({
      id: home.deviceId || accountState.account.sessionId || 'current',
      label: '',
      kind: hint.kind ?? 'desktop',
      os: hint.os ?? '',
      browser: hint.browser,
      version: hint.version,
      lastSeenAt: Date.now(),
      current: true,
      online: home.connected,
      persisted: false,
    })
  }
  return list.sort((a, b) => Number(b.current) - Number(a.current) || Number(b.online) - Number(a.online) || b.lastSeenAt - a.lastSeenAt)
}

/** The line that renames a device or an agent, in place of its title. */
export function deviceRenameForm(dev: MergedDevice, placeholder: string, again: () => void): HTMLElement {
  const form = make('form', 'dev-rename-form')
  const input = make('input', 'dev-rename-in') as HTMLInputElement
  input.value = settingsControlsState.deviceEditingDraft
  input.placeholder = placeholder
  input.maxLength = 32
  input.spellcheck = false
  input.autocomplete = 'off'
  input.addEventListener('input', () => { settingsControlsState.deviceEditingDraft = input.value })
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') { event.preventDefault(); settingsControlsState.deviceEditingId = ''; settingsControlsState.deviceEditingDraft = ''; again() }
  })
  const saveBtn = make('button', 'b b-main b-sm', t.profileSave)
  saveBtn.type = 'submit'
  const cancelBtn = glyphButton('b b-quiet b-icon b-sm', 'x', t.cancel, () => { settingsControlsState.deviceEditingId = ''; settingsControlsState.deviceEditingDraft = ''; again() })
  form.addEventListener('submit', async (event) => {
    event.preventDefault()
    saveBtn.disabled = true
    const nextLabel = input.value.trim().slice(0, 32)
    const res = await rooftop.account.renameDevice(dev.id, nextLabel)
    if (!res.error) {
      const hit = settingsControlsState.accountDevices.find((one) => one.id === dev.id)
      if (hit) hit.label = res.label ?? nextLabel
      sound('tick')
    }
    settingsControlsState.deviceEditingId = ''
    settingsControlsState.deviceEditingDraft = ''
    again()
  })
  form.append(input, saveBtn, cancelBtn)
  setTimeout(() => { input.focus(); input.select() }, 0)
  return form
}
export function deviceRenameButton(dev: MergedDevice, again: () => void): HTMLButtonElement {
  return glyphButton('b b-quiet b-icon b-sm', 'pencil', t.devicesRename, () => {
    settingsControlsState.deviceEditingId = dev.id
    settingsControlsState.deviceEditingDraft = dev.label || deviceTitle(dev)
    again()
  })
}
/** Asks the list again, turning while it comes. */
export function devicesRefreshButton(): HTMLButtonElement {
  const refreshBtn = glyphButton('b b-quiet b-icon b-sm', 'refresh-cw', t.devicesRefresh, () => { void refreshDevices(false) })
  refreshBtn.disabled = devicesLoading
  refreshBtn.classList.toggle('spinning', devicesLoading)
  return refreshBtn
}

export function devicesCard(again: () => void): HTMLElement {
  const list = mergedDevices().filter((d) => d.kind !== 'agent')
  const onlineCount = list.filter((d) => d.online).length
  const otherDevices = list.filter((d) => !d.current)
  const box = make('div', 'sbox dev-card')

  const head = make('div', 'dev-head sbox-head-row')
  const headLeft = make('div', 'dev-head-left')
  const devIco = make('i', 'sbox-ico')
  devIco.innerHTML = icon('smartphone')
  headLeft.append(devIco, make('h4', '', t.devicesTitle))
  const summary = onlineCount > 1
    ? `${t.devicesCount(list.length)} · ${t.devicesOnlineCount(onlineCount)}`
    : t.devicesCount(list.length)
  headLeft.append(make('span', 'dev-count', summary))
  const acts = make('div', 'dev-acts')
  if (otherDevices.length > 0) {
    const allBtn = warn(sureAct(t.devicesRevokeAll, async () => {
      if (settingsControlsState.deviceBusyAll) return
      settingsControlsState.deviceBusyAll = true
      again()
      if (devicesError !== 'unsupported') await rooftop.account.revokeOtherDevices()
      home.kickOtherDevices()
      settingsControlsState.accountDevices = settingsControlsState.accountDevices.filter((one) => one.current || (!!home.deviceId && one.id === home.deviceId))
      settingsControlsState.deviceBusyAll = false
      sound('tick')
      showNoticeToast(t.devicesRevokedAllDone)
      again()
    }, 'devices'))
    allBtn.classList.add('b-sm', 'dev-others')
    if (settingsControlsState.deviceBusyAll) allBtn.disabled = true
    acts.append(allBtn)
  }
  acts.append(devicesRefreshButton())
  head.append(headLeft, acts)
  box.append(head)

  if (devicesLoading && !devicesLoaded && list.length <= 1) {
    box.append(make('p', 'dev-empty', t.devicesLoading))
  }

  const rowsWrap = make('div', 'dev-list')
  for (const dev of list) {
    const row = make('div', `dev-row${dev.current ? ' is-current' : ''}${dev.online ? ' is-online' : ''}`)
    const ico = make('span', 'dev-ico')
    ico.innerHTML = icon(deviceGlyph(dev.kind))
    if (dev.online) ico.append(make('i', 'dev-live-dot'))

    const body = make('div', 'dev-body')
    if (settingsControlsState.deviceEditingId === dev.id) {
      body.append(deviceRenameForm(dev, t.devicesNamePlaceholder, again))
    } else {
      const titleLine = make('div', 'dev-title')
      titleLine.append(make('b', '', deviceTitle(dev)))
      if (dev.current) titleLine.append(make('span', 'dev-badge', t.devicesThis))
      body.append(titleLine)
    }

    const meta = make('div', 'dev-meta')
    const statusText = dev.where?.room ? t.devicesInVoice(dev.where.room) : dev.online ? t.devicesOnlineNow : deviceAgo(dev.lastSeenAt)
    meta.append(make('span', dev.online ? 'dev-state live' : 'dev-state', statusText))
    const extras: string[] = []
    if (dev.kind === 'agent' && dev.scopes?.length) extras.push(dev.scopes.map(scopeLabel).join(' · '))
    if (dev.version) extras.push(`v${dev.version}`)
    if (dev.location) extras.push(dev.location)
    if (extras.length) meta.append(make('span', 'dev-extra', `· ${extras.join(' · ')}`))
    body.append(meta)

    const acts = make('div', 'dev-acts')
    if (dev.persisted && settingsControlsState.deviceEditingId !== dev.id) {
      acts.append(deviceRenameButton(dev, again))
    }
    if (!dev.current) {
      const kickBtn = sureAct(t.devicesRevoke, async () => {
        if (settingsControlsState.deviceBusyId) return
        settingsControlsState.deviceBusyId = dev.id
        again()
        if (dev.persisted) await rooftop.account.revokeDevice(dev.id)
        home.kickDevice(dev.id)
        settingsControlsState.accountDevices = settingsControlsState.accountDevices.filter((one) => one.id !== dev.id)
        settingsControlsState.deviceBusyId = ''
        sound('tick')
        showNoticeToast(t.devicesRevokedDone)
        again()
      }, `device ${dev.id}`)
      kickBtn.classList.add('b-sm')
      if (settingsControlsState.deviceBusyId === dev.id) kickBtn.disabled = true
      acts.append(kickBtn)
    }

    row.append(ico, body, acts)
    rowsWrap.append(row)
  }
  box.append(rowsWrap)

  if (!otherDevices.length && devicesLoaded && !devicesLoading) {
    box.append(make('p', 'dev-empty', t.devicesNone))
  }

  return box
}
