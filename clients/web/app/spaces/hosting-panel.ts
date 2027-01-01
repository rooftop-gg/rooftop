/** Self-hosted VPS management tabs inside Server settings (Login & SMTP, Local accounts, Health & update). */
import {
  UPLOAD_LIMIT_DEFAULT_MB, UPLOAD_LIMIT_MAX_MB, UPLOAD_LIMIT_MIN_MB,
  type HostingAccount, type HostingSnapshot,
} from '../../../../shared/protocol'
import { icon } from '../../icons'
import { baseKey } from '../../spaces'
import { net, rooftop } from '../core'
import { feedTokensByBase, openInDesktopApp, showNoticeToast, tr } from '../index'

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text?: string): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag)
  if (cls) node.className = cls
  if (text !== undefined) node.textContent = text
  return node
}

type HostingState = {
  baseKey: string
  snapshot: HostingSnapshot | null
  loading: boolean
  error: string
  search: string
  confirmDeleteId: string | null
  busyAction: boolean
  smtpExpanded: boolean
  // Local form drafts so live reloads never wipe what the owner is typing
  authDraft: { emailCode: boolean; emailPassword: boolean; passkey: boolean } | null
  smtpDraft: { host: string; port: string; secure: 'starttls' | 'tls' | 'none'; from: string; user: string; pass: string; clearPass: boolean; testTo: string } | null
  uploadLimitMbDraft: string | null
}

const state: HostingState = {
  baseKey: '',
  snapshot: null,
  loading: false,
  error: '',
  search: '',
  confirmDeleteId: null,
  busyAction: false,
  smtpExpanded: false,
  authDraft: null,
  smtpDraft: null,
  uploadLimitMbDraft: null,
}

let activeAgain: (() => void) | null = null

export function resetHostingPanel(): void {
  state.baseKey = ''
  state.snapshot = null
  state.loading = false
  state.error = ''
  state.search = ''
  state.confirmDeleteId = null
  state.busyAction = false
  state.smtpExpanded = false
  state.authDraft = null
  state.smtpDraft = null
  state.uploadLimitMbDraft = null
  activeAgain = null
}

export function hostingAccountCount(): number {
  const bk = baseKey(net.base)
  if (state.baseKey !== bk || !state.snapshot) return 0
  return state.snapshot.accounts.length
}

function bearerHeader(): Record<string, string> | null {
  const tok = feedTokensByBase.get(baseKey(net.base))
  if (!tok) return null
  return { authorization: `Bearer ${tok}`, 'content-type': 'application/json' }
}

function syncDrafts(snap: HostingSnapshot, force = false): void {
  if (force || !state.authDraft) {
    state.authDraft = {
      emailCode: snap.authMethods.emailCode,
      emailPassword: snap.authMethods.emailPassword,
      passkey: snap.authMethods.passkey,
    }
  }
  if (force || !state.smtpDraft) {
    const sec: 'starttls' | 'tls' | 'none' = snap.smtp.secure
      ? 'tls'
      : snap.smtp.requireTLS === true
        ? 'starttls'
        : snap.smtp.requireTLS === false
          ? 'none'
          : snap.smtp.port === 25
            ? 'none'
            : 'starttls'
    state.smtpDraft = {
      host: snap.smtp.host || '',
      port: String(snap.smtp.port || 587),
      secure: sec,
      from: snap.smtp.from || '',
      user: snap.smtp.user || '',
      pass: '',
      clearPass: false,
      testTo: state.smtpDraft?.testTo ?? '',
    }
  }
  if (force || state.uploadLimitMbDraft === null) {
    state.uploadLimitMbDraft = String(snap.uploadLimit?.maxMb ?? UPLOAD_LIMIT_DEFAULT_MB)
  }
}

export function onHostingTokenReady(): void {
  if (!activeAgain) return
  const bk = baseKey(net.base)
  if (!bk || !bearerHeader()) return
  if (state.baseKey !== bk || (!state.snapshot && !state.loading)) {
    void fetchHosting(false)
  }
}

