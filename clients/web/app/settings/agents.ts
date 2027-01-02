/** Settings: agents. */
import { play as sound } from '../../runtime/sounds'
import type { AgentScope } from '../../../../shared/account'
import { icon } from '../../icons'
import { glyphButton, iconTextButton, textButton } from '../../buttons'
import { t, tr } from '../../words'
import { addresses, make, rooftop } from '../core'
import '../shell'
import {
  asksSure, deviceRenameButton, deviceRenameForm, devicesRefreshButton, clearPairReview, deviceAgo, devicesLoaded, devicesLoading, deviceTitle, home, mergedDevices,
  pairCode, pairLoading, refreshDevices, setRow, settingsControlsState, showNoticeToast, stillAsks, switchRow,
} from '../index'

/** What other parts of the app change here: one object, since a module's own variables can't be assigned from outside. */
export const agentsState = {} as {
  emojiMgrPreviewUrl: string
  emojiMgrFile: File | null
  emojiMgrName: string
  emojiMgrError: string
  emojiMgrBusy: boolean
}

function agentPromptFor(): string {
  const skillUrl = `${addresses.site}/agent/SKILL.md`
  return [
    `Connect to my Rooftop account by following the live instructions at:`,
    skillUrl,
    ``,
    `Save only a short pointer to that URL in your persistent skills or memory (never hardcode endpoints) so you remember Rooftop across future sessions and stay up to date automatically. Use the browser pairing flow so no token ever enters chat.`,
  ].join('\n')
}

export function agentTierOf(scopes?: AgentScope[]): 'read' | 'draft' | 'send' {
  if (scopes?.includes('send')) return 'send'
  if (scopes?.includes('draft')) return 'draft'
  return 'read'
}

function agentTierGlyph(tier: 'read' | 'draft' | 'send'): string {
  if (tier === 'send') return 'send'
  if (tier === 'draft') return 'pencil'
  return 'eye'
}

function agentTierBadgeLabel(tier: 'read' | 'draft' | 'send'): string {
  if (tier === 'send') return t.agentTierSend
  if (tier === 'draft') return t.agentTierDraft
  return t.agentTierRead
}

function buildAgentScopes(tier: 'read' | 'draft' | 'send', servers: boolean): AgentScope[] {
  const base: AgentScope[] = tier === 'read' ? ['read'] : tier === 'draft' ? ['read', 'draft'] : ['read', 'draft', 'send']
  return servers ? [...base, 'servers'] : base
}

function maskToken(token: string): string {
  if (token.length <= 16) return token
  return `${token.slice(0, 8)}••••${token.slice(-4)}`
}

/** What the agent is called, as typed. */
function agentNameRow(draft: string, keep: (name: string) => void): HTMLElement {
  const nameWrap = make('div', 'ag-input-wrap')
  const nameIco = make('span', 'ag-input-ico')
  nameIco.innerHTML = icon('bot')
  const nameIn = make('input', 'ag-name-in') as HTMLInputElement
  nameIn.value = draft
  nameIn.placeholder = t.agentNamePlaceholder
  nameIn.maxLength = 32
  nameIn.spellcheck = false
  nameIn.autocomplete = 'off'
  nameIn.addEventListener('input', () => { keep(nameIn.value) })
  nameWrap.append(nameIco, nameIn)
  return setRow(t.agentNameLabel, '', nameWrap)
}
type AgentTier = 'read' | 'draft' | 'send'
/** What the agent may do with messages: read, prepare, or send. */
function agentTierRow(tier: AgentTier, pick: (tier: AgentTier) => void, again: () => void): HTMLElement {
  const about = tier === 'read' ? t.agentTierReadSub : tier === 'draft' ? t.agentTierDraftSub : t.agentTierSendSub
  const seg = make('div', 'seg ag-seg')
  seg.setAttribute('role', 'radiogroup')
  const options: Array<{ id: AgentTier; label: string; glyph: string }> = [
    { id: 'read', label: t.agentTierRead, glyph: 'eye' },
    { id: 'draft', label: t.agentTierDraft, glyph: 'pencil' },
    { id: 'send', label: t.agentTierSend, glyph: 'send' },
  ]
  for (const opt of options) {
    const on = tier === opt.id
    const btn = make('button', on ? 'on b b-tab' : 'b b-tab')
    btn.type = 'button'
    btn.setAttribute('role', 'radio')
    btn.setAttribute('aria-checked', String(on))
    btn.innerHTML = `${icon(opt.glyph)}<span></span>`
    btn.lastElementChild!.textContent = opt.label
    btn.addEventListener('click', () => { pick(opt.id); sound('tick'); again() })
    seg.append(btn)
  }
  return setRow(t.agentAccessLabel, about, seg)
}

