/** Files waiting to be sent, and wizz buttons. */
import {
  FILES_MAX, canAttachFile, UPLOAD_MAX, UPLOAD_STANDARD_MAX, isSpoilerFileName, fileBadge, cleanFileAlt, cleanFileName,
} from '../../../../shared/protocol'
import { HEAVY } from '../../runtime/pictures'
import { formatClock } from '../../runtime/recorder'
import { isGroupId } from '../../../../shared/home'
import { icon } from '../../icons'
import { lang, t } from '../../words'
import {
  $, coreState, fileKind, isImageFile, isVideoFile, make, probeVideoMeta, type StagedFile,
  voice, voiceNet,
} from '../core'
import '../shell'
import {
  conversation, dmWizzKey, home, iconButton, mayWizzCall, paint, paintDmDock,
  prepareOutgoingMessage, scrollToEnd, searchState, sendFiles, shake, showNoticeToast, syncSendButton,
  tr, WIZZ_REST, wizzKey, wizzRests,
} from '../index'

// ---- files pasted, dropped or chosen wait above the text in a compact horizontal tray:
// click any card to preview, rename, toggle HD/Original, mark spoiler or add optional alt-text.

export const textTarget = (): string => conversation() ? `dm:${conversation()}` : searchState.shownChannel ? `room:${searchState.shownChannel}` : ''
export function stage(files: File[], opts?: { spoiler?: boolean }): void {
  const target = textTarget()
  if (!target || !files.length) return
  if (coreState.stagedFor !== target) unstage()
  coreState.stagedFor = target
  let rejected = ''
  for (const file of files) {
    if (coreState.staged.length >= FILES_MAX) { rejected ||= t.tooManyFiles(FILES_MAX); break }
    if (!file.size || !canAttachFile(file)) { rejected ||= t.badFile; continue }
    const image = isImageFile(file)
    const video = !image && isVideoFile(file)
    const cap = video ? UPLOAD_MAX : UPLOAD_STANDARD_MAX
    if (!image && file.size > cap) { rejected ||= t.fileTooBig(Math.round(cap / 1048576)); continue }
    const spoiler = Boolean(opts?.spoiler || isSpoilerFileName(file.name))
    const entry: StagedFile = { file, url: image ? URL.createObjectURL(file) : '', image, video, ...(spoiler ? { spoiler: true } : {}) }
    coreState.staged.push(entry)
    if (video) {
      void probeVideoMeta(file).then((meta) => {
        if (!coreState.staged.includes(entry)) return
        if (meta.width && meta.height) { entry.width = meta.width; entry.height = meta.height }
        if (meta.duration > 0) entry.duration = meta.duration
        if (meta.poster) entry.poster = meta.poster
        paintTray()
      })
    }
  }
  paintTray()
  if (rejected) showNoticeToast(rejected, 'warn')
  $<HTMLTextAreaElement>('#sayinput').focus()
}
function unstage(index?: number): void {
  const gone = index === undefined ? coreState.staged : coreState.staged.slice(index, index + 1)
  for (const one of gone) if (one.url) URL.revokeObjectURL(one.url)
  coreState.staged = index === undefined ? [] : coreState.staged.filter((_, i) => i !== index)
  if (index === undefined) closeEditModal()
  paintTray()
}

/** Whether a staged image would normally be smart-compressed (> 600 KB non-GIF) so HD/Original toggle is meaningful. */
const isHdCandidate = (one: StagedFile): boolean =>
  one.image && one.file.type !== 'image/gif' && one.file.size > HEAVY && one.file.size <= UPLOAD_STANDARD_MAX

let editModalEl: HTMLDialogElement | null = null
function closeEditModal(): void {
  if (!editModalEl) return
  try { if (editModalEl.open) editModalEl.close() } catch { /* ignore */ }
  editModalEl.remove()
  editModalEl = null
}