async function fetchHosting(force = false): Promise<void> {
  const bk = baseKey(net.base)
  if (!bk) return
  if (!force && state.baseKey === bk && (state.loading || state.snapshot)) return
  const headers = bearerHeader()
  if (!headers) {
    // Wait for `welcome.upload` to populate `feedTokensByBase`; `onHostingTokenReady()` will trigger fetch once it arrives.
    if (force) {
      state.baseKey = bk
      state.loading = false
      state.error = tr('Session serveur non prête.', 'Server session is not ready yet.')
      queueMicrotask(() => activeAgain?.())
    }
    return
  }
  const switched = state.baseKey !== bk
  state.baseKey = bk
  if (switched) {
    state.snapshot = null
    state.authDraft = null
    state.smtpDraft = null
    state.uploadLimitMbDraft = null
    state.smtpExpanded = false
    state.confirmDeleteId = null
  }
  state.loading = true
  state.error = ''
  if (force) queueMicrotask(() => activeAgain?.())
  try {
    const res = await fetch(`${net.base.replace(/\/$/, '')}/api/server/hosting`, { headers })
    if (baseKey(net.base) !== bk) return
    if (!res.ok) {
      state.error = res.status === 403
        ? tr('Accès réservé au propriétaire du serveur.', 'Restricted to the server owner.')
        : tr('Impossible de lire les réglages VPS.', 'Could not load VPS settings.')
      state.loading = false
      activeAgain?.()
      return
    }
    const snap = await res.json() as HostingSnapshot
    state.snapshot = snap
    syncDrafts(snap, force || switched)
    state.loading = false
    state.error = ''
    activeAgain?.()
  } catch {
    if (baseKey(net.base) !== bk) return
    state.loading = false
    state.error = tr('Serveur injoignable.', 'Could not reach this server.')
    activeAgain?.()
  }
}

async function hostingRequest(path: string, method: 'POST' | 'DELETE', body?: unknown): Promise<{ ok: boolean; data: Record<string, unknown> }> {
  const headers = bearerHeader()
  if (!headers) return { ok: false, data: { error: 'unauthorized' } }
  try {
    const res = await fetch(`${net.base.replace(/\/$/, '')}${path}`, {
      method,
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    })
    const data = await res.json().catch(() => ({})) as Record<string, unknown>
    return { ok: res.ok, data }
  } catch {
    return { ok: false, data: { error: 'network' } }
  }
}

function errorLabel(code: unknown): string {
  switch (String(code ?? '')) {
    case 'no_account_method': return tr('Garde au moins une méthode de connexion active.', 'Keep at least one login method enabled.')
    case 'invalid_host': return tr('Hôte SMTP invalide.', 'Invalid SMTP host.')
    case 'invalid_port': return tr('Port SMTP invalide (1 à 65535).', 'Invalid SMTP port (1 to 65535).')
    case 'invalid_from': return tr('Adresse expéditeur invalide.', 'Invalid sender (From) address.')
    case 'invalid_to': return tr('Adresse destinataire invalide.', 'Invalid test recipient email.')
    case 'not_configured': return tr('Configure d’abord ton serveur SMTP.', 'Configure your SMTP server first.')
    case 'smtp_test_failed': return tr('L’envoi de l’e-mail test a échoué. Vérifie tes identifiants SMTP.', 'Test email delivery failed. Check your SMTP credentials.')
    case 'self_action': return tr('Impossible sur ton propre compte.', 'Cannot perform this action on your own account.')
    case 'protected_owner': return tr('Le compte propriétaire est protégé.', 'The owner account is protected.')
    case 'invalid_upload_limit': return tr('Limite invalide (1 à 10 240 Mo).', 'Invalid limit (1 to 10,240 MB).')
    default: return tr('Action impossible sur le serveur.', 'Server request failed.')
  }
}

function ensureLoaded(again: () => void): HostingSnapshot | HTMLElement {
  activeAgain = again
  const bk = baseKey(net.base)
  if (state.baseKey !== bk || (!state.snapshot && !state.loading && !state.error)) {
    void fetchHosting(false)
  }
  if (state.error && !state.snapshot) {
    const card = el('section', 'ssm-host-card')
    card.append(el('p', 'ssm-host-err', state.error))
    const retry = el('button', 'ssm-host-btn', tr('Réessayer', 'Retry'))
    retry.type = 'button'
    retry.addEventListener('click', () => { void fetchHosting(true) })
    card.append(retry)
    return card
  }
  if (!state.snapshot) {
    const card = el('section', 'ssm-host-card')
    card.append(el('p', 'ssm-host-muted', tr('Chargement des réglages VPS…', 'Loading VPS settings…')))
    return card
  }
  return state.snapshot
}