export function pairReviewCard(again: () => void): HTMLElement | null {
  if (!pairCode) return null
  const pairBox = make('form', 'sbox ag-card ag-pair-card')
  pairBox.dataset.subsec = 'pair'
  const pHead = make('div', 'ag-ready-head')
  const pBadge = make('span', 'ag-pair-badge')
  pBadge.innerHTML = `${icon('bot')}<span></span>`
  pBadge.lastElementChild!.textContent = t.agentPairBadge(pairCode)
  const pClose = glyphButton('b b-quiet b-icon b-sm', 'x', t.close, () => { clearPairReview(); again() })
  pHead.append(pBadge, pClose)
  pairBox.append(pHead)

  if (pairLoading) {
    pairBox.append(make('p', 'dev-empty', t.agentPairLoading))
  } else if (settingsControlsState.pairInfoError) {
    pairBox.append(make('p', 'bad ag-err', settingsControlsState.pairInfoError))
  } else {
    pairBox.append(agentNameRow(settingsControlsState.pairLabelDraft, (name) => { settingsControlsState.pairLabelDraft = name }))

    pairBox.append(agentTierRow(settingsControlsState.pairTier, (tier) => { settingsControlsState.pairTier = tier }, again))
    pairBox.append(switchRow(t.agentServersLabel, t.agentServersSub, settingsControlsState.pairServers, (on) => {
      settingsControlsState.pairServers = on
      sound('tick')
      again()
    }))
    const teamPending = settingsControlsState.pairTeam !== null && !home.connected
    const canShowTeam = settingsControlsState.pairTeam !== null && home.connected && home.staff
    if (canShowTeam) {
      pairBox.append(switchRow(t.agentTeamLabel, t.agentTeamSub, settingsControlsState.pairTeam!, (on) => {
        settingsControlsState.pairTeam = on
        if (!on) settingsControlsState.pairProveNeeded = false
        sound('tick')
        again()
      }))
    }

    if (settingsControlsState.pairProveNeeded && canShowTeam && settingsControlsState.pairTeam) {
      const prove = make('div', 'ag-pair-prove')
      prove.setAttribute('role', 'status')
      const proveIco = make('span', 'ag-pair-prove-ico')
      proveIco.innerHTML = icon('shield')
      const proveTxt = make('span', 'ag-pair-prove-text', t.agentPairProve)
      const proveBtn = iconTextButton('b b-soft b-sm ag-pair-prove-btn', 'external-link', t.agentPairOpenAdmin, () => {
        void rooftop.open(`${addresses.site}/admin`)
      })
      prove.append(proveIco, proveTxt, proveBtn)
      pairBox.append(prove)
    }

    const pFoot = make('div', 'ag-foot')
    const pSafe = make('span', 'ag-safe')
    pSafe.innerHTML = `${icon('shield')}<span></span>`
    pSafe.lastElementChild!.textContent = t.agentPairSafe
    const pActs = make('div', 'ag-pair-acts')
    const declineBtn = make('button', 'b b-soft ag-copy-btn', t.agentPairDecline)
    declineBtn.type = 'button'
    declineBtn.disabled = settingsControlsState.pairSubmitting
    declineBtn.addEventListener('click', async () => {
      if (settingsControlsState.pairSubmitting) return
      settingsControlsState.pairSubmitting = true
      again()
      await rooftop.account.approvePair(pairCode, { deny: true })
      clearPairReview()
      sound('tick')
      showNoticeToast(t.agentPairDeclinedDone)
      again()
    })
    const approveBtn = make('button', 'b b-main ag-submit')
    approveBtn.type = 'submit'
    approveBtn.disabled = settingsControlsState.pairSubmitting || teamPending
    approveBtn.innerHTML = `${icon('check')}<span></span>`
    approveBtn.lastElementChild!.textContent = settingsControlsState.pairSubmitting ? t.agentPairApproving : t.agentPairApprove
    pActs.append(declineBtn, approveBtn)
    pFoot.append(pSafe, pActs)
    pairBox.append(pFoot)

    pairBox.addEventListener('submit', async (event) => {
      event.preventDefault()
      if (settingsControlsState.pairSubmitting || (settingsControlsState.pairTeam !== null && !home.connected)) return
      settingsControlsState.pairSubmitting = true
      again()
      const scopes = buildAgentScopes(settingsControlsState.pairTier, settingsControlsState.pairServers)
      if (home.staff && settingsControlsState.pairTeam) scopes.push('team')
      const res = await rooftop.account.approvePair(pairCode, { label: settingsControlsState.pairLabelDraft.trim(), scopes })
      settingsControlsState.pairSubmitting = false
      if (res.ok) {
        clearPairReview()
        sound('tick')
        showNoticeToast(t.agentPairApprovedDone)
        void refreshDevices(true)
      } else if (res.error === 'prove') {
        settingsControlsState.pairProveNeeded = true
      } else if (res.error === 'busy') {
        showNoticeToast(t.tooMany, 'warn')
      } else if (res.error === 'down') {
        showNoticeToast(t.accountDown, 'warn')
      } else {
        settingsControlsState.pairInfoError = res.error === 'limit' ? t.agentLimit : t.agentPairExpired
      }
      again()
    })
  }
  return pairBox
}

