/** Files waiting to be sent, and wizz buttons. */
import {
  FILES_MAX, canAttachFile, UPLOAD_MAX, isSpoilerFileName, fileBadge, cleanFileAlt,
} from '../../../../shared/protocol'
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

// ---- files pasted, dropped or chosen wait above the text: each can be taken back, words
// can go with them, and Enter sends it all as one message

export const textTarget = (): string => conversation() ? `dm:${conversation()}` : searchState.shownChannel ? `room:${searchState.shownChannel}` : ''
export function stage(files: File[]): void {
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
    if (!image && file.size > UPLOAD_MAX) { rejected ||= t.fileTooBig(Math.round(UPLOAD_MAX / 1048576)); continue }
    const entry: StagedFile = { file, url: image ? URL.createObjectURL(file) : '', image, video, ...(isSpoilerFileName(file.name) ? { spoiler: true } : {}) }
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
  paintTray()
}
/** What the tray was last drawn from: it is not made again under the words being typed in it. */
let trayDrawn: readonly { one: StagedFile; spoiler: boolean; poster?: string; duration?: number }[] = []
const seenAs = (one: StagedFile): (typeof trayDrawn)[number] => ({ one, spoiler: !!one.spoiler, poster: one.poster, duration: one.duration })
const sameSeen = (a: (typeof trayDrawn)[number], b: (typeof trayDrawn)[number] | undefined): boolean =>
  !!b && a.one === b.one && a.spoiler === b.spoiler && a.poster === b.poster && a.duration === b.duration
let trayLang = ''
export function paintTray(): void {
  const tray = $('#tray')
  if (coreState.staged.length && coreState.stagedFor !== textTarget()) { unstage(); return }
  tray.hidden = !coreState.staged.length
  syncSendButton()
  const now = coreState.staged.map(seenAs)
  if (trayLang === lang && now.length === trayDrawn.length && now.every((one, i) => sameSeen(one, trayDrawn[i]))) return
  // Its cross pressed, or another file added: the field one was in keeps the keyboard.
  const typing = document.activeElement instanceof HTMLInputElement && tray.contains(document.activeElement)
    ? trayDrawn[Number(document.activeElement.dataset.fileAlt)]?.one : undefined
  trayDrawn = now
  trayLang = lang
  tray.replaceChildren(...coreState.staged.map((one, i) => {
    const drop = make('button', 'b b-quiet b-icon b-sm')
    drop.type = 'button'
    drop.dataset.unstage = String(i)
    iconButton(drop, 'x', t.unstage)
    const tools = make('span', 'tile-tools')
    const spBtn = make('button', `b b-quiet b-icon b-sm tile-tool${one.spoiler ? ' is-on' : ''}`)
    spBtn.type = 'button'
    spBtn.dataset.toggleSpoiler = String(i)
    spBtn.setAttribute('aria-pressed', String(!!one.spoiler))
    iconButton(spBtn, 'eye-off', one.spoiler ? tr('Retirer le spoiler', 'Remove spoiler') : tr('Marquer comme spoiler', 'Mark as spoiler'))
    tools.append(spBtn, drop)
    const tile = make('span', `tile${one.spoiler ? ' is-spoiler' : ''}`)
    const thumb = make('span', 'tile-thumb')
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
      if (one.spoiler) thumb.append(make('span', 'tile-sp-tag', 'SPOILER'))
    } else {
      const badge = make('span', 'filebadge', fileBadge(ref))
      badge.dataset.kind = fileKind(ref)
      thumb.append(badge)
    }
    const info = make('span', 'tile-info')
    const name = make('b', 'filename', one.file.name)
    name.title = one.file.name
    info.append(name)
    if (!one.image) info.append(make('small', 'filemeta', `${t.bytes(one.file.size)}${one.duration ? ` · ${formatClock(one.duration * 1000)}` : ''}${one.spoiler && !picture ? ' · SPOILER' : ''}`))
    const field = make('label', 'small-field')
    const alt = make('input', 'tile-alt') as HTMLInputElement
    alt.type = 'text'
    alt.maxLength = 1000
    alt.autocomplete = 'off'
    alt.value = one.alt ?? ''
    alt.dataset.fileAlt = String(i)
    alt.addEventListener('input', () => { one.alt = cleanFileAlt(alt.value) })
    alt.addEventListener('keydown', (event) => {
      if (event.isComposing || (event.key !== 'Enter' && event.key !== 'Escape')) return
      event.preventDefault()
      event.stopPropagation()
      $<HTMLTextAreaElement>('#sayinput').focus()
    })
    field.append(make('small', '', one.image ? tr("Décrire l'image", 'Describe the image') : tr('Description', 'Description')), alt)
    info.append(field)
    tile.append(thumb, info, tools)
    return tile
  }))
  const again = typing ? coreState.staged.indexOf(typing) : -1
  if (again >= 0) tray.querySelector<HTMLInputElement>(`[data-file-alt="${again}"]`)?.focus()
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
})
/** What waits, sent with the words typed: in the conversation at once, and the field is free (`file-outbox.ts`). */
export function sendStaged(text: string, reply?: number, quiet?: boolean): void {
  const channel = searchState.shownChannel
  const friend = conversation()
  const files = coreState.staged
  coreState.staged = []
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