function toggleRow(label: string, desc: string, checked: boolean, onChange: (val: boolean) => void): HTMLElement {
  const row = el('label', 'ssm-host-toggle')
  const copy = el('div', 'ssm-host-toggle-copy')
  copy.append(el('strong', '', label), el('span', '', desc))
  const input = document.createElement('input')
  input.type = 'checkbox'
  input.checked = checked
  input.addEventListener('change', () => onChange(input.checked))
  const track = el('span', 'ssm-host-switch')
  row.append(copy, input, track)
  return row
}

/** Tab 1: Login methods + Email (SMTP) configuration and live test. */
export function buildHostingAuthTab(again: () => void): HTMLElement[] {
  const loaded = ensureLoaded(again)
  if (loaded instanceof HTMLElement) return [loaded]
  const snap = loaded
  syncDrafts(snap, false)
  const authDraft = state.authDraft!
  const smtpDraft = state.smtpDraft!

  // Card 1: Login methods
  const authCard = el('section', 'ssm-host-card')
  const authHead = el('div', 'ssm-host-head')
  authHead.append(
    el('h3', '', tr('Méthodes de connexion locales', 'Local login methods')),
    el('span', 'ssm-host-badge', snap.authMethods.source === 'admin' ? tr('Personnalisé', 'Custom') : tr('Par défaut', 'Default')),
  )
  authCard.append(
    authHead,
    el('p', 'ssm-host-muted', tr('Choisis comment les membres se connectent à ce serveur. Effet immédiat, sans redémarrage.', 'Choose how members sign in to this server. Changes apply immediately with zero restart.')),
  )

  authCard.append(
    toggleRow(
      tr('E-mail + mot de passe', 'Email + password'),
      tr('Comptes locaux hachés en Argon2id. Fonctionne sans serveur SMTP.', 'Local accounts hashed with Argon2id. Works with zero SMTP server.'),
      authDraft.emailPassword,
      (v) => { authDraft.emailPassword = v },
    ),
    toggleRow(
      tr('E-mail + code à 6 chiffres', 'Email + 6-digit code'),
      snap.smtp.configured
        ? tr('Code sans mot de passe envoyé par ton serveur SMTP.', 'Passwordless code sent via your SMTP server.')
        : tr('Optionnel. Configure un SMTP ci-dessous pour envoyer les codes.', 'Optional. Configure SMTP below to send codes.'),
      authDraft.emailCode,
      (v) => { authDraft.emailCode = v },
    ),
    toggleRow(
      tr('Passkey', 'Passkey'),
      tr('Connexion par Face ID, Touch ID, Windows Hello ou clé matérielle.', 'Sign in with Face ID, Touch ID, Windows Hello, or a hardware key.'),
      authDraft.passkey,
      (v) => { authDraft.passkey = v },
    ),
  )

  const authActs = el('div', 'ssm-host-acts')
  const saveAuth = el('button', 'ssm-host-btn primary', tr('Enregistrer les méthodes', 'Save login methods'))
  saveAuth.type = 'button'
  saveAuth.disabled = state.busyAction
  saveAuth.addEventListener('click', async () => {
    state.busyAction = true
    again()
    const res = await hostingRequest('/api/server/hosting/auth-methods', 'POST', authDraft)
    state.busyAction = false
    if (!res.ok) {
      showNoticeToast(errorLabel(res.data.error), 'warn')
      again()
      return
    }
    showNoticeToast(tr('Méthodes de connexion mises à jour.', 'Login methods updated.'))
    await fetchHosting(true)
  })
  authActs.append(saveAuth)
  authCard.append(authActs)

  // Card 2: Email (SMTP) — optional and collapsed by default when unconfigured
  const smtpCard = el('section', 'ssm-host-card')
  const smtpHead = el('div', 'ssm-host-head')
  smtpHead.append(
    el('h3', '', snap.smtp.configured
      ? tr('Serveur e-mail (SMTP)', 'Email (SMTP)')
      : tr('Serveur e-mail · SMTP (optionnel)', 'Email · SMTP (optional)')),
    el('span', `ssm-host-badge${snap.smtp.configured ? ' ok' : ''}`, snap.smtp.configured
      ? `${tr('Actif', 'Active')} · ${snap.smtp.host}`
      : tr('Optionnel', 'Optional')),
  )
  smtpCard.append(
    smtpHead,
    el('p', 'ssm-host-muted', tr(
      'Facultatif. Utile uniquement si tu veux activer la connexion par code à 6 chiffres (Brevo, Resend, Mailgun, SES, OVH…).',
      'Optional. Only needed if you want 6-digit email sign-in codes (Brevo, Resend, Mailgun, SES, Fastmail…).',
    )),
  )

  if (!snap.smtp.configured && !state.smtpExpanded) {
    const toggleActs = el('div', 'ssm-host-acts')
    const openBtn = el('button', 'ssm-host-btn', tr('Configurer un SMTP', 'Configure SMTP'))
    openBtn.type = 'button'
    openBtn.addEventListener('click', () => {
      state.smtpExpanded = true
      again()
    })
    toggleActs.append(openBtn)
    smtpCard.append(toggleActs)
    return [authCard, smtpCard]
  }

  const field = (label: string, input: HTMLInputElement | HTMLSelectElement): HTMLElement => {
    const wrap = el('label', 'ssm-host-field')
    wrap.append(el('span', '', label), input)
    return wrap
  }
  const makeInput = (type: string, value: string, placeholder: string, onInput: (v: string) => void): HTMLInputElement => {
    const inp = document.createElement('input')
    inp.className = 'ssm-host-input'
    inp.type = type
    inp.value = value
    inp.placeholder = placeholder
    inp.autocomplete = 'off'
    inp.addEventListener('input', () => onInput(inp.value))
    return inp
  }

  const row1 = el('div', 'ssm-host-grid3')
  const hostInp = makeInput('text', smtpDraft.host, 'smtp.example.com', (v) => { smtpDraft.host = v })
  const portInp = makeInput('number', smtpDraft.port, '587', (v) => { smtpDraft.port = v })
  const secSel = document.createElement('select')
  secSel.className = 'ssm-host-input'
  for (const [val, lbl] of [
    ['starttls', 'STARTTLS (587)'],
    ['tls', 'TLS / SSL (465)'],
    ['none', tr('Aucun (25)', 'None (25)')],
  ] as const) {
    const opt = document.createElement('option')
    opt.value = val
    opt.textContent = lbl
    if (smtpDraft.secure === val) opt.selected = true
    secSel.append(opt)
  }
  secSel.addEventListener('change', () => {
    smtpDraft.secure = secSel.value as 'starttls' | 'tls' | 'none'
    if (smtpDraft.secure === 'tls' && (smtpDraft.port === '587' || !smtpDraft.port)) {
      smtpDraft.port = '465'
      portInp.value = '465'
    } else if (smtpDraft.secure === 'starttls' && (smtpDraft.port === '465' || !smtpDraft.port)) {
      smtpDraft.port = '587'
      portInp.value = '587'
    }
  })
  row1.append(
    field(tr('Hôte SMTP', 'SMTP host'), hostInp),
    field(tr('Port', 'Port'), portInp),
    field(tr('Sécurité', 'Security'), secSel),
  )

  const row2 = el('div', 'ssm-host-grid3')
  const fromInp = makeInput('text', smtpDraft.from, 'Rooftop <noreply@example.com>', (v) => { smtpDraft.from = v })
  const userInp = makeInput('text', smtpDraft.user, 'noreply@example.com', (v) => { smtpDraft.user = v })
  const passInp = makeInput('password', smtpDraft.pass, snap.smtp.hasPass ? tr('Mot de passe enregistré (laisser vide)', 'Saved password (leave blank)') : tr('Mot de passe SMTP', 'SMTP password'), (v) => {
    smtpDraft.pass = v
    if (v) smtpDraft.clearPass = false
  })
  row2.append(
    field(tr('Expéditeur (From)', 'Sender (From)'), fromInp),
    field(tr('Utilisateur', 'Username'), userInp),
    field(tr('Mot de passe', 'Password'), passInp),
  )
  smtpCard.append(row1, row2)

  const smtpActs = el('div', 'ssm-host-acts')
  const saveSmtp = el('button', 'ssm-host-btn primary', tr('Enregistrer le SMTP', 'Save SMTP'))
  saveSmtp.type = 'button'
  saveSmtp.disabled = state.busyAction
  saveSmtp.addEventListener('click', async () => {
    state.busyAction = true
    again()
    const payload: Record<string, unknown> = {
      host: smtpDraft.host.trim(),
      port: Number(smtpDraft.port) || 587,
      secure: smtpDraft.secure === 'tls',
      requireTLS: smtpDraft.secure === 'starttls',
      from: smtpDraft.from.trim(),
      user: smtpDraft.user.trim(),
      ...(smtpDraft.pass ? { pass: smtpDraft.pass } : {}),
      ...(smtpDraft.clearPass ? { clearPass: true } : {}),
    }
    const res = await hostingRequest('/api/server/hosting/smtp', 'POST', payload)
    state.busyAction = false
    if (!res.ok) {
      showNoticeToast(errorLabel(res.data.error), 'warn')
      again()
      return
    }
    smtpDraft.pass = ''
    showNoticeToast(tr('Configuration SMTP enregistrée.', 'SMTP settings saved.'))
    await fetchHosting(true)
  })
  smtpActs.append(saveSmtp)

  if (snap.smtp.configured && snap.smtp.source === 'admin') {
    const clearBtn = el('button', 'ssm-host-btn', tr('Réinitialiser', 'Clear SMTP'))
    clearBtn.type = 'button'
    clearBtn.disabled = state.busyAction
    clearBtn.addEventListener('click', async () => {
      state.busyAction = true
      again()
      const res = await hostingRequest('/api/server/hosting/smtp', 'DELETE')
      state.busyAction = false
      if (!res.ok) {
        showNoticeToast(errorLabel(res.data.error), 'warn')
        again()
        return
      }
      state.smtpExpanded = false
      showNoticeToast(tr('Configuration SMTP effacée.', 'SMTP settings cleared.'))
      await fetchHosting(true)
    })
    smtpActs.append(clearBtn)
  } else if (!snap.smtp.configured) {
    const hideBtn = el('button', 'ssm-host-btn', tr('Masquer', 'Hide'))
    hideBtn.type = 'button'
    hideBtn.disabled = state.busyAction
    hideBtn.addEventListener('click', () => {
      state.smtpExpanded = false
      again()
    })
    smtpActs.append(hideBtn)
  }
  smtpCard.append(smtpActs)

  // Live SMTP test row
  const testRow = el('div', 'ssm-host-test-row')
  const testInp = makeInput('email', smtpDraft.testTo, tr('E-mail de test (ex. toi@domaine.com)', 'Test recipient email'), (v) => { smtpDraft.testTo = v })
  const testBtn = el('button', 'ssm-host-btn', tr('Envoyer un e-mail test', 'Send test email'))
  testBtn.type = 'button'
  testBtn.disabled = state.busyAction
  testBtn.addEventListener('click', async () => {
    state.busyAction = true
    again()
    const payload: Record<string, unknown> = {
      to: smtpDraft.testTo.trim(),
      ...(smtpDraft.host.trim() ? {
        host: smtpDraft.host.trim(),
        port: Number(smtpDraft.port) || 587,
        secure: smtpDraft.secure === 'tls',
        requireTLS: smtpDraft.secure === 'starttls',
        from: smtpDraft.from.trim(),
        user: smtpDraft.user.trim(),
        ...(smtpDraft.pass ? { pass: smtpDraft.pass } : {}),
      } : {}),
    }
    const res = await hostingRequest('/api/server/hosting/smtp/test', 'POST', payload)
    state.busyAction = false
    if (!res.ok) {
      showNoticeToast(errorLabel(res.data.error), 'warn')
    } else {
      showNoticeToast(tr('E-mail de test envoyé !', 'Test email sent!'))
    }
    again()
  })
  testRow.append(testInp, testBtn)
  smtpCard.append(testRow)

  return [authCard, smtpCard]
}

