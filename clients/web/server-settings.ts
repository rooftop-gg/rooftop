import { ABOUT_MAX, NAME_MAX, RULES_MAX, RULE_MAX, SITE_MAX, UPLOAD_MAX, cleanAbout, cleanName, cleanRules, cleanSite, type ServerInfo } from '../../shared/protocol'
import { directoryDescription } from './directory-description'
import { SQUARE, prepare } from './runtime/pictures'
import { icon } from './icons'

export const CROP_STAGE_SIZE = 240
export const CROP_MIN_ZOOM = 1
export const CROP_MAX_ZOOM = 3
const PENDING_TIMEOUT_MS = 10_000
const UPLOAD_TIMEOUT_MS = 30_000
const SAFE_FILE_ID = /^[a-zA-Z0-9_-]+$/

export interface CropRect {
  sx: number
  sy: number
  side: number
  height: number
  panX: number
  panY: number
  dispW: number
  dispH: number
}

const clamp = (n: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, n))

/** Cover-fit crop geometry for a square or panoramic stage, guaranteed to stay inside the source image bounds. */
export function computeCropRect(
  natW: number,
  natH: number,
  zoom: number,
  panX: number,
  panY: number,
  stageSize = CROP_STAGE_SIZE,
  stageHeight = stageSize,
): CropRect {
  const safeW = Math.max(1, natW)
  const safeH = Math.max(1, natH)
  const z = clamp(zoom, CROP_MIN_ZOOM, CROP_MAX_ZOOM)
  const baseScale = Math.max(stageSize / safeW, stageHeight / safeH)
  const scale = baseScale * z
  const dispW = safeW * scale
  const dispH = safeH * scale
  const maxPanX = Math.max(0, (dispW - stageSize) / 2)
  const maxPanY = Math.max(0, (dispH - stageHeight) / 2)
  const cx = clamp(panX, -maxPanX, maxPanX)
  const cy = clamp(panY, -maxPanY, maxPanY)
  const side = Math.min(safeW, stageSize / scale)
  const height = Math.min(safeH, stageHeight / scale)
  const sx = clamp((safeW - side) / 2 - cx / scale, 0, Math.max(0, safeW - side))
  const sy = clamp((safeH - height) / 2 - cy / scale, 0, Math.max(0, safeH - height))
  return { sx, sy, side, height, panX: cx, panY: cy, dispW, dispH }
}

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text?: string): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag)
  if (cls) node.className = cls
  if (text !== undefined) node.textContent = text
  return node
}

const isPrivateInfo = (info: ServerInfo): boolean =>
  info.access !== undefined ? info.access === 'private' : info.invitation === true

function decodeImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => {
      if (img.naturalWidth > 0 && img.naturalHeight > 0) resolve(img)
      else reject(new Error('empty image'))
    }
    img.onerror = () => reject(new Error('decode failed'))
    img.src = src
  })
}

export async function renderCroppedBlob(
  img: HTMLImageElement,
  rect: CropRect,
  sourceType: string,
  banner = false,
): Promise<{ blob: Blob; width: number; height: number }> {
  const canvas = document.createElement('canvas')
  canvas.width = banner ? 1200 : SQUARE
  canvas.height = banner ? 400 : SQUARE
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('no canvas context')
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(img, rect.sx, rect.sy, rect.side, rect.height, 0, 0, canvas.width, canvas.height)
  const encode = (mime: string, quality?: number): Promise<Blob | null> =>
    new Promise((resolve) => canvas.toBlob(resolve, mime, quality))
  const keepAlpha = sourceType === 'image/png' || sourceType === 'image/webp'
  if (keepAlpha) {
    const png = await encode('image/png')
    if (png && png.size <= UPLOAD_MAX) return { blob: png, width: canvas.width, height: canvas.height }
  }
  const jpg = await encode('image/jpeg', 0.88)
  if (!jpg || jpg.size > UPLOAD_MAX) throw new Error('image too large')
  return { blob: jpg, width: canvas.width, height: canvas.height }
}

export interface ServerSettingsDeps {
  tr: (fr: string, en: string) => string
  /** Why a picture did not go: nothing given, it could not be read. */
  badPictureText: (error?: unknown) => string
  copiedText: () => string
  closeText: () => string
  cancelText: () => string
  online: () => boolean
  baseKey: () => string
  info: () => ServerInfo | null
  isHub: () => boolean
  canAdmin: () => boolean
  canDelete?: () => boolean
  inviteLink: () => string
  fileUrl: (id: string) => string
  hubMarkUrl: () => string
  makeFace: (name: string) => HTMLElement
  pickPicture: (picked: (file: File) => void | Promise<void>) => void
  uploadPicture: (blob: Blob, width: number, height: number) => Promise<{ id: string }>
  sendServer: (patch: { name?: string; icon?: string | null; about?: string; banner?: string | null; site?: string; rules?: string[]; access?: 'public' | 'private'; newInvite?: boolean; remove?: boolean }) => void
  copy: (text: string) => Promise<void> | void
  toast: (message: string, tone?: 'info' | 'warn') => void
  sound: (cue: 'tick') => void
  /** The tabs this person may open, in the window's order. */
  tabs: () => ServerTab[]
  /** How many a tab counts, beside its name. */
  countOf: (tab: ServerTab) => number
  /** Who is on the server. */
  people: () => number
  /** What a tab holds, the window's own aside (« Général », « Zone de danger »). */
  buildTab: (tab: ServerTab, again: () => void) => HTMLElement[]
  /** The window closed: what its tabs kept is dropped. */
  closed: () => void
}

export type ServerTab = 'overview' | 'roles' | 'voice_emojis' | 'members' | 'audit' | 'hosting_auth' | 'hosting_accounts' | 'hosting_health' | 'danger'
export const SERVER_TABS: readonly ServerTab[] = ['overview', 'roles', 'voice_emojis', 'members', 'audit', 'hosting_auth', 'hosting_accounts', 'hosting_health', 'danger']

export interface OpenAt {
  tab?: ServerTab
  focusIcon?: boolean
}

interface PendingOp {
  baseKey: string
  timer: ReturnType<typeof setTimeout>
}

interface PendingSaveOp extends PendingOp {
  expected: { name?: string; about?: string; site?: string; rules?: string[]; access?: 'public' | 'private' }
}

interface PendingIconOp extends PendingOp {
  mode: 'set' | 'remove'
  expectedIcon: string | null
}

interface DraftState {
  name: string
  about: string
  site: string
  rules: string
  isPrivate: boolean
  touched: { name: boolean; about: boolean; site: boolean; rules: boolean; access: boolean }
}

/** The rules as the box holds them: one per line. */
const rulesText = (info: ServerInfo): string => (info.rules ?? []).join('\n')
const rulesOf = (text: string): string[] => cleanRules(text.split('\n'))
const sameRules = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((rule, i) => rule === b[i])

export interface ServerSettingsController {
  readonly open: boolean
  readonly cropOpen: boolean
  openModal(at?: OpenAt): void
  pickIcon(): void
  closeTop(): boolean
  closeAll(): void
  onInfo(): void
  onInvite(): void
  onError(code: string): void
  onOffline(): void
  onExtraChanged(): void
  onServerChanged(): void
}

/** What sending a banner needs: where the app is, the picture made ready, sent, then said. */
export interface BannerSteps {
  stillHere: () => boolean
  prepare: (file: File) => Promise<{ blob: Blob; width: number; height: number }>
  upload: (blob: Blob, width: number, height: number) => Promise<{ id: string }>
  send: (id: string) => void
  refused: (error?: unknown) => void
  done: () => void
}

/**
 * A banner picked for one server goes to that one or nowhere: the upload starts only if the app is
 * still there once the picture is ready (it goes where the app is when it starts), and the banner
 * is set only if it is still there once the upload is done.
 */
export async function sendBanner(file: File, steps: BannerSteps): Promise<void> {
  const made = await steps.prepare(file).catch(() => null)
  if (!made) { steps.refused(); return }
  if (!steps.stillHere()) return
  let sent: Awaited<ReturnType<BannerSteps['upload']>>
  try { sent = await steps.upload(made.blob, made.width, made.height) } catch (error) { steps.refused(error); return }
  if (!steps.stillHere()) return
  steps.send(sent.id)
  steps.done()
}