function openEditModal(index: number): void {
  const one = coreState.staged[index]
  if (!one) return
  closeEditModal()
  const dlg = document.createElement('dialog')
  dlg.className = 'att-edit-dlg'
  dlg.setAttribute('aria-label', tr('Modifier le fichier', 'Edit attachment'))

  const card = make('div', 'att-edit-card')
  const left = make('div', 'att-edit-preview')
  const picture = one.image ? one.url : one.video ? one.poster : undefined
  if (picture) {
    const img = make('img')
    img.src = picture
    img.alt = ''
    left.append(img)
  } else {
    const badge = make('span', 'filebadge', fileBadge({ type: one.file.type, name: one.file.name }))
    badge.dataset.kind = fileKind({ type: one.file.type, name: one.file.name })
    left.append(badge)
  }
  const meta = make('div', 'att-edit-meta', `${t.bytes(one.file.size)}${one.duration ? ` · ${formatClock(one.duration * 1000)}` : ''}`)
  left.append(meta)

  const right = make('div', 'att-edit-form')
  const hd = make('div', 'att-edit-hd')
  hd.append(make('strong', '', tr('Modifier le fichier', 'Edit attachment')))
  const xBtn = make('button', 'b b-quiet b-icon b-sm')
  xBtn.type = 'button'
  iconButton(xBtn, 'x', tr('Fermer', 'Close'))
  xBtn.addEventListener('click', closeEditModal)
  hd.append(xBtn)

  const nameField = make('label', 'att-edit-field')
  nameField.append(make('span', '', tr('Nom du fichier', 'Filename')))
  const nameIn = make('input') as HTMLInputElement
  nameIn.type = 'text'
  nameIn.maxLength = 120
  nameIn.value = one.file.name
  nameField.append(nameIn)

  const altField = make('label', 'att-edit-field')
  altField.append(make('span', '', one.image ? tr("Description (alt-text, optionnel)", 'Description (alt-text, optional)') : tr('Description (optionnel)', 'Description (optional)')))
  const altIn = make('input') as HTMLInputElement
  altIn.type = 'text'
  altIn.maxLength = 1000
  altIn.placeholder = one.image ? tr("Décrire l'image...", 'Describe the image...') : tr('Ajouter une description...', 'Add a description...')
  altIn.value = one.alt ?? ''
  altField.append(altIn)

  const switches = make('div', 'att-edit-switches')
  let hdCheck: HTMLInputElement | null = null
  if (isHdCandidate(one)) {
    const row = make('label', 'att-edit-switch')
    const txt = make('span', '', `${tr('Envoyer en HD · Original', 'Send in HD · Original')} (${t.bytes(one.file.size)})`)
    hdCheck = make('input') as HTMLInputElement
    hdCheck.type = 'checkbox'
    hdCheck.checked = Boolean(one.hd)
    row.append(txt, hdCheck)
    switches.append(row)
  }
  const spRow = make('label', 'att-edit-switch')
  const spTxt = make('span', '', tr('Marquer comme spoiler', 'Mark as spoiler'))
  const spCheck = make('input') as HTMLInputElement
  spCheck.type = 'checkbox'
  spCheck.checked = Boolean(one.spoiler)
  spRow.append(spTxt, spCheck)
  switches.append(spRow)

  const foot = make('div', 'att-edit-foot')
  const cancelBtn = make('button', 'b b-quiet')
  cancelBtn.type = 'button'
  cancelBtn.textContent = tr('Annuler', 'Cancel')
  cancelBtn.addEventListener('click', closeEditModal)
  const saveBtn = make('button', 'b b-main')
  saveBtn.type = 'button'
  saveBtn.textContent = tr('Enregistrer', 'Save')
  saveBtn.addEventListener('click', () => {
    const nextName = cleanFileName(nameIn.value)
    if (nextName && nextName !== one.file.name) {
      one.file = new File([one.file], nextName, { type: one.file.type, lastModified: one.file.lastModified })
    }
    one.alt = cleanFileAlt(altIn.value)
    one.spoiler = spCheck.checked
    if (hdCheck) one.hd = hdCheck.checked
    closeEditModal()
    paintTray()
    $<HTMLTextAreaElement>('#sayinput').focus()
  })
  foot.append(cancelBtn, saveBtn)

  right.append(hd, nameField, altField, switches, foot)
  card.append(left, right)
  dlg.append(card)
  dlg.addEventListener('click', (e) => { if (e.target === dlg) closeEditModal() })
  dlg.addEventListener('close', () => { if (editModalEl === dlg) { dlg.remove(); editModalEl = null } })
  document.body.append(dlg)
  editModalEl = dlg
  dlg.showModal()
}

/** What the tray was last drawn from. */
let trayDrawn: readonly { one: StagedFile; name: string; spoiler: boolean; hd: boolean; alt: string; poster?: string; duration?: number }[] = []
const seenAs = (one: StagedFile): (typeof trayDrawn)[number] => ({
  one, name: one.file.name, spoiler: !!one.spoiler, hd: !!one.hd, alt: one.alt ?? '', poster: one.poster, duration: one.duration,
})
const sameSeen = (a: (typeof trayDrawn)[number], b: (typeof trayDrawn)[number] | undefined): boolean =>
  !!b && a.one === b.one && a.name === b.name && a.spoiler === b.spoiler && a.hd === b.hd && a.alt === b.alt && a.poster === b.poster && a.duration === b.duration