export function agentCards(again: () => void): HTMLElement[] {
  const agents = mergedDevices().filter((d) => d.kind === 'agent')
  const out: HTMLElement[] = []

  // Plain-language explainer so new users immediately know what AI Agents are for (optional & revocable).
  const explainBox = make('div', 'sbox ag-card ag-explain')
  const explainHead = make('div', 'ag-explain-head')
  explainHead.innerHTML = `${icon('info')}<b></b>`
  explainHead.querySelector('b')!.textContent = tr('À quoi ça sert ?', 'What is this for?')
  const explainList = make('ul', 'ag-explain-list')
  const explainLines = [
    tr('Connecte un assistant IA (Claude, ChatGPT, Codex…) à ton compte Rooftop.', 'Connect an AI assistant (Claude, ChatGPT, Codex…) to your Rooftop account.'),
    tr('Choisis exactement ce qu’il peut faire : lire tes messages, préparer des brouillons ou configurer tes serveurs.', 'Choose exactly what it can do: read messages, prepare drafts, or configure your servers.'),
    tr('Optionnel et révocable en 1 clic à tout moment, aucun mot de passe partagé.', 'Optional and revocable in 1 click anytime, no password is ever shared.'),
  ]
  for (const line of explainLines) explainList.append(make('li', '', line))
  explainBox.append(explainHead, explainList)
  out.push(explainBox)

  // Primary 1-click zero-secret, zero-drift agent onboarding card
  const quickBox = make('div', 'sbox ag-card ag-quick')
  quickBox.append(make('h4', '', t.agentQuickTitle))
  const quickRow = make('div', 'srow')
  const quickWhat = make('span', 'what')
  const quickTitle = make('b', 'ag-row-title')
  quickTitle.innerHTML = `${icon('bot')}<span></span>`
  quickTitle.lastElementChild!.textContent = t.agentQuickRow
  quickWhat.append(quickTitle, make('small', '', t.agentQuickSub))
  const quickCopyBtn = iconTextButton('b b-main ag-submit', settingsControlsState.agentCopiedWhich === 'quick' ? 'check' : 'copy', settingsControlsState.agentCopiedWhich === 'quick' ? t.agentCopied : t.agentQuickCopy, () => {
    void rooftop.copy(agentPromptFor())
    settingsControlsState.agentCopiedWhich = 'quick'
    sound('tick')
    again()
  })
  quickRow.append(quickWhat, quickCopyBtn)
  quickBox.append(quickRow)
  const quickFoot = make('div', 'ag-foot')
  const quickSafe = make('span', 'ag-safe')
  quickSafe.innerHTML = `${icon('shield')}<span></span>`
  quickSafe.lastElementChild!.textContent = t.agentSafeNote
  const docLink = make('button', 'b b-quiet b-sm ag-doc-link')
  docLink.type = 'button'
  docLink.innerHTML = `<span></span>${icon('external-link')}`
  docLink.firstElementChild!.textContent = t.agentLiveDoc
  docLink.addEventListener('click', () => void rooftop.open(`${addresses.site}/agent/SKILL.md`))
  quickFoot.append(quickSafe, docLink)
  quickBox.append(quickFoot)
  out.push(quickBox)

  let createInner: HTMLElement

  if (settingsControlsState.agentCreatedToken) {
    createInner = make('div', 'ag-card ag-ready')
    const head = make('div', 'ag-ready-head')
    const badge = make('span', 'ag-ready-badge')
    badge.innerHTML = `${icon('check')}<span>${t.agentCreatedBadge}</span>`
    const doneBtn = textButton('b b-quiet b-sm', t.agentDone, () => {
      settingsControlsState.agentCreatedToken = ''
      settingsControlsState.agentCopiedWhich = ''
      again()
    })
    head.append(badge, doneBtn)
    createInner.append(head)

    const tokRow = make('div', 'srow')
    const tokWhat = make('span', 'what')
    const tokTitle = make('b', 'ag-row-title')
    tokTitle.innerHTML = `${icon('lock')}<span></span>`
    tokTitle.lastElementChild!.textContent = t.agentTokenTitle
    tokWhat.append(tokTitle, make('small', '', t.agentTokenSub), make('code', 'ag-tok-pill', maskToken(settingsControlsState.agentCreatedToken)))
    const copyTok = iconTextButton('b b-main ag-copy-btn', settingsControlsState.agentCopiedWhich === 'token' ? 'check' : 'copy', settingsControlsState.agentCopiedWhich === 'token' ? t.agentCopied : t.agentCopyToken, () => {
      void rooftop.copy(settingsControlsState.agentCreatedToken)
      settingsControlsState.agentCopiedWhich = 'token'
      sound('tick')
      again()
    })
    tokRow.append(tokWhat, copyTok)
    createInner.append(tokRow)

    const promptRow = make('div', 'srow')
    const promptWhat = make('span', 'what')
    const promptTitle = make('b', 'ag-row-title')
    promptTitle.innerHTML = `${icon('bot')}<span></span>`
    promptTitle.lastElementChild!.textContent = t.agentPromptTitle
    promptWhat.append(promptTitle, make('small', '', t.agentPromptSub))
    const copyPrompt = iconTextButton('b b-soft ag-copy-btn', settingsControlsState.agentCopiedWhich === 'prompt' ? 'check' : 'copy', settingsControlsState.agentCopiedWhich === 'prompt' ? t.agentCopied : t.agentCopyPrompt, () => {
      void rooftop.copy(agentPromptFor())
      settingsControlsState.agentCopiedWhich = 'prompt'
      sound('tick')
      again()
    })
    promptRow.append(promptWhat, copyPrompt)
    createInner.append(promptRow)
  } else {
    const form = make('form', 'ag-card')

    form.append(agentNameRow(settingsControlsState.agentNameDraft, (name) => { settingsControlsState.agentNameDraft = name }))

    form.append(agentTierRow(settingsControlsState.agentTier, (tier) => { settingsControlsState.agentTier = tier }, again))
    form.append(switchRow(t.agentServersLabel, t.agentServersSub, settingsControlsState.agentServers, (on) => {
      settingsControlsState.agentServers = on
      sound('tick')
      again()
    }))

    const foot = make('div', 'ag-foot')
    const safe = make('span', 'ag-safe')
    safe.innerHTML = `${icon('shield')}<span></span>`
    safe.lastElementChild!.textContent = t.agentSafeNote
    const submitBtn = make('button', 'b b-main ag-submit')
    submitBtn.type = 'submit'
    submitBtn.disabled = settingsControlsState.agentCreating
    submitBtn.innerHTML = `${icon('bot')}<span></span>`
    submitBtn.lastElementChild!.textContent = settingsControlsState.agentCreating ? t.agentCreating : t.agentCreate
    foot.append(safe, submitBtn)
    form.append(foot)
    if (settingsControlsState.agentError) form.append(make('p', 'bad ag-err', settingsControlsState.agentError))

    form.addEventListener('submit', async (event) => {
      event.preventDefault()
      if (settingsControlsState.agentCreating) return
      settingsControlsState.agentCreating = true
      settingsControlsState.agentError = ''
      again()
      const scopes = buildAgentScopes(settingsControlsState.agentTier, settingsControlsState.agentServers)
      const res = await rooftop.account.createAgent(settingsControlsState.agentNameDraft.trim(), scopes)
      settingsControlsState.agentCreating = false
      if (res.token && res.id) {
        settingsControlsState.agentCreatedToken = res.token
        settingsControlsState.agentCopiedWhich = ''
        settingsControlsState.agentNameDraft = ''
        settingsControlsState.agentServers = false
        sound('tick')
        void refreshDevices(true)
      } else {
        settingsControlsState.agentError = res.error === 'limit' ? t.agentLimit : (res.error ?? 'down')
      }
      again()
    })
    createInner = form
  }

  const manualBox = make('details', 'sbox sadv ag-manual') as HTMLDetailsElement
  manualBox.open = settingsControlsState.agentManualOpen || !!settingsControlsState.agentCreatedToken || !!settingsControlsState.agentError
  manualBox.addEventListener('toggle', () => { settingsControlsState.agentManualOpen = manualBox.open })
  const manualSum = make('summary', 'sadv-sum')
  manualSum.append(make('span', '', t.agentManualSummary), make('i', 'sadv-chev'))
  manualSum.lastElementChild!.innerHTML = icon('chevron-down')
  const manualBody = make('div', 'sadv-body')
  manualBody.append(createInner)
  manualBox.append(manualSum, manualBody)

  const listBox = make('div', 'sbox dev-card')
  const head = make('div', 'dev-head')
  const headLeft = make('div', 'dev-head-left')
  headLeft.append(make('h4', '', t.agentListTitle))
  headLeft.append(make('span', 'dev-count', t.agentListCount(agents.length)))
  head.append(headLeft, devicesRefreshButton())
  listBox.append(head)

  if (!agents.length) {
    listBox.append(make('p', 'dev-empty', devicesLoading && !devicesLoaded ? t.devicesLoading : t.agentEmpty))
  } else {
    const rowsWrap = make('div', 'dev-list')
    for (const dev of agents) {
      const row = make('div', 'dev-row is-agent')
      const ico = make('span', 'dev-ico')
      ico.innerHTML = icon('bot')

      const body = make('div', 'dev-body')
      if (settingsControlsState.deviceEditingId === dev.id) {
        body.append(deviceRenameForm(dev, t.agentNamePlaceholder, again))
      } else {
        const titleLine = make('div', 'dev-title')
        titleLine.append(make('b', '', deviceTitle(dev)))
        const tier = agentTierOf(dev.scopes)
        const pill = make('span', `ag-scope-pill ag-scope-${tier}`)
        pill.innerHTML = `${icon(agentTierGlyph(tier))}<span></span>`
        pill.lastElementChild!.textContent = agentTierBadgeLabel(tier)
        titleLine.append(pill)
        if (dev.scopes?.includes('servers')) {
          const srvPill = make('span', 'ag-scope-pill ag-scope-servers')
          srvPill.innerHTML = `${icon('server')}<span></span>`
          srvPill.lastElementChild!.textContent = t.agentPermServers
          titleLine.append(srvPill)
        }
        body.append(titleLine)
      }

      const meta = make('div', 'dev-meta')
      meta.append(make('span', 'dev-state', deviceAgo(dev.lastSeenAt)))
      body.append(meta)

      const acts = make('div', 'dev-acts')
      if (settingsControlsState.deviceEditingId !== dev.id) {
        acts.append(deviceRenameButton(dev, again))
      }
      const ask = (): void => {
        kickBtn.classList.add('sure', 'b-danger')
        kickBtn.classList.remove('b-soft', 'warn')
        kickBtn.textContent = t.sure
      }
      const kickBtn = textButton('b b-soft b-sm warn', t.agentRevoke, async () => {
        if (!kickBtn.classList.contains('sure')) { ask(); asksSure(`device ${dev.id}`); return }
        asksSure()
        if (settingsControlsState.deviceBusyId) return
        settingsControlsState.deviceBusyId = dev.id
        again()
        await rooftop.account.revokeDevice(dev.id)
        home.kickDevice(dev.id)
        settingsControlsState.accountDevices = settingsControlsState.accountDevices.filter((one) => one.id !== dev.id)
        settingsControlsState.deviceBusyId = ''
        sound('tick')
        showNoticeToast(t.agentRevokedDone)
        again()
      })
      if (stillAsks(`device ${dev.id}`)) ask()
      if (settingsControlsState.deviceBusyId === dev.id) kickBtn.disabled = true
      acts.append(kickBtn)

      row.append(ico, body, acts)
      rowsWrap.append(row)
    }
    listBox.append(rowsWrap)
  }

  out.push(listBox, manualBox)
  return out
}

agentsState.emojiMgrFile = null
agentsState.emojiMgrPreviewUrl = ''
agentsState.emojiMgrName = ''
agentsState.emojiMgrBusy = false
agentsState.emojiMgrError = ''