/** Tab 2: Local accounts stored on this VPS (search, ban/unban, delete). */
export function buildHostingAccountsTab(again: () => void): HTMLElement[] {
  const loaded = ensureLoaded(again)
  if (loaded instanceof HTMLElement) return [loaded]
  const snap = loaded

  const card = el('section', 'ssm-host-card')
  const head = el('div', 'ssm-host-head')
  head.append(
    el('h3', '', tr('Comptes locaux de ce VPS', 'Local accounts on this VPS')),
    el('span', 'ssm-host-badge', `${snap.accounts.length} ${snap.accounts.length === 1 ? tr('compte', 'account') : tr('comptes', 'accounts')}`),
  )
  card.append(
    head,
    el('p', 'ssm-host-muted', tr('Stockés uniquement dans la base SQLite de ce serveur. Jamais partagés avec rooftop.gg.', 'Stored strictly in this server’s SQLite database. Never shared with rooftop.gg.')),
  )

  const bar = el('div', 'ssm-host-test-row')
  const searchInp = document.createElement('input')
  searchInp.className = 'ssm-host-input'
  searchInp.type = 'search'
  searchInp.value = state.search
  searchInp.placeholder = tr('Rechercher un pseudo ou un e-mail…', 'Search handle or email…')
  searchInp.addEventListener('input', () => {
    state.search = searchInp.value
    renderList()
  })
  const refreshBtn = el('button', 'ssm-host-btn', tr('Actualiser', 'Refresh'))
  refreshBtn.type = 'button'
  refreshBtn.addEventListener('click', () => { void fetchHosting(true) })
  bar.append(searchInp, refreshBtn)
  card.append(bar)

  const listEl = el('div', 'ssm-host-acct-list')

  const formatDate = (ms: number): string => {
    if (!ms) return ''
    try { return new Date(ms).toLocaleDateString(undefined, { day: '2-digit', month: 'short', year: 'numeric' }) } catch { return '' }
  }

  const renderRow = (acct: HostingAccount): HTMLElement => {
    const row = el('div', `ssm-host-acct${acct.banned ? ' banned' : ''}`)
    const info = el('div', 'ssm-host-acct-info')
    const top = el('div', 'ssm-host-acct-top')
    top.append(el('strong', '', acct.name))
    if (acct.role === 'owner') top.append(el('span', 'ssm-host-pill owner', tr('Propriétaire', 'Owner')))
    if (acct.online) top.append(el('span', 'ssm-host-pill ok', tr('En ligne', 'Online')))
    if (acct.banned) top.append(el('span', 'ssm-host-pill danger', tr('Banni', 'Banned')))
    const sub = [acct.email, formatDate(acct.createdAt)].filter(Boolean).join(' · ')
    info.append(top, el('span', 'ssm-host-acct-sub', sub || acct.id))
    row.append(info)

    const isProtected = acct.role === 'owner'
    if (!isProtected) {
      const acts = el('div', 'ssm-host-acct-acts')
      const banBtn = el('button', 'ssm-host-btn sm', acct.banned ? tr('Débannir', 'Unban') : tr('Bannir', 'Ban'))
      banBtn.type = 'button'
      banBtn.disabled = state.busyAction
      banBtn.addEventListener('click', async () => {
        state.busyAction = true
        again()
        const res = await hostingRequest(`/api/server/hosting/accounts/${encodeURIComponent(acct.id)}/ban`, 'POST', { on: !acct.banned })
        state.busyAction = false
        if (!res.ok) showNoticeToast(errorLabel(res.data.error), 'warn')
        else showNoticeToast(acct.banned ? tr('Compte débanni.', 'Account unbanned.') : tr('Compte banni et déconnecté.', 'Account banned and disconnected.'))
        await fetchHosting(true)
      })
      acts.append(banBtn)

      if (state.confirmDeleteId === acct.id) {
        const confirmBtn = el('button', 'ssm-host-btn sm danger', tr('Confirmer la suppression', 'Confirm delete'))
        confirmBtn.type = 'button'
        confirmBtn.disabled = state.busyAction
        confirmBtn.addEventListener('click', async () => {
          state.busyAction = true
          again()
          const res = await hostingRequest(`/api/server/hosting/accounts/${encodeURIComponent(acct.id)}`, 'DELETE')
          state.busyAction = false
          state.confirmDeleteId = null
          if (!res.ok) showNoticeToast(errorLabel(res.data.error), 'warn')
          else showNoticeToast(tr('Compte local supprimé.', 'Local account deleted.'))
          await fetchHosting(true)
        })
        const cancelBtn = el('button', 'ssm-host-btn sm', tr('Annuler', 'Cancel'))
        cancelBtn.type = 'button'
        cancelBtn.addEventListener('click', () => { state.confirmDeleteId = null; renderList() })
        acts.append(confirmBtn, cancelBtn)
      } else {
        const delBtn = el('button', 'ssm-host-btn sm danger', tr('Supprimer', 'Delete'))
        delBtn.type = 'button'
        delBtn.disabled = state.busyAction
        delBtn.addEventListener('click', () => { state.confirmDeleteId = acct.id; renderList() })
        acts.append(delBtn)
      }
      row.append(acts)
    }
    return row
  }

  const renderList = (): void => {
    const q = state.search.trim().toLowerCase()
    const filtered = q
      ? snap.accounts.filter((a) => a.name.toLowerCase().includes(q) || a.email.toLowerCase().includes(q) || a.id.toLowerCase().includes(q))
      : snap.accounts
    if (!filtered.length) {
      listEl.replaceChildren(el('p', 'ssm-host-muted', tr('Aucun compte trouvé.', 'No matching accounts.')))
      return
    }
    listEl.replaceChildren(...filtered.map(renderRow))
  }
  renderList()
  card.append(listEl)
  return [card]
}