let trayLang = ''
export function paintTray(): void {
  const tray = $('#tray')
  if (coreState.staged.length && coreState.stagedFor !== textTarget()) { unstage(); return }
  tray.hidden = !coreState.staged.length
  syncSendButton()
  const now = coreState.staged.map(seenAs)
  if (trayLang === lang && now.length === trayDrawn.length && now.every((one, i) => sameSeen(one, trayDrawn[i]))) return
  trayDrawn = now
  trayLang = lang

  const cardsRow = make('div', 'tray-cards')
  for (let i = 0; i < coreState.staged.length; i += 1) {
    const one = coreState.staged[i]!
    const card = make('div', `tile${one.spoiler ? ' is-spoiler' : ''}`)
    card.dataset.editIndex = String(i)

    const thumb = make('div', 'tile-thumb')
    const ref = { type: one.file.type, name: one.file.name }
    const picture = one.image ? one.url : one.video ? one.poster : undefined
    if (picture) {
      const image = make('img')
      image.src = picture
      image.alt = ''
      thumb.append(image)
      if (one.video) {
        const pill = make('span', 'videotile-pill')
        pill.innerHTML = `${icon('play')}<span></span>`
        pill.querySelector('span')!.textContent = one.duration ? formatClock(one.duration * 1000) : t.videoBadge
        thumb.append(pill)
      }
    } else {
      const badge = make('span', 'filebadge', fileBadge(ref))
      badge.dataset.kind = fileKind(ref)
      thumb.append(badge)
    }
    if (one.spoiler) thumb.append(make('span', 'tile-sp-tag', 'SPOILER'))
    if (one.hd) thumb.append(make('span', 'tile-hd-tag', 'HD'))
    if (one.alt) thumb.append(make('span', 'tile-alt-tag', 'ALT'))

    const tools = make('span', 'tile-tools')
    const editBtn = make('button', 'b b-quiet b-icon b-sm tile-tool')
    editBtn.type = 'button'
    editBtn.dataset.editFile = String(i)
    iconButton(editBtn, 'edit', tr('Modifier', 'Edit'))

    const spBtn = make('button', `b b-quiet b-icon b-sm tile-tool${one.spoiler ? ' is-on' : ''}`)
    spBtn.type = 'button'
    spBtn.dataset.toggleSpoiler = String(i)
    spBtn.setAttribute('aria-pressed', String(!!one.spoiler))
    iconButton(spBtn, 'eye-off', one.spoiler ? tr('Retirer le spoiler', 'Remove spoiler') : tr('Marquer comme spoiler', 'Mark as spoiler'))

    const drop = make('button', 'b b-quiet b-icon b-sm tile-tool tile-rm')
    drop.type = 'button'
    drop.dataset.unstage = String(i)
    iconButton(drop, 'x', t.unstage)

    tools.append(editBtn, spBtn, drop)
    thumb.append(tools)

    const info = make('div', 'tile-info')
    const name = make('b', 'filename', one.file.name)
    name.title = one.file.name
    const meta = make('small', 'filemeta', `${t.bytes(one.file.size)}${one.hd ? ' · HD' : ''}`)
    info.append(name, meta)
    card.append(thumb, info)
    cardsRow.append(card)
  }

  if (coreState.staged.length < FILES_MAX) {
    const addMore = make('button', 'tray-add-more')
    addMore.type = 'button'
    addMore.dataset.addMore = '1'
    addMore.innerHTML = `${icon('plus')}<span>${tr('Ajouter', 'Add')}</span>`
    cardsRow.append(addMore)
  }

  const footer = make('div', 'tray-foot')
  const countTxt = coreState.staged.length === 1
    ? tr('1 fichier prêt · Clic pour modifier', '1 file ready · Click to edit')
    : tr(`${coreState.staged.length} fichiers prêts · Clic pour modifier`, `${coreState.staged.length} files ready · Click to edit`)
  footer.append(make('span', 'tray-count', countTxt))

  const footRight = make('div', 'tray-foot-right')
  const hdCandidates = coreState.staged.filter(isHdCandidate)
  if (hdCandidates.length > 0) {
    const allHd = hdCandidates.every((f) => f.hd)
    const totalHdBytes = hdCandidates.reduce((acc, f) => acc + f.file.size, 0)
    const hdBtn = make('button', `tray-hd-btn${allHd ? ' is-on' : ''}`)
    hdBtn.type = 'button'
    hdBtn.dataset.toggleHdAll = '1'
    hdBtn.setAttribute('aria-pressed', String(allHd))
    hdBtn.textContent = allHd
      ? `${tr('HD · Original', 'HD · Original')} (${t.bytes(totalHdBytes)})`
      : tr('HD · Original', 'HD · Original')
    footRight.append(hdBtn)
  }
  if (coreState.staged.length > 1) {
    const clearBtn = make('button', 'tray-clear-btn')
    clearBtn.type = 'button'
    clearBtn.dataset.clearAll = '1'
    clearBtn.textContent = tr('Tout retirer', 'Clear all')
    footRight.append(clearBtn)
  }
  footer.append(footRight)

  tray.replaceChildren(cardsRow, footer)
}