export function createServerSettingsController(deps: ServerSettingsDeps): ServerSettingsController {
  let modalEl: HTMLElement | null = null
  let modalBaseKey = ''
  let draft: DraftState | null = null

  // Cached modal DOM refs so live info/invite updates never clobber user focus or unsaved drafts.
  let iconTileEl: HTMLElement | null = null
  let iconPickBtn: HTMLButtonElement | null = null
  let iconRemoveBtn: HTMLButtonElement | null = null
  let nameInputEl: HTMLInputElement | null = null
  let aboutInputEl: HTMLInputElement | null = null
  let siteInputEl: HTMLInputElement | null = null
  let rulesInputEl: HTMLTextAreaElement | null = null
  let bannerTileEl: HTMLButtonElement | null = null
  let repositionBtn: HTMLButtonElement | null = null
  let bannerPickBtn: HTMLButtonElement | null = null
  let bannerRemoveBtn: HTMLButtonElement | null = null
  let bannerBusy = false
  let accessWrapEl: HTMLElement | null = null
  let privBtnEl: HTMLButtonElement | null = null
  let pubBtnEl: HTMLButtonElement | null = null
  let saveBtnEl: HTMLButtonElement | null = null
  let inviteInputEl: HTMLInputElement | null = null
  let inviteResetBtn: HTMLButtonElement | null = null
  let inviteSecEl: HTMLElement | null = null
  let sideNameEl: HTMLElement | null = null
  let modalSubEl: HTMLElement | null = null
  let sideTileEl: HTMLElement | null = null
  let cardEl: HTMLElement | null = null
  let navEl: HTMLElement | null = null
  let titleEl: HTMLElement | null = null
  let tabSubEl: HTMLElement | null = null
  let bodyEl: HTMLElement | null = null
  let footEl: HTMLElement | null = null
  let tab: ServerTab = 'overview'
  const panes = new Map<ServerTab, HTMLElement>()

  let cropEl: HTMLElement | null = null
  let cropObjectUrl = ''
  let cropBaseKey = ''
  let cropBusy = false
  let cropApplyBtn: HTMLButtonElement | null = null
  let cropCancelBtn: HTMLButtonElement | null = null
  let cropChangeBtn: HTMLButtonElement | null = null

  let uploadGen = 0
  let uploadInFlight = false
  let uploadBaseKey = ''
  let uploadTimer: ReturnType<typeof setTimeout> | null = null
  let pendingSave: PendingSaveOp | null = null
  let pendingIcon: PendingIconOp | null = null
  let pendingInvite: PendingOp | null = null

  const clearUploadTimer = (): void => {
    if (!uploadTimer) return
    clearTimeout(uploadTimer)
    uploadTimer = null
  }
  const cancelUpload = (): void => {
    uploadGen += 1
    uploadInFlight = false
    uploadBaseKey = ''
    clearUploadTimer()
  }

  const clearPending = (which: 'save' | 'icon' | 'invite' | 'all'): void => {
    if ((which === 'save' || which === 'all') && pendingSave) {
      clearTimeout(pendingSave.timer)
      pendingSave = null
    }
    if ((which === 'icon' || which === 'all') && pendingIcon) {
      clearTimeout(pendingIcon.timer)
      pendingIcon = null
    }
    if ((which === 'invite' || which === 'all') && pendingInvite) {
      clearTimeout(pendingInvite.timer)
      pendingInvite = null
    }
  }

  const iconBusy = (): boolean => uploadInFlight || pendingIcon !== null

  const isDirty = (): boolean => {
    const info = deps.info()
    if (!info || !draft || !deps.canAdmin()) return false
    const nextName = cleanName(draft.name)
    const nextAbout = cleanAbout(draft.about)
    const curName = info.name ?? ''
    const curAbout = info.about ?? ''
    const curPriv = isPrivateInfo(info)
    if (draft.touched.name && nextName && nextName !== curName) return true
    if (draft.touched.about && nextAbout !== curAbout) return true
    if (draft.touched.site && draft.site.trim() !== (info.site ?? '') && cleanSite(draft.site) !== (info.site ?? '')) return true
    if (draft.touched.rules && !sameRules(rulesOf(draft.rules), info.rules ?? [])) return true
    if (!info.open && draft.touched.access && draft.isPrivate !== curPriv) return true
    return false
  }

  /** The server's logo in `tile`, else its letter. */
  const drawLogo = (tile: HTMLElement, info: ServerInfo): void => {
    const rawId = (info.icon ?? '').trim()
    const src = rawId && SAFE_FILE_ID.test(rawId)
      ? deps.fileUrl(rawId)
      : (deps.isHub() ? deps.hubMarkUrl() : '')
    if (!src) { tile.replaceChildren(deps.makeFace(info.name || 'Rooftop')); return }
    const img = el('img', 'ssm-icon-img')
    img.src = src
    img.alt = ''
    img.draggable = false
    img.addEventListener('error', () => { if (img.isConnected) img.replaceWith(deps.makeFace(info.name || 'Rooftop')) })
    tile.replaceChildren(img)
  }

  const renderIconTile = (info: ServerInfo): void => {
    if (!iconTileEl) return
    drawLogo(iconTileEl, info)
    if (deps.canAdmin()) {
      const over = el('span', 'ssm-icon-over')
      over.innerHTML = icon('image-plus')
      iconTileEl.append(over)
    }
  }

  const renderBannerTile = (info: ServerInfo): void => {
    if (!bannerTileEl) return
    const id = (info.banner ?? '').trim()
    const shown = bannerTileEl.dataset.shown
    if (shown !== id) {
      bannerTileEl.dataset.shown = id
      bannerTileEl.replaceChildren()
      if (id && SAFE_FILE_ID.test(id)) {
        const img = el('img', 'ssm-banner-img')
        img.src = deps.fileUrl(id)
        img.alt = ''
        img.draggable = false
        bannerTileEl.append(img)
      } else {
        bannerTileEl.innerHTML = icon('image-plus')
      }
    }
    bannerTileEl.disabled = bannerBusy
    if (repositionBtn) {
      repositionBtn.hidden = !id || !SAFE_FILE_ID.test(id)
      repositionBtn.disabled = bannerBusy
    }
    if (bannerPickBtn) {
      bannerPickBtn.disabled = bannerBusy
      bannerPickBtn.textContent = bannerBusy ? deps.tr('Envoi…', 'Uploading…') : deps.tr('Choisir une bannière', 'Choose banner')
    }
    if (bannerRemoveBtn) {
      bannerRemoveBtn.hidden = !id
      bannerRemoveBtn.disabled = bannerBusy
    }
  }

  const uploadBanner = async (file: File, targetBase: string, encoded?: { blob: Blob; width: number; height: number }): Promise<void> => {
    bannerBusy = true
    syncModal()
    try {
      await sendBanner(file, {
        stillHere: () => deps.online() && deps.baseKey() === targetBase && deps.canAdmin(),
        prepare: async (picked) => {
          if (encoded) return encoded
          const made = await prepare(picked)
          URL.revokeObjectURL(made.url)
          return made
        },
        upload: deps.uploadPicture,
        send: (id) => deps.sendServer({ banner: id }),
        refused: (error) => deps.toast(deps.badPictureText(error), 'warn'),
        done: () => deps.toast(deps.tr('Bannière du serveur mise à jour', 'Server banner updated')),
      })
    } finally {
      bannerBusy = false
      syncModal()
    }
  }

  const pickBanner = (): void => {
    if (!deps.online() || !deps.canAdmin() || bannerBusy) return
    const targetBase = deps.baseKey()
    deps.pickPicture(file => openCropForFile(file, targetBase, true))
  }

  const repositionBanner = async (): Promise<void> => {
    const id = deps.info()?.banner
    const targetBase = modalBaseKey
    if (!id || !SAFE_FILE_ID.test(id) || bannerBusy || !deps.canAdmin() || !deps.online() || deps.baseKey() !== targetBase) return
    bannerBusy = true
    syncModal()
    try {
      const response = await fetch(deps.fileUrl(id))
      if (!response.ok) throw new Error('banner unavailable')
      const blob = await response.blob()
      if (!modalEl || modalBaseKey !== targetBase || deps.info()?.banner !== id) return
      if (blob.type === 'image/gif') {
        deps.toast(deps.tr('Le recadrage des GIF animés est indisponible.', 'Animated GIFs cannot be cropped.'))
        return
      }
      await openCropForFile(new File([blob], 'banner', { type: blob.type }), targetBase, true)
    } catch {
      deps.toast(deps.badPictureText(), 'warn')
    } finally {
      bannerBusy = false
      syncModal()
    }
  }

  const removeBanner = (): void => {
    const info = deps.info()
    if (!info?.banner || !deps.online() || deps.baseKey() !== modalBaseKey || !deps.canAdmin() || bannerBusy) return
    deps.sendServer({ banner: null })
    deps.toast(deps.tr('Bannière du serveur retirée', 'Server banner removed'))
  }

  const syncModal = (): void => {
    if (!modalEl) return
    const info = deps.info()
    if (!info || !deps.online() || deps.baseKey() !== modalBaseKey) return
    const admin = deps.canAdmin()

    if (sideNameEl) sideNameEl.textContent = info.name || 'Rooftop'
    if (modalSubEl) {
      const n = deps.people()
      modalSubEl.textContent = `${n} ${n === 1 ? deps.tr('membre', 'member') : deps.tr('membres', 'members')} · ${isPrivateInfo(info) ? deps.tr('Privé', 'Private') : deps.tr('Public', 'Public')}`
    }
    if (sideTileEl) {
      const logo = `${info.icon ?? ''} ${info.name ?? ''}`
      if (sideTileEl.dataset.logo !== logo) { sideTileEl.dataset.logo = logo; drawLogo(sideTileEl, info) }
    }
    if (!paintTabs()) return
    renderIconTile(info)

    if (draft) {
      if (!draft.touched.name) draft.name = info.name ?? ''
      if (!draft.touched.about) draft.about = info.about ?? ''
      if (!draft.touched.site) draft.site = info.site ?? ''
      if (!draft.touched.rules) draft.rules = rulesText(info)
      if (!draft.touched.access) draft.isPrivate = isPrivateInfo(info)
    }

    if (nameInputEl && draft && nameInputEl.value !== draft.name && document.activeElement !== nameInputEl) {
      nameInputEl.value = draft.name
    }
    if (aboutInputEl && draft && aboutInputEl.value !== draft.about && document.activeElement !== aboutInputEl) {
      aboutInputEl.value = draft.about
    }
    if (siteInputEl && draft && siteInputEl.value !== draft.site && document.activeElement !== siteInputEl) {
      siteInputEl.value = draft.site
    }
    if (rulesInputEl && draft && rulesInputEl.value !== draft.rules && document.activeElement !== rulesInputEl) {
      rulesInputEl.value = draft.rules
    }
    renderBannerTile(info)
    if (accessWrapEl) accessWrapEl.hidden = Boolean(info.open)
    if (privBtnEl && pubBtnEl && draft) {
      privBtnEl.classList.toggle('on', draft.isPrivate)
      privBtnEl.setAttribute('aria-pressed', String(draft.isPrivate))
      pubBtnEl.classList.toggle('on', !draft.isPrivate)
      pubBtnEl.setAttribute('aria-pressed', String(!draft.isPrivate))
    }

    const busyIcon = iconBusy()
    if (iconPickBtn) {
      iconPickBtn.disabled = !admin || busyIcon
      iconPickBtn.textContent = busyIcon ? deps.tr('Envoi…', 'Uploading…') : deps.tr('Choisir un logo', 'Choose icon')
    }
    if (iconTileEl instanceof HTMLButtonElement) iconTileEl.disabled = !admin || busyIcon
    if (iconRemoveBtn) {
      iconRemoveBtn.hidden = !admin || !(info.icon ?? '').trim()
      iconRemoveBtn.disabled = busyIcon
    }
    if (saveBtnEl) {
      const saving = pendingSave !== null
      const dirty = isDirty()
      const nameValid = !draft || Boolean(cleanName(draft.name))
      saveBtnEl.disabled = !admin || saving || !dirty || !nameValid
      saveBtnEl.textContent = saving ? deps.tr('Enregistrement…', 'Saving…') : deps.tr('Enregistrer', 'Save changes')
    }

    const link = deps.inviteLink()
    if (inviteSecEl) inviteSecEl.hidden = !link
    if (inviteInputEl && link) inviteInputEl.value = link
    if (inviteResetBtn) {
      const canReset = admin && Boolean(info.invitation)
      inviteResetBtn.hidden = !canReset
      inviteResetBtn.disabled = pendingInvite !== null
      const lbl = inviteResetBtn.querySelector('span')
      const txt = pendingInvite
        ? deps.tr('Réinitialisation…', 'Resetting…')
        : deps.tr('Réinitialiser le lien', 'Reset link')
      if (lbl) lbl.textContent = txt
      else inviteResetBtn.textContent = txt
    }
  }

  const tabName = (id: ServerTab): { ico: string; label: string; sub: string } => {
    switch (id) {
      case 'overview': return { ico: 'settings', label: deps.tr('Général', 'Overview'), sub: deps.tr("Identité, bannière, accès et lien d'invitation du serveur.", 'Server identity, banner, access policy, and invite link.') }
      case 'roles': return { ico: 'shield', label: deps.tr('Rôles', 'Roles'), sub: deps.tr('Choisis un rôle pour modifier ses droits, ou glisse la liste pour ordonner la hiérarchie.', 'Select a role to edit its permissions, or drag the list to set hierarchy.') }
      case 'voice_emojis': return { ico: 'smile', label: deps.tr('Vocal & Émojis', 'Voice & Emojis'), sub: deps.tr("Salon d'inactivité AFK et bibliothèque d'émojis du serveur.", 'AFK inactivity channel and custom server emoji library.') }
      case 'members': return { ico: 'users', label: deps.tr('Membres', 'Members'), sub: deps.tr('Pseudos, rôles, propriété du serveur et bannissements.', 'Names, roles, server ownership, and bans.') }
      case 'audit': return { ico: 'file-text', label: deps.tr('Journal', 'Audit log'), sub: deps.tr('Historique complet des actions de modération et configuration.', 'Full history of moderation and configuration actions.') }
      case 'hosting_auth': return { ico: 'lock', label: deps.tr('Connexion & SMTP', 'Login & SMTP'), sub: deps.tr('Méthodes de connexion locales et serveur e-mail SMTP de ce VPS.', 'Local sign-in methods and SMTP email server for this VPS.') }
      case 'hosting_accounts': return { ico: 'user', label: deps.tr('Comptes locaux', 'Local accounts'), sub: deps.tr('Comptes stockés localement sur ce VPS, isolés de rooftop.gg.', 'Accounts stored locally on this VPS, isolated from rooftop.gg.') }
      case 'hosting_health': return { ico: 'server', label: deps.tr('Santé & mise à jour', 'Health & update'), sub: deps.tr('État en direct du conteneur, adresse et commande de mise à jour.', 'Live container health, address, and Docker upgrade command.') }
      case 'danger': return { ico: 'ban', label: deps.tr('Zone de danger', 'Danger zone'), sub: deps.tr("Actions irréversibles affectant l'ensemble du serveur.", 'Irreversible actions affecting the entire server.') }
    }
  }

  const isHostingTab = (id: ServerTab): boolean =>
    id === 'hosting_auth' || id === 'hosting_accounts' || id === 'hosting_health'

  /** The tabs as this person's rights stand now. False when none is left: the window is gone. */
  const paintTabs = (): boolean => {
    if (!navEl || !cardEl) return false
    const open = deps.tabs()
    if (!open.length) { closeModal(); return false }
    if (!open.includes(tab)) { showTab(open[0]!); return false }
    const shown = [...navEl.querySelectorAll<HTMLElement>('.ssm-tab')].map((b) => b.dataset.tab).join()
    if (shown !== open.join()) {
      const nodes: HTMLElement[] = []
      let addedHostingHeader = false
      for (const id of open) {
        if (isHostingTab(id) && !addedHostingHeader) {
          addedHostingHeader = true
          nodes.push(el('div', 'ssm-nav-group', deps.tr('Auto-hébergé · VPS', 'Self-hosted VPS')))
        }
        const { ico, label } = tabName(id)
        const b = el('button', `ssm-tab${id === 'danger' ? ' danger' : ''}${isHostingTab(id) ? ' hosting' : ''}`)
        b.type = 'button'
        b.id = `ssm-tab-${id}`
        b.dataset.tab = id
        b.setAttribute('role', 'tab')
        b.innerHTML = icon(ico)
        b.append(el('span', 'ssm-tab-name', label))
        if (isHostingTab(id)) {
          b.append(el('span', 'ssm-vps-pill', 'VPS'))
        }
        b.append(el('small', 'ssm-count'))
        b.addEventListener('click', () => {
          if (cropBusy) return
          if (cropEl) cancelCrop()
          showTab(id)
        })
        nodes.push(b)
      }
      navEl.replaceChildren(...nodes)
    }
    for (const b of navEl.querySelectorAll<HTMLElement>('.ssm-tab')) {
      const on = b.dataset.tab === tab
      b.classList.toggle('on', on)
      b.setAttribute('aria-selected', String(on))
      const n = deps.countOf(b.dataset.tab as ServerTab)
      const pill = b.querySelector<HTMLElement>('.ssm-count')!
      pill.textContent = n ? String(n) : ''
      pill.hidden = !n
    }
    return true
  }

  const showTab = (id: ServerTab): void => {
    if (!bodyEl || !cardEl) return
    tab = id
    cardEl.dataset.tab = id
    if (titleEl) titleEl.textContent = tabName(id).label
    if (tabSubEl) tabSubEl.textContent = tabName(id).sub
    let pane = panes.get(id)
    if (!pane) {
      pane = id === 'overview' ? buildOverview() : id === 'danger' ? buildDanger() : el('div', 'ssm-extra')
      pane.classList.add('ssm-pane')
      pane.setAttribute('role', 'tabpanel')
      pane.setAttribute('aria-labelledby', `ssm-tab-${id}`)
      panes.set(id, pane)
      bodyEl.append(pane)
    }
    for (const [key, el] of panes) el.hidden = key !== id
    if (footEl) footEl.hidden = id !== 'overview'
    bodyEl.scrollTop = 0
    refreshTab()
    syncModal()
    navEl?.querySelector('.ssm-tab.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }

  /** Draws the tab again. A part that stays the same is left where it is: what is typed there keeps its cursor. */
  const refreshTab = (): void => {
    const pane = panes.get(tab)
    if (!pane || tab === 'overview' || tab === 'danger') return
    if (!deps.online() || deps.baseKey() !== modalBaseKey) return
    const parts = deps.buildTab(tab, refreshTab)
    parts.forEach((part, i) => {
      const there = pane.children[i]
      if (!there) pane.append(part)
      else if (there !== part) there.replaceWith(part)
    })
    while (pane.children.length > parts.length) pane.lastElementChild!.remove()
  }

  const destroyModal = (): void => {
    if (!modalEl) return
    modalEl.remove()
    modalEl = null
    cardEl = navEl = titleEl = tabSubEl = bodyEl = footEl = null
    panes.clear()
    deps.closed()
    modalBaseKey = ''
    draft = null
    iconTileEl = null
    iconPickBtn = null
    iconRemoveBtn = null
    nameInputEl = null
    aboutInputEl = null
    siteInputEl = null
    rulesInputEl = null
    bannerTileEl = null
    repositionBtn = null
    bannerPickBtn = null
    bannerRemoveBtn = null
    accessWrapEl = null
    privBtnEl = null
    pubBtnEl = null
    saveBtnEl = null
    inviteInputEl = null
    inviteResetBtn = null
    inviteSecEl = null
    modalSubEl = sideNameEl = sideTileEl = null
  }

  /** Leaves the framing step, back to « Général ». */
  const destroyCrop = (): void => {
    if (cropObjectUrl) {
      URL.revokeObjectURL(cropObjectUrl)
      cropObjectUrl = ''
    }
    if (cropEl) {
      cropEl.remove()
      cropEl = null
    }
    cardEl?.classList.remove('cropping')
    cropBaseKey = ''
    cropBusy = false
    cropApplyBtn = null
    cropCancelBtn = null
    cropChangeBtn = null
    syncModal()
  }

  const setPendingIcon = (targetBase: string, mode: 'set' | 'remove', expectedIcon: string | null): void => {
    clearPending('icon')
    pendingIcon = {
      baseKey: targetBase,
      mode,
      expectedIcon,
      timer: setTimeout(() => {
        if (!pendingIcon || pendingIcon.baseKey !== targetBase) return
        pendingIcon = null
        deps.toast(deps.tr('Aucune réponse du serveur pour le logo.', 'Server did not confirm the icon update.'), 'warn')
        syncModal()
      }, PENDING_TIMEOUT_MS),
    }
  }

  const uploadIconBlob = async (blob: Blob, width: number, height: number, targetBase: string, myGen: number): Promise<boolean> => {
    if (!deps.online() || deps.baseKey() !== targetBase || !deps.canAdmin()) {
      deps.toast(deps.tr('Serveur changé, modification annulée.', 'Server changed, update canceled.'), 'warn')
      return false
    }
    uploadInFlight = true
    uploadBaseKey = targetBase
    clearUploadTimer()
    uploadTimer = setTimeout(() => {
      if (myGen !== uploadGen) return
      cancelUpload()
      deps.toast(deps.tr('Envoi du logo expiré. Réessaie.', 'Icon upload timed out. Please try again.'), 'warn')
      syncModal()
    }, UPLOAD_TIMEOUT_MS)
    syncModal()
    try {
      const ref = await deps.uploadPicture(blob, width, height)
      if (myGen !== uploadGen) return false
      clearUploadTimer()
      if (!deps.online() || deps.baseKey() !== targetBase || !deps.canAdmin()) {
        deps.toast(deps.tr('Serveur changé ou droits perdus : logo non appliqué.', 'Server changed or permissions lost: icon not applied.'), 'warn')
        return false
      }
      setPendingIcon(targetBase, 'set', ref.id)
      deps.sendServer({ icon: ref.id })
      return true
    } catch (error) {
      if (myGen === uploadGen) deps.toast(deps.badPictureText(error), 'warn')
      return false
    } finally {
      if (myGen === uploadGen) {
        uploadInFlight = false
        uploadBaseKey = ''
        clearUploadTimer()
      }
      syncModal()
    }
  }

  const removeIcon = (): void => {
    const info = deps.info()
    if (!info || !modalBaseKey || deps.baseKey() !== modalBaseKey || !deps.canAdmin() || iconBusy()) return
    if (!deps.online()) {
      deps.toast(deps.tr('Hors ligne : impossible de retirer le logo.', 'Offline: could not remove icon.'), 'warn')
      return
    }
    cancelUpload()
    const targetBase = deps.baseKey()
    setPendingIcon(targetBase, 'remove', null)
    deps.sendServer({ icon: null })
    syncModal()
  }

  const saveSettings = (): void => {
    const info = deps.info()
    if (!info || !draft || !modalBaseKey || deps.baseKey() !== modalBaseKey || !deps.canAdmin() || pendingSave) return
    if (!deps.online()) {
      deps.toast(deps.tr('Hors ligne : impossible d’enregistrer.', 'Offline: could not save.'), 'warn')
      return
    }
    const patch: { name?: string; about?: string; site?: string; rules?: string[]; access?: 'public' | 'private' } = {}
    if (draft.touched.name) {
      const cleaned = cleanName(draft.name)
      if (!cleaned) {
        deps.toast(deps.tr('Le nom du serveur ne peut pas être vide.', 'Server name cannot be empty.'), 'warn')
        nameInputEl?.focus()
        return
      }
      if (cleaned !== (info.name ?? '')) patch.name = cleaned
    }
    if (draft.touched.about) {
      const cleaned = cleanAbout(draft.about)
      if (cleaned !== (info.about ?? '')) patch.about = cleaned
    }
    // An address left as it was is not checked again: only a site one types is.
    if (draft.touched.site && draft.site.trim() !== (info.site ?? '')) {
      const cleaned = cleanSite(draft.site)
      if (cleaned === null) {
        deps.toast(deps.tr('Cette adresse de site ne marche pas.', 'This site address does not work.'), 'warn')
        siteInputEl?.focus()
        return
      }
      if (cleaned !== (info.site ?? '')) patch.site = cleaned
    }
    if (draft.touched.rules) {
      const cleaned = rulesOf(draft.rules)
      if (!sameRules(cleaned, info.rules ?? [])) patch.rules = cleaned
    }
    if (!info.open && draft.touched.access && draft.isPrivate !== isPrivateInfo(info)) {
      patch.access = draft.isPrivate ? 'private' : 'public'
    }
    if (Object.keys(patch).length === 0) {
      draft.touched = { name: false, about: false, site: false, rules: false, access: false }
      syncModal()
      return
    }
    const targetBase = deps.baseKey()
    clearPending('save')
    pendingSave = {
      baseKey: targetBase,
      expected: patch,
      timer: setTimeout(() => {
        if (!pendingSave || pendingSave.baseKey !== targetBase) return
        pendingSave = null
        deps.toast(deps.tr('Aucune réponse du serveur.', 'Server did not confirm the change.'), 'warn')
        syncModal()
      }, PENDING_TIMEOUT_MS),
    }
    deps.sendServer(patch)
    syncModal()
  }

  const resetInvite = (): void => {
    const info = deps.info()
    if (!info || !info.invitation || !modalBaseKey || deps.baseKey() !== modalBaseKey || !deps.canAdmin() || pendingInvite) return
    if (!deps.online()) {
      deps.toast(deps.tr('Hors ligne : impossible de réinitialiser le lien.', 'Offline: could not reset invite link.'), 'warn')
      return
    }
    const targetBase = deps.baseKey()
    clearPending('invite')
    pendingInvite = {
      baseKey: targetBase,
      timer: setTimeout(() => {
        if (!pendingInvite || pendingInvite.baseKey !== targetBase) return
        pendingInvite = null
        deps.toast(deps.tr('Aucune réponse du serveur.', 'Server did not confirm the invite reset.'), 'warn')
        syncModal()
      }, PENDING_TIMEOUT_MS),
    }
    deps.sendServer({ newInvite: true })
    syncModal()
  }

  const openCropForFile = async (file: File, targetBase: string, banner = false): Promise<void> => {
    if (!deps.online() || deps.baseKey() !== targetBase || !deps.canAdmin()) return
    if (file.size > UPLOAD_MAX) {
      deps.toast(deps.badPictureText(), 'warn')
      return
    }
    const objectUrl = URL.createObjectURL(file)
    let img: HTMLImageElement
    try {
      img = await decodeImageElement(objectUrl)
    } catch {
      URL.revokeObjectURL(objectUrl)
      deps.toast(deps.badPictureText(), 'warn')
      return
    }

    if (!deps.online() || deps.baseKey() !== targetBase || !deps.canAdmin()) {
      URL.revokeObjectURL(objectUrl)
      return
    }

    // Preserve animated GIFs directly instead of flattening them on a canvas.
    if (file.type === 'image/gif') {
      URL.revokeObjectURL(objectUrl)
      cancelUpload()
      const myGen = uploadGen
      if (cropEl) destroyCrop()
      if (banner) return uploadBanner(file, targetBase)
      await uploadIconBlob(file, img.naturalWidth, img.naturalHeight, targetBase, myGen)
      return
    }

    // A new valid file was decoded: supersede any earlier crop or in-flight upload.
    cancelUpload()
    if (cropEl) destroyCrop()
    openModal({ tab: 'overview' })
    if (!cardEl || !bodyEl) { URL.revokeObjectURL(objectUrl); return }

    cropObjectUrl = objectUrl
    cropBaseKey = targetBase
    cropBusy = false

    let zoom = 1
    let panX = 0
    let panY = 0
    const natW = img.naturalWidth
    const natH = img.naturalHeight

    const step = el('section', 'ssm-crop')
    const cropTitle = banner ? deps.tr('Recadrer la bannière', 'Crop server banner') : deps.tr('Recadrer le logo', 'Crop server icon')
    step.setAttribute('aria-label', cropTitle)

    const head = el('div', 'ssm-crop-head')
    const backBtn = el('button', 'b b-quiet b-sm ssm-crop-back')
    backBtn.type = 'button'
    backBtn.innerHTML = icon('arrow-left')
    backBtn.append(el('span', '', deps.tr('Retour à Général', 'Back to Overview')))
    backBtn.addEventListener('click', () => { if (!cropBusy) cancelCrop() })
    head.append(backBtn, el('h4', 'asm-title', cropTitle), el('p', 'ssm-sub', deps.tr('Glisse pour centrer et ajuste le zoom.', 'Drag to position and adjust zoom.')))

    const body = el('div', 'ssm-crop-body')
    const stageRow = el('div', 'ssm-crop-row')

    const stage = el('div', 'ssm-crop-stage')
    // The banner is framed as wide as the window lets it, up to twice a logo.
    const stageWidth = banner ? Math.min(CROP_STAGE_SIZE * 2, Math.floor((bodyEl.clientWidth - 48) / 3) * 3) : CROP_STAGE_SIZE
    stage.style.width = `${stageWidth}px`
    const stageHeight = banner ? stageWidth / 3 : stageWidth
    stage.style.height = `${stageHeight}px`
    if (banner) {
      stage.style.borderRadius = '8px'
      stage.tabIndex = 0
      stage.setAttribute('role', 'group')
      stage.setAttribute('aria-label', deps.tr('Déplacer la bannière avec les flèches', 'Move the banner with the arrow keys'))
      stage.addEventListener('keydown', (event) => {
        if (cropBusy || event.altKey || event.metaKey || event.ctrlKey) return
        const step = event.shiftKey ? 10 : 1
        switch (event.key) {
          case 'ArrowUp': panY -= step; break
          case 'ArrowDown': panY += step; break
          case 'ArrowLeft': panX -= step; break
          case 'ArrowRight': panX += step; break
          default: return
        }
        event.preventDefault()
        event.stopPropagation()
        applyTransform()
      })
    }
    const stageImg = el('img', 'ssm-crop-img')
    stageImg.src = objectUrl
    stageImg.alt = ''
    stageImg.draggable = false
    stage.append(stageImg)

    const previews = el('div', 'ssm-crop-previews')
    const mkPreview = (size: number, cls: string, label: string): HTMLImageElement => {
      const wrap = el('div', 'ssm-crop-prev-item')
      const box = el('div', `ssm-crop-prev ${cls}`)
      box.style.width = `${size}px`
      box.style.height = `${size}px`
      const pim = el('img', 'ssm-crop-img')
      pim.src = objectUrl
      pim.alt = ''
      pim.draggable = false
      box.append(pim)
      wrap.append(box, el('span', 'ssm-crop-prev-lbl', label))
      previews.append(wrap)
      return pim
    }
    const prevActive = mkPreview(48, 'is-active', deps.tr('Actif', 'Active'))
    const prevIdle = mkPreview(36, 'is-idle', deps.tr('Barre', 'Rail'))
    stageRow.append(stage)
    if (!banner) stageRow.append(previews)

    const zoomRow = el('div', 'ssm-crop-zoom')
    const zoomLbl = el('span', 'asm-lbl', deps.tr('Zoom', 'Zoom'))
    const slider = el('input', 'ssm-crop-slider')
    slider.type = 'range'
    slider.min = String(CROP_MIN_ZOOM)
    slider.max = String(CROP_MAX_ZOOM)
    slider.step = '0.01'
    slider.value = '1'
    slider.setAttribute('aria-label', deps.tr('Zoom', 'Zoom'))
    const zoomVal = el('button', 'ssm-crop-reset', '100%')
    zoomVal.type = 'button'
    zoomVal.title = deps.tr('Réinitialiser le cadrage', 'Reset crop')
    zoomRow.append(zoomLbl, slider, zoomVal)

    const applyTransform = (): void => {
      const r = computeCropRect(natW, natH, zoom, panX, panY, stageWidth, stageHeight)
      panX = r.panX
      panY = r.panY
      const place = (node: HTMLImageElement, ratio: number): void => {
        node.style.width = `${r.dispW * ratio}px`
        node.style.height = `${r.dispH * ratio}px`
        node.style.transform = `translate(calc(-50% + ${panX * ratio}px), calc(-50% + ${panY * ratio}px))`
      }
      place(stageImg, 1)
      place(prevActive, 48 / CROP_STAGE_SIZE)
      place(prevIdle, 36 / CROP_STAGE_SIZE)
      slider.value = zoom.toFixed(2)
      zoomVal.textContent = `${Math.round(zoom * 100)}%`
    }

    let dragging = false
    let dragStartX = 0
    let dragStartY = 0
    let startPanX = 0
    let startPanY = 0
    stage.addEventListener('pointerdown', (ev) => {
      if (cropBusy || ev.button !== 0) return
      dragging = true
      dragStartX = ev.clientX
      dragStartY = ev.clientY
      startPanX = panX
      startPanY = panY
      stage.classList.add('dragging')
      try { stage.setPointerCapture(ev.pointerId) } catch { /* ignore */ }
    })
    stage.addEventListener('pointermove', (ev) => {
      if (!dragging) return
      panX = startPanX + (ev.clientX - dragStartX)
      panY = startPanY + (ev.clientY - dragStartY)
      applyTransform()
    })
    const endDrag = (ev: PointerEvent): void => {
      if (!dragging) return
      dragging = false
      stage.classList.remove('dragging')
      try { stage.releasePointerCapture(ev.pointerId) } catch { /* ignore */ }
    }
    stage.addEventListener('pointerup', endDrag)
    stage.addEventListener('pointercancel', endDrag)
    stage.addEventListener('wheel', (ev) => {
      if (cropBusy) return
      ev.preventDefault()
      const factor = ev.deltaY < 0 ? 1.1 : 1 / 1.1
      zoom = clamp(zoom * factor, CROP_MIN_ZOOM, CROP_MAX_ZOOM)
      applyTransform()
    }, { passive: false })

    slider.addEventListener('input', () => {
      zoom = clamp(Number(slider.value) || 1, CROP_MIN_ZOOM, CROP_MAX_ZOOM)
      applyTransform()
    })
    const resetView = (): void => { zoom = 1; panX = 0; panY = 0; applyTransform() }
    zoomVal.addEventListener('click', resetView)
    stage.addEventListener('dblclick', resetView)

    const foot = el('div', 'ssm-crop-foot')
    const changeBtn = el('button', 'b b-quiet b-sm', deps.tr('Changer', 'Change'))
    changeBtn.type = 'button'
    changeBtn.addEventListener('click', () => {
      if (cropBusy) return
      if (banner) pickBanner()
      else triggerPicker()
    })
    const rightActs = el('div', 'ssm-crop-acts')
    const cancelBtn = el('button', 'b b-soft b-sm', deps.cancelText())
    cancelBtn.type = 'button'
    cancelBtn.addEventListener('click', () => cancelCrop())
    const applyBtn = el('button', 'b b-main b-sm', deps.tr('Appliquer', 'Apply'))
    applyBtn.type = 'button'
    applyBtn.addEventListener('click', () => {
      if (cropBusy) return
      if (!deps.online() || deps.baseKey() !== cropBaseKey || !deps.canAdmin()) {
        deps.toast(deps.tr('Serveur changé, modification annulée.', 'Server changed, update canceled.'), 'warn')
        cancelCrop()
        return
      }
      cropBusy = true
      applyBtn.disabled = true
      applyBtn.textContent = deps.tr('Envoi…', 'Uploading…')
      cancelBtn.disabled = true
      changeBtn.disabled = true
      cancelUpload()
      const myGen = uploadGen
      const rect = computeCropRect(natW, natH, zoom, panX, panY, stageWidth, stageHeight)
      void (async () => {
        let encoded: { blob: Blob; width: number; height: number }
        try {
          encoded = await renderCroppedBlob(img, rect, file.type, banner)
        } catch {
          if (myGen === uploadGen) {
            cropBusy = false
            applyBtn.disabled = false
            applyBtn.textContent = deps.tr('Appliquer', 'Apply')
            cancelBtn.disabled = false
            changeBtn.disabled = false
            deps.toast(deps.badPictureText(), 'warn')
          }
          return
        }
        if (myGen !== uploadGen) return
        destroyCrop()
        if (banner) return uploadBanner(file, targetBase, encoded)
        await uploadIconBlob(encoded.blob, encoded.width, encoded.height, targetBase, myGen)
      })()
    })
    rightActs.append(cancelBtn, applyBtn)
    foot.append(changeBtn, rightActs)

    body.append(stageRow, zoomRow)
    step.append(head, body, foot)
    cropEl = step
    cropApplyBtn = applyBtn
    cropCancelBtn = cancelBtn
    cropChangeBtn = changeBtn
    applyTransform()
    cardEl.classList.add('cropping')
    bodyEl.after(step)
    applyBtn.focus()
  }

  const cancelCrop = (): void => {
    cancelUpload()
    destroyCrop()
  }

  const triggerPicker = (): void => {
    if (!deps.online() || !deps.canAdmin()) return
    const targetBase = deps.baseKey()
    // Do not bump uploadGen here: canceling the OS file picker must not abort an active crop or upload.
    deps.pickPicture(async (file) => {
      await openCropForFile(file, targetBase)
    })
  }

  /** Closes everything of the window, the framing step with it. */
  const closeModal = (): void => {
    cancelUpload()
    if (cropEl) destroyCrop()
    destroyModal()
  }

  const openModal = ({ tab: wanted, focusIcon = false }: OpenAt = {}): void => {
    const info = deps.info()
    if (!info || !deps.online()) return
    const open = deps.tabs()
    if (!open.length) {
      deps.toast(deps.tr("Tu n'as pas les droits pour modifier ce serveur.", 'You do not have permission to edit this server.'), 'warn')
      return
    }
    if (cropEl) destroyCrop()
    if (modalEl && modalBaseKey !== deps.baseKey()) destroyModal()
    const at = wanted && open.includes(wanted) ? wanted : open[0]!
    if (!modalEl) build(info)
    if (wanted || panes.size === 0) showTab(at)
    if (focusIcon && iconPickBtn && !iconPickBtn.disabled) iconPickBtn.focus({ preventScroll: true })
    else if (at === 'danger') panes.get('danger')?.querySelector<HTMLButtonElement>('.ssm-delete-btn')?.focus({ preventScroll: true })
    else if (at === 'overview') nameInputEl?.focus({ preventScroll: true })
    else navEl?.querySelector<HTMLButtonElement>('.ssm-tab.on')?.focus({ preventScroll: true })
  }

  const build = (info: ServerInfo): void => {
    modalBaseKey = deps.baseKey()
    draft = {
      name: info.name ?? '',
      about: info.about ?? '',
      site: info.site ?? '',
      rules: rulesText(info),
      isPrivate: isPrivateInfo(info),
      touched: { name: false, about: false, site: false, rules: false, access: false },
    }

    const backdrop = el('div', 'asm-back ssm-back')
    backdrop.id = 'servermodal'
    backdrop.addEventListener('click', (ev) => {
      if (ev.target !== backdrop || pendingSave || iconBusy() || cropBusy) return
      if (cropEl) cancelCrop()
      else destroyModal()
    })

    const card = el('div', 'asm-card ssm-card')
    card.setAttribute('role', 'dialog')
    card.setAttribute('aria-modal', 'true')
    card.setAttribute('aria-label', deps.tr('Paramètres du serveur', 'Server settings'))

    const side = el('div', 'ssm-side')
    const sideHead = el('div', 'ssm-side-head')
    const sideTile = el('span', 'ssm-side-tile')
    const sideCopy = el('div', 'ssm-side-copy')
    const sideName = el('b', 'ssm-side-name', info.name || 'Rooftop')
    const sub = el('p', 'ssm-sub')
    sideCopy.append(sideName, sub)
    sideHead.append(sideTile, sideCopy)
    sideTileEl = sideTile
    sideNameEl = sideName
    modalSubEl = sub
    const nav = el('div', 'ssm-nav')
    nav.setAttribute('role', 'tablist')
    side.append(sideHead, nav)

    const main = el('div', 'ssm-main')
    const head = el('div', 'ssm-head')
    const title = el('h3', 'asm-title')
    const closeBtn = el('button', 'b b-quiet b-icon asm-close')
    closeBtn.type = 'button'
    closeBtn.title = deps.closeText()
    closeBtn.setAttribute('aria-label', deps.closeText())
    closeBtn.innerHTML = icon('x')
    closeBtn.addEventListener('click', () => closeModal())
    const headCopy = el('div', 'ssm-head-copy')
    const tabSub = el('p', 'ssm-sub')
    headCopy.append(title, tabSub)
    head.append(headCopy, closeBtn)

    const body = el('div', 'ssm-body')
    const foot = el('div', 'ssm-foot')
    const saveBtn = el('button', 'b b-main ssm-save-btn', deps.tr('Enregistrer', 'Save changes'))
    saveBtn.type = 'button'
    saveBtn.addEventListener('click', () => saveSettings())
    saveBtnEl = saveBtn
    foot.append(saveBtn)
    main.append(head, body, foot)
    card.append(side, main)
    backdrop.append(card)
    modalEl = backdrop
    cardEl = card
    navEl = nav
    titleEl = title
    tabSubEl = tabSub
    bodyEl = body
    footEl = foot
    document.body.append(backdrop)
  }

  const buildOverview = (): HTMLElement => {
    const body = el('div', 'ssm-over')
    if (draft) {
      const ident = el('section', 'ssm-sec')
      const identRow = el('div', 'ssm-ident-row')
      const tile = el('button', 'ssm-icon-tile editable')
      tile.type = 'button'
      tile.title = deps.tr('Changer le logo du serveur', 'Change server icon')
      tile.setAttribute('aria-label', deps.tr('Changer le logo du serveur', 'Change server icon'))
      tile.addEventListener('click', () => triggerPicker())
      iconTileEl = tile

      const identMeta = el('div', 'ssm-ident-meta')
      identMeta.append(el('p', 'ssm-hint', deps.tr('PNG, WebP, JPG ou GIF. Recadrage carré 512 px.', 'PNG, WebP, JPG or GIF. Square 512 px crop.')))
      const identActs = el('div', 'ssm-ident-acts')
      const pickBtn = el('button', 'b b-soft b-sm', deps.tr('Choisir un logo', 'Choose icon'))
      pickBtn.type = 'button'
      pickBtn.addEventListener('click', () => triggerPicker())
      const remBtn = el('button', 'b b-quiet b-sm ssm-danger-txt', deps.tr('Retirer', 'Remove'))
      remBtn.type = 'button'
      remBtn.addEventListener('click', () => removeIcon())
      iconPickBtn = pickBtn
      iconRemoveBtn = remBtn
      identActs.append(pickBtn, remBtn)
      identMeta.append(identActs)
      identRow.append(tile, identMeta)

      const nameField = el('div', 'ssm-field')
      const nameLbl = el('label', 'asm-lbl', deps.tr('Nom du serveur', 'Server name'))
      nameLbl.htmlFor = 'ssm-name'
      const nameIn = el('input', 'asm-input')
      nameIn.id = 'ssm-name'
      nameIn.type = 'text'
      nameIn.maxLength = NAME_MAX
      nameIn.value = draft.name
      nameIn.autocomplete = 'off'
      nameIn.addEventListener('input', () => {
        if (!draft) return
        draft.name = nameIn.value
        draft.touched.name = true
        syncModal()
      })
      nameIn.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') { ev.preventDefault(); saveSettings() }
      })
      nameInputEl = nameIn
      nameField.append(nameLbl, nameIn)

      const aboutField = el('div', 'ssm-field')
      const aboutLbl = el('label', 'asm-lbl', deps.tr('Description', 'Description'))
      aboutLbl.htmlFor = 'ssm-about'
      const aboutIn = el('input', 'asm-input')
      aboutIn.id = 'ssm-about'
      aboutIn.type = 'text'
      aboutIn.maxLength = ABOUT_MAX
      aboutIn.value = draft.about
      aboutIn.placeholder = deps.tr('Une phrase sur ce serveur…', 'A short line about this server…')
      aboutIn.autocomplete = 'off'
      aboutIn.addEventListener('input', () => {
        if (!draft) return
        draft.about = aboutIn.value
        draft.touched.about = true
        syncModal()
      })
      aboutIn.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') { ev.preventDefault(); saveSettings() }
      })
      aboutInputEl = aboutIn
      const sample = el('p', 'ssm-hint')
      const syntax = '[accent:★] [green:GG] [gold:⚡]'
      sample.append(syntax + ' → ', directoryDescription(syntax))
      const preview = el('p', 'ssm-hint')
      const updatePreview = () => preview.replaceChildren(directoryDescription(aboutIn.value))
      aboutIn.addEventListener('input', updatePreview)
      updatePreview()
      aboutField.append(aboutLbl, aboutIn, sample, preview)

      const bannerField = el('div', 'ssm-field')
      bannerField.append(el('div', 'asm-lbl', deps.tr('Bannière', 'Banner')))
      const bannerRow = el('div', 'ssm-banner-row')
      const bannerTile = el('button', 'ssm-banner-tile')
      bannerTile.type = 'button'
      bannerTile.title = deps.tr('Changer la bannière', 'Change banner')
      bannerTile.setAttribute('aria-label', deps.tr('Changer la bannière', 'Change banner'))
      bannerTile.addEventListener('click', () => pickBanner())
      const bannerActs = el('div', 'ssm-ident-acts')
      const bannerPick = el('button', 'b b-soft b-sm', deps.tr('Choisir une bannière', 'Choose banner'))
      bannerPick.type = 'button'
      bannerPick.addEventListener('click', () => pickBanner())
      const bannerRem = el('button', 'b b-quiet b-sm ssm-danger-txt', deps.tr('Retirer', 'Remove'))
      bannerRem.type = 'button'
      bannerRem.addEventListener('click', () => removeBanner())
      repositionBtn = el('button', 'b b-soft b-sm', deps.tr('Repositionner', 'Reposition'))
      repositionBtn.type = 'button'
      repositionBtn.addEventListener('click', () => void repositionBanner())
      bannerActs.append(bannerPick, repositionBtn, bannerRem)
      bannerRow.append(bannerTile, bannerActs)
      bannerField.append(bannerRow, el('p', 'ssm-hint', deps.tr('En haut de la colonne des salons. Image ou GIF.', 'At the top of the rooms column. An image or a GIF.')))
      bannerTileEl = bannerTile
      bannerPickBtn = bannerPick
      bannerRemoveBtn = bannerRem

      const siteField = el('div', 'ssm-field')
      const siteLbl = el('label', 'asm-lbl', deps.tr('Site', 'Website'))
      siteLbl.htmlFor = 'ssm-site'
      const siteIn = el('input', 'asm-input')
      siteIn.id = 'ssm-site'
      siteIn.type = 'url'
      siteIn.maxLength = SITE_MAX
      siteIn.value = draft.site
      siteIn.placeholder = 'rooftop.gg'
      siteIn.autocomplete = 'off'
      siteIn.addEventListener('input', () => {
        if (!draft) return
        draft.site = siteIn.value
        draft.touched.site = true
        syncModal()
      })
      siteIn.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') { ev.preventDefault(); saveSettings() }
      })
      siteInputEl = siteIn
      siteField.append(siteLbl, siteIn)

      const rulesField = el('div', 'ssm-field')
      const rulesLbl = el('label', 'asm-lbl', deps.tr('Règles', 'Rules'))
      rulesLbl.htmlFor = 'ssm-rules'
      const rulesIn = el('textarea', 'asm-input ssm-rules-in')
      rulesIn.id = 'ssm-rules'
      rulesIn.rows = 4
      rulesIn.maxLength = RULES_MAX * (RULE_MAX + 1)
      rulesIn.value = draft.rules
      rulesIn.placeholder = deps.tr('Une règle par ligne', 'One rule per line')
      rulesIn.addEventListener('input', () => {
        if (!draft) return
        draft.rules = rulesIn.value
        draft.touched.rules = true
        syncModal()
      })
      rulesInputEl = rulesIn
      rulesField.append(rulesLbl, rulesIn, el('p', 'ssm-hint', deps.tr("Lues une fois en arrivant, avec « J'ai lu, j'entre ». Sans règles, pas de fenêtre.", "Read once on arrival, with « I've read them, let me in ». No rules, no window.")))

      const accField = el('div', 'ssm-field')
      accField.append(el('div', 'asm-lbl', deps.tr('Accès', 'Access')))
      const seg = el('div', 'asm-seg')
      const mkOpt = (title: string, desc: string, priv: boolean): HTMLButtonElement => {
        const b = el('button', 'asm-opt')
        b.type = 'button'
        b.append(el('strong', '', title), el('span', '', desc))
        b.addEventListener('click', () => {
          if (!draft || pendingSave) return
          draft.isPrivate = priv
          draft.touched.access = true
          syncModal()
        })
        return b
      }
      privBtnEl = mkOpt(deps.tr('Privé', 'Private'), deps.tr('Sur invitation uniquement', 'Invite link only'), true)
      pubBtnEl = mkOpt(deps.tr('Public', 'Public'), deps.tr('Visible sur Rooftop', 'Visible on Rooftop'), false)
      seg.append(privBtnEl, pubBtnEl)
      accField.append(seg)
      accessWrapEl = accField

      ident.append(identRow, nameField, aboutField, bannerField, siteField, rulesField, accField)
      body.append(ident)
    }

    const invSec = el('section', 'ssm-sec')
    invSec.append(el('div', 'asm-lbl', deps.tr("Lien d'invitation", 'Invite link')))
    const invRow = el('div', 'ssm-inv-row')
    const invIn = el('input', 'asm-input ssm-inv-in')
    invIn.type = 'text'
    invIn.readOnly = true
    invIn.value = deps.inviteLink()
    invIn.setAttribute('aria-label', deps.tr("Lien d'invitation", 'Invite link'))
    invIn.addEventListener('focus', () => invIn.select())
    const copyBtn = el('button', 'b b-soft b-sm ssm-inv-copy', deps.tr('Copier', 'Copy'))
    copyBtn.type = 'button'
    copyBtn.addEventListener('click', () => {
      const link = deps.inviteLink()
      if (!link) return
      void deps.copy(link)
      deps.sound('tick')
      deps.toast(deps.copiedText())
    })
    const resetBtn = el('button', 'b b-quiet b-sm ssm-inv-reset')
    resetBtn.type = 'button'
    resetBtn.innerHTML = `${icon('refresh-cw')}<span></span>`
    resetBtn.querySelector('span')!.textContent = deps.tr('Réinitialiser le lien', 'Reset link')
    resetBtn.addEventListener('click', () => resetInvite())
    invRow.append(invIn, copyBtn)
    invSec.append(invRow, resetBtn)
    inviteSecEl = invSec
    inviteInputEl = invIn
    inviteResetBtn = resetBtn
    body.append(invSec)

    return body
  }

  const buildDanger = (): HTMLElement => {
    const dangerSec = el('section', 'ssm-sec ssm-danger-sec')
    dangerSec.append(
      el('p', 'ssm-hint', deps.tr('Supprime définitivement ce serveur, ses salons et ses messages pour tout le monde.', 'Permanently deletes this server, its channels, and its messages for everyone.')),
    )
    let armed = false
    const delBtn = el('button', 'b b-danger b-sm ssm-delete-btn', deps.tr('Supprimer le serveur', 'Delete server'))
    delBtn.type = 'button'
    delBtn.addEventListener('click', () => {
      if (!deps.online() || deps.baseKey() !== modalBaseKey || !deps.canDelete?.()) return
      if (!armed) {
        armed = true
        delBtn.classList.add('sure')
        delBtn.textContent = deps.tr('Confirmer la suppression ?', 'Sure? Delete server')
        return
      }
      delBtn.disabled = true
      deps.sendServer({ remove: true })
      destroyModal()
    })
    dangerSec.append(delBtn)
    return dangerSec
  }

  return {
    get open() { return Boolean(modalEl) },
    get cropOpen() { return Boolean(cropEl) },
    openModal,
    pickIcon() { triggerPicker() },
    closeTop(): boolean {
      if (cropEl) {
        if (!cropBusy) cancelCrop()
        return true
      }
      if (modalEl) {
        destroyModal()
        return true
      }
      return false
    },
    closeAll(): void {
      cancelUpload()
      clearPending('all')
      closeModal()
    },
    onInfo(): void {
      const curKey = deps.baseKey()
      const info = deps.info()
      if (pendingSave && pendingSave.baseKey === curKey && info) {
        const exp = pendingSave.expected
        const nameOk = exp.name === undefined || (info.name ?? '') === exp.name
        const aboutOk = exp.about === undefined || (info.about ?? '') === exp.about
        const siteOk = exp.site === undefined || (info.site ?? '') === exp.site
        const rulesOk = exp.rules === undefined || sameRules(info.rules ?? [], exp.rules)
        const accessOk = exp.access === undefined || isPrivateInfo(info) === (exp.access === 'private')
        if (nameOk && aboutOk && siteOk && rulesOk && accessOk) {
          clearPending('save')
          if (draft) {
            if (exp.name !== undefined && cleanName(draft.name) === exp.name) {
              draft.touched.name = false
              draft.name = info.name ?? ''
              if (nameInputEl) nameInputEl.value = draft.name
            }
            if (exp.about !== undefined && cleanAbout(draft.about) === exp.about) {
              draft.touched.about = false
              draft.about = info.about ?? ''
              if (aboutInputEl) aboutInputEl.value = draft.about
            }
            if (exp.site !== undefined && cleanSite(draft.site) === exp.site) {
              draft.touched.site = false
              draft.site = info.site ?? ''
              if (siteInputEl) siteInputEl.value = draft.site
            }
            if (exp.rules !== undefined && sameRules(rulesOf(draft.rules), exp.rules)) {
              draft.touched.rules = false
              draft.rules = rulesText(info)
              if (rulesInputEl) rulesInputEl.value = draft.rules
            }
            if (exp.access !== undefined && draft.isPrivate === (exp.access === 'private')) {
              draft.touched.access = false
              draft.isPrivate = isPrivateInfo(info)
            }
          }
          deps.sound('tick')
          deps.toast(deps.tr('Serveur mis à jour', 'Server updated'))
        }
      }
      if (pendingIcon && pendingIcon.baseKey === curKey && info) {
        const curIcon = (info.icon ?? '').trim()
        const matched = pendingIcon.expectedIcon === null ? curIcon === '' : curIcon === pendingIcon.expectedIcon
        if (matched) {
          const mode = pendingIcon.mode
          clearPending('icon')
          deps.sound('tick')
          deps.toast(mode === 'remove' ? deps.tr('Logo retiré', 'Server icon removed') : deps.tr('Logo mis à jour', 'Server icon updated'))
        }
      }
      if (modalEl && modalBaseKey === curKey) syncModal()
    },
    onInvite(): void {
      const curKey = deps.baseKey()
      if (pendingInvite && pendingInvite.baseKey === curKey) {
        clearPending('invite')
        deps.sound('tick')
        deps.toast(deps.tr("Lien d'invitation réinitialisé", 'Invite link reset'))
      }
      if (modalEl && modalBaseKey === curKey) syncModal()
    },
    onError(code: string): void {
      if (!pendingSave && !pendingIcon && !pendingInvite) return
      if (code !== 'bad' && code !== 'forbidden') return
      clearPending('all')
      if (cropApplyBtn && cropCancelBtn && cropChangeBtn) {
        cropBusy = false
        cropApplyBtn.disabled = false
        cropApplyBtn.textContent = deps.tr('Appliquer', 'Apply')
        cropCancelBtn.disabled = false
        cropChangeBtn.disabled = false
      }
      deps.toast(
        code === 'forbidden'
          ? deps.tr("Tu n'as pas les droits pour modifier ce serveur.", 'You do not have permission to edit this server.')
          : deps.tr('Modification refusée par le serveur.', 'Change rejected by the server.'),
        'warn',
      )
      syncModal()
    },
    onOffline(): void {
      if (uploadInFlight || pendingSave || pendingIcon || pendingInvite) {
        cancelUpload()
        clearPending('all')
        deps.toast(deps.tr('Connexion perdue : modification non confirmée.', 'Connection lost: change not confirmed.'), 'warn')
        syncModal()
      }
    },
    onExtraChanged(): void {
      if (modalEl && deps.baseKey() === modalBaseKey) {
        refreshTab()
        syncModal()
      }
    },
    onServerChanged(): void {
      const curKey = deps.baseKey()
      if (pendingSave && pendingSave.baseKey !== curKey) clearPending('save')
      if (pendingIcon && pendingIcon.baseKey !== curKey) clearPending('icon')
      if (pendingInvite && pendingInvite.baseKey !== curKey) clearPending('invite')
      if (uploadInFlight && uploadBaseKey && uploadBaseKey !== curKey) cancelUpload()
      if (modalEl && modalBaseKey && curKey !== modalBaseKey) {
        closeModal()
      }
    },
  }
}