/** Tab 3: Container health, server address, and Docker upgrade command. */
export function buildHostingHealthTab(again: () => void): HTMLElement[] {
  const loaded = ensureLoaded(again)
  if (loaded instanceof HTMLElement) return [loaded]
  const snap = loaded

  const healthCard = el('section', 'ssm-host-card')
  const head = el('div', 'ssm-host-head')
  head.append(
    el('h3', '', tr('Santé du conteneur', 'Server health')),
    el('span', 'ssm-host-badge ok', `${tr('En ligne', 'Server online')} · v${snap.version || '?'}`),
  )
  healthCard.append(head)

  const stats = el('div', 'ssm-host-stats')
  const stat = (label: string, val: string): HTMLElement => {
    const box = el('div', 'ssm-host-stat')
    box.append(el('span', '', label), el('strong', '', val))
    return box
  }
  const voiceLabel = snap.health.voiceReady
    ? (snap.health.voiceNodes[0]?.latencyMs != null ? `OK · ${snap.health.voiceNodes[0].latencyMs} ms` : 'OK')
    : tr('Hors ligne', 'Offline')
  stats.append(
    stat(tr('En ligne', 'Online'), String(snap.health.online)),
    stat(tr('En vocal', 'In voice'), String(snap.health.voice)),
    stat(tr('Comptes locaux', 'Local accounts'), String(snap.health.accounts)),
    stat(tr('Moteur vocal', 'Voice engine'), voiceLabel),
  )
  healthCard.append(stats)

  // Upload limit card (self-hosted configurable per-file limit, default 1.1 GB)
  syncDrafts(snap, false)
  const currentLimitMb = snap.uploadLimit?.maxMb ?? UPLOAD_LIMIT_DEFAULT_MB
  const uploadCard = el('section', 'ssm-host-card')
  const uploadHead = el('div', 'ssm-host-head')
  uploadHead.append(
    el('h3', '', tr('Taille max par fichier', 'Max upload size')),
    el('span', 'ssm-host-badge', snap.uploadLimit?.source === 'admin' ? tr('Personnalisé', 'Custom') : tr('Par défaut', 'Default')),
  )
  uploadCard.append(
    uploadHead,
    el('p', 'ssm-host-muted', tr(
      'Taille maximale autorisée par fichier envoyé sur ce serveur (1 à 10 240 Mo). Effet immédiat.',
      'Maximum file size allowed per upload on this server (1 to 10,240 MB). Applies immediately.',
    )),
  )
  const presets = el('div', 'ssm-host-acts')
  for (const presetMb of [100, 500, UPLOAD_LIMIT_DEFAULT_MB, 2048]) {
    const pBtn = el('button', `ssm-host-btn sm${Number(state.uploadLimitMbDraft) === presetMb ? ' primary' : ''}`, presetMb >= 1024 ? `${Math.round(presetMb / 102.4) / 10} GB` : `${presetMb} MB`)
    pBtn.type = 'button'
    pBtn.addEventListener('click', () => {
      state.uploadLimitMbDraft = String(presetMb)
      again()
    })
    presets.append(pBtn)
  }
  uploadCard.append(presets)
  const limitRow = el('div', 'ssm-host-copy-line')
  const limitInput = document.createElement('input')
  limitInput.type = 'number'
  limitInput.min = String(UPLOAD_LIMIT_MIN_MB)
  limitInput.max = String(UPLOAD_LIMIT_MAX_MB)
  limitInput.step = '1'
  limitInput.value = state.uploadLimitMbDraft ?? String(currentLimitMb)
  limitInput.setAttribute('aria-label', tr('Taille max en Mo', 'Max size in MB'))
  limitInput.addEventListener('input', () => { state.uploadLimitMbDraft = limitInput.value })
  const saveLimit = el('button', 'ssm-host-btn primary', tr('Enregistrer', 'Save'))
  saveLimit.type = 'button'
  saveLimit.disabled = state.busyAction
  saveLimit.addEventListener('click', async () => {
    const maxMb = Number((state.uploadLimitMbDraft ?? '').trim())
    if (!Number.isInteger(maxMb) || maxMb < UPLOAD_LIMIT_MIN_MB || maxMb > UPLOAD_LIMIT_MAX_MB) {
      showNoticeToast(errorLabel('invalid_upload_limit'), 'warn')
      return
    }
    state.busyAction = true
    again()
    const res = await hostingRequest('/api/server/hosting/upload-limit', 'POST', { maxMb })
    state.busyAction = false
    if (!res.ok) {
      showNoticeToast(errorLabel(res.data.error), 'warn')
      again()
      return
    }
    if (net.info) net.info.uploadMaxBytes = maxMb * 1024 * 1024
    showNoticeToast(tr('Limite de fichier mise à jour.', 'Upload limit updated.'))
    await fetchHosting(true)
  })
  limitRow.append(limitInput, saveLimit)
  uploadCard.append(limitRow)

  const addrCard = el('section', 'ssm-host-card')
  addrCard.append(
    el('h3', '', tr('Adresse et mise à jour', 'Server address & upgrade')),
    el('p', 'ssm-host-muted', tr('Partage cette adresse pour rejoindre ton serveur dans Rooftop (+ Ajouter un serveur).', 'Share this address so people can add your server in Rooftop (+ Add a server).')),
  )

  const copyRow = (label: string, text: string): HTMLElement => {
    const wrap = el('div', 'ssm-host-copy-wrap')
    wrap.append(el('span', 'ssm-host-copy-label', label))
    const line = el('div', 'ssm-host-copy-line')
    line.append(el('code', '', text))
    const btn = el('button', 'ssm-host-btn sm')
    btn.type = 'button'
    btn.innerHTML = icon('copy')
    btn.append(el('span', '', tr('Copier', 'Copy')))
    btn.addEventListener('click', () => {
      void rooftop.copy(text)
      showNoticeToast(tr('Copié !', 'Copied!'))
    })
    line.append(btn)
    wrap.append(line)
    return wrap
  }

  const appDeepLink = `rooftop://${snap.url.replace(/^https?:\/\//i, '').replace(/\/+$/, '')}`
  if (rooftop.platform === 'web') {
    const openBtn = el('button', 'ssm-host-btn primary', tr('Ouvrir dans l’app Rooftop ↗', 'Open in Rooftop app ↗'))
    openBtn.type = 'button'
    openBtn.style.marginBottom = '10px'
    openBtn.addEventListener('click', () => { openInDesktopApp(appDeepLink) })
    addrCard.append(openBtn)
  }
  addrCard.append(
    copyRow(tr('Lien app Rooftop (1 clic)', 'Rooftop app link (1 click)'), appDeepLink),
    copyRow(tr('Adresse du serveur', 'Server address'), snap.url),
    copyRow(tr('Mettre à jour Docker', 'Upgrade Docker container'), snap.upgradeCommand),
    el('p', 'ssm-host-muted', tr('Toutes tes données vivent dans un seul dossier SQLite (/data) sur ton VPS. Zéro appel vers rooftop.gg.', 'All data lives in one SQLite folder (/data) on your VPS. Zero calls to rooftop.gg.')),
  )

  return [healthCard, uploadCard, addrCard]
}