$('#tray').addEventListener('click', (event) => {
  const el = event.target as Element
  const drop = el.closest<HTMLElement>('[data-unstage]')
  if (drop) { unstage(Number(drop.dataset.unstage)); return }
  const sp = el.closest<HTMLElement>('[data-toggle-spoiler]')
  if (sp) {
    const idx = Number(sp.dataset.toggleSpoiler)
    if (coreState.staged[idx]) { coreState.staged[idx]!.spoiler = !coreState.staged[idx]!.spoiler; paintTray() }
    return
  }
  if (el.closest('[data-toggle-hd-all]')) {
    const candidates = coreState.staged.filter(isHdCandidate)
    const next = !candidates.every((f) => f.hd)
    for (const f of candidates) f.hd = next
    paintTray()
    return
  }
  if (el.closest('[data-clear-all]')) { unstage(); return }
  if (el.closest('[data-add-more]')) { document.getElementById('attach')?.click(); return }
  const editBtn = el.closest<HTMLElement>('[data-edit-file], [data-edit-index]')
  if (editBtn) {
    const idx = Number(editBtn.dataset.editFile ?? editBtn.dataset.editIndex)
    if (Number.isFinite(idx)) openEditModal(idx)
  }
})
/** What waits, sent with the words typed: in the conversation at once, and the field is free (`file-outbox.ts`). */
export function sendStaged(text: string, reply?: number, quiet?: boolean): void {
  const channel = searchState.shownChannel
  const friend = conversation()
  const files = coreState.staged
  coreState.staged = []
  closeEditModal()
  paintTray()
  if ((!channel && !friend) || (!files.length && !text)) return
  const out = prepareOutgoingMessage(text, !!friend)
  sendFiles({ friend, channel, text: out.text, reply, quiet, persona: out.persona, files })
  scrollToEnd()
}
export const dmWizzResting = (conv: string | null): boolean => !!conv && Date.now() < (wizzRests.get(dmWizzKey(conv)) ?? 0)
export function dmWizzBlockedReason(conv: string | null): 'offline' | 'busy' | null {
  if (!conv || isGroupId(conv)) return null
  const friend = home.friends.get(conv)
  if (!friend?.online) return 'offline'
  if (friend.status === 'busy') return 'busy'
  return null
}
export function syncDmWizzButtons(conv: string | null = conversation()): void {
  const sayWizz = $<HTMLButtonElement>('#wizz')
  if (conv) {
    if (home.friends.get(conv)?.official) {
      sayWizz.hidden = true
      sayWizz.disabled = true
      return
    }
    const resting = dmWizzResting(conv)
    const blocked = dmWizzBlockedReason(conv)
    const tip = blocked === 'offline' ? t.wizzOffline : blocked === 'busy' ? t.wizzBusy : t.wizzSend
    sayWizz.hidden = false
    sayWizz.disabled = resting || !!blocked
    sayWizz.title = tip
    sayWizz.setAttribute('aria-label', tip)
    return
  }
  // In servers, voice Wizz lives directly in the voice dock next to Soundbox (never in text channel composers).
  sayWizz.hidden = true
  sayWizz.disabled = true
}
// A wizz shakes the friend's window, or the group's, and this one, with a sound; then the button rests, as the server does.
export function triggerDmWizzFor(conv: string | null, onCooldownEnd?: () => void): boolean {
  if (!conv || home.friends.get(conv)?.official || dmWizzResting(conv) || dmWizzBlockedReason(conv) || !home.wizz(conv)) return false
  shake()
  wizzRests.set(dmWizzKey(conv), Date.now() + WIZZ_REST)
  syncDmWizzButtons()
  paintDmDock()
  setTimeout(() => { syncDmWizzButtons(); paintDmDock(); onCooldownEnd?.() }, WIZZ_REST + 50)
  return true
}
function triggerDmWizz(): void {
  triggerDmWizzFor(conversation())
}
$('#wizz').addEventListener('click', () => {
  if (conversation()) triggerDmWizz()
  else triggerDockWizz()
})
document.getElementById('dockwizz')?.addEventListener('click', () => triggerDockWizz())
export function triggerDockWizz(): void {
  const key = wizzKey()
  if (!key || !mayWizzCall() || (voice.call && dmWizzBlockedReason(voice.call)) || Date.now() < (wizzRests.get(key) ?? 0)) return
  if (voice.call) {
    if (!home.wizz(voice.call)) return
  } else {
    voiceNet.send({ t: 'wizz', channel: voice.channel! })
  }
  shake()
  wizzRests.set(key, Date.now() + WIZZ_REST)
  syncDmWizzButtons()
  paint()
  setTimeout(() => { syncDmWizzButtons(); paint() }, WIZZ_REST + 50)
}
